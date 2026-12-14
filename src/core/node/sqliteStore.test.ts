import { describe, expect, it } from 'vitest'
import { SqliteStore } from './sqliteStore'
import type { Task } from '../types'

const task = (id: string): Task => ({
  id,
  title: 't',
  goal: 'g',
  config: { flow: 'relay', roles: { worker: { chain: ['mock:a'] } } },
  ledger: '## 목표\ng',
  status: 'idle',
  active: {},
  createdAt: 1,
  updatedAt: 1
})

describe('SqliteStore (node:sqlite)', () => {
  it('작업·메시지·사용량 CRUD', () => {
    const s = new SqliteStore(':memory:')
    s.createTask(task('a'))
    s.updateTask('a', { status: 'running', active: { worker: 1 }, pending: { worker: { from: 'x', to: 'y', reason: 'quota', needsSummary: true } } })
    const t = s.getTask('a')!
    expect(t.status).toBe('running')
    expect(t.active.worker).toBe(1)
    expect(t.pending?.worker?.reason).toBe('quota')
    s.addItem({ id: 'm1', taskId: 'a', kind: 'user', content: 'hi', createdAt: 1 })
    s.addItem({ id: 'm2', taskId: 'a', kind: 'assistant', model: 'mock:a', role: 'worker', content: '', createdAt: 1 })
    s.updateItem('m2', { content: 'yo', meta: { usage: { input: 1, output: 2 } } })
    const items = s.listItems('a')
    expect(items.map((i) => i.id)).toEqual(['m1', 'm2'])
    expect(items[1].meta).toEqual({ usage: { input: 1, output: 2 } })
    s.addUsage({ id: 'u1', taskId: 'a', model: 'mock:a', input: 10, output: 5, createdAt: 100 })
    s.addUsage({ id: 'u2', taskId: 'a', model: 'mock:a', input: 1, output: 1, createdAt: 200 })
    expect(s.usageSummary()).toEqual([{ model: 'mock:a', input: 11, output: 6, calls: 2 }])
    expect(s.listUsage({ since: 150 })).toHaveLength(1)
    s.deleteTask('a')
    expect(s.listTasks()).toHaveLength(0)
    expect(s.listItems('a')).toHaveLength(0)
    s.close()
  })
})
