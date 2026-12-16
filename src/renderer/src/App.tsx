import { useCallback, useEffect, useRef, useState } from 'react'
import { api, tasks, term, type AutomationInput, type EngineEvent, type ProviderStatus, type TaskWithRun, type TermEvent } from './api'
import { AlarmClock, BarChart3, FolderGit2, FolderSearch, LayoutList, MessageSquare, Plus, Settings2, SquareTerminal } from 'lucide-react'
import { ApprovalModal } from './components/ApprovalModal'
import { QuotaPanel } from './components/QuotaPanel'
import { Resizer, useStoredSize } from './components/Resizer'
import { applyAccent } from './theme'
import { BoardView } from './views/BoardView'
import { ProjectsView } from './views/ProjectsView'
import { AutomationsView } from './views/AutomationsView'
import { TerminalView } from './views/TerminalView'
import { ChatView } from './views/ChatView'
import { ExplorerView } from './views/ExplorerView'
import { NewTaskView } from './views/NewTaskView'
import { SettingsView } from './views/SettingsView'
import { TaskView } from './views/TaskView'
import { UsageView } from './views/UsageView'

type View = { name: 'new'; workdir?: string } | { name: 'projects' } | { name: 'automations'; draft?: AutomationInput } | { name: 'task'; id: string } | { name: 'chat' } | { name: 'settings' } | { name: 'usage' } | { name: 'explorer' } | { name: 'board' } | { name: 'terminal'; id?: string }

const FLOW_NAME: Record<string, string> = { relay: 'Relay', crosscheck: 'Cross-check', tester: 'Tester', panel: 'Panel' }

/** 사이드바 목록: 오케스트레이션 하위 작업은 부모 바로 아래에 */
function orderTasks(list: TaskWithRun[]): TaskWithRun[] {
  const ids = new Set(list.map((t) => t.id))
  const kids = new Map<string, TaskWithRun[]>()
  for (const t of list) if (t.parentId && ids.has(t.parentId)) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t])
  const out: TaskWithRun[] = []
  for (const t of list) {
    if (t.parentId && ids.has(t.parentId)) continue
    out.push(t, ...(kids.get(t.id) ?? []).sort((a, b) => a.createdAt - b.createdAt))
  }
  return out
}

/** 로고: 두 개의 엇갈린 막대 = 바통을 넘겨받는 두 주자 */
function Mark() {
  return (
    <span className="mark" aria-hidden>
      <svg width="14" height="14" viewBox="0 0 14 14">
        <rect x="1" y="3" width="7" height="3" rx="1.5" fill="var(--bg)" />
        <rect x="6" y="8" width="7" height="3" rx="1.5" fill="var(--accent)" />
      </svg>
    </span>
  )
}

export function App() {
  const [view, setView] = useState<View>({ name: 'new' })
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [defaultChain, setDefaultChain] = useState<string[]>([])
  const [taskList, setTaskList] = useState<TaskWithRun[]>([])

  const [sideW, setSideW, resetSideW] = useStoredSize('sidebar', 248, 180, 480)
  // Relay 안 터미널: 어디서든 "터미널"을 누르면 새 탭이 열리고 터미널 화면으로 이동
  const lastTerm = useRef<string | undefined>(undefined)
  const [termCount, setTermCount] = useState(0)
  useEffect(() => {
    void term.list().then((l) => setTermCount(l.filter((t) => t.alive).length))
    return api.on<TermEvent>('term:event', (e) => {
      if (e.type === 'list') setTermCount(e.list.filter((t) => t.alive).length)
      if (e.type === 'open') {
        lastTerm.current = e.id
        setView({ name: 'terminal', id: e.id })
      }
    })
  }, [])

  const refresh = useCallback(async () => {
    setProviders(await api.providers.status())
    const s = await api.settings.get()
    setDefaultChain(s.defaultChain)
    applyAccent(s.accentColor)
  }, [])
  const refreshTasks = useCallback(async () => setTaskList(await tasks.list()), [])

  useEffect(() => {
    void refresh()
    void refreshTasks()
  }, [refresh, refreshTasks])
  // 모델 목록이 바뀌면(시작 때 CLI 목록 갱신 등) 다시 불러온다
  useEffect(() => api.on('providers:event', () => void refresh()), [refresh])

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
    <div className="app" style={{ gridTemplateColumns: `${sideW}px minmax(0, 1fr)` }}>
      <aside className="sidebar">
        <Resizer axis="x" edge="right" value={sideW} onChange={setSideW} onReset={resetSideW} />
        <div className="drag-region" />
        <div className="brand">
          <Mark />
          <span className="name">
            Relay <span>Desk</span>
          </span>
        </div>
        <button className="btn primary new-btn" onClick={() => nav({ name: 'new' })}>
          <Plus className="ico" /> 새 작업
        </button>
        <div className="eyebrow side-label">작업</div>
        <div className="sidebar-list">
          {taskList.length === 0 && <div className="muted small" style={{ padding: '6px 10px' }}>아직 작업이 없습니다.</div>}
          {orderTasks(taskList).map((t) => (
            <button key={t.id} className={`task-item ${t.parentId ? 'child' : ''} ${view.name === 'task' && view.id === t.id ? 'active' : ''}`} onClick={() => nav({ name: 'task', id: t.id })} title={t.status}>
              <span className={`dot ${t.question && !t.running ? "ask" : t.status}`} />
              <div className="t">{t.title}</div>
              <div className="s">
                {t.orch ? `Orchestrate · ${t.orch.subtasks.filter((s) => s.status === 'merged' || s.status === 'skipped').length}/${t.orch.subtasks.length || '?'}` : FLOW_NAME[t.config.flow] ?? t.config.flow} · {new Date(t.updatedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </div>
            </button>
          ))}
        </div>
        <nav className="sidebar-nav">
          <button className={view.name === 'board' ? 'active' : ''} onClick={() => nav({ name: 'board' })}>
            <LayoutList className="ico" /> 현황
            {taskList.some((t) => t.running) && <span className="nav-badge mono">{taskList.filter((t) => t.running).length}</span>}
          </button>
          <button className={view.name === 'automations' ? 'active' : ''} onClick={() => nav({ name: 'automations' })}>
            <AlarmClock className="ico" /> 자동 실행
          </button>
          <button className={view.name === 'projects' ? 'active' : ''} onClick={() => nav({ name: 'projects' })}>
            <FolderGit2 className="ico" /> 프로젝트
          </button>
          <button className={view.name === 'terminal' ? 'active' : ''} onClick={() => nav({ name: 'terminal', id: lastTerm.current })}>
            <SquareTerminal className="ico" /> 터미널
            {termCount > 0 && <span className="nav-count mono">{termCount}</span>}
          </button>
          <button className={view.name === 'explorer' ? 'active' : ''} onClick={() => nav({ name: 'explorer' })}>
            <FolderSearch className="ico" /> 탐색기
          </button>
          <button className={view.name === 'chat' ? 'active' : ''} onClick={() => nav({ name: 'chat' })}>
            <MessageSquare className="ico" /> 빠른 채팅
          </button>
          <button className={view.name === 'usage' ? 'active' : ''} onClick={() => nav({ name: 'usage' })}>
            <BarChart3 className="ico" /> 사용량
          </button>
          <button className={view.name === 'settings' ? 'active' : ''} onClick={() => nav({ name: 'settings' })}>
            <Settings2 className="ico" /> 설정
          </button>
        </nav>
        <QuotaPanel providers={providers} onOpen={() => nav({ name: 'usage' })} />
      </aside>
      <main className="main">
        <div className="drag-region" />
        {view.name === 'new' && <NewTaskView key={view.workdir ?? ''} initialWorkdir={view.workdir} providers={providers} defaultChain={defaultChain} onCreated={(id) => nav({ name: 'task', id })} />}
        {view.name === 'projects' && <ProjectsView onNewTask={(workdir) => nav({ name: 'new', workdir })} />}
        {view.name === 'automations' && <AutomationsView key={view.draft ? 'draft' : 'list'} providers={providers} defaultChain={defaultChain} draftFrom={view.draft} openTask={(id) => nav({ name: 'task', id })} />}
        {view.name === 'task' && (
          <TaskView
            key={view.id}
            taskId={view.id}
            providers={providers}
            openTask={(id) => nav({ name: 'task', id })}
            makeAutomation={(draft) => nav({ name: 'automations', draft })}
            onDeleted={() => {
              void refreshTasks()
              nav({ name: 'new' })
            }}
          />
        )}
        {view.name === 'chat' && <ChatView providers={providers} defaultModel={defaultChain.find((r) => providers.find((p) => p.id === r.split(':')[0])?.available)} />}
        {view.name === 'usage' && <UsageView providers={providers} />}
        {view.name === 'terminal' && (
          <TerminalView
            providers={providers}
            onTaskCreated={() => void refreshTasks()}
            selected={view.id}
            onSelect={(id) => {
              lastTerm.current = id
              setView({ name: 'terminal', id })
            }}
          />
        )}
        {view.name === 'board' && <BoardView list={taskList} providers={providers} openTask={(id) => nav({ name: 'task', id })} />}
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
