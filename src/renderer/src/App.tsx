import { useCallback, useEffect, useState } from 'react'
import { api, tasks, type EngineEvent, type ProviderStatus, type TaskWithRun } from './api'
import { ApprovalModal } from './components/ApprovalModal'
import { ChatView } from './views/ChatView'
import { ExplorerView } from './views/ExplorerView'
import { NewTaskView } from './views/NewTaskView'
import { SettingsView } from './views/SettingsView'
import { TaskView } from './views/TaskView'
import { UsageView } from './views/UsageView'

type View = { name: 'new' } | { name: 'task'; id: string } | { name: 'chat' } | { name: 'settings' } | { name: 'usage' } | { name: 'explorer' }

const STATUS_ICON = { idle: '○', running: '◐', done: '●', error: '⚠', stopped: '■' }

export function App() {
  const [view, setView] = useState<View>({ name: 'new' })
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [defaultChain, setDefaultChain] = useState<string[]>([])
  const [taskList, setTaskList] = useState<TaskWithRun[]>([])

  const refresh = useCallback(async () => {
    setProviders(await api.providers.status())
    setDefaultChain((await api.settings.get()).defaultChain)
  }, [])
  const refreshTasks = useCallback(async () => setTaskList(await tasks.list()), [])

  useEffect(() => {
    void refresh()
    void refreshTasks()
  }, [refresh, refreshTasks])

  useEffect(
    () =>
      api.on<EngineEvent>('engine:event', (e) => {
        if (e.type !== 'task') return
        setTaskList((list) => {
          const t = { ...e.task, running: e.task.status === 'running' }
          const rest = list.filter((x) => x.id !== t.id)
          return [t, ...rest].sort((a, b) => b.updatedAt - a.updatedAt)
        })
      }),
    []
  )

  const nav = (v: View) => {
    setView(v)
    if (v.name === 'settings' || v.name === 'new') void refresh()
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="drag-region" />
        <div className="brand">AI Relay Desk</div>
        <div style={{ padding: '0 8px 8px' }}>
          <button className="btn primary" style={{ width: '100%' }} onClick={() => nav({ name: 'new' })}>
            + 새 작업
          </button>
        </div>
        <div className="sidebar-list">
          {taskList.length === 0 && <div className="muted small" style={{ padding: '8px 10px' }}>아직 작업이 없습니다.</div>}
          {taskList.map((t) => (
            <button key={t.id} className={`task-item ${view.name === 'task' && view.id === t.id ? 'active' : ''}`} onClick={() => nav({ name: 'task', id: t.id })}>
              <div className="t">
                {STATUS_ICON[t.status]} {t.title}
              </div>
              <div className="s">
                {t.config.flow} · {new Date(t.updatedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </div>
            </button>
          ))}
        </div>
        <nav className="sidebar-nav">
          <button className={view.name === 'explorer' ? 'active' : ''} onClick={() => nav({ name: 'explorer' })}>
            🗂 탐색기
          </button>
          <button className={view.name === 'chat' ? 'active' : ''} onClick={() => nav({ name: 'chat' })}>
            💬 빠른 채팅
          </button>
          <button className={view.name === 'usage' ? 'active' : ''} onClick={() => nav({ name: 'usage' })}>
            📊 사용량
          </button>
          <button className={view.name === 'settings' ? 'active' : ''} onClick={() => nav({ name: 'settings' })}>
            ⚙️ 설정
          </button>
        </nav>
      </aside>
      <main className="main">
        <div className="drag-region" />
        {view.name === 'new' && <NewTaskView providers={providers} defaultChain={defaultChain} onCreated={(id) => nav({ name: 'task', id })} />}
        {view.name === 'task' && (
          <TaskView
            key={view.id}
            taskId={view.id}
            providers={providers}
            onDeleted={() => {
              void refreshTasks()
              nav({ name: 'new' })
            }}
          />
        )}
        {view.name === 'chat' && <ChatView providers={providers} defaultModel={defaultChain.find((r) => providers.find((p) => p.id === r.split(':')[0])?.available)} />}
        {view.name === 'usage' && <UsageView providers={providers} />}
        {view.name === 'explorer' && (
          <ExplorerView
            providers={providers}
            defaultChain={defaultChain}
            openTask={(id) => {
              void refreshTasks()
              nav({ name: 'task', id })
            }}
          />
        )}
        {view.name === 'settings' && <SettingsView providers={providers} refresh={refresh} />}
      </main>
      <ApprovalModal />
    </div>
  )
}
