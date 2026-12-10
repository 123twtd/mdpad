<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import AppIcon from './AppIcon.vue'
import AiChatPane from './AiChatPane.vue'
import type { FloatingPanelState } from '../../../shared/types'
import {
  DOCK_EDITOR_MIN_WIDTH,
  DOCK_PANEL_MAX_WIDTH,
  DOCK_PANEL_MIN_WIDTH,
  FLOATING_PANEL_MAX_HEIGHT,
  FLOATING_PANEL_MAX_WIDTH,
  FLOATING_PANEL_MIN_HEIGHT,
  FLOATING_PANEL_MIN_WIDTH
} from '../../../shared/defaults'

type DockSide = 'left' | 'right' | 'top' | 'bottom'
type ResizeEdge = 'e' | 'w' | 's' | 'n' | 'ne' | 'nw' | 'se' | 'sw'

/**
 * 窗口内可停靠组件容器。
 *
 * 它不是独立的 BrowserWindow：悬浮时是 MdPad 窗口内的 absolute 浮层，
 * 停靠时是编辑区布局中的一列/一行，会真实挤压编辑区，而不是覆盖内容。
 * 内容层是 AI 对话窗口；容器自身只负责几何、停靠与动作。
 */
const props = withDefaults(
  defineProps<{
    panel: FloatingPanelState
    stackIndex?: number
  }>(),
  { stackIndex: 0 }
)

const emit = defineEmits<{
  update: [patch: Partial<Omit<FloatingPanelState, 'id'>>]
  close: []
  focus: []
}>()

const viewportWidth = ref(window.innerWidth)
const viewportHeight = ref(window.innerHeight)
const panelEl = ref<HTMLElement | null>(null)
const workspaceRect = ref({
  left: 0,
  top: 98,
  right: window.innerWidth,
  bottom: window.innerHeight - 24
})

const dragging = ref(false)
const resizing = ref(false)
const resizeEdge = ref<ResizeEdge>('se')
const dockTarget = ref<DockSide | null>(null)

const isDocked = computed(() => props.panel.docked && props.panel.dock !== 'none')

let dragStartX = 0
let dragStartY = 0
let dragPointerX = 0
let dragPointerY = 0
let dragBaseLeft = 0
let dragBaseTop = 0
let dragBaseWidth = 0
let dragBaseHeight = 0
let dragMoved = false

const live = reactive({
  x: 0,
  y: 0,
  width: 0,
  height: 0
})

let workspaceObserver: ResizeObserver | null = null
let workspaceMeasured = false
let workspaceResizeTimer: ReturnType<typeof setTimeout> | null = null
let dockResizeFromAvailable = 0
let dockResizeFromWidth = 0
let pointerFrame = 0
let pendingPointer: { x: number; y: number } | null = null

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 以屏幕上的真实矩形为拖动起点：props 可能晚一帧才更新，避免缩放瞬间跳位。 */
function captureGeometry(): void {
  const rect = panelEl.value?.getBoundingClientRect()
  dragBaseLeft = rect?.left ?? left.value
  dragBaseTop = rect?.top ?? top.value
  dragBaseWidth = rect?.width ?? props.panel.width
  dragBaseHeight = rect?.height ?? props.panel.height
}

const floatingWidth = computed(() =>
  props.panel.collapsed
    ? Math.min(280, props.panel.width)
    : resizing.value
      ? Math.max(FLOATING_PANEL_MIN_WIDTH, live.width)
      : Math.max(FLOATING_PANEL_MIN_WIDTH, props.panel.width)
)
const floatingHeight = computed(() =>
  props.panel.collapsed
    ? 44
    : resizing.value
      ? Math.max(FLOATING_PANEL_MIN_HEIGHT, live.height)
      : Math.max(FLOATING_PANEL_MIN_HEIGHT, props.panel.height)
)
const dockWidth = computed(() => (resizing.value ? live.width : props.panel.width))
const dockHeight = computed(() => (resizing.value ? live.height : props.panel.height))

/**
 * 停靠宽度不是“窗口的固定百分比”，而是按当前可用宽度求一组硬边界：
 * - 三栏都在：AI 至少 460，文档至少 420，避免任一侧被压成细条；
 * - 侧栏关闭：可用宽度变大，AI 上限跟着长，允许把 AI 拉成主界面；
 * - 窗口极窄：优先保 AI 可读，再让文档退让，但绝不低于 360。
 */
function dockBounds(): { min: number; max: number } {
  const available = workspaceRect.value.right - workspaceRect.value.left
  if (available <= 0) return { min: FLOATING_PANEL_MIN_WIDTH, max: FLOATING_PANEL_MAX_WIDTH }
  const min = Math.min(DOCK_PANEL_MIN_WIDTH, Math.max(FLOATING_PANEL_MIN_WIDTH, available - DOCK_EDITOR_MIN_WIDTH))
  const editorMin = Math.min(560, Math.max(DOCK_EDITOR_MIN_WIDTH, available * 0.34))
  const max = Math.max(min, Math.min(DOCK_PANEL_MAX_WIDTH, available - editorMin))
  return { min, max }
}

const effectiveDockWidth = computed(() => {
  const { min, max } = dockBounds()
  return clamp(dockWidth.value, min, max)
})
const effectiveDockHeight = computed(() => {
  const available = workspaceRect.value.bottom - workspaceRect.value.top
  if (available <= 0) return dockHeight.value
  return Math.min(dockHeight.value, Math.max(220, available - 220))
})
const maxLeft = computed(() => Math.max(12, viewportWidth.value - floatingWidth.value - 12))
const maxTop = computed(() => Math.max(98, viewportHeight.value - floatingHeight.value - 24))

const left = computed(() => {
  if ((dragging.value || resizing.value) && !isDocked.value) return live.x
  if (!isDocked.value && props.panel.dock === 'left') return 12
  if (!isDocked.value && props.panel.dock === 'right') {
    return Math.max(12, viewportWidth.value - floatingWidth.value - 12)
  }
  return clamp(props.panel.x, 12, maxLeft.value)
})

const top = computed(() => {
  if ((dragging.value || resizing.value) && !isDocked.value) return live.y
  return clamp(props.panel.y, 98, maxTop.value)
})

const panelStyle = computed(() => {
  if (isDocked.value) {
    if (props.panel.dock === 'left' || props.panel.dock === 'right') {
      return { width: `${effectiveDockWidth.value}px`, height: '100%' }
    }
    return { width: '100%', height: `${effectiveDockHeight.value}px` }
  }

  // left/top 固定为 0，实际位置走 transform，拖动时只触发合成层，不触发布局。
  return {
    left: '0px',
    top: '0px',
    width: `${floatingWidth.value}px`,
    height: `${floatingHeight.value}px`,
    transform: `translate3d(${left.value}px, ${top.value}px, 0)`,
    zIndex: 55 + (props.stackIndex ?? 0)
  }
})

const dockLabel = computed(() => {
  if (isDocked.value) {
    if (props.panel.dock === 'left') return '停靠左侧'
    if (props.panel.dock === 'right') return '停靠右侧'
    if (props.panel.dock === 'top') return '停靠顶部'
    return '停靠底部'
  }
  if (props.panel.dock === 'left') return '吸附左侧'
  if (props.panel.dock === 'right') return '吸附右侧'
  return '自由悬浮'
})

const targetLabel = computed(() => {
  if (dockTarget.value === 'left') return '停靠到左侧'
  if (dockTarget.value === 'right') return '停靠到右侧'
  if (dockTarget.value === 'top') return '停靠到顶部'
  return '停靠到底部'
})

const dockPreviewStyle = computed(() => {
  if (!dockTarget.value) return {}
  const rect = workspaceRect.value
  if (dockTarget.value === 'left' || dockTarget.value === 'right') {
    return {
      left: dockTarget.value === 'left' ? `${rect.left}px` : `${rect.right - effectiveDockWidth.value}px`,
      top: `${rect.top}px`,
      width: `${effectiveDockWidth.value}px`,
      height: `${rect.bottom - rect.top}px`
    }
  }
  return {
    left: `${rect.left}px`,
    top: dockTarget.value === 'top' ? `${rect.top}px` : `${rect.bottom - effectiveDockHeight.value}px`,
    width: `${rect.right - rect.left}px`,
    height: `${effectiveDockHeight.value}px`
  }
})

function syncViewport(): void {
  viewportWidth.value = window.innerWidth
  viewportHeight.value = window.innerHeight
  syncWorkspaceRect()
  if (!dragging.value && !resizing.value && !isDocked.value) {
    const clampedX = clamp(props.panel.x, 12, maxLeft.value)
    const clampedY = clamp(props.panel.y, 98, maxTop.value)
    if (clampedX !== props.panel.x || clampedY !== props.panel.y) {
      emit('update', { x: clampedX, y: clampedY })
    }
  }
}

function syncWorkspaceRect(): void {
  const shell = document.querySelector('.workspace-shell') as HTMLElement | null
  const rect = shell?.getBoundingClientRect()
  const next = rect && rect.width > 0 && rect.height > 0
    ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    : { left: 0, top: 98, right: window.innerWidth, bottom: window.innerHeight - 24 }
  const prevAvailable = workspaceRect.value.right - workspaceRect.value.left
  const nextAvailable = next.right - next.left
  const hadMeasurement = workspaceMeasured
  workspaceMeasured = true
  workspaceRect.value = next

  // 侧栏开合 / 窗口缩放会改变可用宽度：停靠面板按原比例跟随，
  // 避免“三栏时被压到 460，关掉侧栏后仍停在 460”的假主界面。
  // 侧栏有 240ms 过渡，必须等布局稳定后只结算一次；逐帧缩放会因回包延迟停在半路。
  if (
    hadMeasurement &&
    isDocked.value &&
    !resizing.value &&
    !dragging.value &&
    prevAvailable > 0 &&
    Math.abs(nextAvailable - prevAvailable) > 12
  ) {
    if (!workspaceResizeTimer) {
      dockResizeFromAvailable = prevAvailable
      dockResizeFromWidth = effectiveDockWidth.value
    }
    if (workspaceResizeTimer) clearTimeout(workspaceResizeTimer)
    workspaceResizeTimer = setTimeout(() => {
      workspaceResizeTimer = null
      const shellRect = document.querySelector('.workspace-shell')?.getBoundingClientRect()
      const available = shellRect?.width || workspaceRect.value.right - workspaceRect.value.left
      if (!isDocked.value || resizing.value || dragging.value || dockResizeFromAvailable <= 0) return
      const { min, max } = dockBounds()
      const target = Math.round(
        clamp(dockResizeFromWidth * (available / dockResizeFromAvailable), min, max)
      )
      if (Math.abs(target - props.panel.width) >= 8) emit('update', { width: target })
    }, 320)
  }
}

/** 指针靠近编辑区任一边缘时返回目标停靠边；四边都支持。 */
function dockSideAt(clientX: number, clientY: number): DockSide | null {
  const rect = workspaceRect.value
  const edge = 26
  const candidates: Array<{ side: DockSide; distance: number }> = [
    { side: 'left', distance: Math.min(Math.abs(clientX - rect.left), Math.max(0, clientX)) },
    { side: 'right', distance: Math.abs(clientX - rect.right) },
    { side: 'top', distance: Math.min(Math.abs(clientY - rect.top), Math.max(0, clientY)) },
    { side: 'bottom', distance: Math.min(Math.abs(clientY - rect.bottom), Math.max(0, viewportHeight.value - clientY)) }
  ]
  const hit = candidates
    .filter((item) => item.distance <= edge)
    .sort((a, b) => a.distance - b.distance)[0]
  return hit?.side ?? null
}

/**
 * 停靠态标题行本身就贴着工作区上沿，纯水平拖出时指针仍会命中 top 边缘。
 * 因此边缘命中还必须伴随对应方向的真实位移，否则按“拖出浮窗”处理。
 */
function dragDockSideAt(clientX: number, clientY: number): DockSide | null {
  const side = dockSideAt(clientX, clientY)
  if (!side) return null
  const dx = clientX - dragStartX
  const dy = clientY - dragStartY
  if ((side === 'left' || side === 'right') && Math.abs(dx) < 48) return null
  if ((side === 'top' || side === 'bottom') && Math.abs(dy) < 48) return null
  return side
}

function onWindowPointerMove(event: PointerEvent): void {
  if (!dragging.value && !resizing.value) return
  pendingPointer = { x: event.clientX, y: event.clientY }
  if (pointerFrame) return
  pointerFrame = requestAnimationFrame(() => {
    pointerFrame = 0
    const pointer = pendingPointer
    pendingPointer = null
    if (pointer) applyPointerPosition(pointer.x, pointer.y)
  })
}

function applyPointerPosition(clientX: number, clientY: number): void {
  if (!dragging.value && !resizing.value) return
  const dx = clientX - dragPointerX
  const dy = clientY - dragPointerY
  if (Math.abs(dx) + Math.abs(dy) > 2) dragMoved = true

  if (dragging.value) {
    dockTarget.value = dragDockSideAt(clientX, clientY)
    if (!isDocked.value) {
      live.x = clamp(dragBaseLeft + dx, 12, maxLeft.value)
      live.y = clamp(dragBaseTop + dy, 98, maxTop.value)
    }
    return
  }

  if (resizing.value) {
    if (isDocked.value) {
      const { min, max } = dockBounds()
      if (props.panel.dock === 'left') {
        live.width = clamp(dragBaseWidth + dx, min, max)
      } else if (props.panel.dock === 'right') {
        live.width = clamp(dragBaseWidth - dx, min, max)
      } else if (props.panel.dock === 'top') {
        live.height = clamp(dragBaseHeight + dy, FLOATING_PANEL_MIN_HEIGHT, dockMaxHeight())
      } else if (props.panel.dock === 'bottom') {
        live.height = clamp(dragBaseHeight - dy, FLOATING_PANEL_MIN_HEIGHT, dockMaxHeight())
      }
      return
    }

    const edge = resizeEdge.value
    const west = edge.includes('w')
    const east = edge.includes('e')
    const north = edge.includes('n')
    const south = edge.includes('s')
    const maxWidth = Math.min(
      FLOATING_PANEL_MAX_WIDTH,
      west
        ? Math.max(FLOATING_PANEL_MIN_WIDTH, dragBaseLeft + dragBaseWidth - 12)
        : Math.max(FLOATING_PANEL_MIN_WIDTH, viewportWidth.value - dragBaseLeft - 12)
    )
    const maxHeight = Math.min(
      FLOATING_PANEL_MAX_HEIGHT,
      north
        ? Math.max(FLOATING_PANEL_MIN_HEIGHT, dragBaseTop + dragBaseHeight - 98)
        : Math.max(FLOATING_PANEL_MIN_HEIGHT, viewportHeight.value - dragBaseTop - 64)
    )

    if (east || west) {
      const rawWidth = east ? dragBaseWidth + dx : dragBaseWidth - dx
      live.width = clamp(rawWidth, FLOATING_PANEL_MIN_WIDTH, maxWidth)
      live.x = west ? dragBaseLeft + (dragBaseWidth - live.width) : dragBaseLeft
    }
    if (north || south) {
      const rawHeight = south ? dragBaseHeight + dy : dragBaseHeight - dy
      live.height = clamp(rawHeight, FLOATING_PANEL_MIN_HEIGHT, maxHeight)
      live.y = north ? dragBaseTop + (dragBaseHeight - live.height) : dragBaseTop
    }
  }
}

function expandedDockWidth(): number {
  const available = workspaceRect.value.right - workspaceRect.value.left
  const { max } = dockBounds()
  return Math.round(Math.min(max, Math.max(720, available * 0.62)))
}

/** 拖拽分隔条仍是自由调整；双击则在“辅栏宽度 / 主栏宽度”之间切换。 */
function toggleDockedWidth(): void {
  if (props.panel.dock !== 'left' && props.panel.dock !== 'right') return
  const { min } = dockBounds()
  const expanded = expandedDockWidth()
  const next = effectiveDockWidth.value >= expanded * 0.86 ? min : expanded
  if (next !== props.panel.width) emit('update', { width: next })
}

function dockMaxHeight(): number {
  return Math.min(FLOATING_PANEL_MAX_HEIGHT, Math.max(FLOATING_PANEL_MIN_HEIGHT, viewportHeight.value * 0.6))
}

function beginDrag(event: PointerEvent): void {
  if (event.button !== 0) return
  if ((event.target as HTMLElement).closest('button')) return
  if (pointerFrame) {
    cancelAnimationFrame(pointerFrame)
    pointerFrame = 0
  }
  pendingPointer = null

  try {
    ;(event.currentTarget as HTMLElement | null)?.setPointerCapture(event.pointerId)
  } catch {
    // 合成事件（自动化测试）没有活动指针，捕获失败不影响后续 window 监听
  }

  emit('focus')
  dragStartX = event.clientX
  dragStartY = event.clientY
  dragPointerX = event.clientX
  dragPointerY = event.clientY
  captureGeometry()
  live.x = dragBaseLeft
  live.y = dragBaseTop
  live.width = dragBaseWidth
  live.height = dragBaseHeight
  dragMoved = false
  dockTarget.value = null
  dragging.value = true
  event.preventDefault()
}

function beginResize(event: PointerEvent, edge: ResizeEdge = 'se'): void {
  if (event.button !== 0 || props.panel.collapsed || isDocked.value) return
  resizeEdge.value = edge
  if (pointerFrame) {
    cancelAnimationFrame(pointerFrame)
    pointerFrame = 0
  }
  pendingPointer = null
  try {
    ;(event.currentTarget as HTMLElement | null)?.setPointerCapture(event.pointerId)
  } catch {
    // 合成事件没有活动指针；真实指针会走捕获
  }
  emit('focus')
  dragPointerX = event.clientX
  dragPointerY = event.clientY
  captureGeometry()
  live.x = dragBaseLeft
  live.y = dragBaseTop
  live.width = dragBaseWidth
  live.height = dragBaseHeight
  dragMoved = false
  resizing.value = true
  event.preventDefault()
}

function beginDockResize(event: PointerEvent): void {
  if (event.button !== 0 || !isDocked.value) return
  if (pointerFrame) {
    cancelAnimationFrame(pointerFrame)
    pointerFrame = 0
  }
  pendingPointer = null
  try {
    ;(event.currentTarget as HTMLElement | null)?.setPointerCapture(event.pointerId)
  } catch {
    // 合成事件没有活动指针；真实指针会走捕获
  }
  emit('focus')
  dragPointerX = event.clientX
  dragPointerY = event.clientY
  captureGeometry()
  live.width = dragBaseWidth
  live.height = dragBaseHeight
  dragMoved = false
  resizing.value = true
  event.preventDefault()
}

function endPointerAction(event: PointerEvent): void {
  if (pointerFrame) {
    cancelAnimationFrame(pointerFrame)
    pointerFrame = 0
  }
  pendingPointer = null
  applyPointerPosition(event.clientX, event.clientY)

  if (dragging.value) {
    dragging.value = false
    if (dragMoved) {
      const target = dockTarget.value
      if (target) {
        emit('update', { dock: target, docked: true, collapsed: false })
      } else if (isDocked.value) {
        // 停靠态拖离边缘足够远：转为悬浮，避免只能靠按钮取消停靠。
        const moved = Math.abs(event.clientX - dragStartX) + Math.abs(event.clientY - dragStartY)
        if (moved > 40) {
          const nextX = clamp(event.clientX - props.panel.width / 2, 12, maxLeft.value)
          const nextY = clamp(event.clientY - 22, 98, maxTop.value)
          emit('update', { dock: 'none', docked: false, collapsed: false, x: nextX, y: nextY })
        }
      } else {
        emit('update', { x: live.x, y: live.y, dock: 'none', docked: false })
      }
    }
    dockTarget.value = null
    return
  }

  if (resizing.value) {
    resizing.value = false
    if (isDocked.value) {
      if (props.panel.dock === 'left' || props.panel.dock === 'right') {
        emit('update', { width: live.width })
      } else {
        emit('update', { height: live.height })
      }
      return
    }
    const nextX = clamp(live.x, 12, Math.max(12, viewportWidth.value - live.width - 12))
    emit('update', {
      x: nextX,
      y: live.y,
      width: live.width,
      height: live.height
    })
  }
}

function toggleCollapse(): void {
  emit('update', { collapsed: !props.panel.collapsed })
}

function floatPanel(): void {
  if (!isDocked.value) return
  const rect = panelEl.value?.getBoundingClientRect()
  const nextX = clamp(
    (rect?.left ?? 12) + (props.panel.dock === 'right' ? -24 : 24),
    12,
    maxLeft.value
  )
  const nextY = clamp((rect?.top ?? 98) + 24, 98, maxTop.value)
  emit('update', { dock: 'none', docked: false, collapsed: false, x: nextX, y: nextY })
}

function close(): void {
  emit('close')
}

onMounted(() => {
  syncWorkspaceRect()
  window.addEventListener('resize', syncViewport)
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerup', endPointerAction)
  window.addEventListener('pointercancel', endPointerAction)
  const shell = document.querySelector('.workspace-shell') as HTMLElement | null
  if (shell && typeof ResizeObserver !== 'undefined') {
    workspaceObserver = new ResizeObserver(() => syncWorkspaceRect())
    workspaceObserver.observe(shell)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', syncViewport)
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', endPointerAction)
  window.removeEventListener('pointercancel', endPointerAction)
  workspaceObserver?.disconnect()
  if (workspaceResizeTimer) clearTimeout(workspaceResizeTimer)
  workspaceResizeTimer = null
  if (pointerFrame) cancelAnimationFrame(pointerFrame)
  pointerFrame = 0
  pendingPointer = null
})
</script>

<template>
  <aside
    ref="panelEl"
    class="floating-panel"
    :class="[
      {
        collapsed: panel.collapsed && !isDocked,
        dragging,
        resizing,
        docked: isDocked
      },
      isDocked ? `dock-${panel.dock}` : ''
    ]"
    :style="panelStyle"
    :aria-label="`AI 对话窗口：${dockLabel}`"
    @pointerdown="emit('focus')"
  >
    <header v-if="!isDocked" class="fp-header" title="拖动标题栏移动窗口" @pointerdown="beginDrag">
      <span class="fp-mark"><AppIcon name="message" :size="15" :stroke-width="1.8" /></span>
      <span class="fp-heading">
        <strong>AI 对话</strong>
        <small>{{ dockLabel }}</small>
      </span>
      <span class="fp-actions">
        <button
          v-if="!isDocked"
          class="fp-action"
          type="button"
          :title="panel.collapsed ? '展开组件' : '收起组件'"
          :aria-label="panel.collapsed ? '展开组件' : '收起组件'"
          @pointerdown.stop
          @click.stop="toggleCollapse"
        >
          <AppIcon :name="panel.collapsed ? 'chevron-up' : 'chevron-down'" :size="14" :stroke-width="2" />
        </button>
        <button
          v-else
          class="fp-action"
          type="button"
          title="转为悬浮"
          aria-label="转为悬浮"
          @pointerdown.stop
          @click.stop="floatPanel"
        >
          <AppIcon name="external" :size="14" :stroke-width="1.8" />
        </button>
        <button class="fp-action fp-close" type="button" title="关闭 AI 对话" aria-label="关闭 AI 对话" @pointerdown.stop @click.stop="close">
          <AppIcon name="close" :size="14" :stroke-width="2" />
        </button>
      </span>
    </header>

    <div class="fp-body" :inert="panel.collapsed && !isDocked">
      <div class="fp-ambient" aria-hidden="true"></div>
      <AiChatPane
        :docked="isDocked"
        @float-panel="floatPanel"
        @close-panel="close"
        @dock-drag="beginDrag"
      />
    </div>

    <template v-if="!panel.collapsed && !isDocked">
      <span class="fp-resize fp-resize-e" title="拖动右边缘调整宽度" @pointerdown.stop="beginResize($event, 'e')"></span>
      <span class="fp-resize fp-resize-w" title="拖动左边缘调整宽度" @pointerdown.stop="beginResize($event, 'w')"></span>
      <span class="fp-resize fp-resize-s" title="拖动下边缘调整高度" @pointerdown.stop="beginResize($event, 's')"></span>
      <span class="fp-resize fp-resize-se" title="拖动右下角调整宽高" @pointerdown.stop="beginResize($event, 'se')"></span>
      <span class="fp-resize fp-resize-sw" title="拖动左下角调整宽高" @pointerdown.stop="beginResize($event, 'sw')"></span>
    </template>
    <span
      v-if="isDocked"
      class="fp-dock-splitter"
      :class="`split-${panel.dock}`"
      title="拖动调整宽度；双击切换主栏 / 辅栏宽度"
      @pointerdown.stop="beginDockResize"
      @dblclick.stop="toggleDockedWidth"
    ></span>
  </aside>

  <Teleport to=".app-container">
    <div
      v-if="dockTarget"
      class="fp-dock-preview"
      :class="`dock-${dockTarget}`"
      :style="dockPreviewStyle"
      aria-hidden="true"
    >
      <span>{{ targetLabel }}</span>
    </div>
  </Teleport>
</template>

<style scoped>
.floating-panel {
  position: absolute;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--md-border) 82%, transparent);
  border-radius: 16px;
  background:
    linear-gradient(145deg, color-mix(in srgb, var(--md-surface) 96%, transparent), color-mix(in srgb, var(--md-surface) 88%, var(--md-soft-bg))),
    var(--md-surface);
  box-shadow:
    0 22px 64px rgba(15, 23, 42, 0.18),
    0 4px 14px rgba(15, 23, 42, 0.08),
    inset 0 1px 0 rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(18px) saturate(130%);
  transition:
    width 0.3s cubic-bezier(0.33, 0, 0.2, 1),
    height 0.3s cubic-bezier(0.33, 0, 0.2, 1),
    border-radius 0.2s ease,
    box-shadow 0.18s ease,
    border-color 0.18s ease;
  animation: fp-fade 0.2s ease;
  will-change: transform;
}

.dark .floating-panel {
  box-shadow:
    0 24px 70px rgba(0, 0, 0, 0.5),
    0 4px 14px rgba(0, 0, 0, 0.28),
    inset 0 1px 0 rgba(255, 255, 255, 0.04);
}

.floating-panel.dragging,
.floating-panel.resizing {
  transition: none;
  box-shadow:
    0 30px 80px rgba(15, 23, 42, 0.24),
    0 8px 20px rgba(15, 23, 42, 0.12);
}

.floating-panel.docked {
  position: relative;
  left: auto;
  top: auto;
  z-index: auto;
  flex: 0 0 auto;
  min-width: 0;
  min-height: 0;
  overflow: visible;
  border-radius: 0;
  box-shadow: none;
  backdrop-filter: none;
  animation: none;
  transition:
    width 0.26s cubic-bezier(0.22, 0.8, 0.24, 1),
    height 0.26s cubic-bezier(0.22, 0.8, 0.24, 1),
    border-radius 0.2s ease;
}

.floating-panel.docked.resizing {
  transition: none;
}

.floating-panel.docked.dock-left {
  border-left: 0;
}

.floating-panel.docked.dock-right {
  border-right: 0;
}

.floating-panel.docked.dock-top {
  border-top: 0;
}

.floating-panel.docked.dock-bottom {
  border-bottom: 0;
}

.floating-panel.collapsed {
  min-height: 0;
  border-radius: 14px;
}

.floating-panel.collapsed .fp-body {
  pointer-events: none;
}

.fp-header {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 0 0 44px;
  min-width: 0;
  padding: 0 9px 0 11px;
  cursor: grab;
  user-select: none;
  touch-action: none;
  border-bottom: 1px solid color-mix(in srgb, var(--md-border) 70%, transparent);
  background: color-mix(in srgb, var(--md-soft-bg) 54%, transparent);
}

.floating-panel.dragging .fp-header {
  cursor: grabbing;
}

.fp-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
  border: 1px solid var(--el-color-primary-light-8);
  border-radius: 8px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}

.fp-heading {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.fp-heading strong {
  overflow: hidden;
  color: var(--el-text-color-primary);
  font-size: 12.5px;
  font-weight: 650;
  letter-spacing: -0.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fp-heading small {
  overflow: hidden;
  color: var(--el-text-color-placeholder);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fp-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
}

.fp-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 27px;
  height: 27px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  transition: background 0.14s, color 0.14s;
}

.fp-action:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.fp-close:hover {
  background: color-mix(in srgb, var(--el-color-danger) 12%, transparent);
  color: var(--el-color-danger);
}

.fp-body {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
}

.fp-ambient {
  position: absolute;
  inset: -40% -20% auto;
  height: 70%;
  pointer-events: none;
  background:
    radial-gradient(circle at 28% 42%, color-mix(in srgb, var(--el-color-primary) 16%, transparent), transparent 58%),
    radial-gradient(circle at 78% 18%, color-mix(in srgb, var(--el-color-primary-light-5) 12%, transparent), transparent 54%);
  filter: blur(18px);
  opacity: 0.75;
}

.fp-empty {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  flex: 1;
  flex-direction: column;
  justify-content: center;
  padding: 22px 24px 16px;
  text-align: center;
}

.fp-orbit {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 66px;
  height: 66px;
  margin-bottom: 15px;
}

.fp-orbit-ring {
  position: absolute;
  inset: 0;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 30%, transparent);
  border-radius: 50%;
  animation: fp-orbit 8s linear infinite;
}

.fp-orbit-ring::after {
  position: absolute;
  top: 7px;
  right: 7px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--el-color-primary);
  box-shadow: 0 0 10px color-mix(in srgb, var(--el-color-primary) 56%, transparent);
  content: '';
}

.fp-orbit-core {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border: 1px solid var(--el-color-primary-light-7);
  border-radius: 12px;
  background: color-mix(in srgb, var(--md-surface) 78%, var(--el-color-primary-light-9));
  color: var(--el-color-primary);
  box-shadow: 0 8px 22px color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}

.fp-empty-title {
  color: var(--el-text-color-primary);
  font-size: 15px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.fp-empty-desc {
  max-width: 278px;
  margin-top: 7px;
  color: var(--el-text-color-secondary);
  font-size: 11.5px;
  line-height: 1.7;
}

.fp-slots {
  display: flex;
  gap: 5px;
  margin-top: 15px;
}

.fp-slots span {
  padding: 3px 8px;
  border: 1px solid color-mix(in srgb, var(--md-border) 80%, transparent);
  border-radius: 999px;
  color: var(--el-text-color-placeholder);
  font-size: 10.5px;
  line-height: 1.4;
  background: color-mix(in srgb, var(--md-surface) 65%, transparent);
}

.fp-empty-hint {
  margin-top: 11px;
  color: var(--el-text-color-placeholder);
  font-size: 10.5px;
  line-height: 1.5;
}

.fp-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 0 0 31px;
  padding: 0 13px;
  border-top: 1px solid color-mix(in srgb, var(--md-border) 65%, transparent);
  color: var(--el-text-color-placeholder);
  font-size: 10px;
  letter-spacing: 0.01em;
}

.fp-presence {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.fp-presence i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--el-color-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}

.fp-resize {
  position: absolute;
  z-index: 5;
  touch-action: none;
}
.fp-resize-e,
.fp-resize-w {
  top: 8px;
  bottom: 14px;
  width: 7px;
  cursor: ew-resize;
}
.fp-resize-e { right: 0; }
.fp-resize-w { left: 0; }
.fp-resize-s {
  right: 14px;
  bottom: 0;
  left: 14px;
  height: 7px;
  cursor: ns-resize;
}
.fp-resize-se,
.fp-resize-sw {
  bottom: 0;
  width: 14px;
  height: 14px;
  cursor: nwse-resize;
}
.fp-resize-se { right: 0; }
.fp-resize-sw { left: 0; cursor: nesw-resize; }

.fp-dock-splitter {
  position: absolute;
  z-index: 4;
  touch-action: none;
}

.fp-dock-splitter.split-left {
  top: 0;
  right: -3px;
  bottom: 0;
  width: 7px;
  cursor: ew-resize;
}

.fp-dock-splitter.split-right {
  top: 0;
  bottom: 0;
  left: -3px;
  width: 7px;
  cursor: ew-resize;
}

.fp-dock-splitter.split-top {
  right: 0;
  bottom: -3px;
  left: 0;
  height: 7px;
  cursor: ns-resize;
}

.fp-dock-splitter.split-bottom {
  top: -3px;
  right: 0;
  left: 0;
  height: 7px;
  cursor: ns-resize;
}

.fp-dock-splitter::before {
  position: absolute;
  border-radius: 999px;
  background: color-mix(in srgb, var(--el-color-primary) 42%, transparent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--md-surface) 88%, transparent);
  opacity: 0.6;
  content: '';
  transition: opacity 0.14s ease, background 0.14s ease;
}

.fp-dock-splitter:hover::before {
  background: var(--el-color-primary);
  opacity: 1;
}

.fp-dock-splitter.split-left::before,
.fp-dock-splitter.split-right::before {
  top: 50%;
  left: 50%;
  width: 4px;
  height: 38px;
  transform: translate(-50%, -50%);
}

.fp-dock-splitter.split-top::before,
.fp-dock-splitter.split-bottom::before {
  top: 50%;
  left: 50%;
  width: 38px;
  height: 4px;
  transform: translate(-50%, -50%);
}

.fp-dock-splitter::after {
  position: absolute;
  background: color-mix(in srgb, var(--el-color-primary) 20%, transparent);
  border-radius: 2px;
  content: '';
  opacity: 0;
  transition: opacity 0.14s ease;
}

.fp-dock-splitter:hover::after {
  opacity: 1;
}

.fp-dock-splitter.split-left::after,
.fp-dock-splitter.split-right::after {
  top: 0;
  bottom: 0;
  width: 2px;
}

.fp-dock-splitter.split-top::after,
.fp-dock-splitter.split-bottom::after {
  right: 0;
  left: 0;
  height: 2px;
}

.fp-dock-splitter.split-left::after { right: 0; }
.fp-dock-splitter.split-right::after { left: 0; }
.fp-dock-splitter.split-top::after { bottom: 0; }
.fp-dock-splitter.split-bottom::after { top: 0; }

.fp-dock-preview {
  position: absolute;
  z-index: 60;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  border: 1px dashed color-mix(in srgb, var(--el-color-primary) 55%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 8%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--el-color-primary) 16%, transparent);
  pointer-events: none;
  border-radius: 8px;
  animation: fp-preview 0.14s ease;
}

.fp-dock-preview.dock-left,
.fp-dock-preview.dock-right {
  align-items: center;
}

.fp-dock-preview.dock-top,
.fp-dock-preview.dock-bottom {
  align-items: flex-start;
}

.fp-dock-preview span {
  padding: 4px 9px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 30%, transparent);
  border-radius: 999px;
  background: var(--md-surface);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.12);
  color: var(--el-color-primary);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.fp-dock-preview.dock-left span { margin-left: 10px; }
.fp-dock-preview.dock-right span { margin-right: 10px; }
.fp-dock-preview.dock-top span,
.fp-dock-preview.dock-bottom span { margin-top: 10px; }

@keyframes fp-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes fp-preview {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes fp-orbit {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .floating-panel,
  .fp-orbit-ring,
  .fp-dock-preview {
    animation: none;
    transition: none;
  }
}
</style>
