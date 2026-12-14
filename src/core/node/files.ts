// 작업 폴더(워크트리)의 파일 찾기·읽기·저장. 경로는 작업 폴더 안으로만 (심볼릭 링크까지 풀어서 확인).
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, normalize, relative } from 'node:path'
import { isInside } from './shell'

const MAX_READ = 2 * 1024 * 1024
const MAX_LIST = 20_000
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'out', 'build', 'release', '.next', '.venv', '__pycache__'])

const git = (cwd: string, args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((r) => execFile('git', ['-c', 'core.quotepath=off', ...args], { cwd, timeout: 20_000, maxBuffer: 50 * 1024 * 1024 }, (e, out) => r({ ok: !e, out: String(out ?? '') })))

/** 작업 폴더 안의 상대 경로를 검증해 절대 경로로 */
export function safePath(dir: string, rel: string): string {
  if (!rel || isAbsolute(rel) || normalize(rel).split(/[\\/]/).includes('..')) throw new Error('잘못된 파일 경로')
  const abs = join(dir, rel)
  if (!isInside(dir, existsSync(abs) ? abs : join(abs, '..'))) throw new Error('작업 폴더 밖의 파일입니다.')
  return abs
}

/** 파일 목록: git 저장소면 추적 중 + 새 파일(.gitignore 제외), 아니면 폴더를 훑는다 */
export async function listFiles(dir: string): Promise<string[]> {
  const [tracked, others] = await Promise.all([git(dir, ['ls-files']), git(dir, ['ls-files', '--others', '--exclude-standard'])])
  if (tracked.ok) return [...new Set([...tracked.out.split('\n'), ...others.out.split('\n')].filter(Boolean))].slice(0, MAX_LIST).sort()
  const out: string[] = []
  const walk = (d: string, depth: number) => {
    if (out.length >= MAX_LIST || depth > 12) return
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') && e.name !== '.github') continue
      const p = join(d, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p, depth + 1)
      } else if (e.isFile()) out.push(relative(dir, p))
    }
  }
  walk(dir, 0)
  return out.sort()
}

/** 이름 일부로 찾기 (경로 끝 쪽 일치를 앞에) */
export function filterFiles(files: string[], query: string, limit = 300): string[] {
  const q = query.trim().toLowerCase()
  if (!q) return files.slice(0, limit)
  const parts = q.split(/\s+/)
  return files
    .filter((f) => parts.every((p) => f.toLowerCase().includes(p)))
    .sort((a, b) => Number(!a.toLowerCase().split('/').pop()!.includes(parts[0])) - Number(!b.toLowerCase().split('/').pop()!.includes(parts[0])) || a.length - b.length)
    .slice(0, limit)
}

export function readText(dir: string, rel: string): { content: string; size: number; binary: boolean; truncated: boolean } {
  const abs = safePath(dir, rel)
  const st = statSync(abs)
  if (!st.isFile()) throw new Error('파일이 아닙니다.')
  const buf = readFileSync(abs).subarray(0, MAX_READ)
  const binary = buf.subarray(0, 8000).includes(0)
  return { content: binary ? '' : buf.toString('utf8'), size: st.size, binary, truncated: st.size > MAX_READ }
}

/** 기존 텍스트 파일만 덮어쓴다 (새 파일 만들기·이진 파일·잘린 파일은 거부) */
export function writeText(dir: string, rel: string, content: string): void {
  const abs = safePath(dir, rel)
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error('있는 파일만 저장할 수 있습니다.')
  const cur = readText(dir, rel)
  if (cur.binary) throw new Error('이진 파일은 편집할 수 없습니다.')
  if (cur.truncated) throw new Error('너무 큰 파일은 편집할 수 없습니다.')
  if (Buffer.byteLength(content) > MAX_READ) throw new Error('내용이 너무 큽니다.')
  writeFileSync(abs, content)
}
