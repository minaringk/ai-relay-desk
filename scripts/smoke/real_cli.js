// 실제 CLI 구독 로그인으로 E2E 검증 (API 키 불필요).
// 실행: npm run real-cli  (= RELAY_REAL=1 + 스모크 모드). 단계 선택: RELAY_REAL_STEPS=a,b,c,d,d2,e,g (채팅 대상: RELAY_REAL_CHATS=claude-cli:opus,…)
// RELAY_REAL=1 이 아니면 debug IPC가 없어서 아무것도 호출하지 않고 {skipped:true}를 반환한다.
// 결과에는 응답 원문·세션 내용을 넣지 않는다 (판정·길이·시간·에러 종류/요약만). 토큰처럼 보이는 값은 가린다.
;(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const inv = (ch, ...a) => window.api.invoke(ch, ...a)
  const red = (s) =>
    String(s ?? '')
      .replace(/(sk-|ghp_|github_pat_|AIza|xox[abposr]-|eyJ)[A-Za-z0-9._-]{8,}/g, '[가려짐]')
      .replace(/[A-Za-z0-9_-]{40,}/g, '[가려짐]')
      .slice(0, 400)
  let env
  try {
    env = await inv('debug:env')
  } catch {
    return { skipped: true, reason: 'RELAY_REAL=1 이 아니어서 실제 호출을 건너뜀' }
  }
  if (!env.real) return { skipped: true, reason: 'RELAY_REAL=1 이 아니어서 실제 호출을 건너뜀' }

  // 검증 명령 승인 대화상자에는 "실행"으로 응답 (사용자 클릭을 대신)
  const approvals = []
  window.api.on('approval:request', async (r) => {
    approvals.push(r.command)
    await wait(200)
    await inv('approval:respond', r.id, true)
  })

  const settings0 = await inv('settings:get')
  const setSkip = (v) => inv('settings:set', { ...settings0, skipSameProviderOnQuota: v })

  async function runTask(input, message, timeoutMs = 9 * 60_000) {
    const t0 = Date.now()
    const t = await inv('tasks:create', input)
    await inv('tasks:send', t.id, message)
    let r
    while (Date.now() - t0 < timeoutMs) {
      await wait(1000)
      r = await inv('tasks:get', t.id)
      if (r.task.status !== 'running') break
    }
    return { r, seconds: Math.round((Date.now() - t0) / 100) / 10 }
  }

  /** 타임라인 요약 (본문 없이 구조만) */
  const shape = (items) =>
    items.map((i) => {
      const m = i.meta || {}
      if (i.kind === 'assistant')
        return {
          k: 'assistant',
          role: i.role,
          model: i.model,
          tag: m.ledgerRefresh ? 'ledger정리/요약' : m.handoffPacket ? '인계받아 이어서' : undefined,
          verdict: m.verdict,
          len: i.content.length,
          error: m.error ? `${m.error.kind}: ${red(m.error.message)}` : undefined,
          usage: m.usage
        }
      if (i.kind === 'handoff') return { k: 'handoff', from: m.from, to: m.to, reason: m.reason, skipped: m.skipped, ledgerBy: m.ledgerUpdatedBy }
      if (i.kind === 'command') return { k: 'command', exit: m.code }
      if (i.kind === 'error' || i.kind === 'system') return { k: i.kind, text: red(i.content).slice(0, 200) }
      return { k: i.kind, len: i.content.length }
    })
  const ledgerFilled = (md) => {
    const done = /## 완료\n([\s\S]*?)\n\n## /.exec(md)?.[1] ?? ''
    return { 완료항목: done.split('\n').filter((l) => l.startsWith('-') && !l.includes('(없음)')).length, 길이: md.length }
  }

  const out = { steps: env.steps, startedAt: new Date().toISOString() }

  // a) 단일 채팅 (실제 채팅 경로 chat:send)
  if (env.steps.includes('a')) {
    out.a = []
    for (const ref of env.chats ?? ['claude-cli:opus', 'claude-cli:sonnet', 'codex-cli:default', 'gemini-cli:default', 'antigravity-cli:default']) {
      const chatId = 'real-' + ref
      const t0 = Date.now()
      const done = new Promise((resolve) => {
        const off = window.api.on('chat:event', (ev) => {
          if (ev.chatId === chatId && ev.type !== 'stream') {
            off()
            resolve(ev)
          }
        })
      })
      await inv('chat:send', chatId, ref, [{ role: 'user', content: 'Reply with exactly: OK' }])
      const ev = await Promise.race([done, wait(240_000).then(() => ({ type: 'timeout' }))])
      const res = ev.result || {}
      const err = ev.type === 'error' ? ev.error : res.error
      out.a.push({
        ref,
        ok: !err && ev.type === 'done' && /\bOK\b/i.test(res.text || ''),
        seconds: Math.round((Date.now() - t0) / 100) / 10,
        reply: err ? undefined : red(res.text).slice(0, 40),
        usage: res.usage,
        error: err ? `${err.kind}: ${red(err.message)}` : ev.type === 'timeout' ? 'timeout' : undefined
      })
    }
  }

  // b) Relay: opus에 quota 주입 → sonnet(같은 프로바이더)이 Ledger 이어받기 / 건너뛰기 켜면 codex로
  if (env.steps.includes('b')) {
    const chain = ['claude-cli:opus', 'claude-cli:sonnet', 'codex-cli:default']
    const q = '다음 질문에 숫자만 답해: 17+25는?'
    out.b = {}
    await setSkip(false)
    await inv('debug:setFaults', [{ ref: 'claude-cli:opus', kind: 'quota', remaining: 1 }])
    const b1 = await runTask({ goal: '간단한 덧셈 (relay 검증)', config: { flow: 'relay', roles: { worker: { chain } } } }, q)
    const last1 = b1.r.items.filter((i) => i.kind === 'assistant' && !(i.meta || {}).ledgerRefresh).pop()
    out.b.skipOff = {
      seconds: b1.seconds,
      status: b1.r.task.status,
      timeline: shape(b1.r.items),
      answerHas42: /42/.test(last1?.content || ''),
      answeredBy: last1?.model,
      ledger: ledgerFilled(b1.r.task.ledger)
    }
    await setSkip(true)
    await inv('debug:setFaults', [{ ref: 'claude-cli:opus', kind: 'quota', remaining: 1 }])
    const b2 = await runTask({ goal: '간단한 덧셈 (relay 건너뛰기 검증)', config: { flow: 'relay', roles: { worker: { chain } } } }, q)
    const last2 = b2.r.items.filter((i) => i.kind === 'assistant' && !(i.meta || {}).ledgerRefresh).pop()
    out.b.skipOn = {
      seconds: b2.seconds,
      status: b2.r.task.status,
      timeline: shape(b2.r.items),
      answerHas42: /42/.test(last2?.content || ''),
      answeredBy: last2?.model,
      ledger: ledgerFilled(b2.r.task.ledger)
    }
    await inv('debug:setFaults', [])
    await inv('settings:set', settings0)
  }

  // c) Cross-check: opus 작성 → sonnet 리뷰 (같은 회사) / sonnet 작성 → codex 리뷰
  if (env.steps.includes('c')) {
    out.c = {}
    for (const [name, worker, reviewer, fn] of [
      ['opus→sonnet', 'claude-cli:opus', 'claude-cli:sonnet', 'add(a, b)는 두 수의 합'],
      ['sonnet→codex', 'claude-cli:sonnet', 'codex-cli:default', 'mul(a, b)는 두 수의 곱']
    ]) {
      const r = await runTask(
        { goal: `JS 함수 작성: ${fn}`, config: { flow: 'crosscheck', maxRounds: 2, roles: { worker: { chain: [worker] }, reviewer: { chain: [reviewer] } } } },
        `JavaScript 함수 ${fn}을 반환하도록 코드 블록 하나로만 작성해. 설명은 한 줄 이내.`
      )
      out.c[name] = { seconds: r.seconds, status: r.r.task.status, timeline: shape(r.r.items), verdicts: r.r.items.filter((i) => i.role === 'reviewer').map((i) => (i.meta || {}).verdict) }
    }
  }

  // d) Tester loop: 임시 폴더의 실패 테스트(node test.js)를 sonnet이 고치게
  if (env.steps.includes('d')) {
    const dir = await inv('debug:makeTesterDir')
    const before = await inv('debug:readFile', dir + '/test.js')
    const r = await runTask(
      { goal: 'sum.js 버그 수정', workdir: dir, config: { flow: 'tester', verifyCommand: 'node test.js', maxRounds: 2, roles: { worker: { chain: ['claude-cli:sonnet'] } } } },
      'sum.js의 버그를 고쳐서 `node test.js`가 통과하게 해. test.js는 수정하지 마.'
    )
    const after = await inv('debug:readFile', dir + '/sum.js')
    out.d = {
      seconds: r.seconds,
      status: r.r.task.status,
      timeline: shape(r.r.items),
      approvals: approvals.length,
      sumFixed: /a\s*\+\s*b/.test(after),
      testUnchanged: before === (await inv('debug:readFile', dir + '/test.js')),
      ledger: ledgerFilled(r.r.task.ledger)
    }
  }

  // d2) 실패 로그 피드백 경로: 첫 턴에는 고치지 말라고 해서 검증 실패 → 실패 로그를 받은 Worker가 고치는지
  if (env.steps.includes('d2')) {
    const dir = await inv('debug:makeTesterDir')
    const r = await runTask(
      { goal: 'sum.js 버그 수정 (실패 로그 피드백 경로)', workdir: dir, config: { flow: 'tester', verifyCommand: 'node test.js', maxRounds: 3, roles: { worker: { chain: ['claude-cli:sonnet'] } } } },
      '이번 턴에는 파일을 읽거나 고치지 말고 "준비됨"이라고만 답해. 다음 지시(검증 실패 로그)를 받으면 그때 sum.js를 고쳐. test.js는 수정하지 마.'
    )
    const after = await inv('debug:readFile', dir + '/sum.js')
    const fixPrompt = r.r.items.filter((i) => i.kind === 'command').map((i) => (i.meta || {}).code)
    out.d2 = { seconds: r.seconds, status: r.r.task.status, timeline: shape(r.r.items), exitCodes: fixPrompt, sumFixed: /a\s*\+\s*b/.test(after) }
  }

  // e) 탐색기: 실제 Claude 세션 하나를 codex-cli가 이어받기 (작업 폴더는 빈 임시 폴더 — 원래 프로젝트는 건드리지 않음)
  if (env.steps.includes('e')) {
    for (let i = 0; i < 120; i++) {
      if ((await inv('explorer:status')).lastRefresh) break
      await wait(500)
    }
    const { rows } = await inv('explorer:list', { sources: ['claude'] })
    const pick = rows.filter((r) => r.kind === 'session' && r.messageCount >= 4 && r.messageCount <= 30)[0]
    if (!pick) out.e = { ok: false, error: '조건에 맞는 Claude 세션 없음' }
    else {
      const workdir = await inv('debug:makeTempDir')
      const t0 = Date.now()
      const task = await inv('explorer:takeover', {
        id: pick.id,
        flow: 'relay',
        workerChain: ['codex-cli:default'],
        instruction: '가져온 세션이 무엇에 관한 작업이었는지 한두 문장으로만 요약해. 파일은 만들거나 수정하지 마.',
        workdir
      })
      let r
      while (Date.now() - t0 < 9 * 60_000) {
        await wait(1000)
        r = await inv('tasks:get', task.id)
        if (r.task.status !== 'running' && r.items.some((i) => i.kind === 'assistant' && !(i.meta || {}).streaming)) break
      }
      out.e = {
        session: { id: pick.nativeId.slice(0, 8) + '…', messages: pick.messageCount },
        seconds: Math.round((Date.now() - t0) / 100) / 10,
        status: r.task.status,
        timeline: shape(r.items),
        ledger: ledgerFilled(r.task.ledger)
      }
    }
  }
  // g) Antigravity(agy): 모델 목록, 모델군별 쿼터, 실제 쿼터 소진으로 인계(주입 없음), 리뷰어로 사용
  if (env.steps.includes('g')) {
    out.g = {}
    const t0 = Date.now()
    const test = await inv('providers:test', 'antigravity-cli')
    out.g.test = { ok: test.ok, models: (test.models || []).length, sample: (test.models || []).slice(0, 4), error: test.error ? red(test.error) : undefined, seconds: Math.round((Date.now() - t0) / 100) / 10 }
    const st = (await inv('providers:status')).find((p) => p.id === 'antigravity-cli')
    out.g.login = { loggedIn: st.cliLoggedIn, detail: st.cliLogin }
    out.g.chats = []
    for (const ref of ['antigravity-cli:claude-sonnet-5-5-low', 'antigravity-cli:gemini-4-neon-low']) {
      const chatId = 'real-' + ref
      const c0 = Date.now()
      const done = new Promise((resolve) => {
        const off = window.api.on('chat:event', (ev) => {
          if (ev.chatId === chatId && ev.type !== 'stream') {
            off()
            resolve(ev)
          }
        })
      })
      await inv('chat:send', chatId, ref, [{ role: 'user', content: 'Reply with exactly: OK' }])
      const ev = await Promise.race([done, wait(240_000).then(() => ({ type: 'timeout' }))])
      const res = ev.result || {}
      const err = ev.type === 'error' ? ev.error : res.error
      out.g.chats.push({ ref, ok: !err && /\bOK\b/i.test(res.text || ''), seconds: Math.round((Date.now() - c0) / 100) / 10, usage: res.usage, error: err ? `${err.kind}: ${red(err.message)}` : undefined })
    }
    await inv('settings:set', { ...settings0, skipSameProviderOnQuota: true })
    const chain = ['antigravity-cli:gemini-4-neon-low', 'antigravity-cli:gemini-4-carbon-low', 'antigravity-cli:claude-sonnet-5-5-low']
    const r2 = await runTask({ goal: '간단한 덧셈 (agy 실제 쿼터 인계)', config: { flow: 'relay', roles: { worker: { chain } } } }, '다음 질문에 숫자만 답해: 17+25는?')
    const last = r2.r.items.filter((i) => i.kind === 'assistant' && !(i.meta || {}).ledgerRefresh).pop()
    out.g.relayRealQuota = { seconds: r2.seconds, status: r2.r.task.status, timeline: shape(r2.r.items), answeredBy: last?.model, answerHas42: /42/.test(last?.content || '') }
    await inv('settings:set', settings0)
    const r3 = await runTask(
      { goal: 'JS 함수 작성: sub(a, b)는 두 수의 차', config: { flow: 'crosscheck', maxRounds: 2, roles: { worker: { chain: ['claude-cli:opus'] }, reviewer: { chain: ['antigravity-cli:claude-sonnet-5-5-low'] } } } },
      'JavaScript 함수 sub(a, b)는 두 수의 차를 반환하도록 코드 블록 하나로만 작성해. 설명은 한 줄 이내.'
    )
    out.g.crosscheck = { seconds: r3.seconds, status: r3.r.task.status, timeline: shape(r3.r.items), verdicts: r3.r.items.filter((i) => i.role === 'reviewer').map((i) => (i.meta || {}).verdict) }
  }

  out.finishedAt = new Date().toISOString()
  return out
})()
