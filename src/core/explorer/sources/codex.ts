// Codex 세션 파서: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl (읽기 전용)
// 줄 형식(현재): {timestamp, type, payload}
//   type=session_meta → payload {id, cwd, timestamp, git?{branch}}
//   type=turn_context → payload {model, cwd}
//   type=response_item → payload {type:'message', role:'user'|'assistant'|'developer', content:[{type:'input_text'|'output_text', text}]}
//                        payload {type:'function_call', name, arguments} / {type:'function_call_output', output}
//   type=event_msg     → payload {type:'user_message', message} / {type:'task_started'|'task_complete'|'turn_aborted'}
// 예전 형식(래퍼 없이 {type:'message', role, content} 줄)도 읽는다.
import { basename, join } from 'node:path'
import { clip, readJsonl, TextBudget, toMs } from '../jsonl'
import type { ExplorerItem, ExplorerMessage, ExplorerStatus } from '../types'
import { briefJson, findFiles, statAll, textOf, truncate, type FileEntry, type FileSource, type ParseResult } from './common'

type Obj = Record<string, any>

/** Codex가 user 역할로 끼워 넣는 지침/환경 블록 */
export function isInjectedCodexText(t: string): boolean {
  const s = t.trimStart()
  return !s || s.startsWith('<') || s.startsWith('# AGENTS.md') || s.startsWith('## My request for Codex')
}

/** 래퍼 유무와 관계없이 (종류, 본문) 형태로 정규화 */
function unwrap(o: Obj): { kind: string; p: Obj } {
  if (o.payload && typeof o.payload === 'object' && typeof o.type === 'string') return { kind: o.type, p: o.payload }
  // 예전 형식: 줄 자체가 response item, 첫 줄은 {id, timestamp, instructions}
  if (o.type === 'message' || o.type === 'function_call' || o.type === 'function_call_output' || o.type === 'reasoning') return { kind: 'response_item', p: o }
  if (o.id && o.timestamp && !o.type) return { kind: 'session_meta', p: o }
  return { kind: String(o.type ?? ''), p: o }
}

function messageText(p: Obj): string {
  return textOf(p.content, ['input_text', 'output_text', 'text'])
}

const RUNNING_WINDOW_MS = 15 * 60_000

export function codexSource(root: string, now: () => number = Date.now): FileSource {
  return {
    source: 'codex',
    root,
    async listFiles(): Promise<FileEntry[]> {
      return statAll(await findFiles(root, (n) => n.endsWith('.jsonl'), 4))
    },

    async parse(file: FileEntry): Promise<ParseResult> {
      const warnings: string[] = []
      const search = new TextBudget()
      const models = new Set<string>()
      const idFromName = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(basename(file.path))?.[1]
      let id = idFromName
      let cwd: string | undefined
      let branch: string | undefined
      let start: number | undefined
      let last: number | undefined
      let firstFromEvent: string | undefined
      let firstFromItem: string | undefined
      let userCount = 0
      let assistantCount = 0
      let eventUsers = 0
      let lastTurnEvent: string | undefined
      let bad = 0
      for await (const r of readJsonl(file.path, { maxLineLength: 1_000_000 })) {
        if (r.bad) {
          bad++
          continue
        }
        if (!r.obj) continue
        const { kind, p } = unwrap(r.obj as Obj)
        const ts = toMs((r.obj as Obj).timestamp ?? p.timestamp)
        if (ts) {
          start = start == null ? ts : Math.min(start, ts)
          last = last == null ? ts : Math.max(last, ts)
        }
        if (kind === 'session_meta') {
          id = String(p.id ?? p.session_id ?? id ?? '')
          cwd = p.cwd ?? cwd
          branch = p.git?.branch ?? branch
        } else if (kind === 'turn_context') {
          if (p.model) models.add(String(p.model))
          cwd = p.cwd ?? cwd
        } else if (kind === 'event_msg') {
          if (p.type === 'user_message' && typeof p.message === 'string' && !isInjectedCodexText(p.message)) {
            eventUsers++
            firstFromEvent ??= p.message
          }
          if (p.type === 'task_started' || p.type === 'task_complete' || p.type === 'turn_aborted') lastTurnEvent = p.type
        } else if (kind === 'response_item' && p.type === 'message') {
          const t = messageText(p)
          if (p.role === 'user' && !isInjectedCodexText(t)) {
            userCount++
            firstFromItem ??= t
            search.add(t)
          } else if (p.role === 'assistant' && t) {
            assistantCount++
            search.add(t)
          }
        }
      }
      if (bad) warnings.push(`${bad}줄을 해석하지 못해 건너뜀`)
      if (!id) return { items: [], warnings: [...warnings, '세션 id를 찾지 못함'] }
      const first = firstFromEvent ?? firstFromItem
      if (!first && !assistantCount) return { items: [], warnings }
      let status: ExplorerStatus | undefined
      if (lastTurnEvent === 'task_complete') status = 'done'
      else if (lastTurnEvent === 'turn_aborted') status = 'idle'
      else if (lastTurnEvent === 'task_started' && now() - file.mtimeMs < RUNNING_WINDOW_MS) status = 'running'
      const item: ExplorerItem = {
        id: `codex:${id}`,
        source: 'codex',
        kind: 'session',
        nativeId: id,
        project: cwd,
        branch,
        firstMessage: clip(first, 300),
        startedAt: start,
        lastActivity: last ?? file.mtimeMs,
        models: [...models],
        status,
        messageCount: Math.max(userCount, eventUsers) + assistantCount,
        filePath: file.path
      }
      return { items: [{ item, searchText: search.toString() }], warnings }
    },

    async readMessages(item: ExplorerItem): Promise<ExplorerMessage[]> {
      const out: ExplorerMessage[] = []
      if (!item.filePath) return out
      let model: string | undefined
      for await (const r of readJsonl(item.filePath, { maxLineLength: 4_000_000 })) {
        if (!r.obj) continue
        const { kind, p } = unwrap(r.obj as Obj)
        const timestamp = toMs((r.obj as Obj).timestamp ?? p.timestamp)
        if (kind === 'turn_context' && p.model) model = String(p.model)
        if (kind !== 'response_item') continue
        if (p.type === 'message') {
          const t = messageText(p)
          if (p.role === 'user' && !isInjectedCodexText(t)) out.push({ role: 'user', text: t, timestamp })
          else if (p.role === 'assistant' && t) out.push({ role: 'assistant', text: t, timestamp, model })
        } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
          out.push({ role: 'tool', text: `🔧 ${p.name}(${briefJson(p.arguments ?? p.input)})`, timestamp })
        } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
          const o = typeof p.output === 'string' ? p.output : briefJson(p.output, 4000)
          out.push({ role: 'tool', text: `↳ 결과\n${truncate(o, 2000)}`, timestamp })
        }
      }
      return out
    }
  }
}

export const defaultCodexRoot = (home: string) => join(home, '.codex', 'sessions')
