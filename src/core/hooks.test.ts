import { describe, expect, it } from 'vitest'
import { hookEnv, taskEvents } from './hooks'
import type { Task } from './types'

const base: Task = { id: 't', title: 'T', goal: 'g', config: { flow: 'relay', roles: {} }, ledger: '', status: 'idle', active: {}, createdAt: 0, updatedAt: 0 }

describe('훅 이벤트', () => {
  it('상태 변화 → 시작·완료·오류·중지·질문, 오케스트레이션 결정·완료', () => {
    expect(taskEvents(base, { ...base, status: 'running' })).toEqual(['task.start'])
    expect(taskEvents({ ...base, status: 'running' }, { ...base, status: 'done' })).toEqual(['task.done'])
    expect(taskEvents({ ...base, status: 'running' }, { ...base, status: 'done', question: { text: 'q', at: 5 } })).toEqual(['task.done', 'task.question'])
    expect(taskEvents({ ...base, status: 'running' }, { ...base, status: 'error' })).toEqual(['task.error'])
    expect(taskEvents({ ...base, status: 'running' }, { ...base, status: 'stopped' })).toEqual(['task.stopped'])
    // 같은 상태가 다시 와도(다른 필드 갱신) 이벤트 없음
    expect(taskEvents({ ...base, status: 'done' }, { ...base, status: 'done', ledger: 'x' })).toEqual([])
    expect(taskEvents(undefined, { ...base, status: 'idle' })).toEqual([])
    const orch = (phase: 'running' | 'gate' | 'done', gate?: { kind: 'conflict' | 'final'; subKey?: string; message: string }) => ({ ...base, orch: { phase, workerChain: [], maxParallel: 1, subtasks: [], gate } })
    expect(taskEvents(orch('running'), orch('gate', { kind: 'conflict', subKey: 'a', message: 'm' }))).toEqual(['orch.gate'])
    expect(taskEvents(orch('gate', { kind: 'conflict', subKey: 'a', message: 'm' }), orch('gate', { kind: 'conflict', subKey: 'a', message: 'm' }))).toEqual([])
    expect(taskEvents(orch('running'), orch('done', { kind: 'final', message: 'f' }))).toEqual(['orch.done'])
  })
  it('환경 변수', () => {
    const env = hookEnv('task.done', { ...base, workdir: '/w', worktree: { repo: '/r', path: '/w', branch: 'relay/x', baseCommit: 'c', createdAt: 0 } }, { RELAY_FROM: 'a' })
    expect(env).toMatchObject({ RELAY_EVENT: 'task.done', RELAY_TASK_ID: 't', RELAY_WORKDIR: '/w', RELAY_BRANCH: 'relay/x', RELAY_FROM: 'a' })
  })
})
