// CLI 프로바이더: 구독 요금제로 쓰는 로컬 에이전트(claude -p / codex exec / gemini -p)를 자식 프로세스로 실행
import { cleanEnv } from './env'
import { execFile, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyError, normalizeError } from '../errors'
import { parseClaudeRateLimitEvent, type LimitGroup } from '../limits'
import type { CommandPolicy, ModelInfo, Provider, ProviderError, ProviderType, RunRequest, RunResult, StreamEvent, Usage } from '../types'

export type CliType = Extract<ProviderType, 'cli-claude' | 'cli-codex' | 'cli-gemini' | 'cli-antigravity' | 'cli-cursor' | 'cli-copilot'>

export const CLI_BINARIES: Record<CliType, string> = {
  'cli-claude': 'claude',
  'cli-codex': 'codex',
  'cli-gemini': 'gemini',
  'cli-antigravity': 'agy',
  'cli-cursor': 'cursor-agent',
  'cli-copilot': 'copilot'
}

/**
 * 계정(로그인)별 설정 폴더를 지정하는 환경 변수. 같은 CLI로 여러 계정을 쓸 때 계정마다 폴더를 나눈다.
 * agy는 전용 변수가 없어 HOME을 바꾼다 (실험적: 인증이 키체인에 저장되면 계정이 섞일 수 있음).
 */
export const CONFIG_DIR_ENV: Partial<Record<CliType, string>> = {
  'cli-claude': 'CLAUDE_CONFIG_DIR',
  'cli-codex': 'CODEX_HOME',
  'cli-gemini': 'GEMINI_CLI_HOME',
  'cli-antigravity': 'HOME'
}

/** 계정 설정 폴더 → 자식 프로세스 환경 변수 */
export const accountEnv = (type: CliType, configDir?: string): NodeJS.ProcessEnv => (configDir && CONFIG_DIR_ENV[type] ? { [CONFIG_DIR_ENV[type]!]: configDir } : {})

/** 해당 계정으로 로그인하는 터미널 명령 (환경 변수 접두사는 호출 쪽에서 붙임) */
export const LOGIN_ARGS: Record<CliType, string> = {
  'cli-claude': 'auth login',
  'cli-codex': 'login',
  'cli-gemini': '',
  'cli-antigravity': 'login',
  'cli-cursor': 'login',
  'cli-copilot': 'login'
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
  /** 작업 폴더가 있을 때 셸 명령 실행 권한 */
  commands?: CommandPolicy
  commandAllow?: string[]
  /** commands='ask'일 때 권한 질문을 앱으로 받아 올 세션을 연다 (claude만) */
  permissionPrompt?: (ctx: { agent: string; cwd: string }) => Promise<{ args: string[]; env: Record<string, string>; close(): void }>
  /** 실행 중 관찰한 사용 한도 (claude의 rate_limit_event) */
  onLimits?: (g: LimitGroup) => void
}

interface ParseState {
  text: string
  usage: Usage
  stopReason: string
  error?: ProviderError
  /** 스트리밍 delta를 받았는지 (최종 결과 텍스트와 중복 방지) */
  streamed: boolean
  /** 최종 답 (copilot: phase=final_answer 메시지) */
  final?: string
}

interface CliSpec {
  /** promptInArgs면 prompt 인자로 프롬프트를 받는다 (stdin은 비움) */
  args(model: string | undefined, hasWorkdir: boolean, cwd: string, system?: string, prompt?: string, perm?: Perm): string[]
  promptInArgs?: boolean
  /** 모델 목록을 주는 하위 명령 (없으면 설정의 모델 목록) */
  modelsArgs?: string[]
  /** 모델 목록 출력 해석 (없으면 "id<TAB>이름" 줄) */
  parseModels?(out: string): ModelInfo[]
  /** stdin으로 보낼 프롬프트 */
  prompt(req: RunRequest, systemInArgs: boolean): string
  systemInArgs: boolean
  line(obj: Record<string, unknown>, st: ParseState, emit: (e: StreamEvent) => void): void
}

/** 셸 명령 권한. 작업 폴더가 없으면 항상 off (앱 전용 임시 폴더에서는 명령을 풀지 않음) */
interface Perm {
  policy: CommandPolicy
  allow: string[]
}

/** "npm run" → Bash(npm run:*). 이미 규칙 형식(Bash(...), Read 등)이면 그대로 */
export function claudeAllowRule(entry: string): string {
  const e = entry.trim()
  return /^[A-Za-z]+(\(.*\))?$/.test(e) && /^[A-Z]/.test(e) ? e : `Bash(${e}:*)`
}

/** "npm run" → shell(npm run), "npx" → shell(npx:*). 이미 규칙 형식(shell(...), write)이면 그대로 */
export function copilotAllowRule(entry: string): string {
  const e = entry.trim()
  if (/^[a-z]+(\(.*\))?$/.test(e) && (e.includes('(') || ['write', 'read', 'shell', 'url', 'memory'].includes(e))) return e
  return /\s/.test(e) ? `shell(${e})` : `shell(${e}:*)`
}

/** 작업 폴더 밖에서 읽기를 허락할 폴더 (첨부 파일 등) → CLI별 인자. codex는 샌드박스에서도 읽기는 되므로 생략 */
export function extraDirArgs(type: CliType, dirs: string[] | undefined, writeDirs: string[] = []): string[] {
  const all = [...new Set([...(dirs ?? []), ...writeDirs].filter(Boolean))]
  if (!all.length) return []
  switch (type) {
    case 'cli-claude':
    case 'cli-copilot':
    case 'cli-cursor':
      return all.flatMap((d) => ['--add-dir', d])
    case 'cli-gemini':
      return all.flatMap((d) => ['--include-directories', d])
    case 'cli-codex':
      // codex는 샌드박스에서도 어디든 읽을 수 있음 → 쓰기가 필요한 폴더만 추가
      return [...new Set(writeDirs.filter(Boolean))].flatMap((d) => ['--add-dir', d])
    default:
      return []
  }
}

const num = (v: unknown) => (typeof v === 'number' ? v : 0)

function joinMessages(req: RunRequest): string {
  if (req.messages.length === 1) return req.messages[0].content
  return req.messages.map((m) => `[${m.role === 'user' ? 'USER' : 'ASSISTANT'}]\n${m.content}`).join('\n\n')
}

const withSystem = (req: RunRequest) => (req.system ? `<instructions>\n${req.system}\n</instructions>\n\n` : '') + joinMessages(req)

/** agy 한 번 실행에만 쓰는 설정: 작업 폴더 안 읽기 도구 허용 (규칙의 경로는 접두사로 맞춰진다) */
export function agyReadSettings(dir: string): string {
  const tools = ['read_file', 'view_file', 'list_dir', 'grep_search', 'find_by_name']
  return JSON.stringify({ permissions: { allow: tools.map((t) => `${t}(${dir})`) } })
}

const SPECS: Record<CliType, CliSpec> = {
  // agy -p "<prompt>" --output-format stream-json [--model m] --mode accept-edits|plan  (Google Antigravity CLI)
  // 이벤트: {event:'init'} {event:'step_update', step_update:{step_type,state}} {event:'result', result:{status, response, error, usage}}
  'cli-antigravity': {
    systemInArgs: false,
    promptInArgs: true,
    args: (model, hasWorkdir, cwd, _system, prompt, perm) => [
      '-p',
      prompt ?? '',
      '--output-format',
      'stream-json',
      // 작업 폴더가 있을 때만 파일 편집 허용, 없으면 계획(읽기) 모드
      '--mode',
      hasWorkdir ? 'accept-edits' : 'plan',
      // 비대화형(-p)에서는 권한을 물을 수 없어 자동 거부되고 답 없이 끝난다 → 작업 폴더 읽기는 이번 실행에만 허용
      ...(hasWorkdir && perm?.policy !== 'all' ? ['--settings', agyReadSettings(cwd)] : []),
      ...(perm?.policy === 'all' ? ['--dangerously-skip-permissions'] : []),
      ...(model ? ['--model', model] : [])
    ],
    prompt: withSystem,
    // 모델 목록: `agy models` → "id<TAB>이름" 줄
    modelsArgs: ['models'],
    line(o, st, emit) {
      const ev = o.event
      if (ev === 'step_update') {
        // 실제 관찰 형식: {step_update:{step_type:'agent_response', state:'ACTIVE'|'DONE', text_delta, usage?}}
        const su = (o.step_update ?? {}) as Record<string, any>
        if (typeof su.text_delta === 'string' && su.text_delta && su.step_type === 'agent_response') {
          st.text += su.text_delta
          st.streamed = true
          emit({ type: 'text', delta: su.text_delta })
        } else if (su.step_type && !['user_input', 'agent_response'].includes(su.step_type) && su.state === 'ACTIVE') {
          emit({ type: 'status', message: `단계: ${su.step_type}` })
        }
      } else if (ev === 'result') {
        const r = (o.result ?? {}) as Record<string, any>
        const u = (r.usage ?? {}) as Record<string, unknown>
        st.usage.input = num(u.input_tokens) + num(u.cache_read_tokens)
        st.usage.output = num(u.output_tokens) + num(u.thinking_tokens)
        st.stopReason = String(r.finished_reason ?? r.status ?? '')
        if (String(r.status).toUpperCase() === 'ERROR' || r.error) {
          st.error = normalizeError({ message: String(r.error || r.finished_reason || 'agy 오류') })
        } else if (typeof r.response === 'string' && r.response.trim()) {
          // 최종 응답이 기준 (스트리밍이 없었던 경우에도 표시)
          if (!st.streamed) emit({ type: 'text', delta: r.response })
          st.text = r.response.trim()
        } else if (!st.text.trim()) {
          // 권한이 자동 거부되면 agy는 SUCCESS + 빈 응답으로 끝난다 → 성공으로 넘기지 않는다
          const denied = Array.isArray(r.denied_actions) ? (r.denied_actions as { action?: string }[]).map((d) => d.action).filter(Boolean) : []
          st.error = {
            kind: 'other',
            message: denied.length
              ? `Antigravity가 ${[...new Set(denied)].join(', ')} 권한이 필요했지만 비대화형 실행이라 자동 거부되어 답 없이 끝났습니다. 필요하면 설정에서 이 CLI의 명령 권한을 넓히세요.`
              : `Antigravity가 빈 응답으로 끝났습니다 (상태: ${String(r.status ?? '알 수 없음')}).`
          }
        }
      }
    }
  },

  // cursor-agent -p "<prompt>" --output-format stream-json [--model m] [--mode ask] [--force]  (Cursor CLI)
  // 이벤트: {type:'system',subtype:'init'} {type:'assistant',message:{content:[{type:'text',text}]}} {type:'tool_call',subtype:'started',tool_call:{shellToolCall:{args}}} {type:'result',result,is_error}
  'cli-cursor': {
    systemInArgs: false,
    promptInArgs: true,
    args: (model, hasWorkdir, cwd, _system, prompt, perm) => [
      '-p',
      prompt ?? '',
      '--output-format',
      'stream-json',
      '--workspace',
      cwd,
      // 작업 폴더가 없으면 읽기 전용 질의응답 모드, 앱 전용 임시 폴더만 신뢰 처리
      ...(hasWorkdir ? [] : ['--mode', 'ask', '--trust']),
      // 모두 허용: 명령도 묻지 않고 실행
      ...(perm?.policy === 'all' ? ['--force'] : []),
      ...(model ? ['--model', model] : [])
    ],
    prompt: withSystem,
    line(o, st, emit) {
      if (o.type === 'assistant') {
        const content = (o.message as any)?.content as any[] | undefined
        const t = content?.filter((c) => c?.type === 'text').map((c) => String(c.text ?? '')).join('') ?? ''
        if (t) {
          st.text += t
          st.streamed = true
          emit({ type: 'text', delta: t })
        }
      } else if (o.type === 'tool_call' && o.subtype === 'started') {
        const tc = (o.tool_call ?? {}) as Record<string, any>
        const kind = Object.keys(tc)[0] ?? 'tool'
        const cmd = tc[kind]?.args?.command ?? tc[kind]?.args?.path ?? ''
        emit({ type: 'status', message: `도구 사용: ${kind.replace(/ToolCall$/, '')}${cmd ? ` ${String(cmd).slice(0, 80)}` : ''}` })
      } else if (o.type === 'result') {
        const u = (o.usage ?? {}) as Record<string, unknown>
        st.usage.input = num(u.inputTokens) + num(u.input_tokens) + num(u.cacheReadTokens)
        st.usage.output = num(u.outputTokens) + num(u.output_tokens)
        st.stopReason = String(o.subtype ?? 'success')
        if (o.is_error || (typeof o.subtype === 'string' && o.subtype !== 'success')) {
          st.error = normalizeError({ message: String(o.result ?? o.error ?? o.subtype) })
        } else if (typeof o.result === 'string' && o.result.trim()) {
          st.text = o.result
        }
      } else if (o.type === 'error') {
        st.error = normalizeError({ message: String((o as any).message ?? (o as any).error ?? 'cursor 오류') })
      }
    }
  },

  // copilot -p "<prompt>" --output-format json --no-ask-user [--allow-tool …] [--model m]  (GitHub Copilot CLI)
  // 이벤트(JSONL, 실제 관찰): {type:'assistant.message_delta',data:{deltaContent}} {type:'assistant.message',data:{content,phase,outputTokens}} {type:'result',exitCode}
  'cli-copilot': {
    systemInArgs: false,
    promptInArgs: true,
    args: (model, hasWorkdir, _cwd, _system, prompt, perm) => [
      '-p',
      prompt ?? '',
      '--output-format',
      'json',
      '--no-ask-user',
      '--no-auto-update',
      '--no-color',
      // 작업 폴더가 있을 때만 파일 편집 허용 (-p 모드에서 허용되지 않은 도구는 거부됨). 모두 허용이면 모든 도구
      ...(!hasWorkdir
        ? []
        : perm?.policy === 'all'
          ? ['--allow-all-tools']
          : ['--allow-tool', 'write', ...(perm?.policy === 'allowlist' ? perm.allow.flatMap((a) => ['--allow-tool', copilotAllowRule(a)]) : [])]),
      ...(model ? ['--model', model] : [])
    ],
    prompt: withSystem,
    line(o, st, emit) {
      const d = (o.data ?? {}) as Record<string, any>
      const t = String(o.type ?? '')
      if (t === 'assistant.message_start') {
        // 도구 사용 뒤 이어지는 새 메시지와 붙지 않게
        if (st.text && !st.text.endsWith('\n')) {
          st.text += '\n\n'
          emit({ type: 'text', delta: '\n\n' })
        }
      } else if (t === 'assistant.message_delta' && typeof d.deltaContent === 'string') {
        st.text += d.deltaContent
        st.streamed = true
        emit({ type: 'text', delta: d.deltaContent })
      } else if (t === 'assistant.message') {
        st.usage.output += num(d.outputTokens)
        if (typeof d.content === 'string' && d.content) {
          if (!st.streamed) {
            st.text += d.content
            emit({ type: 'text', delta: d.content })
          }
          if (d.phase === 'final_answer' || !d.toolRequests?.length) st.final = d.content
        }
      } else if (t === 'tool.execution_start') {
        const cmd = d.arguments?.command ?? d.arguments?.path ?? ''
        emit({ type: 'status', message: `도구 사용: ${d.toolName ?? '?'}${cmd ? ` ${String(cmd).slice(0, 80)}` : ''}` })
      } else if (t === 'tool.execution_complete' && d.success === false) {
        emit({ type: 'status', message: `도구 거부·실패: ${String(d.error?.message ?? d.result?.content ?? '').slice(0, 120)}` })
      } else if (t === 'session.error' || t === 'error') {
        st.error = normalizeError({ message: String(d.message ?? d.error ?? (o as any).message ?? 'copilot 오류') })
      } else if (t === 'result') {
        st.stopReason = num(o.exitCode) === 0 ? 'end_turn' : 'error'
        if (st.final) st.text = st.final
      }
    }
  },

  // claude -p --output-format stream-json --verbose --include-partial-messages
  'cli-claude': {
    systemInArgs: true,
    args: (model, hasWorkdir, _cwd, system, _prompt, perm) => [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      // 작업 폴더가 있을 때만 파일 편집 허용. 셸 명령은 승인 없이 실행되지 않음(-p 모드에선 거부)
      // 명령 권한: all → 모든 도구 승인 없이, allowlist → 적은 명령만 허용
      '--permission-mode',
      perm?.policy === 'all' ? 'bypassPermissions' : hasWorkdir ? 'acceptEdits' : 'default',
      ...((perm?.policy === 'allowlist' || perm?.policy === 'ask') && perm.allow.length ? ['--allowedTools', ...perm.allow.map(claudeAllowRule)] : []),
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
        // 도구마다 한 줄: 이름 + 핵심 인자(명령·파일·패턴)
        for (const c of content?.filter((c) => c.type === 'tool_use') ?? []) {
          const inp = (c.input ?? {}) as Record<string, unknown>
          const arg = inp.command ?? inp.file_path ?? inp.path ?? inp.pattern ?? inp.url ?? inp.description ?? ''
          emit({ type: 'status', message: `도구 사용: ${c.name}${arg ? ` ${String(arg).replace(/\s+/g, ' ').slice(0, 120)}` : ''}` })
        }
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
    // `codex debug models`: 계정에서 쓸 수 있는 모델 카탈로그(JSON)
    modelsArgs: ['debug', 'models'],
    parseModels: parseCodexModels,
    args: (model, hasWorkdir, cwd, _system, _prompt, perm) => [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-C',
      cwd,
      // workspace-write: 작업 폴더 안에서만 쓰기 가능한 샌드박스 (명령도 그 안에서 실행)
      // all: 샌드박스 없이 (네트워크·git push 등 가능)
      ...(perm?.policy === 'all' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['-s', hasWorkdir ? 'workspace-write' : 'read-only']),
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
    args: (model, hasWorkdir, _cwd, _system, _prompt, perm) => [
      '-p',
      '',
      '--output-format',
      'stream-json',
      '--approval-mode',
      perm?.policy === 'all' ? 'yolo' : hasWorkdir ? 'auto_edit' : 'plan',
      // 작업 폴더가 없을 때 쓰는 앱 전용 빈 임시 폴더만 신뢰 처리 (사용자 폴더의 신뢰 검사는 우회하지 않음)
      ...(hasWorkdir ? [] : ['--skip-trust']),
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

/** codex debug models → 목록에 보이는(visibility: list) 모델을 우선순위 순으로 */
export function parseCodexModels(out: string): ModelInfo[] {
  try {
    const d = JSON.parse(out) as { models?: { slug?: string; display_name?: string; visibility?: string; priority?: number }[] }
    return (d.models ?? [])
      .filter((m) => m.slug && m.visibility !== 'hide')
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
      .map((m) => ({ id: m.slug!, label: m.display_name || m.slug! }))
  } catch {
    return []
  }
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
    const fallback = (this.opts.models?.length ? this.opts.models : ['default']).map((id) => ({ id }))
    const args = SPECS[this.opts.type].modelsArgs
    if (!args) return fallback
    try {
      const out = await new Promise<string>((res, rej) =>
        execFile(this.opts.bin, args, { timeout: 30_000, maxBuffer: 32 * 1024 * 1024, env: { ...cleanEnv(), ...this.opts.env } }, (e, o) => (e ? rej(e) : res(String(o))))
      )
      const spec = SPECS[this.opts.type]
      const models = spec.parseModels ? spec.parseModels(out) : parseModelLines(out)
      return models.length ? [{ id: 'default' }, ...models] : fallback
    } catch {
      return fallback
    }
  }

  async run(req: RunRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<RunResult> {
    // 물어보기: 허용 목록 밖의 도구는 앱 화면에서 사용자에게 묻는다
    const ask = this.opts.type === 'cli-claude' && !!req.cwd && this.opts.commands === 'ask' && this.opts.permissionPrompt
    let session: Awaited<ReturnType<NonNullable<CliOptions['permissionPrompt']>>> | undefined
    if (ask) {
      try {
        session = await ask({ agent: this.opts.label, cwd: req.cwd! })
      } catch (e) {
        onEvent({ type: 'status', message: `권한 질문 연결 실패 — 허용 목록 밖 명령은 거부됩니다 (${String(e).slice(0, 80)})` })
      }
    }
    try {
      return await this.spawnRun(req, onEvent, signal, [...(session?.args ?? []), ...extraDirArgs(this.opts.type, req.extraDirs, req.writeDirs)], session?.env ?? {})
    } finally {
      session?.close()
    }
  }

  private spawnRun(req: RunRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal, moreArgs: string[], moreEnv: Record<string, string>): Promise<RunResult> {
    const spec = SPECS[this.opts.type]
    const hasWorkdir = !!req.cwd
    const cwd = req.cwd || scratchDir()
    const model = req.model && req.model !== 'default' ? req.model : undefined
    const promptText = spec.prompt(req, spec.systemInArgs)
    const base = spec.args(model, hasWorkdir, cwd, spec.systemInArgs ? req.system : undefined, spec.promptInArgs ? promptText : undefined, {
      policy: hasWorkdir ? (this.opts.commands ?? 'off') : 'off',
      allow: this.opts.commandAllow ?? []
    })
    // 끝의 "-"(stdin 프롬프트 표시)는 맨 뒤에 둔다
    const tail = base[base.length - 1] === '-' ? base.splice(-1) : []
    const args = [...base, ...moreArgs, ...(this.opts.extraArgs ?? []), ...tail]
    const st: ParseState = { text: '', usage: { input: 0, output: 0 }, stopReason: '', streamed: false }

    return new Promise((resolve) => {
      let stderr = ''
      // JSON이 아닌 stdout 줄 (일부 CLI는 오류를 여기로 찍는다). 모델의 답 글과는 따로 모은다
      let rawOut = ''
      let buf = ''
      let settled = false
      let idleTimer: ReturnType<typeof setTimeout> | undefined
      let timedOut = false
      const done = (r: RunResult) => {
        if (idleTimer) clearTimeout(idleTimer)
        if (!settled) {
          settled = true
          resolve(r)
        }
      }
      const child = spawn(this.opts.bin, args, {
        cwd,
        env: { ...cleanEnv(), ...this.opts.env, ...moreEnv, NO_COLOR: '1', FORCE_COLOR: '0' },
        signal
      })
      // 시간 제한은 '출력 없이 멈춘 시간' 기준 — 오래 걸리는 작업(백그라운드 실험 등)을 진행 중에 끊지 않는다
      const idleMs = this.opts.timeoutMs ?? 20 * 60_000
      const touch = () => {
        if (idleTimer) clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          timedOut = true
          child.kill('SIGTERM')
        }, idleMs)
      }
      touch()
      const handleLine = (line: string) => {
        const s = line.trim()
        if (!s) return
        if (s.startsWith('{')) {
          try {
            const obj = JSON.parse(s) as Record<string, unknown>
            if (obj.type === 'rate_limit_event' && this.opts.onLimits) {
              const g = parseClaudeRateLimitEvent(obj)
              if (g) this.opts.onLimits(g)
            }
            spec.line(obj, st, onEvent)
            return
          } catch {
            /* JSON이 아니면 원문 텍스트로 */
          }
        }
        rawOut = (rawOut + s + '\n').slice(-20_000)
        st.text += s + '\n'
        onEvent({ type: 'text', delta: s + '\n' })
      }
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (d: string) => {
        touch()
        buf += d
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          handleLine(buf.slice(0, i))
          buf = buf.slice(i + 1)
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (d: string) => {
        touch()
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
        if (!error && timedOut) {
          error = {
            kind: 'other',
            message: `${this.opts.label}가 ${Math.round(idleMs / 60_000)}분 동안 아무 출력 없이 멈춰 있어 중지했습니다. 받은 부분까지는 위에 남겨 두었습니다.`
          }
        } else if (!error && code !== 0) {
          // 모델의 답 글(st.text)은 오류 원문이 아니다 — 오류로 보여 주거나 분류(인계 판단)에 쓰지 않는다
          const detail = (stderr.trim() || rawOut.trim()).slice(-1500)
          const exit = `종료 코드 ${code ?? '?'}${sig ? ` (${sig})` : ''}`
          error = detail
            ? { kind: classifyError({ message: detail }), message: detail }
            : { kind: 'other', message: `${this.opts.label}가 오류 메시지 없이 끝났습니다 (${exit}). 받은 부분까지는 위에 남겨 두었습니다.` }
        }
        // 계정·플랜 문제: Google이 Gemini CLI의 개인 OAuth(Code Assist for individuals) 로그인을 더 이상 받지 않음
        if (error && /no longer supported for Gemini Code Assist|migrate to the Antigravity/i.test(stderr + error.message)) {
          error = {
            kind: 'auth',
            message:
              'Gemini CLI의 Google 계정 로그인(Code Assist for individuals)이 Google 쪽에서 지원 종료되었습니다. ' +
              'GEMINI_API_KEY(AI Studio 키)로 인증하거나 Vertex AI를 쓰거나, Antigravity CLI(agy) 프로바이더를 사용하세요. [원문] ' +
              (/An unexpected critical error occurred: (.*)/.exec(stderr)?.[1] ?? error.message).slice(0, 300)
          }
        }
        // agy: stderr의 AGY_ERROR JSON에 더 자세한 원문이 있음
        const agy = /AGY_ERROR: (\{.*\})/.exec(stderr)?.[1]
        if (error && agy) {
          try {
            const j = JSON.parse(agy) as { short_error?: string }
            if (j.short_error) error = { ...error, kind: classifyError({ message: j.short_error }), message: j.short_error }
          } catch {
            /* 무시 */
          }
        }
        if (error && error.kind === 'other' && /not running in a trusted directory/i.test(stderr + error.message)) {
          error = { kind: 'auth', message: 'Gemini CLI가 이 폴더를 신뢰하지 않습니다. 설정 > Gemini CLI 추가 인자에 --skip-trust 를 넣거나 터미널에서 폴더를 신뢰하세요.' }
        }
        done({ text: st.text.trim(), usage: st.usage, stopReason: error ? 'error' : st.stopReason || 'end_turn', error })
      })
      child.stdin.on('error', () => {})
      child.stdin.end(spec.promptInArgs ? '' : promptText)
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

/** `agy models` 출력: "id<TAB>표시 이름" 줄들 (안내 문구 줄은 무시) */
export function parseModelLines(out: string): ModelInfo[] {
  return out
    .split('\n')
    .map((l) => l.split('\t'))
    .filter((p) => p.length >= 2 && /^[A-Za-z0-9._-]+$/.test(p[0].trim()))
    .map((p) => ({ id: p[0].trim(), label: p[1].trim() }))
}
