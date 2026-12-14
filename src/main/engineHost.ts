// 엔진을 Electron에 연결: SQLite 저장소, 이벤트 브로드캐스트, 명령 승인 대화상자, 셸 실행
import { BrowserWindow } from 'electron'
import { join } from 'node:path'
import { Engine, type EngineEvent } from '../core/engine'
import { SqliteStore } from '../core/node/sqliteStore'
import { gitDiffStat, runInWorkdir } from '../core/node/shell'
import type { Services } from './services'

export interface ApprovalRequest {
  id: string
  taskId: string
  command: string
  cwd: string
}

export class EngineHost {
  readonly store: SqliteStore
  readonly engine: Engine
  private approvals = new Map<string, (ok: boolean) => void>()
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
        this.broadcast('engine:event', e)
        if (e.type === 'task') this.onTaskChange?.()
      },
      approveCommand: (r) => this.askApproval(r),
      runCommand: (cmd, cwd, signal) => runInWorkdir(cmd, cwd, cwd, signal),
      gitDiffStat: (cwd) => gitDiffStat(cwd),
      quotaGroupOf: (ref) => s.quotaGroupOf(ref)
    })
  }

  private broadcast(channel: string, payload: unknown): void {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload)
  }

  private askApproval(r: { taskId: string; command: string; cwd: string }): Promise<boolean> {
    const id = crypto.randomUUID()
    return new Promise((resolve) => {
      this.approvals.set(id, resolve)
      this.broadcast('approval:request', { id, ...r } satisfies ApprovalRequest)
    })
  }

  respondApproval(id: string, ok: boolean): void {
    this.approvals.get(id)?.(ok)
    this.approvals.delete(id)
  }
}
