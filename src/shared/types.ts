/** 共享类型定义 */

/** 文本编码 */
export type TextEncoding = 'utf-8' | 'gbk' | 'utf-16le' | 'utf-16be'

/** 启动动画风格 */
export type StartupAnimationVariant = 'signature' | 'focus'

/** 视图模式 */
export type ViewMode = 'edit' | 'preview' | 'split'

/** 侧栏两个主模块的上下顺序 */
export type SidebarModuleOrder = 'category-history' | 'history-category'

/** 粘贴/拖放图片时的存储方式 */
export type ImageStorageMode = 'embed' | 'assets'

/** 粘贴/拖放图片时的压缩编码格式 */
export type ImageEmbedFormat = 'webp' | 'png'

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
  /** 文件系统身份（卷 + inode + 创建时间），用于外部移动后重新定位 */
  fileIdentity?: string
  /** 最近一次从磁盘读取/写入后的字节数 */
  fileSize?: number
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

/** 检索结果的呈现方式；三种模式共用同一份命中结果 */
export type SearchResultMode = 'category' | 'split' | 'mixed'

/** 窗口内悬浮组件的位置与状态 */
export interface FloatingPanelState {
  id: string
  open: boolean
  x: number
  y: number
  width: number
  height: number
  /** 停靠边；none 表示自由悬浮 */
  dock: 'left' | 'right' | 'top' | 'bottom' | 'none'
  /** 是否嵌入编辑区布局；false 时按 dock 侧贴边悬浮 */
  docked: boolean
  collapsed: boolean
}

/** 深色模式下的配色方案 */
export type DarkPalette =
  | 'mist'
  | 'graphite'
  | 'midnight'
  | 'warm'
  | 'void'
  | 'starship'
  | 'gothic'
  | 'synth'
  | 'cyber'
  | 'terminal'
  | 'minimal-void'
  | 'cream-soft'
  | 'editorial'
  | 'newsprint'
  | 'blueprint'
  | 'ink-wash'

/** 程序图标变体：设置页可切换；e 为默认（米白衬线 M） */
export type AppIconVariant = 'a' | 'b' | 'c' | 'd' | 'e' | 'f'

/** 应用设置 */
export interface AppSettings {
  theme: 'light' | 'dark' | 'system'
  /** 程序与窗口图标变体 */
  appIcon: AppIconVariant
  /** 深色模式配色；浅色模式保持不变 */
  darkPalette: DarkPalette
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
  /** 侧栏顶部 AI 对话区展开后的高度（像素，160–520） */
  sidebarAiHeight: number
  /** 历史记录模块是否展开 */
  sidebarHistoryOpen: boolean
  /** 分类模块是否展开 */
  sidebarCategoryOpen: boolean
  /** AI 项目 / 对话模块是否展开 */
  sidebarAiOpen: boolean
  /** 分类与历史记录谁在上方 */
  sidebarModuleOrder: SidebarModuleOrder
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
  /** 已看过功能导引的版本；空字符串表示从未看过 */
  onboardingSeenVersion: string
  /** 旧版会话字段：仅路径列表（保留用于迁移） */
  lastSessionFiles: string[]
  /** 上次会话打开的标签状态（含未保存缓冲区、光标、视图） */
  lastSessionTabs: SessionTabState[]
  /** 上次会话的活动标签下标 */
  lastActiveTabIndex: number
  /** 粘贴/插入图片时的最大宽度（像素）；0 = 保持原始尺寸 */
  imageMaxWidth: number
  /** 粘贴/插入图片时的存储方式：embed = Base64 内嵌单文件；assets = 存到同目录 assets/ */
  imageStorageMode: ImageStorageMode
  /** 粘贴/插入图片时的压缩编码格式（JPEG 原图仍保留 JPEG） */
  imageEmbedFormat: ImageEmbedFormat
  /** 分类树中展开的节点 id；与 categoryExpandInitialized 一起区分“首次使用”和“用户主动全部收起” */
  categoryExpandedIds: string[]
  categoryExpandInitialized: boolean
  /** 历史面板中被用户收起的分组 key */
  historyCollapsedGroups: string[]
  /** 检索结果的呈现方式：分类切换 / 分割显示 / 混合排序 */
  searchResultMode: SearchResultMode
  /** 分类面板底部“未分类”区域的高度（像素，120–420） */
  categoryUncategorizedHeight: number
  /** 是否在分类树底部显示「未分类」（历史中未归类的文件）；默认 false，知识库只收录手动归类的文件 */
  showUncategorizedFiles: boolean
  /** AI 对话里的思考/过程/工具默认展开；false 时默认折叠，仍可单条手动展开 */
  aiActivityDefaultExpanded: boolean
  /** 分栏编辑器的左右比例（百分比，20–80） */
  splitRatio: number
  /** 分栏方向：左右并排 / 上下分栏 */
  splitDirection: 'horizontal' | 'vertical'
  /** 分栏顺序：编辑区在前 / 预览区在前，用于交换左右或上下 */
  splitOrder: 'editor-first' | 'preview-first'
  /** 窗口内悬浮组件；当前默认一个空容器，后续可扩展为多个 */
  floatingPanels: FloatingPanelState[]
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
  /** 文件系统身份：下次启动时若发现文件被移动，可据此找回 */
  fileIdentity?: string
  /** 文件字节数：跨卷移动后按名称 + 大小时使用 */
  fileSize?: number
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
  /** 文件系统身份（卷 + inode + 创建时间），用于外部移动后重新定位 */
  identity: string
}

/** 文件状态（外部变更检测） */
export interface FileStat {
  exists: boolean
  size: number
  mtimeMs: number
  /** 文件系统身份；文件不存在时为空 */
  identity?: string
}

/** 外部移动后重新定位文件 */
export interface FileRelocateParams {
  oldPath: string
  fileName: string
  /** 旧文件身份；有值时优先按身份匹配，避免同名文件误认 */
  identity?: string
  /** 旧文件字节数，用于跨卷移动时按名称 + 大小兜底 */
  size?: number
  /** 旧文件修改时间，用于跨卷移动时校验 */
  mtimeMs?: number
}

export interface FileRelocateResult {
  path: string
  size: number
  mtimeMs: number
  identity: string
  matchedBy: 'identity' | 'name'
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
  /** 当前 Tab 宽度；HTML 导出据此解析行首缩进，旧调用方可省略 */
  tabSize?: number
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

/** 历史记录的正文命中：只返回命中行附近的短摘录，不回传全文 */
export interface HistoryContentHit {
  filePath: string
  fileName: string
  /** 1-based 行号 */
  line: number
  excerpt: string
}

/* ---------- 智能体内核（agent-kernel）宿主契约 ---------- */

/**
 * 内核运行配置。刻意与 AppSettings 分开：它属于“外部进程的运行环境”，
 * 混进 settings.json 会让主题 / 编辑器设置的迁移与它互相牵制。
 */
export interface AgentModelProfile {
  id: string
  name: string
  /** 厂商：内置预设 id（deepseek/openai/...）或 custom */
  vendor: string
  baseUrl: string
  model: string
  /** 同一供应商保存的多个模型；model 是当前选中的一个 */
  models?: string[]
  /** `/models` 返回的 input_modalities 含 image 的模型名；按列表判断，不靠固定编号 */
  visionModels?: string[]
  apiKey: string
  temperature: number
  maxTokens: number
  /** 0=自动/关闭，1..4=由低到高；内核按厂商映射成实际请求参数 */
  reasoningEffort: number
  /** 该模型能否接收 image_url；关闭时图片只登记路径，不发送像素 */
  vision: boolean
  /** JSON 对象文本，随请求发送；不进入日志 */
  headers: string
}

/** 内置厂商预设；custom 允许手填地址与模型 */
export interface AgentVendor {
  id: string
  name: string
  baseUrl: string
  /** 模型列表端点是否可用（OpenAI 兼容 /models） */
  listable: boolean
  note?: string
}

/** 项目：一组真实目录，AI 在这些目录里读写 */
export interface AgentProject {
  id: string
  name: string
  paths: string[]
  /** 归档后默认项目列收起，但名称、目录、对话和运行能力都保留 */
  archivedAt?: number | null
  /** 从分类创建项目时生成的文件索引；默认工作区之外只额外放行这些文件 */
  categoryId?: string | null
  fileIndex?: string[]
  createdAt: number
  updatedAt: number
}

/** 对话元数据；正文按需单独读，避免项目列表把历史全拖进内存 */
export interface AgentConversationMeta {
  id: string
  /** null 表示普通对话（没有项目） */
  projectId: string | null
  title: string
  createdAt: number
  updatedAt: number
  /** 手动排序值，升序；点击对话只更新 updatedAt，不改变 order */
  order: number
  turns: number
  session: string | null
}

export interface AgentConversation extends Omit<AgentConversationMeta, 'turns'> {
  turns: unknown[]
}

/** 一次运行落在哪个项目 / 对话 / 目录集合 */
export interface AgentRunScope {
  projectId: string | null
  projectName: string | null
  conversationId: string | null
  workspace: string
  extraRoots: string[]
  /** 分类项目额外放行的精确文件：位于所有根之外，但被分类索引引用 */
  files: string[]
}

export interface AgentMcpServer {
  id: string
  name: string
  command: string
  args: string
  env: string
  enabled: boolean
}

export interface AgentToolInfo {
  name: string
  description: string
  permission: string
  category?: string
  parameters: Record<string, unknown>
  source: 'builtin' | 'mcp'
  enabled: boolean
}

export interface AgentMemoryItem {
  path: string
  name: string
  content: string
  modifiedAt: number
  scope?: 'global' | 'project'
}

/** 随消息带入的文件；图片只登记路径，文本文件由主进程读取后作为资料上下文 */
export interface AgentAttachment {
  path: string
  name: string
  kind: 'text' | 'image' | 'binary'
  size?: number
}

/** @ 选择器列出的工作区文件 */
export interface AgentWorkspaceFile {
  path: string
  relative: string
  name: string
  kind: 'text' | 'image' | 'binary'
  size: number
  source?: 'workspace' | 'history' | 'recent' | 'direct'
}

export interface AgentUiActionRequest {
  id: string
  conversationId: string
  action: string
  arguments: Record<string, unknown>
}

export interface AgentUiActionResult {
  ok: boolean
  content?: string
  error?: string
}

export interface AgentSessionItem {
  id: string
  path: string
  title: string
  updatedAt: number
  status: string
}

export interface AgentTeamMember {
  id: string
  name: string
  description: string
  systemPrompt: string
  tools: string[]
  maxSteps: number
  enabled: boolean
  modelKey?: string
  reasoningEffort?: number
  runner?: 'builtin' | 'cli'
  cliCommand?: string
  cliArgs?: string
  cliTimeoutS?: number
}

export type WebSearchProvider = 'auto' | 'deepseek' | 'deepseek_api' | 'custom'

export type WebFetchProvider = 'local' | 'jina'

export interface EcosystemSource {
  kind: 'skills' | 'mcp' | 'team'
  ecosystem: string
  label: string
  path: string
  countHint?: number
}

export interface AgentConfig {
  /** Python 解释器；空字符串表示 PATH 中的 python */
  pythonPath: string
  /** agent-kernel 工程根目录（其下必须有 agent_kernel 包） */
  kernelRoot: string
  /** 内核工具实际读写的目录 */
  workspaceRoot: string
  /** 会话 / 审计 / 知识库根目录；空表示 <userData>/agent-kernel */
  dataDir: string
  /** 演示模式：不调用真实模型 */
  demo: boolean
  /** OpenAI 兼容接口的 baseURL；空表示内核默认值 */
  baseUrl: string
  /** 模型名称；空表示内核默认值 */
  model: string
  /** API Key；只存在本机 agent.json，随运行注入环境变量，不进日志 */
  apiKey: string
  /** 授权内核写文件 */
  allowWrite: boolean
  /** 授权白名单命令 */
  allowShell: boolean
  /** 授权操控 MdPad 界面（打开/切换选项卡、展开分类、切换视图等），独立于文件写权限 */
  allowUi?: boolean
  /** 允许内核派发并行子任务 */
  delegate: boolean
  /** 自定义智能体团队成员 */
  teamMembers?: AgentTeamMember[]
  /** 单次运行最大步数（1–24） */
  maxSteps: number
  /** 单次运行总时长上限（秒），0 表示不限 */
  maxSeconds: number
  /** 内核单轮会话预算（tokens，按字符粗略估算）；不是模型原生上下文窗口 */
  maxContextTokens?: number
  /** 模型配置库；baseUrl/model/apiKey 是当前配置的兼容镜像 */
  profiles: AgentModelProfile[]
  activeProfileId: string
  /** 配置迁移版本；2 = 已按“模型是否原生读图”校正 DeepSeek 的 vision 默认值 */
  visionSchema?: number
  /** 步数上限迁移版本；1 = 已把旧默认的 8 步提升到 20 步 */
  limitSchema?: number
  /** 追加到内核稳定指令后的用户系统提示词 */
  systemPrompt: string
  promptTemplate: 'default' | 'concise' | 'detailed'
  memoryRead: boolean
  memoryWrite: boolean
  compaction: boolean
  compactKeepRatio: number
  compactReserveRatio: number
  /** 空数组 = 全部启用；否则只装配列出的技能 */
  enabledSkills: string[]
  /** 空数组 = 不限制 */
  allowedTools: string[]
  disabledTools: string[]
  /** 即使全权模式也要求逐项审批的工具 */
  approvalTools: string[]
  /** 额外的命令白名单（首命令名），内核原有安全规则仍生效 */
  shellAllowlist: string[]
  mcpServers: AgentMcpServer[]
  /** 保存 JSONL 轨迹到数据目录，而非用户工作区 */
  traceEnabled: boolean
  /** 续接内核会话；空字符串表示新会话 */
  resumeSession: string
  /** 新计划首次出现时请求批准 */
  planApproval: boolean
  /** 联网能力与提供方配置 */
  allowWeb?: boolean
  webSearchProvider?: WebSearchProvider
  webFetchProvider?: WebFetchProvider
  webSearchApiKey?: string
  webSearchBaseUrl?: string
  webAllowPrivateNetwork?: boolean
  /** 子智能体与并行执行控制 */
  subagentMaxDepth?: number
  subagentMaxWidth?: number
  subagentAllowModelSelect?: boolean
  subagentAllowedModels?: string[]
  maxParallelTools?: number
  /** 后台自动记忆提炼沉淀 */
  memoryAutoDistill?: boolean
  memoryAutoDistillInterval?: number
  /** 文件行级 Diff 审查（红删绿增、逐段 Yes/No 与快捷键一键接受） */
  fileReviewMode?: boolean
}

/** 内核 stdout 的一行事件：event 决定其余字段，宿主按需读取 */
export interface AgentEvent {
  event: string
  conversationId?: string
  [key: string]: unknown
}

/** 内核 stderr 的一行（事件流之外的警告 / 崩溃栈） */
export interface AgentLog {
  level: 'warn'
  text: string
  conversationId?: string
}

/** `result` 行 / `--json` 的同构结果载荷 */
export interface AgentResultPayload {
  ok: boolean
  final_text: string
  steps: number
  run_id: string
  stopped_reason: string | null
  resumed: string | null
  phases: string[]
  session: string | null
  session_path: string | null
  memory_path: string | null
  plan: { total?: number; done?: number; steps?: { title?: string; status?: string }[] } | null
  duration_s?: number | null
  usage: AgentUsage | null
  child_usage: AgentUsage | null
  cost_usd: number | null
  trace: string | null
}

export interface AgentUsage {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  calls?: number
  cached_tokens?: number
  cache_hit_rate?: number
}

/** 内核子进程退出：spawn_failed 表示进程没起来（Python 路径错 / 未安装） */
export interface AgentExit {
  code: number | null
  signal: string | null
  durationMs: number
  reason: 'exit' | 'spawn_failed'
  message?: string
  conversationId?: string
}

/** 技能包：只暴露元数据，正文与脚本由内核按需读取或执行（STANDARD S6/X1） */
export interface AgentSkill {
  name: string
  path: string
  bytes: number
  /** 首行或 frontmatter 的 description，仅用于展示与提示元数据 */
  description: string
  enabled: boolean
  /** package 表示包含 scripts/ 等可执行资源的技能包目录；prompt 表示纯文档说明型技能 */
  kind?: 'prompt' | 'package'
  /** 技能包内发现的可执行脚本列表（如 scripts/convert.py） */
  scripts?: string[]
}

/** 运行环境自检结果 */
export interface AgentProbeResult {
  ok: boolean
  pythonVersion?: string
  packageVersion?: string
  message: string
}

/** 模型账户余额；DeepSeek/Kimi 有余额接口，智谱国内站只提供后台页面 */
export interface AgentBalance {
  ok: boolean
  vendor: string
  currency?: string
  total?: number
  granted?: number
  toppedUp?: number
  /** 厂商没有公开余额 API 时，给用户一个可点击的后台入口 */
  consoleUrl?: string
  message: string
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
    /** 重命名磁盘文件；返回新路径，目标已存在 / 名称非法时抛错 */
    rename: (filePath: string, nextName: string) => Promise<string>
    /** 外部移动后按文件身份 / 名称 + 大小重新定位；找不到返回 null */
    relocate: (params: FileRelocateParams) => Promise<FileRelocateResult | null>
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
  /** 图片：复制位图到系统剪贴板、保存裁剪/缩放结果 */
  image: {
    /** src 支持 file:// / 本地绝对路径 / data URI；离线或读不到时 ok=false */
    copy: (src: string) => Promise<{ ok: boolean; message: string }>
    /** 把 data URL 存成文档同目录 assets/ 下的 PNG，返回可写进 Markdown 的相对路径 */
    save: (
      dataUrl: string,
      docPath: string,
      prefix?: string
    ) => Promise<{ ok: boolean; path?: string; message: string }>
  }
  history: {
    list: () => Promise<HistoryEntry[]>
    add: (entry: Omit<HistoryEntry, 'lastOpened' | 'pinned' | 'openCount' | 'exists'>) => Promise<void>
    remove: (filePath: string) => Promise<void>
    clear: () => Promise<void>
    togglePin: (filePath: string) => Promise<void>
    /** 在历史文件 / 指定文件里检索正文；主进程读取，渲染层只拿短摘录 */
    searchContent: (query: string, filePaths?: string[]) => Promise<HistoryContentHit[]>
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
  /** 智能体内核：单任务、事件流、可停止 */
  agent: {
    getConfig: () => Promise<AgentConfig>
    setConfig: (patch: Partial<AgentConfig>) => Promise<AgentConfig>
    /** 自检 Python 与 agent_kernel 包是否可用 */
    probe: () => Promise<AgentProbeResult>
    /** 查询当前模型账户余额（DeepSeek）；其他厂商返回可读原因 */
    getBalance: () => Promise<AgentBalance>
    pickDirectory: () => Promise<string | null>
    /** 任务与可选文档；技能、项目约定、环境由内核装配，宿主不拼提示 */
    start: (
      task: string,
      doc?: string,
      projectId?: string | null,
      conversationId?: string | null,
      conversationContext?: string,
      attachments?: AgentAttachment[],
      activeDocPath?: string | null
    ) => Promise<void>
    /** 系统文件选择器：一次选择多个附件 */
    pickAttachments: () => Promise<AgentAttachment[]>
    /** 按绝对路径校验并生成附件描述（供 @+绝对路径 直接带入使用） */
    inspectAttachment: (filePath: string) => Promise<AgentAttachment>
    /** 粘贴的图片 / 内存文件落盘，返回可供内核读取的路径 */
    saveAttachment: (name: string, dataBase64: string) => Promise<AgentAttachment>
    /** 点击图片附件时取 data URL 做预览；非图片请用 shell.openPath */
    previewAttachment: (filePath: string) => Promise<string>
    /** @ 选择器：列出当前工作区可带入的文件 */
    listWorkspaceFiles: (projectId?: string | null, conversationId?: string | null) => Promise<AgentWorkspaceFile[]>
    /** 项目：一个项目可以挂多个目录 */
    listProjects: () => Promise<AgentProject[]>
    createProject: (input: {
      name?: string
      paths: string[]
      categoryId?: string | null
      fileIndex?: string[]
    }) => Promise<AgentProject>
    updateProject: (id: string, patch: { name?: string; paths?: string[]; fileIndex?: string[] }) => Promise<AgentProject>
    archiveProject: (id: string, archived: boolean) => Promise<AgentProject>
    deleteProject: (id: string) => Promise<void>
    /** 对话：projectId=null 表示普通对话，历史存应用数据目录 */
    listConversations: (projectId?: string | null) => Promise<AgentConversationMeta[]>
    createConversation: (input: { projectId?: string | null; title?: string }) => Promise<AgentConversationMeta>
    readConversation: (id: string) => Promise<AgentConversation>
    saveConversation: (
      id: string,
      patch: { title?: string; turns?: unknown[]; session?: string | null }
    ) => Promise<AgentConversationMeta>
    deleteConversation: (id: string) => Promise<void>
    /** 只改手动顺序，不更新 updatedAt；同项目校验在主进程做 */
    setConversationOrder: (
      projectId: string | null,
      draggedId: string,
      targetId: string,
      position: 'before' | 'after'
    ) => Promise<AgentConversationMeta[]>
    resolveScope: (projectId: string | null, conversationId?: string | null) => Promise<AgentRunScope>
    /** 内置厂商预设 */
    listVendors: () => Promise<AgentVendor[]>
    /** 用这个 profile 的地址与 Key 拉取 /models；失败返回空列表与原因 */
    listModels: (profile: AgentModelProfile) => Promise<{
      ok: boolean
      models: string[]
      visionModels: string[]
      message: string
    }>
    /** 扫描技能包目录（workspace/skills 与 userData/skills） */
    listSkills: () => Promise<AgentSkill[]>
    /** 写 stdin 的 cancel 命令；返回是否真的发出了请求 */
    cancel: (conversationId?: string | null) => Promise<boolean>
    /** 审批卡答复：allow=true 对应 Codex 的 accept（Enter），false 对应 reject（Esc） */
    approve: (id: string, allow: boolean, conversationId?: string | null) => Promise<boolean>
    /** 回答内核发出的 UI 操控请求 */
    answerUiAction: (conversationId: string, id: string, result: AgentUiActionResult) => Promise<boolean>
    listTools: (all?: boolean) => Promise<AgentToolInfo[]>
    testModel: (profile: AgentModelProfile) => Promise<AgentProbeResult>
    testMcp: (server: AgentMcpServer) => Promise<{ ok: boolean; message: string; tools: string[] }>
    readSkill: (path: string) => Promise<string>
    saveSkill: (path: string, content: string) => Promise<void>
    deleteSkill: (path: string) => Promise<void>
    importSkill: () => Promise<number>
    importSkillFolder: () => Promise<number>
    createSkill: () => Promise<string>
    discoverEcosystem: () => Promise<EcosystemSource[]>
    importEcosystemSkills: (sourcePath?: string) => Promise<{ count: number; message: string }>
    importEcosystemMcp: (input?: {
      filePath?: string
      rawText?: string
    }) => Promise<{ servers: AgentMcpServer[]; message: string }>
    importEcosystemTeam: (input?: {
      filePath?: string
      rawText?: string
    }) => Promise<{ members: AgentTeamMember[]; message: string }>
    listMemory: (projectId?: string | null) => Promise<AgentMemoryItem[]>
    saveMemory: (path: string, content: string) => Promise<void>
    deleteMemory: (path: string) => Promise<void>
    readMemoryProfile: (scope: 'global' | 'project', projectId?: string | null) => Promise<string>
    saveMemoryProfile: (scope: 'global' | 'project', content: string, projectId?: string | null) => Promise<void>
    distillMemories: (
      scope: 'global' | 'project',
      projectId?: string | null
    ) => Promise<{ ok: boolean; message: string; content?: string }>
    listSessions: () => Promise<AgentSessionItem[]>
    readProjectInstructions: (projectId?: string | null) => Promise<string>
    saveProjectInstructions: (content: string, projectId?: string | null) => Promise<void>
    previewPrompt: (task: string, projectId?: string | null) => Promise<string>
    defaultPrompt: (template?: AgentConfig['promptTemplate']) => Promise<string>
    previewMemory: (query: string, projectId?: string | null) => Promise<string>
    onEvent: (callback: (event: AgentEvent) => void) => () => void
    onLog: (callback: (log: AgentLog) => void) => () => void
    onExit: (callback: (exit: AgentExit) => void) => () => void
  }
}
