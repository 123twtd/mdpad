import { app, BrowserWindow, Menu, dialog, nativeTheme, session } from 'electron'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { registerIpc } from './ipc'
import { initHistoryStore } from './historyStore'
import { initCategoryStore } from './categoryStore'
import { initSettingsStore, getSettings, setSettings } from './settingsStore'
import { initSkinStore } from './skinStore'
import { initAgentBridge, disposeAgentBridge } from './agentBridge'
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

const INSTANCE_FILE = path.join(userDataDir, 'instance.json')
const HEARTBEAT_INTERVAL_MS = 4_000
const HEARTBEAT_STALE_MS = 15_000
let heartbeatTimer: NodeJS.Timeout | null = null

function appendDiagnostic(line: string): void {
  try {
    const file = path.join(userDataDir, 'crash.log')
    if (fs.existsSync(file) && fs.statSync(file).size > 1_000_000) fs.rmSync(file, { force: true })
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch {
    /* 日志失败不影响主流程 */
  }
}

function readInstanceState(): { pid?: number; heartbeat?: number } | null {
  try {
    return JSON.parse(fs.readFileSync(INSTANCE_FILE, 'utf8')) as { pid?: number; heartbeat?: number }
  } catch {
    return null
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function writeInstanceState(): void {
  try {
    const temp = `${INSTANCE_FILE}.tmp`
    fs.writeFileSync(temp, JSON.stringify({ pid: process.pid, heartbeat: Date.now() }), 'utf8')
    fs.renameSync(temp, INSTANCE_FILE)
  } catch {
    /* 心跳失败不中止应用 */
  }
}

function startInstanceHeartbeat(): void {
  writeInstanceState()
  heartbeatTimer = setInterval(writeInstanceState, HEARTBEAT_INTERVAL_MS)
  heartbeatTimer.unref()
}

function stopInstanceHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
  const state = readInstanceState()
  if (state?.pid === process.pid) {
    try {
      fs.rmSync(INSTANCE_FILE, { force: true })
    } catch {
      /* 退出清理失败不影响退出 */
    }
  }
}

/** 旧实例假死时，第二次启动不再静默消失：提示用户结束后强制重启。 */
async function recoverStaleInstance(): Promise<void> {
  const state = readInstanceState()
  if (!state?.pid || !isPidAlive(state.pid)) return
  const age = Date.now() - Number(state.heartbeat || 0)
  if (age < HEARTBEAT_STALE_MS) return
  const choice = await dialog.showMessageBox({
    type: 'warning',
    title: 'MdPad 已有实例未响应',
    message: `检测到 MdPad 旧实例仍在运行，但已经 ${Math.round(age / 1000)} 秒没有心跳。`,
    detail: '继续启动会再次被旧实例拦截并直接退出。可以结束旧实例后自动重启；未保存的内容可能丢失。',
    buttons: ['结束旧实例并重启', '退出'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  })
  if (choice.response !== 0) return
  appendDiagnostic(`recover-stale pid=${state.pid} ageMs=${age}`)
  spawnSync('taskkill.exe', ['/PID', String(state.pid), '/T', '/F'], { windowsHide: true })
  await new Promise((resolve) => setTimeout(resolve, 800))
  app.relaunch()
}

appendDiagnostic(`app-start pid=${process.pid} version=${app.getVersion()}`)

// 初始化各存储模块
let mainWindow: BrowserWindow | null = null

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
  // 不立即 quit：先等 ready，确认旧实例是否已经假死，给用户一个恢复入口。
  void app.whenReady().then(async () => {
    await recoverStaleInstance()
    app.quit()
  })
} else {
  // 只有主实例才碰存储，避免第二实例在旧实例假死时改写同一份数据。
  initSettingsStore(userDataDir)
initSkinStore(userDataDir)
  initHistoryStore(userDataDir)
  initCategoryStore(userDataDir, () => {
    mainWindow?.webContents.send('category:changed')
  })
  initAgentBridge(userDataDir)
  // 项目、对话与默认工作区落在应用数据目录，跟内核数据目录/工作区设置解耦
  initAgentStore(path.join(userDataDir, 'agent-workspace'))
  startInstanceHeartbeat()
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
let cspNonce = ''
function setupContentSecurityPolicy(): void {
  // 用户 HTML 预览需要执行任意内联脚本，但不能因此给主窗口放开 'unsafe-inline'。
  // 每次启动生成一次 nonce：主窗口 CSP 放行该 nonce，PreviewPane 只给沙箱 iframe 里的
  // <script> 补上同一个 nonce；普通 Markdown 预览没有 nonce，内联事件仍会被 CSP 拦住。
  cspNonce = randomBytes(16).toString('base64')
  if (!app.isPackaged) return
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${cspNonce}'`,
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
  // 窗口底色与皮肤 chrome 对齐，避免启动瞬间闪白/闪黑；自定义皮肤没有登记时用中性色兜底
  const skinBackgrounds: Record<string, string> = {
    'minimal-void': '#ffffff',
    'cream-soft': '#f3eee6',
    editorial: '#f6f4ef',
    newsprint: '#ece7d9',
    blueprint: '#e8eff6',
    'ink-wash': '#f1ebdd',
    void: '#000000',
    starship: '#050b18',
    gothic: '#0b0907',
    synth: '#0b0816',
    cyber: '#03100d',
    terminal: '#040c04',
    mist: '#0e1517',
    graphite: '#101012',
    midnight: '#0a1124',
    warm: '#15110e'
  }
  const lightSkinIds = new Set(['minimal-void', 'cream-soft', 'editorial', 'newsprint', 'blueprint', 'ink-wash'])
  const dark =
    settings.theme === 'dark' || (settings.theme === 'system' && nativeTheme.shouldUseDarkColors)
  const effectiveSkin = lightSkinIds.has(settings.darkPalette)
    ? dark
      ? 'void'
      : settings.darkPalette
    : dark
      ? settings.darkPalette
      : 'minimal-void'
  const initialBackground = skinBackgrounds[effectiveSkin] ?? (dark ? '#101010' : '#ffffff')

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
      sandbox: true,
      additionalArguments: [`--mdpad-csp-nonce=${cspNonce}`]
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

// 退出前只做清理，不在这里弹确认框：渲染层已经完成“保存并关闭/不保存关闭”的交互。
let isQuitting = false
app.on('before-quit', () => {
  isQuitting = true
  stopInstanceHeartbeat()
  disposeAgentBridge()
  cleanupWpsPreviewHosts()
})

// 渲染进程崩溃时留下可诊断记录；下次启动不会因为上次的二进制标签再次拖死。
// 关键：崩溃后不要让窗口停在白屏，也不要让用户手动关窗把主进程和正在跑的任务一起带走。
// 主进程仍持有内核子进程，这里直接 reload 渲染层，任务可继续跑，事件会在新渲染层重新接上。
let rendererCrashReloads: number[] = []
app.on('render-process-gone', (_event, webContents, details) => {
  appendDiagnostic(`render-process-gone reason=${details.reason} exitCode=${details.exitCode}`)
  if (details.reason === 'clean-exit' || isQuitting) return
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents !== webContents) return
  const now = Date.now()
  rendererCrashReloads = rendererCrashReloads.filter((at) => now - at < 5 * 60 * 1000)
  if (rendererCrashReloads.length >= 3) {
    appendDiagnostic('renderer-auto-reload skipped: 5 分钟内已恢复 3 次')
    return
  }
  rendererCrashReloads.push(now)
  setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    appendDiagnostic('renderer-auto-reload')
    mainWindow.reload()
  }, 600)
})

app.on('child-process-gone', (_event, details) => {
  appendDiagnostic(
    `child-process-gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode} name=${details.name || ''}`
  )
})

process.on('uncaughtException', (error) => {
  appendDiagnostic(`uncaughtException ${error?.stack || error?.message || String(error)}`)
})

process.on('unhandledRejection', (reason) => {
  appendDiagnostic(`unhandledRejection ${reason instanceof Error ? reason.stack || reason.message : String(reason)}`)
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
