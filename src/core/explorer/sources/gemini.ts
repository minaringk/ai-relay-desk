// Gemini CLI 세션 파서 (읽기 전용): ~/.gemini/tmp/<프로젝트>/
//   .project_root            → 프로젝트 경로 (한 줄)
//   chats/session-*.jsonl    → 첫 줄 헤더 {sessionId, projectHash, startTime, lastUpdated, kind},
//                              이후 메시지 {id, timestamp, type:'user'|'gemini'|'info'|'error'|'warning', content, model?, toolCalls?}
//                              와 {$set:{lastUpdated,...}} 패치 줄
//   chats/session-*.json     → 예전 형식: {sessionId, startTime, lastUpdated, messages:[...]}
//   logs.json                → [{sessionId, messageId, type:'user', message, timestamp}] (사용자 입력만 — chats가 없는 세션용)
import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { clip, readJsonl, TextBudget, toMs } from '../jsonl'
import type { ExplorerItem, ExplorerMessage } from '../types'
import { briefJson, listDir, statAll, textOf, type FileEntry, type FileSource, type ParsedItem, type ParseResult } from './common'

type Obj = Record<string, any>

interface GeminiSession {
  sessionId?: string
  startTime?: string
  lastUpdated?: string
  kind?: string
  messages: Obj[]
}

function contentText(c: unknown): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : (p?.text ?? ''))).filter(Boolean).join('\n')
  return textOf(c)
}

async function projectPath(projectDir: string): Promise<string | undefined> {
  try {
    return (await readFile(join(projectDir, '.project_root'), 'utf8')).trim() || undefined
  } catch {
    return undefined
  }
}

async function readChatFile(path: string): Promise<{ s: GeminiSession; bad: number }> {
  if (path.endsWith('.json')) {
    const j = JSON.parse(await readFile(path, 'utf8')) as Obj
    return { s: { sessionId: j.sessionId, startTime: j.startTime, lastUpdated: j.lastUpdated, kind: j.kind, messages: Array.isArray(j.messages) ? j.messages : [] }, bad: 0 }
  }
  const s: GeminiSession = { messages: [] }
  let bad = 0
  let headerSeen = false
  for await (const r of readJsonl(path, { maxLineLength: 4_000_000 })) {
    if (r.bad) {
      bad++
      continue
    }
    const o = r.obj as Obj | undefined
    if (!o) continue
    if (!headerSeen && o.sessionId && !o.type) {
      Object.assign(s, { sessionId: o.sessionId, startTime: o.startTime, lastUpdated: o.lastUpdated, kind: o.kind })
      headerSeen = true
    } else if (o.$set && typeof o.$set === 'object') {
      if (o.$set.lastUpdated) s.lastUpdated = o.$set.lastUpdated
      if (Array.isArray(o.$set.messages)) s.messages = o.$set.messages
    } else if (o.type) s.messages.push(o)
  }
  return { s, bad }
}

function toItem(s: GeminiSession, project: string | undefined, filePath: string, mtime: number): ParsedItem | null {
  const search = new TextBudget()
  const models = new Set<string>()
  let first: string | undefined
  let count = 0
  let last = toMs(s.lastUpdated)
  for (const m of s.messages) {
    const t = contentText(m.content)
    const ts = toMs(m.timestamp)
    if (ts) last = Math.max(last ?? 0, ts)
    if (m.type === 'user' && t) {
      count++
      first ??= t
      search.add(t)
    } else if ((m.type === 'gemini' || m.type === 'model') && (t || m.toolCalls)) {
      count++
      if (m.model) models.add(String(m.model))
      search.add(t)
    }
  }
  if (!s.sessionId || !count) return null
  const item: ExplorerItem = {
    id: `gemini:${s.sessionId}`,
    source: 'gemini',
    kind: 'session',
    nativeId: s.sessionId,
    project,
    firstMessage: clip(first, 300),
    startedAt: toMs(s.startTime),
    lastActivity: last ?? mtime,
    models: [...models],
    messageCount: count,
    filePath,
    extra: s.kind && s.kind !== 'main' ? { kind: s.kind } : undefined
  }
  return { item, searchText: search.toString() }
}

/** 같은 프로젝트의 chats 파일에 들어 있는 세션 id (logs.json 중복 제거용) */
async function chatSessionIds(projectDir: string): Promise<Set<string>> {
  const ids = new Set<string>()
  for (const e of await listDir(join(projectDir, 'chats'))) {
    if (!e.isFile || !/^session-.*\.jsonl?$/.test(e.name)) continue
    try {
      const { s } = await readChatFile(join(projectDir, 'chats', e.name))
      if (s.sessionId) ids.add(s.sessionId)
    } catch {
      /* 못 읽는 파일은 parse에서 경고 */
    }
  }
  return ids
}

export function geminiSource(root: string): FileSource {
  return {
    source: 'gemini',
    root,
    async listFiles(): Promise<FileEntry[]> {
      const paths: string[] = []
      for (const proj of await listDir(root)) {
        if (!proj.isDir) continue
        const dir = join(root, proj.name)
        for (const e of await listDir(join(dir, 'chats'))) if (e.isFile && /^session-.*\.jsonl?$/.test(e.name)) paths.push(join(dir, 'chats', e.name))
        paths.push(join(dir, 'logs.json'))
      }
      return statAll(paths)
    },

    async parse(file: FileEntry): Promise<ParseResult> {
      const warnings: string[] = []
      if (basename(file.path) === 'logs.json') {
        const projectDir = dirname(file.path)
        const raw = JSON.parse(await readFile(file.path, 'utf8')) as unknown
        if (!Array.isArray(raw)) return { items: [], warnings: ['logs.json 형식이 배열이 아님'] }
        const exclude = await chatSessionIds(projectDir)
        const project = await projectPath(projectDir)
        const bySession = new Map<string, Obj[]>()
        for (const e of raw as Obj[]) {
          if (!e?.sessionId || exclude.has(e.sessionId)) continue
          const list = bySession.get(e.sessionId) ?? []
          list.push({ type: e.type === 'user' ? 'user' : e.type, content: e.message, timestamp: e.timestamp })
          bySession.set(e.sessionId, list)
        }
        const items: ParsedItem[] = []
        for (const [sessionId, messages] of bySession) {
          const it = toItem({ sessionId, messages, startTime: messages[0]?.timestamp }, project, file.path, file.mtimeMs)
          if (it) {
            it.item.extra = { ...it.item.extra, promptsOnly: true }
            items.push(it)
          }
        }
        return { items, warnings }
      }
      const { s, bad } = await readChatFile(file.path)
      if (bad) warnings.push(`${bad}줄을 해석하지 못해 건너뜀`)
      const it = toItem(s, await projectPath(dirname(dirname(file.path))), file.path, file.mtimeMs)
      return { items: it ? [it] : [], warnings }
    },

    async readMessages(item: ExplorerItem): Promise<ExplorerMessage[]> {
      if (!item.filePath) return []
      if (basename(item.filePath) === 'logs.json') {
        const raw = JSON.parse(await readFile(item.filePath, 'utf8')) as Obj[]
        return raw.filter((e) => e?.sessionId === item.nativeId).map((e) => ({ role: 'user' as const, text: String(e.message ?? ''), timestamp: toMs(e.timestamp) }))
      }
      const { s } = await readChatFile(item.filePath)
      const out: ExplorerMessage[] = []
      for (const m of s.messages) {
        const text = contentText(m.content)
        const timestamp = toMs(m.timestamp)
        if (m.type === 'user') out.push({ role: 'user', text, timestamp })
        else if (m.type === 'gemini' || m.type === 'model') {
          if (text) out.push({ role: 'assistant', text, timestamp, model: m.model })
          for (const c of Array.isArray(m.toolCalls) ? m.toolCalls : []) out.push({ role: 'tool', text: `🔧 ${c.name ?? c.displayName ?? 'tool'}(${briefJson(c.args)})`, timestamp })
        } else if (text) out.push({ role: 'system', text: `[${m.type}] ${text}`, timestamp })
      }
      return out
    }
  }
}

export const defaultGeminiRoot = (home: string) => join(home, '.gemini', 'tmp')
