// 메인 프로세스 서비스 묶음: 설정, 키, 프로바이더 레지스트리
import { app } from 'electron'
import { join } from 'node:path'
import { CLI_BINARIES, CliProvider, splitArgs, type CliType } from '../core/node/cli'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { buildPath, detectBinary, parseAgyUsage, parseClaudeAuthStatus, parseCodexLoginStatus, suggestCliChain, type CliLogin } from '../core/node/detect'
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

  constructor() {
    this.dataDir = app.getPath('userData')
    this.settings = new SettingsFile(join(this.dataDir, 'settings.json'))
    this.prices = new PricesFile(join(this.dataDir, 'prices.json'))
    this.secrets = new SecretStore(join(this.dataDir, 'secrets.enc.json'))
    this.extras = {
      createCli: (cfg) => {
        const path = this.cliStatus[cfg.id]?.path
        if (!path) return undefined
        return new CliProvider({ id: cfg.id, label: cfg.label, type: cfg.type as CliType, bin: path, models: cfg.models, extraArgs: splitArgs(cfg.cliArgs) })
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
          out[p.id] = bin.path ? { ...bin, ...(await detectLogin(p.type as CliType, bin.path)) } : bin
        })
    )
    this.cliStatus = out
    this.invalidate()
    return out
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
        cliArgs: cfg.cliArgs
      }
    })
  }
}

function run(cmd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  // 상태 문구를 stderr로 내는 CLI도 있어서(codex login status) 둘 다 합친다
  return new Promise((r) => execFile(cmd, args, { timeout: 15_000, env: process.env }, (e, out, err) => r({ ok: !e, out: `${out ?? ''}\n${err ?? ''}` })))
}

/** CLI 로그인 상태. 인증 파일 내용은 읽지 않고, CLI의 상태 명령 또는 파일 존재 여부만 본다 */
async function detectLogin(type: CliType, path: string): Promise<CliLogin> {
  switch (type) {
    case 'cli-claude': {
      const r = await run(path, ['auth', 'status'])
      return parseClaudeAuthStatus(r.out)
    }
    case 'cli-codex': {
      const r = await run(path, ['login', 'status'])
      return parseCodexLoginStatus(r.out, r.ok)
    }
    case 'cli-gemini':
      return existsSync(`${homedir()}/.gemini/oauth_creds.json`) || process.env.GEMINI_API_KEY
        ? { detail: '인증 정보 있음 (사용 가능 여부는 연결 테스트로 확인)' }
        : { loggedIn: false, detail: '로그인 정보 없음' }
    case 'cli-antigravity': {
      // `agy usage --json`: 로그인 여부와 모델군별 남은 한도 (쿼터를 쓰지 않는 조회)
      const r = await run(path, ['usage', '--json'])
      const u = parseAgyUsage(r.out.split('\n').find((l) => l.trim().startsWith('{')) ?? '')
      return { loggedIn: u.loggedIn, detail: u.detail }
    }
  }
}
