// 메인 프로세스 서비스 묶음: 설정, 키, 프로바이더 레지스트리
import { Attachments } from './attachments'
import { PermissionBroker, type PermissionAnswer, type PermissionQuestion } from '../core/node/permissionBroker'
import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { accountEnv, CLI_BINARIES, CliProvider, LOGIN_ARGS, CONFIG_DIR_ENV, splitArgs, type CliType } from '../core/node/cli'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { expireWindows, parseAgyUsageLimits, parseCopilotUser, type AccountLimits } from '../core/limits'
import { readCodexLimits } from '../core/node/limits'
import { JsonFile } from '../core/node/settingsFile'
import { shellQuote } from '../core/explorer/open'
import { buildPath, detectBinary, parseAgyUsage, parseClaudeAuthStatus, parseCodexLoginStatus, parseCursorStatus, suggestCliChain, type CliLogin } from '../core/node/detect'
import { quotaGroupOf } from '../core/quota'
import { withFaults, type FaultRule } from '../core/providers/faults'
import { DEFAULT_SETTINGS } from '../core/defaults'
import { createProvider, type FactoryExtras } from '../core/node/factory'
import { PricesFile, SettingsFile } from '../core/node/settingsFile'
import { BRAND, NEEDS_KEY } from '../core/defaults'
import type { Provider, ProviderConfig } from '../core/types'
import { SecretStore } from './secrets'

export interface ProviderStatus {
  id: string
  type: ProviderConfig['type']
  label: string
  brand: string
  enabled: boolean
  baseUrl?: string
  models: string[]
  hasKey: boolean
  needsKey: 'required' | 'optional' | 'none'
  available: boolean
  reason?: string
  cliPath?: string
  cliVersion?: string
  cliArgs?: string
  cliLoggedIn?: boolean
  cliLogin?: string
  /** 추가 계정이면 계정 이름 (기본 프로바이더는 undefined) */
  account?: string
  configDir?: string
}

/** 계정 id 접미사로 쓸 수 있게 정리 (모델 참조 "id:model"에 ':'가 들어가면 안 됨) */
export function accountSlug(label: string): string {
  const ascii = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return ascii || 'acct'
}

export class Services {
  readonly settings: SettingsFile
  readonly prices: PricesFile
  readonly secrets: SecretStore
  readonly dataDir: string
  private cache = new Map<string, { sig: string; provider: Provider }>()
  extras: FactoryExtras = {}
  /** 설정이 저장될 때 호출 (탐색기 감시 재시작 등) */
  settingsListeners: (() => void)[] = []
  /** CLI 감지 결과 (M4): providerId → 실행 파일 경로 또는 undefined */
  cliStatus: Record<string, { path?: string; version?: string } & CliLogin> = {}
  /** 테스트용 장애 주입 규칙 (RELAY_REAL=1 / 스모크 모드의 debug IPC로만 설정) */
  faults: FaultRule[] = []
  /** 계정별 잔여량 (비밀 정보 아님: 사용률·초기화 시각만) */
  private limitsFile: JsonFile<Record<string, AccountLimits>>
  private limitsCache: Record<string, AccountLimits>
  limitsListeners: ((all: AccountLimits[]) => void)[] = []
  /** 프로젝트 목록·워크트리 정리 (main에서 연결) */
  projects?: import('./projects').Projects
  /** CLI 작업자의 권한 질문을 화면에 띄우는 함수 (EngineHost가 연결) */
  permissionAsk?: (q: PermissionQuestion, signal: AbortSignal) => Promise<PermissionAnswer>
  /** 첨부 파일 저장소 */
  readonly attachments!: import('./attachments').Attachments
  readonly permissions = new PermissionBroker({ ask: (q, signal) => (this.permissionAsk ? this.permissionAsk(q, signal) : Promise.resolve('deny')) })

  constructor() {
    this.dataDir = app.getPath('userData')
    ;(this as { attachments: Attachments }).attachments = new Attachments(this.dataDir)
    this.settings = new SettingsFile(join(this.dataDir, 'settings.json'))
    this.prices = new PricesFile(join(this.dataDir, 'prices.json'))
    this.secrets = new SecretStore(join(this.dataDir, 'secrets.enc.json'))
    this.limitsFile = new JsonFile(join(this.dataDir, 'limits.json'), () => ({}))
    this.limitsCache = this.limitsFile.read()
    this.extras = {
      // 스모크 테스트용: Mock 답을 천천히 (실행 중 동작 확인)
      mockChunkDelayMs: process.env['RELAY_SMOKE'] && process.env['RELAY_MOCK_DELAY'] ? Number(process.env['RELAY_MOCK_DELAY']) : undefined,
      createCli: (cfg) => {
        const path = this.cliStatus[cfg.id]?.path
        if (!path) return undefined
        return new CliProvider({
          id: cfg.id,
          label: cfg.label,
          type: cfg.type as CliType,
          bin: path,
          models: cfg.models,
          extraArgs: splitArgs(cfg.cliArgs),
          // claude 기본은 '물어보기' (앱 화면에서 승인). 그 외 CLI는 끔
          commands: ['ask', 'allowlist', 'all', 'off'].includes(cfg.commands ?? '') ? cfg.commands : cfg.type === 'cli-claude' ? 'ask' : 'off',
          permissionPrompt: (ctx) => this.permissions.open(ctx),
          commandAllow: Array.isArray(cfg.commandAllow) ? cfg.commandAllow.filter((x) => typeof x === 'string' && x.trim()) : [],
          env: accountEnv(cfg.type as CliType, cfg.configDir),
          // claude: 실행할 때마다 스트림에 오는 사용 한도를 잔여량으로 기록
          onLimits: (g) => this.recordLimits({ providerId: cfg.id, source: 'claude-stream', groups: [g], updatedAt: Date.now() })
        })
      }
    }
  }

  /** 로그인 셸 PATH를 반영하고 CLI 설치 여부 감지 (claude/codex/gemini) */
  async detectClis(): Promise<Record<string, { path?: string; version?: string } & CliLogin>> {
    process.env.PATH = await buildPath()
    const out: Record<string, { path?: string; version?: string } & CliLogin> = {}
    await Promise.all(
      this.settings
        .get()
        .providers.filter((p) => p.type.startsWith('cli-'))
        .map(async (p) => {
          const bin = await detectBinary(CLI_BINARIES[p.type as CliType], process.env.PATH ?? '')
          out[p.id] = bin.path ? { ...bin, ...(await detectLogin(p.type as CliType, bin.path, p.configDir)) } : bin
        })
    )
    this.cliStatus = out
    this.invalidate()
    return out
  }

  /** 모델 목록을 스스로 알려 주는 CLI(codex·agy)는 시작할 때 목록을 받아 설정에 반영 (연결 테스트를 안 눌러도) */
  async refreshCliModels(): Promise<void> {
    for (const cfg of this.settings.get().providers.filter((p) => p.enabled && (p.type === 'cli-codex' || p.type === 'cli-antigravity'))) {
      if (!this.cliStatus[cfg.id]?.path) continue
      try {
        const models = (await this.getProvider(cfg.id)?.listModels())?.map((m) => m.id) ?? []
        const cur = this.config(cfg.id)?.models ?? []
        if (models.length > 1 && JSON.stringify(models) !== JSON.stringify(cur)) {
          const st = this.settings.get()
          this.settings.set({ ...st, providers: st.providers.map((c) => (c.id === cfg.id ? { ...c, models } : c)) })
          this.invalidate()
          for (const w of BrowserWindow.getAllWindows()) w.webContents.send('providers:event', { type: 'models', id: cfg.id })
        }
      } catch {
        /* 목록을 못 받으면 기존 목록 유지 */
      }
    }
  }

  config(id: string): ProviderConfig | undefined {
    return this.settings.get().providers.find((p) => p.id === id)
  }

  /** 키는 여기서만 복호화되어 어댑터 인스턴스에 들어간다 */
  getProvider(id: string): Provider | undefined {
    const cfg = this.config(id)
    if (!cfg || !cfg.enabled) return undefined
    const key = NEEDS_KEY[cfg.type] === 'none' ? undefined : this.secrets.get(id)
    const sig = JSON.stringify(cfg) + '|' + (key ? 'k' + key.length + key.slice(-4) : '') + '|' + JSON.stringify(this.cliStatus[id] ?? {})
    const hit = this.cache.get(id)
    if (hit && hit.sig === sig) return hit.provider
    const raw = createProvider(cfg, key, this.extras)
    const p = raw && withFaults(raw, () => this.faults)
    if (p) this.cache.set(id, { sig, provider: p })
    else this.cache.delete(id)
    return p
  }

  /**
   * 첫 실행 때 저장된 API 키가 없고 기본 체인을 바꾼 적이 없으면, 로그인이 확인된 CLI(claude/codex…)를
   * 기본 체인으로 설정하고 안내 배너를 띄울 정보를 남긴다 (Orca처럼 설치된 에이전트 CLI를 바로 쓰기).
   */
  applyFirstRunCliSuggestion(): string[] {
    const st = this.settings.get()
    if (st.onboarding?.cliChainSuggested) return []
    const hasApiKeys = st.providers.some((p) => NEEDS_KEY[p.type] !== 'none' && this.secrets.has(p.id))
    const untouched = JSON.stringify(st.defaultChain) === JSON.stringify(DEFAULT_SETTINGS.defaultChain)
    const chain = suggestCliChain(
      st.providers.filter((p) => p.type.startsWith('cli-') && p.enabled).map((p) => ({ id: p.id, type: p.type, installed: !!this.cliStatus[p.id]?.path, loggedIn: this.cliStatus[p.id]?.loggedIn })),
      hasApiKeys
    )
    if (!chain.length || !untouched) {
      this.settings.set({ ...st, onboarding: { ...st.onboarding, cliChainSuggested: [] } })
      return []
    }
    this.settings.set({ ...st, defaultChain: chain, onboarding: { cliChainSuggested: chain, dismissed: false } })
    return chain
  }

  /** 엔진의 "같은 쿼터 그룹 건너뛰기"용 */
  quotaGroupOf(ref: string): string {
    return quotaGroupOf(ref, this.config(ref.slice(0, ref.indexOf(':')))?.type)
  }

  // ---------- 여러 계정 ----------

  /** 같은 종류의 계정을 하나 더 추가 (예: Claude Code CLI · 회사). CLI는 계정 전용 설정 폴더를 만든다 */
  addAccount(baseId: string, label: string): ProviderConfig {
    const st = this.settings.get()
    const base = st.providers.find((p) => p.id === baseId)
    if (!base) throw new Error('프로바이더를 찾을 수 없습니다.')
    if (base.type === 'mock') throw new Error('Mock에는 계정을 추가할 수 없습니다.')
    if (base.type.startsWith('cli-') && !CONFIG_DIR_ENV[base.type as CliType]) throw new Error(`${base.label}는 아직 계정을 나눠 쓸 수 없습니다 (계정별 설정 폴더를 지정하는 방법이 확인되지 않음).`)
    const name = label.trim()
    if (!name) throw new Error('계정 이름을 입력하세요.')
    const root = base.id.split('~')[0]
    let id = `${root}~${accountSlug(name)}`
    for (let i = 2; st.providers.some((p) => p.id === id); i++) id = `${root}~${accountSlug(name)}-${i}`
    const baseLabel = DEFAULT_PROVIDERS_LABEL(st.providers, root) ?? base.label
    const cfg: ProviderConfig = {
      id,
      type: base.type,
      label: `${baseLabel} · ${name}`,
      enabled: true,
      account: name,
      baseUrl: base.baseUrl,
      models: base.models ? [...base.models] : undefined,
      cliArgs: base.cliArgs
    }
    if (base.type.startsWith('cli-')) {
      cfg.configDir = join(this.dataDir, 'accounts', id)
      mkdirSync(cfg.configDir, { recursive: true, mode: 0o700 })
    }
    const idx = st.providers.findIndex((p) => p.id === baseId)
    const providers = [...st.providers]
    providers.splice(idx + 1, 0, cfg)
    this.settings.set({ ...st, providers })
    return cfg
  }

  /** 추가한 계정 삭제 (기본 프로바이더는 삭제 불가). 키도 지우고 체인에서도 뺀다. 계정 설정 폴더는 남겨 둔다 */
  removeAccount(id: string): void {
    const st = this.settings.get()
    const cfg = st.providers.find((p) => p.id === id)
    if (!cfg?.account) throw new Error('기본 프로바이더는 삭제할 수 없습니다. 끄기만 할 수 있습니다.')
    this.secrets.delete(id)
    delete this.limitsCache[id]
    this.limitsFile.write(this.limitsCache)
    this.settings.set({ ...st, providers: st.providers.filter((p) => p.id !== id), defaultChain: st.defaultChain.filter((r) => !r.startsWith(id + ':')) })
    this.invalidate(id)
    delete this.cliStatus[id]
  }

  /** 이 계정으로 로그인하는 셸 명령 (터미널에서 실행). 비밀 정보는 들어가지 않는다 */
  loginCommand(id: string): string {
    const cfg = this.config(id)
    if (!cfg || !cfg.type.startsWith('cli-')) throw new Error('CLI 계정만 터미널 로그인을 지원합니다.')
    const type = cfg.type as CliType
    const bin = this.cliStatus[id]?.path ?? CLI_BINARIES[type]
    const env = cfg.configDir && CONFIG_DIR_ENV[type] ? `${CONFIG_DIR_ENV[type]}=${shellQuote(cfg.configDir)} ` : ''
    const args = LOGIN_ARGS[type]
    return `${env}${shellQuote(bin)}${args ? ' ' + args : ''}`
  }

  // ---------- 잔여량 ----------

  limits(): AccountLimits[] {
    const ids = new Set(this.settings.get().providers.filter((p) => p.enabled).map((p) => p.id))
    return Object.values(this.limitsCache)
      .filter((l) => ids.has(l.providerId))
      .map((l) => expireWindows(l))
  }

  recordLimits(l: AccountLimits): void {
    const prev = this.limitsCache[l.providerId]
    if (prev && prev.updatedAt > l.updatedAt && !prev.error) return
    this.limitsCache[l.providerId] = l
    this.limitsFile.write(this.limitsCache)
    const all = this.limits()
    for (const fn of this.limitsListeners) fn(all)
  }

  /** 쿼터를 쓰지 않는 조회만: codex 세션 기록, agy usage. claude는 실행 결과에서 갱신 */
  async refreshLimits(): Promise<AccountLimits[]> {
    const cfgs = this.settings.get().providers.filter((p) => p.enabled && this.cliStatus[p.id]?.path)
    await Promise.all(
      cfgs.map(async (cfg) => {
        try {
          if (cfg.type === 'cli-codex') {
            const l = readCodexLimits(cfg.id, cfg.configDir ?? join(homedir(), '.codex'))
            if (l) this.recordLimits(l)
          } else if (cfg.type === 'cli-copilot') {
            const u = await copilotUser()
            if (u) {
              const r = parseCopilotUser(u)
              if (r.groups.length) this.recordLimits({ providerId: cfg.id, source: 'copilot-api', groups: r.groups, plan: r.plan, updatedAt: Date.now() })
            }
          } else if (cfg.type === 'cli-antigravity') {
            const r = await run(this.cliStatus[cfg.id].path!, ['usage', '--json'], accountEnv('cli-antigravity', cfg.configDir))
            const groups = parseAgyUsageLimits(r.out)
            if (groups.length) this.recordLimits({ providerId: cfg.id, source: 'agy-usage', groups, updatedAt: Date.now() })
          }
        } catch (e) {
          console.error('[limits]', cfg.id, e)
        }
      })
    )
    return this.limits()
  }

  /** claude 계정의 한도를 지금 확인: 아주 짧은 호출(haiku) 한 번 — 구독 사용량을 조금 쓴다 */
  async probeClaudeLimits(id: string): Promise<AccountLimits | undefined> {
    const cfg = this.config(id)
    const p = this.getProvider(id)
    if (!cfg || cfg.type !== 'cli-claude' || !p) throw new Error('Claude CLI 계정이 아니거나 사용할 수 없습니다.')
    const r = await p.run({ model: 'haiku', messages: [{ role: 'user', content: 'Reply with exactly: OK' }] }, () => {}, AbortSignal.timeout(90_000))
    if (r.error && !this.limitsCache[id]) throw new Error(`[${r.error.kind}] ${r.error.message.slice(0, 300)}`)
    return this.limits().find((l) => l.providerId === id)
  }

  invalidate(id?: string): void {
    if (id) this.cache.delete(id)
    else this.cache.clear()
  }

  status(): ProviderStatus[] {
    return this.settings.get().providers.map((cfg) => {
      const needsKey = NEEDS_KEY[cfg.type]
      const hasKey = needsKey !== 'none' && this.secrets.has(cfg.id)
      let reason: string | undefined
      if (!cfg.enabled) reason = '비활성'
      else if (needsKey === 'required' && !hasKey) reason = 'API 키 없음'
      else if (cfg.type === 'openai-compat' && !cfg.baseUrl) reason = 'Base URL 없음'
      else if (cfg.type.startsWith('cli-') && !this.cliStatus[cfg.id]?.path) reason = 'CLI 미설치'
      return {
        id: cfg.id,
        type: cfg.type,
        label: cfg.label,
        brand: BRAND[cfg.type],
        enabled: cfg.enabled,
        baseUrl: cfg.baseUrl,
        models: cfg.models ?? [],
        hasKey,
        needsKey,
        available: !reason,
        reason,
        cliPath: this.cliStatus[cfg.id]?.path,
        cliVersion: this.cliStatus[cfg.id]?.version,
        cliLoggedIn: this.cliStatus[cfg.id]?.loggedIn,
        cliLogin: this.cliStatus[cfg.id]?.detail,
        cliArgs: cfg.cliArgs,
        account: cfg.account,
        configDir: cfg.configDir
      }
    })
  }
}

function DEFAULT_PROVIDERS_LABEL(providers: ProviderConfig[], rootId: string): string | undefined {
  return providers.find((p) => p.id === rootId)?.label.replace(/\s*\(.*\)\s*$/, '')
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ ok: boolean; out: string }> {
  // 상태 문구를 stderr로 내는 CLI도 있어서(codex login status) 둘 다 합친다
  return new Promise((r) => execFile(cmd, args, { timeout: 15_000, env: { ...process.env, ...env } }, (e, out, err) => r({ ok: !e, out: `${out ?? ''}\n${err ?? ''}` })))
}

/**
 * GitHub Copilot 계정 정보 (한도·플랜). gh CLI의 로그인으로 GitHub에 조회한다 — copilot CLI가 쓰는 것과 같은 계정 정보.
 * 토큰은 gh가 다루고 이 앱은 보지 않는다. 결과는 15초 동안 재사용.
 */
let copilotCache: { at: number; v: unknown } | undefined
async function copilotUser(): Promise<unknown | undefined> {
  if (copilotCache && Date.now() - copilotCache.at < 15_000) return copilotCache.v
  const gh = (await detectBinary('gh', process.env.PATH ?? '')).path
  if (!gh) return undefined
  const r = await run(gh, ['api', 'copilot_internal/user'])
  try {
    const v = JSON.parse(r.out.slice(r.out.indexOf('{'))) as Record<string, unknown>
    if (!r.ok || !v.quota_snapshots) return undefined
    copilotCache = { at: Date.now(), v }
    return v
  } catch {
    return undefined
  }
}

/** CLI 로그인 상태. 인증 파일 내용은 읽지 않고, CLI의 상태 명령 또는 파일 존재 여부만 본다 */
async function detectLogin(type: CliType, path: string, configDir?: string): Promise<CliLogin> {
  const env = accountEnv(type, configDir)
  switch (type) {
    case 'cli-claude': {
      const r = await run(path, ['auth', 'status'], env)
      return parseClaudeAuthStatus(r.out)
    }
    case 'cli-codex': {
      const r = await run(path, ['login', 'status'], env)
      return parseCodexLoginStatus(r.out, r.ok)
    }
    case 'cli-gemini':
      return existsSync(`${configDir ?? homedir()}/.gemini/oauth_creds.json`) || process.env.GEMINI_API_KEY
        ? { detail: '인증 정보 있음 (사용 가능 여부는 연결 테스트로 확인)' }
        : { loggedIn: false, detail: '로그인 정보 없음' }
    case 'cli-cursor': {
      const r = await run(path, ['status'], env)
      return parseCursorStatus(r.out)
    }
    case 'cli-copilot': {
      // copilot은 상태 명령이 없어 gh 계정의 Copilot 정보로 확인 (copilot login으로만 로그인했다면 확인 불가)
      const u = await copilotUser()
      if (!u) return { detail: '확인 불가 (gh 로그인 또는 copilot login 필요할 수 있음)' }
      const r = parseCopilotUser(u)
      return { loggedIn: true, detail: [r.login, r.plan].filter(Boolean).join(' · ') }
    }
    case 'cli-antigravity': {
      // `agy usage --json`: 로그인 여부와 모델군별 남은 한도 (쿼터를 쓰지 않는 조회)
      const r = await run(path, ['usage', '--json'], env)
      const u = parseAgyUsage(r.out.split('\n').find((l) => l.trim().startsWith('{')) ?? '')
      return { loggedIn: u.loggedIn, detail: u.detail }
    }
  }
}
