import { AlertTriangle, ArrowRightLeft, FlaskConical, Plus, ShieldCheck, Users, X } from 'lucide-react'

function FlowIcon({ id }: { id: string }) {
  const I = id === 'relay' ? ArrowRightLeft : id === 'crosscheck' ? ShieldCheck : id === 'tester' ? FlaskConical : Users
  return <I className="ico fi" />
}
import { useEffect, useMemo, useState } from 'react'
import type { FlowType, RoleName, TaskConfig } from '@core/types'
import { DEFAULT_ROLE_PROMPTS } from '@core/prompts'
import { api, tasks, type ProviderStatus } from '../api'
import { ChainEditor } from '../components/ChainEditor'
import { ModelSelect } from '../components/ModelSelect'

/** 목표가 "여러 모델의 답을 나란히" 원하는 것처럼 보이는지 (Relay·Cross-check·Tester는 한 번에 한 모델만 답함) */
export function wantsManyAnswers(goal: string): boolean {
  return /각자|각각|저마다|모델별|모델마다|(셋|넷|둘|모두|다들)[이가은]?\s*(다|의|생각|의견)|여러\s*모델|의견을?\s*(모아|비교)|compare (models|answers)|each (model|of you)/i.test(goal)
}

const FLOWS: { id: FlowType; name: string; desc: string }[] = [
  { id: 'relay', name: 'Relay', desc: '한 번에 한 모델이 답함. 쿼터/레이트/컨텍스트 초과로 막히면 다음 모델이 이어받음' },
  { id: 'crosscheck', name: 'Cross-check', desc: 'Worker 작성 → Reviewer(아무 모델, 같은 모델도 가능) 리뷰 → 수정, PASS까지 최대 K회' },
  { id: 'tester', name: 'Tester loop', desc: '작업 폴더에서 검증 명령 실행, 실패 로그로 반복 수정' },
  { id: 'panel', name: 'Panel', desc: '같은 질문에 여러 모델이 각자 답함 → Judge가 비교·통합' }
]

const ROLE_LABEL: Record<RoleName, string> = { worker: 'Worker', reviewer: 'Reviewer', tester: 'Tester (선택)', judge: 'Judge' }

export function NewTaskView({ providers, defaultChain, onCreated }: { providers: ProviderStatus[]; defaultChain: string[]; onCreated: (id: string) => void }) {
  const [goal, setGoal] = useState('')
  const [title, setTitle] = useState('')
  const [flow, setFlow] = useState<FlowType>('relay')
  const [chains, setChains] = useState<Record<RoleName, string[]>>({ worker: defaultChain, reviewer: [], tester: [], judge: [] })
  const [prompts, setPrompts] = useState<Partial<Record<RoleName, string>>>({})
  const [showPrompts, setShowPrompts] = useState(false)
  const [panelModels, setPanelModels] = useState<string[]>(['', ''])
  const [maxRounds, setMaxRounds] = useState(3)
  const [workdir, setWorkdir] = useState('')
  const [verifyCommand, setVerifyCommand] = useState('npm test')
  const [startNow, setStartNow] = useState(true)
  const [validation, setValidation] = useState<{ errors: string[]; warnings: string[] }>({ errors: [], warnings: [] })
  const [err, setErr] = useState('')

  useEffect(() => {
    setChains((c) => (c.worker.length ? c : { ...c, worker: defaultChain }))
  }, [defaultChain])

  const roles: RoleName[] = useMemo(() => {
    switch (flow) {
      case 'relay':
        return ['worker']
      case 'crosscheck':
        return ['worker', 'reviewer']
      case 'tester':
        return ['worker', 'tester']
      case 'panel':
        return ['judge']
    }
  }, [flow])

  const config: TaskConfig = useMemo(() => {
    const r: TaskConfig['roles'] = {}
    for (const role of roles) {
      const chain = chains[role].filter(Boolean)
      if (chain.length) r[role] = { chain, systemPrompt: prompts[role]?.trim() || undefined }
    }
    return {
      flow,
      roles: r,
      maxRounds,
      verifyCommand: flow === 'tester' ? verifyCommand : undefined,
      panelModels: flow === 'panel' ? panelModels.filter(Boolean) : undefined
    }
  }, [flow, roles, chains, prompts, maxRounds, verifyCommand, panelModels])

  useEffect(() => {
    void tasks.validate(config, workdir || undefined).then(setValidation)
  }, [config, workdir])

  const create = async () => {
    setErr('')
    try {
      const t = await tasks.create({ title, goal, workdir: workdir || undefined, config })
      if (startNow) await tasks.send(t.id, goal)
      onCreated(t.id)
    } catch (e) {
      setErr(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    }
  }

  return (
    <div className="pad scroll">
      <header className="page-head" style={{ padding: '0 0 12px', marginBottom: 16 }}>
        <h1>새 작업</h1>
      </header>
      <OnboardingBanner />
      <div className="wizard">
        <div className="step">
          <span className="label"><span className="num">01</span>목표</span>
          <textarea rows={4} placeholder="무엇을 해야 하나요? (예: src/parser.ts의 버그를 고치고 테스트 추가)" value={goal} onChange={(e) => setGoal(e.target.value)} />
          <input placeholder="제목 (비우면 목표 첫 줄)" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>

        <div className="step">
          <span className="label"><span className="num">02</span>흐름</span>
          <div className="flow-cards">
            {FLOWS.map((f) => (
              <button key={f.id} className={`flow-card ${flow === f.id ? 'sel' : ''}`} onClick={() => setFlow(f.id)}>
                <span className="row" style={{ gap: 7 }}>
                  <FlowIcon id={f.id} />
                  <strong>{f.name}</strong>
                </span>
                <div className="d">{f.desc}</div>
              </button>
            ))}
          </div>
          {flow !== 'panel' && wantsManyAnswers(goal) && (
            <div className="hint-box">
              <Users className="ico" />
              <span>
                {FLOWS.find((f) => f.id === flow)?.name}는 한 번에 한 모델만 답합니다. 여러 모델의 답을 각각 받으려면 <strong>Panel</strong>을 쓰세요.
              </span>
              <button
                className="btn small primary"
                onClick={() => {
                  // 지금 Worker 체인의 모델들을 그대로 패널로
                  const models = chains.worker.filter(Boolean)
                  if (models.length >= 2 && panelModels.every((m) => !m)) setPanelModels(models)
                  if (!chains.judge.length && models[0]) setChains((c) => ({ ...c, judge: [models[0]] }))
                  setFlow('panel')
                }}
              >
                Panel로 바꾸기
              </button>
            </div>
          )}
        </div>

        <div className="step">
          <span className="label"><span className="num">03</span>역할별 모델 · 폴백 체인</span>
          {flow === 'panel' && (
            <div className="role-block">
              <strong>Panel 모델 (병렬 질문)</strong>
              {panelModels.map((m, i) => (
                <div className="row" key={i}>
                  <ModelSelect providers={providers} value={m} onChange={(v) => setPanelModels(panelModels.map((x, j) => (j === i ? v : x)))} />
                  <button className="icon-btn" disabled={panelModels.length <= 2} onClick={() => setPanelModels(panelModels.filter((_, j) => j !== i))}>
                    <X className="ico" />
                  </button>
                </div>
              ))}
              <button className="btn ghost small" onClick={() => setPanelModels([...panelModels, ''])} style={{ alignSelf: 'flex-start' }}>
                <Plus className="ico" /> 모델 추가
              </button>
            </div>
          )}
          {roles.map((role) => (
            <div className="role-block" key={role}>
              <strong>{ROLE_LABEL[role]}</strong>
              <ChainEditor providers={providers} chain={chains[role]} onChange={(c) => setChains({ ...chains, [role]: c })} />
              {showPrompts && (
                <textarea rows={3} placeholder={DEFAULT_ROLE_PROMPTS[role]} value={prompts[role] ?? ''} onChange={(e) => setPrompts({ ...prompts, [role]: e.target.value })} />
              )}
            </div>
          ))}
          <label className="row small">
            <input type="checkbox" checked={showPrompts} onChange={(e) => setShowPrompts(e.target.checked)} /> 역할별 시스템 프롬프트 직접 지정
          </label>
          {(flow === 'crosscheck' || flow === 'tester') && (
            <label className="row small">
              최대 반복 횟수 (K)
              <input type="number" min={1} max={10} value={maxRounds} onChange={(e) => setMaxRounds(Number(e.target.value))} style={{ width: 70 }} />
            </label>
          )}
        </div>

        <div className="step">
          <span className="label"><span className="num">04</span>작업 폴더 {flow === 'tester' ? '· 검증 명령' : '(선택)'}</span>
          <div className="row">
            <input placeholder="작업 폴더 — CLI 에이전트의 cwd, git diff 인계, 검증 명령 실행 위치" value={workdir} onChange={(e) => setWorkdir(e.target.value)} />
            <button className="btn" onClick={async () => setWorkdir((await api.pickFolder()) ?? workdir)}>
              폴더 선택…
            </button>
          </div>
          {flow === 'tester' && (
            <input className="mono" placeholder="검증 명령 (예: npm test)" value={verifyCommand} onChange={(e) => setVerifyCommand(e.target.value)} />
          )}
          {flow === 'tester' && <p className="muted small">명령은 작업 폴더 안에서만, 실행 전 매번 승인을 받습니다 (설정에서 자동 허용 가능). 파일을 실제로 고치려면 Worker로 CLI 에이전트(claude/codex/gemini)를 고르세요.</p>}
        </div>

        {validation.errors.length > 0 && (
          <div className="errors">
            {validation.errors.map((e) => (
              <div key={e}>• {e}</div>
            ))}
          </div>
        )}
        {validation.warnings.length > 0 && (
          <div className="warnings">
            {validation.warnings.map((e) => (
              <div key={e} className="row" style={{ gap: 6 }}><AlertTriangle className="ico" style={{ width: 13, height: 13 }} /> {e}</div>
            ))}
          </div>
        )}
        {err && <div className="errors">{err}</div>}
        <div className="row">
          <button className="btn primary" disabled={!goal.trim() || validation.errors.length > 0} onClick={create}>
            작업 만들기
          </button>
          <label className="row small">
            <input type="checkbox" checked={startNow} onChange={(e) => setStartNow(e.target.checked)} /> 목표를 첫 메시지로 바로 시작
          </label>
        </div>
      </div>
    </div>
  )
}

/** 첫 실행 안내: API 키가 없어 로그인된 CLI를 기본 체인으로 설정했음을 알림 */
function OnboardingBanner() {
  const [chain, setChain] = useState<string[] | null>(null)
  useEffect(() => {
    void api.settings.get().then((s) => {
      const c = s.onboarding?.cliChainSuggested
      if (c?.length && !s.onboarding?.dismissed) setChain(c)
    })
  }, [])
  if (!chain) return null
  return (
    <div className="banner warn" style={{ maxWidth: 760, display: 'flex', gap: 10, alignItems: 'center' }}>
      <span style={{ flex: 1 }}>
        저장된 API 키가 없어, 이 Mac에 로그인된 CLI(구독)를 기본 폴백 체인으로 설정했습니다: <b>{chain.join(' → ')}</b>. 설정에서 바꿀 수 있습니다.
      </span>
      <button
        className="btn small"
        onClick={async () => {
          const s = await api.settings.get()
          await api.settings.set({ ...s, onboarding: { ...s.onboarding, dismissed: true } })
          setChain(null)
        }}
      >
        확인
      </button>
    </div>
  )
}
