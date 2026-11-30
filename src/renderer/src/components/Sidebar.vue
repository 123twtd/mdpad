<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  activeTab,
  sidebarWidth,
  sidebarHistoryHeight,
  sidebarAiHeight,
  sidebarHistoryOpen,
  sidebarCategoryOpen,
  sidebarAiOpen,
  sidebarModuleOrder,
  categoryData,
  historyList,
  updateSettings,
  setSidebarWidth
} from '../store'
import HistoryList from './HistoryList.vue'
import CategoryTree from './CategoryTree.vue'
import AiSidebar from './AiSidebar.vue'
import AppIcon from './AppIcon.vue'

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

type SidebarModuleKey = 'category' | 'history'

const categoryCount = computed(() => categoryData.value.roots.length)
const historyCount = computed(() => historyList.value.length)
const bothOpen = computed(() => sidebarCategoryOpen.value && sidebarHistoryOpen.value)
const bothCollapsed = computed(() => !sidebarCategoryOpen.value && !sidebarHistoryOpen.value)

const orderedModules = computed<SidebarModuleKey[]>(() =>
  sidebarModuleOrder.value === 'history-category'
    ? ['history', 'category']
    : ['category', 'history']
)
const historyAtTop = computed(() => orderedModules.value[0] === 'history')

const historyPanelStyle = computed<Record<string, string>>(() => {
  if (!sidebarHistoryOpen.value) return { flex: '0 0 auto' }
  if (bothOpen.value) return { flex: `0 0 ${sidebarHistoryHeight.value}px` }
  return { flex: '1 1 0%' }
})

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
  const available = sidebarEl.value?.parentElement?.clientWidth ?? window.innerWidth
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

/* ---------- 拖拽调整历史记录高度（仅两个模块都展开时） ---------- */
let historyDragging = false
let historyStartY = 0
let historyStartHeight = 0
let latestHistoryY = 0
let historyFrame = 0

function historyMaxHeight(): number {
  const mainHeight = sidebarMainEl.value?.clientHeight ?? 0
  if (mainHeight <= 0) return 420
  // 历史抽屉不能把分类区压到只剩标题栏；至少给分类区留 150px。
  return Math.min(420, Math.max(120, Math.round(mainHeight - 150)))
}

function applyHistoryHeight(): void {
  const delta = latestHistoryY - historyStartY
  // 分隔条跟着鼠标走：历史在上时向下拖是增高，历史在下时向上拖是增高
  const next = historyAtTop.value
    ? historyStartHeight + delta
    : historyStartHeight - delta
  const max = historyMaxHeight()
  sidebarHistoryHeight.value = Math.min(max, Math.max(120, Math.round(next)))
}

function startHistoryResize(e: MouseEvent): void {
  if (!bothOpen.value || e.button !== 0) return
  historyDragging = true
  guardMode.value = 'row'
  historyStartY = e.clientY
  latestHistoryY = e.clientY
  historyStartHeight = Math.min(historyMaxHeight(), Math.max(120, sidebarHistoryHeight.value))
  e.preventDefault()
}

function onHistoryMouseMove(e: MouseEvent): void {
  if (!historyDragging) return
  latestHistoryY = e.clientY
  if (historyFrame) return
  historyFrame = requestAnimationFrame(() => {
    historyFrame = 0
    applyHistoryHeight()
  })
}

function stopHistoryResize(): void {
  if (!historyDragging) return
  if (historyFrame) {
    cancelAnimationFrame(historyFrame)
    historyFrame = 0
    applyHistoryHeight()
  }
  historyDragging = false
  guardMode.value = null
  void updateSettings({ sidebarHistoryHeight: Math.round(sidebarHistoryHeight.value) })
}

/* ---------- 拖拽调整 AI 对话区高度（三段中的第一段） ---------- */
const aiPanelStyle = computed<Record<string, string>>(() => {
  if (!sidebarAiOpen.value) return { flex: '0 0 auto', minHeight: '0' }
  return { flex: `0 0 ${sidebarAiHeight.value}px`, minHeight: '0' }
})
let aiDragging = false
let aiStartY = 0
let aiStartHeight = 0
let latestAiY = 0
let aiFrame = 0

function aiMaxHeight(): number {
  const total = sidebarEl.value?.clientHeight ?? 0
  if (total <= 0) return 520
  return Math.min(520, Math.max(160, Math.round(total - 240)))
}

function applyAiHeight(): void {
  const delta = latestAiY - aiStartY
  const max = aiMaxHeight()
  sidebarAiHeight.value = Math.min(max, Math.max(160, Math.round(aiStartHeight + delta)))
}

function startAiResize(e: MouseEvent): void {
  if (!sidebarAiOpen.value || e.button !== 0) return
  aiDragging = true
  guardMode.value = 'row'
  aiStartY = e.clientY
  latestAiY = e.clientY
  aiStartHeight = Math.min(aiMaxHeight(), Math.max(160, sidebarAiHeight.value))
  e.preventDefault()
}

function onAiMouseMove(e: MouseEvent): void {
  if (!aiDragging) return
  latestAiY = e.clientY
  if (aiFrame) return
  aiFrame = requestAnimationFrame(() => {
    aiFrame = 0
    applyAiHeight()
  })
}

function stopAiResize(): void {
  if (!aiDragging) return
  if (aiFrame) {
    cancelAnimationFrame(aiFrame)
    aiFrame = 0
    applyAiHeight()
  }
  aiDragging = false
  guardMode.value = null
  void updateSettings({ sidebarAiHeight: Math.round(sidebarAiHeight.value) })
}

function clampLocalWidths(): void {
  if (!dragging) sidebarWidth.value = clampWidthForViewport(sidebarWidth.value)
  if (sidebarAiOpen.value) {
    const maxAi = aiMaxHeight()
    if (sidebarAiHeight.value > maxAi) sidebarAiHeight.value = maxAi
  }
  if (bothOpen.value) {
    const max = historyMaxHeight()
    if (sidebarHistoryHeight.value > max) sidebarHistoryHeight.value = max
  }
}

onMounted(() => {
  window.addEventListener('resize', clampLocalWidths)
  clampLocalWidths()
})

window.addEventListener('mousemove', onMouseMove)
window.addEventListener('mouseup', stopResize)
window.addEventListener('mousemove', onHistoryMouseMove)
window.addEventListener('mouseup', stopHistoryResize)
window.addEventListener('mousemove', onAiMouseMove)
window.addEventListener('mouseup', stopAiResize)

onUnmounted(() => {
  window.removeEventListener('resize', clampLocalWidths)
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', stopResize)
  window.removeEventListener('mousemove', onHistoryMouseMove)
  window.removeEventListener('mouseup', stopHistoryResize)
  window.removeEventListener('mousemove', onAiMouseMove)
  window.removeEventListener('mouseup', stopAiResize)
  if (widthFrame) cancelAnimationFrame(widthFrame)
  if (historyFrame) cancelAnimationFrame(historyFrame)
})
</script>

<template>
  <aside ref="sidebarEl" class="sidebar" :style="{ width: sidebarWidth + 'px' }">
    <AiSidebar :style="aiPanelStyle" />
    <div
      v-if="sidebarAiOpen"
      class="history-resizer ai-section-resizer"
      role="separator"
      tabindex="0"
      aria-label="调整 AI 对话高度"
      aria-orientation="horizontal"
      :aria-valuenow="sidebarAiHeight"
      aria-valuemin="160"
      :aria-valuemax="aiMaxHeight()"
      title="拖动调整 AI 对话高度"
      @mousedown="startAiResize"
    >
      <span></span>
    </div>
    <div ref="sidebarMainEl" class="sidebar-main">
      <template v-for="(module, index) in orderedModules" :key="module">
        <template v-if="module === 'category'">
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

        <section v-else class="history-panel" :style="historyPanelStyle">
          <div class="compact-head history-head">
            <button
              class="compact-toggle"
              type="button"
              title="历史记录：最近打开与固定的文档"
              :aria-expanded="sidebarHistoryOpen"
              @click="toggleHistory"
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

        <div
          v-if="bothOpen && index === 0"
          class="history-resizer"
          role="separator"
          tabindex="0"
          aria-label="调整历史记录高度"
          aria-orientation="horizontal"
          :aria-valuenow="sidebarHistoryHeight"
          aria-valuemin="120"
          :aria-valuemax="historyMaxHeight()"
          title="拖动调整历史记录高度"
          @mousedown="startHistoryResize"
        >
          <span></span>
        </div>
      </template>

      <!-- 两个都收起：不铺大空状态，只留一行解释 -->
      <div v-if="bothCollapsed" class="sidebar-collapsed-hint">点击上方标题展开</div>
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
  border-right: 1px solid var(--md-border);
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

.category-main {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.compact-head {
  flex: 0 0 38px;
  height: 38px;
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--md-border);
  background: var(--md-sidebar-bg);
}

/*
 * 历史 / 收起态分类的模块标题与分类吸顶标题统一为同一条平面分区带。
 * 奶油、水墨等主题原本会给 compact-head 加胶囊圆角、外阴影或浮卡边框，
 * 放在列表上方会像一张独立贴纸；这里只保留软底、底分隔线和左侧强调线。
 */
.sidebar-main .compact-head.history-head,
.sidebar-main .compact-head.category-compact {
  flex-basis: 34px;
  height: 34px;
  border: 0;
  border-left: 2px solid color-mix(in srgb, var(--el-color-primary) 56%, transparent);
  border-bottom: 1px solid var(--md-border);
  border-radius: 0;
  background: var(--md-soft-bg);
  box-shadow: inset 0 1px 0 color-mix(in srgb, #ffffff 34%, transparent);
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
  font-size: 12px;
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
  width: 22px;
  height: 22px;
  border-radius: 5px;
  background: transparent;
  flex-shrink: 0;
}

.compact-title {
  font-weight: 500;
  color: var(--el-text-color-regular);
  letter-spacing: 0.015em;
  flex-shrink: 0;
}

.compact-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border: 1px solid color-mix(in srgb, var(--md-border) 70%, transparent);
  border-radius: 9px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 9.5px;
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
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  border-top: 1px solid var(--md-border);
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
  flex: 0 0 7px;
  cursor: row-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  z-index: 2;
}

.history-resizer span {
  width: 34px;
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
