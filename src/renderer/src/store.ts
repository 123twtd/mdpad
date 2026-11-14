import { ref, computed } from 'vue'
import type { TabInfo, ViewMode, AppSettings, HistoryEntry, CategoryData, CategoryNode, FileCategory, SessionTabState, FileReadResult } from '../../shared/types'
import { detectFileCategory } from './utils/fileCategory'
import { DEFAULT_SETTINGS, clampSidebarWidth } from '../../shared/defaults'
import { normalizePathKey } from '../../shared/pathUtils'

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
    cursorCol: 1,
    scrollTop: 0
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
  const key = normalizePathKey(filePath)
  return tabs.value.find((t) => t.filePath && normalizePathKey(t.filePath) === key)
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

/** CodeMirror 内部统一使用 LF；store 按文件原始行尾保存 */
function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function toStoredLineEndings(text: string, lineEnding: 'CRLF' | 'LF'): string {
  const normalized = normalizeLineEndings(text)
  return lineEnding === 'CRLF' ? normalized.replace(/\n/g, '\r\n') : normalized
}

export function updateTabContent(tabId: string, content: string): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab) {
    tab.content = toStoredLineEndings(content, tab.lineEnding)
    tab.isModified = normalizeLineEndings(content) !== normalizeLineEndings(tab.originalContent)
  }
}

export function updateTabCursor(tabId: string, line: number, col: number): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab) {
    tab.cursorLine = line
    tab.cursorCol = col
  }
}

export function updateTabScroll(tabId: string, scrollTop: number): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab) {
    tab.scrollTop = scrollTop
  }
}

export function setTabViewMode(tabId: string, mode: ViewMode): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab) {
    tab.viewMode = mode
  }
}

/**
 * 标记标签已保存。
 * @param savedContent 写盘时的内容快照；保存期间用户继续输入时，不能把新输入误标为已保存
 */
export function markTabSaved(tabId: string, savedContent?: string): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab) {
    tab.originalContent = savedContent ?? tab.content
    tab.isModified =
      normalizeLineEndings(tab.content) !== normalizeLineEndings(tab.originalContent)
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
export const settings = ref<AppSettings>({ ...DEFAULT_SETTINGS })

export async function loadSettings(): Promise<void> {
  const s = await window.mdpad.settings.get()
  settings.value = s
  applyTheme(s.theme)
  syncSidebarState()
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<void> {
  const updated = await window.mdpad.settings.set(patch)
  settings.value = updated
  if (patch.theme) applyTheme(patch.theme)
  // 侧边栏三项在 settings 之外另有独立 ref，任何来源的修改（设置面板、恢复默认）
  // 都要同步回来，否则界面不会跟随变化
  syncSidebarState(patch)
}

function applyTheme(theme: 'light' | 'dark' | 'system'): void {
  const html = document.documentElement
  let dark = false
  if (theme === 'system') {
    dark = darkQuery.matches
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
export const sidebarHistoryHeight = ref(230)
export const sidebarHistoryOpen = ref(true)

/** 把设置中的侧边栏状态同步到独立 ref（UI 直接绑定 ref 才能即时响应）。
 *  传入 patch 时只同步本次被修改的字段，避免“设置页签”之类的操作顺带覆盖可见性。 */
function syncSidebarState(patch?: Partial<AppSettings>): void {
  if (!patch || 'sidebarVisible' in patch) sidebarVisible.value = settings.value.sidebarVisible
  if (!patch || 'sidebarTab' in patch) sidebarTab.value = settings.value.sidebarTab
  if (!patch || 'sidebarWidth' in patch) sidebarWidth.value = clampSidebarWidth(settings.value.sidebarWidth)
  if (!patch || 'sidebarHistoryHeight' in patch) sidebarHistoryHeight.value = settings.value.sidebarHistoryHeight
  if (!patch || 'sidebarHistoryOpen' in patch) sidebarHistoryOpen.value = settings.value.sidebarHistoryOpen
}

/** 折叠 / 展开侧边栏并持久化。所有入口（标题栏、侧栏按钮、快捷键）共用。 */
export async function setSidebarVisible(visible: boolean): Promise<void> {
  sidebarVisible.value = visible
  await updateSettings({ sidebarVisible: visible })
}

export async function toggleSidebar(): Promise<void> {
  await setSidebarVisible(!sidebarVisible.value)
}

/** 拖拽或滑块调整宽度；统一做范围收敛并持久化 */
export async function setSidebarWidth(width: number): Promise<void> {
  const clamped = clampSidebarWidth(width)
  sidebarWidth.value = clamped
  await updateSettings({ sidebarWidth: clamped })
}

/** 恢复界面默认值；保留会话、历史等运行数据 */
export async function resetAppSettings(): Promise<void> {
  const d = DEFAULT_SETTINGS
  await updateSettings({
    theme: d.theme,
    defaultViewMode: d.defaultViewMode,
    fontSize: d.fontSize,
    fontFamily: d.fontFamily,
    tabSize: d.tabSize,
    wordWrap: d.wordWrap,
    showLineNumbers: d.showLineNumbers,
    sidebarVisible: d.sidebarVisible,
    sidebarWidth: d.sidebarWidth,
    sidebarTab: d.sidebarTab,
    confirmOnClose: d.confirmOnClose,
    autoSave: d.autoSave,
    autoSaveDelay: d.autoSaveDelay,
    restoreLastSession: d.restoreLastSession,
    startupAnimationEnabled: d.startupAnimationEnabled,
    startupAnimationVariant: d.startupAnimationVariant,
    maxHistoryItems: d.maxHistoryItems,
    imageMaxWidth: d.imageMaxWidth,
    splitRatio: d.splitRatio,
    categoryUncategorizedHeight: d.categoryUncategorizedHeight,
    sidebarHistoryHeight: d.sidebarHistoryHeight,
    sidebarHistoryOpen: d.sidebarHistoryOpen,
    categoryExpandedIds: d.categoryExpandedIds,
    categoryExpandInitialized: d.categoryExpandInitialized,
    historyCollapsedGroups: d.historyCollapsedGroups
  })
}

// 初始化
export async function initApp(): Promise<void> {
  await loadSettings()
  await loadHistory()
  await loadCategories()
}

/* ---------- 会话持久化（启动时恢复上次打开的文件） ---------- */

export async function persistSession(): Promise<void> {
  const sessionTabs: SessionTabState[] = tabs.value.map((t) => ({
    filePath: t.filePath,
    fileName: t.fileName,
    // 未修改的已有文件不存全文，避免把大文件/大 Base64 塞进 settings.json
    content: t.isModified || !t.filePath ? t.content : undefined,
    encoding: t.encoding,
    lineEnding: t.lineEnding,
    fileCategory: t.fileCategory,
    isModified: t.isModified,
    viewMode: t.viewMode,
    cursorLine: t.cursorLine,
    cursorCol: t.cursorCol,
    scrollTop: t.scrollTop
  }))

  const activeIndex = tabs.value.length
    ? Math.max(0, tabs.value.findIndex((t) => t.id === activeTabId.value))
    : 0
  const paths = sessionTabs.map((t) => t.filePath).filter((p): p is string => !!p)

  const tabsChanged = JSON.stringify(sessionTabs) !== JSON.stringify(settings.value.lastSessionTabs ?? [])
  const activeChanged = activeIndex !== settings.value.lastActiveTabIndex
  const pathsChanged = paths.join('|') !== (settings.value.lastSessionFiles ?? []).join('|')
  if (!tabsChanged && !activeChanged && !pathsChanged) return

  await updateSettings({
    lastSessionTabs: sessionTabs,
    lastActiveTabIndex: activeIndex,
    lastSessionFiles: paths
  })
}

export async function restoreSession(): Promise<number> {
  if (!settings.value.restoreLastSession) return 0

  const savedTabs = settings.value.lastSessionTabs ?? []
  const legacyPaths = settings.value.lastSessionFiles ?? []

  // 旧版本只保存路径：迁移成最小会话快照
  const legacyTabs: SessionTabState[] = legacyPaths.map((filePath) => ({
    filePath,
    fileName: filePath.split(/[\\/]/).pop() || filePath,
    encoding: 'utf-8',
    lineEnding: 'CRLF',
    fileCategory: detectFileCategory(filePath),
    isModified: false,
    viewMode: 'edit',
    cursorLine: 1,
    cursorCol: 1,
    scrollTop: 0
  }))

  const session = savedTabs.length > 0 ? savedTabs : legacyTabs
  if (session.length === 0) return 0

  let restored = 0
  for (const s of session) {
    const tab = createNewTab()
    tab.fileName = s.fileName || '无标题.md'
    tab.encoding = s.encoding
    tab.lineEnding = s.lineEnding
    tab.fileCategory = s.fileCategory
    tab.viewMode = s.viewMode
    tab.cursorLine = s.cursorLine
    tab.cursorCol = s.cursorCol
    tab.scrollTop = s.scrollTop

    if (s.filePath) {
      tab.filePath = s.filePath
      let disk: FileReadResult | null = null
      try {
        disk = await window.mdpad.file.openPath(s.filePath)
      } catch {
        // 文件已删除/移动：只要会话里有未保存正文，仍然恢复标签供用户另存
      }

      if (disk) {
        tab.encoding = disk.encoding
        tab.lineEnding = disk.lineEnding
        tab.fileMtimeMs = disk.mtimeMs
        tab.originalContent = disk.content
        tab.fileCategory = detectFileCategory(s.filePath)
        if (s.isModified && s.content !== undefined) {
          tab.content = s.content
          tab.isModified = s.content !== disk.content
        } else {
          tab.content = disk.content
          tab.isModified = false
        }
      } else if (s.content !== undefined) {
        // 文件不在了，但用户退出前还有未保存内容：恢复为脏标签
        tab.originalContent = ''
        tab.content = s.content
        tab.isModified = true
      } else {
        continue
      }
    } else {
      tab.filePath = null
      tab.content = s.content ?? ''
      tab.originalContent = ''
      tab.isModified = tab.content.length > 0
    }

    addTab(tab)
    restored++
  }

  if (tabs.value.length > 0) {
    const index = Math.min(
      Math.max(0, Number.isFinite(settings.value.lastActiveTabIndex) ? settings.value.lastActiveTabIndex : 0),
      tabs.value.length - 1
    )
    activeTabId.value = tabs.value[index].id
  }
  return restored
}

/* ---------- 打开文件（历史 / 分类 / 命令行共用） ---------- */

export async function openFileInTab(filePath: string): Promise<TabInfo | null> {
  // 已打开则直接切换标签（Windows 下大小写 / 斜杠变体视为同一文件）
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
    tab.fileMtimeMs = result.mtimeMs
    tab.reloadToken = 0
    addTab(tab)
    // 记录历史（主进程会累计打开次数）。历史写失败不应让已经成功打开的标签变成“打开失败”
    try {
      await window.mdpad.history.add({
        filePath,
        fileName,
        fileSize: result.size,
        fileCategory: category
      })
      await loadHistory()
    } catch (historyError) {
      console.error('记录历史失败:', historyError)
    }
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

/** 将文件路径加入指定分类（按 Windows 路径语义去重） */
export async function addFileToCategoryById(nodeId: string, filePath: string): Promise<boolean> {
  const node = findCategoryNode(categoryData.value.roots, nodeId)
  if (!node) return false
  const key = normalizePathKey(filePath)
  if (node.filePaths.some((p) => normalizePathKey(p) === key)) return false
  const previous = [...node.filePaths]
  node.filePaths.push(filePath)
  try {
    await saveCategories()
  } catch (error) {
    node.filePaths = previous
    throw error
  }
  return true
}

/** 从指定分类中移除文件路径（大小写 / 斜杠变体同样能移除） */
export async function removeFileFromCategoryById(nodeId: string, filePath: string): Promise<void> {
  const node = findCategoryNode(categoryData.value.roots, nodeId)
  if (!node) return
  const key = normalizePathKey(filePath)
  const previous = [...node.filePaths]
  node.filePaths = node.filePaths.filter((p) => normalizePathKey(p) !== key)
  try {
    await saveCategories()
  } catch (error) {
    node.filePaths = previous
    throw error
  }
}

/** 某文件所属的全部分类名（同一文件允许同时出现在多个分类） */
export function getFileCategoryLabels(filePath: string): string[] {
  const key = normalizePathKey(filePath)
  const labels: string[] = []
  const visit = (nodes: CategoryNode[]): void => {
    for (const node of nodes) {
      if (node.filePaths.some((p) => normalizePathKey(p) === key)) labels.push(node.name)
      visit(node.children)
    }
  }
  visit(categoryData.value.roots)
  return labels
}

/** 分类子树内的唯一文件数（同一个文件同时出现在父子分类时只计一次） */
export function countCategoryFiles(node: CategoryNode): number {
  const paths = new Set<string>()
  const visit = (item: CategoryNode): void => {
    for (const filePath of item.filePaths) paths.add(normalizePathKey(filePath))
    for (const child of item.children) visit(child)
  }
  visit(node)
  return paths.size
}

/** 分类子树内的分类数量（含自身） */
export function countCategoryNodes(node: CategoryNode): number {
  return 1 + node.children.reduce((sum, child) => sum + countCategoryNodes(child), 0)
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
