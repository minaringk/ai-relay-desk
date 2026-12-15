// 오케스트레이터에 넣을 실제 git 동작 (메인 프로세스·테스트 공용)
import { execFile } from 'node:child_process'
import type { Engine } from '../engine'
import type { OrchDeps } from '../orchestrator'
import type { Store } from '../store'
import { commitAll, createTaskWorktree, diffStatSince, mergeIntoTarget, removeTaskWorktree } from './worktree'

const git = (cwd: string, args: string[]) => new Promise<void>((r, j) => execFile('git', args, { cwd, timeout: 60_000 }, (e) => (e ? j(e) : r())))

export function nodeOrchDeps(engine: Engine, store: Store, worktreeRoot: string): OrchDeps {
  return {
    engine,
    // 하위 워크트리는 통합 워크트리(부모)의 현재 커밋에서 만든다 → 앞서 합쳐진 작업이 보인다
    createChildWorktree: (parent, title) => createTaskWorktree({ workdir: parent.worktree!.path, root: worktreeRoot, id: crypto.randomUUID(), title }),
    commitAll: async (dir, message) => {
      try {
        return await commitAll(dir, message)
      } catch (e) {
        if (/커밋할 변경이 없습니다/.test((e as Error).message)) return undefined
        throw e
      }
    },
    merge: (child, message) => mergeIntoTarget(child, { message }),
    removeWorktree: (info, deleteBranch) => removeTaskWorktree(info, deleteBranch),
    // 앱이 관리하는 통합 워크트리만 대상 (계획 모델이 실수로 고친 파일 되돌리기)
    resetClean: async (dir) => {
      await git(dir, ['reset', '--hard', '-q'])
      await git(dir, ['clean', '-fdq'])
    },
    diffStat: (dir, base) => diffStatSince(dir, base),
    assistantItems: (id) =>
      store
        .listItems(id)
        .filter((i) => i.kind === 'assistant' && i.content)
        .map((i) => ({ id: i.id, content: i.content })),
    lastAssistantText: (id) =>
      store
        .listItems(id)
        .filter((i) => i.kind === 'assistant' && i.content)
        .slice(-1)[0]?.content
  }
}
