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
