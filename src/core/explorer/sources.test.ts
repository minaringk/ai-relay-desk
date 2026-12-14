import { cpSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync, appendFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { ExplorerIndex } from './indexer'
import { containsSecret, redactSecrets } from './redact'
import { claudeSource } from './sources/claude'
import { codexSource } from './sources/codex'
import { geminiSource } from './sources/gemini'
import { collectGit, parseGitStatus, parseWorktreePorcelain } from './sources/git'
import { collectOrca, parseOrcaAgents, parseOrcaRead, parseOrcaWorktrees } from './sources/orca'
import type { FileSource } from './sources/common'

// 비밀 값 패턴을 저장소에 커밋하지 않도록 테스트 실행 중에 조립
const FAKE = {
  anthropic: 'sk-ant-' + 'api03-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4',
  github: 'ghp' + '_' + 'abcdefghijklmnopqrstuvwxyz0123456789',
  google: 'AI' + 'za' + 'SyA-1234567890abcdefghijklmnopqrstu'
}

const FIXTURES = join(__dirname, '__fixtures__')

/** fixture를 임시 폴더로 복사하고 자리표시자를 가짜 키로 바꿈 (원본 fixture는 건드리지 않음) */
function stage(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-explorer-'))
  cpSync(FIXTURES, dir, { recursive: true })
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else {
        const s = readFileSync(p, 'utf8')
        if (s.includes('__SECRET_'))
          writeFileSync(p, s.replace('__SECRET_ANTHROPIC__', FAKE.anthropic).replace('__SECRET_GITHUB__', FAKE.github).replace('__SECRET_GOOGLE__', FAKE.google))
      }
    }
  }
  walk(dir)
  return dir
}

async function parseAll(src: FileSource) {
  const files = await src.listFiles()
  const out = []
  for (const f of files) out.push({ file: f, ...(await src.parse(f)) })
  return out
}

let dir: string
beforeEach(() => {
  dir = stage()
})

describe('Claude Code 파서', () => {
  it('세션 요약: 메타/주입/도구결과/사이드체인 제외, 제목·모델·브랜치·cwd', async () => {
    const src = claudeSource(join(dir, 'claude'))
    const files = await src.listFiles()
    // subagents/*.jsonl 은 세션이 아니므로 제외
    expect(files.map((f) => f.path.split('/').pop()).sort()).toEqual(['11111111-aaaa-bbbb-cccc-000000000001.jsonl', '22222222-aaaa-bbbb-cccc-000000000002.jsonl'])
    const res = await parseAll(src)
    const items = res.flatMap((r) => r.items.map((i) => i.item))
    expect(items).toHaveLength(1) // 메타 줄만 있는 세션은 제외
    const it = items[0]
    expect(it).toMatchObject({
      id: 'claude:11111111-aaaa-bbbb-cccc-000000000001',
      kind: 'session',
      project: '/Users/dev/proj/app',
      branch: 'feature/login',
      title: '로그인 비밀번호 검증',
      firstMessage: '로그인 폼에 비밀번호 검증을 추가해줘',
      messageCount: 3
    })
    expect(it.models.sort()).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5'])
    expect(it.lastActivity).toBe(Date.parse('2026-12-01T00:02:00Z'))
    expect(res.flatMap((r) => r.warnings)).toEqual(['1줄을 해석하지 못해 건너뜀'])
  })

  it('대화 본문: 텍스트·도구 호출·도구 결과, thinking 제외', async () => {
    const src = claudeSource(join(dir, 'claude'))
    const [r] = (await parseAll(src)).filter((x) => x.items.length)
    const msgs = await src.readMessages(r.items[0].item)
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'assistant'])
    expect(msgs[2].text).toContain('Edit')
    expect(msgs[3].text).toContain('파일 수정됨')
    expect(msgs.some((m) => m.text.includes('생각 중'))).toBe(false)
    expect(msgs.some((m) => m.text.includes('서브에이전트'))).toBe(false)
  })
})

describe('Codex 파서', () => {
  it('현재 형식 + 예전 형식, 주입된 user 지침 제외, 상태·모델·브랜치', async () => {
    const src = codexSource(join(dir, 'codex'), () => Date.parse('2026-12-01T00:05:00Z'))
    const res = await parseAll(src)
    const items = res.flatMap((r) => r.items.map((i) => i.item))
    expect(items).toHaveLength(2)
    const cur = items.find((i) => i.nativeId === '019a0000-1111-7222-8333-444455556666')!
    expect(cur).toMatchObject({ project: '/Users/dev/proj/api', branch: 'main', firstMessage: 'API 응답 캐시를 붙여줘', status: 'done', models: ['gpt-5.5-codex'], messageCount: 2 })
    const old = items.find((i) => i.nativeId === '019a0000-1111-7222-8333-000000000000')!
    expect(old.firstMessage).toBe('예전 형식 질문')
    // 깨진 파일: 항목 없이 경고만
    const broken = res.find((r) => r.file.path.endsWith('rollout-broken.jsonl'))!
    expect(broken.items).toHaveLength(0)
    expect(broken.warnings.join()).toMatch(/해석하지 못해/)
    const msgs = await src.readMessages(cur)
    expect(msgs.map((m) => m.role)).toEqual(['user', 'tool', 'tool', 'assistant'])
    expect(msgs[3].model).toBe('gpt-5.5-codex')
  })
})

describe('Gemini CLI 파서', () => {
  it('chats jsonl(헤더·$set 패치), 예전 json, logs.json(채팅 없는 세션만)', async () => {
    const src = geminiSource(join(dir, 'gemini'))
    const items = (await parseAll(src)).flatMap((r) => r.items.map((i) => i.item))
    const byId = Object.fromEntries(items.map((i) => [i.nativeId, i]))
    expect(Object.keys(byId).sort()).toEqual(['aaaa1111-0000-0000-0000-000000000001', 'bbbb2222-0000-0000-0000-000000000002', 'cccc3333-0000-0000-0000-000000000003'])
    expect(byId['aaaa1111-0000-0000-0000-000000000001']).toMatchObject({
      project: '/Users/dev/proj/web',
      firstMessage: '다크 모드 추가',
      models: ['gemini-2.5-pro'],
      lastActivity: Date.parse('2026-12-01T00:00:09Z'),
      messageCount: 2
    })
    expect(byId['bbbb2222-0000-0000-0000-000000000002']).toMatchObject({ project: '/Users/dev/proj/old', models: ['gemini-2.5-flash'] })
    // logs.json 에서 온 세션은 채팅 파일에 없는 것만, 사용자 입력만
    expect(byId['cccc3333-0000-0000-0000-000000000003']).toMatchObject({ messageCount: 2, extra: { promptsOnly: true } })
    const msgs = await src.readMessages(byId['aaaa1111-0000-0000-0000-000000000001'])
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'system'])
    expect((await src.readMessages(byId['cccc3333-0000-0000-0000-000000000003'])).map((m) => m.text)).toEqual(['로그에만 남은 세션', '두 번째 입력'])
  })
})

describe('Orca 파서', () => {
  const load = (n: string) => JSON.parse(readFileSync(join(dir, 'orca', n), 'utf8'))
  it('워크트리: 보관된 것 제외, 메인 경로를 묶음 키로', () => {
    const w = parseOrcaWorktrees(load('worktrees.json'))
    expect(w.map((x) => x.project)).toEqual(['/Users/dev/proj/app', '/Users/dev/orca/workspaces/app/feat', '/Users/dev'])
    expect(w[1]).toMatchObject({ branch: 'feat', extra: { main: '/Users/dev/proj/app' } })
  })
  it('에이전트: 상태 매핑·워크트리 경로', () => {
    const a = parseOrcaAgents(load('agents.json'))
    expect(a[0]).toMatchObject({ id: 'orca:agent:orca-s1', status: 'running', project: '/Users/dev/orca/workspaces/app/feat', models: ['codex'], title: '로그인 리팩터' })
    expect(a[1]).toMatchObject({ status: 'done', title: 'home / ~' })
  })
  it('본문 읽기 / CLI 실패는 경고로', async () => {
    expect(parseOrcaRead(load('read.json')).map((m) => m.role)).toEqual(['user', 'tool', 'assistant'])
    const r = await collectOrca(async (_b, args) => {
      if (args[0] === 'worktree') throw new Error('runtime not reachable')
      return load('agents.json')
    })
    expect(r.items).toHaveLength(2)
    expect(r.warnings[0]).toContain('runtime not reachable')
  })
})

describe('git 워크트리', () => {
  it('porcelain 파싱', () => {
    const out = 'worktree /r/main\nHEAD abc123\nbranch refs/heads/main\n\nworktree /r/wt1\nHEAD def456\ndetached\n\nworktree /r/bare\nbare\n'
    expect(parseWorktreePorcelain(out)).toEqual([
      { path: '/r/main', head: 'abc123', branch: 'main' },
      { path: '/r/wt1', head: 'def456', detached: true },
      { path: '/r/bare', bare: true }
    ])
  })
  it('status 요약', () => {
    const s = parseGitStatus('## feat...origin/feat [ahead 2, behind 1]\nM  a.ts\n M b.ts\nMM c.ts\n?? d.ts\nUU e.ts\n')
    expect(s).toMatchObject({ branch: 'feat', upstream: 'origin/feat', ahead: 2, behind: 1, staged: 2, modified: 2, untracked: 1, conflicted: 1 })
    expect(parseGitStatus('## No commits yet on main\n').branch).toBe('main')
  })
  it('루트 아래 저장소 탐색 (node_modules·숨김 폴더 제외, 저장소 안으로는 안 내려감)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'relay-git-'))
    for (const p of ['a/.git', 'a/sub/.git', 'b/c/.git', 'node_modules/x/.git', '.hidden/y/.git', 'd/e/f/g/.git']) cpSync(join(FIXTURES, 'gemini', 'proj-a'), join(root, p), { recursive: true })
    const calls: string[] = []
    const r = await collectGit([root], 3, async (_c, _a, cwd) => {
      calls.push(cwd)
      return `worktree ${cwd}\nHEAD 1\nbranch refs/heads/main\n\n`
    }, '/home')
    expect(calls.map((c) => c.slice(root.length)).sort()).toEqual(['/a', '/b/c'])
    expect(r.items[0]).toMatchObject({ source: 'git', kind: 'worktree', branch: 'main', extra: { isMain: true } })
  })
})

describe('가림 처리', () => {
  it('키·토큰 패턴을 가린다', () => {
    const s = `a ${FAKE.anthropic} b ${FAKE.github} c ${FAKE.google} d sk-${'x'.repeat(40)} e Bearer ${'t'.repeat(30)} f api_key=${'k'.repeat(20)}`
    const r = redactSecrets(s)
    expect(r).not.toContain(FAKE.anthropic)
    expect(r).not.toContain(FAKE.github)
    expect(r).not.toContain(FAKE.google)
    expect(r).toContain('Bearer [가려짐')
    expect(r).toContain('api_key=[가려짐')
    expect(containsSecret('평범한 문장 sk-short')).toBe(false)
  })
})

describe('인덱스 (SQLite 캐시)', () => {
  it('증분 갱신: 안 바뀐 파일은 건너뛰고, 바뀐 파일만 다시 읽고, 사라진 파일은 삭제', async () => {
    const idx = new ExplorerIndex(':memory:')
    const src = claudeSource(join(dir, 'claude'))
    const r1 = await idx.refreshFileSource(src)
    expect(r1).toMatchObject({ scanned: 2, updated: 2, skipped: 0 })
    expect(idx.count('claude')).toBe(1)
    const r2 = await idx.refreshFileSource(src)
    expect(r2).toMatchObject({ updated: 0, skipped: 2 })
    // 파일에 새 메시지 추가 → 그 파일만 갱신
    const f = join(dir, 'claude', '-Users-dev-proj-app', '11111111-aaaa-bbbb-cccc-000000000001.jsonl')
    appendFileSync(f, JSON.stringify({ type: 'user', sessionId: '11111111-aaaa-bbbb-cccc-000000000001', cwd: '/Users/dev/proj/app', timestamp: '2026-12-02T00:00:00Z', message: { role: 'user', content: '추가 질문' } }) + '\n')
    const st = statSync(f)
    utimesSync(f, st.atime, new Date(st.mtimeMs + 5000))
    const r3 = await idx.refreshFileSource(src)
    expect(r3).toMatchObject({ updated: 1, skipped: 1 })
    expect(idx.get('claude:11111111-aaaa-bbbb-cccc-000000000001')!.messageCount).toBe(4)
    rmSync(f)
    const r4 = await idx.refreshFileSource(src)
    expect(r4.removed).toBe(1)
    expect(idx.count('claude')).toBe(0)
  })

  it('원본 파일은 수정하지 않는다 (읽기 전용)', async () => {
    const snapshot = (d: string) => {
      const m: Record<string, string> = {}
      const walk = (x: string) => {
        for (const e of readdirSync(x, { withFileTypes: true })) {
          const p = join(x, e.name)
          if (e.isDirectory()) walk(p)
          else m[p] = `${statSync(p).mtimeMs}:${readFileSync(p, 'utf8').length}`
        }
      }
      walk(d)
      return m
    }
    const before = snapshot(dir)
    const idx = new ExplorerIndex(':memory:')
    for (const s of [claudeSource(join(dir, 'claude')), codexSource(join(dir, 'codex')), geminiSource(join(dir, 'gemini'))]) {
      await idx.refreshFileSource(s)
      for (const r of idx.query({}, ['claude', 'codex', 'gemini'])) await s.readMessages(r).catch(() => [])
    }
    expect(snapshot(dir)).toEqual(before)
  })

  it('검색(한글 부분 문자열·짧은 검색어), 기간·도구 필터, 비밀 값은 인덱스에 저장되지 않음', async () => {
    const idx = new ExplorerIndex(':memory:')
    await idx.refreshFileSource(claudeSource(join(dir, 'claude')))
    await idx.refreshFileSource(codexSource(join(dir, 'codex')))
    await idx.refreshFileSource(geminiSource(join(dir, 'gemini')))
    const all = ['claude', 'codex', 'gemini'] as const
    expect(idx.query({ text: '비밀번호 검' }, [...all]).map((r) => r.source)).toEqual(['claude'])
    expect(idx.query({ text: '캐시' }, [...all]).map((r) => r.source)).toEqual(['codex']) // 2글자 → LIKE
    expect(idx.query({ text: '다크 모드' }, [...all]).map((r) => r.source)).toEqual(['gemini'])
    expect(idx.query({ text: FAKE.github.slice(0, 12) }, [...all])).toHaveLength(0)
    expect(idx.query({ sources: ['gemini'] }, [...all])).toHaveLength(3)
    expect(idx.query({}, ['claude'])).toHaveLength(1) // 꺼진 소스는 안 나옴
    expect(idx.query({ since: Date.parse('2026-11-15T00:00:00Z') }, [...all]).every((r) => (r.lastActivity ?? 0) >= Date.parse('2026-11-15T00:00:00Z'))).toBe(true)
  })

  it('프로젝트 묶음: 같은 저장소의 워크트리와 그 안에서 실행된 세션을 메인 경로로 묶는다', async () => {
    const idx = new ExplorerIndex(':memory:')
    const load = (n: string) => JSON.parse(readFileSync(join(dir, 'orca', n), 'utf8'))
    await idx.replaceSource('orca', { items: [...parseOrcaWorktrees(load('worktrees.json')), ...parseOrcaAgents(load('agents.json'))], warnings: [] })
    await idx.refreshFileSource(claudeSource(join(dir, 'claude')))
    const rows = idx.query({}, ['orca', 'claude'])
    const g = Object.fromEntries(rows.map((r) => [r.id, r.groupKey]))
    expect(g['claude:11111111-aaaa-bbbb-cccc-000000000001']).toBe('/Users/dev/proj/app')
    expect(g['orca:agent:orca-s1']).toBe('/Users/dev/proj/app') // 다른 워크트리 → 같은 저장소 묶음
    expect(g['orca:wt:repo1::/Users/dev/orca/workspaces/app/feat']).toBe('/Users/dev/proj/app')
    // 브랜치 없는 폴더형 워크스페이스(~)는 그 아래 모든 것을 삼키지 않는다
    expect(g['orca:agent:orca-s2']).toBe('/Users/dev')
    expect(idx.query({ project: '/Users/dev/proj/app' }, ['orca', 'claude']).length).toBe(4)
  })

  it('못 읽는 파일은 경고만 남기고 다음 갱신에서 다시 시도하지 않음(바뀌기 전까지)', async () => {
    const idx = new ExplorerIndex(':memory:')
    const src = geminiSource(join(dir, 'gemini'))
    writeFileSync(join(dir, 'gemini', 'proj-a', 'logs.json'), '{not json')
    const r1 = await idx.refreshFileSource(src)
    expect(r1.warnings.some((w) => w.file?.endsWith('proj-a/logs.json') && /읽지 못해/.test(w.message))).toBe(true)
    const r2 = await idx.refreshFileSource(src)
    expect(r2.updated).toBe(0)
    expect(r2.warnings.some((w) => w.file?.endsWith('proj-a/logs.json'))).toBe(true)
  })
})
