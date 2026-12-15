// Relay 안의 터미널: node-pty로 로그인 셸을 띄우고 렌더러(xterm)와 입출력을 주고받는다.
// 터미널은 앱이 켜져 있는 동안 유지되고, 화면을 다시 열면 최근 출력(스크롤백)부터 이어서 보여 준다.
import { BrowserWindow } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import * as pty from 'node-pty'

export interface TermInfo {
  id: string
  title: string
  cwd: string
  /** 시작할 때 실행한 명령 (없으면 빈 셸) */
  command?: string
  alive: boolean
  exitCode?: number
  createdAt: number
}

const SCROLLBACK = 400_000
// 셸에 입력으로 넣을 명령에는 줄바꿈·제어 문자를 허용하지 않는다 (끝의 Enter는 이쪽에서 붙임)
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/

interface Term {
  info: TermInfo
  p: pty.IPty
  buf: string
  /** 마지막 출력 시각 (조용해질 때까지 기다리기용) */
  lastData: number
}

const isDir = (p?: string) => {
  try {
    return !!p && existsSync(p) && statSync(p).isDirectory()
  } catch {
    return false
  }
}

export class PtyHost {
  private terms = new Map<string, Term>()
  private seq = 0
  /** 모든 터미널에 넣을 환경 변수 (relay CLI 설정 위치 등) */
  extraEnv: Record<string, string> = {}

  /** 읽기용: 색·커서 제어 문자를 뺀 최근 출력 N줄 */
  read(id: string, lines = 50): string {
    const t = this.terms.get(id)
    if (!t) throw new Error('터미널이 없습니다.')
    const plain = t.buf
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b[@-Z\\-_]/g, '')
      .replace(/\r(?!\n)/g, '\n')
    return plain.split('\n').slice(-Math.max(1, Math.min(2000, lines))).join('\n')
  }

  /** 출력이 idleMs 동안 없을 때까지(또는 종료·시간 초과) 기다린다 */
  async waitIdle(id: string, idleMs = 2000, timeoutMs = 120_000): Promise<{ idle: boolean; alive: boolean }> {
    const t = this.terms.get(id)
    if (!t) throw new Error('터미널이 없습니다.')
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
      if (!t.info.alive) return { idle: true, alive: false }
      if (Date.now() - t.lastData >= idleMs) return { idle: true, alive: true }
      await new Promise((r) => setTimeout(r, Math.min(250, idleMs)))
    }
    return { idle: false, alive: t.info.alive }
  }

  private broadcast(channel: string, payload: unknown): void {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload)
  }

  /** 새 터미널. cwd가 없으면 홈 폴더. command가 있으면 셸이 뜬 뒤 입력해서 실행 */
  create(opts: { cwd?: string; command?: string; title?: string; cols?: number; rows?: number; env?: Record<string, string> }): TermInfo {
    const cwd = isDir(opts.cwd) ? opts.cwd! : homedir()
    const command = opts.command?.trim()
    if (command && CONTROL_CHARS.test(command)) throw new Error('명령에 제어 문자가 있어 실행할 수 없습니다.')
    const shell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh'
    const id = `t${++this.seq}`
    const p = pty.spawn(shell, ['-l'], {
      name: 'xterm-256color',
      cols: Math.max(20, Math.min(500, opts.cols ?? 100)),
      rows: Math.max(5, Math.min(200, opts.rows ?? 30)),
      cwd,
      env: { ...(process.env as Record<string, string>), ...(opts.env ?? {}), ...this.extraEnv, RELAY_TERM_ID: id, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'RelayDesk' }
    })
    const info: TermInfo = { id, title: opts.title?.trim() || (command ? command.split(/\s+/).slice(0, 2).join(' ') : basename(cwd) || '~'), cwd, command, alive: true, createdAt: Date.now() }
    const t: Term = { info, p, buf: '', lastData: Date.now() }
    this.terms.set(id, t)
    p.onData((d) => {
      t.lastData = Date.now()
      t.buf = (t.buf + d).slice(-SCROLLBACK)
      this.broadcast('term:event', { type: 'data', id, data: d })
    })
    p.onExit(({ exitCode }) => {
      t.info.alive = false
      t.info.exitCode = exitCode
      this.broadcast('term:event', { type: 'exit', id, exitCode })
      this.broadcast('term:event', { type: 'list', list: this.list() })
    })
    if (command) p.write(command + '\r')
    this.broadcast('term:event', { type: 'list', list: this.list() })
    return { ...info }
  }

  /** 살아 있는 터미널의 셸 pid (포트 감지용) */
  pids(): { id: string; pid: number }[] {
    return [...this.terms.values()].filter((t) => t.info.alive).map((t) => ({ id: t.info.id, pid: t.p.pid }))
  }

  list(): TermInfo[] {
    return [...this.terms.values()].map((t) => ({ ...t.info })).sort((a, b) => a.createdAt - b.createdAt)
  }

  buffer(id: string): string {
    return this.terms.get(id)?.buf ?? ''
  }

  write(id: string, data: string): void {
    const t = this.terms.get(id)
    if (t?.info.alive && typeof data === 'string') t.p.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const t = this.terms.get(id)
    if (!t?.info.alive) return
    const c = Math.max(20, Math.min(500, Math.floor(cols)))
    const r = Math.max(5, Math.min(200, Math.floor(rows)))
    if (t.p.cols === c && t.p.rows === r) return
    try {
      t.p.resize(c, r)
    } catch {
      /* 이미 종료됨 */
    }
  }

  rename(id: string, title: string): void {
    const t = this.terms.get(id)
    if (t) t.info.title = String(title).slice(0, 80) || t.info.title
    this.broadcast('term:event', { type: 'list', list: this.list() })
  }

  /** 닫기: 살아 있으면 종료하고 목록에서 뺀다 */
  close(id: string): void {
    const t = this.terms.get(id)
    if (!t) return
    if (t.info.alive)
      try {
        t.p.kill()
      } catch {
        /* 무시 */
      }
    this.terms.delete(id)
    this.broadcast('term:event', { type: 'list', list: this.list() })
  }

  /** 새 터미널을 만들고 렌더러에 "이 터미널을 보여 줘"를 알린다 */
  open(opts: { cwd?: string; command?: string; title?: string; env?: Record<string, string> }): TermInfo {
    const info = this.create(opts)
    this.broadcast('term:event', { type: 'open', id: info.id })
    return info
  }

  dispose(): void {
    for (const id of [...this.terms.keys()]) this.close(id)
  }
}
