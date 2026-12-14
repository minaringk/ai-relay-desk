import { AlarmClock, Pencil, Play, Plus, Square, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { FlowType } from '@core/types'
import { describeSchedule, type Schedule } from '@core/schedule'
import { api, automations, errMsg, projects, type Automation, type AutomationInput, type AutomationRun, type ProjectRow, type ProviderStatus } from '../api'
import { ChainEditor } from '../components/ChainEditor'

const RUN_STATUS: Record<AutomationRun['status'], string> = { running: '실행 중', done: '완료', error: '실패', stopped: '중지됨', skipped: '건너뜀' }
const TRIGGER: Record<AutomationRun['trigger'], string> = { schedule: '예약', manual: '직접', missed: '놓친 실행' }
const DAYS = ['일', '월', '화', '수', '목', '금', '토']
const fmt = (ms?: number) => (ms ? new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '-')

/** 예약 실행: 정해진 시간마다 작업 템플릿으로 새 작업을 만들어 실행 */
export function AutomationsView({ providers, defaultChain, draftFrom, openTask }: { providers: ProviderStatus[]; defaultChain: string[]; draftFrom?: AutomationInput; openTask: (id: string) => void }) {
  const [data, setData] = useState<{ automations: Automation[]; runs: AutomationRun[] }>({ automations: [], runs: [] })
  const [editing, setEditing] = useState<AutomationInput | null>(draftFrom ?? null)
  const [err, setErr] = useState('')

  useEffect(() => {
    void automations.get().then(setData)
    return api.on<typeof data>('automations:event', setData)
  }, [])

  const act = async (f: () => Promise<unknown>) => {
    setErr('')
    try {
      await f()
    } catch (e) {
      setErr(errMsg(e))
    }
  }
  const blank = (): AutomationInput => ({ name: '', enabled: true, schedule: { kind: 'daily', time: '09:00' }, template: { goal: '', isolate: true, config: { flow: 'relay', roles: { worker: { chain: defaultChain } } } } })

  return (
    <div className="pad scroll">
      <header className="page-head" style={{ padding: '0 0 12px', marginBottom: 12 }}>
        <h1>자동 실행</h1>
        {!editing && (
          <button className="btn small primary" onClick={() => setEditing(blank())}>
            <Plus className="ico" /> 새 예약
          </button>
        )}
      </header>
      <p className="muted small">정해진 시간마다 같은 설정으로 새 작업을 만들어 실행합니다. 앱이 켜져 있을 때만 실행되고, 꺼져 있던 동안 놓친 실행은 켤 때 한 번 실행합니다. 끝나면 알림을 보냅니다. 작업 화면의 "예약으로 만들기"로 지금 작업을 그대로 예약할 수도 있습니다.</p>
      {err && <div className="errors small">{err}</div>}
      {editing && <Editor providers={providers} initial={editing} onCancel={() => setEditing(null)} onSave={(a) => act(async () => (await automations.save(a), setEditing(null)))} />}
      {!editing && data.automations.length === 0 && <div className="muted">아직 예약이 없습니다.</div>}
      <div className="auto-list">
        {data.automations.map((a) => {
          const runs = data.runs.filter((r) => r.automationId === a.id).slice(0, 5)
          return (
            <div key={a.id} className={`auto ${a.enabled ? '' : 'off'}`}>
              <div className="row" style={{ gap: 8 }}>
                <AlarmClock className="ico" />
                <strong>{a.name}</strong>
                <span className="mono small">{describeSchedule(a.schedule)}</span>
                <span className="muted small">{a.enabled ? `다음 ${fmt(a.nextRun)}` : '꺼짐'}</span>
                <div style={{ flex: 1 }} />
                <label className="row small" title="켜기/끄기">
                  <input type="checkbox" checked={a.enabled} onChange={(e) => act(() => automations.setEnabled(a.id, e.target.checked))} /> 켜짐
                </label>
                <button className="btn small" onClick={() => act(() => automations.runNow(a.id))}>
                  <Play className="ico" /> 지금 실행
                </button>
                <button className="icon-btn" title="편집" onClick={() => setEditing({ id: a.id, name: a.name, enabled: a.enabled, schedule: a.schedule, template: a.template })}>
                  <Pencil className="ico" />
                </button>
                <button className="icon-btn" title="삭제 (이미 만든 작업은 남김)" onClick={() => act(() => automations.remove(a.id))}>
                  <Trash2 className="ico" />
                </button>
              </div>
              <div className="muted small goal">{a.template.goal}</div>
              <div className="muted small">
                {a.template.config.flow} · {a.template.config.roles.worker?.chain.join(' → ') ?? '-'}
                {a.template.workdir ? ` · ${a.template.workdir.split('/').slice(-2).join('/')}${a.template.isolate ? ' (워크트리)' : ''}` : ''}
              </div>
              {runs.length > 0 && (
                <div className="auto-runs">
                  {runs.map((r) => (
                    <div key={r.id} className={`run ${r.status}`}>
                      <span className={`pill ${r.status === 'done' ? 'merged' : r.status === 'running' ? 'running' : r.status === 'skipped' ? '' : 'bad'}`}>{RUN_STATUS[r.status]}</span>
                      <span className="small">{fmt(r.startedAt)}</span>
                      <span className="muted small">{TRIGGER[r.trigger]}</span>
                      <span className="muted small note">{r.note}</span>
                      <div style={{ flex: 1 }} />
                      {r.status === 'running' && (
                        <button className="icon-btn" title="취소" onClick={() => act(() => automations.cancel(r.id))}>
                          <Square className="ico" />
                        </button>
                      )}
                      {r.taskId && (
                        <button className="btn small ghost" onClick={() => openTask(r.taskId!)}>
                          작업 열기
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Editor({ providers, initial, onSave, onCancel }: { providers: ProviderStatus[]; initial: AutomationInput; onSave: (a: AutomationInput) => void; onCancel: () => void }) {
  const [a, setA] = useState<AutomationInput>(initial)
  const [projList, setProjList] = useState<ProjectRow[]>([])
  useEffect(() => {
    void projects.list().then((l) => setProjList(l.filter((p) => !p.hidden && !p.missing))).catch(() => undefined)
  }, [])
  const s = a.schedule
  const setS = (x: Schedule) => setA({ ...a, schedule: x })
  const t = a.template
  const setT = (p: Partial<AutomationInput['template']>) => setA({ ...a, template: { ...t, ...p } })
  const flow = t.config.flow
  const chainOf = (r: 'worker' | 'reviewer') => t.config.roles[r]?.chain ?? []
  const setChain = (r: 'worker' | 'reviewer', chain: string[]) => setT({ config: { ...t.config, roles: { ...t.config.roles, [r]: { chain } } } })

  return (
    <div className="auto-edit">
      <div className="row" style={{ gap: 8 }}>
        <input value={a.name} placeholder="이름 (예: 매일 아침 의존성 점검)" onChange={(e) => setA({ ...a, name: e.target.value })} style={{ flex: 1 }} />
        <button className="icon-btn" title="닫기" onClick={onCancel}>
          <X className="ico" />
        </button>
      </div>
      <div className="row small" style={{ gap: 8, flexWrap: 'wrap' }}>
        <span className="label">일정</span>
        <select value={s.kind} onChange={(e) => setS(e.target.value === 'interval' ? { kind: 'interval', everyMinutes: 60 } : e.target.value === 'weekly' ? { kind: 'weekly', time: 'time' in s ? s.time : '09:00', days: [1, 2, 3, 4, 5] } : { kind: 'daily', time: 'time' in s ? s.time : '09:00' })}>
          <option value="daily">매일</option>
          <option value="weekly">요일마다</option>
          <option value="interval">간격마다</option>
        </select>
        {s.kind === 'weekly' &&
          DAYS.map((d, i) => (
            <button key={d} className={`chip-toggle ${s.days.includes(i) ? 'on' : ''}`} onClick={() => setS({ ...s, days: s.days.includes(i) ? s.days.filter((x) => x !== i) : [...s.days, i] })}>
              {d}
            </button>
          ))}
        {s.kind !== 'interval' ? (
          <input type="time" value={s.time} onChange={(e) => setS({ ...s, time: e.target.value })} />
        ) : (
          <label className="row small">
            <input type="number" min={5} value={s.everyMinutes} onChange={(e) => setS({ kind: 'interval', everyMinutes: Number(e.target.value) })} style={{ width: 80 }} /> 분마다
          </label>
        )}
      </div>
      <textarea rows={3} value={t.goal} placeholder="매번 실행할 작업 목표 (예: npm outdated를 확인하고 안전한 패치 버전만 올린 뒤 테스트)" onChange={(e) => setT({ goal: e.target.value })} />
      <div className="row small" style={{ gap: 6, flexWrap: 'wrap' }}>
        <span className="label">작업 폴더</span>
        <input className="mono" value={t.workdir ?? ''} placeholder="(선택)" onChange={(e) => setT({ workdir: e.target.value || undefined })} style={{ flex: 1, minWidth: 200 }} />
        {projList.length > 0 && (
          <select value="" onChange={(e) => e.target.value && setT({ workdir: e.target.value })}>
            <option value="">프로젝트…</option>
            {projList.map((p) => (
              <option key={p.path} value={p.path}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <button className="btn small ghost" onClick={async () => setT({ workdir: (await api.pickFolder()) ?? t.workdir })}>
          폴더…
        </button>
        <label className="row small">
          <input type="checkbox" checked={!!t.isolate} onChange={(e) => setT({ isolate: e.target.checked })} /> 매번 새 워크트리 (git 저장소일 때)
        </label>
      </div>
      <div className="row small" style={{ gap: 6 }}>
        <span className="label">흐름</span>
        <select value={flow} onChange={(e) => setT({ config: { ...t.config, flow: e.target.value as FlowType, verifyCommand: e.target.value === 'tester' ? t.config.verifyCommand || 'npm test' : undefined, maxRounds: 3 } })}>
          <option value="relay">Relay</option>
          <option value="crosscheck">Cross-check</option>
          <option value="tester">Tester loop</option>
        </select>
        {flow === 'tester' && <input className="mono" value={t.config.verifyCommand ?? ''} placeholder="검증 명령" onChange={(e) => setT({ config: { ...t.config, verifyCommand: e.target.value } })} />}
      </div>
      <div className="role-block">
        <strong>Worker</strong>
        <ChainEditor providers={providers} chain={chainOf('worker')} onChange={(c) => setChain('worker', c)} />
      </div>
      {flow === 'crosscheck' && (
        <div className="role-block">
          <strong>Reviewer</strong>
          <ChainEditor providers={providers} chain={chainOf('reviewer')} onChange={(c) => setChain('reviewer', c)} />
        </div>
      )}
      <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
        <label className="row small">
          <input type="checkbox" checked={a.enabled} onChange={(e) => setA({ ...a, enabled: e.target.checked })} /> 켜기
        </label>
        <button className="btn small" onClick={onCancel}>
          취소
        </button>
        <button className="btn small primary" onClick={() => onSave({ ...a, template: { ...t, config: { ...t.config, roles: Object.fromEntries(Object.entries(t.config.roles).filter(([, v]) => v?.chain.filter(Boolean).length)) } } })}>
          저장
        </button>
      </div>
      <div className="muted small">{describeSchedule(s)}</div>
    </div>
  )
}
