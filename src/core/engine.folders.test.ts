// 하네스/에이전트·여러 폴더 작업, 다음 지시 추천
import { describe, expect, it } from 'vitest'
import { extractSuggestions } from './engine'
import { buildSystemPrompt } from './prompts'
import { makeHarness, MockProvider } from './testkit'
import type { TaskFolder } from './types'

const harness: TaskFolder[] = [{ role: 'harness', path: '/h', source: '/h', name: 'eval' }]

describe('다음 지시 추천 (NEXT:)', () => {
  it('NEXT 줄은 본문에서 빼고 추천으로 (코드 블록 안은 그대로)', () => {
    const r = extractSuggestions('고쳤습니다.\n```\nNEXT: 코드 예시\n```\nQUESTION: 배포할까요?\nNEXT: 배포해줘\n- **NEXT**: "조금 더 다듬어줘"\nNEXT: 배포해줘')
    expect(r.suggestions).toEqual(['배포해줘', '조금 더 다듬어줘'])
    expect(r.text).toBe('고쳤습니다.\n```\nNEXT: 코드 예시\n```\nQUESTION: 배포할까요?')
    expect(extractSuggestions('NEXT 단계는 없음').suggestions).toEqual([])
  })

  it('답에 붙은 추천은 meta.suggestions에 저장, 본문엔 안 보임', async () => {
    const a = new MockProvider({ id: 'a', script: () => ({ text: '완료\nNEXT: 테스트 돌려줘\nNEXT: 커밋해줘' }) })
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: 'G', config: { flow: 'relay', roles: { worker: { chain: ['a:m'] } } } })
    await h.engine.submit(t.id, '해줘')
    const it = h.store.listItems(t.id).find((i) => i.kind === 'assistant')!
    expect(it.content).toBe('완료')
    expect(it.meta?.suggestions).toEqual(['테스트 돌려줘', '커밋해줘'])
  })
})

describe('하네스 + 에이전트', () => {
  it('프롬프트에 하네스는 읽기 전용으로 안내', () => {
    const p = buildSystemPrompt('worker', undefined, 'G', '/agent', true, harness)
    expect(p).toContain('에이전트 폴더(여기서 작업·수정): /agent')
    expect(p).toContain('하네스 폴더 "eval": /h')
    expect(p).toContain('절대 수정')
    expect(p).toContain('NEXT:')
  })

  it('모델에는 하네스를 읽기 폴더로, 검증은 하네스에서 $RELAY_AGENT_DIR와 함께, 바뀌면 되돌리고 알림', async () => {
    const a = new MockProvider({ id: 'a' })
    const snaps: string[] = []
    const h = makeHarness([a], {
      folderGuard: {
        snapshot: async (dir) => (snaps.push(dir), dir),
        check: async () => ({ changed: ['eval.py'], restored: ['eval.py'], kept: [] })
      }
    })
    const t = h.engine.createTask({ goal: 'G', workdir: '/agent', folders: harness, config: { flow: 'tester', verifyCommand: 'python eval.py', maxRounds: 1, roles: { worker: { chain: ['a:m'] } } } })
    await h.engine.submit(t.id, '해줘')
    expect(a.calls[0].extraDirs).toContain('/h')
    expect(a.calls[0].writeDirs).toEqual([])
    expect(snaps).toContain('/h')
    expect(h.commands[0]).toMatchObject({ command: 'python eval.py', cwd: '/h', env: { RELAY_AGENT_DIR: '/agent', RELAY_HARNESS_DIR: '/h' } })
    const warn = h.store.listItems(t.id).find((i) => i.kind === 'system' && i.content.includes('하네스'))
    expect(warn?.content).toContain('되돌림: `eval.py`')
    expect(h.store.getTask(t.id)!.ledger).toContain('하네스 폴더(eval)는 수정 금지')
  })
})

describe('여러 폴더', () => {
  it('다른 폴더는 쓰기 폴더로 넘기고 검증 명령에 $RELAY_DIR_n', async () => {
    const a = new MockProvider({ id: 'a' })
    const h = makeHarness([a])
    const folders: TaskFolder[] = [{ role: 'repo', path: '/be', source: '/be', name: 'backend' }]
    const t = h.engine.createTask({ goal: 'G', workdir: '/fe', folders, config: { flow: 'tester', verifyCommand: 'make test', maxRounds: 1, roles: { worker: { chain: ['a:m'] } } } })
    await h.engine.submit(t.id, '해줘')
    expect(a.calls[0].writeDirs).toEqual(['/be'])
    expect(a.calls[0].system).toContain('함께 작업하는 폴더 "backend": /be (수정 가능)')
    expect(h.commands[0]).toMatchObject({ cwd: '/fe', env: { RELAY_AGENT_DIR: '/fe', RELAY_DIR_1: '/be' } })
  })
})
