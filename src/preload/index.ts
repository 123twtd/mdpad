import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AppUpdateCheckResult, MdPadApi, WindowState } from '../shared/types'

/**
 * preload 桥接层：安全暴露白名单 API 给渲染进程
 */

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args) as Promise<T>
}

/**
 * 主进程可能在渲染层注册监听之前就推送事件（典型场景：冷启动双击 .md 文件，
 * app:openFile 在 ready-to-show 时发出，而 Vue 组件此时尚未挂载）。
 * 这里在 preload 阶段（早于任何页面脚本）就挂上 ipcRenderer 监听并缓冲事件，
 * 渲染层订阅时立即补发，彻底消除竞态。
 */
function bufferedChannel<T>(channel: string): {
  subscribe: (callback: (payload: T) => void) => () => void
} {
  const pending: T[] = []
  const subscribers = new Set<(payload: T) => void>()

  ipcRenderer.on(channel, (_event, payload: T) => {
    if (subscribers.size === 0) {
      pending.push(payload)
      return
    }
    for (const cb of subscribers) cb(payload)
  })

  return {
    subscribe(callback: (payload: T) => void): () => void {
      subscribers.add(callback)
      while (pending.length > 0) {
        callback(pending.shift() as T)
      }
      return () => {
        subscribers.delete(callback)
      }
    }
  }
}

const openFileChannel = bufferedChannel<string>('app:openFile')
const windowStateChannel = bufferedChannel<WindowState>('window:stateChanged')
const requestCloseChannel = bufferedChannel<void>('window:requestClose')
const categoryChangeChannel = bufferedChannel<void>('category:changed')

/** 内核事件不需要缓冲：渲染层先订阅、再 start，事件不会早到；窗口重载时就当放弃这次运行 */
function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: unknown, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const cspNonce =
  process.argv.find((arg) => arg.startsWith('--mdpad-csp-nonce='))?.slice('--mdpad-csp-nonce='.length) ?? ''

const api: MdPadApi = {
  cspNonce,
  file: {
    open: () => invoke<string[]>('file:open'),
    openPath: (filePath: string) => invoke('file:openPath', filePath),
    save: (params) => invoke('file:save', params),
    saveAs: (content: string, defaultName: string, encoding?, lineEnding?) =>
      invoke<string | null>('file:saveAs', content, defaultName, encoding, lineEnding),
    exists: (filePath: string) => invoke<boolean>('file:exists', filePath),
    stat: (filePath: string) => invoke('file:stat', filePath),
    rename: (filePath: string, nextName: string) => invoke<string>('file:rename', filePath, nextName),
    relocate: (params) => invoke('file:relocate', params)
  },
  office: {
    pdf: (filePath: string) => invoke('office:pdf', filePath),
    read: (filePath: string) => invoke('office:read', filePath)
  },
  export: {
    markdown: (request) => invoke('export:markdown', request),
    bundle: (request) => invoke('export:bundle', request),
    html: (request) => invoke('export:html', request)
  },
  window: {
    minimize: () => invoke('window:minimize'),
    toggleMaximize: () => invoke('window:toggleMaximize'),
    close: () => invoke('window:close'),
    forceClose: () => invoke('window:forceClose'),
    onStateChange: (callback: (state: WindowState) => void) => windowStateChannel.subscribe(callback),
    onRequestClose: (callback: () => void) => requestCloseChannel.subscribe(() => callback())
  },
  shell: {
    showInFolder: (filePath: string) => invoke('shell:showInFolder', filePath),
    openPath: (targetPath: string) => invoke('shell:openPath', targetPath),
    openExternal: (url: string) => invoke('shell:openExternal', url)
  },
  clipboard: {
    writeText: (text: string) => invoke<void>('clipboard:writeText', text)
  },
  image: {
    copy: (src) => invoke('image:copy', src),
    save: (dataUrl, docPath, prefix) => invoke('image:save', dataUrl, docPath, prefix)
  },
  history: {
    list: () => invoke('history:list'),
    add: (entry) => invoke('history:add', entry),
    remove: (filePath: string) => invoke('history:remove', filePath),
    clear: () => invoke('history:clear'),
    togglePin: (filePath: string) => invoke('history:togglePin', filePath),
    searchContent: (query: string, filePaths?: string[]) =>
      invoke('history:searchContent', query, filePaths)
  },
  category: {
    load: () => invoke('category:load'),
    save: (data) => invoke('category:save', data),
    onChange: (callback) => categoryChangeChannel.subscribe(callback)
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (patch) => invoke('settings:set', patch)
  },
  skin: {
    list: () => invoke('skin:list'),
    import: () => invoke('skin:import'),
    importFromPath: (zipPath: string) => invoke('skin:importFromPath', zipPath),
    remove: (id: string) => invoke('skin:remove', id),
    export: (id: string, suggestedName: string) => invoke('skin:export', id, suggestedName),
    template: () => invoke('skin:template')
  },
  app: {
    getVersion: () => invoke<string>('app:getVersion'),
    getDataDir: () => invoke<string>('app:getDataDir'),
    checkUpdate: (force?: boolean) => invoke<AppUpdateCheckResult>('app:checkUpdate', force === true),
    getChangelog: () => invoke<string>('app:getChangelog'),
    // Electron 32+ 移除了 File.path，拖放文件需通过 webUtils 取绝对路径
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    onOpenFile: (callback: (filePath: string) => void) => openFileChannel.subscribe(callback)
  },
  agent: {
    getConfig: () => invoke('agent:config:get'),
    setConfig: (patch) => invoke('agent:config:set', patch),
    probe: () => invoke('agent:config:probe'),
    getBalance: () => invoke('agent:balance'),
    listSkills: () => invoke('agent:skills'),
    pickDirectory: () => invoke<string | null>('agent:pick-dir'),
    grantWriteDir: (dir: string, conversationId?: string | null) =>
      invoke<{ fsWrite: string[]; scope: 'conversation' | 'global' }>('agent:grant:write', dir, conversationId ?? null),
    revokeWriteDir: (dir: string, conversationId?: string | null) =>
      invoke<{ fsWrite: string[]; scope: 'conversation' | 'global' }>('agent:grant:revoke', dir, conversationId ?? null),
    grantCommand: (command: string, conversationId?: string | null) =>
      invoke<{ commands: string[]; scope: 'conversation' | 'global' }>(
        'agent:grant:command',
        command,
        conversationId ?? null
      ),
    revokeCommand: (command: string, conversationId?: string | null) =>
      invoke<{ commands: string[]; scope: 'conversation' | 'global' }>(
        'agent:grant:command:revoke',
        command,
        conversationId ?? null
      ),
    grantOnce: (kind: 'write' | 'command', target: string, conversationId?: string | null) =>
      invoke<{ write: string[]; command: string[] }>('agent:grant:once', kind, target, conversationId ?? null),
    dismissDenial: (conversationId: string, filter: { code?: string; path?: string; command?: string }) =>
      invoke('agent:denial:dismiss', conversationId, filter),
    start: (
      task: string,
      doc?: string,
      projectId?: string | null,
      conversationId?: string | null,
      conversationContext?: string,
      attachments?: import('../shared/types').AgentAttachment[],
      activeDocPath?: string | null,
      overrides?: {
        skills?: string[]
        tools?: string[]
        hostRuntime?: {
          model?: string
          balance?: {
            ok: boolean
            vendor?: string
            total?: number
            currency?: string
            message?: string
          } | null
        }
      }
    ) =>
      invoke(
        'agent:start',
        task,
        doc,
        projectId ?? null,
        conversationId ?? null,
        conversationContext ?? '',
        attachments ?? [],
        activeDocPath ?? null,
        overrides ?? null
      ),
    pickAttachments: () => invoke('agent:attachment:pick'),
    inspectAttachment: (filePath: string) => invoke('agent:attachment:inspect', filePath),
    saveAttachment: (name: string, dataBase64: string) => invoke('agent:attachment:save', name, dataBase64),
    previewAttachment: (file: string) => invoke('agent:attachment:preview', file),
    listWorkspaceFiles: (projectId?: string | null, conversationId?: string | null) =>
      invoke('agent:workspace:files', projectId ?? null, conversationId ?? null),
    listProjects: () => invoke('agent:project:list'),
    createProject: (input) => invoke('agent:project:create', input),
    updateProject: (id, patch) => invoke('agent:project:update', id, patch),
    archiveProject: (id, archived) => invoke('agent:project:archive', id, archived),
    deleteProject: (id, options) => invoke('agent:project:delete', id, options),
    listConversations: (projectId) => invoke('agent:conversation:list', projectId),
    createConversation: (input) => invoke('agent:conversation:create', input),
    readConversation: (id) => invoke('agent:conversation:read', id),
    saveConversation: (id, patch) => invoke('agent:conversation:save', id, patch),
    setConversationOrder: (projectId, draggedId, targetId, position) =>
      invoke('agent:conversation:order', projectId, draggedId, targetId, position),
    deleteConversation: (id) => invoke('agent:conversation:delete', id),
    resolveScope: (projectId, conversationId) => invoke('agent:scope:resolve', projectId, conversationId),
    listVendors: () => invoke('agent:vendor:list'),
    listModels: (profile) => invoke('agent:model:list', profile),
    cancel: (conversationId?: string | null) => invoke<boolean>('agent:cancel', conversationId ?? null),
    updateRuntime: (
      conversationId: string | null,
      update: import('../shared/types').AgentRuntimeUpdate
    ) => invoke<boolean>('agent:runtime', conversationId, update),
    steer: (conversationId: string | null, text: string) =>
      invoke<boolean>('agent:steer', conversationId, text),
    approve: (id: string, allow: boolean, conversationId?: string | null) =>
      invoke<boolean>('agent:approve', id, allow, conversationId ?? null),
    answerQuestion: (
      id: string,
      answer: string,
      conversationId?: string | null,
      selected?: string[]
    ) => invoke<boolean>('agent:question-answer', id, answer, selected ?? [], conversationId ?? null),
    answerUiAction: (
      conversationId: string,
      id: string,
      result: import('../shared/types').AgentUiActionResult
    ) => invoke<boolean>('agent:ui-action-result', conversationId, id, result),
    listTools: (all?: boolean) => invoke('agent:tools', all === true),
    capabilities: () => invoke('agent:capabilities'),
    testModel: (profile) => invoke('agent:model:test', profile),
    testMcp: (server) => invoke('agent:mcp:test', server),
    readSkill: (file: string) => invoke('agent:skill:read', file),
    saveSkill: (file: string, content: string) => invoke('agent:skill:save', file, content),
    deleteSkill: (file: string) => invoke('agent:skill:delete', file),
    importSkill: () => invoke('agent:skill:import'),
    importSkillFolder: () => invoke<number>('agent:skill:import-folder'),
    createSkill: () => invoke<string>('agent:skill:create'),
    addSkillScript: (skillPath: string) => invoke<string>('agent:skill:add-script', skillPath),
    discoverEcosystem: () => invoke('agent:ecosystem:discover'),
    importEcosystemSkills: (sourcePath?: string) => invoke('agent:ecosystem:import-skills', sourcePath),
    importEcosystemMcp: (input?: { filePath?: string; rawText?: string }) =>
      invoke('agent:ecosystem:import-mcp', input),
    importEcosystemTeam: (input?: { filePath?: string; rawText?: string }) =>
      invoke('agent:ecosystem:import-team', input),
    listMemory: (projectId?: string | null) => invoke('agent:memory:list', projectId ?? null),
    memoryCatalog: (projectId?: string | null) => invoke('agent:memory:catalog', projectId ?? null),
    migrateMemory: (scope: 'global' | 'project', projectId?: string | null) =>
      invoke('agent:memory:migrate', scope, projectId ?? null),
    updateMemoryEntry: (
      scope: 'global' | 'project',
      id: string,
      patch: Partial<{
        title: string
        body: string
        category: string
        importance: string
        status: string
        tags: string[]
        source: string[]
      }>,
      projectId?: string | null
    ) => invoke('agent:memory:update-entry', scope, id, patch, projectId ?? null),
    archiveMemoryEntry: (
      scope: 'global' | 'project',
      id: string,
      archived = true,
      projectId?: string | null
    ) => invoke('agent:memory:archive-entry', scope, id, archived, projectId ?? null),
    deleteMemoryEntry: (scope: 'global' | 'project', id: string, projectId?: string | null) =>
      invoke('agent:memory:delete-entry', scope, id, projectId ?? null),
    rebuildMemoryProfile: (scope: 'global' | 'project', projectId?: string | null) =>
      invoke('agent:memory:rebuild-profile', scope, projectId ?? null),
    readMemoryEntry: (scope: 'global' | 'project', id: string, projectId?: string | null) =>
      invoke<string>('agent:memory:read-entry', scope, id, projectId ?? null),
    memoryInjection: (query: string, projectId?: string | null) =>
      invoke('agent:memory:injection', query, projectId ?? null),
    saveMemory: (file: string, content: string) => invoke('agent:memory:save', file, content),
    deleteMemory: (file: string) => invoke('agent:memory:delete', file),
    readMemoryProfile: (scope: 'global' | 'project', projectId?: string | null) =>
      invoke<string>('agent:memory:profile:read', scope, projectId ?? null),
    saveMemoryProfile: (scope: 'global' | 'project', content: string, projectId?: string | null) =>
      invoke<void>('agent:memory:profile:save', scope, content, projectId ?? null),
    distillMemories: (scope: 'global' | 'project', projectId?: string | null) =>
      invoke('agent:memory:distill', scope, projectId ?? null),
    listSessions: () => invoke('agent:sessions'),
    readProjectInstructions: (projectId?: string | null) => invoke('agent:project:read', projectId),
    saveProjectInstructions: (content: string, projectId?: string | null) =>
      invoke('agent:project:save', content, projectId),
    previewPrompt: (task: string, projectId?: string | null) => invoke('agent:prompt:preview', task, projectId),
    defaultPrompt: (template?: 'default' | 'concise' | 'detailed') =>
      invoke<string>('agent:prompt:default', template),
    previewMemory: (query: string, projectId?: string | null) =>
      invoke<string>('agent:memory:preview', query, projectId ?? null),
    onEvent: (callback) => subscribe('agent:event', callback),
    onLog: (callback) => subscribe('agent:log', callback),
    onExit: (callback) => subscribe('agent:exit', callback)
  }
}

contextBridge.exposeInMainWorld('mdpad', api)
