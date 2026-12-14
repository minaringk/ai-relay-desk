import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'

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
      const result = await win.webContents.executeJavaScript(
        `(async () => ({ text: document.body.innerText.slice(0, 400), hasApi: typeof window.api === 'object', hasRequire: typeof require !== 'undefined', ping: await window.api.ping() }))()`
      )
      console.log('SMOKE_RESULT ' + JSON.stringify(result))
    } catch (e) {
      console.log('SMOKE_ERROR ' + String(e))
    }
    app.exit(0)
  })
}

app.whenReady().then(() => {
  ipcMain.handle('app:ping', () => 'pong')
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
