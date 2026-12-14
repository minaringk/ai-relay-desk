import { AlertTriangle, ExternalLink, GitBranch, Square } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { RoleName } from '@core/types'
import { errMsg, explorer, tasks, type ProviderStatus, type TaskWithRun } from '../api'
import { modelColor, modelLabel } from '../util'

const FLOW_NAME: Record<string, string> = { relay: 'Relay', crosscheck: 'Cross-check', tester: 'Tester', panel: 'Panel' }
const STATUS_LABEL: Record<string, string> = { running: '실행 중', idle: '대기', stopped: '중지됨', error: '오류', done: '완료' }
const GROUPS: { key: string; label: string; match: (t: TaskWithRun) => boolean }[] = [
  { key: 'running', label: '실행 중', match: (t) => !!t.running },
  { key: 'attention', label: '확인 필요 (오류·중지)', match: (t) => !t.running && (t.status === 'error' || t.status === 'stopped') },
  { key: 'idle', label: '대기', match: (t) => !t.running && t.status === 'idle' },
  { key: 'done', label: '완료', match: (t) => !t.running && t.status === 'done' }
]

type Counts = Record<string, { files: number; add: number; del: number } | null>

/** 여러 작업 현황: 상태별 묶음, 지금 일하는 모델, 워크트리·변경 파일 수 */
export function BoardView({ list, providers, openTask }: { list: TaskWithRun[]; providers: ProviderStatus[]; openTask: (id: string) => void }) {
  const [counts, setCounts] = useState<Counts>({})
  const [orca, setOrca] = useState(false)
  const [msg, setMsg] = useState('')
  const busy = useRef(false)

  useEffect(() => {
    void explorer.orcaInstalled().then(setOrca).catch(() => undefined)
  }, [])

  // 변경 파일 수: 작업 폴더가 있는 최근 작업 30개만 (git 호출이 많아지지 않게)
  const key = list.map((t) => `${t.id}:${t.updatedAt}`).join(',')
  useEffect(() => {
    const t = setTimeout(async () => {
      if (busy.current) return
      busy.current = true
      const targets = list.filter((x) => x.workdir && !x.worktree?.removedAt).slice(0, 30)
      const next: Counts = {}
      await Promise.all(
        targets.map(async (x) => {
          try {
            const d = await tasks.changes(x.id)
            next[x.id] = d.git ? { files: d.files.length, add: d.files.reduce((a, f) => a + f.add, 0), del: d.files.reduce((a, f) => a + f.del, 0) } : null
          } catch {
            next[x.id] = null
          }
        })
      )
      setCounts(next)
      busy.current = false
    }, 400)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  // 워크트리 없이 같은 폴더에서 동시에 실행 중인 작업
  const clash = useMemo(() => {
    const running = list.filter((t) => t.running && t.workdir && !t.worktree)
    const ids = new Set<string>()
    for (const a of running) for (const b of running) if (a.id !== b.id && (a.workdir === b.workdir || a.workdir!.startsWith(b.workdir + '/'))) ids.add(a.id).add(b.id)
    return ids
  }, [list])

  const summary = GROUPS.map((g) => ({ ...g, n: list.filter(g.match).length }))
  const totalFiles = Object.values(counts).reduce((a, c) => a + (c?.files ?? 0), 0)

  return (
    <div className="pad scroll">
      <header className="page-head" style={{ padding: '0 0 12px', marginBottom: 12 }}>
        <h1>현황</h1>
      </header>
      <div className="board-summary">
        {summary.map((g) => (
          <div key={g.key} className={`stat ${g.key}`}>
            <span className="n mono">{g.n}</span>
            <span className="l">{g.label}</span>
          </div>
        ))}
        <div className="stat">
          <span className="n mono">{totalFiles}</span>
          <span className="l">바뀐 파일 (최근 작업)</span>
        </div>
      </div>
      <p className="muted small">작업은 서로 독립적으로 동시에 실행됩니다. 같은 저장소에서 여러 작업을 돌릴 때는 새 작업에서 <b>작업 전용 git 워크트리</b>를 켜 두면 서로 덮어쓰지 않습니다.</p>
      {msg && <div className="errors small">{msg}</div>}
      {list.length === 0 && <div className="muted">아직 작업이 없습니다.</div>}
      {GROUPS.map((g) => {
        const items = list.filter(g.match)
        if (!items.length) return null
        return (
          <section key={g.key} className="board-group">
            <div className="eyebrow">
              {g.label} · {items.length}
            </div>
            <div className="board-list">
              {items.map((t) => {
                const roles = (Object.keys(t.config.roles) as RoleName[]).filter((r) => t.config.roles[r]?.chain.length)
                const c = counts[t.id]
                return (
                  <div key={t.id} className="board-row" onClick={() => openTask(t.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && openTask(t.id)}>
                    <span className={`dot ${t.running ? 'running' : t.status}`} />
                    <div className="main-col">
                      <div className="title">{t.title}</div>
                      <div className="sub small">
                        <span className="muted">{FLOW_NAME[t.config.flow] ?? t.config.flow}</span>
                        {roles.map((r) => {
                          const ref = t.config.roles[r]!.chain[t.active[r] ?? 0]
                          return ref ? (
                            <span key={r} className="chip-mini" style={{ borderColor: modelColor(ref, providers) }} title={`${r}: ${ref}`}>
                              {modelLabel(ref)}
                            </span>
                          ) : null
                        })}
                        {t.config.flow === 'panel' && <span className="muted">패널 {t.config.panelModels?.length ?? 0}개</span>}
                        {t.worktree && !t.worktree.removedAt && (
                          <span className="mono muted" title={t.worktree.path}>
                            <GitBranch className="ico" /> {t.worktree.branch}
                          </span>
                        )}
                        {!t.worktree && t.workdir && (
                          <span className="mono muted path" title={t.workdir}>
                            {t.workdir.split('/').slice(-2).join('/')}
                          </span>
                        )}
                        {clash.has(t.id) && (
                          <span className="warn-text" title="워크트리 없이 같은 폴더에서 다른 작업도 실행 중">
                            <AlertTriangle className="ico" /> 같은 폴더 동시 실행
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="num-col mono small">
                      {c ? (
                        <>
                          {c.files}개 <span className="add">+{c.add}</span> <span className="del">−{c.del}</span>
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </div>
                    <div className="when small muted">
                      {STATUS_LABEL[t.running ? 'running' : t.status]} · {new Date(t.updatedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </div>
                    <div className="acts" onClick={(e) => e.stopPropagation()}>
                      {orca && t.workdir && !t.worktree?.removedAt && (
                        <button
                          className="icon-btn"
                          title="Orca에서 열기"
                          onClick={async () => {
                            setMsg('')
                            try {
                              await tasks.openFolder(t.id, 'orca')
                            } catch (e) {
                              setMsg(errMsg(e))
                            }
                          }}
                        >
                          <ExternalLink className="ico" />
                        </button>
                      )}
                      {t.running && (
                        <button className="icon-btn" title="중지" onClick={() => tasks.stop(t.id)}>
                          <Square className="ico" />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
}
