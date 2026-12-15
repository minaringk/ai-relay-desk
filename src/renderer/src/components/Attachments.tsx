import { FileText, Paperclip, X } from 'lucide-react'
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { attach, errMsg, type Attachment } from '../api'

const kb = (n: number) => (n < 1024 ? `${n}B` : n < 1024 * 1024 ? `${Math.round(n / 1024)}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`)

/** 입력창 첨부: 📎 버튼, 붙여 넣기(이미지), 끌어다 놓기 */
export function useAttachments(scope: string) {
  const [list, setList] = useState<Attachment[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const add = async (files: File[]) => {
    if (!files.length) return
    setBusy(true)
    setErr('')
    try {
      const saved: Attachment[] = []
      for (const f of files.slice(0, 20)) saved.push(await attach.save(scope, f))
      setList((l) => [...l, ...saved].slice(0, 20))
    } catch (e) {
      setErr(errMsg(e))
    } finally {
      setBusy(false)
    }
  }
  return {
    list,
    busy,
    err,
    add,
    remove: (i: number) => setList((l) => l.filter((_, j) => j !== i)),
    clear: () => setList([]),
    onPaste: (e: ClipboardEvent) => {
      const files = [...e.clipboardData.files]
      if (files.length) {
        e.preventDefault()
        void add(files)
      }
    },
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.files.length) return
      e.preventDefault()
      void add([...e.dataTransfer.files])
    }
  }
}
export type AttachState = ReturnType<typeof useAttachments>

export function AttachButton({ a }: { a: AttachState }) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <button className="icon-btn attach-btn" title="파일·사진 첨부 (붙여 넣기·끌어다 놓기도 됩니다)" disabled={a.busy} onClick={() => ref.current?.click()}>
        <Paperclip className="ico" />
      </button>
      <input
        ref={ref}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          void a.add([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
    </>
  )
}

/** 보내기 전 첨부 목록 */
export function PendingAttachments({ a }: { a: AttachState }) {
  if (!a.list.length && !a.err && !a.busy) return null
  return (
    <div className="attach-pending">
      {a.list.map((f, i) => (
        <AttachmentChip key={f.path} f={f} onRemove={() => a.remove(i)} />
      ))}
      {a.busy && <span className="muted small">올리는 중…</span>}
      {a.err && <span className="small warn-text">{a.err}</span>}
    </div>
  )
}

/** 첨부 하나: 이미지는 미리 보기, 나머지는 파일 칩 */
export function AttachmentChip({ f, onRemove }: { f: Pick<Attachment, 'name' | 'path' | 'mime' | 'size'>; onRemove?: () => void }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    if (f.mime.startsWith('image/')) void attach.preview(f.path).then(setSrc).catch(() => undefined)
  }, [f.path, f.mime])
  return (
    <span className={`attach-chip ${src ? 'img' : ''}`} title={`${f.name} · ${kb(f.size)}\n${f.path}`}>
      {src ? <img src={src} alt={f.name} /> : <FileText className="ico" />}
      {!src && <span className="n">{f.name}</span>}
      {onRemove && (
        <button className="x" title="빼기" onClick={onRemove}>
          <X className="ico" />
        </button>
      )}
    </span>
  )
}

/** 첨부 안내 (빠른 채팅은 메시지 글에 붙여 보냄) */
export function attachmentsText(atts: Attachment[]): string {
  if (!atts.length) return ''
  const lines = ['# 첨부 파일 (사용자가 붙임 — 필요하면 경로에서 직접 읽어라. 이미지는 이미지로 열어 봐라)']
  for (const a of atts) {
    lines.push(`- ${a.name} (${a.mime}, ${kb(a.size)}): ${a.path}`)
    if (a.text !== undefined) lines.push('```', a.text, '```')
  }
  return lines.join('\n')
}
