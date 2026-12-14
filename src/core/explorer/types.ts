// 세션·워크트리 탐색기 공용 타입 (렌더러에서도 import — Node 의존 없음)

export type ExplorerSource = 'claude' | 'codex' | 'gemini' | 'orca' | 'git' | 'app'
export const EXPLORER_SOURCES: ExplorerSource[] = ['claude', 'codex', 'gemini', 'orca', 'git', 'app']
export const SOURCE_LABEL: Record<ExplorerSource, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  orca: 'Orca',
  git: 'git',
  app: '앱'
}

export type ExplorerKind = 'session' | 'worktree' | 'agent' | 'task'
export type ExplorerStatus = 'running' | 'done' | 'error' | 'idle'

export interface ExplorerItem {
  /** `${source}:${nativeId}` */
  id: string
  source: ExplorerSource
  kind: ExplorerKind
  /** 원래 도구의 세션/워크트리 id (resume 등에 사용) */
  nativeId: string
  /** 작업한 폴더(cwd) 또는 워크트리 경로 */
  project?: string
  branch?: string
  /** 워크트리 경로 (프로젝트와 다를 때) */
  worktree?: string
  title?: string
  firstMessage?: string
  startedAt?: number
  lastActivity?: number
  models: string[]
  status?: ExplorerStatus
  messageCount?: number
  /** 파일 기반 소스: 원본 파일 경로 (읽기 전용) */
  filePath?: string
  /** 소스별 부가 정보 (예: orca repoId, git head) */
  extra?: Record<string, unknown>
}

/** 목록 화면용: 프로젝트 묶음 키가 붙은 항목 */
export interface ExplorerRow extends ExplorerItem {
  /** 같은 저장소의 워크트리·세션을 한 묶음으로 보기 위한 키 (메인 워크트리 경로) */
  groupKey: string
}

export interface ExplorerMessage {
  role: 'user' | 'assistant' | 'tool' | 'system'
  text: string
  timestamp?: number
  model?: string
}

export interface ExplorerWarning {
  source: ExplorerSource
  file?: string
  message: string
}

export interface ExplorerSettings {
  sources: Record<ExplorerSource, boolean>
  /** git 워크트리를 찾을 루트 폴더들 (~ 사용 가능) */
  gitRoots: string[]
  /** 루트 아래 저장소를 찾는 최대 깊이 */
  gitScanDepth: number
  /** 원래 도구에서 열 때 쓸 터미널 */
  terminalApp: 'Terminal' | 'iTerm'
  /** 워크트리를 열 에디터 앱 이름 (open -a) */
  editorApp: string
  /** 세션 폴더 변경 감시 → 자동 증분 갱신 */
  watch: boolean
}

export const DEFAULT_EXPLORER_SETTINGS: ExplorerSettings = {
  sources: { claude: true, codex: true, gemini: true, orca: true, git: true, app: true },
  gitRoots: ['~/workspace'],
  gitScanDepth: 3,
  terminalApp: 'Terminal',
  editorApp: 'Visual Studio Code',
  watch: true
}

export interface ExplorerQuery {
  sources?: ExplorerSource[]
  /** groupKey 또는 프로젝트 경로 접두사 */
  project?: string
  since?: number
  text?: string
  limit?: number
}

export interface RefreshReport {
  scanned: number
  updated: number
  removed: number
  skipped: number
  warnings: ExplorerWarning[]
  durationMs: number
}
