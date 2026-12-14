// Claude Code 세션 파서: ~/.claude/projects/<인코딩된 경로>/<sessionId>.jsonl (읽기 전용)
// 줄 형식: {type:'user'|'assistant', message:{role, content, model?}, cwd, gitBranch, sessionId, timestamp, isSidechain}
//          {type:'ai-title', aiTitle} / {type:'summary', summary} / {type:'custom-title', customTitle} / 그 밖의 메타 줄(무시)
import { basename, join } from 'node:path'
import { clip, readJsonl, TextBudget, toMs } from '../jsonl'
import type { ExplorerItem, ExplorerMessage } from '../types'
import { briefJson, findFiles, statAll, textOf, truncate, type FileEntry, type FileSource, type ParseResult } from './common'

// JSON.parse 전에 관심 있는 줄만 빠르게 고르기 (공백 유무와 관계없이)
const INTERESTING = /"type"\s*:\s*"(?:user|assistant|ai-title|summary|custom-title)"/
const MESSAGE_LINE = /"type"\s*:\s*"(?:user|assistant)"/

/** 사용자가 직접 쓴 메시지가 아닌, 도구가 끼워 넣은 user 텍스트 */
export function isInjectedClaudeText(t: string): boolean {
  const s = t.trimStart()
  return (
    !s ||
    s.startsWith('<command-') ||
    s.startsWith('<local-command') ||
    s.startsWith('<system-reminder>') ||
    s.startsWith('Caveat: The messages below') ||
    s.startsWith('[Request interrupted')
  )
}

type Obj = Record<string, any>

function userText(o: Obj): string {
  if (o.isMeta) return ''
  const t = textOf(o.message?.content, ['text'])
  return isInjectedClaudeText(t) ? '' : t
}

export function claudeSource(root: string): FileSource {
  return {
    source: 'claude',
    root,
    async listFiles(): Promise<FileEntry[]> {
      // 세션은 프로젝트 폴더 바로 아래의 *.jsonl. <session>/subagents/*.jsonl 은 세션의 일부라 제외
      return statAll(await findFiles(root, (n, d) => d === 1 && n.endsWith('.jsonl'), 1))
    },

    async parse(file: FileEntry): Promise<ParseResult> {
      const warnings: string[] = []
      const search = new TextBudget()
      const models = new Set<string>()
      let sessionId = basename(file.path, '.jsonl')
      let cwd: string | undefined
      let branch: string | undefined
      let title: string | undefined
      let first: string | undefined
      let start: number | undefined
      let last: number | undefined
      let count = 0
      let bad = 0
      for await (const r of readJsonl(file.path, { maxLineLength: 1_000_000, prefilter: (l) => INTERESTING.test(l) })) {
        if (r.bad) {
          bad++
          continue
        }
        const o = r.obj as Obj | undefined
        if (!o) continue
        if (o.type === 'ai-title' && o.aiTitle) title = String(o.aiTitle)
        else if (o.type === 'custom-title' && o.customTitle) title = String(o.customTitle)
        else if (o.type === 'summary' && o.summary && !title) title = String(o.summary)
        if (o.type !== 'user' && o.type !== 'assistant') continue
        if (o.isSidechain) continue
        if (o.sessionId) sessionId = String(o.sessionId)
        if (o.cwd) cwd = String(o.cwd)
        if (o.gitBranch) branch = String(o.gitBranch)
        const ts = toMs(o.timestamp)
        if (ts) {
          start = start == null ? ts : Math.min(start, ts)
          last = last == null ? ts : Math.max(last, ts)
        }
        if (o.type === 'user') {
          const t = userText(o)
          if (!t) continue
          count++
          first ??= t
          search.add(t)
        } else {
          const m = o.message?.model
          if (m && m !== '<synthetic>') models.add(String(m))
          const t = textOf(o.message?.content, ['text'])
          if (t) {
            count++
            search.add(t)
          }
        }
      }
      if (bad) warnings.push(`${bad}줄을 해석하지 못해 건너뜀`)
      if (!count && !title) return { items: [], warnings }
      const item: ExplorerItem = {
        id: `claude:${sessionId}`,
        source: 'claude',
        kind: 'session',
        nativeId: sessionId,
        project: cwd,
        branch: branch && branch !== 'HEAD' ? branch : undefined,
        title: clip(title, 200),
        firstMessage: clip(first, 300),
        startedAt: start,
        lastActivity: last ?? file.mtimeMs,
        models: [...models],
        messageCount: count,
        filePath: file.path
      }
      return { items: [{ item, searchText: [title, search.toString()].filter(Boolean).join('\n') }], warnings }
    },

    async readMessages(item: ExplorerItem): Promise<ExplorerMessage[]> {
      const out: ExplorerMessage[] = []
      if (!item.filePath) return out
      for await (const r of readJsonl(item.filePath, { maxLineLength: 4_000_000, prefilter: (l) => MESSAGE_LINE.test(l) })) {
        const o = r.obj as Obj | undefined
        if (!o || o.isSidechain || (o.type !== 'user' && o.type !== 'assistant')) continue
        const timestamp = toMs(o.timestamp)
        const content = o.message?.content
        if (o.type === 'user') {
          const t = userText(o)
          if (t) out.push({ role: 'user', text: t, timestamp })
          if (Array.isArray(content)) {
            for (const b of content) {
              if (b?.type === 'tool_result') {
                const txt = typeof b.content === 'string' ? b.content : textOf(b.content)
                out.push({ role: 'tool', text: `↳ 결과${b.is_error ? ' (오류)' : ''}\n${truncate(txt, 2000)}`, timestamp })
              }
            }
          }
        } else {
          const model = o.message?.model && o.message.model !== '<synthetic>' ? String(o.message.model) : undefined
          if (typeof content === 'string') {
            out.push({ role: 'assistant', text: content, timestamp, model })
            continue
          }
          for (const b of content ?? []) {
            if (b?.type === 'text' && b.text) out.push({ role: 'assistant', text: String(b.text), timestamp, model })
            else if (b?.type === 'tool_use') out.push({ role: 'tool', text: `🔧 ${b.name}(${briefJson(b.input)})`, timestamp })
          }
        }
      }
      return out
    }
  }
}

export const defaultClaudeRoot = (home: string) => join(home, '.claude', 'projects')
