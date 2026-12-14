import { AlertTriangle, Bot, GitBranch, ListChecks, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EXPLORER_SOURCES, SOURCE_LABEL, type ExplorerItem, type ExplorerMessage, type ExplorerRow, type ExplorerSource } from '@core/explorer/types'
import { api, errMsg, explorer, type ExplorerEvent, type ExplorerStatus, type GitStatus, type ProviderStatus, type SearchHit } from '../api'
import { ChainEditor } from '../components/ChainEditor'
import { Markdown } from '../components/Markdown'
import { Resizer, useStoredSize } from '../components/Resizer'

const SOURCE_COLOR: Record<ExplorerSource, string> = {
  claude: '#7c5ce0',
  codex: '#10a37f',
  gemini: '#4285f4',
  orca: '#d0477a',
  git: '#5f6b7a',
  app: '#5d6b10'
}
const STATUS_LABEL = { running: '진행 중', done: '완료', error: '오류', idle: '대기' }
const PERIODS = [
  { id: 'all', label: '전체 기간', ms: 0 },
  { id: '1d', label: '24시간', ms: 86400_000 },
  { id: '7d', label: '7일', ms: 7 * 86400_000 },
  { id: '30d', label: '30일', ms: 30 * 86400_000 }
]

function shortPath(p?: string, home = '/Users/'): string {
  if (!p) return ''
  const m = /^\/Users\/[^/]+/.exec(p)
  return m ? '~' + p.slice(m[0].length) : p.startsWith(home) ? p : p
}

function ago(t?: number): string {
  if (!t) return ''
  const d = Date.now() - t
  if (d < 60_000) return '방금'
  if (d < 3600_000) return `${Math.floor(d / 60_000)}분 전`
  if (d < 86400_000) return `${Math.floor(d / 3600_000)}시간 전`
  if (d < 30 * 86400_000) return `${Math.floor(d / 86400_000)}일 전`
  return new Date(t).toLocaleDateString('ko-KR')
}

export function ExplorerView({ providers, defaultChain, openTask }: { providers: ProviderStatus[]; defaultChain: string[]; openTask: (id: string) => void }) {
  const [status, setStatus] = useState<ExplorerStatus | null>(null)
  const [rows, setRows] = useState<ExplorerRow[]>([])
  const [projects, setProjects] = useState<{ key: string; count: number }[]>([])
  const [text, setText] = useState('')
  const [sources, setSources] = useState<ExplorerSource[]>([])
  const [project, setProject] = useState('')
  const [period, setPeriod] = useState('all')
  const [grouped, setGrouped] = useState(true)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<ExplorerRow | null>(null)
  const [detailW, setDetailW, resetDetailW] = useStoredSize('explorer-detail', 460, 300, 1100)
  const [progress, setProgress] = useState('')
  const [showWarnings, setShowWarnings] = useState(false)
  const [limit, setLimit] = useState(400)
  // 본문 검색: 세션 대화 내용 전체에서 찾기 (Enter로 실행)
  const [deep, setDeep] = useState(false)
  const [found, setFound] = useState<{ hits: SearchHit[]; scanned: number; truncated: boolean; ms: number; q: string }>()
  const [searching, setSearching] = useState(false)
  const [searchErr, setSearchErr] = useState('')
  const runSearch = async () => {
    const q = text.trim()
    setSearchErr('')
    if ([...q].length < 2) {
      setSearchErr('두 글자 이상 입력하세요.')
      return
    }
    setSearching(true)
    try {
      const r = await explorer.search({ text: q, sources: sources.length ? sources : undefined, project: project || undefined, limit: 60 })
      setFound({ ...r, q })
    } catch (e) {
      setSearchErr(errMsg(e))
    } finally {
      setSearching(false)
    }
  }
  const reqId = useRef(0)

  const load = useCallback(async () => {
    const id = ++reqId.current
    const since = PERIODS.find((p) => p.id === period)!.ms
    const r = await explorer.list({ text: (deep ? '' : text.trim()) || undefined, sources: sources.length ? sources : undefined, project: project || undefined, since: since ? Date.now() - since : undefined })
    if (id !== reqId.current) return
    setRows(r.rows)
    setProjects(r.projects)
  }, [text, sources, project, period, deep])

  useEffect(() => {
    const t = setTimeout(() => void load(), text ? 200 : 0)
    return () => clearTimeout(t)
  }, [load, text])

  useEffect(() => {
    void explorer.status().then(setStatus)
    return api.on<ExplorerEvent>('explorer:event', (e) => {
      if (e.type === 'progress') setProgress(e.total ? `${SOURCE_LABEL[e.source]} 인덱싱 ${e.done}/${e.total}` : '')
      if (e.type === 'refresh-start') setProgress('새로고침 중…')
      if (e.type === 'refreshed' || e.type === 'updated') {
        if (e.type === 'refreshed') setProgress('')
        void explorer.status().then(setStatus)
        void load()
      }
    })
  }, [load])

  const refresh = async () => {
    setProgress('새로고침 중…')
    setStatus(await explorer.refresh())
    setProgress('')
    await load()
  }

  const toggleSource = (s: ExplorerSource) => setSources((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]))

  const groups = useMemo(() => {
    const m = new Map<string, ExplorerRow[]>()
    for (const r of rows.slice(0, limit)) {
      const list = m.get(r.groupKey) ?? []
      list.push(r)
      m.set(r.groupKey, list)
    }
    return [...m.entries()]
  }, [rows, limit])

  const enabled = status?.enabled ?? []

  return (
    <div className="explorer">
      <header className="page-head">
        <h1>탐색기</h1>
        <span className="muted small">
          {rows.length.toLocaleString()}개 · {status?.lastRefresh ? `갱신 ${ago(status.lastRefresh)}` : '인덱스 준비 중'}
        </span>
        <span className="progress-text">{progress}</span>
        <div style={{ flex: 1 }} />
        {!!status?.warnings.length && (
          <button className="btn small ghost" onClick={() => setShowWarnings(!showWarnings)} title="읽지 못해 건너뛴 파일">
            <AlertTriangle className="ico" style={{ width: 13, height: 13, verticalAlign: '-2px' }} /> 경고 {status.warnings.length}
          </button>
        )}
        <button className="btn small" onClick={refresh} disabled={!!progress}>
          ↻ 새로고침
        </button>
      </header>
      {showWarnings && status && (
        <div className="warn-list">
          {status.warnings.slice(0, 200).map((w, i) => (
            <div key={i}>
              [{SOURCE_LABEL[w.source]}] {w.file ? shortPath(w.file) + ' — ' : ''}
              {w.message}
            </div>
          ))}
        </div>
      )}
      <div className="toolbar" style={{ paddingTop: 10 }}>
        <div className="seg" role="group" aria-label="검색 범위">
          <button className={!deep ? 'on' : ''} onClick={() => setDeep(false)} title="제목·첫 메시지·경로·브랜치·모델에서 바로 찾기">
            목록
          </button>
          <button className={deep ? 'on' : ''} onClick={() => setDeep(true)} title="세션 대화 본문 전체에서 찾기 (Enter)">
            본문
          </button>
        </div>
        <input
          type="search"
          placeholder={deep ? '대화 본문 전체에서 찾기 — Enter' : '목록 필터 (제목·첫 메시지·경로·브랜치·모델)'}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            if (!e.target.value) setFound(undefined)
          }}
          onKeyDown={(e) => {
            if (deep && e.key === 'Enter' && !e.nativeEvent.isComposing) void runSearch()
          }}
        />
        {deep && (
          <button className="btn small primary" disabled={searching} onClick={() => void runSearch()}>
            {searching ? '찾는 중…' : '찾기'}
          </button>
        )}
        {EXPLORER_SOURCES.filter((s) => enabled.includes(s)).map((s) => (
          <button key={s} className={`chip-toggle ${sources.includes(s) ? 'on' : ''}`} onClick={() => toggleSource(s)}>
            {SOURCE_LABEL[s]} <span className="muted">{status?.counts[s] ?? 0}</span>
          </button>
        ))}
        <select value={project} onChange={(e) => setProject(e.target.value)} style={{ maxWidth: 240 }}>
          <option value="">모든 프로젝트</option>
          {projects.map((p) => (
            <option key={p.key} value={p.key}>
              {shortPath(p.key)} ({p.count})
            </option>
          ))}
        </select>
        <select value={period} onChange={(e) => setPeriod(e.target.value)}>
          {PERIODS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <label className="row small">
          <input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} /> 프로젝트로 묶기
        </label>
      </div>
      <div className={`explorer-body ${selected ? 'with-detail' : ''}`} style={selected ? { gridTemplateColumns: `minmax(0, 1fr) ${detailW}px` } : undefined}>
        <div className="ex-list">
          {deep && (searchErr || found || searching) ? (
            <SearchResults found={found} searching={searching} err={searchErr} selected={selected} onSelect={setSelected} />
          ) : (
          <table className="ex">
            <colgroup>
              <col style={{ width: 62 }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: '12%' }} />
              <col />
              <col style={{ width: 78 }} />
              <col style={{ width: '13%' }} />
              <col style={{ width: 58 }} />
            </colgroup>
            <thead>
              <tr>
                <th>도구</th>
                <th>프로젝트</th>
                <th>브랜치/워크트리</th>
                <th>제목 · 첫 메시지</th>
                <th>마지막 활동</th>
                <th>모델</th>
                <th>상태</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 30 }}>
                    {progress || '항목이 없습니다. 필터를 바꾸거나 새로고침하세요.'}
                  </td>
                </tr>
              )}
              {grouped
                ? groups.map(([key, list]) => (
                    <GroupRows key={key} groupKey={key} rows={list} collapsed={collapsed.has(key)} toggle={() => setCollapsed((c) => {
                      const n = new Set(c)
                      if (n.has(key)) n.delete(key)
                      else n.add(key)
                      return n
                    })} selected={selected} onSelect={setSelected} />
                  ))
                : rows.slice(0, limit).map((r) => <Row key={r.id} r={r} sel={selected?.id === r.id} onSelect={setSelected} />)}
            </tbody>
          </table>
          )}
          {!(deep && (searchErr || found || searching)) && rows.length > limit && (
            <div style={{ padding: 12, textAlign: 'center' }}>
              <button className="btn small" onClick={() => setLimit(limit + 400)}>
                더 보기 ({rows.length - limit}개 남음)
              </button>
            </div>
          )}
        </div>
        {selected && (
          <Detail
            key={selected.id}
            row={selected}
            providers={providers}
            defaultChain={defaultChain}
            onClose={() => setSelected(null)}
            openTask={openTask}
            resizer={<Resizer axis="x" edge="left" invert value={detailW} onChange={setDetailW} onReset={resetDetailW} />}
          />
        )}
      </div>
    </div>
  )
}

function GroupRows({ groupKey, rows, collapsed, toggle, selected, onSelect }: { groupKey: string; rows: ExplorerRow[]; collapsed: boolean; toggle: () => void; selected: ExplorerRow | null; onSelect: (r: ExplorerRow) => void }) {
  const wts = rows.filter((r) => r.kind === 'worktree').length
  return (
    <>
      <tr className="group" onClick={toggle}>
        <td colSpan={7}>
          {collapsed ? '▸' : '▾'} {shortPath(groupKey)} <span className="muted small">· 항목 {rows.length}{wts ? ` · 워크트리 ${wts}` : ''}</span>
        </td>
      </tr>
      {!collapsed && rows.map((r) => <Row key={r.id} r={r} sel={selected?.id === r.id} onSelect={onSelect} />)}
    </>
  )
}

function Row({ r, sel, onSelect }: { r: ExplorerRow; sel: boolean; onSelect: (r: ExplorerRow) => void }) {
  const KindIcon = r.kind === 'worktree' ? GitBranch : r.kind === 'agent' ? Bot : r.kind === 'task' ? ListChecks : null
  const kindIcon = KindIcon ? <KindIcon className="ico" style={{ width: 13, height: 13, verticalAlign: '-2px', marginRight: 5, color: 'var(--muted)' }} /> : null
  return (
    <tr className={`ex-row ${sel ? "sel" : ""}`} onClick={() => onSelect(r)}>
      <td>
        <span className="src-badge" style={{ background: SOURCE_COLOR[r.source] }}>
          {SOURCE_LABEL[r.source]}
        </span>
      </td>
      <td title={r.project}>{shortPath(r.project)}</td>
      <td title={r.worktree}>{r.branch ?? (r.worktree && r.worktree !== r.project ? shortPath(r.worktree) : '')}</td>
      <td title={[r.title, r.firstMessage].filter(Boolean).join('\n')}>
        {kindIcon}
        {r.title ? <b>{r.title}</b> : null}
        {r.title && r.firstMessage ? <span className="muted"> · </span> : null}
        {r.firstMessage && <span className={r.title ? 'muted' : ''}>{r.firstMessage}</span>}
        {!r.title && !r.firstMessage && <span className="muted">{r.nativeId}</span>}
      </td>
      <td title={r.lastActivity ? new Date(r.lastActivity).toLocaleString('ko-KR') : ''}>{ago(r.lastActivity)}</td>
      <td title={r.models.join(', ')}>{r.models.join(', ')}</td>
      <td>{r.status && <span className={`st ${r.status}`}>{STATUS_LABEL[r.status]}</span>}</td>
    </tr>
  )
}

function Detail({ row, providers, defaultChain, onClose, openTask, resizer }: { row: ExplorerRow; providers: ProviderStatus[]; defaultChain: string[]; onClose: () => void; openTask: (id: string) => void; resizer?: ReactNode }) {
  const [orcaOk, setOrcaOk] = useState(false)
  useEffect(() => {
    void explorer.orcaInstalled().then(setOrcaOk).catch(() => undefined)
  }, [])
  const [msgs, setMsgs] = useState<ExplorerMessage[] | null>(null)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [info, setInfo] = useState('')
  const [git, setGit] = useState<GitStatus | null>(null)
  const [showFrom, setShowFrom] = useState(0)
  const [takeover, setTakeover] = useState(false)
  const conversational = row.kind === 'session' || row.kind === 'agent' || row.kind === 'task'
  const hasFolder = !!(row.worktree ?? row.project)

  useEffect(() => {
    if (conversational)
      explorer
        .messages(row.id)
        .then((r) => {
          setMsgs(r.messages)
          setNote(r.note ?? '')
          setShowFrom(Math.max(0, r.messages.length - 300))
        })
        .catch((e) => setErr(errMsg(e)))
    if (row.kind === 'worktree') explorer.gitStatus(row.id).then(setGit).catch((e) => setErr(errMsg(e)))
  }, [row.id, row.kind, conversational])

  const act = async (fn: () => Promise<unknown>) => {
    setErr('')
    setInfo('')
    try {
      const r = await fn()
      if (typeof r === 'string') setInfo(r)
    } catch (e) {
      setErr(errMsg(e))
    }
  }

  return (
    <aside className="ex-detail">
      {resizer}
      <div className="head">
        <div className="row between" style={{ flexWrap: 'nowrap' }}>
          <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.title || row.firstMessage || row.nativeId}</strong>
          <button className="icon-btn" onClick={onClose} title="닫기">
            <X className="ico" />
          </button>
        </div>
        <div className="meta">
          <span>도구</span>
          <span>
            {SOURCE_LABEL[row.source]} · {row.kind === 'session' ? '세션' : row.kind === 'worktree' ? '워크트리' : row.kind === 'agent' ? '에이전트' : 'Task'}
          </span>
          {row.project && (
            <>
              <span>프로젝트</span>
              <span>{row.project}</span>
            </>
          )}
          {row.branch && (
            <>
              <span>브랜치</span>
              <span>{row.branch}</span>
            </>
          )}
          {row.models.length > 0 && (
            <>
              <span>모델</span>
              <span>{row.models.join(', ')}</span>
            </>
          )}
          <span>마지막 활동</span>
          <span>{row.lastActivity ? new Date(row.lastActivity).toLocaleString('ko-KR') : '-'}</span>
          <span>ID</span>
          <span className="mono">{row.nativeId}</span>
          {row.filePath && (
            <>
              <span>원본 파일</span>
              <span className="mono">{shortPath(row.filePath)} (읽기 전용)</span>
            </>
          )}
        </div>
        <div className="row">
          {(row.kind === 'session' || row.kind === 'agent') && (
            <button className="btn small primary" onClick={() => setTakeover(true)}>
              ↪ 이 세션 이어받기
            </button>
          )}
          {row.source === 'app' && (
            <button className="btn small primary" onClick={() => openTask(row.nativeId)}>
              Task 열기
            </button>
          )}
          {(row.source === 'claude' || row.source === 'codex' || row.source === 'gemini' || row.source === 'orca') && (
            <button className="btn small" onClick={() => act(() => explorer.openOriginal(row.id))}>
              {row.source === 'orca' ? 'Orca에서 열기' : '원래 도구에서 열기'}
            </button>
          )}
          {hasFolder && (
            <>
              <button className="btn small ghost" onClick={() => act(() => explorer.openFolder(row.id, 'finder'))}>
                Finder
              </button>
              <button className="btn small ghost" onClick={() => act(() => explorer.openFolder(row.id, 'editor'))}>
                에디터
              </button>
              <button className="btn small ghost" onClick={() => act(() => explorer.openFolder(row.id, 'terminal'))}>
                터미널
              </button>
              {row.source !== 'orca' && orcaOk && (
                <button className="btn small ghost" title="Orca에 저장소를 등록하고 이 폴더에 터미널을 엽니다" onClick={() => act(() => explorer.openFolder(row.id, 'orca'))}>
                  Orca에서 열기
                </button>
              )}
            </>
          )}
        </div>
        {info && <div className="small" style={{ color: 'var(--ok)' }}>{info}</div>}
        {err && <div className="errors">{err}</div>}
        {git && (
          <div className="git-sum">
            <span>
              <GitBranch className="ico" style={{ width: 13, height: 13, verticalAlign: '-2px' }} /> <b>{git.branch ?? '?'}</b>
              {git.upstream ? ` → ${git.upstream}` : ''}
            </span>
            {(git.ahead > 0 || git.behind > 0) && (
              <span>
                ↑{git.ahead} ↓{git.behind}
              </span>
            )}
            <span>스테이징 {git.staged}</span>
            <span>수정 {git.modified}</span>
            <span>추적 안 함 {git.untracked}</span>
            {git.conflicted > 0 && <span style={{ color: 'var(--danger)' }}>충돌 {git.conflicted}</span>}
            {git.files.length > 0 ? <pre>{git.files.join('\n')}</pre> : <span className="muted">변경 사항 없음</span>}
          </div>
        )}
      </div>
      {conversational && (
        <div className="msgs">
          {note && <div className="muted small">{note}</div>}
          {!msgs && !err && <div className="muted small">불러오는 중…</div>}
          {msgs && msgs.length === 0 && <div className="muted small">표시할 메시지가 없습니다.</div>}
          {msgs && showFrom > 0 && (
            <button className="btn small ghost" onClick={() => setShowFrom(Math.max(0, showFrom - 300))}>
              이전 메시지 더 보기 ({showFrom}개)
            </button>
          )}
          {msgs?.slice(showFrom).map((m, i) => (
            <div key={i} className={`vmsg ${m.role}`}>
              {m.role !== 'tool' && (
                <div className="who">
                  {m.role === 'user' ? '사용자' : m.role === 'assistant' ? 'AI' : '시스템'}
                  {m.model ? ` · ${m.model}` : ''}
                  {m.timestamp ? ` · ${new Date(m.timestamp).toLocaleString('ko-KR')}` : ''}
                </div>
              )}
              {m.role === 'assistant' || m.role === 'user' ? <Markdown text={m.text.length > 20000 ? m.text.slice(0, 20000) + '\n…(길어서 생략)' : m.text} /> : m.text}
            </div>
          ))}
        </div>
      )}
      {takeover && <TakeoverDialog item={row} providers={providers} defaultChain={defaultChain} onClose={() => setTakeover(false)} onDone={(id) => openTask(id)} />}
    </aside>
  )
}

function TakeoverDialog({ item, providers, defaultChain, onClose, onDone }: { item: ExplorerItem; providers: ProviderStatus[]; defaultChain: string[]; onClose: () => void; onDone: (taskId: string) => void }) {
  const [flow, setFlow] = useState<'relay' | 'crosscheck'>('relay')
  const [worker, setWorker] = useState<string[]>(defaultChain)
  const [reviewer, setReviewer] = useState<string[]>([])
  const [instruction, setInstruction] = useState('가져온 세션의 남은 일을 이어서 진행해줘.')
  const [workdir, setWorkdir] = useState(item.project ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const go = async () => {
    setBusy(true)
    setErr('')
    try {
      const t = await explorer.takeover({ id: item.id, flow, workerChain: worker, reviewerChain: reviewer, instruction, workdir: workdir.trim() })
      onDone(t.id)
    } catch (e) {
      setErr(errMsg(e))
      setBusy(false)
    }
  }
  return (
    <div className="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width: 'min(640px, 92vw)' }}>
        <strong>세션 이어받기</strong>
        <div className="muted small">
          {SOURCE_LABEL[item.source]} 세션의 대화를 새 Task로 가져옵니다. 고른 모델이 먼저 대화를 요약해 Task Ledger를 만들고, 그 다음 아래 지시대로 이어서 작업합니다. 같은 회사의 다른 모델도 고를 수 있습니다. 원본 세션 파일은 바꾸지 않습니다.
        </div>
        <label className="small" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          작업 폴더 (CLI 에이전트가 파일을 고칠 수 있는 곳 · 비우면 작업 폴더 없이 읽기 전용)
          <input className="mono" value={workdir} onChange={(e) => setWorkdir(e.target.value)} />
        </label>
        <div className="row small">
          흐름
          <select value={flow} onChange={(e) => setFlow(e.target.value as 'relay' | 'crosscheck')}>
            <option value="relay">Relay (폴백 체인)</option>
            <option value="crosscheck">Cross-check (리뷰 포함)</option>
          </select>
        </div>
        <div className="role-block">
          <strong className="small">이어받을 모델 (Worker · 폴백 체인)</strong>
          <ChainEditor providers={providers} chain={worker} onChange={setWorker} />
        </div>
        {flow === 'crosscheck' && (
          <div className="role-block">
            <strong className="small">Reviewer (아무 모델, 같은 모델도 가능)</strong>
            <ChainEditor providers={providers} chain={reviewer} onChange={setReviewer} />
          </div>
        )}
        <textarea rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
        {err && <div className="errors">{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={onClose}>
            취소
          </button>
          <button className="btn primary" disabled={busy || !worker.filter(Boolean).length || (flow === 'crosscheck' && !reviewer.filter(Boolean).length)} onClick={go}>
            새 Task로 이어받기
          </button>
        </div>
      </div>
    </div>
  )
}

/** 본문 검색 결과: 세션마다 일치 횟수와 앞뒤 문맥 */
function SearchResults({ found, searching, err, selected, onSelect }: { found?: { hits: SearchHit[]; scanned: number; truncated: boolean; ms: number; q: string }; searching: boolean; err: string; selected: ExplorerRow | null; onSelect: (r: ExplorerRow) => void }) {
  if (err) return <div className="errors" style={{ margin: 12 }}>{err}</div>
  if (!found) return <div className="muted" style={{ padding: 30, textAlign: 'center' }}>{searching ? '세션 본문을 찾는 중…' : ''}</div>
  return (
    <div className="search-results">
      <div className="muted small" style={{ padding: '8px 12px' }}>
        “{found.q}” — 세션 {found.hits.length}개 일치 · {found.scanned}개 확인 · {(found.ms / 1000).toFixed(1)}초{found.truncated ? ' · 결과가 많아 일부만 표시 (필터로 좁혀 보세요)' : ''}
        {searching && ' · 다시 찾는 중…'}
      </div>
      {found.hits.length === 0 && <div className="muted" style={{ padding: 30, textAlign: 'center' }}>일치하는 세션이 없습니다.</div>}
      {found.hits.map((h) => (
        <button key={h.item.id} className={`hit ${selected?.id === h.item.id ? 'sel' : ''}`} onClick={() => onSelect(h.item)}>
          <div className="hit-head">
            <span className="src" style={{ color: SOURCE_COLOR[h.item.source] }}>{SOURCE_LABEL[h.item.source]}</span>
            <strong className="t">{h.item.title || h.item.firstMessage || h.item.nativeId}</strong>
            <span className="muted small mono">{h.count ? `${h.count}회` : '제목·경로'}</span>
          </div>
          <div className="muted small">
            {h.item.project ? shortPath(h.item.project) : ''}
            {h.item.lastActivity ? ` · ${new Date(h.item.lastActivity).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}
          </div>
          {h.matches.map((m, i) => (
            <div key={i} className="snip small">
              <span className="role">{m.role === 'user' ? '사용자' : m.role === 'assistant' ? 'AI' : m.role === 'tool' ? '도구' : '시스템'}</span>
              {m.before}
              <mark>{m.match}</mark>
              {m.after}
            </div>
          ))}
        </button>
      ))}
    </div>
  )
}
