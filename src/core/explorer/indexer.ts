// 탐색기 인덱스: 소스별 수집 결과를 로컬 SQLite에 캐시. 파일 소스는 mtime·크기로 증분 갱신한다.
// 원본(다른 도구의 파일)은 읽기만 한다. 이 DB는 언제 지워도 다시 만들 수 있는 캐시다.
import { DatabaseSync } from 'node:sqlite'
import { redactSecrets } from './redact'
import type { FileSource } from './sources/common'
import type { ExplorerItem, ExplorerQuery, ExplorerRow, ExplorerSource, ExplorerWarning, RefreshReport } from './types'

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  native_id TEXT NOT NULL,
  project TEXT,
  branch TEXT,
  worktree TEXT,
  title TEXT,
  first_message TEXT,
  started_at INTEGER,
  last_activity INTEGER,
  models TEXT NOT NULL DEFAULT '[]',
  status TEXT,
  message_count INTEGER,
  file_path TEXT,
  extra TEXT
);
CREATE INDEX IF NOT EXISTS idx_items_source ON items(source);
CREATE INDEX IF NOT EXISTS idx_items_file ON items(file_path);
CREATE INDEX IF NOT EXISTS idx_items_last ON items(last_activity);
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  mtime INTEGER NOT NULL,
  size INTEGER NOT NULL,
  error TEXT
);
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(id UNINDEXED, body, tokenize='trigram');
`

type Row = Record<string, unknown>

function rowToItem(r: Row): ExplorerItem {
  return {
    id: r.id as string,
    source: r.source as ExplorerSource,
    kind: r.kind as ExplorerItem['kind'],
    nativeId: r.native_id as string,
    project: (r.project as string) ?? undefined,
    branch: (r.branch as string) ?? undefined,
    worktree: (r.worktree as string) ?? undefined,
    title: (r.title as string) ?? undefined,
    firstMessage: (r.first_message as string) ?? undefined,
    startedAt: r.started_at == null ? undefined : Number(r.started_at),
    lastActivity: r.last_activity == null ? undefined : Number(r.last_activity),
    models: JSON.parse((r.models as string) || '[]'),
    status: (r.status as ExplorerItem['status']) ?? undefined,
    messageCount: r.message_count == null ? undefined : Number(r.message_count),
    filePath: (r.file_path as string) ?? undefined,
    extra: r.extra ? JSON.parse(r.extra as string) : undefined
  }
}

export interface CommandSourceResult {
  items: ExplorerItem[]
  warnings: string[]
}

export type ProgressFn = (p: { source: ExplorerSource; done: number; total: number }) => void

export class ExplorerIndex {
  private db: DatabaseSync
  private busy: Promise<unknown> = Promise.resolve()

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(SCHEMA)
  }

  close(): void {
    this.db.close()
  }

  /** 갱신 작업을 직렬화 (동시에 두 번 돌면 같은 파일을 두 번 쓰게 됨) */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.busy.then(fn, fn)
    this.busy = next.catch(() => undefined)
    return next
  }

  private upsert(item: ExplorerItem, searchText: string): void {
    // 목록·검색 인덱스에 들어가는 텍스트는 비밀 값을 가린 뒤 저장
    const title = item.title ? redactSecrets(item.title) : null
    const first = item.firstMessage ? redactSecrets(item.firstMessage) : null
    this.db
      .prepare(
        `INSERT OR REPLACE INTO items (id,source,kind,native_id,project,branch,worktree,title,first_message,started_at,last_activity,models,status,message_count,file_path,extra)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        item.id,
        item.source,
        item.kind,
        item.nativeId,
        item.project ?? null,
        item.branch ?? null,
        item.worktree ?? null,
        title,
        first,
        item.startedAt ?? null,
        item.lastActivity ?? null,
        JSON.stringify(item.models ?? []),
        item.status ?? null,
        item.messageCount ?? null,
        item.filePath ?? null,
        item.extra ? JSON.stringify(item.extra) : null
      )
    this.db.prepare('DELETE FROM items_fts WHERE id = ?').run(item.id)
    const body = redactSecrets([title, first, item.project, item.branch, item.models.join(' '), searchText].filter(Boolean).join('\n'))
    this.db.prepare('INSERT INTO items_fts (id, body) VALUES (?, ?)').run(item.id, body)
  }

  private deleteWhere(sql: string, ...args: string[]): void {
    const ids = (this.db.prepare(`SELECT id FROM items WHERE ${sql}`).all(...args) as Row[]).map((r) => r.id as string)
    for (const id of ids) this.db.prepare('DELETE FROM items_fts WHERE id = ?').run(id)
    this.db.prepare(`DELETE FROM items WHERE ${sql}`).run(...args)
  }

  /** 파일 기반 소스 증분 갱신: 새 파일/바뀐 파일만 다시 파싱, 사라진 파일의 항목은 삭제 */
  refreshFileSource(src: FileSource, onProgress?: ProgressFn, concurrency = 4): Promise<RefreshReport> {
    return this.serial(async () => {
      const t0 = Date.now()
      const report: RefreshReport = { scanned: 0, updated: 0, removed: 0, skipped: 0, warnings: [], durationMs: 0 }
      const files = await src.listFiles()
      report.scanned = files.length
      const known = new Map(
        (this.db.prepare('SELECT path, mtime, size FROM files WHERE source = ?').all(src.source) as Row[]).map((r) => [r.path as string, { mtime: Number(r.mtime), size: Number(r.size) }])
      )
      const live = new Set(files.map((f) => f.path))
      for (const p of known.keys()) {
        if (live.has(p)) continue
        this.deleteWhere('file_path = ?', p)
        this.db.prepare('DELETE FROM files WHERE path = ?').run(p)
        report.removed++
      }
      const changed = files.filter((f) => {
        const k = known.get(f.path)
        return !k || k.mtime !== f.mtimeMs || k.size !== f.size
      })
      report.skipped = files.length - changed.length
      let done = 0
      onProgress?.({ source: src.source, done, total: changed.length })
      const queue = [...changed]
      const worker = async () => {
        for (let f = queue.shift(); f; f = queue.shift()) {
          try {
            const res = await src.parse(f)
            this.db.exec('BEGIN')
            try {
              this.deleteWhere('file_path = ?', f.path)
              for (const it of res.items) this.upsert(it.item, it.searchText)
              this.db.prepare('INSERT OR REPLACE INTO files (path, source, mtime, size, error) VALUES (?,?,?,?,NULL)').run(f.path, src.source, f.mtimeMs, f.size)
              this.db.exec('COMMIT')
            } catch (e) {
              this.db.exec('ROLLBACK')
              throw e
            }
            for (const w of res.warnings) report.warnings.push({ source: src.source, file: f.path, message: w })
            report.updated++
          } catch (e) {
            // 못 읽는 파일: 건너뛰고 경고. 파일이 바뀌기 전까지는 다시 시도하지 않음
            const msg = e instanceof Error ? e.message : String(e)
            report.warnings.push({ source: src.source, file: f.path, message: `읽지 못해 건너뜀: ${msg}` })
            this.db.prepare('INSERT OR REPLACE INTO files (path, source, mtime, size, error) VALUES (?,?,?,?,?)').run(f.path, src.source, f.mtimeMs, f.size, msg)
          }
          onProgress?.({ source: src.source, done: ++done, total: changed.length })
        }
      }
      await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker))
      // 이전에 실패했던 파일 경고는 계속 보여준다
      for (const r of this.db.prepare('SELECT path, error FROM files WHERE source = ? AND error IS NOT NULL').all(src.source) as Row[]) {
        if (!report.warnings.some((w) => w.file === r.path)) report.warnings.push({ source: src.source, file: r.path as string, message: `읽지 못해 건너뜀: ${r.error}` })
      }
      report.durationMs = Date.now() - t0
      return report
    })
  }

  /** 명령 기반 소스(orca, git, app): 매번 전체 교체 */
  replaceSource(source: ExplorerSource, result: CommandSourceResult, searchTexts: Record<string, string> = {}): Promise<RefreshReport> {
    return this.serial(async () => {
      const t0 = Date.now()
      this.db.exec('BEGIN')
      try {
        this.deleteWhere('source = ?', source)
        for (const it of result.items) this.upsert(it, searchTexts[it.id] ?? '')
        this.db.exec('COMMIT')
      } catch (e) {
        this.db.exec('ROLLBACK')
        throw e
      }
      return {
        scanned: result.items.length,
        updated: result.items.length,
        removed: 0,
        skipped: 0,
        warnings: result.warnings.map((message) => ({ source, message })),
        durationMs: Date.now() - t0
      }
    })
  }

  /** 파일 버전 기록을 지워 다음 갱신 때 전부 다시 읽게 함 */
  resetFiles(): void {
    this.db.exec('DELETE FROM files')
  }

  get(id: string): ExplorerItem | undefined {
    const r = this.db.prepare('SELECT * FROM items WHERE id = ?').get(id) as Row | undefined
    return r ? rowToItem(r) : undefined
  }

  count(source?: ExplorerSource): number {
    const r = (source ? this.db.prepare('SELECT COUNT(*) AS n FROM items WHERE source = ?').get(source) : this.db.prepare('SELECT COUNT(*) AS n FROM items').get()) as Row
    return Number(r.n)
  }

  /** 필터·검색 후 프로젝트 묶음 키를 붙여 반환 (최근 활동 순) */
  query(q: ExplorerQuery, enabled: ExplorerSource[]): ExplorerRow[] {
    const sources = (q.sources?.length ? q.sources : enabled).filter((s) => enabled.includes(s))
    if (!sources.length) return []
    const conds = [`items.source IN (${sources.map(() => '?').join(',')})`]
    const args: (string | number)[] = [...sources]
    if (q.since) {
      conds.push('COALESCE(items.last_activity, 0) >= ?')
      args.push(q.since)
    }
    let from = 'items'
    const text = q.text?.trim()
    if (text) {
      if ([...text].length >= 3) {
        // trigram FTS: 부분 문자열 검색 (한글 포함). 따옴표로 감싸 구문으로 처리
        from = 'items JOIN items_fts ON items_fts.id = items.id'
        conds.push('items_fts MATCH ?')
        args.push(`"${text.replace(/"/g, '""')}"`)
      } else {
        conds.push('(items.title LIKE ? OR items.first_message LIKE ? OR items.project LIKE ? OR items.branch LIKE ?)')
        const like = `%${text.replace(/[%_]/g, (m) => '\\' + m)}%`
        args.push(like, like, like, like)
      }
    }
    const rows = (
      this.db.prepare(`SELECT items.* FROM ${from} WHERE ${conds.join(' AND ')} ORDER BY COALESCE(items.last_activity, 0) DESC LIMIT ?`).all(...args, q.limit ?? 3000) as Row[]
    ).map(rowToItem)
    const groups = this.groupResolver()
    const out = rows.map((it) => ({ ...it, groupKey: groups(it) }))
    return q.project ? out.filter((r) => r.groupKey === q.project || (r.project ?? '').startsWith(q.project!)) : out
  }

  /** 프로젝트 목록 (필터 드롭다운용): 묶음 키별 항목 수 */
  projects(enabled: ExplorerSource[]): { key: string; count: number; last: number }[] {
    const m = new Map<string, { key: string; count: number; last: number }>()
    for (const r of this.query({ limit: 100000 }, enabled)) {
      const g = m.get(r.groupKey) ?? { key: r.groupKey, count: 0, last: 0 }
      g.count++
      g.last = Math.max(g.last, r.lastActivity ?? 0)
      m.set(r.groupKey, g)
    }
    return [...m.values()].sort((a, b) => b.last - a.last)
  }

  /**
   * 같은 저장소의 워크트리·세션을 한 묶음으로: git/Orca 워크트리 목록에서 "워크트리 경로 → 메인 워크트리 경로"를 만들고,
   * 각 항목의 프로젝트 경로가 속한(가장 긴 접두사) 워크트리의 메인 경로를 묶음 키로 쓴다.
   */
  groupResolver(): (it: ExplorerItem) => string {
    const map = new Map<string, string>()
    // 하위 폴더까지 묶는 건 브랜치가 있는 실제 git 워크트리만 (Orca의 "~" 같은 폴더형 워크스페이스는 정확히 같은 경로만)
    const prefixable = new Set<string>()
    for (const r of this.db.prepare(`SELECT worktree, branch, extra FROM items WHERE kind = 'worktree' AND worktree IS NOT NULL`).all() as Row[]) {
      const wt = r.worktree as string
      const extra = r.extra ? JSON.parse(r.extra as string) : {}
      const main = typeof extra.main === 'string' ? extra.main : wt
      if (!map.has(wt) || main !== wt) map.set(wt, main)
      if (r.branch) prefixable.add(wt)
    }
    const paths = [...map.keys()].sort((a, b) => b.length - a.length)
    return (it) => {
      const p = it.worktree ?? it.project
      if (!p) return '(경로 없음)'
      for (const wt of paths) {
        if (p === wt) return map.get(wt)!
        if (prefixable.has(wt) && p.startsWith(wt.endsWith('/') ? wt : wt + '/')) return map.get(wt)!
      }
      return p
    }
  }

  warningsForSource(source: ExplorerSource): ExplorerWarning[] {
    return (this.db.prepare('SELECT path, error FROM files WHERE source = ? AND error IS NOT NULL').all(source) as Row[]).map((r) => ({
      source,
      file: r.path as string,
      message: `읽지 못해 건너뜀: ${r.error}`
    }))
  }
}
