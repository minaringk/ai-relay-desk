// M3 스모크: Cross-check(리뷰 FAIL→수정→PASS)와 Panel(병렬→Judge)을 Mock으로 실행
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const run = async (input, msg) => {
    const t = await window.api.invoke('tasks:create', input)
    await window.api.invoke('tasks:send', t.id, msg)
    for (let i = 0; i < 100; i++) {
      const r = await window.api.invoke('tasks:get', t.id)
      if (r.task.status !== 'running') return r
      await wait(100)
    }
  }
  const cc = await run({ goal: '교차검증 스모크', config: { flow: 'crosscheck', maxRounds: 3, roles: { worker: { chain: ['mock:mock-a'] }, reviewer: { chain: ['mock:mock-b'] } } } }, '작성해')
  const panel = await run({ goal: '패널 스모크', config: { flow: 'panel', panelModels: ['mock:mock-a', 'mock:mock-b', 'mock-quota:mock-q'], roles: { judge: { chain: ['mock:mock-a'] } } } }, '질문')
  await wait(300)
  const btn = [...document.querySelectorAll('.task-item')].find((b) => b.textContent.includes('교차검증 스모크'))
  btn && btn.click()
  await wait(500)
  return {
    cc: { status: cc.task.status, seq: cc.items.map((i) => i.kind + ':' + (i.role || '') + (i.meta && i.meta.verdict ? ':' + i.meta.verdict : '')) },
    panel: { status: panel.task.status, seq: panel.items.map((i) => i.kind + ':' + (i.role || '') + (i.meta && i.meta.panel ? ':panel' : '')) },
    uiVerdicts: [...document.querySelectorAll('.verdict')].map((e) => e.textContent)
  }
})()
