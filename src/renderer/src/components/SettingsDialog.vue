<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  settings,
  updateSettings,
  historyList,
  loadHistory,
  resetAppSettings,
  settingsGroup,
  isDarkTheme,
  syncSkinLayers,
  activeSkinId,
  activeSkinVariant
} from '../store'
import {
  allSkins,
  skinModes,
  isBundledSkin,
  importSkinPackage,
  removeSkinPackage,
  exportSkinPackage,
  exportSkinTemplate
} from '../lib/skinRegistry'
import { DEFAULT_DARK_SKIN, DEFAULT_LIGHT_SKIN } from '../../../shared/skinManifest.mjs'
import type { AppSettings, InstalledSkin, SkinLayer, SkinVariant } from '../../../shared/types'
import AppIcon from './AppIcon.vue'
import UpdateDialog from './UpdateDialog.vue'
import type {
  AiCapPanelMode,
  AppIconVariant,
  AppUpdateCheckResult,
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

/** AI 对话里技能 / 工具 / 专家卡片面板的形态：前两种铺满窗口，后三种只在对话区 */
const AI_CAP_MODES: Array<{ id: AiCapPanelMode; label: string; desc: string }> = [
  { id: 'app-full', label: '整页（窗口）', desc: '像 AI 工作台一样铺满整个窗口，和对话区大小无关' },
  { id: 'app-drawer', label: '右侧抽屉（窗口）', desc: '从窗口右边缘滑出，整高、宽度固定，不挤对话' },
  { id: 'drawer', label: '对话内抽屉', desc: '只在对话区内从右侧滑出，对话区本身不动' },
  { id: 'full', label: '对话内整页', desc: '只在对话区内铺满，能一边看对话一边选' },
  { id: 'float', label: '居中浮层', desc: '悬在对话上方的小卡片，遮挡最少' }
]

/**
 * 统一皮肤画廊：随包 7 套（每套都有壁纸 + 独立纹样层）+ 用户导入包。
 * 不再分「主题」和「图案皮肤」两批；卡片预览一律按当前明暗模式取对应变体。
 */
const currentMode = computed<'light' | 'dark'>(() => (isDarkTheme.value ? 'dark' : 'light'))

/** 画廊说明里的随包数量：直接数，不写死，合并 / 新增皮肤时不会漂移 */
const bundledCount = computed(() => allSkins.value.filter((skin) => isBundledSkin(skin.id)).length)

function variantOf(skin: InstalledSkin): SkinVariant | null {
  return skin.variants[currentMode.value] ?? skin.variants.light ?? skin.variants.dark ?? null
}

/** 缩略图：优先用清单里的 previewAsset，否则取壁纸图层 */
function skinThumb(skin: InstalledSkin): string | null {
  if (skin.previewAsset && skin.assets[skin.previewAsset]) return skin.assets[skin.previewAsset]
  const layers = variantOf(skin)?.layers ?? []
  const layer = layers.find((item) => item.plane === 'wallpaper') ?? layers[0]
  return layer ? (skin.assets[layer.asset] ?? null) : null
}

/** 预览卡配色：取当前模式变体的色卡，写在卡片上（缩略图与选中描边共用） */
function thumbStyle(skin: InstalledSkin): Record<string, string> {
  const swatch = variantOf(skin)?.swatch
  if (!swatch) return {}
  return {
    '--tt-swatch': swatch.swatch,
    '--tt-panel': swatch.panel,
    '--tt-text': swatch.text,
    '--tt-accent': swatch.accent
  }
}

function skinNote(skin: InstalledSkin): string {
  const parts: string[] = [isBundledSkin(skin.id) ? '随包' : '自定义']
  const layers = variantOf(skin)?.layers.length ?? 0
  if (layers) parts.push(`${layers} 个图层`)
  const modes = skinModes(skin.id)
  if (modes.length === 2) parts.push('明暗双套')
  else parts.push(modes[0] === 'dark' ? '仅深色' : '仅浅色')
  if (skin.author) parts.push(skin.author)
  return parts.join(' · ')
}

function applySkin(skin: InstalledSkin): void {
  const modes = skinModes(skin.id)
  const next: Partial<AppSettings> = { darkPalette: skin.id }
  // 导入包只有一套配色：点选时顺带切到它支持的那个模式，否则会回落到默认皮肤
  if (modes.length === 1 && modes[0] !== currentMode.value) next.theme = modes[0]
  void updateSettings(next)
}

/** 选中的皮肤在当前模式下没有配色时，store 会回落到默认皮肤；这里给出说明 */
const fallbackNote = computed<string>(() => {
  const selected = settings.value.darkPalette
  if (!selected || selected === activeSkinId.value) return ''
  const modes = skinModes(selected)
  if (modes.length === 1) {
    return `已选皮肤只有${modes[0] === 'dark' ? '深色' : '浅色'}一套配色，当前模式下已回落到默认皮肤`
  }
  return '当前皮肤在当前模式下没有配色，已回落到默认皮肤'
})

/** 阅读区透底：滑块按百分比走，行程上限由当前皮肤的对比度契约给出 */
const readingMaxPercent = computed<number>(() =>
  Math.round((activeSkinVariant()?.limits.maxReadingTranslucency ?? 0) * 100)
)
const readingPercent = computed<number>(() =>
  Math.min(Math.round(settings.value.skinReadingTranslucency * 100), readingMaxPercent.value)
)

function setReadingPercent(percent: number): void {
  const next = Math.max(0, Math.min(readingMaxPercent.value, Math.round(percent)))
  void updateSettings({ skinReadingTranslucency: next / 100 })
}

const readingHint = computed<string>(() => {
  if (!settings.value.skinPatterns) return '皮肤图案已关闭，透底不生效'
  if (readingMaxPercent.value <= 0) return '当前皮肤没有底图，正文保持不透明'
  if (readingMaxPercent.value < 50) return `按对比度契约，这套皮肤最多能透出 ${readingMaxPercent.value}%`
  return '正文区半透，能看到底图；比例越高底图越明显'
})

const skinBusy = ref(false)

async function onImportSkin(): Promise<void> {
  if (skinBusy.value) return
  skinBusy.value = true
  try {
    const result = await importSkinPackage()
    if (!result) return
    if (result.ok && result.skin) {
      ElMessage.success(`已导入「${result.skin.name}」`)
      syncSkinLayers()
      return
    }
    ElMessage.error(result.errors.join('；') || '皮肤包校验未通过')
  } finally {
    skinBusy.value = false
  }
}

async function onRemoveSkin(skin: InstalledSkin): Promise<void> {
  try {
    await ElMessageBox.confirm(`删除皮肤「${skin.name}」？包内素材会一并删除。`, '删除皮肤', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }
  const ok = await removeSkinPackage(skin.id)
  if (!ok) {
    ElMessage.error('删除失败')
    return
  }
  // 正在用这套皮肤时退回到当前模式的默认皮肤
  if (settings.value.darkPalette === skin.id) {
    await updateSettings({
      darkPalette: currentMode.value === 'dark' ? DEFAULT_DARK_SKIN : DEFAULT_LIGHT_SKIN
    })
  } else {
    syncSkinLayers()
  }
  ElMessage.success('已删除')
}

async function onExportSkin(skin: InstalledSkin): Promise<void> {
  const path = await exportSkinPackage(skin.id)
  if (path) ElMessage.success(`已导出到 ${path}`)
}

async function onExportTemplate(): Promise<void> {
  const path = await exportSkinTemplate()
  if (path) ElMessage.success(`模板已导出到 ${path}`)
}

const SKIN_MOTION_OPTIONS: Array<{ value: 'off' | 'idle' | 'always'; label: string }> = [
  { value: 'off', label: '关' },
  { value: 'idle', label: '闲置与生成时' },
  { value: 'always', label: '始终' }
]

/** 明暗模式：只切模式，不改选中的皮肤；皮肤没有对应配色时由 store 回落到默认皮肤 */
function applyThemeMode(mode: 'light' | 'dark' | 'system'): void {
  void updateSettings({ theme: mode })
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

/* ---------- 前景取景：拖方框选素材的哪一块 ----------
   取景不走新的素材格式，只是把清单里那一层的 background-size / background-position
   覆盖掉，存进设置的 skinFraming。公式用的是 CSS 自己的百分比语义：
   offset = p × (容器 - 素材)，所以拖 1px 对应的 p 增量是 dx / (容器 × (zoom - 1))。 */

const framingStage = ref<HTMLElement | null>(null)
const stageBox = ref({ w: 0, h: 0 })
const artNatural = ref({ w: 0, h: 0 })

const framingTarget = computed<{ skin: InstalledSkin; layer: SkinLayer } | null>(() => {
  const skin = allSkins.value.find((item) => item.id === activeSkinId.value)
  if (!skin) return null
  const layers = variantOf(skin)?.layers ?? []
  // 取景要框的是画面里的"主体"：优先带 swim 动效的那层（帝王金就是龙），
  // 没有就退回最下层的 foreground —— 不能用数组最后一个，那往往是最上层的印章 / 金尘。
  const layer =
    layers.find((item) => item.plane === 'foreground' && item.animate === 'swim') ??
    layers.find((item) => item.plane === 'foreground')
  return layer ? { skin, layer } : null
})

/** 明暗两套共用同一份取景：写入时两条 key 一起写，切模式构图不会跳 */
const framingKeys = computed<string[]>(() => {
  const target = framingTarget.value
  if (!target) return []
  const modes: Array<'light' | 'dark'> = ['light', 'dark']
  return modes
    .filter((mode) => (target.skin.variants[mode]?.layers ?? []).some((item) => item.id === target.layer.id))
    .map((mode) => `${target.skin.id}:${mode}:${target.layer.id}`)
})

const framingValue = computed<{ size: string; position: string } | null>(() => {
  const target = framingTarget.value
  if (!target) return null
  const mine = settings.value.skinFraming?.[`${target.skin.id}:${currentMode.value}:${target.layer.id}`]
  const anyMode = framingKeys.value
    .map((key) => settings.value.skinFraming?.[key])
    .find((item) => !!item)
  const override = mine ?? anyMode
  return {
    size: override?.size || target.layer.size,
    position: override?.position || target.layer.position
  }
})

function parsePercent(size: string): number {
  const match = /^(\d+(?:\.\d+)?)%/.exec(size.trim())
  return match ? Number(match[1]) : 100
}

/** position 只认两值数字；四值语法（left 48% top -18%）按 50/50 起算 */
function parsePosition(position: string): { x: number; y: number } {
  const numbers = position.trim().match(/-?\d+(?:\.\d+)?/g)
  if (!numbers || numbers.length < 2) return { x: 50, y: 50 }
  return { x: Number(numbers[0]), y: Number(numbers[1]) }
}

/** 素材按 contain 铺进预览框后的实际位置，所有框选坐标都以它为基准 */
const artFit = computed<{ s: number; w: number; h: number; ox: number; oy: number; aw: number; ah: number } | null>(() => {
  const { w: pw, h: ph } = stageBox.value
  const { w: aw, h: ah } = artNatural.value
  if (!pw || !ph || !aw || !ah) return null
  const s = Math.min(pw / aw, ph / ah)
  return { s, w: aw * s, h: ah * s, ox: (pw - aw * s) / 2, oy: (ph - ah * s) / 2, aw, ah }
})

/** 由 size/position 反推"窗口选框"在预览框里的矩形（可以超出素材，代表露出画布外） */
const marquee = computed<{ x: number; y: number; w: number; h: number } | null>(() => {
  const fit = artFit.value
  const value = framingValue.value
  if (!fit || !value) return null
  const pw = stageBox.value.w || 1
  const ph = stageBox.value.h || 1
  // 取景器的基准是"素材铺满预览框"，因此只表达裁切放大：zoom 至少为 1
  const zoom = Math.min(6, Math.max(1, parsePercent(value.size) / 100))
  const p = parsePosition(value.position)
  const w = fit.w / zoom
  const h = (w * ph) / pw
  return {
    x: fit.ox + (p.x / 100) * (fit.w - w),
    y: fit.oy + (p.y / 100) * (fit.h - h),
    w,
    h
  }
})

/** 选框 → 清单里的 size / position（窗口投影，允许超出素材边界） */
function commitMarquee(next: { x: number; y: number; w: number }): void {
  const fit = artFit.value
  const pw = stageBox.value.w
  const ph = stageBox.value.h
  if (!fit || !pw || !ph) return
  const w = Math.min(fit.w, Math.max(fit.w / 6, next.w))
  const zoom = fit.w / w
  // 素材渲染后的总宽/总高（相对窗口）：宽满即 1 倍，框越小放大越多
  const renderW = zoom * pw
  const renderH = renderW * (fit.h / fit.w)
  const qx = (next.x - fit.ox) / fit.w
  const qy = (next.y - fit.oy) / fit.h
  const px = renderW - pw < 12 ? 50 : (qx * renderW) / (renderW - pw) * 100
  const py = renderH - ph < 12 ? 50 : (qy * renderH) / (renderH - ph) * 100
  const round = (value: number) => Math.round(Math.min(400, Math.max(-400, value)) * 10) / 10
  writeFraming({ size: `${round(zoom * 100)}% auto`, position: `${round(px)}% ${round(py)}%` })
}

function measureStage(): void {
  const el = framingStage.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (rect.width > 4 && rect.height > 4) {
    const next = { w: rect.width, h: rect.height }
    if (Math.abs(next.w - stageBox.value.w) > 0.5 || Math.abs(next.h - stageBox.value.h) > 0.5) {
      stageBox.value = next
    }
  }
}

onMounted(() => window.addEventListener('resize', measureStage))
onBeforeUnmount(() => window.removeEventListener('resize', measureStage))
watch(visible, (open) => {
  if (open) void nextTick(measureStage)
})
watch(framingTarget, async (target) => {
  const url = target ? target.skin.assets[target.layer.asset] : ''
  if (!url) {
    artNatural.value = { w: 0, h: 0 }
    return
  }
  const image = new Image()
  image.src = url
  try {
    await image.decode()
  } catch {
    /* 素材读不出来就退回 1:1，框选仍可用 */
  }
  artNatural.value = { w: image.naturalWidth || 1, h: image.naturalHeight || 1 }
  void nextTick(measureStage)
}, { immediate: true })

/** 预览里永远显示整张素材（contain），选框才是"窗口" */
const framingArtStyle = computed<Record<string, string>>((): Record<string, string> => {
  const target = framingTarget.value
  if (!target) return {}
  const url = target.skin.assets[target.layer.asset]
  if (!url) return {}
  return {
    backgroundImage: `url("${url}")`,
    opacity: String(Math.min(1, target.layer.opacity * 2.2))
  }
})

/** 整图入画时没有可拖动余量，直接给一句引导，避免用户以为拖拽失灵 */
const framingHint = computed<string>(() => {
  const fit = artFit.value
  const mark = marquee.value
  if (!fit || !mark) return '框外压暗部分不会出现在窗口里；滚轮缩放框'
  if (mark.w >= fit.w - 1) return '当前是整图入画：在素材上向内拖出一个更小的框，就能裁切放大'
  return '框外压暗部分不会出现在窗口里；拖框内可平移，滚轮缩放框'
})

const framingZoomLabel = computed<string>(() => {
  const fit = artFit.value
  const mark = marquee.value
  if (!fit || !mark) return ''
  return `${Math.round((fit.w / mark.w) * 100)}%`
})

function writeFraming(next: { size: string; position: string } | null): void {
  const keys = framingKeys.value
  if (!keys.length) return
  const map = { ...(settings.value.skinFraming ?? {}) }
  for (const key of keys) {
    if (next) map[key] = next
    else delete map[key]
  }
  void updateSettings({ skinFraming: map })
}

let frameDrag:
  | { mode: 'create' | 'move'; originX: number; originY: number; startX: number; startY: number; base: { x: number; y: number; w: number } }
  | null = null

function stagePoint(event: PointerEvent): { x: number; y: number } {
  const rect = (framingStage.value as HTMLElement).getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

function onFrameDown(event: PointerEvent): void {
  const stage = framingStage.value
  const current = marquee.value
  if (!stage || !current) return
  const point = stagePoint(event)
  const inside =
    point.x >= current.x && point.x <= current.x + current.w && point.y >= current.y && point.y <= current.y + current.h
  frameDrag = {
    mode: inside ? 'move' : 'create',
    originX: point.x,
    originY: point.y,
    startX: point.x,
    startY: point.y,
    base: { x: current.x, y: current.y, w: current.w }
  }
  stage.setPointerCapture(event.pointerId)
  stage.classList.add('is-dragging')
}

function onFrameMove(event: PointerEvent): void {
  if (!frameDrag) return
  const fit = artFit.value
  if (!fit) return
  const point = stagePoint(event)
  const ratio = stageBox.value.h / stageBox.value.w
  if (frameDrag.mode === 'move') {
    commitMarquee({
      x: frameDrag.base.x + (point.x - frameDrag.startX),
      y: frameDrag.base.y + (point.y - frameDrag.startY),
      w: frameDrag.base.w
    })
    return
  }
  // 框选：从按下的角向拖动方向张开，比例锁死为窗口比例
  const dx = Math.abs(point.x - frameDrag.originX)
  const dy = Math.abs(point.y - frameDrag.originY)
  const w = Math.max(24, Math.max(dx, dy / ratio))
  const h = w * ratio
  commitMarquee({
    x: point.x < frameDrag.originX ? frameDrag.originX - w : frameDrag.originX,
    y: point.y < frameDrag.originY ? frameDrag.originY - h : frameDrag.originY,
    w
  })
}

function onFrameUp(event: PointerEvent): void {
  if (!frameDrag) return
  frameDrag = null
  framingStage.value?.classList.remove('is-dragging')
  framingStage.value?.releasePointerCapture?.(event.pointerId)
}

function onFrameWheel(event: WheelEvent): void {
  const current = marquee.value
  const fit = artFit.value
  if (!current || !fit) return
  const factor = event.deltaY < 0 ? 0.92 : 1.08
  const w = Math.min(fit.w, Math.max(fit.w / 6, current.w * factor))
  const h = (w * stageBox.value.h) / stageBox.value.w
  commitMarquee({
    x: current.x + (current.w - w) / 2,
    y: current.y + (current.h - h) / 2,
    w
  })
}

function onFramingPreset(mode: 'fill' | 'fit' | 'center' | 'reset'): void {
  const fit = artFit.value
  const current = marquee.value
  if (mode === 'reset' || !fit || !current) {
    writeFraming(null)
    return
  }
  const ratio = stageBox.value.h / stageBox.value.w
  if (mode === 'fit') {
    commitMarquee({ x: fit.ox, y: fit.oy, w: fit.w })
    return
  }
  if (mode === 'center') {
    commitMarquee({ x: fit.ox + (fit.w - current.w) / 2, y: fit.oy + (fit.h - current.h) / 2, w: current.w })
    return
  }
  // 铺满：选框缩到"只要盖住整张素材"的最小窗口比例矩形
  const w = Math.max(fit.w, fit.h / ratio)
  const h = w * ratio
  commitMarquee({ x: fit.ox + (fit.w - w) / 2, y: fit.oy + (fit.h - h) / 2, w })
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
                <strong>皮肤</strong>
                <span>随包 {{ bundledCount }} 套与导入的皮肤包都在这里；先选明暗模式，再挑一套配色或图案</span>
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
            <p v-if="fallbackNote" class="skin-empty">{{ fallbackNote }}</p>
            <div class="skin-gallery">
              <div
                v-for="skin in allSkins"
                :key="skin.id"
                class="skin-card"
                :class="{ active: activeSkinId === skin.id }"
                :style="thumbStyle(skin)"
              >
                <button
                  type="button"
                  class="skin-card-main"
                  :aria-pressed="activeSkinId === skin.id"
                  :title="skin.description || skin.name"
                  @click="applySkin(skin)"
                >
                  <span class="skin-thumb">
                    <img v-if="skinThumb(skin)" :src="skinThumb(skin)!" alt="" draggable="false" />
                    <span class="tt-fx" :data-fx="variantOf(skin)?.fx ?? 'none'"></span>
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
                  </span>
                  <span class="theme-info">
                    <span class="theme-name">{{ skin.name }}</span>
                    <span class="theme-note">{{ skinNote(skin) }}</span>
                  </span>
                  <span v-if="activeSkinId === skin.id" class="theme-current">当前</span>
                </button>
                <div v-if="!isBundledSkin(skin.id)" class="skin-card-tools">
                  <button type="button" class="skin-icon-btn" title="导出为 zip" @click="onExportSkin(skin)">
                    <AppIcon name="download" :size="13" />
                  </button>
                  <button type="button" class="skin-icon-btn" title="删除" @click="onRemoveSkin(skin)">
                    <AppIcon name="trash" :size="13" />
                  </button>
                </div>
              </div>
            </div>
            <div class="skin-actions skin-actions-row">
              <button type="button" class="skin-btn" :disabled="skinBusy" @click="onImportSkin">
                <AppIcon name="folder-open" :size="13" /><span>导入皮肤包</span>
              </button>
              <button type="button" class="skin-btn" @click="onExportTemplate">
                <AppIcon name="download" :size="13" /><span>下载模板</span>
              </button>
            </div>
            <div class="skin-toggles">
              <div class="row">
                <div class="row-label">
                  <span>皮肤图案</span>
                  <span class="row-hint">关掉后所有图层不挂载，皮肤退回纯色</span>
                </div>
                <el-switch
                  :model-value="settings.skinPatterns"
                  @update:model-value="(v: any) => patch('skinPatterns', !!v)"
                />
              </div>
              <div class="row">
                <div class="row-label">
                  <span>阅读区透出底图</span>
                  <span class="row-hint">{{ readingHint }}</span>
                </div>
                <div class="skin-slider">
                  <input
                    type="range"
                    min="0"
                    :max="Math.max(readingMaxPercent, 1)"
                    step="1"
                    :value="readingPercent"
                    :disabled="!settings.skinPatterns || readingMaxPercent <= 0"
                    aria-label="阅读区透出底图比例"
                    @input="(e: Event) => setReadingPercent(Number((e.target as HTMLInputElement).value))"
                  />
                  <span class="skin-slider-value">{{ readingPercent }}%</span>
                </div>
              </div>
              <div class="row">
                <div class="row-label">
                  <span>前景装饰层</span>
                  <span class="row-hint">压在文字之上的装饰（祥云、飞鸟等），会随鼠标轻微视差移动</span>
                </div>
                <el-switch
                  :model-value="settings.skinForeground"
                  :disabled="!settings.skinPatterns"
                  @update:model-value="(v: any) => patch('skinForeground', !!v)"
                />
              </div>
              <div v-if="framingTarget" class="row">
                <div class="row-label">
                  <span>前景取景</span>
                  <span class="row-hint">在缩略图上拖出方框，框里就是窗口看到的那一块；可以框到素材外面</span>
                </div>
                <div class="skin-slider">
                  <span class="skin-slider-value">{{ framingZoomLabel }}</span>
                </div>
              </div>
              <div v-if="framingTarget" class="skin-framing">
                <div
                  ref="framingStage"
                  class="fr-stage"
                  @pointerdown="onFrameDown"
                  @pointermove="onFrameMove"
                  @pointerup="onFrameUp"
                  @pointercancel="onFrameUp"
                  @wheel.prevent="onFrameWheel"
                >
                  <span class="fr-art" :style="framingArtStyle"></span>
                  <span
                    v-if="marquee"
                    class="fr-marquee"
                    :style="{
                      left: `${marquee.x}px`,
                      top: `${marquee.y}px`,
                      width: `${marquee.w}px`,
                      height: `${marquee.h}px`
                    }"
                  ></span>
                </div>
                <div class="fr-tools">
                  <div class="fr-btns">
                    <button type="button" @click="onFramingPreset('fit')">全选素材</button>
                    <button type="button" @click="onFramingPreset('fill')">铺满窗口</button>
                    <button type="button" @click="onFramingPreset('center')">居中</button>
                    <button type="button" @click="onFramingPreset('reset')">复位</button>
                  </div>
                  <span class="fr-note">{{ framingHint }}</span>
                </div>
              </div>
              <div class="row">
                <div class="row-label">
                  <span>图案动效</span>
                  <span class="row-hint">闲置与生成时：只在无操作或 AI 生成中才动</span>
                </div>
                <div class="appearance-segment" role="radiogroup" aria-label="图案动效">
                  <button
                    v-for="opt in SKIN_MOTION_OPTIONS"
                    :key="opt.value"
                    type="button"
                    :class="{ active: settings.skinMotion === opt.value }"
                    :aria-checked="settings.skinMotion === opt.value"
                    role="radio"
                    @click="patch('skinMotion', opt.value)"
                  >
                    <span>{{ opt.label }}</span>
                  </button>
                </div>
              </div>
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
  /* 略微透一点：让壁纸与材质纹样能从侧栏透出来，卡片之间才看得出差别 */
  background: color-mix(in srgb, var(--tt-panel) 84%, transparent);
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

/* 极简：一条竖发丝线 + 无卡片，和编辑排版的双线规则区分开 */
.pv-line .tt-side { width: 14%; background: transparent; border-right: 1px solid color-mix(in srgb, var(--tt-text) 24%, transparent); }
.pv-line .tt-body { left: 14%; }
.pv-line .tt-row { display: none; }
.pv-line .tt-title { width: 54%; height: 3px; }
.pv-line .tt-line:nth-of-type(1) { top: 30px; width: 44%; }
.pv-line .tt-line:nth-of-type(2) { top: 40px; width: 58%; }
.pv-line .tt-badge { left: auto; right: 8px; bottom: 8px; width: 12%; height: 14px; border: 1px solid var(--tt-accent); background: transparent; }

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

/* ---------- 图案皮肤 ---------- */
.skin-actions {
  display: flex;
  gap: 6px;
}

.skin-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--md-line);
  border-radius: 6px;
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  font: inherit;
  font-size: var(--md-font-caption);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}

.skin-btn:hover:not(:disabled) {
  border-color: var(--el-color-primary);
  background: var(--el-fill-color-light);
}

.skin-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.skin-toggles {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 6px;
}

.skin-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 8px;
  margin-top: 10px;
}

.skin-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-surface);
  transition: border-color 0.15s, background 0.15s, transform 0.15s;
}

.skin-card:hover {
  border-color: var(--md-line);
  transform: translateY(-1px);
}

.skin-card.active {
  border-color: var(--tt-accent, var(--el-color-primary));
  background: var(--el-fill-color-light);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--tt-accent, var(--el-color-primary)) 32%, transparent);
}

.skin-card-main {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 7px 7px 4px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.skin-thumb {
  position: relative;
  display: block;
  height: 64px;
  overflow: hidden;
  background: var(--tt-swatch, var(--md-surface));
  border: 1px solid rgba(127, 127, 127, 0.22);
  border-radius: 6px;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.2);
}

.skin-thumb > img {
  position: absolute;
  inset: 0;
  z-index: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.skin-thumb .tt-top,
.skin-thumb .tt-side,
.skin-thumb .tt-body {
  z-index: 1;
}

/* 材质示意：把该皮肤 fx 的代表纹样画进卡片，17 张卡才看得出差别 */
.skin-thumb .tt-fx {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
}

.skin-thumb .tt-fx[data-fx='soft'] {
  background:
    radial-gradient(ellipse at 16% 10%, color-mix(in srgb, var(--tt-accent) 28%, transparent), transparent 60%),
    radial-gradient(ellipse at 88% 92%, color-mix(in srgb, var(--tt-accent) 20%, transparent), transparent 55%);
}

.skin-thumb .tt-fx[data-fx='rule'] {
  background:
    linear-gradient(90deg, color-mix(in srgb, var(--tt-accent) 75%, transparent) 0 2px, transparent 2px),
    repeating-linear-gradient(180deg, color-mix(in srgb, var(--tt-text) 13%, transparent) 0 1px, transparent 1px 8px);
}

.skin-thumb .tt-fx[data-fx='news'] {
  background:
    linear-gradient(180deg, transparent calc(100% - 2px), color-mix(in srgb, var(--tt-text) 42%, transparent) calc(100% - 2px)),
    repeating-linear-gradient(180deg, color-mix(in srgb, var(--tt-text) 13%, transparent) 0 1px, transparent 1px 7px);
}

.skin-thumb .tt-fx[data-fx='grid'] {
  background:
    linear-gradient(color-mix(in srgb, var(--tt-accent) 24%, transparent) 1px, transparent 1px),
    linear-gradient(90deg, color-mix(in srgb, var(--tt-accent) 24%, transparent) 1px, transparent 1px);
  background-size: 8px 8px;
}

.skin-thumb .tt-fx[data-fx='clouds'] {
  background:
    radial-gradient(ellipse 50% 34% at 24% 26%, color-mix(in srgb, var(--tt-text) 17%, transparent), transparent 70%),
    radial-gradient(ellipse 56% 36% at 74% 66%, color-mix(in srgb, var(--tt-accent) 20%, transparent), transparent 72%);
}

.skin-thumb .tt-fx[data-fx='hud'] {
  background:
    linear-gradient(color-mix(in srgb, var(--tt-accent) 24%, transparent) 1px, transparent 1px),
    linear-gradient(90deg, color-mix(in srgb, var(--tt-accent) 24%, transparent) 1px, transparent 1px),
    repeating-linear-gradient(0deg, color-mix(in srgb, var(--tt-accent) 13%, transparent) 0 1px, transparent 1px 3px);
  background-size: 14px 14px, 14px 14px, 100% 3px;
}

.skin-thumb .tt-fx[data-fx='book'] {
  background:
    linear-gradient(180deg, transparent calc(100% - 3px), color-mix(in srgb, var(--tt-accent) 55%, transparent) calc(100% - 3px)),
    linear-gradient(180deg, transparent calc(100% - 1px), color-mix(in srgb, var(--tt-accent) 85%, transparent) calc(100% - 1px));
}

.skin-thumb .tt-fx[data-fx='glow'] {
  background:
    radial-gradient(ellipse at 14% 22%, color-mix(in srgb, var(--tt-accent) 36%, transparent), transparent 58%),
    radial-gradient(ellipse at 86% 80%, color-mix(in srgb, var(--tt-accent) 28%, transparent), transparent 58%);
}

.skin-thumb .tt-fx[data-fx='cut'] {
  background:
    linear-gradient(135deg, color-mix(in srgb, var(--tt-accent) 28%, transparent) 0 18%, transparent 18%),
    linear-gradient(315deg, color-mix(in srgb, var(--tt-accent) 22%, transparent) 0 14%, transparent 14%);
}

.skin-thumb .tt-fx[data-fx='scan'] {
  background: repeating-linear-gradient(0deg, color-mix(in srgb, var(--tt-accent) 22%, transparent) 0 1px, transparent 1px 3px);
}

.skin-thumb .tt-fx[data-fx='orbit'] {
  background:
    radial-gradient(circle at 62% 58%, transparent 0 24%, color-mix(in srgb, var(--tt-accent) 34%, transparent) 24% 25%, transparent 25%),
    radial-gradient(circle at 62% 58%, transparent 0 38%, color-mix(in srgb, var(--tt-accent) 22%, transparent) 38% 39%, transparent 39%);
}

.skin-thumb .tt-fx[data-fx='paper'] {
  background: repeating-linear-gradient(180deg, color-mix(in srgb, var(--tt-text) 13%, transparent) 0 1px, transparent 1px 5px);
}

.skin-card-tools {
  display: flex;
  justify-content: flex-end;
  gap: 2px;
  padding: 0 5px 5px;
}

.skin-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.skin-icon-btn:hover {
  background: var(--el-fill-color);
  color: var(--el-text-color-primary);
}

.skin-empty {
  margin: 10px 0 0;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

/* ---------- 皮肤画廊内的操作行与透底滑块 ---------- */
.skin-actions-row {
  margin-top: 10px;
}

.skin-slider {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 180px;
}

.skin-slider input[type='range'] {
  flex: 1;
  height: 4px;
  accent-color: var(--el-color-primary);
  cursor: pointer;
}

.skin-slider input[type='range']:disabled {
  opacity: 0.45;
  cursor: default;
}

.skin-slider-value {
  width: 38px;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  text-align: right;
}

/* 前景取景：小画幅预览窗口本身，用来选素材的哪一块 */
.skin-framing {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: flex-end;
  padding: 10px 12px 12px;
  margin-top: 2px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  background: var(--el-fill-color-blank);
}

.fr-stage {
  position: relative;
  flex: 1 1 260px;
  max-width: 340px;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  border-radius: 8px;
  background: var(--el-fill-color);
  cursor: grab;
  touch-action: none;
  user-select: none;
}

.fr-stage.is-dragging {
  cursor: grabbing;
}

.fr-stage.is-static {
  cursor: default;
}

.fr-art {
  position: absolute;
  inset: 0;
  display: block;
  background-repeat: no-repeat;
  background-position: center;
  background-size: contain;
}

/* 选框：框内是窗口内容，框外用超大 box-shadow 压暗，一眼能看出取到哪一块 */
.fr-marquee {
  position: absolute;
  border: 1.5px solid var(--el-color-primary);
  border-radius: 2px;
  box-shadow: 0 0 0 900px rgba(8, 6, 3, 0.52);
  pointer-events: none;
}

.fr-marquee::after {
  content: '';
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(to right, color-mix(in srgb, var(--el-color-primary) 40%, transparent) 1px, transparent 1px),
    linear-gradient(to bottom, color-mix(in srgb, var(--el-color-primary) 40%, transparent) 1px, transparent 1px);
  background-size: 33.333% 33.333%;
  opacity: 0.7;
}

.fr-tools {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
}

.fr-btns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.fr-btns button {
  padding: 4px 10px;
  border: 1px solid var(--el-border-color);
  border-radius: 7px;
  background: var(--el-fill-color-blank);
  color: var(--el-text-color-regular);
  font-size: var(--md-font-caption);
  cursor: pointer;
}

.fr-btns button:hover {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
}

.fr-note {
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-caption);
}
</style>
