// ProviderConfig + (복호화된) 키 → Provider 인스턴스
import { AnthropicProvider } from '../providers/anthropic'
import { GeminiProvider } from '../providers/gemini'
import { MockProvider } from '../providers/mock'
import { OpenAIProvider } from '../providers/openai'
import type { Provider, ProviderConfig } from '../types'

export interface FactoryExtras {
  /** CLI 프로바이더 생성기 (M4) */
  createCli?(cfg: ProviderConfig): Provider | undefined
  mockChunkDelayMs?: number
}

export function createProvider(cfg: ProviderConfig, apiKey: string | undefined, extras: FactoryExtras = {}): Provider | undefined {
  const base = { id: cfg.id, label: cfg.label, baseUrl: cfg.baseUrl || undefined }
  switch (cfg.type) {
    case 'anthropic':
      return apiKey ? new AnthropicProvider({ ...base, apiKey }) : undefined
    case 'openai':
      return apiKey ? new OpenAIProvider({ ...base, apiKey }) : undefined
    case 'gemini':
      return apiKey ? new GeminiProvider({ ...base, apiKey }) : undefined
    case 'openai-compat':
      return cfg.baseUrl ? new OpenAIProvider({ ...base, apiKey }) : undefined
    case 'mock':
      return new MockProvider({ id: cfg.id, label: cfg.label, models: cfg.models, failAt: cfg.mockFailAt, chunkDelayMs: extras.mockChunkDelayMs })
    case 'cli-claude':
    case 'cli-codex':
    case 'cli-gemini':
    case 'cli-antigravity':
    case 'cli-cursor':
    case 'cli-copilot':
      return extras.createCli?.(cfg)
  }
}
