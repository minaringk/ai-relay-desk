// 실제 키 없이 동작하는 모의 프로바이더. 지정한 호출 차례에서 quota/context 등 에러를 던질 수 있다.
import type { ErrorKind, ModelInfo, Provider, RunRequest, RunResult, StreamEvent, Usage } from '../types'

export interface MockTurn {
  text?: string
  error?: ErrorKind
  errorMessage?: string
  usage?: Usage
}

export interface MockOptions {
  id: string
  label?: string
  models?: string[]
  /** N번째 호출(1부터)에서 에러 주입 */
  failAt?: { call: number; kind: ErrorKind }[]
  /** 호출별 응답을 직접 지정 (failAt보다 우선) */
  script?: (req: RunRequest, call: number) => MockTurn | undefined
  /** 스트리밍 청크 사이 지연(ms) */
  chunkDelayMs?: number
}

const ERROR_MESSAGES: Record<ErrorKind, string> = {
  quota: 'insufficient_quota: You exceeded your current quota (mock)',
  rate_limit: 'rate_limit_exceeded: Too many requests (mock)',
  context_overflow: 'context_length_exceeded: maximum context length reached (mock)',
  auth: 'invalid_api_key (mock)',
  network: 'ECONNRESET (mock)',
  other: 'unknown error (mock)'
}

export class MockProvider implements Provider {
  readonly kind = 'api' as const
  readonly id: string
  readonly label: string
  /** 테스트 검증용: 받은 요청 기록 */
  readonly calls: RunRequest[] = []
  private reviewCalls = 0

  constructor(private opts: MockOptions) {
    this.id = opts.id
    this.label = opts.label ?? `Mock (${opts.id})`
  }

  async listModels(): Promise<ModelInfo[]> {
    return (this.opts.models ?? ['mock-small', 'mock-large']).map((id) => ({ id }))
  }

  async run(req: RunRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<RunResult> {
    this.calls.push(structuredClone(req))
    const call = this.calls.length
    const turn = this.opts.script?.(req, call) ?? this.defaultTurn(req, call)
    const inputTokens = Math.ceil(JSON.stringify(req.messages).length / 4) + Math.ceil((req.system ?? '').length / 4)
    if (turn.error) {
      return {
        text: '',
        usage: { input: 0, output: 0 },
        stopReason: 'error',
        error: { kind: turn.error, message: turn.errorMessage ?? ERROR_MESSAGES[turn.error], status: turn.error === 'rate_limit' ? 429 : undefined }
      }
    }
    const text = turn.text ?? ''
    for (const chunk of text.match(/[\s\S]{1,24}/g) ?? []) {
      if (signal.aborted) return { text: '', usage: { input: 0, output: 0 }, stopReason: 'error', error: { kind: 'other', message: '사용자가 중지함' } }
      onEvent({ type: 'text', delta: chunk })
      if (this.opts.chunkDelayMs) await new Promise((r) => setTimeout(r, this.opts.chunkDelayMs))
    }
    return { text, usage: turn.usage ?? { input: inputTokens, output: Math.ceil(text.length / 4) }, stopReason: 'end_turn' }
  }

  private defaultTurn(req: RunRequest, call: number): MockTurn {
    const fail = this.opts.failAt?.find((f) => f.call === call)
    if (fail) return { error: fail.kind }
    const last = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? ''
    const sys = req.system ?? ''
    // 역할별 그럴듯한 기본 응답 (앱 데모용)
    if (/REVIEWER/.test(sys) && last.includes('<worker_output>')) {
      // 리뷰는 FAIL → PASS 순으로 번갈아
      return { text: ++this.reviewCalls % 2 === 0 ? 'VERDICT: PASS\n문제 없음 (mock 리뷰)' : 'VERDICT: FAIL\n- 예외 처리 보강 필요 (mock 리뷰)' }
    }
    if (/JUDGE/.test(sys)) return { text: `종합 답변 (mock judge)\n근거: [1] 응답 1의 핵심을 채택.` }
    // 엔진이 보낸 메시지라면 "# 지금 할 일" 부분만 요약
    const task = last.includes('# 지금 할 일') ? last.slice(last.lastIndexOf('# 지금 할 일') + '# 지금 할 일'.length) : last
    const firstLine = task.split('\n').find((l) => l.trim()) ?? ''
    return {
      text: `[${this.id}:${req.model}] 응답 #${call}\n요청 요약: ${firstLine.slice(0, 80)}\n\n<ledger>\n## 완료\n- mock 응답 #${call} 작성\n</ledger>`
    }
  }
}
