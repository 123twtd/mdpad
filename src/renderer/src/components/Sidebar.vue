<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  activeTab,
  sidebarWidth,
  sidebarHistoryOpen,
  sidebarCategoryOpen,
  sidebarAiOpen,
  sidebarModuleOrder,
  sidebarModuleWeights,
  categoryData,
  historyList,
  updateSettings,
  setSidebarWidth
} from '../store'
import HistoryList from './HistoryList.vue'
import CategoryTree from './CategoryTree.vue'
import AiSidebar from './AiSidebar.vue'
import AppIcon from './AppIcon.vue'
import type { SidebarModuleKey } from '../../../shared/types'

/**
 * 侧栏保持 1.0.10 的骨架：分类是主工作区，历史记录是底部抽屉。
 * 分类模块内部只有一个滚动面：分类树与未分类是同一列表里的两个 section，
 * 不拆成两个固定高度卡片；模块折叠、历史折叠和上下顺序是最小交互。
 */
const emit = defineEmits<{
  'add-to-category': [filePath: string, fileName?: string]
  'rename-file': [filePath: string]
  'create-project': [payload: { name: string; categoryId: string; files: string[] }]
}>()

const categoryCount = computed(() => categoryData.value.roots.length)
const historyCount = computed(() => historyList.value.length)
const allCollapsed = computed(
  () => !sidebarCategoryOpen.value && !sidebarHistoryOpen.value && !sidebarAiOpen.value
)

const orderedModules = computed<SidebarModuleKey[]>(() => {
  const parsed = String(sidebarModuleOrder.value || '').split('-') as SidebarModuleKey[]
  if (
    parsed.length === 3 &&
    parsed.every((key) => key === 'ai' || key === 'category' || key === 'history') &&
    new Set(parsed).size === 3
  ) {
    return parsed
  }
  return ['ai', 'category', 'history']
})

function isModuleOpen(key: SidebarModuleKey): boolean {
  if (key === 'ai') return sidebarAiOpen.value
  if (key === 'category') return sidebarCategoryOpen.value
  return sidebarHistoryOpen.value
}

/**
 * 展开模块按权重分完整可用高度；折叠模块只保留 34px 标题。
 * 这保证无论 AI 在中间还是末尾，只要还有展开模块，最后一段一定吸底，不留大块空白。
 */
function moduleStyle(key: SidebarModuleKey): Record<string, string> {
  if (!isModuleOpen(key)) return { flex: '0 0 34px', minHeight: '0' }
  const weight = Math.max(20, Number(sidebarModuleWeights.value[key]) || 1)
  return { flex: `${weight} 1 0%`, minHeight: '96px' }
}

/**
 * 折叠模块不参与比例分配，因此分隔条挂在“当前展开模块”的末尾。
 * 它调整的是当前模块与下一个仍然展开的模块；中间折叠的模块保持 34px 标题，不被挤动。
 */
function resizeTarget(index: number): SidebarModuleKey | null {
  if (!isModuleOpen(orderedModules.value[index])) return null
  for (let i = index + 1; i < orderedModules.value.length; i += 1) {
    if (isModuleOpen(orderedModules.value[i])) return orderedModules.value[i]
  }
  return null
}

async function toggleCategory(): Promise<void> {
  sidebarCategoryOpen.value = !sidebarCategoryOpen.value
  await updateSettings({ sidebarCategoryOpen: sidebarCategoryOpen.value })
}

async function toggleHistory(): Promise<void> {
  sidebarHistoryOpen.value = !sidebarHistoryOpen.value
  await updateSettings({ sidebarHistoryOpen: sidebarHistoryOpen.value })
}

/* ---------- 拖拽调整侧栏宽度 ---------- */
const sidebarEl = ref<HTMLElement | null>(null)
const sidebarMainEl = ref<HTMLElement | null>(null)
const widthGuideX = ref<number | null>(null)
const guardMode = ref<'col' | 'row' | null>(null)
const heavyLayout = computed(() => (activeTab.value?.content.length ?? 0) > 16000)

let dragging = false
let widthGhost = false
let widthDragRect: DOMRect | null = null
let latestPointerX = 0
let widthFrame = 0

function widthLimits(): [number, number] {
  // 不再读 parent.clientWidth：挂载时工作区已有 9 个标签和对话 DOM，读布局宽度会
  // 强制整页重排（实测 700ms 级）。window.innerWidth 不触发布局，上限本来就被 420 夹住。
  const available = window.innerWidth
  const min = 240
  // 始终给编辑区留出可编辑宽度；窗口很窄时优先压缩侧栏，而不是让编辑器被挤没。
  const max = Math.min(420, Math.max(min, available - 320))
  return [min, max]
}

function clampWidthForViewport(width: number): number {
  const [min, max] = widthLimits()
  return Math.min(max, Math.max(min, Math.round(width)))
}

function guideFromPointer(clientX: number): number {
  const rect = widthDragRect
  if (!rect) return 0
  const [min, max] = widthLimits()
  return Math.min(max, Math.max(min, clientX - rect.left))
}

function applyLiveWidth(): void {
  if (!widthDragRect) return
  sidebarWidth.value = clampWidthForViewport(latestPointerX - widthDragRect.left)
}

function startResize(e: MouseEvent): void {
  if (e.button !== 0) return
  widthDragRect = sidebarEl.value?.getBoundingClientRect() ?? null
  if (!widthDragRect) return
  dragging = true
  widthGhost = heavyLayout.value
  guardMode.value = 'col'
  latestPointerX = e.clientX
  if (widthGhost) widthGuideX.value = guideFromPointer(e.clientX)
  e.preventDefault()
}

function onMouseMove(e: MouseEvent): void {
  if (!dragging) return
  latestPointerX = e.clientX
  if (widthGhost) {
    widthGuideX.value = guideFromPointer(e.clientX)
    return
  }
  if (widthFrame) return
  widthFrame = requestAnimationFrame(() => {
    widthFrame = 0
    applyLiveWidth()
  })
}

function stopResize(): void {
  if (!dragging) return
  if (widthFrame) {
    cancelAnimationFrame(widthFrame)
    widthFrame = 0
    applyLiveWidth()
  }
  if (widthGhost && widthGuideX.value !== null) {
    sidebarWidth.value = clampWidthForViewport(widthGuideX.value)
  }
  dragging = false
  widthGhost = false
  widthGuideX.value = null
  widthDragRect = null
  guardMode.value = null
  void setSidebarWidth(sidebarWidth.value)
}

/* ---------- 任意相邻展开模块之间拖拽比例 ---------- */
type ModulePair = [SidebarModuleKey, SidebarModuleKey]
let moduleDragging = false
let modulePair: ModulePair | null = null
let moduleStartY = 0
let moduleLatestY = 0
let moduleStartHeights: Partial<Record<SidebarModuleKey, number>> = {}
let moduleFrame = 0

function moduleElement(key: SidebarModuleKey): HTMLElement | null {
  return (sidebarMainEl.value?.querySelector(`[data-sidebar-module="${key}"]`) as HTMLElement | null) ?? null
}

function captureOpenHeights(): Partial<Record<SidebarModuleKey, number>> {
  const heights: Partial<Record<SidebarModuleKey, number>> = {}
  for (const key of orderedModules.value) {
    if (!isModuleOpen(key)) continue
    const height = moduleElement(key)?.getBoundingClientRect().height ?? 0
    if (height > 0) heights[key] = height
  }
  return heights
}

function applyModuleResize(): void {
  if (!modulePair) return
  const [first, second] = modulePair
  const firstHeight = moduleStartHeights[first] ?? 0
  const secondHeight = moduleStartHeights[second] ?? 0
  const pairTotal = firstHeight + secondHeight
  if (pairTotal <= 0) return
  const min = 96
  const delta = moduleLatestY - moduleStartY
  const nextFirst = Math.min(pairTotal - min, Math.max(min, Math.round(firstHeight + delta)))
  const firstWeight = Math.max(20, Number(sidebarModuleWeights.value[first]) || firstHeight)
  const secondWeight = Math.max(20, Number(sidebarModuleWeights.value[second]) || secondHeight)
  const pairWeight = firstWeight + secondWeight
  const firstRatio = nextFirst / pairTotal
  const next = { ...sidebarModuleWeights.value }
  next[first] = Math.round(pairWeight * firstRatio * 100) / 100
  next[second] = Math.round((pairWeight - next[first]) * 100) / 100
  sidebarModuleWeights.value = next
}

function startModuleResize(e: MouseEvent, first: SidebarModuleKey, second: SidebarModuleKey): void {
  if (e.button !== 0 || !isModuleOpen(first) || !isModuleOpen(second)) return
  const firstHeight = moduleElement(first)?.getBoundingClientRect().height ?? 0
  const secondHeight = moduleElement(second)?.getBoundingClientRect().height ?? 0
  if (firstHeight <= 0 || secondHeight <= 0) return
  moduleDragging = true
  modulePair = [first, second]
  moduleStartY = e.clientY
  moduleLatestY = e.clientY
  moduleStartHeights = captureOpenHeights()
  moduleStartHeights[first] = firstHeight
  moduleStartHeights[second] = secondHeight
  guardMode.value = 'row'
  e.preventDefault()
}

function startModuleResizeAt(e: MouseEvent, index: number): void {
  const first = orderedModules.value[index]
  const second = resizeTarget(index)
  if (!first || !second) return
  startModuleResize(e, first, second)
}

function onModuleMouseMove(e: MouseEvent): void {
  if (!moduleDragging) return
  moduleLatestY = e.clientY
  if (moduleFrame) return
  moduleFrame = requestAnimationFrame(() => {
    moduleFrame = 0
    applyModuleResize()
  })
}

function stopModuleResize(): void {
  if (!moduleDragging) return
  if (moduleFrame) {
    cancelAnimationFrame(moduleFrame)
    moduleFrame = 0
    applyModuleResize()
  }
  moduleDragging = false
  modulePair = null
  guardMode.value = null
  void updateSettings({ sidebarModuleWeights: { ...sidebarModuleWeights.value } })
}

function clampLocalWidths(): void {
  if (!dragging) sidebarWidth.value = clampWidthForViewport(sidebarWidth.value)
}

onMounted(() => {
  window.addEventListener('resize', clampLocalWidths)
  clampLocalWidths()
})

window.addEventListener('mousemove', onMouseMove)
window.addEventListener('mouseup', stopResize)
window.addEventListener('mousemove', onModuleMouseMove)
window.addEventListener('mouseup', stopModuleResize)

onUnmounted(() => {
  window.removeEventListener('resize', clampLocalWidths)
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', stopResize)
  window.removeEventListener('mousemove', onModuleMouseMove)
  window.removeEventListener('mouseup', stopModuleResize)
  if (widthFrame) cancelAnimationFrame(widthFrame)
  if (moduleFrame) cancelAnimationFrame(moduleFrame)
})
</script>

<template>
  <aside ref="sidebarEl" class="sidebar" :style="{ width: sidebarWidth + 'px' }">
    <div ref="sidebarMainEl" class="sidebar-main">
      <template v-for="(module, index) in orderedModules" :key="module">
        <div
          class="sidebar-module"
          :class="{ 'is-collapsed': !isModuleOpen(module) }"
          :style="moduleStyle(module)"
          :data-sidebar-module="module"
        >
          <AiSidebar v-if="module === 'ai'" />

          <template v-else-if="module === 'category'">
            <!-- 收起态：只保留一行紧凑标题，点击展开 -->
            <div v-show="!sidebarCategoryOpen" class="compact-head category-compact">
              <button
                class="compact-toggle"
                type="button"
                title="展开分类面板"
                aria-label="展开分类面板"
                @click="toggleCategory"
              >
                <span class="compact-icon">
                  <AppIcon name="folder" :size="14" />
                </span>
                <span class="compact-title">分类</span>
                <span class="compact-count">{{ categoryCount }}</span>
                <span class="compact-spacer"></span>
                <span class="compact-action">展开分类</span>
                <AppIcon name="chevron-down" :size="13" :stroke-width="2" class="compact-chevron" />
              </button>
            </div>

            <!-- 展开态：1.0.10 的分类主区，工具栏右端多一个收起箭头 -->
            <div v-show="sidebarCategoryOpen" class="category-main">
              <CategoryTree
                @toggle-collapse="toggleCategory"
                @add-to-category="(path: string, name?: string) => emit('add-to-category', path, name)"
                @rename-file="(path: string) => emit('rename-file', path)"
                @create-project="(payload) => emit('create-project', payload)"
              />
            </div>
          </template>

          <section v-else class="history-panel">
            <div class="compact-head history-head" @click="toggleHistory">
              <button
                class="compact-toggle"
                type="button"
                title="历史记录：最近打开与固定的文档"
                :aria-expanded="sidebarHistoryOpen"
                @click.stop="toggleHistory"
              >
                <span class="compact-icon">
                  <AppIcon name="clock" :size="14" />
                </span>
                <span class="compact-title">历史记录</span>
                <span class="compact-count">{{ historyCount }}</span>
                <span class="compact-spacer"></span>
                <span class="compact-action">{{ sidebarHistoryOpen ? '收起历史' : '展开历史' }}</span>
                <AppIcon
                  :name="sidebarHistoryOpen ? 'chevron-up' : 'chevron-down'"
                  :size="13"
                  :stroke-width="2"
                  class="compact-chevron"
                />
              </button>
            </div>

            <div v-show="sidebarHistoryOpen" class="history-body">
              <HistoryList
                @add-to-category="(path: string) => emit('add-to-category', path)"
                @rename-file="(path: string) => emit('rename-file', path)"
              />
            </div>
          </section>
        </div>

        <div
          v-if="resizeTarget(index)"
          class="history-resizer module-resizer"
          role="separator"
          tabindex="0"
          aria-label="拖动调整本模块与下一个展开模块的高度"
          aria-orientation="horizontal"
          title="拖动调整上下比例；折叠的模块保持标题高度"
          @mousedown="startModuleResizeAt($event, index)"
        >
          <span></span>
        </div>
      </template>

      <!-- 三段全部收起：不铺大空状态，只留一行解释 -->
      <div v-if="allCollapsed" class="sidebar-collapsed-hint">点击上方标题展开</div>
    </div>

    <div
      v-if="widthGuideX !== null"
      class="sidebar-width-guide"
      :style="{ left: widthGuideX + 'px' }"
    ></div>
    <div
      v-if="guardMode"
      class="resize-guard"
      :class="{ row: guardMode === 'row' }"
      aria-hidden="true"
    ></div>
    <div class="resize-handle" @mousedown="startResize"></div>
  </aside>
</template>

<style scoped>
.sidebar {
  position: relative;
  min-width: 240px;
  max-width: 420px;
  border-right: 1px solid var(--md-line);
  display: flex;
  flex-direction: column;
  background: var(--md-sidebar-bg);
  flex-shrink: 0;
}

.sidebar-main {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* 三个模块统一用 flex 权重分配高度；折叠态固定 34px 标题，不参与分配。 */
.sidebar-module {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.sidebar-module.is-collapsed {
  flex: 0 0 34px !important;
}

.sidebar-module :deep(.ai-side) {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
}

.category-main {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.compact-head {
  flex: 0 0 34px;
  height: 34px;
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--md-line);
  background: transparent;
}

/*
 * 历史 / 收起态分类的模块标题与分类吸顶标题统一为同一条平面分区带。
 * 主题可能给 compact-head 加胶囊圆角、外阴影或浮卡边框；侧栏分区只保留
 * 一条极浅底线和留白，不再用灰块或左侧强调线把标题做成贴纸。
 */
.sidebar-main .compact-head.history-head,
.sidebar-main .compact-head.category-compact {
  flex-basis: 34px;
  height: 34px;
  border: 0;
  border-bottom: 1px solid var(--md-line);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}

.compact-toggle {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: var(--md-font-body);
  text-align: left;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.compact-toggle:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.compact-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  background: transparent;
  flex-shrink: 0;
}

.compact-title {
  font-weight: 600;
  color: var(--el-text-color-regular);
  letter-spacing: 0;
  flex-shrink: 0;
}

.compact-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.compact-spacer {
  flex: 1;
}

.compact-action {
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
  flex-shrink: 0;
}

.compact-chevron {
  color: var(--el-text-color-placeholder);
  flex-shrink: 0;
}

html.dark .compact-icon {
  background: color-mix(in srgb, var(--md-soft-bg) 80%, transparent);
}

.history-panel {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  border-top: 1px solid var(--md-line);
  background: var(--md-sidebar-bg);
}

.history-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.history-resizer {
  position: relative;
  flex: 0 0 9px;
  cursor: row-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  z-index: 2;
}

.history-resizer span {
  width: 44px;
  height: 3px;
  border-radius: 2px;
  background: var(--md-border);
  transition: background 0.15s, width 0.15s;
}

.history-resizer:hover span {
  width: 52px;
  background: var(--el-color-primary-light-5);
}

.sidebar-collapsed-hint {
  flex-shrink: 0;
  padding: 9px 12px;
  color: var(--el-text-color-placeholder);
  font-size: 10.5px;
  line-height: 1.5;
}

.resize-handle {
  position: absolute;
  top: 0;
  right: -2px;
  width: 5px;
  height: 100%;
  cursor: col-resize;
  z-index: 10;
}

.sidebar-width-guide {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  margin-left: -1px;
  z-index: 30;
  pointer-events: none;
  background: var(--el-color-primary);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--el-color-primary) 22%, transparent);
}

.resize-guard {
  position: fixed;
  inset: 0;
  z-index: 20;
  cursor: col-resize;
}

.resize-guard.row {
  cursor: row-resize;
}

.resize-handle:hover {
  background: var(--el-color-primary-light-5);
}
</style>
