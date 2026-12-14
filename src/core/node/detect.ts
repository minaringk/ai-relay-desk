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
