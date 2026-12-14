// CLI 설치 감지. Finder에서 실행된 앱은 PATH가 짧으므로 로그인 셸 PATH + 흔한 설치 경로를 합친다.
import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

function sh(cmd: string, args: string[], timeout = 5000): Promise<string> {
  return new Promise((r) => execFile(cmd, args, { timeout, env: { ...process.env, NO_COLOR: '1' } }, (e, out) => r(e ? '' : String(out))))
}

export async function buildPath(): Promise<string> {
  const shell = process.env.SHELL || '/bin/zsh'
  const login = (await sh(shell, ['-ilc', 'printf "__P__%s__P__" "$PATH"'], 6000)).match(/__P__(.*)__P__/)?.[1] ?? ''
  const home = homedir()
  const common = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.local/bin'),
    join(home, '.npm-global/bin'),
    join(home, '.bun/bin'),
    join(home, '.volta/bin'),
    join(home, 'bin'),
    '/usr/bin',
    '/bin'
  ]
  const parts = [...login.split(delimiter), ...(process.env.PATH ?? '').split(delimiter), ...common].filter(Boolean)
  return [...new Set(parts)].join(delimiter)
}

export function which(bin: string, path: string): string | undefined {
  for (const dir of path.split(delimiter)) {
    const p = join(dir, bin)
    try {
      accessSync(p, constants.X_OK)
      return p
    } catch {
      /* 다음 */
    }
  }
  return undefined
}

export async function detectBinary(bin: string, path: string): Promise<{ path?: string; version?: string }> {
  const p = which(bin, path)
  if (!p) return {}
  const version = (await sh(p, ['--version'], 8000)).trim().split('\n')[0]
  return { path: p, version: version || undefined }
}

// ---------- CLI 로그인 감지 (인증 파일 내용은 읽지 않는다) ----------

export interface CliLogin {
  /** true/false: 확인됨, undefined: 확인할 방법이 없음 */
  loggedIn?: boolean
  detail?: string
}

/** `claude auth status` (JSON) — 이메일 등은 버리고 로그인 여부·방식만 */
export function parseClaudeAuthStatus(out: string): CliLogin {
  try {
    const j = JSON.parse(out) as { loggedIn?: boolean; authMethod?: string; subscriptionType?: string }
    return { loggedIn: !!j.loggedIn, detail: j.loggedIn ? [j.authMethod, j.subscriptionType].filter(Boolean).join(' · ') : '로그인 안 됨' }
  } catch {
    return {}
  }
}

/** `codex login status` — 성공 시 "Logged in using ChatGPT" 같은 한 줄 */
export function parseCodexLoginStatus(out: string, ok: boolean): CliLogin {
  const line = out.split('\n').find((l) => /logged in/i.test(l))?.trim() ?? ''
  if (ok && /logged in/i.test(line)) return { loggedIn: true, detail: line.replace(/^Logged in using /i, '').slice(0, 60) }
  if (/not logged in/i.test(out)) return { loggedIn: false, detail: '로그인 안 됨' }
  return {}
}

/**
 * 첫 실행 시 API 키가 없으면 로그인이 확인된 CLI를 기본 체인으로 제안 (Orca처럼 설치된 에이전트 CLI 사용).
 * 로그인이 확인된 것만 넣는다 — Gemini/agy처럼 확인 방법이 없거나 실패한 CLI는 넣지 않는다.
 */
export function suggestCliChain(
  clis: { id: string; type: string; installed: boolean; loggedIn?: boolean }[],
  hasApiKeys: boolean
): string[] {
  if (hasApiKeys) return []
  const order = ['cli-claude', 'cli-codex', 'cli-gemini', 'cli-antigravity']
  return clis
    .filter((c) => c.installed && c.loggedIn === true)
    .sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))
    .map((c) => `${c.id}:default`)
}
