// M2 스모크: SQLite 작업 생성 → Relay (mock-quota가 2번째 호출에서 쿼터 소진) → 자동 인계 → UI 타임라인 확인
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const waitIdle = async (id) => {
    for (let i = 0; i < 100; i++) {
      const r = await window.api.invoke('tasks:get', id)
      if (r.task.status !== 'running') return r
      await wait(100)
    }
  }
  const t = await window.api.invoke('tasks:create', { goal: '스모크 목표', config: { flow: 'relay', roles: { worker: { chain: ['mock-quota:mock-q', 'mock:mock-a'] } } } })
  await window.api.invoke('tasks:send', t.id, '1단계')
  await waitIdle(t.id)
  await window.api.invoke('tasks:send', t.id, '2단계')
  const r = await waitIdle(t.id)
  // 사이드바에서 작업 열기 → 타임라인 렌더 확인
  await wait(300)
  const btn = [...document.querySelectorAll('.task-item')].find((b) => b.textContent.includes('스모크 목표'))
  btn && btn.click()
  await wait(500)
  return {
    status: r.task.status,
    active: r.task.active,
    kinds: r.items.map((i) => i.kind + (i.model ? '@' + i.model : '')),
    handoff: r.items.find((i) => i.kind === 'handoff')?.content,
    usage: r.usage,
    ledgerHasDone: r.task.ledger.includes('mock 응답'),
    uiHandoff: document.querySelector('.event.handoff')?.textContent,
    uiLedger: !!document.querySelector('.ledger-panel .md'),
    tasksInSidebar: document.querySelectorAll('.task-item').length
  }
})()
