import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

/** 렌더러가 구독할 수 있는 이벤트 채널 화이트리스트 */
const EVENT_CHANNELS = ['chat:event', 'engine:event', 'approval:request', 'approval:cancel', 'explorer:event', 'limits:event', 'term:event', 'automations:event', 'hooks:event', 'providers:event'] as const
type EventChannel = (typeof EVENT_CHANNELS)[number]

const INVOKE_PREFIX = /^(app|settings|prices|secrets|providers|chat|dialog|tasks|usage|cli|approval|explorer|limits|debug|term|orch|projects|cleanup|automations|ports|cli|hooks|attach):/

const invoke = (channel: string, ...args: unknown[]) => {
  if (!INVOKE_PREFIX.test(channel)) return Promise.reject(new Error('허용되지 않은 채널: ' + channel))
  return ipcRenderer.invoke(channel, ...args)
}

const api = {
  ping: () => invoke('app:ping'),
  invoke,
  on(channel: EventChannel, cb: (payload: unknown) => void): () => void {
    if (!EVENT_CHANNELS.includes(channel)) throw new Error('허용되지 않은 채널: ' + channel)
    const h = (_e: IpcRendererEvent, payload: unknown) => cb(payload)
    ipcRenderer.on(channel, h)
    return () => ipcRenderer.removeListener(channel, h)
  }
}

contextBridge.exposeInMainWorld('api', api)
export type Api = typeof api
