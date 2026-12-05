<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { settings, updateSettings, historyList, loadHistory, resetAppSettings, settingsGroup, isDarkTheme } from '../store'
import AppIcon from './AppIcon.vue'
import UpdateDialog from './UpdateDialog.vue'
import type {
  AiCapPanelMode,
  AppIconVariant,
  AppUpdateCheckResult,
  DarkPalette,
  SidebarModuleKey,
  SidebarModuleOrder,
  StartupAnimationVariant,
  TabLayout,
  WorkspaceSurface
} from '../../../shared/types'
import { compareVersions } from '../../../shared/versionCompare'
import iconA from '../assets/icon-variants/a.png'
import iconB from '../assets/icon-variants/b.png'
import iconC from '../assets/icon-variants/c.png'
import iconD from '../assets/icon-variants/d.png'
import iconE from '../assets/icon-variants/e.png'
import iconF from '../assets/icon-variants/f.png'

/** 程序图标候选：图片与 resources/icons/*.ico 由 scripts/generate-icon.ps1 同源生成 */
const APP_ICON_OPTIONS: Array<{ value: AppIconVariant; name: string; title: string; image: string }> = [
  { value: 'a', name: '深蓝', title: '深蓝渐变 · 无衬线 M', image: iconA },
  { value: 'b', name: '深蓝 M↓', title: '深蓝渐变 · M 与下箭头', image: iconB },
  { value: 'c', name: '云白', title: '云白渐变 · 深色 M', image: iconC },
  { value: 'd', name: '石墨', title: '石墨纯色 · 粗体 M', image: iconD },
  { value: 'e', name: '米白 · 默认', title: '米白纸感 · 衬线 M', image: iconE },
  { value: 'f', name: '夜蓝', title: '夜蓝纯色 · 等宽 M>', image: iconF }
]

/**
 * 设置面板：所有修改即时生效并持久化到 %APPDATA%/MdPad/settings.json
 * 分组：外观 / 启动 / 编辑器 / 行为 / 历史记录 / 关于
 */

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'clear-history': []
  'preview-startup': [variant: StartupAnimationVariant]
  'open-onboarding': []
  'open-guide': []
  'open-syntax': []
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

const activeGroup = settingsGroup

type ThemePreview =
  | 'line'
  | 'editorial'
  | 'soft'
  | 'paper'
  | 'news'
  | 'blueprint'
  | 'ink'
  | 'hud'
  | 'book'
  | 'tiles'
  | 'cut'
  | 'console'
  | 'glass'
  | 'orbit'

const THEME_PRESETS: Array<{
  value: DarkPalette
  name: string
  note: string
  mode: 'light' | 'dark'
  preview: ThemePreview
  swatch: string
  accent: string
  panel: string
  text: string
}> = [
  // 浅色主题：和深色主题一样，先定骨架，再定色。不是把深色 palette 调亮。
  { value: 'minimal-void', name: '极简留白', note: '瑞士排版 · 无卡片', mode: 'light', preview: 'line', swatch: '#f7f7f8', accent: '#111118', panel: '#ffffff', text: '#1c1c22' },
  { value: 'cream-soft', name: '奶油柔光', note: '暖纸 · 大圆角', mode: 'light', preview: 'soft', swatch: '#ece7e0', accent: '#e8b4b8', panel: '#efeae3', text: '#5b544c' },
  { value: 'editorial', name: '编辑排版', note: '衬线 · 红色批注', mode: 'light', preview: 'editorial', swatch: '#fdfdfb', accent: '#e0281f', panel: '#ffffff', text: '#111111' },
  { value: 'newsprint', name: '报纸印刷', note: '双栏 · 油墨规则', mode: 'light', preview: 'news', swatch: '#f2eee2', accent: '#a33327', panel: '#f7f3e8', text: '#17140e' },
  { value: 'blueprint', name: '工程蓝图', note: '网格 · 等宽标注', mode: 'light', preview: 'blueprint', swatch: '#eef4f8', accent: '#1f6fb2', panel: '#ffffff', text: '#1a2d3d' },
  { value: 'ink-wash', name: '水墨纸本', note: '宣纸 · 朱砂索引', mode: 'light', preview: 'ink', swatch: '#f6f2ea', accent: '#b33a2a', panel: '#fbf8f1', text: '#2b2418' },

  // 深色主题：保留已有六套真正有骨架差异的主题；下面四套中性色也补上结构。
  { value: 'void', name: '极简黑白', note: '直角 · 细线', mode: 'dark', preview: 'line', swatch: '#08090a', accent: '#aeb6c0', panel: '#141517', text: '#e6e8eb' },
  { value: 'starship', name: '星舰指挥舱', note: 'HUD · 四角定位', mode: 'dark', preview: 'hud', swatch: '#050a18', accent: '#7ec8ff', panel: '#0c1830', text: '#eaf4ff' },
  { value: 'gothic', name: '哥特黑金', note: '书页 · 金线索引', mode: 'dark', preview: 'book', swatch: '#0a0908', accent: '#b08d4f', panel: '#151010', text: '#d6d1c8' },
  { value: 'synth', name: '霓虹午夜', note: '双列玻璃 · 胶囊', mode: 'dark', preview: 'tiles', swatch: '#0b0813', accent: '#c77dff', panel: '#171126', text: '#ece6ff' },
  { value: 'cyber', name: '赛博冲刺', note: '切角 · 硬边 HUD', mode: 'dark', preview: 'cut', swatch: '#04110f', accent: '#25f0c8', panel: '#08211b', text: '#d9fff6' },
  { value: 'terminal', name: '复古终端', note: '命令行 · 虚线', mode: 'dark', preview: 'console', swatch: '#061006', accent: '#58d35c', panel: '#0b200b', text: '#d6f5cf' },
  { value: 'mist', name: '雾青玻璃', note: '雾面分层 · 浮起', mode: 'dark', preview: 'glass', swatch: '#12191b', accent: '#4aa79a', panel: '#1b2427', text: '#dfe9e7' },
  { value: 'graphite', name: '石墨制图', note: '网格 · 等宽编号', mode: 'dark', preview: 'blueprint', swatch: '#121213', accent: '#7aa2c8', panel: '#1d1d20', text: '#e6e6e8' },
  { value: 'midnight', name: '午夜航图', note: '轨道 · 单列星图', mode: 'dark', preview: 'orbit', swatch: '#0f1728', accent: '#5c8df6', panel: '#1a2740', text: '#eaf0ff' },
  { value: 'warm', name: '暖砂手账', note: '圆角卡 · 衬线标题', mode: 'dark', preview: 'paper', swatch: '#181512', accent: '#c18a5e', panel: '#241e18', text: '#efe6db' }
]

/** AI 对话里技能 / 工具 / 专家卡片面板的形态：前两种铺满窗口，后三种只在对话区 */
const AI_CAP_MODES: Array<{ id: AiCapPanelMode; label: string; desc: string }> = [
  { id: 'app-full', label: '整页（窗口）', desc: '像 AI 工作台一样铺满整个窗口，和对话区大小无关' },
  { id: 'app-drawer', label: '右侧抽屉（窗口）', desc: '从窗口右边缘滑出，整高、宽度固定，不挤对话' },
  { id: 'drawer', label: '对话内抽屉', desc: '只在对话区内从右侧滑出，对话区本身不动' },
  { id: 'full', label: '对话内整页', desc: '只在对话区内铺满，能一边看对话一边选' },
  { id: 'float', label: '居中浮层', desc: '悬在对话上方的小卡片，遮挡最少' }
]

const THEME_GROUPS = [
  {
    key: 'light' as const,
    title: '浅色主题',
    hint: '独立骨架：留白、纸感、编辑网格、报刊分栏、工程图、水墨索引',
    items: THEME_PRESETS.filter((p) => p.mode === 'light')
  },
  {
    key: 'dark' as const,
    title: '深色主题',
    hint: '独立骨架：HUD、书页、玻璃、切角控制台、命令行与轨道视图',
    items: THEME_PRESETS.filter((p) => p.mode === 'dark')
  }
]

/** 只渲染当前实际明暗模式的主题，避免浅色/深色 12 套同时铺开把设置页撑成滚动页 */
const activeThemeGroup = computed(() => THEME_GROUPS[isDarkTheme.value ? 1 : 0])

/** 记住每种明暗模式上次选中的主题，切换模式时不落到另一模式的 id 上 */
const lastLightTheme = ref<DarkPalette>('minimal-void')
const lastDarkTheme = ref<DarkPalette>('graphite')

watch(
  () => settings.value.darkPalette,
  (value) => {
    const preset = THEME_PRESETS.find((item) => item.value === value)
    if (preset?.mode === 'light') lastLightTheme.value = value
    else if (preset?.mode === 'dark') lastDarkTheme.value = value
  },
  { immediate: true }
)

function applyThemePreset(preset: (typeof THEME_PRESETS)[number]): void {
  if (preset.mode === 'light') lastLightTheme.value = preset.value
  else lastDarkTheme.value = preset.value
  void updateSettings({ theme: preset.mode, darkPalette: preset.value })
}

function applyThemeMode(mode: 'light' | 'dark' | 'system'): void {
  if (mode === 'light') {
    void updateSettings({ theme: 'light', darkPalette: lastLightTheme.value })
    return
  }
  if (mode === 'dark') {
    void updateSettings({ theme: 'dark', darkPalette: lastDarkTheme.value })
    return
  }
  // 跟随系统：同时把 palette 对齐到当前系统明暗，避免设置页“当前”卡和实际主题不一致
  const prefersDark = typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  void updateSettings({
    theme: 'system',
    darkPalette: prefersDark ? lastDarkTheme.value : lastLightTheme.value
  })
}

const dataDir = ref('')
const appVersion = ref('')
const updateState = ref<AppUpdateCheckResult | null>(null)
const updateLoading = ref(false)
const updateDialogVisible = ref(false)
const updateDialogTab = ref<'update' | 'log'>('update')
const changelogText = ref('')
const UPDATE_SKIP_KEY = 'mdpad:skipped-update-version'
const skippedUpdateVersion = ref(readSkippedUpdateVersion())
let lastAutoUpdateCheck = 0
let autoCheckInFlight = false

function readSkippedUpdateVersion(): string {
  try {
    return localStorage.getItem(UPDATE_SKIP_KEY) || ''
  } catch {
    return ''
  }
}

const updateHint = computed(() => {
  if (updateLoading.value) return '正在连接 GitHub 检查版本…'
  if (!updateState.value) return '打开关于页时自动检查一次，也可手动重新检查'
  if (updateState.value.error) return `检查失败：${updateState.value.error}`
  const latest = updateState.value.latestVersion
  if (!latest) return 'GitHub 暂无正式发布版本'
  if (updateState.value.hasUpdate) {
    return skippedUpdateVersion.value === latest
      ? `发现 ${latest}，当前版本已跳过`
      : `发现新版本 ${latest}，当前 ${updateState.value.currentVersion}`
  }
  if (compareVersions(updateState.value.currentVersion, latest) > 0) {
    return `本地 ${updateState.value.currentVersion} 高于 GitHub 最新 ${latest}（尚未发布）`
  }
  return `已是最新（GitHub ${latest}）`
})

async function loadChangelog(): Promise<void> {
  if (changelogText.value) return
  try {
    changelogText.value = await window.mdpad.app.getChangelog()
  } catch {
    changelogText.value = '# 更新日志\n\n读取 CHANGELOG.md 失败。'
  }
}

async function checkForUpdates(force = false, auto = false): Promise<void> {
  if (updateLoading.value || autoCheckInFlight) return
  autoCheckInFlight = true
  updateLoading.value = true
  try {
    const result = await window.mdpad.app.checkUpdate(force)
    updateState.value = result
    if (!result.ok) {
      if (!auto) {
        updateDialogTab.value = 'update'
        updateDialogVisible.value = true
      }
      return
    }
    if (result.hasUpdate && result.latestVersion && !auto) {
      updateDialogTab.value = 'update'
      updateDialogVisible.value = true
    } else if (
      auto &&
      result.hasUpdate &&
      result.latestVersion &&
      result.latestVersion !== skippedUpdateVersion.value
    ) {
      updateDialogTab.value = 'update'
      updateDialogVisible.value = true
    } else if (!auto) {
      updateDialogTab.value = 'update'
      updateDialogVisible.value = true
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    updateState.value = {
      ok: false,
      currentVersion: appVersion.value,
      latestVersion: null,
      hasUpdate: false,
      checkedAt: new Date().toISOString(),
      release: null,
      error: message
    }
    if (!auto) {
      updateDialogTab.value = 'update'
      updateDialogVisible.value = true
    }
  } finally {
    updateLoading.value = false
    autoCheckInFlight = false
  }
}

function openUpdateCenter(tab: 'update' | 'log'): void {
  updateDialogTab.value = tab
  void loadChangelog()
  updateDialogVisible.value = true
}

function skipUpdateVersion(version: string): void {
  skippedUpdateVersion.value = version
  try {
    localStorage.setItem(UPDATE_SKIP_KEY, version)
  } catch {
    // localStorage 不可用时只在当前会话生效
  }
  ElMessage.info(`已跳过 ${version}；下次打开关于页不会再弹出这个版本`)
}

watch([visible, activeGroup], ([isVisible, group]) => {
  if (!isVisible || group !== 'about') return
  void loadChangelog()
  const now = Date.now()
  if (now - lastAutoUpdateCheck < 60_000) return
  lastAutoUpdateCheck = now
  void checkForUpdates(false, true)
})

watch(visible, async (isVisible) => {
  if (!isVisible) return
  dataDir.value = await window.mdpad.app.getDataDir()
  appVersion.value = await window.mdpad.app.getVersion()
})


/* ---------- 即时写入 ---------- */

function patch<K extends keyof typeof settings.value>(key: K, value: (typeof settings.value)[K]): void {
  void updateSettings({ [key]: value } as never)
}

const FONT_OPTIONS = [
  { label: "Cascadia Code（推荐）", value: "'Cascadia Code', 'Consolas', 'Microsoft YaHei', monospace" },
  { label: 'Consolas', value: "'Consolas', 'Microsoft YaHei', monospace" },
  { label: 'JetBrains Mono', value: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei', monospace" },
  { label: 'Fira Code', value: "'Fira Code', 'Consolas', 'Microsoft YaHei', monospace" },
  { label: '等线 DengXian', value: "'DengXian', 'Microsoft YaHei', monospace" }
]

const STARTUP_VARIANTS = [
  { value: 'signature', name: '品牌仪式', description: '深色品牌页，过渡到浅色系统状态' },
  { value: 'focus', name: '深色专注', description: '全程深色，轻量状态与环形动效' }
] as const

/** 外观 2×2：标签栏形态 × 工作区表面形态 */
const WORKSPACE_LAYOUT_OPTIONS: Array<{
  tab: TabLayout
  surface: WorkspaceSurface
  name: string
  note: string
}> = [
  { tab: 'classic', surface: 'flat', name: '经典 · 贴边', note: '默认；长标签栏置顶，侧栏贴边，编辑区与 AI 面板保持卡片' },
  { tab: 'classic', surface: 'rounded', name: '经典 · 卡片', note: '长标签栏置顶；侧栏、编辑区与 AI 面板都是圆角卡片' },
  { tab: 'compact', surface: 'flat', name: '紧凑 · 贴边', note: '标签栏收进编辑区；侧栏贴边，编辑区与 AI 面板保持卡片' },
  { tab: 'compact', surface: 'rounded', name: '紧凑 · 卡片', note: '标签栏收进编辑区；侧栏、编辑区与 AI 面板都是圆角卡片' }
]

function isWorkspaceLayout(option: (typeof WORKSPACE_LAYOUT_OPTIONS)[number]): boolean {
  return settings.value.tabLayout === option.tab && settings.value.workspaceSurface === option.surface
}

function applyWorkspaceLayout(option: (typeof WORKSPACE_LAYOUT_OPTIONS)[number]): void {
  void updateSettings({ tabLayout: option.tab, workspaceSurface: option.surface })
}

const SIDEBAR_MODULE_LABELS: Record<SidebarModuleKey, string> = {
  ai: 'AI 对话',
  category: '分类',
  history: '历史记录'
}

const sidebarOrder = computed<SidebarModuleKey[]>(() => {
  const parsed = String(settings.value.sidebarModuleOrder || '').split('-') as SidebarModuleKey[]
  if (
    parsed.length === 3 &&
    parsed.every((key) => key === 'ai' || key === 'category' || key === 'history') &&
    new Set(parsed).size === 3
  ) {
    return parsed
  }
  return ['ai', 'category', 'history']
})

function moveSidebarModule(index: number, delta: number): void {
  const next = [...sidebarOrder.value]
  const target = index + delta
  if (target < 0 || target >= next.length) return
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  patch('sidebarModuleOrder', next.join('-') as SidebarModuleOrder)
}

const missingCount = computed(() => historyList.value.filter((e) => !e.exists && !e.pinned).length)
const pinnedMissingCount = computed(() => historyList.value.filter((e) => !e.exists && e.pinned).length)

async function openDataDir(): Promise<void> {
  await window.mdpad.shell.openPath(dataDir.value)
}

async function resetSettings(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定要恢复所有界面设置为默认值吗？会话、历史与分类不会被清除。', '恢复默认设置', {
      confirmButtonText: '恢复默认',
      cancelButtonText: '取消',
      type: 'warning'
    })
  } catch {
    return
  }
  await resetAppSettings()
  ElMessage.success('已恢复默认设置')
}

async function purgeMissing(): Promise<void> {
  const removable = historyList.value.filter((e) => !e.exists && !e.pinned)
  if (removable.length === 0) return
  try {
    await ElMessageBox.confirm(
      `将移除 ${removable.length} 条失效记录${pinnedMissingCount.value ? `；${pinnedMissingCount.value} 条已固定的失效记录会保留` : ''}。`,
      '清理失效记录',
      { confirmButtonText: '清理', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }
  // 与历史面板一致：串行删除，避免并发读改写 history.json
  for (const entry of removable) {
    await window.mdpad.history.remove(entry.filePath)
  }
  await loadHistory()
  ElMessage.success(`已清理 ${removable.length} 条失效记录`)
}
</script>

<template>
  <el-dialog
    v-model="visible"
    title="设置"
    width="880px"
    align-center
    :close-on-click-modal="false"
    destroy-on-close
    class="settings-dialog"
  >
    <template #header>
      <div class="settings-head">
        <span class="settings-head-mark"><AppIcon name="settings" :size="17" /></span>
        <span class="settings-head-copy">
          <strong>设置</strong>
          <span>工作台、编辑器与历史</span>
        </span>
      </div>
    </template>
    <div class="settings-body">
      <!-- 左侧分组导航 -->
      <div class="settings-nav" aria-label="设置分组">
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'appearance' }" @click="activeGroup = 'appearance'">
          <AppIcon name="sun" :size="15" /><span>外观</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'layout' }" @click="activeGroup = 'layout'">
          <AppIcon name="panel-left" :size="15" /><span>布局</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'startup' }" @click="activeGroup = 'startup'">
          <AppIcon name="monitor" :size="15" /><span>启动</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'editor' }" @click="activeGroup = 'editor'">
          <AppIcon name="pencil" :size="15" /><span>编辑器</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'behavior' }" @click="activeGroup = 'behavior'">
          <AppIcon name="settings" :size="15" /><span>行为</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'history' }" @click="activeGroup = 'history'">
          <AppIcon name="clock" :size="15" /><span>历史记录</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'about' }" @click="activeGroup = 'about'">
          <AppIcon name="help" :size="15" /><span>关于</span>
        </button>
      </div>

      <!-- 右侧设置项 -->
      <div class="settings-panel">
        <!-- 外观 -->
        <template v-if="activeGroup === 'appearance'">
          <div class="panel-heading"><strong>外观</strong><span>工作台主题与程序图标</span></div>
          <div class="icon-block">
            <div class="row-label">
              <span>程序图标</span>
              <span class="row-hint">标题栏与任务栏立即切换；安装文件本身的图标需重新打包才更新</span>
            </div>
            <div class="icon-grid">
              <button
                v-for="opt in APP_ICON_OPTIONS"
                :key="opt.value"
                type="button"
                class="icon-option"
                :class="{ active: settings.appIcon === opt.value }"
                :aria-pressed="settings.appIcon === opt.value"
                :title="opt.title"
                @click="patch('appIcon', opt.value)"
              >
                <img :src="opt.image" :alt="opt.name" draggable="false" />
                <span class="icon-name">{{ opt.name }}</span>
              </button>
            </div>
          </div>
          <div class="theme-section theme-block">
            <div class="theme-section-head theme-mode-head">
              <div>
                <strong>主题</strong>
                <span>当前：{{ activeThemeGroup.title }}；先选明暗模式，再选具体配色</span>
              </div>
              <div class="appearance-segment" role="radiogroup" aria-label="外观模式">
                <button
                  type="button"
                  :class="{ active: settings.theme === 'light' }"
                  :aria-checked="settings.theme === 'light'"
                  role="radio"
                  @click="applyThemeMode('light')"
                >
                  <AppIcon name="sun" :size="13" /><span>浅色</span>
                </button>
                <button
                  type="button"
                  :class="{ active: settings.theme === 'dark' }"
                  :aria-checked="settings.theme === 'dark'"
                  role="radio"
                  @click="applyThemeMode('dark')"
                >
                  <AppIcon name="moon" :size="13" /><span>深色</span>
                </button>
                <button
                  type="button"
                  :class="{ active: settings.theme === 'system' }"
                  :aria-checked="settings.theme === 'system'"
                  role="radio"
                  title="跟随 Windows 明暗自动切换"
                  @click="applyThemeMode('system')"
                >
                  <AppIcon name="monitor" :size="13" /><span>跟随系统</span>
                </button>
              </div>
            </div>
            <div class="theme-gallery">
              <button
                v-for="preset in activeThemeGroup.items"
                :key="preset.value"
                type="button"
                class="theme-card"
                :class="{ active: settings.darkPalette === preset.value }"
                :style="{ '--theme-accent': preset.accent }"
                :aria-pressed="settings.darkPalette === preset.value"
                :title="`${preset.name}：${preset.note}`"
                @click="applyThemePreset(preset)"
              >
                <span
                  class="theme-thumb"
                  :class="`pv-${preset.preview}`"
                  :style="{ background: preset.swatch, '--tt-panel': preset.panel, '--tt-text': preset.text, '--tt-accent': preset.accent }"
                >
                  <span class="tt-top"></span>
                  <span class="tt-side"></span>
                  <span class="tt-body">
                    <span class="tt-title"></span>
                    <span class="tt-sub"></span>
                    <span class="tt-row">
                      <span class="tt-card"></span>
                      <span class="tt-card"></span>
                      <span class="tt-card"></span>
                    </span>
                    <span class="tt-line"></span>
                    <span class="tt-line short"></span>
                  </span>
                  <span class="tt-badge"></span>
                </span>
                <span class="theme-info">
                  <span class="theme-name">{{ preset.name }}</span>
                  <span class="theme-note">{{ preset.note }}</span>
                </span>
                <span v-if="settings.darkPalette === preset.value" class="theme-current">当前</span>
              </button>
            </div>
          </div>
          <div class="theme-section">
            <div class="theme-section-head">
              <div>
                <strong>工作区形态</strong>
                <span>标签栏 × 工作区表面。侧栏、编辑区与 AI 对话会一起切换，不用分别调。</span>
              </div>
              <span class="theme-count">2 × 2</span>
            </div>
            <div class="workspace-layout-grid">
              <button
                v-for="option in WORKSPACE_LAYOUT_OPTIONS"
                :key="`${option.tab}-${option.surface}`"
                type="button"
                class="workspace-layout-card"
                :class="{ active: isWorkspaceLayout(option) }"
                :aria-pressed="isWorkspaceLayout(option)"
                @click="applyWorkspaceLayout(option)"
              >
                <span class="wl-preview" :data-tab="option.tab" :data-surface="option.surface" aria-hidden="true">
                  <i class="wl-global-tabs"><b></b><b></b><b></b></i>
                  <i class="wl-side"></i>
                  <i class="wl-main">
                    <i class="wl-tabs"><b></b><b></b><b></b></i>
                    <i class="wl-editor"></i>
                  </i>
                </span>
                <span class="wl-copy">
                  <b>{{ option.name }}</b>
                  <small>{{ option.note }}</small>
                </span>
                <span v-if="isWorkspaceLayout(option)" class="wl-check"><AppIcon name="check" :size="11" :stroke-width="2.4" /></span>
              </button>
            </div>
          </div>
          <div class="theme-section">
            <div class="theme-section-head">
              <div>
                <strong>AI 面板样式</strong>
                <span>对话里点「技能」「工具」「专家」或输入 /skill /tool /agent 时，卡片面板用哪种形态打开</span>
              </div>
              <span class="theme-count">5 种</span>
            </div>
            <div class="cap-mode-grid">
              <button
                v-for="mode in AI_CAP_MODES"
                :key="mode.id"
                type="button"
                class="cap-mode-item"
                :class="{ active: settings.aiCapPanelMode === mode.id }"
                :aria-pressed="settings.aiCapPanelMode === mode.id"
                @click="patch('aiCapPanelMode', mode.id)"
              >
                <span class="cap-mode-shot" :data-mode="mode.id">
                  <i class="cap-mode-pane"></i>
                  <i class="cap-mode-card"></i>
                </span>
                <b>{{ mode.label }}</b>
                <small>{{ mode.desc }}</small>
              </button>
            </div>
          </div>
        </template>
        <template v-else-if="activeGroup === 'layout'">
          <div class="panel-heading"><strong>布局</strong><span>侧边栏模块的显示、顺序与宽度</span></div>
          <div class="row">
            <div class="row-label"><span>侧边栏</span><span class="row-hint">控制侧边栏当前是否显示，并记住折叠状态</span></div>
            <el-switch :model-value="settings.sidebarVisible" @update:model-value="(v: any) => patch('sidebarVisible', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>历史记录抽屉</span><span class="row-hint">与分类独立；可整体收起，也可拖动两模块之间的分隔条调整高度</span></div>
            <el-switch :model-value="settings.sidebarHistoryOpen" @update:model-value="(v: any) => patch('sidebarHistoryOpen', !!v)" />
          </div>
          <div class="row">
            <div class="row-label">
              <span>显示未分类区</span>
              <span class="row-hint">分类树默认只收录手动归类的文件；开启后，历史中未归类的文件会集中显示在分类树底部</span>
            </div>
            <el-switch :model-value="settings.showUncategorizedFiles" @update:model-value="(v: any) => patch('showUncategorizedFiles', !!v)" />
          </div>
          <div class="module-order-block">
            <div class="row-label"><span>侧栏模块顺序</span><span class="row-hint">从上到下排列 AI 对话、分类、历史记录；立即生效，AI 也可以放在中间</span></div>
            <div class="module-order-editor" aria-label="侧栏模块顺序">
              <div v-for="(moduleKey, index) in sidebarOrder" :key="moduleKey" class="module-order-item">
                <span class="module-order-index">{{ index + 1 }}</span>
                <span class="module-order-name">{{ SIDEBAR_MODULE_LABELS[moduleKey] }}</span>
                <span class="module-order-actions">
                  <button
                    type="button"
                    :disabled="index === 0"
                    :title="`${SIDEBAR_MODULE_LABELS[moduleKey]}上移`"
                    @click="moveSidebarModule(index, -1)"
                  ><AppIcon name="chevron-up" :size="14" :stroke-width="2.1" /></button>
                  <button
                    type="button"
                    :disabled="index === sidebarOrder.length - 1"
                    :title="`${SIDEBAR_MODULE_LABELS[moduleKey]}下移`"
                    @click="moveSidebarModule(index, 1)"
                  ><AppIcon name="chevron-down" :size="14" :stroke-width="2.1" /></button>
                </span>
              </div>
            </div>
          </div>
          <div class="row">
            <div class="row-label"><span>侧边栏宽度</span><span class="row-hint">当前 {{ settings.sidebarWidth }} px（也可直接拖拽边缘调整）</span></div>
            <el-slider
              :model-value="settings.sidebarWidth"
              :min="240"
              :max="420"
              :step="10"
              size="small"
              style="width: 180px"
              @update:model-value="(v: any) => patch('sidebarWidth', Number(v))"
            />
          </div>
        </template>
        <template v-else-if="activeGroup === 'startup'">
          <div class="panel-heading"><strong>启动</strong><span>开屏动画与上次会话</span></div>
          <div class="row">
            <div class="row-label"><span>开屏动画</span><span class="row-hint">完整约 9 秒；可在卡片右侧预览，Esc 或关闭按钮退出</span></div>
            <el-switch :model-value="settings.startupAnimationEnabled" @update:model-value="(v: any) => patch('startupAnimationEnabled', !!v)" />
          </div>
          <div class="startup-options" :class="{ disabled: !settings.startupAnimationEnabled }">
            <div
              v-for="variant in STARTUP_VARIANTS"
              :key="variant.value"
              class="startup-option"
              :class="{ active: settings.startupAnimationVariant === variant.value }"
              role="button"
              :tabindex="settings.startupAnimationEnabled ? 0 : -1"
              :aria-pressed="settings.startupAnimationVariant === variant.value"
              :aria-disabled="!settings.startupAnimationEnabled"
              @click="settings.startupAnimationEnabled && patch('startupAnimationVariant', variant.value)"
              @keydown.enter.self.prevent="settings.startupAnimationEnabled && patch('startupAnimationVariant', variant.value)"
              @keydown.space.self.prevent="settings.startupAnimationEnabled && patch('startupAnimationVariant', variant.value)"
            >
              <span class="option-preview" :class="variant.value"><span class="option-mark">M<span>D</span></span></span>
              <span class="option-copy"><strong>{{ variant.name }}</strong><small>{{ variant.description }}</small></span>
              <button
                class="option-play"
                type="button"
                :disabled="!settings.startupAnimationEnabled"
                :title="`预览${variant.name}开屏动画`"
                @click.stop="emit('preview-startup', variant.value)"
              >
                <AppIcon name="eye" :size="13" />
                <span>预览</span>
              </button>
            </div>
          </div>
          <div class="row">
            <div class="row-label"><span>恢复上次会话</span><span class="row-hint">启动时重新打开上次关闭前的文件与标签</span></div>
            <el-switch :model-value="settings.restoreLastSession" @update:model-value="(v: any) => patch('restoreLastSession', !!v)" />
          </div>
        </template>

        <!-- 编辑器 -->
        <template v-else-if="activeGroup === 'editor'">
          <div class="panel-heading"><strong>编辑器</strong><span>输入、阅读与 Markdown 预览</span></div>
          <div class="row">
            <div class="row-label"><span>字号</span><span class="row-hint">当前 {{ settings.fontSize }} px</span></div>
            <el-slider
              :model-value="settings.fontSize"
              :min="10"
              :max="28"
              :step="1"
              size="small"
              style="width: 180px"
              @update:model-value="(v: any) => patch('fontSize', Number(v))"
            />
          </div>
          <div class="row">
            <div class="row-label"><span>字体</span><span class="row-hint">编辑区使用的等宽字体</span></div>
            <el-select
              :model-value="settings.fontFamily"
              size="small"
              style="width: 220px"
              @update:model-value="(v: any) => patch('fontFamily', String(v))"
            >
              <el-option v-for="f in FONT_OPTIONS" :key="f.value" :label="f.label" :value="f.value" />
            </el-select>
          </div>
          <div class="row">
            <div class="row-label"><span>缩进宽度</span><span class="row-hint">Tab 键插入与预览缩进的列宽</span></div>
            <el-radio-group class="settings-segmented" :model-value="settings.tabSize" size="small" @update:model-value="(v: any) => patch('tabSize', Number(v))">
              <el-radio-button :value="2">2</el-radio-button>
              <el-radio-button :value="4">4</el-radio-button>
              <el-radio-button :value="8">8</el-radio-button>
            </el-radio-group>
          </div>
          <div class="row">
            <div class="row-label"><span>自动换行</span><span class="row-hint">长行是否在编辑区内折行显示</span></div>
            <el-switch :model-value="settings.wordWrap" @update:model-value="(v: any) => patch('wordWrap', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>显示行号</span><span class="row-hint">编辑区左侧的行号槽</span></div>
            <el-switch :model-value="settings.showLineNumbers" @update:model-value="(v: any) => patch('showLineNumbers', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>粘贴图片最大宽度</span><span class="row-hint">超过后等比降采样再写入文档</span></div>
            <el-select
              :model-value="settings.imageMaxWidth"
              size="small"
              style="width: 140px"
              @update:model-value="(v: any) => patch('imageMaxWidth', Number(v))"
            >
              <el-option :value="0" label="原始尺寸" />
              <el-option :value="1280" label="1280 px" />
              <el-option :value="1600" label="1600 px" />
              <el-option :value="2000" label="2000 px" />
            </el-select>
          </div>
          <div class="row">
            <div class="row-label">
              <span>粘贴图片存储方式</span>
              <span class="row-hint">选 assets/ 时附件独立存放；导出单文件时仍自动内嵌图片（未保存文档默认内嵌）</span>
            </div>
            <el-radio-group
              class="settings-segmented"
              :model-value="settings.imageStorageMode"
              size="small"
              @update:model-value="(v: any) => patch('imageStorageMode', v)"
            >
              <el-radio-button value="embed">内嵌 Base64</el-radio-button>
              <el-radio-button value="assets">同目录 assets</el-radio-button>
            </el-radio-group>
          </div>
          <div class="row">
            <div class="row-label">
              <span>图片压缩格式</span>
              <span class="row-hint">对截图和 PNG 生效，JPEG 原图保持 JPEG；WebP 通常比 PNG 小 60%~80%</span>
            </div>
            <el-radio-group
              class="settings-segmented"
              :model-value="settings.imageEmbedFormat"
              size="small"
              @update:model-value="(v: any) => patch('imageEmbedFormat', v)"
            >
              <el-radio-button value="webp">WebP 更小</el-radio-button>
              <el-radio-button value="png">PNG 无损</el-radio-button>
            </el-radio-group>
          </div>
          <div class="row">
            <div class="row-label"><span>默认视图模式</span><span class="row-hint">新建 / 打开文件时的初始视图</span></div>
            <el-radio-group class="settings-segmented" :model-value="settings.defaultViewMode" size="small" @update:model-value="(v: any) => patch('defaultViewMode', v)">
              <el-radio-button value="edit">编辑</el-radio-button>
              <el-radio-button value="preview">预览</el-radio-button>
              <el-radio-button value="split">分栏</el-radio-button>
            </el-radio-group>
          </div>
        </template>

        <!-- 行为 -->
        <template v-else-if="activeGroup === 'behavior'">
          <div class="panel-heading"><strong>行为</strong><span>保存、关闭与文件变更处理</span></div>
          <div class="row">
            <div class="row-label"><span>关闭窗口前确认</span><span class="row-hint">存在未保存内容时弹出确认（含 Alt+F4）</span></div>
            <el-switch :model-value="settings.confirmOnClose" @update:model-value="(v: any) => patch('confirmOnClose', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>自动保存</span><span class="row-hint">仅对已保存到磁盘的文件生效，新文件不会自动创建</span></div>
            <el-switch :model-value="settings.autoSave" @update:model-value="(v: any) => patch('autoSave', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>自动保存延迟</span><span class="row-hint">停止输入后多少毫秒写入（{{ (settings.autoSaveDelay / 1000).toFixed(1) }} 秒）</span></div>
            <el-slider
              :model-value="settings.autoSaveDelay"
              :min="500"
              :max="10000"
              :step="500"
              :disabled="!settings.autoSave"
              size="small"
              style="width: 180px"
              @update:model-value="(v: any) => patch('autoSaveDelay', Number(v))"
            />
          </div>
        </template>
        <template v-else-if="activeGroup === 'history'">
          <div class="panel-heading"><strong>历史记录</strong><span>保留数量与失效记录清理</span></div>
          <div class="row">
            <div class="row-label"><span>最大记录数</span><span class="row-hint">超出后自动移除最旧的未固定记录（当前 {{ historyList.length }} 条）</span></div>
            <el-input-number
              :model-value="settings.maxHistoryItems"
              :min="20"
              :max="2000"
              :step="50"
              size="small"
              controls-position="right"
              @update:model-value="(v: any) => patch('maxHistoryItems', Number(v) || 200)"
            />
          </div>
          <div class="row search-mode-row">
            <div class="row-label"><span>检索结果展示</span><span class="row-hint">按标题精确、文件名、路径、正文、最近打开排序；仅在搜索时生效</span></div>
            <el-radio-group
              class="settings-segmented"
              :model-value="settings.searchResultMode"
              size="small"
              @update:model-value="(v: any) => patch('searchResultMode', v)"
            >
              <el-radio-button value="category">分类切换</el-radio-button>
              <el-radio-button value="split">分割显示</el-radio-button>
              <el-radio-button value="mixed">混合排序</el-radio-button>
            </el-radio-group>
          </div>
          <div class="row">
            <div class="row-label"><span>失效记录</span><span class="row-hint">指向已被删除或移动文件的记录；固定项不会被清理</span></div>
            <el-button size="small" :disabled="missingCount === 0" @click="purgeMissing">
              清理失效（{{ missingCount }}）
            </el-button>
          </div>
          <div class="row">
            <div class="row-label"><span>清空历史记录</span><span class="row-hint">固定项也会一并清除；只清打开记录，不删文件，也不影响分类</span></div>
            <el-button size="small" type="danger" plain @click="emit('clear-history')">清空</el-button>
          </div>
        </template>

        <!-- 关于 -->
        <template v-else>
          <div class="about">
            <div class="about-logo"><AppIcon name="markdown" :size="34" :stroke-width="1.4" /></div>
            <div class="about-name">MdPad</div>
            <div class="about-version">版本 {{ appVersion || '—' }}</div>
            <div class="about-desc">Markdown 管理器与多标签文本编辑器</div>
            <div class="row about-update-row">
              <div class="row-label"><span>版本更新</span><span class="row-hint">{{ updateHint }}</span></div>
              <div class="about-update-actions">
                <el-button size="small" :loading="updateLoading" @click="checkForUpdates(true)">检查更新</el-button>
                <el-button size="small" @click="openUpdateCenter('log')">更新日志</el-button>
              </div>
            </div>
            <div v-if="updateState?.hasUpdate" class="about-update-banner">
              <div>
                <strong>发现新版本 {{ updateState.latestVersion }}</strong>
                <span>当前 {{ updateState.currentVersion }} · 从 GitHub Releases 获取</span>
              </div>
              <el-button size="small" type="primary" @click="openUpdateCenter('update')">查看更新</el-button>
            </div>
            <div class="row">
              <div class="row-label"><span>功能说明</span><span class="row-hint">总览、文件类型、功能结构与交互细节</span></div>
              <el-button size="small" @click="emit('open-guide')">查看</el-button>
            </div>
            <div class="row">
              <div class="row-label"><span>语法说明</span><span class="row-hint">基础 Markdown 与 MdPad 特殊语法分开速查</span></div>
              <el-button size="small" @click="emit('open-syntax')">查看</el-button>
            </div>
            <div class="row">
              <div class="row-label"><span>快速导引</span><span class="row-hint">首次打开和版本更新后自动显示</span></div>
              <el-button size="small" @click="emit('open-onboarding')">查看</el-button>
            </div>
            <div class="row">
              <div class="row-label"><span>数据目录</span><span class="row-hint">{{ dataDir || '读取中…' }}</span></div>
              <el-button size="small" @click="openDataDir">
                <AppIcon name="external" :size="13" style="margin-right: 4px" />打开
              </el-button>
            </div>
            <div class="row">
              <div class="row-label"><span>恢复默认设置</span><span class="row-hint">不影响已保存的历史记录与分类</span></div>
              <el-button size="small" @click="resetSettings">恢复默认</el-button>
            </div>
            <div class="row">
              <div class="row-label">
                <span>第三方许可</span>
                <span class="row-hint">安装目录的 THIRD_PARTY_NOTICES.md 与 licenses/</span>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <template #footer>
      <span class="footer-hint">所有修改即时生效并自动保存</span>
      <el-button type="primary" @click="visible = false">完成</el-button>
    </template>
  </el-dialog>

  <UpdateDialog
    v-model="updateDialogVisible"
    :state="updateState"
    :loading="updateLoading"
    :changelog="changelogText"
    :initial-tab="updateDialogTab"
    @check="checkForUpdates(true)"
    @skip="skipUpdateVersion"
  />
</template>

<style scoped>
.settings-body {
  display: flex;
  gap: 0;
  height: 100%;
  min-height: 0;
  align-items: stretch;
}

:global(.settings-dialog) {
  --settings-dialog-height: min(820px, calc(100vh - 64px));
  display: flex;
  flex-direction: column;
  height: var(--settings-dialog-height);
  max-height: calc(100vh - 40px);
  border: 1px solid var(--md-line);
  border-radius: var(--md-radius-lg);
  overflow: hidden;
  box-shadow: var(--md-pop-shadow);
}

/* 浅色下不要整窗吃满纸张底色：设置是操作面板，不是阅读页，留出更清楚的层级 */
:global(html:not(.dark) .settings-dialog) {
  background: var(--md-surface);
}

.settings-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding-right: 26px;
}

.settings-head-mark {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
  border: 0;
  border-radius: 6px;
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  color: var(--el-color-primary);
}

.settings-head-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.settings-head-copy strong {
  color: var(--el-text-color-primary);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.25;
}

.settings-head-copy span {
  overflow: hidden;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.settings-dialog .el-dialog__header) {
  flex: 0 0 auto;
  margin: 0;
  padding: 14px 54px 14px 20px;
  border-bottom: 1px solid var(--md-line);
  background: var(--md-surface);
}

:global(.settings-dialog .el-dialog__title) {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

:global(.settings-dialog .el-dialog__body) {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  padding: 0;
}

:global(.settings-dialog .el-dialog__footer) {
  flex: 0 0 auto;
  padding: 10px 18px;
  border-top: 1px solid var(--md-line);
  background: var(--md-surface);
}

:global(.settings-dialog .el-dialog__footer .el-button) {
  height: var(--md-control-h);
  padding: 0 14px;
  border-radius: var(--md-radius-sm) !important;
  font-size: var(--md-font-meta);
}

:global(.settings-dialog .el-dialog__headerbtn) {
  top: 14px;
  right: 14px;
}

.settings-nav {
  width: 168px;
  flex-shrink: 0;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 10px;
  border: 0;
  border-right: 1px solid var(--md-line);
  border-radius: 0;
  background: var(--md-surface);
  scrollbar-width: none;
}

.settings-nav::-webkit-scrollbar {
  width: 0;
}

.nav-item {
  display: flex;
  align-items: center;
  width: 100%;
  height: 34px;
  gap: 8px;
  padding: 0 10px;
  border: 0;
  background: transparent;
  text-align: left;
  font: inherit;
  font-size: var(--md-font-body);
  font-weight: 500;
  color: var(--el-text-color-secondary);
  border-radius: var(--md-radius-sm);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.nav-item:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.nav-item.active {
  border: 0;
  background: var(--md-soft-bg);
  color: var(--el-text-color-primary);
  font-weight: 600;
  box-shadow: none;
}

.settings-panel {
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--el-text-color-placeholder) 32%, transparent) transparent;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 24px 22px;
}

.settings-panel::-webkit-scrollbar {
  width: 6px;
}

.settings-panel::-webkit-scrollbar-track {
  background: transparent;
}

.settings-panel::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: color-mix(in srgb, var(--el-text-color-placeholder) 32%, transparent);
}

.settings-panel:hover::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--el-text-color-placeholder) 48%, transparent);
}

.panel-heading {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--md-line);
}

.panel-heading strong {
  font-size: var(--md-font-title);
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.panel-heading span {
  font-size: var(--md-font-caption);
  color: var(--el-text-color-secondary);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

/* 程序图标选择：6 枚等宽卡片，图标本身即预览 */
.icon-block {
  margin-bottom: 8px;
}

.icon-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 8px;
  margin-top: 10px;
}

.icon-option {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 9px 4px 7px;
  border: 1px solid var(--md-line);
  border-radius: var(--md-radius-sm);
  background: var(--md-surface);
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.icon-option:hover {
  border-color: var(--md-line-strong);
}

.icon-option.active {
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 7%, var(--md-surface));
}

.icon-option img {
  width: 42px;
  height: 42px;
  border-radius: 10px;
  display: block;
  pointer-events: none;
}

.icon-name {
  font-size: 11px;
  line-height: 1.2;
  color: var(--el-text-color-secondary);
  text-align: center;
  white-space: nowrap;
}

.icon-option.active .icon-name {
  color: var(--el-color-primary);
  font-weight: 600;
}

/* 外观模式：并入主题卡标题行，与主题网格成为一个整体 */
.theme-mode-head {
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 16px;
}

.theme-mode-head > div:first-child {
  flex: 1 1 240px;
  min-width: 0;
}

.theme-mode-head .appearance-segment {
  display: inline-flex;
  flex-direction: row;
  flex: 0 0 auto;
  width: 340px;
  max-width: 100%;
  gap: 0;
  padding: 2px;
  border: 1px solid color-mix(in srgb, var(--md-border) 82%, transparent);
  border-radius: 9px;
  background: var(--md-soft-bg);
}

.appearance-segment button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 1 1 0;
  min-width: 0;
  gap: 6px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: var(--md-font-caption);
  white-space: nowrap;
  cursor: pointer;
  box-shadow: none;
  transition: background 0.15s, color 0.15s, box-shadow 0.15s;
}

.appearance-segment button:hover {
  background: color-mix(in srgb, var(--md-surface) 52%, transparent);
  color: var(--el-text-color-primary);
}

.appearance-segment button.active {
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12), 0 0 0 1px color-mix(in srgb, var(--md-border) 70%, transparent);
}

.workspace-layout-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.workspace-layout-card {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 8px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: var(--md-surface);
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s, transform 0.15s;
}

.workspace-layout-card:hover {
  border-color: color-mix(in srgb, var(--el-color-primary) 24%, var(--md-border));
}

.workspace-layout-card.active {
  border-color: color-mix(in srgb, var(--el-color-primary) 52%, var(--md-border));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--el-color-primary) 9%, transparent);
}

.wl-preview {
  display: grid;
  grid-template-columns: 22% minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  flex: 0 0 94px;
  gap: 3px;
  width: 94px;
  height: 58px;
  padding: 4px;
  border: 1px solid var(--md-border);
  border-radius: 6px;
  background: var(--md-chrome-bg);
}

.wl-global-tabs {
  display: none;
}

.wl-side {
  grid-column: 1;
  grid-row: 1 / -1;
  width: auto;
  border-radius: 2px;
  background: var(--md-soft-bg);
}

.wl-main {
  display: flex;
  grid-column: 2;
  grid-row: 1 / -1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 3px;
  border: 1px solid var(--md-border);
  border-radius: 2px;
  background: var(--md-editor-bg);
}

.wl-tabs {
  display: flex;
  gap: 2px;
  height: 9px;
}

.wl-tabs b {
  flex: 1;
  border-radius: 2px;
  background: var(--md-soft-bg);
}

.wl-tabs b:first-child {
  background: color-mix(in srgb, var(--el-color-primary) 18%, var(--md-surface));
}

.wl-editor {
  flex: 1;
  border: 1px solid color-mix(in srgb, var(--md-border) 70%, transparent);
  border-radius: 2px;
  background: var(--md-surface);
}

.wl-preview[data-tab='classic'] {
  grid-template-rows: 12px minmax(0, 1fr);
}

.wl-preview[data-tab='classic'] .wl-global-tabs {
  display: flex;
  grid-column: 1 / -1;
  grid-row: 1;
  gap: 2px;
  height: 12px;
}

.wl-preview[data-tab='classic'] .wl-global-tabs b {
  flex: 1;
  border-radius: 3px 3px 0 0;
  background: var(--md-soft-bg);
}

.wl-preview[data-tab='classic'] .wl-global-tabs b:first-child {
  background: var(--md-surface);
  box-shadow: inset 0 0 0 1px var(--md-border);
}

.wl-preview[data-tab='classic'] .wl-side,
.wl-preview[data-tab='classic'] .wl-main {
  grid-row: 2;
}

.wl-preview[data-tab='classic'] .wl-tabs {
  display: none;
}

.wl-preview[data-surface='rounded'] {
  padding: 4px;
  border-radius: 10px;
}

.wl-preview[data-surface='rounded'] .wl-side,
.wl-preview[data-surface='rounded'] .wl-main,
.wl-preview[data-surface='rounded'] .wl-editor {
  border-radius: 5px;
}

.wl-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.wl-copy b {
  color: var(--el-text-color-primary);
  font-size: var(--md-font-body);
  font-weight: 600;
}

.wl-copy small {
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-caption);
  line-height: 1.45;
}

.wl-check {
  position: absolute;
  top: 6px;
  right: 6px;
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--el-color-primary);
  color: #fff;
}

.module-order-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border: 1px solid var(--md-line);
  border-radius: 12px;
  background: var(--md-surface);
}

.module-order-editor {
  display: flex;
  width: 100%;
  flex-direction: column;
  padding: 0;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-surface);
  overflow: hidden;
}

.module-order-item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 42px;
  padding: 0 8px 0 12px;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.module-order-item + .module-order-item {
  border-top: 1px solid var(--md-line);
}

.module-order-index {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.module-order-name {
  flex: 1;
  min-width: 0;
  color: var(--el-text-color-primary);
  font-size: var(--md-font-meta);
  font-weight: 500;
}

.module-order-actions {
  display: inline-flex;
  gap: 2px;
}

.module-order-actions button {
  display: grid;
  place-items: center;
  width: 27px;
  height: 27px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-regular);
  cursor: pointer;
}

.module-order-actions button:hover:not(:disabled) {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.module-order-actions button:disabled {
  opacity: 0.22;
  background: transparent;
  cursor: default;
}

@media (max-width: 920px) {
  .workspace-layout-grid {
    grid-template-columns: 1fr;
  }
}

/* 三个检索模式在 760px 设置窗里横向放不下，标签独占一行、控件换到下一行 */
.search-mode-row {
  align-items: flex-start;
  flex-direction: column;
  gap: 8px;
}

.search-mode-row .row-label {
  width: 100%;
}

:deep(.search-mode-row .el-radio-group) {
  width: min(340px, 100%);
}

.row-label {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  font-size: var(--md-font-body);
  font-weight: 500;
  color: var(--el-text-color-primary);
}

.row-hint {
  font-size: var(--md-font-caption);
  color: var(--el-text-color-placeholder);
  line-height: 1.5;
  word-break: normal;
  overflow-wrap: anywhere;
}

.theme-section {
  margin-top: 14px;
  padding: 14px;
  border: 0;
  border-radius: var(--md-radius-md);
  background: var(--md-soft-bg);
}

.theme-section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.theme-section-head > div {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.theme-section-head strong {
  font-size: var(--md-font-body);
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.theme-section-head span {
  font-size: var(--md-font-caption);
  color: var(--el-text-color-secondary);
}

.theme-count {
  flex-shrink: 0;
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  background: var(--md-surface);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  line-height: 20px;
}

.theme-gallery {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 9px;
}

.theme-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 7px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-surface);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, transform 0.15s;
}

.theme-card:hover {
  border-color: var(--md-line);
  background: var(--md-surface);
  transform: translateY(-1px);
}

.theme-card.active {
  border-color: var(--theme-accent);
  background: var(--el-fill-color-light);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--theme-accent) 32%, transparent);
}

.theme-thumb {
  position: relative;
  display: block;
  height: 64px;
  overflow: hidden;
  border: 1px solid rgba(127, 127, 127, 0.22);
  border-radius: 6px;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.2);
}

.theme-thumb::before,
.theme-thumb::after {
  position: absolute;
  z-index: 2;
  width: 8px;
  height: 8px;
  border: 1px solid transparent;
  content: '';
  pointer-events: none;
}

.tt-top,
.tt-side,
.tt-body,
.tt-badge,
.tt-title,
.tt-sub,
.tt-row,
.tt-card,
.tt-line {
  position: absolute;
  display: block;
}

.tt-top {
  inset: 0 0 auto;
  height: 11px;
  background: color-mix(in srgb, var(--tt-text) 8%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--tt-text) 10%, transparent);
}

.tt-side {
  inset: 11px auto 0 0;
  width: 28%;
  background: var(--tt-panel);
  border-right: 1px solid color-mix(in srgb, var(--tt-text) 12%, transparent);
}

.tt-body {
  inset: 11px 0 0 28%;
  padding: 9px 8px 8px 10px;
}

.tt-title {
  top: 9px;
  left: 10px;
  width: 44%;
  height: 3px;
  background: var(--tt-text);
  opacity: 0.72;
}

.tt-sub {
  top: 16px;
  left: 10px;
  width: 28%;
  height: 2px;
  background: var(--tt-accent);
  opacity: 0.9;
}

.tt-line {
  top: 34px;
  left: 10px;
  width: 62%;
  height: 2px;
  background: var(--tt-text);
  opacity: 0.32;
}

.tt-line.short {
  top: 44px;
  width: 38%;
  opacity: 0.22;
}

.tt-row {
  top: 28px;
  left: 10px;
  right: 8px;
  display: flex;
  gap: 4px;
}

.tt-card {
  position: relative;
  flex: 1;
  height: 17px;
  border: 1px solid color-mix(in srgb, var(--tt-text) 13%, transparent);
  background: color-mix(in srgb, var(--tt-panel) 88%, transparent);
}

.tt-badge {
  right: 8px;
  bottom: 7px;
  width: 16%;
  height: 2px;
  background: var(--tt-accent);
}

/* 极简 / 编辑：左对齐、无卡片、只用细线分区 */
.pv-editorial .tt-row { display: none; }
.pv-editorial .tt-side { width: 24%; background: transparent; }
.pv-editorial .tt-body { left: 24%; }
.pv-editorial .tt-title { width: 64%; height: 4px; }
.pv-editorial .tt-line:nth-of-type(1) { top: 34px; }
.pv-editorial .tt-line:nth-of-type(2) { top: 44px; }
.pv-editorial .tt-badge { left: 10px; right: auto; width: 26%; }

/* 极简：一条竖发丝线 + 无卡片，和编辑排版的双线规则区分开 */
.pv-line .tt-side { width: 14%; background: transparent; border-right: 1px solid color-mix(in srgb, var(--tt-text) 24%, transparent); }
.pv-line .tt-body { left: 14%; }
.pv-line .tt-row { display: none; }
.pv-line .tt-title { width: 54%; height: 3px; }
.pv-line .tt-line:nth-of-type(1) { top: 30px; width: 44%; }
.pv-line .tt-line:nth-of-type(2) { top: 40px; width: 58%; }
.pv-line .tt-badge { left: auto; right: 8px; bottom: 8px; width: 12%; height: 14px; border: 1px solid var(--tt-accent); background: transparent; }

/* 奶油：柔光圆角、堆叠卡片 */
.pv-soft .tt-top { display: none; }
.pv-soft .tt-side { inset: 6px auto 6px 6px; width: 26%; border: 0; border-radius: 8px; }
.pv-soft .tt-body { inset: 6px 6px 6px 30%; border-radius: 8px; background: color-mix(in srgb, var(--tt-panel) 72%, transparent); }
.pv-soft .tt-card { height: 12px; border: 0; border-radius: 6px; background: color-mix(in srgb, var(--tt-accent) 18%, var(--tt-panel)); }
.pv-soft .tt-row { top: 30px; flex-direction: column; gap: 3px; }
.pv-soft .tt-line { display: none; }

/* 暖砂手账：横向纸纹 + 便签卡，和奶油的左侧圆角栏区分 */
.pv-paper .tt-top { display: none; }
.pv-paper .tt-side { display: none; }
.pv-paper .tt-body {
  inset: 0;
  padding: 8px;
  background: repeating-linear-gradient(0deg, color-mix(in srgb, var(--tt-text) 10%, transparent) 0 1px, transparent 1px 6px);
}
.pv-paper .tt-title { width: 44%; height: 3px; }
.pv-paper .tt-sub { width: 30%; height: 2px; }
.pv-paper .tt-row { top: 28px; gap: 4px; }
.pv-paper .tt-card { height: 18px; border: 0; border-radius: 3px; background: color-mix(in srgb, var(--tt-accent) 16%, var(--tt-panel)); }
.pv-paper .tt-card:nth-child(2) { transform: translateY(3px); }
.pv-paper .tt-line { display: none; }
.pv-paper .tt-badge { right: 8px; bottom: 8px; width: 16%; height: 2px; }

/* 奶油：柔光圆角、堆叠卡片 */
.pv-soft .tt-top { display: none; }
.pv-soft .tt-side { inset: 6px auto 6px 6px; width: 26%; border: 0; border-radius: 8px; }
.pv-soft .tt-body { inset: 6px 6px 6px 30%; border-radius: 8px; background: color-mix(in srgb, var(--tt-panel) 72%, transparent); }
.pv-soft .tt-card { height: 12px; border: 0; border-radius: 6px; background: color-mix(in srgb, var(--tt-accent) 18%, var(--tt-panel)); }
.pv-soft .tt-row { top: 30px; flex-direction: column; gap: 3px; }
.pv-soft .tt-line { display: none; }

/* 报纸：无侧栏、三栏、硬规则 */
.pv-news .tt-side { display: none; }
.pv-news .tt-top { height: 8px; }
.pv-news .tt-body { inset: 8px 0 0; padding: 7px; }
.pv-news .tt-title { width: 52%; height: 3px; }
.pv-news .tt-row { top: 24px; gap: 3px; }
.pv-news .tt-card { height: 30px; border-top: 2px solid color-mix(in srgb, var(--tt-text) 45%, transparent); border-right: 0; border-bottom: 0; border-left: 0; background: transparent; }
.pv-news .tt-line { display: none; }
.pv-news .tt-badge { display: none; }

/* 蓝图：网格底、等宽标注、硬边 */
.pv-blueprint .tt-top { border-bottom-style: dashed; }
.pv-blueprint .tt-side { width: 26%; border-right: 1px dashed color-mix(in srgb, var(--tt-text) 25%, transparent); }
.pv-blueprint .tt-body { inset: 11px 0 0 26%; background: linear-gradient(90deg, color-mix(in srgb, var(--tt-text) 5%, transparent) 1px, transparent 1px), linear-gradient(color-mix(in srgb, var(--tt-text) 5%, transparent) 1px, transparent 1px); background-size: 10px 10px; }
.pv-blueprint .tt-title { width: 36%; }
.pv-blueprint .tt-line { display: none; }
.pv-blueprint .tt-row { top: 28px; }
.pv-blueprint .tt-card { height: 21px; border: 1px solid color-mix(in srgb, var(--tt-accent) 38%, transparent); }
.pv-blueprint .tt-badge { left: 10px; right: auto; width: 18%; }

/* 水墨：左侧朱砂索引线 */
.pv-ink .tt-top { display: none; }
.pv-ink .tt-side { inset: 0 auto 0 0; width: 19%; background: transparent; border-right: 2px solid var(--tt-accent); }
.pv-ink .tt-body { inset: 0 0 0 19%; padding: 9px; }
.pv-ink .tt-title { width: 52%; height: 2px; }
.pv-ink .tt-line { width: 54%; }
.pv-ink .tt-line:nth-of-type(1) { top: 32px; }
.pv-ink .tt-line:nth-of-type(2) { top: 42px; }
.pv-ink .tt-row { display: none; }
.pv-ink .tt-badge { right: 8px; bottom: 8px; width: 2px; height: 18px; }

/* 星舰：整块 HUD 外框 + 四角定位 */
.pv-hud { border-color: color-mix(in srgb, var(--tt-accent) 55%, transparent); }
.pv-hud::before { top: 4px; left: 4px; border-width: 1px 0 0 1px; border-color: var(--tt-accent); }
.pv-hud::after { right: 4px; bottom: 4px; border-width: 0 1px 1px 0; border-color: var(--tt-accent); }
.pv-hud .tt-top { inset: 4px 4px auto; height: 10px; background: transparent; }
.pv-hud .tt-side { inset: 14px auto 4px 4px; width: 23%; background: color-mix(in srgb, var(--tt-panel) 65%, transparent); }
.pv-hud .tt-body { inset: 14px 4px 4px 27%; }
.pv-hud .tt-title { width: 40%; }
.pv-hud .tt-row { top: 30px; }
.pv-hud .tt-card { height: 19px; border-color: color-mix(in srgb, var(--tt-accent) 22%, transparent); }
.pv-hud .tt-line { display: none; }

/* 哥特：书页、金线索引 */
.pv-book { border-color: color-mix(in srgb, var(--tt-accent) 36%, transparent); }
.pv-book .tt-top { display: none; }
.pv-book .tt-side { inset: 0 auto 0 0; width: 24%; background: transparent; border-right: 1px solid color-mix(in srgb, var(--tt-accent) 34%, transparent); }
.pv-book .tt-body { inset: 0 0 0 24%; padding: 11px 10px 8px; }
.pv-book .tt-title { width: 56%; height: 2px; }
.pv-book .tt-line { left: 22px; width: 55%; }
.pv-book .tt-line:nth-of-type(1) { top: 34px; }
.pv-book .tt-line:nth-of-type(2) { top: 44px; }
.pv-book .tt-row { display: none; }
.pv-book .tt-badge { left: 10px; right: auto; width: 2px; height: 24px; }

/* 霓虹：双列玻璃、胶囊 */
.pv-tiles .tt-side { width: 27%; background: color-mix(in srgb, var(--tt-panel) 72%, transparent); }
.pv-tiles .tt-body { inset: 11px 0 0 27%; }
.pv-tiles .tt-row { top: 27px; display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }
.pv-tiles .tt-card { height: 18px; border-radius: 6px; background: color-mix(in srgb, var(--tt-accent) 18%, transparent); }
.pv-tiles .tt-line { display: none; }
.pv-tiles .tt-badge { width: 24%; border-radius: 999px; }

/* 赛博：切角面板、硬边 */
.pv-cut .tt-side { width: 25%; clip-path: polygon(0 0, 100% 0, 100% 100%, 0 100%); }
.pv-cut .tt-body { inset: 11px 0 0 25%; }
.pv-cut .tt-side::after { position: absolute; right: 0; bottom: 0; width: 12px; height: 12px; background: var(--tt-accent); clip-path: polygon(100% 0, 100% 100%, 0 100%); content: ''; opacity: 0.5; }
.pv-cut .tt-title { width: 34%; }
.pv-cut .tt-row { top: 26px; gap: 0; }
.pv-cut .tt-card { height: 22px; border-radius: 0; border-left: 2px solid var(--tt-accent); }
.pv-cut .tt-line { display: none; }
.pv-cut .tt-badge { right: 8px; width: 18%; border-radius: 0; }

/* 终端：命令行、虚线 */
.pv-console .tt-top { display: none; }
.pv-console .tt-side { display: none; }
.pv-console .tt-body { inset: 0; padding: 11px 9px; font-family: 'Cascadia Code', Consolas, monospace; }
.pv-console .tt-title { top: 11px; width: 32%; height: 2px; }
.pv-console .tt-title::before { position: absolute; left: -8px; top: -3px; color: var(--tt-accent); content: '>'; font-size: 8px; }
.pv-console .tt-sub { top: 19px; left: 10px; background: transparent; border-bottom: 1px dashed color-mix(in srgb, var(--tt-accent) 65%, transparent); }
.pv-console .tt-line { height: 1px; background: repeating-linear-gradient(90deg, var(--tt-text) 0 3px, transparent 3px 6px); opacity: 0.3; }
.pv-console .tt-line:nth-of-type(1) { top: 29px; }
.pv-console .tt-line:nth-of-type(2) { top: 38px; }
.pv-console .tt-row { display: none; }
.pv-console .tt-badge { left: 9px; right: auto; bottom: 6px; width: 38%; height: 1px; }

/* 雾青：雾面分层 */
.pv-glass .tt-top { background: color-mix(in srgb, var(--tt-panel) 52%, transparent); }
.pv-glass .tt-side { inset: 15px auto 7px 7px; width: 24%; border: 1px solid color-mix(in srgb, var(--tt-text) 13%, transparent); border-radius: 6px; background: color-mix(in srgb, var(--tt-panel) 60%, transparent); }
.pv-glass .tt-body { inset: 15px 7px 7px 33%; border: 1px solid color-mix(in srgb, var(--tt-text) 12%, transparent); border-radius: 6px; background: color-mix(in srgb, var(--tt-panel) 48%, transparent); }
.pv-glass .tt-row { top: 28px; flex-direction: column; gap: 3px; }
.pv-glass .tt-card { height: 11px; border-radius: 5px; background: color-mix(in srgb, var(--tt-panel) 70%, transparent); }
.pv-glass .tt-line { display: none; }

/* 午夜：轨道、单列星图 */
.pv-orbit .tt-side { width: 23%; }
.pv-orbit .tt-body { inset: 11px 0 0 23%; }
.pv-orbit .tt-title { left: 50%; top: 18px; width: 42%; transform: translateX(-50%); text-align: center; }
.pv-orbit .tt-sub { left: 50%; width: 26%; transform: translateX(-50%); }
.pv-orbit .tt-badge { left: 50%; top: 26px; right: auto; bottom: auto; width: 18px; height: 18px; border: 1px solid var(--tt-accent); border-radius: 50%; background: transparent; transform: translateX(-50%); }
.pv-orbit .tt-line { left: 50%; width: 54%; transform: translateX(-50%); }
.pv-orbit .tt-line:nth-of-type(1) { top: 49px; }
.pv-orbit .tt-line:nth-of-type(2) { top: 57px; }
.pv-orbit .tt-row { display: none; }

.theme-info {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  margin-top: 7px;
}

.theme-name {
  color: var(--el-text-color-primary);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.theme-note {
  overflow: hidden;
  color: var(--el-text-color-secondary);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.theme-current {
  position: absolute;
  top: 5px;
  right: 5px;
  padding: 2px 4px;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 48%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, var(--theme-accent) 16%, #000 56%);
  color: var(--theme-accent);
  font-size: 9px;
  line-height: 1;
}

.startup-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.startup-option {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
}

.startup-option:focus-visible {
  outline: 2px solid var(--el-color-primary-light-5);
  outline-offset: 1px;
}

.startup-option:hover {
  border-color: var(--el-color-primary-light-5);
}

.startup-option.active {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  box-shadow: 0 0 0 1px var(--el-color-primary-light-7);
}

.startup-options.disabled .startup-option {
  cursor: not-allowed;
  opacity: 0.45;
}

.option-preview {
  display: grid;
  place-items: center;
  width: 52px;
  height: 40px;
  flex: 0 0 52px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 700;
  color: #72c2aa;
}

.option-preview.signature { background: linear-gradient(135deg, #10191b 0 52%, #edf0eb 52% 100%); }
.option-preview.focus { background: #10191b; }
.option-mark {
  display: inline-flex;
  align-items: center;
  padding: 3px 5px;
  border: 1px solid currentColor;
  border-radius: 5px;
  letter-spacing: -0.08em;
}
.option-mark span { color: #72c2aa; }
.option-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.option-copy strong { font-size: 12px; font-weight: 600; }
.option-copy small { color: var(--el-text-color-secondary); font-size: 10px; line-height: 1.4; }

.option-play {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
  transition: background 0.14s, color 0.14s;
}

.option-play:hover {
  background: var(--md-hover);
  color: var(--el-color-primary);
}

.option-play:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.about {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding-top: 8px;
}

.about-logo {
  color: var(--el-color-primary);
  margin-bottom: 4px;
}

.about-name {
  font-size: 18px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.about-version,
.about-desc {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.about .row {
  width: 100%;
  margin-top: 10px;
}

.about-update-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex-wrap: wrap;
}

.about-update-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  width: 100%;
  margin-top: 8px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 24%, var(--md-border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--el-color-primary) 7%, var(--md-surface));
}

.about-update-banner > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.about-update-banner strong {
  font-size: 12px;
  color: var(--el-text-color-primary);
}

.about-update-banner span {
  font-size: 10.5px;
  color: var(--el-text-color-secondary);
}

.footer-hint {
  float: left;
  font-size: 11px;
  color: var(--el-text-color-placeholder);
  line-height: 32px;
}

@media (max-width: 720px) {
  .settings-nav { width: 108px; }
  .startup-options { grid-template-columns: 1fr; }
  .row { align-items: flex-start; flex-wrap: wrap; }
}

/* AI 面板形态选择 */
.cap-mode-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
.cap-mode-item { display: flex; flex-direction: column; gap: 5px; min-width: 0; padding: 9px; border: 1px solid var(--md-line); border-radius: var(--md-radius-sm); background: var(--md-surface); color: inherit; text-align: left; white-space: normal; cursor: pointer; font-family: inherit; }
.cap-mode-item:hover { border-color: var(--md-line-strong); }
.cap-mode-item.active { border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--el-color-primary) 22%, transparent); }
.cap-mode-item b { font-size: var(--md-font-meta); }
.cap-mode-item small { display: block; color: var(--el-text-color-secondary); font-size: var(--md-font-caption); line-height: 1.5; white-space: normal; overflow-wrap: anywhere; }
.cap-mode-shot { position: relative; display: block; height: 48px; border: 1px solid var(--md-line); border-radius: 6px; background: var(--md-soft-bg); overflow: hidden; }
.cap-mode-pane { position: absolute; inset: 0; background: repeating-linear-gradient(180deg, color-mix(in srgb, var(--el-text-color-primary) 6%, transparent) 0 6px, transparent 6px 14px); opacity: .7; }
.cap-mode-card { position: absolute; border: 1px solid color-mix(in srgb, var(--el-color-primary) 55%, var(--md-line)); border-radius: 4px; background: color-mix(in srgb, var(--md-surface) 88%, transparent); }
.cap-mode-shot[data-mode="drawer"] .cap-mode-card { top: 4px; right: calc(42% + 4px); bottom: 4px; width: 32%; }
.cap-mode-shot[data-mode="full"] .cap-mode-card { top: 4px; bottom: 4px; left: 4px; width: calc(58% - 8px); }
.cap-mode-shot[data-mode="float"] .cap-mode-card { top: 11px; left: 26%; width: 34%; height: 26px; }
.cap-mode-shot[data-mode="drawer"] .cap-mode-pane,
.cap-mode-shot[data-mode="full"] .cap-mode-pane,
.cap-mode-shot[data-mode="float"] .cap-mode-pane { right: 42%; border-right: 1px solid var(--md-line); }
.cap-mode-shot[data-mode="app-full"] { background: color-mix(in srgb, var(--el-text-color-primary) 10%, transparent); }
.cap-mode-shot[data-mode="app-full"] .cap-mode-pane,
.cap-mode-shot[data-mode="app-drawer"] .cap-mode-pane { opacity: .25; }
.cap-mode-shot[data-mode="app-full"] .cap-mode-card { inset: 3px; border-radius: 5px; }
.cap-mode-shot[data-mode="app-drawer"] { background: color-mix(in srgb, var(--el-text-color-primary) 10%, transparent); }
.cap-mode-shot[data-mode="app-drawer"] .cap-mode-card { top: 2px; right: 2px; bottom: 2px; width: 38%; border-radius: 0; }
.cap-mode-shot[data-mode="app-full"] .cap-mode-card::before,
.cap-mode-shot[data-mode="app-drawer"] .cap-mode-card::before { content: ""; position: absolute; inset: 0 0 auto; height: 8px; border-bottom: 1px solid var(--md-line); background: color-mix(in srgb, var(--el-text-color-primary) 8%, transparent); }

/* 通用设置与 AI 工作台共用同一套控件几何 */
.settings-panel :deep(.el-input__wrapper),
.settings-panel :deep(.el-select__wrapper) {
  min-height: var(--md-control-h);
  padding: 1px 10px;
  border-radius: var(--md-radius-sm) !important;
  background: var(--md-soft-bg);
  box-shadow: none;
}

.settings-panel :deep(.el-input__wrapper:hover),
.settings-panel :deep(.el-select__wrapper:hover) {
  box-shadow: inset 0 0 0 1px var(--md-line);
}

.settings-panel :deep(.el-input__wrapper.is-focus),
.settings-panel :deep(.el-select__wrapper.is-focused) {
  background: var(--md-surface);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--el-color-primary) 45%, transparent), var(--md-focus-ring);
}

.settings-panel :deep(.el-button) {
  height: var(--md-control-h);
  padding: 0 12px;
  border-radius: var(--md-radius-sm) !important;
  font-size: var(--md-font-meta);
}

.settings-panel :deep(.el-button--primary),
:global(.settings-dialog .el-dialog__footer .el-button--primary) {
  --el-button-bg-color: var(--md-action-bg);
  --el-button-border-color: var(--md-action-bg);
  --el-button-hover-bg-color: var(--md-action-hover);
  --el-button-hover-border-color: var(--md-action-hover);
  --el-button-text-color: var(--md-action-fg);
  --el-button-hover-text-color: var(--md-action-fg);
}

/* 通用一体式分段器：所有设置组共用同一轨道、同一高度、同一激活态，长文案不换行 */
.settings-panel :deep(.settings-segmented) {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: nowrap;
  box-sizing: border-box;
  width: min(340px, 100%);
  gap: 0;
  padding: 2px;
  border: 1px solid color-mix(in srgb, var(--md-border) 82%, transparent);
  border-radius: 9px;
  background: var(--md-soft-bg);
}

.settings-panel :deep(.settings-segmented .el-radio-button) {
  display: flex;
  flex: 1 1 0;
  min-width: 0;
}

.settings-panel :deep(.settings-segmented .el-radio-button__inner) {
  width: 100%;
  height: 26px;
  padding: 0 8px;
  border: 0 !important;
  border-radius: 6px !important;
  outline: none !important;
  background: transparent !important;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  line-height: 26px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: none !important;
}

.settings-panel :deep(.settings-segmented .el-radio-button__inner:hover) {
  background: color-mix(in srgb, var(--md-surface) 52%, transparent) !important;
  color: var(--el-text-color-primary);
}

.settings-panel :deep(.settings-segmented .el-radio-button.is-active .el-radio-button__inner) {
  background: var(--md-surface) !important;
  color: var(--el-text-color-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12), 0 0 0 1px color-mix(in srgb, var(--md-border) 70%, transparent) !important;
}

.settings-panel :deep(.settings-segmented .el-radio-button__original-radio:focus-visible + .el-radio-button__inner) {
  outline: 2px solid color-mix(in srgb, var(--el-color-primary) 42%, transparent) !important;
  outline-offset: -2px;
}

@media (max-width: 720px) { .cap-mode-grid { grid-template-columns: 1fr; } }
</style>
