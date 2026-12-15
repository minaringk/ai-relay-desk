// 작업 만들기 공용: 화면의 "작업 만들기"와 예약 실행이 같은 규칙으로 만든다 (검증 → 워크트리 → 프로젝트 기록)
import { join } from 'node:path'
import { validateTaskConfig } from '../core/engine'
import { createTaskWorktree } from '../core/node/worktree'
import type { Task, TaskConfig } from '../core/types'
import type { EngineHost } from './engineHost'
import type { Services } from './services'

export interface NewTaskInput {
  title?: string
  goal: string
  workdir?: string
  config: TaskConfig
  /** 작업 폴더가 git 저장소면 작업 전용 워크트리에서 */
  isolate?: boolean
}

export async function createTaskFrom(s: Services, host: EngineHost, input: NewTaskInput): Promise<Task> {
  const v = validateTaskConfig(input.config, input.workdir)
  if (v.errors.length) throw new Error(v.errors.join('\n'))
  const { isolate, ...rest } = input
  if (isolate && input.workdir) {
    const { info, workdir } = await createTaskWorktree({ workdir: input.workdir, root: join(s.dataDir, 'worktrees'), id: crypto.randomUUID(), title: input.title || input.goal, baseRef: await s.projects?.baseRefFor(input.workdir) })
    return host.engine.createTask({ ...rest, workdir, worktree: info })
  }
  if (input.workdir) void s.projects?.touch(input.workdir)
  return host.engine.createTask(rest)
}

/** 흐름 바꾸기: 다음 메시지부터 Relay ↔ Cross-check ↔ Tester (같은 작업·대화·Ledger를 이어서) */
export function setTaskFlow(host: EngineHost, id: string, flow: 'relay' | 'crosscheck' | 'tester', opts: { reviewerChain?: string[]; verifyCommand?: string; maxRounds?: number } = {}): Task {
  const { engine, store } = host
  const t = store.getTask(String(id))
  if (!t) throw new Error('작업이 없습니다.')
  if (t.orch) throw new Error('오케스트레이션 작업은 흐름을 바꿀 수 없습니다.')
  if (engine.isRunning(t.id)) throw new Error('실행 중에는 흐름을 바꿀 수 없습니다.')
  if (!['relay', 'crosscheck', 'tester'].includes(flow)) throw new Error('잘못된 흐름')
  const roles = { ...t.config.roles }
  if (flow === 'crosscheck') {
    const rv = (opts.reviewerChain?.length ? opts.reviewerChain : roles.reviewer?.chain ?? []).filter(Boolean)
    if (!rv.length) throw new Error('Cross-check에는 리뷰 모델이 필요합니다.')
    roles.reviewer = { ...roles.reviewer, chain: rv }
  }
  const config: TaskConfig = { ...t.config, flow, roles, maxRounds: opts.maxRounds ?? t.config.maxRounds ?? 3, verifyCommand: flow === 'tester' ? (opts.verifyCommand ?? t.config.verifyCommand ?? '').trim() : t.config.verifyCommand }
  const v = validateTaskConfig(config, t.workdir)
  if (v.errors.length) throw new Error(v.errors.join('\n'))
  return engine.patchTask(t.id, { config })
}
