// M4.5 스모크: 탐색기 (실제 로컬 세션을 읽기 전용으로 인덱싱) → 검색 → 뷰어 → git 상태 → Mock 모델로 이어받기
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const click = (sel, text) => [...document.querySelectorAll(sel)].find((b) => b.textContent.includes(text))?.click()
  for (let i = 0; i < 120; i++) {
    const st = await window.api.invoke('explorer:status')
    if (st.lastRefresh) break
    await wait(500)
  }
  const st = await window.api.invoke('explorer:status')
  click('.sidebar-nav button', '탐색기')
  await wait(800)
  const uiRows = document.querySelectorAll('table.ex tr.ex-row').length
  const groups = document.querySelectorAll('table.ex tr.group').length
  const all = await window.api.invoke('explorer:list', {})
  const search = await window.api.invoke('explorer:list', { text: 'Relay' })
  // 가장 작은 Claude 세션 하나를 뷰어로
  const claude = all.rows.filter((r) => r.source === 'claude' && r.messageCount > 2).sort((a, b) => a.messageCount - b.messageCount)[0]
  const view = claude ? await window.api.invoke('explorer:messages', claude.id) : null
  const wt = all.rows.find((r) => r.source === 'git')
  const git = wt ? await window.api.invoke('explorer:gitStatus', wt.id).catch((e) => String(e)) : null
  // UI에서 행 클릭 → 상세 패널
  const tr = [...document.querySelectorAll('table.ex tr.ex-row')].find((x) => x.textContent.includes('Claude'))
  tr && tr.click()
  await wait(1200)
  const detail = { open: !!document.querySelector('.ex-detail'), msgs: document.querySelectorAll('.ex-detail .vmsg').length, buttons: [...document.querySelectorAll('.ex-detail .head button')].map((b) => b.textContent.trim()) }
  // 이어받기 (Mock 모델 — 외부 전송 없음)
  const task = claude ? await window.api.invoke('explorer:takeover', { id: claude.id, flow: 'relay', workerChain: ['mock:mock-a'], instruction: '이어서 진행' }) : null
  let t
  for (let i = 0; task && i < 50; i++) {
    t = await window.api.invoke('tasks:get', task.id)
    if (t.task.status !== 'running' && t.items.length > 3) break
    await wait(200)
  }
  return {
    status: { counts: st.counts, warnings: st.warnings.length, orca: st.orcaInstalled, enabled: st.enabled },
    total: all.rows.length,
    projects: all.projects.length,
    uiRows,
    groups,
    searchHits: search.rows.length,
    viewer: view && { messages: view.messages.length, roles: [...new Set(view.messages.map((m) => m.role))] },
    git: git && (typeof git === 'string' ? git : { branch: git.branch, files: git.files.length }),
    detail,
    takeover: t && { title: t.task.title.slice(0, 40), status: t.task.status, workdir: !!t.task.workdir, kinds: t.items.map((i) => i.kind + (i.meta && i.meta.ledgerRefresh ? '(요약)' : '')), handoff: t.items.find((i) => i.kind === 'handoff').meta.reason, importChars: t.items.find((i) => i.kind === 'import').content.length }
  }
})()
