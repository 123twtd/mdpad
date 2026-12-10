import { ipcMain, dialog, app, shell, BrowserWindow, clipboard } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { readFile, saveFile, renameFile, relocateFile, fileIdentity } from './fileManager'
import { APP_VERSION } from './appInfo'
import { exportMarkdown, exportBundle, exportHtml } from './exporter'
import {
  listHistory,
  addHistory,
  removeHistory,
  clearHistory,
  togglePinHistory,
  renameHistoryEntry,
  searchHistoryContent
} from './historyStore'
import { loadCategories, saveCategories, renameCategoryFile } from './categoryStore'
import { getSettings, setSettings } from './settingsStore'
import {
  buildTemplateZip,
  exportInstalledSkin,
  importSkinZip,
  listInstalledSkins,
  removeInstalledSkin
} from './skinStore'
import {
  getAgentConfig,
  setAgentConfig,
  startAgentRun,
  cancelAgentRun,
  updateAgentRuntime,
  steerAgentRun,
  answerAgentApproval,
  answerAgentQuestion,
  answerAgentUiAction,
  probeAgentKernel,
  listAgentSkills,
  disposeAgentBridge,
  inspectAttachment,
  savePastedAttachment,
  attachmentPreviewData,
  listWorkspaceFiles,
  resolvedAgentDataDir
} from './agentBridge'
import { applyAppIcon } from './appIcon'
import { exportOfficePdf, readOfficeBinary } from './officePdf'
import { copyImageToClipboard, saveImageData } from './imageTools'
import { checkForUpdates, readChangelog } from './updateChecker'
import {
  archiveProject,
  createConversation,
  createProject,
  deleteConversation,
  deleteProject,
  listConversations,
  listProjects,
  readConversation,
  reorderConversations,
  resolveRunScope,
  saveConversation,
  updateProject
} from './agentProjects'
import {
  discoverEcosystemSources,
  importEcosystemMcpFromPath,
  importEcosystemSkillsFromPath,
  importEcosystemTeamFromPath,
  parseMcpConfigText,
  parseTeamConfigText
} from './ecosystemImport'
import { AGENT_VENDORS, listVendorModels } from './modelCatalog'
import {
  addAgentSkillScript,
  deleteAgentMemory,
  deleteAgentSkill,
  distillAgentMemories,
  createAgentSkill,
  getAgentBalance,
  getAgentMemoryCatalog,
  grantAgentWriteDir,
  revokeAgentWriteDir,
  grantAgentCommand,
  revokeAgentCommand,
  grantAgentOnce,
  peekAgentOnceGrants,
  consumeAgentOnceGrants,
  importAgentSkillFolder,
  importAgentSkills,
  listAgentMemory,
  listAgentSessions,
  listAgentTools,
  migrateAgentMemory,
  updateAgentMemoryEntry,
  archiveAgentMemoryEntry,
  deleteAgentMemoryEntry,
  rebuildAgentMemoryProfile,
  previewAgentMemoryInjection,
  readAgentMemoryEntry,
  readAgentCapabilities,
  defaultAgentPrompt,
  previewAgentPrompt,
  previewAgentMemory,
  readAgentSkill,
  readMemoryProfile,
  readProjectInstructions,
  saveAgentMemory,
  saveAgentSkill,
  saveMemoryProfile,
  saveProjectInstructions,
  testAgentMcp,
  testAgentModel
} from './agentManager'
import type {
  AgentAttachment,
  AgentConfig,
  AgentDenialRecord,
  AgentModelProfile,
  AppSettings,
  CategoryData,
  CategoryNode,
  ExportRequest,
  FileCategory,
  FileRelocateParams,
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
    // 窗口没了就没有人再消费事件：直接终止子进程，避免留下孤儿 Python
    disposeAgentBridge()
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
        { name: '所有支持的文件', extensions: ['md', 'markdown', 'txt', 'json', 'yaml', 'yml', 'xml', 'svg', 'html', 'htm', 'css', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'log', 'ini', 'cfg', 'conf', 'csv', 'sh', 'bat', 'ps1', 'sql', 'toml', 'properties', 'docx', 'docm', 'doc', 'pptx', 'pptm', 'ppt', 'xlsx', 'xlsm', 'xls', 'rtf'] },
        { name: 'Office 文档', extensions: ['docx', 'docm', 'doc', 'pptx', 'pptm', 'ppt', 'xlsx', 'xlsm', 'xls', 'rtf'] },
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

  ipcMain.handle('office:pdf', async (_e, filePath: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    if (!fs.existsSync(filePath)) throw new Error(`文件不存在: ${filePath}`)
    return exportOfficePdf(filePath)
  })

  ipcMain.handle('office:read', (_e, filePath: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    if (!fs.existsSync(filePath)) throw new Error(`文件不存在: ${filePath}`)
    return readOfficeBinary(filePath)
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

  ipcMain.handle('file:stat', async (_e, filePath: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    try {
      const stat = await fs.promises.stat(filePath, { bigint: true })
      return {
        exists: true,
        size: Number(stat.size),
        mtimeMs: Number(stat.mtimeMs),
        identity: fileIdentity(stat)
      }
    } catch {
      return { exists: false, size: 0, mtimeMs: 0 }
    }
  })

  ipcMain.handle('file:exists', async (_e, filePath: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    try {
      await fs.promises.access(filePath)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('file:rename', async (_e, filePath: unknown, nextName: unknown) => {
    if (typeof filePath !== 'string') throw new Error('filePath 必须为字符串')
    if (typeof nextName !== 'string') throw new Error('新文件名必须为字符串')
    const target = await renameFile(filePath, nextName)
    const finalName = path.basename(target)
    // 文件已改名成功；历史 / 分类索引属于辅助数据，写失败也不能让用户以为重命名失败
    try {
      renameHistoryEntry(filePath, target, finalName)
    } catch (error) {
      console.error('[MdPad] 同步历史记录失败', error)
    }
    try {
      renameCategoryFile(filePath, target)
    } catch (error) {
      console.error('[MdPad] 同步分类索引失败', error)
    }
    return target
  })

  /**
   * 外部移动文件后重新定位。
   * 旧路径消失时，优先按文件系统身份找；跨卷移动则按名称 + 大小 + mtime 兜底。
   * 找到后同步历史与分类里的旧路径，避免下一次点击仍然报“文件已被移动”。
   */
  ipcMain.handle('file:relocate', async (_e, params: unknown) => {
    if (!params || typeof params !== 'object') throw new Error('参数必须为对象')
    const raw = params as Partial<FileRelocateParams>
    if (typeof raw.oldPath !== 'string' || typeof raw.fileName !== 'string') {
      throw new Error('oldPath / fileName 必须为字符串')
    }
    const searchRoots: string[] = []
    for (const name of ['desktop', 'documents', 'downloads'] as const) {
      try {
        searchRoots.push(app.getPath(name))
      } catch {
        // 某些系统目录不存在时跳过
      }
    }
    try {
      const data = loadCategories()
      const visit = (nodes: CategoryNode[]): void => {
        for (const node of nodes) {
          for (const filePath of node.filePaths) {
            searchRoots.push(path.dirname(filePath))
          }
          visit(node.children)
        }
      }
      visit(data.roots)
    } catch (error) {
      console.error('[MdPad] 收集分类目录失败', error)
    }
    try {
      const history = await listHistory()
      for (const entry of history) {
        searchRoots.push(path.dirname(entry.filePath))
      }
    } catch (error) {
      console.error('[MdPad] 收集历史目录失败', error)
    }

    const size = Number.isFinite(Number(raw.size)) ? Math.max(0, Number(raw.size)) : undefined
    const mtimeMs = Number.isFinite(Number(raw.mtimeMs)) ? Number(raw.mtimeMs) : undefined
    const result = await relocateFile(
      {
        oldPath: raw.oldPath,
        fileName: raw.fileName,
        identity: typeof raw.identity === 'string' ? raw.identity : undefined,
        size,
        mtimeMs
      },
      searchRoots
    )
    if (!result) return null

    try {
      renameHistoryEntry(raw.oldPath, result.path, path.basename(result.path))
    } catch (error) {
      console.error('[MdPad] 同步移动后的历史记录失败', error)
    }
    try {
      renameCategoryFile(raw.oldPath, result.path)
    } catch (error) {
      console.error('[MdPad] 同步移动后的分类索引失败', error)
    }
    return result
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

  /* ---------- 文本剪贴板：主进程写入，渲染层不必依赖 navigator.clipboard ---------- */

  ipcMain.handle('clipboard:writeText', async (_e, text: unknown) => {
    if (typeof text !== 'string') throw new Error('text 必须为字符串')
    await clipboard.writeText(text)
  })

  /* ---------- 图片：位图复制 / 裁剪结果落盘 ---------- */

  ipcMain.handle('image:copy', (_e, src: unknown) => {
    if (typeof src !== 'string' || !src.trim()) return { ok: false, message: '图片地址为空' }
    return copyImageToClipboard(src)
  })

  ipcMain.handle('image:save', (_e, dataUrl: unknown, docPath: unknown, prefix: unknown) => {
    if (typeof dataUrl !== 'string') return { ok: false, message: '图片数据无效' }
    if (typeof docPath !== 'string' || !docPath.trim()) return { ok: false, message: '文档尚未保存到磁盘' }
    const name = typeof prefix === 'string' && prefix ? prefix.replace(/[^\w-]/g, '') : 'image'
    return saveImageData(dataUrl, docPath, name)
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

  ipcMain.handle('history:searchContent', async (_e, query: unknown, filePaths?: unknown) => {
    if (typeof query !== 'string') throw new Error('query 必须为字符串')
    const keyword = query.trim()
    if (!keyword || keyword.length > 200) return []
    const paths =
      Array.isArray(filePaths) && filePaths.every((item) => typeof item === 'string')
        ? (filePaths as string[])
        : undefined
    return searchHistoryContent(keyword, paths)
  })

  /* ---------- 虚拟分类 ---------- */

  ipcMain.handle('category:load', () => loadCategories())

  ipcMain.handle('category:save', (_e, data: unknown) => {
    saveCategories(data as CategoryData)
  })

  /* ---------- 设置 ---------- */

  ipcMain.handle('settings:get', () => getSettings())

  ipcMain.handle('settings:set', (e, patch: unknown) => {
    const updated = setSettings(patch as Partial<AppSettings>)
    // 图标是唯一需要主进程立即生效的设置项：主题由渲染层 CSS 自己应用
    applyAppIcon(BrowserWindow.fromWebContents(e.sender), updated.appIcon)
    return updated
  })

  /* ---------- 自定义皮肤包 ---------- */
  ipcMain.handle('skin:list', () => listInstalledSkins())
  ipcMain.handle('skin:import', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const result = await dialog.showOpenDialog(win!, {
      title: '导入皮肤包',
      properties: ['openFile'],
      filters: [{ name: 'MdPad 皮肤包', extensions: ['zip'] }]
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return importSkinZip(result.filePaths[0])
  })
  ipcMain.handle('skin:importFromPath', (_e, zipPath: unknown) =>
    importSkinZip(typeof zipPath === 'string' ? zipPath : '')
  )
  ipcMain.handle('skin:remove', (_e, id: unknown) =>
    removeInstalledSkin(typeof id === 'string' ? id : '')
  )
  ipcMain.handle('skin:export', async (e, id: unknown, suggestedName: unknown) => {
    const skinId = typeof id === 'string' ? id : ''
    if (!skinId) return null
    const win = BrowserWindow.fromWebContents(e.sender)
    const result = await dialog.showSaveDialog(win!, {
      title: '导出皮肤包',
      defaultPath: typeof suggestedName === 'string' && suggestedName ? suggestedName : `${skinId}.zip`,
      filters: [{ name: 'MdPad 皮肤包', extensions: ['zip'] }]
    })
    if (result.canceled || !result.filePath) return null
    return exportInstalledSkin(skinId, result.filePath) ? result.filePath : null
  })
  ipcMain.handle('skin:template', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const result = await dialog.showSaveDialog(win!, {
      title: '导出皮肤包模板',
      defaultPath: 'mdpad-skin-template.zip',
      filters: [{ name: 'MdPad 皮肤包', extensions: ['zip'] }]
    })
    if (result.canceled || !result.filePath) return null
    buildTemplateZip(result.filePath)
    return result.filePath
  })

  /* ---------- 应用信息 ---------- */

  ipcMain.handle('app:getVersion', () => APP_VERSION)

  ipcMain.handle('app:getDataDir', () => app.getPath('userData'))
  ipcMain.handle('app:checkUpdate', (_e, force?: unknown) => checkForUpdates(force === true))
  ipcMain.handle('app:getChangelog', () => readChangelog())

  /* ---------- 智能体内核 ---------- */

  /** 本进程内出现过拒绝的对话：成功事件只对它们做一次清理，避免每个 tool_result 都读盘 */
  const denialSeen = new Set<string>()

  const readPendingDenials = (convId: string): AgentDenialRecord[] => {
    try {
      const conv = readConversation(convId)
      return Array.isArray(conv.pendingDenials) ? conv.pendingDenials : []
    } catch {
      return []
    }
  }

  const writePendingDenials = (convId: string, list: AgentDenialRecord[]): void => {
    try {
      saveConversation(convId, { pendingDenials: list.slice(0, 20) })
    } catch {
      /* 记录失败不该影响正在跑的对话 */
    }
  }

  const denialKey = (item: { code?: string; path?: string; command?: string; argv?: string[] }): string => {
    const target = String(item.path || item.command || (item.argv ?? []).join(' ') || '').toLowerCase()
    return `${item.code ?? ''}|${target}`
  }

  /**
   * 拒绝记录落盘：内核已经给了结构化 denial，宿主只做搬运与去重。
   * 放在 IPC 转发层而不是 agentBridge，避免 bridge ↔ projects 互相依赖。
   */
  const recordDenialEvent = (payload: unknown): void => {
    if (!payload || typeof payload !== 'object') return
    const event = payload as Record<string, unknown>
    if (event.event !== 'tool_result') return
    const convId = typeof event.conversationId === 'string' ? event.conversationId : ''
    if (!convId) return
    const result = (event.result ?? {}) as Record<string, unknown>
    const meta = (result.meta ?? {}) as Record<string, unknown>
    const denial = meta.denial as Record<string, unknown> | undefined
    if (denial && typeof denial === 'object') {
      const record: AgentDenialRecord = {
        code: typeof denial.code === 'string' ? denial.code : 'policy_denied',
        tool: typeof denial.tool === 'string' ? denial.tool : '',
        permission: typeof denial.permission === 'string' ? denial.permission : '',
        message:
          typeof denial.reason === 'string'
            ? denial.reason
            : typeof result.error === 'string'
              ? result.error
              : '权限不足',
        at: Date.now()
      }
      if (typeof denial.path === 'string' && denial.path) record.path = denial.path
      if (Array.isArray(denial.argv)) record.argv = denial.argv.map((item) => String(item))
      if (typeof denial.command === 'string' && denial.command) record.command = denial.command
      const list = readPendingDenials(convId).filter((item) => denialKey(item) !== denialKey(record))
      writePendingDenials(convId, [record, ...list])
      denialSeen.add(convId)
      return
    }
    // 成功一次就清掉同工具、同目标的待处理拒绝：用户授权后重试成功，提示条不该还挂着
    if (result.ok === false || !denialSeen.has(convId)) return
    const call = (event.call ?? {}) as Record<string, unknown>
    const args = (call.arguments ?? {}) as Record<string, unknown>
    const tool = typeof call.name === 'string' ? call.name : ''
    const targetPath = typeof args.path === 'string' ? args.path : ''
    const argv = Array.isArray(args.argv) ? args.argv.map((item) => String(item)) : []
    const list = readPendingDenials(convId)
    if (!list.length) {
      denialSeen.delete(convId)
      return
    }
    const next = list.filter((item) => {
      if (item.tool !== tool) return true
      if (targetPath && item.path) return item.path.toLowerCase() !== targetPath.toLowerCase()
      if (argv.length && item.argv?.length) {
        return String(item.command || item.argv[0] || '').toLowerCase() !== argv[0].toLowerCase()
      }
      return true
    })
    if (next.length !== list.length) writePendingDenials(convId, next)
    if (!next.length) denialSeen.delete(convId)
  }

  const sendToRenderer = (channel: string, payload: unknown): void => {
    if (channel === 'agent:event') recordDenialEvent(payload)
    if (!currentWin || currentWin.isDestroyed()) return
    currentWin.webContents.send(channel, payload)
  }

  ipcMain.handle('agent:config:get', () => getAgentConfig())

  ipcMain.handle('agent:config:set', (_e, patch: unknown) => {
    if (patch === null || typeof patch !== 'object') throw new Error('配置必须是对象')
    return setAgentConfig(patch as Partial<AgentConfig>)
  })
  // 对话里「允许写入此目录」：一步完成建目录 + 记授权 + 打开写权限
  ipcMain.handle('agent:grant:write', (_e, target: unknown, conversationId: unknown) => {
    if (typeof target !== 'string') throw new Error('目录必须是字符串')
    return grantAgentWriteDir(target, typeof conversationId === 'string' ? conversationId : null)
  })

  ipcMain.handle('agent:grant:revoke', (_e, target: unknown, conversationId: unknown) => {
    if (typeof target !== 'string') throw new Error('目录必须是字符串')
    return revokeAgentWriteDir(target, typeof conversationId === 'string' ? conversationId : null)
  })

  // 命令授权：有对话 id 就只写对话，没有才写全局 shellAllowlist
  ipcMain.handle('agent:grant:command', (_e, target: unknown, conversationId: unknown) => {
    if (typeof target !== 'string') throw new Error('命令必须是字符串')
    return grantAgentCommand(target, typeof conversationId === 'string' ? conversationId : null)
  })

  ipcMain.handle('agent:grant:command:revoke', (_e, target: unknown, conversationId: unknown) => {
    if (typeof target !== 'string') throw new Error('命令必须是字符串')
    return revokeAgentCommand(target, typeof conversationId === 'string' ? conversationId : null)
  })

  // 「仅本次」授权：只进内存，下一次运行组装参数时被读走并在启动成功后消费
  ipcMain.handle('agent:grant:once', (_e, kind: unknown, target: unknown, conversationId: unknown) => {
    if (kind !== 'write' && kind !== 'command') throw new Error('一次性授权类型只能是 write 或 command')
    if (typeof target !== 'string') throw new Error('授权目标必须是字符串')
    return grantAgentOnce(kind, target, typeof conversationId === 'string' ? conversationId : null)
  })

  // 「忽略」：只清已记录的待处理拒绝，不改任何授权表
  ipcMain.handle('agent:denial:dismiss', (_e, conversationId: unknown, filter: unknown) => {
    const convId = typeof conversationId === 'string' ? conversationId : ''
    if (!convId) return []
    const raw = (filter ?? {}) as { code?: unknown; path?: unknown; command?: unknown }
    const code = typeof raw.code === 'string' ? raw.code : ''
    const targetPath = typeof raw.path === 'string' ? raw.path.toLowerCase() : ''
    const command = typeof raw.command === 'string' ? raw.command.toLowerCase() : ''
    const next = readPendingDenials(convId).filter((item) => {
      if (code && item.code !== code) return true
      if (targetPath && (item.path ?? '').toLowerCase() !== targetPath) return true
      if (command && (item.command ?? '').toLowerCase() !== command) return true
      return false
    })
    writePendingDenials(convId, next)
    if (!next.length) denialSeen.delete(convId)
    return next
  })

  ipcMain.handle('agent:config:probe', () => probeAgentKernel())
  ipcMain.handle('agent:balance', () => getAgentBalance())

  ipcMain.handle('agent:skills', () => listAgentSkills())

  ipcMain.handle('agent:pick-dir', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择智能体工作区',
      properties: ['openDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle(
    'agent:start',
    (
      _e,
      task: unknown,
      doc: unknown,
      projectId: unknown,
      conversationId: unknown,
      conversationContext: unknown,
      attachments: unknown,
      activeDocPath?: unknown,
      overrides?: unknown
    ) => {
      if (typeof task !== 'string') throw new Error('task 必须为字符串')
      const scope = resolveRunScope(
        typeof projectId === 'string' && projectId ? projectId : null,
        typeof conversationId === 'string' ? conversationId : null
      )
      const list = Array.isArray(attachments)
        ? (attachments as Array<{ path?: unknown }>)
            .filter((item): item is { path: string } => Boolean(item) && typeof item.path === 'string')
            .map((item) => ({ ...item, name: '', kind: 'binary' as const }))
            .map((item) => item as unknown as AgentAttachment)
        : []
      const convId = typeof conversationId === 'string' && conversationId ? conversationId : null
      let resumeSession: string | null = null
      let expertId = ''
      if (convId) {
        try {
          const conv = readConversation(convId)
          resumeSession = conv.session || null
          expertId = typeof conv.expert === 'string' ? conv.expert : ''
        } catch {
          resumeSession = null
        }
      }
      // 已有内核 session 时直接续接真实消息树，不再把动态拼接的同项目摘要塞进上下文破坏前缀缓存；
      // 仅首次无 session 时才把对话文本作为兜底背景传入。
      const pickList = (value: unknown): string[] =>
        Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : []
      const overrideInput = (overrides ?? {}) as {
        skills?: unknown
        tools?: unknown
        taskMode?: unknown
        hostRuntime?: unknown
      }
      const skillOverride = pickList(overrideInput.skills)
      const toolOverride = pickList(overrideInput.tools)
      const taskMode =
        overrideInput.taskMode === 'doc' ||
        overrideInput.taskMode === 'office' ||
        overrideInput.taskMode === 'code' ||
        overrideInput.taskMode === 'research' ||
        overrideInput.taskMode === 'ui' ||
        overrideInput.taskMode === 'auto'
          ? overrideInput.taskMode
          : 'auto'
      const hostRuntime =
        overrideInput.hostRuntime && typeof overrideInput.hostRuntime === 'object'
          ? (overrideInput.hostRuntime as {
              model?: string
              balance?: {
                ok: boolean
                vendor?: string
                total?: number
                currency?: string
                message?: string
              } | null
            })
          : null
      // 对话级授权目录随本轮下发；读失败就当没有，不影响运行
      let conversationWriteGrants: string[] = []
      let conversationCommandGrants: string[] = []
      if (convId) {
        try {
          const conv = readConversation(convId)
          conversationWriteGrants = Array.isArray(conv.writeGrants) ? conv.writeGrants : []
          conversationCommandGrants = Array.isArray(conv.commandGrants) ? conv.commandGrants : []
          // 重启后 pendingDenials 仍在，但进程内的 denialSeen 已清空；
          // 这里补登记一次，保证本轮成功后还能清掉那些旧记录。
          if (Array.isArray(conv.pendingDenials) && conv.pendingDenials.length) denialSeen.add(convId)
        } catch {
          conversationWriteGrants = []
          conversationCommandGrants = []
        }
      }
      // 仅本次授权只活在内存里：装配参数时读走，进程成功拉起后才消费
      const once = peekAgentOnceGrants(convId)
      const shellGrants = [
        ...new Set(
          [...conversationCommandGrants, ...once.command].map((item) => String(item).trim().toLowerCase()).filter(Boolean)
        )
      ]
      const writeGrants = [...new Set([...conversationWriteGrants, ...once.write])]
      const started = startAgentRun(
        task,
        typeof doc === 'string' ? doc : undefined,
        scope,
        sendToRenderer,
        typeof conversationContext === 'string' ? conversationContext : '',
        list,
        {
          resumeSession,
          activeDocPath: typeof activeDocPath === 'string' && activeDocPath.trim() ? activeDocPath.trim() : null,
          skillOverride,
          toolOverride,
          taskMode,
          expertId,
          writeGrants,
          shellGrants,
          hostRuntime,
          onSession: (sid) => {
            if (!convId || !sid) return
            try {
              saveConversation(convId, { session: sid })
            } catch {
              /* 保存 session id 失败不中断运行 */
            }
          }
        }
      )
      return started.then((value) => {
        if (once.write.length || once.command.length) consumeAgentOnceGrants(convId)
        return value
      })
    }
  )

  ipcMain.handle('agent:attachment:inspect', (_e, filePath: unknown) => {
    if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('文件路径不能为空')
    const cleaned = filePath.trim().replace(/^["']|["']$/g, '')
    return inspectAttachment(cleaned)
  })

  ipcMain.handle('agent:attachment:pick', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择附件',
      properties: ['openFile', 'multiSelections']
    })
    if (result.canceled) return []
    return result.filePaths.flatMap((file) => {
      try {
        return [inspectAttachment(file)]
      } catch {
        return []
      }
    })
  })

  ipcMain.handle('agent:attachment:save', (_e, name: unknown, dataBase64: unknown) => {
    if (typeof dataBase64 !== 'string' || !dataBase64) throw new Error('附件内容为空')
    return savePastedAttachment(typeof name === 'string' ? name : 'pasted-file', dataBase64)
  })

  ipcMain.handle('agent:attachment:preview', (_e, file: unknown) => {
    if (typeof file !== 'string' || !file) throw new Error('附件路径为空')
    return attachmentPreviewData(file)
  })

  ipcMain.handle('agent:workspace:files', (_e, projectId: unknown, conversationId: unknown) => {
    const scope = resolveRunScope(
      typeof projectId === 'string' && projectId ? projectId : null,
      typeof conversationId === 'string' ? conversationId : null
    )
    return listWorkspaceFiles(scope)
  })

  ipcMain.handle('agent:project:list', () => listProjects())
  ipcMain.handle('agent:project:create', (_e, input: { name?: string; paths: string[]; categoryId?: string | null; fileIndex?: string[] }) =>
    createProject({
      name: input?.name,
      paths: Array.isArray(input?.paths) ? input.paths : [],
      categoryId: input?.categoryId ?? null,
      fileIndex: Array.isArray(input?.fileIndex) ? input.fileIndex : []
    })
  )
  ipcMain.handle('agent:project:update', (_e, id: string, patch: { name?: string; paths?: string[]; fileIndex?: string[] }) =>
    updateProject(id, patch || {})
  )
  ipcMain.handle('agent:project:archive', (_e, id: string, archived: boolean) =>
    archiveProject(id, archived === true)
  )
  ipcMain.handle('agent:project:delete', async (_e, id: string, options?: { mode?: string; targetProjectId?: string | null; exportPath?: string | null }) => {
    const mode = options?.mode === 'move' || options?.mode === 'export' ? options.mode : 'delete'
    let exportPath = options?.exportPath ?? null
    if (mode === 'export' && !exportPath) {
      const project = listProjects().find((item) => item.id === id)
      const safeName = (project?.name || '项目对话').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60)
      const picked = await dialog.showSaveDialog({
        title: '导出项目对话',
        defaultPath: `${safeName}-对话.zip`,
        filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
      })
      if (picked.canceled || !picked.filePath) return null
      exportPath = picked.filePath
    }
    return deleteProject(id, {
      mode,
      targetProjectId: options?.targetProjectId ?? null,
      exportPath
    })
  })
  ipcMain.handle('agent:conversation:list', (_e, projectId?: string | null) =>
    listConversations(projectId === undefined ? undefined : projectId)
  )
  ipcMain.handle('agent:conversation:create', (_e, input: { projectId?: string | null; title?: string }) =>
    createConversation(input || {})
  )
  ipcMain.handle('agent:conversation:read', (_e, id: string) => readConversation(id))
  ipcMain.handle('agent:conversation:save', (_e, id: string, patch: { title?: string; turns?: unknown[]; session?: string | null }) =>
    saveConversation(id, patch || {})
  )
  ipcMain.handle('agent:conversation:order', (_e, projectId: string | null, draggedId: string, targetId: string, position: 'before' | 'after') =>
    reorderConversations(projectId ?? null, draggedId, targetId, position === 'after' ? 'after' : 'before')
  )
  ipcMain.handle('agent:conversation:delete', (_e, id: string) => deleteConversation(id))
  ipcMain.handle('agent:scope:resolve', (_e, projectId: string | null, conversationId?: string | null) =>
    resolveRunScope(projectId ?? null, conversationId ?? null)
  )
  ipcMain.handle('agent:vendor:list', () => AGENT_VENDORS)
  ipcMain.handle('agent:model:list', (_e, profile: AgentModelProfile) => listVendorModels(profile))

  ipcMain.handle('agent:cancel', (_e, conversationId?: unknown) =>
    cancelAgentRun(typeof conversationId === 'string' ? conversationId : null)
  )

  ipcMain.handle('agent:runtime', (_e, conversationId: unknown, update: unknown) => {
    if (!update || typeof update !== 'object') return false
    const value = update as Record<string, unknown>
    if (typeof value.model !== 'string' || typeof value.baseUrl !== 'string') return false
    return updateAgentRuntime(typeof conversationId === 'string' ? conversationId : null, {
      profileId: String(value.profileId || ''),
      model: value.model,
      vendor: String(value.vendor || ''),
      baseUrl: value.baseUrl,
      apiKey: String(value.apiKey || ''),
      temperature: Number(value.temperature) || 0,
      maxTokens: Number(value.maxTokens) || 0,
      reasoningEffort: Number(value.reasoningEffort) || 0,
      headers: String(value.headers || '')
    })
  })

  ipcMain.handle('agent:steer', (_e, conversationId: unknown, text: unknown) =>
    steerAgentRun(typeof conversationId === 'string' ? conversationId : null, typeof text === 'string' ? text : '')
  )

  ipcMain.handle('agent:approve', (_e, id: unknown, allow: unknown, conversationId?: unknown) => {
    if (typeof id !== 'string') throw new Error('id 必须为字符串')
    return answerAgentApproval(id, allow === true, typeof conversationId === 'string' ? conversationId : null)
  })

  ipcMain.handle(
    'agent:question-answer',
    (_e, id: unknown, answer: unknown, selected?: unknown, conversationId?: unknown) => {
      if (typeof id !== 'string') throw new Error('id 必须为字符串')
      return answerAgentQuestion(
        id,
        typeof answer === 'string' ? answer : '',
        Array.isArray(selected) ? selected.map((item) => String(item)) : [],
        typeof conversationId === 'string' ? conversationId : null
      )
    }
  )

  ipcMain.handle('agent:ui-action-result', (_e, conversationId: unknown, id: unknown, result: unknown) => {
    if (typeof conversationId !== 'string' || typeof id !== 'string') return false
    const payload = (result && typeof result === 'object' ? result : {}) as {
      ok?: boolean
      content?: string
      error?: string
    }
    return answerAgentUiAction(conversationId, id, {
      ok: payload.ok === true,
      content: typeof payload.content === 'string' ? payload.content : '',
      error: typeof payload.error === 'string' ? payload.error : undefined
    })
  })

  ipcMain.handle('agent:tools', (_e, all?: unknown) => listAgentTools(all === true))
  ipcMain.handle('agent:capabilities', () => readAgentCapabilities())
  ipcMain.handle('agent:model:test', (_e, profile) => testAgentModel(profile))
  ipcMain.handle('agent:mcp:test', (_e, server) => testAgentMcp(server))
  ipcMain.handle('agent:skill:read', (_e, file: string) => readAgentSkill(file))
  ipcMain.handle('agent:skill:save', (_e, file: string, content: string) => saveAgentSkill(file, content))
  ipcMain.handle('agent:skill:delete', (_e, file: string) => deleteAgentSkill(file))
  ipcMain.handle('agent:skill:import', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'Skill', extensions: ['md'] }] })
    return result.canceled ? 0 : importAgentSkills(result.filePaths)
  })
  ipcMain.handle('agent:skill:import-folder', async () => {
    const result = await dialog.showOpenDialog({ title: '选择包含 SKILL.md 的技能包目录', properties: ['openDirectory'] })
    return result.canceled || !result.filePaths[0] ? 0 : importAgentSkillFolder(result.filePaths[0])
  })
  ipcMain.handle('agent:skill:create', () => createAgentSkill())
  ipcMain.handle('agent:skill:add-script', (_e, skillFile: string) => addAgentSkillScript(skillFile))
  ipcMain.handle('agent:ecosystem:discover', () => discoverEcosystemSources())
  ipcMain.handle('agent:ecosystem:import-skills', async (_e, sourcePath?: unknown) => {
    let target = typeof sourcePath === 'string' && sourcePath.trim() ? sourcePath.trim() : ''
    if (!target) {
      const picked = await dialog.showOpenDialog({
        title: '选择外部技能目录或文件（支持 Codex / 豆包 / DeepSeek / Claude / Cursor）',
        properties: ['openDirectory', 'openFile']
      })
      if (picked.canceled || !picked.filePaths[0]) return { count: 0, message: '已取消' }
      target = picked.filePaths[0]
    }
    const skillsRoot = path.join(resolvedAgentDataDir(), 'skills')
    const res = importEcosystemSkillsFromPath(target, skillsRoot)
    return {
      count: res.count,
      message: res.count ? `已导入 ${res.count} 个技能：${res.names.slice(0, 4).join('、')}` : '未在该路径下识别到可导入的技能'
    }
  })
  ipcMain.handle('agent:ecosystem:import-mcp', async (_e, input?: { filePath?: unknown; rawText?: unknown }) => {
    let servers: ReturnType<typeof parseMcpConfigText> = []
    if (typeof input?.rawText === 'string' && input.rawText.trim()) {
      servers = parseMcpConfigText(input.rawText)
    } else {
      let target = typeof input?.filePath === 'string' && input.filePath.trim() ? input.filePath.trim() : ''
      if (!target) {
        const picked = await dialog.showOpenDialog({
          title: '选择 MCP 配置文件（支持 Codex config.toml / mcp.json / .claude.json）',
          properties: ['openFile'],
          filters: [{ name: 'MCP Config', extensions: ['json', 'toml'] }]
        })
        if (picked.canceled || !picked.filePaths[0]) return { servers: [], message: '已取消' }
        target = picked.filePaths[0]
      }
      servers = importEcosystemMcpFromPath(target)
    }
    return {
      servers,
      message: servers.length ? `已识别 ${servers.length} 个 MCP 服务器` : '未解析到有效的 stdio MCP 服务器配置'
    }
  })
  ipcMain.handle('agent:ecosystem:import-team', async (_e, input?: { filePath?: unknown; rawText?: unknown }) => {
    let members: ReturnType<typeof parseTeamConfigText> = []
    if (typeof input?.rawText === 'string' && input.rawText.trim()) {
      members = parseTeamConfigText(input.rawText)
    } else {
      let target = typeof input?.filePath === 'string' && input.filePath.trim() ? input.filePath.trim() : ''
      if (!target) {
        const picked = await dialog.showOpenDialog({
          title: '选择外部智能体/团队配置或目录（支持 Codex / Claude / 豆包 / DeepSeek）',
          properties: ['openFile', 'openDirectory']
        })
        if (picked.canceled || !picked.filePaths[0]) return { members: [], message: '已取消' }
        target = picked.filePaths[0]
      }
      members = importEcosystemTeamFromPath(target)
    }
    return {
      members,
      message: members.length ? `已导入 ${members.length} 个智能体成员` : '未解析到可导入的智能体定义'
    }
  })
  ipcMain.handle('agent:memory:list', (_e, projectId?: unknown) =>
    listAgentMemory(typeof projectId === 'string' && projectId ? projectId : null)
  )
  ipcMain.handle('agent:memory:catalog', (_e, projectId?: unknown) =>
    getAgentMemoryCatalog(typeof projectId === 'string' && projectId ? projectId : null)
  )
  ipcMain.handle('agent:memory:migrate', (_e, scope: unknown, projectId?: unknown) =>
    migrateAgentMemory(
      scope === 'project' ? 'project' : 'global',
      typeof projectId === 'string' && projectId ? projectId : null
    )
  )
  ipcMain.handle(
    'agent:memory:update-entry',
    (_e, scope: unknown, id: unknown, patch: unknown, projectId?: unknown) =>
      updateAgentMemoryEntry(
        scope === 'project' ? 'project' : 'global',
        typeof id === 'string' ? id : '',
        (patch && typeof patch === 'object' ? patch : {}) as Parameters<typeof updateAgentMemoryEntry>[2],
        typeof projectId === 'string' && projectId ? projectId : null
      )
  )
  ipcMain.handle(
    'agent:memory:archive-entry',
    (_e, scope: unknown, id: unknown, archived: unknown, projectId?: unknown) =>
      archiveAgentMemoryEntry(
        scope === 'project' ? 'project' : 'global',
        typeof id === 'string' ? id : '',
        archived !== false,
        typeof projectId === 'string' && projectId ? projectId : null
      )
  )
  ipcMain.handle(
    'agent:memory:delete-entry',
    (_e, scope: unknown, id: unknown, projectId?: unknown) =>
      deleteAgentMemoryEntry(
        scope === 'project' ? 'project' : 'global',
        typeof id === 'string' ? id : '',
        typeof projectId === 'string' && projectId ? projectId : null
      )
  )
  ipcMain.handle('agent:memory:rebuild-profile', (_e, scope: unknown, projectId?: unknown) =>
    rebuildAgentMemoryProfile(
      scope === 'project' ? 'project' : 'global',
      typeof projectId === 'string' && projectId ? projectId : null
    )
  )
  ipcMain.handle('agent:memory:read-entry', (_e, scope: unknown, id: unknown, projectId?: unknown) =>
    readAgentMemoryEntry(
      scope === 'project' ? 'project' : 'global',
      typeof id === 'string' ? id : '',
      typeof projectId === 'string' && projectId ? projectId : null
    )
  )
  ipcMain.handle('agent:memory:injection', (_e, query: unknown, projectId?: unknown) =>
    previewAgentMemoryInjection(
      typeof query === 'string' ? query : '',
      typeof projectId === 'string' && projectId ? projectId : null
    )
  )
  ipcMain.handle('agent:memory:save', (_e, file: string, content: string) => saveAgentMemory(file, content))
  ipcMain.handle('agent:memory:delete', (_e, file: string) => deleteAgentMemory(file))
  ipcMain.handle('agent:memory:profile:read', (_e, scope: unknown, projectId?: unknown) =>
    readMemoryProfile(scope === 'project' ? 'project' : 'global', typeof projectId === 'string' && projectId ? projectId : null)
  )
  ipcMain.handle('agent:memory:profile:save', (_e, scope: unknown, content: unknown, projectId?: unknown) =>
    saveMemoryProfile(
      scope === 'project' ? 'project' : 'global',
      typeof content === 'string' ? content : '',
      typeof projectId === 'string' && projectId ? projectId : null
    )
  )
  ipcMain.handle('agent:memory:distill', (_e, scope: unknown, projectId?: unknown) =>
    distillAgentMemories(scope === 'project' ? 'project' : 'global', typeof projectId === 'string' && projectId ? projectId : null)
  )
  ipcMain.handle('agent:sessions', () => listAgentSessions())
  ipcMain.handle('agent:project:read', (_e, projectId?: string | null) => readProjectInstructions(projectId))
  ipcMain.handle('agent:project:save', (_e, content: string, projectId?: string | null) =>
    saveProjectInstructions(content, projectId)
  )
  ipcMain.handle('agent:prompt:preview', (_e, task: string, projectId?: string | null) =>
    previewAgentPrompt(task, projectId)
  )
  ipcMain.handle('agent:prompt:default', (_e, template?: AgentConfig['promptTemplate']) =>
    defaultAgentPrompt(template === 'concise' || template === 'detailed' ? template : 'default')
  )
  ipcMain.handle('agent:memory:preview', (_e, query: string, projectId?: unknown) =>
    previewAgentMemory(query, typeof projectId === 'string' && projectId ? projectId : null)
  )
}
