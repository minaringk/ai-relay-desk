import { describe, expect, it } from 'vitest'
import { planCleanup } from './cleanup'
import type { Task } from './types'

const DAY = 86_400_000
const now = 100 * DAY
const wt = (extra: object = {}) => ({ repo: '/r', path: '/w', branch: 'relay/x', baseCommit: 'c', createdAt: 0, ...extra })
const task = (id: string, extra: Partial<Task>): Task => ({ id, title: id, goal: 'g', config: { flow: 'relay', roles: {} }, ledger: '', status: 'done', active: {}, createdAt: 0, updatedAt: now - 10 * DAY, ...extra })

describe('워크트리 정리 규칙', () => {
  it('오래되고 끝난 작업만, 합쳐졌으면 브랜치까지 / 실행 중·최근·미실행·더러움·진행 중 오케스트레이션은 남김', () => {
    const tasks = [
      task('merged', { worktree: wt({ mergedAt: 1 }) }),
      task('done', { worktree: wt() }),
      task('recent', { worktree: wt(), updatedAt: now - 2 * DAY }),
      task('running', { worktree: wt() }),
      task('idle', { worktree: wt(), status: 'idle' }),
      task('dirty', { worktree: wt() }),
      task('gone', { worktree: wt() }),
      task('removed', { worktree: wt({ removedAt: 1 }) }),
      task('plain', {}),
      task('parent', { worktree: wt(), orch: { phase: 'running', workerChain: [], maxParallel: 1, subtasks: [] } }),
      task('child', { worktree: wt(), parentId: 'parent' })
    ]
    const r = planCleanup(tasks, { olderThanDays: 7 }, { now, isRunning: (id) => id === 'running', dirty: (id) => (id === 'dirty' ? 3 : id === 'gone' ? undefined : 0) })
    expect(Object.fromEntries(r.map((c) => [c.taskId, c.action]))).toEqual({
      merged: 'remove+branch',
      done: 'remove',
      recent: 'skip',
      running: 'skip',
      idle: 'skip',
      dirty: 'skip',
      gone: 'remove',
      parent: 'skip',
      child: 'skip'
    })
    expect(r.find((c) => c.taskId === 'dirty')!.reason).toContain('커밋 안 된 변경 3개')
  })
})
