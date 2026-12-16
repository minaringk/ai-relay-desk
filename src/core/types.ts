// 프로바이더 공통 인터페이스 및 앱 전역 타입 (렌더러/메인/테스트 공용, Node 의존 없음)
import type { ExplorerSettings } from './explorer/types'

export type ErrorKind = 'quota' | 'rate_limit' | 'context_overflow' | 'auth' | 'network' | 'other'

export interface ProviderError {
  kind: ErrorKind
  message: string
  status?: number
  /** rate_limit 시 서버가 알려준 대기 시간 */
  retryAfterMs?: number
}

export interface ModelInfo {
  id: string
  label?: string
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface RunRequest {
  model: string
  system?: string
  messages: ChatMessage[]
  maxTokens?: number
  temperature?: number
  /** CLI 프로바이더의 작업 폴더 */
  cwd?: string
  /** 작업 폴더 밖에서 읽기를 허락할 폴더 (첨부 파일 등). CLI가 지원하면 --add-dir 등으로 */
  extraDirs?: string[]
  /** 작업 폴더 말고도 쓰기를 허용할 폴더 (여러 폴더 작업) */
  writeDirs?: string[]
}

/** 메시지에 붙인 파일 (앱 데이터의 attachments/ 아래에 복사해 둔 것) */
export interface Attachment {
  name: string
  /** 저장된 절대 경로 */
  path: string
  mime: string
  size: number
  /** 작은 텍스트 파일이면 내용 (프롬프트에 그대로 넣음) */
  text?: string
}

export type StreamEvent = { type: 'text'; delta: string } | { type: 'status'; message: string }

export interface Usage {
  input: number
  output: number
}

export interface RunResult {
  text: string
  usage: Usage
  stopReason: string
  error?: ProviderError
}

export interface Provider {
  id: string
  label: string
  kind: 'api' | 'cli'
  listModels(): Promise<ModelInfo[]>
  run(req: RunRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<RunResult>
}

// ---------- 설정 ----------

export type ProviderType =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'openai-compat'
  | 'cli-claude'
  | 'cli-codex'
  | 'cli-gemini'
  | 'cli-antigravity'
  | 'cli-cursor'
  | 'cli-copilot'
  | 'mock'

export interface ProviderConfig {
  /** 모델 참조에 쓰이는 고유 id (예: "anthropic", "ollama") */
  id: string
  type: ProviderType
  label: string
  enabled: boolean
  baseUrl?: string
  /** 목록 API 실패 시/수동 지정 모델 */
  models?: string[]
  /** CLI 전용: 추가 인자 (예: --skip-trust) */
  cliArgs?: string
  /**
   * CLI 전용: 작업 폴더가 있을 때 셸 명령 실행 권한.
   *  - ask(claude 기본): 허용 목록은 바로 실행, 나머지는 앱 화면에서 사용자에게 묻는다
   *  - off: 파일 편집만. claude·gemini는 명령이 거부되고, codex는 작업 폴더 샌드박스 안에서만 실행
   *  - allowlist: commandAllow에 적은 명령만 승인 없이 실행 (claude만)
   *  - all: 모든 명령을 승인 없이 실행 (샌드박스·확인 없음, 위험)
   */
  commands?: CommandPolicy
  /** commands='allowlist'일 때 허용할 명령 접두어 (예: "npm run", "git add"). claude 규칙 형식(Bash(...))도 가능 */
  commandAllow?: string[]
  /** 같은 회사의 두 번째 이후 계정: 계정 이름 (예: "회사"). 기본 프로바이더는 비움 */
  account?: string
  /** CLI 계정 전용: 이 계정의 설정·로그인 폴더 (CLAUDE_CONFIG_DIR / CODEX_HOME 등). 비우면 CLI 기본 위치 */
  configDir?: string
  /** mock 전용: N번째 호출(1부터)에서 에러 주입 */
  mockFailAt?: { call: number; kind: ErrorKind }[]
}

export type CommandPolicy = 'off' | 'ask' | 'allowlist' | 'all'

export interface BudgetSettings {
  /** 작업 전체 토큰 상한 (0=무제한). 도달 시 작업 중지 */
  taskMaxTokens: number
  /** 작업 전체 달러 상한 (0=무제한). 도달 시 작업 중지 */
  taskMaxUsd: number
  /** 작업 내 모델 하나당 토큰 상한 (0=무제한). 도달 시 다음 모델로 인계 */
  perModelMaxTokens: number
}

export interface Settings {
  providers: ProviderConfig[]
  budget: BudgetSettings
  /** "providerId:model" 목록 */
  defaultChain: string[]
  autoApproveCommands: boolean
  /** 인계 시 넘길 최근 메시지 수 */
  handoffRecentMessages: number
  /** rate_limit 재시도 횟수 (스펙: 2) */
  rateLimitRetries: number
  /** quota로 인계할 때 같은 프로바이더(계정)의 다음 모델은 건너뜀 (예: Claude 구독 한도) */
  skipSameProviderOnQuota: boolean
  /** 세션·워크트리 탐색기 */
  explorer: ExplorerSettings
  /** 화면 포인트색 (#rrggbb). 없으면 기본 핑크 */
  accentColor?: string
  /** 첫 실행 안내: API 키가 없어 CLI 로그인 프로바이더를 기본 체인으로 제안한 기록 */
  onboarding?: { cliChainSuggested?: string[]; dismissed?: boolean }
  /** 프로젝트(git 저장소) 목록: 작업에 쓴 저장소가 자동으로 들어온다 */
  projects?: ProjectConfig[]
  /** 워크트리 정리 규칙 */
  cleanup?: CleanupRule
  /** 훅: 작업 이벤트마다 실행할 셸 명령 */
  hooks?: import('./hooks').Hook[]
}

export interface ProjectConfig {
  /** 저장소 최상위 폴더 */
  path: string
  name: string
  /** 새 워크트리의 기준 (브랜치·태그·origin/main 등). 없으면 그때의 HEAD */
  baseRef?: string
  hidden?: boolean
  lastUsed: number
}

export interface CleanupRule {
  /** 마지막 변경 후 며칠 지난 워크트리를 정리할지 */
  olderThanDays: number
  /** 앱을 켤 때·하루에 한 번 자동 정리 */
  auto: boolean
  lastRun?: number
  /** 최근 정리 기록 */
  log?: { at: number; task: string; branch: string; action: string }[]
}

/** 모델 참조 "providerId:model" (model에 ':'가 있어도 첫 ':' 기준 분리) */
export interface ModelRef {
  providerId: string
  model: string
}

export function parseModelRef(ref: string): ModelRef {
  const i = ref.indexOf(':')
  if (i < 0) return { providerId: ref, model: '' }
  return { providerId: ref.slice(0, i), model: ref.slice(i + 1) }
}

export function formatModelRef(r: ModelRef): string {
  return `${r.providerId}:${r.model}`
}

// ---------- 작업 / 타임라인 ----------

export type FlowType = 'relay' | 'crosscheck' | 'tester' | 'panel'
export type RoleName = 'worker' | 'reviewer' | 'tester' | 'judge'

export interface RoleConfig {
  /** 첫 번째가 주 모델, 나머지는 폴백 체인 */
  chain: string[]
  systemPrompt?: string
}

export interface TaskConfig {
  flow: FlowType
  roles: Partial<Record<RoleName, RoleConfig>>
  /** panel: 병렬로 질문할 모델들 */
  panelModels?: string[]
  /** crosscheck / tester 최대 반복 */
  maxRounds?: number
  /** tester: 검증 명령 */
  verifyCommand?: string
}

export type TaskStatus = 'idle' | 'running' | 'done' | 'error' | 'stopped'

/** 작업 전용 git 워크트리 */
export interface WorktreeInfo {
  /** 원본 저장소 최상위 폴더 */
  repo: string
  /** 워크트리 폴더 */
  path: string
  branch: string
  /** 워크트리를 만든 기준 커밋 (변경 사항 비교 기준) */
  baseCommit: string
  baseBranch?: string
  createdAt: number
  /** 워크트리를 지운 시각 */
  removedAt?: number
  /** 원본 브랜치에 합친 시각·결과 커밋 */
  mergedAt?: number
  mergedHead?: string
  /** 합칠 때의 브랜치 끝 커밋 (squash로 합쳐도 '합쳐짐'을 알 수 있게) */
  mergedBranchHead?: string
  /** 만든 PR 주소 */
  prUrl?: string
}

/** 변경된 파일 (A 추가, M 수정, D 삭제, ? 새 파일(추적 안 됨)) */
export interface DiffFile {
  path: string
  status: 'A' | 'M' | 'D' | '?'
  add: number
  del: number
  binary?: boolean
}

/** 오케스트레이션: 큰 목표를 하위 작업으로 나눠 워크트리별로 병렬 실행하고 통합 브랜치에 합친다 */
export type SubtaskStatus = 'waiting' | 'running' | 'asking' | 'merging' | 'merged' | 'failed' | 'conflict' | 'skipped'
export interface OrchSubtask {
  key: string
  title: string
  instructions: string
  /** 먼저 합쳐져야 하는 하위 작업 key */
  dependsOn: string[]
  status: SubtaskStatus
  /** 이 하위 작업의 흐름 (없으면 오케스트레이션 기본값) */
  flow?: SubtaskFlow
  /** 실행 중·끝난 하위 Task id */
  taskId?: string
  note?: string
  /** 메모판에 옮긴 답(타임라인 항목 id) */
  harvested?: string[]
}
export type SubtaskFlow = 'relay' | 'crosscheck' | 'tester'
export type OrchPhase = 'planning' | 'review' | 'running' | 'gate' | 'reviewing' | 'done' | 'stopped'
export interface OrchState {
  phase: OrchPhase
  /** 하위 작업을 맡을 모델 체인 (폴백 포함) */
  workerChain: string[]
  maxParallel: number
  /** 하위 작업마다 돌릴 검증 명령 (tester 흐름에서 사용) */
  verifyCommand?: string
  /** 하위 작업 기본 흐름 (없으면 검증 명령이 있으면 tester, 아니면 relay) */
  subtaskFlow?: SubtaskFlow
  /** 리뷰 모델 체인: cross-check 하위 작업과 최종 교차 검증에 사용 */
  reviewerChain?: string[]
  /** 모두 합쳐진 뒤 통합본을 리뷰 모델이 교차 검증 */
  finalReview?: boolean
  /** 최종 교차 검증 기록 */
  review?: { round: number; taskId?: string; verdict?: 'PASS' | 'FAIL'; text?: string; accepted?: boolean }
  subtasks: OrchSubtask[]
  /** 계획을 읽지 못했을 때 이유 */
  planError?: string
  /** 공유 메모판: 작업자(NOTE: 줄)·사람이 남긴 알림. 실행 중인 다른 작업자에게 전달되고 나중에 시작하는 작업의 프롬프트에 들어감 */
  board?: { from: string; text: string; at: number }[]
  /** 사람이 결정해야 하는 것 (계획 승인, 충돌, 실패, 최종 확인) */
  gate?: { kind: 'plan' | 'conflict' | 'failed' | 'question' | 'review' | 'final'; subKey?: string; message: string }
}

export interface Task {
  id: string
  /** 오케스트레이션의 하위 작업이면 부모 Task id */
  parentId?: string
  /** 오케스트레이션 부모 작업의 상태 */
  orch?: OrchState
  /** 작업자가 사람에게 남긴 질문 (답을 보내면 지워짐) */
  question?: { text: string; at: number }
  /** 사람이 남긴 작업 메모: 바뀌면 다음 실행 때 작업자에게 전달 */
  memo?: { text: string; updatedAt: number; deliveredAt?: number }
  title: string
  goal: string
  workdir?: string
  /** 작업 전용 git 워크트리 (만들었을 때만) */
  worktree?: WorktreeInfo
  /** 추가 폴더 (하네스/에이전트 또는 여러 폴더 작업). workdir가 주 폴더(=에이전트 폴더) */
  folders?: TaskFolder[]
  config: TaskConfig
  ledger: string
  status: TaskStatus
  /** 역할별 현재 폴백 체인 위치 (인계될 때마다 증가) */
  active: Partial<Record<RoleName, number>>
  /** 인계 후 새 모델의 첫 호출에 붙일 인계 정보 (실행 사이에도 유지) */
  pending?: Partial<Record<RoleName, PendingHandoff>>
  createdAt: number
  updatedAt: number
}

/**
 * 추가 폴더.
 * - harness: 평가·테스트 코드. 모델은 읽기만 (호출마다 바뀐 곳을 감지해 되돌림). Tester 검증 명령은 여기서 실행
 * - repo: 같이 고치는 다른 저장소 (쓰기 가능, 격리하면 폴더마다 워크트리)
 */
export interface TaskFolder {
  role: 'harness' | 'repo'
  /** 모델·명령이 쓰는 경로 (워크트리면 워크트리 경로) */
  path: string
  /** 사용자가 고른 원래 폴더 */
  source: string
  name: string
  worktree?: WorktreeInfo
}

/** 모델 답의 작업 과정 한 줄: say = 도구를 쓰기 전에 한 말(혼잣말), tool = 도구·명령 사용 */
export interface ActivityEntry {
  k: 'say' | 'tool'
  t: string
}

export type TimelineKind = 'user' | 'assistant' | 'handoff' | 'system' | 'error' | 'command' | 'import'

export interface TimelineItem {
  id: string
  taskId: string
  kind: TimelineKind
  /** assistant: 모델 참조 */
  model?: string
  role?: RoleName
  content: string
  /** handoff 등 부가 정보 */
  meta?: Record<string, unknown>
  createdAt: number
}

export interface UsageRecord {
  id: string
  taskId?: string
  model: string
  input: number
  output: number
  createdAt: number
}

export type HandoffReason = ErrorKind | 'manual' | 'budget' | 'import'

export interface PendingHandoff {
  from: string
  to: string
  reason: HandoffReason
  /** 이전 모델이 Ledger를 갱신하지 못해 새 모델이 요약부터 해야 함 */
  needsSummary: boolean
}

// ---------- 예약 실행 ----------
import type { Schedule } from './schedule'
export interface Automation {
  id: string
  name: string
  enabled: boolean
  schedule: Schedule
  /** 실행할 때마다 이 설정으로 새 작업을 만든다 */
  template: { goal: string; title?: string; workdir?: string; isolate?: boolean; config: TaskConfig }
  createdAt: number
  nextRun?: number
  lastRun?: number
}
export interface AutomationRun {
  id: string
  automationId: string
  name: string
  startedAt: number
  finishedAt?: number
  /** missed: 앱이 꺼져 있어 놓친 실행을 켤 때 한 번 실행 */
  trigger: 'schedule' | 'manual' | 'missed'
  status: 'running' | 'done' | 'error' | 'stopped' | 'skipped'
  taskId?: string
  note?: string
}
