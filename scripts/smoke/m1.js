// M1 스모크: 키 암호화 저장, 프로바이더 상태, Mock 단일 채팅 스트리밍
(async () => {
  const out = {}
  out.encAvailable = await window.api.invoke('secrets:available')
  await window.api.invoke('secrets:set', 'openai', 'not-a-real-key-SMOKE-PLAINTEXT-CHECK')
  const st = await window.api.invoke('providers:status')
  out.openai = st.find((p) => p.id === 'openai')
  out.statusHasKeyValue = JSON.stringify(st).includes('SMOKE-PLAINTEXT')
  const chatId = 'smoke-1'
  const events = []
  const done = new Promise((resolve) => {
    window.api.on('chat:event', (ev) => {
      if (ev.chatId !== chatId) return
      events.push(ev.type)
      if (ev.type !== 'stream') resolve(ev)
    })
  })
  await window.api.invoke('chat:send', chatId, 'mock:mock-a', [{ role: 'user', content: '안녕 mock' }])
  const fin = await done
  out.chatText = fin.result.text.split('\n')[0]
  out.streamEvents = events.filter((e) => e === 'stream').length
  await window.api.invoke('secrets:delete', 'openai')
  return out
})()
