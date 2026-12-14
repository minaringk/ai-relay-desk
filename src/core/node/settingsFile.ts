// 설정 JSON 파일 (비밀 정보 없음). API 키는 절대 여기에 넣지 않는다.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEFAULT_PROVIDERS, DEFAULT_SETTINGS } from '../defaults'
import { DEFAULT_PRICES, type PriceTable } from '../pricing'
import type { Settings } from '../types'

function writeAtomic(file: string, data: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  writeFileSync(tmp, data, { mode: 0o600 })
  renameSync(tmp, file)
}

export class JsonFile<T> {
  constructor(private file: string, private fallback: () => T) {}
  read(): T {
    if (!existsSync(this.file)) return this.fallback()
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as T
    } catch {
      return this.fallback()
    }
  }
  write(v: T): void {
    writeAtomic(this.file, JSON.stringify(v, null, 2))
  }
}

export class SettingsFile {
  private json: JsonFile<Partial<Settings>>
  private cache: Settings | null = null
  constructor(file: string) {
    this.json = new JsonFile(file, () => ({}))
  }
  get(): Settings {
    if (this.cache) return this.cache
    const raw = this.json.read()
    // 새 버전에서 추가된 기본 프로바이더는 병합
    const providers = [...(raw.providers ?? [])]
    for (const d of DEFAULT_PROVIDERS) if (!providers.some((p) => p.id === d.id)) providers.push(structuredClone(d))
    this.cache = {
      ...structuredClone(DEFAULT_SETTINGS),
      ...raw,
      budget: { ...DEFAULT_SETTINGS.budget, ...raw.budget },
      explorer: {
        ...DEFAULT_SETTINGS.explorer,
        ...raw.explorer,
        sources: { ...DEFAULT_SETTINGS.explorer.sources, ...raw.explorer?.sources }
      },
      providers
    }
    return this.cache
  }
  set(next: Settings): Settings {
    // 방어: 혹시라도 apiKey 같은 필드가 섞여 들어오면 제거
    const clean: Settings = {
      ...next,
      providers: next.providers.map((p) => {
        const { ...rest } = p as unknown as Record<string, unknown>
        delete rest.apiKey
        delete rest.key
        return rest as unknown as typeof p
      })
    }
    this.json.write(clean)
    this.cache = clean
    return clean
  }
}

export class PricesFile {
  private json: JsonFile<PriceTable>
  constructor(file: string) {
    this.json = new JsonFile(file, () => structuredClone(DEFAULT_PRICES))
  }
  get(): PriceTable {
    return this.json.read()
  }
  set(t: PriceTable): void {
    for (const [k, v] of Object.entries(t)) {
      if (typeof v?.input !== 'number' || typeof v?.output !== 'number') throw new Error(`가격표 형식 오류: ${k} 에 input/output 숫자가 필요합니다.`)
    }
    this.json.write(t)
  }
}
