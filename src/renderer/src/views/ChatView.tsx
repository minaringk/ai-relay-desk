import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ChatMessage } from '@core/types'
import { api, type ProviderStatus } from '../api'
import { chatStore, type Msg } from '../chatStore'
import { AttachButton, AttachmentChip, PendingAttachments, attachmentsText, useAttachments } from '../components/Attachments'
import { ModelSelect } from '../components/ModelSelect'
import { Markdown } from '../components/Markdown'
import { Resizer, useStoredSize } from '../components/Resizer'
import { enterToSend, modelColor, modelLabel, uid } from '../util'

/** 단일 모델과의 빠른 채팅 (어댑터·키 동작 확인용). 대화는 chatStore에 있어 화면을 나갔다 와도 남는다 */
export function ChatView({ providers, defaultModel }: { providers: ProviderStatus[]; defaultModel?: string }) {
  const st = useSyncExternalStore(chatStore.subscribe, chatStore.get)
  const { msgs, chatId } = st
  const model = st.model
  const setModel = (m: string) => chatStore.set({ model: m })
  const setMsgs = (f: Msg[] | ((m: Msg[]) => Msg[])) => chatStore.set((s) => ({ msgs: typeof f === 'function' ? f(s.msgs) : f }))
  const setChatId = (id: string | null) => chatStore.set({ chatId: id })
  const [input, setInput] = useState('')
  const att = useAttachments('chat')
  const [composerH, setComposerH, resetComposerH] = useStoredSize('composer', 76, 44, 560)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!model && defaultModel) setModel(defaultModel)
  }, [defaultModel, model])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [msgs])

  const send = async () => {
    const text = input.trim()
    if ((!text && !att.list.length) || !model || chatId) return
    const files = att.list
    // 첨부는 경로·작은 텍스트 내용을 메시지에 붙여 보낸다 (CLI 모델은 경로에서 직접 읽음)
    const content = files.length ? `${text}\n\n${attachmentsText(files)}` : text
    const history: ChatMessage[] = [...msgs.filter((m) => !m.error && m.content).map(({ role, content: c, attachments }) => ({ role, content: attachments?.length ? `${c}\n\n${attachmentsText(attachments)}` : c })), { role: 'user', content }]
    const id = uid()
    setChatId(id)
    setMsgs((m) => [...m, { role: 'user', content: text, attachments: files.map(({ text: _t, ...a }) => a) }, { role: 'assistant', content: '', model }])
    setInput('')
    att.clear()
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
            {m.content ? <Markdown text={m.content} /> : !m.error && m.role === 'assistant' && <span className="typing">●●●</span>}
            {!!m.attachments?.length && (
              <div className="attach-list">
                {m.attachments.map((f) => (
                  <AttachmentChip key={f.path} f={f} />
                ))}
              </div>
            )}
            {m.error && <div className="error-text">{m.error}</div>}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="composer" onDrop={att.onDrop} onDragOver={(e) => e.preventDefault()}>
        <Resizer axis="y" edge="top" invert value={composerH} onChange={setComposerH} onReset={resetComposerH} />
        <div className="composer-main">
          <PendingAttachments a={att} />
          <textarea
            style={{ height: composerH }}
            placeholder="메시지 (Enter 전송 · Shift+Enter 줄바꿈 · 파일·사진은 📎·붙여 넣기·끌어다 놓기)"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={att.onPaste}
            onKeyDown={(e) => enterToSend(e, () => void send())}
          />
        </div>
        <AttachButton a={att} />
        {chatId ? (
          <button className="btn danger" onClick={() => api.chat.stop(chatId)}>
            중지
          </button>
        ) : (
          <button className="btn primary" disabled={!model || (!input.trim() && !att.list.length) || att.busy} onClick={send}>
            전송
          </button>
        )}
      </div>
    </div>
  )
}
