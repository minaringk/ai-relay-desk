// 오케스트레이션 엔진: Relay / Cross-check / Tester loop / Panel + 자동 인계(Handoff)
// Electron·Node 의존 없음 — 모든 외부 동작은 EngineDeps로 주입 (테스트에서 MockProvider로 검증)
import { isHandoffKind } from './errors'
import { appendToSection, applyLedgerUpdate, emptyLedger, parseLedger } from './ledger'
import { stripAnsi } from './markdown'
import { estimateCost, type PriceTable } from './pricing'
import {
  buildHandoffPacket,
  buildSystemPrompt,
  buildUserMessage,
  IMPORT_SUMMARY_INSTRUCTION,
  INCOMING_SUMMARY_INSTRUCTION,
  judgeInstruction,
  LEDGER_REFRESH_INSTRUCTION,
  parseVerdict,
  REASON_LABEL,
  reviewInstruction,
  reviseInstruction,
  testFailInstruction,
  transcript
} from './prompts'
import type { Store } from './store'
import {
  parseModelRef,
  type HandoffReason,
  type PendingHandoff,
  type Provider,
  type ProviderError,
  type RoleName,
  type Settings,
  type Task,
  type TaskConfig,
  type TimelineItem,
  type Attachment,
  type ActivityEntry,
  type TaskFolder,
  type TimelineKind,
  type OrchState,
  type WorktreeInfo
} from './types'

export type EngineEvent =
  | { type: 'item'; item: TimelineItem }
  | { type: 'item-update'; taskId: string; itemId: string; content?: string; meta?: Record<string, unknown> }
  /** offset = 이 조각 앞까지의 글자 수 (화면이 중간 조각을 놓쳤는지 알아보는 용) */
  | { type: 'delta'; taskId: string; itemId: string; delta: string; offset: number }
  | { type: 'task'; task: Task }
  /** 실행 중에 미리 보내 둔 지시 대기열 */
  | { type: 'queue'; taskId: string; queue: string[] }

export interface CommandResult {
  code: number
  output: string
}

export interface EngineDeps {
  store: Store
  getProvider(providerId: string): Provider | undefined
  getSettings(): Settings
  getPrices(): PriceTable
  emit(ev: EngineEvent): void
  /** 셸 명령 실행 승인 요청 (UI 대화상자) */
  approveCommand(req: { taskId: string; command: string; cwd: string }): Promise<boolean>
  /** 작업 폴더 안에서 명령 실행 (env: 추가 환경 변수) */
  runCommand(command: string, cwd: string, signal: AbortSignal, env?: Record<string, string>): Promise<CommandResult>
  /** 하네스(읽기 전용) 폴더 지키기: 호출 전 상태 저장 → 호출 뒤 바뀐 곳 되돌리기 */
  folderGuard?: {
    snapshot(dir: string): Promise<unknown>
    check(snap: unknown): Promise<{ changed: string[]; restored: string[]; kept: string[] }>
  }
  /** 작업 폴더의 `git diff --stat` (git 저장소가 아니면 빈 문자열) */
  gitDiffStat(cwd: string, base?: string): Promise<string>
  sleep?(ms: number, signal: AbortSignal): Promise<void>
  /** 쿼터 그룹 (기본: providerId). agy처럼 모델군별 한도가 있는 프로바이더용 */
  quotaGroupOf?(ref: string): string
  /** 이 작업의 첨부 파일 폴더 (CLI가 작업 폴더 밖에서 읽을 수 있게) */
  attachmentDirs?(taskId: string): string[] | undefined
  newId?(): string
  now?(): number
}

export class StopError extends Error {}
export class ChainExhaustedError extends Error {}
export class CallFailedError extends Error {
  constructor(public readonly error: ProviderError, public readonly model: string) {
    super(`${model}: [${error.kind}] ${error.message}`)
  }
}

interface RunState {
  abort: AbortController
  callAbort?: AbortController
  /** 현재 진행 중인 호출의 역할 */
  callRoleName?: RoleName
  manualHandoff?: RoleName
  /** 사람이 고른 넘길 모델 (체인 위치). 없으면 다음 모델 */
  manualTarget?: number
  /** 컨텍스트 초과 시 줄어드는 최근 메시지 수 */
  recentN: number
}

interface InvokeResult {
  ok: boolean
  text: string
  model: string
  error?: ProviderError
  itemId: string
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(t)
      resolve()
    })
  })

/**
 * 모델 답 끝부분의 "QUESTION: …" / "질문: …" 줄 → 사람에게 묻는 질문.
 * 코드 블록 안의 줄은 무시하고, 마지막 10줄 안에 있는 것만 본다 (본문 중간의 예시와 헷갈리지 않게).
 */
export function extractQuestion(text: string): string | undefined {
  const lines = text.replace(/```[\s\S]*?```/g, '').trimEnd().split('\n').slice(-10)
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*(?:\*\*)?(?:QUESTION|질문)(?:\*\*)?\s*[:：]\s*(.+)$/i.exec(lines[i])
    if (m) {
      const rest = [m[1], ...lines.slice(i + 1)].join('\n').trim()
      return rest.slice(0, 2000) || undefined
    }
  }
  return undefined
}

/** 답에서 "NOTE: …" / "공유: …" 줄 → 다른 작업자에게 알릴 메모 (코드 블록 안은 무시) */
export function extractNotes(text: string): string[] {
  return text
    .replace(/```[\s\S]*?```/g, '')
    .split('\n')
    .map((l) => /^\s*(?:[-*]\s*)?(?:\*\*)?(?:NOTE|공유)(?:\*\*)?\s*[:：]\s*(.+)$/i.exec(l)?.[1]?.trim())
    .filter((x): x is string => !!x)
    .map((x) => x.slice(0, 500))
    .slice(0, 5)
}

/**
 * 답의 "NEXT: …" 줄 → 사람이 다음에 보낼 만한 지시 추천 (Codex처럼 입력창 위에 띄움).
 * 본문에서는 빼고 돌려준다. 코드 블록 안의 줄은 건드리지 않는다.
 */
export function extractSuggestions(text: string): { text: string; suggestions: string[] } {
  const suggestions: string[] = []
  let inCode = false
  const kept = text.split('\n').filter((l) => {
    if (/^\s*```/.test(l)) inCode = !inCode
    if (inCode) return true
    const m = /^\s*(?:[-*]\s*)?(?:\*\*)?NEXT(?:\*\*)?\s*[:：]\s*(.+)$/i.exec(l)
    if (!m) return true
    const v = m[1].replace(/^["'`“]|["'`”]$/g, '').trim()
    if (v && suggestions.length < 4 && !suggestions.includes(v)) suggestions.push(v.slice(0, 160))
    return false
  })
  return { text: suggestions.length ? kept.join('\n').trimEnd() : text, suggestions }
}

interface QueueItem {
  text: string
  attachments?: Attachment[]
}

/** 첨부 파일 안내 (프롬프트에 붙임) */
export function attachmentsPrompt(atts: Attachment[]): string {
  const kb = (n: number) => (n < 1024 ? `${n}B` : `${Math.round(n / 1024)}KB`)
  const lines = ['# 첨부 파일 (사용자가 붙임 — 필요하면 경로에서 직접 읽어라. 이미지는 이미지로 열어 봐라)']
  for (const a of atts) {
    lines.push(`- ${a.name} (${a.mime}, ${kb(a.size)}): ${a.path}`)
    if (a.text !== undefined) lines.push('```', a.text.slice(0, 100_000), '```')
  }
  return lines.join('\n')
}

export function chainFor(config: TaskConfig, role: RoleName): string[] {
  return config.roles[role]?.chain.filter(Boolean) ?? []
}

/**
 * 작업 설정 검증. errors는 실행 불가, warnings는 안내만.
 * 모델 조합은 자유: 같은 프로바이더의 다른 모델, 같은 모델을 여러 역할에 쓰는 것 모두 허용한다.
 */
export function validateTaskConfig(config: TaskConfig, workdir: string | undefined): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  const worker = chainFor(config, 'worker')
  if (config.flow !== 'panel' && !worker.length) errors.push('Worker 모델을 하나 이상 선택하세요.')
  if (config.flow === 'crosscheck') {
    const reviewer = chainFor(config, 'reviewer')
    if (!reviewer.length) errors.push('Cross-check에는 Reviewer 모델이 필요합니다.')
  }
  if (config.flow === 'tester') {
    if (!workdir) errors.push('Tester loop에는 작업 폴더가 필요합니다.')
    if (!config.verifyCommand?.trim()) errors.push('Tester loop에는 검증 명령이 필요합니다.')
  }
  if (config.flow === 'panel') {
    if ((config.panelModels?.length ?? 0) < 2) errors.push('Panel에는 모델이 2개 이상 필요합니다.')
    if (!chainFor(config, 'judge').length) errors.push('Panel에는 Judge 모델이 필요합니다.')
  }
  return { errors, warnings }
}

/**
 * 인계 대상 체인 위치 계산. 기본은 바로 다음 칸(같은 프로바이더의 다른 모델도 가능).
 * quota이고 skipSameProvider가 켜져 있으면, 소진된 모델과 같은 "쿼터 그룹"의 연속된 다음 모델들을 건너뛴다.
 * 쿼터 그룹은 기본적으로 프로바이더(계정)이고, agy처럼 모델군별 한도가 따로인 프로바이더는 모델군 단위다.
 */
export function nextChainIndex(
  chain: string[],
  idx: number,
  reason: HandoffReason,
  skipSameProvider: boolean | undefined,
  groupOf: (ref: string) => string = (ref) => parseModelRef(ref).providerId
): { next: number; skipped: string[] } {
  const skipped: string[] = []
  let next = idx + 1
  if (reason === 'quota' && skipSameProvider) {
    const g = groupOf(chain[idx])
    while (next < chain.length && groupOf(chain[next]) === g) skipped.push(chain[next++])
  }
  return { next, skipped }
}

export class Engine {
  private runs = new Map<string, RunState>()
  /** 지금 답을 받는 중인 항목의 최신 본문·진행 기록 (저장은 조금씩 늦으므로 화면 복원은 이걸 씀) */
  private live = new Map<string, { content: string; meta: Record<string, unknown> }>()
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  private readonly newId: () => string
  private readonly now: () => number

  constructor(private deps: EngineDeps) {
    this.sleep = deps.sleep ?? defaultSleep
    this.newId = deps.newId ?? (() => crypto.randomUUID())
    this.now = deps.now ?? (() => Date.now())
  }

  // ---------------- 공개 API ----------------

  createTask(input: { title?: string; goal: string; workdir?: string; worktree?: WorktreeInfo; folders?: TaskFolder[]; parentId?: string; orch?: OrchState; config: TaskConfig }): Task {
    const t: Task = {
      id: this.newId(),
      title: input.title?.trim() || input.goal.trim().split('\n')[0].slice(0, 60),
      goal: input.goal.trim(),
      workdir: input.workdir || undefined,
      worktree: input.worktree,
      folders: input.folders?.length ? input.folders : undefined,
      parentId: input.parentId,
      orch: input.orch,
      config: input.config,
      ledger: emptyLedger(input.goal),
      status: 'idle',
      active: {},
      createdAt: this.now(),
      updatedAt: this.now()
    }
    this.deps.store.createTask(t)
    this.deps.emit({ type: 'task', task: t })
    return t
  }

  /**
   * 외부 도구 세션을 새 Task로 가져온다. 기존 인계 로직을 그대로 쓴다:
   * 가져온 대화 기록을 타임라인에 넣고 "외부 세션 → Worker 주 모델" 인계를 대기시켜 두면,
   * 첫 요청 때 새 모델이 기록을 요약해 Ledger를 만들고(needsSummary) 인계 패킷과 함께 이어서 작업한다.
   */
  importSession(input: {
    title?: string
    goal: string
    workdir?: string
    config: TaskConfig
    /** 표시용 출처 (예: "claude:1234-…") */
    from: string
    /** 가림 처리된 대화 기록 */
    transcript: string
    meta?: Record<string, unknown>
  }): Task {
    const t = this.createTask({ title: input.title, goal: input.goal, workdir: input.workdir, config: input.config })
    const chain = chainFor(input.config, 'worker')
    if (!chain.length) throw new Error('이어받을 Worker 모델을 선택하세요.')
    this.addItem(t.id, 'import', input.transcript, { from: input.from, ...input.meta })
    const pending: PendingHandoff = { from: input.from, to: chain[0], reason: 'import', needsSummary: true }
    this.setTask(t.id, { pending: { worker: pending }, active: { worker: 0 } })
    this.addItem(t.id, 'handoff', `${input.from} → ${chain[0]} · ${REASON_LABEL.import}`, { from: input.from, to: chain[0], reason: 'import', role: 'worker', ledgerUpdatedBy: 'to', skipped: [] })
    return this.mustTask(t.id)
  }

  isRunning(taskId: string): boolean {
    return this.runs.has(taskId)
  }

  private queues = new Map<string, QueueItem[]>()
  /** 즉시 보내기로 지금 차례를 멈추고 새 메시지를 보내는 중 */
  private interrupting = new Set<string>()

  /** 화면 표시용 대기열 (첨부가 있으면 📎 개수) */
  getQueue(taskId: string): string[] {
    return (this.queues.get(taskId) ?? []).map((q) => (q.attachments?.length ? `${q.text} 📎${q.attachments.length}` : q.text))
  }

  private setQueue(taskId: string, q: QueueItem[]): void {
    if (q.length) this.queues.set(taskId, q)
    else this.queues.delete(taskId)
    this.deps.emit({ type: 'queue', taskId, queue: this.getQueue(taskId) })
  }

  /** 실행 중이거나 즉시 보내기로 다음 실행을 준비 중 (오케스트레이터가 끝났는지 볼 때) */
  isBusy(taskId: string): boolean {
    return this.runs.has(taskId) || this.interrupting.has(taskId)
  }

  /**
   * 즉시 보내기: 실행 중이면 지금 차례를 멈추고(지금까지 받은 답은 남김) 이 메시지를 바로 보낸다.
   * 미리 보내 둔 대기열은 그대로 두고, 이 메시지가 끝나면 이어서 보낸다.
   */
  async sendNow(taskId: string, text: string, attachments?: Attachment[]): Promise<void> {
    this.mustTask(taskId)
    if (!text.trim() && !attachments?.length) return
    if (this.runs.has(taskId)) {
      this.interrupting.add(taskId)
      try {
        this.stop(taskId)
        for (let i = 0; i < 600 && this.runs.has(taskId); i++) await new Promise((r) => setTimeout(r, 50))
      } finally {
        this.interrupting.delete(taskId)
      }
    }
    await this.send(taskId, text.trim(), attachments, { interrupted: true })
  }

  /** 대기열의 한 항목을 지금 바로 보내기 (지금 차례를 멈추고) */
  async sendQueuedNow(taskId: string, index: number): Promise<void> {
    const q = [...(this.queues.get(taskId) ?? [])]
    const item = q[index]
    if (!item) return
    q.splice(index, 1)
    this.setQueue(taskId, q)
    await this.sendNow(taskId, item.text, item.attachments)
  }

  /**
   * 지시 보내기. 실행 중이면 대기열에 넣어 두고, 지금 차례가 정상으로 끝나면 순서대로 이어서 보낸다.
   * 실행 중이 아니면 대기열에 남은 것부터(순서 유지) 보낸다. text 없이 부르면 대기열만 이어서 보낸다.
   */
  async submit(taskId: string, text?: string, attachments?: Attachment[]): Promise<void> {
    this.mustTask(taskId)
    const q = [...(this.queues.get(taskId) ?? [])]
    if (text?.trim() || attachments?.length) q.push({ text: text?.trim() ?? '', attachments: attachments?.length ? attachments : undefined })
    if (this.isBusy(taskId) || !q.length) return this.setQueue(taskId, q)
    const next = q.shift()!
    this.setQueue(taskId, q)
    await this.send(taskId, next.text, next.attachments)
  }

  removeQueued(taskId: string, index: number): void {
    const q = [...(this.queues.get(taskId) ?? [])]
    if (index < 0 || index >= q.length) return
    q.splice(index, 1)
    this.setQueue(taskId, q)
  }

  clearQueue(taskId: string): void {
    if (this.queues.has(taskId)) this.setQueue(taskId, [])
  }

  /** 사용자 입력을 받아 작업의 흐름을 실행 */
  async send(taskId: string, text: string, attachments?: Attachment[], opts: { interrupted?: boolean } = {}): Promise<void> {
    if (this.runs.has(taskId)) throw new Error('이미 실행 중인 작업입니다.')
    const task = this.mustTask(taskId)
    const rs: RunState = { abort: new AbortController(), recentN: this.deps.getSettings().handoffRecentMessages || 8 }
    this.runs.set(taskId, rs)
    // 새 메시지는 남아 있던 질문에 대한 답으로 본다
    this.setTask(taskId, { status: 'running', question: undefined })
    const userItem = this.addItem(
      taskId,
      'user',
      text,
      attachments?.length || opts.interrupted ? { ...(attachments?.length ? { attachments: attachments.map(({ text: _t, ...a }) => a) } : {}), ...(opts.interrupted ? { interrupted: true } : {}) } : undefined
    )
    // 첨부 파일: 경로를 알려 주고(CLI 에이전트가 직접 읽음), 작은 텍스트 파일은 내용도 넣는다
    if (attachments?.length) text = `${text}\n\n${attachmentsPrompt(attachments)}`
    // 사람이 남긴 메모가 새로 바뀌었으면 이번 요청에 붙여 전달
    const memo = task.memo
    if (memo?.text.trim() && (!memo.deliveredAt || memo.updatedAt > memo.deliveredAt)) {
      text = `${text}\n\n# 사람이 남긴 작업 메모 (참고해서 진행)\n${memo.text.trim()}`
      this.setTask(taskId, { memo: { ...memo, deliveredAt: this.now() } })
      this.addItem(taskId, 'system', '작업 메모를 작업자에게 전달했습니다.')
    }
    let ok = false
    try {
      switch (task.config.flow) {
        case 'relay':
          await this.callRole(rs, taskId, 'worker', text)
          break
        case 'crosscheck':
          await this.crossCheck(rs, taskId, text)
          break
        case 'tester':
          await this.testerLoop(rs, taskId, text)
          break
        case 'panel':
          await this.panel(rs, taskId, text)
          break
      }
      // 작업자가 사람에게 질문을 남겼으면 표시하고 답을 기다린다
      const q = extractQuestion(this.lastAssistantSince(taskId, userItem))
      this.setTask(taskId, { status: 'done', question: q ? { text: q, at: this.now() } : undefined })
      ok = true
    } catch (e) {
      if (e instanceof StopError) {
        this.addItem(taskId, 'system', this.interrupting.has(taskId) ? '즉시 보내기: 지금 차례를 멈추고 새 메시지를 보냅니다.' : e.message || '중지됨')
        this.setTask(taskId, { status: 'stopped' })
      } else {
        this.addItem(taskId, 'error', e instanceof Error ? e.message : String(e))
        this.setTask(taskId, { status: 'error' })
      }
    } finally {
      this.runs.delete(taskId)
    }
    // 정상 완료일 때만 대기열을 이어서 보낸다 (중지·오류면 대기열을 남겨 두고 사용자가 정한다)
    if (ok && this.queues.get(taskId)?.length) await this.submit(taskId)
  }

  stop(taskId: string): void {
    const rs = this.runs.get(taskId)
    if (!rs) return
    rs.abort.abort()
    rs.callAbort?.abort()
  }

  /**
   * 사용자 수동 인계. target이 있으면 체인의 그 모델로(이미 지나간 모델로 되돌아가기도 가능), 없으면 다음 모델로.
   * 실행 중이면 현재 호출을 끊고 그 모델이 이어받는다.
   */
  async requestHandoff(taskId: string, role: RoleName = 'worker', target?: number): Promise<void> {
    const task = this.mustTask(taskId)
    const chain = chainFor(task.config, role)
    if (target !== undefined) {
      if (!Number.isInteger(target) || target < 0 || target >= chain.length) throw new Error('체인에 없는 모델입니다.')
      if (target === (task.active[role] ?? 0)) return
    }
    const rs = this.runs.get(taskId)
    if (rs) {
      rs.manualHandoff = role
      rs.manualTarget = target
      // 해당 역할이 지금 호출 중이면 끊고 즉시 인계, 아니면 그 역할의 다음 호출 직전에 인계
      if (rs.callRoleName === role) rs.callAbort?.abort()
      return
    }
    const temp: RunState = { abort: new AbortController(), recentN: this.deps.getSettings().handoffRecentMessages || 8 }
    this.runs.set(taskId, temp)
    try {
      await this.handoff(temp, taskId, role, 'manual', target)
    } catch (e) {
      this.addItem(taskId, 'error', e instanceof Error ? e.message : String(e))
    } finally {
      this.runs.delete(taskId)
    }
  }

  // ---------------- 흐름 ----------------

  private async crossCheck(rs: RunState, taskId: string, text: string): Promise<void> {
    const maxRounds = this.mustTask(taskId).config.maxRounds ?? 3
    let out = await this.callRole(rs, taskId, 'worker', text)
    for (let round = 1; round <= maxRounds; round++) {
      const review = await this.callRole(rs, taskId, 'reviewer', reviewInstruction(out.text))
      const verdict = parseVerdict(review.text)
      this.updateItemMeta(taskId, review.itemId, { verdict, round })
      if (verdict === 'PASS') {
        this.addItem(taskId, 'system', `Reviewer PASS (${round}회차) — 교차 검증 완료`, { verdict, round })
        return
      }
      if (round === maxRounds) {
        this.addItem(taskId, 'system', `최대 ${maxRounds}회 리뷰 후에도 PASS 받지 못함. 남은 지적 사항을 확인하세요.`, { verdict, round })
        return
      }
      out = await this.callRole(rs, taskId, 'worker', reviseInstruction(review.text))
    }
  }

  private async testerLoop(rs: RunState, taskId: string, text: string): Promise<void> {
    const task = this.mustTask(taskId)
    const { verifyCommand, maxRounds = 3 } = task.config
    if (!task.workdir || !verifyCommand) throw new Error('Tester loop에는 작업 폴더와 검증 명령이 필요합니다.')
    await this.callRole(rs, taskId, 'worker', text)
    for (let round = 1; round <= maxRounds; round++) {
      const res = await this.runVerify(rs, taskId, task.workdir, verifyCommand)
      if (res.code === 0) {
        this.addItem(taskId, 'system', `검증 통과 (${round}회차): \`${verifyCommand}\``, { verdict: 'PASS', round })
        this.setLedger(taskId, appendToSection(this.mustTask(taskId).ledger, '완료', `- 검증 통과: \`${verifyCommand}\``))
        return
      }
      if (round === maxRounds) {
        this.addItem(taskId, 'system', `최대 ${maxRounds}회 시도 후에도 검증 실패.`, { verdict: 'FAIL', round })
        this.setLedger(taskId, appendToSection(this.mustTask(taskId).ledger, '열린 이슈', `- 검증 실패 지속: \`${verifyCommand}\``))
        return
      }
      let analysis: string | undefined
      if (chainFor(this.mustTask(taskId).config, 'tester').length) {
        analysis = (await this.callRole(rs, taskId, 'tester', `검증 명령 \`${verifyCommand}\` 실패 로그를 분석하라.\n<log>\n${res.output.slice(-6000)}\n</log>`)).text
      }
      await this.callRole(rs, taskId, 'worker', testFailInstruction(verifyCommand, res.output, analysis))
    }
  }

  /** 하네스 폴더가 호출 중에 바뀌었으면 되돌리고 알린다 */
  private async checkHarness(taskId: string, harness: TaskFolder[], snaps: unknown[], guard: NonNullable<EngineDeps['folderGuard']>): Promise<void> {
    for (let i = 0; i < harness.length; i++) {
      if (!snaps[i]) continue
      const r = await guard.check(snaps[i]).catch(() => undefined)
      if (!r?.changed.length) continue
      const list = (xs: string[]) => xs.slice(0, 8).map((x) => `\`${x}\``).join(', ') + (xs.length > 8 ? ` 외 ${xs.length - 8}개` : '')
      const parts = [`⚠ 하네스 폴더 ${harness[i].name}가 바뀌었습니다 (읽기 전용).`]
      if (r.restored.length) parts.push(`되돌림: ${list(r.restored)}`)
      if (r.kept.length) parts.push(`되돌리지 못함(원래 고치던 파일이거나 git이 아님): ${list(r.kept)}`)
      this.addItem(taskId, 'system', parts.join(' '), { harness: harness[i].path, ...r })
      this.setLedger(taskId, appendToSection(this.mustTask(taskId).ledger, '열린 이슈', `- 하네스 폴더(${harness[i].name})는 수정 금지: ${r.changed.slice(0, 5).join(', ')}${r.restored.length ? ' (되돌림)' : ''}`))
    }
  }

  private async runVerify(rs: RunState, taskId: string, cwd: string, command: string): Promise<{ code: number; output: string }> {
    // 하네스가 있으면 검증은 하네스 폴더에서, 에이전트 폴더 경로를 환경 변수로 넘긴다
    const task = this.mustTask(taskId)
    const harnessDir = task.folders?.find((f) => f.role === 'harness')?.path
    const runCwd = harnessDir ?? cwd
    const env: Record<string, string> = { RELAY_AGENT_DIR: cwd }
    if (harnessDir) env.RELAY_HARNESS_DIR = harnessDir
    ;(task.folders ?? []).filter((f) => f.role === 'repo').forEach((f, i) => (env[`RELAY_DIR_${i + 1}`] = f.path))
    const settings = this.deps.getSettings()
    const approved = settings.autoApproveCommands || (await this.deps.approveCommand({ taskId, command, cwd: runCwd }))
    if (!approved) throw new StopError(`명령 실행이 거부되어 중지했습니다: ${command}`)
    if (rs.abort.signal.aborted) throw new StopError('중지됨')
    const itemId = this.addItem(taskId, 'command', `$ ${command}\n(실행 중…)`, { command, cwd: runCwd })
    const raw = await this.deps.runCommand(command, runCwd, rs.abort.signal, env)
    // 색 코드는 화면·모델 프롬프트 모두에 쓸모없고 토큰만 차지한다
    const res = { ...raw, output: stripAnsi(raw.output) }
    if (rs.abort.signal.aborted) throw new StopError('중지됨')
    this.updateItem(taskId, itemId, `$ ${command}\n(exit ${res.code})\n${res.output.slice(-8000)}`, { command, cwd: runCwd, code: res.code })
    return res
  }

  private async panel(rs: RunState, taskId: string, text: string): Promise<void> {
    const models = this.mustTask(taskId).config.panelModels ?? []
    const results = await Promise.all(
      models.map((ref) => this.invoke(rs, taskId, 'worker', ref, text, { panel: true }))
    )
    if (rs.abort.signal.aborted) throw new StopError('중지됨')
    const ok = results.filter((r) => r.ok)
    if (!ok.length) throw new Error('Panel의 모든 모델이 실패했습니다.')
    if (ok.length < results.length) {
      this.addItem(taskId, 'system', `Panel: ${results.length}개 중 ${ok.length}개 응답 성공. 실패한 모델은 판정에서 제외합니다.`)
    }
    await this.callRole(rs, taskId, 'judge', judgeInstruction(text, ok.map((r) => ({ model: r.model, text: r.text }))))
  }

  // ---------------- 역할 호출 + 인계 ----------------

  /** 역할의 폴백 체인을 따라 호출. 인계 트리거가 발생하면 다음 모델로 넘긴다. */
  private async callRole(rs: RunState, taskId: string, role: RoleName, instruction: string): Promise<InvokeResult> {
    const settings = this.deps.getSettings()
    let retries = 0
    while (true) {
      if (rs.abort.signal.aborted) throw new StopError('중지됨')
      const task = this.mustTask(taskId)
      const chain = chainFor(task.config, role)
      const idx = task.active[role] ?? 0
      if (!chain.length) throw new Error(`${role} 역할에 모델이 지정되지 않았습니다.`)
      if (idx >= chain.length) throw new ChainExhaustedError(`${role} 폴백 체인이 모두 소진되었습니다.`)
      const ref = chain[idx]

      if (rs.manualHandoff === role) {
        rs.manualHandoff = undefined
        const target = rs.manualTarget
        rs.manualTarget = undefined
        await this.handoff(rs, taskId, role, 'manual', target)
        continue
      }
      this.checkTaskBudget(task)
      if (this.modelOverBudget(task, ref)) {
        await this.handoff(rs, taskId, role, 'budget')
        continue
      }

      // 인계 직후라면: (필요 시) 새 모델이 요약부터 → 인계 패킷과 함께 이어서
      let packet: string | undefined
      const pending = task.pending?.[role]
      if (pending && pending.to === ref) {
        if (pending.needsSummary) {
          const sum = await this.invoke(rs, taskId, role, ref, pending.reason === 'import' ? IMPORT_SUMMARY_INSTRUCTION : INCOMING_SUMMARY_INSTRUCTION, {
            ledgerRefresh: true,
            // 가져온 기록은 한 항목이지만 그 뒤 메시지까지 포함되도록 넉넉히
            recentN: pending.reason === 'import' ? Math.max(rs.recentN, 4) : undefined
          })
          if (!sum.ok && this.handleCallError(rs, sum.error!) === 'handoff') {
            await this.handoff(rs, taskId, role, sum.error!.kind)
            continue
          }
          if (sum.ok) {
            const cur = this.mustTask(taskId)
            this.setTask(taskId, { pending: { ...cur.pending, [role]: { ...pending, needsSummary: false } } })
          }
        }
        const fresh = this.mustTask(taskId)
        const diffStat = fresh.workdir ? await this.deps.gitDiffStat(fresh.worktree?.path ?? fresh.workdir, fresh.worktree?.baseCommit).catch(() => '') : ''
        packet = buildHandoffPacket({
          from: pending.from,
          to: ref,
          reason: pending.reason,
          diffStat,
          remaining: parseLedger(fresh.ledger)['남은 일']
        })
      }

      const r = await this.invoke(rs, taskId, role, ref, instruction, { packet })
      if (r.ok) {
        if (pending) this.clearPending(taskId, role)
        return r
      }
      if (rs.manualHandoff === role) {
        rs.manualHandoff = undefined
        const target = rs.manualTarget
        rs.manualTarget = undefined
        await this.handoff(rs, taskId, role, 'manual', target)
        continue
      }
      const action = this.handleCallError(rs, r.error!)
      if (action === 'stop') throw new StopError('중지됨')
      if (action === 'retry' && retries < settings.rateLimitRetries) {
        retries++
        const wait = Math.min(r.error!.retryAfterMs ?? 1000 * 2 ** (retries - 1), 30_000)
        this.addItem(taskId, 'system', `${ref}: ${REASON_LABEL[r.error!.kind]} — ${Math.round(wait / 1000)}초 후 재시도 (${retries}/${settings.rateLimitRetries})`)
        await this.sleep(wait, rs.abort.signal)
        continue
      }
      if (action === 'handoff' || (action === 'retry' && r.error!.kind === 'rate_limit')) {
        retries = 0
        await this.handoff(rs, taskId, role, r.error!.kind)
        continue
      }
      throw new CallFailedError(r.error!, ref)
    }
  }

  private handleCallError(rs: RunState, err: ProviderError): 'stop' | 'retry' | 'handoff' | 'fail' {
    if (rs.abort.signal.aborted) return 'stop'
    if (err.kind === 'rate_limit' || err.kind === 'network') return 'retry'
    if (isHandoffKind(err.kind)) {
      if (err.kind === 'context_overflow') rs.recentN = Math.max(2, Math.floor(rs.recentN / 2))
      return 'handoff'
    }
    return 'fail'
  }

  /** 다음 모델로 인계. 가능하면 현재 모델이 먼저 Ledger를 갱신한다. */
  private async handoff(rs: RunState, taskId: string, role: RoleName, reason: HandoffReason, target?: number): Promise<void> {
    const task = this.mustTask(taskId)
    const chain = chainFor(task.config, role)
    const idx = task.active[role] ?? 0
    const from = chain[idx]
    const { next, skipped } =
      target !== undefined && target >= 0 && target < chain.length ? { next: target, skipped: [] as string[] } : nextChainIndex(chain, idx, reason, this.deps.getSettings().skipSameProviderOnQuota, this.deps.quotaGroupOf)
    const to = chain[next]
    const skipNote = skipped.length ? ` (같은 프로바이더라 건너뜀: ${skipped.join(', ')})` : ''
    if (!to) {
      this.addItem(taskId, 'handoff', `${from} → (없음): ${REASON_LABEL[reason]} — 넘겨받을 모델이 없습니다.${skipNote}`, { from, to: null, reason, role, skipped })
      throw new ChainExhaustedError(`${role} 폴백 체인이 모두 소진되었습니다 (마지막 사유: ${REASON_LABEL[reason]}${skipNote}).`)
    }
    // 쿼터 소진·레이트 리밋이면 현재 모델은 호출 불가 → 다음 모델이 요약부터
    let refreshed = false
    // (체인을 다 쓴 뒤 되돌아가는 경우처럼) 넘겨주는 모델이 없으면 정리 없이 새 모델이 요약부터
    if (from && (reason === 'manual' || reason === 'budget' || reason === 'context_overflow')) {
      const r = await this.invoke(rs, taskId, role, from, LEDGER_REFRESH_INSTRUCTION, {
        ledgerRefresh: true,
        recentN: reason === 'context_overflow' ? 2 : undefined
      })
      refreshed = r.ok
    }
    const pending: PendingHandoff = { from: from ?? '(없음)', to, reason, needsSummary: !refreshed }
    this.setTask(taskId, {
      active: { ...this.mustTask(taskId).active, [role]: next },
      pending: { ...this.mustTask(taskId).pending, [role]: pending }
    })
    this.addItem(taskId, 'handoff', `${from} → ${to} · ${REASON_LABEL[reason]}${skipNote}`, {
      from,
      to,
      reason,
      role,
      skipped,
      ledgerUpdatedBy: refreshed ? 'from' : 'to'
    })
  }

  private clearPending(taskId: string, role: RoleName): void {
    const t = this.mustTask(taskId)
    if (!t.pending?.[role]) return
    const pending = { ...t.pending }
    delete pending[role]
    this.setTask(taskId, { pending })
  }

  /** 모델 1회 호출: 프롬프트 구성 → 스트리밍 → 사용량 기록 → Ledger 반영 */
  private async invoke(
    rs: RunState,
    taskId: string,
    role: RoleName,
    ref: string,
    instruction: string,
    opts: { packet?: string; ledgerRefresh?: boolean; panel?: boolean; recentN?: number } = {}
  ): Promise<InvokeResult> {
    const task = this.mustTask(taskId)
    const { providerId, model } = parseModelRef(ref)
    const provider = this.deps.getProvider(providerId)
    const meta: Record<string, unknown> = {}
    if (opts.ledgerRefresh) meta.ledgerRefresh = true
    if (opts.panel) meta.panel = true
    if (opts.packet) meta.handoffPacket = true
    const itemId = this.addItem(taskId, 'assistant', '', { ...meta, streaming: true }, { model: ref, role })
    if (!provider) {
      const error: ProviderError = { kind: 'auth', message: `프로바이더 '${providerId}'를 사용할 수 없습니다 (비활성/키 없음/미설치).` }
      this.updateItem(taskId, itemId, `(실패) ${error.message}`, { ...meta, error })
      return { ok: false, text: '', model: ref, error, itemId }
    }
    const roleCfg = task.config.roles[role]
    const system = buildSystemPrompt(role, roleCfg?.systemPrompt, task.goal, task.workdir, !opts.panel, task.folders)
    const content = buildUserMessage({
      ledger: task.ledger,
      recent: transcript(
        this.deps.store.listItems(taskId).filter((i) => i.id !== itemId),
        opts.recentN ?? rs.recentN
      ),
      handoffPacket: opts.packet,
      instruction
    })
    const callAbort = new AbortController()
    const onParentAbort = () => callAbort.abort()
    rs.abort.signal.addEventListener('abort', onParentAbort)
    if (!opts.panel) {
      rs.callAbort = callAbort
      rs.callRoleName = role
    }
    // 추가 폴더: 하네스는 읽기만(호출 전후 비교해 되돌림), repo는 같이 고침
    const harness = (task.folders ?? []).filter((f) => f.role === 'harness')
    const repos = (task.folders ?? []).filter((f) => f.role === 'repo')
    const guard = this.deps.folderGuard
    const snaps = guard && harness.length ? await Promise.all(harness.map((f) => guard.snapshot(f.path).catch(() => undefined))) : []
    let streamed = ''
    // 받는 중인 글·도구 진행 기록: 메모리에 최신본을 두고(화면 복원용), 저장은 0.7초에 한 번 (마지막 조각도 타이머로 저장)
    const live = { content: '', meta: { ...meta, streaming: true } as Record<string, unknown> }
    this.live.set(itemId, live)
    // 작업 과정: 도구를 쓰기 전에 한 말(혼잣말)과 도구 사용 기록. 본문에는 마지막 도구 사용 뒤의 글(최종 답)만 둔다
    const activity: ActivityEntry[] = []
    let seg = ''
    let savedAt = 0
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    const save = () => {
      saveTimer = undefined
      savedAt = this.now()
      this.deps.store.updateItem(itemId, { content: live.content, meta: live.meta })
    }
    const scheduleSave = () => {
      if (saveTimer) return
      const wait = 700 - (this.now() - savedAt)
      if (wait <= 0) save()
      else saveTimer = setTimeout(save, wait)
    }
    const result = await provider
      .run(
        {
          model,
          system,
          messages: [{ role: 'user', content }],
          cwd: task.workdir,
          extraDirs: [...harness.map((f) => f.path), ...(this.deps.attachmentDirs?.(taskId) ?? [])],
          writeDirs: repos.map((f) => f.path)
        },
        (e) => {
          if (e.type === 'text') {
            const offset = seg.length
            streamed += e.delta
            seg += e.delta
            live.content = seg
            this.deps.emit({ type: 'delta', taskId, itemId, delta: e.delta, offset })
          } else {
            // 도구를 쓰기 시작했으면 지금까지의 글은 최종 답이 아니라 과정 설명 → 작업 과정으로 옮긴다
            if (seg.trim()) activity.push({ k: 'say', t: seg.trim().slice(0, 4000) })
            seg = ''
            const msg = e.message.trim()
            const last = activity[activity.length - 1]
            if (msg && !(last?.k === 'tool' && last.t === msg)) activity.push({ k: 'tool', t: msg })
            if (activity.length > 200) activity.splice(0, activity.length - 200)
            live.content = ''
            live.meta = { ...meta, streaming: true, status: e.message, activity: [...activity] }
            this.deps.emit({ type: 'item-update', taskId, itemId, content: '', meta: live.meta })
          }
          scheduleSave()
        },
        callAbort.signal
      )
      .catch((e: unknown) => ({
        text: streamed,
        usage: { input: 0, output: 0 },
        stopReason: 'error',
        error: { kind: 'other' as const, message: e instanceof Error ? e.message : String(e) }
      }))
      .finally(() => {
        if (saveTimer) clearTimeout(saveTimer)
      })
    if (activity.length) meta.activity = activity
    const toolUsed = activity.length > 0
    if (guard) await this.checkHarness(taskId, harness, snaps, guard)
    rs.abort.signal.removeEventListener('abort', onParentAbort)
    if (rs.callAbort === callAbort) {
      rs.callAbort = undefined
      rs.callRoleName = undefined
    }

    if (result.usage.input || result.usage.output) {
      this.deps.store.addUsage({ id: this.newId(), taskId, model: ref, input: result.usage.input, output: result.usage.output, createdAt: this.now() })
    }
    const usage = result.usage
    if (result.error) {
      const partial = result.text || streamed
      // 앞선 혼잣말은 작업 과정에 있으니 본문에는 마지막 도구 사용 뒤의 글만
      const shownPartial = toolUsed ? seg.trim() : partial
      // 사람이 멈춘 것(중지·즉시 보내기)은 오류가 아니라 중단으로 표시
      if (callAbort.signal.aborted) this.updateItem(taskId, itemId, `${shownPartial ? shownPartial + '\n\n' : ''}⏹ 중단됨`, { ...meta, stopped: true, usage })
      else this.updateItem(taskId, itemId, `${shownPartial ? shownPartial + '\n\n' : ''}(실패) [${result.error.kind}] ${result.error.message}`, { ...meta, error: result.error, usage })
      return { ok: false, text: partial, model: ref, error: result.error, itemId }
    }
    const { text: rawText, ledger } = applyLedgerUpdate(this.mustTask(taskId).ledger, result.text)
    // 다음 지시 추천(NEXT: 줄)은 본문에서 빼서 따로 둔다
    const { text, suggestions } = extractSuggestions(rawText)
    if (suggestions.length) meta.suggestions = suggestions
    // 본문(최종 답): 도구를 썼다면 마지막 도구 사용 뒤의 글. 그런 글이 없으면 전체
    const shown = (toolUsed && seg.trim() && extractSuggestions(applyLedgerUpdate('', seg).text).text.trim()) || text
    if (ledger) this.setLedger(taskId, ledger)
    else if (role === 'worker' && !opts.panel && !opts.ledgerRefresh) {
      const summary = shown.trim().split('\n').find((l) => l.trim())?.slice(0, 80) ?? '(빈 응답)'
      this.setLedger(taskId, appendToSection(this.mustTask(taskId).ledger, '완료', `- ${ref}: ${summary} (자동 기록)`))
    }
    this.updateItem(taskId, itemId, shown, { ...meta, usage, ledgerUpdated: !!ledger })
    return { ok: true, text, model: ref, itemId }
  }

  // ---------------- 예산 ----------------

  private checkTaskBudget(task: Task): void {
    const { taskMaxTokens, taskMaxUsd } = this.deps.getSettings().budget
    if (!taskMaxTokens && !taskMaxUsd) return
    const usage = this.deps.store.listUsage({ taskId: task.id })
    const tokens = usage.reduce((s, u) => s + u.input + u.output, 0)
    const prices = this.deps.getPrices()
    const usd = usage.reduce((s, u) => s + estimateCost(prices, u.model, u.input, u.output), 0)
    if (taskMaxTokens && tokens >= taskMaxTokens) throw new StopError(`작업 토큰 예산 상한(${taskMaxTokens.toLocaleString()})에 도달해 중지했습니다.`)
    if (taskMaxUsd && usd >= taskMaxUsd) throw new StopError(`작업 비용 예산 상한($${taskMaxUsd})에 도달해 중지했습니다.`)
  }

  private modelOverBudget(task: Task, ref: string): boolean {
    const cap = this.deps.getSettings().budget.perModelMaxTokens
    if (!cap) return false
    const used = this.deps.store.listUsage({ taskId: task.id }).filter((u) => u.model === ref).reduce((s, u) => s + u.input + u.output, 0)
    return used >= cap
  }

  // ---------------- 저장/이벤트 헬퍼 ----------------

  private mustTask(id: string): Task {
    const t = this.deps.store.getTask(id)
    if (!t) throw new Error(`작업을 찾을 수 없습니다: ${id}`)
    return t
  }

  /** 이번 실행(userItem 이후)에서 나온 마지막 모델 답 */
  private lastAssistantSince(taskId: string, userItemId: string): string {
    const items = this.deps.store.listItems(taskId)
    const i = items.findIndex((x) => x.id === userItemId)
    return items.slice(i + 1).filter((x) => x.kind === 'assistant' && x.content).slice(-1)[0]?.content ?? ''
  }

  /** 바깥(오케스트레이터 등)에서 작업 필드를 바꾸고 화면에 알린다 */
  patchTask(id: string, patch: Partial<Omit<Task, 'id'>>): Task {
    const t = this.deps.store.updateTask(id, patch)
    this.deps.emit({ type: 'task', task: t })
    return t
  }

  /**
   * 역할의 모델 체인 고치기 (모델 추가·빼기·순서). 지금 답하는 모델은 그대로 두고 위치만 맞춘다.
   * 실행 중이면 지금 모델 앞쪽은 건드릴 수 없다 (진행 중인 호출과 어긋나지 않게).
   */
  setChain(taskId: string, role: RoleName, chain: string[]): Task {
    const t = this.mustTask(taskId)
    const clean = chain.map((x) => String(x).trim()).filter(Boolean)
    if (!clean.length) throw new Error('모델이 하나 이상 있어야 합니다.')
    const cur = chainFor(t.config, role)
    const idx = t.active[role] ?? 0
    const activeRef = cur[idx]
    let nextIdx = activeRef ? clean.indexOf(activeRef) : -1
    if (activeRef && nextIdx < 0) {
      if (this.runs.has(taskId)) throw new Error('지금 답하는 모델은 실행 중에 뺄 수 없습니다. 다른 모델로 넘긴 뒤 빼세요.')
      nextIdx = Math.min(idx, clean.length - 1)
    }
    if (nextIdx < 0) nextIdx = Math.min(idx, clean.length - 1)
    const roles = { ...t.config.roles, [role]: { ...t.config.roles[role], chain: clean } }
    return this.patchTask(taskId, { config: { ...t.config, roles }, active: { ...t.active, [role]: nextIdx } })
  }

  /** 바깥에서 타임라인에 시스템 알림 한 줄 남기기 */
  note(taskId: string, text: string, meta?: Record<string, unknown>): void {
    this.addItem(taskId, 'system', text, meta)
  }

  getTask(id: string): Task | undefined {
    return this.deps.store.getTask(id)
  }

  /** 타임라인: 저장본 위에 받는 중인 답의 최신 내용을 덮어 준다 (화면을 나갔다 와도 보던 그대로) */
  listItems(taskId: string): TimelineItem[] {
    const items = this.deps.store.listItems(taskId)
    if (!this.live.size) return items
    return items.map((i) => {
      const l = this.live.get(i.id)
      return l ? { ...i, content: l.content, meta: l.meta } : i
    })
  }

  private setTask(id: string, patch: Partial<Omit<Task, 'id'>>): void {
    const t = this.deps.store.updateTask(id, patch)
    this.deps.emit({ type: 'task', task: t })
  }

  private setLedger(id: string, ledger: string): void {
    this.setTask(id, { ledger })
  }

  private addItem(
    taskId: string,
    kind: TimelineKind,
    content: string,
    meta?: Record<string, unknown>,
    extra?: { model?: string; role?: RoleName }
  ): string {
    const item: TimelineItem = { id: this.newId(), taskId, kind, content, meta, createdAt: this.now(), ...extra }
    this.deps.store.addItem(item)
    this.deps.emit({ type: 'item', item })
    return item.id
  }

  private updateItem(taskId: string, itemId: string, content: string, meta?: Record<string, unknown>): void {
    this.deps.store.updateItem(itemId, { content, meta })
    // 최종본이 저장됐으니 받는 중 상태는 버린다
    this.live.delete(itemId)
    this.deps.emit({ type: 'item-update', taskId, itemId, content, meta })
  }

  private updateItemMeta(taskId: string, itemId: string, extra: Record<string, unknown>): void {
    const item = this.deps.store.listItems(taskId).find((i) => i.id === itemId)
    const meta = { ...(item?.meta ?? {}), ...extra }
    this.deps.store.updateItem(itemId, { meta })
    this.deps.emit({ type: 'item-update', taskId, itemId, meta })
  }
}
