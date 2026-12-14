// Orca 소스: `orca worktree list --json`, `orca agent list --json`, `orca agent read <id> --json` (읽기 전용 명령만)
import { clip, toMs } from '../jsonl'
import type { ExplorerItem, ExplorerMessage, ExplorerStatus } from '../types'

export const ORCA_BIN = '/Applications/Orca.app/Contents/Resources/bin/orca'

type Obj = Record<string, any>

/** 응답이 {ok, result:{…}} 래퍼여도, 바로 배열이어도 읽는다 */
function listFrom(json: unknown, key: string): Obj[] {
  const j = json as Obj
  const r = j?.result ?? j
  if (Array.isArray(r)) return r
  if (Array.isArray(r?.[key])) return r[key]
  return []
}

export function parseOrcaWorktrees(json: unknown): ExplorerItem[] {
  const list = listFrom(json, 'worktrees')
  // 같은 repoId의 메인 워크트리 경로 → 묶음 키
  const mainByRepo = new Map<string, string>()
  for (const w of list) if (w.isMainWorktree && w.repoId && w.path) mainByRepo.set(w.repoId, w.path)
  return list
    .filter((w) => w?.id && w.path && !w.isArchived)
    .map((w) => ({
      id: `orca:wt:${w.id}`,
      source: 'orca',
      kind: 'worktree',
      nativeId: String(w.id),
      project: String(w.path),
      worktree: String(w.path),
      branch: w.branch ? String(w.branch).replace(/^refs\/heads\//, '') : undefined,
      title: w.displayName ? String(w.displayName) : undefined,
      firstMessage: clip(typeof w.comment === 'string' ? w.comment : undefined, 300),
      lastActivity: toMs(w.lastActivityAt),
      models: [],
      extra: { repoId: w.repoId, isMainWorktree: !!w.isMainWorktree, main: mainByRepo.get(w.repoId) ?? w.path, head: w.head }
    }))
}

const STATE: Record<string, ExplorerStatus> = {
  working: 'running',
  running: 'running',
  busy: 'running',
  done: 'done',
  idle: 'done',
  completed: 'done',
  error: 'error',
  failed: 'error'
}

export function parseOrcaAgents(json: unknown): ExplorerItem[] {
  return listFrom(json, 'agents')
    .filter((a) => a?.orcaSessionId)
    .map((a) => {
      // worktreeId = "<repoId>::<경로>"
      const wtPath = typeof a.worktreeId === 'string' && a.worktreeId.includes('::') ? a.worktreeId.slice(a.worktreeId.indexOf('::') + 2) : undefined
      return {
        id: `orca:agent:${a.orcaSessionId}`,
        source: 'orca',
        kind: 'agent',
        nativeId: String(a.orcaSessionId),
        project: wtPath,
        worktree: wtPath,
        title: a.title ? String(a.title) : [a.repo, a.workspace].filter(Boolean).join(' / ') || undefined,
        firstMessage: clip(typeof a.lastAssistantMessage === 'string' ? a.lastAssistantMessage : undefined, 300),
        lastActivity: toMs(a.updatedAt),
        models: a.agent ? [String(a.agent)] : [],
        status: STATE[String(a.state ?? '').toLowerCase()],
        extra: { agent: a.agent, kind: a.kind, workspace: a.workspace, repo: a.repo, worktreeId: a.worktreeId }
      } satisfies ExplorerItem
    })
}

export function parseOrcaRead(json: unknown): ExplorerMessage[] {
  const j = json as Obj
  const r = j?.result ?? j
  const entries: Obj[] = Array.isArray(r?.entries) ? r.entries : []
  return entries.map((e): ExplorerMessage => {
    if (e.kind === 'message') {
      const role = e.role === 'user' ? 'user' : e.role === 'assistant' ? 'assistant' : 'system'
      return { role, text: String(e.text ?? ''), timestamp: toMs(e.timestamp) }
    }
    if (e.kind === 'tool') return { role: 'tool', text: `🔧 ${e.name ?? 'tool'}${e.state ? ` · ${e.state}` : ''}${e.text ? `\n${e.text}` : ''}`, timestamp: toMs(e.timestamp) }
    return { role: 'system', text: String(e.text ?? e.kind ?? ''), timestamp: toMs(e.timestamp) }
  })
}

export type ExecJson = (bin: string, args: string[]) => Promise<unknown>

export async function collectOrca(exec: ExecJson, bin = ORCA_BIN): Promise<{ items: ExplorerItem[]; warnings: string[] }> {
  const warnings: string[] = []
  const items: ExplorerItem[] = []
  try {
    items.push(...parseOrcaWorktrees(await exec(bin, ['worktree', 'list', '--json'])))
  } catch (e) {
    warnings.push(`worktree list 실패: ${e instanceof Error ? e.message : String(e)}`)
  }
  try {
    items.push(...parseOrcaAgents(await exec(bin, ['agent', 'list', '--json'])))
  } catch (e) {
    warnings.push(`agent list 실패: ${e instanceof Error ? e.message : String(e)}`)
  }
  return { items, warnings }
}
