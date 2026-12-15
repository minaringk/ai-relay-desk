import { Check, CircleDashed, MessageCircleQuestion, Send, GitMerge, Loader2, Network, Play, Plus, RotateCcw, SkipForward, Square, TriangleAlert, Wrench, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { errMsg, orch, tasks, type OrchSubtask, type TaskWithRun } from '../api'

const STATUS: Record<OrchSubtask['status'], { label: string; cls: string }> = {
  waiting: { label: '대기', cls: 'waiting' },
  running: { label: '실행 중', cls: 'running' },
  asking: { label: '질문', cls: 'ask' },
  merging: { label: '합치는 중', cls: 'running' },
  merged: { label: '합쳐짐', cls: 'merged' },
  failed: { label: '실패', cls: 'bad' },
  conflict: { label: '충돌', cls: 'bad' },
  skipped: { label: '건너뜀', cls: 'skipped' }
}
const PHASE: Record<string, string> = { planning: '계획 중', review: '계획 확인', running: '실행 중', gate: '결정 필요', reviewing: '최종 교차 검증 중', done: '완료', stopped: '중지됨' }
const FLOW_LABEL: Record<string, string> = { relay: 'Relay', crosscheck: 'Cross-check', tester: 'Tester' }

type Draft = { key: string; title: string; instructions: string; dependsOn: string[]; flow?: 'relay' | 'crosscheck' | 'tester' }

/** 오케스트레이션 부모 작업: 계획 확인·승인 → 하위 작업 진행 → 충돌·실패 결정 → 완료 */
export function OrchPanel({ task, openTask, showChanges }: { task: TaskWithRun; openTask: (id: string) => void; showChanges: () => void }) {
  const o = task.orch!
  const [draft, setDraft] = useState<Draft[]>([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  // 계획이 새로 오면 편집본을 갈아끼운다
  const planKey = o.phase === 'review' ? JSON.stringify(o.subtasks.map((s) => [s.key, s.title])) + (o.planError ?? '') : ''
  useEffect(() => {
    if (o.phase === 'review') setDraft(o.subtasks.map((s) => ({ key: s.key, title: s.title, instructions: s.instructions, dependsOn: [...s.dependsOn], flow: s.flow })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey])

  const act = async (f: () => Promise<unknown>) => {
    setErr('')
    setBusy(true)
    try {
      await f()
    } catch (e) {
      setErr(errMsg(e))
    } finally {
      setBusy(false)
    }
  }
  const patch = (i: number, p: Partial<Draft>) => setDraft((d) => d.map((x, j) => (j === i ? { ...x, ...p } : x)))
  const defFlow = o.subtaskFlow ?? (o.verifyCommand ? 'tester' : 'relay')
  const counts = o.subtasks.reduce<Record<string, number>>((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {})

  return (
    <div className="orch">
      <div className="orch-head">
        <Network className="ico" />
        <strong>오케스트레이션</strong>
        <span className={`orch-phase ${o.phase}`}>{PHASE[o.phase]}</span>
        <span className="muted small">
          동시 {o.maxParallel}개 · 기본 {FLOW_LABEL[defFlow]}{o.verifyCommand ? ` · 검증 ${o.verifyCommand}` : ''}{o.finalReview ? ' · 최종 교차 검증' : ''}
          {o.subtasks.length > 0 && o.phase !== 'review' ? ` · 합쳐짐 ${(counts.merged ?? 0) + (counts.skipped ?? 0)}/${o.subtasks.length}` : ''}
        </span>
        <div style={{ flex: 1 }} />
        {(o.phase === 'running' || o.phase === 'gate') && (
          <button className="btn small ghost" disabled={busy} onClick={() => act(() => orch.stop(task.id))}>
            <Square className="ico" /> 전체 중지
          </button>
        )}
        {o.phase === 'stopped' && (
          <button className="btn small" disabled={busy} onClick={() => act(() => orch.resume(task.id))}>
            <Play className="ico" /> 다시 진행
          </button>
        )}
      </div>

      {o.gate && o.phase !== 'review' && (
        <div className={`orch-gate ${o.gate.kind}`}>
          {o.gate.kind === 'final' ? <Check className="ico" /> : <TriangleAlert className="ico" />}
          <span>{o.gate.message}</span>
          {o.gate.kind === 'final' && (
            <button className="btn small primary" onClick={showChanges}>
              <GitMerge className="ico" /> 변경 사항 · 원본에 합치기
            </button>
          )}
        </div>
      )}

      {o.phase === 'reviewing' && (
        <div className="muted small row" style={{ gap: 6 }}>
          <Loader2 className="ico spin" /> 리뷰 모델이 통합본을 교차 검증하는 중입니다 ({o.review?.round ?? 1}회차).
          {o.review?.taskId && (
            <button className="link-btn small" onClick={() => openTask(o.review!.taskId!)}>
              검증 작업 열기
            </button>
          )}
        </div>
      )}
      {o.gate?.kind === 'review' && o.review?.text && (
        <div className="review-box">
          <div className="eyebrow">최종 교차 검증 {o.review.round}회차 · FAIL</div>
          <pre className="small">{o.review.text.slice(0, 3000)}</pre>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button className="btn small primary" disabled={busy} onClick={() => act(() => orch.resolveReview(task.id, 'fix'))}>
              <Wrench className="ico" /> 지적 사항을 수정 작업으로 추가
            </button>
            <button className="btn small" disabled={busy} onClick={() => act(() => orch.resolveReview(task.id, 'rerun'))}>
              <RotateCcw className="ico" /> 다시 검증
            </button>
            <button className="btn small ghost" disabled={busy} onClick={() => act(() => orch.resolveReview(task.id, 'accept'))}>
              <Check className="ico" /> 그대로 완료
            </button>
          </div>
        </div>
      )}
      {o.phase === 'planning' && (
        <div className="muted small row" style={{ gap: 6 }}>
          <Loader2 className="ico spin" /> 계획 모델이 하위 작업을 나누는 중입니다. 아래 타임라인에서 진행을 볼 수 있습니다.
        </div>
      )}

      {o.phase === 'review' && (
        <div className="orch-review">
          {o.planError && <div className="errors small">{o.planError}</div>}
          {draft.map((d, i) => (
            <div key={i} className="orch-draft">
              <div className="row" style={{ gap: 6 }}>
                <input className="mono key" value={d.key} onChange={(e) => patch(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} title="key (영문 소문자)" />
                <input className="title" value={d.title} placeholder="제목" onChange={(e) => patch(i, { title: e.target.value })} />
                <select value={d.flow ?? ''} title="이 하위 작업의 흐름" onChange={(e) => patch(i, { flow: (e.target.value || undefined) as Draft['flow'] })}>
                  <option value="">기본 ({FLOW_LABEL[defFlow]})</option>
                  <option value="relay">Relay</option>
                  <option value="crosscheck" disabled={!o.reviewerChain?.length}>Cross-check</option>
                  <option value="tester" disabled={!o.verifyCommand}>Tester</option>
                </select>
                <button className="icon-btn" title="빼기" onClick={() => setDraft((x) => x.filter((_, j) => j !== i))}>
                  <X className="ico" />
                </button>
              </div>
              <textarea rows={3} value={d.instructions} placeholder="구체적인 지시 (고칠 파일, 완료 기준)" onChange={(e) => patch(i, { instructions: e.target.value })} />
              {draft.length > 1 && (
                <div className="row small" style={{ gap: 4, flexWrap: 'wrap' }}>
                  <span className="muted">먼저 끝나야 하는 작업:</span>
                  {draft
                    .filter((x) => x.key !== d.key && x.key)
                    .map((x) => (
                      <button
                        key={x.key}
                        className={`chip-toggle ${d.dependsOn.includes(x.key) ? 'on' : ''}`}
                        onClick={() => patch(i, { dependsOn: d.dependsOn.includes(x.key) ? d.dependsOn.filter((k) => k !== x.key) : [...d.dependsOn, x.key] })}
                      >
                        {x.key}
                      </button>
                    ))}
                </div>
              )}
            </div>
          ))}
          <div className="row" style={{ gap: 6 }}>
            <button className="btn small ghost" onClick={() => setDraft((d) => [...d, { key: `t${d.length + 1}`, title: '', instructions: '', dependsOn: [] }])}>
              <Plus className="ico" /> 하위 작업 추가
            </button>
            <div style={{ flex: 1 }} />
            <button className="btn small" disabled={busy || task.running} onClick={() => act(() => orch.replan(task.id))}>
              <RotateCcw className="ico" /> 다시 계획
            </button>
            <button className="btn small primary" disabled={busy || task.running || !draft.some((d) => d.title.trim() && d.instructions.trim())} onClick={() => act(() => orch.approve(task.id, draft))}>
              <Play className="ico" /> 승인하고 실행 ({draft.filter((d) => d.title.trim() && d.instructions.trim()).length}개)
            </button>
          </div>
        </div>
      )}

      {o.phase !== 'review' && o.subtasks.length > 0 && (
        <div className="orch-list">
          {o.subtasks.map((s) => {
            const st = STATUS[s.status]
            return (
              <div key={s.key} className={`orch-sub ${st.cls}`}>
                <span className="st">
                  {s.status === 'asking' ? <MessageCircleQuestion className="ico" /> : s.status === 'running' || s.status === 'merging' ? <Loader2 className="ico spin" /> : s.status === 'merged' ? <Check className="ico" /> : s.status === 'waiting' ? <CircleDashed className="ico" /> : s.status === 'skipped' ? <SkipForward className="ico" /> : <TriangleAlert className="ico" />}
                </span>
                <div className="body">
                  <div className="row" style={{ gap: 6 }}>
                    <span className="mono muted small">{s.key}</span>
                    <strong className="t">{s.title}</strong>
                    <span className={`pill ${st.cls}`}>{st.label}</span>
                    <span className="muted small mono">{FLOW_LABEL[s.flow ?? defFlow]}</span>
                    {s.dependsOn.length > 0 && <span className="muted small">← {s.dependsOn.join(', ')}</span>}
                  </div>
                  {s.note && s.status !== 'asking' && <div className="small muted note">{s.note}</div>}
                  {s.status === 'asking' && <AnswerBox question={s.note ?? ''} onSend={(text) => act(() => orch.answer(task.id, s.key, text))} busy={busy} />}
                  {s.status === 'running' && s.taskId && <SteerBox taskId={s.taskId} />}
                  {(s.status === 'conflict' || s.status === 'failed') && (
                    <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                      <button className="btn small" disabled={busy} title="하위 작업을 지우고 통합 브랜치 최신본에서 새로 실행" onClick={() => act(() => orch.resolve(task.id, s.key, 'retry'))}>
                        <RotateCcw className="ico" /> 다시
                      </button>
                      <button className="btn small ghost" disabled={busy} onClick={() => act(() => orch.resolve(task.id, s.key, 'skip'))}>
                        <SkipForward className="ico" /> 건너뛰기
                      </button>
                      {s.status === 'conflict' && (
                        <>
                          <button className="btn small ghost" title="통합 워크트리에서 터미널을 열어 직접 합치고 커밋" onClick={() => act(() => tasks.openFolder(task.id, 'terminal'))}>
                            <Wrench className="ico" /> 터미널에서 직접 해결
                          </button>
                          <button className="btn small ghost" disabled={busy} title="통합 워크트리에서 직접 합치고 커밋했으면 누르세요" onClick={() => act(() => orch.resolve(task.id, s.key, 'resolved'))}>
                            <Check className="ico" /> 해결함
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
                {s.taskId && (
                  <button className="btn small ghost" onClick={() => openTask(s.taskId!)}>
                    열기
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
      {o.phase !== 'review' && o.phase !== 'planning' && <BoardBox task={task} />}
      {err && <div className="errors small">{err}</div>}
    </div>
  )
}

/** 공유 메모판: 작업자가 NOTE: 줄로 남긴 것 + 사람이 올린 것. 실행 중인 작업자에게 전달됨 */
function BoardBox({ task }: { task: TaskWithRun }) {
  const board = task.orch?.board ?? []
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  const live = task.orch?.phase === 'running' || task.orch?.phase === 'gate'
  const post = async () => {
    if (!text.trim()) return
    setErr('')
    try {
      await orch.post(task.id, text)
      setText('')
    } catch (e) {
      setErr(errMsg(e))
    }
  }
  return (
    <div className="board">
      <div className="eyebrow">공유 메모판 {board.length ? `· ${board.length}` : ''}</div>
      {board.length === 0 && <div className="muted small">작업자가 `NOTE:` 줄로 남긴 알림(바꾼 인터페이스 등)이 여기 모이고, 동시에 일하는 다른 작업자에게 전달됩니다.</div>}
      {board.slice(-8).map((b, i) => (
        <div key={i} className="small board-msg">
          <span className={`from ${b.from === '사람' ? 'human' : ''}`}>{b.from}</span> {b.text}
        </div>
      ))}
      {live && (
        <div className="row" style={{ gap: 6 }}>
          <input value={text} placeholder="모든 작업자에게 알리기 (실행 중인 작업자는 지금 차례가 끝나면 받음)" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void post()} />
          <button className="btn small" disabled={!text.trim()} onClick={() => void post()}>
            <Send className="ico" /> 알리기
          </button>
        </div>
      )}
      {err && <div className="errors small">{err}</div>}
    </div>
  )
}

/** 작업자가 남긴 질문에 답하기 */
function AnswerBox({ question, onSend, busy }: { question: string; onSend: (text: string) => void; busy: boolean }) {
  const [text, setText] = useState('')
  return (
    <div className="ask-box">
      <div className="q">{question}</div>
      <div className="row" style={{ gap: 6 }}>
        <input value={text} placeholder="답을 적으면 작업자가 이어서 합니다" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && text.trim() && onSend(text)} />
        <button className="btn small primary" disabled={busy || !text.trim()} onClick={() => onSend(text)}>
          <Send className="ico" /> 답하기
        </button>
      </div>
    </div>
  )
}

/** 실행 중인 하위 작업에 지시 끼워 넣기 (지금 차례가 끝나면 이어서 전달) */
function SteerBox({ taskId }: { taskId: string }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [sent, setSent] = useState('')
  if (!open)
    return (
      <button className="link-btn small" onClick={() => setOpen(true)}>
        + 지시 보내기
      </button>
    )
  const send = async () => {
    if (!text.trim()) return
    await tasks.send(taskId, text.trim())
    setSent(text.trim())
    setText('')
  }
  return (
    <div className="row" style={{ gap: 6, marginTop: 4 }}>
      <input value={text} placeholder="지금 차례가 끝나면 이어서 전달됩니다" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void send()} />
      <button className="btn small" disabled={!text.trim()} onClick={() => void send()}>
        <Send className="ico" />
      </button>
      {sent && <span className="muted small">보냄</span>}
    </div>
  )
}
