import { describe, expect, it } from 'vitest'
import { AnthropicProvider } from './anthropic'
import { GeminiProvider } from './gemini'
import { OpenAIProvider } from './openai'
import type { FetchFn } from './http'

function sseResponse(events: string[]): Response {
  const body = events.join('')
  return new Response(new ReadableStream({
    start(c) {
      // 청크 경계가 이벤트 중간에 걸리도록 잘게 쪼갬
      const bytes = new TextEncoder().encode(body)
      for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7))
      c.close()
    }
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function fakeFetch(res: () => Response, seen: { url?: string; init?: RequestInit }): FetchFn {
  return (async (url: string, init?: RequestInit) => {
    seen.url = url
    seen.init = init
    return res()
  }) as FetchFn
}

const sig = () => new AbortController().signal

describe('Anthropic 어댑터', () => {
  it('스트리밍 텍스트와 사용량 파싱', async () => {
    const seen: { url?: string; init?: RequestInit } = {}
    const p = new AnthropicProvider({ id: 'anthropic', label: 'A', apiKey: 'sk-test', fetchFn: fakeFetch(() => sseResponse([
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"output_tokens":1}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"안녕"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"하세요"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}\n\n'
    ]), seen) })
    const deltas: string[] = []
    const r = await p.run({ model: 'claude-x', system: 'sys', messages: [{ role: 'user', content: 'hi' }] }, (e) => e.type === 'text' && deltas.push(e.delta), sig())
    expect(r.text).toBe('안녕하세요')
    expect(deltas.join('')).toBe('안녕하세요')
    expect(r.usage).toEqual({ input: 12, output: 5 })
    expect(r.stopReason).toBe('end_turn')
    expect(seen.url).toBe('https://api.anthropic.com/v1/messages')
    expect((seen.init!.headers as Record<string, string>)['x-api-key']).toBe('sk-test')
    expect(JSON.parse(seen.init!.body as string).system).toBe('sys')
  })

  it('HTTP 429 insufficient quota → quota', async () => {
    const p = new AnthropicProvider({ id: 'a', label: 'A', apiKey: 'k', fetchFn: fakeFetch(() => new Response('{"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your rate limit"}}', { status: 429 }), {}) })
    const r = await p.run({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, () => {}, sig())
    expect(r.error?.kind).toBe('rate_limit')
  })
})

describe('OpenAI / 호환 어댑터', () => {
  it('chat completions 스트림 + usage', async () => {
    const seen: { url?: string; init?: RequestInit } = {}
    const p = new OpenAIProvider({ id: 'ollama', label: 'O', baseUrl: 'http://localhost:11434/v1/', fetchFn: fakeFetch(() => sseResponse([
      'data: {"choices":[{"delta":{"role":"assistant","content":"Hel"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n',
      'data: [DONE]\n\n'
    ]), seen) })
    const r = await p.run({ model: 'llama', system: 's', messages: [{ role: 'user', content: 'hi' }] }, () => {}, sig())
    expect(r.text).toBe('Hello')
    expect(r.usage).toEqual({ input: 3, output: 2 })
    expect(seen.url).toBe('http://localhost:11434/v1/chat/completions')
    const body = JSON.parse(seen.init!.body as string)
    expect(body.messages[0]).toEqual({ role: 'system', content: 's' })
    expect((seen.init!.headers as Record<string, string>).authorization).toBeUndefined()
  })

  it('insufficient_quota → quota', async () => {
    const p = new OpenAIProvider({ id: 'openai', label: 'O', apiKey: 'k', fetchFn: fakeFetch(() => new Response('{"error":{"message":"You exceeded your current quota","type":"insufficient_quota","code":"insufficient_quota"}}', { status: 429 }), {}) })
    const r = await p.run({ model: 'gpt', messages: [{ role: 'user', content: 'x' }] }, () => {}, sig())
    expect(r.error?.kind).toBe('quota')
  })

  it('context_length_exceeded → context_overflow', async () => {
    const p = new OpenAIProvider({ id: 'openai', label: 'O', apiKey: 'k', fetchFn: fakeFetch(() => new Response('{"error":{"message":"This model\'s maximum context length is 8192 tokens","code":"context_length_exceeded"}}', { status: 400 }), {}) })
    const r = await p.run({ model: 'gpt', messages: [{ role: 'user', content: 'x' }] }, () => {}, sig())
    expect(r.error?.kind).toBe('context_overflow')
  })
})

describe('Gemini 어댑터', () => {
  it('SSE 스트림 + usageMetadata, assistant→model 변환', async () => {
    const seen: { url?: string; init?: RequestInit } = {}
    const p = new GeminiProvider({ id: 'gemini', label: 'G', apiKey: 'g', fetchFn: fakeFetch(() => sseResponse([
      'data: {"candidates":[{"content":{"parts":[{"text":"가"}],"role":"model"}}]}\r\n\r\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"나"}],"role":"model"},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":2}}\r\n\r\n'
    ]), seen) })
    const r = await p.run({ model: 'gemini-pro', system: 'S', messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }] }, () => {}, sig())
    expect(r.text).toBe('가나')
    expect(r.usage).toEqual({ input: 4, output: 2 })
    expect(seen.url).toContain('/models/gemini-pro:streamGenerateContent?alt=sse')
    const body = JSON.parse(seen.init!.body as string)
    expect(body.contents.map((c: { role: string }) => c.role)).toEqual(['user', 'model', 'user'])
    expect(body.systemInstruction.parts[0].text).toBe('S')
  })

  it('RESOURCE_EXHAUSTED quota → quota', async () => {
    const p = new GeminiProvider({ id: 'g', label: 'G', apiKey: 'g', fetchFn: fakeFetch(() => new Response('{"error":{"code":429,"message":"You exceeded your current quota","status":"RESOURCE_EXHAUSTED"}}', { status: 429 }), {}) })
    const r = await p.run({ model: 'x', messages: [{ role: 'user', content: 'x' }] }, () => {}, sig())
    expect(r.error?.kind).toBe('quota')
  })
})
