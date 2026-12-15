// 빠른 채팅 상태: 화면(컴포넌트) 밖에 두어서 다른 화면에 갔다 와도 대화가 남고,
// 답이 오는 도중에 나가도 받은 글이 계속 쌓인다. 마지막 대화는 이 기기에 저장해 앱을 다시 켜도 보인다.
import type { ChatMessage, Usage } from '@core/types'
import { api, type ChatEvent } from './api'

export interface Msg extends ChatMessage {
  model?: string
  error?: string
  usage?: Usage
  attachments?: { name: string; path: string; mime: string; size: number; text?: string }[]
}

interface State {
  msgs: Msg[]
  chatId: string | null
  model: string
}

const KEY = 'relay.quickChat'
const load = (): State => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as State | null
    if (s && Array.isArray(s.msgs)) return { msgs: s.msgs.slice(-200), chatId: null, model: s.model ?? '' }
  } catch {
    /* 무시 */
  }
  return { msgs: [], chatId: null, model: '' }
}

let state: State = load()
const listeners = new Set<() => void>()
let saveTimer: ReturnType<typeof setTimeout> | undefined

function set(patch: Partial<State> | ((s: State) => Partial<State>)): void {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
  for (const l of listeners) l()
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ msgs: state.msgs.slice(-200), model: state.model }))
    } catch {
      /* 저장 못 해도 동작에는 지장 없음 */
    }
  }, 400)
}

// 앱이 켜져 있는 동안 한 번만 구독 (화면이 없어도 답을 받는다)
api.on<ChatEvent>('chat:event', (ev) => {
  if (ev.chatId !== state.chatId) return
  set((s) => {
    const m = s.msgs
    const last = m[m.length - 1]
    if (!last || last.role !== 'assistant') return {}
    const copy = { ...last }
    if (ev.type === 'stream' && ev.event.type === 'text') copy.content += ev.event.delta
    if (ev.type === 'done') {
      copy.content = ev.result.text || copy.content
      copy.usage = ev.result.usage
      if (ev.result.error) copy.error = `[${ev.result.error.kind}] ${ev.result.error.message}`
    }
    if (ev.type === 'error') copy.error = `[${ev.error.kind}] ${ev.error.message}`
    return { msgs: [...m.slice(0, -1), copy], chatId: ev.type === 'stream' ? s.chatId : null }
  })
})

export const chatStore = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  set
}
