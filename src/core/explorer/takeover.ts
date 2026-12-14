// "이 세션 이어받기": 외부 세션 대화 → 새 Task에 넣을 기록(가림 처리, 길이 제한)
import { redactSecrets } from './redact'
import { SOURCE_LABEL, type ExplorerItem, type ExplorerMessage } from './types'

const ROLE: Record<ExplorerMessage['role'], string> = { user: '사용자', assistant: 'AI', tool: '도구', system: '시스템' }

/** 최근 메시지부터 거꾸로 채워 maxChars 안에 들어가게 만든다. 도구 메시지는 짧게 줄인다. */
export function buildImportTranscript(item: ExplorerItem, messages: ExplorerMessage[], maxChars = 40_000): string {
  const header = [
    `출처: ${SOURCE_LABEL[item.source]} ${item.kind === 'agent' ? '에이전트' : '세션'} ${item.nativeId}`,
    item.project ? `프로젝트: ${item.project}` : '',
    item.branch ? `브랜치: ${item.branch}` : '',
    item.title ? `제목: ${item.title}` : '',
    item.models.length ? `사용 모델: ${item.models.join(', ')}` : ''
  ]
    .filter(Boolean)
    .join('\n')
  const blocks: string[] = []
  let size = header.length
  let omitted = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    let text = m.text.trim()
    if (!text) continue
    if (m.role === 'tool') text = text.length > 200 ? text.slice(0, 200) + '…' : text
    else if (text.length > 6000) text = text.slice(0, 3000) + '\n…(중략)…\n' + text.slice(-2500)
    const block = `[${ROLE[m.role]}${m.model ? ` · ${m.model}` : ''}]\n${text}`
    if (size + block.length > maxChars && blocks.length) {
      omitted = i + 1
      break
    }
    blocks.unshift(block)
    size += block.length + 2
  }
  const body = (omitted ? `(앞부분 메시지 ${omitted}개 생략)\n\n` : '') + blocks.join('\n\n')
  return redactSecrets(`${header}\n\n${body}`)
}

/** 가져올 수 있는 항목인지 (대화가 있는 세션·에이전트) */
export function canTakeOver(item: ExplorerItem): boolean {
  return item.kind === 'session' || item.kind === 'agent'
}
