// 훅 실행기: 엔진 이벤트(작업 상태 변화·인계)를 보고 사용자가 정한 셸 명령을 실행한다.
// 작업 폴더에서 /bin/zsh -lc 로, RELAY_* 환경 변수와 relay CLI 접속 정보를 넘긴다. 2분 제한, 출력 끝 4KB 기록.
// 같은 훅·작업·이벤트는 5초에 한 번만 (훅이 relay로 작업을 다시 움직여 생기는 반복 방지), 동시에 4개까지.
import { BrowserWindow } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type { EngineEvent } from '../core/engine'
import { hookEnv, itemEvents, taskEvents, type Hook, type HookEvent, type HookRun } from '../core/hooks'
import type { Task } from '../core/types'
import type { EngineHost } from './engineHost'
import type { Services } from './services'

const MAX_LOG = 50
const MAX_OUT = 4000

export class HookRunner {
  private prev = new Map<string, Pick<Task, 'status' | 'question' | 'orch'>>()
  private recent = new Map<string, number>()
  private running = 0
  log: HookRun[] = []
  /** relay CLI 접속 정보 위치 (훅 안에서 relay를 쓸 수 있게) */
  cliConfig?: string

  constructor(
    private s: Services,
    private host: EngineHost
  ) {
    for (const t of host.store.listTasks()) this.prev.set(t.id, { status: t.status, question: t.question, orch: t.orch })
    host.listeners.push((e) => this.onEvent(e))
  }

  hooks(): Hook[] {
    return this.s.settings.get().hooks ?? []
  }

  save(list: Hook[]): Hook[] {
    const clean = list
      .filter((h) => h && typeof h.command === 'string')
      .map((h) => ({ id: h.id || crypto.randomUUID(), name: String(h.name ?? '').slice(0, 60), event: h.event, command: h.command.slice(0, 4000), enabled: !!h.enabled }))
    const st = this.s.settings.get()
    this.s.settings.set({ ...st, hooks: clean })
    return clean
  }

  private broadcast(): void {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('hooks:event', this.log)
  }

  private onEvent(e: EngineEvent): void {
    if (e.type === 'task') {
      const before = this.prev.get(e.task.id)
      this.prev.set(e.task.id, { status: e.task.status, question: e.task.question, orch: e.task.orch })
      for (const ev of taskEvents(before, e.task)) this.fire(ev, e.task)
    } else if (e.type === 'item') {
      for (const ev of itemEvents(e.item)) {
        const t = this.host.store.getTask(e.item.taskId)
        const m = e.item.meta ?? {}
        this.fire(ev, t, { RELAY_HANDOFF_FROM: String(m.from ?? ''), RELAY_HANDOFF_TO: String(m.to ?? ''), RELAY_HANDOFF_REASON: String(m.reason ?? '') })
      }
    }
  }

  private fire(event: HookEvent, task: Task | undefined, extra: Record<string, string> = {}): void {
    for (const h of this.hooks()) {
      if (!h.enabled || h.event !== event || !h.command.trim()) continue
      const key = `${h.id}:${task?.id}:${event}`
      if (Date.now() - (this.recent.get(key) ?? 0) < 5000) continue
      this.recent.set(key, Date.now())
      if (this.running >= 4) {
        this.push({ id: crypto.randomUUID(), hookId: h.id, name: h.name || h.event, event, taskId: task?.id, taskTitle: task?.title, at: Date.now(), code: null, output: '동시에 실행 중인 훅이 많아 건너뜀' })
        continue
      }
      void this.run(h, event, task, extra)
    }
  }

  private push(r: HookRun): void {
    this.log = [r, ...this.log.filter((x) => x.id !== r.id)].slice(0, MAX_LOG)
    this.broadcast()
  }

  /** 훅 하나 실행 (테스트 실행도 이 경로) */
  run(h: Hook, event: HookEvent, task: Task | undefined, extra: Record<string, string> = {}): Promise<HookRun> {
    const r: HookRun = { id: crypto.randomUUID(), hookId: h.id, name: h.name || h.event, event, taskId: task?.id, taskTitle: task?.title, at: Date.now(), running: true }
    this.push(r)
    this.running++
    const cwd = task?.workdir && existsSync(task.workdir) ? task.workdir : homedir()
    return new Promise((resolve) => {
      let out = ''
      const child = spawn('/bin/zsh', ['-lc', h.command], {
        cwd,
        env: { ...process.env, ...hookEnv(event, task, extra), ...(this.cliConfig ? { RELAY_CLI_CONFIG: this.cliConfig } : {}) },
        timeout: 120_000
      })
      const add = (d: Buffer) => {
        out = (out + d.toString()).slice(-MAX_OUT)
      }
      child.stdout.on('data', add)
      child.stderr.on('data', add)
      const done = (code: number | null, err?: string) => {
        this.running--
        Object.assign(r, { running: false, code, ms: Date.now() - r.at, output: (err ? `${out}\n${err}` : out).trim().slice(-MAX_OUT) })
        this.push(r)
        resolve(r)
      }
      child.on('error', (e) => done(-1, e.message))
      child.on('close', (code, sig) => done(code ?? (sig ? 128 : -1), sig ? `(종료 신호: ${sig})` : undefined))
    })
  }
}
