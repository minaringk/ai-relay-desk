import { afterEach, describe, expect, it } from 'vitest'
import { PERMISSION_TOOL, PermissionBroker, permissionKey, type PermissionAnswer, type PermissionQuestion } from './permissionBroker'

let broker: PermissionBroker | undefined
afterEach(() => broker?.close())

function setup(answer: (q: PermissionQuestion, signal: AbortSignal) => Promise<PermissionAnswer>) {
  const asked: PermissionQuestion[] = []
  broker = new PermissionBroker({
    ask: (q, s) => {
      asked.push(q)
      return answer(q, s)
    },
    answerTimeoutMs: 2_000
  })
  return { b: broker, asked }
}

const urlOf = (args: string[]) => {
  const cfg = JSON.parse(args[args.indexOf('--mcp-config') + 1]) as { mcpServers: Record<string, { url: string }> }
  return Object.values(cfg.mcpServers)[0].url
}

let rid = 0
const rpc = async (url: string, method: string, params?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }) })
  return { status: r.status, body: r.status === 200 ? ((await r.json()) as { result?: any; error?: any }) : undefined }
}
const call = async (url: string, tool_name: string, input: Record<string, unknown>) => {
  const r = await rpc(url, 'tools/call', { name: 'approve', arguments: { tool_name, input } })
  return JSON.parse(r.body!.result.content[0].text) as { behavior: string; updatedInput?: unknown; message?: string }
}

describe('권한 질문 다리 (claude --permission-prompt-tool → 앱 화면)', () => {
  it('세션 인자, MCP 초기화·도구 목록, 허용하면 입력 그대로 allow', async () => {
    const { b, asked } = setup(async () => 'allow')
    const s = await b.open({ agent: 'Claude Code CLI', cwd: '/w' })
    expect(s.args).toEqual(expect.arrayContaining(['--permission-prompt-tool', PERMISSION_TOOL]))
    expect(Number(s.env.MCP_TOOL_TIMEOUT)).toBeGreaterThan(2_000)
    const url = urlOf(s.args)
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]{48}$/)
    const init = await rpc(url, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    expect(init.body!.result.capabilities.tools).toBeDefined()
    expect((await fetch(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).status).toBe(202)
    expect((await rpc(url, 'tools/list')).body!.result.tools[0].name).toBe('approve')
    expect(await call(url, 'Bash', { command: 'npm run build', description: '빌드' })).toEqual({ behavior: 'allow', updatedInput: { command: 'npm run build', description: '빌드' } })
    expect(asked[0]).toMatchObject({ agent: 'Claude Code CLI', cwd: '/w', tool: 'Bash' })
    s.close()
  })

  it('거부 → deny, "계속 허용"이면 같은 첫 단어 명령은 이 실행 동안 다시 묻지 않음', async () => {
    const answers: PermissionAnswer[] = ['deny', 'always']
    const { b, asked } = setup(async () => answers.shift() ?? 'deny')
    const s = await b.open({ agent: 'a', cwd: '/w' })
    const url = urlOf(s.args)
    expect((await call(url, 'Bash', { command: 'rm -rf build' })).behavior).toBe('deny')
    expect((await call(url, 'Bash', { command: 'git add .' })).behavior).toBe('allow')
    expect((await call(url, 'Bash', { command: 'git commit -m x' })).behavior).toBe('allow')
    expect(asked).toHaveLength(2)
    // 다른 세션(다른 실행)에는 이어지지 않음
    const s2 = await b.open({ agent: 'a', cwd: '/w' })
    expect((await call(urlOf(s2.args), 'Bash', { command: 'git push' })).behavior).toBe('deny')
    expect(asked).toHaveLength(3)
    s.close()
    s2.close()
  })

  it('토큰이 틀리거나, 닫힌 세션이거나, 브라우저(Origin)에서 온 요청은 404', async () => {
    const { b } = setup(async () => 'allow')
    const s = await b.open({ agent: 'a', cwd: '/w' })
    const url = urlOf(s.args)
    expect((await rpc(url.replace(/[0-9a-f]{48}$/, '0'.repeat(48)), 'tools/list')).status).toBe(404)
    expect((await rpc(url, 'tools/list', undefined, { Origin: 'https://evil.example' })).status).toBe(404)
    expect((await fetch(url)).status).toBe(405)
    s.close()
    expect((await rpc(url, 'tools/list')).status).toBe(404)
  })

  it('실행이 끝나면(close) 기다리던 질문은 거부, 답이 없으면 시간 초과로 거부', async () => {
    const { b } = setup((_q, signal) => new Promise((r) => signal.addEventListener('abort', () => r('allow'))))
    const s = await b.open({ agent: 'a', cwd: '/w' })
    const url = urlOf(s.args)
    const pending = call(url, 'Bash', { command: 'sleep 1' })
    await new Promise((r) => setTimeout(r, 50))
    s.close()
    expect((await pending).behavior).toBe('deny')
    const s2 = await b.open({ agent: 'a', cwd: '/w' })
    const t0 = Date.now()
    expect((await call(urlOf(s2.args), 'WebFetch', { url: 'https://x' })).behavior).toBe('deny')
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1_900)
    s2.close()
  })

  it('계속 허용 단위', () => {
    expect(permissionKey('Bash', { command: '  npm run test' })).toBe('Bash:npm')
    expect(permissionKey('WebFetch', { url: 'x' })).toBe('WebFetch')
  })
})
