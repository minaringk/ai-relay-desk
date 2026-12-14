import { useCallback, useEffect, useState } from 'react'
import { api, type ProviderStatus } from './api'
import { ChatView } from './views/ChatView'
import { SettingsView } from './views/SettingsView'

type View = { name: 'chat' } | { name: 'settings' }

export function App() {
  const [view, setView] = useState<View>({ name: 'chat' })
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [defaultChain, setDefaultChain] = useState<string[]>([])

  const refresh = useCallback(async () => {
    setProviders(await api.providers.status())
    setDefaultChain((await api.settings.get()).defaultChain)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="drag-region" />
        <div className="brand">AI Relay Desk</div>
        <div className="sidebar-list" />
        <nav className="sidebar-nav">
          <button className={view.name === 'chat' ? 'active' : ''} onClick={() => setView({ name: 'chat' })}>
            💬 빠른 채팅
          </button>
          <button className={view.name === 'settings' ? 'active' : ''} onClick={() => setView({ name: 'settings' })}>
            ⚙️ 설정
          </button>
        </nav>
      </aside>
      <main className="main">
        <div className="drag-region" />
        {view.name === 'chat' && <ChatView providers={providers} defaultModel={defaultChain.find((r) => providers.find((p) => p.id === r.split(':')[0])?.available)} />}
        {view.name === 'settings' && <SettingsView providers={providers} refresh={refresh} />}
      </main>
    </div>
  )
}
