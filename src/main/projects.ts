// 프로젝트(git 저장소) 목록과 워크트리 정리. 작업에 쓴 저장소는 자동으로 목록에 들어온다.
import { basename } from 'node:path'
import { planCleanup, type CleanupCandidate } from '../core/cleanup'
import { dirtyCount, removeTaskWorktree, repoInfo } from '../core/node/worktree'
import type { CleanupRule, ProjectConfig, Task } from '../core/types'
import type { EngineHost } from './engineHost'
import type { Services } from './services'

export const DEFAULT_CLEANUP: CleanupRule = { olderThanDays: 7, auto: false }

export class Projects {
  constructor(
    private s: Services,
    private host: EngineHost
  ) {}

  list(): ProjectConfig[] {
    return [...(this.s.settings.get().projects ?? [])].sort((a, b) => b.lastUsed - a.lastUsed)
  }

  private save(projects: ProjectConfig[]): void {
    const st = this.s.settings.get()
    this.s.settings.set({ ...st, projects })
  }

  /** 폴더가 속한 저장소를 목록에 넣거나 최근 사용으로 표시하고, 그 프로젝트를 돌려준다 */
  async touch(dir: string): Promise<ProjectConfig | undefined> {
    const repo = await repoInfo(dir)
    if (!repo || repo.isWorktree) return undefined
    const list = this.s.settings.get().projects ?? []
    const cur = list.find((p) => p.path === repo.root)
    const next: ProjectConfig = cur ? { ...cur, lastUsed: Date.now() } : { path: repo.root, name: basename(repo.root), lastUsed: Date.now() }
    this.save([next, ...list.filter((p) => p.path !== repo.root)].slice(0, 100))
    return next
  }

  /** 작업 폴더 → 그 저장소 프로젝트의 기준(baseRef) */
  async baseRefFor(dir: string): Promise<string | undefined> {
    return (await this.touch(dir))?.baseRef
  }

  update(path: string, patch: Partial<Pick<ProjectConfig, 'name' | 'baseRef' | 'hidden'>>): ProjectConfig[] {
    const list = this.s.settings.get().projects ?? []
    if (!list.some((p) => p.path === path)) throw new Error('프로젝트가 없습니다.')
    this.save(
      list.map((p) =>
        p.path === path
          ? {
              ...p,
              ...(patch.name !== undefined ? { name: String(patch.name).trim().slice(0, 60) || p.name } : {}),
              ...(patch.baseRef !== undefined ? { baseRef: String(patch.baseRef).trim() || undefined } : {}),
              ...(patch.hidden !== undefined ? { hidden: !!patch.hidden } : {})
            }
          : p
      )
    )
    return this.list()
  }

  remove(path: string): ProjectConfig[] {
    this.save((this.s.settings.get().projects ?? []).filter((p) => p.path !== path))
    return this.list()
  }

  /** 목록 화면용: 현재 브랜치, 살아 있는 워크트리 수 */
  async details(): Promise<(ProjectConfig & { branch?: string; missing: boolean; worktrees: number; tasks: number })[]> {
    const tasks = this.host.store.listTasks()
    return Promise.all(
      this.list().map(async (p) => {
        const repo = await repoInfo(p.path)
        const mine = tasks.filter((t) => t.worktree?.repo === p.path || (t.workdir ?? '').startsWith(p.path + '/') || t.workdir === p.path)
        return { ...p, branch: repo?.branch, missing: !repo, worktrees: mine.filter((t) => t.worktree && !t.worktree.removedAt).length, tasks: mine.length }
      })
    )
  }

  rule(): CleanupRule {
    return { ...DEFAULT_CLEANUP, ...this.s.settings.get().cleanup }
  }

  setRule(patch: Partial<Pick<CleanupRule, 'olderThanDays' | 'auto'>>): CleanupRule {
    const st = this.s.settings.get()
    const r = this.rule()
    const next: CleanupRule = {
      ...r,
      ...(patch.olderThanDays !== undefined ? { olderThanDays: Math.max(1, Math.min(365, Math.floor(Number(patch.olderThanDays) || 7))) } : {}),
      ...(patch.auto !== undefined ? { auto: !!patch.auto } : {})
    }
    this.s.settings.set({ ...st, cleanup: next })
    return next
  }

  async preview(): Promise<CleanupCandidate[]> {
    const tasks = this.host.store.listTasks()
    const dirty = new Map<string, number | undefined>()
    await Promise.all(tasks.filter((t) => t.worktree && !t.worktree.removedAt).map(async (t) => dirty.set(t.id, await dirtyCount(t.worktree!.path))))
    return planCleanup(tasks, this.rule(), { now: Date.now(), isRunning: (id) => this.host.engine.isRunning(id), dirty: (id) => dirty.get(id) })
  }

  /** 규칙대로 정리하고 기록을 남긴다 */
  async run(): Promise<{ removed: number; skipped: number; errors: string[] }> {
    const plan = await this.preview()
    const errors: string[] = []
    const log: NonNullable<CleanupRule['log']> = []
    let removed = 0
    for (const c of plan) {
      if (c.action === 'skip') continue
      const t = this.host.store.getTask(c.taskId) as Task
      try {
        await removeTaskWorktree(t.worktree!, c.action === 'remove+branch')
        this.host.engine.patchTask(t.id, { worktree: { ...t.worktree!, removedAt: Date.now() } })
        removed++
        log.push({ at: Date.now(), task: c.title, branch: c.branch, action: c.action === 'remove+branch' ? '폴더·브랜치 삭제' : '폴더 삭제' })
      } catch (e) {
        errors.push(`${c.title}: ${(e as Error).message}`)
      }
    }
    const st = this.s.settings.get()
    const r = this.rule()
    this.s.settings.set({ ...st, cleanup: { ...r, lastRun: Date.now(), log: [...log, ...(r.log ?? [])].slice(0, 30) } })
    return { removed, skipped: plan.filter((c) => c.action === 'skip').length, errors }
  }

  /** 자동 정리: 켜져 있으면 앱 시작 때와 하루에 한 번 */
  startAuto(): void {
    const tick = () => {
      const r = this.rule()
      if (r.auto && Date.now() - (r.lastRun ?? 0) > 86_400_000) void this.run().catch((e) => console.error('[cleanup]', e))
    }
    setTimeout(tick, 30_000)
    setInterval(tick, 3_600_000)
  }
}
