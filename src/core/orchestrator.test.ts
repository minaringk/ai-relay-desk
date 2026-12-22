import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findCycle, Orchestrator, parsePlan } from './orchestrator'
import { nodeOrchDeps } from './node/orchDeps'
import { createTaskWorktree } from './node/worktree'
import { MockProvider } from './providers/mock'
import { makeHarness } from './testkit'
import type { RunRequest } from './types'

process.env.GIT_AUTHOR_NAME = 't'
process.env.GIT_AUTHOR_EMAIL = 't@t'
process.env.GIT_COMMITTER_NAME = 't'
process.env.GIT_COMMITTER_EMAIL = 't@t'
const g = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

function repo() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'relay-orch-')))
  const r = join(base, 'app')
  mkdirSync(r)
  g(base, 'init', '-q', '-b', 'main', r)
  writeFileSync(join(r, 'a.js'), 'a1\n')
  writeFileSync(join(r, 'b.js'), 'b1\n')
  writeFileSync(join(r, 'shared.txt'), 'base\n')
  g(r, 'add', '-A')
  g(r, 'commit', '-qm', 'init')
  return { base, r }
}

const planJson = (subs: unknown[]) => 'Plan:\n```json\n' + JSON.stringify({ subtasks: subs }) + '\n```'
const last = (req: RunRequest) => req.messages[req.messages.length - 1].content

/** 계획 모델 + 하위 작업 모델(지시에 따라 작업 폴더의 파일을 고침) */
function setup(plan: unknown[], edit: (title: string, cwd: string) => void) {
  const planner = new MockProvider({ id: 'planner', script: () => ({ text: planJson(plan) }) })
  const worker = new MockProvider({
    id: 'worker',
    script: (req) => {
      const m = /# 네 하위 작업: (.+)/.exec(last(req))
      if (m && req.cwd) edit(m[1].trim(), req.cwd)
      return { text: `${m?.[1] ?? '?'} 완료` }
    }
  })
  const h = makeHarness([planner, worker])
  return h
}

async function startOrch(h: ReturnType<typeof makeHarness>, base: string, r: string, maxParallel = 2) {
  const { info, workdir } = await createTaskWorktree({ workdir: r, root: join(base, 'wts'), id: crypto.randomUUID(), title: 'orch test' })
  const parent = h.engine.createTask({
    title: '큰 작업',
    goal: '세 파일을 고친다',
    workdir,
    worktree: info,
    config: { flow: 'relay', roles: { worker: { chain: ['planner:p'] } } },
    orch: { phase: 'planning', workerChain: ['worker:w'], maxParallel, subtasks: [] }
  })
  const o = new Orchestrator(nodeOrchDeps(h.engine, h.store, join(base, 'wts')))
  return { o, parent, info }
}
const until = async (f: () => boolean, ms = 8000) => {
  const t = Date.now()
  while (!f() && Date.now() - t < ms) await wait(30)
}

describe('계획 읽기', () => {
  it('JSON 코드 블록, key 정리, 없는 의존 제거, 순환 거부', () => {
    const r = parsePlan(planJson([{ key: 'API!', title: 'API', instructions: 'x', dependsOn: ['nope'] }, { key: 'ui', title: 'UI', instructions: 'y', dependsOn: ['api'] }]))
    expect(r).toEqual({ subtasks: [expect.objectContaining({ key: 'api', dependsOn: [] }), expect.objectContaining({ key: 'ui', dependsOn: ['api'] })] })
    expect(parsePlan(planJson([{ key: 'a', title: 'A', instructions: 'x', dependsOn: ['b'] }, { key: 'b', title: 'B', instructions: 'y', dependsOn: ['a'] }]))).toEqual({ error: expect.stringContaining('순환') })
    expect(parsePlan('계획 없음')).toEqual({ error: expect.stringContaining('JSON') })
    expect(findCycle([{ key: 'a', dependsOn: [] }])).toBeUndefined()
  })
})

describe('오케스트레이션 (실제 git + Mock 모델)', () => {
  it('계획 → 승인 → 병렬 실행 → 통합 브랜치에 합침, 의존 작업은 앞 작업이 합쳐진 뒤 그 결과 위에서 시작', async () => {
    const { base, r } = repo()
    const seenA: string[] = []
    const h = setup(
      [
        { key: 'a', title: 'A 고치기', instructions: 'a.js를 a2로', dependsOn: [] },
        { key: 'b', title: 'B 고치기', instructions: 'b.js를 b2로', dependsOn: [] },
        { key: 'c', title: 'A 위에 C', instructions: 'a.js 끝에 c 추가', dependsOn: ['a'] }
      ],
      (title, cwd) => {
        if (title === 'A 고치기') writeFileSync(join(cwd, 'a.js'), 'a2\n')
        if (title === 'B 고치기') writeFileSync(join(cwd, 'b.js'), 'b2\n')
        if (title === 'A 위에 C') {
          seenA.push(readFileSync(join(cwd, 'a.js'), 'utf8'))
          writeFileSync(join(cwd, 'a.js'), readFileSync(join(cwd, 'a.js'), 'utf8') + 'c\n')
        }
      }
    )
    const { o, parent, info } = await startOrch(h, base, r)
    await o.plan(parent.id)
    let p = h.store.getTask(parent.id)!
    expect(p.orch!.phase).toBe('review')
    expect(p.orch!.gate?.kind).toBe('plan')
    expect(p.orch!.subtasks.map((s) => s.key)).toEqual(['a', 'b', 'c'])

    await o.approve(parent.id, p.orch!.subtasks)
    await until(() => h.store.getTask(parent.id)!.orch!.phase === 'done')
    p = h.store.getTask(parent.id)!
    expect(p.orch!.subtasks.map((s) => s.status)).toEqual(['merged', 'merged', 'merged'])
    expect(p.orch!.gate?.kind).toBe('final')
    // C는 A가 합쳐진 뒤의 통합본에서 시작
    expect(seenA).toEqual(['a2\n'])
    // 통합 워크트리에 모두 반영, 원본은 그대로
    expect(readFileSync(join(info.path, 'a.js'), 'utf8')).toBe('a2\nc\n')
    expect(readFileSync(join(info.path, 'b.js'), 'utf8')).toBe('b2\n')
    expect(readFileSync(join(r, 'a.js'), 'utf8')).toBe('a1\n')
    // 하위 작업은 부모를 가리키고, 하위 워크트리 폴더는 정리됨
    const children = h.store.listTasks().filter((t) => t.parentId === parent.id)
    expect(children).toHaveLength(3)
    expect(children.every((c) => c.worktree?.removedAt)).toBe(true)
  })

  it('같은 파일을 동시에 고치면 하나는 충돌 → 사람이 "다시" → 통합본 최신에서 새로 해서 합쳐짐', async () => {
    const { base, r } = repo()
    let eTries = 0
    const h = setup(
      [
        { key: 'd', title: 'D', instructions: 'shared를 D로', dependsOn: [] },
        { key: 'e', title: 'E', instructions: 'shared를 E로', dependsOn: [] }
      ],
      (title, cwd) => {
        if (title === 'D') writeFileSync(join(cwd, 'shared.txt'), 'D\n')
        if (title === 'E') {
          eTries++
          // 두 번째 시도에서는 통합본(D)을 보고 이어서 고침
          writeFileSync(join(cwd, 'shared.txt'), eTries === 1 ? 'E\n' : readFileSync(join(cwd, 'shared.txt'), 'utf8') + 'E\n')
        }
      }
    )
    const { o, parent, info } = await startOrch(h, base, r)
    await o.plan(parent.id)
    await o.approve(parent.id, h.store.getTask(parent.id)!.orch!.subtasks)
    await until(() => h.store.getTask(parent.id)!.orch!.phase === 'gate')
    let p = h.store.getTask(parent.id)!
    const statuses = p.orch!.subtasks.map((s) => s.status).sort()
    expect(statuses).toEqual(['conflict', 'merged'])
    expect(p.orch!.gate).toMatchObject({ kind: 'conflict' })
    const bad = p.orch!.subtasks.find((s) => s.status === 'conflict')!
    expect(bad.note).toContain('shared.txt')

    await o.resolve(parent.id, bad.key, 'retry')
    await until(() => h.store.getTask(parent.id)!.orch!.phase === 'done')
    p = h.store.getTask(parent.id)!
    expect(p.orch!.subtasks.every((s) => s.status === 'merged')).toBe(true)
    const content = readFileSync(join(info.path, 'shared.txt'), 'utf8')
    expect(['D\nE\n', 'E\nD\n']).toContain(content)
  })

  it('하위 작업 실패 → gate, 건너뛰기로 마무리 / 승인 검증(빈 계획·순환 거부)', async () => {
    const { base, r } = repo()
    const h = setup([{ key: 'x', title: 'X', instructions: 'x', dependsOn: [] }], () => undefined)
    // 하위 작업 모델이 늘 쿼터 오류 → 체인 소진 → 실패
    h.providers.set('worker', new MockProvider({ id: 'worker', script: () => ({ error: 'quota' }) }))
    const { o, parent } = await startOrch(h, base, r)
    await o.plan(parent.id)
    await expect(o.approve(parent.id, [])).rejects.toThrow('하나 이상')
    await expect(o.approve(parent.id, [{ key: 'a', title: 'A', instructions: 'x', dependsOn: ['b'] }, { key: 'b', title: 'B', instructions: 'y', dependsOn: ['a'] }])).rejects.toThrow('순환')
    await o.approve(parent.id, h.store.getTask(parent.id)!.orch!.subtasks)
    await until(() => h.store.getTask(parent.id)!.orch!.phase === 'gate')
    expect(h.store.getTask(parent.id)!.orch!.gate?.kind).toBe('failed')
    await o.resolve(parent.id, 'x', 'skip')
    await until(() => h.store.getTask(parent.id)!.orch!.phase === 'done')
    expect(h.store.getTask(parent.id)!.orch!.subtasks[0].status).toBe('skipped')
  })
})

describe('작업 중 사람에게 묻기', () => {
  it('하위 작업이 QUESTION을 남기면 합치지 않고 질문 gate → 답을 보내면 이어서 해서 합쳐짐, 의존 작업은 앞 결과 요약을 받음', async () => {
    const { base, r } = repo()
    const prompts: string[] = []
    let asked = false
    const planner = new MockProvider({ id: 'planner', script: () => ({ text: planJson([{ key: 'q', title: 'Q', instructions: 'shared를 바꿈', dependsOn: [] }, { key: 'after', title: 'After', instructions: 'b 수정', dependsOn: ['q'] }]) }) })
    const worker = new MockProvider({
      id: 'worker',
      script: (req) => {
        const msg = last(req)
        prompts.push(msg)
        if (/# 네 하위 작업: Q/.test(msg) && !asked) {
          asked = true
          return { text: '확인이 필요합니다.\nQUESTION: 색은 파랑과 빨강 중 무엇으로 할까요?' }
        }
        if (msg.includes('파랑')) {
          writeFileSync(join(req.cwd!, 'shared.txt'), 'blue\n')
          return { text: 'Q 요약: shared를 파랑으로 바꿈' }
        }
        if (/# 네 하위 작업: After/.test(msg)) writeFileSync(join(req.cwd!, 'b.js'), 'b2\n')
        return { text: '완료' }
      }
    })
    const h = makeHarness([planner, worker])
    const { o, parent, info } = await startOrch(h, base, r)
    await o.plan(parent.id)
    await o.approve(parent.id, h.store.getTask(parent.id)!.orch!.subtasks)
    await until(() => h.store.getTask(parent.id)!.orch!.phase === 'gate')
    let p = h.store.getTask(parent.id)!
    expect(p.orch!.gate).toMatchObject({ kind: 'question', subKey: 'q' })
    expect(p.orch!.subtasks[0]).toMatchObject({ status: 'asking', note: '색은 파랑과 빨강 중 무엇으로 할까요?' })
    expect(h.store.getTask(p.orch!.subtasks[0].taskId!)!.question?.text).toBe('색은 파랑과 빨강 중 무엇으로 할까요?')
    await expect(o.resolve(parent.id, 'q', 'resolved')).rejects.toThrow('답을 보내')

    await o.answer(parent.id, 'q', '파랑으로 해 주세요')
    await until(() => h.store.getTask(parent.id)!.orch!.phase === 'done')
    p = h.store.getTask(parent.id)!
    expect(p.orch!.subtasks.map((s) => s.status)).toEqual(['merged', 'merged'])
    expect(readFileSync(join(info.path, 'shared.txt'), 'utf8')).toBe('blue\n')
    expect(h.store.getTask(p.orch!.subtasks[0].taskId!)!.question).toBeUndefined()
    // 의존 작업은 앞 작업의 결과 요약을 프롬프트로 받는다
    expect(prompts.find((x) => x.includes('# 네 하위 작업: After'))).toContain('Q 요약: shared를 파랑으로 바꿈')
  })
})

describe('에이전트끼리 대화 (공유 메모판)', () => {
  it('먼저 끝난 작업자의 NOTE: 줄이 메모판에 올라가고, 아직 실행 중인 작업자에게 전달되며, 사람 메모도 전달', async () => {
    const { base, r } = repo()
    const got: string[] = []
    const planner = new MockProvider({ id: 'planner', script: () => ({ text: planJson([{ key: 'fast', title: 'Fast', instructions: 'a', dependsOn: [] }, { key: 'slow', title: 'Slow', instructions: 'b', dependsOn: [] }]) }) })
    const worker = new MockProvider({
      id: 'worker',
      chunkDelayMs: 8,
      script: (req) => {
        const msg = last(req)
        if (/# 네 하위 작업: Fast/.test(msg)) return { text: '완료\nNOTE: util.ts의 parse()를 parseInput()으로 이름을 바꿨음' }
        if (msg.includes('# 공유 메모')) {
          got.push(msg)
          return { text: '반영함' }
        }
        return { text: '느린 작업 '.repeat(120) }
      }
    })
    const h = makeHarness([planner, worker])
    const { o, parent } = await startOrch(h, base, r)
    await o.plan(parent.id)
    await o.approve(parent.id, h.store.getTask(parent.id)!.orch!.subtasks)
    // slow가 아직 도는 동안 사람도 메모를 남김
    await until(() => (h.store.getTask(parent.id)!.orch!.board?.length ?? 0) > 0, 4000)
    await o.post(parent.id, '테스트는 node --test로 돌려 주세요')
    await until(() => h.store.getTask(parent.id)!.orch!.phase === 'done', 10000)
    const p = h.store.getTask(parent.id)!
    expect(p.orch!.board!.map((b) => `${b.from}: ${b.text}`)).toEqual(['Fast: util.ts의 parse()를 parseInput()으로 이름을 바꿨음', '사람: 테스트는 node --test로 돌려 주세요'])
    // slow는 실행 중에 두 메모를 (지금 차례가 끝난 뒤) 받았다
    expect(got.join('\n')).toContain('parseInput')
    expect(got.join('\n')).toContain('node --test')
    expect(p.orch!.subtasks.every((s) => s.status === 'merged')).toBe(true)
  })
})

describe('흐름 연결: 하위 작업 Cross-check + 최종 교차 검증', () => {
  it('하위 작업은 Cross-check(리뷰어 FAIL→수정→PASS)로 실행, 합쳐진 뒤 최종 검증 FAIL → 수정 작업 추가 → 다시 검증 PASS', async () => {
    const { base, r } = repo()
    const reviews: string[] = []
    let finalCalls = 0
    const planner = new MockProvider({ id: 'planner', script: () => ({ text: planJson([{ key: 'a', title: 'A', instructions: 'a.js를 a2로', dependsOn: [] }]) }) })
    const worker = new MockProvider({
      id: 'worker',
      script: (req) => {
        const msg = last(req)
        if (req.cwd && /# 네 하위 작업: A/.test(msg)) writeFileSync(join(req.cwd, 'a.js'), 'a2\n')
        if (req.cwd && msg.includes('최종 교차 검증에서 나온 지적 사항')) writeFileSync(join(req.cwd, 'b.js'), 'b-fixed\n')
        return { text: '완료' }
      }
    })
    const reviewer = new MockProvider({
      id: 'reviewer',
      script: (req) => {
        const msg = last(req)
        if (msg.includes('ORCHESTRATION FINAL REVIEW')) {
          finalCalls++
          return { text: finalCalls === 1 ? 'VERDICT: FAIL\n- b.js도 고쳐야 함' : 'VERDICT: PASS\n좋음' }
        }
        reviews.push(msg)
        return { text: reviews.length === 1 ? 'VERDICT: FAIL\n- 주석 추가' : 'VERDICT: PASS' }
      }
    })
    const h = makeHarness([planner, worker, reviewer])
    const { info, workdir } = await createTaskWorktree({ workdir: r, root: join(base, 'wts'), id: crypto.randomUUID(), title: 'flow' })
    const parent = h.engine.createTask({
      title: '흐름 연결',
      goal: 'a와 b 수정',
      workdir,
      worktree: info,
      config: { flow: 'relay', roles: { worker: { chain: ['planner:p'] } } },
      orch: { phase: 'planning', workerChain: ['worker:w'], maxParallel: 2, subtasks: [], subtaskFlow: 'crosscheck', reviewerChain: ['reviewer:r'], finalReview: true }
    })
    const o = new Orchestrator(nodeOrchDeps(h.engine, h.store, join(base, 'wts')))
    await o.plan(parent.id)
    await o.approve(parent.id, h.store.getTask(parent.id)!.orch!.subtasks)
    await until(() => h.store.getTask(parent.id)!.orch!.gate?.kind === 'review', 10000)
    let p = h.store.getTask(parent.id)!
    // 하위 작업은 Cross-check로 실행: 리뷰 2회(FAIL → PASS)
    const child = h.store.getTask(p.orch!.subtasks[0].taskId!)!
    expect(child.config.flow).toBe('crosscheck')
    expect(reviews).toHaveLength(2)
    expect(p.orch!.review).toMatchObject({ round: 1, verdict: 'FAIL' })
    expect(p.orch!.phase).toBe('gate')
    // 수정 작업 추가 → 실행·합치기 → 2회차 검증 PASS → 완료
    await o.resolveReview(parent.id, 'fix')
    await until(() => h.store.getTask(parent.id)!.orch!.phase === 'done', 10000)
    p = h.store.getTask(parent.id)!
    expect(p.orch!.subtasks.map((s) => `${s.key}:${s.status}`)).toEqual(['a:merged', 'fix-1:merged'])
    expect(p.orch!.review).toMatchObject({ round: 2, verdict: 'PASS' })
    expect(p.orch!.gate?.message).toContain('PASS (2회차)')
    expect(readFileSync(join(info.path, 'b.js'), 'utf8')).toBe('b-fixed\n')
    expect(finalCalls).toBe(2)
  })

  it('최종 검증 FAIL → 그대로 완료, 흐름 결정 규칙', async () => {
    const { subtaskFlowOf } = await import('./orchestrator')
    const o = { phase: 'running' as const, workerChain: ['w'], maxParallel: 1, subtasks: [] }
    expect(subtaskFlowOf(o)).toBe('relay')
    expect(subtaskFlowOf({ ...o, verifyCommand: 'npm test' })).toBe('tester')
    expect(subtaskFlowOf({ ...o, subtaskFlow: 'crosscheck' })).toBe('relay') // 리뷰 모델 없으면 relay
    expect(subtaskFlowOf({ ...o, subtaskFlow: 'crosscheck', reviewerChain: ['r'] }, { flow: 'tester' })).toBe('relay') // 검증 명령 없으면 relay
    expect(subtaskFlowOf({ ...o, subtaskFlow: 'relay', reviewerChain: ['r'] }, { flow: 'crosscheck' })).toBe('crosscheck')

    const { base, r } = repo()
    const planner = new MockProvider({ id: 'planner', script: () => ({ text: planJson([{ key: 'a', title: 'A', instructions: 'x', dependsOn: [] }]) }) })
    const worker = new MockProvider({ id: 'worker', script: (req) => (req.cwd && writeFileSync(join(req.cwd, 'a.js'), 'z\n'), { text: 'ok' }) })
    const reviewer = new MockProvider({ id: 'reviewer', script: () => ({ text: 'VERDICT: FAIL\n- 별로' }) })
    const h = makeHarness([planner, worker, reviewer])
    const { info, workdir } = await createTaskWorktree({ workdir: r, root: join(base, 'wts'), id: crypto.randomUUID(), title: 'acc' })
    const parent = h.engine.createTask({ title: 'p', goal: 'g', workdir, worktree: info, config: { flow: 'relay', roles: { worker: { chain: ['planner:p'] } } }, orch: { phase: 'planning', workerChain: ['worker:w'], maxParallel: 1, subtasks: [], reviewerChain: ['reviewer:r'], finalReview: true } })
    const orch = new Orchestrator(nodeOrchDeps(h.engine, h.store, join(base, 'wts')))
    await orch.plan(parent.id)
    await orch.approve(parent.id, h.store.getTask(parent.id)!.orch!.subtasks)
    await until(() => h.store.getTask(parent.id)!.orch!.gate?.kind === 'review', 8000)
    await orch.resolveReview(parent.id, 'accept')
    await until(() => h.store.getTask(parent.id)!.orch!.phase === 'done', 4000)
    expect(h.store.getTask(parent.id)!.orch!.review).toMatchObject({ verdict: 'FAIL', accepted: true })
  })
})

describe('orchFromTask: 진행 중인 작업을 오케스트레이션으로', () => {
  it('목표·Ledger·사람 지시를 담고, 옮기자는 말은 뺀다. 모델은 작업 설정에서', async () => {
    const { orchFromTask } = await import('./orchestrator')
    const task = {
      id: 't1', title: '폴노트', goal: '노트 앱 만들기', ledger: '## 완료\n- 저장 기능', status: 'idle', active: {}, createdAt: 0, updatedAt: 0,
      config: { flow: 'crosscheck', roles: { worker: { chain: ['a:x', 'b:y'] }, reviewer: { chain: ['c:z'] } } }
    } as unknown as import('./types').Task
    const items = [
      { id: '1', taskId: 't1', kind: 'user', content: '검색도 넣어줘', createdAt: 1 },
      { id: '2', taskId: 't1', kind: 'assistant', model: 'a:x', content: '검색 기능 추가함', createdAt: 2 },
      { id: '3', taskId: 't1', kind: 'user', content: '이 작업을 오케스트레이션으로 옮겨서 작업하자', createdAt: 3 }
    ] as import('./types').TimelineItem[]
    const r = orchFromTask(task, items)
    expect(r.goal).toContain('노트 앱 만들기')
    expect(r.goal).toContain('저장 기능')
    expect(r.goal).toContain('검색도 넣어줘')
    expect(r.goal).not.toContain('오케스트레이션으로 옮겨')
    expect(r.goal).toContain('검색 기능 추가함') // Ledger가 비어도(Panel 등) 최근 답이 들어감
    expect(r.plannerChain).toEqual(['a:x', 'b:y'])
    expect(r.workerChain).toEqual(['a:x', 'b:y'])
    expect(r.reviewerChain).toEqual(['c:z'])
  })
})
