import { AlertTriangle, CheckCircle2, Clock, Download, Folder, Loader2, MessageCircleQuestion, Play, Terminal, X, XCircle } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ActivityEntry, RoleName, TimelineItem } from '@core/types'
import { REASON_LABEL } from '@core/prompts'
import { stripAnsi } from '@core/markdown'
import { api, errMsg, orch, tasks, type Attachment, type AutomationInput, type EngineEvent, type ProviderStatus, type TaskWithRun, type UsageRow } from '../api'
import { InlineMarkdown, Markdown } from '../components/Markdown'
import { ChainEditor } from '../components/ChainEditor'
import { ModelSelect } from '../components/ModelSelect'
import { Resizer, useStoredSize } from '../components/Resizer'
import { ChangesPanel } from '../components/ChangesPanel'
import { OrchPanel } from '../components/OrchPanel'
import { AttachButton, AttachmentChip, PendingAttachments, useAttachments } from '../components/Attachments'
import { FilesPanel } from '../components/FilesPanel'
import { enterToSend, fmtTokens, modelColor, modelLabel } from '../util'

/** "오케스트레이션으로 옮기자"처럼 작업 방식을 바꾸자는 말인지 (작업자에게 보내지 않고 Relay가 직접 처리) */
export function asksForOrchestration(text: string): boolean {
  return /오케스트레이션|orchestrat/i.test(text) && text.trim().length <= 200
}

const FLOW_LABEL = { relay: 'Relay', crosscheck: 'Cross-check', tester: 'Tester loop', panel: 'Panel' }
const STATUS_LABEL = { idle: '대기', running: '실행 중', done: '완료', error: '오류', stopped: '중지됨' }
const ROLE_LABEL: Record<RoleName, string> = { worker: 'WORKER', reviewer: 'REVIEWER', tester: 'TESTER', judge: 'JUDGE' }

export function TaskView({ taskId, providers, onDeleted, openTask, makeAutomation }: { taskId: string; providers: ProviderStatus[]; onDeleted: () => void; openTask: (id: string) => void; makeAutomation?: (draft: AutomationInput) => void }) {
  const [task, setTask] = useState<TaskWithRun | null>(null)
  const [items, setItems] = useState<TimelineItem[]>([])
  const [usage, setUsage] = useState<{ rows: UsageRow[]; cost: number }>({ rows: [], cost: 0 })
  const [input, setInput] = useState('')
  const [editLedger, setEditLedger] = useState<string | null>(null)
  const [queue, setQueue] = useState<string[]>([])
  const att = useAttachments(taskId)
  const [panel, setPanel] = useState<'ledger' | 'changes' | 'files'>('ledger')
  const [flowEdit, setFlowEdit] = useState<'crosscheck' | 'tester' | null>(null)
  const [flowErr, setFlowErr] = useState('')
  // 오케스트레이션으로 옮기기: 확인 단계 (보내려던 말이 있으면 그대로 보낼 수도 있게 들고 있음)
  const [toOrch, setToOrch] = useState<{ pending?: string } | null>(null)
  const [orchBusy, setOrchBusy] = useState(false)
  const [flowReviewer, setFlowReviewer] = useState<string[]>([])
  const [flowVerify, setFlowVerify] = useState('npm test')
  const [fileTabs, setFileTabs] = useState<string[]>([])
  const [activeFile, setActiveFile] = useState<string>()
  const openFiles = (fs: string[], first?: string) => {
    setFileTabs((t) => [...t, ...fs.filter((f) => !t.includes(f))])
    setActiveFile(first ?? fs[0])
    setPanel('files')
  }
  const [changeCount, setChangeCount] = useState(0)
  /** 변경 사항·파일 패널이 보는 폴더 (0 = 주 폴더, 1.. = 추가 폴더) */
  const [fi, setFi] = useState(0)
  const [ledgerW, setLedgerW, resetLedgerW] = useStoredSize('ledger', 340, 220, 900)
  const [composerH, setComposerH, resetComposerH] = useStoredSize('composer', 76, 44, 560)
  const endRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const reloading = useRef(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const load = useCallback(async () => {
    const r = await tasks.get(taskId)
    if (!r) return
    setTask(r.task)
    setItems(r.items)
    setUsage({ rows: r.usage, cost: r.cost })
    setQueue(r.queue ?? [])
    if (r.task.workdir) void tasks.changes(taskId).then((d) => setChangeCount(d.files.length)).catch(() => undefined)
  }, [taskId])

  useEffect(() => {
    setTask(null)
    setItems([])
    setQueue([])
    setEditLedger(null)
    setChangeCount(0)
    setFileTabs([])
    setActiveFile(undefined)
    setFi(0)
    void load()
  }, [load])

  useEffect(() => {
    return api.on<EngineEvent>('engine:event', (e) => {
      if (e.type === 'task') {
        if (e.task.id !== taskId) return
        setTask({ ...e.task, running: e.task.status === 'running' })
        if (e.task.status !== 'running') void load()
        return
      }
      if (e.type === 'queue') {
        if (e.taskId === taskId) setQueue(e.queue)
        return
      }
      if (e.type === 'item') {
        if (e.item.taskId === taskId) setItems((xs) => [...xs, e.item])
        return
      }
      if (e.taskId !== taskId) return
      let gap = false
      setItems((xs) =>
        xs.map((i) => {
          if (i.id !== e.itemId) return i
          if (e.type === 'delta') {
            const have = i.content.length
            if (have === e.offset) return { ...i, content: i.content + e.delta }
            // 이미 받은 조각(불러온 최신본에 들어 있음)이면 그대로
            if (have >= e.offset + e.delta.length) return i
            // 중간 조각을 놓침 (화면을 막 다시 연 경우 등) → 최신본을 다시 불러온다
            gap = true
            return i
          }
          return { ...i, content: e.content ?? i.content, meta: e.meta ?? i.meta }
        })
      )
      if (gap && !reloading.current) {
        reloading.current = true
        setTimeout(() => void load().finally(() => (reloading.current = false)), 150)
      }
    })
  }, [taskId, load])

  useEffect(() => {
    if (stick.current) endRef.current?.scrollIntoView({ block: 'end' })
  }, [items])

  if (!task) return <div className="pad muted">불러오는 중…</div>
  const running = task.status === 'running'
  // 추가 폴더를 보고 있으면 패널에는 그 폴더를 작업 폴더처럼 넘긴다 (id는 "작업id#번호")
  const vf = fi > 0 ? task.folders?.[fi - 1] : undefined
  // 다음 지시 추천: 마지막 답에 붙은 NEXT 줄 (그 뒤로 사람이 아직 아무것도 안 보냈을 때만)
  const lastIdx = items.length - 1 - [...items].reverse().findIndex((i) => i.kind === 'assistant' || i.kind === 'user')
  const lastItem = lastIdx < items.length ? items[lastIdx] : undefined
  const suggestions = !running && lastItem?.kind === 'assistant' && Array.isArray(lastItem.meta?.suggestions) ? (lastItem.meta!.suggestions as string[]) : []
  const viewTask = vf ? { ...task, id: `${task.id}#${fi}`, workdir: vf.path, worktree: vf.worktree } : task
  const roles = (Object.keys(task.config.roles) as RoleName[]).filter((r) => task.config.roles[r]?.chain.length)
  const canOrch = !task.orch && !task.parentId && !!task.workdir && !task.folders?.length
  const moveToOrch = async () => {
    setOrchBusy(true)
    setFlowErr('')
    try {
      const t = await orch.fromTask(taskId)
      setToOrch(null)
      setInput('')
      openTask(t.id)
    } catch (er) {
      setFlowErr(errMsg(er))
    } finally {
      setOrchBusy(false)
    }
  }

  // 실행 중이어도 보낼 수 있다: 대기열에 들어갔다가 지금 차례가 끝나면 순서대로 이어서 보내진다
  // 미리 보내기(실행 중이면 대기열) / 즉시 보내기(지금 차례를 멈추고 바로)
  const send = async (now = false) => {
    const text = input.trim()
    if (!text && !att.list.length) return
    const files = att.list
    if (canOrch && !files.length && asksForOrchestration(text)) {
      setToOrch({ pending: text })
      return
    }
    setInput('')
    att.clear()
    stick.current = true
    if (now && running) await tasks.sendNow(taskId, text, files)
    else await tasks.send(taskId, text, files)
  }

  return (
    <div className="task-view">
      <header className="page-head" style={{ flexWrap: 'wrap', rowGap: 6 }}>
        {task.parentId && (
          <button className="btn small ghost" title="오케스트레이션 상위 작업으로" onClick={() => openTask(task.parentId!)}>
            ↑ 상위 작업
          </button>
        )}
        <h1 style={{ maxWidth: 380, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={task.title}>
          {task.title}
        </h1>
        {task.orch || running || task.config.flow === 'panel' ? (
          <span className="tag">{task.orch ? 'Orchestrate' : FLOW_LABEL[task.config.flow]}</span>
        ) : (
          <select
            className="tag flow-select"
            value={task.config.flow}
            title="흐름 바꾸기: 다음 메시지부터 이 흐름으로 (대화·Ledger는 이어짐)"
            onChange={async (e) => {
              const f = e.target.value as 'relay' | 'crosscheck' | 'tester'
              setFlowErr('')
              if (f === 'relay' || (f === 'crosscheck' && task.config.roles.reviewer?.chain.length) || (f === 'tester' && task.config.verifyCommand)) {
                try {
                  await tasks.setFlow(taskId, f)
                } catch (er) {
                  setFlowErr(errMsg(er))
                }
              } else setFlowEdit(f)
            }}
          >
            <option value="relay">Relay</option>
            <option value="crosscheck">Cross-check</option>
            <option value="tester">Tester loop</option>
          </select>
        )}
        <span className={`status-pill ${task.status}`}>{STATUS_LABEL[task.status]}</span>
        <span className="muted small" title={usage.rows.map((u) => `${u.model}: in ${u.input} / out ${u.output}`).join('\n')}>
          {fmtTokens(usage.rows.reduce((s, u) => s + u.input + u.output, 0))} 토큰 · ${usage.cost.toFixed(4)}
        </span>
        <div style={{ flex: 1 }} />
        {running && (
          <button className="btn danger" onClick={() => tasks.stop(taskId)}>
            중지
          </button>
        )}
        {canOrch && (
          <button className="btn ghost" title="지금 작업 상태에서 하위 작업으로 나눠 워크트리별로 병렬 진행 (계획은 승인 후 시작)" onClick={() => setToOrch({})}>
            오케스트레이션으로 옮기기
          </button>
        )}
        {makeAutomation && !task.orch && !task.parentId && (
          <button
            className="btn ghost"
            title="이 작업의 목표·폴더·모델 설정으로 예약 실행을 만듭니다"
            onClick={() =>
              makeAutomation({
                name: task.title.replace(/^⏱\s*/, '').replace(/\s·\s[\d. :오전후]+$/, ''),
                enabled: true,
                schedule: { kind: 'daily', time: '09:00' },
                template: { goal: task.goal, workdir: task.worktree ? task.worktree.repo : task.workdir, isolate: !!task.worktree, config: task.config }
              })
            }
          >
            예약으로 만들기
          </button>
        )}
        <button
          className="btn ghost"
          onClick={async () => {
            await tasks.remove(taskId)
            onDeleted()
          }}
        >
          삭제
        </button>
        {flowEdit && (
          <div className="flow-switch">
            <strong className="small">{flowEdit === 'crosscheck' ? 'Cross-check로 바꾸기 — 리뷰 모델' : 'Tester loop로 바꾸기 — 검증 명령'}</strong>
            {flowEdit === 'crosscheck' ? (
              <div style={{ flex: 1, minWidth: 260 }}>
                <ChainEditor providers={providers} chain={flowReviewer} onChange={setFlowReviewer} primaryLabel="리뷰" />
              </div>
            ) : (
              <input className="mono" value={flowVerify} onChange={(e) => setFlowVerify(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
            )}
            <button className="btn small" onClick={() => setFlowEdit(null)}>
              취소
            </button>
            <button
              className="btn small primary"
              disabled={flowEdit === 'crosscheck' ? !flowReviewer.filter(Boolean).length : !flowVerify.trim()}
              onClick={async () => {
                try {
                  await tasks.setFlow(taskId, flowEdit, flowEdit === 'crosscheck' ? { reviewerChain: flowReviewer.filter(Boolean) } : { verifyCommand: flowVerify })
                  setFlowEdit(null)
                  setFlowErr('')
                } catch (er) {
                  setFlowErr(errMsg(er))
                }
              }}
            >
              바꾸기
            </button>
            <span className="muted small" style={{ flexBasis: '100%' }}>
              {flowEdit === 'crosscheck' ? '다음 메시지부터 Worker가 작성하면 리뷰 모델이 PASS를 낼 때까지 검토·수정합니다.' : '다음 메시지부터 Worker가 고친 뒤 작업 폴더에서 이 명령을 돌려 통과할 때까지 반복합니다.'}
            </span>
          </div>
        )}
        {toOrch && (
          <div className="flow-switch">
            <strong className="small">Relay 오케스트레이션으로 옮기기</strong>
            <span className="muted small" style={{ flexBasis: '100%' }}>
              {running ? '지금 실행을 멈추고, ' : ''}
              {task.worktree ? '커밋 안 된 변경은 이 작업 브랜치에 커밋한 뒤, ' : ''}그 상태에서 통합 브랜치를 만들어 계획 모델({(task.config.roles.judge?.chain ?? task.config.roles.worker?.chain ?? task.config.panelModels ?? [])[0] ?? '-'})이 하위 작업을 나눕니다. 계획은 승인해야 시작합니다.
            </span>
            <button className="btn small" onClick={() => setToOrch(null)}>
              취소
            </button>
            {toOrch.pending && (
              <button
                className="btn small"
                title="옮기지 않고 이 말을 작업자에게 그대로 보냅니다"
                onClick={async () => {
                  const text = toOrch.pending!
                  setToOrch(null)
                  setInput('')
                  stick.current = true
                  await tasks.send(taskId, text, [])
                }}
              >
                그냥 보내기
              </button>
            )}
            <button className="btn small primary" disabled={orchBusy} onClick={moveToOrch}>
              {orchBusy ? '옮기는 중…' : '옮기기'}
            </button>
          </div>
        )}
        {flowErr && <div className="errors small" style={{ flexBasis: '100%' }}>{flowErr}</div>}
        <div style={{ flexBasis: '100%' }} />
        {roles.map((r) => (
          <ChainStrip key={r} task={task} role={r} providers={providers} running={running} />
        ))}
        {task.config.flow === 'panel' && (
          <div className="chain-strip">
            <span className="role-tag">PANEL</span>
            {task.config.panelModels?.map((ref) => (
              <span key={ref} className="chip" style={{ borderColor: modelColor(ref, providers) }}>
                {modelLabel(ref)}
              </span>
            ))}
          </div>
        )}
      </header>
      <div className="task-body" style={{ gridTemplateColumns: `minmax(0, 1fr) ${ledgerW}px` }}>
        <div className="task-main">
          {task.orch && <OrchPanel task={task} openTask={openTask} showChanges={() => setPanel('changes')} />}
          <div
            className="timeline scroll"
            onScroll={(e) => {
              const el = e.currentTarget
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
            }}
          >
            {items.length === 0 && <div className="empty">아래 입력창에 지시를 입력해 시작하세요.</div>}
            {items.map((it) => (
              <TimelineEntry key={it.id} item={it} providers={providers} />
            ))}
            <div ref={endRef} />
          </div>
          {task.question && !running && !task.orch && (
            <div className="ask-banner">
              <MessageCircleQuestion className="ico" />
              <div>
                <div className="eyebrow">작업자가 묻습니다</div>
                <div className="q">{task.question.text}</div>
                <div className="muted small">아래 입력창에 답을 보내면 이어서 진행합니다.</div>
              </div>
            </div>
          )}
          {queue.length > 0 && (
            <div className="queue">
              <div className="queue-head">
                <Clock className="ico" />
                <span className="eyebrow">미리 보낸 지시 {queue.length}개</span>
                <span className="muted small">{running ? '지금 차례가 끝나면 순서대로 보냅니다' : task.status === 'done' ? '' : '중지·오류로 멈춰 있습니다'}</span>
                <div style={{ flex: 1 }} />
                {!running && (
                  <button className="btn small primary" onClick={() => tasks.send(taskId)}>
                    <Play className="ico" /> 이어서 보내기
                  </button>
                )}
              </div>
              {queue.map((q, i) => (
                <div className="queue-item" key={i}>
                  <span className="n mono">{String(i + 1).padStart(2, '0')}</span>
                  <span className="q" title={q}>{q}</span>
                  <button className="btn small ghost" title="지금 차례를 멈추고 이것을 바로 보냅니다" onClick={() => tasks.queueNow(taskId, i)}>
                    즉시
                  </button>
                  <button className="icon-btn" title="대기열에서 빼기" onClick={() => tasks.unqueue(taskId, i)}>
                    <X className="ico" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {!task.orch && suggestions.length > 0 && !input.trim() && (
            <div className="suggest">
              {suggestions.map((sg) => (
                <button
                  key={sg}
                  title="눌러서 입력창에 넣기 (고쳐서 보내도 됨)"
                  onClick={() => {
                    setInput(sg)
                    requestAnimationFrame(() => {
                      const el = inputRef.current
                      if (el) {
                        el.focus()
                        el.setSelectionRange(sg.length, sg.length)
                      }
                    })
                  }}
                >
                  {sg}
                </button>
              ))}
            </div>
          )}
          {!task.orch && <div className="composer" onDrop={att.onDrop} onDragOver={(e) => e.preventDefault()}>
            <Resizer axis="y" edge="top" invert value={composerH} onChange={setComposerH} onReset={resetComposerH} />
            <div className="composer-main">
              <PendingAttachments a={att} />
              <textarea
                ref={inputRef}
                style={{ height: composerH }}
                placeholder={running ? '실행 중 — Enter: 미리 보내기(지금 차례가 끝나면) · ⌘Enter: 즉시 보내기(지금 차례를 멈추고) · Shift+Enter 줄바꿈' : '다음 지시 (Enter 전송 · Shift+Enter 줄바꿈 · 파일·사진은 📎·붙여 넣기·끌어다 놓기)'}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={att.onPaste}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send(true)
                    return
                  }
                  enterToSend(e, () => void send())
                }}
              />
            </div>
            <div className="composer-actions">
              <AttachButton a={att} />
              {running ? (
                <>
                  <button className="btn" disabled={!input.trim() && !att.list.length} onClick={() => void send()} title="대기열에 넣고 지금 차례가 끝나면 보냅니다 (Enter)">
                    미리 보내기
                  </button>
                  <button className="btn primary" disabled={!input.trim() && !att.list.length} onClick={() => void send(true)} title="지금 차례를 멈추고 바로 보냅니다. 지금까지 받은 답은 남고, 미리 보낸 것은 이어서 보냅니다 (⌘Enter)">
                    즉시 보내기
                  </button>
                </>
              ) : (
                <button className="btn primary" disabled={(!input.trim() && !att.list.length) || att.busy} onClick={() => void send()}>
                  전송
                </button>
              )}
            </div>
          </div>}
        </div>
        <aside className="ledger-panel">
          <Resizer axis="x" edge="left" invert value={ledgerW} onChange={setLedgerW} onReset={resetLedgerW} />
          <header>
            <div className="tabs-mini">
              <button className={panel === 'ledger' ? 'on' : ''} onClick={() => setPanel('ledger')}>
                Task Ledger
              </button>
              <button className={panel === 'changes' ? 'on' : ''} onClick={() => setPanel('changes')} disabled={!task.workdir} title={task.workdir ? '바뀐 파일과 diff' : '작업 폴더가 없는 작업'}>
                변경 사항{changeCount ? ` ${changeCount}` : ''}
              </button>
              <button className={panel === 'files' ? 'on' : ''} onClick={() => setPanel('files')} disabled={!task.workdir} title={task.workdir ? '작업 폴더의 파일 보기·편집' : '작업 폴더가 없는 작업'}>
                파일{fileTabs.length ? ` ${fileTabs.length}` : ''}
              </button>
            </div>
            {panel !== 'ledger' ? null : editLedger === null ? (
              <button className="btn small ghost" disabled={running} onClick={() => setEditLedger(task.ledger)}>
                편집
              </button>
            ) : (
              <div className="row">
                <button className="btn small ghost" onClick={() => setEditLedger(null)}>
                  취소
                </button>
                <button
                  className="btn small primary"
                  onClick={async () => {
                    await tasks.setLedger(taskId, editLedger)
                    setEditLedger(null)
                  }}
                >
                  저장
                </button>
              </div>
            )}
          </header>
          {panel !== 'ledger' && !!task.folders?.length && (
            <div className="folder-tabs">
              {[{ name: task.folders[0].role === 'harness' ? '에이전트' : '주 폴더', role: 'main' as const }, ...task.folders].map((f, i) => (
                <button
                  key={i}
                  className={fi === i ? 'on' : ''}
                  title={i === 0 ? task.workdir : task.folders![i - 1].path}
                  onClick={() => {
                    setFi(i)
                    setFileTabs([])
                    setActiveFile(undefined)
                  }}
                >
                  {f.role === 'harness' ? '🔒 ' : ''}
                  {f.name}
                </button>
              ))}
            </div>
          )}
          {panel === 'files' && task.workdir ? (
            <FilesPanel
              key={fi}
              task={viewTask}
              tabs={fileTabs}
              active={activeFile}
              onChange={(t, a) => {
                setFileTabs(t)
                setActiveFile(a)
              }}
            />
          ) : panel === 'changes' && task.workdir ? (
            <ChangesPanel
              key={fi}
              task={viewTask}
              providers={providers}
              onCount={setChangeCount}
              onOpenFile={(f) => openFiles([f], f)}
              onOpenFiles={(fs) => openFiles(fs)}
            />
          ) : editLedger === null ? (
            <div className="ledger-body">
              <MemoBox task={task} />
              {task.workdir && <div className="muted small mono" style={{ marginBottom: 8, wordBreak: 'break-all' }}><Folder className="ico" style={{ width: 12, height: 12, verticalAlign: '-2px' }} /> {task.workdir}</div>}
              {task.folders?.map((f) => (
                <div key={f.path} className="muted small mono" style={{ marginBottom: 8, wordBreak: 'break-all' }} title={f.role === 'harness' ? '하네스: 모델은 읽기만 (바뀌면 되돌림), 검증 명령은 여기서 실행' : '함께 작업하는 폴더'}>
                  {f.role === 'harness' ? '🔒 하네스' : '＋ 폴더'} · {f.path}
                </div>
              ))}
              <Markdown text={task.ledger} />
            </div>
          ) : (
            <textarea className="mono" value={editLedger} onChange={(e) => setEditLedger(e.target.value)} />
          )}
        </aside>
      </div>
    </div>
  )
}

function TimelineEntry({ item, providers }: { item: TimelineItem; providers: ProviderStatus[] }) {
  const meta = item.meta ?? {}
  switch (item.kind) {
    case 'user':
      return (
        <div className="bubble user">
          {!!meta.interrupted && <div className="muted small">⚡ 즉시 보냄</div>}
          <Markdown text={item.content} />
          {Array.isArray(meta.attachments) && meta.attachments.length > 0 && (
            <div className="attach-list">
              {(meta.attachments as Attachment[]).map((f) => (
                <AttachmentChip key={f.path} f={f} />
              ))}
            </div>
          )}
        </div>
      )
    case 'handoff': {
      const reason = meta.reason as keyof typeof REASON_LABEL | undefined
      return (
        <div className="event handoff" title={meta.ledgerUpdatedBy === 'from' ? '이전 모델이 Ledger를 갱신함' : '새 모델이 요약부터 수행'}>
          ⇄ 인계 · {meta.role ? `${String(meta.role).toUpperCase()} · ` : ''}
          <b>{modelLabel(meta.from as string)}</b> → <b>{meta.to ? modelLabel(meta.to as string) : '없음'}</b>
          {reason ? ` · ${REASON_LABEL[reason]}` : ''}
        </div>
      )
    }
    case 'system':
      return (
        <div className={`event ${meta.verdict === 'PASS' ? 'pass' : meta.verdict === 'FAIL' ? 'fail' : ''}`}>
          <InlineMarkdown text={item.content} />
        </div>
      )
    case 'import':
      return (
        <details className="import-block">
          <summary><Download className="ico" style={{ width: 12, height: 12, verticalAlign: '-2px' }} /> 가져온 외부 세션 기록 · {String(meta.from ?? '')} (펼쳐 보기)</summary>
          <pre>{item.content}</pre>
        </details>
      )
    case 'error':
      return <div className="event error"><AlertTriangle className="ico" style={{ width: 12, height: 12, verticalAlign: '-2px' }} /> {item.content}</div>
    case 'command':
      return <CommandBlock content={item.content} code={meta.code as number | undefined} />
    case 'assistant': {
      const c = modelColor(item.model, providers)
      const usage = meta.usage as { input: number; output: number } | undefined
      const streaming = !!meta.streaming
      return (
        <div className="bubble assistant" style={{ borderLeftColor: c }}>
          <div className="bubble-head">
            <span className="badge" style={{ background: c }}>
              {modelLabel(item.model)}
            </span>
            {item.role && <span className="role-tag">{ROLE_LABEL[item.role]}</span>}
            {!!meta.ledgerRefresh && <span className="tag">Ledger 정리</span>}
            {!!meta.panel && <span className="tag">패널 답변</span>}
            {!!meta.handoffPacket && <span className="tag">인계받아 이어서</span>}
            {typeof meta.verdict === 'string' && <span className={`verdict ${meta.verdict}`}>{meta.verdict}</span>}
            {!!meta.ledgerUpdated && <span className="tag">Ledger 갱신</span>}
            {usage && (
              <span className="usage" title="입력 · 출력 토큰">
                in {fmtTokens(usage.input)} · out {fmtTokens(usage.output)}
              </span>
            )}
          </div>
          {Array.isArray(meta.activity) && meta.activity.length > 0 && <Trace log={meta.activity as (ActivityEntry | string)[]} live={streaming} />}
          {item.content ? (
            <Markdown text={item.content} />
          ) : streaming ? (
            <span className="typing">●●●</span>
          ) : meta.ledgerUpdated ? (
            <span className="muted small">(본문 없이 Task Ledger만 갱신함 — 오른쪽 Ledger 패널 참고)</span>
          ) : null}
          {!!meta.error && <div className="error-text">{(meta.error as { kind: string }).kind} 오류</div>}
        </div>
      )
    }
  }
}

/**
 * 역할의 모델 체인: 칩을 눌러 그 모델로 넘기기(지나간 모델로 되돌아가기도), 빼기, +로 모델 추가.
 * 넘길 때는 지금 모델이 Ledger를 정리하고 고른 모델이 인계 정보와 함께 이어받는다.
 */
function ChainStrip({ task, role, providers, running }: { task: TaskWithRun; role: RoleName; providers: ProviderStatus[]; running: boolean }) {
  const chain = task.config.roles[role]?.chain ?? []
  const idx = task.active[role] ?? 0
  const [open, setOpen] = useState<number | 'add' | null>(null)
  const [pick, setPick] = useState('')
  const [err, setErr] = useState('')
  const box = useRef<HTMLDivElement>(null)
  // 바깥을 누르면 닫기
  useEffect(() => {
    if (open === null) return
    const h = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(null)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open])
  const act = async (f: () => Promise<unknown>) => {
    setErr('')
    try {
      await f()
      setOpen(null)
      setPick('')
    } catch (e) {
      setErr(errMsg(e))
    }
  }
  return (
    <div className="chain-strip" ref={box}>
      <span className="role-tag">{ROLE_LABEL[role]}</span>
      {chain.map((ref, i) => {
        const c = modelColor(ref, providers)
        const state = i === idx ? 'active' : i < idx ? 'spent' : 'standby'
        return (
          <span key={i} className="chip-wrap">
            <button
              className={`chip ${state} ${open === i ? 'open' : ''}`}
              style={i === idx ? { background: c } : { borderColor: c }}
              title={i === idx ? '지금 답하는 모델 · 눌러서 고치기' : '눌러서 이 모델로 넘기기'}
              onClick={() => setOpen(open === i ? null : i)}
            >
              {i > idx && <span className="tag">폴백{chain.length - idx > 2 ? ` ${i - idx}` : ''}</span>}
              {modelLabel(ref)}
            </button>
            {open === i && (
              <div className="chip-menu">
                <div className="chip-menu-title">{modelLabel(ref)}</div>
                {i !== idx ? (
                  <button className="menu-item" onClick={() => act(() => tasks.handoff(task.id, role, i))}>
                    ⇄ 이 모델로 넘기기
                    <span className="muted small">{running ? '지금 답을 멈추고 ' : ''}지금 모델이 Ledger를 정리한 뒤 이어받음{i < idx ? ' (이미 넘겨준 모델로 되돌아감)' : ''}</span>
                  </button>
                ) : (
                  <div className="muted small" style={{ padding: '4px 8px' }}>
                    지금 답하는 모델입니다. 다른 칩을 눌러 넘기거나 + 로 모델을 추가하세요.
                  </div>
                )}
                {chain.length > 1 && (
                  <button className="menu-item" disabled={i === idx && running} onClick={() => act(() => tasks.setChain(task.id, role, chain.filter((_, j) => j !== i)))}>
                    ✕ 체인에서 빼기
                  </button>
                )}
                {err && <div className="errors small">{err}</div>}
              </div>
            )}
          </span>
        )
      })}
      <span className="chip-wrap">
        <button className={`chip add ${open === 'add' ? 'open' : ''}`} title="모델 추가" onClick={() => setOpen(open === 'add' ? null : 'add')}>
          +
        </button>
        {open === 'add' && (
          <div className="chip-menu wide">
            <div className="chip-menu-title">모델 추가</div>
            <ModelSelect providers={providers} value={pick} onChange={setPick} />
            <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
              <button className="btn small ghost" onClick={() => setOpen(null)}>
                취소
              </button>
              <button className="btn small" disabled={!pick} onClick={() => act(() => tasks.setChain(task.id, role, [...chain, pick]))}>
                폴백으로 추가
              </button>
              <button
                className="btn small primary"
                disabled={!pick}
                onClick={() =>
                  act(async () => {
                    const t = await tasks.setChain(task.id, role, [...chain, pick])
                    const n = t.config.roles[role]!.chain.length - 1
                    if ((t.active[role] ?? 0) !== n) await tasks.handoff(task.id, role, n)
                  })
                }
              >
                추가하고 넘기기
              </button>
            </div>
            {err && <div className="errors small">{err}</div>}
          </div>
        )}
      </span>
    </div>
  )
}

/** 도구 상태 문구 → 이름·인자 ("도구 사용: Bash npm test" → Bash / npm test) */
function toolParts(t: string): { name: string; arg: string } {
  const m = /^(?:도구 사용|명령|단계)\s*:\s*(.*)$/.exec(t)
  if (!m) return { name: '', arg: t }
  const body = m[1].trim()
  if (t.startsWith('명령')) return { name: 'Bash', arg: body }
  const sp = body.indexOf(' ')
  return sp < 0 ? { name: body, arg: '' } : { name: body.slice(0, sp), arg: body.slice(sp + 1) }
}

/** 작업 과정: 혼잣말(흐린 글)과 도구 사용(점 + 이름·인자)을 시간 순서대로 본문 위에 보여 준다 (Claude Code·Codex 방식) */
function Trace({ log, live }: { log: (ActivityEntry | string)[]; live: boolean }) {
  const [all, setAll] = useState(false)
  const entries = log.map((e) => (typeof e === 'string' ? { k: 'tool' as const, t: e } : e))
  // 길면 앞부분은 접어 둔다 (받는 중에는 최근 것 위주)
  const KEEP = 6
  const hidden = all || entries.length <= KEEP + 2 ? 0 : entries.length - KEEP
  return (
    <div className="trace">
      {hidden > 0 && (
        <button className="trace-more" onClick={() => setAll(true)}>
          ⋯ 앞선 과정 {hidden}개 더 보기
        </button>
      )}
      {entries.slice(hidden).map((e, i, arr) => {
        const now = live && i === arr.length - 1
        if (e.k === 'say')
          return (
            <div key={i + hidden} className="trace-row say">
              <span className="trace-dot" />
              <div className="trace-say">
                <InlineMarkdown text={e.t} />
              </div>
            </div>
          )
        const { name, arg } = toolParts(e.t)
        const fail = /거부|실패/.test(e.t)
        return (
          <div key={i + hidden} className={`trace-row tool ${now ? 'now' : ''} ${fail ? 'fail' : ''}`}>
            {now ? <Loader2 className="trace-dot ico spin" /> : <span className="trace-dot" />}
            <span className="trace-tool">
              {name && <b>{name}</b>}
              {arg && <span className="trace-arg">{arg}</span>}
            </span>
          </div>
        )
      })}
      {all && entries.length > KEEP + 2 && (
        <button className="trace-more" onClick={() => setAll(false)}>
          접기
        </button>
      )}
    </div>
  )
}

/** 검증 명령 실행 결과: 한 줄 요약 + 펼치면 전체 출력 (실패하면 처음부터 펼침) */
function CommandBlock({ content, code }: { content: string; code?: number }) {
  const [cmdLine, ...rest] = content.split('\n')
  const running = code === undefined
  const body = stripAnsi(rest.join('\n').replace(/^\((exit -?\d+|실행 중…)\)\n?/, '')).replace(/^\n+|\s+$/g, '')
  const summary = running ? '실행 중…' : commandSummary(body)
  const [open, setOpen] = useState(code !== undefined && code !== 0)
  const Icon = running ? Loader2 : code === 0 ? CheckCircle2 : XCircle
  return (
    <div className={`command ${running ? 'running' : code === 0 ? 'ok' : 'fail'}`}>
      <button className="command-head" onClick={() => body && setOpen(!open)} disabled={!body}>
        <Icon className={`ico ${running ? 'spin' : ''}`} />
        <span className="command-state">{running ? '실행 중' : code === 0 ? '통과' : `실패 · exit ${code}`}</span>
        <Terminal className="ico faint" />
        <code className="command-line">{cmdLine.replace(/^\$\s*/, '')}</code>
        {summary && <span className="command-sum">{summary}</span>}
        {body && <span className="command-toggle">{open ? '접기' : '출력 보기'}</span>}
      </button>
      {open && body && <pre className="command-out">{body}</pre>}
    </div>
  )
}

/** 출력에서 결과를 가장 잘 말해 주는 한 줄 (테스트 수·빌드 결과 등) */
function commandSummary(out: string): string {
  const lines = out.split('\n').map((l) => l.trim()).filter(Boolean)
  const pick =
    [...lines].reverse().find((l) => /^(Tests?|Test Files)\b.*\d/.test(l) && /tests?\b/i.test(l.split(/\s+/)[0] ?? '')) ??
    [...lines].reverse().find((l) => /\b(\d+\s+(passed|failed|passing|failing)|BUILD (SUCCESSFUL|FAILED)|errors? found)/i.test(l)) ??
    lines.find((l) => /^npm (ERR!|error) \S/.test(l)) ??
    lines[lines.length - 1] ??
    ''
  return pick.replace(/\s{2,}/g, ' ').slice(0, 140)
}

/** 사람이 남기는 작업 메모: 저장하면 다음 실행 때 작업자에게 한 번 전달 */
function MemoBox({ task }: { task: TaskWithRun }) {
  const [text, setText] = useState(task.memo?.text ?? '')
  const [open, setOpen] = useState(!!task.memo)
  useEffect(() => {
    setText(task.memo?.text ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id])
  const dirty = text !== (task.memo?.text ?? '')
  const pending = task.memo && (!task.memo.deliveredAt || task.memo.updatedAt > task.memo.deliveredAt)
  if (!open)
    return (
      <button className="link-btn small" style={{ marginBottom: 8 }} onClick={() => setOpen(true)}>
        + 작업 메모 (다음 실행 때 작업자에게 전달)
      </button>
    )
  return (
    <div className="memo-box">
      <div className="row small" style={{ justifyContent: 'space-between' }}>
        <span className="eyebrow">작업 메모</span>
        <span className="muted">{dirty ? '저장 안 됨' : pending ? '다음 실행 때 전달' : task.memo ? '전달됨' : ''}</span>
      </div>
      <textarea rows={3} value={text} placeholder="예: 공개 API 이름은 바꾸지 말 것, 테스트는 pnpm test" onChange={(e) => setText(e.target.value)} />
      {dirty && (
        <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
          <button className="btn small ghost" onClick={() => setText(task.memo?.text ?? '')}>
            되돌리기
          </button>
          <button className="btn small primary" onClick={() => void tasks.setMemo(task.id, text)}>
            저장
          </button>
        </div>
      )}
    </div>
  )
}
