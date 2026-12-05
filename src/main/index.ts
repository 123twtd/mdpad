import { app, BrowserWindow, Menu, nativeTheme, session } from 'electron'
import path from 'node:path'
import { registerIpc } from './ipc'
import { initHistoryStore } from './historyStore'
import { initCategoryStore } from './categoryStore'
import { initSettingsStore, getSettings, setSettings } from './settingsStore'
import { initAgentBridge } from './agentBridge'
import { initAgentStore } from './agentProjects'
import { resolveIconPath } from './appIcon'
import { cleanupWpsPreviewHosts } from './officePdf'
import { OFFICE_EXTENSIONS } from '../shared/officeExtensions'
import fs from 'node:fs'

/**
 * MdPad 应用入口
 * 数据目录: %APPDATA%/MdPad
 * 自动化测试 / 便携使用可用 MDPAD_USER_DATA 覆盖数据目录（不影响单实例锁的隔离）。
 */
const userDataDir = process.env.MDPAD_USER_DATA
  ? path.resolve(process.env.MDPAD_USER_DATA)
  : path.join(app.getPath('appData'), 'MdPad')
app.setPath('userData', userDataDir)

// 确保数据目录存在
if (!fs.existsSync(userDataDir)) {
  fs.mkdirSync(userDataDir, { recursive: true })
}

// 初始化各存储模块
let mainWindow: BrowserWindow | null = null

initSettingsStore(userDataDir)
initHistoryStore(userDataDir)
initCategoryStore(userDataDir, () => {
  mainWindow?.webContents.send('category:changed')
})
initAgentBridge(userDataDir)
// 项目、对话与默认工作区落在应用数据目录，跟内核数据目录/工作区设置解耦
initAgentStore(path.join(userDataDir, 'agent-workspace'))

/** 可直接从命令行 / 右键关联打开的文件扩展名（与打开对话框的过滤器保持一致） */
const OPENABLE_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.xml', '.svg',
  '.html', '.htm', '.css', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx',
  '.py', '.log', '.ini', '.cfg', '.conf', '.csv', '.sh', '.bat', '.ps1',
  '.sql', '.toml', '.properties',
  ...OFFICE_EXTENSIONS.map((ext) => `.${ext}`)
])

/** 从命令行参数中提取待打开的文件绝对路径（没有则返回 null） */
function extractFilePath(args: string[]): string | null {
  // 主进程入口脚本本身也是 .js，不能被当成“用户要打开的文件”。
  // 用 __dirname 定位入口，比 process.argv[1] 可靠：Chromium 调试参数可能占据 argv[1]。
  const appEntry = path.resolve(__dirname, 'index.js')
  const hit = args.find((arg) => {
    if (!arg || arg.startsWith('-') || !OPENABLE_EXTENSIONS.has(path.extname(arg).toLowerCase())) {
      return false
    }
    const resolved = path.resolve(arg)
    if (resolved === appEntry) return false
    try {
      return fs.statSync(resolved).isFile()
    } catch {
      return false
    }
  })
  return hit ? path.resolve(hit) : null
}

// 单实例锁
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
      const filePath = extractFilePath(commandLine)
      if (filePath) {
        mainWindow.webContents.send('app:openFile', filePath)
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
    // 清掉上一次预览/导出可能残留的隐藏 WPS/Office 自动化宿主
    cleanupWpsPreviewHosts()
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
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    // file: 允许预览当前文档旁边的相对路径图片；https: 允许常见远程图片
    "img-src 'self' data: file: https:",
    "font-src 'self' data:",
    "connect-src 'self' blob:"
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
  const darkBackgrounds = {
    mist: '#0e1416',
    graphite: '#0c0c0d',
    midnight: '#0a1020',
    warm: '#12100e',
    void: '#08090a',
    starship: '#050a18',
    gothic: '#0a0908',
    synth: '#0b0813',
    cyber: '#04110f',
    terminal: '#061006',
    'minimal-void': '#f7f7f8',
    'cream-soft': '#ece7e0',
    editorial: '#fdfdfb',
    newsprint: '#f2eee2',
    blueprint: '#eef4f8',
    'ink-wash': '#f6f2ea'
  }
  const initialBackground =
    settings.theme === 'dark' || (settings.theme === 'system' && nativeTheme.shouldUseDarkColors)
      ? darkBackgrounds[settings.darkPalette] ?? darkBackgrounds.mist
      : '#f5f7fa'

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
    backgroundColor: initialBackground,
    icon: resolveIconPath(settings.appIcon) ?? path.join(__dirname, '../../resources/icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  if (maximized) {
    mainWindow.maximize()
  }

  // 保存窗口状态：resize / move 会连续触发，合并成一次写盘，避免拖动窗口时频繁同步 IO
  let windowStateTimer: ReturnType<typeof setTimeout> | null = null
  const saveWindowState = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return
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
  const scheduleWindowStateSave = (): void => {
    if (windowStateTimer) clearTimeout(windowStateTimer)
    windowStateTimer = setTimeout(() => {
      windowStateTimer = null
      saveWindowState()
    }, 250)
  }

  mainWindow.on('resize', scheduleWindowStateSave)
  mainWindow.on('move', scheduleWindowStateSave)
  mainWindow.on('maximize', scheduleWindowStateSave)
  mainWindow.on('unmaximize', scheduleWindowStateSave)
  mainWindow.on('close', () => {
    if (windowStateTimer) {
      clearTimeout(windowStateTimer)
      windowStateTimer = null
    }
    saveWindowState()
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
    // 检查启动时是否有文件参数
    const filePath = extractFilePath(process.argv)
    if (filePath) {
      mainWindow?.webContents.send('app:openFile', filePath)
    }
  })

  registerIpc(mainWindow)

  // 预览里的 <a> 若被点击会直接把应用窗口导航到目标页（且无法返回）。
  // 统一拦截：窗口内导航一律拒绝，新窗口一律拒绝；外链由渲染层走系统浏览器。
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })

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
