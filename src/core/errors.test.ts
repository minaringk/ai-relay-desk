import { describe, expect, it } from 'vitest'
import { classifyError, normalizeThrown, parseErrorBody } from './errors'

describe('에러 정규화', () => {
  it.each([
    [{ status: 429, code: 'insufficient_quota', message: 'You exceeded your current quota' }, 'quota'],
    [{ status: 429, message: 'Rate limit reached for requests' }, 'rate_limit'],
    [{ status: 429 }, 'rate_limit'],
    [{ status: 400, code: 'context_length_exceeded', message: "This model's maximum context length is 128000 tokens" }, 'context_overflow'],
    [{ status: 400, message: 'prompt is too long: 210000 tokens > 200000 maximum' }, 'context_overflow'],
    [{ status: 400, message: 'Your credit balance is too low to access the Anthropic API' }, 'quota'],
    [{ status: 529, code: 'overloaded_error', message: 'Overloaded' }, 'rate_limit'],
    [{ status: 429, code: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for metric generate_content' }, 'quota'],
    [{ status: 401, code: 'authentication_error', message: 'invalid x-api-key' }, 'auth'],
    [{ status: 400, code: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' }, 'auth'],
    [{ message: "Claude AI usage limit reached|1700000000" }, 'quota'],
    [{ message: "You've hit your usage limit. Upgrade to Pro" }, 'quota'],
    [{ status: 500, message: 'internal' }, 'network'],
    [{ status: 400, message: 'bad request' }, 'other']
  ])('%j → %s', (raw, kind) => {
    expect(classifyError(raw)).toBe(kind)
  })

  it('HTTP 본문 파싱 (OpenAI / Anthropic / Gemini 형식)', () => {
    expect(parseErrorBody(429, '{"error":{"message":"quota","type":"insufficient_quota","code":"insufficient_quota"}}').code).toBe('insufficient_quota')
    expect(parseErrorBody(529, '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}').code).toBe('overloaded_error')
    expect(parseErrorBody(429, '[{"error":{"code":429,"message":"Resource has been exhausted","status":"RESOURCE_EXHAUSTED"}}]').message).toContain('exhausted')
    const h = new Headers({ 'retry-after': '7' })
    expect(parseErrorBody(429, 'x', h).retryAfterMs).toBe(7000)
  })

  it('fetch 예외는 network로', () => {
    expect(normalizeThrown(new TypeError('fetch failed')).kind).toBe('network')
  })
})
