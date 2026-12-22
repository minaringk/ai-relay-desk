import { app, BrowserWindow, screen, shell } from 'electron'
import { PtyHost } from './ptyHost'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EngineHost } from './engineHost'
import { ExplorerHost } from './explorerHost'
import { Projects } from './projects'
import { Automations } from './automations'
import { CliServer } from './cliServer'
import { HookRunner } from './hooks'
import { registerAutomationIpc, registerCliIpc, registerHookIpc, registerPortsIpc, registerDebugIpc, registerExplorerIpc, registerOrchIpc, registerProjectIpc, registerTermIpc, registerIpc, registerTaskIpc } from './ipc'
import { Services } from './services'
import { scrubForeignHostEnv } from '../core/node/env'

// Orca 등 다른 앱의 터미널에서 켜졌어도 작업자·터미널·훅이 그 앱의 CLI·스킬을 쓰지 않도록
scrubForeignHostEnv()

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'AI Relay Desk',
    titleBarStyle: 'hiddenInset',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  win.once('ready-to-show', () => {
    if (process.env['RELAY_SMOKE']) return
    placeOnCursorDisplay(win)
    win.show()
    app.focus({ steal: true })
    if (process.env['RELAY_DEVTOOLS']) win.webContents.openDevTools({ mode: 'detach' })
  })
  win.webContents.on('did-fail-load', (_e, code, desc, url) => console.error('[renderer] 로드 실패', code, desc, url))
  win.webContents.on('render-process-gone', (_e, d) => console.error('[renderer] 프로세스 종료', d.reason, d.exitCode))
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') console.error(`[renderer:${e.level}]`, e.message)
  })
  if (process.env['RELAY_SMOKE']) runSmoke(win)
  // 앱 밖 페이지로의 이동 금지
  win.webContents.on('will-navigate', (e, url) => {
    if (!process.env['ELECTRON_RENDERER_URL'] || !url.startsWith(process.env['ELECTRON_RENDERER_URL'])) e.preventDefault()
  })
  // 외부 링크는 기본 브라우저로, 앱 내 새 창은 금지
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/** 모니터가 여러 대일 때 엉뚱한(보조·세로) 모니터나 화면 밖에 뜨지 않도록, 커서가 있는 모니터의 작업 영역 가운데에 맞춘다 */
function placeOnCursorDisplay(win: BrowserWindow): void {
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const width = Math.min(1280, workArea.width)
  const height = Math.min(820, workArea.height)
  win.setBounds({
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height
  })
}

/** RELAY_SMOKE=1: 창을 띄우지 않고 렌더러 로드·preload IPC를 확인한 뒤 결과를 출력하고 종료 */
function runSmoke(win: BrowserWindow): void {
  win.webContents.once('did-finish-load', async () => {
    await new Promise((r) => setTimeout(r, 1500))
    try {
      // RELAY_SMOKE_JS: 렌더러에서 실행할 스크립트 파일(Promise를 반환하는 식). 없으면 기본 점검.
      const script = process.env['RELAY_SMOKE_JS']
        ? readFileSync(process.env['RELAY_SMOKE_JS'], 'utf8')
        : `(async () => ({ text: document.body.innerText.slice(0, 400), hasApi: typeof window.api === 'object', hasRequire: typeof require !== 'undefined', ping: await window.api.ping() }))()`
      const result = await win.webContents.executeJavaScript(script)
      console.log('SMOKE_RESULT ' + JSON.stringify(result))
      if (process.env['RELAY_SMOKE_SHOT']) {
        const img = await win.webContents.capturePage()
        writeFileSync(process.env['RELAY_SMOKE_SHOT'], img.toPNG())
      }
    } catch (e) {
      console.log('SMOKE_ERROR ' + String(e))
    }
    app.exit(0)
  })
}

// 스모크 테스트는 실제 사용자 데이터와 분리된 폴더 사용
if (process.env['RELAY_SMOKE_DIR']) app.setPath('userData', process.env['RELAY_SMOKE_DIR'])

app.whenReady().then(async () => {
  const services = new Services()
  await services.detectClis().catch((e) => console.error('[cli detect]', e))
  // 첫 실행: API 키가 없으면 로그인된 CLI를 기본 체인으로 제안
  if (!process.env['RELAY_SMOKE'] || process.env['RELAY_SMOKE_ONBOARDING']) services.applyFirstRunCliSuggestion()
  registerDebugIpc(services)
  registerIpc(services)
  const engineHost = new EngineHost(services)
  app.on('will-quit', () => services.permissions.close())
  registerTaskIpc(services, engineHost)
  const orchReg = registerOrchIpc(services, engineHost)
  const projects = new Projects(services, engineHost)
  services.projects = projects
  registerProjectIpc(projects)
  if (!process.env['RELAY_SMOKE']) projects.startAuto()
  const automations = new Automations(services, engineHost)
  registerAutomationIpc(automations)
  if (!process.env['RELAY_SMOKE']) automations.start()
  app.on('will-quit', () => automations.stop())
  const explorer = new ExplorerHost(services, engineHost)
  const terms = new PtyHost()
  explorer.pty = terms
  registerTermIpc(terms, services, engineHost)
  registerPortsIpc(terms, engineHost)
  app.on('will-quit', () => terms.dispose())
  registerExplorerIpc(services, explorer)
  // relay CLI: 이 맥 안에서만 열리는 소켓 + 토큰
  const cli = new CliServer(services, engineHost, { pty: terms, orch: orchReg.orchestrator, projects, automations, version: app.getVersion() })
  cli.orchCreate = orchReg.create
  terms.extraEnv = { RELAY_CLI_CONFIG: cli.configPath }
  void cli.start().catch((e) => console.error('[relay cli]', e))
  app.on('will-quit', () => cli.stop())
  registerCliIpc(cli)
  const hooks = new HookRunner(services, engineHost)
  hooks.cliConfig = cli.configPath
  registerHookIpc(hooks, engineHost)
  // 탐색기 인덱스는 시작 직후 백그라운드에서 증분 갱신 → 이후 폴더 감시
  if (!process.env['RELAY_SMOKE_NO_EXPLORER'])
    setTimeout(() => void explorer.refresh().finally(() => explorer.startWatch()), process.env['RELAY_SMOKE'] ? 0 : 1500)
  // 잔여량: 시작 직후 한 번, 이후 3분마다 (쿼터를 쓰지 않는 조회만)
  if (!process.env['RELAY_SMOKE']) {
    // 모델 목록 갱신 (codex debug models 등). CLI 감지는 위에서 끝남
    setTimeout(() => void services.refreshCliModels().catch(() => undefined), 2000)
    void services.refreshLimits()
    setInterval(() => void services.refreshLimits(), 3 * 60_000).unref()
  }
  createWindow()
  app.on('activate', () => {
    // Dock 아이콘 클릭: 창이 없으면 새로 만들고, 있으면 커서 모니터로 옮겨 앞으로
    const [win] = BrowserWindow.getAllWindows()
    if (!win) return createWindow()
    placeOnCursorDisplay(win)
    win.show()
    win.focus()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
