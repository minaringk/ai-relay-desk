// API 키 저장소: Electron safeStorage(macOS Keychain 기반 키)로 암호화한 바이트만 디스크에 저장.
// 복호화는 메인 프로세스에서만. 렌더러에는 "키 있음/없음"만 알려준다. 평문 저장 경로는 없다.
import { safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

type Blob = Record<string, string> // providerId → base64(ciphertext)

export class SecretStore {
  constructor(private file: string) {}

  available(): boolean {
    return safeStorage.isEncryptionAvailable()
  }

  private load(): Blob {
    if (!existsSync(this.file)) return {}
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as Blob
    } catch {
      return {}
    }
  }

  private save(b: Blob): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    writeFileSync(tmp, JSON.stringify(b), { mode: 0o600 })
    renameSync(tmp, this.file)
  }

  set(providerId: string, key: string): void {
    if (!this.available()) throw new Error('이 시스템에서 safeStorage 암호화를 사용할 수 없어 키를 저장하지 않았습니다.')
    const trimmed = key.trim()
    if (!trimmed) return this.delete(providerId)
    const b = this.load()
    b[providerId] = safeStorage.encryptString(trimmed).toString('base64')
    this.save(b)
  }

  get(providerId: string): string | undefined {
    const enc = this.load()[providerId]
    if (!enc || !this.available()) return undefined
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'))
    } catch {
      return undefined
    }
  }

  has(providerId: string): boolean {
    return !!this.load()[providerId]
  }

  delete(providerId: string): void {
    const b = this.load()
    delete b[providerId]
    this.save(b)
  }
}
