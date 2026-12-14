import { GitCommitHorizontal, GitMerge, GitPullRequest } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { errMsg, tasks, type SourceInfo, type TaskWithRun } from '../api'

/** 워크트리 소스 관리: 커밋 → 원본 브랜치에 합치기 또는 푸시 + PR */
export function SourceControl({ task, onChanged }: { task: TaskWithRun; onChanged: () => void }) {
  const [s, setS] = useState<SourceInfo>()
  const [msg, setMsg] = useState(task.title)
  const [squash, setSquash] = useState(false)
  const [draft, setDraft] = useState(true)
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState<{ ok: boolean; text: string }>()

  const load = useCallback(async () => {
    try {
      setS(await tasks.source(task.id))
    } catch (e) {
      setNote({ ok: false, text: errMsg(e) })
    }
  }, [task.id])
  useEffect(() => {
    void load()
  }, [load, task.updatedAt, task.status])

  const run = async (label: string, f: () => Promise<string | void>) => {
    setBusy(label)
    setNote(undefined)
    try {
      const r = await f()
      if (r) setNote({ ok: true, text: r })
    } catch (e) {
      setNote({ ok: false, text: errMsg(e) })
    } finally {
      setBusy('')
      await load()
      onChanged()
    }
  }

  if (!s) return null
  const locked = !!task.running || !!busy
  return (
    <div className="sc">
      <div className="sc-head small">
        <strong>소스 관리</strong>
        <span className="muted">
          커밋 {s.commits.length}개{s.uncommitted ? ` · 커밋 안 한 파일 ${s.uncommitted}개` : ''}
          {s.merged || task.worktree?.mergedAt ? ' · 합쳐짐' : ''}
        </span>
      </div>

      {s.uncommitted > 0 && (
        <div className="sc-row">
          <input value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="커밋 메시지" />
          <button className="btn small primary" disabled={locked || !msg.trim()} onClick={() => run('commit', async () => `커밋했습니다 (${await tasks.commit(task.id, msg)})`)}>
            <GitCommitHorizontal className="ico" /> 커밋
          </button>
        </div>
      )}

      {s.commits.length > 0 && (
        <div className="sc-commits mono small">
          {s.commits.slice(0, 6).map((c) => (
            <div key={c.hash} title={c.subject}>
              <span className="muted">{c.hash}</span> {c.subject}
            </div>
          ))}
          {s.commits.length > 6 && <div className="muted">… 외 {s.commits.length - 6}개</div>}
        </div>
      )}

      {s.commits.length > 0 && !s.merged && (
        <>
          <div className="sc-row">
            <button
              className="btn small"
              disabled={locked || s.uncommitted > 0}
              title={s.uncommitted ? '먼저 커밋하세요' : `원본 저장소의 ${s.targetBranch} 브랜치에 합칩니다. 충돌이 나면 취소되고 원본은 그대로입니다.`}
              onClick={() =>
                run('merge', async () => {
                  const r = await tasks.merge(task.id, { squash, message: squash ? msg || task.title : `Merge ${task.worktree?.branch}: ${task.title}` })
                  if (!r.ok) throw new Error(r.message)
                  return `${s.targetBranch}에 합쳤습니다 (${r.head})`
                })
              }
            >
              <GitMerge className="ico" /> {s.targetBranch || '원본'}에 합치기
            </button>
            <label className="row small" title="커밋들을 하나로 합쳐서 넣습니다">
              <input type="checkbox" checked={squash} onChange={(e) => setSquash(e.target.checked)} /> 하나로(squash)
            </label>
          </div>
          {s.targetDirty > 0 && <div className="small warn-text">원본 저장소에 커밋 안 된 변경이 {s.targetDirty}개 있어 지금은 합칠 수 없습니다.</div>}
        </>
      )}

      {s.commits.length > 0 && s.hasRemote && (
        <div className="sc-row">
          {s.prUrl ? (
            <a className="btn small" href={s.prUrl} target="_blank" rel="noreferrer">
              <GitPullRequest className="ico" /> PR 열기
            </a>
          ) : (
            <>
              <button
                className="btn small"
                disabled={locked || s.uncommitted > 0 || !s.gh}
                title={!s.gh ? 'gh CLI가 필요합니다' : `origin에 ${task.worktree?.branch}를 푸시하고 PR을 만듭니다`}
                onClick={() => run('pr', async () => `PR을 만들었습니다: ${await tasks.pushPr(task.id, { title: task.title, body: `AI Relay Desk 작업\n\n목표: ${task.goal}`, draft })}`)}
              >
                <GitPullRequest className="ico" /> 푸시 + PR 만들기
              </button>
              <label className="row small">
                <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> 초안(draft)
              </label>
            </>
          )}
        </div>
      )}
      {busy && <div className="small muted">{busy === 'commit' ? '커밋 중…' : busy === 'merge' ? '합치는 중…' : '푸시하고 PR 만드는 중…'}</div>}
      {note && <div className={`small ${note.ok ? '' : 'warn-text'}`} style={note.ok ? { color: 'var(--ok)' } : undefined}>{note.text}</div>}
    </div>
  )
}
