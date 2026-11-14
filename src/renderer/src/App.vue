<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessageBox, ElMessage } from 'element-plus'
import {
  initApp, activeTab, activeTabId, tabs, settings, createNewTab, addTab, closeTab,
  updateTabContent, markTabSaved, setTabFilePath, setTabViewMode, switchToNextTab,
  switchToPrevTab, closeAllTabs, closeOtherTabs, loadHistory, sidebarVisible, updateSettings,
  openFileInTab, categoryData, flattenCategories, addFileToCategoryById, saveCategories,
  persistSession, restoreSession, isDarkTheme, historyList, toggleSidebar
} from './store'
import type { StartupAnimationVariant, TabInfo } from '../../shared/types'
import TitleBar from './components/TitleBar.vue'
import TabBar from './components/TabBar.vue'
import Sidebar from './components/Sidebar.vue'
import EditorPane from './components/EditorPane.vue'
import PreviewPane from './components/PreviewPane.vue'
import SplitView from './components/SplitView.vue'
import StatusBar from './components/StatusBar.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import ShortcutsDialog from './components/ShortcutsDialog.vue'
import MarkdownGuideDialog from './components/MarkdownGuideDialog.vue'
import StartupSplash, { type StartupStage } from './components/StartupSplash.vue'
import StartupPreview from './components/StartupPreview.vue'
import { STARTUP_TIMELINE } from './lib/startupTimeline'
import AppIcon from './components/AppIcon.vue'
import TypeBadge from './components/TypeBadge.vue'
import { detectFileCategory } from './utils/fileCategory'
import { isImageFile, isImageMime } from './lib/imageEmbed'
import { requestImageInsert } from './store'

/* ---------- 生命周期 ---------- */

let cleanupOpenFile: (() => void) | null = null
let cleanupRequestClose: (() => void) | null = null

/** initApp 完成前不挂载侧栏 / 编辑器，避免组件用默认设置初始化后与磁盘设置打架 */
const appInitialized = ref(false)
const startupVisible = ref(false)
const startupStage = ref<StartupStage>('initialize')
let startupHideTimer: number | null = null
let startupShownAt = 0

function skipStartup(): void {
  startupVisible.value = false
  if (startupHideTimer !== null) {
    window.clearTimeout(startupHideTimer)
    startupHideTimer = null
  }
}

/** initApp 完成前到达的打开请求先排队，避免设置未加载就打开文件 */
let appReady = false
const pendingOpenPaths: string[] = []

// 监听必须在 setup 阶段同步注册：冷启动时主进程会在 ready-to-show 立即推送
// 双击/右键打开的文件，等到 onMounted（initApp 之后）就晚了。
cleanupOpenFile = window.mdpad.app.onOpenFile((filePath: string) => {
  if (!appReady) {
    pendingOpenPaths.push(filePath)
    return
  }
  void openFileInTab(filePath)
})
cleanupRequestClose = window.mdpad.window.onRequestClose(() => {
  void handleWindowCloseRequest()
})

onMounted(async () => {
  try {
    await initApp()
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    startupVisible.value = settings.value.startupAnimationEnabled && !reducedMotion
    if (startupVisible.value) startupShownAt = Date.now()
    startupStage.value = 'restore'
    appReady = true

  // 恢复上次会话
  await restoreSession()

  // 再处理启动参数带进来的文件（双击 / 右键“用 MdPad 打开”）
  while (pendingOpenPaths.length > 0) {
    const p = pendingOpenPaths.shift() as string
    const tab = await openFileInTab(p)
    if (!tab) ElMessage.warning(`无法打开：${p}`)
  }

  // 设计决策：冷启动不自动创建无标题文档。
  // 管理器定位下，自动产生的空脏标签只会干扰“未保存”判定与会话恢复；
  // 首页展示欢迎态（主操作 + 最近文件），新建仅由用户显式触发（Ctrl+N / 按钮）。

    appInitialized.value = true
    startupStage.value = 'ready'
  } catch (error) {
    console.error('[MdPad] 工作区初始化失败', error)
    appReady = true
    appInitialized.value = true
    startupStage.value = 'ready'
    ElMessage.error('工作区初始化失败，部分本地状态可能未能恢复')
  } finally {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const minDuration = reducedMotion ? 420 : STARTUP_TIMELINE.holdUntil
    if (startupVisible.value) {
      startupHideTimer = window.setTimeout(() => {
        startupVisible.value = false
        startupHideTimer = null
      }, Math.max(0, minDuration - (startupShownAt ? Date.now() - startupShownAt : 0)))
    }
  }

  window.addEventListener('keydown', handleGlobalKeydown)
  // 粘贴拦截需在捕获阶段：剪贴板含图片时先于 CodeMirror 处理
  window.addEventListener('paste', handleGlobalPaste, true)
  // 阻止拖放文件时浏览器默认打开文件的行为
  window.addEventListener('dragover', preventDefault)
  window.addEventListener('drop', preventDefault)
  // 每 2 秒检查一次打开文件的 mtime（文件量小，轮询成本可接受）
  filePollTimer = window.setInterval(() => void pollOpenFiles(), 2000)
})

onUnmounted(() => {
  cleanupOpenFile?.()
  cleanupRequestClose?.()
  if (startupHideTimer !== null) {
    window.clearTimeout(startupHideTimer)
    startupHideTimer = null
  }
  if (filePollTimer) {
    window.clearInterval(filePollTimer)
    filePollTimer = null
  }
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('paste', handleGlobalPaste, true)
  window.removeEventListener('dragover', preventDefault)
  window.removeEventListener('drop', preventDefault)
})

function preventDefault(e: Event): void {
  e.preventDefault()
}

/* ---------- 文件操作 ---------- */

async function handleOpenFile(): Promise<void> {
  const filePaths = await window.mdpad.file.open()
  if (!filePaths.length) return
  let failed = 0
  for (const filePath of filePaths) {
    const tab = await openFileInTab(filePath)
    if (!tab) failed++
  }
  if (failed > 0) {
    ElMessage.error(`${failed} 个文件打开失败，文件可能已被移动或删除`)
  }
}

function handleNewFile(): void {
  addTab(createNewTab())
}

/** 正在写盘的标签：轮询到 mtime 变化时不能把它误判成“外部修改” */
const savingTabIds = new Set<string>()

/** 保存后刷新 mtime 基线，避免下一次轮询把本次写入当成外部修改 */
async function refreshTabStat(tab: TabInfo): Promise<void> {
  if (!tab.filePath) return
  try {
    const stat = await window.mdpad.file.stat(tab.filePath)
    if (stat.exists) tab.fileMtimeMs = stat.mtimeMs
  } catch {
    // 统计失败不影响保存结果；下一次轮询会重新尝试
  }
}

/** 保存单个标签；返回是否成功（无路径时走另存为，取消则 false） */
async function saveTab(tab: TabInfo): Promise<boolean> {
  savingTabIds.add(tab.id)
  // 捕获本次真正写盘的内容；保存期间用户可能继续输入
  const contentToSave = tab.content
  try {
    if (tab.filePath) {
      await window.mdpad.file.save({
        filePath: tab.filePath,
        content: contentToSave,
        encoding: tab.encoding,
        lineEnding: tab.lineEnding
      })
      await refreshTabStat(tab)
      markTabSaved(tab.id, contentToSave)
      await persistSession()
      return true
    }
    const savedPath = await window.mdpad.file.saveAs(
      contentToSave,
      defaultSaveName(tab),
      tab.encoding,
      tab.lineEnding
    )
    if (!savedPath) return false
    const fileName = savedPath.split(/[\\/]/).pop() || savedPath
    const category = detectFileCategory(savedPath)
    setTabFilePath(tab.id, savedPath, fileName, category)
    await refreshTabStat(tab)
    markTabSaved(tab.id, contentToSave)
    await window.mdpad.history.add({
      filePath: savedPath,
      fileName,
      fileSize: new TextEncoder().encode(contentToSave).length,
      fileCategory: category
    })
    await loadHistory()
    await persistSession()
    return true
  } finally {
    savingTabIds.delete(tab.id)
  }
}

const saveHint = ref('')

// 保存提示是针对具体文件的，切换标签后必须清空，
// 否则状态栏会继续显示上一个文件的“已保存”时间
watch(activeTabId, () => {
  saveHint.value = ''
})

async function handleSave(): Promise<void> {
  const tab = activeTab.value
  if (!tab) return
  try {
    const ok = await saveTab(tab)
    if (ok) {
      saveHint.value = `已保存 ${new Date().toTimeString().slice(0, 8)}`
    }
  } catch (e) {
    ElMessage.error(`保存失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

async function handleSaveAs(): Promise<void> {
  const tab = activeTab.value
  if (!tab) return
  savingTabIds.add(tab.id)
  const contentToSave = tab.content
  try {
    const savedPath = await window.mdpad.file.saveAs(
      contentToSave,
      defaultSaveName(tab),
      tab.encoding,
      tab.lineEnding
    )
    if (!savedPath) return
    const fileName = savedPath.split(/[\\/]/).pop() || savedPath
    const category = detectFileCategory(savedPath)
    setTabFilePath(tab.id, savedPath, fileName, category)
    await refreshTabStat(tab)
    markTabSaved(tab.id, contentToSave)
    await window.mdpad.history.add({
      filePath: savedPath,
      fileName,
      fileSize: new TextEncoder().encode(contentToSave).length,
      fileCategory: category
    })
    await loadHistory()
    await persistSession()
    saveHint.value = `已另存为 ${new Date().toTimeString().slice(0, 8)}`
  } catch (e) {
    ElMessage.error(`另存为失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    savingTabIds.delete(tab.id)
  }
}

async function handleCloseTab(tabId: string): Promise<void> {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (tab && tab.isModified) {
    try {
      await ElMessageBox.confirm(
        `"${tab.fileName}" 有未保存的更改，是否保存？`,
        '关闭标签',
        {
          distinguishCancelAndClose: true,
          confirmButtonText: '保存',
          cancelButtonText: '不保存',
          type: 'warning'
        }
      )
      const ok = await saveTab(tab)
      if (!ok) return // 用户取消了另存为
    } catch (action) {
      // element-plus 开启 distinguishCancelAndClose 后：
      // "不保存"按钮 reject "cancel" → 继续关闭；右上角 × / ESC（"close"）→ 中止
      if (action !== 'cancel') return
    }
  }
  closeTab(tabId)
  await persistSession()
}

/* ---------- 窗口关闭（含 Alt+F4） ---------- */

let closing = false

async function handleWindowCloseRequest(): Promise<void> {
  if (closing) return
  // 仅提示"真正有内容且未保存"的标签，空白新标签不打扰用户
  const dirty = tabs.value.filter((t) => t.isModified && (t.filePath || t.content.trim() !== ''))

  if (dirty.length === 0 || !settings.value.confirmOnClose) {
    await finishClose()
    return
  }

  const names = dirty.map((t) => t.fileName).slice(0, 3).join('、')
  const more = dirty.length > 3 ? ` 等 ${dirty.length} 个文件` : ''
  try {
    await ElMessageBox.confirm(`${names}${more} 有未保存的更改。`, '关闭 MdPad', {
      distinguishCancelAndClose: true,
      confirmButtonText: '保存并关闭',
      cancelButtonText: '不保存直接关闭',
      type: 'warning'
    })
    for (const t of dirty) {
      const ok = await saveTab(t)
      if (!ok) return // 用户取消另存为 → 中止关闭
    }
  } catch (action) {
    // cancel = 点了"不保存直接关闭"；close = 点了 X / ESC，视为取消关闭
    if (action !== 'cancel') return
  }
  await finishClose()
}

async function finishClose(): Promise<void> {
  closing = true
  await persistSession()
  await window.mdpad.window.forceClose()
}

/* ---------- 外部文件变更检测 ---------- */

/** 从磁盘重新加载一个标签；会丢弃该标签当前的未保存修改 */
async function reloadTabFromDisk(tab: TabInfo, announce = true): Promise<boolean> {
  if (!tab.filePath) return false
  try {
    const result = await window.mdpad.file.openPath(tab.filePath)
    tab.content = result.content
    tab.originalContent = result.content
    tab.encoding = result.encoding
    tab.lineEnding = result.lineEnding
    tab.fileCategory = detectFileCategory(tab.filePath)
    tab.isModified = false
    tab.fileMtimeMs = result.mtimeMs
    tab.cursorLine = 1
    tab.cursorCol = 1
    tab.scrollTop = 0
    tab.reloadToken = (tab.reloadToken ?? 0) + 1
    if (announce) ElMessage.info(`已重新加载：${tab.fileName}`)
    return true
  } catch (e) {
    ElMessage.error(`重新加载失败：${e instanceof Error ? e.message : String(e)}`)
    return false
  }
}

const handlingExternalChange = new Set<string>()
let filePollTimer: number | null = null
let pollingFiles = false

/**
 * 轮询打开文件的 mtime：
 * - 未修改：自动重新加载并提示
 * - 已修改：弹窗让用户在“重新加载 / 保留当前编辑”之间选择
 * - 正在保存：跳过，避免把自己的写入误判成外部修改
 */
async function pollOpenFiles(): Promise<void> {
  if (closing || pollingFiles) return
  pollingFiles = true
  try {
    for (const tab of tabs.value) {
      if (!tab.filePath || savingTabIds.has(tab.id) || handlingExternalChange.has(tab.id)) continue

      // 首次遇到没有基线的标签（例如旧版本恢复的会话）：先记录，不提示
      if (tab.fileMtimeMs === undefined) {
        await refreshTabStat(tab)
        continue
      }

      const stat = await window.mdpad.file.stat(tab.filePath)
      if (!stat.exists) {
        if (tab.fileMtimeMs !== -1) {
          tab.fileMtimeMs = -1
          ElMessage.warning(`"${tab.fileName}" 已被删除或移动；当前内容仍保留在标签中。`)
        }
        continue
      }
      if (stat.mtimeMs === tab.fileMtimeMs) continue

      handlingExternalChange.add(tab.id)
      try {
        if (!tab.isModified) {
          await reloadTabFromDisk(tab, true)
          continue
        }

        try {
          await ElMessageBox.confirm(
            `"${tab.fileName}" 已被其他程序修改。重新加载会丢弃当前未保存的修改。`,
            '检测到外部修改',
            {
              distinguishCancelAndClose: true,
              confirmButtonText: '重新加载',
              cancelButtonText: '保留当前编辑',
              type: 'warning'
            }
          )
          await reloadTabFromDisk(tab, true)
        } catch (action) {
          // cancel = 保留当前编辑；close（X/ESC）也按暂时保留处理，
          // 统一更新基线，避免每 2 秒重复弹窗
          tab.fileMtimeMs = stat.mtimeMs
          if (action === 'cancel') {
            ElMessage.warning('已保留当前编辑；保存时会覆盖磁盘上的版本。')
          }
        }
      } finally {
        handlingExternalChange.delete(tab.id)
      }
    }
  } finally {
    pollingFiles = false
  }
}

/* ---------- 自动保存 ---------- */

let autoSaveTimer: number | null = null

watch(
  // 只比较内容维度：用字符串长度做 key 会漏掉“等长替换”（如改一个字符）
  () => tabs.value.map((t) => t.content),
  () => {
    if (!settings.value.autoSave) return
    if (autoSaveTimer) window.clearTimeout(autoSaveTimer)
    autoSaveTimer = window.setTimeout(() => void autoSaveNow(), settings.value.autoSaveDelay)
  }
)

async function autoSaveNow(): Promise<void> {
  if (!settings.value.autoSave) return
  for (const t of tabs.value) {
    // 新文件不自动创建，避免产生意外文件
    if (t.isModified && t.filePath) {
      savingTabIds.add(t.id)
      const contentToSave = t.content
      try {
        await window.mdpad.file.save({
          filePath: t.filePath,
          content: contentToSave,
          encoding: t.encoding,
          lineEnding: t.lineEnding
        })
        await refreshTabStat(t)
        markTabSaved(t.id, contentToSave)
        saveHint.value = `已自动保存 ${new Date().toTimeString().slice(0, 8)}`
      } catch (e) {
        console.error('自动保存失败:', e)
        ElMessage.error(`自动保存失败：${e instanceof Error ? e.message : String(e)}`)
      } finally {
        savingTabIds.delete(t.id)
      }
    }
  }
}

/* ---------- 会话持久化 ---------- */

let sessionTimer: number | null = null
watch(
  () => [
    activeTabId.value,
    tabs.value.length,
    tabs.value.map((t) => `${t.filePath ?? ''}:${t.viewMode}`).join('|')
  ],
  () => {
    if (sessionTimer) window.clearTimeout(sessionTimer)
    sessionTimer = window.setTimeout(() => void persistSession(), 500)
  }
)

/* ---------- 图片内嵌（粘贴 / 拖放 / 工具栏） ---------- */

/** 未保存新文档的默认文件名：带时间戳避免重名，默认 .md 扩展 */
function defaultSaveName(tab: TabInfo): string {
  if (!tab.fileName.startsWith('无标题')) return tab.fileName
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `未命名-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.md`
}

/**
 * 把图片路由到编辑器内嵌：
 * - 当前是 Markdown 标签 → 直接插（预览模式先切回编辑）
 * - 首页无标签 → 新建一个 Markdown 标签再插（用户主动行为，不算自动建标签）
 * - 当前是非 Markdown 标签 → 提示并忽略（往 .json 里塞图片语法没有意义）
 */
function routeImagesToEditor(images: File[]): void {
  let tab = activeTab.value
  if (!tab) {
    // 首页无标签：用户主动粘贴/拖放图片，新建一个 Markdown 标签承接
    tab = createNewTab()
    addTab(tab)
  } else if (tab.fileCategory !== 'markdown') {
    ElMessage.warning('仅 Markdown 文档支持内嵌图片')
    return
  }
  if (tab.viewMode === 'preview') setTabViewMode(tab.id, 'edit')
  requestImageInsert(images)
}

/** 窗口级粘贴拦截：剪贴板含图片时内嵌，而非被纯文本编辑器丢弃 */
function handleGlobalPaste(e: ClipboardEvent): void {
  // 焦点在搜索框等普通输入控件里时不应劫持粘贴
  const target = e.target as HTMLElement | null
  if (target?.closest('input, textarea')) return
  const images = Array.from(e.clipboardData?.files ?? []).filter((f) => isImageMime(f.type))
  if (images.length === 0) return
  e.preventDefault()
  e.stopPropagation()
  // 首页无标签时也允许粘贴图片：routeImagesToEditor 会新建 Markdown 标签承接，
  // 与拖放 / 工具栏“插入图片”的行为保持一致。
  routeImagesToEditor(images)
}

/** 三种导出共用入口：单文件 Markdown / 资料包 ZIP / 单文件 HTML */
async function handleExport(kind: 'markdown' | 'bundle' | 'html'): Promise<void> {
  const tab = activeTab.value
  if (!tab) return
  if (tab.fileCategory !== 'markdown') {
    ElMessage.warning('仅 Markdown 文档支持导出')
    return
  }
  const request = {
    content: tab.content,
    defaultName: tab.fileName,
    sourcePath: tab.filePath
  }
  try {
    const result =
      kind === 'markdown'
        ? await window.mdpad.export.markdown(request)
        : kind === 'bundle'
          ? await window.mdpad.export.bundle(request)
          : await window.mdpad.export.html(request)
    if (!result) return

    ElMessage.success(
      result.assetCount > 0
        ? `已导出：${result.filePath}（资源 ${result.assetCount} 个）`
        : `已导出：${result.filePath}`
    )
    if (result.warnings.length > 0) {
      await ElMessageBox.alert(result.warnings.join('\n'), '导出完成，但有以下提示', {
        confirmButtonText: '知道了',
        type: 'warning',
        customClass: 'export-warning-dialog'
      })
    }
  } catch (error) {
    ElMessage.error(`导出失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 工具栏“插入图片”：用隐藏 file input 选取，得到真实 File 对象 */
function handleInsertImage(): void {  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.multiple = true
  input.style.display = 'none'
  input.addEventListener('change', () => {
    const files = Array.from(input.files ?? [])
    input.remove()
    if (files.length > 0) routeImagesToEditor(files)
  })
  // 用户取消选择时不会触发 change，需要自行清理临时节点
  input.addEventListener('cancel', () => input.remove())
  document.body.appendChild(input)
  input.click()
}

/* ---------- 拖放打开文件 ---------- */

const isDragging = ref(false)

function onDragOver(e: DragEvent): void {
  e.preventDefault()
  if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
    isDragging.value = true
  }
}

function onDragLeave(e: DragEvent): void {
  // 只有真正离开窗口时才隐藏遮罩
  if (e.relatedTarget === null) isDragging.value = false
}

function onDrop(e: DragEvent): void {
  e.preventDefault()
  isDragging.value = false
  const dropped = Array.from(e.dataTransfer?.files ?? [])
  if (dropped.length === 0) return
  // 图片 → 内嵌到当前 Markdown 文档；其余文件 → 开标签
  const images = dropped.filter(
    (f) => isImageMime(f.type) || isImageFile(window.mdpad.app.getPathForFile(f))
  )
  if (images.length > 0) routeImagesToEditor(images)
  for (const f of dropped) {
    if (images.includes(f)) continue
    const p = window.mdpad.app.getPathForFile(f)
    if (p) void openFileInTab(p)
  }
}

/* ---------- 添加到分类 ---------- */

const addCategoryDialogVisible = ref(false)
const addCategoryTarget = ref<{ filePath: string; fileName: string } | null>(null)
const addCategorySelectedId = ref<string | null>(null)

const flatCategories = computed(() => flattenCategories(categoryData.value.roots))

/** 由标签右键触发 */
function openAddCategoryDialog(tabId: string): void {
  const tab = tabs.value.find((t) => t.id === tabId)
  if (!tab?.filePath) return
  openAddCategoryForPath(tab.filePath, tab.fileName)
}

/** 由历史记录 / 分类面板触发（只需路径） */
function openAddCategoryForPath(filePath: string, fileName?: string): void {
  addCategoryTarget.value = {
    filePath,
    fileName: fileName || filePath.split(/[\\/]/).pop() || filePath
  }
  addCategorySelectedId.value = flatCategories.value[0]?.id ?? null
  addCategoryDialogVisible.value = true
}

async function confirmAddToCategory(): Promise<void> {
  const target = addCategoryTarget.value
  if (!target || !addCategorySelectedId.value) return
  let ok = false
  try {
    ok = await addFileToCategoryById(addCategorySelectedId.value, target.filePath)
  } catch (e) {
    ElMessage.error(`保存分类失败：${e instanceof Error ? e.message : String(e)}`)
    return
  }
  if (ok) {
    const cat = flatCategories.value.find((c) => c.id === addCategorySelectedId.value)
    ElMessage.success(`已将"${target.fileName}"添加到「${cat?.label ?? '分类'}」`)
    // 顺带切到分类页签，让用户看到结果
    await updateSettings({ sidebarVisible: true })
  } else {
    ElMessage.info('该文件已在此分类中')
  }
  addCategoryDialogVisible.value = false
}

/** 对话框内没有分类时的兜底：命名后创建顶级分类并选中 */
async function createCategoryInDialog(): Promise<void> {
  try {
    const { value } = await ElMessageBox.prompt('输入分类名称', '新建分类', {
      confirmButtonText: '创建',
      cancelButtonText: '取消',
      inputValue: '新分类',
      inputValidator: (input: string) => {
        const name = input.trim()
        if (!name) return '分类名称不能为空'
        if (categoryData.value.roots.some((node) => node.name.trim().toLowerCase() === name.toLowerCase())) {
          return '已存在同名顶级分类'
        }
        return true
      }
    })
    const name = value?.trim()
    if (!name) return
    const node = {
      id: `cat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      children: [],
      filePaths: []
    }
    categoryData.value.roots.push(node)
    try {
      await saveCategories()
    } catch (error) {
      categoryData.value.roots = categoryData.value.roots.filter((item) => item.id !== node.id)
      ElMessage.error(`保存分类失败：${error instanceof Error ? error.message : String(error)}`)
      return
    }
    addCategorySelectedId.value = node.id
  } catch {
    /* 用户取消 */
  }
}

/* ---------- 设置 / 快捷键面板 ---------- */

const settingsVisible = ref(false)
const startupPreviewVariant = ref<StartupAnimationVariant | null>(null)

function openStartupPreview(variant: StartupAnimationVariant): void {
  startupPreviewVariant.value = variant
}

function closeStartupPreview(): void {
  startupPreviewVariant.value = null
}
const shortcutsVisible = ref(false)
const guideVisible = ref(false)

async function handleClearHistory(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定清空全部历史记录吗？固定项也会一并清除。', '清空历史记录', {
      confirmButtonText: '清空',
      cancelButtonText: '取消',
      type: 'warning'
    })
  } catch {
    return
  }
  await window.mdpad.history.clear()
  await loadHistory()
  ElMessage.success('历史记录已清空')
}

/* ---------- 全局快捷键 ---------- */

function jumpToTab(index: number): void {
  const tab = tabs.value[index]
  if (tab) activeTabId.value = tab.id
}

function handleGlobalKeydown(e: KeyboardEvent): void {
  const ctrl = e.ctrlKey || e.metaKey

  // F1：快捷键列表
  if (e.key === 'F1') {
    e.preventDefault()
    shortcutsVisible.value = true
    return
  }
  // F2：Markdown 语法指南
  if (e.key === 'F2') {
    e.preventDefault()
    guideVisible.value = true
    return
  }
  // Alt + 数字：跳转到第 N 个标签（Ctrl+数字保留给视图模式）
  if (e.altKey && !ctrl && /^[1-8]$/.test(e.key)) {
    e.preventDefault()
    jumpToTab(Number(e.key) - 1)
    return
  }
  if (!ctrl) return

  if (e.key === 'n') { e.preventDefault(); handleNewFile() }
  else if (e.key === 'o') { e.preventDefault(); void handleOpenFile() }
  else if (e.shiftKey && e.key === 'S') { e.preventDefault(); void handleSaveAs() }
  else if (e.key === 's') { e.preventDefault(); void handleSave() }
  else if (e.shiftKey && e.key === 'W') { e.preventDefault(); void closeAllWithConfirm() }
  else if (e.key === 'w') { e.preventDefault(); if (activeTab.value) void handleCloseTab(activeTab.value.id) }
  else if (e.key === 'Tab') { e.preventDefault(); if (e.shiftKey) switchToPrevTab(); else switchToNextTab() }
  else if (e.key === '1') { e.preventDefault(); if (activeTab.value) setTabViewMode(activeTab.value.id, 'edit') }
  else if (e.key === '2') { e.preventDefault(); if (activeTab.value) setTabViewMode(activeTab.value.id, 'preview') }
  else if (e.key === '3') { e.preventDefault(); if (activeTab.value) setTabViewMode(activeTab.value.id, 'split') }
  else if (e.key === '\\') { e.preventDefault(); void toggleSidebar() }
  else if (e.key === ',') { e.preventDefault(); settingsVisible.value = true }
}

/** 关闭所有标签前确认未保存内容 */
async function closeAllWithConfirm(): Promise<void> {
  const dirty = tabs.value.filter((t) => t.isModified)
  if (dirty.length > 0) {
    try {
      await ElMessageBox.confirm(
        `有 ${dirty.length} 个标签未保存，确定全部关闭吗？`,
        '关闭所有标签',
        { distinguishCancelAndClose: true, confirmButtonText: '保存并全部关闭', cancelButtonText: '不保存直接关闭', type: 'warning' }
      )
      for (const t of dirty) {
        const ok = await saveTab(t)
        if (!ok) return
      }
    } catch (action) {
      if (action !== 'cancel') return
    }
  }
  closeAllTabs()
  await persistSession()
}

function handleTabBarCloseAll(): void {
  void closeAllWithConfirm()
}

async function handleTabBarCloseOther(tabId: string): Promise<void> {
  const dirty = tabs.value.filter((t) => t.id !== tabId && t.isModified)
  if (dirty.length > 0) {
    try {
      await ElMessageBox.confirm(
        `其他标签中有 ${dirty.length} 个未保存，确定关闭吗？`,
        '关闭其他标签',
        { distinguishCancelAndClose: true, confirmButtonText: '保存并关闭', cancelButtonText: '不保存直接关闭', type: 'warning' }
      )
      for (const t of dirty) {
        const ok = await saveTab(t)
        if (!ok) return
      }
    } catch (action) {
      if (action !== 'cancel') return
    }
  }
  closeOtherTabs(tabId)
  await persistSession()
}

/* ---------- 空状态引导 ---------- */

const recentEntries = computed(() =>
  historyList.value.filter((e) => e.exists).slice(0, 6)
)

function dirOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'))
  return idx > 0 ? filePath.slice(0, idx) : ''
}
</script>

<template>
  <div
    class="app-container"
    :class="{ dark: isDarkTheme }"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <Transition name="startup-fade">
      <StartupSplash
        v-if="startupVisible"
        :stage="startupStage"
        :variant="settings.startupAnimationVariant"
        @skip="skipStartup"
      />
    </Transition>
    <TitleBar
      :sidebar-visible="sidebarVisible"
      @toggle-sidebar="toggleSidebar()"
      @new-file="handleNewFile"
      @open-file="handleOpenFile"
      @save-as="handleSaveAs"
      @insert-image="handleInsertImage"
      @export-markdown="handleExport('markdown')"
      @export-bundle="handleExport('bundle')"
      @export-html="handleExport('html')"
      @open-settings="settingsVisible = true"
      @open-shortcuts="shortcutsVisible = true"
      @open-guide="guideVisible = true"
    />
    <TabBar
      @close-tab="handleCloseTab"
      @close-other="handleTabBarCloseOther"
      @close-all="handleTabBarCloseAll"
      @new-tab="handleNewFile"
      @add-to-category="openAddCategoryDialog"
      @save="handleSave"
    />
    <div v-if="appInitialized" class="app-body">
      <Transition name="sidebar-slide">
        <Sidebar v-if="sidebarVisible" @add-to-category="openAddCategoryForPath" />
      </Transition>
      <div class="editor-area">
        <template v-if="activeTab">
          <EditorPane
            v-if="activeTab.viewMode === 'edit'"
            :tab="activeTab"
            @update-content="(content: string) => updateTabContent(activeTab!.id, content)"
          />
          <PreviewPane
            v-else-if="activeTab.viewMode === 'preview'"
            :content="activeTab.content"
            :file-category="activeTab.fileCategory"
            :file-path="activeTab.filePath"
          />
          <SplitView
            v-else-if="activeTab.viewMode === 'split'"
            :tab="activeTab"
            @update-content="(content: string) => updateTabContent(activeTab!.id, content)"
          />
        </template>

        <!-- 空状态：引导 + 最近文件 -->
        <div v-else class="empty-state">
          <div class="empty-logo"><AppIcon name="markdown" :size="30" :stroke-width="1.5" /></div>
          <h2>开始一份新文档</h2>
          <p>编辑、预览、整理，都在同一个工作区。</p>
          <div class="empty-actions">
            <el-button type="primary" @click="handleNewFile">
              <AppIcon name="file-plus" :size="14" style="margin-right: 6px" />新建文件
            </el-button>
            <el-button @click="handleOpenFile">
              <AppIcon name="folder-open" :size="14" style="margin-right: 6px" />打开文件
            </el-button>
          </div>

          <div v-if="recentEntries.length > 0" class="empty-recent">
            <div class="empty-recent-title">最近打开</div>
            <div
              v-for="entry in recentEntries"
              :key="entry.filePath"
              class="empty-recent-item"
              :title="entry.filePath"
              @click="openFileInTab(entry.filePath)"
            >
              <TypeBadge :category="entry.fileCategory" :size="12" />
              <span class="r-name">{{ entry.fileName }}</span>
              <span class="r-path">{{ dirOf(entry.filePath) }}</span>
            </div>
          </div>

          <p class="empty-hint-line">
            <AppIcon name="keyboard" :size="13" />
            <span>F1 查看全部快捷键 · 拖放文件打开 · Markdown 中粘贴截图自动内嵌（Base64，单文件可携带）</span>
          </p>
        </div>
      </div>
    </div>
    <div v-else class="app-loading">
      <AppIcon name="markdown" :size="28" :stroke-width="1.3" />
      <span>正在恢复工作区…</span>
    </div>
    <StatusBar :save-hint="saveHint" />

    <!-- 拖放提示 -->
    <div v-if="isDragging" class="drop-overlay">
      <div class="drop-overlay-inner">
        <AppIcon name="folder-open" :size="34" :stroke-width="1.4" />
        <span>松开鼠标即可打开文件</span>
      </div>
    </div>

    <!-- 添加到分类 -->
    <el-dialog
      v-model="addCategoryDialogVisible"
      title="添加到分类"
      width="400px"
      :close-on-click-modal="false"
    >
      <p class="dialog-file-name" v-if="addCategoryTarget">{{ addCategoryTarget.fileName }}</p>
      <p class="dialog-file-path" v-if="addCategoryTarget">{{ addCategoryTarget.filePath }}</p>
      <el-select v-model="addCategorySelectedId" placeholder="选择目标分类" style="width: 100%">
        <el-option v-for="cat in flatCategories" :key="cat.id" :label="cat.label" :value="cat.id" />
      </el-select>
      <p v-if="flatCategories.length === 0" class="dialog-empty">
        还没有分类，请先在侧边栏「分类管理」中创建。
      </p>
      <p v-else class="dialog-empty">分类只保存路径引用，不会移动或修改文件本身。</p>
      <template #footer>
        <el-button
          v-if="flatCategories.length === 0"
          @click="createCategoryInDialog"
        >
          新建分类
        </el-button>
        <el-button @click="addCategoryDialogVisible = false">取消</el-button>
        <el-button type="primary" :disabled="!addCategorySelectedId" @click="confirmAddToCategory">
          添加
        </el-button>
      </template>
    </el-dialog>

    <!-- 设置 / 快捷键 -->
    <SettingsDialog
      v-model="settingsVisible"
      @clear-history="handleClearHistory"
      @preview-startup="openStartupPreview"
    />
    <ShortcutsDialog v-model="shortcutsVisible" />
    <MarkdownGuideDialog v-model="guideVisible" />
    <StartupPreview
      v-if="startupPreviewVariant"
      :variant="startupPreviewVariant"
      @close="closeStartupPreview"
    />
  </div>
</template>

<style>
/* 全局样式重置 */
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body, #app { height: 100%; width: 100%; overflow: hidden; font-family: 'Segoe UI', 'Microsoft YaHei', sans-serif; }
</style>

<style scoped>
.dialog-file-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  margin-bottom: 4px;
}

.dialog-file-path {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  word-break: break-all;
  margin-bottom: 12px;
}

.dialog-empty {
  margin-top: 8px;
  font-size: 12px;
  color: var(--el-text-color-placeholder);
  line-height: 1.5;
}

.empty-hint-line {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 26px;
  font-size: 11.5px;
  color: var(--el-text-color-placeholder);
}

.app-loading {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--el-text-color-placeholder);
  font-size: 12.5px;
}
</style>
