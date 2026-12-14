import { Eye, EyeOff, FolderGit2, FolderPlus, GitBranch, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { api, cleanup, errMsg, projects, type CleanupCandidate, type CleanupRule, type ProjectRow } from '../api'

/** 프로젝트(git 저장소) 목록: 기준 브랜치, 워크트리 수, 새 작업 / 워크트리 정리 규칙 */
export function ProjectsView({ onNewTask }: { onNewTask: (workdir: string) => void }) {
  const [rows, setRows] = useState<ProjectRow[]>([])
  const [showHidden, setShowHidden] = useState(false)
  const [err, setErr] = useState('')
  const [rule, setRule] = useState<CleanupRule>()
  const [plan, setPlan] = useState<CleanupCandidate[]>()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')

  const load = useCallback(async () => {
    try {
      setRows(await projects.list())
      setRule(await cleanup.rule())
    } catch (e) {
      setErr(errMsg(e))
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const act = async (f: () => Promise<unknown>) => {
    setErr('')
    try {
      await f()
      await load()
    } catch (e) {
      setErr(errMsg(e))
    }
  }
  const visible = rows.filter((r) => showHidden || !r.hidden)
  const removable = plan?.filter((c) => c.action !== 'skip') ?? []

  return (
    <div className="pad scroll">
      <header className="page-head" style={{ padding: '0 0 12px', marginBottom: 12 }}>
        <h1>프로젝트</h1>
        <div className="row" style={{ gap: 6 }}>
          <label className="row small">
            <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> 숨긴 것도 보기
          </label>
          <button
            className="btn small"
            onClick={() =>
              act(async () => {
                const dir = await api.pickFolder()
                if (dir) await projects.add(dir)
              })
            }
          >
            <FolderPlus className="ico" /> 저장소 추가
          </button>
        </div>
      </header>
      <p className="muted small">작업에 쓴 git 저장소가 자동으로 들어옵니다. 기준을 정해 두면 그 저장소의 새 워크트리(작업·오케스트레이션·에이전트)가 그 브랜치에서 시작합니다.</p>
      {err && <div className="errors small">{err}</div>}
      {visible.length === 0 && <div className="muted">아직 프로젝트가 없습니다. 작업 폴더로 git 저장소를 고르거나 "저장소 추가"를 누르세요.</div>}
      <div className="proj-list">
        {visible.map((p) => (
          <ProjectCard key={p.path} p={p} onNewTask={onNewTask} act={act} />
        ))}
      </div>

      <section className="cleanup">
        <h2>워크트리 정리</h2>
        {rule && (
          <div className="row small" style={{ gap: 12, flexWrap: 'wrap' }}>
            <label className="row small">
              마지막 변경 후
              <input type="number" min={1} max={365} value={rule.olderThanDays} style={{ width: 64 }} onChange={(e) => act(() => cleanup.setRule({ olderThanDays: Number(e.target.value) }))} />
              일 지난 것
            </label>
            <label className="row small">
              <input type="checkbox" checked={rule.auto} onChange={(e) => act(() => cleanup.setRule({ auto: e.target.checked }))} /> 자동 (앱을 켤 때·하루 한 번)
            </label>
            {rule.lastRun && <span className="muted">마지막 정리 {new Date(rule.lastRun).toLocaleString('ko-KR')}</span>}
          </div>
        )}
        <p className="muted small">끝났거나 원본에 합쳐진 작업의 워크트리 폴더를 지웁니다. 합쳐진 것은 브랜치도 지우고, 아니면 브랜치는 남깁니다. 실행 중·진행 중인 오케스트레이션·커밋 안 된 변경이 있는 것은 건드리지 않습니다.</p>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn small" disabled={busy} onClick={() => act(async () => setPlan(await cleanup.preview()))}>
            <RefreshCw className="ico" /> 미리 보기
          </button>
          <button
            className="btn small danger"
            disabled={busy || !plan || removable.length === 0}
            onClick={() =>
              act(async () => {
                setBusy(true)
                try {
                  const r = await cleanup.run()
                  setResult(`${r.removed}개 정리 · ${r.skipped}개 남김${r.errors.length ? ` · 실패: ${r.errors.join('; ')}` : ''}`)
                  setPlan(await cleanup.preview())
                } finally {
                  setBusy(false)
                }
              })
            }
          >
            <Trash2 className="ico" /> 정리 실행 ({removable.length})
          </button>
          {result && <span className="small muted">{result}</span>}
        </div>
        {plan && (
          <div className="cleanup-plan">
            {plan.length === 0 && <div className="muted small">살아 있는 워크트리가 없습니다.</div>}
            {plan.map((c) => (
              <div key={c.taskId} className={`cp-row ${c.action}`}>
                <span className="act small">{c.action === 'skip' ? '남김' : c.action === 'remove+branch' ? '폴더·브랜치 삭제' : '폴더 삭제'}</span>
                <span className="t">{c.title}</span>
                <span className="mono small muted">{c.branch}</span>
                <span className="small muted">{c.reason}</span>
              </div>
            ))}
          </div>
        )}
        {rule?.log && rule.log.length > 0 && (
          <details className="small" style={{ marginTop: 8 }}>
            <summary>최근 정리 기록 ({rule.log.length})</summary>
            {rule.log.map((l, i) => (
              <div key={i} className="muted">
                {new Date(l.at).toLocaleString('ko-KR')} · {l.task} · <span className="mono">{l.branch}</span> · {l.action}
              </div>
            ))}
          </details>
        )}
      </section>
    </div>
  )
}

function ProjectCard({ p, onNewTask, act }: { p: ProjectRow; onNewTask: (workdir: string) => void; act: (f: () => Promise<unknown>) => Promise<void> }) {
  const [refs, setRefs] = useState<string[]>()
  return (
    <div className={`proj ${p.hidden ? 'hidden' : ''}`}>
      <div className="row" style={{ gap: 8 }}>
        <FolderGit2 className="ico" />
        <strong>{p.name}</strong>
        {p.missing ? <span className="warn-text small">폴더 없음</span> : <span className="mono small muted">{p.branch}</span>}
        <div style={{ flex: 1 }} />
        <button className="btn small primary" disabled={p.missing} onClick={() => onNewTask(p.path)}>
          <Plus className="ico" /> 새 작업
        </button>
        <button className="icon-btn" title={p.hidden ? '다시 보이기' : '숨기기'} onClick={() => act(() => projects.update(p.path, { hidden: !p.hidden }))}>
          {p.hidden ? <Eye className="ico" /> : <EyeOff className="ico" />}
        </button>
        <button className="icon-btn" title="목록에서 빼기 (저장소는 그대로)" onClick={() => act(() => projects.remove(p.path))}>
          <Trash2 className="ico" />
        </button>
      </div>
      <div className="mono small muted path">{p.path}</div>
      <div className="row small" style={{ gap: 10, flexWrap: 'wrap' }}>
        <span className="row" style={{ gap: 4 }}>
          <GitBranch className="ico" /> 새 워크트리 기준
          <select
            value={p.baseRef ?? ''}
            onFocus={async () => !refs && setRefs(await projects.refs(p.path).catch(() => []))}
            onChange={(e) => act(() => projects.update(p.path, { baseRef: e.target.value }))}
          >
            <option value="">그때의 현재 브랜치 (HEAD)</option>
            {p.baseRef && !refs?.includes(p.baseRef) && <option value={p.baseRef}>{p.baseRef}</option>}
            {refs?.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </span>
        <span className="muted">
          작업 {p.tasks}개 · 살아 있는 워크트리 {p.worktrees}개
        </span>
      </div>
    </div>
  )
}
