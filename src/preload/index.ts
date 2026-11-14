import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { MdPadApi, WindowState } from '../shared/types'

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

const api: MdPadApi = {
  file: {
    open: () => invoke<string[]>('file:open'),
    openPath: (filePath: string) => invoke('file:openPath', filePath),
    save: (params) => invoke('file:save', params),
    saveAs: (content: string, defaultName: string, encoding?, lineEnding?) =>
      invoke<string | null>('file:saveAs', content, defaultName, encoding, lineEnding),
    exists: (filePath: string) => invoke<boolean>('file:exists', filePath),
    stat: (filePath: string) => invoke('file:stat', filePath)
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
  history: {
    list: () => invoke('history:list'),
    add: (entry) => invoke('history:add', entry),
    remove: (filePath: string) => invoke('history:remove', filePath),
    clear: () => invoke('history:clear'),
    togglePin: (filePath: string) => invoke('history:togglePin', filePath)
  },
  category: {
    load: () => invoke('category:load'),
    save: (data) => invoke('category:save', data)
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (patch) => invoke('settings:set', patch)
  },
  app: {
    getVersion: () => invoke<string>('app:getVersion'),
    getDataDir: () => invoke<string>('app:getDataDir'),
    // Electron 32+ 移除了 File.path，拖放文件需通过 webUtils 取绝对路径
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    onOpenFile: (callback: (filePath: string) => void) => openFileChannel.subscribe(callback)
  }
}

contextBridge.exposeInMainWorld('mdpad', api)
