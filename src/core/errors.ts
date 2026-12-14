// 프로바이더 에러 정규화 — 상태코드·에러코드·메시지 문자열 → ErrorKind 매핑 테이블 (이 파일 하나에 모음)
import type { ErrorKind, ProviderError } from './types'

/** 메시지/에러코드 패턴. 위에서부터 먼저 매칭되는 규칙이 이긴다. */
export const MESSAGE_RULES: { kind: ErrorKind; pattern: RegExp }[] = [
  // 컨텍스트 초과 — "rate"보다 먼저 검사 (일부 메시지에 'limit'이 같이 들어있음)
  { kind: 'context_overflow', pattern: /context[_ ]length|context[_ ]window|maximum context|too many tokens|prompt is too long|input is too long|context_length_exceeded|exceeds the (maximum|max) (number of )?tokens|token limit exceeded|request too large/i },
  // 쿼터/크레딧 소진·구독 사용량 한도
  { kind: 'quota', pattern: /insufficient_quota|exceeded your current quota|quota exceeded|resource[_ ]exhausted.*quota|credit balance is too low|billing|usage limit|out of credits|(?<!rate )limit reached|quota reached|upgrade your subscription|you've hit your limit|monthly limit|plan limit/i },
  // 레이트 리밋
  { kind: 'rate_limit', pattern: /rate[_ ]limit|too many requests|rate_limit_exceeded|overloaded|resource[_ ]exhausted|try again later|slow down/i },
  // 인증
  { kind: 'auth', pattern: /invalid[_ ]api[_ ]key|incorrect api key|authentication|unauthori[sz]ed|permission[_ ]denied|api key not valid|invalid x-api-key|not logged in|please log ?in|login required/i },
  // 네트워크
  { kind: 'network', pattern: /ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket hang up|timed? ?out/i }
]

/** HTTP 상태코드 기본 매핑 (메시지 규칙이 우선) */
export const STATUS_RULES: Record<number, ErrorKind> = {
  401: 'auth',
  403: 'auth',
  402: 'quota',
  408: 'network',
  413: 'context_overflow',
  429: 'rate_limit',
  502: 'network',
  503: 'rate_limit',
  504: 'network',
  529: 'rate_limit' // Anthropic overloaded
}

export interface RawError {
  status?: number
  /** 에러 코드/타입 문자열 (예: insufficient_quota, rate_limit_error) */
  code?: string
  message?: string
  retryAfterMs?: number
}

export function classifyError(raw: RawError): ErrorKind {
  const text = `${raw.code ?? ''} ${raw.message ?? ''}`
  for (const r of MESSAGE_RULES) if (r.pattern.test(text)) return r.kind
  if (raw.status != null && STATUS_RULES[raw.status]) return STATUS_RULES[raw.status]
  if (raw.status != null && raw.status >= 500) return 'network'
  return 'other'
}

export function normalizeError(raw: RawError): ProviderError {
  return {
    kind: classifyError(raw),
    message: (raw.message || raw.code || `HTTP ${raw.status ?? '?'}`).slice(0, 2000),
    status: raw.status,
    retryAfterMs: raw.retryAfterMs
  }
}

/** fetch 등에서 throw된 예외를 정규화 */
export function normalizeThrown(e: unknown): ProviderError {
  if (e && typeof e === 'object' && 'kind' in e && 'message' in e) return e as ProviderError
  const err = e as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } }
  if (err?.name === 'AbortError') return { kind: 'other', message: '사용자가 중지함' }
  const msg = [err?.message, err?.code, err?.cause?.code, err?.cause?.message].filter(Boolean).join(' ')
  const kind = classifyError({ message: msg })
  return { kind: kind === 'other' ? 'network' : kind, message: msg || String(e) }
}

/** HTTP 에러 응답 본문(JSON 또는 텍스트)에서 code/message 추출 */
export function parseErrorBody(status: number, body: string, headers?: Headers): RawError {
  let code: string | undefined
  let message: string | undefined
  try {
    const j = JSON.parse(body)
    const e = Array.isArray(j) ? j[0]?.error : (j.error ?? j)
    if (typeof e === 'string') message = e
    else if (e) {
      code = e.code ?? e.type ?? e.status
      message = e.message ?? JSON.stringify(e)
    }
  } catch {
    message = body.slice(0, 500)
  }
  let retryAfterMs: number | undefined
  const ra = headers?.get('retry-after')
  if (ra && !Number.isNaN(Number(ra))) retryAfterMs = Number(ra) * 1000
  return { status, code: code != null ? String(code) : undefined, message, retryAfterMs }
}

/** 인계 대상 에러인지 (스펙 §4 트리거) */
export function isHandoffKind(kind: ErrorKind): boolean {
  return kind === 'quota' || kind === 'rate_limit' || kind === 'context_overflow'
}
