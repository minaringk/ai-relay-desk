import { app, BrowserWindow, shell } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EngineHost } from './engineHost'
import { ExplorerHost } from './explorerHost'
import { registerDebugIpc, registerExplorerIpc, registerIpc, registerTaskIpc } from './ipc'
import { Services } from './services'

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
    if (!process.env['RELAY_SMOKE']) win.show()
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
  registerTaskIpc(services, engineHost)
  const explorer = new ExplorerHost(services, engineHost)
  registerExplorerIpc(services, explorer)
  // 탐색기 인덱스는 시작 직후 백그라운드에서 증분 갱신 → 이후 폴더 감시
  if (!process.env['RELAY_SMOKE_NO_EXPLORER'])
    setTimeout(() => void explorer.refresh().finally(() => explorer.startWatch()), process.env['RELAY_SMOKE'] ? 0 : 1500)
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
