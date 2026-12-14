// "원래 도구에서 열기"용 명령 조립 (순수 함수 — 실행은 메인 프로세스에서 osascript로)
import type { ExplorerItem } from './types'

export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
const appleScriptString = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
const SAFE_ID = /^[A-Za-z0-9._:-]+$/
// C0 제어 문자, DEL, C1 제어 문자
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/

/** 해당 도구에서 세션을 다시 여는 셸 명령. 지원하지 않으면 undefined */
export function resumeCommand(item: ExplorerItem): string | undefined {
  if (item.kind !== 'session') return undefined
  if (!SAFE_ID.test(item.nativeId)) throw new Error('잘못된 세션 id')
  switch (item.source) {
    case 'claude':
      return `claude --resume ${shellQuote(item.nativeId)}`
    case 'codex':
      return `codex resume ${shellQuote(item.nativeId)}`
    case 'gemini':
      // gemini --resume 은 "latest" 또는 목록 번호만 받는다 → 목록을 보여주고 안내
      return `gemini --list-sessions; echo; echo ${shellQuote(`이어서 하려면: gemini --resume <번호>  (세션 ${item.nativeId.slice(0, 8)})`)}`
    default:
      return undefined
  }
}

/** cwd로 이동해 command를 실행하는 터미널 창을 여는 AppleScript */
export function terminalScript(app: 'Terminal' | 'iTerm', cwd: string, command: string): string {
  // iTerm의 write text는 키 입력처럼 전달되므로 제어 문자(Ctrl-C, Ctrl-U, 줄바꿈 등)가 있으면
  // 따옴표를 벗어날 수 있다. 경로·명령에 제어 문자가 있으면 거부한다.
  if (CONTROL_CHARS.test(cwd) || CONTROL_CHARS.test(command)) throw new Error('경로나 명령에 제어 문자가 있어 터미널에서 열 수 없습니다.')
  const line = appleScriptString(`cd ${shellQuote(cwd)}${command ? ` && ${command}` : ''}`)
  return app === 'iTerm'
    ? `tell application "iTerm"\nactivate\nset w to (create window with default profile)\ntell current session of w to write text "${line}"\nend tell`
    : `tell application "Terminal"\nactivate\ndo script "${line}"\nend tell`
}
