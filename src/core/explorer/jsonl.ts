// 대용량 jsonl 스트리밍 리더 (읽기 전용). 한 줄이 너무 크면 파싱하지 않고 건너뛴다.
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

export interface JsonlOptions {
  /** 이 길이를 넘는 줄은 JSON.parse 하지 않음 (도구 출력·첨부 덤프 등) */
  maxLineLength?: number
  /** 파싱 전에 줄을 거를 함수 (빠른 문자열 검사) */
  prefilter?: (line: string) => boolean
}

export async function* readJsonl(
  path: string,
  opts: JsonlOptions = {}
): AsyncGenerator<{ obj?: Record<string, unknown>; line: string; bad?: boolean; oversized?: boolean }> {
  const max = opts.maxLineLength ?? 2_000_000
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8', flags: 'r' }), crlfDelay: Infinity })
  try {
    for await (const line of rl) {
      if (!line.trim()) continue
      if (line.length > max) {
        yield { line: '', oversized: true }
        continue
      }
      if (opts.prefilter && !opts.prefilter(line)) continue
      try {
        yield { obj: JSON.parse(line), line }
      } catch {
        yield { line, bad: true }
      }
    }
  } finally {
    rl.close()
  }
}

export const toMs = (v: unknown): number | undefined => {
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v
  if (typeof v === 'string') {
    const t = Date.parse(v)
    return Number.isNaN(t) ? undefined : t
  }
  return undefined
}

export function clip(s: string | undefined, n: number): string | undefined {
  if (s == null) return s
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

/** 검색 인덱스용 텍스트 누적기 (세션당 상한) */
export class TextBudget {
  private parts: string[] = []
  private size = 0
  constructor(private max = 60_000) {}
  add(s: string | undefined): void {
    if (!s || this.size >= this.max) return
    const piece = s.slice(0, this.max - this.size)
    this.parts.push(piece)
    this.size += piece.length + 1
  }
  toString(): string {
    return this.parts.join('\n')
  }
}
