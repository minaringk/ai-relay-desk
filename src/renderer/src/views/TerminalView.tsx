import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { Bot, Columns2, FolderOpen, GitBranch, Plus, SquareTerminal, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, errMsg, term, type ListenPort, type ProviderStatus, type TermEvent, type TermInfo } from '../api'
import { PortChips, usePorts } from '../components/Ports'

/** 대화형으로 띄울 수 있는 CLI 에이전트 (설치·사용 중인 것만) */
export const agentChoices = (providers: ProviderStatus[]) => providers.filter((p) => p.type.startsWith('cli-') && p.enabled && p.cliPath)
const shortName = (p: ProviderStatus) => p.label.replace(/\s*\(.*\)$/, '').replace(/\s+CLI$/, '')

/** Relay 안 터미널: 여러 탭, 좌우 분할, 에이전트 바로 띄우기, 새 워크트리 + 에이전트 */
export function TerminalView({ providers, selected, onSelect, onTaskCreated }: { providers: ProviderStatus[]; selected?: string; onSelect: (id?: string) => void; onTaskCreated: () => void }) {
  const [list, setList] = useState<TermInfo[]>([])
  const [err, setErr] = useState('')
  // 분할: 오른쪽 칸에 보여 줄 터미널 (없으면 분할 안 함). 왼쪽 칸은 selected
  const [right, setRight] = useState<string>()
  const [focus, setFocus] = useState<'left' | 'right'>('left')
  const [menu, setMenu] = useState<'' | 'agent' | 'worktree'>('')
  const agents = agentChoices(providers)
  const portList = usePorts()
  const [renaming, setRenaming] = useState<string>()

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

  // 닫힌 터미널은 칸에서 뺀다
  useEffect(() => {
    if (right && !list.some((t) => t.id === right)) setRight(undefined)
  }, [list, right])

  const show = (id?: string) => {
    if (right !== undefined && focus === 'right') setRight(id)
    else onSelect(id)
  }
  const wrap = async (f: () => Promise<{ id: string } | void>) => {
    setErr('')
    try {
      const t = await f()
      if (t && 'id' in t) show(t.id)
    } catch (e) {
      setErr(errMsg(e))
    }
  }
  const leftInfo = list.find((t) => t.id === selected)
  const rightInfo = list.find((t) => t.id === right)
  const focusedCwd = (focus === 'right' ? rightInfo : leftInfo)?.cwd

  return (
    <div className="term-view">
      <div className="term-tabs">
        {list.map((t) => (
          <div
            key={t.id}
            className={`term-tab ${t.id === selected || t.id === right ? 'on' : ''} ${t.alive ? '' : 'dead'}`}
            onClick={() => show(t.id)}
            title={`${t.cwd}${t.command ? `\n$ ${t.command}` : ''}`}
          >
            {t.command ? <Bot className="ico" /> : <SquareTerminal className="ico" />}
            {renaming === t.id ? (
              <input
                className="rename"
                autoFocus
                defaultValue={t.title}
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => {
                  void term.rename(t.id, e.target.value)
                  setRenaming(undefined)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur()
                  if (e.key === 'Escape') setRenaming(undefined)
                }}
              />
            ) : (
              <span className="t" onDoubleClick={(e) => (e.stopPropagation(), setRenaming(t.id))} title="두 번 눌러 이름 바꾸기">
                {t.title}
              </span>
            )}
            {portList.some((p) => p.termId === t.id) && <span className="dot-port" title="서버 포트 열림" />}
            <button
              className="x"
              title="닫기 (실행 중인 프로그램도 종료)"
              onClick={(e) => {
                e.stopPropagation()
                void term.close(t.id)
                if (t.id === selected) onSelect(list.filter((x) => x.id !== t.id && x.id !== right).slice(-1)[0]?.id)
              }}
            >
              <X className="ico" />
            </button>
          </div>
        ))}
        <div className="term-actions">
          <button className="icon-btn" title="새 터미널 (홈 폴더)" onClick={() => void wrap(() => term.create({}))}>
            <Plus className="ico" />
          </button>
          <button
            className="icon-btn"
            title="폴더를 골라 새 터미널"
            onClick={() =>
              void wrap(async () => {
                const dir = await api.pickFolder()
                if (dir) return term.create({ cwd: dir })
              })
            }
          >
            <FolderOpen className="ico" />
          </button>
          <button className={`icon-btn ${menu === 'agent' ? 'on' : ''}`} title="에이전트 바로 띄우기" disabled={!agents.length} onClick={() => setMenu(menu === 'agent' ? '' : 'agent')}>
            <Bot className="ico" />
          </button>
          <button className={`icon-btn ${menu === 'worktree' ? 'on' : ''}`} title="새 워크트리 + 에이전트" disabled={!agents.length} onClick={() => setMenu(menu === 'worktree' ? '' : 'worktree')}>
            <GitBranch className="ico" />
          </button>
          <button
            className={`icon-btn ${right !== undefined ? 'on' : ''}`}
            title={right !== undefined ? '분할 닫기' : '좌우로 분할'}
            onClick={() => {
              if (right !== undefined) {
                setRight(undefined)
                setFocus('left')
              } else {
                setRight(list.find((t) => t.id !== selected)?.id ?? '')
                setFocus('right')
              }
            }}
          >
            <Columns2 className="ico" />
          </button>
        </div>
      </div>
      {menu === 'agent' && (
        <AgentMenu
          agents={agents}
          cwd={focusedCwd}
          onLaunch={(providerId, cwd) => {
            setMenu('')
            void wrap(() => term.launchAgent({ providerId, cwd }))
          }}
        />
      )}
      {menu === 'worktree' && (
        <WorktreeAgentForm
          agents={agents}
          onDone={() => {
            setMenu('')
            onTaskCreated()
          }}
          onError={setErr}
        />
      )}
      {err && <div className="errors small" style={{ margin: 8 }}>{err}</div>}
      {leftInfo || right !== undefined ? (
        <div className={`term-panes ${right !== undefined ? 'split' : ''}`}>
          <Pane info={leftInfo} ports={portList.filter((p) => p.termId === leftInfo?.id)} focused={focus === 'left' && right !== undefined} onFocus={() => setFocus('left')} />
          {right !== undefined && <Pane info={rightInfo} ports={portList.filter((p) => p.termId === rightInfo?.id)} focused={focus === 'right'} onFocus={() => setFocus('right')} />}
        </div>
      ) : (
        <div className="term-empty">
          <SquareTerminal className="ico" style={{ width: 28, height: 28 }} />
          <div>열린 터미널이 없습니다.</div>
          <div className="muted small">작업 화면·탐색기의 "터미널" 버튼이나 위의 버튼으로 엽니다. 에이전트(claude·codex 등)를 바로 띄울 수도 있습니다.</div>
          <div className="row" style={{ justifyContent: 'center' }}>
            <button className="btn primary" onClick={() => void wrap(() => term.create({}))}>
              <Plus className="ico" /> 새 터미널
            </button>
            {agents.length > 0 && (
              <button className="btn" onClick={() => setMenu('agent')}>
                <Bot className="ico" /> 에이전트 띄우기
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function Pane({ info, ports, focused, onFocus }: { info?: TermInfo; ports: ListenPort[]; focused: boolean; onFocus: () => void }) {
  return (
    <div className={`term-pane ${focused ? 'focused' : ''}`} onMouseDown={onFocus}>
      {info ? <XTerm key={info.id} info={info} ports={ports} /> : <div className="term-empty small muted">위 탭을 눌러 이 칸에 터미널을 띄우세요.</div>}
    </div>
  )
}

function AgentMenu({ agents, cwd, onLaunch }: { agents: ProviderStatus[]; cwd?: string; onLaunch: (providerId: string, cwd?: string) => void }) {
  const [dir, setDir] = useState(cwd ?? '')
  return (
    <div className="term-menu">
      <span className="small muted">폴더</span>
      <input className="mono" value={dir} placeholder="홈 폴더" onChange={(e) => setDir(e.target.value)} />
      <button className="btn small ghost" onClick={async () => setDir((await api.pickFolder()) ?? dir)}>
        <FolderOpen className="ico" />
      </button>
      {agents.map((a) => (
        <button key={a.id} className="btn small" title={a.cliLoggedIn === false ? '로그인 안 됨 — 띄운 뒤 로그인하세요' : a.cliPath} onClick={() => onLaunch(a.id, dir || undefined)}>
          <Bot className="ico" /> {shortName(a)}
          {a.cliLoggedIn === false && <span className="warn-text"> ·로그인 필요</span>}
        </button>
      ))}
    </div>
  )
}

function WorktreeAgentForm({ agents, onDone, onError }: { agents: ProviderStatus[]; onDone: () => void; onError: (e: string) => void }) {
  const [repo, setRepo] = useState('')
  const [title, setTitle] = useState('')
  const [agent, setAgent] = useState(agents[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  return (
    <div className="term-menu">
      <span className="small muted">저장소</span>
      <input className="mono" value={repo} placeholder="git 저장소 폴더" onChange={(e) => setRepo(e.target.value)} />
      <button className="btn small ghost" onClick={async () => setRepo((await api.pickFolder()) ?? repo)}>
        <FolderOpen className="ico" />
      </button>
      <input value={title} placeholder="작업 이름 (브랜치 이름에 쓰임)" onChange={(e) => setTitle(e.target.value)} />
      <select value={agent} onChange={(e) => setAgent(e.target.value)}>
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {shortName(a)}
          </option>
        ))}
      </select>
      <button
        className="btn small primary"
        disabled={busy || !repo.trim() || !agent}
        onClick={async () => {
          setBusy(true)
          onError('')
          try {
            await term.worktreeAgent({ repoDir: repo.trim(), title, providerId: agent })
            onDone()
          } catch (e) {
            onError(errMsg(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        {busy ? '만드는 중…' : '워크트리 만들고 실행'}
      </button>
    </div>
  )
}

/** xterm 하나: 최근 출력부터 이어 붙이고, 입력·크기 변경을 메인 프로세스로 */
function XTerm({ info, ports }: { info: TermInfo; ports: ListenPort[] }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const css = getComputedStyle(document.documentElement)
    const v = (n: string, d: string) => css.getPropertyValue(n).trim() || d
    const x = new Terminal({
      fontFamily: v('--mono', 'Menlo, monospace'),
      fontSize: 12.5,
      cursorBlink: true,
      scrollback: 5000,
      theme: { background: v('--code-bg', '#0b0d10'), foreground: v('--text', '#e6e6e6'), cursor: v('--accent', '#ff6fae'), selectionBackground: '#ffffff33' }
    })
    const fit = new FitAddon()
    x.loadAddon(fit)
    x.open(ref.current!)
    let disposed = false
    let sent = ''
    const doFit = () => {
      if (disposed || !ref.current?.offsetWidth) return
      try {
        fit.fit()
        // 크기가 실제로 바뀔 때만 알린다 (TUI 프로그램이 매번 화면 전체를 다시 그리지 않도록)
        const k = `${x.cols}x${x.rows}`
        if (k === sent) return
        sent = k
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
    // 크기 변경은 다음 프레임에 한 번만 (ResizeObserver 반복 경고 방지)
    // 크기 변경은 잠깐 모아서 한 번에 (연속 변경·왕복으로 셸이 계속 다시 그리지 않게)
    let raf = 0
    let deb: ReturnType<typeof setTimeout> | undefined
    const ro = new ResizeObserver(() => {
      clearTimeout(deb)
      deb = setTimeout(() => {
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(doFit)
      }, 120)
    })
    ro.observe(ref.current!)
    return () => {
      disposed = true
      clearTimeout(deb)
      cancelAnimationFrame(raf)
      off()
      sub.dispose()
      ro.disconnect()
      x.dispose()
    }
  }, [info.id])
  return (
    <div className="term-wrap">
      <div className="term-meta mono small muted" title={info.cwd}>
        <span className="cwd">
          {info.title} · {info.cwd}
          {!info.alive && ' · 종료됨'}
        </span>
        <PortChips list={ports} />
      </div>
      <div className="term-host" ref={ref} />
    </div>
  )
}
