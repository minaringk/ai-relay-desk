// 테스트 헬퍼: MockProvider들 + MemoryStore로 엔진 구성 (실제 키/네트워크 불필요)
import { DEFAULT_SETTINGS } from './defaults'
import { Engine, type EngineDeps, type EngineEvent } from './engine'
import { DEFAULT_PRICES } from './pricing'
import { MockProvider } from './providers/mock'
import { MemoryStore } from './store'
import type { Provider, Settings, TaskConfig } from './types'

export interface Harness {
  engine: Engine
  store: MemoryStore
  events: EngineEvent[]
  settings: Settings
  providers: Map<string, Provider>
  commands: { command: string; cwd: string; env?: Record<string, string> }[]
  approvals: { command: string; cwd: string }[]
  sleeps: number[]
}

export function makeHarness(
  providers: Provider[],
  opts: {
    settings?: Partial<Settings>
    runCommand?: EngineDeps['runCommand']
    approve?: boolean | (() => boolean)
    diffStat?: string
    folderGuard?: EngineDeps['folderGuard']
  } = {}
): Harness {
  const store = new MemoryStore()
  const events: EngineEvent[] = []
  const settings: Settings = { ...structuredClone(DEFAULT_SETTINGS), ...opts.settings }
  const map = new Map(providers.map((p) => [p.id, p]))
  const commands: Harness['commands'] = []
  const approvals: Harness['approvals'] = []
  const sleeps: number[] = []
  let n = 0
  const engine = new Engine({
    store,
    getProvider: (id) => map.get(id),
    getSettings: () => settings,
    getPrices: () => DEFAULT_PRICES,
    emit: (e) => events.push(e),
    approveCommand: async (r) => {
      approvals.push(r)
      return typeof opts.approve === 'function' ? opts.approve() : (opts.approve ?? true)
    },
    runCommand: async (command, cwd, signal, env) => {
      commands.push({ command, cwd, env })
      return opts.runCommand ? opts.runCommand(command, cwd, signal, env) : { code: 0, output: 'ok' }
    },
    folderGuard: opts.folderGuard,
    gitDiffStat: async () => opts.diffStat ?? '',
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    newId: () => `id${++n}`
  })
  return { engine, store, events, settings, providers: map, commands, approvals, sleeps }
}

export function relayConfig(chain: string[]): TaskConfig {
  return { flow: 'relay', roles: { worker: { chain } } }
}

export { MockProvider }
