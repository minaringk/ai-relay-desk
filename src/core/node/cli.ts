// CLI 프로바이더: 구독 요금제로 쓰는 로컬 에이전트(claude -p / codex exec / gemini -p)를 자식 프로세스로 실행
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyError, normalizeError } from '../errors'
import type { ModelInfo, Provider, ProviderError, ProviderType, RunRequest, RunResult, StreamEvent, Usage } from '../types'

export type CliType = Extract<ProviderType, 'cli-claude' | 'cli-codex' | 'cli-gemini'>

export const CLI_BINARIES: Record<CliType, string> = {
  'cli-claude': 'claude',
  'cli-codex': 'codex',
  'cli-gemini': 'gemini'
}

export interface CliOptions {
  id: string
  label: string
  type: CliType
  /** 실행 파일 절대 경로 */
  bin: string
  models?: string[]
  /** 사용자가 설정에서 추가한 인자 (예: gemini의 --skip-trust) */
  extraArgs?: string[]
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}

interface ParseState {
  text: string
  usage: Usage
  stopReason: string
  error?: ProviderError
  /** 스트리밍 delta를 받았는지 (최종 결과 텍스트와 중복 방지) */
  streamed: boolean
}

interface CliSpec {
  args(model: string | undefined, hasWorkdir: boolean, cwd: string, system?: string): string[]
  /** stdin으로 보낼 프롬프트 */
  prompt(req: RunRequest, systemInArgs: boolean): string
  systemInArgs: boolean
  line(obj: Record<string, unknown>, st: ParseState, emit: (e: StreamEvent) => void): void
}

const num = (v: unknown) => (typeof v === 'number' ? v : 0)

function joinMessages(req: RunRequest): string {
  if (req.messages.length === 1) return req.messages[0].content
  return req.messages.map((m) => `[${m.role === 'user' ? 'USER' : 'ASSISTANT'}]\n${m.content}`).join('\n\n')
}

const withSystem = (req: RunRequest) => (req.system ? `<instructions>\n${req.system}\n</instructions>\n\n` : '') + joinMessages(req)

const SPECS: Record<CliType, CliSpec> = {
  // claude -p --output-format stream-json --verbose --include-partial-messages
  'cli-claude': {
    systemInArgs: true,
    args: (model, hasWorkdir, _cwd, system) => [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      // 작업 폴더가 있을 때만 파일 편집 허용. 셸 명령은 승인 없이 실행되지 않음(-p 모드에선 거부)
      '--permission-mode',
      hasWorkdir ? 'acceptEdits' : 'default',
      ...(system ? ['--append-system-prompt', system] : []),
      ...(model ? ['--model', model] : [])
    ],
    prompt: (req) => joinMessages(req),
    line(o, st, emit) {
      if (o.type === 'stream_event') {
        const ev = o.event as Record<string, any>
        if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && !o.parent_tool_use_id) {
          st.text += ev.delta.text
          st.streamed = true
          emit({ type: 'text', delta: ev.delta.text })
        }
      } else if (o.type === 'assistant' && !o.parent_tool_use_id) {
        const content = (o.message as any)?.content as any[] | undefined
        const tools = content?.filter((c) => c.type === 'tool_use').map((c) => c.name)
        if (tools?.length) emit({ type: 'status', message: `도구 사용: ${tools.join(', ')}` })
        // 스트리밍이 꺼진 환경 대비
        if (!st.streamed) {
          const t = content?.filter((c) => c.type === 'text').map((c) => c.text).join('') ?? ''
          if (t) {
            st.text += t
            emit({ type: 'text', delta: t })
          }
        }
        // 다음 턴(도구 사용 후)의 텍스트와 붙지 않게
        if (st.streamed && st.text && !st.text.endsWith('\n')) st.text += '\n'
      } else if (o.type === 'result') {
        const u = o.usage as Record<string, unknown> | undefined
        if (u) {
          st.usage.input = num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens)
          st.usage.output = num(u.output_tokens)
        }
        st.stopReason = String(o.stop_reason ?? o.subtype ?? 'end_turn')
        if (o.is_error || (typeof o.subtype === 'string' && o.subtype.startsWith('error'))) {
          const msg = String(o.result ?? o.error ?? o.subtype)
          st.error = normalizeError({ message: msg })
        } else if (typeof o.result === 'string' && o.result.trim()) {
          // 최종 답은 마지막 턴의 텍스트 — 중간 도구 사용 설명보다 이것을 우선
          st.text = o.result
        }
      }
    }
  },

  // codex exec --json [-m model] -C cwd -s sandbox -   (프롬프트는 stdin)
  'cli-codex': {
    systemInArgs: false,
    args: (model, hasWorkdir, cwd) => [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-C',
      cwd,
      // workspace-write: 작업 폴더 안에서만 쓰기 가능한 샌드박스
      '-s',
      hasWorkdir ? 'workspace-write' : 'read-only',
      ...(model ? ['-m', model] : []),
      '-'
    ],
    prompt: withSystem,
    line(o, st, emit) {
      const item = o.item as Record<string, any> | undefined
      if (o.type === 'item.completed' && item?.type === 'agent_message' && item.text) {
        const prefix = st.text ? '\n\n' : ''
        st.text += prefix + item.text
        emit({ type: 'text', delta: prefix + item.text })
      } else if ((o.type === 'item.started' || o.type === 'item.completed') && item?.type === 'command_execution') {
        emit({ type: 'status', message: `명령: ${String(item.command ?? '').slice(0, 80)}` })
      } else if (o.type === 'item.completed' && item?.type === 'file_change') {
        emit({ type: 'status', message: '파일 변경' })
      } else if (o.type === 'turn.completed') {
        const u = o.usage as Record<string, unknown> | undefined
        st.usage.input += num(u?.input_tokens)
        st.usage.output += num(u?.output_tokens) + num(u?.reasoning_output_tokens)
        st.stopReason = 'end_turn'
      } else if (o.type === 'turn.failed' || o.type === 'error') {
        const msg = String((o.error as any)?.message ?? o.message ?? 'codex 오류')
        st.error = normalizeError({ message: msg })
      }
      // item.type === 'error' 는 경고(예: 실험 기능 안내)라 무시
    }
  },

  // gemini -p "" --output-format stream-json [-m model] --approval-mode ...  (프롬프트는 stdin)
  'cli-gemini': {
    systemInArgs: false,
    args: (model, hasWorkdir) => [
      '-p',
      '',
      '--output-format',
      'stream-json',
      '--approval-mode',
      hasWorkdir ? 'auto_edit' : 'plan',
      ...(model ? ['-m', model] : [])
    ],
    prompt: withSystem,
    line(o, st, emit) {
      if (o.type === 'message' && o.role === 'assistant' && typeof o.content === 'string') {
        st.text += o.content
        emit({ type: 'text', delta: o.content })
      } else if (o.type === 'tool_use') {
        emit({ type: 'status', message: `도구 사용: ${String(o.tool_name ?? o.name ?? '')}` })
      } else if (o.type === 'result') {
        const s = (o.stats ?? {}) as Record<string, unknown>
        st.usage.input = num(s.input_tokens ?? s.input)
        st.usage.output = num(s.output_tokens ?? s.output)
        st.stopReason = String(o.status ?? 'success')
        if (o.status === 'error') st.error = normalizeError({ message: String((o.error as any)?.message ?? 'gemini 오류') })
      } else if (o.type === 'error') {
        if (o.severity !== 'warning') st.error = normalizeError({ message: String(o.message ?? 'gemini 오류') })
      }
    }
  }
}

/** 작업 폴더가 없을 때 CLI가 홈 폴더를 건드리지 않도록 쓰는 빈 폴더 */
function scratchDir(): string {
  const d = join(tmpdir(), 'ai-relay-desk-scratch')
  mkdirSync(d, { recursive: true })
  return d
}

export class CliProvider implements Provider {
  readonly kind = 'cli' as const
  readonly id: string
  readonly label: string

  constructor(private opts: CliOptions) {
    this.id = opts.id
    this.label = opts.label
  }

  async listModels(): Promise<ModelInfo[]> {
    return (this.opts.models?.length ? this.opts.models : ['default']).map((id) => ({ id }))
  }

  run(req: RunRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<RunResult> {
    const spec = SPECS[this.opts.type]
    const hasWorkdir = !!req.cwd
    const cwd = req.cwd || scratchDir()
    const model = req.model && req.model !== 'default' ? req.model : undefined
    const args = [...spec.args(model, hasWorkdir, cwd, spec.systemInArgs ? req.system : undefined), ...(this.opts.extraArgs ?? [])]
    const st: ParseState = { text: '', usage: { input: 0, output: 0 }, stopReason: '', streamed: false }

    return new Promise((resolve) => {
      let stderr = ''
      let buf = ''
      let settled = false
      const done = (r: RunResult) => {
        if (!settled) {
          settled = true
          resolve(r)
        }
      }
      const child = spawn(this.opts.bin, args, {
        cwd,
        env: { ...process.env, ...this.opts.env, NO_COLOR: '1', FORCE_COLOR: '0' },
        signal,
        timeout: this.opts.timeoutMs ?? 20 * 60_000
      })
      const handleLine = (line: string) => {
        const s = line.trim()
        if (!s) return
        if (s.startsWith('{')) {
          try {
            spec.line(JSON.parse(s), st, onEvent)
            return
          } catch {
            /* JSON이 아니면 원문 텍스트로 */
          }
        }
        st.text += s + '\n'
        onEvent({ type: 'text', delta: s + '\n' })
      }
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (d: string) => {
        buf += d
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          handleLine(buf.slice(0, i))
          buf = buf.slice(i + 1)
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (d: string) => {
        stderr = (stderr + d).slice(-20_000)
      })
      child.on('error', (e: NodeJS.ErrnoException) => {
        if (e.name === 'AbortError') return done({ text: st.text, usage: st.usage, stopReason: 'error', error: { kind: 'other', message: '사용자가 중지함' } })
        done({ text: st.text, usage: st.usage, stopReason: 'error', error: { kind: e.code === 'ENOENT' ? 'auth' : 'other', message: `${this.opts.bin} 실행 실패: ${e.message}` } })
      })
      child.on('close', (code, sig) => {
        if (buf) handleLine(buf)
        if (signal.aborted) return done({ text: st.text, usage: st.usage, stopReason: 'error', error: { kind: 'other', message: '사용자가 중지함' } })
        let error = st.error
        if (!error && code !== 0) {
          const msg = (stderr.trim() || st.text.trim() || `종료 코드 ${code}${sig ? ` (${sig})` : ''}`).slice(-1500)
          error = { kind: classifyError({ message: msg }), message: msg }
        }
        if (error && error.kind === 'other' && /not running in a trusted directory/i.test(stderr + error.message)) {
          error = { kind: 'auth', message: 'Gemini CLI가 이 폴더를 신뢰하지 않습니다. 설정 > Gemini CLI 추가 인자에 --skip-trust 를 넣거나 터미널에서 폴더를 신뢰하세요.' }
        }
        done({ text: st.text.trim(), usage: st.usage, stopReason: error ? 'error' : st.stopReason || 'end_turn', error })
      })
      child.stdin.on('error', () => {})
      child.stdin.end(spec.prompt(req, spec.systemInArgs))
    })
  }
}

/** "--a b 'c d'" → ['--a','b','c d'] */
export function splitArgs(s: string | undefined): string[] {
  if (!s?.trim()) return []
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}
