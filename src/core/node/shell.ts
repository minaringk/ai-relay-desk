// 작업 폴더 안에서만 셸 명령 실행 + git diff --stat
import { cleanEnv } from './env'
import { execFile, spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { CommandResult } from '../engine'

/** cwd가 workdir 내부(또는 동일)인지 — 심볼릭 링크까지 풀어서 확인 */
export function isInside(workdir: string, cwd: string): boolean {
  try {
    const root = realpathSync(resolve(workdir))
    const target = realpathSync(resolve(workdir, cwd))
    const rel = relative(root, target)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  } catch {
    return false
  }
}

const MAX_OUTPUT = 200_000

export function runInWorkdir(command: string, cwd: string, workdir: string, signal: AbortSignal, timeoutMs = 10 * 60_000, extraEnv: Record<string, string> = {}): Promise<CommandResult> {
  if (!isInside(workdir, cwd)) return Promise.resolve({ code: -1, output: `거부: ${cwd} 는 작업 폴더(${workdir}) 밖입니다.` })
  return new Promise((resolvePromise) => {
    let output = ''
    const child = spawn('/bin/zsh', ['-lc', command], {
      cwd,
      env: { ...cleanEnv(), CI: '1', FORCE_COLOR: '0', ...extraEnv },
      signal,
      timeout: timeoutMs
    })
    const onData = (d: Buffer) => {
      output += d.toString()
      if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT)
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('error', (e) => resolvePromise({ code: -1, output: output + '\n' + String(e) }))
    child.on('close', (code, sig) => resolvePromise({ code: code ?? (sig ? 128 : -1), output: sig ? `${output}\n(종료 신호: ${sig})` : output }))
  })
}

export function gitDiffStat(cwd: string): Promise<string> {
  return new Promise((r) => {
    execFile('git', ['diff', '--stat', 'HEAD'], { cwd, timeout: 10_000 }, (err, stdout) => {
      if (err) {
        // 커밋이 없는 저장소 등 — 작업 트리 기준으로 재시도
        execFile('git', ['status', '--short'], { cwd, timeout: 10_000 }, (e2, out2) => r(e2 ? '' : out2.trim()))
        return
      }
      r(stdout.trim())
    })
  })
}
