// CLI 작업자의 권한 질문을 앱 화면으로 받아 오는 다리.
// claude -p 는 허용되지 않은 도구(셸 명령 등)를 쓰려 할 때 --permission-prompt-tool 로 지정한 MCP 도구에 묻는다.
// 앱은 127.0.0.1에만 열린 아주 작은 MCP 서버(Streamable HTTP, JSON 응답)를 띄우고, 실행마다 추측할 수 없는 경로(토큰)를 만든다.
// 질문이 오면 ask()로 사용자에게 묻고 {behavior:'allow'|'deny'} 를 돌려준다.
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export const PERMISSION_SERVER = 'relay_desk_approval'
export const PERMISSION_TOOL = `mcp__${PERMISSION_SERVER}__approve`

export interface PermissionQuestion {
  /** 묻는 쪽 (예: "Claude Code CLI") */
  agent: string
  cwd: string
  /** claude 도구 이름 (Bash, WebFetch, Edit …) */
  tool: string
  input: Record<string, unknown>
}

/** allow: 이번만, always: 이 실행 동안 같은 명령(첫 단어)/도구는 다시 묻지 않음 */
export type PermissionAnswer = 'allow' | 'always' | 'deny'

export interface PermissionSession {
  /** CLI에 붙일 인자 */
  args: string[]
  /** CLI에 줄 환경 변수 (MCP 도구 대기 시간) */
  env: Record<string, string>
  close(): void
}

export interface PermissionBrokerOptions {
  ask(q: PermissionQuestion, signal: AbortSignal): Promise<PermissionAnswer>
  /** 사용자가 답하지 않으면 이 시간 뒤 거부 (기본 15분) */
  answerTimeoutMs?: number
}

interface Session {
  agent: string
  cwd: string
  always: Set<string>
  abort: AbortController
}

/** "항상 허용"의 단위: Bash는 명령의 첫 단어(git, npm …), 나머지는 도구 이름 */
export function permissionKey(tool: string, input: Record<string, unknown>): string {
  if (tool === 'Bash' && typeof input.command === 'string') {
    const first = input.command.trim().split(/\s+/)[0] ?? ''
    return `Bash:${first}`
  }
  return tool
}

const MAX_BODY = 1024 * 1024

export class PermissionBroker {
  private server?: Server
  private port = 0
  private starting?: Promise<void>
  private sessions = new Map<string, Session>()

  constructor(private opts: PermissionBrokerOptions) {}

  private start(): Promise<void> {
    if (this.starting) return this.starting
    this.starting = new Promise((resolve, reject) => {
      const srv = createServer((req, res) => void this.handle(req, res))
      // 사용자가 답할 때까지 요청이 오래 열려 있을 수 있음
      srv.requestTimeout = 0
      srv.headersTimeout = 60_000
      srv.keepAliveTimeout = 60_000
      srv.on('error', reject)
      srv.listen(0, '127.0.0.1', () => {
        this.port = (srv.address() as AddressInfo).port
        this.server = srv
        resolve()
      })
    })
    return this.starting
  }

  /** 실행 하나에 쓸 세션. 끝나면 close()로 닫는다 (대기 중인 질문은 거부 처리) */
  async open(ctx: { agent: string; cwd: string }): Promise<PermissionSession> {
    await this.start()
    const token = randomBytes(24).toString('hex')
    const s: Session = { agent: ctx.agent, cwd: ctx.cwd, always: new Set(), abort: new AbortController() }
    this.sessions.set(token, s)
    const config = { mcpServers: { [PERMISSION_SERVER]: { type: 'http', url: `http://127.0.0.1:${this.port}/mcp/${token}` } } }
    return {
      args: ['--mcp-config', JSON.stringify(config), '--permission-prompt-tool', PERMISSION_TOOL],
      env: { MCP_TOOL_TIMEOUT: String((this.opts.answerTimeoutMs ?? 15 * 60_000) + 60_000) },
      close: () => {
        s.abort.abort()
        this.sessions.delete(token)
      }
    }
  }

  close(): void {
    for (const s of this.sessions.values()) s.abort.abort()
    this.sessions.clear()
    this.server?.close()
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const m = /^\/mcp\/([0-9a-f]{48})$/.exec(req.url ?? '')
    const s = m && this.sessions.get(m[1])
    // 토큰이 맞지 않으면 아무 정보도 주지 않음. 브라우저에서 오는 요청(Origin)도 거부
    if (!s || req.headers.origin) {
      res.writeHead(404).end()
      return
    }
    if (req.method === 'DELETE') {
      res.writeHead(200).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end()
      return
    }
    let body = ''
    try {
      for await (const chunk of req) {
        body += chunk
        if (body.length > MAX_BODY) throw new Error('too large')
      }
    } catch {
      res.writeHead(413).end()
      return
    }
    let msg: unknown
    try {
      msg = JSON.parse(body)
    } catch {
      return this.json(res, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    }
    const list = Array.isArray(msg) ? msg : [msg]
    const out = (await Promise.all(list.map((x) => this.rpc(s, x as Rpc)))).filter((x) => x !== undefined)
    if (!out.length) {
      res.writeHead(202).end()
      return
    }
    this.json(res, Array.isArray(msg) ? out : out[0])
  }

  private json(res: ServerResponse, v: unknown): void {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(v))
  }

  private async rpc(s: Session, r: Rpc): Promise<unknown> {
    // 알림(id 없음)에는 응답하지 않음
    if (r?.id === undefined || r.id === null) return undefined
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: r.id, result })
    switch (r.method) {
      case 'initialize':
        return ok({
          protocolVersion: typeof r.params?.protocolVersion === 'string' ? r.params.protocolVersion : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'ai-relay-desk-approval', version: '1.0.0' }
        })
      case 'ping':
        return ok({})
      case 'tools/list':
        return ok({
          tools: [
            {
              name: 'approve',
              description: 'AI Relay Desk 사용자에게 도구 사용 허가를 묻는다',
              inputSchema: {
                type: 'object',
                properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } },
                required: ['tool_name', 'input']
              }
            }
          ]
        })
      case 'tools/call': {
        const args = (r.params?.arguments ?? {}) as { tool_name?: unknown; input?: unknown }
        const tool = typeof args.tool_name === 'string' ? args.tool_name : '알 수 없는 도구'
        const input = args.input && typeof args.input === 'object' ? (args.input as Record<string, unknown>) : {}
        const decision = await this.decide(s, tool, input)
        const text = JSON.stringify(
          decision === 'deny' ? { behavior: 'deny', message: '사용자가 AI Relay Desk에서 거부했습니다.' } : { behavior: 'allow', updatedInput: input }
        )
        return ok({ content: [{ type: 'text', text }] })
      }
      default:
        return { jsonrpc: '2.0', id: r.id, error: { code: -32601, message: `Method not found: ${String(r.method)}` } }
    }
  }

  private async decide(s: Session, tool: string, input: Record<string, unknown>): Promise<PermissionAnswer> {
    const key = permissionKey(tool, input)
    if (s.always.has(key)) return 'allow'
    if (s.abort.signal.aborted) return 'deny'
    const timeout = AbortSignal.timeout(this.opts.answerTimeoutMs ?? 15 * 60_000)
    const signal = AbortSignal.any([s.abort.signal, timeout])
    let a: PermissionAnswer
    try {
      a = await Promise.race([
        this.opts.ask({ agent: s.agent, cwd: s.cwd, tool, input }, signal),
        new Promise<PermissionAnswer>((resolve) => signal.addEventListener('abort', () => resolve('deny'), { once: true }))
      ])
    } catch {
      a = 'deny'
    }
    // 실행이 끝났거나 시간이 지난 뒤의 답은 받지 않음
    if (signal.aborted) a = 'deny'
    if (a === 'always') s.always.add(key)
    return a
  }
}

interface Rpc {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown> & { arguments?: unknown; protocolVersion?: unknown }
}
