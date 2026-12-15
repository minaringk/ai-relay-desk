import { Fragment, useMemo, type ReactNode } from 'react'
import { parseInline, parseMarkdown, type MdBlock, type MdInline } from '@core/markdown'

/** Markdown 렌더러 (표·목록·제목·코드·인용·QUESTION/NOTE 강조). HTML은 해석하지 않음 → XSS 안전 */
export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text])
  return <div className="md">{blocks.map((b, i) => <Block key={i} b={b} />)}</div>
}

/** 한 줄 안의 강조·코드만 (시스템 알림 등) */
export function InlineMarkdown({ text }: { text: string }) {
  return <span className="md-inline">{lines(text)}</span>
}

function Block({ b }: { b: MdBlock }) {
  switch (b.t) {
    case 'code':
      return (
        <pre className="code">
          <code>{b.text}</code>
        </pre>
      )
    case 'h':
      return <div className={`md-h md-h${Math.min(4, b.level)}`}>{inline(b.text)}</div>
    case 'hr':
      return <hr />
    case 'quote':
      return <blockquote>{lines(b.text)}</blockquote>
    case 'callout':
      return (
        <div className={`md-callout ${b.kind}`}>
          <span className="md-callout-label">{b.kind === 'question' ? '질문' : '공유'}</span>
          <div>{lines(b.text)}</div>
        </div>
      )
    case 'table':
      return (
        <div className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {b.head.map((c, j) => (
                  <th key={j} style={b.align[j] ? { textAlign: b.align[j] as 'left' } : undefined}>
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, k) => (
                <tr key={k}>
                  {b.head.map((_, j) => (
                    <td key={j} style={b.align[j] ? { textAlign: b.align[j] as 'left' } : undefined}>
                      {inline(r[j] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'list': {
      const Tag = b.ordered ? 'ol' : 'ul'
      return (
        <Tag start={b.ordered && b.start !== 1 ? b.start : undefined}>
          {b.items.map((it, j) => (
            <li key={j} style={it.depth ? { marginLeft: it.depth * 18, listStyleType: b.ordered ? 'lower-alpha' : 'circle' } : undefined}>
              {lines(it.text)}
            </li>
          ))}
        </Tag>
      )
    }
    case 'p':
      return <p>{lines(b.lines.join('\n'))}</p>
  }
}

function lines(s: string): ReactNode {
  return s.split('\n').map((l, j) => (
    <Fragment key={j}>
      {j > 0 && <br />}
      {inline(l)}
    </Fragment>
  ))
}

function inline(s: string): ReactNode[] {
  return parseInline(s).map(renderInline)
}

function renderInline(n: MdInline, k: number): ReactNode {
  switch (n.t) {
    case 'text':
      return <Fragment key={k}>{n.v}</Fragment>
    case 'code':
      return <code key={k}>{n.v}</code>
    case 'b':
      return <strong key={k}>{n.v.map(renderInline)}</strong>
    case 'i':
      return <em key={k}>{n.v.map(renderInline)}</em>
    case 's':
      return <s key={k}>{n.v.map(renderInline)}</s>
    case 'link':
      return (
        <a key={k} href={n.href} title={n.href} target="_blank" rel="noreferrer">
          {n.v}
        </a>
      )
  }
}
