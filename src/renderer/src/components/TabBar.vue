<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { activeTab, activeTabId, setTabViewMode, settings, tabs, toggleSplitDirection, toggleSplitOrder, moveTab, moveTabByOffset } from '../store'
import TypeBadge from './TypeBadge.vue'
import AppIcon from './AppIcon.vue'
import type { TabInfo, ViewMode } from '../../../shared/types'
import { fitContextMenuPosition } from '../utils/contextMenuPosition'
import { bindContextMenuDismiss } from '../utils/contextMenuDismiss'

const emit = defineEmits<{
  'close-tab': [tabId: string]
  'close-other': [tabId: string]
  'close-all': []
  'new-tab': []
  'add-to-category': [tabId: string]
  'rename-file': [filePath: string]
  'save': []
}>()

const props = withDefaults(defineProps<{ placement?: 'editor' | 'global' }>(), {
  placement: 'editor'
})

const currentViewMode = computed(() => activeTab.value?.viewMode ?? 'edit')
const splitDirection = computed(() => settings.value.splitDirection)
const splitOrder = computed(() => settings.value.splitOrder)

function activateTab(tabId: string): void {
  activeTabId.value = tabId
}

/** 标签多到溢出时，切换（含 Ctrl+Tab / Alt+数字）后把活动标签滚进视野 */
watch(activeTabId, (id) => {
  if (!id) return
  void nextTick(() => {
    const el = tabScrollRef.value?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`)
    el?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  })
})

function setMode(mode: ViewMode): void {
  if (activeTab.value) setTabViewMode(activeTab.value.id, mode)
}

/* ---------- 标签拖拽排序 ---------- */

const tabScrollRef = ref<HTMLElement | null>(null)

/** 鼠标滚轮 / 触控板在标签栏上时改为横向滚动 */
function handleTabWheel(event: WheelEvent): void {
  const scroller = tabScrollRef.value
  if (!scroller) return
  const maxScroll = scroller.scrollWidth - scroller.clientWidth
  if (maxScroll <= 0) return

  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientWidth : 1
  const delta = (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * unit
  if (!delta) return

  event.preventDefault()
  scroller.scrollLeft = Math.min(maxScroll, Math.max(0, scroller.scrollLeft + delta))
}

const canScrollLeft = ref(false)
const canScrollRight = ref(false)
let tabResizeObserver: ResizeObserver | null = null
let hintsTimer = 0
let hintsFrame = 0

function updateScrollHints(): void {
  const scroller = tabScrollRef.value
  if (!scroller) {
    canScrollLeft.value = false
    canScrollRight.value = false
    return
  }
  canScrollLeft.value = scroller.scrollLeft > 1
  canScrollRight.value = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1
}

/**
 * 启动恢复 9 个标签时，tabs.length 会连续变化 9 次；每次都同步读 scrollWidth 会
 * 在整页 DOM 还没稳定时强制重排。合并到一次延迟读取，等标签恢复完再判断箭头。
 */
function scheduleScrollHints(delay = 80): void {
  if (hintsTimer) window.clearTimeout(hintsTimer)
  hintsTimer = window.setTimeout(() => {
    hintsTimer = 0
    if (hintsFrame) cancelAnimationFrame(hintsFrame)
    hintsFrame = requestAnimationFrame(() => {
      hintsFrame = 0
      updateScrollHints()
    })
  }, delay)
}

function scrollTabs(direction: -1 | 1): void {
  const scroller = tabScrollRef.value
  if (!scroller) return
  const step = Math.max(160, Math.round(scroller.clientWidth * 0.6))
  scroller.scrollBy({ left: direction * step, behavior: 'smooth' })
  window.setTimeout(updateScrollHints, 220)
}

onMounted(() => {
  scheduleScrollHints(160)
  if (typeof ResizeObserver !== 'undefined' && tabScrollRef.value) {
    tabResizeObserver = new ResizeObserver(() => scheduleScrollHints(0))
    tabResizeObserver.observe(tabScrollRef.value)
  }
  window.addEventListener('resize', updateScrollHints)
})

onBeforeUnmount(() => {
  tabResizeObserver?.disconnect()
  tabResizeObserver = null
  if (hintsTimer) window.clearTimeout(hintsTimer)
  if (hintsFrame) cancelAnimationFrame(hintsFrame)
  window.removeEventListener('resize', updateScrollHints)
})

watch(
  [() => tabs.value.length, activeTabId],
  () => {
    scheduleScrollHints()
  }
)
const draggingTabId = ref<string | null>(null)
const dragOverTabId = ref<string | null>(null)
const dragOverSide = ref<'before' | 'after' | null>(null)

function resetTabDrag(): void {
  draggingTabId.value = null
  dragOverTabId.value = null
  dragOverSide.value = null
}

function onTabDragStart(event: DragEvent, tab: TabInfo): void {
  if (!event.dataTransfer) return
  draggingTabId.value = tab.id
  dragOverTabId.value = null
  dragOverSide.value = null
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/mdpad-tab', tab.id)
  event.dataTransfer.setData('text/plain', tab.id)
}

function onTabDragOver(event: DragEvent, tab: TabInfo): void {
  if (!draggingTabId.value || draggingTabId.value === tab.id) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const element = event.currentTarget as HTMLElement | null
  if (!element) return
  const rect = element.getBoundingClientRect()
  const side = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
  dragOverTabId.value = tab.id
  dragOverSide.value = side

  // 标签很多时，拖到边缘自动横向滚动，避免目标藏在视口外
  const scroller = tabScrollRef.value
  if (scroller) {
    const area = scroller.getBoundingClientRect()
    if (event.clientX < area.left + 42) scroller.scrollLeft -= 14
    else if (event.clientX > area.right - 42) scroller.scrollLeft += 14
  }
}

function onTabDragLeave(event: DragEvent, tab: TabInfo): void {
  const element = event.currentTarget as HTMLElement | null
  const next = event.relatedTarget as Node | null
  if (element && next && element.contains(next)) return
  if (dragOverTabId.value === tab.id) {
    dragOverTabId.value = null
    dragOverSide.value = null
  }
}

function onTabDrop(event: DragEvent, tab: TabInfo): void {
  event.preventDefault()
  const sourceId =
    draggingTabId.value ||
    event.dataTransfer?.getData('text/mdpad-tab') ||
    event.dataTransfer?.getData('text/plain') ||
    ''
  const side = dragOverSide.value
  const targetIndex = tabs.value.findIndex((item) => item.id === tab.id)
  const sourceIndex = tabs.value.findIndex((item) => item.id === sourceId)
  resetTabDrag()
  if (!sourceId || sourceIndex === -1 || targetIndex === -1 || sourceIndex === targetIndex || !side) return

  let insertIndex = targetIndex + (side === 'after' ? 1 : 0)
  if (sourceIndex < insertIndex) insertIndex -= 1
  moveTab(sourceId, insertIndex)
}

function handleTabKeydown(event: KeyboardEvent, tab: TabInfo): void {
  if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    event.preventDefault()
    // 阻止冒泡到 App 的全局 Alt+方向键处理，避免同一次按键移动两格
    event.stopPropagation()
    moveTabByOffset(tab.id, event.key === 'ArrowLeft' ? -1 : 1)
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    activateTab(tab.id)
  }
}

function handleClose(e: Event, tabId: string): void {
  e.stopPropagation()
  emit('close-tab', tabId)
}

/* ---------- 右键菜单 ---------- */
const contextMenuVisible = ref(false)
const contextMenuX = ref(0)
const contextMenuY = ref(0)
const contextMenuRef = ref<HTMLElement | null>(null)
const contextMenuTab = ref<TabInfo | null>(null)
let unbindCtxDismiss: (() => void) | null = null

function closeContextMenu(): void {
  contextMenuVisible.value = false
  unbindCtxDismiss?.()
  unbindCtxDismiss = null
}

onBeforeUnmount(() => {
  unbindCtxDismiss?.()
  unbindCtxDismiss = null
})

function handleContextMenu(e: MouseEvent, tab: TabInfo): void {
  e.preventDefault()
  unbindCtxDismiss?.()
  contextMenuTab.value = tab
  contextMenuX.value = e.clientX
  contextMenuY.value = e.clientY
  contextMenuVisible.value = true
  void nextTick(() => {
    const pos = fitContextMenuPosition(contextMenuRef.value, e.clientX, e.clientY)
    if (!pos) return
    contextMenuX.value = pos.left
    contextMenuY.value = pos.top
  })
  unbindCtxDismiss = bindContextMenuDismiss(closeContextMenu)
}

function handleCtxSave(): void {
  const tabId = contextMenuTab.value?.id
  closeContextMenu()
  if (!tabId) return
  // 右键的标签可能不是活动标签：先激活再保存，保证保存的是用户点的那一个
  activateTab(tabId)
  emit('save')
}

function handleCtxCloseTab(): void {
  if (contextMenuTab.value) emit('close-tab', contextMenuTab.value.id)
  closeContextMenu()
}

function handleCtxCloseOther(): void {
  if (contextMenuTab.value) emit('close-other', contextMenuTab.value.id)
  closeContextMenu()
}

function handleCtxCloseAll(): void {
  emit('close-all')
  closeContextMenu()
}

const contextTabIndex = computed(() =>
  contextMenuTab.value ? tabs.value.findIndex((tab) => tab.id === contextMenuTab.value?.id) : -1
)
const canMoveContextTabBackward = computed(() => contextTabIndex.value > 0)
const canMoveContextTabForward = computed(
  () => contextTabIndex.value >= 0 && contextTabIndex.value < tabs.value.length - 1
)

function handleCtxMoveTab(offset: number): void {
  const tabId = contextMenuTab.value?.id
  closeContextMenu()
  if (tabId) moveTabByOffset(tabId, offset)
}

function handleCtxAddToCategory(): void {
  if (contextMenuTab.value?.filePath) emit('add-to-category', contextMenuTab.value.id)
  closeContextMenu()
}

function handleCtxRename(): void {
  const filePath = contextMenuTab.value?.filePath
  closeContextMenu()
  if (filePath) emit('rename-file', filePath)
}

async function handleCtxCopyPath(): Promise<void> {
  if (contextMenuTab.value?.filePath) {
    await navigator.clipboard.writeText(contextMenuTab.value.filePath)
  }
  closeContextMenu()
}

async function handleCtxShowInFolder(): Promise<void> {
  if (contextMenuTab.value?.filePath) {
    await window.mdpad.shell.showInFolder(contextMenuTab.value.filePath)
  }
  closeContextMenu()
}
</script>

<template>
  <div class="tab-bar" :class="{ 'is-classic': settings.tabLayout === 'classic', 'is-global': props.placement === 'global' }">
    <button
      v-if="tabs.length > 1 && canScrollLeft"
      class="tab-scroll-btn"
      type="button"
      :disabled="!canScrollLeft"
      title="向左滚动标签"
      aria-label="向左滚动标签"
      @click="scrollTabs(-1)"
    >
      <AppIcon name="chevron-left" :size="13" :stroke-width="2" />
    </button>
    <div ref="tabScrollRef" class="tab-scroll" title="滚轮 / 触控板可横向滚动标签" @wheel="handleTabWheel" @scroll="updateScrollHints">
      <div class="tab-list" role="tablist" aria-label="打开的文档">
        <div
          v-for="tab in tabs"
          :key="tab.id"
          class="tab-item"
          :data-tab-id="tab.id"
          :class="{
            active: tab.id === activeTabId,
            dragging: draggingTabId === tab.id,
            'drag-over-before': dragOverTabId === tab.id && dragOverSide === 'before',
            'drag-over-after': dragOverTabId === tab.id && dragOverSide === 'after'
          }"
          :title="`${tab.filePath || '未保存的新文件'}；拖动可调整标签顺序`"
          role="tab"
          tabindex="0"
          draggable="true"
          :aria-selected="tab.id === activeTabId"
          @click="activateTab(tab.id)"
          @keydown="handleTabKeydown($event, tab)"
          @contextmenu="handleContextMenu($event, tab)"
          @mousedown.middle.prevent="handleClose($event, tab.id)"
          @dragstart="onTabDragStart($event, tab)"
          @dragover="onTabDragOver($event, tab)"
          @dragleave="onTabDragLeave($event, tab)"
          @drop="onTabDrop($event, tab)"
          @dragend="resetTabDrag"
        >
          <TypeBadge :category="tab.fileCategory" :size="12" />
          <span class="tab-name">{{ tab.fileName }}</span>
          <span v-if="tab.isModified" class="tab-modified" title="未保存的修改">
            <AppIcon name="dot" :size="7" :stroke-width="2" filled />
          </span>
          <button
            type="button"
            class="tab-close"
            :class="{ 'always-show': tab.isModified }"
            @click="handleClose($event, tab.id)"
            title="关闭 (Ctrl+W)"
            aria-label="关闭标签"
          >
            <AppIcon name="close" :size="12" :stroke-width="2" />
          </button>
        </div>
      </div>
    </div>
    <button
      v-if="tabs.length > 1 && canScrollRight"
      class="tab-scroll-btn"
      type="button"
      :disabled="!canScrollRight"
      title="向右滚动标签"
      aria-label="向右滚动标签"
      @click="scrollTabs(1)"
    >
      <AppIcon name="chevron-right" :size="13" :stroke-width="2" />
    </button>
    <button class="tab-add" @click="emit('new-tab')" title="新建标签 (Ctrl+N)">
      <AppIcon name="plus" :size="14" />
    </button>
    <span v-if="tabs.length > 1 && (canScrollLeft || canScrollRight)" class="tab-count" :title="`共 ${tabs.length} 个标签；标签栏可横向滚动`">{{ tabs.length }}</span>

    <div v-if="activeTab" class="workspace-actions">
      <div v-if="activeTab.kind !== 'office'" class="view-switch" aria-label="视图模式">
        <button
          v-for="mode in (['edit', 'preview', 'split'] as ViewMode[])"
          :key="mode"
          class="view-button"
          :class="{ active: currentViewMode === mode }"
          :title="`${mode === 'edit' ? '编辑' : mode === 'preview' ? '预览' : '分栏'}模式 (Ctrl+${mode === 'edit' ? '1' : mode === 'preview' ? '2' : '3'})`"
          @click="setMode(mode)"
        >
          <AppIcon :name="mode === 'edit' ? 'pencil' : mode === 'preview' ? 'eye' : 'columns'" :size="13" />
          <span>{{ mode === 'edit' ? '编辑' : mode === 'preview' ? '预览' : '分栏' }}</span>
        </button>
      </div>
      <button
        v-if="currentViewMode === 'split'"
        class="split-direction"
        :title="splitDirection === 'vertical' ? '当前上下分栏，点击切换为左右' : '当前左右分栏，点击切换为上下'"
        @click="toggleSplitDirection"
      >
        <AppIcon :name="splitDirection === 'vertical' ? 'rows' : 'columns'" :size="14" />
        <span>{{ splitDirection === 'vertical' ? '上下' : '左右' }}</span>
      </button>
      <button
        v-if="currentViewMode === 'split'"
        class="split-direction split-order"
        :title="splitOrder === 'preview-first' ? '当前预览区在前，点击交换为编辑区在前' : '当前编辑区在前，点击交换为预览区在前'"
        @click="toggleSplitOrder"
      >
        <AppIcon name="refresh" :size="13" />
        <span>交换</span>
      </button>
      <button
        v-if="activeTab.kind !== 'office'"
        class="save-action"
        :class="{ dirty: activeTab?.isModified }"
        title="保存 (Ctrl+S)"
        @click="emit('save')"
      >
        <AppIcon name="save" :size="14" />
        <span class="save-label">保存</span>
      </button>
    </div>
  </div>

  <Teleport to="body">
    <div
      v-if="contextMenuVisible"
      ref="contextMenuRef"
      class="ctx-menu"
      :style="{ left: contextMenuX + 'px', top: contextMenuY + 'px' }"
    >
      <div class="ctx-item" @click="handleCtxSave">
        <AppIcon name="save" :size="13" /><span>保存</span><kbd>Ctrl+S</kbd>
      </div>
      <div class="ctx-divider"></div>
      <div class="ctx-item" @click="handleCtxCloseTab">
        <AppIcon name="close" :size="13" /><span>关闭标签</span><kbd>Ctrl+W</kbd>
      </div>
      <div class="ctx-item" @click="handleCtxCloseOther">
        <AppIcon name="columns" :size="13" /><span>关闭其他标签</span>
      </div>
      <div class="ctx-item" @click="handleCtxCloseAll">
        <AppIcon name="trash" :size="13" /><span>关闭所有标签</span><kbd>Ctrl+Shift+W</kbd>
      </div>
      <div class="ctx-divider"></div>
      <div
        class="ctx-item"
        :class="{ disabled: !canMoveContextTabBackward }"
        @click="handleCtxMoveTab(-1)"
      >
        <AppIcon name="chevron-left" :size="13" /><span>标签左移</span><kbd>Alt+←</kbd>
      </div>
      <div
        class="ctx-item"
        :class="{ disabled: !canMoveContextTabForward }"
        @click="handleCtxMoveTab(1)"
      >
        <AppIcon name="chevron-right" :size="13" /><span>标签右移</span><kbd>Alt+→</kbd>
      </div>
      <div class="ctx-divider"></div>
      <div class="ctx-item" :class="{ disabled: !contextMenuTab?.filePath }" @click="handleCtxAddToCategory">
        <AppIcon name="tag" :size="13" /><span>添加到分类…</span>
      </div>
      <div class="ctx-item" :class="{ disabled: !contextMenuTab?.filePath }" @click="handleCtxRename">
        <AppIcon name="pencil" :size="13" /><span>重命名文件…</span>
      </div>
      <div class="ctx-item" :class="{ disabled: !contextMenuTab?.filePath }" @click="handleCtxCopyPath">
        <AppIcon name="copy" :size="13" /><span>复制文件路径</span>
      </div>
      <div class="ctx-item" :class="{ disabled: !contextMenuTab?.filePath }" @click="handleCtxShowInFolder">
        <AppIcon name="external" :size="13" /><span>在资源管理器中显示</span>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tab-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 44px;
  padding: 6px 12px;
  background: transparent;
  border-bottom: 1px solid var(--md-line);
  user-select: none;
  flex-shrink: 0;
  min-width: 0;
  container-type: inline-size;
}

.tab-scroll {
  display: flex;
  align-items: center;
  flex: 1 1 0;
  width: 0;
  min-width: 0;
  height: 100%;
  gap: 3px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.tab-scroll::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.tab-list {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 100%;
  height: 100%;
}

.tab-item {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 0 1 150px;
  min-width: 84px;
  max-width: 216px;
  height: var(--md-control-h);
  padding: 0 9px;
  border: 0;
  border-radius: var(--md-radius-sm);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-body);
  cursor: pointer;
  transition: background 0.14s, color 0.14s, opacity 0.14s;
}

.tab-item.dragging {
  opacity: 0.42;
}

.tab-item.drag-over-before {
  box-shadow: inset 3px 0 0 var(--el-color-primary);
}

.tab-item.drag-over-after {
  box-shadow: inset -3px 0 0 var(--el-color-primary);
}

.tab-item:hover { background: var(--md-hover); color: var(--el-text-color-primary); }

.tab-item.active {
  background: var(--md-soft-bg);
  color: var(--el-text-color-primary);
  font-weight: 500;
  box-shadow: none;
}

.tab-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.tab-modified {
  display: inline-flex;
  align-items: center;
  color: var(--el-color-warning);
  flex-shrink: 0;
}

.tab-close {
  display: none;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  pointer-events: auto;
  transition: all 0.14s;
  flex-shrink: 0;
}

.tab-item:hover .tab-close,
.tab-close.always-show {
  display: flex;
}

.tab-item > .type-badge {
  display: none;
}

.tab-close:hover {
  opacity: 1 !important;
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}

.tab-count {
  flex: 0 0 auto;
  min-width: 18px;
  height: 18px;
  margin: 0 2px;
  padding: 0 5px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  color: var(--el-color-primary);
  font-size: var(--md-font-caption);
  line-height: 18px;
  text-align: center;
  align-self: center;
}
.tab-scroll-btn {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: var(--md-control-h-sm);
  align-self: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: color-mix(in srgb, var(--el-text-color-primary) 55%, transparent);
  cursor: pointer;
  padding: 0;
}
.tab-scroll-btn:hover:not(:disabled) {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}
.tab-scroll-btn:disabled { opacity: 0.25; cursor: default; }
.tab-add {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--md-control-h);
  height: var(--md-control-h);
  margin-left: 2px;
  border: 0;
  border-radius: var(--md-radius-sm);
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  flex-shrink: 0;
}

.tab-add:hover { background: var(--md-hover); color: var(--el-text-color-primary); }

.workspace-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  height: var(--md-control-h);
  flex-shrink: 0;
}

.view-switch {
  display: flex;
  align-items: center;
  gap: 2px;
  height: var(--md-control-h);
  padding: 2px;
  border: 0;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
}

.view-button {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: var(--md-control-h-sm);
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-meta);
  cursor: pointer;
  transition: color 0.14s, background 0.14s, box-shadow 0.14s;
}

.view-button:hover {
  color: var(--el-text-color-primary);
  background: color-mix(in srgb, var(--md-surface) 55%, transparent);
}

.view-button.active {
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.07);
}

.view-button:disabled { opacity: 0.4; cursor: default; }

.save-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: var(--md-control-h);
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-meta);
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s, color 0.14s, border-color 0.14s;
}

.split-direction {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: var(--md-control-h);
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-meta);
  cursor: pointer;
  transition: background 0.14s, color 0.14s;
}

.split-direction:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.save-action:hover:not(:disabled) { background: var(--md-hover); color: var(--el-text-color-primary); }
.save-action.dirty {
  background: var(--md-action-bg);
  color: var(--md-action-fg);
}
.save-action.dirty:hover:not(:disabled) { background: var(--md-action-hover); color: var(--md-action-fg); }
.save-action:disabled { opacity: 0.4; cursor: default; }

/* 经典标签栏：标签独占一条整行，工具栏收成图标，给多文档留出宽度。 */
.tab-bar.is-classic {
  gap: 6px;
  height: 46px;
  padding: 0 10px;
  background: var(--md-chrome-bg);
}

.tab-bar.is-classic .tab-scroll {
  align-items: flex-end;
  gap: 0;
}

.tab-bar.is-classic .tab-list {
  align-items: flex-end;
  gap: 2px;
  min-width: 100%;
}

.tab-bar.is-classic .tab-item {
  flex: 1 1 150px;
  min-width: 64px;
  max-width: 260px;
  gap: 4px;
  height: 38px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: 8px 8px 0 0;
  background: transparent;
}

.tab-bar.is-classic .tab-item.active {
  border-color: var(--md-line);
  background: var(--md-editor-bg);
  box-shadow: 0 1px 0 var(--md-editor-bg);
}

.tab-bar.is-classic .tab-count {
  display: none;
}

.tab-bar.is-classic .workspace-actions {
  gap: 4px;
}

.tab-bar.is-classic .workspace-actions .view-button,
.tab-bar.is-classic .workspace-actions .split-direction {
  gap: 0;
  padding: 0 8px;
}

.tab-bar.is-classic .workspace-actions .view-button span,
.tab-bar.is-classic .workspace-actions .split-direction span,
.tab-bar.is-classic .workspace-actions .save-label {
  display: none;
}

.tab-bar.is-classic .workspace-actions .save-action {
  width: 30px;
  padding: 0;
}

/* 经典标签栏的全局形态：标签独占标题栏下方一整行，侧栏、编辑区与 AI 面板都在它下面。 */
.tab-bar.is-classic.is-global {
  height: 46px;
  padding: 6px 12px;
  background: var(--md-chrome-bg);
}

.tab-bar.is-classic.is-global .tab-scroll,
.tab-bar.is-classic.is-global .tab-list {
  align-items: center;
}

.tab-bar.is-classic.is-global .tab-item {
  height: 32px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
}

.tab-bar.is-classic.is-global .tab-item.active {
  border-color: var(--md-line);
  background: var(--md-surface);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.07);
}

.tab-bar.is-classic.is-global .tab-count {
  display: inline-block;
}

.tab-bar.is-classic.is-global .workspace-actions .view-button,
.tab-bar.is-classic.is-global .workspace-actions .split-direction {
  gap: 5px;
  padding: 0 9px;
}

.tab-bar.is-classic.is-global .workspace-actions .view-button span,
.tab-bar.is-classic.is-global .workspace-actions .split-direction span,
.tab-bar.is-classic.is-global .workspace-actions .save-label {
  display: inline;
}

.tab-bar.is-classic.is-global .workspace-actions .save-action {
  width: auto;
  padding: 0 12px;
}

/* 紧凑标签栏（无论紧凑还是经典样式、只要收在编辑区内）一律只保留图标。
   经典整行标签栏才显示“编辑 / 预览 / 分栏 / 保存”文字。 */
.tab-bar:not(.is-global) .workspace-actions .view-button,
.tab-bar:not(.is-global) .workspace-actions .split-direction {
  gap: 0;
  padding: 0 8px;
}

.tab-bar:not(.is-global) .workspace-actions .view-button span,
.tab-bar:not(.is-global) .workspace-actions .split-direction span,
.tab-bar:not(.is-global) .workspace-actions .save-label {
  display: none;
}

.tab-bar:not(.is-global) .workspace-actions .save-action {
  width: 30px;
  padding: 0;
}

@media (max-width: 980px) {
  .save-label { display: none; }
  .save-action { width: 30px; padding: 0; }
  .view-button { padding: 0 7px; }
}

@media (max-width: 720px) {
  .view-switch { display: none; }
}

/* 分栏后编辑区可能只剩 220px，按窗口宽度做的媒体查询管不到这种情况，
   这里按 tab-bar 自身宽度收掉文字，只保留图标。 */
@container (max-width: 620px) {
  .workspace-actions { gap: 4px; }
  .view-switch { padding-right: 4px; }
  .view-button,
  .split-direction,
  .save-action { gap: 0; padding: 0 6px; }
  .view-button span,
  .split-direction span,
  .save-label { display: none; }
  .save-action { width: 28px; }
}

@container (max-width: 360px) {
  .workspace-actions { gap: 2px; }
  .view-switch { padding-right: 2px; }
  .view-button { padding: 0 4px; }
  .split-direction { padding: 0 4px; }
}
</style>
