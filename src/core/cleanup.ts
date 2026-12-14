// 워크트리 정리 규칙 (순수 함수): 어떤 작업의 워크트리를 지울지, 브랜치도 지울지 고른다.
// 실행 중이거나, 진행 중인 오케스트레이션에 속하거나, 커밋 안 된 변경이 있으면 지우지 않는다.
import type { CleanupRule, Task } from './types'

export interface CleanupCandidate {
  taskId: string
  title: string
  branch: string
  path: string
  /** remove: 폴더만 지움(브랜치 유지), remove+branch: 원본에 합쳐졌으니 브랜치도 지움, skip: 지우지 않음 */
  action: 'remove' | 'remove+branch' | 'skip'
  reason: string
}

const DAY = 86_400_000

export function planCleanup(
  tasks: Task[],
  rule: Pick<CleanupRule, 'olderThanDays'>,
  ctx: { now: number; isRunning: (id: string) => boolean; dirty: (taskId: string) => number | undefined }
): CleanupCandidate[] {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const activeOrch = (t: Task) => {
    const p = t.parentId ? byId.get(t.parentId) : t.orch ? t : undefined
    return !!p?.orch && ['planning', 'review', 'running', 'gate'].includes(p.orch.phase)
  }
  const out: CleanupCandidate[] = []
  for (const t of tasks) {
    const w = t.worktree
    if (!w || w.removedAt) continue
    const base = { taskId: t.id, title: t.title, branch: w.branch, path: w.path }
    const ageDays = (ctx.now - t.updatedAt) / DAY
    if (ctx.isRunning(t.id) || t.status === 'running') out.push({ ...base, action: 'skip', reason: '실행 중' })
    else if (activeOrch(t)) out.push({ ...base, action: 'skip', reason: '진행 중인 오케스트레이션' })
    else if (ageDays < rule.olderThanDays) out.push({ ...base, action: 'skip', reason: `최근 변경 (${Math.floor(ageDays)}일 전)` })
    else if (t.status === 'idle' && !w.mergedAt) out.push({ ...base, action: 'skip', reason: '아직 실행 전' })
    else {
      const d = ctx.dirty(t.id)
      if (d === undefined) out.push({ ...base, action: 'remove', reason: '폴더 없음 (기록만 정리)' })
      else if (d > 0) out.push({ ...base, action: 'skip', reason: `커밋 안 된 변경 ${d}개` })
      else if (w.mergedAt) out.push({ ...base, action: 'remove+branch', reason: `원본에 합쳐짐 · ${Math.floor(ageDays)}일 지남` })
      else out.push({ ...base, action: 'remove', reason: `${Math.floor(ageDays)}일 지남 (브랜치는 남김)` })
    }
  }
  return out
}
