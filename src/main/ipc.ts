import { ipcMain, dialog, app, shell } from 'electron'
import fs from 'node:fs'
import type { BrowserWindow } from 'electron'
import { readFile, saveFile } from './fileManager'
import { exportMarkdown, exportBundle, exportHtml } from './exporter'
import {
  listHistory,
  addHistory,
  removeHistory,
  clearHistory,
  togglePinHistory
} from './historyStore'
import { loadCategories, saveCategories } from './categoryStore'
import { getSettings, setSettings } from './settingsStore'
import type {
  AppSettings,
  CategoryData,
  ExportRequest,
  FileCategory,
  FileSaveParams,
  HistoryEntry,
  TextEncoding
} from '../shared/types'

/**
 * IPC 通道注册：文件操作、窗口控制、历史、分类、设置、应用信息
 * 通道处理器只注册一次（多窗口重建时复用），窗口级监听每次绑定
 */

let currentWin: BrowserWindow | null = null
let handlersRegistered = false
/** 渲染进程已确认可以关闭（含未保存内容的二次确认在渲染层完成） */
let allowClose = false

export function registerIpc(win: BrowserWindow): void {
  currentWin = win
  allowClose = false

  /* ---------- 窗口级事件 ---------- */

  // 关闭流程：先询问渲染进程（是否有未保存内容），确认后再真正关闭
  win.on('close', (e) => {
    if (allowClose) return
    if (!getSettings().confirmOnClose) {
      allowClose = true
      return
    }
    // 渲染层尚未加载完成时无人应答，直接放行，避免窗口卡死无法关闭
    if (win.isDestroyed() || win.webContents.isLoading() || win.webContents.isCrashed()) {
      allowClose = true
      return
    }
    e.preventDefault()
    win.webContents.send('window:requestClose')
  })

  win.on('closed', () => {
    allowClose = false
    if (currentWin === win) currentWin = null
  })

  // 最大化状态同步给渲染层（切换按钮图标）
  const sendState = (): void => {
    if (!win.isDestroyed()) {
      win.webContents.send('window:stateChanged', { isMaximized: win.isMaximized() })
    }
  }
  win.on('maximize', sendState)
  win.on('unmaximize', sendState)
  win.webContents.once('did-finish-load', sendState)

  if (handlersRegistered) return
  handlersRegistered = true

  /* ---------- 文件操作 ---------- */

  ipcMain.handle('file:open', async () => {
    const result = await dialog.showOpenDialog({
      title: '打开文件',
      // 支持一次选择多个文件：渲染层逐个打开，任一失败单独提示
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '所有支持的文本文件', extensions: ['md', 'markdown', 'txt', 'json', 'yaml', 'yml', 'xml', 'svg', 'html', 'htm', 'css', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'log', 'ini', 'cfg', 'conf', 'csv', 'sh', 'bat', 'ps1', 'sql', 'toml', 'properties'] },
        { name: 'Markdown 文件', extensions: ['md', 'markdown'] },
        { name: '文本文件', extensions: ['txt', 'log'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (result.canceled || result.filePaths.length === 0) return []
    return result.filePaths
  })

  ipcMain.handle('file:openPath', (_e, filePath: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    if (!fs.existsSync(filePath)) throw new Error(`文件不存在: ${filePath}`)
    return readFile(filePath)
  })

  ipcMain.handle('file:save', (_e, params: unknown) => {
    const p = params as FileSaveParams
    if (typeof p.filePath !== 'string') throw new Error('filePath 必须为字符串')
    if (typeof p.content !== 'string') throw new Error('content 必须为字符串')
    saveFile(p)
  })

  ipcMain.handle('file:saveAs', async (_e, content: unknown, defaultName: unknown, encoding: unknown, lineEnding: unknown) => {
    if (typeof content !== 'string') throw new Error('content 必须为字符串')
    if (typeof defaultName !== 'string') throw new Error('defaultName 必须为字符串')
    const result = await dialog.showSaveDialog({
      title: '另存为',
      defaultPath: defaultName,
      filters: [
        { name: 'Markdown 文件', extensions: ['md'] },
        { name: '文本文件', extensions: ['txt'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (result.canceled || !result.filePath) return null
    const validEncodings: TextEncoding[] = ['utf-8', 'gbk', 'utf-16le', 'utf-16be']
    const enc = validEncodings.includes(encoding as TextEncoding)
      ? (encoding as TextEncoding)
      : 'utf-8'
    const eol = lineEnding === 'LF' || lineEnding === 'CRLF'
      ? lineEnding
      : process.platform === 'win32'
        ? 'CRLF'
        : 'LF'
    saveFile({
      filePath: result.filePath,
      content: content as string,
      encoding: enc,
      lineEnding: eol
    })
    return result.filePath
  })

  ipcMain.handle('file:stat', (_e, filePath: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    try {
      const stat = fs.statSync(filePath)
      return { exists: true, size: stat.size, mtimeMs: stat.mtimeMs }
    } catch {
      return { exists: false, size: 0, mtimeMs: 0 }
    }
  })

  ipcMain.handle('file:exists', (_e, filePath: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    return fs.existsSync(filePath)
  })

  /* ---------- 导出 ---------- */

  ipcMain.handle('export:markdown', (_e, request: unknown) => {
    return exportMarkdown(request as ExportRequest)
  })

  ipcMain.handle('export:bundle', (_e, request: unknown) => {
    return exportBundle(request as ExportRequest)
  })

  ipcMain.handle('export:html', (_e, request: unknown) => {
    return exportHtml(request as ExportRequest)
  })

  /* ---------- 窗口控制 ---------- */

  ipcMain.handle('window:minimize', () => {
    currentWin?.minimize()
  })

  ipcMain.handle('window:toggleMaximize', () => {
    if (!currentWin) return
    if (currentWin.isMaximized()) {
      currentWin.unmaximize()
    } else {
      currentWin.maximize()
    }
  })

  ipcMain.handle('window:close', () => {
    // 走 close 事件：由渲染层判断是否有未保存内容
    currentWin?.close()
  })

  ipcMain.handle('window:forceClose', () => {
    // 渲染层已完成确认，直接关闭
    allowClose = true
    currentWin?.close()
  })

  /* ---------- 资源管理器 ---------- */

  ipcMain.handle('shell:showInFolder', (_e, filePath: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    if (!fs.existsSync(filePath)) throw new Error(`文件不存在: ${filePath}`)
    shell.showItemInFolder(filePath)
  })

  ipcMain.handle('shell:openPath', (_e, targetPath: unknown) => {
    if (typeof targetPath !== 'string') throw new Error('targetPath 必须为字符串')
    return shell.openPath(targetPath)
  })

  // 预览里的链接交给系统浏览器，不能让它导航掉整个应用窗口
  ipcMain.handle('shell:openExternal', (_e, url: unknown) => {
    if (typeof url !== 'string') throw new Error('url 必须为字符串')
    if (!/^(https?|mailto):/i.test(url.trim())) throw new Error('仅支持 http / https / mailto 链接')
    return shell.openExternal(url.trim())
  })

  /* ---------- 历史记录 ---------- */

  ipcMain.handle('history:list', () => listHistory())

  ipcMain.handle('history:add', (_e, entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw new Error('历史记录参数无效')
    const e = entry as Partial<HistoryEntry>
    if (typeof e.filePath !== 'string' || !e.filePath.trim()) throw new Error('filePath 必须为非空字符串')
    if (typeof e.fileName !== 'string' || !e.fileName.trim()) throw new Error('fileName 必须为非空字符串')
    const fileSize = Number(e.fileSize)
    const categories: FileCategory[] = [
      'markdown', 'json', 'yaml', 'xml', 'html', 'css', 'javascript',
      'typescript', 'python', 'text', 'other'
    ]
    const category = categories.includes(e.fileCategory as FileCategory)
      ? (e.fileCategory as FileCategory)
      : 'text'
    addHistory({
      filePath: e.filePath,
      fileName: e.fileName,
      fileSize: Number.isFinite(fileSize) ? Math.max(0, fileSize) : 0,
      fileCategory: category
    })
  })

  ipcMain.handle('history:remove', (_e, filePath: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    removeHistory(filePath)
  })

  ipcMain.handle('history:clear', () => clearHistory())

  ipcMain.handle('history:togglePin', (_e, filePath: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    togglePinHistory(filePath)
  })

  /* ---------- 虚拟分类 ---------- */

  ipcMain.handle('category:load', () => loadCategories())

  ipcMain.handle('category:save', (_e, data: unknown) => {
    saveCategories(data as CategoryData)
  })

  /* ---------- 设置 ---------- */

  ipcMain.handle('settings:get', () => getSettings())

  ipcMain.handle('settings:set', (_e, patch: unknown) => {
    return setSettings(patch as Partial<AppSettings>)
  })

  /* ---------- 应用信息 ---------- */

  ipcMain.handle('app:getVersion', () => app.getVersion())

  ipcMain.handle('app:getDataDir', () => app.getPath('userData'))
}
