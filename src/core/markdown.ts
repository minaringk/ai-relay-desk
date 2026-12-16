// 가벼운 Markdown 파서: 블록 구조만 나눈다 (렌더링은 renderer의 Markdown.tsx). HTML은 해석하지 않는다.

export type MdBlock =
  | { t: 'code'; lang: string; text: string }
  | { t: 'h'; level: number; text: string }
  | { t: 'list'; ordered: boolean; start: number; items: { text: string; depth: number }[] }
  | { t: 'table'; head: string[]; align: ('left' | 'center' | 'right' | '')[]; rows: string[][] }
  | { t: 'quote'; text: string }
  | { t: 'hr' }
  | { t: 'callout'; kind: 'question' | 'note'; text: string }
  | { t: 'p'; lines: string[] }

/** 색·커서 제어 문자(ANSI escape) 제거. ESC 문자가 빠진 "[32m" 같은 잔재도 지운다 */
export function stripAnsi(s: string): string {
  return (
    s
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b[@-Z\\-_]/g, '')
      .replace(/\[(\d{1,3}(;\d{1,3})*)m/g, '')
      .replace(/\r(?!\n)/g, '')
  )
}

const FENCE = /^\s*```/
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const HR = /^\s*([-*_])(\s*\1){2,}\s*$/
const QUOTE = /^\s*>\s?(.*)$/
const CALLOUT = /^\s*(?:\*\*)?(QUESTION|질문|NOTE|공유)(?:\*\*)?\s*[:：]\s*(.*)$/i
const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l) || (l.includes('|') && l.split('|').length >= 3 && !FENCE.test(l))
const isSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l)

export function splitRow(l: string): string[] {
  let s = l.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  let inCode = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|'
      i++
    } else if (c === '`') {
      inCode = !inCode
      cur += c
    } else if (c === '|' && !inCode) {
      cells.push(cur.trim())
      cur = ''
    } else cur += c
  }
  cells.push(cur.trim())
  return cells
}

const startsBlock = (l: string, next?: string) =>
  FENCE.test(l) || HEADING.test(l) || LIST.test(l) || HR.test(l) || QUOTE.test(l) || CALLOUT.test(l) || (isTableRow(l) && next !== undefined && isSep(next))

export function parseMarkdown(text: string): MdBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: MdBlock[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    const fence = /^\s*```\s*([\w+-]*)/.exec(line)
    if (fence) {
      const code: string[] = []
      i++
      while (i < lines.length && !FENCE.test(lines[i])) code.push(lines[i++])
      i++
      out.push({ t: 'code', lang: fence[1] ?? '', text: code.join('\n') })
      continue
    }
    const h = HEADING.exec(line)
    if (h) {
      out.push({ t: 'h', level: h[1].length, text: h[2] })
      i++
      continue
    }
    if (HR.test(line)) {
      out.push({ t: 'hr' })
      i++
      continue
    }
    if (isTableRow(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
      const head = splitRow(line)
      const align = splitRow(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''))
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && isTableRow(lines[i])) rows.push(splitRow(lines[i++]))
      out.push({ t: 'table', head, align: head.map((_, j) => (align[j] ?? '') as 'left' | 'center' | 'right' | ''), rows })
      continue
    }
    const c = CALLOUT.exec(line)
    if (c) {
      const kind = /^(QUESTION|질문)$/i.test(c[1]) ? 'question' : 'note'
      const body = [c[2]]
      i++
      while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) body.push(lines[i++])
      out.push({ t: 'callout', kind, text: body.join('\n').trim() })
      continue
    }
    if (QUOTE.test(line)) {
      const q: string[] = []
      while (i < lines.length && QUOTE.test(lines[i])) q.push(QUOTE.exec(lines[i++])![1])
      out.push({ t: 'quote', text: q.join('\n') })
      continue
    }
    const li = LIST.exec(line)
    if (li) {
      const ordered = /\d/.test(li[2])
      const start = ordered ? parseInt(li[2], 10) : 1
      const base = li[1].length
      const items: { text: string; depth: number }[] = []
      while (i < lines.length) {
        const m = LIST.exec(lines[i])
        if (m) {
          // 다른 종류(순서 ↔ 기호)의 같은 깊이 목록이면 새 목록으로
          if (m[1].length <= base && /\d/.test(m[2]) !== ordered) break
          items.push({ text: m[3], depth: Math.min(4, Math.max(0, Math.floor((m[1].length - base) / 2))) })
          i++
        } else if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && items.length) {
          // 목록 항목의 이어지는 줄
          items[items.length - 1].text += '\n' + lines[i++].trim()
        } else break
      }
      out.push({ t: 'list', ordered, start, items })
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && (para.length === 0 || !startsBlock(lines[i], lines[i + 1]))) para.push(lines[i++])
    out.push({ t: 'p', lines: para })
  }
  return out
}

export type MdInline = { t: 'text'; v: string } | { t: 'code'; v: string } | { t: 'b'; v: MdInline[] } | { t: 'i'; v: MdInline[] } | { t: 's'; v: MdInline[] } | { t: 'link'; v: string; href: string }

/** 인라인: `코드`, **굵게**, *기울임* 또는 _기울임_, ~~취소~~, [텍스트](url), 맨 url */
export function parseInline(s: string): MdInline[] {
  const out: MdInline[] = []
  const re = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^*]+?)\*\*|__([^_]+?)__|~~([^~]+?)~~|(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])|(?<![\w_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\w_])|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ t: 'text', v: s.slice(last, m.index) })
    if (m[1]) out.push({ t: 'code', v: m[2].trim() || m[2] })
    else if (m[3] ?? m[4]) out.push({ t: 'b', v: parseInline((m[3] ?? m[4])!) })
    else if (m[5]) out.push({ t: 's', v: parseInline(m[5]) })
    else if (m[6] ?? m[7]) out.push({ t: 'i', v: parseInline((m[6] ?? m[7])!) })
    else if (m[8]) out.push({ t: 'link', v: m[8], href: m[9] })
    else if (m[10]) out.push({ t: 'link', v: m[10], href: m[10] })
    last = m.index + m[0].length
  }
  if (last < s.length) out.push({ t: 'text', v: s.slice(last) })
  return out
}
