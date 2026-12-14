// 세션·워크트리 탐색기 호스트: 소스 수집/감시, 뷰어, 원래 도구에서 열기, 이어받기
// 다른 도구의 파일은 읽기만 한다. 실행하는 외부 명령도 조회(list/read/status)와 "열기"뿐이다.
import { BrowserWindow, shell } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, statSync, watch, type FSWatcher } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ExplorerIndex } from '../core/explorer/indexer'
import { redactSecrets } from '../core/explorer/redact'
import { claudeSource, defaultClaudeRoot } from '../core/explorer/sources/claude'
import { codexSource, defaultCodexRoot } from '../core/explorer/sources/codex'
import type { FileSource } from '../core/explorer/sources/common'
import { defaultGeminiRoot, geminiSource } from '../core/explorer/sources/gemini'
import { collectGit, parseGitStatus, type GitStatusSummary } from '../core/explorer/sources/git'
import { collectOrca, ORCA_BIN, parseOrcaRead } from '../core/explorer/sources/orca'
import { resumeCommand, terminalScript } from '../core/explorer/open'
import { mainRepoOf } from '../core/node/worktree'
import { buildImportTranscript, canTakeOver } from '../core/explorer/takeover'
import {
  EXPLORER_SOURCES,
  type ExplorerItem,
  type ExplorerMessage,
  type ExplorerQuery,
  type ExplorerRow,
  type ExplorerSource,
  type ExplorerWarning,
  type RefreshReport
} from '../core/explorer/types'
import type { FlowType, Task, TaskConfig } from '../core/types'
import type { EngineHost } from './engineHost'
import type { Services } from './services'

export interface SearchHit {
  item: ExplorerRow
  /** 본문에서 일치한 횟수 (0이면 제목·첫 메시지·폴더에서만 일치) */
  count: number
  matches: { role: ExplorerMessage['role']; timestamp?: number; before: string; match: string; after: string }[]
}

const FILE_SOURCES = ['claude', 'codex', 'gemini'] as const
type FileSourceName = (typeof FILE_SOURCES)[number]

function execText(cmd: string, args: string[], cwd?: string, timeout = 20_000): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { cwd, timeout, maxBuffer: 64 * 1024 * 1024, env: process.env }, (e, out, err) => (e ? reject(new Error((String(err || '').trim() || e.message).slice(0, 500))) : resolve(String(out))))
  )
}

async function execJson(cmd: string, args: string[]): Promise<unknown> {
  return JSON.parse(await execText(cmd, args))
}

const SAFE_ID = /^[A-Za-z0-9._:-]+$/

function isDir(p?: string): p is string {
  try {
    return !!p && statSync(p).isDirectory()
  } catch {
    return false
  }
}

export interface TakeoverInput {
  id: string
  flow: Extract<FlowType, 'relay' | 'crosscheck'>
  workerChain: string[]
  reviewerChain?: string[]
  instruction: string
  /** 작업 폴더 지정 (없으면 세션의 프로젝트 폴더, 빈 문자열이면 작업 폴더 없이) */
  workdir?: string
}

export class ExplorerHost {
  readonly index: ExplorerIndex
  private home = homedir()
  private watchers: FSWatcher[] = []
  private timers = new Map<string, NodeJS.Timeout>()
  private lastWarnings = new Map<ExplorerSource, ExplorerWarning[]>()
  private lastRefresh = 0
  private refreshing: Promise<unknown> | null = null

  constructor(
    private s: Services,
    private engine: EngineHost
  ) {
    this.index = new ExplorerIndex(join(s.dataDir, 'explorer.sqlite'))
    // 앱 Task가 바뀌면 탐색기의 "앱" 소스도 갱신
    this.engine.onTaskChange = () => this.debounce('app', () => this.refreshApp(), 1500)
  }

  private settings() {
    return this.s.settings.get().explorer
  }

  enabledSources(): ExplorerSource[] {
    const src = this.settings().sources
    return EXPLORER_SOURCES.filter((x) => src[x] && (x !== 'orca' || existsSync(ORCA_BIN)))
  }

  private fileSource(name: FileSourceName): FileSource {
    switch (name) {
      case 'claude':
        return claudeSource(defaultClaudeRoot(this.home))
      case 'codex':
        return codexSource(defaultCodexRoot(this.home))
      case 'gemini':
        return geminiSource(defaultGeminiRoot(this.home))
    }
  }

  private emit(payload: unknown): void {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('explorer:event', payload)
  }

  status() {
    return {
      enabled: this.enabledSources(),
      orcaInstalled: existsSync(ORCA_BIN),
      roots: { claude: defaultClaudeRoot(this.home), codex: defaultCodexRoot(this.home), gemini: defaultGeminiRoot(this.home) },
      lastRefresh: this.lastRefresh,
      refreshing: !!this.refreshing,
      warnings: [...this.lastWarnings.values()].flat(),
      counts: Object.fromEntries(EXPLORER_SOURCES.map((x) => [x, this.index.count(x)]))
    }
  }

  /** 켜진 소스(또는 지정한 소스)를 갱신. 동시에 한 번만 돈다 */
  refresh(only?: ExplorerSource[]): Promise<Record<string, RefreshReport>> {
    if (this.refreshing && !only) return this.refreshing as Promise<Record<string, RefreshReport>>
    const run = (async () => {
      const targets = (only ?? this.enabledSources()).filter((x) => this.enabledSources().includes(x))
      const reports: Record<string, RefreshReport> = {}
      this.emit({ type: 'refresh-start', sources: targets })
      for (const name of targets) {
        try {
          if ((FILE_SOURCES as readonly string[]).includes(name)) {
            reports[name] = await this.index.refreshFileSource(this.fileSource(name as FileSourceName), (p) => this.emit({ type: 'progress', ...p }))
          } else if (name === 'orca') {
            reports[name] = await this.index.replaceSource('orca', await collectOrca(execJson))
          } else if (name === 'git') {
            const st = this.settings()
            reports[name] = await this.index.replaceSource('git', await collectGit(st.gitRoots, st.gitScanDepth, (c, a, cwd) => execText(c, a, cwd, 10_000), this.home))
          } else if (name === 'app') {
            reports[name] = await this.refreshApp()
          }
          this.lastWarnings.set(name, reports[name].warnings)
        } catch (e) {
          const w = { source: name, message: `수집 실패: ${e instanceof Error ? e.message : String(e)}` }
          this.lastWarnings.set(name, [w])
        }
      }
      this.lastRefresh = Date.now()
      this.emit({ type: 'refreshed', reports: Object.fromEntries(Object.entries(reports).map(([k, r]) => [k, { ...r, warnings: r.warnings.length }])) })
      return reports
    })()
    if (!only) this.refreshing = run.finally(() => (this.refreshing = null))
    return run
  }

  private refreshApp(): Promise<RefreshReport> {
    const tasks = this.engine.store.listTasks()
    const items: ExplorerItem[] = tasks.map((t: Task) => ({
      id: `app:${t.id}`,
      source: 'app',
      kind: 'task',
      nativeId: t.id,
      project: t.workdir,
      title: t.title,
      firstMessage: t.goal.slice(0, 300),
      startedAt: t.createdAt,
      lastActivity: t.updatedAt,
      models: [...new Set(Object.values(t.config.roles).flatMap((r) => r?.chain ?? []).concat(t.config.panelModels ?? []))],
      status: t.status === 'running' ? 'running' : t.status === 'done' ? 'done' : t.status === 'error' ? 'error' : 'idle',
      extra: { flow: t.config.flow }
    }))
    const texts = Object.fromEntries(tasks.map((t) => [`app:${t.id}`, `${t.goal}\n${t.ledger}`]))
    const p = this.index.replaceSource('app', { items, warnings: [] }, texts)
    void p.then(() => this.emit({ type: 'updated', source: 'app' }))
    return p
  }

  private debounce(key: string, fn: () => unknown, ms: number): void {
    clearTimeout(this.timers.get(key))
    this.timers.set(key, setTimeout(() => void fn(), ms))
  }

  /** 세션 폴더 변경 감시 (macOS recursive fs.watch). 변경 시 그 소스만 증분 갱신 */
  startWatch(): void {
    this.stopWatch()
    if (!this.settings().watch) return
    for (const name of FILE_SOURCES) {
      if (!this.enabledSources().includes(name)) continue
      const root = this.fileSource(name).root
      if (!isDir(root)) continue
      try {
        const w = watch(root, { recursive: true, persistent: false }, () =>
          this.debounce(name, async () => {
            await this.index.refreshFileSource(this.fileSource(name)).then((r) => this.lastWarnings.set(name, r.warnings))
            this.emit({ type: 'updated', source: name })
          }, 4000)
        )
        w.on('error', () => w.close())
        this.watchers.push(w)
      } catch {
        /* 감시 실패 시 새로고침 버튼으로만 */
      }
    }
  }

  stopWatch(): void {
    for (const w of this.watchers) w.close()
    this.watchers = []
  }

  list(q: ExplorerQuery) {
    return { rows: this.index.query(q, this.enabledSources()), projects: this.index.projects(this.enabledSources()) }
  }

  /**
   * 세션 본문 전체 검색 (읽기 전용). 원본 파일을 먼저 문자열로 훑어 후보를 거르고, 후보만 대화로 풀어서
   * 일치한 메시지 주변을 잘라 보여 준다. 비밀 값은 가린다. 최근 활동 순, 최대 limit개.
   */
  async search(input: { text: string; sources?: ExplorerSource[]; project?: string; limit?: number }): Promise<{ hits: SearchHit[]; scanned: number; truncated: boolean; ms: number }> {
    const t0 = Date.now()
    const text = String(input.text ?? '').trim()
    if ([...text].length < 2) throw new Error('두 글자 이상 입력하세요.')
    const needle = text.toLowerCase()
    const limit = Math.min(Math.max(input.limit ?? 40, 1), 200)
    const rows = this.index.query({ sources: input.sources, project: input.project, limit: 5000 }, this.enabledSources()).filter((r) => r.kind === 'session' || r.kind === 'agent' || r.kind === 'task')
    const hits: SearchHit[] = []
    let scanned = 0
    let truncated = false
    for (const item of rows) {
      if (hits.length >= limit || Date.now() - t0 > 15_000) {
        truncated = true
        break
      }
      scanned++
      const meta = [item.title, item.firstMessage, item.project, item.branch].filter(Boolean).join('\n').toLowerCase()
      let messages: ExplorerMessage[] = []
      try {
        if ((FILE_SOURCES as readonly string[]).includes(item.source)) {
          if (!item.filePath || !existsSync(item.filePath)) continue
          if (statSync(item.filePath).size > 200 * 1024 * 1024) continue
          const raw = (await readFile(item.filePath, 'utf8')).toLowerCase()
          if (!raw.includes(needle) && !meta.includes(needle)) continue
          messages = await this.fileSource(item.source as FileSourceName).readMessages(item)
        } else if (item.source === 'app') {
          messages = this.engine.store.listItems(item.nativeId).map((i) => ({ role: i.kind === 'user' ? 'user' : i.kind === 'assistant' ? 'assistant' : 'system', text: i.content, timestamp: i.createdAt, model: i.model }))
        } else if (!meta.includes(needle)) continue // Orca 에이전트: 본문 조회가 느려서 제목·첫 메시지만
      } catch {
        continue
      }
      const matches: SearchHit['matches'] = []
      let count = 0
      for (const m of messages) {
        const low = m.text.toLowerCase()
        let i = low.indexOf(needle)
        if (i < 0) continue
        while (i >= 0) {
          count++
          if (matches.length < 3) {
            const s = Math.max(0, i - 70)
            const e = Math.min(m.text.length, i + needle.length + 110)
            matches.push({ role: m.role, timestamp: m.timestamp, before: (s > 0 ? '…' : '') + m.text.slice(s, i), match: m.text.slice(i, i + needle.length), after: m.text.slice(i + needle.length, e) + (e < m.text.length ? '…' : '') })
          }
          i = low.indexOf(needle, i + needle.length)
        }
      }
      if (!count && !meta.includes(needle)) continue
      hits.push({
        item,
        count,
        matches: matches.map((m) => ({ ...m, before: redactSecrets(m.before).replace(/\s+/g, ' '), match: m.match, after: redactSecrets(m.after).replace(/\s+/g, ' ') }))
      })
    }
    return { hits, scanned, truncated, ms: Date.now() - t0 }
  }

  /** 읽기 전용 뷰어: 대화 본문 (비밀 값은 가린 뒤 렌더러로) */
  async messages(id: string): Promise<{ item: ExplorerItem; messages: ExplorerMessage[]; note?: string }> {
    const item = this.mustItem(id)
    let messages: ExplorerMessage[] = []
    let note: string | undefined
    if ((FILE_SOURCES as readonly string[]).includes(item.source)) {
      if (!item.filePath || !existsSync(item.filePath)) throw new Error('원본 파일이 없습니다. 새로고침해 주세요.')
      messages = await this.fileSource(item.source as FileSourceName).readMessages(item)
      if (item.extra?.promptsOnly) note = 'Gemini logs.json에는 사용자 입력만 기록되어 있습니다.'
    } else if (item.source === 'orca' && item.kind === 'agent') {
      if (!SAFE_ID.test(item.nativeId)) throw new Error('잘못된 세션 id')
      messages = parseOrcaRead(await execJson(ORCA_BIN, ['agent', 'read', item.nativeId, '--limit', '100', '--json']))
      note = 'Orca는 최근 100개 항목까지만 보여줍니다.'
    } else if (item.source === 'app') {
      messages = this.engine.store.listItems(item.nativeId).map((i) => ({
        role: i.kind === 'user' ? 'user' : i.kind === 'assistant' ? 'assistant' : i.kind === 'command' ? 'tool' : 'system',
        text: i.content,
        timestamp: i.createdAt,
        model: i.model
      }))
    }
    return { item, note, messages: messages.map((m) => ({ ...m, text: redactSecrets(m.text) })) }
  }

  async gitStatus(id: string): Promise<GitStatusSummary & { path: string }> {
    const item = this.mustItem(id)
    const p = item.worktree ?? item.project
    if (!isDir(p)) throw new Error('폴더가 없습니다.')
    return { path: p, ...parseGitStatus(await execText('git', ['status', '--porcelain=v1', '-b'], p, 10_000)) }
  }

  /** "원래 도구에서 열기" */
  async openOriginal(id: string): Promise<string> {
    const item = this.mustItem(id)
    const cwd = isDir(item.project) ? item.project : this.home
    if (item.source === 'orca') {
      const path = item.worktree ?? item.project
      if (path) await execText(ORCA_BIN, ['worktree', 'activate', '--worktree', `path:${path}`, '--json']).catch(() => '')
      await execText('open', ['-a', 'Orca'])
      return 'Orca에서 열었습니다.'
    }
    const cmd = resumeCommand(item)
    if (!cmd) throw new Error('이 항목은 원래 도구에서 다시 열 수 없습니다.')
    await this.openTerminal(cwd, cmd)
    return `${this.settings().terminalApp}에서 실행했습니다.`
  }

  async openFolder(id: string, how: 'finder' | 'editor' | 'terminal' | 'orca'): Promise<string | void> {
    const item = this.mustItem(id)
    const p = item.worktree ?? item.project
    if (!isDir(p)) throw new Error('폴더가 없습니다.')
    if (how === 'orca') return this.openInOrca(p!)
    if (how === 'finder') {
      const err = await shell.openPath(p)
      if (err) throw new Error(err)
    } else if (how === 'editor') await execText('open', ['-a', this.settings().editorApp, p])
    else await this.openTerminal(p, '')
  }

  /** 작업 폴더(워크트리) 열기: Finder / 에디터 / 터미널 / Orca */
  async openTaskFolder(taskId: string, how: 'finder' | 'editor' | 'terminal' | 'orca'): Promise<string> {
    const t = this.engine.store.getTask(taskId)
    const p = t?.worktree && !t.worktree.removedAt ? t.workdir ?? t.worktree.path : t?.workdir
    if (!p || !isDir(p)) throw new Error('작업 폴더가 없습니다.')
    if (how === 'orca') return this.openInOrca(p)
    if (how === 'finder') {
      const err = await shell.openPath(p)
      if (err) throw new Error(err)
    } else if (how === 'editor') await execText('open', ['-a', this.settings().editorApp, p])
    else await this.openTerminal(p, '')
    return ''
  }

  /**
   * Orca에서 열기: 저장소를 Orca에 등록(이미 있으면 무시)하고 그 폴더(워크트리)에 터미널을 연다.
   * git이 아닌 폴더는 폴더 프로젝트로 등록한다. Orca가 꺼져 있으면 켜고 한 번 더 시도한다.
   */
  async openInOrca(path: string): Promise<string> {
    if (!existsSync(ORCA_BIN)) throw new Error('Orca가 설치되어 있지 않습니다 (/Applications/Orca.app).')
    const main = await mainRepoOf(path)
    const add = () => execText(ORCA_BIN, ['repo', 'add', '--path', main ?? path, ...(main ? [] : ['--kind', 'folder']), '--json'], undefined, 30_000).catch(() => '')
    const open = () => execText(ORCA_BIN, ['terminal', 'create', '--worktree', `path:${path}`, '--title', 'Relay Desk', '--focus', '--json'], undefined, 30_000)
    try {
      await add()
      await open()
    } catch {
      await execText(ORCA_BIN, ['open'], undefined, 60_000).catch(() => '')
      await add()
      try {
        await open()
      } catch (e) {
        // 터미널을 못 열어도 워크트리는 보여 준다
        await execText(ORCA_BIN, ['worktree', 'activate', '--worktree', `path:${path}`, '--json']).catch(() => '')
        await execText('open', ['-a', 'Orca'])
        return `Orca를 열었습니다. 터미널은 열지 못했습니다: ${String((e as Error).message).slice(0, 200)}`
      }
    }
    return 'Orca에서 열었습니다.'
  }

  async openTerminal(cwd: string, command: string): Promise<void> {
    await execText('osascript', ['-e', terminalScript(this.settings().terminalApp, cwd, command)])
  }

  /** "이 세션 이어받기": 대화를 기록으로 넣은 새 Task를 만들고, 고른 모델이 요약(Ledger) → 이어서 작업 */
  async takeover(input: TakeoverInput): Promise<Task> {
    const { item, messages } = await this.messages(input.id)
    if (!canTakeOver(item)) throw new Error('대화가 있는 세션만 이어받을 수 있습니다.')
    const workerChain = input.workerChain.filter(Boolean)
    if (!workerChain.length) throw new Error('이어받을 모델을 선택하세요.')
    const config: TaskConfig = {
      flow: input.flow,
      roles: { worker: { chain: workerChain }, ...(input.flow === 'crosscheck' ? { reviewer: { chain: (input.reviewerChain ?? []).filter(Boolean) } } : {}) },
      maxRounds: 3
    }
    const label = item.title || item.firstMessage || item.nativeId
    const task = this.engine.engine.importSession({
      title: `↪ ${label}`.slice(0, 80),
      goal: item.title || item.firstMessage || `${item.source} 세션 이어서 진행`,
      workdir: input.workdir !== undefined ? (isDir(input.workdir) ? input.workdir : undefined) : isDir(item.project) ? item.project : undefined,
      config,
      from: `${item.source}:${item.nativeId.slice(0, 13)}`,
      transcript: buildImportTranscript(item, messages),
      meta: { explorerId: item.id, source: item.source, nativeId: item.nativeId }
    })
    void this.engine.engine.send(task.id, input.instruction.trim() || '가져온 세션의 남은 일을 이어서 진행해줘.').catch(() => undefined)
    return task
  }

  clearCache(): Promise<Record<string, RefreshReport>> {
    for (const src of EXPLORER_SOURCES) void this.index.replaceSource(src, { items: [], warnings: [] })
    this.index.resetFiles()
    return this.refresh()
  }

  private mustItem(id: string): ExplorerItem {
    const it = this.index.get(id)
    if (!it) throw new Error('항목을 찾을 수 없습니다. 새로고침해 주세요.')
    return it
  }
}
