// 작업의 폴더 참조: 화면에서 "작업id#번호"로 추가 폴더를 가리킨다 (0 = 주 폴더)
import type { Task, WorktreeInfo } from './types'

export function splitTaskRef(ref: string): { id: string; fi: number } {
  const m = /^(.*)#(\d+)$/.exec(String(ref))
  return m ? { id: m[1], fi: Number(m[2]) } : { id: String(ref), fi: 0 }
}

/** fi번째 폴더의 작업 경로·워크트리 (0 = 주 폴더) */
export function taskFolderAt(t: Task, fi: number): { workdir?: string; worktree?: WorktreeInfo } {
  if (!fi) return { workdir: t.workdir, worktree: t.worktree }
  const f = t.folders?.[fi - 1]
  if (!f) throw new Error('작업 폴더를 찾을 수 없습니다.')
  return { workdir: f.path, worktree: f.worktree }
}

/** fi번째 폴더의 워크트리 정보를 바꾼 작업 패치 */
export function patchFolderWorktree(t: Task, fi: number, worktree: WorktreeInfo): Partial<Task> {
  if (!fi) return { worktree }
  return { folders: (t.folders ?? []).map((f, i) => (i === fi - 1 ? { ...f, worktree } : f)) }
}
