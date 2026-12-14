// 잔여량 수집 (Node). 다른 도구의 파일은 읽기만 한다.
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { findRateLimits, parseCodexRateLimits, type AccountLimits } from '../limits'

const TAIL_BYTES = 512 * 1024

/** 파일 끝부분만 읽는다 (세션 기록은 수십 MB가 될 수 있음) */
function readTail(file: string, bytes = TAIL_BYTES): string {
  const size = statSync(file).size
  const len = Math.min(size, bytes)
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(len)
    readSync(fd, buf, 0, len, size - len)
    const s = buf.toString('utf8')
    // 잘린 첫 줄은 버림
    return size > len ? s.slice(s.indexOf('\n') + 1) : s
  } finally {
    closeSync(fd)
  }
}

const sortedDirs = (dir: string) => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse()
  } catch {
    return []
  }
}

/** 최근 세션 기록 파일들 (sessions/YYYY/MM/DD/rollout-*.jsonl, 최신순) */
export function recentCodexRollouts(codexHome: string, max = 6): string[] {
  const root = join(codexHome, 'sessions')
  if (!existsSync(root)) return []
  const files: { f: string; m: number }[] = []
  outer: for (const y of sortedDirs(root))
    for (const mo of sortedDirs(join(root, y)))
      for (const d of sortedDirs(join(root, y, mo))) {
        const dir = join(root, y, mo, d)
        for (const name of readdirSync(dir)) if (name.startsWith('rollout-') && name.endsWith('.jsonl')) files.push({ f: join(dir, name), m: statSync(join(dir, name)).mtimeMs })
        if (files.length >= max) break outer
      }
  return files.sort((a, b) => b.m - a.m).slice(0, max).map((x) => x.f)
}

/** codex의 가장 최근 rate_limits 관찰값 */
export function readCodexLimits(providerId: string, codexHome = join(homedir(), '.codex')): AccountLimits | undefined {
  for (const file of recentCodexRollouts(codexHome)) {
    let lines: string[]
    try {
      lines = readTail(file).split('\n')
    } catch {
      continue
    }
    for (let i = lines.length - 1; i >= 0; i--) {
      const s = lines[i]
      if (!s.includes('"rate_limits"')) continue
      try {
        const o = JSON.parse(s) as Record<string, unknown>
        const rl = findRateLimits(o)
        const parsed = rl && parseCodexRateLimits(rl)
        if (!parsed) continue
        const ts = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN
        return { providerId, source: 'codex-session', groups: [parsed.group], plan: parsed.plan, updatedAt: Number.isFinite(ts) ? ts : statSync(file).mtimeMs }
      } catch {
        /* 다음 줄 */
      }
    }
  }
  return undefined
}
