import { LogIn, Plus, Trash2, UserPlus } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { PriceTable } from '@core/pricing'
import type { CommandPolicy, ProviderConfig, ProviderType, Settings } from '@core/types'
import { api, cliTool, errMsg, hooksApi, type Hook, type HookRun, type ProviderStatus } from '../api'
import { HOOK_EVENTS } from '@core/hooks'
import { ChainEditor } from '../components/ChainEditor'
import { EXPLORER_SOURCES, SOURCE_LABEL } from '@core/explorer/types'
import { explorer, type ExplorerStatus } from '../api'
import { ACCENT_PRESETS, DEFAULT_ACCENT, applyAccent, isHexColor } from '../theme'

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
  'cli-cursor': 'CLI · cursor-agent -p',
  'cli-copilot': 'CLI · copilot -p',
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
  const accent = isHexColor(settings.accentColor) ? settings.accentColor : DEFAULT_ACCENT
  const setAccent = (c: string) => {
    if (!isHexColor(c)) return
    applyAccent(c)
    void save({ ...settings, accentColor: c.toLowerCase() })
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
  // 계정 추가·삭제는 메인 프로세스가 설정을 바꾸므로 다시 읽어 온다
  const reload = async () => {
    setSettings(await api.settings.get())
    await refresh()
  }
  const addAccount = async (baseId: string, label: string) => {
    await api.providers.addAccount(baseId, label)
    await reload()
    setSaved('계정 추가됨')
  }
  const removeAccount = async (id: string) => {
    await api.providers.removeAccount(id)
    await reload()
    setSaved('계정 삭제됨')
  }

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

      <CliSection />
      <HooksSection />

      <section>
        <h2>화면</h2>
        <div className="field">
          <span className="label">포인트색</span>
          <div className="swatches">
            {ACCENT_PRESETS.map((p) => (
              <button
                key={p.color}
                className={`swatch ${accent.toLowerCase() === p.color ? 'on' : ''}`}
                style={{ background: p.color }}
                title={p.name}
                aria-label={p.name}
                onClick={() => setAccent(p.color)}
              />
            ))}
            {/* 고르는 동안은 화면에만 바로 반영하고, 창을 닫을 때(blur) 저장 */}
            <input key={accent} type="color" title="직접 고르기" defaultValue={accent} onChange={(e) => applyAccent(e.target.value)} onBlur={(e) => setAccent(e.target.value)} />
            <span className="muted small mono">{accent}</span>
          </div>
          <p className="muted small">버튼·선택 표시·남은 사용량 막대에 쓰입니다. 모델 말풍선은 회사 고유색 계열(Anthropic 주황, OpenAI 초록, Google 파랑)로 구분합니다.</p>
        </div>
      </section>

      <section>
        <h2>프로바이더</h2>
        <p className="muted small">
          API 키는 macOS Keychain 기반 safeStorage로 암호화되어 저장되며, 화면으로 다시 표시되지 않습니다. CLI 프로바이더는 각 CLI의 로그인(구독)을 그대로 사용합니다.
          같은 회사의 계정이 여러 개면 카드의 <b>계정 추가</b>로 계정마다 따로 등록하세요. 계정마다 키·로그인·남은 양이 따로 관리되고, 쿼터가 끝나면 다른 계정으로 이어받을 수 있습니다.
        </p>
        <div className="provider-grid">
          {settings.providers.map((cfg) => (
            <ProviderCard
              key={cfg.id}
              cfg={cfg}
              status={providers.find((p) => p.id === cfg.id)}
              onPatch={(patch) => updateProvider(cfg.id, patch)}
              onRemove={
                cfg.account
                  ? () => removeAccount(cfg.id)
                  : cfg.type === 'openai-compat' && !['openrouter', 'ollama', 'lmstudio'].includes(cfg.id) && !cfg.id.includes('~')
                    ? () => removeProvider(cfg.id)
                    : undefined
              }
              onAddAccount={cfg.type !== 'mock' ? (label) => addAccount(cfg.id, label) : undefined}
              refresh={refresh}
            />
          ))}
        </div>
        <div className="row">
          <button className="btn" onClick={addCompat}>
            <Plus className="ico" /> OpenAI 호환 서버 추가 (vLLM 등)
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
  onAddAccount,
  refresh
}: {
  cfg: ProviderConfig
  status?: ProviderStatus
  onPatch: (p: Partial<ProviderConfig>) => void
  onRemove?: () => void
  onAddAccount?: (label: string) => Promise<void>
  refresh: () => Promise<void>
}) {
  const [key, setKey] = useState('')
  const [acctName, setAcctName] = useState<string | null>(null)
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
    <div className={`card provider ${status?.available ? '' : 'unavailable'} ${cfg.account ? 'account' : ''}`}>
      <div className="row between">
        <div>
          <strong>{cfg.label}</strong>
          {cfg.account && <span className="acct-pill">추가 계정</span>} <span className="tag">{TYPE_LABEL[cfg.type]}</span>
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
          {cfg.configDir && (
            <div className="muted small mono" style={{ wordBreak: 'break-all' }} title="이 계정 전용 설정·로그인 폴더">
              계정 폴더: {cfg.configDir}
            </div>
          )}
          {cfg.type === 'cli-antigravity' && cfg.configDir && <div className="small" style={{ color: 'var(--warn)' }}>agy의 추가 계정은 실험적입니다 (HOME을 바꿔 실행).</div>}
          <CommandPolicyField cfg={cfg} onPatch={onPatch} />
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
        {cfg.type.startsWith('cli-') && cfg.type !== 'cli-gemini' && status?.cliPath && (
          <button
            className="btn"
            title="이 계정의 설정 폴더로 터미널에서 CLI 로그인을 실행합니다"
            onClick={async () => {
              try {
                setMsg(await api.providers.login(cfg.id))
              } catch (e) {
                setMsg(String((e as Error).message ?? e))
              }
            }}
          >
            <LogIn className="ico" /> 로그인
          </button>
        )}
        {onAddAccount && acctName === null && (
          <button className="btn ghost" onClick={() => setAcctName('')} title="같은 종류의 계정을 하나 더 등록">
            <UserPlus className="ico" /> 계정 추가
          </button>
        )}
        {onRemove && (
          <button className="btn ghost" onClick={onRemove} title={cfg.account ? '이 계정 등록을 지웁니다 (저장된 키도 삭제, 계정 폴더는 남김)' : undefined}>
            <Trash2 className="ico" /> {cfg.account ? '계정 삭제' : '제거'}
          </button>
        )}
        <span className="muted small">{msg}</span>
      </div>
      {onAddAccount && acctName !== null && (
        <div className="row">
          <input autoFocus placeholder="계정 이름 (예: 회사, 개인2)" value={acctName} onChange={(e) => setAcctName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setAcctName(null)} />
          <button
            className="btn primary"
            disabled={!acctName.trim()}
            onClick={async () => {
              try {
                await onAddAccount(acctName)
                setAcctName(null)
              } catch (e) {
                setMsg(String((e as Error).message ?? e))
              }
            }}
          >
            추가
          </button>
          <button className="btn ghost" onClick={() => setAcctName(null)}>
            취소
          </button>
        </div>
      )}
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

const COMMAND_HELP: Record<string, Record<CommandPolicy, string>> = {
  'cli-claude': {
    ask: '아래 목록의 명령은 바로 실행하고, 그 밖의 명령·도구는 실행 전에 이 앱 화면에서 묻습니다.',
    off: '파일 편집만 합니다. npm·git 같은 셸 명령은 거부됩니다.',
    allowlist: '아래에 적은 명령만 승인 없이 실행합니다. 나머지 명령은 거부됩니다.',
    all: '모든 명령과 도구를 승인 없이 실행합니다 (bypassPermissions). git push·파일 삭제도 막지 않습니다.'
  },
  'cli-codex': {
    ask: '아직 지원하지 않아 "끔"과 같습니다.',
    off: '작업 폴더 샌드박스 안에서는 명령을 실행합니다 (폴더 밖 쓰기·네트워크 차단).',
    allowlist: 'codex는 허용 목록을 지원하지 않아 "끔"과 같습니다.',
    all: '샌드박스 없이 모든 명령을 실행합니다. 네트워크·git push가 가능해집니다.'
  },
  'cli-gemini': {
    ask: '아직 지원하지 않아 "끔"과 같습니다.',
    off: '파일 편집만 합니다. 셸 명령은 거부됩니다.',
    allowlist: 'gemini는 허용 목록을 지원하지 않아 "끔"과 같습니다.',
    all: '모든 도구를 승인 없이 실행합니다 (yolo).'
  },
  'cli-cursor': {
    ask: '아직 지원하지 않아 "끔"과 같습니다.',
    off: '파일 편집은 하고, 셸 명령은 실행하지 않습니다 (Cursor 기본 동작).',
    allowlist: 'Cursor는 허용 목록을 지원하지 않아 "끔"과 같습니다.',
    all: '모든 명령을 승인 없이 실행합니다 (--force).'
  },
  'cli-copilot': {
    ask: '아직 지원하지 않아 "끔"과 같습니다.',
    off: '파일 편집만 합니다. 셸 명령은 거부됩니다 (읽기 전용 명령은 Copilot이 그냥 실행할 수 있음).',
    allowlist: '아래에 적은 명령만 승인 없이 실행합니다 (--allow-tool shell(...)). 나머지는 거부됩니다.',
    all: '모든 도구를 승인 없이 실행합니다 (--allow-all-tools).'
  },
  'cli-antigravity': {
    ask: '아직 지원하지 않아 "끔"과 같습니다.',
    off: '파일 편집만 승인 없이 합니다 (accept-edits).',
    allowlist: 'agy는 허용 목록을 지원하지 않아 "끔"과 같습니다.',
    all: '모든 도구 권한 요청을 승인 없이 처리합니다.'
  }
}

/** CLI 작업자의 셸 명령 실행 권한 (작업 폴더가 있는 작업에만 적용) */
function CommandPolicyField({ cfg, onPatch }: { cfg: ProviderConfig; onPatch: (p: Partial<ProviderConfig>) => void }) {
  const policy: CommandPolicy = cfg.commands ?? (cfg.type === 'cli-claude' ? 'ask' : 'off')
  const help = COMMAND_HELP[cfg.type]
  if (!help) return null
  return (
    <div className="field">
      <label className="small">
        명령 실행 (작업 폴더가 있는 작업에만 적용)
        <select value={policy} onChange={(e) => onPatch({ commands: e.target.value as CommandPolicy })}>
          {cfg.type === 'cli-claude' && <option value="ask">물어보기 (추천)</option>}
          <option value="off">끔 (파일 편집만)</option>
          {(cfg.type === 'cli-claude' || cfg.type === 'cli-copilot') && <option value="allowlist">허용 목록만</option>}
          <option value="all">모두 허용 (위험)</option>
        </select>
      </label>
      <div className="small" style={{ color: policy === 'all' ? 'var(--warn)' : 'var(--muted)' }}>{help[policy]}</div>
      {(policy === 'allowlist' || policy === 'ask') && (
        <label className="small">
          {policy === 'ask' ? '묻지 않고 바로 실행할 명령' : '허용할 명령'} (쉼표 구분, 앞부분 일치. 예: npm run, npm test, npx, git status, git diff, git add, git commit)
          <input
            className="mono"
            defaultValue={(cfg.commandAllow ?? []).join(', ')}
            onBlur={(e) => onPatch({ commandAllow: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
          />
        </label>
      )}
    </div>
  )
}

/** relay CLI: 터미널·스크립트·다른 에이전트가 앱을 조작 */
function CliSection() {
  const [st, setSt] = useState<Awaited<ReturnType<typeof cliTool.status>>>()
  const [msg, setMsg] = useState('')
  useEffect(() => {
    void cliTool.status().then(setSt)
  }, [])
  return (
    <section>
      <h2>relay CLI</h2>
      <p className="muted small">터미널·스크립트·다른 에이전트가 앱을 조작합니다: 작업 만들기·보내기·기다리기, 터미널 읽기·입력·기다리기, 오케스트레이션 시작. 이 맥 안에서만 열리는 소켓과 앱을 켤 때마다 바뀌는 토큰으로 접속합니다. 앱에 들어 있는 실행기를 쓰므로 Node를 따로 설치할 필요가 없습니다.</p>
      {st && (
        <div className="row small" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="mono">{st.path}</span>
          <span className={st.installed ? '' : 'muted'} style={st.installed ? { color: 'var(--ok)' } : undefined}>
            {st.installed ? (st.ours ? '설치됨' : '다른 프로그램이 있음') : '설치 안 됨'}
          </span>
          <button
            className="btn small"
            disabled={st.installed && !st.ours}
            onClick={async () => {
              try {
                await cliTool.install()
                setMsg('설치했습니다. 새 터미널에서 relay --help')
                setSt(await cliTool.status())
              } catch (e) {
                setMsg(errMsg(e))
              }
            }}
          >
            {st.installed && st.ours ? '다시 설치 (앱 위치가 바뀌었을 때)' : '설치'}
          </button>
          {!st.onPath && <span className="warn-text">~/.local/bin이 PATH에 없습니다 — 셸 설정에 추가하세요.</span>}
        </div>
      )}
      {msg && <div className="small muted">{msg}</div>}
      <pre className="mono small cli-example">{`relay new "README 오타 고쳐줘" --dir ~/work/app --worktree --wait
relay tasks
relay send <id> "테스트도 추가해줘" --wait
relay term new --dir ~/work/app --cmd "npm run dev"
relay term wait t1 --idle 3000 && relay term read t1 --lines 30
relay agent-context   # 에이전트용 명령 설명(JSON)`}</pre>
    </section>
  )
}

/** 훅: 작업 이벤트마다 셸 명령 실행 */
function HooksSection() {
  const [list, setList] = useState<Hook[]>([])
  const [log, setLog] = useState<HookRun[]>([])
  const [dirty, setDirty] = useState(false)
  const [msg, setMsg] = useState('')
  useEffect(() => {
    void hooksApi.get().then((r) => {
      setList(r.hooks)
      setLog(r.log)
    })
    return api.on<HookRun[]>('hooks:event', setLog)
  }, [])
  const patch = (i: number, p: Partial<Hook>) => {
    setList((l) => l.map((h, j) => (j === i ? { ...h, ...p } : h)))
    setDirty(true)
  }
  return (
    <section>
      <h2>훅</h2>
      <p className="muted small">
        작업이 시작·완료·오류·중지되거나, 작업자가 질문하거나, 다른 모델로 인계되거나, 오케스트레이션이 결정을 기다리거나 끝날 때 셸 명령을 실행합니다. 작업 폴더에서 <span className="mono">zsh -lc</span>로 실행하고(2분 제한) <span className="mono">RELAY_EVENT · RELAY_TASK_ID · RELAY_TASK_TITLE · RELAY_TASK_STATUS · RELAY_WORKDIR · RELAY_BRANCH · RELAY_QUESTION · RELAY_HANDOFF_FROM/TO/REASON</span>을 넘깁니다. 훅 안에서 <span className="mono">relay</span> CLI도 쓸 수 있습니다. 같은 훅은 작업마다 5초에 한 번만 실행됩니다.
      </p>
      {list.map((h, i) => (
        <div key={h.id || i} className="hook-row">
          <input type="checkbox" checked={h.enabled} title="켜기" onChange={(e) => patch(i, { enabled: e.target.checked })} />
          <input className="name" value={h.name} placeholder="이름" onChange={(e) => patch(i, { name: e.target.value })} />
          <select value={h.event} onChange={(e) => patch(i, { event: e.target.value as Hook['event'] })}>
            {HOOK_EVENTS.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.label}
              </option>
            ))}
          </select>
          <input className="mono cmd" value={h.command} placeholder='예: osascript -e "display notification \"$RELAY_TASK_TITLE\" with title \"완료\""' onChange={(e) => patch(i, { command: e.target.value })} />
          <button
            className="btn small ghost"
            title="가장 최근 작업 정보로 한 번 실행"
            onClick={async () => {
              setMsg('')
              try {
                const r = await hooksApi.test(h)
                setMsg(`테스트: 종료 코드 ${r.code} · ${r.ms}ms${r.output ? ` · ${r.output.slice(-200)}` : ''}`)
              } catch (e) {
                setMsg(errMsg(e))
              }
            }}
          >
            테스트
          </button>
          <button
            className="icon-btn"
            title="삭제"
            onClick={() => {
              setList((l) => l.filter((_, j) => j !== i))
              setDirty(true)
            }}
          >
            ×
          </button>
        </div>
      ))}
      <div className="row" style={{ gap: 6 }}>
        <button
          className="btn small ghost"
          onClick={() => {
            setList((l) => [...l, { id: crypto.randomUUID(), name: '', event: 'task.done', command: '', enabled: true }])
            setDirty(true)
          }}
        >
          + 훅 추가
        </button>
        {dirty && (
          <button
            className="btn small primary"
            onClick={async () => {
              setList(await hooksApi.save(list))
              setDirty(false)
              setMsg('저장했습니다')
            }}
          >
            저장
          </button>
        )}
        {msg && <span className="small muted">{msg}</span>}
      </div>
      {log.length > 0 && (
        <details className="small" style={{ marginTop: 6 }}>
          <summary>최근 실행 ({log.length})</summary>
          {log.slice(0, 20).map((r) => (
            <div key={r.id} className="hook-log">
              <span className={`pill ${r.running ? 'running' : r.code === 0 ? 'merged' : 'bad'}`}>{r.running ? '실행 중' : `코드 ${r.code}`}</span>
              <span>{new Date(r.at).toLocaleTimeString('ko-KR')}</span>
              <span className="mono">{r.event}</span>
              <span>{r.name}</span>
              <span className="muted">{r.taskTitle}</span>
              {r.output && <pre className="mono">{r.output.slice(-600)}</pre>}
            </div>
          ))}
        </details>
      )}
    </section>
  )
}
