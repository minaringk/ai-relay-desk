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
export async function createTaskWorktree(opts: { workdir: string; root: string; id: string; title: string }): Promise<{ info: WorktreeInfo; workdir: string }> {
  const repo = await repoInfo(opts.workdir)
  if (!repo) throw new Error('git 저장소가 아니어서 워크트리를 만들 수 없습니다.')
  if (!repo.head) throw new Error('커밋이 하나도 없는 저장소라 워크트리를 만들 수 없습니다. 먼저 커밋해 주세요.')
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

/** 링크된 워크트리라도 원본(메인) 저장소 폴더를 돌려준다 */
export async function mainRepoOf(dir: string): Promise<string | undefined> {
  const r = await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (!r.ok) return undefined
  const common = r.out.trim()
  return common.endsWith('/.git') ? common.slice(0, -5) : undefined
}
