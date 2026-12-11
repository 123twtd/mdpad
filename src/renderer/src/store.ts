import { ref, computed } from 'vue'
import type { TabInfo, ViewMode, AppSettings, FloatingPanelState, HistoryEntry, CategoryData, CategoryNode, FileCategory, SessionTabState, FileReadResult, SidebarModuleOrder, SidebarModuleWeights } from '../../shared/types'
import { detectFileCategory } from './utils/fileCategory'
import { DEFAULT_SETTINGS, clampSidebarWidth } from '../../shared/defaults'
import { normalizePathKey } from '../../shared/pathUtils'
import { isOfficeFile } from './lib/officePreview'
import { skinById, skinVariant, applyActiveSkin } from './lib/skinRegistry'
import { applySkinLayers } from './lib/skinLayers'
import { DEFAULT_LIGHT_SKIN, DEFAULT_DARK_SKIN, MAX_READING_TRANSLUCENCY } from '../../shared/skinManifest.mjs'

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
    kind: 'text',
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

/** 把标签移动到最终下标；顺序变化由 App.vue 的会话监听自动持久化 */
export function moveTab(tabId: string, targetIndex: number): boolean {
  const from = tabs.value.findIndex((tab) => tab.id === tabId)
  if (from === -1 || !Number.isFinite(targetIndex)) return false
  const to = Math.min(Math.max(0, Math.trunc(targetIndex)), tabs.value.length - 1)
  if (to === from) return false
  const [tab] = tabs.value.splice(from, 1)
  tabs.value.splice(to, 0, tab)
  return true
}

/** 相对移动一个位置，供右键菜单和键盘使用 */
export function moveTabByOffset(tabId: string, offset: number): boolean {
  const from = tabs.value.findIndex((tab) => tab.id === tabId)
  if (from === -1) return false
  return moveTab(tabId, from + offset)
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
  syncFloatingPanels()
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<void> {
  const updated = await window.mdpad.settings.set(patch)
  settings.value = updated
  if (patch.theme || patch.darkPalette) applyTheme(updated.theme)
  // 皮肤图层相关开关（图案 / 阅读区透底 / 前景 / 动效）不需要重算主题，但要重挂图层
  if (
    'skinPatterns' in patch ||
    'skinReadingTranslucency' in patch ||
    'skinForeground' in patch ||
    'skinMotion' in patch ||
    'skinFraming' in patch
  ) {
    syncSkinLayers()
  }
  // 侧边栏三项在 settings 之外另有独立 ref，任何来源的修改（设置面板、恢复默认）
  // 都要同步回来，否则界面不会跟随变化
  syncSidebarState(patch)
  if ('floatingPanels' in patch) syncFloatingPanels()
}

/** 当前实际生效的皮肤 id（模式回退之后的结果） */
export const activeSkinId = ref('')
/** 当前实际生效的模式 */
export const activeSkinMode = ref<'light' | 'dark'>('light')

/** 当前皮肤在当前模式下的那套配色（图层 / 令牌 / 透底上限都从它来） */
export function activeSkinVariant() {
  return skinVariant(activeSkinId.value, activeSkinMode.value)
}

/** 阅读区透底的实际生效值：用户设置与皮肤自己的对比度上限取小 */
export function effectiveReadingTranslucency(): number {
  const max = activeSkinVariant()?.limits.maxReadingTranslucency ?? 0
  return Math.min(MAX_READING_TRANSLUCENCY, Math.max(0, Math.min(settings.value.skinReadingTranslucency, max)))
}

/** 按当前设置重挂皮肤图层 */
export function syncSkinLayers(): void {
  const skin = skinById(activeSkinId.value)
  const variant = activeSkinVariant()
  applySkinLayers({
    skinId: activeSkinId.value,
    layers: variant?.layers ?? [],
    assets: skin?.assets ?? {},
    patterns: settings.value.skinPatterns,
    readingTranslucency: effectiveReadingTranslucency(),
    foreground: settings.value.skinForeground,
    motion: settings.value.skinMotion,
    framing: currentSkinFraming()
  })
}

/** 当前皮肤 + 当前模式下的逐层取景覆盖，转成以图层 id 为键的表 */
function currentSkinFraming(): Record<string, { size: string; position: string }> {
  const all = settings.value.skinFraming ?? {}
  const prefix = `${activeSkinId.value}:${activeSkinMode.value}:`
  const out: Record<string, { size: string; position: string }> = {}
  for (const [key, value] of Object.entries(all)) {
    if (!key.startsWith(prefix)) continue
    out[key.slice(prefix.length)] = value
  }
  return out
}

export function applyTheme(theme: 'light' | 'dark' | 'system'): void {
  const html = document.documentElement
  let dark = false
  if (theme === 'system') {
    dark = darkQuery.matches
  } else {
    dark = theme === 'dark'
  }

  const mode: 'light' | 'dark' = dark ? 'dark' : 'light'
  const requested = settings.value.darkPalette || DEFAULT_LIGHT_SKIN
  // 随包皮肤两种模式都有配色；导入包只有一套，模式对不上时落到该模式的默认皮肤。
  const effective = skinVariant(requested, mode)
    ? requested
    : dark
      ? DEFAULT_DARK_SKIN
      : DEFAULT_LIGHT_SKIN

  html.classList.toggle('dark', dark)
  activeSkinId.value = effective
  activeSkinMode.value = mode
  isDarkTheme.value = dark
  applyActiveSkin(effective, mode)
  syncSkinLayers()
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

/** 旧数据里同一文件可能被重复挂到多个分类；加载时按“树上第一个归属”收敛，只保留一处 */
function normalizeCategoryOwnership(nodes: CategoryNode[]): boolean {
  const seen = new Set<string>()
  let changed = false
  const visit = (items: CategoryNode[]): void => {
    for (const item of items) {
      const kept: string[] = []
      for (const filePath of item.filePaths) {
        const key = normalizePathKey(filePath)
        if (seen.has(key)) {
          changed = true
          continue
        }
        seen.add(key)
        kept.push(filePath)
      }
      if (kept.length !== item.filePaths.length) item.filePaths = kept
      visit(item.children)
    }
  }
  visit(nodes)
  return changed
}

export async function loadCategories(): Promise<void> {
  categoryData.value = await window.mdpad.category.load()
  if (normalizeCategoryOwnership(categoryData.value.roots)) await saveCategories()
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
export const sidebarAiHeight = ref(270)
export const sidebarHistoryOpen = ref(true)
export const sidebarCategoryOpen = ref(true)
export const sidebarAiOpen = ref(true)
export const sidebarModuleOrder = ref<SidebarModuleOrder>('ai-category-history')
export const sidebarModuleWeights = ref<SidebarModuleWeights>({ ...DEFAULT_SETTINGS.sidebarModuleWeights })

// 设置入口：通用设置只管工作台/编辑器/历史；AI 配置走独立的 AI 工作台
export type SettingsGroup = 'appearance' | 'layout' | 'startup' | 'editor' | 'behavior' | 'history' | 'about'
export const settingsVisible = ref(false)
export const settingsGroup = ref<SettingsGroup>('appearance')
/** AI 工作台：独立于通用设置的配置入口 */
export const aiWorkbenchVisible = ref(false)
/** AgentSettings 保存后 +1，AI 面板据此重新读取配置 */
export const aiConfigVersion = ref(0)

export function openSettings(group: SettingsGroup = 'appearance'): void {
  settingsGroup.value = group
  settingsVisible.value = true
}

/** 打开 AI 工作台时要落在哪个分组：对话里的「细粒度设置」直接进运行与权限 */
export type AiWorkbenchTab = 'model' | 'behavior' | 'runtime' | 'tools' | 'exts'
export const aiWorkbenchTab = ref<AiWorkbenchTab>('model')

export function openAiWorkbench(tab: AiWorkbenchTab = 'model'): void {
  aiWorkbenchTab.value = tab
  aiWorkbenchVisible.value = true
}

export function bumpAiConfig(): void {
  aiConfigVersion.value += 1
}


// 窗口内悬浮组件（默认关闭，避免启动时遮挡工作区）
export const floatingPanels = ref<FloatingPanelState[]>(
  DEFAULT_SETTINGS.floatingPanels.map((panel) => ({ ...panel }))
)

function syncFloatingPanels(): void {
  floatingPanels.value = settings.value.floatingPanels.map((panel) => ({ ...panel }))
}

/** 更新单个悬浮组件的位置、尺寸或折叠状态；几何值由组件和设置归一化共同约束 */
export async function updateFloatingPanel(
  id: string,
  patch: Partial<Omit<FloatingPanelState, 'id'>>
): Promise<void> {
  const next = settings.value.floatingPanels.map((panel) =>
    panel.id === id ? { ...panel, ...patch } : { ...panel }
  )
  // 拖动/缩放期间必须即时反映到本地状态；只把 IPC 落盘放到后面，
  // 否则松手后要等主进程回包，容器会先弹回旧位置，看起来“不跟手”。
  settings.value = { ...settings.value, floatingPanels: next }
  floatingPanels.value = next
  await updateSettings({ floatingPanels: next })
}

export async function setFloatingPanelOpen(id: string, open: boolean): Promise<void> {
  await updateFloatingPanel(id, { open })
}


export async function closeFloatingPanel(id = 'component-1'): Promise<void> {
  await setFloatingPanelOpen(id, false)
}

export async function toggleFloatingPanel(id = 'component-1'): Promise<void> {
  const panel = settings.value.floatingPanels.find((item) => item.id === id)
  if (!panel) return
  await setFloatingPanelOpen(id, !panel.open)
}

/** 多实例时把被操作的容器提到最上层；数组末尾对应更高的 z-index */
export async function focusFloatingPanel(id: string): Promise<void> {
  const panels = settings.value.floatingPanels
  const index = panels.findIndex((panel) => panel.id === id)
  if (index < 0 || index === panels.length - 1) return
  const next = [
    ...panels.slice(0, index),
    ...panels.slice(index + 1),
    panels[index]
  ].map((panel) => ({ ...panel }))
  settings.value = { ...settings.value, floatingPanels: next }
  floatingPanels.value = next
  await updateSettings({ floatingPanels: next })
}

/** 供后续多实例使用：复制当前容器位置，创建一个新的空组件 */
export async function createFloatingPanel(): Promise<void> {
  const source = settings.value.floatingPanels[0]
  const next = [
    ...settings.value.floatingPanels,
    {
      ...(source ?? DEFAULT_SETTINGS.floatingPanels[0]),
      id: `component-${Date.now().toString(36)}`,
      open: true,
      x: 24,
      y: 110,
      dock: 'none' as const,
      docked: false
    }
  ]
  await updateSettings({ floatingPanels: next })
}

/** 把设置中的侧边栏状态同步到独立 ref（UI 直接绑定 ref 才能即时响应）。
 *  传入 patch 时只同步本次被修改的字段，避免“设置页签”之类的操作顺带覆盖可见性。 */
function syncSidebarState(patch?: Partial<AppSettings>): void {
  if (!patch || 'sidebarVisible' in patch) sidebarVisible.value = settings.value.sidebarVisible
  if (!patch || 'sidebarTab' in patch) sidebarTab.value = settings.value.sidebarTab
  if (!patch || 'sidebarWidth' in patch) sidebarWidth.value = clampSidebarWidth(settings.value.sidebarWidth)
  if (!patch || 'sidebarHistoryHeight' in patch) sidebarHistoryHeight.value = settings.value.sidebarHistoryHeight
  if (!patch || 'sidebarAiHeight' in patch) sidebarAiHeight.value = settings.value.sidebarAiHeight
  if (!patch || 'sidebarHistoryOpen' in patch) sidebarHistoryOpen.value = settings.value.sidebarHistoryOpen
  if (!patch || 'sidebarCategoryOpen' in patch) sidebarCategoryOpen.value = settings.value.sidebarCategoryOpen
  if (!patch || 'sidebarAiOpen' in patch) sidebarAiOpen.value = settings.value.sidebarAiOpen
  if (!patch || 'sidebarModuleOrder' in patch) sidebarModuleOrder.value = settings.value.sidebarModuleOrder
  if (!patch || 'sidebarModuleWeights' in patch) sidebarModuleWeights.value = { ...settings.value.sidebarModuleWeights }
}

/** 折叠 / 展开侧边栏并持久化。所有入口（标题栏、侧栏按钮、快捷键）共用。 */
export async function setSidebarVisible(visible: boolean): Promise<void> {
  sidebarVisible.value = visible
  await updateSettings({ sidebarVisible: visible })
}

export async function toggleSidebar(): Promise<void> {
  await setSidebarVisible(!sidebarVisible.value)
}

/** 分栏方向快捷切换：左右并排 ↔ 上下分栏 */
export async function toggleSplitDirection(): Promise<void> {
  const next = settings.value.splitDirection === 'vertical' ? 'horizontal' : 'vertical'
  await updateSettings({ splitDirection: next })
}

/** 交换分栏顺序：编辑区在前 ↔ 预览区在前，左右/上下都适用 */
export async function toggleSplitOrder(): Promise<void> {
  const next = settings.value.splitOrder === 'preview-first' ? 'editor-first' : 'preview-first'
  await updateSettings({ splitOrder: next })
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
    darkPalette: d.darkPalette,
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
    imageStorageMode: d.imageStorageMode,
    imageEmbedFormat: d.imageEmbedFormat,
    splitRatio: d.splitRatio,
    splitDirection: d.splitDirection,
    splitOrder: d.splitOrder,
    categoryUncategorizedHeight: d.categoryUncategorizedHeight,
    sidebarHistoryHeight: d.sidebarHistoryHeight,
    sidebarAiHeight: d.sidebarAiHeight,
    sidebarHistoryOpen: d.sidebarHistoryOpen,
    sidebarCategoryOpen: d.sidebarCategoryOpen,
    sidebarAiOpen: d.sidebarAiOpen,
    sidebarModuleOrder: d.sidebarModuleOrder,
    sidebarModuleWeights: { ...d.sidebarModuleWeights },
    categoryExpandedIds: d.categoryExpandedIds,
    categoryExpandInitialized: d.categoryExpandInitialized,
    historyCollapsedGroups: d.historyCollapsedGroups,
    floatingPanels: d.floatingPanels.map((panel) => ({ ...panel }))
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
    kind: t.kind ?? 'text',
    // 未修改的已有文件不存全文，避免把大文件/大 Base64 塞进 settings.json
    content: t.isModified || !t.filePath ? t.content : undefined,
    encoding: t.encoding,
    lineEnding: t.lineEnding,
    fileCategory: t.fileCategory,
    isModified: t.isModified,
    viewMode: t.viewMode,
    cursorLine: t.cursorLine,
    cursorCol: t.cursorCol,
    scrollTop: t.scrollTop,
    fileIdentity: t.fileIdentity,
    fileSize: t.fileSize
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
  let relocatedAny = false
  for (const s of session) {
    const tab = createNewTab()
    tab.fileName = s.fileName || '无标题.md'
    tab.kind = s.kind ?? (s.filePath && isOfficeFile(s.filePath) ? 'office' : 'text')
    tab.encoding = s.encoding
    tab.lineEnding = s.lineEnding
    tab.fileCategory = s.fileCategory
    tab.viewMode = s.viewMode
    tab.cursorLine = s.cursorLine
    tab.cursorCol = s.cursorCol
    tab.scrollTop = s.scrollTop

    if (s.filePath) {
      let effectivePath = s.filePath
      tab.filePath = effectivePath
      if (tab.kind === 'office') {
        // Office 标签不读正文，只确认文件仍在；版式预览由标签自己重新生成。
        const stat = await window.mdpad.file.stat(effectivePath)
        if (!stat.exists) continue
        tab.fileSize = stat.size
        tab.fileMtimeMs = stat.mtimeMs
        tab.content = ''
        tab.originalContent = ''
        tab.isModified = false
        addTab(tab)
        restored++
        continue
      }
      let disk: FileReadResult | null = null
      try {
        disk = await window.mdpad.file.openPath(effectivePath)
      } catch {
        // 文件已删除/移动：先尝试按会话里保存的文件身份找回新路径
      }

      if (!disk && s.fileIdentity) {
        try {
          const relocated = await window.mdpad.file.relocate({
            oldPath: effectivePath,
            fileName: s.fileName,
            identity: s.fileIdentity,
            size: s.fileSize
          })
          if (relocated) {
            effectivePath = relocated.path
            tab.filePath = effectivePath
            disk = await window.mdpad.file.openPath(effectivePath)
            relocatedAny = true
          }
        } catch {
          // 重新定位失败时继续走“保留未保存正文”的恢复路径
        }
      }

      if (disk) {
        tab.encoding = disk.encoding
        tab.lineEnding = disk.lineEnding
        tab.fileMtimeMs = disk.mtimeMs
        tab.fileIdentity = disk.identity
        tab.fileSize = disk.size
        tab.originalContent = disk.content
        tab.fileCategory = detectFileCategory(effectivePath)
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
        tab.fileIdentity = s.fileIdentity
        tab.fileSize = s.fileSize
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
  if (relocatedAny) {
    await loadCategories()
    await loadHistory()
  }
  return restored
}

/* ---------- 打开文件（历史 / 分类 / 命令行共用） ---------- */

export async function openFileInTab(filePath: string, allowRelocate = true): Promise<TabInfo | null> {
  // 已打开则直接切换标签（Windows 下大小写 / 斜杠变体视为同一文件）
  const existing = findTabByPath(filePath)
  if (existing) {
    activeTabId.value = existing.id
    return existing
  }

  // Office 文档不按 UTF-8 文本硬读：作为只读版式标签打开，渲染交给 OfficeDocumentPane。
  if (isOfficeFile(filePath)) {
    const fileName = filePath.split(/[\\/]/).pop() || filePath
    const category = detectFileCategory(filePath)
    const stat = await window.mdpad.file.stat(filePath)
    if (!stat.exists) return null
    const tab = createNewTab()
    tab.filePath = filePath
    tab.fileName = fileName
    tab.kind = 'office'
    tab.content = ''
    tab.originalContent = ''
    tab.fileCategory = category
    tab.fileMtimeMs = stat.mtimeMs
    tab.fileSize = stat.size
    tab.isModified = false
    tab.viewMode = 'preview'
    addTab(tab)
    try {
      await window.mdpad.history.add({
        filePath,
        fileName,
        fileSize: stat.size,
        fileCategory: category
      })
      await loadHistory()
    } catch (historyError) {
      console.error('记录历史失败:', historyError)
    }
    return tab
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
    tab.fileIdentity = result.identity
    tab.fileSize = result.size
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
    if (allowRelocate) {
      const known = historyList.value.find(
        (entry) => normalizePathKey(entry.filePath) === normalizePathKey(filePath)
      )
      const fileName = filePath.split(/[\\/]/).pop() || filePath
      try {
        const relocated = await window.mdpad.file.relocate({
          oldPath: filePath,
          fileName,
          size: known?.fileSize
        })
        if (relocated && normalizePathKey(relocated.path) !== normalizePathKey(filePath)) {
          return openFileInTab(relocated.path, false)
        }
      } catch (relocateError) {
        console.error('重新定位文件失败:', relocateError)
      }
    }
    return null
  }
}

/* ---------- 虚拟分类辅助 ---------- */

export interface FlatCategory {
  id: string
  /** 含父级路径的完整显示名，如 "文档 / 笔记" */
  label: string
  /** 仅父级路径，如 "文档"；根分类为空 */
  parentLabel: string
  node: CategoryNode
}

/** 将分类树展平为可选列表（用于"添加到分类"选择器） */
export function flattenCategories(nodes: CategoryNode[], parentLabel = ''): FlatCategory[] {
  const out: FlatCategory[] = []
  for (const n of nodes) {
    const label = parentLabel ? `${parentLabel} / ${n.name}` : n.name
    out.push({ id: n.id, label, parentLabel, node: n })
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

interface CategoryLocation {
  node: CategoryNode
  parent: CategoryNode | null
  siblings: CategoryNode[]
  index: number
}

function findCategoryLocation(
  nodes: CategoryNode[],
  id: string,
  parent: CategoryNode | null = null
): CategoryLocation | undefined {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]
    if (node.id === id) return { node, parent, siblings: nodes, index }
    const found = findCategoryLocation(node.children, id, node)
    if (found) return found
  }
  return undefined
}

function categoryContains(node: CategoryNode, id: string): boolean {
  if (node.id === id) return true
  return node.children.some((child) => categoryContains(child, id))
}

export type CategoryMoveResult = 'ok' | 'not-found' | 'self' | 'cycle' | 'duplicate'

/**
 * 移动分类子树：可以放到某个分类的前/后，也可以直接放进某个分类内部。
 * targetNodeId 为 null 表示移到根目录末尾。
 * 不允许把分类放进自己的子树；目标层级已有同名分类时拒绝，避免出现两个同名分类。
 */
export async function moveCategoryNode(
  nodeId: string,
  targetNodeId: string | null,
  position: 'before' | 'after' | 'inside'
): Promise<CategoryMoveResult> {
  if (!nodeId) return 'not-found'
  const source = findCategoryLocation(categoryData.value.roots, nodeId)
  if (!source) return 'not-found'

  let siblings: CategoryNode[]
  let insertion: number

  if (targetNodeId === null) {
    siblings = categoryData.value.roots
    insertion = siblings.length
  } else {
    if (targetNodeId === nodeId) return 'self'
    const target = findCategoryLocation(categoryData.value.roots, targetNodeId)
    if (!target) return 'not-found'
    // 不能把父分类放进自己的后代，否则整棵子树会从根上断开
    if (categoryContains(source.node, targetNodeId)) return 'cycle'

    if (position === 'inside') {
      siblings = target.node.children
      insertion = siblings.length
    } else {
      siblings = target.siblings
      insertion = target.index + (position === 'after' ? 1 : 0)
    }
  }

  // 目标层级不允许出现同名分类；源节点自己不算冲突
  if (siblings.some((item) => item.id !== nodeId && item.name === source.node.name)) {
    return 'duplicate'
  }

  const previousRoots = JSON.parse(JSON.stringify(categoryData.value.roots)) as CategoryNode[]
  source.siblings.splice(source.index, 1)
  if (siblings === source.siblings && source.index < insertion) insertion -= 1
  insertion = Math.min(Math.max(0, insertion), siblings.length)
  siblings.splice(insertion, 0, source.node)

  try {
    await saveCategories()
  } catch (error) {
    categoryData.value.roots = previousRoots
    throw error
  }
  return 'ok'
}

/** 兼容右键上移 / 下移：只关心是否成功 */
export async function reorderCategoryNode(
  nodeId: string,
  targetNodeId: string,
  position: 'before' | 'after'
): Promise<boolean> {
  return (await moveCategoryNode(nodeId, targetNodeId, position)) === 'ok'
}

/** 分类内文件拖动：把文件放到目标文件的前面或后面；文件在树中仍只保留一个归属 */
export async function reorderFileInCategory(
  nodeId: string,
  filePath: string,
  targetFilePath: string,
  position: 'before' | 'after'
): Promise<boolean> {
  const targetNode = findCategoryNode(categoryData.value.roots, nodeId)
  if (!targetNode) return false
  const key = normalizePathKey(filePath)
  const targetKey = normalizePathKey(targetFilePath)
  if (key === targetKey) return false
  const targetIndex = targetNode.filePaths.findIndex((path) => normalizePathKey(path) === targetKey)
  if (targetIndex === -1) return false

  const previous = new Map<CategoryNode, string[]>()
  const remember = (item: CategoryNode): void => {
    if (!previous.has(item)) previous.set(item, [...item.filePaths])
  }
  const sourceIndexInTarget = targetNode.filePaths.findIndex((path) => normalizePathKey(path) === key)
  remember(targetNode)

  const visit = (nodes: CategoryNode[]): void => {
    for (const item of nodes) {
      if (item !== targetNode && item.filePaths.some((path) => normalizePathKey(path) === key)) {
        remember(item)
        item.filePaths = item.filePaths.filter((path) => normalizePathKey(path) !== key)
      }
      visit(item.children)
    }
  }
  visit(categoryData.value.roots)
  if (sourceIndexInTarget !== -1) {
    targetNode.filePaths = targetNode.filePaths.filter((path) => normalizePathKey(path) !== key)
  }

  let insertion = targetIndex
  if (sourceIndexInTarget !== -1 && sourceIndexInTarget < targetIndex) insertion -= 1
  if (position === 'after') insertion += 1
  insertion = Math.min(Math.max(0, insertion), targetNode.filePaths.length)
  targetNode.filePaths.splice(insertion, 0, filePath)

  try {
    await saveCategories()
  } catch (error) {
    for (const [item, paths] of previous) item.filePaths = paths
    throw error
  }
  return true
}

/**
 * 将文件路径加入指定分类。
 * 文件在分类树里只能有一个归属：加入新分类时会先从旧分类移除，
 * 避免同一文件同时挂在两个分类下、两行都显示为选中。
 */
export async function addFileToCategoryById(nodeId: string, filePath: string): Promise<boolean> {
  const node = findCategoryNode(categoryData.value.roots, nodeId)
  if (!node) return false
  const key = normalizePathKey(filePath)
  if (node.filePaths.some((p) => normalizePathKey(p) === key)) return false

  const previous = new Map<CategoryNode, string[]>()
  const remember = (item: CategoryNode): void => {
    if (!previous.has(item)) previous.set(item, [...item.filePaths])
  }
  const visit = (nodes: CategoryNode[]): void => {
    for (const item of nodes) {
      if (item !== node && item.filePaths.some((p) => normalizePathKey(p) === key)) {
        remember(item)
        item.filePaths = item.filePaths.filter((p) => normalizePathKey(p) !== key)
      }
      visit(item.children)
    }
  }
  remember(node)
  node.filePaths.push(filePath)
  visit(categoryData.value.roots)
  try {
    await saveCategories()
  } catch (error) {
    for (const [item, paths] of previous) item.filePaths = paths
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

/** 某文件所属的分类名；文件在分类树中只有一个归属，因此通常只有一项 */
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
