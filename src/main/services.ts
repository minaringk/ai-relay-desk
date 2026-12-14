// 메인 프로세스 서비스 묶음: 설정, 키, 프로바이더 레지스트리
import { app } from 'electron'
import { join } from 'node:path'
import { CLI_BINARIES, CliProvider, splitArgs, type CliType } from '../core/node/cli'
import { buildPath, detectBinary } from '../core/node/detect'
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
  cliStatus: Record<string, { path?: string; version?: string }> = {}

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
  async detectClis(): Promise<Record<string, { path?: string; version?: string }>> {
    process.env.PATH = await buildPath()
    const out: Record<string, { path?: string; version?: string }> = {}
    await Promise.all(
      this.settings
        .get()
        .providers.filter((p) => p.type.startsWith('cli-'))
        .map(async (p) => {
          out[p.id] = await detectBinary(CLI_BINARIES[p.type as CliType], process.env.PATH ?? '')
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
    const p = createProvider(cfg, key, this.extras)
    if (p) this.cache.set(id, { sig, provider: p })
    else this.cache.delete(id)
    return p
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
        cliArgs: cfg.cliArgs
      }
    })
  }
}
