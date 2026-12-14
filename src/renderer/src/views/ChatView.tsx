import { useEffect, useRef, useState } from 'react'
import type { ChatMessage, Usage } from '@core/types'
import { api, type ChatEvent, type ProviderStatus } from '../api'
import { ModelSelect } from '../components/ModelSelect'
import { Markdown } from '../components/Markdown'
import { Resizer, useStoredSize } from '../components/Resizer'
import { enterToSend, modelColor, modelLabel, uid } from '../util'

interface Msg extends ChatMessage {
  model?: string
  error?: string
  usage?: Usage
}

/** 단일 모델과의 빠른 채팅 (어댑터·키 동작 확인용) */
export function ChatView({ providers, defaultModel }: { providers: ProviderStatus[]; defaultModel?: string }) {
  const [model, setModel] = useState(defaultModel ?? '')
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [chatId, setChatId] = useState<string | null>(null)
  const [composerH, setComposerH, resetComposerH] = useStoredSize('composer', 76, 44, 560)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!model && defaultModel) setModel(defaultModel)
  }, [defaultModel, model])

  useEffect(() => {
    return api.on<ChatEvent>('chat:event', (ev) => {
      if (ev.chatId !== chatId) return
      setMsgs((m) => {
        const last = m[m.length - 1]
        if (!last || last.role !== 'assistant') return m
        const copy = { ...last }
        if (ev.type === 'stream' && ev.event.type === 'text') copy.content += ev.event.delta
        if (ev.type === 'done') {
          copy.content = ev.result.text || copy.content
          copy.usage = ev.result.usage
          if (ev.result.error) copy.error = `[${ev.result.error.kind}] ${ev.result.error.message}`
        }
        if (ev.type === 'error') copy.error = `[${ev.error.kind}] ${ev.error.message}`
        return [...m.slice(0, -1), copy]
      })
      if (ev.type !== 'stream') setChatId(null)
    })
  }, [chatId])

  useEffect(() => endRef.current?.scrollIntoView({ block: 'end' }), [msgs])

  const send = async () => {
    const text = input.trim()
    if (!text || !model || chatId) return
    const history: ChatMessage[] = [...msgs.filter((m) => !m.error && m.content).map(({ role, content }) => ({ role, content })), { role: 'user', content: text }]
    const id = uid()
    setChatId(id)
    setMsgs((m) => [...m, { role: 'user', content: text }, { role: 'assistant', content: '', model }])
    setInput('')
    await api.chat.send(id, model, history)
  }

  return (
    <div className="chat-view">
      <header className="page-head">
        <h1>빠른 채팅</h1>
        <ModelSelect providers={providers} value={model} onChange={setModel} />
        <button className="btn ghost" onClick={() => setMsgs([])} disabled={!!chatId}>
          새 대화
        </button>
      </header>
      <div className="timeline scroll">
        {msgs.length === 0 && <div className="empty">모델을 골라 대화를 시작하세요. 키가 없다면 Mock 모델로 동작을 확인할 수 있습니다.</div>}
        {msgs.map((m, i) => (
          <div key={i} className={`bubble ${m.role}`} style={m.role === 'assistant' ? { borderLeftColor: modelColor(m.model, providers) } : undefined}>
            {m.role === 'assistant' && (
              <div className="bubble-head">
                <span className="badge" style={{ background: modelColor(m.model, providers) }}>
                  {modelLabel(m.model)}
                </span>
                {m.usage && (
                  <span className="muted small">
                    in {m.usage.input} · out {m.usage.output}
                  </span>
                )}
              </div>
            )}
            {m.content ? <Markdown text={m.content} /> : !m.error && <span className="typing">●●●</span>}
            {m.error && <div className="error-text">{m.error}</div>}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="composer">
        <Resizer axis="y" edge="top" invert value={composerH} onChange={setComposerH} onReset={resetComposerH} />
        <textarea
          style={{ height: composerH }}
          placeholder="메시지 (Enter 전송 · Shift+Enter 줄바꿈)"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => enterToSend(e, () => void send())}
        />
        {chatId ? (
          <button className="btn danger" onClick={() => api.chat.stop(chatId)}>
            중지
          </button>
        ) : (
          <button className="btn primary" disabled={!model || !input.trim()} onClick={send}>
            전송
          </button>
        )}
      </div>
    </div>
  )
}
