import { ChevronLeft, FolderOpen, GitBranch, RefreshCw, SquareTerminal, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { errMsg, tasks, term, type DiffFile, type ProviderStatus, type TaskChanges, type TaskWithRun } from '../api'
import { agentChoices } from '../views/TerminalView'
import { SourceControl } from './SourceControl'
import { PortChips, usePorts } from './Ports'

const STATUS_LABEL: Record<DiffFile['status'], string> = { A: '추가', M: '수정', D: '삭제', '?': '새 파일' }

/** 작업의 변경 사항: 워크트리면 만든 시점 대비, 아니면 작업 폴더 저장소의 HEAD 대비 */
export function ChangesPanel({ task, providers, onCount, onOpenFile, onOpenFiles }: { task: TaskWithRun; providers: ProviderStatus[]; onCount?: (n: number) => void; onOpenFile?: (f: string) => void; onOpenFiles?: (fs: string[]) => void }) {
  const agents = agentChoices(providers)
  const taskPorts = usePorts().filter((p) => p.taskIds.includes(task.id))
  const [data, setData] = useState<TaskChanges>()
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(false)
  const [file, setFile] = useState<string>()
  const [diff, setDiff] = useState<string>()
  const [msg, setMsg] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const d = await tasks.changes(task.id)
      setData(d)
      onCount?.(d.files.length)
    } catch (e) {
      setErr(errMsg(e))
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id])

  // 처음, 실행이 끝날 때마다, 실행 중에는 10초마다 갱신
  useEffect(() => {
    void load()
  }, [load, task.status, task.updatedAt])
  useEffect(() => {
    if (!task.running) return
    const t = setInterval(() => void load(), 10_000)
    return () => clearInterval(t)
  }, [task.running, load])

  const openFile = async (p: string) => {
    setFile(p)
    setDiff(undefined)
    try {
      setDiff(await tasks.fileDiff(task.id, p))
    } catch (e) {
      setDiff(`(diff를 읽지 못했습니다: ${errMsg(e)})`)
    }
  }
  const open = async (how: 'finder' | 'editor' | 'terminal') => {
    setMsg('')
    try {
      const r = await tasks.openFolder(task.id, how)
      if (r) setMsg(r)
    } catch (e) {
      setMsg(errMsg(e))
    }
  }

  const wt = task.worktree
  const live = wt && !wt.removedAt
  const total = data?.files.reduce((a, f) => ({ add: a.add + f.add, del: a.del + f.del }), { add: 0, del: 0 })

  if (file)
    return (
      <div className="changes">
        <div className="changes-head">
          <button className="icon-btn" title="목록으로" onClick={() => setFile(undefined)}>
            <ChevronLeft className="ico" />
          </button>
          <span className="mono small path" title={file}>
            {file}
          </span>
          <div style={{ flex: 1 }} />
          {onOpenFile && data?.files.find((f) => f.path === file)?.status !== 'D' && (
            <button className="btn small ghost" title="파일 탭에서 전체 내용 보기·편집" onClick={() => onOpenFile(file)}>
              전체 파일
            </button>
          )}
        </div>
        <DiffView text={diff} />
      </div>
    )

  return (
    <div className="changes">
      {task.workdir && (
        <div className="changes-meta">
          {live ? (
            <div className="row small" style={{ gap: 6, flexWrap: 'wrap' }}>
              <GitBranch className="ico" />
              <span className="mono">{wt.branch}</span>
              <span className="muted">← {wt.baseBranch || '기준'} @ {wt.baseCommit.slice(0, 7)}</span>
            </div>
          ) : wt?.removedAt ? (
            <div className="muted small">워크트리를 지웠습니다. 브랜치 <span className="mono">{wt.branch}</span>는 남아 있을 수 있습니다.</div>
          ) : data?.git ? (
            <div className="muted small">워크트리 없이 원본 폴더에서 실행 — 저장소의 현재 커밋(HEAD) 대비 변경입니다. 다른 사람·작업의 변경도 섞여 보일 수 있습니다.</div>
          ) : null}
          <div className="muted small mono path" title={task.workdir}>
            {task.workdir}
          </div>
          {!(wt?.removedAt) && (
            <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
              <button className="btn small ghost" title="이 폴더에서 Relay 터미널 열기" onClick={() => open('terminal')}>
                <SquareTerminal className="ico" /> 터미널
              </button>
              {agents.length > 0 && (
                <select
                  className="small"
                  value=""
                  title="이 폴더에서 에이전트를 대화형으로 띄웁니다 (Relay 터미널)"
                  onChange={async (e) => {
                    const id = e.target.value
                    if (!id) return
                    try {
                      await term.launchAgent({ providerId: id, taskId: task.id })
                    } catch (er) {
                      setMsg(errMsg(er))
                    }
                  }}
                >
                  <option value="">에이전트 띄우기…</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label.replace(/\s*\(.*\)$/, '')}
                    </option>
                  ))}
                </select>
              )}
              <button className="btn small ghost" title="Finder" onClick={() => open('finder')}>
                <FolderOpen className="ico" />
              </button>
              <button className="btn small ghost" title="에디터" onClick={() => open('editor')}>
                에디터
              </button>
            </div>
          )}
          {taskPorts.length > 0 && (
            <div className="row small" style={{ gap: 6 }}>
              <span className="muted">실행 중인 서버</span>
              <PortChips list={taskPorts} />
            </div>
          )}
          {msg && <div className="small muted">{msg}</div>}
        </div>
      )}

      <div className="changes-head">
        <strong className="small">{data ? `파일 ${data.files.length}개` : '변경 사항'}</strong>
        {total && data!.files.length > 0 && (
          <span className="mono small">
            <span className="add">+{total.add}</span> <span className="del">−{total.del}</span>
          </span>
        )}
        <div style={{ flex: 1 }} />
        {onOpenFiles && data && data.files.some((f) => f.status !== 'D') && (
          <button className="btn small ghost" title="바뀐 파일을 파일 탭에 모두 엽니다" onClick={() => onOpenFiles(data.files.filter((f) => f.status !== 'D' && !f.binary).map((f) => f.path).slice(0, 30))}>
            모두 열기
          </button>
        )}
        <button className="icon-btn" title="새로고침" disabled={loading} onClick={() => void load()}>
          <RefreshCw className="ico" style={loading ? { animation: 'spin 1s linear infinite' } : undefined} />
        </button>
      </div>
      {err && <div className="errors small">{err}</div>}
      {!task.workdir && <div className="muted small">작업 폴더가 없는 작업입니다.</div>}
      {data && !data.git && task.workdir && <div className="muted small">git 저장소가 아니라 변경 사항을 보여 줄 수 없습니다.</div>}
      {data?.git && data.files.length === 0 && <div className="muted small">아직 바뀐 파일이 없습니다.</div>}
      <div className="file-list">
        {data?.files.map((f) => (
          <button key={f.path} className="file-row" onClick={() => openFile(f.path)} title={`${STATUS_LABEL[f.status]} · ${f.path}`}>
            <span className={`st st-${f.status === '?' ? 'N' : f.status}`}>{f.status === '?' ? 'N' : f.status}</span>
            <span className="mono name">{f.path}</span>
            <span className="mono small">
              {f.binary ? <span className="muted">bin</span> : <>
                {f.add > 0 && <span className="add">+{f.add}</span>} {f.del > 0 && <span className="del">−{f.del}</span>}
              </>}
            </span>
          </button>
        ))}
      </div>

      {live && (
        <div className="changes-foot">
          <SourceControl task={task} onChanged={() => void load()} />
          {!confirmRemove ? (
            <button className="btn small ghost" disabled={task.running} onClick={() => setConfirmRemove(true)}>
              <Trash2 className="ico" /> 워크트리 정리…
            </button>
          ) : (
            <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
              <span className="small">커밋 안 한 변경은 사라집니다.</span>
              <button className="btn small" onClick={() => setConfirmRemove(false)}>
                취소
              </button>
              <button
                className="btn small"
                onClick={async () => {
                  try {
                    await tasks.removeWorktree(task.id, false)
                    setConfirmRemove(false)
                  } catch (e) {
                    setMsg(errMsg(e))
                  }
                }}
              >
                폴더만 지우기 (브랜치 유지)
              </button>
              <button
                className="btn small danger"
                onClick={async () => {
                  try {
                    await tasks.removeWorktree(task.id, true)
                    setConfirmRemove(false)
                  } catch (e) {
                    setMsg(errMsg(e))
                  }
                }}
              >
                브랜치까지 삭제
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** unified diff 색칠 */
export function DiffView({ text }: { text?: string }) {
  if (text === undefined) return <div className="muted small">불러오는 중…</div>
  if (!text.trim()) return <div className="muted small">내용 차이가 없습니다 (권한·이진 파일 변경일 수 있음).</div>
  const lines = text.split('\n')
  return (
    <pre className="diff mono">
      {lines.map((l, i) => {
        const cls = l.startsWith('@@') ? 'hunk' : l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index ') || l.startsWith('new file') || l.startsWith('deleted file') ? 'meta' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : ''
        return (
          <div key={i} className={cls}>
            {l || ' '}
          </div>
        )
      })}
    </pre>
  )
}
