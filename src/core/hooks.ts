// 훅 (순수 함수): 작업 상태 변화 → 어떤 이벤트가 났는지, 훅 명령에 넘길 환경 변수
import type { Task, TimelineItem } from './types'

export type HookEvent = 'task.start' | 'task.done' | 'task.error' | 'task.stopped' | 'task.question' | 'task.handoff' | 'orch.gate' | 'orch.done'
export const HOOK_EVENTS: { id: HookEvent; label: string }[] = [
  { id: 'task.start', label: '작업 시작' },
  { id: 'task.done', label: '작업 완료' },
  { id: 'task.error', label: '작업 오류' },
  { id: 'task.stopped', label: '작업 중지' },
  { id: 'task.question', label: '작업자가 질문' },
  { id: 'task.handoff', label: '다른 모델로 인계' },
  { id: 'orch.gate', label: '오케스트레이션 결정 필요' },
  { id: 'orch.done', label: '오케스트레이션 완료' }
]

export interface Hook {
  id: string
  name: string
  event: HookEvent
  command: string
  enabled: boolean
}

export interface HookRun {
  id: string
  hookId: string
  name: string
  event: HookEvent
  taskId?: string
  taskTitle?: string
  at: number
  ms?: number
  code?: number | null
  output?: string
  running?: boolean
}

/** 작업의 이전·지금 상태를 비교해 생긴 이벤트 */
export function taskEvents(prev: Pick<Task, 'status' | 'question' | 'orch'> | undefined, next: Task): HookEvent[] {
  const ev: HookEvent[] = []
  if (prev?.status !== next.status) {
    if (next.status === 'running') ev.push('task.start')
    else if (prev?.status === 'running') {
      if (next.status === 'done') ev.push('task.done')
      else if (next.status === 'error') ev.push('task.error')
      else if (next.status === 'stopped') ev.push('task.stopped')
    }
  }
  if (next.question && next.question.at !== prev?.question?.at) ev.push('task.question')
  const pg = prev?.orch?.gate
  const ng = next.orch?.gate
  if (next.orch?.phase === 'done' && prev?.orch?.phase !== 'done') ev.push('orch.done')
  else if (ng && ng.kind !== 'final' && ng.kind !== 'plan' && (pg?.kind !== ng.kind || pg?.subKey !== ng.subKey)) ev.push('orch.gate')
  return ev
}

export function itemEvents(item: TimelineItem): HookEvent[] {
  return item.kind === 'handoff' ? ['task.handoff'] : []
}

/** 훅 명령에 넘기는 환경 변수 (값은 문자열, 길이 제한) */
export function hookEnv(event: HookEvent, task: Task | undefined, extra: Record<string, string | undefined> = {}): Record<string, string> {
  const cut = (v: string | undefined, n = 4000) => (v ?? '').slice(0, n)
  const env: Record<string, string> = {
    RELAY_EVENT: event,
    RELAY_TASK_ID: cut(task?.id),
    RELAY_TASK_TITLE: cut(task?.title, 300),
    RELAY_TASK_STATUS: cut(task?.status),
    RELAY_TASK_GOAL: cut(task?.goal),
    RELAY_WORKDIR: cut(task?.workdir),
    RELAY_BRANCH: cut(task?.worktree && !task.worktree.removedAt ? task.worktree.branch : ''),
    RELAY_QUESTION: cut(task?.question?.text),
    RELAY_PARENT_ID: cut(task?.parentId),
    RELAY_ORCH_GATE: cut(task?.orch?.gate?.message)
  }
  for (const [k, v] of Object.entries(extra)) env[k] = cut(v)
  return env
}
