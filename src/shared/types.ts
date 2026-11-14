/** 共享类型定义 */

/** 文本编码 */
export type TextEncoding = 'utf-8' | 'gbk' | 'utf-16le' | 'utf-16be'

/** 启动动画风格 */
export type StartupAnimationVariant = 'signature' | 'focus'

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
  encoding: TextEncoding
  lineEnding: 'CRLF' | 'LF'
  fileCategory: FileCategory
  isModified: boolean
  viewMode: ViewMode
  cursorLine: number
  cursorCol: number
  /** 编辑器纵向滚动位置（用于会话恢复） */
  scrollTop: number
  /** 最近一次从磁盘读取/写入后的 mtime（毫秒），用于外部变更检测 */
  fileMtimeMs?: number
  /** 外部重载令牌：递增后 EditorPane 用新内容重建编辑器状态 */
  reloadToken?: number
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
  /** 侧栏底部历史抽屉展开后的高度（像素，120–420） */
  sidebarHistoryHeight: number
  /** 侧栏底部历史抽屉是否展开 */
  sidebarHistoryOpen: boolean
  windowBounds: { x?: number; y?: number; width: number; height: number }
  maximized: boolean
  maxHistoryItems: number
  /** 关闭含未保存内容的窗口时询问 */
  confirmOnClose: boolean
  /** 自动保存（仅对已存在路径的文件生效） */
  autoSave: boolean
  /** 自动保存延迟（毫秒） */
  autoSaveDelay: number
  /** 启动时恢复上次会话打开的文件 */
  restoreLastSession: boolean
  /** 是否显示开屏动画 */
  startupAnimationEnabled: boolean
  /** 开屏动画风格 */
  startupAnimationVariant: StartupAnimationVariant
  /** 旧版会话字段：仅路径列表（保留用于迁移） */
  lastSessionFiles: string[]
  /** 上次会话打开的标签状态（含未保存缓冲区、光标、视图） */
  lastSessionTabs: SessionTabState[]
  /** 上次会话的活动标签下标 */
  lastActiveTabIndex: number
  /** 粘贴/插入图片时的最大宽度（像素）；0 = 保持原始尺寸 */
  imageMaxWidth: number
  /** 分类树中展开的节点 id；与 categoryExpandInitialized 一起区分“首次使用”和“用户主动全部收起” */
  categoryExpandedIds: string[]
  categoryExpandInitialized: boolean
  /** 历史面板中被用户收起的分组 key */
  historyCollapsedGroups: string[]
  /** 分类面板底部“未分类”区域的高度（像素，120–420） */
  categoryUncategorizedHeight: number
  /** 分栏编辑器的左右比例（百分比，20–80） */
  splitRatio: number
}

/** 会话中的单个标签快照 */
export interface SessionTabState {
  filePath: string | null
  fileName: string
  /** 仅在未保存 / 新文件时写入，避免把大文件全文塞进 settings.json */
  content?: string
  encoding: TextEncoding
  lineEnding: 'CRLF' | 'LF'
  fileCategory: FileCategory
  isModified: boolean
  viewMode: ViewMode
  cursorLine: number
  cursorCol: number
  scrollTop: number
}

/** 窗口状态（用于同步最大化按钮图标） */
export interface WindowState {
  isMaximized: boolean
}

/** 文件读取结果 */
export interface FileReadResult {
  content: string
  encoding: TextEncoding
  lineEnding: 'CRLF' | 'LF'
  size: number
  /** 文件最后修改时间（毫秒），用于外部变更检测 */
  mtimeMs: number
}

/** 文件状态（外部变更检测） */
export interface FileStat {
  exists: boolean
  size: number
  mtimeMs: number
}

/** 文件保存参数 */
export interface FileSaveParams {
  filePath: string
  content: string
  encoding: TextEncoding
  lineEnding: 'CRLF' | 'LF'
}

/** 导出请求：三种导出共用同一份 Markdown 原文 */
export interface ExportRequest {
  content: string
  defaultName: string
  /** 当前文档路径，用于解析相对路径图片 / 附件；未保存的新文档为 null */
  sourcePath: string | null
}

/** 导出结果 */
export interface ExportResult {
  filePath: string
  /** 未能收进导出包或未能内嵌的资源提示 */
  warnings: string[]
  /** 图片 / 附件的实际数量 */
  assetCount: number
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
    open: () => Promise<string[]>
    openPath: (filePath: string) => Promise<FileReadResult>
    save: (params: FileSaveParams) => Promise<void>
    saveAs: (
      content: string,
      defaultName: string,
      encoding?: TextEncoding,
      lineEnding?: 'CRLF' | 'LF'
    ) => Promise<string | null>
    exists: (filePath: string) => Promise<boolean>
    stat: (filePath: string) => Promise<FileStat>
  }
  /** 导出：单文件 Markdown / 资料包 ZIP / 单文件 HTML */
  export: {
    markdown: (request: ExportRequest) => Promise<ExportResult | null>
    bundle: (request: ExportRequest) => Promise<ExportResult | null>
    html: (request: ExportRequest) => Promise<ExportResult | null>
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
    /** 用系统默认浏览器打开 http / https / mailto 链接 */
    openExternal: (url: string) => Promise<void>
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
