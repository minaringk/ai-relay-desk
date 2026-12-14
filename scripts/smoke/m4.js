// M4 스모크: CLI 감지 + Tester loop (Worker = 지정 CLI, 작업 폴더에서 검증 명령, 승인 대화상자 응답)
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const WORKDIR = '/private/tmp/claude-504/proj'
  const WORKER = window.__SMOKE_WORKER || 'claude-cli:haiku'
  const approvals = []
  window.api.on('approval:request', async (r) => {
    approvals.push(r.command + ' @ ' + r.cwd)
    await wait(300)
    const b = [...document.querySelectorAll('.modal button')].find((x) => x.textContent.trim() === '실행')
    b ? b.click() : window.api.invoke('approval:respond', r.id, true)
  })
  const status = await window.api.invoke('providers:status')
  const clis = status.filter((p) => p.type.startsWith('cli-')).map((p) => ({ id: p.id, available: p.available, reason: p.reason, version: p.cliVersion }))
  const t = await window.api.invoke('tasks:create', {
    goal: 'hello.txt 만들기',
    workdir: WORKDIR,
    config: { flow: 'tester', verifyCommand: 'grep -q hi hello.txt', maxRounds: 2, roles: { worker: { chain: [WORKER] } } }
  })
  await window.api.invoke('tasks:send', t.id, '작업 폴더에 hello.txt 파일을 만들고 내용으로 hi 한 줄만 써. 다른 파일은 건드리지 마.')
  let r
  for (let i = 0; i < 600; i++) {
    r = await window.api.invoke('tasks:get', t.id)
    if (r.task.status !== 'running') break
    await wait(500)
  }
  const btn = [...document.querySelectorAll('.task-item')].find((b) => b.textContent.includes('hello.txt'))
  btn && btn.click()
  await wait(600)
  return {
    clis,
    approvals,
    status: r.task.status,
    seq: r.items.map((i) => i.kind + (i.meta && i.meta.code !== undefined ? ':exit' + i.meta.code : '') + (i.kind === 'error' || i.kind === 'system' ? ':' + i.content.slice(0, 120) : '')),
    worker: r.items.filter((i) => i.kind === 'assistant').map((i) => i.content.slice(0, 160)),
    usage: r.usage
  }
})()
