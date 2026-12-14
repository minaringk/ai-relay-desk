// 파일 기반 소스 공통 인터페이스. 모든 소스는 읽기 전용이다 (쓰기/삭제 API를 import하지 않는다).
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExplorerItem, ExplorerMessage, ExplorerSource } from '../types'

export interface FileEntry {
  path: string
  mtimeMs: number
  size: number
}

export interface ParsedItem {
  item: ExplorerItem
  /** 검색 인덱스용 텍스트 (가림 처리 전) */
  searchText: string
}

export interface ParseResult {
  items: ParsedItem[]
  /** 파일은 읽었지만 일부 줄을 해석하지 못한 경우 등 */
  warnings: string[]
}

export interface FileSource {
  source: ExplorerSource
  /** 감시할 루트 폴더 */
  root: string
  listFiles(): Promise<FileEntry[]>
  parse(file: FileEntry): Promise<ParseResult>
  readMessages(item: ExplorerItem): Promise<ExplorerMessage[]>
}

export async function statEntry(path: string): Promise<FileEntry | null> {
  try {
    const s = await stat(path)
    return s.isFile() ? { path, mtimeMs: Math.floor(s.mtimeMs), size: s.size } : null
  } catch {
    return null
  }
}

export async function listDir(dir: string): Promise<{ name: string; isDir: boolean; isFile: boolean }[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).map((d) => ({ name: d.name, isDir: d.isDirectory(), isFile: d.isFile() }))
  } catch {
    return []
  }
}

/** dir 아래(최대 depth 단계)에서 조건에 맞는 파일을 찾는다 */
export async function findFiles(dir: string, match: (name: string, depth: number) => boolean, maxDepth: number, depth = 0): Promise<string[]> {
  const out: string[] = []
  for (const e of await listDir(dir)) {
    const p = join(dir, e.name)
    if (e.isFile && match(e.name, depth)) out.push(p)
    else if (e.isDir && depth < maxDepth) out.push(...(await findFiles(p, match, maxDepth, depth + 1)))
  }
  return out
}

export async function statAll(paths: string[]): Promise<FileEntry[]> {
  const out: FileEntry[] = []
  for (const p of paths) {
    const e = await statEntry(p)
    if (e) out.push(e)
  }
  return out
}

/** content가 문자열이거나 {type:'text', text} 블록 배열인 경우 텍스트만 모은다 */
export function textOf(content: unknown, textTypes = ['text', 'input_text', 'output_text']): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b && typeof b === 'object' && (textTypes.includes((b as { type?: string }).type ?? '') || (!('type' in b) && 'text' in b)))
    .map((b) => String((b as { text?: unknown }).text ?? ''))
    .join('\n')
}

export function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + `\n…(${s.length - n}자 생략)` : s
}

export function briefJson(v: unknown, n = 300): string {
  try {
    const s = typeof v === 'string' ? v : JSON.stringify(v)
    return s.length > n ? s.slice(0, n) + '…' : s
  } catch {
    return ''
  }
}
