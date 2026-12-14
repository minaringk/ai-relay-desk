// 영속 저장소 인터페이스. 앱은 SQLite 구현(node/sqliteStore.ts), 테스트는 MemoryStore 또는 :memory: SQLite.
import type { Task, TimelineItem, UsageRecord } from './types'

export interface UsageSummaryRow {
  model: string
  input: number
  output: number
  calls: number
}

export interface Store {
  createTask(t: Task): void
  getTask(id: string): Task | undefined
  updateTask(id: string, patch: Partial<Omit<Task, 'id'>>): Task
  listTasks(): Task[]
  deleteTask(id: string): void
  addItem(item: TimelineItem): void
  updateItem(id: string, patch: Partial<Pick<TimelineItem, 'content' | 'meta'>>): void
  listItems(taskId: string): TimelineItem[]
  addUsage(u: UsageRecord): void
  listUsage(filter?: { taskId?: string; since?: number }): UsageRecord[]
  usageSummary(filter?: { taskId?: string; since?: number }): UsageSummaryRow[]
}

export class MemoryStore implements Store {
  tasks = new Map<string, Task>()
  items: TimelineItem[] = []
  usage: UsageRecord[] = []

  createTask(t: Task): void {
    this.tasks.set(t.id, structuredClone(t))
  }
  getTask(id: string): Task | undefined {
    const t = this.tasks.get(id)
    return t ? structuredClone(t) : undefined
  }
  updateTask(id: string, patch: Partial<Omit<Task, 'id'>>): Task {
    const t = this.tasks.get(id)
    if (!t) throw new Error(`task not found: ${id}`)
    const next = { ...t, ...structuredClone(patch), updatedAt: Date.now() }
    this.tasks.set(id, next)
    return structuredClone(next)
  }
  listTasks(): Task[] {
    return [...this.tasks.values()].sort((a, b) => b.updatedAt - a.updatedAt).map((t) => structuredClone(t))
  }
  deleteTask(id: string): void {
    this.tasks.delete(id)
    this.items = this.items.filter((i) => i.taskId !== id)
    this.usage = this.usage.filter((u) => u.taskId !== id)
  }
  addItem(item: TimelineItem): void {
    this.items.push(structuredClone(item))
  }
  updateItem(id: string, patch: Partial<Pick<TimelineItem, 'content' | 'meta'>>): void {
    const i = this.items.find((x) => x.id === id)
    if (i) Object.assign(i, structuredClone(patch))
  }
  listItems(taskId: string): TimelineItem[] {
    return this.items.filter((i) => i.taskId === taskId).map((i) => structuredClone(i))
  }
  addUsage(u: UsageRecord): void {
    this.usage.push({ ...u })
  }
  listUsage(filter: { taskId?: string; since?: number } = {}): UsageRecord[] {
    return this.usage.filter((u) => (!filter.taskId || u.taskId === filter.taskId) && (!filter.since || u.createdAt >= filter.since))
  }
  usageSummary(filter: { taskId?: string; since?: number } = {}): UsageSummaryRow[] {
    const m = new Map<string, UsageSummaryRow>()
    for (const u of this.listUsage(filter)) {
      const r = m.get(u.model) ?? { model: u.model, input: 0, output: 0, calls: 0 }
      r.input += u.input
      r.output += u.output
      r.calls += 1
      m.set(u.model, r)
    }
    return [...m.values()]
  }
}
