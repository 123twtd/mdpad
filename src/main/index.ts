import { app, BrowserWindow, Menu, session } from 'electron'
import path from 'node:path'
import { registerIpc } from './ipc'
import { initHistoryStore } from './historyStore'
import { initCategoryStore } from './categoryStore'
import { initSettingsStore, getSettings, setSettings } from './settingsStore'
import fs from 'node:fs'

/**
 * MdPad 应用入口
 * 数据目录: %APPDATA%/MdPad
 */

const userDataDir = path.join(app.getPath('appData'), 'MdPad')
app.setPath('userData', userDataDir)

// 确保数据目录存在
if (!fs.existsSync(userDataDir)) {
  fs.mkdirSync(userDataDir, { recursive: true })
}

// 初始化各存储模块
initSettingsStore(userDataDir)
initHistoryStore(userDataDir)
initCategoryStore(userDataDir)

let mainWindow: BrowserWindow | null = null

// 单实例锁
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
      // 从命令行参数中提取文件路径
      const filePath = commandLine.find((arg) => {
        const ext = path.extname(arg).toLowerCase()
        return ['.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.xml', '.html', '.css', '.js', '.ts', '.py', '.log'].includes(ext)
      })
      if (filePath) {
        mainWindow.webContents.send('app:openFile', path.resolve(filePath))
      }
    }
  })

  // macOS 下通过 dock 打开文件
  app.on('open-file', (event, filePath) => {
    event.preventDefault()
    if (mainWindow) {
      mainWindow.webContents.send('app:openFile', filePath)
    }
  })

  app.whenReady().then(() => {
    setupMenu()
    setupContentSecurityPolicy()
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      }
    })
  })
}

/**
 * 无边框窗口没有可见菜单，但仍需提供剪贴板类标准 role，
 * 保证搜索框 / 设置面板等原生输入控件的 Ctrl+C/V/X/A 始终可用。
 * 故意不包含 undo/redo：CodeMirror 的 .cm-content 是 contenteditable，
 * 再叠加菜单级 undo role 会与编辑器自己的历史栈重复触发。
 */
function setupMenu(): void {
  const menu = Menu.buildFromTemplate([
    {
      label: '编辑',
      submenu: [
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    }
  ])
  Menu.setApplicationMenu(menu)
}

/** 仅打包后注入 CSP：开发环境需要 vite HMR 的 ws / 内联脚本，不做限制 */
function setupContentSecurityPolicy(): void {
  if (!app.isPackaged) return
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'"
  ].join('; ')
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp]
      }
    })
  })
}

function createWindow(): void {
  const settings = getSettings()
  const { windowBounds, maximized } = settings

  mainWindow = new BrowserWindow({
    width: windowBounds.width,
    height: windowBounds.height,
    x: windowBounds.x,
    y: windowBounds.y,
    minWidth: 800,
    minHeight: 600,
    title: 'MdPad',
    // Windows 下 frame:false 即为无边框窗口；再叠加 titleBarStyle:'hidden' 会让
    // 原生命中测试（WM_NCHITTEST）与 CSS 拖拽区域互相干扰，导致标题栏按钮点击失效。
    // 因此仅 macOS 使用 hidden（保留原生红绿灯位置）。
    frame: false,
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden' as const } : {}),
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    icon: path.join(__dirname, '../../resources/icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  if (maximized) {
    mainWindow.maximize()
  }

  // 保存窗口状态
  const saveWindowState = (): void => {
    if (!mainWindow) return
    const isMax = mainWindow.isMaximized()
    if (!isMax) {
      const bounds = mainWindow.getBounds()
      setSettings({
        windowBounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
        maximized: false
      })
    } else {
      setSettings({ maximized: true })
    }
  }

  mainWindow.on('resize', saveWindowState)
  mainWindow.on('move', saveWindowState)
  mainWindow.on('maximize', saveWindowState)
  mainWindow.on('unmaximize', saveWindowState)

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
    // 检查启动时是否有文件参数
    const filePath = process.argv.find((arg) => {
      const ext = path.extname(arg).toLowerCase()
      return ['.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.xml', '.html', '.css', '.js', '.ts', '.py', '.log'].includes(ext)
    })
    if (filePath) {
      mainWindow?.webContents.send('app:openFile', path.resolve(filePath))
    }
  })

  registerIpc(mainWindow)

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
