// relay CLI 서버: 이 맥 안에서만 열리는 유닉스 소켓(0600) + 토큰. 스크립트·다른 에이전트가 작업을 만들고 보내고 읽고 기다린다.
// 접속 정보는 <userData>/cli.json (0600)에 쓴다: { socket, token }. 토큰은 앱을 켤 때마다 새로 만든다.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listChanges, repoInfo } from '../core/node/worktree'
import type { Orchestrator } from '../core/orchestrator'
import type { FlowType, TaskConfig } from '../core/types'
import type { Automations } from './automations'
import type { EngineHost } from './engineHost'
import type { Projects } from './projects'
import type { PtyHost } from './ptyHost'
import type { Services } from './services'
import { createTaskFrom, setTaskFlow } from './taskFactory'

type Params = Record<string, unknown>
type Method = (p: Params) => Promise<unknown> | unknown

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${name}이(가) 필요합니다.`)
  return v
}
const MAX_BODY = 1024 * 1024

/** 에이전트가 읽을 명령 설명 (relay agent-context) */
export const AGENT_CONTEXT = {
  tool: 'relay',
  about: 'AI Relay Desk를 조작하는 CLI. 작업(Task)은 모델 체인(주 모델 + 폴백)으로 실행되고, 한도·오류 때 다음 모델이 Ledger와 함께 이어받는다. 앱이 켜져 있어야 한다.',
  commands: {
    'relay status': '앱 상태와 작업 수',
    'relay tasks [--json]': '작업 목록 (id, 상태, 제목)',
    'relay task <id> [--last N] [--json]': '작업 상세와 최근 타임라인',
    'relay new "<목표>" [--dir 폴더] [--worktree] [--flow relay|crosscheck|tester] [--model ref,...] [--reviewer ref,...] [--verify 명령] [--title 제목] [--no-start]': '새 작업 (기본 모델 체인은 앱 설정). 모델 ref 예: claude-cli:sonnet, codex-cli:default',
    'relay send <id> "<메시지>" [--now]': '작업에 지시 보내기. 실행 중이면 대기열(미리 보내기), --now면 지금 차례를 멈추고 바로(즉시 보내기)',
    'relay wait <id> [--timeout 초]': '작업이 끝날 때까지 기다린 뒤 상태와 마지막 답 출력. 질문이 있으면 question으로 나옴',
    'relay stop <id>': '작업 중지',
    'relay changes <id>': '바뀐 파일 목록',
    'relay orch "<목표>" --dir 저장소 [--planner ref] [--model ref,...] [--parallel N] [--verify 명령] [--flow relay|crosscheck|tester] [--reviewer ref,...] [--final-review]': '오케스트레이션 시작 (계획은 앱에서 사람이 승인). --flow는 하위 작업 흐름, --final-review는 끝난 뒤 통합본 교차 검증',
    'relay flow <id> relay|crosscheck|tester [--reviewer ref,...] [--verify 명령]': '작업의 흐름 바꾸기 (다음 메시지부터, 대화·Ledger는 이어짐). 예: Relay로 만든 뒤 crosscheck로 바꿔 리뷰 받기',
    'relay term list | new [--dir 폴더] [--title 이름] [--cmd 명령] | read <id> [--lines N] | send <id> "<입력>" [--no-enter] | wait <id> [--idle ms] [--timeout 초] | close <id>': 'Relay 터미널 제어. wait는 출력이 idle ms 동안 없을 때까지',
    'relay projects': '프로젝트(저장소) 목록',
    'relay auto list | run <id>': '예약 실행 목록 / 지금 실행',
    'relay agent-context': '이 설명 (JSON)'
  },
  env: { RELAY_TERM_ID: 'Relay 터미널 안에서 실행 중이면 그 터미널 id', RELAY_CLI_CONFIG: '접속 정보 파일 위치' }
}

export class CliServer {
  private server?: Server
  private token = randomBytes(32).toString('hex')
  readonly configPath: string
  private socketPath: string
  private methods: Record<string, Method> = {}

  constructor(
    private s: Services,
    private host: EngineHost,
    private deps: { pty: PtyHost; orch: Orchestrator; projects: Projects; automations: Automations; version: string }
  ) {
    this.configPath = join(s.dataDir, 'cli.json')
    const preferred = join(s.dataDir, 'relay.sock')
    // 유닉스 소켓 경로 길이 제한(macOS 104바이트) → 길면 임시 폴더에 짧은 이름으로
    this.socketPath = Buffer.byteLength(preferred) < 100 ? preferred : join(tmpdir(), `relay-${createHash('sha1').update(s.dataDir).digest('hex').slice(0, 10)}.sock`)
    this.register()
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        if (existsSync(this.socketPath)) unlinkSync(this.socketPath)
      } catch {
        /* 무시 */
      }
      const srv = createServer((req, res) => void this.handle(req, res))
      srv.requestTimeout = 0
      srv.on('error', reject)
      srv.listen(this.socketPath, () => {
        chmodSync(this.socketPath, 0o600)
        mkdirSync(this.s.dataDir, { recursive: true })
        writeFileSync(this.configPath, JSON.stringify({ socket: this.socketPath, token: this.token, pid: process.pid }), { mode: 0o600 })
        chmodSync(this.configPath, 0o600)
        this.server = srv
        resolve()
      })
    })
  }

  stop(): void {
    this.server?.close()
    try {
      unlinkSync(this.socketPath)
      unlinkSync(this.configPath)
    } catch {
      /* 무시 */
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (code: number, body: unknown): void => {
      res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    }
    const auth = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
    const a = Buffer.from(auth)
    const b = Buffer.from(this.token)
    if (a.length !== b.length || !timingSafeEqual(a, b)) return send(401, { error: '토큰이 맞지 않습니다. 앱을 다시 켰다면 CLI가 새 cli.json을 읽습니다.' })
    const m = /^\/v1\/([a-z.]+)$/.exec(req.url ?? '')
    const fn = m && this.methods[m[1]]
    if (req.method !== 'POST' || !fn) return send(404, { error: `없는 명령: ${req.url}` })
    let body = ''
    try {
      for await (const c of req) {
        body += c
        if (body.length > MAX_BODY) throw new Error('요청이 너무 큽니다.')
      }
      const params = body ? (JSON.parse(body) as Params) : {}
      send(200, { result: (await fn(params)) ?? null })
    } catch (e) {
      send(400, { error: (e as Error).message })
    }
  }

  private register(): void {
    const { engine, store } = this.host
    const { pty, orch, projects, automations } = this.deps
    const task = (id: unknown) => {
      const t = store.getTask(str(id, '작업 id'))
      if (!t) throw new Error(`작업이 없습니다: ${id}`)
      return t
    }
    const summary = (t: ReturnType<typeof task>) => ({
      id: t.id,
      title: t.title,
      status: engine.isRunning(t.id) ? 'running' : t.status,
      flow: t.orch ? 'orchestrate' : t.config.flow,
      workdir: t.workdir,
      branch: t.worktree && !t.worktree.removedAt ? t.worktree.branch : undefined,
      question: t.question?.text,
      parentId: t.parentId,
      updatedAt: t.updatedAt
    })
    const lastAnswer = (id: string) => engine.listItems(id).filter((i) => i.kind === 'assistant' && i.content).slice(-1)[0]
    const refs = (v: unknown) => (typeof v === 'string' ? v.split(',') : Array.isArray(v) ? v.map(String) : []).map((x) => x.trim()).filter(Boolean)
    const defaultChain = () => this.s.settings.get().defaultChain

    this.methods = {
      status: () => ({ app: 'AI Relay Desk', version: this.deps.version, tasks: store.listTasks().length, running: store.listTasks().filter((t) => engine.isRunning(t.id)).length }),
      'agent.context': () => AGENT_CONTEXT,
      'tasks.list': () => store.listTasks().map(summary),
      'tasks.get': (p) => {
        const t = task(p.id)
        const n = Math.max(1, Math.min(200, Number(p.last ?? 10)))
        return { ...summary(t), goal: t.goal, ledger: t.ledger, queue: engine.getQueue(t.id), items: engine.listItems(t.id).slice(-n).map((i) => ({ kind: i.kind, model: i.model, role: i.role, content: i.content.slice(0, 20_000), at: i.createdAt })) }
      },
      'tasks.create': async (p) => {
        const flow = (p.flow as FlowType) ?? 'relay'
        if (!['relay', 'crosscheck', 'tester'].includes(flow)) throw new Error('flow는 relay·crosscheck·tester 중 하나')
        const worker = refs(p.models).length ? refs(p.models) : defaultChain()
        const config: TaskConfig = { flow, roles: { worker: { chain: worker } }, maxRounds: 3 }
        if (flow === 'crosscheck') config.roles.reviewer = { chain: refs(p.reviewer).length ? refs(p.reviewer) : worker.slice(-1) }
        if (flow === 'tester') config.verifyCommand = str(p.verify, '--verify 검증 명령')
        const t = await createTaskFrom(this.s, this.host, { goal: str(p.goal, '목표'), title: typeof p.title === 'string' ? p.title : undefined, workdir: typeof p.dir === 'string' ? p.dir : undefined, isolate: !!p.worktree, config })
        if (p.start !== false) void engine.submit(t.id, t.goal).catch(() => undefined)
        return summary(store.getTask(t.id)!)
      },
      'tasks.send': async (p) => {
        const t = task(p.id)
        const running = engine.isRunning(t.id)
        if (p.now === true) void engine.sendNow(t.id, str(p.text, '메시지')).catch(() => undefined)
        else void engine.submit(t.id, str(p.text, '메시지')).catch(() => undefined)
        return { queued: running && p.now !== true, interrupted: running && p.now === true }
      },
      'tasks.flow': (p) => {
        const flow = str(p.flow, '흐름') as 'relay' | 'crosscheck' | 'tester'
        return summary(setTaskFlow(this.host, task(p.id).id, flow, { reviewerChain: refs(p.reviewer), verifyCommand: typeof p.verify === 'string' ? p.verify : undefined }))
      },
      'tasks.stop': (p) => {
        engine.stop(task(p.id).id)
        return { ok: true }
      },
      'tasks.wait': async (p) => {
        const t = task(p.id)
        const end = Date.now() + Math.max(1, Math.min(3600, Number(p.timeout ?? 600))) * 1000
        // 보낸 직후에 부르면 아직 시작 전일 수 있어 잠깐 기다린다
        await new Promise((r) => setTimeout(r, 300))
        while (Date.now() < end && (engine.isRunning(t.id) || engine.getQueue(t.id).length)) await new Promise((r) => setTimeout(r, 500))
        const now = task(t.id)
        const last = lastAnswer(t.id)
        return { ...summary(now), timedOut: engine.isRunning(t.id), answer: last?.content.slice(0, 50_000), model: last?.model }
      },
      'tasks.changes': async (p) => {
        const t = task(p.id)
        const dir = t.worktree && !t.worktree.removedAt ? t.worktree.path : t.workdir && (await repoInfo(t.workdir))?.root
        if (!dir) return { git: false, files: [] }
        return { git: true, files: await listChanges(dir, t.worktree && !t.worktree.removedAt ? t.worktree.baseCommit : 'HEAD') }
      },
      'orch.create': async (p) => {
        const dir = str(p.dir, '--dir 저장소')
        if (!(await repoInfo(dir))) throw new Error('git 저장소가 아닙니다.')
        // 앱의 orch:create와 같은 경로 (ipc를 거치지 않고 직접)
        const r = await this.orchCreate({ goal: str(p.goal, '목표'), workdir: dir, plannerChain: refs(p.planner).length ? refs(p.planner) : defaultChain().slice(0, 1), workerChain: refs(p.models).length ? refs(p.models) : defaultChain(), maxParallel: Number(p.parallel ?? 3), verifyCommand: typeof p.verify === 'string' ? p.verify : undefined, subtaskFlow: p.flow as 'relay' | 'crosscheck' | 'tester' | undefined, reviewerChain: refs(p.reviewer), finalReview: p.finalReview === true })
        return summary(r)
      },
      'term.list': () => pty.list(),
      'term.create': (p) => pty.open({ cwd: typeof p.dir === 'string' ? p.dir : undefined, title: typeof p.title === 'string' ? p.title : undefined, command: typeof p.cmd === 'string' ? p.cmd : undefined }),
      'term.read': (p) => ({ text: pty.read(str(p.id, '터미널 id'), Number(p.lines ?? 50)) }),
      'term.send': (p) => {
        const id = str(p.id, '터미널 id')
        if (!pty.list().some((t) => t.id === id && t.alive)) throw new Error('살아 있는 터미널이 아닙니다.')
        pty.write(id, String(p.text ?? '') + (p.enter === false ? '' : '\r'))
        return { ok: true }
      },
      'term.wait': (p) => pty.waitIdle(str(p.id, '터미널 id'), Number(p.idle ?? 2000), Math.max(1, Math.min(3600, Number(p.timeout ?? 120))) * 1000),
      'term.close': (p) => {
        pty.close(str(p.id, '터미널 id'))
        return { ok: true }
      },
      'projects.list': () => projects.details(),
      'auto.list': () => automations.snapshot().automations.map((a) => ({ id: a.id, name: a.name, enabled: a.enabled, nextRun: a.nextRun, lastRun: a.lastRun })),
      'auto.run': (p) => automations.runNow(str(p.id, '예약 id'), 'manual')
    }
    void orch
  }

  /** 오케스트레이션 만들기 (ipc의 orch:create와 같은 규칙) */
  orchCreate!: (input: import('./ipc').OrchCreateInput) => Promise<import('../core/types').Task>
}
