import { patchFolderWorktree, splitTaskRef, taskFolderAt } from '../core/folders'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { commitAll, createTaskWorktree, fileDiff, listChanges, listRefs, mergeIntoTarget, pushBranch, removeTaskWorktree, repoInfo, sourceStatus } from '../core/node/worktree'
import { detectBinary } from '../core/node/detect'
import { filterFiles, listFiles, readText, writeText } from '../core/node/files'
import { Orchestrator, orchFromTask } from '../core/orchestrator'
import { attributePorts, parseLsofCwd, parseLsofListen, parsePs } from '../core/ports'
import { nodeOrchDeps } from '../core/node/orchDeps'
import { execFile } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import type { FaultRule } from '../core/providers/faults'
import { validateTaskConfig } from '../core/engine'
import { redactSecrets } from '../core/explorer/redact'
import { agyQuotaFamily } from '../core/quota'
import { estimateCost } from '../core/pricing'
import type { Attachment, ChatMessage, RoleName, Settings, Task, TaskConfig } from '../core/types'
import type { EngineHost } from './engineHost'
import type { ExplorerHost, TakeoverInput } from './explorerHost'
import type { ExplorerQuery, ExplorerSource } from '../core/explorer/types'
import { parseModelRef } from '../core/types'
import type { Services } from './services'
import type { PtyHost } from './ptyHost'
import type { Projects } from './projects'
import type { Automations } from './automations'
import type { CliServer } from './cliServer'
import type { HookRunner } from './hooks'
import type { Hook } from '../core/hooks'
import { createTaskFrom, setTaskFlow, type NewTaskInput } from './taskFactory'
import { accountEnv, type CliType } from '../core/node/cli'
import { shellQuote } from '../core/explorer/open'

function broadcast(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload)
}

export function registerIpc(s: Services): void {
  ipcMain.handle('app:ping', () => 'pong')

  // ---------- 설정 ----------
  ipcMain.handle('settings:get', () => s.settings.get())
  ipcMain.handle('settings:set', (_e, next: Settings) => {
    const r = s.settings.set(next)
    s.invalidate()
    for (const fn of s.settingsListeners) fn()
    return r
  })
  ipcMain.handle('prices:get', () => s.prices.get())
  ipcMain.handle('prices:set', (_e, t) => s.prices.set(t))

  // ---------- 키 (렌더러 → 메인 단방향. 키 값은 절대 렌더러로 돌려보내지 않음) ----------
  ipcMain.handle('secrets:available', () => s.secrets.available())
  ipcMain.handle('secrets:set', (_e, providerId: string, key: string) => {
    s.secrets.set(providerId, key)
    s.invalidate(providerId)
    return true
  })
  ipcMain.handle('secrets:delete', (_e, providerId: string) => {
    s.secrets.delete(providerId)
    s.invalidate(providerId)
    return true
  })

  // ---------- 프로바이더 ----------
  ipcMain.handle('providers:status', () => s.status())
  ipcMain.handle('providers:test', async (_e, providerId: string, model?: string) => {
    const p = s.getProvider(providerId)
    if (!p) return { ok: false, error: s.status().find((x) => x.id === providerId)?.reason ?? '사용 불가' }
    if (p.kind === 'cli') {
      // CLI는 모델 목록 API가 없으므로 짧은 실제 호출로 로그인·플랜까지 확인 (구독 사용량을 조금 씀)
      const t0 = Date.now()
      const ping = (m: string) => p.run({ model: m, messages: [{ role: 'user', content: 'Reply with exactly: OK' }] }, () => {}, AbortSignal.timeout(180_000))
      let r = await ping(model ?? 'default')
      let note = ''
      // agy는 모델군별 한도: 기본(Gemini) 모델 한도가 소진됐으면 Claude/GPT 모델로 다시 확인
      if (r.error?.kind === 'quota' && s.config(providerId)?.type === 'cli-antigravity' && !model) {
        const alt = (await p.listModels()).map((m) => m.id).find((id) => agyQuotaFamily(id) === 'claude-gpt')
        if (alt) {
          const r2 = await ping(alt)
          if (!r2.error) {
            note = ` · Gemini 모델 한도 소진, ${alt}로 확인`
            r = r2
          }
        }
      }
      const sec = ((Date.now() - t0) / 1000).toFixed(1)
      // 모델 목록을 주는 CLI(agy models)는 목록을 설정에 반영 — 쿼터가 없어도 목록은 갱신
      const models = (await p.listModels()).map((m) => m.id)
      const st = s.settings.get()
      if (models.length > 1) s.settings.set({ ...st, providers: st.providers.map((c) => (c.id === providerId ? { ...c, models } : c)) })
      await s.detectClis().catch(() => undefined)
      return r.error
        ? { ok: false, models, error: `[${r.error.kind}] ${redactSecrets(r.error.message).slice(0, 500)} (${sec}s)` }
        : { ok: true, models, reply: r.text.slice(0, 80) + note, seconds: Number(sec) }
    }
    try {
      const models = (await p.listModels()).map((m) => m.id)
      if (models.length) {
        const st = s.settings.get()
        s.settings.set({ ...st, providers: st.providers.map((c) => (c.id === providerId ? { ...c, models } : c)) })
      }
      return { ok: true, models }
    } catch (e) {
      const err = e as { kind?: string; message?: string }
      return { ok: false, error: `${err.kind ? `[${err.kind}] ` : ''}${err.message ?? String(e)}` }
    }
  })

  ipcMain.handle('cli:detect', () => s.detectClis())

  // ---------- 여러 계정 ----------
  ipcMain.handle('providers:addAccount', async (_e, baseId: string, label: string) => {
    const cfg = s.addAccount(String(baseId), String(label ?? ''))
    if (cfg.type.startsWith('cli-')) await s.detectClis().catch(() => undefined)
    return cfg.id
  })
  ipcMain.handle('providers:removeAccount', (_e, id: string) => {
    s.removeAccount(String(id))
    return true
  })

  // ---------- 잔여량 ----------
  ipcMain.handle('limits:get', () => s.limits())
  ipcMain.handle('limits:refresh', () => s.refreshLimits())
  ipcMain.handle('limits:probe', (_e, id: string) => s.probeClaudeLimits(String(id)))
  s.limitsListeners.push((all) => broadcast('limits:event', all))

  // ---------- 단일 채팅 ----------
  const chats = new Map<string, AbortController>()
  // ---------- 첨부 ----------
  ipcMain.handle('attach:save', (_e, scope: string, name: string, base64: string, mime?: string) => s.attachments.save(String(scope), String(name), Buffer.from(String(base64 ?? ''), 'base64'), mime))
  ipcMain.handle('attach:preview', (_e, path: string) => s.attachments.preview(String(path ?? '')))

  ipcMain.handle('chat:send', (_e, chatId: string, ref: string, messages: ChatMessage[], system?: string) => {
    const { providerId, model } = parseModelRef(ref)
    const p = s.getProvider(providerId)
    if (!p) {
      broadcast('chat:event', { chatId, type: 'error', error: { kind: 'auth', message: `프로바이더 '${providerId}' 사용 불가` } })
      return
    }
    const ac = new AbortController()
    chats.set(chatId, ac)
    void p
      .run({ model, messages, system, extraDirs: s.attachments.dirsFor('chat') }, (ev) => broadcast('chat:event', { chatId, type: 'stream', event: ev }), ac.signal)
      .then((r) => broadcast('chat:event', { chatId, type: 'done', result: r }))
      .catch((e) => broadcast('chat:event', { chatId, type: 'error', error: { kind: 'other', message: String(e) } }))
      .finally(() => chats.delete(chatId))
  })
  ipcMain.handle('chat:stop', (_e, chatId: string) => chats.get(chatId)?.abort())

  // ---------- 기타 ----------
  ipcMain.handle('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? undefined : r.filePaths[0]
  })
}


// ---------- 작업 (엔진) ----------

export function registerTaskIpc(s: Services, host: EngineHost): void {
  const { engine, store } = host
  ipcMain.handle('tasks:list', () => store.listTasks().map((t) => ({ ...t, running: engine.isRunning(t.id) })))
  ipcMain.handle('tasks:get', (_e, id: string) => {
    const task = store.getTask(id)
    if (!task) return undefined
    const prices = s.prices.get()
    const usage = store.usageSummary({ taskId: id })
    const cost = usage.reduce((sum, u) => sum + estimateCost(prices, u.model, u.input, u.output), 0)
    return { task: { ...task, running: engine.isRunning(id) }, items: engine.listItems(id), usage, cost, queue: engine.getQueue(id) }
  })
  ipcMain.handle('tasks:validate', (_e, config: TaskConfig, workdir?: string) => validateTaskConfig(config, workdir))
  ipcMain.handle('tasks:create', (_e, input: NewTaskInput) => createTaskFrom(s, host, input))
  ipcMain.handle('tasks:repoInfo', (_e, dir: string) => repoInfo(String(dir ?? '')))
  /** 변경 사항: 워크트리면 만든 시점 대비, 아니면 작업 폴더 저장소의 HEAD 대비 */
  const diffTarget = async (ref: string) => {
    const { id, fi } = splitTaskRef(ref)
    const t = store.getTask(id)
    if (!t) throw new Error('작업이 없습니다.')
    const f = taskFolderAt(t, fi)
    if (f.worktree && !f.worktree.removedAt) return { dir: f.worktree.path, base: f.worktree.baseCommit, task: t, worktree: f.worktree }
    const repo = f.workdir ? await repoInfo(f.workdir) : undefined
    return repo ? { dir: repo.root, base: 'HEAD', task: t, worktree: f.worktree } : { task: t, worktree: f.worktree }
  }
  /** 파일 보기·편집: 워크트리(또는 작업 폴더) 안에서만 */
  const fileRoot = (ref: string) => {
    const { id, fi } = splitTaskRef(ref)
    const t = store.getTask(id)
    if (!t) throw new Error('작업이 없습니다.')
    const f = taskFolderAt(t, fi)
    const dir = f.worktree && !f.worktree.removedAt ? f.worktree.path : f.workdir
    if (!dir) throw new Error('작업 폴더가 없습니다.')
    return { t, dir }
  }
  ipcMain.handle('tasks:files', async (_e, id: string, query: string) => {
    const { dir } = fileRoot(id)
    const all = await listFiles(dir)
    return { total: all.length, files: filterFiles(all, String(query ?? '')) }
  })
  ipcMain.handle('tasks:readFile', (_e, id: string, rel: string) => {
    const r = readText(fileRoot(id).dir, String(rel))
    return { ...r, content: r.content }
  })
  ipcMain.handle('tasks:writeFile', (_e, id: string, rel: string, content: string) => {
    const { t, dir } = fileRoot(id)
    if (engine.isRunning(t.id)) throw new Error('실행 중에는 저장할 수 없습니다 (에이전트가 같은 파일을 고칠 수 있음).')
    writeText(dir, String(rel), String(content ?? ''))
    broadcast('engine:event', { type: 'task', task: store.updateTask(t.id, {}) })
  })
  ipcMain.handle('tasks:changes', async (_e, id: string) => {
    const d = await diffTarget(String(id))
    if (!d.dir) return { git: false, files: [] }
    return { git: true, dir: d.dir, base: d.base, worktree: d.worktree, files: await listChanges(d.dir, d.base) }
  })
  ipcMain.handle('tasks:fileDiff', async (_e, id: string, file: string) => {
    const d = await diffTarget(String(id))
    if (!d.dir) throw new Error('git 저장소가 아닙니다.')
    return redactSecrets(await fileDiff(d.dir, String(file), d.base))
  })
  // ---------- 소스 관리 (워크트리) ----------
  const liveWorktree = (ref: string) => {
    const { id, fi } = splitTaskRef(ref)
    const t = store.getTask(id)
    const wt = t ? taskFolderAt(t, fi).worktree : undefined
    if (!t || !wt || wt.removedAt) throw new Error('이 작업(폴더)에는 워크트리가 없습니다.')
    return Object.assign(t, { worktree: wt, fi }) as typeof t & { worktree: NonNullable<typeof t.worktree>; fi: number }
  }
  const saveWorktree = (ref: string, patch: Partial<NonNullable<ReturnType<typeof store.getTask>>['worktree']>) => {
    const t = liveWorktree(ref)
    const cur = store.getTask(t.id)!
    const nt = store.updateTask(t.id, patchFolderWorktree(cur, t.fi, { ...t.worktree, ...patch }))
    broadcast('engine:event', { type: 'task', task: nt })
    return nt
  }
  ipcMain.handle('tasks:source', async (_e, id: string) => {
    const t = liveWorktree(id)
    const gh = !!(await detectBinary('gh', process.env.PATH ?? '')).path
    return { ...(await sourceStatus(t.worktree)), gh, prUrl: t.worktree.prUrl, mergedAt: t.worktree.mergedAt }
  })
  ipcMain.handle('tasks:commit', async (_e, id: string, message: string) => {
    const t = liveWorktree(id)
    if (engine.isRunning(t.id)) throw new Error('실행 중에는 커밋할 수 없습니다. 끝난 뒤에 하세요.')
    return commitAll(t.worktree.path, String(message ?? ''))
  })
  ipcMain.handle('tasks:merge', async (_e, id: string, opts: { squash?: boolean; message?: string }) => {
    const t = liveWorktree(id)
    if (engine.isRunning(t.id)) throw new Error('실행 중에는 합칠 수 없습니다.')
    const r = await mergeIntoTarget(t.worktree, { squash: !!opts?.squash, message: opts?.message })
    if (r.ok) saveWorktree(id, { mergedAt: Date.now(), mergedHead: r.head, mergedBranchHead: r.branchHead })
    return r
  })
  ipcMain.handle('tasks:pushPr', async (_e, id: string, opts: { title: string; body?: string; draft?: boolean }) => {
    const t = liveWorktree(id)
    if (engine.isRunning(t.id)) throw new Error('실행 중에는 푸시할 수 없습니다.')
    const gh = (await detectBinary('gh', process.env.PATH ?? '')).path
    if (!gh) throw new Error('gh CLI가 없어 PR을 만들 수 없습니다 (brew install gh 후 gh auth login).')
    const st = await sourceStatus(t.worktree)
    if (st.uncommitted) throw new Error(`커밋 안 된 변경이 ${st.uncommitted}개 있습니다. 먼저 커밋하세요.`)
    if (!st.commits.length) throw new Error('PR로 보낼 커밋이 없습니다.')
    await pushBranch(t.worktree)
    const base = t.worktree.baseBranch && t.worktree.baseBranch !== 'HEAD' ? t.worktree.baseBranch : st.targetBranch
    const args = ['pr', 'create', '--head', t.worktree.branch, '--base', base, '--title', String(opts?.title || t.title).slice(0, 200), '--body', String(opts?.body ?? '').slice(0, 20000) || `AI Relay Desk 작업: ${t.title}`]
    if (opts?.draft) args.push('--draft')
    const out = await new Promise<string>((res, rej) =>
      execFile(gh, args, { cwd: t.worktree.path, timeout: 120_000, env: process.env }, (e, so, se) => (e ? rej(new Error(`PR 만들기 실패: ${String(se || e.message).trim().slice(-400)}`)) : res(String(so))))
    )
    const url = out.match(/https:\/\/\S+/)?.[0]
    if (url) saveWorktree(id, { prUrl: url })
    return url ?? out.trim()
  })
  ipcMain.handle('tasks:removeWorktree', async (_e, id: string, deleteBranch: boolean) => {
    const t = liveWorktree(String(id))
    if (engine.isRunning(t.id)) throw new Error('실행 중에는 워크트리를 지울 수 없습니다. 먼저 중지하세요.')
    await removeTaskWorktree(t.worktree, !!deleteBranch)
    return saveWorktree(String(id), { removedAt: Date.now() })
  })
  // 실행 중이면 대기열에 넣고, 아니면 바로 보낸다 (text 없으면 대기열만 이어서 보냄)
  ipcMain.handle('tasks:send', (_e, id: string, text?: string, attachments?: Attachment[]) => {
    void engine.submit(id, typeof text === 'string' ? text : undefined, cleanAttachments(s, attachments)).catch((err) => console.error('[engine]', err))
  })
  /** 즉시 보내기: 실행 중이면 지금 차례를 멈추고 바로 보냄 (미리 보낸 대기열은 이어서) */
  ipcMain.handle('tasks:sendNow', (_e, id: string, text: string, attachments?: Attachment[]) => {
    void engine.sendNow(id, String(text ?? ''), cleanAttachments(s, attachments)).catch((err) => console.error('[engine]', err))
  })
  ipcMain.handle('tasks:queueNow', (_e, id: string, index: number) => {
    void engine.sendQueuedNow(id, Number(index)).catch((err) => console.error('[engine]', err))
  })
  ipcMain.handle('tasks:unqueue', (_e, id: string, index: number) => engine.removeQueued(id, index))
  ipcMain.handle('tasks:stop', (_e, id: string) => engine.stop(id))
  ipcMain.handle('tasks:handoff', (_e, id: string, role: RoleName = 'worker', target?: number) => engine.requestHandoff(id, role, typeof target === 'number' ? target : undefined))
  ipcMain.handle('tasks:setChain', (_e, id: string, role: RoleName, chain: string[]) => {
    if (!['worker', 'reviewer', 'tester', 'judge'].includes(role) || !Array.isArray(chain)) throw new Error('잘못된 요청')
    return engine.setChain(String(id), role, chain.map(String))
  })
  ipcMain.handle('tasks:delete', (_e, id: string) => {
    // 오케스트레이션 부모면 실행 중인 하위 작업도 멈춘다 (하위 작업 기록은 남김)
    for (const s of store.getTask(id)?.orch?.subtasks ?? []) if (s.taskId && engine.isRunning(s.taskId)) engine.stop(s.taskId)
    engine.clearQueue(id)
    engine.stop(id)
    store.deleteTask(id)
  })
  ipcMain.handle('tasks:setLedger', (_e, id: string, ledger: string) => {
    const t = store.updateTask(id, { ledger })
    broadcast('engine:event', { type: 'task', task: t })
  })
  /** 흐름 바꾸기: 다음 메시지부터 Relay ↔ Cross-check ↔ Tester (같은 작업·대화·Ledger를 이어서) */
  ipcMain.handle('tasks:setFlow', (_e, id: string, flow: 'relay' | 'crosscheck' | 'tester', opts: { reviewerChain?: string[]; verifyCommand?: string; maxRounds?: number } = {}) => setTaskFlow(host, String(id), flow, opts ?? {}))
  ipcMain.handle('tasks:setMemo', (_e, id: string, text: string) => {
    const cur = store.getTask(String(id))
    if (!cur) throw new Error('작업이 없습니다.')
    const body = String(text ?? '').slice(0, 10_000)
    const t = store.updateTask(cur.id, { memo: body.trim() ? { text: body, updatedAt: Date.now(), deliveredAt: cur.memo?.text === body ? cur.memo.deliveredAt : undefined } : undefined })
    broadcast('engine:event', { type: 'task', task: t })
  })
  ipcMain.handle('tasks:rename', (_e, id: string, title: string) => {
    const t = store.updateTask(id, { title })
    broadcast('engine:event', { type: 'task', task: t })
  })
  ipcMain.handle('approval:respond', (_e, id: string, answer: boolean | 'allow' | 'always' | 'deny') => host.respondApproval(String(id), answer))

  ipcMain.handle('usage:summary', (_e, filter: { since?: number; taskId?: string } = {}) => {
    const prices = s.prices.get()
    return store.usageSummary(filter).map((u) => ({ ...u, cost: estimateCost(prices, u.model, u.input, u.output) }))
  })
  ipcMain.handle('usage:daily', (_e, since: number) => {
    const prices = s.prices.get()
    const days = new Map<string, { day: string; tokens: number; cost: number }>()
    for (const u of store.listUsage({ since })) {
      const day = new Date(u.createdAt).toISOString().slice(0, 10)
      const d = days.get(day) ?? { day, tokens: 0, cost: 0 }
      d.tokens += u.input + u.output
      d.cost += estimateCost(prices, u.model, u.input, u.output)
      days.set(day, d)
    }
    return [...days.values()].sort((a, b) => a.day.localeCompare(b.day))
  })
}

// ---------- 세션·워크트리 탐색기 ----------
export function registerExplorerIpc(s: Services, ex: ExplorerHost): void {
  // 계정 로그인: 이 계정의 설정 폴더를 지정해 터미널에서 CLI 로그인 실행 (토큰은 CLI가 직접 저장)
  ipcMain.handle('providers:login', async (_e, id: string) => {
    const cmd = s.loginCommand(String(id))
    await ex.openTerminal(homedir(), cmd)
    return '터미널에서 로그인을 마친 뒤 "다시 감지"를 누르세요.'
  })
  ipcMain.handle('explorer:status', () => ex.status())
  ipcMain.handle('explorer:list', (_e, q: ExplorerQuery) => ex.list(q ?? {}))
  ipcMain.handle('explorer:refresh', () => ex.refresh().then(() => ex.status()))
  ipcMain.handle('explorer:messages', (_e, id: string) => ex.messages(id))
  ipcMain.handle('explorer:search', (_e, input: { text: string; sources?: ExplorerSource[]; project?: string; limit?: number }) => ex.search(input ?? { text: '' }))
  ipcMain.handle('explorer:gitStatus', (_e, id: string) => ex.gitStatus(id))
  ipcMain.handle('explorer:openOriginal', (_e, id: string) => ex.openOriginal(id))
  ipcMain.handle('explorer:openFolder', (_e, id: string, how: 'finder' | 'editor' | 'terminal') => ex.openFolder(id, how))
  ipcMain.handle('tasks:openFolder', (_e, id: string, how: 'finder' | 'editor' | 'terminal') => ex.openTaskFolder(String(id), how))
  ipcMain.handle('explorer:takeover', (_e, input: TakeoverInput) => ex.takeover(input))
  ipcMain.handle('explorer:clearCache', () => ex.clearCache().then(() => ex.status()))
  s.settingsListeners.push(() => ex.startWatch())
}

// ---------- 실제 검증용 디버그 IPC (RELAY_REAL=1 또는 스모크 모드에서만 등록) ----------
export function registerDebugIpc(s: Services): void {
  if (process.env['RELAY_REAL'] !== '1' && !process.env['RELAY_SMOKE']) return
  ipcMain.handle('debug:env', () => ({
    real: process.env['RELAY_REAL'] === '1',
    steps: (process.env['RELAY_REAL_STEPS'] ?? 'a,b,c,d,d2,e,g').split(','),
    chats: process.env['RELAY_REAL_CHATS']?.split(',')
  }))
  ipcMain.handle('debug:setFaults', (_e, rules: FaultRule[]) => {
    s.faults = rules.map((r) => ({ ...r }))
    s.invalidate()
  })
  ipcMain.handle('debug:faults', () => s.faults)
  // Tester loop용 임시 프로젝트: 덧셈 버그가 있는 sum.js + 실패하는 test.js (npm 없이 node만)
  ipcMain.handle('debug:makeTesterDir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-tester-'))
    writeFileSync(join(dir, 'sum.js'), 'module.exports = function sum(a, b) {\n  return a - b // 버그\n}\n')
    writeFileSync(join(dir, 'test.js'), "const sum = require('./sum')\nconst assert = require('assert')\nassert.strictEqual(sum(2, 3), 5)\nassert.strictEqual(sum(-1, 1), 0)\nconsole.log('ok')\n")
    return dir
  })
  ipcMain.handle('debug:makeTempDir', () => mkdtempSync(join(tmpdir(), 'relay-takeover-')))
  ipcMain.handle('debug:readFile', (_e, p: string) => {
    // 임시 폴더 안의 파일만
    if (!p.startsWith(tmpdir()) && !p.startsWith('/private' + tmpdir()) && !p.startsWith('/var/folders/')) throw new Error('임시 폴더만 읽을 수 있습니다')
    return readFileSync(p, 'utf8')
  })
}

// ---------- Relay 안 터미널 ----------
/** CLI 에이전트를 대화형으로 띄울 명령·환경 (계정별 설정 폴더 포함). 실행 파일 경로는 감지된 것만 */
function agentLaunch(s: Services, providerId: string): { command: string; env: Record<string, string>; label: string } {
  const cfg = s.config(providerId)
  if (!cfg || !cfg.type.startsWith('cli-')) throw new Error('CLI 에이전트가 아닙니다.')
  const path = s.cliStatus[cfg.id]?.path
  if (!path) throw new Error(`${cfg.label}가 설치되어 있지 않습니다.`)
  return { command: shellQuote(path), env: accountEnv(cfg.type as CliType, cfg.configDir) as Record<string, string>, label: cfg.label.replace(/\s*\(.*\)$/, '').replace(/\s+CLI$/, '') }
}

export function registerTermIpc(t: PtyHost, s: Services, host: EngineHost): void {
  /** 에이전트 바로 띄우기: 폴더(또는 작업의 워크트리)에서 claude·codex 등을 대화형으로 */
  ipcMain.handle('term:launchAgent', (_e, o: { providerId: string; cwd?: string; taskId?: string }) => {
    const a = agentLaunch(s, String(o?.providerId))
    const ref = o?.taskId ? splitTaskRef(String(o.taskId)) : undefined
    const task = ref ? host.store.getTask(ref.id) : undefined
    const cwd = task && ref ? taskFolderAt(task, ref.fi).workdir : o?.cwd
    return t.open({ cwd, command: a.command, env: a.env, title: `${a.label}${task ? ` · ${task.title}` : ''}`.slice(0, 60) })
  })
  /** 새 워크트리 + 에이전트: 저장소에서 작업 전용 워크트리를 만들고(작업 목록에도 추가) 그 안에서 에이전트 실행 */
  ipcMain.handle('term:worktreeAgent', async (_e, o: { repoDir: string; title: string; providerId: string }) => {
    const a = agentLaunch(s, String(o?.providerId))
    const title = String(o?.title ?? '').trim() || `${a.label} 작업`
    const { info, workdir } = await createTaskWorktree({ workdir: String(o?.repoDir ?? ''), root: join(s.dataDir, 'worktrees'), id: crypto.randomUUID(), title, baseRef: await s.projects?.baseRefFor(String(o?.repoDir ?? '')) })
    const task = host.engine.createTask({ title, goal: title, workdir, worktree: info, config: { flow: 'relay', roles: { worker: { chain: [`${o.providerId}:default`] } } } })
    t.open({ cwd: workdir, command: a.command, env: a.env, title: `${a.label} · ${title}`.slice(0, 60) })
    return task
  })
  ipcMain.handle('term:list', () => t.list())
  ipcMain.handle('term:create', (_e, o: { cwd?: string; command?: string; title?: string; cols?: number; rows?: number }) => t.create({ cwd: o?.cwd, title: o?.title, cols: o?.cols, rows: o?.rows }))
  ipcMain.handle('term:buffer', (_e, id: string) => t.buffer(String(id)))
  ipcMain.handle('term:write', (_e, id: string, data: string) => t.write(String(id), String(data)))
  ipcMain.handle('term:resize', (_e, id: string, cols: number, rows: number) => t.resize(String(id), Number(cols), Number(rows)))
  ipcMain.handle('term:rename', (_e, id: string, title: string) => t.rename(String(id), String(title)))
  ipcMain.handle('term:close', (_e, id: string) => t.close(String(id)))
}

// ---------- 오케스트레이션 ----------
export interface OrchCreateInput {
  title?: string
  goal: string
  workdir: string
  plannerChain: string[]
  workerChain: string[]
  maxParallel?: number
  verifyCommand?: string
  /** 하위 작업 기본 흐름 */
  subtaskFlow?: 'relay' | 'crosscheck' | 'tester'
  /** 리뷰 모델 (cross-check 하위 작업·최종 교차 검증) */
  reviewerChain?: string[]
  finalReview?: boolean
  /** 통합 브랜치를 시작할 기준 (기본: 프로젝트 기준 또는 원본의 현재 HEAD) */
  baseRef?: string
}
export function registerOrchIpc(s: Services, host: EngineHost): { orchestrator: Orchestrator; create: (input: OrchCreateInput) => Promise<Task> } {
  const { engine, store } = host
  const root = join(s.dataDir, 'worktrees')
  const o = new Orchestrator(nodeOrchDeps(engine, store, root))
  // 앱을 다시 켰을 때 중단된 오케스트레이션 정리
  o.recover(store.listTasks().filter((t) => t.orch).map((t) => t.id))

  const create = async (input: OrchCreateInput): Promise<Task> => {
    const goal = String(input?.goal ?? '').trim()
    if (!goal) throw new Error('목표를 입력하세요.')
    const planner = (input.plannerChain ?? []).filter(Boolean)
    const workers = (input.workerChain ?? []).filter(Boolean)
    if (!planner.length) throw new Error('계획 모델을 고르세요.')
    if (!workers.length) throw new Error('하위 작업 모델을 고르세요.')
    if ((input.subtaskFlow === 'crosscheck' || input.finalReview) && !(input.reviewerChain ?? []).filter(Boolean).length) throw new Error('Cross-check·최종 검증에는 리뷰 모델이 필요합니다.')
    if (input.subtaskFlow === 'tester' && !input.verifyCommand?.trim()) throw new Error('Tester 하위 작업에는 검증 명령이 필요합니다.')
    if (!input.workdir || !(await repoInfo(input.workdir))) throw new Error('오케스트레이션에는 git 저장소 작업 폴더가 필요합니다.')
    const title = String(input.title ?? '').trim() || goal.split('\n')[0].slice(0, 60)
    // 통합 브랜치: 하위 작업들이 여기로 합쳐지고, 마지막에 사람이 원본에 합친다
    const { info, workdir } = await createTaskWorktree({ workdir: input.workdir, root, id: crypto.randomUUID(), title: `orch ${title}`, baseRef: input.baseRef?.trim() || (await s.projects?.baseRefFor(input.workdir)) })
    const t = engine.createTask({
      title,
      goal,
      workdir,
      worktree: info,
      config: { flow: 'relay', roles: { worker: { chain: planner } } },
      orch: {
        phase: 'planning',
        workerChain: workers,
        maxParallel: Math.max(1, Math.min(6, Math.floor(input.maxParallel ?? 3))),
        verifyCommand: input.verifyCommand?.trim() || undefined,
        subtaskFlow: ['relay', 'crosscheck', 'tester'].includes(input.subtaskFlow ?? '') ? input.subtaskFlow : undefined,
        reviewerChain: (input.reviewerChain ?? []).filter(Boolean),
        finalReview: !!input.finalReview && !!(input.reviewerChain ?? []).filter(Boolean).length,
        subtasks: []
      }
    })
    void o.plan(t.id).catch((err) => console.error('[orch]', err))
    return t
  }
  ipcMain.handle('orch:create', (_e, input: OrchCreateInput) => create(input))
  // 진행 중인 작업을 오케스트레이션으로 옮기기: 그 작업의 현재 상태(커밋 안 된 변경 포함)에서 통합 브랜치를 시작
  ipcMain.handle('orch:fromTask', async (_e, id: string, opts?: { maxParallel?: number }) => {
    const src = store.getTask(String(id))
    if (!src) throw new Error('작업을 찾을 수 없습니다.')
    if (src.orch || src.parentId) throw new Error('이미 오케스트레이션에 속한 작업입니다.')
    if (!src.workdir) throw new Error('작업 폴더가 없는 작업은 오케스트레이션으로 옮길 수 없습니다.')
    if (src.folders?.length) throw new Error('여러 폴더·하네스 작업은 아직 오케스트레이션으로 옮길 수 없습니다.')
    if (engine.isRunning(src.id)) engine.stop(src.id)
    const plan = orchFromTask(src, store.listItems(src.id))
    let workdir = src.workdir
    let baseRef: string | undefined
    const wt = src.worktree && !src.worktree.removedAt ? src.worktree : undefined
    if (wt) {
      // 작업 워크트리의 변경을 그 브랜치에 커밋해 두고, 그 브랜치에서 통합 브랜치를 시작한다
      const st = await sourceStatus(wt)
      if (st.uncommitted) {
        await commitAll(wt.path, `Relay: "${src.title}" 진행분 (오케스트레이션으로 옮기기 전)`)
        engine.note(src.id, '커밋 안 된 변경을 작업 브랜치에 커밋했습니다 (오케스트레이션으로 옮기기).')
      }
      const rel = relative(wt.path, src.workdir)
      workdir = rel && !rel.startsWith('..') ? join(wt.repo, rel) : wt.repo
      baseRef = wt.branch
    } else {
      const info = await repoInfo(src.workdir)
      if (!info) throw new Error('오케스트레이션에는 git 저장소 작업 폴더가 필요합니다.')
      if (info.dirty) throw new Error(`작업 폴더에 커밋 안 된 변경이 ${info.dirty}개 있습니다. 오케스트레이션은 새 워크트리에서 돌기 때문에 이 변경을 보지 못합니다. 먼저 커밋하세요.`)
    }
    const t = await create({ ...plan, workdir, baseRef, maxParallel: opts?.maxParallel, finalReview: plan.reviewerChain.length > 0 })
    engine.note(src.id, `오케스트레이션으로 옮겼습니다 → "${t.title}"`, { orchTaskId: t.id })
    return t
  })
  ipcMain.handle('orch:replan', (_e, id: string) => {
    void o.plan(String(id)).catch((err) => console.error('[orch]', err))
  })
  ipcMain.handle('orch:approve', (_e, id: string, subtasks: { key: string; title: string; instructions: string; dependsOn: string[]; flow?: 'relay' | 'crosscheck' | 'tester' }[]) => o.approve(String(id), Array.isArray(subtasks) ? subtasks : []))
  ipcMain.handle('orch:resolve', (_e, id: string, key: string, action: 'retry' | 'skip' | 'resolved') => {
    if (!['retry', 'skip', 'resolved'].includes(action)) throw new Error('잘못된 동작')
    return o.resolve(String(id), String(key), action)
  })
  ipcMain.handle('orch:stop', (_e, id: string) => o.stop(String(id)))
  ipcMain.handle('orch:resolveReview', (_e, id: string, action: 'fix' | 'rerun' | 'accept') => {
    if (!['fix', 'rerun', 'accept'].includes(action)) throw new Error('잘못된 동작')
    return o.resolveReview(String(id), action)
  })
  ipcMain.handle('orch:post', (_e, id: string, text: string) => o.post(String(id), String(text ?? '')))
  ipcMain.handle('orch:answer', (_e, id: string, key: string, text: string) => o.answer(String(id), String(key), String(text ?? '')))
  ipcMain.handle('orch:resume', (_e, id: string) => {
    const t = store.getTask(String(id))
    if (!t?.orch || t.orch.phase !== 'stopped') return
    engine.patchTask(t.id, { orch: { ...t.orch, phase: 'running' } })
    return o.schedule(t.id)
  })
  return { orchestrator: o, create }
}

// ---------- 프로젝트 · 워크트리 정리 ----------
export function registerProjectIpc(p: Projects): void {
  ipcMain.handle('projects:list', () => p.details())
  ipcMain.handle('projects:add', async (_e, dir: string) => {
    const r = await p.touch(String(dir ?? ''))
    if (!r) throw new Error('git 저장소(메인 작업 트리)가 아닙니다.')
    return p.details()
  })
  ipcMain.handle('projects:update', (_e, path: string, patch: { name?: string; baseRef?: string; hidden?: boolean }) => p.update(String(path), patch ?? {}))
  ipcMain.handle('projects:remove', (_e, path: string) => p.remove(String(path)))
  ipcMain.handle('projects:refs', (_e, path: string) => listRefs(String(path)))
  ipcMain.handle('cleanup:rule', () => p.rule())
  ipcMain.handle('cleanup:setRule', (_e, patch: { olderThanDays?: number; auto?: boolean }) => p.setRule(patch ?? {}))
  ipcMain.handle('cleanup:preview', () => p.preview())
  ipcMain.handle('cleanup:run', () => p.run())
}

// ---------- 예약 실행 ----------
export function registerAutomationIpc(a: Automations): void {
  ipcMain.handle('automations:get', () => a.snapshot())
  ipcMain.handle('automations:save', (_e, input: Parameters<Automations['save']>[0]) => a.save(input))
  ipcMain.handle('automations:remove', (_e, id: string) => a.remove(String(id)))
  ipcMain.handle('automations:setEnabled', (_e, id: string, enabled: boolean) => a.setEnabled(String(id), !!enabled))
  ipcMain.handle('automations:runNow', (_e, id: string) => a.runNow(String(id), 'manual'))
  ipcMain.handle('automations:cancel', (_e, runId: string) => a.cancel(String(runId)))
}

// ---------- 포트 감지 ----------
const run = (cmd: string, args: string[]) => new Promise<string>((r) => execFile(cmd, args, { timeout: 8_000, maxBuffer: 8 * 1024 * 1024 }, (_e, out) => r(String(out ?? ''))))
export function registerPortsIpc(t: PtyHost, host: EngineHost): void {
  ipcMain.handle('ports:list', async () => {
    const listens = parseLsofListen(await run('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn']))
    if (!listens.length) return []
    const pids = [...new Set(listens.map((l) => l.pid))]
    const [ps, cwdOut] = await Promise.all([run('/bin/ps', ['-axo', 'pid=,ppid=']), run('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')])])
    const tasks = host.store
      .listTasks()
      .map((x) => ({ id: x.id, dir: x.worktree && !x.worktree.removedAt ? x.worktree.path : x.workdir }))
      .filter((x): x is { id: string; dir: string } => !!x.dir)
    return attributePorts(listens, { parent: parsePs(ps), cwd: parseLsofCwd(cwdOut), terms: t.pids(), tasks })
  })
}

// ---------- relay CLI 설치 ----------
/** CLI 스크립트 위치: 패키지 앱은 Resources/relay-cli.cjs, 개발 중에는 저장소의 resources/ */
export function cliScriptPath(): string {
  const packaged = join(process.resourcesPath ?? '', 'relay-cli.cjs')
  return existsSync(packaged) ? packaged : join(app.getAppPath(), 'resources', 'relay-cli.cjs')
}
const CLI_LINK = join(homedir(), '.local', 'bin', 'relay')
export function registerCliIpc(cli: CliServer): void {
  ipcMain.handle('cli:status', () => {
    const installed = existsSync(CLI_LINK)
    const onPath = (process.env.PATH ?? '').split(':').includes(join(homedir(), '.local', 'bin'))
    return { installed, path: CLI_LINK, onPath, config: cli.configPath, ours: installed && readFileSync(CLI_LINK, 'utf8').includes('AI Relay Desk CLI') }
  })
  ipcMain.handle('cli:install', () => {
    if (existsSync(CLI_LINK) && !readFileSync(CLI_LINK, 'utf8').includes('AI Relay Desk CLI')) throw new Error(`${CLI_LINK}에 다른 프로그램이 있어 덮어쓰지 않았습니다.`)
    mkdirSync(join(homedir(), '.local', 'bin'), { recursive: true })
    const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`
    // 앱에 들어 있는 Electron을 Node로 실행 (따로 Node 설치 불필요)
    writeFileSync(CLI_LINK, `#!/bin/sh\n# AI Relay Desk CLI (앱이 만든 파일)\nELECTRON_RUN_AS_NODE=1 exec ${q(process.execPath)} ${q(cliScriptPath())} "$@"\n`, { mode: 0o755 })
    return CLI_LINK
  })
}

// ---------- 훅 ----------
export function registerHookIpc(h: HookRunner, host: EngineHost): void {
  ipcMain.handle('hooks:get', () => ({ hooks: h.hooks(), log: h.log }))
  ipcMain.handle('hooks:save', (_e, list: Hook[]) => h.save(Array.isArray(list) ? list : []))
  /** 테스트 실행: 가장 최근 작업(없으면 빈 값)을 넣어 한 번 실행 */
  ipcMain.handle('hooks:test', (_e, hook: Hook) => h.run({ ...hook, id: hook.id || 'test' }, hook.event, host.store.listTasks()[0]))
}

/** 렌더러가 보낸 첨부 목록: 앱 첨부 폴더 안의 파일만 받는다 */
function cleanAttachments(s: Services, list: unknown): Attachment[] | undefined {
  if (!Array.isArray(list) || !list.length) return undefined
  const root = s.attachments.root + '/'
  const out = list
    .filter((a): a is Attachment => !!a && typeof a === 'object' && typeof (a as Attachment).path === 'string' && (a as Attachment).path.startsWith(root) && existsSync((a as Attachment).path))
    .slice(0, 20)
    .map((a) => ({ name: String(a.name).slice(0, 200), path: a.path, mime: String(a.mime).slice(0, 100), size: Number(a.size) || 0, ...(typeof a.text === 'string' ? { text: a.text.slice(0, 100_000) } : {}) }))
  return out.length ? out : undefined
}
