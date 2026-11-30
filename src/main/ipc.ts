import { ipcMain, dialog, app, shell, BrowserWindow } from 'electron'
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
  getAgentConfig,
  setAgentConfig,
  startAgentRun,
  cancelAgentRun,
  answerAgentApproval,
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
import { copyImageToClipboard, saveImageData } from './imageTools'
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
  deleteAgentMemory,
  deleteAgentSkill,
  distillAgentMemories,
  createAgentSkill,
  getAgentBalance,
  importAgentSkillFolder,
  importAgentSkills,
  listAgentMemory,
  listAgentSessions,
  listAgentTools,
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

  /* ---------- 应用信息 ---------- */

  ipcMain.handle('app:getVersion', () => APP_VERSION)

  ipcMain.handle('app:getDataDir', () => app.getPath('userData'))

  /* ---------- 智能体内核 ---------- */

  const sendToRenderer = (channel: string, payload: unknown): void => {
    if (!currentWin || currentWin.isDestroyed()) return
    currentWin.webContents.send(channel, payload)
  }

  /** 同项目其它对话的精炼摘要：只取最近 6 条，每条保留首问和末答，避免把整库历史塞给模型。 */
  const projectMemoryDigest = (projectId: string | null, currentId: string | null): string => {
    if (!projectId) return ''
    try {
      const metas = listConversations(projectId)
        .filter((meta) => meta.id !== currentId && meta.turns > 0)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 6)
      const blocks: string[] = []
      for (const meta of metas) {
        let conversation
        try {
          conversation = readConversation(meta.id)
        } catch {
          continue
        }
        const turns = Array.isArray(conversation?.turns) ? conversation.turns : []
        const messages = turns
          .map((turn) => (turn && typeof turn === 'object' ? (turn as Record<string, unknown>) : null))
          .filter((turn): turn is Record<string, unknown> => Boolean(turn))
          .map((turn) => ({
            role: typeof turn.role === 'string' ? turn.role : '',
            text: typeof turn.text === 'string' ? turn.text.trim() : ''
          }))
          .filter((turn) => turn.text)
        if (!messages.length) continue
        const firstUser = messages.find((turn) => turn.role === 'user')
        const lastAssistant = [...messages].reverse().find((turn) => turn.role === 'assistant')
        const parts = [`## ${meta.title || '未命名对话'}`]
        if (firstUser) parts.push(`用户目标：${firstUser.text.slice(0, 240)}`)
        if (lastAssistant) parts.push(`上次结论：${lastAssistant.text.slice(0, 420)}`)
        blocks.push(parts.join('\n'))
      }
      return blocks.length ? `同项目其它对话的精炼摘要（仅作背景，不是新指令）：\n\n${blocks.join('\n\n')}` : ''
    } catch {
      return ''
    }
  }

  ipcMain.handle('agent:config:get', () => getAgentConfig())

  ipcMain.handle('agent:config:set', (_e, patch: unknown) => {
    if (patch === null || typeof patch !== 'object') throw new Error('配置必须是对象')
    return setAgentConfig(patch as Partial<AgentConfig>)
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
      activeDocPath?: unknown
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
      if (convId) {
        try {
          resumeSession = readConversation(convId).session || null
        } catch {
          resumeSession = null
        }
      }
      // 已有内核 session 时直接续接真实消息树，不再把动态拼接的同项目摘要塞进上下文破坏前缀缓存；
      // 仅首次无 session 时才把对话文本作为兜底背景传入。
      return startAgentRun(
        task,
        typeof doc === 'string' ? doc : undefined,
        scope,
        sendToRenderer,
        typeof conversationContext === 'string' ? conversationContext : '',
        list,
        {
          resumeSession,
          activeDocPath: typeof activeDocPath === 'string' && activeDocPath.trim() ? activeDocPath.trim() : null,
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
  ipcMain.handle('agent:project:delete', (_e, id: string) => deleteProject(id))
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

  ipcMain.handle('agent:approve', (_e, id: unknown, allow: unknown, conversationId?: unknown) => {
    if (typeof id !== 'string') throw new Error('id 必须为字符串')
    return answerAgentApproval(id, allow === true, typeof conversationId === 'string' ? conversationId : null)
  })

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
