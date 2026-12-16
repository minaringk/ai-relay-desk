// SQLite 저장소 (Node 내장 node:sqlite — Electron 45 / Node 24에 포함, 네이티브 빌드 불필요)
import { DatabaseSync } from 'node:sqlite'
import type { Store, UsageSummaryRow } from '../store'
import type { Task, TimelineItem, UsageRecord } from '../types'

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  workdir TEXT,
  config TEXT NOT NULL,
  ledger TEXT NOT NULL,
  status TEXT NOT NULL,
  active TEXT NOT NULL DEFAULT '{}',
  pending TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  model TEXT,
  role TEXT,
  content TEXT NOT NULL,
  meta TEXT,
  created_at INTEGER NOT NULL,
  seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_task ON messages(task_id, seq);
CREATE TABLE IF NOT EXISTS usage (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  model TEXT NOT NULL,
  input INTEGER NOT NULL,
  output INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_task ON usage(task_id);
CREATE INDEX IF NOT EXISTS idx_usage_time ON usage(created_at);
`

type Row = Record<string, unknown>

function rowToTask(r: Row): Task {
  return {
    id: r.id as string,
    title: r.title as string,
    goal: r.goal as string,
    workdir: (r.workdir as string) || undefined,
    config: JSON.parse(r.config as string),
    ledger: r.ledger as string,
    status: r.status as Task['status'],
    active: JSON.parse((r.active as string) || '{}'),
    pending: r.pending ? JSON.parse(r.pending as string) : undefined,
    worktree: r.worktree ? JSON.parse(r.worktree as string) : undefined,
    parentId: (r.parent_id as string) || undefined,
    orch: r.orch ? JSON.parse(r.orch as string) : undefined,
    question: r.question ? JSON.parse(r.question as string) : undefined,
    memo: r.memo ? JSON.parse(r.memo as string) : undefined,
    folders: r.folders ? JSON.parse(r.folders as string) : undefined,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at)
  }
}

function rowToItem(r: Row): TimelineItem {
  return {
    id: r.id as string,
    taskId: r.task_id as string,
    kind: r.kind as TimelineItem['kind'],
    model: (r.model as string) || undefined,
    role: (r.role as TimelineItem['role']) || undefined,
    content: r.content as string,
    meta: r.meta ? JSON.parse(r.meta as string) : undefined,
    createdAt: Number(r.created_at)
  }
}

export class SqliteStore implements Store {
  private db: DatabaseSync
  private seq = 0

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(SCHEMA)
    // 이전 버전 DB: 워크트리 열 추가
    const cols = (this.db.prepare('PRAGMA table_info(tasks)').all() as Row[]).map((c) => c.name)
    if (!cols.includes('worktree')) this.db.exec('ALTER TABLE tasks ADD COLUMN worktree TEXT')
    if (!cols.includes('parent_id')) this.db.exec('ALTER TABLE tasks ADD COLUMN parent_id TEXT')
    if (!cols.includes('orch')) this.db.exec('ALTER TABLE tasks ADD COLUMN orch TEXT')
    if (!cols.includes('question')) this.db.exec('ALTER TABLE tasks ADD COLUMN question TEXT')
    if (!cols.includes('memo')) this.db.exec('ALTER TABLE tasks ADD COLUMN memo TEXT')
    if (!cols.includes('folders')) this.db.exec('ALTER TABLE tasks ADD COLUMN folders TEXT')
    const r = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM messages').get() as Row
    this.seq = Number(r.m)
  }

  close(): void {
    this.db.close()
  }

  createTask(t: Task): void {
    this.db
      .prepare('INSERT INTO tasks (id,title,goal,workdir,config,ledger,status,active,pending,worktree,parent_id,orch,question,memo,folders,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(t.id, t.title, t.goal, t.workdir ?? null, JSON.stringify(t.config), t.ledger, t.status, JSON.stringify(t.active), t.pending ? JSON.stringify(t.pending) : null, t.worktree ? JSON.stringify(t.worktree) : null, t.parentId ?? null, t.orch ? JSON.stringify(t.orch) : null, t.question ? JSON.stringify(t.question) : null, t.memo ? JSON.stringify(t.memo) : null, t.folders?.length ? JSON.stringify(t.folders) : null, t.createdAt, t.updatedAt)
  }

  getTask(id: string): Task | undefined {
    const r = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined
    return r ? rowToTask(r) : undefined
  }

  updateTask(id: string, patch: Partial<Omit<Task, 'id'>>): Task {
    const cur = this.getTask(id)
    if (!cur) throw new Error(`task not found: ${id}`)
    const t: Task = { ...cur, ...patch, updatedAt: Date.now() }
    this.db
      .prepare('UPDATE tasks SET title=?, goal=?, workdir=?, config=?, ledger=?, status=?, active=?, pending=?, worktree=?, parent_id=?, orch=?, question=?, memo=?, folders=?, updated_at=? WHERE id=?')
      .run(t.title, t.goal, t.workdir ?? null, JSON.stringify(t.config), t.ledger, t.status, JSON.stringify(t.active), t.pending ? JSON.stringify(t.pending) : null, t.worktree ? JSON.stringify(t.worktree) : null, t.parentId ?? null, t.orch ? JSON.stringify(t.orch) : null, t.question ? JSON.stringify(t.question) : null, t.memo ? JSON.stringify(t.memo) : null, t.folders?.length ? JSON.stringify(t.folders) : null, t.updatedAt, id)
    return t
  }

  listTasks(): Task[] {
    return (this.db.prepare('SELECT * FROM tasks ORDER BY updated_at DESC').all() as Row[]).map(rowToTask)
  }

  deleteTask(id: string): void {
    this.db.prepare('DELETE FROM messages WHERE task_id = ?').run(id)
    this.db.prepare('DELETE FROM usage WHERE task_id = ?').run(id)
    this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
  }

  addItem(i: TimelineItem): void {
    this.db
      .prepare('INSERT INTO messages (id,task_id,kind,model,role,content,meta,created_at,seq) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(i.id, i.taskId, i.kind, i.model ?? null, i.role ?? null, i.content, i.meta ? JSON.stringify(i.meta) : null, i.createdAt, ++this.seq)
  }

  updateItem(id: string, patch: Partial<Pick<TimelineItem, 'content' | 'meta'>>): void {
    if (patch.content !== undefined) this.db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(patch.content, id)
    if (patch.meta !== undefined) this.db.prepare('UPDATE messages SET meta = ? WHERE id = ?').run(JSON.stringify(patch.meta), id)
  }

  listItems(taskId: string): TimelineItem[] {
    return (this.db.prepare('SELECT * FROM messages WHERE task_id = ? ORDER BY seq').all(taskId) as Row[]).map(rowToItem)
  }

  addUsage(u: UsageRecord): void {
    this.db.prepare('INSERT INTO usage (id,task_id,model,input,output,created_at) VALUES (?,?,?,?,?,?)').run(u.id, u.taskId ?? null, u.model, u.input, u.output, u.createdAt)
  }

  private where(filter: { taskId?: string; since?: number }): { sql: string; args: (string | number)[] } {
    const conds: string[] = []
    const args: (string | number)[] = []
    if (filter.taskId) {
      conds.push('task_id = ?')
      args.push(filter.taskId)
    }
    if (filter.since) {
      conds.push('created_at >= ?')
      args.push(filter.since)
    }
    return { sql: conds.length ? `WHERE ${conds.join(' AND ')}` : '', args }
  }

  listUsage(filter: { taskId?: string; since?: number } = {}): UsageRecord[] {
    const w = this.where(filter)
    return (this.db.prepare(`SELECT * FROM usage ${w.sql} ORDER BY created_at`).all(...w.args) as Row[]).map((r) => ({
      id: r.id as string,
      taskId: (r.task_id as string) || undefined,
      model: r.model as string,
      input: Number(r.input),
      output: Number(r.output),
      createdAt: Number(r.created_at)
    }))
  }

  usageSummary(filter: { taskId?: string; since?: number } = {}): UsageSummaryRow[] {
    const w = this.where(filter)
    return (
      this.db.prepare(`SELECT model, SUM(input) AS input, SUM(output) AS output, COUNT(*) AS calls FROM usage ${w.sql} GROUP BY model ORDER BY model`).all(...w.args) as Row[]
    ).map((r) => ({ model: r.model as string, input: Number(r.input), output: Number(r.output), calls: Number(r.calls) }))
  }
}
