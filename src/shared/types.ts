/** 共享类型定义 */

/** 视图模式 */
export type ViewMode = 'edit' | 'preview' | 'split'

/** 文件类型分类 */
export type FileCategory =
  | 'markdown'
  | 'json'
  | 'yaml'
  | 'xml'
  | 'html'
  | 'css'
  | 'javascript'
  | 'typescript'
  | 'python'
  | 'text'
  | 'other'

/** 打开的标签页 */
export interface TabInfo {
  id: string
  filePath: string | null   // null = 未保存的新文件
  fileName: string
  content: string
  originalContent: string   // 用于判断是否修改
  encoding: 'utf-8' | 'gbk'
  lineEnding: 'CRLF' | 'LF'
  fileCategory: FileCategory
  isModified: boolean
  viewMode: ViewMode
  cursorLine: number
  cursorCol: number
}

/** 历史记录条目 */
export interface HistoryEntry {
  filePath: string
  fileName: string
  fileSize: number
  lastOpened: string        // ISO 时间
  fileCategory: FileCategory
  pinned: boolean
  openCount: number         // 累计打开次数
  exists: boolean           // 磁盘文件是否仍存在（读取时实时计算）
}

/** 虚拟分类节点 */
export interface CategoryNode {
  id: string
  name: string
  children: CategoryNode[]
  filePaths: string[]       // 引用的文件路径列表
}

/** 应用设置 */
export interface AppSettings {
  theme: 'light' | 'dark' | 'system'
  defaultViewMode: ViewMode
  fontSize: number
  fontFamily: string
  tabSize: number
  wordWrap: boolean
  showLineNumbers: boolean
  sidebarVisible: boolean
  sidebarWidth: number
  sidebarTab: 'history' | 'category'
  windowBounds: { x?: number; y?: number; width: number; height: number }
  maximized: boolean
  recentFiles: string[]     // 最近文件路径列表（快速访问）
  maxHistoryItems: number
  associatedExtensions: string[]
  /** 关闭含未保存内容的窗口时询问 */
  confirmOnClose: boolean
  /** 自动保存（仅对已存在路径的文件生效） */
  autoSave: boolean
  /** 自动保存延迟（毫秒） */
  autoSaveDelay: number
  /** 启动时恢复上次会话打开的文件 */
  restoreLastSession: boolean
  /** 上次会话打开的文件路径 */
  lastSessionFiles: string[]
  /** 粘贴/插入图片时的最大宽度（像素）；0 = 保持原始尺寸 */
  imageMaxWidth: number
}

/** 窗口状态（用于同步最大化按钮图标） */
export interface WindowState {
  isMaximized: boolean
}

/** 文件读取结果 */
export interface FileReadResult {
  content: string
  encoding: 'utf-8' | 'gbk'
  lineEnding: 'CRLF' | 'LF'
  size: number
}

/** 文件保存参数 */
export interface FileSaveParams {
  filePath: string
  content: string
  encoding: 'utf-8' | 'gbk'
  lineEnding: 'CRLF' | 'LF'
}

/** 分类数据 */
export interface CategoryData {
  roots: CategoryNode[]
}

/** 历史数据 */
export interface HistoryData {
  entries: HistoryEntry[]
}

/** MdPad API（preload 暴露给渲染进程的接口） */
export interface MdPadApi {
  file: {
    open: () => Promise<string | null>
    openPath: (filePath: string) => Promise<FileReadResult>
    save: (params: FileSaveParams) => Promise<void>
    saveAs: (content: string, defaultName: string) => Promise<string | null>
    readDir: (dirPath: string) => Promise<string[]>
    exists: (filePath: string) => Promise<boolean>
  }
  window: {
    minimize: () => Promise<void>
    toggleMaximize: () => Promise<void>
    close: () => Promise<void>
    /** 渲染进程确认完毕后强制关闭窗口（跳过 close 事件询问） */
    forceClose: () => Promise<void>
    /** 监听窗口最大化状态变化 */
    onStateChange: (callback: (state: WindowState) => void) => () => void
    /** 主进程请求关闭窗口（Alt+F4 / 任务栏关闭），渲染进程需回应 forceClose */
    onRequestClose: (callback: () => void) => () => void
  }
  shell: {
    /** 在资源管理器中显示文件 */
    showInFolder: (filePath: string) => Promise<void>
    /** 用系统默认程序打开路径（文件或目录） */
    openPath: (targetPath: string) => Promise<void>
  }
  history: {
    list: () => Promise<HistoryEntry[]>
    add: (entry: Omit<HistoryEntry, 'lastOpened' | 'pinned' | 'openCount' | 'exists'>) => Promise<void>
    remove: (filePath: string) => Promise<void>
    clear: () => Promise<void>
    togglePin: (filePath: string) => Promise<void>
  }
  category: {
    load: () => Promise<CategoryData>
    save: (data: CategoryData) => Promise<void>
  }
  settings: {
    get: () => Promise<AppSettings>
    set: (patch: Partial<AppSettings>) => Promise<AppSettings>
  }
  app: {
    getVersion: () => Promise<string>
    getDataDir: () => Promise<string>
    /** 获取拖放文件的绝对路径（Electron 32+ 已移除 File.path） */
    getPathForFile: (file: File) => string
    onOpenFile: (callback: (filePath: string) => void) => () => void
  }
}
