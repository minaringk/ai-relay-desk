import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { resumeCommand, shellQuote, terminalScript } from './open'
import type { ExplorerItem } from './types'

const item = (source: ExplorerItem['source'], nativeId: string, kind: ExplorerItem['kind'] = 'session'): ExplorerItem => ({ id: `${source}:${nativeId}`, source, kind, nativeId, models: [] })

describe('원래 도구에서 열기 — 명령 조립', () => {
  it('도구별 resume 명령', () => {
    expect(resumeCommand(item('claude', 'abc-123'))).toBe(`claude --resume 'abc-123'`)
    expect(resumeCommand(item('codex', '019a-xyz'))).toBe(`codex resume '019a-xyz'`)
    expect(resumeCommand(item('gemini', 'aaaa1111-2222'))).toContain('gemini --list-sessions')
    expect(resumeCommand(item('git', '/x', 'worktree'))).toBeUndefined()
  })

  it('이상한 세션 id는 거부 (명령 주입 방지)', () => {
    expect(() => resumeCommand(item('claude', 'x; rm -rf ~'))).toThrow()
    expect(() => resumeCommand(item('codex', '$(whoami)'))).toThrow()
  })

  it('경로의 따옴표·공백·역슬래시가 셸과 AppleScript 양쪽에서 안전하게 이스케이프된다', () => {
    const cwd = `/Users/dev/it's "my" dir\\x`
    // 셸 단계: zsh가 그대로 같은 문자열로 해석
    expect(execFileSync('/bin/zsh', ['-c', `printf %s ${shellQuote(cwd)}`]).toString()).toBe(cwd)
    // AppleScript 단계: osacompile 없이 osascript로 문자열 리터럴만 평가해 왕복 확인
    const script = terminalScript('Terminal', cwd, `claude --resume 'abc'`)
    const literal = /do script "((?:[^"\\]|\\.)*)"/.exec(script)![1]
    const back = execFileSync('osascript', ['-e', `return "${literal}"`]).toString().replace(/\n$/, '')
    expect(back).toBe(`cd ${shellQuote(cwd)} && claude --resume 'abc'`)
    expect(terminalScript('iTerm', '/a', '')).toContain('create window with default profile')
  })

  it('경로·명령에 제어 문자가 있으면 거부 (iTerm write text 탈출 방지)', () => {
    for (const bad of ['/tmp/a\u0003b', '/tmp/a\u0015b', '/tmp/a\nb', '/tmp/a\rb', '/tmp/a\u001bb', '/tmp/a\u007fb', '/tmp/a\u009bb']) {
      expect(() => terminalScript('iTerm', bad, '')).toThrow(/제어 문자/)
      expect(() => terminalScript('Terminal', bad, '')).toThrow(/제어 문자/)
    }
    expect(() => terminalScript('iTerm', '/tmp/ok', 'echo a\u0003')).toThrow(/제어 문자/)
    // 한글·공백·따옴표 같은 일반 문자는 그대로 허용
    expect(terminalScript('iTerm', `/Users/dev/내 폴더/it's`, `claude --resume 'abc'`)).toContain('write text')
  })
})
