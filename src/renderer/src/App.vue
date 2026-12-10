<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessageBox, ElMessage } from 'element-plus'
import {
  initApp, activeTab, activeTabId, tabs, settings, createNewTab, addTab, closeTab,
  updateTabContent, markTabSaved, setTabFilePath, setTabViewMode, switchToNextTab,
  switchToPrevTab, closeAllTabs, closeOtherTabs, loadHistory, sidebarVisible, updateSettings,
  openFileInTab, categoryData, flattenCategories, addFileToCategoryById, saveCategories,
  loadCategories, persistSession, restoreSession, isDarkTheme, historyList, toggleSidebar,
  floatingPanels, toggleFloatingPanel, closeFloatingPanel, updateFloatingPanel, focusFloatingPanel,
  moveTabByOffset, settingsVisible, openAiWorkbench, applyTheme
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
import AiWorkbenchDialog from './components/AiWorkbenchDialog.vue'
import { isOfficeFile } from './lib/officePreview'
import ShortcutsDialog from './components/ShortcutsDialog.vue'
import MarkdownGuideDialog from './components/MarkdownGuideDialog.vue'
import FeatureGuideDialog from './components/FeatureGuideDialog.vue'
import OnboardingDialog from './components/OnboardingDialog.vue'
import StartupSplash, { type StartupStage } from './components/StartupSplash.vue'
import StartupPreview from './components/StartupPreview.vue'
import FloatingPanel from './components/FloatingPanel.vue'
import { STARTUP_TIMELINE } from './lib/startupTimeline'
import AppIcon from './components/AppIcon.vue'
import TypeBadge from './components/TypeBadge.vue'
import { detectFileCategory } from './utils/fileCategory'

// Office 渲染器（docx/pptx/xlsx/PDF）体积大，只在打开 Office 标签时加载，
// 避免每次启动都把 10MB+ 的解析器读进来。
const OfficeDocumentPane = defineAsyncComponent(() => import('./components/OfficeDocumentPane.vue'))
import { DEFAULT_SETTINGS } from '../../shared/defaults'
import { normalizePathKey } from '../../shared/pathUtils'
import { isImageFile, isImageMime } from './lib/imageEmbed'
import { requestImageInsert } from './store'
import { createAiProjectFromCategory } from './aiWorkspace'
import { startAmbientFx } from './lib/ambientFx'
import { loadCustomSkins } from './lib/skinRegistry'
import { startSkinLayerWatcher, stopSkinLayerWatcher } from './lib/skinLayers'

/* ---------- 生命周期 ---------- */

let cleanupOpenFile: (() => void) | null = null
let cleanupRequestClose: (() => void) | null = null
let cleanupCategoryChange: (() => void) | null = null
let cleanupAmbientFx: (() => void) | null = null

/** initApp 完成前不挂载侧栏 / 编辑器，避免组件用默认设置初始化后与磁盘设置打架 */
const appInitialized = ref(false)
const startupVisible = ref(false)
const startupStage = ref<StartupStage>('initialize')
const floatingPanelOpen = computed(() => floatingPanels.value.some((panel) => panel.open))
/** 悬浮层只显示未停靠的面板；停靠面板进入编辑区栅格，真实让位 */
const floatingPanelsOpen = computed(() =>
  floatingPanels.value.filter((panel) => panel.open && !panel.docked)
)
const dockedLeftPanels = computed(() =>
  floatingPanels.value.filter((panel) => panel.open && panel.docked && panel.dock === 'left')
)
const dockedRightPanels = computed(() =>
  floatingPanels.value.filter((panel) => panel.open && panel.docked && panel.dock === 'right')
)
const dockedTopPanels = computed(() =>
  floatingPanels.value.filter((panel) => panel.open && panel.docked && panel.dock === 'top')
)
const dockedBottomPanels = computed(() =>
  floatingPanels.value.filter((panel) => panel.open && panel.docked && panel.dock === 'bottom')
)
let startupHideTimer: number | null = null
let startupShownAt = 0

function skipStartup(): void {
  startupVisible.value = false
  if (startupHideTimer !== null) {
    window.clearTimeout(startupHideTimer)
    startupHideTimer = null
  }
  void maybeShowOnboarding()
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
// 分类文件可能被 AI 的文件工具直接改写（不经过 category.save）；主进程 watcher 负责通知。
cleanupCategoryChange = window.mdpad.category.onChange(() => {
  if (appReady) void loadCategories()
})

onMounted(async () => {
  try {
    await initApp()
    onboardingVersion.value = await window.mdpad.app.getVersion()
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
    if (!tab && !isOfficeFile(p)) ElMessage.warning(`无法打开：${p}`)
  }

  // 设计决策：冷启动不自动创建无标题文档。
  // 管理器定位下，自动产生的空脏标签只会干扰“未保存”判定与会话恢复；
  // 首页展示欢迎态（主操作 + 最近文件），新建仅由用户显式触发（Ctrl+N / 按钮）。

    appInitialized.value = true
    startupStage.value = 'ready'
    if (!startupVisible.value) void maybeShowOnboarding()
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
        void maybeShowOnboarding()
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
  // 氛围材质只在 AI 生成中 / 长时间无操作时才跑
  cleanupAmbientFx = startAmbientFx()
  // 自定义皮肤包：启动时读一次已安装列表，再按当前设置挂图层
  await loadCustomSkins()
  // 自定义皮肤列表要等主进程返回，模式回退得重算一次（applyTheme 内部会重挂图层）
  applyTheme(settings.value.theme)
  startSkinLayerWatcher()
})

onUnmounted(() => {
  cleanupOpenFile?.()
  cleanupRequestClose?.()
  cleanupCategoryChange?.()
  cleanupAmbientFx?.()
  stopSkinLayerWatcher()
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
    if (!tab && !isOfficeFile(filePath)) failed++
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

/** 正在重命名的旧路径：文件系统操作可能很慢，轮询期间必须跳过，避免误报“已删除/已移动” */
const renamingPaths = new Set<string>()

/** 保存后刷新 mtime 基线，避免下一次轮询把本次写入当成外部修改 */
async function refreshTabStat(tab: TabInfo): Promise<void> {
  if (!tab.filePath) return
  try {
    const stat = await window.mdpad.file.stat(tab.filePath)
    if (stat.exists) {
      tab.fileMtimeMs = stat.mtimeMs
      tab.fileSize = stat.size
      if (stat.identity) tab.fileIdentity = stat.identity
    }
  } catch {
    // 统计失败不影响保存结果；下一次轮询会重新尝试
  }
}

/** 保存单个标签；返回是否成功（无路径时走另存为，取消则 false） */
async function saveTab(tab: TabInfo): Promise<boolean> {
  if (tab.kind === 'office') return true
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
  if (!tab || tab.kind === 'office') return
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
  if (tab.kind === 'office') return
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

/** 从分类树或标签右键发起文件重命名；磁盘、标签、历史、分类中的路径一起更新 */
async function handleRenameFile(filePath: string): Promise<void> {
  const oldName = filePath.split(/[\\/]/).pop() || filePath
  let nextName = ''
  try {
    const result = await ElMessageBox.prompt('输入新的文件名（可只改主文件名，扩展名会自动保留）', '重命名文件', {
      confirmButtonText: '重命名',
      cancelButtonText: '取消',
      inputValue: oldName,
      inputPlaceholder: oldName,
      type: 'info'
    })
    nextName = String(result.value ?? '').trim()
  } catch {
    return
  }
  if (!nextName || nextName === oldName) return

  const renameKey = normalizePathKey(filePath)
  renamingPaths.add(renameKey)
  try {
    const savedPath = await window.mdpad.file.rename(filePath, nextName)
    if (!savedPath || normalizePathKey(savedPath) === normalizePathKey(filePath)) return
    const fileName = savedPath.split(/[\\/]/).pop() || savedPath
    const category = detectFileCategory(savedPath)
    for (const tab of tabs.value) {
      if (tab.filePath && normalizePathKey(tab.filePath) === normalizePathKey(filePath)) {
        setTabFilePath(tab.id, savedPath, fileName, category)
      }
    }
    await Promise.all([loadCategories(), loadHistory(), persistSession()])
    ElMessage.success(`已重命名为 ${fileName}`)
  } catch (e) {
    ElMessage.error(`重命名失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    renamingPaths.delete(renameKey)
  }
}

async function handleCloseTab(tabId: string): Promise<void> {  const tab = tabs.value.find((t) => t.id === tabId)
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
  // 关闭不能无限等：持久化失败或 IPC 卡住时也必须让窗口退出，避免“点了关闭但应用不动”。
  try {
    await Promise.race([
      persistSession(),
      new Promise<void>((resolve) => setTimeout(resolve, 2000))
    ])
  } catch (error) {
    console.error('关闭前保存会话失败:', error)
  } finally {
    try {
      await window.mdpad.window.forceClose()
    } catch (error) {
      console.error('强制关闭窗口失败:', error)
    }
  }
}

/* ---------- 外部文件变更检测 ---------- */

/** 从磁盘重新加载一个标签；会丢弃该标签当前的未保存修改 */
async function reloadTabFromDisk(tab: TabInfo, announce = true): Promise<boolean> {
  if (!tab.filePath) return false
  if (tab.kind === 'office') {
    try {
      const stat = await window.mdpad.file.stat(tab.filePath)
      if (!stat.exists) return false
      tab.fileMtimeMs = stat.mtimeMs
      tab.fileSize = stat.size
      tab.reloadToken = (tab.reloadToken ?? 0) + 1
      return true
    } catch {
      return false
    }
  }
  try {
    const result = await window.mdpad.file.openPath(tab.filePath)
    tab.content = result.content
    tab.originalContent = result.content
    tab.encoding = result.encoding
    tab.lineEnding = result.lineEnding
    tab.fileCategory = detectFileCategory(tab.filePath)
    tab.isModified = false
    tab.fileMtimeMs = result.mtimeMs
    tab.fileIdentity = result.identity
    tab.fileSize = result.size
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
const relocationAttempts = new Map<string, number>()
const missingWarned = new Set<string>()
let filePollTimer: number | null = null
let pollingFiles = false

function missingKey(tab: TabInfo): string {
  return `${tab.id}\u0000${tab.filePath ? normalizePathKey(tab.filePath) : ''}`
}

/**
 * 外部移动后尝试找回文件。
 * 同一份文件在 2 秒轮询里最多尝试 3 次，跨卷复制可能还没完成；
 * 3 次都找不到才提示“已删除或移动”，避免每 2 秒重复弹窗。
 */
async function tryRelocateTab(tab: TabInfo): Promise<boolean> {
  if (!tab.filePath) return false
  const key = missingKey(tab)
  const oldPath = tab.filePath
  const attempts = relocationAttempts.get(key) ?? 0
  if (attempts >= 3) return false
  relocationAttempts.set(key, attempts + 1)

  try {
    const relocated = await window.mdpad.file.relocate({
      oldPath,
      fileName: tab.fileName,
      identity: tab.fileIdentity,
      size: tab.fileSize,
      mtimeMs: tab.fileMtimeMs !== undefined && tab.fileMtimeMs >= 0 ? tab.fileMtimeMs : undefined
    })
    if (!relocated) return false

    const fileName = relocated.path.split(/[\\/]/).pop() || tab.fileName
    setTabFilePath(tab.id, relocated.path, fileName, detectFileCategory(relocated.path))
    tab.fileMtimeMs = relocated.mtimeMs
    tab.fileIdentity = relocated.identity
    tab.fileSize = relocated.size

    // 文件只是换了位置，内容通常没变；未修改的标签从新路径重读一次，
    // 确认拿到的确实是原文件，而不是同名兜底匹配到的另一个文件。
    if (!tab.isModified) {
      try {
        const disk = await window.mdpad.file.openPath(relocated.path)
        tab.content = disk.content
        tab.originalContent = disk.content
        tab.encoding = disk.encoding
        tab.lineEnding = disk.lineEnding
        tab.fileMtimeMs = disk.mtimeMs
        tab.fileIdentity = disk.identity
        tab.fileSize = disk.size
      } catch {
        // 新路径刚刚不可读时保留当前正文，下一次轮询继续处理
      }
    }

    relocationAttempts.delete(key)
    missingWarned.delete(key)
    await Promise.all([loadCategories(), loadHistory(), persistSession()])
    ElMessage.success(`已跟随文件移动：${fileName}`)
    return true
  } catch (error) {
    console.error('重新定位文件失败:', error)
    return false
  }
}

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
      if (tab.kind === 'office') continue
      if (renamingPaths.has(normalizePathKey(tab.filePath))) continue

      // 首次遇到没有基线的标签（例如旧版本恢复的会话）：先记录，不提示
      if (tab.fileMtimeMs === undefined) {
        await refreshTabStat(tab)
        continue
      }

      const stat = await window.mdpad.file.stat(tab.filePath)
      if (!stat.exists) {
        const key = missingKey(tab)
        const attempts = relocationAttempts.get(key) ?? 0
        if (attempts < 3) {
          const relocated = await tryRelocateTab(tab)
          if (relocated) continue
          if (attempts + 1 < 3) continue
        }
        if (tab.fileMtimeMs !== -1) {
          tab.fileMtimeMs = -1
          if (!missingWarned.has(key)) {
            missingWarned.add(key)
            ElMessage.warning(`"${tab.fileName}" 已被删除或移动；当前内容仍保留在标签中。`)
          }
        }
        continue
      }

      // 旧路径重新出现时清掉“缺失”状态，下一次移动仍可重新定位
      const key = missingKey(tab)
      relocationAttempts.delete(key)
      missingWarned.delete(key)

      const identityChanged =
        !!tab.fileIdentity && !!stat.identity && tab.fileIdentity !== stat.identity
      if (!identityChanged && stat.mtimeMs === tab.fileMtimeMs) continue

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
          tab.fileIdentity = stat.identity
          tab.fileSize = stat.size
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
    tabs.value.map((t) => `${t.id}:${t.filePath ?? ''}:${t.viewMode}`).join('|')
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
    sourcePath: tab.filePath,
    tabSize: settings.value.tabSize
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
const addCategorySearch = ref('')

const flatCategories = computed(() => flattenCategories(categoryData.value.roots))
const filteredAddCategories = computed(() => {
  const keyword = addCategorySearch.value.trim().toLowerCase()
  if (!keyword) return flatCategories.value
  return flatCategories.value.filter((cat) =>
    cat.label.toLowerCase().includes(keyword)
  )
})

async function handleCreateProjectFromCategory(payload: {
  name: string
  categoryId: string
  files: string[]
}): Promise<void> {
  try {
    const project = await createAiProjectFromCategory(payload)
    await updateFloatingPanel('component-1', { open: true, collapsed: false })
    ElMessage.success(
      `已从分类创建项目「${project.name}」，索引 ${project.fileIndex?.length ?? 0} 个文件`
    )
  } catch (error) {
    const message = (error as Error).message
    if (message.includes('该分类已经创建过项目')) ElMessage.warning(message)
    else ElMessage.error(`创建项目失败：${message}`)
  }
}

/** 由标签右键触发 */
function openAddCategoryDialog(tabId: string): void {  const tab = tabs.value.find((t) => t.id === tabId)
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
  addCategorySearch.value = ''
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
    addCategorySearch.value = ''
  } catch {
    /* 用户取消 */
  }
}

/* ---------- 设置 / 快捷键面板 ---------- */

const startupPreviewVariant = ref<StartupAnimationVariant | null>(null)

function openStartupPreview(variant: StartupAnimationVariant): void {
  startupPreviewVariant.value = variant
}

function closeStartupPreview(): void {
  startupPreviewVariant.value = null
}
const shortcutsVisible = ref(false)
const guideVisible = ref(false)
const onboardingVisible = ref(false)
const featureGuideVisible = ref(false)
const onboardingVersion = ref('')

function openFeatureGuideFromSettings(): void {
  settingsVisible.value = false
  featureGuideVisible.value = true
}

function openSyntaxGuideFromSettings(): void {
  settingsVisible.value = false
  guideVisible.value = true
}

function openOnboardingFromSettings(): void {
  settingsVisible.value = false
  onboardingVisible.value = true
}

async function maybeShowOnboarding(): Promise<void> {
  if (!appInitialized.value) return
  if (!onboardingVersion.value) {
    onboardingVersion.value = await window.mdpad.app.getVersion()
  }
  if (settings.value.onboardingSeenVersion !== onboardingVersion.value) {
    onboardingVisible.value = true
  }
}

watch(onboardingVisible, (visible) => {
  if (visible || !onboardingVersion.value) return
  if (settings.value.onboardingSeenVersion === onboardingVersion.value) return
  void updateSettings({ onboardingSeenVersion: onboardingVersion.value })
})

async function handleClearHistory(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '确定清空全部历史记录吗？固定项也会一并清除。\n只清除打开记录，不删除磁盘文件，也不会改变分类归属。',
      '清空历史记录',
      { confirmButtonText: '清空', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }
  await window.mdpad.history.clear()
  await loadHistory()
  ElMessage.success('历史记录已清空')
}

/* ---------- 全局快捷键 ---------- */

/** 窗口标题跟随当前文件与未保存状态，任务栏 / Alt+Tab 里也能分辨 */
watch(
  () => [activeTab.value?.fileName, activeTab.value?.isModified] as const,
  ([name, dirty]) => {
    document.title = name ? `${dirty ? '● ' : ''}${name} — MdPad` : 'MdPad'
  },
  { immediate: true }
)

/** 短暂的即时反馈（字号缩放等），1.8s 后自动清除，不常驻状态栏 */
const flashHint = ref('')
let flashHintTimer: ReturnType<typeof setTimeout> | null = null

function flashHintText(text: string): void {
  flashHint.value = text
  if (flashHintTimer) clearTimeout(flashHintTimer)
  flashHintTimer = setTimeout(() => {
    flashHint.value = ''
    flashHintTimer = null
  }, 1800)
}

/** Ctrl+= / Ctrl+- / Ctrl+0：字号缩放，范围与设置面板滑杆一致 */
function adjustFontSize(delta: number): void {
  const next = Math.min(28, Math.max(10, settings.value.fontSize + delta))
  if (next === settings.value.fontSize) return
  void updateSettings({ fontSize: next })
  flashHintText(`字号 ${next} px`)
}

function resetFontSize(): void {
  void updateSettings({ fontSize: DEFAULT_SETTINGS.fontSize })
  flashHintText(`字号已重置为 ${DEFAULT_SETTINGS.fontSize} px`)
}

function jumpToTab(index: number): void {
  const tab = tabs.value[index]
  if (tab) activeTabId.value = tab.id
}

/** 弹窗 / 确认框 / 开屏动画打开时，文档级快捷键必须让位，
 *  否则在设置里按 Ctrl+S 会保存背后的文档、Alt+数字会切走标签。 */
function isOverlayBlockingShortcuts(): boolean {
  if (
    startupVisible.value ||
    settingsVisible.value ||
    shortcutsVisible.value ||
    guideVisible.value ||
    onboardingVisible.value ||
    featureGuideVisible.value ||
    addCategoryDialogVisible.value
  ) {
    return true
  }
  // ElMessageBox 与组件内部弹窗不在上面的 ref 里：检测仍然可见的遮罩层
  return Array.from(document.querySelectorAll<HTMLElement>('.el-overlay')).some(
    (el) => el.style.display !== 'none' && el.getClientRects().length > 0
  )
}

function handleGlobalKeydown(e: KeyboardEvent): void {
  if (isOverlayBlockingShortcuts()) return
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
  // Alt + ←/→：移动当前标签。焦点在标签上时由 TabBar 处理并阻止冒泡，
  // 这里兜底编辑器 / 预览聚焦的场景，与快捷键表承诺一致。
  if (e.altKey && !ctrl && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault()
    if (activeTab.value) moveTabByOffset(activeTab.value.id, e.key === 'ArrowLeft' ? -1 : 1)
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
  else if (e.key === '=' || e.key === '+') { e.preventDefault(); adjustFontSize(1) }
  else if (e.key === '-') { e.preventDefault(); adjustFontSize(-1) }
  else if (e.key === '0') { e.preventDefault(); resetFontSize() }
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
    :class="{ dark: isDarkTheme, 'surface-rounded': settings.workspaceSurface === 'rounded' }"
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
      :floating-panel-open="floatingPanelOpen"
      @toggle-sidebar="toggleSidebar()"
      @toggle-floating-panel="toggleFloatingPanel()"
      @new-file="handleNewFile"
      @open-file="handleOpenFile"
      @save-as="handleSaveAs"
      @insert-image="handleInsertImage"
      @export-markdown="handleExport('markdown')"
      @export-bundle="handleExport('bundle')"
      @export-html="handleExport('html')"
      @open-settings="settingsVisible = true"
      @open-ai-workbench="openAiWorkbench()"
      @open-shortcuts="shortcutsVisible = true"
      @open-guide="guideVisible = true"
      @open-feature-guide="featureGuideVisible = true"
      @open-onboarding="onboardingVisible = true"
    />
    <TabBar
      v-if="appInitialized && settings.tabLayout === 'classic'"
      placement="global"
      @close-tab="handleCloseTab"
      @close-other="handleTabBarCloseOther"
      @close-all="handleTabBarCloseAll"
      @new-tab="handleNewFile"
      @add-to-category="openAddCategoryDialog"
      @rename-file="handleRenameFile"
      @save="handleSave"
    />
    <div v-if="appInitialized" class="app-body">
      <Transition name="sidebar-slide">
        <Sidebar
          v-if="sidebarVisible"
          @add-to-category="openAddCategoryForPath"
          @rename-file="handleRenameFile"
          @create-project="handleCreateProjectFromCategory"
        />
      </Transition>
      <div class="workspace-shell">
        <FloatingPanel
          v-for="(panel, index) in dockedTopPanels"
          :key="panel.id"
          :panel="panel"
          :stack-index="index"
          @update="(patch) => updateFloatingPanel(panel.id, patch)"
          @close="closeFloatingPanel(panel.id)"
          @focus="focusFloatingPanel(panel.id)"
        />
        <div class="workspace-row">
          <FloatingPanel
            v-for="(panel, index) in dockedLeftPanels"
            :key="panel.id"
            :panel="panel"
            :stack-index="index"
            @update="(patch) => updateFloatingPanel(panel.id, patch)"
            @close="closeFloatingPanel(panel.id)"
            @focus="focusFloatingPanel(panel.id)"
          />
          <div class="editor-area">
        <TabBar
          v-if="settings.tabLayout === 'compact'"
          placement="editor"
          @close-tab="handleCloseTab"
          @close-other="handleTabBarCloseOther"
          @close-all="handleTabBarCloseAll"
          @new-tab="handleNewFile"
          @add-to-category="openAddCategoryDialog"
          @rename-file="handleRenameFile"
          @save="handleSave"
        />
        <template v-if="activeTab">
          <OfficeDocumentPane
            v-if="activeTab.kind === 'office'"
            :key="`${activeTab.id}:${activeTab.filePath}`"
            :tab="activeTab"
          />
          <EditorPane
            v-else-if="activeTab.viewMode === 'edit'"
            :tab="activeTab"
            @update-content="(content: string) => updateTabContent(activeTab!.id, content)"
          />
          <PreviewPane
            v-else-if="activeTab.viewMode === 'preview'"
            :content="activeTab.content"
            :file-category="activeTab.fileCategory"
            :file-path="activeTab.filePath"
            @update-content="(content: string) => updateTabContent(activeTab!.id, content)"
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
              role="button"
              tabindex="0"
              :aria-label="`打开 ${entry.fileName}`"
              @click="openFileInTab(entry.filePath)"
              @keydown.enter.prevent="openFileInTab(entry.filePath)"
              @keydown.space.prevent="openFileInTab(entry.filePath)"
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
          <FloatingPanel
            v-for="(panel, index) in dockedRightPanels"
            :key="panel.id"
            :panel="panel"
            :stack-index="index"
            @update="(patch) => updateFloatingPanel(panel.id, patch)"
            @close="closeFloatingPanel(panel.id)"
            @focus="focusFloatingPanel(panel.id)"
          />
        </div>
        <FloatingPanel
          v-for="(panel, index) in dockedBottomPanels"
          :key="panel.id"
          :panel="panel"
          :stack-index="index"
          @update="(patch) => updateFloatingPanel(panel.id, patch)"
          @close="closeFloatingPanel(panel.id)"
          @focus="focusFloatingPanel(panel.id)"
        />
      </div>
    </div>
    <div v-else class="app-loading">
      <AppIcon name="markdown" :size="28" :stroke-width="1.3" />
      <span>正在恢复工作区…</span>
    </div>
    <StatusBar :save-hint="saveHint" :flash-hint="flashHint" />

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
      title="加入分类"
      width="440px"
      :close-on-click-modal="false"
    >
      <p class="dialog-file-name" v-if="addCategoryTarget">{{ addCategoryTarget.fileName }}</p>
      <p class="dialog-file-path" v-if="addCategoryTarget">{{ addCategoryTarget.filePath }}</p>

      <template v-if="flatCategories.length > 0">
        <el-input
          v-model="addCategorySearch"
          class="add-category-search"
          placeholder="搜索分类名称或上级分类"
          clearable
        />
        <div v-if="filteredAddCategories.length > 0" class="add-category-list" role="listbox">
          <button
            v-for="cat in filteredAddCategories"
            :key="cat.id"
            type="button"
            class="add-category-item"
            :class="{ selected: addCategorySelectedId === cat.id }"
            @click="addCategorySelectedId = cat.id"
          >
            <span class="add-category-icon">
              <AppIcon name="folder" :size="14" />
            </span>
            <span class="add-category-copy">
              <span class="add-category-name">{{ cat.node.name }}</span>
              <span v-if="cat.parentLabel" class="add-category-parent">{{ cat.parentLabel }}</span>
            </span>
            <AppIcon
              v-if="addCategorySelectedId === cat.id"
              name="check"
              :size="14"
              class="add-category-check"
            />
          </button>
        </div>
        <p v-else class="dialog-empty">没有匹配的分类，换个关键词试试。</p>
        <p class="dialog-empty">分类只保存路径引用，不会移动或修改文件本身。</p>
      </template>

      <p v-else class="dialog-empty">
        还没有分类。先创建一个顶级分类，再把它加入分类。
      </p>

      <template #footer>
        <el-button
          v-if="flatCategories.length === 0"
          @click="createCategoryInDialog"
        >
          新建分类
        </el-button>
        <el-button @click="addCategoryDialogVisible = false">取消</el-button>
        <el-button type="primary" :disabled="!addCategorySelectedId" @click="confirmAddToCategory">
          加入
        </el-button>
      </template>
    </el-dialog>

    <!-- 设置 / 快捷键 -->
    <SettingsDialog
      v-model="settingsVisible"
      @clear-history="handleClearHistory"
      @preview-startup="openStartupPreview"
      @open-onboarding="openOnboardingFromSettings"
      @open-guide="openFeatureGuideFromSettings"
      @open-syntax="openSyntaxGuideFromSettings"
    />
    <ShortcutsDialog v-model="shortcutsVisible" />
    <AiWorkbenchDialog />
    <MarkdownGuideDialog v-model="guideVisible" />
    <FeatureGuideDialog v-model="featureGuideVisible" />
    <OnboardingDialog v-model="onboardingVisible" :version="onboardingVersion" />

    <!-- 窗口内悬浮组件：始终是 MdPad 窗口内的一层，不创建独立窗口 -->
    <FloatingPanel
      v-for="(panel, index) in floatingPanelsOpen"
      :key="panel.id"
      :panel="panel"
      :stack-index="index"
      @update="(patch) => updateFloatingPanel(panel.id, patch)"
      @close="closeFloatingPanel(panel.id)"
      @focus="focusFloatingPanel(panel.id)"
    />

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
html, body, #app {
  height: 100%;
  width: 100%;
  overflow: hidden;
  font-family: 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
}

/* AI 工作台：独立于通用设置的配置入口 */
.ai-workbench-dialog {
  border-radius: var(--md-radius-lg);
  overflow: hidden;
  background: var(--md-surface);
  max-height: 94vh;
}
.ai-workbench-dialog .el-dialog__header {
  margin: 0;
  padding: 14px 20px;
  border-bottom: 1px solid var(--md-line);
  background: var(--md-surface);
}
.ai-workbench-dialog .el-dialog__body { padding: 0; }
.ai-workbench-dialog .el-dialog__body,
.ai-workbench-body { scrollbar-gutter: stable; }
.el-overlay-dialog { scrollbar-gutter: stable; }
/* AI 工作台的滚动只发生在内部，不让遮罩层跟着滚导致整窗上下位移 */
.el-overlay-dialog:has(.ai-workbench-dialog),
.ai-workbench-overlay,
.ai-workbench-overlay .el-overlay-dialog { overflow: hidden !important; }
.ai-workbench-head { display: flex; align-items: center; gap: 10px; }
.ai-workbench-mark {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.ai-workbench-copy { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.ai-workbench-copy strong { font-size: 15px; font-weight: 600; color: var(--el-text-color-primary); }
.ai-workbench-copy span { font-size: var(--md-font-caption); color: var(--el-text-color-secondary); }
.ai-workbench-body {
  display: flex;
  height: min(84vh, 940px);
  min-height: 0;
  background: var(--md-surface);
}
.ai-workbench-embed { display: flex; flex: 1; min-width: 0; min-height: 0; }
.ai-workbench-state { padding: 28px 20px; font-size: 13px; color: var(--el-text-color-secondary); }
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

.add-category-search {
  margin-bottom: 8px;
}

.add-category-list {
  max-height: 240px;
  overflow-y: auto;
  padding: 2px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-blank);
}

.add-category-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 42px;
  padding: 6px 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-primary);
  text-align: left;
  cursor: pointer;
}

.add-category-item:hover {
  background: var(--el-fill-color-light);
}

.add-category-item.selected {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}

.add-category-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}

.add-category-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
  gap: 1px;
}

.add-category-name {
  font-size: 13px;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.add-category-parent {
  font-size: 10.5px;
  color: var(--el-text-color-placeholder);
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.add-category-check {
  flex-shrink: 0;
  color: var(--el-color-primary);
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
