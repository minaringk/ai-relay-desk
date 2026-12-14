import { normalizeError, normalizeThrown } from '../errors'
import type { ModelInfo, Provider, RunRequest, RunResult, StreamEvent } from '../types'
import { getJson, postJson, trimSlash, type FetchFn } from './http'
import { parseSse } from './sse'

export interface GeminiOptions {
  id: string
  label: string
  apiKey: string
  baseUrl?: string
  fetchFn?: FetchFn
}

export class GeminiProvider implements Provider {
  readonly kind = 'api' as const
  readonly id: string
  readonly label: string
  private base: string
  private fetchFn: FetchFn

  constructor(private opts: GeminiOptions) {
    this.id = opts.id
    this.label = opts.label
    this.base = trimSlash(opts.baseUrl || 'https://generativelanguage.googleapis.com/v1beta')
    this.fetchFn = opts.fetchFn ?? fetch
  }

  private headers(): Record<string, string> {
    return { 'x-goog-api-key': this.opts.apiKey }
  }

  async listModels(): Promise<ModelInfo[]> {
    const j = await getJson<{ models: { name: string; displayName?: string; supportedGenerationMethods?: string[] }[] }>(
      this.fetchFn,
      `${this.base}/models?pageSize=200`,
      this.headers()
    )
    return j.models
      .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => ({ id: m.name.replace(/^models\//, ''), label: m.displayName }))
  }

  async run(req: RunRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<RunResult> {
    const result: RunResult = { text: '', usage: { input: 0, output: 0 }, stopReason: '' }
    const body: Record<string, unknown> = {
      contents: req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: {
        ...(req.maxTokens ? { maxOutputTokens: req.maxTokens } : {}),
        ...(req.temperature != null ? { temperature: req.temperature } : {})
      }
    }
    if (req.system) body.systemInstruction = { parts: [{ text: req.system }] }
    const url = `${this.base}/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`
    const { res, error } = await postJson(this.fetchFn, url, this.headers(), body, signal)
    if (error) return { ...result, stopReason: 'error', error }
    try {
      for await (const ev of parseSse(res!.body!)) {
        if (!ev.data) continue
        const d = JSON.parse(ev.data)
        if (d.error) {
          result.error = normalizeError({ status: d.error.code, code: d.error.status, message: d.error.message })
          result.stopReason = 'error'
          continue
        }
        const cand = d.candidates?.[0]
        for (const p of cand?.content?.parts ?? []) {
          if (p.text && !p.thought) {
            result.text += p.text
            onEvent({ type: 'text', delta: p.text })
          }
        }
        if (cand?.finishReason) result.stopReason = cand.finishReason
        if (d.usageMetadata) {
          result.usage.input = d.usageMetadata.promptTokenCount ?? result.usage.input
          result.usage.output =
            (d.usageMetadata.candidatesTokenCount ?? 0) + (d.usageMetadata.thoughtsTokenCount ?? 0) || result.usage.output
        }
        if (d.promptFeedback?.blockReason) {
          result.error = { kind: 'other', message: `차단됨: ${d.promptFeedback.blockReason}` }
        }
      }
    } catch (e) {
      result.error = normalizeThrown(e)
      result.stopReason = 'error'
    }
    return result
  }
}
