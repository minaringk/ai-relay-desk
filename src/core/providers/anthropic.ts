import { normalizeError, normalizeThrown } from '../errors'
import type { ModelInfo, Provider, RunRequest, RunResult, StreamEvent } from '../types'
import { getJson, postJson, trimSlash, type FetchFn } from './http'
import { parseSse } from './sse'

export interface AnthropicOptions {
  id: string
  label: string
  apiKey: string
  baseUrl?: string
  fallbackModels?: string[]
  fetchFn?: FetchFn
}

export class AnthropicProvider implements Provider {
  readonly kind = 'api' as const
  readonly id: string
  readonly label: string
  private base: string
  private fetchFn: FetchFn

  constructor(private opts: AnthropicOptions) {
    this.id = opts.id
    this.label = opts.label
    this.base = trimSlash(opts.baseUrl || 'https://api.anthropic.com')
    this.fetchFn = opts.fetchFn ?? fetch
  }

  private headers(): Record<string, string> {
    return { 'x-api-key': this.opts.apiKey, 'anthropic-version': '2023-06-01' }
  }

  async listModels(): Promise<ModelInfo[]> {
    const j = await getJson<{ data: { id: string; display_name?: string }[] }>(
      this.fetchFn,
      `${this.base}/v1/models?limit=100`,
      this.headers()
    )
    return j.data.map((m) => ({ id: m.id, label: m.display_name }))
  }

  async run(req: RunRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<RunResult> {
    const result: RunResult = { text: '', usage: { input: 0, output: 0 }, stopReason: '' }
    const { res, error } = await postJson(
      this.fetchFn,
      `${this.base}/v1/messages`,
      this.headers(),
      {
        model: req.model,
        max_tokens: req.maxTokens ?? 8192,
        system: req.system || undefined,
        messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
        temperature: req.temperature,
        stream: true
      },
      signal
    )
    if (error) return { ...result, stopReason: 'error', error }
    try {
      for await (const ev of parseSse(res!.body!)) {
        if (!ev.data || ev.data === '[DONE]') continue
        const d = JSON.parse(ev.data)
        switch (d.type) {
          case 'message_start':
            result.usage.input = d.message?.usage?.input_tokens ?? 0
            result.usage.output = d.message?.usage?.output_tokens ?? 0
            break
          case 'content_block_delta':
            if (d.delta?.type === 'text_delta' && d.delta.text) {
              result.text += d.delta.text
              onEvent({ type: 'text', delta: d.delta.text })
            }
            break
          case 'message_delta':
            if (d.usage?.output_tokens != null) result.usage.output = d.usage.output_tokens
            if (d.usage?.input_tokens != null) result.usage.input = d.usage.input_tokens
            if (d.delta?.stop_reason) result.stopReason = d.delta.stop_reason
            break
          case 'error':
            result.error = normalizeError({ code: d.error?.type, message: d.error?.message })
            result.stopReason = 'error'
            break
        }
      }
    } catch (e) {
      result.error = normalizeThrown(e)
      result.stopReason = 'error'
    }
    if (!result.error && result.stopReason === 'model_context_window_exceeded') {
      result.error = { kind: 'context_overflow', message: '모델 컨텍스트 창 초과' }
    }
    return result
  }
}
