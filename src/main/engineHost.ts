// 엔진을 Electron에 연결: SQLite 저장소, 이벤트 브로드캐스트, 명령 승인 대화상자, 셸 실행
import { checkFolder, snapshotFolder, type FolderSnapshot } from '../core/node/folderGuard'
import { BrowserWindow } from 'electron'
import { join } from 'node:path'
import { Engine, type EngineEvent } from '../core/engine'
import { SqliteStore } from '../core/node/sqliteStore'
import { runInWorkdir } from '../core/node/shell'
import { diffStatSince } from '../core/node/worktree'
import type { PermissionAnswer, PermissionQuestion } from '../core/node/permissionBroker'
import type { Services } from './services'

export interface ApprovalRequest {
  id: string
  /** command: Tester loop 검증 명령, tool: CLI 작업자의 도구 사용 권한 질문 */
  kind: 'command' | 'tool'
  taskId?: string
  command: string
  cwd: string
  /** kind=tool: 묻는 에이전트와 도구 */
  agent?: string
  tool?: string
  detail?: string
}

/** 도구 입력을 사람이 읽을 한 줄 + 자세히로 */
function describeTool(tool: string, input: Record<string, unknown>): { command: string; detail?: string } {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : undefined)
  if (tool === 'Bash') return { command: str('command') ?? '', detail: str('description') }
  const main = str('file_path') ?? str('path') ?? str('url') ?? str('pattern') ?? str('query') ?? str('command')
  return { command: main ?? JSON.stringify(input).slice(0, 400), detail: main ? JSON.stringify(input, null, 2).slice(0, 1500) : undefined }
}

export class EngineHost {
  readonly store: SqliteStore
  readonly engine: Engine
  private approvals = new Map<string, (a: PermissionAnswer) => void>()
  /** 엔진 이벤트 구독 (훅·CLI 대기용) */
  readonly listeners: ((e: EngineEvent) => void)[] = []
  /** 작업이 생기거나 바뀔 때 (탐색기 "앱" 소스 갱신용) */
  onTaskChange?: () => void

  constructor(private s: Services) {
    this.store = new SqliteStore(join(s.dataDir, 'relay.sqlite'))
    // 앱이 비정상 종료되어 running으로 남은 작업 정리
    for (const t of this.store.listTasks()) if (t.status === 'running') this.store.updateTask(t.id, { status: 'stopped' })
    this.engine = new Engine({
      store: this.store,
      getProvider: (id) => s.getProvider(id),
      getSettings: () => s.settings.get(),
      getPrices: () => s.prices.get(),
      emit: (e: EngineEvent) => {
        for (const fn of this.listeners) fn(e)
        this.broadcast('engine:event', e)
        if (e.type === 'task') this.onTaskChange?.()
      },
      approveCommand: (r) => this.askApproval(r),
      runCommand: (cmd, cwd, signal, env) => runInWorkdir(cmd, cwd, cwd, signal, undefined, env),
      folderGuard: { snapshot: (dir) => snapshotFolder(dir), check: (snap) => checkFolder(snap as FolderSnapshot) },
      gitDiffStat: (cwd, base) => diffStatSince(cwd, base),
      quotaGroupOf: (ref) => s.quotaGroupOf(ref),
      attachmentDirs: (taskId) => s.attachments.dirsFor(taskId)
    })
    s.permissionAsk = (q, signal) => this.askTool(q, signal)
  }

  private broadcast(channel: string, payload: unknown): void {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload)
  }

  private askApproval(r: { taskId: string; command: string; cwd: string }): Promise<boolean> {
    return this.ask({ kind: 'command', ...r }).then((a) => a !== 'deny')
  }

  /** CLI 작업자(claude)의 권한 질문. 실행이 끝나거나 중지되면(signal) 창을 닫고 거부 */
  askTool(q: PermissionQuestion, signal: AbortSignal): Promise<PermissionAnswer> {
    return this.ask({ kind: 'tool', agent: q.agent, tool: q.tool, cwd: q.cwd, ...describeTool(q.tool, q.input) }, signal)
  }

  private ask(r: Omit<ApprovalRequest, 'id'>, signal?: AbortSignal): Promise<PermissionAnswer> {
    const id = crypto.randomUUID()
    return new Promise((resolve) => {
      this.approvals.set(id, resolve)
      signal?.addEventListener(
        'abort',
        () => {
          if (!this.approvals.has(id)) return
          this.approvals.delete(id)
          this.broadcast('approval:cancel', id)
          resolve('deny')
        },
        { once: true }
      )
      this.broadcast('approval:request', { id, ...r } satisfies ApprovalRequest)
    })
  }

  respondApproval(id: string, answer: PermissionAnswer | boolean): void {
    const a: PermissionAnswer = answer === true ? 'allow' : answer === false ? 'deny' : answer
    this.approvals.get(id)?.(['allow', 'always', 'deny'].includes(a) ? a : 'deny')
    this.approvals.delete(id)
    // 다른 창(또는 다른 경로)에서 답했어도 모든 창의 승인 창을 닫는다
    this.broadcast('approval:cancel', id)
  }
}
