import { ref, computed } from 'vue'
import type { TabInfo, ViewMode, AppSettings, HistoryEntry, CategoryData, CategoryNode, FileCategory } from '../../shared/types'
import { detectFileCategory } from './utils/fileCategory'

/** 全局状态管理 */

// 标签页
let tabIdCounter = 0
function nextTabId(): string {
  return `tab-${++tabIdCounter}`
}

export const tabs = ref<TabInfo[]>([])
export const activeTabId = ref<string | null>(null)

export const activeTab = computed<TabInfo | null>(() => {
  return tabs.value.find((t) => t.id === activeTabId.value) ?? null
})

export function createNewTab(): TabInfo {
  return {
    id: nextTabId(),
    filePath: null,
    // 新文档默认按 Markdown 对待：本应用的主用途是 Markdown，
    // 且保存时默认 .md 扩展；这样新建后立刻粘贴截图 / 写语法都能直接生效。
    fileName: '无标题.md',
    content: '',
    originalContent: '',
    encoding: 'utf-8',
    lineEnding: 'CRLF',
    fileCategory: 'markdown',
    isModified: false,
    viewMode: settings.value.defaultViewMode,
    cursorLine: 1,
    cursorCol: 1
  }
}

export function addTab(tab: TabInfo): void {
  tabs.value.push(tab)
  activeTabId.value = tab.id
}

export function closeTab(tabId: string): void {
  const idx = tabs.value.findIndex((t) => t.id === tabId)
  if (idx === -1) return
  tabs.value.splice(idx, 1)
  if (activeTabId.value === tabId) {
    // 切换到相邻标签
    if (tabs.value.length === 0) {
      activeTabId.value = null
    } else {
      const newIdx = Math.min(idx, tabs.value.length - 1)
      activeTabId.value = tabs.value[newIdx].id
    }
  }
}

export function closeAllTabs(): void {
  tabs.value = []
  activeTabId.value = null
}

export function closeOtherTabs(tabId: string): void {
  tabs.value = tabs.value.filter((t) => t.id === tabId)
  activeTabId.value = tabId
}

export function findTabByPath(filePath: string): TabInfo | undefined {
  return tabs.value.find((t) => t.filePath === filePath)
}

export function switchToNextTab(): void {
  if (tabs.value.length <= 1) return
  const idx = tabs.value.findIndex((t) => t.id === activeTabId.value)
  const nextIdx = (idx + 1) % tabs.value.length
  activeTabId.value = tabs.value[nextIdx].id
}

export function switchToPrevTab(): void {
  if (tabs.value.length <= 1) return
  const idx = tabs.value.findIndex((t) => t.id === activeTabId.value)
  const prevIdx = (idx - 1 + tabs.value.length) % tabs.value.length
  activeTabId.value = tabs.value[prevIdx].id
}

export function updateTabContent(tabId: string, content: string): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab) {
    tab.content = content
    tab.isModified = content !== tab.originalContent
  }
}

export function updateTabCursor(tabId: string, line: number, col: number): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab) {
    tab.cursorLine = line
    tab.cursorCol = col
  }
}

export function setTabViewMode(tabId: string, mode: ViewMode): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab) {
    tab.viewMode = mode
  }
}

export function markTabSaved(tabId: string): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab) {
    tab.originalContent = tab.content
    tab.isModified = false
  }
}

export function setTabFilePath(tabId: string, filePath: string, fileName: string, category: FileCategory): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab) {
    tab.filePath = filePath
    tab.fileName = fileName
    tab.fileCategory = category
  }
}

// 设置
export const settings = ref<AppSettings>({
  theme: 'system',
  defaultViewMode: 'edit',
  fontSize: 14,
  fontFamily: "'Cascadia Code', 'Consolas', 'Microsoft YaHei', monospace",
  tabSize: 2,
  wordWrap: true,
  showLineNumbers: true,
  sidebarVisible: true,
  sidebarWidth: 280,
  sidebarTab: 'history',
  windowBounds: { width: 1280, height: 800 },
  maximized: false,
  recentFiles: [],
  maxHistoryItems: 200,
  associatedExtensions: ['.md', '.markdown', '.txt'],
  confirmOnClose: true,
  autoSave: false,
  autoSaveDelay: 2000,
  restoreLastSession: true,
  lastSessionFiles: [],
  imageMaxWidth: 1600
})

export async function loadSettings(): Promise<void> {
  const s = await window.mdpad.settings.get()
  settings.value = s
  applyTheme(s.theme)
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<void> {
  const updated = await window.mdpad.settings.set(patch)
  settings.value = updated
  if (patch.theme) applyTheme(patch.theme)
}

function applyTheme(theme: 'light' | 'dark' | 'system'): void {
  const html = document.documentElement
  let dark = false
  if (theme === 'system') {
    dark = window.matchMedia('(prefers-color-scheme: dark)').matches
  } else {
    dark = theme === 'dark'
  }
  html.classList.toggle('dark', dark)
  isDarkTheme.value = dark
}

/** 当前是否为深色主题（跟随系统时会自动更新） */
export const isDarkTheme = ref(false)

// 跟随系统主题变化（仅当设置为 system 时生效）
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')
darkQuery.addEventListener('change', () => {
  if (settings.value.theme === 'system') applyTheme('system')
})

// 历史记录
export const historyList = ref<HistoryEntry[]>([])

export async function loadHistory(): Promise<void> {
  historyList.value = await window.mdpad.history.list()
}

// 虚拟分类
export const categoryData = ref<CategoryData>({ roots: [] })

export async function loadCategories(): Promise<void> {
  categoryData.value = await window.mdpad.category.load()
}

export async function saveCategories(): Promise<void> {
  // IPC 结构化克隆不支持 Vue 响应式 Proxy：直接传 categoryData.value（reactive 代理）
  // 会抛 DataCloneError，且调用方的 await 无人捕获 → 保存永远静默失败，
  // 分类只在内存里存在，重启即丢。必须先深拷贝成纯对象再过 IPC。
  const plain = JSON.parse(JSON.stringify(categoryData.value)) as CategoryData
  await window.mdpad.category.save(plain)
}

// 侧边栏
export const sidebarVisible = ref(true)
export const sidebarTab = ref<'history' | 'category'>('history')
export const sidebarWidth = ref(280)

// 初始化
export async function initApp(): Promise<void> {
  await loadSettings()
  await loadHistory()
  await loadCategories()
  sidebarVisible.value = settings.value.sidebarVisible
  sidebarTab.value = settings.value.sidebarTab
  sidebarWidth.value = settings.value.sidebarWidth
}

/* ---------- 会话持久化（启动时恢复上次打开的文件） ---------- */

export async function persistSession(): Promise<void> {
  const paths = tabs.value.map((t) => t.filePath).filter((p): p is string => !!p)
  if (paths.join('|') !== settings.value.lastSessionFiles.join('|')) {
    await updateSettings({ lastSessionFiles: paths })
  }
}

export async function restoreSession(): Promise<number> {
  if (!settings.value.restoreLastSession) return 0
  const paths = settings.value.lastSessionFiles
  if (!paths || paths.length === 0) return 0
  let restored = 0
  for (const p of paths) {
    // 文件可能已被删除/移动，逐个容错
    const tab = await openFileInTab(p)
    if (tab) restored++
  }
  return restored
}

/** 是否存在未保存的标签 */
export function hasUnsavedTabs(): boolean {
  return tabs.value.some((t) => t.isModified)
}

/* ---------- 打开文件（历史 / 分类 / 命令行共用） ---------- */

export async function openFileInTab(filePath: string): Promise<TabInfo | null> {
  // 已打开则直接切换标签
  const existing = findTabByPath(filePath)
  if (existing) {
    activeTabId.value = existing.id
    return existing
  }
  try {
    const result = await window.mdpad.file.openPath(filePath)
    const fileName = filePath.split(/[\\/]/).pop() || filePath
    const category = detectFileCategory(filePath)
    const tab = createNewTab()
    tab.filePath = filePath
    tab.fileName = fileName
    tab.content = result.content
    tab.originalContent = result.content
    tab.encoding = result.encoding
    tab.lineEnding = result.lineEnding
    tab.fileCategory = category
    addTab(tab)
    // 记录历史（主进程会累计打开次数）
    await window.mdpad.history.add({
      filePath,
      fileName,
      fileSize: result.size,
      fileCategory: category
    })
    await loadHistory()
    return tab
  } catch (e) {
    console.error('打开文件失败:', e)
    return null
  }
}

/* ---------- 虚拟分类辅助 ---------- */

export interface FlatCategory {
  id: string
  /** 含父级路径的显示名，如 "文档 / 笔记" */
  label: string
  node: CategoryNode
}

/** 将分类树展平为可选列表（用于"添加到分类"选择器） */
export function flattenCategories(nodes: CategoryNode[], parentLabel = ''): FlatCategory[] {
  const out: FlatCategory[] = []
  for (const n of nodes) {
    const label = parentLabel ? `${parentLabel} / ${n.name}` : n.name
    out.push({ id: n.id, label, node: n })
    out.push(...flattenCategories(n.children, label))
  }
  return out
}

function findCategoryNode(nodes: CategoryNode[], id: string): CategoryNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n
    const found = findCategoryNode(n.children, id)
    if (found) return found
  }
  return undefined
}

/** 将文件路径加入指定分类（去重） */
export async function addFileToCategoryById(nodeId: string, filePath: string): Promise<boolean> {
  const node = findCategoryNode(categoryData.value.roots, nodeId)
  if (!node || node.filePaths.includes(filePath)) return false
  node.filePaths.push(filePath)
  await saveCategories()
  return true
}

/** 从指定分类中移除文件路径 */
export async function removeFileFromCategoryById(nodeId: string, filePath: string): Promise<void> {
  const node = findCategoryNode(categoryData.value.roots, nodeId)
  if (!node) return
  node.filePaths = node.filePaths.filter((p) => p !== filePath)
  await saveCategories()
}

/** 检查某路径是否已在任意分类中 */
export function isFileInAnyCategory(filePath: string): string | null {
  for (const n of categoryData.value.roots) {
    if (n.filePaths.includes(filePath)) return n.name
    const child = isFileInAnyCategoryChild(n.children, filePath)
    if (child) return child
  }
  return null
}

function isFileInAnyCategoryChild(nodes: CategoryNode[], filePath: string): string | null {
  for (const n of nodes) {
    if (n.filePaths.includes(filePath)) return n.name
    const child = isFileInAnyCategoryChild(n.children, filePath)
    if (child) return child
  }
  return null
}

/* ---------- 图片内嵌请求总线 ---------- */

/**
 * 粘贴 / 拖放 / 工具栏按钮都可能产生图片，但光标只存在于 EditorPane 内部的
 * CodeMirror 实例中。用一条一次性请求总线解耦：发起方只说"要插入这些图片"，
 * 当前活动标签的编辑器认领后插到光标处。
 *
 * 请求是一次性的（认领即清空）。这里存的是 File 对象引用，绝不能让已消费
 * 的旧请求残留在 ref 里：切换标签页 / 切换视图模式都会销毁重建编辑器，
 * 新实例的 onMounted 若读到陈旧请求，会把别的文档粘贴过的图片重放进
 * 当前文档首行。
 */
export interface ImageInsertRequest {
  seq: number
  files: File[]
}

export const imageInsertRequest = ref<ImageInsertRequest | null>(null)

let imageInsertSeq = 0

export function requestImageInsert(files: File[]): void {
  imageInsertSeq += 1
  imageInsertRequest.value = { seq: imageInsertSeq, files }
}

/**
 * 认领当前未消费的插入请求（原子：取走即清空，同一请求不会被消费两次）。
 * 只应由当前活动标签的编辑器调用；返回 null 表示没有待插入的图片。
 */
export function claimImageInsertRequest(): File[] | null {
  const req = imageInsertRequest.value
  if (!req) return null
  imageInsertRequest.value = null
  return req.files
}
