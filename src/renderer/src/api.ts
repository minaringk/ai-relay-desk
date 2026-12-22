// 렌더러용 타입 있는 IPC 클라이언트 (Node 접근 없음 — preload가 노출한 window.api만 사용)
import type { ChatMessage, RunResult, Settings, StreamEvent, ProviderError } from '@core/types'
import type { PriceTable } from '@core/pricing'
import type { AccountLimits } from '@core/limits'
export type { AccountLimits, LimitWindow } from '@core/limits'

export interface ProviderStatus {
  id: string
  type: string
  label: string
  brand: string
  enabled: boolean
  baseUrl?: string
  models: string[]
  hasKey: boolean
  needsKey: 'required' | 'optional' | 'none'
  available: boolean
  reason?: string
  cliPath?: string
  cliVersion?: string
  cliArgs?: string
  cliLoggedIn?: boolean
  cliLogin?: string
  account?: string
  configDir?: string
}

export type ChatEvent =
  | { chatId: string; type: 'stream'; event: StreamEvent }
  | { chatId: string; type: 'done'; result: RunResult }
  | { chatId: string; type: 'error'; error: ProviderError }

interface Bridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, cb: (payload: unknown) => void): () => void
}

const bridge = (window as unknown as { api: Bridge }).api
const call = <T,>(channel: string, ...args: unknown[]) => bridge.invoke(channel, ...args) as Promise<T>

export const api = {
  on: <T,>(channel: 'chat:event' | 'engine:event' | 'approval:request' | 'approval:cancel' | 'explorer:event' | 'limits:event' | 'term:event' | 'automations:event' | 'hooks:event' | 'providers:event', cb: (p: T) => void) => bridge.on(channel, cb as (p: unknown) => void),
  settings: {
    get: () => call<Settings>('settings:get'),
    set: (s: Settings) => call<Settings>('settings:set', s)
  },
  prices: {
    get: () => call<PriceTable>('prices:get'),
    set: (t: PriceTable) => call<void>('prices:set', t)
  },
  secrets: {
    available: () => call<boolean>('secrets:available'),
    set: (providerId: string, key: string) => call<boolean>('secrets:set', providerId, key),
    delete: (providerId: string) => call<boolean>('secrets:delete', providerId)
  },
  providers: {
    status: () => call<ProviderStatus[]>('providers:status'),
    test: (id: string) => call<{ ok: boolean; models?: string[]; error?: string; reply?: string; seconds?: number }>('providers:test', id),
    addAccount: (baseId: string, label: string) => call<string>('providers:addAccount', baseId, label),
    removeAccount: (id: string) => call<boolean>('providers:removeAccount', id),
    login: (id: string) => call<string>('providers:login', id)
  },
  limits: {
    get: () => call<AccountLimits[]>('limits:get'),
    refresh: () => call<AccountLimits[]>('limits:refresh'),
    probe: (id: string) => call<AccountLimits | undefined>('limits:probe', id)
  },
  chat: {
    send: (chatId: string, ref: string, messages: ChatMessage[], system?: string) => call<void>('chat:send', chatId, ref, messages, system),
    stop: (chatId: string) => call<void>('chat:stop', chatId)
  },
  detectCli: () => call<Record<string, { path?: string; version?: string }>>('cli:detect'),
  pickFolder: () => call<string | undefined>('dialog:pickFolder')
}

// ---------- 작업 ----------
import type { Attachment, DiffFile, Task, TaskConfig, TimelineItem, RoleName, WorktreeInfo } from '@core/types'
export type { Attachment, DiffFile, WorktreeInfo }
import type { EngineEvent } from '@core/engine'

export type TaskWithRun = Task & { running: boolean }
export interface UsageRow {
  model: string
  input: number
  output: number
  calls: number
  cost?: number
}
export interface ApprovalRequest {
  id: string
  /** command: Tester loop 검증 명령, tool: CLI 작업자의 도구 사용 권한 질문 */
  kind: 'command' | 'tool'
  taskId?: string
  command: string
  cwd: string
  agent?: string
  tool?: string
  detail?: string
}
export type { EngineEvent }

export const tasks = {
  list: () => call<TaskWithRun[]>('tasks:list'),
  get: (id: string) => call<{ task: TaskWithRun; items: TimelineItem[]; usage: UsageRow[]; cost: number; queue: string[] } | undefined>('tasks:get', id),
  validate: (config: TaskConfig, workdir?: string) => call<{ errors: string[]; warnings: string[] }>('tasks:validate', config, workdir),
  /** isolate: 작업 폴더가 git 저장소면 작업 전용 워크트리(새 브랜치)를 만들어 그 안에서 실행 */
  create: (input: { title?: string; goal: string; workdir?: string; config: TaskConfig; isolate?: boolean; folders?: { role: 'harness' | 'repo'; path: string; name?: string }[] }) => call<Task>('tasks:create', input),
  repoInfo: (dir: string) => call<{ root: string; branch: string; head?: string; dirty: number; isWorktree: boolean } | undefined>('tasks:repoInfo', dir),
  changes: (id: string) => call<TaskChanges>('tasks:changes', id),
  fileDiff: (id: string, file: string) => call<string>('tasks:fileDiff', id, file),
  removeWorktree: (id: string, deleteBranch: boolean) => call<Task>('tasks:removeWorktree', id, deleteBranch),
  source: (id: string) => call<SourceInfo>('tasks:source', id),
  files: (id: string, query: string) => call<{ total: number; files: string[] }>('tasks:files', id, query),
  readFile: (id: string, rel: string) => call<{ content: string; size: number; binary: boolean; truncated: boolean }>('tasks:readFile', id, rel),
  writeFile: (id: string, rel: string, content: string) => call<void>('tasks:writeFile', id, rel, content),
  commit: (id: string, message: string) => call<string>('tasks:commit', id, message),
  merge: (id: string, opts: { squash?: boolean; message?: string }) => call<{ ok: true; head: string } | { ok: false; conflicts: string[]; message: string }>('tasks:merge', id, opts),
  pushPr: (id: string, opts: { title: string; body?: string; draft?: boolean }) => call<string>('tasks:pushPr', id, opts),
  openFolder: (id: string, how: 'finder' | 'editor' | 'terminal') => call<string>('tasks:openFolder', id, how),
  /** 실행 중이면 대기열에 들어가고 지금 차례가 끝나면 이어서 보내짐. text 생략 = 대기열만 이어서 보내기 */
  send: (id: string, text?: string, attachments?: Attachment[]) => call<void>('tasks:send', id, text, attachments),
  /** 즉시 보내기: 실행 중이면 지금 차례를 멈추고 바로 보냄 */
  sendNow: (id: string, text: string, attachments?: Attachment[]) => call<void>('tasks:sendNow', id, text, attachments),
  /** 대기열 항목을 지금 바로 보내기 */
  queueNow: (id: string, index: number) => call<void>('tasks:queueNow', id, index),
  unqueue: (id: string, index: number) => call<void>('tasks:unqueue', id, index),
  stop: (id: string) => call<void>('tasks:stop', id),
  handoff: (id: string, role?: RoleName, target?: number) => call<void>('tasks:handoff', id, role, target),
  setChain: (id: string, role: RoleName, chain: string[]) => call<Task>('tasks:setChain', id, role, chain),
  remove: (id: string) => call<void>('tasks:delete', id),
  setLedger: (id: string, ledger: string) => call<void>('tasks:setLedger', id, ledger),
  rename: (id: string, title: string) => call<void>('tasks:rename', id, title),
  setMemo: (id: string, text: string) => call<void>('tasks:setMemo', id, text),
  setFlow: (id: string, flow: 'relay' | 'crosscheck' | 'tester', opts: { reviewerChain?: string[]; verifyCommand?: string } = {}) => call<Task>('tasks:setFlow', id, flow, opts),
  respondApproval: (id: string, answer: 'allow' | 'always' | 'deny') => call<void>('approval:respond', id, answer)
}

export interface SourceInfo {
  uncommitted: number
  commits: { hash: string; subject: string }[]
  targetBranch: string
  targetDirty: number
  merged: boolean
  hasRemote: boolean
  remoteUrl?: string
  gh: boolean
  prUrl?: string
  mergedAt?: number
}

export interface TaskChanges {
  git: boolean
  dir?: string
  base?: string
  worktree?: WorktreeInfo
  files: DiffFile[]
}

export const usage = {
  summary: (filter: { since?: number; taskId?: string } = {}) => call<(UsageRow & { cost: number })[]>('usage:summary', filter),
  daily: (since: number) => call<{ day: string; tokens: number; cost: number }[]>('usage:daily', since)
}

// ---------- 탐색기 ----------
import type { ExplorerItem, ExplorerMessage, ExplorerQuery, ExplorerRow, ExplorerSource, ExplorerWarning } from '@core/explorer/types'

export interface SearchHit {
  item: ExplorerRow
  count: number
  matches: { role: ExplorerMessage['role']; timestamp?: number; before: string; match: string; after: string }[]
}

export interface ExplorerStatus {
  enabled: ExplorerSource[]
  orcaInstalled: boolean
  roots: Record<string, string>
  lastRefresh: number
  refreshing: boolean
  warnings: ExplorerWarning[]
  counts: Record<ExplorerSource, number>
}
export interface GitStatus {
  path: string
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
export type ExplorerEvent =
  | { type: 'refresh-start'; sources: ExplorerSource[] }
  | { type: 'progress'; source: ExplorerSource; done: number; total: number }
  | { type: 'refreshed' }
  | { type: 'updated'; source: ExplorerSource }

export const explorer = {
  status: () => call<ExplorerStatus>('explorer:status'),
  list: (q: ExplorerQuery) => call<{ rows: ExplorerRow[]; projects: { key: string; count: number; last: number }[] }>('explorer:list', q),
  refresh: () => call<ExplorerStatus>('explorer:refresh'),
  messages: (id: string) => call<{ item: ExplorerItem; messages: ExplorerMessage[]; note?: string }>('explorer:messages', id),
  gitStatus: (id: string) => call<GitStatus>('explorer:gitStatus', id),
  openOriginal: (id: string) => call<string>('explorer:openOriginal', id),
  openFolder: (id: string, how: 'finder' | 'editor' | 'terminal') => call<void>('explorer:openFolder', id, how),
  search: (input: { text: string; sources?: ExplorerSource[]; project?: string; limit?: number }) => call<{ hits: SearchHit[]; scanned: number; truncated: boolean; ms: number }>('explorer:search', input),
  takeover: (input: { id: string; flow: 'relay' | 'crosscheck'; workerChain: string[]; reviewerChain?: string[]; instruction: string; workdir?: string }) => call<Task>('explorer:takeover', input),
  clearCache: () => call<ExplorerStatus>('explorer:clearCache')
}

export function errMsg(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

// ---------- Relay 안 터미널 ----------
export interface TermInfo {
  id: string
  title: string
  cwd: string
  command?: string
  alive: boolean
  exitCode?: number
  createdAt: number
}
export type TermEvent =
  | { type: 'data'; id: string; data: string }
  | { type: 'exit'; id: string; exitCode: number }
  | { type: 'list'; list: TermInfo[] }
  | { type: 'open'; id: string }

export const term = {
  list: () => call<TermInfo[]>('term:list'),
  /** 빈 셸 (명령 실행은 메인 프로세스가 정한 경우에만: 원래 도구에서 열기, 로그인 등) */
  create: (o: { cwd?: string; title?: string; cols?: number; rows?: number }) => call<TermInfo>('term:create', o),
  buffer: (id: string) => call<string>('term:buffer', id),
  write: (id: string, data: string) => call<void>('term:write', id, data),
  resize: (id: string, cols: number, rows: number) => call<void>('term:resize', id, cols, rows),
  rename: (id: string, title: string) => call<void>('term:rename', id, title),
  close: (id: string) => call<void>('term:close', id),
  /** CLI 에이전트를 대화형으로 (폴더 또는 작업의 워크트리에서) */
  launchAgent: (o: { providerId: string; cwd?: string; taskId?: string }) => call<TermInfo>('term:launchAgent', o),
  /** 저장소에서 새 워크트리(작업 목록에도 추가)를 만들고 그 안에서 에이전트 실행 */
  worktreeAgent: (o: { repoDir: string; title: string; providerId: string }) => call<Task>('term:worktreeAgent', o)
}

// ---------- 오케스트레이션 ----------
export type { OrchState, OrchSubtask } from '@core/types'
export const orch = {
  create: (input: { title?: string; goal: string; workdir: string; plannerChain: string[]; workerChain: string[]; maxParallel?: number; verifyCommand?: string; subtaskFlow?: 'relay' | 'crosscheck' | 'tester'; reviewerChain?: string[]; finalReview?: boolean }) => call<Task>('orch:create', input),
  /** 최종 교차 검증 FAIL 뒤: 수정 작업 추가 / 다시 검증 / 그대로 완료 */
  resolveReview: (id: string, action: 'fix' | 'rerun' | 'accept') => call<void>('orch:resolveReview', id, action),
  replan: (id: string) => call<void>('orch:replan', id),
  approve: (id: string, subtasks: { key: string; title: string; instructions: string; dependsOn: string[]; flow?: 'relay' | 'crosscheck' | 'tester' }[]) => call<void>('orch:approve', id, subtasks),
  resolve: (id: string, key: string, action: 'retry' | 'skip' | 'resolved') => call<void>('orch:resolve', id, key, action),
  stop: (id: string) => call<void>('orch:stop', id),
  /** 하위 작업의 질문에 답하기 */
  answer: (id: string, key: string, text: string) => call<void>('orch:answer', id, key, text),
  /** 공유 메모판에 올리기 (실행 중인 작업자에게 전달) */
  post: (id: string, text: string) => call<void>('orch:post', id, text),
  resume: (id: string) => call<void>('orch:resume', id),
  /** 진행 중인 작업을 오케스트레이션으로 옮기기 (그 작업의 현재 상태에서 시작) */
  fromTask: (id: string, opts?: { maxParallel?: number }) => call<Task>('orch:fromTask', id, opts)
}

// ---------- 프로젝트 · 워크트리 정리 ----------
import type { CleanupRule, ProjectConfig } from '@core/types'
import type { CleanupCandidate } from '@core/cleanup'
export type ProjectRow = ProjectConfig & { branch?: string; missing: boolean; worktrees: number; tasks: number }
export type { CleanupCandidate, CleanupRule, ProjectConfig }
export const projects = {
  list: () => call<ProjectRow[]>('projects:list'),
  add: (dir: string) => call<ProjectRow[]>('projects:add', dir),
  update: (path: string, patch: { name?: string; baseRef?: string; hidden?: boolean }) => call<ProjectConfig[]>('projects:update', path, patch),
  remove: (path: string) => call<ProjectConfig[]>('projects:remove', path),
  refs: (path: string) => call<string[]>('projects:refs', path)
}
export const cleanup = {
  rule: () => call<CleanupRule>('cleanup:rule'),
  setRule: (patch: { olderThanDays?: number; auto?: boolean }) => call<CleanupRule>('cleanup:setRule', patch),
  preview: () => call<CleanupCandidate[]>('cleanup:preview'),
  run: () => call<{ removed: number; skipped: number; errors: string[] }>('cleanup:run')
}

// ---------- 예약 실행 ----------
import type { Automation, AutomationRun } from '@core/types'
export type { Automation, AutomationRun }
export type AutomationInput = Omit<Automation, 'id' | 'createdAt' | 'nextRun' | 'lastRun'> & { id?: string }
export const automations = {
  get: () => call<{ automations: Automation[]; runs: AutomationRun[] }>('automations:get'),
  save: (input: AutomationInput) => call<Automation>('automations:save', input),
  remove: (id: string) => call<void>('automations:remove', id),
  setEnabled: (id: string, enabled: boolean) => call<void>('automations:setEnabled', id, enabled),
  runNow: (id: string) => call<AutomationRun>('automations:runNow', id),
  cancel: (runId: string) => call<void>('automations:cancel', runId)
}

// ---------- 포트 감지 ----------
import type { ListenPort } from '@core/ports'
export type { ListenPort }
export const ports = { list: () => call<ListenPort[]>('ports:list') }

// ---------- relay CLI ----------
export const cliTool = {
  status: () => call<{ installed: boolean; path: string; onPath: boolean; config: string; ours: boolean }>('cli:status'),
  install: () => call<string>('cli:install')
}

// ---------- 훅 ----------
import type { Hook, HookRun } from '@core/hooks'
export type { Hook, HookRun }
export const hooksApi = {
  get: () => call<{ hooks: Hook[]; log: HookRun[] }>('hooks:get'),
  save: (list: Hook[]) => call<Hook[]>('hooks:save', list),
  test: (hook: Hook) => call<HookRun>('hooks:test', hook)
}

// ---------- 첨부 ----------
const toBase64 = async (f: Blob) => {
  const bytes = new Uint8Array(await f.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}
export const attach = {
  /** 파일(또는 붙여 넣은 이미지)을 앱 첨부 폴더에 저장 */
  save: async (scope: string, f: File) => call<Attachment>('attach:save', scope, f.name || `pasted-${Date.now()}.png`, await toBase64(f), f.type || undefined),
  preview: (path: string) => call<string | undefined>('attach:preview', path)
}
