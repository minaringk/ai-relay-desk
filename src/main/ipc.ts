import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { ChatMessage, Settings } from '../core/types'
import { parseModelRef } from '../core/types'
import type { Services } from './services'

function broadcast(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload)
}

export function registerIpc(s: Services): void {
  ipcMain.handle('app:ping', () => 'pong')

  // ---------- 설정 ----------
  ipcMain.handle('settings:get', () => s.settings.get())
  ipcMain.handle('settings:set', (_e, next: Settings) => {
    const r = s.settings.set(next)
    s.invalidate()
    return r
  })
  ipcMain.handle('prices:get', () => s.prices.get())
  ipcMain.handle('prices:set', (_e, t) => s.prices.set(t))

  // ---------- 키 (렌더러 → 메인 단방향. 키 값은 절대 렌더러로 돌려보내지 않음) ----------
  ipcMain.handle('secrets:available', () => s.secrets.available())
  ipcMain.handle('secrets:set', (_e, providerId: string, key: string) => {
    s.secrets.set(providerId, key)
    s.invalidate(providerId)
    return true
  })
  ipcMain.handle('secrets:delete', (_e, providerId: string) => {
    s.secrets.delete(providerId)
    s.invalidate(providerId)
    return true
  })

  // ---------- 프로바이더 ----------
  ipcMain.handle('providers:status', () => s.status())
  ipcMain.handle('providers:test', async (_e, providerId: string) => {
    const p = s.getProvider(providerId)
    if (!p) return { ok: false, error: s.status().find((x) => x.id === providerId)?.reason ?? '사용 불가' }
    try {
      const models = (await p.listModels()).map((m) => m.id)
      if (models.length) {
        const st = s.settings.get()
        s.settings.set({ ...st, providers: st.providers.map((c) => (c.id === providerId ? { ...c, models } : c)) })
      }
      return { ok: true, models }
    } catch (e) {
      const err = e as { kind?: string; message?: string }
      return { ok: false, error: `${err.kind ? `[${err.kind}] ` : ''}${err.message ?? String(e)}` }
    }
  })

  // ---------- 단일 채팅 ----------
  const chats = new Map<string, AbortController>()
  ipcMain.handle('chat:send', (_e, chatId: string, ref: string, messages: ChatMessage[], system?: string) => {
    const { providerId, model } = parseModelRef(ref)
    const p = s.getProvider(providerId)
    if (!p) {
      broadcast('chat:event', { chatId, type: 'error', error: { kind: 'auth', message: `프로바이더 '${providerId}' 사용 불가` } })
      return
    }
    const ac = new AbortController()
    chats.set(chatId, ac)
    void p
      .run({ model, messages, system }, (ev) => broadcast('chat:event', { chatId, type: 'stream', event: ev }), ac.signal)
      .then((r) => broadcast('chat:event', { chatId, type: 'done', result: r }))
      .catch((e) => broadcast('chat:event', { chatId, type: 'error', error: { kind: 'other', message: String(e) } }))
      .finally(() => chats.delete(chatId))
  })
  ipcMain.handle('chat:stop', (_e, chatId: string) => chats.get(chatId)?.abort())

  // ---------- 기타 ----------
  ipcMain.handle('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? undefined : r.filePaths[0]
  })
}

export { broadcast }
