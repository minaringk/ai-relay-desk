import { useEffect, useState } from 'react'
import type { PriceTable } from '@core/pricing'
import type { ProviderConfig, ProviderType, Settings } from '@core/types'
import { api, type ProviderStatus } from '../api'
import { ChainEditor } from '../components/ChainEditor'
import { EXPLORER_SOURCES, SOURCE_LABEL } from '@core/explorer/types'
import { explorer, type ExplorerStatus } from '../api'

interface Props {
  providers: ProviderStatus[]
  refresh: () => Promise<void>
}

const TYPE_LABEL: Record<ProviderType, string> = {
  anthropic: 'Anthropic API',
  openai: 'OpenAI API',
  gemini: 'Gemini API',
  'openai-compat': 'OpenAI 호환',
  'cli-claude': 'CLI · claude -p',
  'cli-codex': 'CLI · codex exec',
  'cli-gemini': 'CLI · gemini -p',
  'cli-antigravity': 'CLI · agy -p',
  mock: 'Mock'
}

export function SettingsView({ providers, refresh }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [prices, setPrices] = useState('')
  const [priceMsg, setPriceMsg] = useState('')
  const [encOk, setEncOk] = useState(true)
  const [saved, setSaved] = useState('')

  useEffect(() => {
    void api.settings.get().then(setSettings)
    void api.prices.get().then((p) => setPrices(JSON.stringify(p, null, 2)))
    void api.secrets.available().then(setEncOk)
  }, [])

  if (!settings) return <div className="pad">불러오는 중…</div>

  const save = async (next: Settings) => {
    setSettings(await api.settings.set(next))
    await refresh()
    setSaved('저장됨')
    setTimeout(() => setSaved(''), 1500)
  }
  const updateProvider = (id: string, patch: Partial<ProviderConfig>) =>
    save({ ...settings, providers: settings.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)) })

  const addCompat = () => {
    const n = settings.providers.filter((p) => p.type === 'openai-compat').length + 1
    const id = `compat${n}`
    void save({
      ...settings,
      providers: [...settings.providers, { id, type: 'openai-compat', label: `OpenAI 호환 ${n}`, enabled: true, baseUrl: 'http://localhost:8000/v1', models: [] }]
    })
  }
  const removeProvider = (id: string) => save({ ...settings, providers: settings.providers.filter((p) => p.id !== id) })

  const savePrices = async () => {
    try {
      await api.prices.set(JSON.parse(prices) as PriceTable)
      setPriceMsg('가격표 저장됨')
    } catch (e) {
      setPriceMsg('저장 실패: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  return (
    <div className="pad scroll settings">
      <header className="page-head">
        <h1>설정</h1>
        <span className="muted">{saved}</span>
      </header>
      {!encOk && (
        <div className="banner danger">
          이 시스템에서 safeStorage 암호화를 쓸 수 없어 API 키를 저장할 수 없습니다. (평문 저장은 지원하지 않습니다)
        </div>
      )}

      <section>
        <h2>프로바이더</h2>
        <p className="muted small">
          API 키는 macOS Keychain 기반 safeStorage로 암호화되어 저장되며, 화면으로 다시 표시되지 않습니다. CLI 프로바이더는 각 CLI의 로그인(구독)을 그대로 사용합니다.
        </p>
        <div className="provider-grid">
          {settings.providers.map((cfg) => (
            <ProviderCard
              key={cfg.id}
              cfg={cfg}
              status={providers.find((p) => p.id === cfg.id)}
              onPatch={(patch) => updateProvider(cfg.id, patch)}
              onRemove={cfg.type === 'openai-compat' && !['openrouter', 'ollama', 'lmstudio'].includes(cfg.id) ? () => removeProvider(cfg.id) : undefined}
              refresh={refresh}
            />
          ))}
        </div>
        <div className="row">
          <button className="btn" onClick={addCompat}>
            + OpenAI 호환 서버 추가 (vLLM 등)
          </button>
          <button
            className="btn"
            onClick={async () => {
              await api.detectCli()
              await refresh()
              setSaved('CLI 감지 완료')
            }}
          >
            CLI 다시 감지
          </button>
        </div>
      </section>

      <section>
        <h2>기본 폴백 체인</h2>
        <p className="muted small">새 작업의 Worker 체인 기본값. 앞 모델이 쿼터/레이트/컨텍스트 초과로 멈추면 다음 모델이 이어받습니다. 같은 프로바이더의 다른 모델도 넣을 수 있습니다 (예: Opus → Sonnet → GPT).</p>
        <ChainEditor providers={providers} chain={settings.defaultChain} onChange={(defaultChain) => save({ ...settings, defaultChain })} />
      </section>

      <section>
        <h2>예산 상한</h2>
        <div className="form-grid">
          <label>
            작업당 최대 토큰 (0=무제한, 도달 시 작업 중지)
            <input type="number" min={0} value={settings.budget.taskMaxTokens} onChange={(e) => save({ ...settings, budget: { ...settings.budget, taskMaxTokens: Number(e.target.value) } })} />
          </label>
          <label>
            작업당 최대 비용 USD (0=무제한, 도달 시 작업 중지)
            <input type="number" min={0} step={0.1} value={settings.budget.taskMaxUsd} onChange={(e) => save({ ...settings, budget: { ...settings.budget, taskMaxUsd: Number(e.target.value) } })} />
          </label>
          <label>
            작업 내 모델 1개당 최대 토큰 (0=무제한, 도달 시 다음 모델로 인계)
            <input type="number" min={0} value={settings.budget.perModelMaxTokens} onChange={(e) => save({ ...settings, budget: { ...settings.budget, perModelMaxTokens: Number(e.target.value) } })} />
          </label>
        </div>
      </section>

      <section>
        <h2>실행</h2>
        <div className="form-grid">
          <label className="check">
            <input type="checkbox" checked={settings.autoApproveCommands} onChange={(e) => save({ ...settings, autoApproveCommands: e.target.checked })} />
            검증 명령을 묻지 않고 자동 실행 (작업 폴더 안에서만 실행됨)
          </label>
          <label>
            인계 시 넘길 최근 메시지 수
            <input type="number" min={1} max={50} value={settings.handoffRecentMessages} onChange={(e) => save({ ...settings, handoffRecentMessages: Number(e.target.value) })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.skipSameProviderOnQuota} onChange={(e) => save({ ...settings, skipSameProviderOnQuota: e.target.checked })} />
            쿼터 소진(quota)으로 인계할 때 같은 프로바이더의 다음 모델은 건너뛰기 — 구독 한도처럼 계정 단위로 끝나는 쿼터용. 레이트 리밋·컨텍스트 초과일 때는 같은 프로바이더의 다른 모델로도 이어받습니다.
          </label>
          <label>
            레이트 리밋 재시도 횟수 (이후 인계)
            <input type="number" min={0} max={10} value={settings.rateLimitRetries} onChange={(e) => save({ ...settings, rateLimitRetries: Number(e.target.value) })} />
          </label>
        </div>
      </section>

      <ExplorerSettingsSection settings={settings} save={save} />

      <section>
        <h2>가격표 (USD / 1M 토큰)</h2>
        <p className="muted small">키: "providerId:model", "model", 또는 와일드카드("claude-opus*"). 기본값은 추정치이므로 실제 요금에 맞게 수정하세요.</p>
        <textarea className="mono" rows={14} value={prices} onChange={(e) => setPrices(e.target.value)} />
        <div className="row">
          <button className="btn" onClick={savePrices}>
            가격표 저장
          </button>
          <span className="muted small">{priceMsg}</span>
        </div>
      </section>
    </div>
  )
}

function ProviderCard({
  cfg,
  status,
  onPatch,
  onRemove,
  refresh
}: {
  cfg: ProviderConfig
  status?: ProviderStatus
  onPatch: (p: Partial<ProviderConfig>) => void
  onRemove?: () => void
  refresh: () => Promise<void>
}) {
  const [key, setKey] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [modelsText, setModelsText] = useState((cfg.models ?? []).join(', '))
  useEffect(() => setModelsText((cfg.models ?? []).join(', ')), [cfg.models])

  const saveKey = async () => {
    try {
      await api.secrets.set(cfg.id, key)
      setKey('')
      setMsg('키 저장됨 (암호화)')
      await refresh()
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e))
    }
  }
  const delKey = async () => {
    await api.secrets.delete(cfg.id)
    setMsg('키 삭제됨')
    await refresh()
  }
  const test = async () => {
    setBusy(true)
    setMsg(cfg.type.startsWith('cli-') ? '짧은 실제 호출로 확인 중… (구독 사용량 소량)' : '연결 테스트 중…')
    const r = await api.providers.test(cfg.id)
    setBusy(false)
    setMsg(r.ok ? (r.reply !== undefined ? `응답 확인 "${r.reply}" · ${r.seconds}s` : `연결 성공 · 모델 ${r.models?.length ?? 0}개`) : `실패: ${r.error}`)
    await refresh()
  }

  return (
    <div className={`card provider ${status?.available ? '' : 'unavailable'}`}>
      <div className="row between">
        <div>
          <strong>{cfg.label}</strong> <span className="tag">{TYPE_LABEL[cfg.type]}</span>
        </div>
        <label className="switch">
          <input type="checkbox" checked={cfg.enabled} onChange={(e) => onPatch({ enabled: e.target.checked })} />
          사용
        </label>
      </div>
      <div className={`status ${status?.available ? 'ok' : 'bad'}`}>{status?.available ? '● 사용 가능' : `○ ${status?.reason ?? '확인 중'}`}</div>
      {status?.needsKey !== 'none' && (
        <div className="row">
          <input
            type="password"
            autoComplete="off"
            placeholder={status?.hasKey ? '•••••••• (저장됨) — 새 키로 교체' : status?.needsKey === 'optional' ? 'API 키 (선택)' : 'API 키'}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <button className="btn" disabled={!key} onClick={saveKey}>
            저장
          </button>
          {status?.hasKey && (
            <button className="btn ghost" onClick={delKey}>
              삭제
            </button>
          )}
        </div>
      )}
      {cfg.type.startsWith('cli-') && (
        <>
          <div className="muted small mono" style={{ wordBreak: 'break-all' }}>
            {status?.cliPath ? `${status.cliPath}${status.cliVersion ? ` · ${status.cliVersion}` : ''}` : 'PATH에서 찾지 못함 — 설치 후 "CLI 다시 감지"'}
          </div>
          {status?.cliPath && (
            <div className="small" style={{ color: status.cliLoggedIn === true ? 'var(--ok)' : status.cliLoggedIn === false ? 'var(--danger)' : 'var(--muted)' }}>
              {status.cliLoggedIn === true ? '로그인됨' : status.cliLoggedIn === false ? '로그인 안 됨' : '로그인 확인 불가'}
              {status.cliLogin ? ` · ${status.cliLogin}` : ''}
            </div>
          )}
          <label className="small">
            추가 인자 (선택{cfg.type === 'cli-gemini' ? ', 예: --skip-trust' : ''})
            <input className="mono" defaultValue={cfg.cliArgs ?? ''} onBlur={(e) => e.target.value !== (cfg.cliArgs ?? '') && onPatch({ cliArgs: e.target.value.trim() })} />
          </label>
        </>
      )}
      {(cfg.type === 'openai-compat' || cfg.baseUrl) && (
        <label className="small">
          Base URL
          <input defaultValue={cfg.baseUrl} onBlur={(e) => e.target.value !== cfg.baseUrl && onPatch({ baseUrl: e.target.value.trim() })} />
        </label>
      )}
      <label className="small">
        모델 (쉼표 구분 · 연결 테스트 시 자동 갱신)
        <input
          value={modelsText}
          onChange={(e) => setModelsText(e.target.value)}
          onBlur={() => onPatch({ models: modelsText.split(',').map((s) => s.trim()).filter(Boolean) })}
        />
      </label>
      <div className="row">
        <button className="btn" disabled={busy || !status?.available} onClick={test}>
          연결 테스트
        </button>
        {onRemove && (
          <button className="btn ghost" onClick={onRemove}>
            제거
          </button>
        )}
        <span className="muted small">{msg}</span>
      </div>
    </div>
  )
}

function ExplorerSettingsSection({ settings, save }: { settings: Settings; save: (s: Settings) => Promise<void> }) {
  const ex = settings.explorer
  const [st, setSt] = useState<ExplorerStatus | null>(null)
  const [roots, setRoots] = useState(ex.gitRoots.join('\n'))
  const [msg, setMsg] = useState('')
  useEffect(() => void explorer.status().then(setSt), [])
  const set = (patch: Partial<Settings['explorer']>) => save({ ...settings, explorer: { ...ex, ...patch } })
  const PATHS: Record<string, string> = {
    claude: st?.roots.claude ?? '~/.claude/projects',
    codex: st?.roots.codex ?? '~/.codex/sessions',
    gemini: st?.roots.gemini ?? '~/.gemini/tmp',
    orca: st?.orcaInstalled ? 'Orca CLI (worktree/agent list)' : 'Orca CLI 없음 — 건너뜀',
    git: '아래 루트 폴더의 git worktree list',
    app: '이 앱의 Task'
  }
  return (
    <section>
      <h2>세션·워크트리 탐색기</h2>
      <p className="muted small">다른 도구의 세션 파일은 읽기만 하며, 인덱스는 이 Mac의 로컬 캐시(explorer.sqlite)에만 저장됩니다. 외부로 전송하지 않습니다.</p>
      <div className="form-grid" style={{ maxWidth: 720 }}>
        {EXPLORER_SOURCES.map((s) => (
          <label key={s} className="check">
            <input type="checkbox" checked={ex.sources[s]} onChange={(e) => set({ sources: { ...ex.sources, [s]: e.target.checked } })} />
            <b style={{ width: 60 }}>{SOURCE_LABEL[s]}</b>
            <span className="muted small mono">{PATHS[s]}</span>
            <span className="muted small">{st ? `${st.counts[s] ?? 0}개` : ''}</span>
          </label>
        ))}
        <label>
          git 워크트리 루트 폴더 (한 줄에 하나, ~ 사용 가능)
          <textarea className="mono" rows={2} value={roots} onChange={(e) => setRoots(e.target.value)} onBlur={() => set({ gitRoots: roots.split('\n').map((x) => x.trim()).filter(Boolean) })} />
        </label>
        <label>
          저장소 탐색 깊이
          <input type="number" min={1} max={6} value={ex.gitScanDepth} onChange={(e) => set({ gitScanDepth: Number(e.target.value) })} />
        </label>
        <label>
          "원래 도구에서 열기"에 쓸 터미널
          <select value={ex.terminalApp} onChange={(e) => set({ terminalApp: e.target.value as 'Terminal' | 'iTerm' })}>
            <option value="Terminal">Terminal.app</option>
            <option value="iTerm">iTerm</option>
          </select>
        </label>
        <label>
          워크트리를 열 에디터 앱 이름
          <input value={ex.editorApp} onChange={(e) => set({ editorApp: e.target.value })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={ex.watch} onChange={(e) => set({ watch: e.target.checked })} />
          세션 폴더 변경을 감시해 자동으로 증분 갱신
        </label>
        <div className="row">
          <button
            className="btn"
            onClick={async () => {
              setMsg('인덱스를 다시 만드는 중…')
              setSt(await explorer.clearCache())
              setMsg('다시 만들었습니다.')
            }}
          >
            탐색기 인덱스 다시 만들기
          </button>
          <span className="muted small">{msg}</span>
        </div>
      </div>
    </section>
  )
}
