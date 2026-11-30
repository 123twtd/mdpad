<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { settings, updateSettings } from '../store'
import EditorPane from './EditorPane.vue'
import PreviewPane from './PreviewPane.vue'
import type { TabInfo } from '../../../shared/types'

const props = defineProps<{
  tab: TabInfo
}>()

const emit = defineEmits<{
  'update-content': [content: string]
}>()

const splitRatio = ref(settings.value.splitRatio)
const isDragging = ref(false)
const ghostDrag = ref(false)
const containerRef = ref<HTMLElement | null>(null)
const isVertical = computed(() => settings.value.splitDirection === 'vertical')
const previewFirst = computed(() => settings.value.splitOrder === 'preview-first')
const editorOrder = computed(() => (previewFirst.value ? 3 : 1))
const previewOrder = computed(() => (previewFirst.value ? 1 : 3))

// 预览 DOM 很大时，实时改 pane 宽度会让浏览器每帧重新布局数万个节点。
// 这种文档只移动一条引导线，mouseup 时一次性提交比例；小文档仍然实时跟手。
const HEAVY_PREVIEW_CHARS = 16000
const heavyPreview = computed(() => props.tab.content.length > HEAVY_PREVIEW_CHARS)

let dragRect: DOMRect | null = null
let latestX = 0
let latestY = 0
let liveFrame = 0
let containerObserver: ResizeObserver | null = null
let guideEl: HTMLElement | null = null
let guidePosition: number | null = null

function splitSize(rect: DOMRect): number {
  return isVertical.value ? rect.height : rect.width
}

function ratioLimits(rect: DOMRect): [number, number] {
  const total = splitSize(rect)
  if (!Number.isFinite(total) || total <= 0) return [20, 80]
  // 给两侧留出可读的最小像素宽度；窗口太窄、两个最小值装不下时退回百分比硬界限，
  // 由 pane 自己的滚动容器兜底，绝不把某一侧压成 0。
  const minEditor = isVertical.value ? 150 : 220
  const minPreview = isVertical.value ? 190 : 260
  const min = Math.max(20, (minEditor / total) * 100)
  const max = Math.min(80, 100 - (minPreview / total) * 100)
  return min <= max ? [min, max] : [20, 80]
}

function clampRatio(value: number, rect: DOMRect): number {
  const [min, max] = ratioLimits(rect)
  return Math.min(max, Math.max(min, value))
}

function pointerBoundary(clientX: number, clientY: number, rect: DOMRect): number {
  return isVertical.value
    ? Math.min(rect.height, Math.max(0, clientY - rect.top))
    : Math.min(rect.width, Math.max(0, clientX - rect.left))
}

function boundaryLimits(rect: DOMRect): [number, number] {
  const total = splitSize(rect)
  const [min, max] = ratioLimits(rect)
  const minBoundary = (previewFirst.value ? 100 - max : min) / 100 * total
  const maxBoundary = (previewFirst.value ? 100 - min : max) / 100 * total
  return minBoundary <= maxBoundary ? [minBoundary, maxBoundary] : [0, total]
}

function clampBoundary(boundary: number, rect: DOMRect): number {
  const [min, max] = boundaryLimits(rect)
  return Math.min(max, Math.max(min, boundary))
}

function boundaryFromRatio(ratio: number, rect: DOMRect): number {
  const total = splitSize(rect)
  const boundaryRatio = previewFirst.value ? 100 - ratio : ratio
  return boundaryRatio / 100 * total
}

function ratioFromBoundary(boundary: number, rect: DOMRect): number {
  const total = splitSize(rect)
  if (total <= 0) return splitRatio.value
  const boundaryRatio = (boundary / total) * 100
  return clampRatio(previewFirst.value ? 100 - boundaryRatio : boundaryRatio, rect)
}

function currentRect(): DOMRect | null {
  return containerRef.value?.getBoundingClientRect() ?? dragRect
}

function applyLiveRatio(): void {
  const rect = currentRect()
  if (!rect) return
  splitRatio.value = ratioFromBoundary(pointerBoundary(latestX, latestY, rect), rect)
}

function applyGuide(): void {
  if (!guideEl || guidePosition === null) return
  guideEl.style.transform = isVertical.value
    ? `translate3d(0, ${guidePosition}px, 0)`
    : `translate3d(${guidePosition}px, 0, 0)`
}

function ensureGuide(): void {
  if (!containerRef.value) return
  if (!guideEl) {
    guideEl = document.createElement('div')
    guideEl.className = isVertical.value ? 'split-drag-guide vertical' : 'split-drag-guide'
    guideEl.setAttribute('aria-hidden', 'true')
    // 命令式节点拿不到 SFC 的 scoped data-v 属性，视觉样式必须内联，
    // 否则动态创建的引导线不会命中 scoped CSS，拖拽时看起来像没有反馈。
    Object.assign(guideEl.style, {
      position: 'absolute',
      zIndex: '30',
      pointerEvents: 'none',
      background: 'var(--el-color-primary)',
      willChange: 'transform'
    })
    if (isVertical.value) {
      Object.assign(guideEl.style, {
        left: '0',
        right: '0',
        top: '0',
        height: '2px',
        marginTop: '-1px'
      })
    } else {
      Object.assign(guideEl.style, {
        top: '0',
        bottom: '0',
        left: '0',
        width: '2px',
        marginLeft: '-1px'
      })
    }
    containerRef.value.appendChild(guideEl)
  }
  if (guidePosition !== null) applyGuide()
}

function removeGuide(): void {
  guideEl?.remove()
  guideEl = null
  guidePosition = null
}

function startDrag(e: MouseEvent): void {
  if (e.button !== 0) return
  const rect = currentRect()
  if (!rect) return
  isDragging.value = true
  ghostDrag.value = heavyPreview.value
  dragRect = rect
  latestX = e.clientX
  latestY = e.clientY
  if (ghostDrag.value) {
    guidePosition = clampBoundary(boundaryFromRatio(splitRatio.value, rect), rect)
    ensureGuide()
  }
  e.preventDefault()
}

function onMouseMove(e: MouseEvent): void {
  if (!isDragging.value) return
  latestX = e.clientX
  latestY = e.clientY
  if (ghostDrag.value) {
    const rect = currentRect()
    if (rect) {
      guidePosition = clampBoundary(pointerBoundary(latestX, latestY, rect), rect)
      applyGuide()
    }
    return
  }
  if (liveFrame) return
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0
    applyLiveRatio()
  })
}

function stopDrag(): void {
  if (!isDragging.value) return
  if (liveFrame) {
    cancelAnimationFrame(liveFrame)
    liveFrame = 0
    applyLiveRatio()
  }
  if (ghostDrag.value) {
    const rect = currentRect()
    if (rect && guidePosition !== null) {
      splitRatio.value = ratioFromBoundary(guidePosition, rect)
    }
  }
  isDragging.value = false
  ghostDrag.value = false
  removeGuide()
  dragRect = null
  void updateSettings({ splitRatio: Math.round(splitRatio.value) })
}

function nudge(delta: number): void {
  const rect = currentRect()
  // 方向键移动的是分隔条：预览区在前时，向预览方向移动会让编辑区变小。
  const effectiveDelta = previewFirst.value ? -delta : delta
  const next = splitRatio.value + effectiveDelta
  splitRatio.value = rect ? clampRatio(next, rect) : Math.max(20, Math.min(80, next))
  void updateSettings({ splitRatio: Math.round(splitRatio.value) })
}

function clampLocalRatio(): void {
  if (isDragging.value) return
  const rect = currentRect()
  if (!rect) return
  const next = clampRatio(splitRatio.value, rect)
  if (next !== splitRatio.value) splitRatio.value = next
}

watch(
  () => settings.value.splitRatio,
  (value) => {
    if (!isDragging.value) splitRatio.value = value
  }
)

// 拖拽需要跟随鼠标移出组件，因此监听挂在 window 上；组件卸载时必须移除，
// 否则每次进入分栏视图都会累积一组永不释放的监听器
onMounted(() => {
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', stopDrag)
  if (typeof ResizeObserver !== 'undefined' && containerRef.value) {
    containerObserver = new ResizeObserver(() => clampLocalRatio())
    containerObserver.observe(containerRef.value)
  }
  requestAnimationFrame(clampLocalRatio)
})

onUnmounted(() => {
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', stopDrag)
  containerObserver?.disconnect()
  if (liveFrame) cancelAnimationFrame(liveFrame)
  liveFrame = 0
  removeGuide()
})
</script>

<template>
  <div
    class="split-view"
    :class="{ vertical: isVertical }"
    ref="containerRef"
  >
    <div
      class="split-editor"
      :style="isVertical
        ? { height: splitRatio + '%', order: editorOrder }
        : { width: splitRatio + '%', order: editorOrder }"
    >
      <div class="split-editor-head">
        <span class="split-editor-caption">
          <span class="split-editor-dot"></span>
          <span class="split-editor-label">Markdown</span>
          <span class="split-editor-hint">源码</span>
        </span>
      </div>
      <div class="split-editor-body">
        <EditorPane :tab="tab" @update-content="(c: string) => emit('update-content', c)" />
      </div>
    </div>
    <div
      class="split-divider"
      role="separator"
      :style="{ order: 2 }"
      :aria-orientation="isVertical ? 'horizontal' : 'vertical'"
      :aria-label="isVertical ? '调整上下比例' : '调整左右比例'"
      tabindex="0"
      @mousedown="startDrag"
      @keydown.left.prevent="nudge(-2)"
      @keydown.right.prevent="nudge(2)"
      @keydown.up.prevent="nudge(-2)"
      @keydown.down.prevent="nudge(2)"
    >
      <div class="divider-handle"></div>
    </div>
    <div
      class="split-preview"
      :style="isVertical
        ? { height: (100 - splitRatio) + '%', order: previewOrder }
        : { width: (100 - splitRatio) + '%', order: previewOrder }"
    >
      <PreviewPane
        :content="tab.content"
        :file-category="tab.fileCategory"
        :file-path="tab.filePath"
        @update-content="(c: string) => emit('update-content', c)"
      />
    </div>
  </div>
</template>

<style scoped>
.split-view {
  display: flex;
  flex: 1;
  height: 100%;
  overflow: hidden;
  position: relative;
}

.split-drag-guide {
  position: absolute;
  z-index: 30;
  pointer-events: none;
  background: var(--el-color-primary);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--el-color-primary) 22%, transparent);
  will-change: transform;
}

.split-drag-guide:not(.vertical) {
  top: 0;
  bottom: 0;
  left: 0;
  width: 2px;
  margin-left: -1px;
}

.split-drag-guide.vertical {
  left: 0;
  right: 0;
  top: 0;
  height: 2px;
  margin-top: -1px;
}

.resize-guard {
  position: fixed;
  inset: 0;
  z-index: 20;
  cursor: col-resize;
}

.resize-guard.vertical {
  cursor: row-resize;
}

.split-view.vertical {
  flex-direction: column;
}

.split-editor {
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--md-editor-bg);
}

.split-editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: 0 0 auto;
  height: 38px;
  min-width: 0;
  padding: 0 clamp(10px, 2%, 18px);
  border-bottom: 1px solid var(--md-border);
  background: color-mix(in srgb, var(--md-editor-bg) 88%, var(--md-surface));
}

.split-editor-caption {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  letter-spacing: 0.08em;
}

.split-editor-dot {
  width: 5px;
  height: 5px;
  flex: 0 0 5px;
  border-radius: 50%;
  background: var(--el-color-primary);
}

.split-editor-label {
  color: var(--el-text-color-regular);
  font-weight: 600;
}

.split-editor-hint {
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--el-text-color-placeholder);
}

.split-editor-body {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* 分栏时让源码与预览使用同一套页边距，左右两栏的第一行处在同一视觉基线上 */
.split-editor :deep(.cm-content) {
  padding: 48px clamp(16px, 5%, 64px) 80px;
}

.split-view.vertical .split-editor {
  border-bottom: none;
}

.split-divider {
  position: relative;
  width: 7px;
  cursor: col-resize;
  background: var(--md-editor-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: background 0.15s;
}

.split-divider::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  background: var(--md-border);
  transform: translateX(-50%);
}

.split-view.vertical .split-divider {
  width: auto;
  height: 7px;
  cursor: row-resize;
}

.split-view.vertical .split-divider::before {
  top: 50%;
  right: 0;
  bottom: auto;
  left: 0;
  width: auto;
  height: 1px;
  transform: translateY(-50%);
}

.split-divider:hover,
.split-divider:active {
  background: var(--md-hover);
}

.split-divider:hover::before,
.split-divider:active::before {
  background: var(--el-color-primary);
}

.divider-handle {
  position: relative;
  z-index: 1;
  width: 4px;
  height: 36px;
  border: 1px solid var(--md-border);
  border-radius: 3px;
  background: var(--md-editor-bg);
}

.split-view.vertical .divider-handle {
  width: 36px;
  height: 4px;
}

.split-divider:hover .divider-handle {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary);
}

.split-preview {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>
