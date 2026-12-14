// 작업별 git 워크트리 + 변경 사항(diff). 원본 저장소의 작업 트리는 건드리지 않고,
// `git worktree add`로 새 브랜치를 앱 전용 폴더에 만들어 그 안에서 에이전트가 일하게 한다.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, normalize, relative } from 'node:path'
import type { DiffFile, WorktreeInfo } from '../types'

const MAX_DIFF = 400_000

function git(cwd: string, args: string[], timeout = 30_000): Promise<{ ok: boolean; code: number; out: string; err: string }> {
  return new Promise((r) =>
    execFile('git', ['-c', 'core.quotepath=off', ...args], { cwd, timeout, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }, (e, out, err) =>
      r({ ok: !e, code: e ? Number((e as NodeJS.ErrnoException & { code?: number }).code ?? 1) : 0, out: String(out ?? ''), err: String(err ?? '') })
    )
  )
}

/** 폴더가 속한 git 저장소 정보. 저장소가 아니면 undefined */
export async function repoInfo(dir: string): Promise<{ root: string; branch: string; head?: string; dirty: number; isWorktree: boolean } | undefined> {
  if (!dir || !existsSync(dir)) return undefined
  const top = await git(dir, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return undefined
  const root = top.out.trim()
  const [br, head, st, common] = await Promise.all([
    git(root, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(root, ['rev-parse', 'HEAD']),
    git(root, ['status', '--porcelain']),
    git(root, ['rev-parse', '--git-common-dir'])
  ])
  const commonDir = common.out.trim()
  return {
    root,
    branch: br.ok ? br.out.trim() : '',
    head: head.ok ? head.out.trim() : undefined,
    dirty: st.out.split('\n').filter(Boolean).length,
    // 링크된 워크트리면 공용 .git이 다른 곳에 있다
    isWorktree: !!commonDir && normalize(isAbsolute(commonDir) ? commonDir : join(root, commonDir)) !== normalize(join(root, '.git'))
  }
}

/** 브랜치 이름에 쓸 짧은 영문 조각 */
export function branchSlug(title: string): string {
  const s = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
    .replace(/-+$/, '')
  return s || 'task'
}

/**
 * 작업 전용 워크트리 만들기: <root>/<저장소이름>-<id8>, 브랜치 relay/<slug>-<id6>.
 * 기준은 원본 저장소의 현재 커밋(HEAD). 원본의 커밋 안 된 변경은 따라오지 않는다.
 */
export async function createTaskWorktree(opts: { workdir: string; root: string; id: string; title: string; baseRef?: string }): Promise<{ info: WorktreeInfo; workdir: string }> {
  const repo = await repoInfo(opts.workdir)
  if (!repo) throw new Error('git 저장소가 아니어서 워크트리를 만들 수 없습니다.')
  if (!repo.head) throw new Error('커밋이 하나도 없는 저장소라 워크트리를 만들 수 없습니다. 먼저 커밋해 주세요.')
  // 프로젝트에 기준(브랜치·태그·origin/main 등)을 정해 두었으면 그 커밋에서 시작
  if (opts.baseRef?.trim()) {
    const ref = opts.baseRef.trim()
    if (ref.startsWith('-')) throw new Error('잘못된 기준 이름')
    const r = await git(repo.root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    if (!r.ok) throw new Error(`기준 '${ref}'을(를) 찾을 수 없습니다. 프로젝트 설정에서 기준을 확인하세요.`)
    repo.head = r.out.trim()
    repo.branch = ref
  }
  const short = opts.id.replace(/[^a-zA-Z0-9]/g, '')
  const path = join(opts.root, `${basename(repo.root).replace(/[^\w.-]/g, '_')}-${short.slice(0, 8)}`)
  const branch = `relay/${branchSlug(opts.title)}-${short.slice(0, 6)}`
  const r = await git(repo.root, ['worktree', 'add', '-b', branch, path, repo.head], 120_000)
  if (!r.ok) throw new Error(`워크트리를 만들지 못했습니다: ${(r.err || r.out).trim().slice(0, 300)}`)
  // 원본에서 하위 폴더를 골랐다면 워크트리 안의 같은 하위 폴더에서 일한다
  const rel = relative(repo.root, opts.workdir)
  const workdir = rel && !rel.startsWith('..') ? join(path, rel) : path
  return { info: { repo: repo.root, path, branch, baseCommit: repo.head, baseBranch: repo.branch, createdAt: Date.now() }, workdir }
}

/** 워크트리 지우기. 브랜치는 deleteBranch일 때만 지운다 (커밋한 작업을 잃지 않도록 기본은 유지) */
export async function removeTaskWorktree(info: WorktreeInfo, deleteBranch: boolean): Promise<void> {
  if (existsSync(info.path)) {
    const r = await git(info.repo, ['worktree', 'remove', '--force', info.path], 60_000)
    if (!r.ok) throw new Error(`워크트리를 지우지 못했습니다: ${(r.err || r.out).trim().slice(0, 300)}`)
  } else await git(info.repo, ['worktree', 'prune'])
  if (deleteBranch) {
    const r = await git(info.repo, ['branch', '-D', info.branch])
    if (!r.ok) throw new Error(`브랜치를 지우지 못했습니다: ${(r.err || r.out).trim().slice(0, 300)}`)
  }
}

const countLines = (file: string): number => {
  try {
    if (statSync(file).size > 2_000_000) return 0
    const s = readFileSync(file, 'utf8')
    return s ? s.split('\n').length - (s.endsWith('\n') ? 1 : 0) : 0
  } catch {
    return 0
  }
}

/** 기준 커밋 대비 바뀐 파일 (커밋한 것 + 커밋 안 한 것 + 새 파일) */
export async function listChanges(dir: string, base = 'HEAD'): Promise<DiffFile[]> {
  const [ns, num, untracked] = await Promise.all([
    git(dir, ['diff', '--no-renames', '--name-status', base]),
    git(dir, ['diff', '--no-renames', '--numstat', base]),
    git(dir, ['ls-files', '--others', '--exclude-standard'])
  ])
  if (!ns.ok && !untracked.ok) throw new Error((ns.err || '변경 사항을 읽지 못했습니다.').trim().slice(0, 300))
  const stats = new Map<string, { add: number; del: number; binary: boolean }>()
  for (const l of num.out.split('\n')) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(l)
    if (m) stats.set(m[3], { add: m[1] === '-' ? 0 : Number(m[1]), del: m[2] === '-' ? 0 : Number(m[2]), binary: m[1] === '-' })
  }
  const files: DiffFile[] = []
  for (const l of ns.out.split('\n')) {
    const m = /^([AMDTU])\t(.+)$/.exec(l)
    if (!m) continue
    const s = stats.get(m[2])
    files.push({ path: m[2], status: m[1] === 'T' || m[1] === 'U' ? 'M' : (m[1] as DiffFile['status']), add: s?.add ?? 0, del: s?.del ?? 0, binary: s?.binary })
  }
  for (const p of untracked.out.split('\n').filter(Boolean)) files.push({ path: p, status: '?', add: countLines(join(dir, p)), del: 0 })
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

/** 파일 하나의 unified diff. file은 listChanges가 돌려준 상대 경로여야 한다 */
export async function fileDiff(dir: string, file: string, base = 'HEAD'): Promise<string> {
  if (!file || isAbsolute(file) || normalize(file).split(/[\\/]/).includes('..')) throw new Error('잘못된 파일 경로')
  const changes = await listChanges(dir, base)
  const f = changes.find((c) => c.path === file)
  if (!f) throw new Error('변경된 파일이 아닙니다.')
  // 새 파일은 /dev/null과 비교 (차이가 있으면 종료 코드 1이 정상)
  const r = f.status === '?' ? await git(dir, ['diff', '--no-index', '--', '/dev/null', file]) : await git(dir, ['diff', '--no-renames', base, '--', file])
  const out = r.out
  return out.length > MAX_DIFF ? out.slice(0, MAX_DIFF) + `\n… (${Math.round(out.length / 1024)}KB 중 앞부분만 표시)` : out
}

/** 인계 패킷용 요약: 기준 대비 diff --stat + 새 파일 목록 */
export async function diffStatSince(dir: string, base = 'HEAD'): Promise<string> {
  const [stat, untracked] = await Promise.all([git(dir, ['diff', '--stat', base]), git(dir, ['ls-files', '--others', '--exclude-standard'])])
  if (!stat.ok && !untracked.ok) return ''
  const news = untracked.out.split('\n').filter(Boolean)
  return [stat.out.trim(), news.length ? `새 파일:\n${news.slice(0, 30).map((p) => `  ${p}`).join('\n')}${news.length > 30 ? `\n  … 외 ${news.length - 30}개` : ''}` : '']
    .filter(Boolean)
    .join('\n')
}

// ---------- 소스 관리: 커밋 → 원본에 합치기 / 푸시 + PR ----------

export interface SourceStatus {
  /** 워크트리에 커밋 안 된 변경 파일 수 */
  uncommitted: number
  /** 기준 커밋 이후 이 브랜치의 커밋 */
  commits: { hash: string; subject: string }[]
  /** 원본 저장소의 현재 브랜치 (합칠 대상) */
  targetBranch: string
  /** 원본 저장소에 커밋 안 된 변경 수 (합치기 전에 확인) */
  targetDirty: number
  /** 이 브랜치가 이미 대상 브랜치에 들어갔는지 */
  merged: boolean
  /** origin 원격이 있는지 (푸시·PR 가능 여부) */
  hasRemote: boolean
  remoteUrl?: string
}

/** 워크트리 브랜치의 소스 관리 상태 */
export async function sourceStatus(info: WorktreeInfo): Promise<SourceStatus> {
  const branchHead = (await git(info.path, ['rev-parse', 'HEAD'])).out.trim()
  const [st, log, target, tdirty, remote] = await Promise.all([
    git(info.path, ['status', '--porcelain']),
    git(info.path, ['log', '--format=%h%x09%s', `${info.baseCommit}..HEAD`]),
    git(info.repo, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(info.repo, ['status', '--porcelain', '--untracked-files=no']),
    git(info.repo, ['remote', 'get-url', 'origin'])
  ])
  const commits = log.out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [hash, ...rest] = l.split('\t')
      return { hash, subject: rest.join('\t') }
    })
  const targetBranch = target.ok ? target.out.trim() : ''
  // squash로 합친 경우는 이력상 조상이 아니므로, 합칠 때의 브랜치 끝과 지금이 같으면 합쳐진 것으로 본다
  const merged = commits.length > 0 && ((!!info.mergedBranchHead && info.mergedBranchHead === branchHead) || (await git(info.repo, ['merge-base', '--is-ancestor', info.branch, 'HEAD'])).ok)
  return {
    uncommitted: st.out.split('\n').filter(Boolean).length,
    commits,
    targetBranch,
    targetDirty: tdirty.out.split('\n').filter(Boolean).length,
    merged,
    hasRemote: remote.ok && !!remote.out.trim(),
    remoteUrl: remote.ok ? remote.out.trim().replace(/\/\/[^@/]+@/, '//') : undefined
  }
}

/** 워크트리의 모든 변경(새 파일 포함)을 커밋. 작성자는 사용자의 git 설정을 따른다 */
export async function commitAll(dir: string, message: string): Promise<string> {
  const msg = message.trim()
  if (!msg) throw new Error('커밋 메시지를 입력하세요.')
  const add = await git(dir, ['add', '-A'])
  if (!add.ok) throw new Error(`git add 실패: ${(add.err || add.out).trim().slice(0, 300)}`)
  const c = await git(dir, ['commit', '-m', msg])
  if (!c.ok) {
    const out = (c.err || c.out).trim()
    if (/nothing to commit/i.test(c.out + c.err)) throw new Error('커밋할 변경이 없습니다.')
    if (/user\.(name|email)|Please tell me who you are/i.test(out)) throw new Error('git 사용자 이름·이메일이 설정되어 있지 않습니다. 터미널에서 git config --global user.name / user.email 을 설정하세요.')
    throw new Error(`커밋 실패: ${out.slice(0, 300)}`)
  }
  return (await git(dir, ['rev-parse', '--short', 'HEAD'])).out.trim()
}

/**
 * 원본 저장소의 현재 브랜치에 워크트리 브랜치를 합친다.
 * - 원본에 커밋 안 된 (추적 중인) 변경이 있으면 거부
 * - 충돌이 나면 합치기를 취소(merge --abort)하고 충돌 파일을 알려 준다 → 원본은 원래대로
 * squash면 하나의 커밋으로 합친다.
 */
export async function mergeIntoTarget(info: WorktreeInfo, opts: { squash?: boolean; message?: string } = {}): Promise<{ ok: true; head: string; branchHead: string } | { ok: false; conflicts: string[]; message: string }> {
  const st = await sourceStatus(info)
  if (st.uncommitted) return { ok: false, conflicts: [], message: `워크트리에 커밋 안 된 변경이 ${st.uncommitted}개 있습니다. 먼저 커밋하세요.` }
  if (!st.commits.length) return { ok: false, conflicts: [], message: '합칠 커밋이 없습니다.' }
  if (st.targetDirty) return { ok: false, conflicts: [], message: `원본 저장소(${st.targetBranch})에 커밋 안 된 변경이 ${st.targetDirty}개 있어 합치지 않았습니다. 원본을 먼저 정리하세요.` }
  if (st.targetBranch === info.branch) return { ok: false, conflicts: [], message: '원본이 같은 브랜치를 보고 있습니다.' }
  const msg = opts.message?.trim() || `Merge ${info.branch}`
  const r = opts.squash ? await git(info.repo, ['merge', '--squash', info.branch], 120_000) : await git(info.repo, ['merge', '--no-ff', '-m', msg, info.branch], 120_000)
  if (!r.ok) {
    const conflicts = (await git(info.repo, ['diff', '--name-only', '--diff-filter=U'])).out.split('\n').filter(Boolean)
    if (opts.squash) await git(info.repo, ['reset', '--merge'])
    else await git(info.repo, ['merge', '--abort'])
    return { ok: false, conflicts, message: conflicts.length ? `충돌이 나서 합치기를 취소했습니다 (원본은 그대로): ${conflicts.slice(0, 8).join(', ')}` : `합치기 실패: ${(r.err || r.out).trim().slice(0, 300)}` }
  }
  if (opts.squash) {
    // 이미 같은 내용이 들어가 있으면 squash로 바뀌는 게 없다
    if ((await git(info.repo, ['diff', '--cached', '--quiet'])).ok) return { ok: false, conflicts: [], message: '이미 합쳐진 내용이라 바뀌는 것이 없습니다.' }
    const c = await git(info.repo, ['commit', '-m', msg])
    if (!c.ok) {
      await git(info.repo, ['reset', '--merge'])
      return { ok: false, conflicts: [], message: `squash 커밋 실패: ${(c.err || c.out).trim().slice(0, 300)}` }
    }
  }
  return { ok: true, head: (await git(info.repo, ['rev-parse', '--short', 'HEAD'])).out.trim(), branchHead: (await git(info.path, ['rev-parse', 'HEAD'])).out.trim() }
}

/** origin에 브랜치 푸시 (사용자가 버튼을 눌렀을 때만 — 외부로 나가는 유일한 git 동작) */
export async function pushBranch(info: WorktreeInfo): Promise<void> {
  const r = await git(info.path, ['push', '-u', 'origin', info.branch], 180_000)
  if (!r.ok) throw new Error(`푸시 실패: ${(r.err || r.out).trim().slice(-400)}`)
}

/** 저장소의 브랜치·원격 브랜치·태그 이름 (기준 고르기용) */
export async function listRefs(dir: string): Promise<string[]> {
  const r = await git(dir, ['for-each-ref', '--format=%(refname:short)', '--sort=-committerdate', 'refs/heads', 'refs/remotes', 'refs/tags'])
  return r.out.split('\n').filter((x) => x && !x.endsWith('/HEAD')).slice(0, 200)
}

/** 커밋 안 된 변경 수 (폴더가 없으면 undefined) */
export async function dirtyCount(dir: string): Promise<number | undefined> {
  if (!existsSync(dir)) return undefined
  const r = await git(dir, ['status', '--porcelain'])
  return r.ok ? r.out.split('\n').filter(Boolean).length : undefined
}
