// 하네스(읽기 전용) 폴더 지키기: 모델 호출 전후로 폴더 상태를 비교해, 그 사이에 바뀐 곳을 찾아 되돌린다.
// git 저장소면 호출 전에 깨끗했던 파일만 되돌린다(커밋 기준으로 복원, 새로 생긴 파일은 지움).
// 호출 전부터 사용자가 고치던 파일이나 git이 아닌 폴더는 되돌릴 기준이 없으므로 알리기만 한다.
import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

export interface FolderSnapshot {
  dir: string
  git: boolean
  /** 경로 → 상태 서명 (git: 상태코드|mtime|크기, 일반 폴더: mtime|크기) */
  entries: Map<string, string>
}

export interface GuardResult {
  changed: string[]
  restored: string[]
  kept: string[]
}

const SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.next', 'dist', 'build', 'out', '.gradle', 'target'])
const MAX_FILES = 20_000

const git = (dir: string, args: string[]) =>
  new Promise<string>((res, rej) => execFile('git', ['-C', dir, ...args], { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 }, (e, o) => (e ? rej(e) : res(String(o)))))

const sig = (abs: string) => {
  try {
    const st = statSync(abs)
    return `${Math.floor(st.mtimeMs)}|${st.size}`
  } catch {
    return 'gone'
  }
}

async function isGitRoot(dir: string): Promise<boolean> {
  try {
    const top = (await git(dir, ['rev-parse', '--show-toplevel'])).trim()
    // /var ↔ /private/var 같은 심볼릭 링크 차이를 없애고 비교
    return realpathSync(top) === realpathSync(dir)
  } catch {
    return false
  }
}

/** git status --porcelain -z → [상태, 경로] (이름 바꾸기는 새 경로) */
function parsePorcelain(out: string): [string, string][] {
  const parts = out.split('\0')
  const res: [string, string][] = []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (p.length < 4) continue
    const code = p.slice(0, 2)
    res.push([code, p.slice(3)])
    if (code[0] === 'R' || code[0] === 'C') i++ // 다음 칸은 원래 경로
  }
  return res
}

function walk(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const stack = [dir]
  while (stack.length && out.size < MAX_FILES) {
    const d = stack.pop()!
    let names: string[]
    try {
      names = readdirSync(d)
    } catch {
      continue
    }
    for (const n of names) {
      if (SKIP.has(n)) continue
      const abs = join(d, n)
      let st
      try {
        st = lstatSync(abs)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) stack.push(abs)
      else if (st.isFile()) out.set(relative(dir, abs), `${Math.floor(st.mtimeMs)}|${st.size}`)
    }
  }
  return out
}

export async function snapshotFolder(dir: string): Promise<FolderSnapshot> {
  if (await isGitRoot(dir)) {
    const entries = new Map<string, string>()
    for (const [code, p] of parsePorcelain(await git(dir, ['status', '--porcelain=v1', '-uall', '-z']))) entries.set(p, `${code}|${sig(join(dir, p))}`)
    return { dir, git: true, entries }
  }
  return { dir, git: false, entries: walk(dir) }
}

/** 호출 전 상태와 비교해 바뀐 곳을 찾고, 되돌릴 수 있으면 되돌린다 */
export async function checkFolder(before: FolderSnapshot, restore = true): Promise<GuardResult> {
  const after = await snapshotFolder(before.dir)
  const changed = new Set<string>()
  for (const [p, v] of after.entries) if (before.entries.get(p) !== v) changed.add(p)
  for (const p of before.entries.keys()) if (!after.entries.has(p)) changed.add(p)
  const list = [...changed].sort()
  if (!list.length || !before.git || !restore) return { changed: list, restored: [], kept: before.git && restore ? [] : list }
  const restored: string[] = []
  const kept: string[] = []
  const root = resolve(before.dir)
  const toRestore: string[] = []
  for (const p of list) {
    const abs = resolve(root, p)
    if (abs !== root && !abs.startsWith(root + sep)) continue
    // 호출 전부터 고치던 파일은 되돌릴 기준이 없음
    if (before.entries.has(p)) {
      kept.push(p)
      continue
    }
    const now = after.entries.get(p)
    if (now?.startsWith('??')) {
      // 호출 중에 새로 생긴 파일 → 지움
      try {
        if (existsSync(abs)) rmSync(abs, { force: true })
        restored.push(p)
      } catch {
        kept.push(p)
      }
    } else toRestore.push(p)
  }
  if (toRestore.length) {
    try {
      await git(before.dir, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...toRestore])
      restored.push(...toRestore)
    } catch {
      kept.push(...toRestore)
    }
  }
  return { changed: list, restored: restored.sort(), kept: kept.sort() }
}
