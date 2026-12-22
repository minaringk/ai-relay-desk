// 오케스트레이션: 큰 목표 → (계획 모델) 하위 작업 계획 → 사람이 확인·승인 → 하위 작업마다 통합 브랜치에서
// 워크트리를 따로 만들어 병렬 실행 → 끝나면 통합 브랜치에 합침(의존하는 작업은 앞 작업이 합쳐진 뒤 시작)
// → 충돌·실패는 사람이 결정(다시 / 건너뛰기 / 직접 해결) → 모두 끝나면 통합 워크트리를 원본에 합치는 것은 사람이.
// git·파일 작업은 deps로 주입한다 (테스트는 실제 git 임시 저장소 + Mock 모델).
import { extractNotes, type Engine } from './engine'
import { parseVerdict } from './prompts'
import type { OrchState, OrchSubtask, SubtaskFlow, Task, TaskConfig, TimelineItem, WorktreeInfo } from './types'

export interface OrchDeps {
  engine: Engine
  /** 통합 워크트리(부모)에서 하위 작업용 워크트리를 만든다 */
  createChildWorktree(parent: Task, title: string): Promise<{ info: WorktreeInfo; workdir: string }>
  /** 변경을 모두 커밋 (바뀐 게 없으면 undefined) */
  commitAll(dir: string, message: string): Promise<string | undefined>
  /** 하위 브랜치를 통합 브랜치에 합친다 (child.repo = 통합 워크트리) */
  merge(child: WorktreeInfo, message: string): Promise<{ ok: true } | { ok: false; conflicts: string[]; message: string }>
  /** 하위 워크트리 폴더 정리 (브랜치는 남김) */
  removeWorktree(info: WorktreeInfo, deleteBranch: boolean): Promise<void>
  /** 계획 단계에서 통합 워크트리를 깨끗하게 (계획 모델이 실수로 고친 것 되돌리기) */
  resetClean(dir: string): Promise<void>
  /** 작업 타임라인의 마지막 모델 답 (계획 JSON 읽기용) */
  lastAssistantText(taskId: string): string | undefined
  /** 통합 워크트리의 기준 대비 바뀐 파일 요약 (최종 검증 프롬프트용) */
  diffStat?(dir: string, base: string): Promise<string>
  /** 작업 타임라인의 모델 답들 (공유 메모 읽기용) */
  assistantItems(taskId: string): { id: string; content: string }[]
}

export const MAX_SUBTASKS = 8

export function planPrompt(goal: string, maxParallel: number): string {
  return [
    'ORCHESTRATION PLANNER',
    '너는 계획만 세운다. 파일을 고치거나 명령을 실행하지 말고, 필요하면 저장소를 읽기만 해라.',
    `아래 목표를 서로 독립적으로 진행할 수 있는 하위 작업 2~${MAX_SUBTASKS}개로 나눠라. 하위 작업은 각자 다른 git 워크트리에서 최대 ${maxParallel}개가 동시에 실행되고, 끝나면 하나의 통합 브랜치로 합쳐진다.`,
    '- 같은 파일을 여러 하위 작업이 고치지 않게 나눠라 (합칠 때 충돌함). 꼭 필요하면 dependsOn으로 순서를 정해라.',
    '- instructions는 그 하위 작업만 보고도 혼자 끝낼 수 있게 구체적으로 써라 (고칠 파일, 완료 기준).',
    '- key는 짧은 영문 소문자(a-z0-9-).',
    '',
    '마지막에 아래 형식의 JSON 코드 블록 하나만 출력해라:',
    '```json',
    '{"subtasks":[{"key":"api","title":"짧은 제목","instructions":"구체적인 지시","dependsOn":[]}]}',
    '```',
    '',
    '# 목표',
    goal
  ].join('\n')
}

/** 이미 진행 중인 작업을 오케스트레이션으로 옮길 때의 목표·모델: 원래 목표 + 지금까지의 진행(Ledger) + 사람이 보낸 지시 */
export function orchFromTask(task: Task, items: TimelineItem[]): { title: string; goal: string; plannerChain: string[]; workerChain: string[]; reviewerChain: string[] } {
  const roles = task.config.roles
  const workerChain = (roles.worker?.chain?.length ? roles.worker.chain : task.config.panelModels ?? []).filter(Boolean)
  const plannerChain = (roles.judge?.chain?.length ? roles.judge.chain : workerChain).filter(Boolean)
  const reviewerChain = (roles.reviewer?.chain ?? []).filter(Boolean)
  const asks = items
    .filter((i) => i.kind === 'user' && i.content.trim() && !/오케스트레이션|orchestrat/i.test(i.content))
    .slice(-6)
    .map((i) => `- ${i.content.trim().replace(/\s+/g, ' ').slice(0, 600)}`)
  // Ledger를 쓰지 않는 흐름(Panel 등)은 진행 내용이 답에만 있다 → 마지막 답 몇 개를 같이 넘긴다
  const answers = items
    .filter((i) => i.kind === 'assistant' && i.content.trim())
    .slice(-2)
    .map((i) => `## ${i.model ?? '답'}\n${i.content.trim().slice(0, 4000)}`)
  const goal = [
    task.goal.trim(),
    '',
    `(작업 "${task.title}"을 이어받는다. 저장소는 그 작업의 현재 상태에서 시작하며, 이미 한 일은 다시 하지 말고 남은 일을 나눠라.)`,
    task.ledger.trim() ? `\n# 지금까지의 진행 (Task Ledger)\n${task.ledger.trim().slice(0, 6000)}` : '',
    asks.length ? `\n# 사람이 보낸 지시\n${asks.join('\n')}` : '',
    answers.length ? `\n# 최근 답 (참고)\n${answers.join('\n\n')}` : ''
  ]
    .filter((x) => x !== undefined)
    .join('\n')
    .trim()
  return { title: task.title, goal, plannerChain, workerChain, reviewerChain }
}

/** 계획 모델 답에서 하위 작업 목록 읽기. 의존 관계 오류·순환은 고치거나 거부 */
export function parsePlan(text: string): { subtasks: OrchSubtask[] } | { error: string } {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1])
  const candidates = [...blocks.reverse(), text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]
  for (const c of candidates) {
    let j: unknown
    try {
      j = JSON.parse(c.trim())
    } catch {
      continue
    }
    const list = (j as { subtasks?: unknown })?.subtasks
    if (!Array.isArray(list) || !list.length) continue
    const seen = new Set<string>()
    const subtasks: OrchSubtask[] = []
    for (const [i, raw] of list.slice(0, MAX_SUBTASKS).entries()) {
      const r = (raw ?? {}) as Record<string, unknown>
      let key = String(r.key ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24) || `t${i + 1}`
      while (seen.has(key)) key += '-2'
      seen.add(key)
      const title = String(r.title ?? '').trim().slice(0, 80)
      const instructions = String(r.instructions ?? '').trim()
      if (!title || !instructions) continue
      subtasks.push({ key, title, instructions, dependsOn: Array.isArray(r.dependsOn) ? r.dependsOn.map(String) : [], status: 'waiting' })
    }
    const keys = new Set(subtasks.map((s) => s.key))
    for (const s of subtasks) s.dependsOn = [...new Set(s.dependsOn.filter((d) => keys.has(d) && d !== s.key))]
    if (!subtasks.length) return { error: '하위 작업에 제목이나 지시가 없습니다.' }
    const cyc = findCycle(subtasks)
    if (cyc) return { error: `의존 관계가 순환합니다: ${cyc.join(' → ')}` }
    return { subtasks }
  }
  return { error: '계획 JSON을 찾지 못했습니다.' }
}

export function findCycle(subtasks: Pick<OrchSubtask, 'key' | 'dependsOn'>[]): string[] | undefined {
  const by = new Map(subtasks.map((s) => [s.key, s]))
  const state = new Map<string, 1 | 2>()
  const path: string[] = []
  const visit = (k: string): string[] | undefined => {
    if (state.get(k) === 2) return undefined
    if (state.get(k) === 1) return [...path.slice(path.indexOf(k)), k]
    state.set(k, 1)
    path.push(k)
    for (const d of by.get(k)?.dependsOn ?? []) {
      const c = visit(d)
      if (c) return c
    }
    path.pop()
    state.set(k, 2)
    return undefined
  }
  for (const s of subtasks) {
    const c = visit(s.key)
    if (c) return c
  }
  return undefined
}

export function childPrompt(parent: Task, s: OrchSubtask, depResults: { title: string; summary: string }[] = []): string {
  const others = (parent.orch?.subtasks ?? []).filter((x) => x.key !== s.key).map((x) => `- ${x.title}`)
  return [
    `큰 목표 중 하위 작업 하나를 맡았다. 이 하위 작업만 끝내라.`,
    '',
    `# 큰 목표\n${parent.goal}`,
    '',
    `# 네 하위 작업: ${s.title}\n${s.instructions}`,
    others.length ? `\n# 다른 하위 작업 (다른 작업자가 다른 브랜치에서 동시에 진행 — 이 범위는 건드리지 마라)\n${others.join('\n')}` : '',
    // 공유 메모판 (다른 작업자·사람이 남긴 알림)
    parent.orch?.board?.length ? `\n# 공유 메모판\n${parent.orch.board.slice(-10).map((b) => `- [${b.from}] ${b.text}`).join('\n')}` : '',
    // 먼저 끝나 이미 합쳐진 작업들의 결과 요약 (이 작업은 그 결과 위에서 시작한다)
    depResults.length ? `\n# 먼저 끝난 작업의 결과 (이미 이 브랜치에 들어와 있음)\n${depResults.map((d) => `## ${d.title}\n${d.summary}`).join('\n\n')}` : '',
    '',
    '끝나면 무엇을 바꿨는지와 확인한 방법을 짧게 정리해라. 커밋은 하지 않아도 된다(앱이 커밋해서 합친다).',
    '사람만 정할 수 있는 결정이 없어 진행할 수 없으면, 추측하지 말고 답 마지막 줄에 `QUESTION: <질문>`을 적고 멈춰라. 답을 받으면 이어서 한다.',
    '다른 작업자가 알아야 할 것(바꾼 함수 이름·인터페이스, 새로 만든 공용 파일 등)이 있으면 `NOTE: <내용>` 줄로 남겨라. 동시에 일하는 작업자에게 전달된다.'
  ].join('\n')
}

/** 하위 작업의 흐름 → 작업 설정. tester는 검증 명령, crosscheck는 리뷰 모델이 없으면 relay로 */
export function subtaskFlowOf(o: OrchState, s?: Pick<OrchSubtask, 'flow'>): SubtaskFlow {
  const f = s?.flow ?? o.subtaskFlow ?? (o.verifyCommand?.trim() ? 'tester' : 'relay')
  if (f === 'tester' && !o.verifyCommand?.trim()) return 'relay'
  if (f === 'crosscheck' && !o.reviewerChain?.filter(Boolean).length) return 'relay'
  return f
}

export function subtaskConfig(o: OrchState, s?: Pick<OrchSubtask, 'flow'>): TaskConfig {
  const worker = { chain: o.workerChain }
  switch (subtaskFlowOf(o, s)) {
    case 'tester':
      return { flow: 'tester', verifyCommand: o.verifyCommand!.trim(), maxRounds: 3, roles: { worker } }
    case 'crosscheck':
      return { flow: 'crosscheck', maxRounds: 3, roles: { worker, reviewer: { chain: o.reviewerChain!.filter(Boolean) } } }
    default:
      return { flow: 'relay', roles: { worker } }
  }
}

export function finalReviewPrompt(parent: Task, diffStat: string): string {
  const subs = (parent.orch?.subtasks ?? []).filter((s) => s.status === 'merged').map((s) => `- ${s.title}`)
  return [
    'ORCHESTRATION FINAL REVIEW',
    '너는 REVIEWER다. 여러 작업자가 나눠서 만든 결과가 하나의 통합 브랜치에 합쳐졌다. 이 폴더(통합 워크트리)의 파일을 읽고 목표가 제대로 이뤄졌는지 검토해라.',
    '파일을 고치지 말고 읽기만 해라. 필요하면 git diff로 바뀐 내용을 봐라.',
    '확인할 것: 요구사항 누락, 하위 작업끼리 맞지 않는 부분(이름·인터페이스 불일치, 중복), 버그, 테스트·문서 누락.',
    '응답 첫 줄은 반드시 "VERDICT: PASS" 또는 "VERDICT: FAIL". FAIL이면 고칠 것을 구체적인 bullet로 적어라(이 목록이 그대로 수정 작업 지시가 된다). 사소한 취향 문제만 남았다면 PASS.',
    '',
    `# 목표\n${parent.goal}`,
    subs.length ? `\n# 합쳐진 하위 작업\n${subs.join('\n')}` : '',
    diffStat ? `\n# 바뀐 파일 (기준 대비)\n${diffStat}` : ''
  ].join('\n')
}

/**
 * 오케스트레이션 진행기. 상태는 부모 Task.orch에 저장되고, 메서드는 사람의 결정·하위 작업 완료 때 불린다.
 * 같은 부모에 대한 작업은 순서대로 처리한다(잠금).
 */
export class Orchestrator {
  private locks = new Map<string, Promise<unknown>>()
  constructor(private d: OrchDeps) {}

  private lock<T>(id: string, f: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(f)
    this.locks.set(id, next)
    return next
  }

  /** 사람이 하위 작업에 '즉시 보내기'로 끼어들었으면 그 실행까지 끝날 때를 기다린다 */
  private async whenIdle(taskId: string): Promise<void> {
    await new Promise((r) => setTimeout(r, 20))
    while (this.d.engine.isBusy(taskId)) await new Promise((r) => setTimeout(r, 200))
  }

  private get(id: string): Task & { orch: OrchState } {
    const t = this.d.engine.getTask(id)
    if (!t?.orch) throw new Error('오케스트레이션 작업이 아닙니다.')
    return t as Task & { orch: OrchState }
  }

  private save(id: string, orch: OrchState): Task {
    return this.d.engine.patchTask(id, { orch })
  }

  private setSub(id: string, key: string, patch: Partial<OrchSubtask>): OrchState {
    const t = this.get(id)
    const orch = { ...t.orch, subtasks: t.orch.subtasks.map((s) => (s.key === key ? { ...s, ...patch } : s)) }
    this.save(id, orch)
    return orch
  }

  /** 1단계: 계획 모델에 계획을 맡긴다 (부모 Task의 Worker = 계획 모델) */
  async plan(id: string): Promise<void> {
    const t = this.get(id)
    this.save(id, { ...t.orch, phase: 'planning', planError: undefined, gate: undefined })
    await this.d.engine.send(id, planPrompt(t.goal, t.orch.maxParallel))
    await this.lock(id, async () => {
      const t2 = this.get(id)
      if (t2.workdir) await this.d.resetClean(t2.worktree?.path ?? t2.workdir).catch(() => undefined)
      const r = parsePlan(this.d.lastAssistantText(id) ?? '')
      if ('error' in r) this.save(id, { ...t2.orch, phase: 'review', planError: t2.status === 'done' ? r.error : `계획 모델 실행이 끝나지 못했습니다 (${t2.status}).`, subtasks: [], gate: { kind: 'plan', message: '계획을 읽지 못했습니다. 다시 계획하거나 직접 하위 작업을 적으세요.' } })
      else this.save(id, { ...t2.orch, phase: 'review', subtasks: r.subtasks, gate: { kind: 'plan', message: '계획을 확인하고 고친 뒤 승인하면 하위 작업이 실행됩니다.' } })
    })
  }

  /** 2단계: 사람이 고친 계획을 승인 → 실행 시작 */
  approve(id: string, subtasks: (Pick<OrchSubtask, 'key' | 'title' | 'instructions' | 'dependsOn'> & { flow?: SubtaskFlow })[]): Promise<void> {
    return this.lock(id, async () => {
      const t = this.get(id)
      if (t.orch.phase !== 'review') throw new Error('지금은 계획을 승인할 단계가 아닙니다.')
      const clean = subtasks
        .map((s, i) => ({ key: String(s.key || `t${i + 1}`).replace(/[^a-z0-9-]/gi, '').toLowerCase() || `t${i + 1}`, title: String(s.title).trim(), instructions: String(s.instructions).trim(), dependsOn: (s.dependsOn ?? []).map(String), status: 'waiting' as const, ...(s.flow && ['relay', 'crosscheck', 'tester'].includes(s.flow) ? { flow: s.flow } : {}) }))
        .filter((s) => s.title && s.instructions)
        .slice(0, MAX_SUBTASKS)
      if (!clean.length) throw new Error('하위 작업이 하나 이상 필요합니다.')
      const keys = new Set(clean.map((s) => s.key))
      if (keys.size !== clean.length) throw new Error('하위 작업 key가 겹칩니다.')
      for (const s of clean) s.dependsOn = s.dependsOn.filter((d) => keys.has(d) && d !== s.key)
      const cyc = findCycle(clean)
      if (cyc) throw new Error(`의존 관계가 순환합니다: ${cyc.join(' → ')}`)
      this.save(id, { ...t.orch, phase: 'running', subtasks: clean, gate: undefined, planError: undefined, review: undefined })
    }).then(() => this.schedule(id))
  }

  /** 시작할 수 있는 하위 작업을 동시 실행 한도까지 시작 */
  schedule(id: string): Promise<void> {
    return this.lock(id, async () => {
      const t = this.get(id)
      if (t.orch.phase !== 'running' && t.orch.phase !== 'gate') return
      // 최종 검증 FAIL을 기다리는 중에는 새로 시작하지 않음 (사람이 수정 작업 추가를 고르면 다시 running)
      if (t.orch.gate?.kind === 'review') return
      const done = new Set(t.orch.subtasks.filter((s) => s.status === 'merged' || s.status === 'skipped').map((s) => s.key))
      let running = t.orch.subtasks.filter((s) => s.status === 'running' || s.status === 'merging').length
      for (const s of t.orch.subtasks) {
        if (running >= t.orch.maxParallel) break
        if (s.status !== 'waiting' || !s.dependsOn.every((d) => done.has(d))) continue
        running++
        await this.start(id, s.key)
      }
      this.updatePhase(id)
    })
  }

  private async start(id: string, key: string): Promise<void> {
    const parent = this.get(id)
    const s = parent.orch.subtasks.find((x) => x.key === key)!
    try {
      const { info, workdir } = await this.d.createChildWorktree(parent, s.title)
      const child = this.d.engine.createTask({
        title: `${parent.title} › ${s.title}`.slice(0, 80),
        goal: s.instructions,
        workdir,
        worktree: info,
        parentId: id,
        config: subtaskConfig(parent.orch, s)
      })
      this.setSub(id, key, { status: 'running', taskId: child.id, note: undefined })
      // 실행은 기다리지 않는다 (병렬). 끝나면 onChildFinished
      const depResults = s.dependsOn
        .map((k) => parent.orch.subtasks.find((x) => x.key === k))
        .filter((x): x is OrchSubtask => !!x?.taskId && x.status === 'merged')
        .map((x) => ({ title: x.title, summary: (this.d.lastAssistantText(x.taskId!) ?? '').slice(0, 1500) }))
      void this.d.engine
        .send(child.id, childPrompt(this.get(id), s, depResults))
        .catch(() => undefined)
        .then(() => this.whenIdle(child.id))
        .then(() => this.onChildFinished(id, key))
    } catch (e) {
      this.setSub(id, key, { status: 'failed', note: `시작 실패: ${(e as Error).message}`.slice(0, 300) })
    }
  }

  /** 공유 메모판에 올리고, 실행 중인 다른 작업자에게 전달 (지금 차례가 끝나면 이어서 받음) */
  private postBoard(id: string, from: string, fromKey: string | undefined, notes: string[]): void {
    if (!notes.length) return
    const t = this.get(id)
    const board = [...(t.orch.board ?? []), ...notes.map((text) => ({ from, text, at: Date.now() }))].slice(-50)
    this.save(id, { ...t.orch, board })
    for (const s of t.orch.subtasks) {
      if (s.key === fromKey || s.status !== 'running' || !s.taskId || !this.d.engine.isRunning(s.taskId)) continue
      void this.d.engine.submit(s.taskId, `# 공유 메모 (${from})\n${notes.map((n) => `- ${n}`).join('\n')}\n\n이 내용을 반영해서 네 하위 작업을 이어서 진행해라. 반영할 게 없으면 짧게 확인만 해라.`).catch(() => undefined)
    }
  }

  /** 사람이 모든 작업자에게 알리기 */
  post(id: string, text: string): Promise<void> {
    return this.lock(id, async () => {
      if (!text.trim()) throw new Error('내용을 입력하세요.')
      this.postBoard(id, '사람', undefined, [text.trim().slice(0, 1000)])
    })
  }

  /** 하위 작업의 새 답에서 NOTE: 줄을 메모판으로 옮긴다 */
  private harvest(id: string, key: string): void {
    const s = this.get(id).orch.subtasks.find((x) => x.key === key)
    if (!s?.taskId) return
    const seen = new Set(s.harvested ?? [])
    const fresh = this.d.assistantItems(s.taskId).filter((i) => !seen.has(i.id))
    if (!fresh.length) return
    this.setSub(id, key, { harvested: [...seen, ...fresh.map((i) => i.id)].slice(-200) })
    this.postBoard(id, s.title, key, fresh.flatMap((i) => extractNotes(i.content)))
  }

  /** 하위 작업 실행이 끝났을 때: 성공이면 커밋해서 통합 브랜치에 합치고 다음 작업을 시작 */
  onChildFinished(id: string, key: string): Promise<void> {
    return this.lock(id, async () => {
      const parent = this.get(id)
      const s = parent.orch.subtasks.find((x) => x.key === key)
      if (!s?.taskId || s.status !== 'running') return
      this.harvest(id, key)
      const child = this.d.engine.getTask(s.taskId)
      if (!child?.worktree) return
      if (child.status !== 'done') {
        this.setSub(id, key, { status: 'failed', note: child.status === 'stopped' ? '중지됨' : '실행 중 오류 (작업을 열어 확인)' })
        return
      }
      // 작업자가 사람에게 질문을 남김 → 답을 기다린다 (합치지 않음)
      if (child.question) {
        this.setSub(id, key, { status: 'asking', note: child.question.text })
        return
      }
      this.setSub(id, key, { status: 'merging' })
      try {
        await this.d.commitAll(child.worktree.path, `orch: ${s.title}`)
        const r = await this.d.merge(child.worktree, `Merge ${child.worktree.branch}: ${s.title}`)
        if (r.ok) {
          this.setSub(id, key, { status: 'merged', note: undefined })
          await this.d.removeWorktree(child.worktree, false).catch(() => undefined)
          this.d.engine.patchTask(child.id, { worktree: { ...child.worktree, removedAt: Date.now(), mergedAt: Date.now() } })
        } else if (/합칠 커밋이 없습니다/.test(r.message)) {
          this.setSub(id, key, { status: 'merged', note: '바뀐 파일 없음' })
          await this.d.removeWorktree(child.worktree, true).catch(() => undefined)
          this.d.engine.patchTask(child.id, { worktree: { ...child.worktree, removedAt: Date.now() } })
        } else this.setSub(id, key, { status: r.conflicts.length ? 'conflict' : 'failed', note: r.message.slice(0, 400) })
      } catch (e) {
        this.setSub(id, key, { status: 'failed', note: `합치기 실패: ${(e as Error).message}`.slice(0, 400) })
      }
    }).then(() => this.schedule(id))
  }

  /** 질문에 답하기: 답을 하위 작업에 보내고 이어서 진행 (끝나면 다시 합치기 단계로) */
  answer(id: string, key: string, text: string): Promise<void> {
    return this.lock(id, async () => {
      const t = this.get(id)
      const s = t.orch.subtasks.find((x) => x.key === key)
      if (!s?.taskId || s.status !== 'asking') throw new Error('답을 기다리는 하위 작업이 아닙니다.')
      if (!text.trim()) throw new Error('답을 입력하세요.')
      this.setSub(id, key, { status: 'running', note: undefined })
      void this.d.engine
        .send(s.taskId, text.trim())
        .catch(() => undefined)
        .then(() => this.whenIdle(s.taskId!))
        .then(() => this.onChildFinished(id, key))
    }).then(() => this.updatePhaseLocked(id))
  }

  private updatePhaseLocked(id: string): Promise<void> {
    return this.lock(id, async () => this.updatePhase(id))
  }

  /** 사람의 결정: 다시(통합 브랜치 최신본에서 새로) / 건너뛰기 / 직접 해결함(통합 워크트리에서 합치고 커밋했음) */
  resolve(id: string, key: string, action: 'retry' | 'skip' | 'resolved'): Promise<void> {
    return this.lock(id, async () => {
      const t = this.get(id)
      const s = t.orch.subtasks.find((x) => x.key === key)
      if (!s) throw new Error('하위 작업이 없습니다.')
      if (s.status === 'running' || s.status === 'merging') throw new Error('실행 중인 하위 작업입니다.')
      if (s.status === 'asking' && action === 'resolved') throw new Error('질문에는 답을 보내세요.')
      const child = s.taskId ? this.d.engine.getTask(s.taskId) : undefined
      if (action === 'skip') this.setSub(id, key, { status: 'skipped', note: '사람이 건너뜀' })
      else if (action === 'resolved') this.setSub(id, key, { status: 'merged', note: '사람이 직접 해결' })
      else {
        if (child?.worktree && !child.worktree.removedAt) {
          await this.d.removeWorktree(child.worktree, true).catch(() => undefined)
          this.d.engine.patchTask(child.id, { worktree: { ...child.worktree, removedAt: Date.now() } })
        }
        this.setSub(id, key, { status: 'waiting', taskId: undefined, note: '다시 시도' })
      }
      const t2 = this.get(id)
      this.save(id, { ...t2.orch, phase: 'running', gate: undefined })
    }).then(() => this.schedule(id))
  }

  /** 전체 중지: 실행 중인 하위 작업을 멈추고 더 시작하지 않는다 */
  stop(id: string): void {
    const t = this.get(id)
    for (const s of t.orch.subtasks) if (s.taskId && s.status === 'running') this.d.engine.stop(s.taskId)
    this.d.engine.stop(id)
    this.save(id, { ...t.orch, phase: 'stopped', gate: undefined })
  }

  /**
   * 앱을 다시 켰을 때: 실행 중이던 하위 작업은 이미 멈췄으므로 실패로 표시하고(사람이 다시/건너뛰기),
   * 계획 중이던 것은 계획 확인 단계로 돌린다.
   */
  recover(ids: string[]): void {
    for (const id of ids) {
      const t = this.d.engine.getTask(id)
      if (!t?.orch) continue
      if (t.orch.phase === 'planning') {
        this.save(id, { ...t.orch, phase: 'review', planError: '앱이 종료되어 계획이 중단됐습니다. 다시 계획하세요.', gate: { kind: 'plan', message: '다시 계획하거나 직접 하위 작업을 적으세요.' } })
        continue
      }
      if (t.orch.phase === 'reviewing') {
        this.save(id, { ...t.orch, phase: 'running', review: { ...t.orch.review!, taskId: undefined, verdict: 'FAIL', text: '앱이 종료되어 최종 검증이 중단됐습니다. 다시 검증하거나 그대로 완료하세요.' } })
        this.updatePhase(id)
        continue
      }
      let changed = false
      const subtasks = t.orch.subtasks.map((s) => {
        if (s.status !== 'running' && s.status !== 'merging') return s
        changed = true
        return { ...s, status: 'failed' as const, note: '앱이 종료되어 중단됐습니다 (다시 시도하거나 건너뛰세요)' }
      })
      if (changed) {
        this.save(id, { ...t.orch, subtasks })
        this.updatePhase(id)
      }
    }
  }

  /** 최종 교차 검증: 리뷰 모델이 통합 워크트리를 읽고 VERDICT를 낸다 (파일은 고치지 않음) */
  private startFinalReview(id: string): Promise<void> {
    return this.lock(id, async () => {
      const t = this.get(id)
      if (t.orch.phase === 'reviewing' || !t.worktree) return
      const round = (t.orch.review?.round ?? 0) + 1
      const stat = (await this.d.diffStat?.(t.worktree.path, t.worktree.baseCommit).catch(() => '')) ?? ''
      const rv = this.d.engine.createTask({
        title: `${t.title} › 최종 교차 검증 ${round}회차`.slice(0, 80),
        goal: '통합본 교차 검증',
        workdir: t.worktree.path,
        parentId: id,
        config: { flow: 'relay', roles: { worker: { chain: t.orch.reviewerChain!.filter(Boolean) } } }
      })
      this.save(id, { ...t.orch, phase: 'reviewing', gate: undefined, review: { round, taskId: rv.id } })
      void this.d.engine
        .send(rv.id, finalReviewPrompt(t, stat))
        .catch(() => undefined)
        .then(() => this.onReviewFinished(id, rv.id))
    })
  }

  private onReviewFinished(id: string, reviewTaskId: string): Promise<void> {
    return this.lock(id, async () => {
      const t = this.get(id)
      if (t.orch.review?.taskId !== reviewTaskId) return
      // 리뷰 모델이 실수로 고친 파일 되돌리기 (통합 워크트리는 앱이 관리)
      if (t.worktree) await this.d.resetClean(t.worktree.path).catch(() => undefined)
      const rv = this.d.engine.getTask(reviewTaskId)
      const text = this.d.lastAssistantText(reviewTaskId) ?? ''
      const verdict = rv?.status === 'done' ? parseVerdict(text) : undefined
      const review = { ...t.orch.review!, taskId: undefined, verdict: verdict ?? 'FAIL', text: verdict ? text.slice(0, 8000) : rv?.status === 'done' ? `리뷰 답에서 VERDICT를 찾지 못했습니다. 다시 검증하거나 그대로 완료하세요.\n\n${text.slice(0, 6000)}` : `리뷰 실행이 끝나지 못했습니다 (${rv?.status ?? '없음'}). 다시 검증하거나 그대로 완료하세요.` }
      this.save(id, { ...t.orch, phase: 'running', review })
      this.updatePhase(id)
    })
  }

  /** 최종 검증 FAIL 뒤 사람의 결정: 지적 사항을 수정 작업으로 추가 / 다시 검증 / 그대로 완료 */
  resolveReview(id: string, action: 'fix' | 'rerun' | 'accept'): Promise<void> {
    return this.lock(id, async () => {
      const t = this.get(id)
      const r = t.orch.review
      if (!r || r.verdict !== 'FAIL' || t.orch.phase !== 'gate') throw new Error('최종 검증 결과를 기다리는 단계가 아닙니다.')
      if (action === 'accept') this.save(id, { ...t.orch, review: { ...r, accepted: true } })
      else if (action === 'rerun') this.save(id, { ...t.orch, phase: 'running', review: { ...r, verdict: undefined } })
      else {
        const key = `fix-${r.round}`
        const fix: OrchSubtask = { key, title: `최종 검증 반영 (${r.round}회차)`, instructions: `통합본 최종 교차 검증에서 나온 지적 사항을 모두 고쳐라.\n\n${(r.text ?? '').replace(/^.*VERDICT.*$/im, '').trim()}`, dependsOn: [], status: 'waiting' }
        this.save(id, { ...t.orch, phase: 'running', gate: undefined, subtasks: [...t.orch.subtasks.filter((s) => s.key !== key), fix], review: { ...r, verdict: undefined } })
      }
    }).then(() => (action === 'accept' ? this.updatePhaseLocked(id) : this.schedule(id)))
  }

  /** 진행 상황에 따라 단계와 사람 결정(gate)을 정한다 */
  private updatePhase(id: string): void {
    const t = this.get(id)
    const subs = t.orch.subtasks
    if (t.orch.phase === 'stopped' || t.orch.phase === 'review' || t.orch.phase === 'planning' || t.orch.phase === 'reviewing') return
    const active = subs.some((s) => s.status === 'running' || s.status === 'merging')
    const stuck = subs.find((s) => s.status === 'asking') ?? subs.find((s) => s.status === 'conflict' || s.status === 'failed')
    const finished = subs.every((s) => s.status === 'merged' || s.status === 'skipped')
    let orch: OrchState = t.orch
    if (finished) {
      const r = t.orch.review
      const wantReview = !!t.orch.finalReview && !!t.orch.reviewerChain?.filter(Boolean).length && subs.some((s) => s.status === 'merged')
      if (wantReview && !r?.accepted && !r?.verdict) {
        // 아직 검증 전(또는 수정 작업·다시 검증 뒤) → 최종 교차 검증 시작
        void this.startFinalReview(id)
        return
      }
      if (wantReview && !r?.accepted && r?.verdict === 'FAIL') orch = { ...t.orch, phase: 'gate', gate: { kind: 'review', message: '최종 교차 검증 FAIL — 지적 사항을 수정 작업으로 추가하거나, 다시 검증하거나, 그대로 완료할 수 있습니다.' } }
      else
        orch = {
          ...t.orch,
          phase: 'done',
          gate: { kind: 'final', message: r?.verdict === 'PASS' ? `최종 교차 검증 PASS (${r.round}회차). 변경 사항을 확인하고 원본에 합치거나 PR을 만드세요.` : '모든 하위 작업이 통합 브랜치에 합쳐졌습니다. 변경 사항을 확인하고 원본에 합치거나 PR을 만드세요.' }
        }
    } else if (stuck) {
      // 다른 작업이 아직 돌고 있으면 계속 진행하고, 사람이 결정할 것만 표시
      orch = { ...t.orch, phase: active ? 'running' : 'gate', gate: { kind: stuck.status === 'asking' ? 'question' : stuck.status === 'conflict' ? 'conflict' : 'failed', subKey: stuck.key, message: stuck.status === 'asking' ? `${stuck.title}의 작업자가 묻습니다: ${stuck.note ?? ''}` : `${stuck.title}: ${stuck.note ?? stuck.status}` } }
    } else if (t.orch.gate?.kind !== 'plan') orch = { ...t.orch, phase: 'running', gate: undefined }
    if (JSON.stringify(orch) !== JSON.stringify(t.orch)) this.save(id, orch)
  }
}
