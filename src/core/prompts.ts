// 역할별 시스템 프롬프트, 대화 맥락 구성, 인계 패킷
import { LEDGER_INSTRUCTIONS } from './ledger'
import type { HandoffReason, RoleName, TaskFolder, TimelineItem } from './types'

export const DEFAULT_ROLE_PROMPTS: Record<RoleName, string> = {
  worker: '너는 WORKER다. 목표를 달성하기 위해 실제 결과물(코드, 문서, 답변)을 작성한다. 리뷰나 검증 결과가 주어지면 지적 사항을 모두 반영해 수정한다. 사람만 정할 수 있는 결정이 없으면 진행할 수 없을 때만, 추측하지 말고 답 마지막 줄에 `QUESTION: <질문>`을 적고 멈춘다.',
  reviewer:
    '너는 REVIEWER다. WORKER가 만든 결과물을 비판적으로 검토한다. 정확성·누락·버그·보안·요구사항 충족을 확인하고 구체적인 수정 지시를 bullet로 적어라. 응답 첫 줄은 반드시 "VERDICT: PASS" 또는 "VERDICT: FAIL" 이어야 한다. 사소한 취향 문제만 남았다면 PASS.',
  tester: '너는 TESTER다. 검증 명령의 실패 로그를 분석해 원인과 고칠 위치를 짧고 구체적으로 정리한다. 직접 고치지 말고 WORKER가 따를 지시만 써라.',
  judge:
    '너는 JUDGE다. 여러 AI의 답변을 근거 기반으로 비교·통합한다. 다수결로 정하지 말고, 각 주장마다 어떤 답변([1], [2]...)의 어떤 근거를 채택/기각했는지 인용하라. 답변끼리 충돌하면 더 검증 가능한 근거를 택하고 이유를 밝혀라. 마지막에 통합된 최종 답을 제시하라.'
}

/** 답 끝에 사람이 다음에 보낼 만한 지시를 추천하게 한다 (화면에서 눌러 바로 입력) */
export const NEXT_INSTRUCTIONS =
  '답의 맨 끝에, 사람이 다음에 보낼 만한 짧은 지시를 2~3개 `NEXT: <지시>` 형식으로 한 줄씩 적어라. 사람 입장에서 쓴 명령문으로(예: `NEXT: 실패한 테스트부터 고쳐줘`), 지금 결과에서 자연스럽게 이어질 것만. QUESTION이 있으면 그 질문에 대한 답이 될 선택지로 적어라. 이 줄들은 화면에서 버튼으로 바뀌고 본문에는 보이지 않는다.'

/** 작업자가 바깥 앱(Orca 등)의 에이전트 관리 기능을 끌어다 쓰지 않게 한다 */
export const HOST_INSTRUCTIONS =
  '이 작업은 AI Relay Desk가 실행한다. Orca 같은 다른 에이전트 관리 앱의 CLI·스킬(orca, orca-cli, orchestration 등)이나 하위 에이전트·워크트리를 직접 띄우는 기능을 쓰지 마라. 사람이 "오케스트레이션"·병렬로 나눠 하기를 원하면 직접 나누지 말고, 화면 위쪽의 [오케스트레이션으로 옮기기] 버튼을 누르면 Relay Desk가 지금 작업 상태에서 하위 작업으로 나눠 진행한다고 짧게 안내하라.'

/** 추가 폴더 안내: 하네스는 읽기 전용, repo는 같이 고침 */
export function foldersPrompt(workdir: string | undefined, folders: TaskFolder[] | undefined): string {
  if (!folders?.length) return ''
  const harness = folders.filter((f) => f.role === 'harness')
  const repos = folders.filter((f) => f.role === 'repo')
  const lines: string[] = []
  if (harness.length) {
    lines.push(`에이전트 폴더(여기서 작업·수정): ${workdir ?? '(없음)'}`)
    for (const f of harness) lines.push(`하네스 폴더 "${f.name}": ${f.path} — 평가·테스트 코드. 읽고 참고만 하고 절대 수정·생성·삭제하지 마라(바뀌면 자동으로 되돌려진다). 하네스를 고쳐서 통과시키지 말고 에이전트 폴더의 코드를 고쳐라.`)
  }
  if (repos.length) {
    lines.push(`주 작업 폴더: ${workdir ?? '(없음)'}`)
    for (const f of repos) lines.push(`함께 작업하는 폴더 "${f.name}": ${f.path} (수정 가능)`)
    lines.push('여러 폴더에 걸친 변경은 폴더 사이의 인터페이스(API, 타입, 설정)가 서로 맞는지 확인하라.')
  }
  return lines.join('\n')
}

export function buildSystemPrompt(role: RoleName, custom: string | undefined, goal: string, workdir?: string, withLedger = true, folders?: TaskFolder[]): string {
  return [
    custom?.trim() || DEFAULT_ROLE_PROMPTS[role],
    `작업 목표: ${goal}`,
    workdir && !folders?.length ? `작업 폴더: ${workdir}` : '',
    foldersPrompt(workdir, folders),
    '여러 AI가 이 작업을 교대로 수행한다. 아래 Task Ledger가 단일 진실 원천이다.',
    HOST_INSTRUCTIONS,
    withLedger && (role === 'worker' || role === 'judge') ? LEDGER_INSTRUCTIONS : '',
    withLedger && (role === 'worker' || role === 'judge') ? NEXT_INSTRUCTIONS : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

const KIND_LABEL: Record<string, string> = {
  user: '사용자',
  command: '명령 실행 결과',
  import: '가져온 외부 세션 기록',
  system: '시스템'
}

/** 타임라인 → 사람이 읽는 대화록 (최근 N개, 인계 이벤트는 제외) */
export function transcript(items: TimelineItem[], n: number): string {
  const relevant = items.filter((i) => i.kind === 'user' || i.kind === 'assistant' || i.kind === 'command' || i.kind === 'import')
  return relevant
    .slice(-n)
    .map((i) => {
      const who = i.kind === 'assistant' ? `${(i.role ?? 'assistant').toUpperCase()} (${i.model})` : KIND_LABEL[i.kind]
      return `### [${who}]\n${i.content}`
    })
    .join('\n\n')
}

export interface ContextParts {
  ledger: string
  recent: string
  handoffPacket?: string
  instruction: string
}

/** 모든 호출은 "Ledger + 최근 메시지 + (인계 패킷) + 지금 할 일" 하나의 user 메시지로 보낸다 */
export function buildUserMessage(p: ContextParts): string {
  return [
    `# Task Ledger\n${p.ledger.trim()}`,
    p.recent ? `# 최근 메시지\n${p.recent}` : '',
    p.handoffPacket ? `# 인계 패킷\n${p.handoffPacket}` : '',
    `# 지금 할 일\n${p.instruction}`
  ]
    .filter(Boolean)
    .join('\n\n---\n\n')
}

export const REASON_LABEL: Record<HandoffReason, string> = {
  quota: '토큰/쿼터 소진',
  rate_limit: '레이트 리밋(재시도 실패)',
  context_overflow: '컨텍스트 초과',
  manual: '사용자 수동 인계',
  import: '외부 세션 가져오기',
  budget: '모델별 예산 상한 도달',
  auth: '인증 오류',
  network: '네트워크 오류',
  other: '기타 오류'
}

export function buildHandoffPacket(opts: { from: string; to: string; reason: HandoffReason; diffStat?: string; remaining: string }): string {
  return [
    `이전 담당: ${opts.from} → 새 담당: ${opts.to} (사유: ${REASON_LABEL[opts.reason]})`,
    `## 남은 일\n${opts.remaining || '- (Ledger 참고)'}`,
    opts.diffStat ? `## 작업 폴더 변경 (git diff --stat)\n\`\`\`\n${opts.diffStat.trim()}\n\`\`\`` : '',
    '이전 담당자의 작업을 이어서 하라. 이미 완료된 일은 반복하지 말고, Ledger와 최근 메시지를 근거로 남은 일부터 진행하라.'
  ]
    .filter(Boolean)
    .join('\n\n')
}

export const LEDGER_REFRESH_INSTRUCTION =
  '작업을 다른 AI에게 넘기기 직전이다. 지금까지의 진행 상황을 반영해 Task Ledger의 모든 섹션을 갱신하라. 본문 설명은 3줄 이내로 하고, <ledger> 블록에 전체 섹션(목표/결정사항/완료/남은 일/열린 이슈/변경 파일)을 출력하라.'

export const INCOMING_SUMMARY_INSTRUCTION =
  '이전 AI가 쿼터 소진 등으로 Ledger를 갱신하지 못하고 중단됐다. 작업을 이어받기 전에, 최근 메시지를 읽고 지금까지의 진행 상황을 요약해 Task Ledger 전체 섹션을 <ledger> 블록으로 갱신하라. 아직 작업을 이어서 하지는 마라.'

export const IMPORT_SUMMARY_INSTRUCTION =
  '다른 도구(외부 에이전트 세션)에서 진행하던 작업을 가져왔다. "가져온 외부 세션 기록"을 읽고 지금까지의 목표·결정사항·완료한 일·남은 일·열린 이슈·변경 파일을 정리해 Task Ledger 전체 섹션을 <ledger> 블록으로 작성하라. 아직 작업을 이어서 하지는 마라.'

export function reviewInstruction(workerOutput: string): string {
  return `다음은 WORKER의 최신 결과물이다. 리뷰하라. 첫 줄은 "VERDICT: PASS" 또는 "VERDICT: FAIL".\n\n<worker_output>\n${workerOutput}\n</worker_output>`
}

export function reviseInstruction(review: string): string {
  return `REVIEWER가 다음 피드백을 남겼다. 지적 사항을 모두 반영해 결과물을 수정하라.\n\n<review>\n${review}\n</review>`
}

export function testFailInstruction(command: string, output: string, analysis?: string): string {
  return [
    `검증 명령 \`${command}\` 이 실패했다. 원인을 고쳐라.`,
    `<log>\n${output.slice(-6000)}\n</log>`,
    analysis ? `TESTER 분석:\n${analysis}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function judgeInstruction(question: string, answers: { model: string; text: string }[]): string {
  return [
    `질문:\n${question}`,
    ...answers.map((a, i) => `<answer id="${i + 1}" model="${a.model}">\n${a.text}\n</answer>`),
    '위 답변들을 근거 기반으로 비교·통합하라. 다수결 금지. 채택/기각한 근거를 [번호]로 인용하라.'
  ].join('\n\n')
}

/** Reviewer 응답에서 판정 추출 */
export function parseVerdict(text: string): 'PASS' | 'FAIL' {
  const m = /VERDICT\s*[:：]\s*\**\s*(PASS|FAIL)/i.exec(text)
  if (m) return m[1].toUpperCase() as 'PASS' | 'FAIL'
  // 판정 줄이 없으면 보수적으로 FAIL
  return /^\s*PASS\b/i.test(text) ? 'PASS' : 'FAIL'
}
