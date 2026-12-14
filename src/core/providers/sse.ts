// 최소 SSE 파서: fetch 응답 body → {event, data} 순회
export interface SseMessage {
  event?: string
  data: string
}

export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseMessage> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
        const raw = buf.slice(0, idx)
        buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '')
        const msg = parseBlock(raw)
        if (msg) yield msg
      }
    }
    buf += decoder.decode()
    const msg = parseBlock(buf)
    if (msg) yield msg
  } finally {
    reader.releaseLock()
  }
}

function parseBlock(raw: string): SseMessage | null {
  let event: string | undefined
  const data: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue
    const c = line.indexOf(':')
    const field = c < 0 ? line : line.slice(0, c)
    const value = c < 0 ? '' : line.slice(c + 1).replace(/^ /, '')
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
  }
  if (!data.length && !event) return null
  return { event, data: data.join('\n') }
}
