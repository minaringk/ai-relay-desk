import { BrowserWindow, dialog, ipcMain } from 'electron'
import { validateTaskConfig } from '../core/engine'
import { estimateCost } from '../core/pricing'
import type { ChatMessage, RoleName, Settings, TaskConfig } from '../core/types'
import type { EngineHost } from './engineHost'
import type { ExplorerHost, TakeoverInput } from './explorerHost'
import type { ExplorerQuery } from '../core/explorer/types'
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
    for (const fn of s.settingsListeners) fn()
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

  ipcMain.handle('cli:detect', () => s.detectClis())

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


// ---------- 작업 (엔진) ----------

export function registerTaskIpc(s: Services, host: EngineHost): void {
  const { engine, store } = host
  ipcMain.handle('tasks:list', () => store.listTasks().map((t) => ({ ...t, running: engine.isRunning(t.id) })))
  ipcMain.handle('tasks:get', (_e, id: string) => {
    const task = store.getTask(id)
    if (!task) return undefined
    const prices = s.prices.get()
    const usage = store.usageSummary({ taskId: id })
    const cost = usage.reduce((sum, u) => sum + estimateCost(prices, u.model, u.input, u.output), 0)
    return { task: { ...task, running: engine.isRunning(id) }, items: store.listItems(id), usage, cost }
  })
  ipcMain.handle('tasks:validate', (_e, config: TaskConfig, workdir?: string) => validateTaskConfig(config, workdir))
  ipcMain.handle('tasks:create', (_e, input: { title?: string; goal: string; workdir?: string; config: TaskConfig }) => {
    const v = validateTaskConfig(input.config, input.workdir)
    if (v.errors.length) throw new Error(v.errors.join('\n'))
    return engine.createTask(input)
  })
  ipcMain.handle('tasks:send', (_e, id: string, text: string) => {
    void engine.send(id, text).catch((err) => console.error('[engine]', err))
  })
  ipcMain.handle('tasks:stop', (_e, id: string) => engine.stop(id))
  ipcMain.handle('tasks:handoff', (_e, id: string, role: RoleName = 'worker') => engine.requestHandoff(id, role))
  ipcMain.handle('tasks:delete', (_e, id: string) => {
    engine.stop(id)
    store.deleteTask(id)
  })
  ipcMain.handle('tasks:setLedger', (_e, id: string, ledger: string) => {
    const t = store.updateTask(id, { ledger })
    broadcast('engine:event', { type: 'task', task: t })
  })
  ipcMain.handle('tasks:rename', (_e, id: string, title: string) => {
    const t = store.updateTask(id, { title })
    broadcast('engine:event', { type: 'task', task: t })
  })
  ipcMain.handle('approval:respond', (_e, id: string, ok: boolean) => host.respondApproval(id, ok))

  ipcMain.handle('usage:summary', (_e, filter: { since?: number; taskId?: string } = {}) => {
    const prices = s.prices.get()
    return store.usageSummary(filter).map((u) => ({ ...u, cost: estimateCost(prices, u.model, u.input, u.output) }))
  })
  ipcMain.handle('usage:daily', (_e, since: number) => {
    const prices = s.prices.get()
    const days = new Map<string, { day: string; tokens: number; cost: number }>()
    for (const u of store.listUsage({ since })) {
      const day = new Date(u.createdAt).toISOString().slice(0, 10)
      const d = days.get(day) ?? { day, tokens: 0, cost: 0 }
      d.tokens += u.input + u.output
      d.cost += estimateCost(prices, u.model, u.input, u.output)
      days.set(day, d)
    }
    return [...days.values()].sort((a, b) => a.day.localeCompare(b.day))
  })
}

// ---------- 세션·워크트리 탐색기 ----------
export function registerExplorerIpc(s: Services, ex: ExplorerHost): void {
  ipcMain.handle('explorer:status', () => ex.status())
  ipcMain.handle('explorer:list', (_e, q: ExplorerQuery) => ex.list(q ?? {}))
  ipcMain.handle('explorer:refresh', () => ex.refresh().then(() => ex.status()))
  ipcMain.handle('explorer:messages', (_e, id: string) => ex.messages(id))
  ipcMain.handle('explorer:gitStatus', (_e, id: string) => ex.gitStatus(id))
  ipcMain.handle('explorer:openOriginal', (_e, id: string) => ex.openOriginal(id))
  ipcMain.handle('explorer:openFolder', (_e, id: string, how: 'finder' | 'editor' | 'terminal') => ex.openFolder(id, how))
  ipcMain.handle('explorer:takeover', (_e, input: TakeoverInput) => ex.takeover(input))
  ipcMain.handle('explorer:clearCache', () => ex.clearCache().then(() => ex.status()))
  s.settingsListeners.push(() => ex.startWatch())
}
