import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { FolderOpen, Plus, SquareTerminal, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, errMsg, term, type TermEvent, type TermInfo } from '../api'

/** Relay 안 터미널: 여러 탭, 앱이 켜져 있는 동안 유지 */
export function TerminalView({ selected, onSelect }: { selected?: string; onSelect: (id?: string) => void }) {
  const [list, setList] = useState<TermInfo[]>([])
  const [err, setErr] = useState('')

  useEffect(() => {
    void term.list().then((l) => {
      setList(l)
      if (!selected && l.length) onSelect(l[l.length - 1].id)
    })
    return api.on<TermEvent>('term:event', (e) => {
      if (e.type === 'list') setList(e.list)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const create = async (cwd?: string) => {
    setErr('')
    try {
      const t = await term.create({ cwd })
      onSelect(t.id)
    } catch (e) {
      setErr(errMsg(e))
    }
  }
  const cur = list.find((t) => t.id === selected)

  return (
    <div className="term-view">
      <div className="term-tabs">
        {list.map((t) => (
          <div key={t.id} className={`term-tab ${t.id === selected ? 'on' : ''} ${t.alive ? '' : 'dead'}`} onClick={() => onSelect(t.id)} title={`${t.cwd}${t.command ? `\n$ ${t.command}` : ''}`}>
            <SquareTerminal className="ico" />
            <span className="t">{t.title}</span>
            <button
              className="x"
              title="닫기 (실행 중인 프로그램도 종료)"
              onClick={(e) => {
                e.stopPropagation()
                void term.close(t.id)
                if (t.id === selected) onSelect(list.filter((x) => x.id !== t.id).slice(-1)[0]?.id)
              }}
            >
              <X className="ico" />
            </button>
          </div>
        ))}
        <button className="icon-btn" title="새 터미널 (홈 폴더)" onClick={() => void create()}>
          <Plus className="ico" />
        </button>
        <button
          className="icon-btn"
          title="폴더를 골라 새 터미널"
          onClick={async () => {
            const dir = await api.pickFolder()
            if (dir) void create(dir)
          }}
        >
          <FolderOpen className="ico" />
        </button>
      </div>
      {err && <div className="errors small" style={{ margin: 8 }}>{err}</div>}
      {cur ? (
        <XTerm key={cur.id} info={cur} />
      ) : (
        <div className="term-empty">
          <SquareTerminal className="ico" style={{ width: 28, height: 28 }} />
          <div>열린 터미널이 없습니다.</div>
          <div className="muted small">작업 화면·탐색기의 "터미널" 버튼이나 위의 +로 엽니다. 작업 폴더(워크트리)에서 바로 열 수 있습니다.</div>
          <button className="btn primary" onClick={() => void create()}>
            <Plus className="ico" /> 새 터미널
          </button>
        </div>
      )}
    </div>
  )
}

/** xterm 하나: 최근 출력부터 이어 붙이고, 입력·크기 변경을 메인 프로세스로 */
function XTerm({ info }: { info: TermInfo }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const css = getComputedStyle(document.documentElement)
    const v = (n: string, d: string) => css.getPropertyValue(n).trim() || d
    const x = new Terminal({
      fontFamily: v('--mono', 'Menlo, monospace'),
      fontSize: 12.5,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: false,
      theme: { background: v('--code-bg', '#0b0d10'), foreground: v('--text', '#e6e6e6'), cursor: v('--accent', '#ff6fae'), selectionBackground: '#ffffff33' }
    })
    const fit = new FitAddon()
    x.loadAddon(fit)
    x.open(ref.current!)
    let disposed = false
    const doFit = () => {
      if (disposed) return
      try {
        fit.fit()
        void term.resize(info.id, x.cols, x.rows)
      } catch {
        /* 화면에 없을 때 */
      }
    }
    void term.buffer(info.id).then((b) => {
      if (!disposed && b) x.write(b)
      doFit()
      x.focus()
    })
    const off = api.on<TermEvent>('term:event', (e) => {
      if (e.type === 'data' && e.id === info.id) x.write(e.data)
      else if (e.type === 'exit' && e.id === info.id) x.write(`\r\n\x1b[2m[프로세스 종료 · 코드 ${e.exitCode}]\x1b[0m\r\n`)
    })
    const sub = x.onData((d) => void term.write(info.id, d))
    const ro = new ResizeObserver(() => doFit())
    ro.observe(ref.current!)
    return () => {
      disposed = true
      off()
      sub.dispose()
      ro.disconnect()
      x.dispose()
    }
  }, [info.id])
  return (
    <div className="term-wrap">
      <div className="term-meta mono small muted" title={info.cwd}>
        {info.cwd}
        {!info.alive && ' · 종료됨'}
      </div>
      <div className="term-host" ref={ref} />
    </div>
  )
}
