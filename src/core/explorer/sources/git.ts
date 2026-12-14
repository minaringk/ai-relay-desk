// git 워크트리 소스: 설정한 루트 폴더 아래 저장소마다 `git worktree list --porcelain` (읽기 전용 명령만)
import { readFile, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { ExplorerItem } from '../types'
import { listDir } from './common'

export interface PorcelainWorktree {
  path: string
  head?: string
  branch?: string
  detached?: boolean
  bare?: boolean
  locked?: boolean
  prunable?: boolean
}

export function parseWorktreePorcelain(out: string): PorcelainWorktree[] {
  const list: PorcelainWorktree[] = []
  let cur: PorcelainWorktree | null = null
  for (const line of out.split('\n')) {
    if (!line.trim()) {
      if (cur) list.push(cur)
      cur = null
      continue
    }
    const sp = line.indexOf(' ')
    const key = sp < 0 ? line : line.slice(0, sp)
    const val = sp < 0 ? '' : line.slice(sp + 1)
    if (key === 'worktree') {
      if (cur) list.push(cur)
      cur = { path: val }
    } else if (!cur) continue
    else if (key === 'HEAD') cur.head = val
    else if (key === 'branch') cur.branch = val.replace(/^refs\/heads\//, '')
    else if (key === 'detached') cur.detached = true
    else if (key === 'bare') cur.bare = true
    else if (key === 'locked') cur.locked = true
    else if (key === 'prunable') cur.prunable = true
  }
  if (cur) list.push(cur)
  return list
}

export interface GitStatusSummary {
  branch?: string
  upstream?: string
  ahead: number
  behind: number
  staged: number
  modified: number
  untracked: number
  conflicted: number
  files: string[]
}

/** `git status --porcelain=v1 -b` 파싱 */
export function parseGitStatus(out: string): GitStatusSummary {
  const s: GitStatusSummary = { ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, conflicted: 0, files: [] }
  for (const line of out.split('\n')) {
    if (!line) continue
    if (line.startsWith('## ')) {
      const m = /^## (?:No commits yet on )?([^.\s]+)(?:\.\.\.(\S+))?(?: \[(.*)\])?/.exec(line)
      if (m) {
        s.branch = m[1]
        s.upstream = m[2]
        s.ahead = Number(/ahead (\d+)/.exec(m[3] ?? '')?.[1] ?? 0)
        s.behind = Number(/behind (\d+)/.exec(m[3] ?? '')?.[1] ?? 0)
      }
      continue
    }
    const x = line[0]
    const y = line[1]
    if (x === '?' && y === '?') s.untracked++
    else if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) s.conflicted++
    else {
      if (x !== ' ') s.staged++
      if (y !== ' ') s.modified++
    }
    if (s.files.length < 30) s.files.push(line)
  }
  return s
}

export function expandHome(p: string, home: string): string {
  return resolve(p.replace(/^~(?=$|\/)/, home))
}

const SKIP_DIRS = new Set(['node_modules', 'Library', '.Trash', 'venv', '.venv', '__pycache__', 'dist', 'build', 'out', 'release', 'target'])

/** 루트 아래 git 저장소(.git 폴더를 가진 메인 워크트리) 찾기. 저장소 안으로는 더 내려가지 않는다 */
export async function findRepos(root: string, maxDepth: number, depth = 0): Promise<string[]> {
  const entries = await listDir(root)
  if (entries.some((e) => e.name === '.git' && e.isDir)) return [root]
  if (depth >= maxDepth) return []
  const out: string[] = []
  for (const e of entries) {
    if (!e.isDir || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue
    out.push(...(await findRepos(join(root, e.name), maxDepth, depth + 1)))
  }
  return out
}

/** 워크트리의 마지막 활동 추정: 그 워크트리 gitdir의 index/HEAD 수정 시각 */
async function lastActivity(wtPath: string): Promise<number | undefined> {
  try {
    let gitdir = join(wtPath, '.git')
    const st = await stat(gitdir)
    if (st.isFile()) {
      const m = /gitdir:\s*(.+)/.exec(await readFile(gitdir, 'utf8'))
      if (m) gitdir = resolve(wtPath, m[1].trim())
    }
    const times = await Promise.all(['index', 'HEAD', 'logs/HEAD'].map((f) => stat(join(gitdir, f)).then((s) => s.mtimeMs).catch(() => 0)))
    const t = Math.max(...times)
    return t ? Math.floor(t) : undefined
  } catch {
    return undefined
  }
}

export type ExecText = (cmd: string, args: string[], cwd: string) => Promise<string>

export async function collectGit(roots: string[], maxDepth: number, exec: ExecText, home: string): Promise<{ items: ExplorerItem[]; warnings: string[] }> {
  const warnings: string[] = []
  const items: ExplorerItem[] = []
  const seen = new Set<string>()
  for (const r of roots) {
    const root = expandHome(r, home)
    for (const repo of await findRepos(root, maxDepth)) {
      let wts: PorcelainWorktree[]
      try {
        wts = parseWorktreePorcelain(await exec('git', ['worktree', 'list', '--porcelain'], repo))
      } catch (e) {
        warnings.push(`${repo}: git worktree list 실패 (${e instanceof Error ? e.message : String(e)})`)
        continue
      }
      const main = wts[0]?.path ?? repo
      for (const w of wts) {
        if (seen.has(w.path) || w.bare) continue
        seen.add(w.path)
        items.push({
          id: `git:${w.path}`,
          source: 'git',
          kind: 'worktree',
          nativeId: w.path,
          project: w.path,
          worktree: w.path,
          branch: w.branch ?? (w.detached ? `(detached ${w.head?.slice(0, 7) ?? ''})` : undefined),
          title: basename(w.path),
          lastActivity: await lastActivity(w.path),
          models: [],
          extra: { main, head: w.head, isMain: w.path === main, locked: w.locked, prunable: w.prunable }
        })
      }
    }
  }
  return { items, warnings }
}
