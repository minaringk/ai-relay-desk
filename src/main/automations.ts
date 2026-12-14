// 예약 실행: 정해진 시간마다 작업 템플릿으로 새 작업을 만들어 실행하고 기록을 남긴다.
// - 30초마다 확인. 같은 예약의 이전 실행이 아직 돌고 있으면 이번 회차는 건너뜀(기록)
// - 앱이 꺼져 있어 놓친 실행은 켤 때 한 번만 실행
// - 끝나면 macOS 알림
import { BrowserWindow, Notification } from 'electron'
import { join } from 'node:path'
import { JsonFile } from '../core/node/settingsFile'
import { describeSchedule, nextRunAt, validateSchedule } from '../core/schedule'
import type { Automation, AutomationRun } from '../core/types'
import type { EngineHost } from './engineHost'
import type { Services } from './services'
import { createTaskFrom } from './taskFactory'

interface Data {
  automations: Automation[]
  runs: AutomationRun[]
}

const MAX_RUNS = 200

export class Automations {
  private file: JsonFile<Data>
  private data: Data
  private timer?: NodeJS.Timeout

  constructor(
    private s: Services,
    private host: EngineHost
  ) {
    this.file = new JsonFile<Data>(join(s.dataDir, 'automations.json'), () => ({ automations: [], runs: [] }))
    this.data = this.file.read()
    // 앱이 꺼지며 끊긴 실행 정리
    for (const r of this.data.runs) if (r.status === 'running' && !(r.taskId && host.engine.isRunning(r.taskId))) Object.assign(r, { status: 'stopped', finishedAt: Date.now(), note: '앱이 종료되어 중단됨' })
    this.persist()
  }

  private persist(): void {
    this.data.runs = this.data.runs.slice(0, MAX_RUNS)
    this.file.write(this.data)
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('automations:event', this.snapshot())
  }

  snapshot(): Data {
    return structuredClone(this.data)
  }

  private check(a: Partial<Automation>): void {
    if (!a.name?.trim()) throw new Error('이름을 입력하세요.')
    if (!a.template?.goal?.trim()) throw new Error('작업 목표를 입력하세요.')
    const err = a.schedule && validateSchedule(a.schedule)
    if (!a.schedule || err) throw new Error(err ?? '일정을 정하세요.')
  }

  save(input: Omit<Automation, 'id' | 'createdAt' | 'nextRun' | 'lastRun'> & { id?: string }): Automation {
    this.check(input)
    const cur = input.id ? this.data.automations.find((a) => a.id === input.id) : undefined
    const a: Automation = {
      ...(cur ?? { id: crypto.randomUUID(), createdAt: Date.now() }),
      name: input.name.trim().slice(0, 80),
      enabled: !!input.enabled,
      schedule: input.schedule,
      template: input.template,
      nextRun: nextRunAt(input.schedule, Date.now()),
      lastRun: cur?.lastRun
    }
    this.data.automations = cur ? this.data.automations.map((x) => (x.id === a.id ? a : x)) : [...this.data.automations, a]
    this.persist()
    return a
  }

  remove(id: string): void {
    this.data.automations = this.data.automations.filter((a) => a.id !== id)
    this.persist()
  }

  setEnabled(id: string, enabled: boolean): void {
    const a = this.data.automations.find((x) => x.id === id)
    if (!a) throw new Error('예약이 없습니다.')
    a.enabled = enabled
    a.nextRun = nextRunAt(a.schedule, Date.now())
    this.persist()
  }

  /** 실행 중인 회차 취소 (작업 중지) */
  cancel(runId: string): void {
    const r = this.data.runs.find((x) => x.id === runId)
    if (r?.taskId && r.status === 'running') this.host.engine.stop(r.taskId)
  }

  /** 한 회차 실행: 새 작업을 만들고 목표를 보낸다. 끝나면 기록·알림 */
  async runNow(id: string, trigger: AutomationRun['trigger'] = 'manual'): Promise<AutomationRun> {
    const a = this.data.automations.find((x) => x.id === id)
    if (!a) throw new Error('예약이 없습니다.')
    const run: AutomationRun = { id: crypto.randomUUID(), automationId: a.id, name: a.name, startedAt: Date.now(), trigger, status: 'running' }
    a.lastRun = run.startedAt
    // 같은 예약의 이전 실행이 아직 돌고 있으면 겹치지 않게 건너뜀
    const busy = this.data.runs.find((r) => r.automationId === a.id && r.status === 'running')
    if (busy) {
      Object.assign(run, { status: 'skipped', finishedAt: Date.now(), note: '이전 실행이 아직 진행 중' })
      this.data.runs.unshift(run)
      this.persist()
      return run
    }
    this.data.runs.unshift(run)
    this.persist()
    try {
      const stamp = new Date(run.startedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      const task = await createTaskFrom(this.s, this.host, { ...a.template, title: `⏱ ${a.template.title || a.name} · ${stamp}`.slice(0, 80) })
      run.taskId = task.id
      this.persist()
      void this.host.engine
        .send(task.id, a.template.goal)
        .catch(() => undefined)
        .then(() => {
          const t = this.host.store.getTask(task.id)
          const st = t?.status === 'done' ? 'done' : t?.status === 'stopped' ? 'stopped' : 'error'
          Object.assign(run, { status: st, finishedAt: Date.now(), note: t?.question ? `질문: ${t.question.text.slice(0, 200)}` : undefined })
          this.persist()
          this.notify(a, run)
        })
    } catch (e) {
      Object.assign(run, { status: 'error', finishedAt: Date.now(), note: (e as Error).message.slice(0, 300) })
      this.persist()
      this.notify(a, run)
    }
    return run
  }

  private notify(a: Automation, r: AutomationRun): void {
    if (process.env['RELAY_SMOKE'] || !Notification.isSupported()) return
    const title = r.status === 'done' ? (r.note?.startsWith('질문') ? `⏱ ${a.name}: 답이 필요합니다` : `⏱ ${a.name} 완료`) : r.status === 'stopped' ? `⏱ ${a.name} 중지됨` : `⏱ ${a.name} 실패`
    new Notification({ title, body: r.note ?? describeSchedule(a.schedule), silent: false }).show()
  }

  /** 예약 시각이 된 것 실행 */
  tick(now = Date.now()): void {
    for (const a of this.data.automations) {
      if (!a.enabled || !a.nextRun || a.nextRun > now) continue
      // 놓친 지 오래됐으면(앱이 꺼져 있었음) 한 번만 실행하고 다음 일정으로
      const missed = now - a.nextRun > 5 * 60_000
      a.nextRun = nextRunAt(a.schedule, now)
      void this.runNow(a.id, missed ? 'missed' : 'schedule').catch((e) => console.error('[automation]', e))
    }
  }

  start(): void {
    this.tick()
    this.timer = setInterval(() => this.tick(), 30_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }
}
