// M5 스모크: 사용량 화면 + 작업 예산 상한(토큰) 도달 시 중지
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const s = await window.api.invoke('settings:get')
  await window.api.invoke('settings:set', { ...s, budget: { taskMaxTokens: 300, taskMaxUsd: 0, perModelMaxTokens: 0 } })
  const t = await window.api.invoke('tasks:create', { goal: '예산 스모크', config: { flow: 'relay', roles: { worker: { chain: ['mock:mock-a'] } } } })
  const runOnce = async (m) => {
    await window.api.invoke('tasks:send', t.id, m)
    for (let i = 0; i < 50; i++) {
      const r = await window.api.invoke('tasks:get', t.id)
      if (r.task.status !== 'running') return r
      await wait(100)
    }
  }
  await runOnce('하나')
  const r2 = await runOnce('둘')
  const r3 = await runOnce('셋')
  await window.api.invoke('settings:set', { ...s })
  const nav = [...document.querySelectorAll('.sidebar-nav button')].find((b) => b.textContent.includes('사용량'))
  nav.click()
  await wait(400)
  ;[...document.querySelectorAll('.page-head button')].find((b) => b.textContent === '전체').click()
  await wait(400)
  return {
    statuses: [r2.task.status, r3.task.status],
    lastSystem: r3.items.filter((i) => i.kind === 'system').map((i) => i.content).pop(),
    usageRows: [...document.querySelectorAll('table.usage tbody tr')].map((tr) => tr.innerText.replace(/\s+/g, ' ').trim())
  }
})()
