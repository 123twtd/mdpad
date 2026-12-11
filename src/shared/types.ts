/** 共享类型定义 */

/** 文本编码 */
export type TextEncoding = 'utf-8' | 'gbk' | 'utf-16le' | 'utf-16be'

/** 启动动画风格 */
export type StartupAnimationVariant = 'signature' | 'focus'

/** 视图模式 */
export type ViewMode = 'edit' | 'preview' | 'split'

/** 侧栏三个模块的上下顺序：AI 对话、分类、历史 */
export type SidebarModuleKey = 'ai' | 'category' | 'history'
export type SidebarModuleOrder =
  | 'ai-category-history'
  | 'ai-history-category'
  | 'category-ai-history'
  | 'category-history-ai'
  | 'history-ai-category'
  | 'history-category-ai'

/** 侧栏三个展开模块的高度权重；折叠模块只保留标题高度，不参与分配 */
export type SidebarModuleWeights = Record<SidebarModuleKey, number>

/** 文档标签栏形态：紧凑工具栏 / 经典整行标签 */
export type TabLayout = 'compact' | 'classic'

/** 工作区表面形态：贴边平面 / 悬浮圆角卡片 */
export type WorkspaceSurface = 'flat' | 'rounded'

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
  /** text = 可编辑文本；office = 只读版式预览 + 外部程序编辑 */
  kind?: 'text' | 'office'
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

/** 内置皮肤 id；自定义皮肤包可以带自己的 id，因此类型上允许任意字符串 */
export type BuiltinSkinId =
  | 'minimal-void'
  | 'ink-wash'
  | 'starship'
  | 'gothic'
  | 'newsprint'
  | 'emperor'
  | 'jiangnan'

/** 当前皮肤 id：随包皮肤之一，或已安装的自定义皮肤 */
export type DarkPalette = BuiltinSkinId | (string & {})

/** 皮肤图层所在平面 */
export type SkinPlane = 'wallpaper' | 'frame' | 'reading' | 'foreground'
/** 框架平面的落点 */
export type SkinFrameTarget = 'all' | 'title-bar' | 'sidebar' | 'status-bar' | 'empty-state'
export type SkinAnimation = 'none' | 'drift' | 'breathe' | 'float' | 'scan' | 'spin' | 'swim' | 'rise'
/** 材质纹路：具体画法在 theme-atmosphere.css 里按 html[data-skin-fx] 决定 */
export type SkinFx =
  | 'none'
  | 'soft'
  | 'rule'
  | 'news'
  | 'grid'
  | 'clouds'
  | 'hud'
  | 'book'
  | 'glow'
  | 'cut'
  | 'scan'
  | 'orbit'
  | 'paper'

/** 皮肤包里的一个图层（已通过校验的规范化形态） */
export interface SkinLayer {
  id: string
  plane: SkinPlane
  target: SkinFrameTarget
  /** 包内相对路径，如 assets/dragon.svg */
  asset: string
  repeat: 'no-repeat' | 'repeat' | 'repeat-x' | 'repeat-y'
  size: string
  position: string
  opacity: number
  blend: 'normal' | 'multiply' | 'screen' | 'overlay' | 'soft-light' | 'luminosity'
  /** 视差强度 0–1：鼠标移动时图层跟随的幅度 */
  parallax: number
  animate: SkinAnimation
  speed: number
}

export interface SkinColors {
  chrome: string
  sidebar: string
  surface: string
  editor: string
  accent: string
}

export interface SkinSwatch {
  swatch: string
  panel: string
  accent: string
  text: string
  mode: 'light' | 'dark'
}

/** 对比度收口结果：遮罩下限与各框架图层的透明度上限 */
export interface SkinLimits {
  minFrameVeil: number
  minReadingVeil: number
  /** 阅读区最多能透出多少底图（0 = 这套皮肤没有底图或完全兜不住） */
  maxReadingTranslucency: number
  frameCaps: Record<string, number>
}

/** 一套配色（明或暗）连同它的图层与令牌 */
export interface SkinVariant {
  mode: 'light' | 'dark'
  colors: SkinColors
  text: 'auto' | Record<string, string>
  code: 'auto' | Record<string, string>
  tint: [number, number]
  fx: SkinFx
  layers: SkinLayer[]
  /** 框架表面叠在底图上时的不透明度（0.7–1） */
  frameVeil: number
  /** 阅读区遮罩下限：透底滑块的上限由它决定 */
  readingVeil: number
  /** 已求解的令牌，直接注入 CSS */
  tokens: Record<string, string>
  swatch: SkinSwatch
  limits: SkinLimits
}

/** 已安装 / 随包的皮肤（渲染层直接可用的形态） */
export interface InstalledSkin {
  id: string
  name: string
  version: string
  author: string
  description: string
  /** 随包皮肤带明暗两套；导入包只有一套（模式分段器对它不生效） */
  variants: { light?: SkinVariant; dark?: SkinVariant }
  previewAsset: string | null
  /** 包内素材相对路径 → file:// URL */
  assets: Record<string, string>
  /** 是否随应用分发（不可删除） */
  bundled?: boolean
}

/** 皮肤包清单校验通过后的规范化形态（src/shared/skinManifest.mjs 的返回） */
export interface ValidatedSkin {
  format: string
  id: string
  name: string
  version: string
  author: string
  description: string
  preview: string | null
  variants: { light?: SkinVariant; dark?: SkinVariant }
}

export interface SkinImportResult {
  ok: boolean
  skin?: InstalledSkin
  errors: string[]
  warnings: string[]
}

/** 图案动效策略：关 / 仅闲置与 AI 生成时 / 始终 */
export type SkinMotion = 'off' | 'idle' | 'always'

/** 程序图标变体：设置页可切换；e 为默认（米白衬线 M） */
export type AppIconVariant = 'a' | 'b' | 'c' | 'd' | 'e' | 'f'

/** 技能 / 工具选择面板的呈现方式：前三种只在对话区里，后两种铺到整个窗口 */
export type AiCapPanelMode = 'full' | 'drawer' | 'float' | 'app-full' | 'app-drawer'

/** 单层取景覆盖：直接写 CSS 的 background-size / background-position */
export interface SkinLayerFraming {
  size: string
  position: string
}

/** 应用设置 */
export interface AppSettings {
  theme: 'light' | 'dark' | 'system'
  /** 程序与窗口图标变体 */
  appIcon: AppIconVariant
  /** 深色模式配色；浅色模式保持不变 */
  darkPalette: DarkPalette
  /** 阅读区透出底图的比例（0 = 完全不透明；上限由当前皮肤的对比度契约夹住） */
  skinReadingTranslucency: number
  /** 皮肤图案总开关：关掉后所有图层不挂载，皮肤退回纯色 */
  skinPatterns: boolean
  /** 是否启用压在文字之上的前景装饰层 */
  skinForeground: boolean
  /** 图案动效策略 */
  skinMotion: SkinMotion
  /**
   * 图层取景覆盖：键为 `${skinId}:${mode}:${layerId}`，值为直接覆盖清单的
   * background-size / background-position。用户在设置页拖动取景框时写入。
   */
  skinFraming: Record<string, SkinLayerFraming>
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
  /** 技能 / 工具选择面板的呈现方式：整页铺满 / 右侧抽屉 / 居中浮层 */
  aiCapPanelMode: AiCapPanelMode
  /** AI 对话、分类、历史三段谁在上方 */
  sidebarModuleOrder: SidebarModuleOrder
  /** 三段展开时的高度权重；只对展开模块生效 */
  sidebarModuleWeights: SidebarModuleWeights
  /** 标签栏形态：紧凑 / 经典整行 */
  tabLayout: TabLayout
  /** 工作区表面形态：贴边 / 圆角卡片 */
  workspaceSurface: WorkspaceSurface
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
  /** 缺省按 text 兼容旧会话；office 标签恢复时重新生成版式预览 */
  kind?: 'text' | 'office'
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

/** 任务模式：只收窄工具与提示，不扩大权限。auto 由宿主按任务文本路由。 */
export type AgentTaskMode = 'auto' | 'doc' | 'office' | 'code' | 'research' | 'ui'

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

/** 运行中热切换的模型参数；API Key 只走本地 IPC，不落日志。 */
export interface AgentRuntimeUpdate {
  profileId: string
  model: string
  vendor: string
  baseUrl: string
  apiKey: string
  temperature: number
  maxTokens: number
  reasoningEffort: number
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

/** 项目删除策略：直接删对话、迁到另一个项目、导出 ZIP 后再删 */
export type AgentProjectDeleteMode = 'delete' | 'move' | 'export'

export interface AgentProjectDeleteOptions {
  mode: AgentProjectDeleteMode
  /** mode=move 时必填，必须是另一个真实项目 */
  targetProjectId?: string | null
  /** mode=export 时由主进程保存对话框写入；为空表示取消 */
  exportPath?: string | null
}

export interface AgentProjectDeleteResult {
  projectId: string
  mode: AgentProjectDeleteMode
  /** 受影响对话数 */
  conversations: number
  /** 迁入的目标项目；delete/export 为 null */
  targetProjectId: string | null
  /** 导出文件路径；delete/move 为 null */
  exportPath: string | null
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
  /** 该对话锁定的技能名；空数组/缺省表示跟随全局「技能包」开关 */
  skills?: string[]
  /** 该对话优先使用的工具；空数组/缺省表示不额外提示，全部工具照旧可用 */
  tools?: string[]
  /** 该对话由哪个智能体团队成员充当主代理；缺省/空表示用默认 MdPad AI */
  expert?: string
  /** 仅本对话生效的外部可写目录（提示条「允许写入此目录」落在这里，不污染其他对话） */
  writeGrants?: string[]
  /** 仅本对话生效的命令白名单（按 argv[0] 匹配，与全局 shellAllowlist 合并） */
  commandGrants?: string[]
  /** 尚未处理的权限拒绝；切走对话再回来仍能接着点授权，最多保留 20 条 */
  pendingDenials?: AgentDenialRecord[]
}

/** 内核拒绝的结构化记录：宿主只认 code，不解析中文文案 */
export interface AgentDenialRecord {
  /** path_out_of_bounds / command_not_allowlisted / write_not_enabled … */
  code: string
  tool: string
  permission: string
  /** 人类可读原因，直接来自内核，用于提示条正文 */
  message: string
  /** 文件类拒绝的目标路径（保持内核收到的原样） */
  path?: string
  /** 命令类拒绝的完整 argv 与可执行名 */
  argv?: string[]
  command?: string
  /** 首次出现时间，用于稳定排序与去重 */
  at: number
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
  title?: string
  domain?: string
  summary?: string
  boundaries?: string
  description: string
  permission: string
  category?: string
  parameters: Record<string, unknown>
  source: 'builtin' | 'mcp'
  enabled: boolean
}

export interface AgentCapabilityAction {
  id: string
  label: string
  scopes: string[]
  pool: string[]
  source: string
}

export interface AgentCapabilityDomain {
  id: string
  label: string
  managed: boolean
  note?: string
  actions: AgentCapabilityAction[]
}

export interface AgentCapabilitySnapshot {
  preset: string
  presetLabel: string
  domains: AgentCapabilityDomain[]
}

export interface AgentMemoryItem {
  path: string
  name: string
  content: string
  modifiedAt: number
  scope?: 'global' | 'project'
}

export interface AgentMemoryEntry {
  id: string
  scope: 'global' | 'project'
  category: string
  title: string
  summary: string
  body: string
  date: string
  updated: string
  importance: string
  status: string
  tags: string[]
  source: string[]
  supersedes: string[]
  legacy: boolean
  path: string
}

export interface AgentMemoryCategory {
  name: string
  code: string
  count: number
  updated: string
}

export interface AgentMemoryCatalog {
  scope: 'global' | 'project'
  total: number
  migrated: boolean
  updated: string
  categories: AgentMemoryCategory[]
  entries: AgentMemoryEntry[]
}

export type AgentMemoryEntryPatch = Partial<
  Pick<AgentMemoryEntry, 'title' | 'body' | 'category' | 'importance' | 'status' | 'tags' | 'source'>
>

export interface AgentMemoryInjectionPreview {
  scope: 'global' | 'project'
  profile: string
  map: string
  recall: string
  recall_meta: {
    candidates: number
    injected: number
    injected_chars: number
    entries: string[]
  }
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
  maxSteps: number
  enabled: boolean
  modelKey?: string
  /** 模型来源：inherit 跟随主会话 / fixed 固定模型 / auto 由主 Agent 派发时指定 */
  modelMode?: 'inherit' | 'fixed' | 'auto'
  /** auto 模式下允许主 Agent 挑选的模型 key（空表示不额外收窄） */
  modelPool?: string[]
  reasoningEffort?: number
  runner?: 'builtin' | 'cli'
  cliCommand?: string
  cliArgs?: string
  cliTimeoutS?: number
  /**
   * 是否允许在对话里被选为主代理。
   * 默认 true（kernel 与 CLI 专家都可当主代理）；设置页可改为仅子代理。
   */
  mainAgentEligible?: boolean
  /**
   * 基础工具：专家作为主代理/子代理都默认可用；['*'] 表示运行时全部基础工具。
   * 不是白名单，不会裁掉读文件、搜索、写文件等基础能力。
   */
  baseTools?: string[]
  /**
   * 特殊工具：在基础工具之上追加的有限能力（如 doc_create / xlsx_create）。
   * 旧配置的 tools 字段会迁移到这里；它仍是追加，不是收窄。
   */
  specialTools?: string[]
  /** 兼容旧配置：等同 specialTools，不再作为子代理工具白名单 */
  tools: string[]
  /** 一句话职责（十项卡：职责） */
  role?: string
  /** 该成员可用的技能包（目录名或 slug） */
  skills?: string[]
  /** 知识来源：文件路径、目录或记忆条目名 */
  knowledge?: string[]
  /** 交接约定：产物交给谁、用什么格式 */
  handoff?: string
  /** 验收标准（DoD），逐条列出 */
  acceptance?: string[]
  /** 允许参与的配合模式：dispatch/serial/parallel/review/relay/escalate */
  modes?: string[]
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
  /** 可写但每次写入先问（L1 始终询问）；false 且 allowWrite 为真时是 L2/L3 按需确认 */
  askBeforeWrite?: boolean
  /**
   * 访问边界档位。缺省=project：仍按项目根/显式授权目录限制；
   * expert=L5：项目内全开，项目外由内核专家判定，危险动作才审批；
   * full=L6：全盘 + 全命令（敏感路径仍硬拒绝）。
   */
  accessMode?: 'project' | 'expert' | 'full'
  /** 授权操控 MdPad 界面（打开/切换选项卡、展开分类、切换视图等），独立于文件写权限 */
  allowUi?: boolean
  /** 任务模式：只收窄工具与提示，不扩大权限；缺省 auto */
  taskMode?: AgentTaskMode
  /** Pi 专家作为主代理时允许暴露的原生工具；空数组 = 默认全部（仍受权限档收窄） */
  piTools?: string[]
  /** 允许内核派发并行子任务 */
  delegate: boolean
  /** 自定义智能体团队成员 */
  teamMembers?: AgentTeamMember[]
  /** 单次运行最大步数（1–60） */
  maxSteps: number
  /** 单次运行总时长上限（秒），0 表示不限 */
  maxSeconds: number
  /** 运行中继续发消息：排队到本轮结束，或作为引导插入当前任务 */
  followUpMode?: 'queue' | 'steer'
  /** 内核单轮会话预算（tokens，按字符粗略估算）；不是模型原生上下文窗口 */
  maxContextTokens?: number
  /** 模型配置库；baseUrl/model/apiKey 是当前配置的兼容镜像 */
  profiles: AgentModelProfile[]
  /** 对话模型菜单中隐藏的模型 key（profileId::model）；只影响显示，不删除配置 */
  hiddenModels?: string[]
  activeProfileId: string
  /** 配置迁移版本；2 = 已按“模型是否原生读图”校正 DeepSeek 的 vision 默认值 */
  visionSchema?: number
  /** 步数上限迁移版本；1 = 已把旧默认的 8 步提升到 20 步 */
  limitSchema?: number
  /** 上下文预算迁移版本；1 = 已把旧默认 32k 提升到 64k */
  contextSchema?: number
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
  /** 逐项授权：工作区外额外可读/可写的路径；范围不能超出父级授权池 */
  capabilityGrants?: { fsRead: string[]; fsWrite: string[] }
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

/** Office 版式预览：本机排版引擎只读导出的 PDF */
export interface OfficePdfResult {
  ok: boolean
  data?: Uint8Array
  error?: string
  pages?: number
  via?: 'com' | 'cache' | 'direct'
}

export interface AgentSkill {
  name: string
  path: string
  bytes: number
  /** SKILL.md 正文一级标题，缺省时由宿主回退到 name 展示 */
  title: string
  /** 首行或 frontmatter 的 description，仅用于展示与提示元数据 */
  description: string
  enabled: boolean
  /** package 表示包含 scripts/ 等可执行资源的技能包目录；prompt 表示纯文档说明型技能 */
  kind?: 'prompt' | 'package'
  /** 技能包内发现的可执行脚本列表（如 scripts/convert.py） */
  scripts?: string[]
  /** 来源：local 为本机自建，其余为本机对应生态目录里同名的外部技能（如 cursor / claude / codex） */
  origin?: string
  /** 来源展示名，如「本地创建」「Cursor 导入」 */
  originLabel?: string
  /** 可选中文标题，来自技能目录下的 .mdpad-skill-zh.json 本地对照表 */
  zhTitle?: string
  /** 可选中文用途摘要，来自同一份对照表 */
  zhSummary?: string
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

/** 一次 GitHub Release 更新检查的结果。 */
export interface AppUpdateRelease {
  version: string
  tag: string
  name: string
  publishedAt: string
  notes: string
  releaseUrl: string
  downloadUrl?: string
  assetName?: string
  assetSize?: number
}

export interface AppUpdateCheckResult {
  ok: boolean
  currentVersion: string
  latestVersion: string | null
  hasUpdate: boolean
  checkedAt: string
  release: AppUpdateRelease | null
  error?: string
}

/** MdPad API（preload 暴露给渲染进程的接口） */
export interface MdPadApi {
  /** 打包态 CSP nonce；HTML 预览给内联脚本补这个 nonce，避免放宽整个渲染进程。 */
  cspNonce: string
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
  /** Office 应用内预览：优先本机排版引擎导出 PDF，失败时回退纯前端渲染 */
  office: {
    pdf: (filePath: string) => Promise<OfficePdfResult>
    read: (filePath: string) => Promise<{ ok: boolean; data?: Uint8Array; error?: string }>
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
  /** 系统剪贴板：主进程写入纯文本，避免渲染进程权限差异导致“点了没反应” */
  clipboard: {
    writeText: (text: string) => Promise<void>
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
    /** 外部进程（如 AI 文件工具）改写 categories.json 时通知渲染层重载 */
    onChange: (callback: () => void) => () => void
  }
  settings: {
    get: () => Promise<AppSettings>
    set: (patch: Partial<AppSettings>) => Promise<AppSettings>
  }
  /** 自定义皮肤包：列表 / 导入 / 删除 / 导出 / 模板 */
  skin: {
    list: () => Promise<InstalledSkin[]>
    /** 打开文件选择框导入；返回 null 表示用户取消 */
    import: () => Promise<SkinImportResult | null>
    /** 直接从指定路径导入（拖放场景） */
    importFromPath: (zipPath: string) => Promise<SkinImportResult>
    remove: (id: string) => Promise<boolean>
    /** 导出到用户选择的位置；返回 null 表示取消 */
    export: (id: string, suggestedName: string) => Promise<string | null>
    /** 导出一份最小可用的皮肤包模板 */
    template: () => Promise<string | null>
  }
  app: {
    getVersion: () => Promise<string>
    getDataDir: () => Promise<string>
    /** 从 GitHub Releases 检查更新；force=true 时跳过缓存 */
    checkUpdate: (force?: boolean) => Promise<AppUpdateCheckResult>
    /** 读取随安装包附带的 CHANGELOG.md */
    getChangelog: () => Promise<string>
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
    /** 一步授予某目录可写：目录不存在会先建出来，同时打开写权限 */
    grantWriteDir: (
      dir: string,
      conversationId?: string | null
    ) => Promise<{ fsWrite: string[]; scope: 'conversation' | 'global' }>
    revokeWriteDir: (
      dir: string,
      conversationId?: string | null
    ) => Promise<{ fsWrite: string[]; scope: 'conversation' | 'global' }>
    /** 命令白名单：有对话 id 只写对话，没有才写全局 shellAllowlist */
    grantCommand: (
      command: string,
      conversationId?: string | null
    ) => Promise<{ commands: string[]; scope: 'conversation' | 'global' }>
    revokeCommand: (
      command: string,
      conversationId?: string | null
    ) => Promise<{ commands: string[]; scope: 'conversation' | 'global' }>
    /** 「仅本次」授权：只存在内存里，下一次运行启动后被消费 */
    grantOnce: (
      kind: 'write' | 'command',
      target: string,
      conversationId?: string | null
    ) => Promise<{ write: string[]; command: string[] }>
    /** 忽略一条待处理拒绝；只清记录，不撤销任何已授予的权限 */
    dismissDenial: (
      conversationId: string,
      filter: { code?: string; path?: string; command?: string }
    ) => Promise<AgentDenialRecord[]>
    /** 任务与可选文档；技能、项目约定、环境由内核装配，宿主不拼提示 */
    start: (
      task: string,
      doc?: string,
      projectId?: string | null,
      conversationId?: string | null,
      conversationContext?: string,
      attachments?: AgentAttachment[],
      activeDocPath?: string | null,
      /** 本对话的能力范围：非空 skills 覆盖全局技能开关，非空 tools 收窄本轮工具白名单 */
      overrides?: {
        skills?: string[]
        tools?: string[]
        /** 只对本条消息生效的任务模式；auto 由宿主按文本路由 */
        taskMode?: AgentTaskMode
        /** 宿主运行时事实：让内核知道自己跑在哪个模型、账户余额多少，不用猜 */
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
    deleteProject: (id: string, options?: AgentProjectDeleteOptions) => Promise<AgentProjectDeleteResult | null>
    /** 对话：projectId=null 表示普通对话，历史存应用数据目录 */
    listConversations: (projectId?: string | null) => Promise<AgentConversationMeta[]>
    createConversation: (input: { projectId?: string | null; title?: string }) => Promise<AgentConversationMeta>
    readConversation: (id: string) => Promise<AgentConversation>
    saveConversation: (
      id: string,
      patch: {
        title?: string
        turns?: unknown[]
        session?: string | null
        skills?: string[]
        tools?: string[]
        expert?: string
        /** 仅本对话生效的外部可写目录；空/缺省表示没有对话级授权 */
        writeGrants?: string[]
        /** 仅本对话生效的命令白名单 */
        commandGrants?: string[]
        /** 待处理的权限拒绝记录 */
        pendingDenials?: AgentDenialRecord[]
      }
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
    /** 运行中换模型/推理强度；下一次模型请求生效 */
    updateRuntime: (conversationId: string | null, update: AgentRuntimeUpdate) => Promise<boolean>
    /** 运行中追加用户指令；内核在下一个安全边界插入 */
    steer: (conversationId: string | null, text: string) => Promise<boolean>
    /** 审批卡答复：allow=true 对应 Codex 的 accept（Enter），false 对应 reject（Esc） */
    approve: (id: string, allow: boolean, conversationId?: string | null) => Promise<boolean>
    /** 轮内询问答复：answer 为自由文本，selected 为选中的选项 label */
    answerQuestion: (
      id: string,
      answer: string,
      conversationId?: string | null,
      selected?: string[]
    ) => Promise<boolean>
    /** 回答内核发出的 UI 操控请求 */
    answerUiAction: (conversationId: string, id: string, result: AgentUiActionResult) => Promise<boolean>
    listTools: (all?: boolean) => Promise<AgentToolInfo[]>
    capabilities: () => Promise<AgentCapabilitySnapshot>
    testModel: (profile: AgentModelProfile) => Promise<AgentProbeResult>
    testMcp: (server: AgentMcpServer) => Promise<{ ok: boolean; message: string; tools: string[] }>
    readSkill: (path: string) => Promise<string>
    saveSkill: (path: string, content: string) => Promise<void>
    deleteSkill: (path: string) => Promise<void>
    importSkill: () => Promise<number>
    importSkillFolder: () => Promise<number>
    createSkill: () => Promise<string>
    addSkillScript: (skillPath: string) => Promise<string>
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
    memoryCatalog: (projectId?: string | null) => Promise<{
      global: AgentMemoryCatalog
      project: AgentMemoryCatalog | null
    }>
    migrateMemory: (
      scope: 'global' | 'project',
      projectId?: string | null
    ) => Promise<{ ok: boolean; migrated: number; message: string }>
    updateMemoryEntry: (
      scope: 'global' | 'project',
      id: string,
      patch: AgentMemoryEntryPatch,
      projectId?: string | null
    ) => Promise<{ ok: boolean; id: string; message: string }>
    archiveMemoryEntry: (
      scope: 'global' | 'project',
      id: string,
      archived?: boolean,
      projectId?: string | null
    ) => Promise<{ ok: boolean; id: string; status: string; message: string }>
    deleteMemoryEntry: (
      scope: 'global' | 'project',
      id: string,
      projectId?: string | null
    ) => Promise<{ ok: boolean; id: string; message: string }>
    rebuildMemoryProfile: (
      scope: 'global' | 'project',
      projectId?: string | null
    ) => Promise<{ ok: boolean; chars: number; message: string }>
    readMemoryEntry: (
      scope: 'global' | 'project',
      id: string,
      projectId?: string | null
    ) => Promise<string>
    memoryInjection: (
      query: string,
      projectId?: string | null
    ) => Promise<{ global?: AgentMemoryInjectionPreview; project?: AgentMemoryInjectionPreview }>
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
