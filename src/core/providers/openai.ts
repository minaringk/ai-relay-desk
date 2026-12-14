// OpenAI 및 OpenAI-호환(OpenRouter, Ollama, LM Studio, vLLM...) Chat Completions 어댑터
import { normalizeError, normalizeThrown } from '../errors'
import type { ModelInfo, Provider, RunRequest, RunResult, StreamEvent } from '../types'
import { getJson, postJson, trimSlash, type FetchFn } from './http'
import { parseSse } from './sse'

export interface OpenAIOptions {
  id: string
  label: string
  apiKey?: string
  /** 기본 https://api.openai.com/v1 — 호환 서버는 /v1 까지 포함한 주소 */
  baseUrl?: string
  fetchFn?: FetchFn
}

export class OpenAIProvider implements Provider {
  readonly kind = 'api' as const
  readonly id: string
  readonly label: string
  private base: string
  private fetchFn: FetchFn

  constructor(private opts: OpenAIOptions) {
    this.id = opts.id
    this.label = opts.label
    this.base = trimSlash(opts.baseUrl || 'https://api.openai.com/v1')
    this.fetchFn = opts.fetchFn ?? fetch
  }

  private headers(): Record<string, string> {
    return this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {}
  }

  async listModels(): Promise<ModelInfo[]> {
    const j = await getJson<{ data: { id: string }[] }>(this.fetchFn, `${this.base}/models`, this.headers())
    return j.data.map((m) => ({ id: m.id })).sort((a, b) => a.id.localeCompare(b.id))
  }

  async run(req: RunRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<RunResult> {
    const result: RunResult = { text: '', usage: { input: 0, output: 0 }, stopReason: '' }
    const messages = [
      ...(req.system ? [{ role: 'system', content: req.system }] : []),
      ...req.messages.map((m) => ({ role: m.role, content: m.content }))
    ]
    const body: Record<string, unknown> = {
      model: req.model,
      messages,
      stream: true,
      stream_options: { include_usage: true }
    }
    if (req.maxTokens) body.max_completion_tokens = req.maxTokens
    if (req.temperature != null) body.temperature = req.temperature
    const { res, error } = await postJson(this.fetchFn, `${this.base}/chat/completions`, this.headers(), body, signal)
    if (error) return { ...result, stopReason: 'error', error }
    try {
      for await (const ev of parseSse(res!.body!)) {
        if (!ev.data || ev.data === '[DONE]') continue
        const d = JSON.parse(ev.data)
        if (d.error) {
          result.error = normalizeError({ code: d.error.code ?? d.error.type, message: d.error.message })
          result.stopReason = 'error'
          continue
        }
        const choice = d.choices?.[0]
        const delta = choice?.delta?.content
        if (delta) {
          result.text += delta
          onEvent({ type: 'text', delta })
        }
        if (choice?.finish_reason) result.stopReason = choice.finish_reason
        if (d.usage) {
          result.usage.input = d.usage.prompt_tokens ?? result.usage.input
          result.usage.output = d.usage.completion_tokens ?? result.usage.output
        }
      }
    } catch (e) {
      result.error = normalizeThrown(e)
      result.stopReason = 'error'
    }
    return result
  }
}
