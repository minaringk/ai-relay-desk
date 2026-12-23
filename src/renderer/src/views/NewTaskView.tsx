import { AlertTriangle, ArrowRightLeft, Lightbulb, FlaskConical, GitBranch, Network, Plus, ShieldCheck, Users, X } from 'lucide-react'

function FlowIcon({ id }: { id: string }) {
  const I = id === 'relay' ? ArrowRightLeft : id === 'crosscheck' ? ShieldCheck : id === 'tester' ? FlaskConical : id === 'orchestrate' ? Network : Users
  return <I className="ico fi" />
}
import { useEffect, useMemo, useState } from 'react'
import type { FlowType, RoleName, TaskConfig } from '@core/types'
import { DEFAULT_ROLE_PROMPTS } from '@core/prompts'
import { FLOW_GUIDE, recommendFlow } from '@core/recommend'
import { api, orch, projects, tasks, type ProjectRow, type ProviderStatus } from '../api'
import { ChainEditor } from '../components/ChainEditor'
import { ModelSelect } from '../components/ModelSelect'

type UiFlow = FlowType | 'orchestrate'

const FLOWS: { id: UiFlow; name: string; desc: string }[] = [
  { id: 'relay', name: 'Relay', desc: '한 번에 한 모델이 답함. 쿼터/레이트/컨텍스트 초과로 막히면 다음 모델이 이어받음' },
  { id: 'crosscheck', name: 'Cross-check', desc: 'Worker 작성 → Reviewer(아무 모델, 같은 모델도 가능) 리뷰 → 수정, PASS까지 최대 K회' },
  { id: 'tester', name: 'Tester loop', desc: '작업 폴더에서 검증 명령 실행, 실패 로그로 반복 수정' },
  { id: 'panel', name: 'Panel', desc: '같은 질문에 여러 모델이 각자 답함 → Judge가 비교·통합' },
  { id: 'orchestrate', name: 'Orchestrate', desc: '큰 목표를 하위 작업으로 나눠 워크트리별로 병렬 실행 → 통합 브랜치로 합침. 계획 승인·충돌은 사람이 결정 (git 저장소 필요)' }
]

const ROLE_LABEL: Record<RoleName, string> = { worker: 'Worker', reviewer: 'Reviewer', tester: 'Tester (선택)', judge: 'Judge' }

export function NewTaskView({ providers, defaultChain, onCreated, initialWorkdir }: { providers: ProviderStatus[]; defaultChain: string[]; onCreated: (id: string) => void; initialWorkdir?: string }) {
  const [goal, setGoal] = useState('')
  const [title, setTitle] = useState('')
  const [flow, setFlow] = useState<UiFlow>('relay')
  const [maxParallel, setMaxParallel] = useState(3)
  const [orchVerify, setOrchVerify] = useState('')
  const [subFlow, setSubFlow] = useState<'relay' | 'crosscheck' | 'tester'>('relay')
  const [finalReview, setFinalReview] = useState(true)
  const [chains, setChains] = useState<Record<RoleName, string[]>>({ worker: defaultChain, reviewer: [], tester: [], judge: [] })
  const [prompts, setPrompts] = useState<Partial<Record<RoleName, string>>>({})
  const [showPrompts, setShowPrompts] = useState(false)
  const [panelModels, setPanelModels] = useState<string[]>(['', ''])
  const [maxRounds, setMaxRounds] = useState(3)
  const [workdir, setWorkdir] = useState(initialWorkdir ?? '')
  const [projList, setProjList] = useState<ProjectRow[]>([])
  useEffect(() => {
    void projects.list().then((l) => setProjList(l.filter((p) => !p.hidden && !p.missing))).catch(() => undefined)
  }, [])
  const [verifyCommand, setVerifyCommand] = useState('npm test')
  const [startNow, setStartNow] = useState(true)
  const [validation, setValidation] = useState<{ errors: string[]; warnings: string[] }>({ errors: [], warnings: [] })
  // 작업 폴더가 git 저장소면 작업 전용 워크트리를 만들지 (기본: 만든다)
  const [isolate, setIsolate] = useState(true)
  // 폴더 구성: 하나 / 하네스+에이전트(하네스는 읽기 전용, 검증은 하네스에서) / 여러 폴더(같이 고침)
  const [folderMode, setFolderMode] = useState<'single' | 'harness' | 'multi'>('single')
  const [harnessDir, setHarnessDir] = useState('')
  const [extraDirs, setExtraDirs] = useState<string[]>([''])
  const [repo, setRepo] = useState<Awaited<ReturnType<typeof tasks.repoInfo>>>()
  const [busy, setBusy] = useState(false)
  // 같은 폴더를 쓰는 실행 중 작업 (워크트리 없이 동시에 돌리면 서로 덮어쓸 수 있음)
  const [sameFolderRunning, setSameFolderRunning] = useState<string[]>([])
  useEffect(() => {
    const dir = workdir.trim()
    if (!dir) {
      setRepo(undefined)
      setSameFolderRunning([])
      return
    }
    const t = setTimeout(async () => {
      setRepo(await tasks.repoInfo(dir).catch(() => undefined))
      const list = await tasks.list().catch(() => [])
      setSameFolderRunning(list.filter((x) => x.running && !x.worktree && x.workdir && (x.workdir === dir || x.workdir.startsWith(dir + '/') || dir.startsWith(x.workdir + '/'))).map((x) => x.title))
    }, 300)
    return () => clearTimeout(t)
  }, [workdir])
  const [err, setErr] = useState('')
  const [showGuide, setShowGuide] = useState(false)
  // 사용자가 흐름을 직접 고르면 그때 추천하던 흐름은 다시 권하지 않음 (목표가 바뀌어 다른 흐름을 추천하면 다시 보임)
  const [declinedRec, setDeclinedRec] = useState<UiFlow>()
  const rec = useMemo(() => recommendFlow(goal, { isRepo: !!repo, hasWorkdir: !!workdir.trim() }), [goal, repo, workdir])
  const switchFlow = (next: UiFlow) => {
    if (next === 'panel') {
      // 지금 Worker 체인의 모델들을 그대로 패널로
      const models = chains.worker.filter(Boolean)
      if (models.length >= 2 && panelModels.every((m) => !m)) setPanelModels(models)
      if (!chains.judge.length && models[0]) setChains((c) => ({ ...c, judge: [models[0]] }))
    } else if (next === 'orchestrate' && !chains.judge.length && chains.worker[0]) {
      setChains((c) => ({ ...c, judge: [c.worker[0]] }))
    }
    setFlow(next)
  }
  const pickFlow = (next: UiFlow) => {
    if (rec && rec.flow !== next) setDeclinedRec(rec.flow)
    switchFlow(next)
  }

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
      case 'orchestrate':
        return ['judge', 'worker', 'reviewer']
    }
  }, [flow])
  const roleLabel = (r: RoleName) => (flow === 'orchestrate' ? (r === 'judge' ? '계획 모델 (Planner)' : r === 'reviewer' ? '리뷰 모델 (Cross-check 하위 작업·최종 교차 검증, 선택)' : '하위 작업 모델 (폴백 포함)') : ROLE_LABEL[r])

  const config: TaskConfig = useMemo(() => {
    const r: TaskConfig['roles'] = {}
    for (const role of roles) {
      const chain = chains[role].filter(Boolean)
      if (chain.length) r[role] = { chain, systemPrompt: prompts[role]?.trim() || undefined }
    }
    return {
      flow: flow === 'orchestrate' ? 'relay' : flow,
      roles: r,
      maxRounds,
      verifyCommand: flow === 'tester' ? verifyCommand : undefined,
      panelModels: flow === 'panel' ? panelModels.filter(Boolean) : undefined
    }
  }, [flow, roles, chains, prompts, maxRounds, verifyCommand, panelModels])

  useEffect(() => {
    if (flow === 'orchestrate') {
      const errors: string[] = []
      if (!chains.judge.filter(Boolean).length) errors.push('계획 모델을 고르세요.')
      if (!chains.worker.filter(Boolean).length) errors.push('하위 작업 모델을 고르세요.')
      if (!workdir.trim()) errors.push('오케스트레이션에는 git 저장소 작업 폴더가 필요합니다.')
      else if (!repo) errors.push('작업 폴더가 git 저장소가 아닙니다.')
      const hasReviewer = chains.reviewer.filter(Boolean).length > 0
      if (subFlow === 'crosscheck' && !hasReviewer) errors.push('Cross-check 하위 작업에는 리뷰 모델이 필요합니다.')
      if (subFlow === 'tester' && !orchVerify.trim()) errors.push('Tester 하위 작업에는 검증 명령이 필요합니다.')
      setValidation({ errors, warnings: finalReview && !hasReviewer ? ['리뷰 모델이 없어서 최종 교차 검증은 하지 않습니다.'] : [] })
      return
    }
    void tasks.validate(config, workdir || undefined).then(setValidation)
  }, [config, workdir, flow, chains, repo, subFlow, orchVerify, finalReview])

  const create = async () => {
    setErr('')
    setBusy(true)
    try {
      if (flow === 'orchestrate') {
        const reviewerChain = chains.reviewer.filter(Boolean)
        const t = await orch.create({ title, goal, workdir, plannerChain: chains.judge.filter(Boolean), workerChain: chains.worker.filter(Boolean), maxParallel, verifyCommand: orchVerify, subtaskFlow: subFlow, reviewerChain, finalReview: finalReview && reviewerChain.length > 0 })
        onCreated(t.id)
        return
      }
      const folders =
        folderMode === 'harness' && harnessDir.trim()
          ? [{ role: 'harness' as const, path: harnessDir.trim() }]
          : folderMode === 'multi'
            ? extraDirs.map((d) => d.trim()).filter(Boolean).map((path) => ({ role: 'repo' as const, path }))
            : []
      const t = await tasks.create({ title, goal, workdir: workdir || undefined, config, isolate: !!repo && isolate, folders })
      if (startNow) await tasks.send(t.id, goal)
      onCreated(t.id)
    } catch (e) {
      setErr(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    } finally {
      setBusy(false)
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
              <button key={f.id} className={`flow-card ${flow === f.id ? 'sel' : ''}`} onClick={() => pickFlow(f.id)}>
                <span className="row" style={{ gap: 7 }}>
                  <FlowIcon id={f.id} />
                  <strong>{f.name}</strong>
                </span>
                <div className="d">{f.desc}</div>
              </button>
            ))}
          </div>
          {rec && rec.flow !== flow && rec.flow !== declinedRec && (
            <div className="hint-box">
              <Lightbulb className="ico" />
              <span>
                추천: <strong>{FLOWS.find((f) => f.id === rec.flow)?.name}</strong> — {rec.reason}
                {rec.note && <span className="muted"> {rec.note}</span>}
              </span>
              <button className="btn small primary" onClick={() => switchFlow(rec.flow)}>
                {FLOWS.find((f) => f.id === rec.flow)?.name}로 바꾸기
              </button>
            </div>
          )}
          {rec && rec.flow === flow && rec.note && (
            <div className="muted small row" style={{ gap: 6 }}>
              <Lightbulb className="ico" style={{ width: 13, height: 13 }} /> {rec.note}
            </div>
          )}
          <button className="link-btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setShowGuide(!showGuide)}>
            {showGuide ? '안내 닫기' : '어떤 흐름을 써야 할지 모르겠다면?'}
          </button>
          {showGuide && (
            <div className="flow-guide">
              {FLOW_GUIDE.map((g) => (
                <button key={g.flow} className={`flow-guide-row ${flow === g.flow ? 'sel' : ''}`} onClick={() => pickFlow(g.flow)}>
                  <FlowIcon id={g.flow} />
                  <strong>{FLOWS.find((f) => f.id === g.flow)?.name}</strong>
                  <span>{g.when}</span>
                </button>
              ))}
              <span className="muted small">목표를 적으면 위에 추천이 뜹니다. 고른 흐름은 언제든 바꿀 수 있습니다.</span>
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
              <strong>{roleLabel(role)}</strong>
              <ChainEditor providers={providers} chain={chains[role]} onChange={(c) => setChains({ ...chains, [role]: c })} />
              {showPrompts && (
                <textarea rows={3} placeholder={DEFAULT_ROLE_PROMPTS[role]} value={prompts[role] ?? ''} onChange={(e) => setPrompts({ ...prompts, [role]: e.target.value })} />
              )}
            </div>
          ))}
          <label className="row small">
            <input type="checkbox" checked={showPrompts} onChange={(e) => setShowPrompts(e.target.checked)} /> 역할별 시스템 프롬프트 직접 지정
          </label>
          {flow === 'orchestrate' && (
            <div className="row small" style={{ gap: 10, flexWrap: 'wrap' }}>
              <label className="row small">
                동시에 실행할 하위 작업
                <input type="number" min={1} max={6} value={maxParallel} onChange={(e) => setMaxParallel(Number(e.target.value))} style={{ width: 60 }} />
              </label>
              <label className="row small">
                하위 작업 흐름
                <select value={subFlow} onChange={(e) => setSubFlow(e.target.value as typeof subFlow)}>
                  <option value="relay">Relay (막히면 다음 모델)</option>
                  <option value="crosscheck">Cross-check (리뷰 모델이 PASS까지)</option>
                  <option value="tester">Tester (검증 명령 통과까지)</option>
                </select>
              </label>
              <input className="mono" style={{ flex: 1, minWidth: 220 }} placeholder={subFlow === 'tester' ? '검증 명령 (필수) — 예: npm test' : '(선택) 검증 명령 — Tester 하위 작업에서 사용'} value={orchVerify} onChange={(e) => setOrchVerify(e.target.value)} />
              <label className="row small" title="모든 하위 작업이 합쳐진 뒤 리뷰 모델이 통합본을 검토. FAIL이면 지적 사항을 수정 작업으로 추가할 수 있습니다">
                <input type="checkbox" checked={finalReview} onChange={(e) => setFinalReview(e.target.checked)} /> 끝나면 통합본 최종 교차 검증
              </label>
              <span className="muted small" style={{ flexBasis: '100%' }}>하위 작업마다 흐름은 계획을 승인할 때 따로 바꿀 수 있습니다.</span>
            </div>
          )}
          {(flow === 'crosscheck' || flow === 'tester') && (
            <label className="row small">
              최대 반복 횟수 (K)
              <input type="number" min={1} max={10} value={maxRounds} onChange={(e) => setMaxRounds(Number(e.target.value))} style={{ width: 70 }} />
            </label>
          )}
        </div>

        <div className="step">
          <span className="label"><span className="num">04</span>작업 폴더 {flow === 'tester' ? '· 검증 명령' : flow === 'orchestrate' ? '(git 저장소 필수)' : '(선택)'}</span>
          <div className="row">
            <input placeholder="작업 폴더 — CLI 에이전트의 cwd, git diff 인계, 검증 명령 실행 위치" value={workdir} onChange={(e) => setWorkdir(e.target.value)} />
            {projList.length > 0 && (
              <select value="" title="최근 프로젝트" onChange={(e) => e.target.value && setWorkdir(e.target.value)} style={{ maxWidth: 200 }}>
                <option value="">프로젝트…</option>
                {projList.map((p) => (
                  <option key={p.path} value={p.path}>
                    {p.name}
                    {p.baseRef ? ` (기준 ${p.baseRef})` : ''}
                  </option>
                ))}
              </select>
            )}
            <button className="btn" onClick={async () => setWorkdir((await api.pickFolder()) ?? workdir)}>
              폴더 선택…
            </button>
          </div>
          {repo && flow === 'orchestrate' && (
            <div className="muted small">통합 브랜치용 워크트리를 만들고, 하위 작업마다 그 위에서 워크트리를 따로 만듭니다. 원본 폴더는 그대로입니다.</div>
          )}
          {repo && flow !== 'orchestrate' && (
            <label className="row small isolate">
              <input type="checkbox" checked={isolate} onChange={(e) => setIsolate(e.target.checked)} />
              <GitBranch className="ico" />
              <span>
                <strong>작업 전용 git 워크트리에서 실행</strong> (추천) — <span className="mono">{projList.find((p) => p.path === repo.root)?.baseRef || repo.branch || 'HEAD'}</span>의 현재 커밋에서 새 브랜치를 만들어 그 안에서 일합니다. 원본 폴더는 그대로이고, 바뀐 내용은 작업 화면의 <em>변경 사항</em>에서 봅니다.
                {isolate && repo.dirty > 0 && <span className="warn-text"> 원본에 커밋 안 된 변경 {repo.dirty}개는 워크트리로 따라가지 않습니다.</span>}
              </span>
            </label>
          )}
          {flow !== 'orchestrate' && flow !== 'panel' && workdir.trim() && (
            <div className="folder-mode">
              <div className="seg small">
                {(
                  [
                    ['single', '폴더 하나'],
                    ['harness', '하네스 + 에이전트'],
                    ['multi', '여러 폴더']
                  ] as const
                ).map(([k, l]) => (
                  <button key={k} className={folderMode === k ? 'on' : ''} onClick={() => setFolderMode(k)}>
                    {l}
                  </button>
                ))}
              </div>
              {folderMode === 'harness' && (
                <>
                  <div className="row">
                    <input className="mono" placeholder="하네스 폴더 — 평가·테스트 코드 (모델은 읽기만)" value={harnessDir} onChange={(e) => setHarnessDir(e.target.value)} />
                    <button className="btn" onClick={async () => setHarnessDir((await api.pickFolder()) ?? harnessDir)}>
                      폴더 선택…
                    </button>
                  </div>
                  <p className="muted small">
                    위 작업 폴더가 <strong>에이전트 폴더</strong>(모델이 고치는 곳)가 되고, 하네스 폴더는 모델이 읽기만 합니다. 모델 호출 중에 하네스가 바뀌면 자동으로 되돌리고 알려 줍니다(git 저장소일 때, 아니면 알리기만). Tester loop의 검증 명령은 <strong>하네스 폴더에서</strong> 실행되고, 에이전트 폴더 경로는 <span className="mono">$RELAY_AGENT_DIR</span>로 넘어갑니다 (예: <span className="mono">python eval.py --agent "$RELAY_AGENT_DIR"</span>).
                  </p>
                </>
              )}
              {folderMode === 'multi' && (
                <>
                  {extraDirs.map((d, i) => (
                    <div key={i} className="row">
                      <input className="mono" placeholder={`함께 고칠 폴더 ${i + 1} (예: backend 저장소)`} value={d} onChange={(e) => setExtraDirs(extraDirs.map((x, j) => (j === i ? e.target.value : x)))} />
                      <button className="btn" onClick={async () => {
                        const p = await api.pickFolder()
                        if (p) setExtraDirs(extraDirs.map((x, j) => (j === i ? p : x)))
                      }}>
                        폴더 선택…
                      </button>
                      {extraDirs.length > 1 && (
                        <button className="icon-btn" title="빼기" onClick={() => setExtraDirs(extraDirs.filter((_, j) => j !== i))}>
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                  {extraDirs.length < 4 && (
                    <button className="link-btn small" onClick={() => setExtraDirs([...extraDirs, ''])}>
                      + 폴더 추가
                    </button>
                  )}
                  <p className="muted small">
                    모델이 위 작업 폴더와 이 폴더들을 함께 고칩니다(Claude·Copilot·Cursor는 --add-dir, Gemini는 --include-directories, Codex는 쓰기 허용 --add-dir). 워크트리를 켜면 git 저장소마다 작업 전용 워크트리를 따로 만들고, 작업 화면의 변경 사항·파일에서 폴더별로 보고 커밋·합치기 합니다. 검증 명령에는 <span className="mono">$RELAY_DIR_1</span>, <span className="mono">$RELAY_DIR_2</span>…로 경로가 넘어갑니다.
                  </p>
                </>
              )}
            </div>
          )}
          {sameFolderRunning.length > 0 && !(repo && isolate) && (
            <div className="warnings row" style={{ gap: 6 }}>
              <AlertTriangle className="ico" style={{ width: 13, height: 13 }} /> 실행 중인 다른 작업({sameFolderRunning.slice(0, 2).join(', ')})이 같은 폴더를 씁니다. 동시에 파일을 고치면 서로 덮어쓸 수 있습니다{repo ? ' — 워크트리를 켜세요.' : '.'}
            </div>
          )}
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
          <button className="btn primary" disabled={busy || !goal.trim() || validation.errors.length > 0} onClick={create}>
            {busy ? (repo && isolate ? '워크트리 만드는 중…' : '만드는 중…') : '작업 만들기'}
          </button>
          {flow !== 'orchestrate' ? (
            <label className="row small">
              <input type="checkbox" checked={startNow} onChange={(e) => setStartNow(e.target.checked)} /> 목표를 첫 메시지로 바로 시작
            </label>
          ) : (
            <span className="muted small">만들면 계획 모델이 바로 하위 작업 계획을 세웁니다. 실행은 계획을 승인한 뒤에 시작합니다.</span>
          )}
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
