// 작업 만들기 공용: 화면의 "작업 만들기"와 예약 실행이 같은 규칙으로 만든다 (검증 → 워크트리 → 프로젝트 기록)
import { statSync, realpathSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { validateTaskConfig } from '../core/engine'
import { createTaskWorktree, repoInfo } from '../core/node/worktree'
import type { Task, TaskConfig, TaskFolder } from '../core/types'
import type { EngineHost } from './engineHost'
import type { Services } from './services'

export interface NewTaskInput {
  title?: string
  goal: string
  workdir?: string
  config: TaskConfig
  /** 작업 폴더가 git 저장소면 작업 전용 워크트리에서 */
  isolate?: boolean
  /** 추가 폴더: harness(읽기 전용 평가 폴더) 또는 repo(같이 고치는 폴더) */
  folders?: { role: 'harness' | 'repo'; path: string; name?: string }[]
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
const real = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}
const overlaps = (a: string, b: string) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep)

/** 추가 폴더 검사: 있어야 하고, 주 폴더·서로와 겹치면 안 됨 (하네스는 한 개) */
export function validateFolders(workdir: string | undefined, folders: NewTaskInput['folders']): string[] {
  const list = (folders ?? []).filter((f) => f.path?.trim())
  if (!list.length) return []
  const errors: string[] = []
  if (!workdir) errors.push('추가 폴더를 쓰려면 주 작업 폴더가 필요합니다.')
  const roles = new Set(list.map((f) => f.role))
  if (roles.size > 1) errors.push('하네스 폴더와 여러 폴더 작업은 함께 쓸 수 없습니다.')
  if (list.filter((f) => f.role === 'harness').length > 1) errors.push('하네스 폴더는 하나만 지정할 수 있습니다.')
  const seen = workdir ? [real(workdir)] : []
  for (const f of list) {
    if (f.role !== 'harness' && f.role !== 'repo') errors.push(`알 수 없는 폴더 역할: ${f.role}`)
    if (!isDir(f.path)) {
      errors.push(`폴더가 없습니다: ${f.path}`)
      continue
    }
    const r = real(f.path)
    if (seen.some((x) => overlaps(x, r))) errors.push(`폴더가 다른 폴더와 겹칩니다(같거나 안에 있음): ${f.path}`)
    seen.push(r)
  }
  return errors
}

export async function createTaskFrom(s: Services, host: EngineHost, input: NewTaskInput): Promise<Task> {
  const v = validateTaskConfig(input.config, input.workdir)
  const fe = validateFolders(input.workdir, input.folders)
  if (v.errors.length || fe.length) throw new Error([...v.errors, ...fe].join('\n'))
  const { isolate, folders: rawFolders, ...rest } = input
  const root = join(s.dataDir, 'worktrees')
  // 추가 폴더: 하네스는 원래 자리에서 읽기만, repo는 격리하면 git 저장소마다 워크트리
  const folders: TaskFolder[] = []
  for (const f of (rawFolders ?? []).filter((x) => x.path?.trim())) {
    const name = f.name?.trim() || basename(f.path)
    if (f.role === 'repo' && isolate && (await repoInfo(f.path))) {
      const { info, workdir } = await createTaskWorktree({ workdir: f.path, root, id: crypto.randomUUID(), title: `${input.title || input.goal} ${name}`, baseRef: await s.projects?.baseRefFor(f.path) })
      folders.push({ role: 'repo', path: workdir, source: f.path, name, worktree: info })
    } else folders.push({ role: f.role, path: f.path, source: f.path, name })
    void s.projects?.touch(f.path)
  }
  if (isolate && input.workdir) {
    const { info, workdir } = await createTaskWorktree({ workdir: input.workdir, root, id: crypto.randomUUID(), title: input.title || input.goal, baseRef: await s.projects?.baseRefFor(input.workdir) })
    return host.engine.createTask({ ...rest, workdir, worktree: info, folders })
  }
  if (input.workdir) void s.projects?.touch(input.workdir)
  return host.engine.createTask({ ...rest, folders })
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
