import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { branchSlug, commitAll, createTaskWorktree, diffStatSince, fileDiff, listChanges, mergeIntoTarget, removeTaskWorktree, repoInfo, sourceStatus } from './worktree'

process.env.GIT_AUTHOR_NAME = 't'
process.env.GIT_AUTHOR_EMAIL = 't@t'
process.env.GIT_COMMITTER_NAME = 't'
process.env.GIT_COMMITTER_EMAIL = 't@t'
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })

function makeRepo() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'relay-wt-')))
  const repo = join(base, 'my repo')
  mkdirSync(join(repo, 'pkg', 'sub'), { recursive: true })
  g(base, 'init', '-q', '-b', 'main', repo)
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
  writeFileSync(join(repo, 'gone.txt'), 'bye\n')
  writeFileSync(join(repo, 'pkg', 'sub', 'x.ts'), 'export const x = 1\n')
  g(repo, 'add', '-A')
  g(repo, 'commit', '-qm', 'init')
  return { base, repo }
}

describe('작업별 git 워크트리', () => {
  it('저장소 정보, 브랜치 이름 조각', async () => {
    const { base, repo } = makeRepo()
    const info = await repoInfo(join(repo, 'pkg'))
    expect(info).toMatchObject({ root: repo, branch: 'main', dirty: 0, isWorktree: false })
    expect(await repoInfo(base)).toBeUndefined()
    expect(branchSlug('Fix the Parser bug!! 한글')).toBe('fix-the-parser-bug')
    expect(branchSlug('딥러닝')).toBe('task')
  })

  it('워크트리 생성(하위 폴더 유지) → 원본은 그대로, 변경 목록·diff·요약 → 삭제(브랜치는 유지)', async () => {
    const { base, repo } = makeRepo()
    writeFileSync(join(repo, 'a.txt'), 'dirty in original\n') // 원본의 커밋 안 된 변경은 따라오지 않음
    const { info, workdir } = await createTaskWorktree({ workdir: join(repo, 'pkg'), root: join(base, 'wts'), id: 'abcdef123456', title: 'Fix parser' })
    expect(info.branch).toBe('relay/fix-parser-abcdef')
    expect(workdir).toBe(join(info.path, 'pkg'))
    expect(readFileSync(join(info.path, 'a.txt'), 'utf8')).toBe('one\ntwo\n')
    expect((await repoInfo(info.path))?.isWorktree).toBe(true)

    // 워크트리 안에서 작업: 수정·삭제·새 파일, 일부는 커밋까지
    writeFileSync(join(info.path, 'a.txt'), 'one\nTWO\nthree\n')
    g(info.path, 'rm', '-q', 'gone.txt')
    g(info.path, 'commit', '-qm', 'remove gone')
    writeFileSync(join(info.path, 'new file.md'), '# 새\n내용\n')
    const changes = await listChanges(info.path, info.baseCommit)
    expect(changes).toEqual([
      { path: 'a.txt', status: 'M', add: 2, del: 1, binary: false },
      { path: 'gone.txt', status: 'D', add: 0, del: 1, binary: false },
      { path: 'new file.md', status: '?', add: 2, del: 0 }
    ])
    expect(await fileDiff(info.path, 'a.txt', info.baseCommit)).toContain('+TWO')
    expect(await fileDiff(info.path, 'new file.md', info.baseCommit)).toContain('+# 새')
    await expect(fileDiff(info.path, '../a.txt', info.baseCommit)).rejects.toThrow('잘못된')
    await expect(fileDiff(info.path, 'pkg/sub/x.ts', info.baseCommit)).rejects.toThrow('변경된 파일이 아닙니다')
    const stat = await diffStatSince(info.path, info.baseCommit)
    expect(stat).toContain('a.txt')
    expect(stat).toContain('새 파일:\n  new file.md')
    // 원본 저장소는 그대로
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('dirty in original\n')
    expect(existsSync(join(repo, 'gone.txt'))).toBe(true)

    await removeTaskWorktree(info, false)
    expect(existsSync(info.path)).toBe(false)
    expect(g(repo, 'branch', '--list', info.branch)).toContain(info.branch)
    await removeTaskWorktree(info, true)
    expect(g(repo, 'branch', '--list', info.branch).trim()).toBe('')
  })

  it('git 저장소가 아니거나 커밋이 없으면 거부', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'relay-wt-')))
    await expect(createTaskWorktree({ workdir: base, root: join(base, 'w'), id: 'x1', title: 't' })).rejects.toThrow('git 저장소가 아니어서')
    g(base, 'init', '-q', join(base, 'empty'))
    await expect(createTaskWorktree({ workdir: join(base, 'empty'), root: join(base, 'w'), id: 'x1', title: 't' })).rejects.toThrow('커밋이 하나도 없는')
  })
})

describe('소스 관리: 커밋 → 원본에 합치기', () => {
  it('커밋 안 된 변경이 있으면 합치기 거부 → 커밋 → 합치기(--no-ff) → merged', async () => {
    const { base, repo } = makeRepo()
    const { info } = await createTaskWorktree({ workdir: repo, root: join(base, 'wts'), id: 'merge0001', title: 'm' })
    writeFileSync(join(info.path, 'a.txt'), 'one\ntwo\nthree\n')
    let st = await sourceStatus(info)
    expect(st).toMatchObject({ uncommitted: 1, commits: [], targetBranch: 'main', targetDirty: 0, merged: false, hasRemote: false })
    expect(await mergeIntoTarget(info)).toMatchObject({ ok: false, message: expect.stringContaining('커밋 안 된 변경') })
    await expect(commitAll(info.path, '  ')).rejects.toThrow('메시지')
    await commitAll(info.path, 'three 추가')
    await expect(commitAll(info.path, 'again')).rejects.toThrow('커밋할 변경이 없습니다')
    st = await sourceStatus(info)
    expect(st.commits.map((c) => c.subject)).toEqual(['three 추가'])
    // 원본에 추적 중인 파일 변경이 있으면 거부
    writeFileSync(join(repo, 'gone.txt'), 'dirty\n')
    expect(await mergeIntoTarget(info)).toMatchObject({ ok: false, message: expect.stringContaining('원본 저장소') })
    g(repo, 'checkout', '--', 'gone.txt')
    const r = await mergeIntoTarget(info, { message: 'Merge m' })
    expect(r.ok).toBe(true)
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n')
    expect(g(repo, 'log', '-1', '--format=%s').trim()).toBe('Merge m')
    expect((await sourceStatus(info)).merged).toBe(true)
  })

  it('squash 합치기는 커밋 하나, 충돌이면 취소하고 원본은 그대로', async () => {
    const { base, repo } = makeRepo()
    const a = (await createTaskWorktree({ workdir: repo, root: join(base, 'wts'), id: 'squash001', title: 's' })).info
    writeFileSync(join(a.path, 'x1.txt'), '1\n')
    await commitAll(a.path, 'c1')
    writeFileSync(join(a.path, 'x2.txt'), '2\n')
    await commitAll(a.path, 'c2')
    const before = Number(g(repo, 'rev-list', '--count', 'HEAD').trim())
    const sq = await mergeIntoTarget(a, { squash: true, message: 'squash s' })
    expect(sq.ok).toBe(true)
    // squash는 이력상 조상이 아니어도, 합칠 때의 브랜치 끝을 기억하면 합쳐짐으로 본다
    expect((await sourceStatus(a)).merged).toBe(false)
    expect((await sourceStatus({ ...a, mergedBranchHead: sq.ok ? sq.branchHead : '' })).merged).toBe(true)
    expect(await mergeIntoTarget(a, { squash: true })).toMatchObject({ ok: false, message: expect.stringContaining('이미 합쳐진') })
    expect(Number(g(repo, 'rev-list', '--count', 'HEAD').trim())).toBe(before + 1)

    // 충돌: 원본과 워크트리가 같은 줄을 다르게 고침
    const b = (await createTaskWorktree({ workdir: repo, root: join(base, 'wts'), id: 'confl0001', title: 'c' })).info
    writeFileSync(join(b.path, 'a.txt'), 'WORKTREE\n')
    await commitAll(b.path, 'wt change')
    writeFileSync(join(repo, 'a.txt'), 'ORIGINAL\n')
    g(repo, 'commit', '-qam', 'orig change')
    const head = g(repo, 'rev-parse', 'HEAD').trim()
    const r = await mergeIntoTarget(b)
    expect(r).toMatchObject({ ok: false, conflicts: ['a.txt'] })
    expect(g(repo, 'rev-parse', 'HEAD').trim()).toBe(head)
    expect(g(repo, 'status', '--porcelain').trim()).toBe('')
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('ORIGINAL\n')
  })
})

describe('프로젝트 기준(baseRef)', () => {
  it('기준 브랜치의 커밋에서 워크트리를 만들고, 없는 기준은 거부', async () => {
    const { base, repo } = makeRepo()
    g(repo, 'checkout', '-qb', 'release')
    writeFileSync(join(repo, 'a.txt'), 'release\n')
    g(repo, 'commit', '-qam', 'release change')
    g(repo, 'checkout', '-q', 'main')
    const { info } = await createTaskWorktree({ workdir: repo, root: join(base, 'wts'), id: 'baseref01', title: 'b', baseRef: 'release' })
    expect(readFileSync(join(info.path, 'a.txt'), 'utf8')).toBe('release\n')
    expect(info.baseBranch).toBe('release')
    await expect(createTaskWorktree({ workdir: repo, root: join(base, 'wts'), id: 'baseref02', title: 'b', baseRef: 'nope' })).rejects.toThrow("기준 'nope'")
    const { listRefs } = await import('./worktree')
    expect(await listRefs(repo)).toEqual(expect.arrayContaining(['main', 'release', info.branch]))
  })
})
