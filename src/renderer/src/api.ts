// 렌더러용 타입 있는 IPC 클라이언트 (Node 접근 없음 — preload가 노출한 window.api만 사용)
import type { ChatMessage, RunResult, Settings, StreamEvent, ProviderError } from '@core/types'
import type { PriceTable } from '@core/pricing'

export interface ProviderStatus {
  id: string
  type: string
  label: string
  brand: string
  enabled: boolean
  baseUrl?: string
  models: string[]
  hasKey: boolean
  needsKey: 'required' | 'optional' | 'none'
  available: boolean
  reason?: string
}

export type ChatEvent =
  | { chatId: string; type: 'stream'; event: StreamEvent }
  | { chatId: string; type: 'done'; result: RunResult }
  | { chatId: string; type: 'error'; error: ProviderError }

interface Bridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, cb: (payload: unknown) => void): () => void
}

const bridge = (window as unknown as { api: Bridge }).api
const call = <T,>(channel: string, ...args: unknown[]) => bridge.invoke(channel, ...args) as Promise<T>

export const api = {
  on: <T,>(channel: 'chat:event' | 'engine:event' | 'approval:request', cb: (p: T) => void) => bridge.on(channel, cb as (p: unknown) => void),
  settings: {
    get: () => call<Settings>('settings:get'),
    set: (s: Settings) => call<Settings>('settings:set', s)
  },
  prices: {
    get: () => call<PriceTable>('prices:get'),
    set: (t: PriceTable) => call<void>('prices:set', t)
  },
  secrets: {
    available: () => call<boolean>('secrets:available'),
    set: (providerId: string, key: string) => call<boolean>('secrets:set', providerId, key),
    delete: (providerId: string) => call<boolean>('secrets:delete', providerId)
  },
  providers: {
    status: () => call<ProviderStatus[]>('providers:status'),
    test: (id: string) => call<{ ok: boolean; models?: string[]; error?: string }>('providers:test', id)
  },
  chat: {
    send: (chatId: string, ref: string, messages: ChatMessage[], system?: string) => call<void>('chat:send', chatId, ref, messages, system),
    stop: (chatId: string) => call<void>('chat:stop', chatId)
  },
  pickFolder: () => call<string | undefined>('dialog:pickFolder')
}
