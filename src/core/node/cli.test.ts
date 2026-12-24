import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { claudeAllowRule, CliProvider, splitArgs, type CliOptions, type CliType } from './cli'

// 가짜 CLI: 받은 인자/stdin/cwd를 기록하고 FAKE_OUT 파일 내용을 stdout으로 출력
let dir: string
let bin: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'relay-cli-test-'))
  bin = join(dir, 'fake-cli')
  writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('fs')
let input = ''
process.stdin.on('data', (d) => (input += d))
process.stdin.on('end', () => {
  fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args: process.argv.slice(2), stdin: input, cwd: process.cwd() }))
  if (process.env.FAKE_SLEEP) return setTimeout(() => {}, 10000)
  process.stdout.write(fs.readFileSync(process.env.FAKE_OUT, 'utf8'))
  if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR)
  process.exit(Number(process.env.FAKE_CODE || 0))
})
`
  )
  chmodSync(bin, 0o755)
})

function setup(type: CliType, lines: unknown[], env: Record<string, string> = {}, extraArgs?: string[], perm: Pick<CliOptions, 'commands' | 'commandAllow'> = {}) {
  const out = join(dir, `${type}-${Math.random()}.out`)
  const log = join(dir, `${type}-${Math.random()}.log`)
  writeFileSync(out, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n')
  const p = new CliProvider({ id: type, label: type, type, bin, extraArgs, ...perm, env: { FAKE_OUT: out, FAKE_LOG: log, ...env } })
  const seen = () => JSON.parse(readFileSync(log, 'utf8')) as { args: string[]; stdin: string; cwd: string }
  return { p, seen }
}

const req = (cwd?: string) => ({ model: 'sonnet', system: 'SYS-PROMPT', messages: [{ role: 'user' as const, content: 'USER-TASK' }], cwd })

describe('claude -p 어댑터', () => {
  it('stream-json 파싱: delta 스트리밍, 최종 result, 캐시 포함 사용량, 인자', async () => {
    const { p, seen } = setup('cli-claude', [
      { type: 'system', subtype: 'init' },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '안' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '녕' } } },
      { type: 'assistant', message: { content: [{ type: 'text', text: '안녕' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: '안녕', stop_reason: 'end_turn', usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 7 } }
    ])
    const deltas: string[] = []
    const r = await p.run(req(dir), (e) => e.type === 'text' && deltas.push(e.delta), new AbortController().signal)
    expect(r.error).toBeUndefined()
    expect(r.text).toBe('안녕')
    expect(deltas.join('')).toBe('안녕')
    expect(r.usage).toEqual({ input: 152, output: 7 })
    const s = seen()
    expect(s.args).toEqual(expect.arrayContaining(['-p', '--output-format', 'stream-json', '--permission-mode', 'acceptEdits', '--append-system-prompt', 'SYS-PROMPT', '--model', 'sonnet']))
    expect(s.stdin).toBe('USER-TASK')
    expect(s.cwd.endsWith(dir.split('/').pop()!)).toBe(true)
  })

  it('작업 폴더 없으면 편집 불가 모드 + 임시 폴더, model=default면 --model 생략', async () => {
    const { p, seen } = setup('cli-claude', [{ type: 'result', subtype: 'success', result: 'x', usage: {} }])
    await p.run({ ...req(), model: 'default' }, () => {}, new AbortController().signal)
    const s = seen()
    expect(s.args).toContain('default')
    expect(s.args).not.toContain('acceptEdits')
    expect(s.args).not.toContain('--model')
    expect(s.cwd).toContain('ai-relay-desk-scratch')
  })

  it('구독 사용량 한도 → quota', async () => {
    const { p } = setup('cli-claude', [{ type: 'result', subtype: 'success', is_error: true, result: 'Claude AI usage limit reached|1760000000' }], { FAKE_CODE: '1' })
    const r = await p.run(req(dir), () => {}, new AbortController().signal)
    expect(r.error?.kind).toBe('quota')
  })

  it('Prompt is too long → context_overflow', async () => {
    const { p } = setup('cli-claude', [{ type: 'result', subtype: 'success', is_error: true, result: 'Prompt is too long' }], { FAKE_CODE: '1' })
    expect((await p.run(req(dir), () => {}, new AbortController().signal)).error?.kind).toBe('context_overflow')
  })
})

describe('codex exec 어댑터', () => {
  it('JSONL 파싱, 경고 item 무시, 사용량, 샌드박스 인자, stdin에 지침 포함', async () => {
    const { p, seen } = setup('cli-codex', [
      { type: 'thread.started', thread_id: 't' },
      { type: 'item.completed', item: { id: 'i0', type: 'error', message: 'Under-development features enabled' } },
      { type: 'turn.started' },
      { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'ls' } },
      { type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: '완료했습니다' } },
      { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 50, output_tokens: 5, reasoning_output_tokens: 3 } }
    ])
    const statuses: string[] = []
    const r = await p.run(req(dir), (e) => e.type === 'status' && statuses.push(e.message), new AbortController().signal)
    expect(r.error).toBeUndefined()
    expect(r.text).toBe('완료했습니다')
    expect(r.usage).toEqual({ input: 100, output: 8 })
    expect(statuses[0]).toContain('ls')
    const s = seen()
    expect(s.args.slice(0, 2)).toEqual(['exec', '--json'])
    expect(s.args).toEqual(expect.arrayContaining(['-C', dir, '-s', 'workspace-write', '-m', 'sonnet']))
    expect(s.args[s.args.length - 1]).toBe('-')
    expect(s.stdin).toContain('SYS-PROMPT')
    expect(s.stdin).toContain('USER-TASK')
  })

  it('turn.failed usage limit → quota, 추가 인자 전달', async () => {
    const { p, seen } = setup('cli-codex', [{ type: 'turn.failed', error: { message: "You've hit your usage limit. Upgrade to Pro" } }], { FAKE_CODE: '1' }, ['--profile', 'x'])
    const r = await p.run(req(dir), () => {}, new AbortController().signal)
    expect(r.error?.kind).toBe('quota')
    expect(seen().args.slice(-3)).toEqual(['--profile', 'x', '-'])
  })
})

describe('gemini -p 어댑터', () => {
  it('stream-json 파싱', async () => {
    const { p, seen } = setup('cli-gemini', [
      { type: 'init', model: 'gemini-x' },
      { type: 'message', role: 'user', content: 'USER-TASK' },
      { type: 'message', role: 'assistant', content: 'He', delta: true },
      { type: 'message', role: 'assistant', content: 'llo', delta: true },
      { type: 'result', status: 'success', stats: { input_tokens: 9, output_tokens: 2 } }
    ])
    const r = await p.run(req(dir), () => {}, new AbortController().signal)
    expect(r.text).toBe('Hello')
    expect(r.usage).toEqual({ input: 9, output: 2 })
    expect(seen().args).toEqual(expect.arrayContaining(['-p', '', '--output-format', 'stream-json', '--approval-mode', 'auto_edit']))
  })

  it('비정상 종료 + stderr 레이트 리밋 → rate_limit, 비신뢰 폴더 → 안내', async () => {
    const a = setup('cli-gemini', [], { FAKE_CODE: '1', FAKE_STDERR: 'Error: 429 Too Many Requests' })
    expect((await a.p.run(req(dir), () => {}, new AbortController().signal)).error?.kind).toBe('rate_limit')
    const b = setup('cli-gemini', [], { FAKE_CODE: '1', FAKE_STDERR: 'Gemini CLI is not running in a trusted directory.' })
    const r = await b.p.run(req(dir), () => {}, new AbortController().signal)
    expect(r.error?.kind).toBe('auth')
    expect(r.error?.message).toContain('--skip-trust')
  })
})

describe('Gemini 계정 문제 / 임시 폴더 신뢰', () => {
  it('작업 폴더가 없으면 앱 전용 임시 폴더만 --skip-trust, 작업 폴더가 있으면 붙이지 않음', async () => {
    const a = setup('cli-gemini', [{ type: 'result', status: 'success', stats: {} }])
    await a.p.run(req(), () => {}, new AbortController().signal)
    expect(a.seen().args).toContain('--skip-trust')
    const b = setup('cli-gemini', [{ type: 'result', status: 'success', stats: {} }])
    await b.p.run(req(dir), () => {}, new AbortController().signal)
    expect(b.seen().args).not.toContain('--skip-trust')
  })
  it('Code Assist for individuals 지원 종료 → auth + 조치 안내 (실제 관찰 문구)', async () => {
    const { p } = setup('cli-gemini', [], {
      FAKE_CODE: '1',
      FAKE_STDERR: 'An unexpected critical error occurred: This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google'
    })
    const r = await p.run(req(), () => {}, new AbortController().signal)
    expect(r.error?.kind).toBe('auth')
    expect(r.error?.message).toContain('GEMINI_API_KEY')
    expect(r.error?.message).toContain('no longer supported')
  })
})

describe('agy (Antigravity) 어댑터', () => {
  it('프롬프트는 인자로, result.response가 최종 답, 사용량', async () => {
    const { p, seen } = setup('cli-antigravity', [
      // 실제 관찰한 성공 응답 형식 (agy 1.5.29)
      { event: 'init', conversation_id: 'c', init: { model: 'claude-sonnet-5-5-low', cwd: '/x', permission_mode: 'request-review' } },
      { event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'user_input' } },
      { event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'O' } },
      { event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'K' } },
      { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '\n' } },
      { event: 'result', result: { status: 'SUCCESS', response: 'OK\n', usage: { input_tokens: 10, output_tokens: 2, thinking_tokens: 3, cache_read_tokens: 5 } } }
    ])
    const deltas: string[] = []
    const r = await p.run(req(dir), (e) => e.type === 'text' && deltas.push(e.delta), new AbortController().signal)
    expect(r.error).toBeUndefined()
    expect(deltas.join('')).toBe('OK\n') // 스트리밍
    expect(r.text).toBe('OK')
    expect(r.usage).toEqual({ input: 15, output: 5 })
    const s = seen()
    expect(s.args.slice(0, 2)).toEqual(['-p', expect.stringContaining('USER-TASK')])
    expect(s.args).toEqual(expect.arrayContaining(['--output-format', 'stream-json', '--mode', 'accept-edits', '--model', 'sonnet']))
    expect(s.stdin).toBe('')
  })
  it('쿼터 소진 (실제 관찰: result ERROR + stderr AGY_ERROR) → quota', async () => {
    const { p } = setup(
      'cli-antigravity',
      [{ event: 'result', result: { status: 'ERROR', response: '', error: 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 22h.', finished_reason: 'error', usage: {} } }],
      { FAKE_CODE: '3', FAKE_STDERR: 'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached.","status":"RESOURCE_EXHAUSTED","error_code":429}' }
    )
    const r = await p.run(req(), () => {}, new AbortController().signal)
    expect(r.error?.kind).toBe('quota')
    expect(r.error?.message).toContain('RESOURCE_EXHAUSTED')
  })
})

describe('agy 권한 자동 거부 (실제 관찰: agy 1.6.1)', () => {
  it('작업 폴더 읽기 도구를 이번 실행에만 허용하는 --settings', async () => {
    const { p, seen } = setup('cli-antigravity', [{ event: 'result', result: { status: 'SUCCESS', response: 'x' } }])
    await p.run(req(dir), () => {}, new AbortController().signal)
    const a = seen().args
    const s = JSON.parse(a[a.indexOf('--settings') + 1]) as { permissions: { allow: string[] } }
    expect(s.permissions.allow).toContain(`read_file(${dir})`)
    expect(s.permissions.allow).toContain(`list_dir(${dir})`)
  })
  it('SUCCESS인데 빈 응답 + denied_actions → 성공으로 넘기지 않고 오류', async () => {
    const { p } = setup('cli-antigravity', [
      { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 1 } } },
      { event: 'step_update', step_update: { step_index: 2, state: 'ERROR', step_type: 'tool', tool_name: 'read_file', tool_info: { error: { type: 'TOOL_ERROR', message: 'permission check failed' } } } },
      { event: 'result', result: { status: 'SUCCESS', response: '', usage: { input_tokens: 10, output_tokens: 2 }, denied_actions: [{ action: 'read_file', display_name: 'ReadFile' }] } }
    ])
    const r = await p.run(req(dir), () => {}, new AbortController().signal)
    expect(r.error?.message).toContain('read_file')
    expect(r.error?.message).toContain('자동 거부')
  })
  it('빈 응답만 와도 오류', async () => {
    const { p } = setup('cli-antigravity', [{ event: 'result', result: { status: 'SUCCESS', response: '' } }])
    const r = await p.run(req(dir), () => {}, new AbortController().signal)
    expect(r.error?.message).toContain('빈 응답')
  })
})

describe('공통', () => {
  it('중지 신호로 자식 프로세스 종료', async () => {
    const { p } = setup('cli-claude', [], { FAKE_SLEEP: '1' })
    const ac = new AbortController()
    const t0 = Date.now()
    setTimeout(() => ac.abort(), 200)
    const r = await p.run(req(dir), () => {}, ac.signal)
    expect(r.error?.message).toContain('중지')
    expect(Date.now() - t0).toBeLessThan(5000)
  })

  it('출력 없이 멈추면 시간 초과 안내 (답 글을 오류로 보이지 않음)', async () => {
    const out = join(dir, 'idle.out')
    writeFileSync(out, '')
    const p = new CliProvider({ id: 'c', label: 'Claude', type: 'cli-claude', bin, timeoutMs: 300, env: { FAKE_OUT: out, FAKE_LOG: join(dir, 'idle.log'), FAKE_SLEEP: '1' } })
    const r = await p.run(req(dir), () => {}, new AbortController().signal)
    expect(r.error?.message).toContain('출력 없이 멈춰')
  })

  it('비정상 종료 + stderr 없음 → 모델의 중간 설명 글을 오류 메시지·분류에 쓰지 않음', async () => {
    const narration = 'fold 3/20 is done. The background task will notify me. Checking the rate limit files:'
    const { p } = setup(
      'cli-claude',
      [{ type: 'assistant', message: { content: [{ type: 'text', text: narration }] } }],
      { FAKE_CODE: '143' }
    )
    const r = await p.run(req(dir), () => {}, new AbortController().signal)
    expect(r.text).toContain('fold 3/20')
    expect(r.error?.kind).toBe('other')
    expect(r.error?.message).not.toContain('fold 3/20')
    expect(r.error?.message).toContain('종료 코드 143')
  })

  it('실행 파일 없음 → auth(설치 필요)', async () => {
    const p = new CliProvider({ id: 'x', label: 'x', type: 'cli-claude', bin: join(dir, 'nope') })
    const r = await p.run(req(dir), () => {}, new AbortController().signal)
    expect(r.error?.kind).toBe('auth')
  })

  it('splitArgs', () => {
    expect(splitArgs(`--a b "c d" 'e f'`)).toEqual(['--a', 'b', 'c d', 'e f'])
    expect(splitArgs('')).toEqual([])
  })
})

describe('셸 명령 실행 권한 (설정 → 명령 실행)', () => {
  const ok = { type: 'result', subtype: 'success', result: 'x', usage: {} }
  const run = async (type: Parameters<typeof setup>[0], perm: Parameters<typeof setup>[4], cwd: string | null = dir) => {
    const lines = type === 'cli-antigravity' ? [{ event: 'result', result: { status: 'SUCCESS', response: 'x' } }] : type === 'cli-codex' ? [{ type: 'turn.completed', usage: {} }] : type === 'cli-gemini' ? [{ type: 'result', status: 'success' }] : [ok]
    const { p, seen } = setup(type, lines, {}, undefined, perm)
    await p.run(req(cwd ?? undefined), () => {}, new AbortController().signal)
    return seen().args
  }

  it('claude 허용 목록: 명령 접두어 → Bash(...:*) 규칙, 규칙 형식은 그대로', async () => {
    const a = await run('cli-claude', { commands: 'allowlist', commandAllow: ['npm run', 'git add', 'Bash(gh pr view:*)'] })
    const i = a.indexOf('--allowedTools')
    expect(a.slice(i + 1, i + 4)).toEqual(['Bash(npm run:*)', 'Bash(git add:*)', 'Bash(gh pr view:*)'])
    expect(a).toContain('acceptEdits')
    expect(claudeAllowRule('Read')).toBe('Read')
    expect(claudeAllowRule('npx')).toBe('Bash(npx:*)')
  })

  it('모두 허용: CLI별 승인 없는 모드', async () => {
    expect(await run('cli-claude', { commands: 'all' })).toEqual(expect.arrayContaining(['--permission-mode', 'bypassPermissions']))
    const c = await run('cli-codex', { commands: 'all' })
    expect(c).toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(c).not.toContain('-s')
    expect(c[c.length - 1]).toBe('-')
    expect(await run('cli-gemini', { commands: 'all' })).toEqual(expect.arrayContaining(['--approval-mode', 'yolo']))
    expect(await run('cli-antigravity', { commands: 'all' })).toContain('--dangerously-skip-permissions')
  })

  it('작업 폴더가 없으면 설정과 무관하게 풀지 않음, 기본은 끔', async () => {
    const a = await run('cli-claude', { commands: 'all' }, null)
    expect(a).not.toContain('bypassPermissions')
    expect(await run('cli-codex', { commands: 'all' }, null)).toEqual(expect.arrayContaining(['-s', 'read-only']))
    const d = await run('cli-claude', {})
    expect(d).not.toContain('--allowedTools')
    expect(d).toContain('acceptEdits')
  })
})

describe('Cursor·Copilot 어댑터', () => {
  it('copilot: 실제 관찰한 JSONL — delta 스트리밍, 최종 답, 출력 토큰, 권한 인자', async () => {
    const { p, seen } = setup(
      'cli-copilot',
      [
        { type: 'session.start', data: {} },
        { type: 'assistant.message_start', data: { phase: 'commentary' } },
        { type: 'assistant.message_delta', data: { deltaContent: '확인 중' } },
        { type: 'assistant.message', data: { content: '확인 중', toolRequests: [{ name: 'bash' }], outputTokens: 3 } },
        { type: 'tool.execution_start', data: { toolName: 'bash', arguments: { command: 'npm test' } } },
        { type: 'assistant.message_start', data: { phase: 'final_answer' } },
        { type: 'assistant.message_delta', data: { deltaContent: 'O' } },
        { type: 'assistant.message_delta', data: { deltaContent: 'K' } },
        { type: 'assistant.message', data: { content: 'OK', phase: 'final_answer', toolRequests: [], outputTokens: 5 } },
        { type: 'result', exitCode: 0, usage: { premiumRequests: 1 } }
      ],
      {},
      undefined,
      { commands: 'allowlist', commandAllow: ['npm run', 'npx', 'shell(git status)'] }
    )
    const deltas: string[] = []
    const statuses: string[] = []
    const r = await p.run(req(dir), (e) => (e.type === 'text' ? deltas.push(e.delta) : statuses.push(e.message)), new AbortController().signal)
    expect(r.error).toBeUndefined()
    expect(r.text).toBe('OK')
    expect(deltas.join('')).toBe('확인 중\n\nOK')
    expect(statuses[0]).toBe('도구 사용: bash npm test')
    expect(r.usage.output).toBe(8)
    const a = seen().args
    expect(a.slice(0, 2)).toEqual(['-p', expect.stringContaining('USER-TASK')])
    expect(a[1]).toContain('SYS-PROMPT')
    expect(a).toEqual(expect.arrayContaining(['--output-format', 'json', '--no-ask-user', '--model', 'sonnet']))
    const allows = a.flatMap((x, i) => (x === '--allow-tool' ? [a[i + 1]] : []))
    expect(allows).toEqual(['write', 'shell(npm run)', 'shell(npx:*)', 'shell(git status)'])
  })

  it('copilot: 작업 폴더 없으면 도구 허용 없음, 모두 허용은 --allow-all-tools', async () => {
    const a = setup('cli-copilot', [{ type: 'result', exitCode: 0 }])
    await a.p.run(req(), () => {}, new AbortController().signal)
    expect(a.seen().args).not.toContain('--allow-tool')
    const b = setup('cli-copilot', [{ type: 'result', exitCode: 0 }], {}, undefined, { commands: 'all' })
    await b.p.run(req(dir), () => {}, new AbortController().signal)
    expect(b.seen().args).toContain('--allow-all-tools')
  })

  it('cursor: stream-json — assistant 텍스트, 도구 상태, result가 최종 답, 인자', async () => {
    const { p, seen } = setup('cli-cursor', [
      { type: 'system', subtype: 'init', model: 'auto' },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '보는 중' }] } },
      { type: 'tool_call', subtype: 'started', tool_call: { shellToolCall: { args: { command: 'ls -la' } } } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '끝' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: '최종 답', usage: { inputTokens: 10, outputTokens: 4 } }
    ])
    const statuses: string[] = []
    const r = await p.run(req(), (e) => e.type === 'status' && statuses.push(e.message), new AbortController().signal)
    expect(r.text).toBe('최종 답')
    expect(r.usage).toEqual({ input: 10, output: 4 })
    expect(statuses[0]).toContain('shell ls -la')
    const a = seen().args
    expect(a).toEqual(expect.arrayContaining(['--output-format', 'stream-json', '--mode', 'ask', '--trust', '--model', 'sonnet']))
    expect(a).not.toContain('--force')
  })

  it('cursor: 작업 폴더 있으면 ask 모드·신뢰 처리 안 함, 모두 허용은 --force, 오류 result → 오류', async () => {
    const { p, seen } = setup('cli-cursor', [{ type: 'result', subtype: 'error', is_error: true, result: 'You have reached your usage limit' }], {}, undefined, { commands: 'all' })
    const r = await p.run(req(dir), () => {}, new AbortController().signal)
    expect(r.error?.kind).toBe('quota')
    const a = seen().args
    expect(a).toContain('--force')
    expect(a).not.toContain('--trust')
    expect(a).toEqual(expect.arrayContaining(['--workspace', dir]))
  })
})

describe('codex 모델 목록', () => {
  it('codex debug models JSON에서 보이는 모델만 우선순위 순으로', async () => {
    const { parseCodexModels } = await import('./cli')
    const out = JSON.stringify({
      models: [
        { slug: 'b', display_name: 'B', visibility: 'list', priority: 2 },
        { slug: 'hidden', visibility: 'hide', priority: 0 },
        { slug: 'a', display_name: 'A', visibility: 'list', priority: 1, model_messages: { instructions_template: 'x'.repeat(100) } }
      ]
    })
    expect(parseCodexModels(out)).toEqual([
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' }
    ])
    expect(parseCodexModels('not json')).toEqual([])
  })
})
