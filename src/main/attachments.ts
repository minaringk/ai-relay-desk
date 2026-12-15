// 첨부 파일: 앱 데이터의 attachments/<작업 id 또는 chat>/ 아래에 복사(0600). CLI 에이전트는 경로로 직접 읽는다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import type { Attachment } from '../core/types'

const MAX_FILE = 20 * 1024 * 1024
const MAX_INLINE = 100 * 1024
const TEXT_EXT = new Set(['.txt', '.md', '.json', '.csv', '.tsv', '.log', '.yml', '.yaml', '.toml', '.xml', '.html', '.css', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.h', '.cpp', '.sh', '.sql', '.env.example', '.ini', '.conf'])
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.json': 'application/json', '.md': 'text/markdown', '.csv': 'text/csv', '.html': 'text/html' }

export class Attachments {
  readonly root: string
  constructor(dataDir: string) {
    this.root = join(dataDir, 'attachments')
  }

  dir(scope: string): string {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(scope)) throw new Error('잘못된 첨부 범위')
    return join(this.root, scope)
  }

  /** 작업의 첨부 폴더가 있으면 (CLI에 읽기 허락) */
  dirsFor(scope: string): string[] | undefined {
    try {
      const d = this.dir(scope)
      return existsSync(d) ? [d] : undefined
    } catch {
      return undefined
    }
  }

  save(scope: string, name: string, data: Buffer, mimeHint?: string): Attachment {
    if (data.length > MAX_FILE) throw new Error(`첨부 파일은 ${MAX_FILE / 1024 / 1024}MB까지입니다.`)
    const safe = (name || 'file').replace(/[/\\:\u0000-\u001f]/g, '_').slice(-120) || 'file'
    const dir = this.dir(scope)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const path = join(dir, `${crypto.randomUUID().slice(0, 8)}-${safe}`)
    writeFileSync(path, data, { mode: 0o600 })
    const ext = extname(safe).toLowerCase()
    const mime = mimeHint && /^[\w.+-]+\/[\w.+-]+$/.test(mimeHint) ? mimeHint : (MIME[ext] ?? (TEXT_EXT.has(ext) ? 'text/plain' : 'application/octet-stream'))
    const isText = (mime.startsWith('text/') || mime === 'application/json' || TEXT_EXT.has(ext)) && data.length <= MAX_INLINE && !data.subarray(0, 8000).includes(0)
    return { name: safe, path, mime, size: data.length, ...(isText ? { text: data.toString('utf8') } : {}) }
  }

  /** 미리 보기 (이미지만, 첨부 폴더 안의 파일만) */
  preview(path: string): string | undefined {
    const p = resolve(path)
    if (!p.startsWith(this.root + sep) || !existsSync(p)) return undefined
    const ext = extname(p).toLowerCase()
    const mime = MIME[ext]
    if (!mime?.startsWith('image/') || mime === 'image/svg+xml') return undefined
    const buf = readFileSync(p)
    if (buf.length > 8 * 1024 * 1024) return undefined
    return `data:${mime};base64,${buf.toString('base64')}`
  }
}
