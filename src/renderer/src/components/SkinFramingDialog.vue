<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { SkinLayer, SkinLayerFraming } from '../../../shared/types'

/**
 * 前景取景：一个独立的裁剪窗口。
 *
 * 舞台上完整显示素材，选框代表"主窗口看到的那一块"，比例锁死为主窗口宽高比；
 * 选框可以拖到素材外面 —— 窗外那部分在主窗口里就是透明的（和极简皮肤一样）。
 * 只有按「确认」才写回设置，取消不动任何东西。
 */

type Crop = { x: number; y: number; w: number; h: number }
type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

const props = defineProps<{
  visible: boolean
  assets: Record<string, string>
  layer: SkinLayer | null
  value: SkinLayerFraming | null
  aspect: number
  wallpaper: string | null
}>()

const emit = defineEmits<{
  'update:visible': [value: boolean]
  save: [value: SkinLayerFraming | null]
}>()

const stage = ref<HTMLElement | null>(null)
const stageBox = ref({ w: 0, h: 0 })
const artNatural = ref({ w: 0, h: 0 })
const draft = ref<SkinLayerFraming | null>(null)
/** 素材小于窗口（size < 100%）时，舞台里的素材也跟着缩小，保证"窗口框"始终完整可见 */
const baseScale = ref(1)
const resetting = ref(false)
let observer: ResizeObserver | null = null

const ASPECT = computed(() => (props.aspect > 0.2 ? props.aspect : 16 / 10))

/** 素材在舞台里只占 70%，四周留出可以框到"素材外面"的余量 */
const fit = computed<{ w: number; h: number; ox: number; oy: number } | null>(() => {
  const { w: pw, h: ph } = stageBox.value
  const { w: aw, h: ah } = artNatural.value
  if (!pw || !ph || !aw || !ah) return null
  const s = Math.min((pw * 0.7) / aw, (ph * 0.7) / ah) * baseScale.value
  return { w: aw * s, h: ah * s, ox: (pw - aw * s) / 2, oy: (ph - ah * s) / 2 }
})

const artStyle = computed<Record<string, string>>(() => {
  const target = props.layer
  const url = target ? props.assets[target.asset] : ''
  const box = fit.value
  if (!target || !url || !box) return {} as Record<string, string>
  return {
    left: `${box.ox}px`,
    top: `${box.oy}px`,
    width: `${box.w}px`,
    height: `${box.h}px`,
    backgroundImage: `url("${url}")`
  }
})

function parsePercent(size: string): number {
  const match = /^(\d+(?:\.\d+)?)%/.exec(size.trim())
  return match ? Number(match[1]) : 100
}

function parsePosition(position: string): { x: number; y: number } {
  // 只认百分比；px / 关键字定位（如 bottom -170px）在取景弹窗里没有可靠反推，
  // 直接回落居中，避免把 -170 当成 -170% 把选框推到画布外。
  const numbers = position.match(/-?\d+(?:\.\d+)?%/g)
  if (!numbers || numbers.length < 2) return { x: 50, y: 50 }
  return { x: parseFloat(numbers[0]), y: parseFloat(numbers[1]) }
}

function round(value: number): number {
  return Math.round(Math.min(4000, Math.max(-4000, value)) * 10) / 10
}

/** 由 size / position 反推选框（CSS 语义：offset = p × (容器 − 素材)） */
const crop = computed<Crop | null>(() => {
  const box = fit.value
  const value = draft.value
  if (!box || !value) return null
  const size = Math.max(50, Math.min(600, parsePercent(value.size)))
  const p = parsePosition(value.position)
  const w = box.w / (size / 100)
  const h = w / ASPECT.value
  const x = box.ox + (p.x / 100) * (box.w - w)
  const y = box.oy + (p.y / 100) * (box.h - h)
  return { x, y, w, h }
})

function clampCrop(rect: Crop): Crop {
  const box = fit.value
  if (!box) return rect
  const maxW = Math.min(stageBox.value.w, box.w * 2)
  const w = Math.min(maxW, Math.max(box.w / 4, rect.w))
  const h = w / ASPECT.value
  const x = Math.min(Math.max(0, rect.x), Math.max(0, stageBox.value.w - w))
  const y = Math.min(Math.max(0, rect.y), Math.max(0, stageBox.value.h - h))
  return { x, y, w, h }
}

/** 选框 → size / position，允许 size < 100%（铺满窗口时会缩到窗口外） */
function commit(rect: Crop): void {
  const box = fit.value
  if (!box) return
  const next = clampCrop(rect)
  const zoom = box.w / next.w
  const px = Math.abs(box.w - next.w) < 1 ? 50 : (next.x - box.ox) / (box.w - next.w) * 100
  const py = Math.abs(box.h - next.h) < 1 ? 50 : (next.y - box.oy) / (box.h - next.h) * 100
  draft.value = { size: `${round(zoom * 100)}% auto`, position: `${round(px)}% ${round(py)}%` }
  resetting.value = false
}

function measure(): void {
  const el = stage.value
  if (!el) return
  const next = { w: el.clientWidth, h: el.clientHeight }
  if (next.w && next.h && (next.w !== stageBox.value.w || next.h !== stageBox.value.h)) {
    stageBox.value = next
  }
}

async function loadArt(): Promise<void> {
  const layer = props.layer
  const url = layer ? props.assets[layer.asset] : ''
  if (!url) {
    artNatural.value = { w: 0, h: 0 }
    return
  }
  const image = new Image()
  image.src = url
  try {
    await image.decode()
  } catch {
    /* 素材读不出来就按 1:1 走，裁剪仍可用 */
  }
  artNatural.value = { w: image.naturalWidth || 1, h: image.naturalHeight || 1 }
  await nextTick()
  measure()
}

function init(): void {
  const layer = props.layer
  if (!layer) {
    draft.value = null
    return
  }
  draft.value = props.value
    ? { size: props.value.size, position: props.value.position }
    : { size: layer.size, position: layer.position }
  // 素材比窗口还小时（size < 100%），舞台里的素材按同比例缩小，
  // 否则"窗口框"会大过舞台，把手跑到画布外抓不到。
  baseScale.value = Math.min(1, Math.max(0.3, parsePercent(draft.value.size) / 100))
  resetting.value = false
  measure()
}

watch(
  () => props.visible,
  async (open) => {
    if (!open) {
      observer?.disconnect()
      observer = null
      return
    }
    await nextTick()
    const el = stage.value
    if (el) {
      observer?.disconnect()
      observer = new ResizeObserver(measure)
      observer.observe(el)
    }
    measure()
    init()
    await loadArt()
  }
)

watch(
  () => [props.value, props.layer?.id] as const,
  () => {
    if (props.visible) init()
  }
)

watch(
  () => props.layer?.asset,
  () => {
    if (props.visible) void loadArt()
  }
)

onBeforeUnmount(() => observer?.disconnect())

/* ---------- 拖拽：框内平移 / 八个把手改边 / 空白处新建 ---------- */

let drag:
  | { kind: 'move'; sx: number; sy: number; base: Crop }
  | { kind: 'resize'; handle: Handle; base: Crop }
  | { kind: 'create'; ox: number; oy: number }
  | null = null

function pointOf(event: PointerEvent): { x: number; y: number } {
  const rect = (stage.value as HTMLElement).getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

function onDown(event: PointerEvent): void {
  const current = crop.value
  const el = stage.value
  if (!current || !el) return
  const point = pointOf(event)
  const handle = (event.target as HTMLElement).dataset?.handle as Handle | undefined
  if (handle) {
    drag = { kind: 'resize', handle, base: current }
  } else if (
    point.x >= current.x &&
    point.x <= current.x + current.w &&
    point.y >= current.y &&
    point.y <= current.y + current.h
  ) {
    drag = { kind: 'move', sx: point.x, sy: point.y, base: current }
  } else {
    drag = { kind: 'create', ox: point.x, oy: point.y }
  }
  el.setPointerCapture(event.pointerId)
  el.classList.add('is-dragging')
}

function resizeCrop(handle: Handle, base: Crop, point: { x: number; y: number }): Crop {
  const ratio = ASPECT.value
  const right = base.x + base.w
  const bottom = base.y + base.h
  const cx = base.x + base.w / 2
  const cy = base.y + base.h / 2
  let w = base.w
  let x = base.x
  let y = base.y
  if (handle === 'se') {
    w = Math.max(point.x - base.x, (point.y - base.y) * ratio)
    x = base.x
    y = base.y
  } else if (handle === 'nw') {
    w = Math.max(right - point.x, (bottom - point.y) * ratio)
    x = right - w
    y = bottom - w / ratio
  } else if (handle === 'ne') {
    w = Math.max(point.x - base.x, (bottom - point.y) * ratio)
    x = base.x
    y = bottom - w / ratio
  } else if (handle === 'sw') {
    w = Math.max(right - point.x, (point.y - base.y) * ratio)
    x = right - w
    y = base.y
  } else if (handle === 'e') {
    w = point.x - base.x
    x = base.x
    y = cy - w / ratio / 2
  } else if (handle === 'w') {
    w = right - point.x
    x = right - w
    y = cy - w / ratio / 2
  } else if (handle === 's') {
    w = (point.y - base.y) * ratio
    x = cx - w / 2
    y = base.y
  } else {
    w = (bottom - point.y) * ratio
    x = cx - w / 2
    y = bottom - w / ratio
  }
  return { x, y, w: Math.max(20, w), h: Math.max(20, w) / ratio }
}

function onMove(event: PointerEvent): void {
  if (!drag) return
  const point = pointOf(event)
  if (drag.kind === 'move') {
    commit({ x: drag.base.x + point.x - drag.sx, y: drag.base.y + point.y - drag.sy, w: drag.base.w, h: drag.base.h })
    return
  }
  if (drag.kind === 'resize') {
    commit(resizeCrop(drag.handle, drag.base, point))
    return
  }
  const ratio = ASPECT.value
  const dx = Math.abs(point.x - drag.ox)
  const dy = Math.abs(point.y - drag.oy)
  const w = Math.max(28, Math.max(dx, dy * ratio))
  const h = w / ratio
  commit({
    x: point.x < drag.ox ? drag.ox - w : drag.ox,
    y: point.y < drag.oy ? drag.oy - h : drag.oy,
    w,
    h
  })
}

function onUp(event: PointerEvent): void {
  if (!drag) return
  drag = null
  stage.value?.classList.remove('is-dragging')
  stage.value?.releasePointerCapture?.(event.pointerId)
}

function onWheel(event: WheelEvent): void {
  const current = crop.value
  const box = fit.value
  if (!current || !box) return
  const factor = event.deltaY < 0 ? 0.92 : 1.08
  const w = Math.min(Math.min(stageBox.value.w, box.w * 2), Math.max(box.w / 4, current.w * factor))
  const h = w / ASPECT.value
  commit({ x: current.x + (current.w - w) / 2, y: current.y + (current.h - h) / 2, w, h })
}

function preset(mode: 'fit' | 'fill' | 'center' | 'reset'): void {
  const box = fit.value
  const current = crop.value
  const layer = props.layer
  if (mode === 'reset') {
    if (!layer) return
    draft.value = { size: layer.size, position: layer.position }
    baseScale.value = Math.min(1, Math.max(0.3, parsePercent(layer.size) / 100))
    resetting.value = true
    return
  }
  if (!box || !current) return
  if (mode === 'fit') {
    commit({ x: box.ox, y: box.oy, w: box.w, h: box.h })
    return
  }
  if (mode === 'center') {
    commit({ x: box.ox + (box.w - current.w) / 2, y: box.oy + (box.h - current.h) / 2, w: current.w, h: current.h })
    return
  }
  const w = Math.max(box.w, box.h * ASPECT.value)
  const h = w / ASPECT.value
  commit({ x: box.ox + (box.w - w) / 2, y: box.oy + (box.h - h) / 2, w, h })
}

/* ---------- 右侧预览：壁纸 + 这一层按真实 size/position 叠上去 ---------- */

const previewWallpaper = computed<Record<string, string>>(() => {
  if (!props.wallpaper) return {} as Record<string, string>
  return {
    backgroundImage: `url("${props.wallpaper}")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center'
  }
})

const previewLayer = computed<Record<string, string>>(() => {
  const layer = props.layer
  const value = draft.value
  const url = layer ? props.assets[layer.asset] : ''
  if (!layer || !url || !value) return {} as Record<string, string>
  return {
    backgroundImage: `url("${url}")`,
    backgroundSize: value.size,
    backgroundPosition: value.position,
    opacity: String(layer.opacity),
    mixBlendMode: layer.blend === 'normal' ? 'normal' : layer.blend
  }
})

const sizeLabel = computed<string>(() => {
  const current = crop.value
  return current ? `${Math.round((fit.value!.w / current.w) * 100)}%` : '—'
})

const aspectLabel = computed<string>(() => {
  const value = ASPECT.value
  return `${value.toFixed(2)} : 1`
})

function close(): void {
  emit('update:visible', false)
}

function confirm(): void {
  const value = draft.value
  if (!value) {
    close()
    return
  }
  emit('save', resetting.value ? null : { size: value.size, position: value.position })
  close()
}

const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
</script>

<template>
  <Teleport to="body">
    <div v-if="visible" class="sfd-overlay" @pointerdown.self="close">
      <div class="sfd-panel" role="dialog" aria-modal="true" aria-label="调整前景取景">
        <header class="sfd-head">
          <span class="sfd-title">调整前景取景</span>
          <span class="sfd-sub">选框按当前窗口比例锁定 · {{ aspectLabel }}</span>
          <button type="button" class="sfd-close" aria-label="关闭" @click="close">✕</button>
        </header>
        <div class="sfd-body">
          <div class="sfd-stage-wrap">
            <div
              ref="stage"
              class="sfd-stage"
              @pointerdown="onDown"
              @pointermove="onMove"
              @pointerup="onUp"
              @pointercancel="onUp"
              @wheel.prevent="onWheel"
            >
              <span class="sfd-art" :style="artStyle"></span>
              <span
                v-if="crop"
                class="sfd-crop"
                :style="{
                  left: `${crop.x}px`,
                  top: `${crop.y}px`,
                  width: `${crop.w}px`,
                  height: `${crop.h}px`
                }"
              >
                <span
                  v-for="handle in HANDLES"
                  :key="handle"
                  class="sfd-handle"
                  :class="`is-${handle}`"
                  :data-handle="handle"
                ></span>
              </span>
            </div>
            <div class="sfd-presets">
              <button type="button" @click="preset('fit')">全选素材</button>
              <button type="button" @click="preset('fill')">铺满窗口</button>
              <button type="button" @click="preset('center')">居中</button>
              <button type="button" @click="preset('reset')">复位</button>
              <span class="sfd-zoom">取景 {{ sizeLabel }}</span>
            </div>
            <p class="sfd-note">
              拖框内平移，拖八个把手改边（比例锁定为主窗口比例）；把框拖到素材外，窗口里多出的部分就是透明。
            </p>
          </div>
          <aside class="sfd-aside">
            <span class="sfd-aside-title">预览</span>
            <div class="sfd-preview" :style="{ aspectRatio: String(ASPECT) }">
              <span class="sfd-preview-wall" :style="previewWallpaper"></span>
              <span class="sfd-preview-art" :style="previewLayer"></span>
            </div>
            <span class="sfd-aside-hint">按真实不透明度叠在壁纸上，窗外部分是透明的</span>
          </aside>
        </div>
        <footer class="sfd-foot">
          <button type="button" class="sfd-btn" @click="close">取消</button>
          <button type="button" class="sfd-btn is-primary" @click="confirm">确认</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.sfd-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(12, 10, 8, 0.52);
  backdrop-filter: blur(2px);
}

.sfd-panel {
  display: flex;
  flex-direction: column;
  width: min(880px, 92vw);
  max-height: 88vh;
  border-radius: 14px;
  border: 1px solid var(--el-border-color-light);
  background: var(--el-bg-color);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.28);
  overflow: hidden;
}

.sfd-head {
  display: flex;
  flex: 0 0 auto;
  gap: 10px;
  align-items: baseline;
  padding: 14px 16px 12px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.sfd-title {
  color: var(--el-text-color-primary);
  font-size: 14px;
  font-weight: 600;
}

.sfd-sub {
  flex: 1;
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-caption);
}

.sfd-close {
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
}

.sfd-close:hover {
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
}

.sfd-body {
  display: grid;
  flex: 1;
  grid-template-columns: minmax(0, 1fr) 220px;
  gap: 16px;
  min-height: 0;
  padding: 14px 16px;
  overflow: auto;
}

.sfd-stage-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.sfd-stage {
  position: relative;
  height: 380px;
  overflow: hidden;
  border-radius: 10px;
  background-color: var(--el-fill-color);
  background-image:
    linear-gradient(45deg, rgba(128, 128, 128, 0.16) 25%, transparent 25%),
    linear-gradient(-45deg, rgba(128, 128, 128, 0.16) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, rgba(128, 128, 128, 0.16) 75%),
    linear-gradient(-45deg, transparent 75%, rgba(128, 128, 128, 0.16) 75%);
  background-size: 18px 18px;
  background-position: 0 0, 0 9px, 9px -9px, -9px 0;
  cursor: crosshair;
  touch-action: none;
  user-select: none;
}

.sfd-stage.is-dragging {
  cursor: grabbing;
}

.sfd-art {
  position: absolute;
  display: block;
  background-repeat: no-repeat;
  background-size: 100% 100%;
  pointer-events: none;
}

.sfd-crop {
  position: absolute;
  z-index: 1;
  cursor: move;
  border: 1.5px solid var(--el-color-primary);
  box-shadow: 0 0 0 2000px rgba(10, 8, 6, 0.46);
}

.sfd-crop::after {
  content: '';
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(to right, rgba(255, 255, 255, 0.28) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(255, 255, 255, 0.28) 1px, transparent 1px);
  background-size: 33.333% 33.333%;
  pointer-events: none;
}

.sfd-handle {
  position: absolute;
  z-index: 2;
  width: 10px;
  height: 10px;
  border: 1.5px solid #fff;
  border-radius: 2px;
  background: var(--el-color-primary);
}

.sfd-handle.is-nw {
  top: -5px;
  left: -5px;
  cursor: nwse-resize;
}

.sfd-handle.is-n {
  top: -5px;
  left: calc(50% - 5px);
  cursor: ns-resize;
}

.sfd-handle.is-ne {
  top: -5px;
  right: -5px;
  cursor: nesw-resize;
}

.sfd-handle.is-e {
  top: calc(50% - 5px);
  right: -5px;
  cursor: ew-resize;
}

.sfd-handle.is-se {
  right: -5px;
  bottom: -5px;
  cursor: nwse-resize;
}

.sfd-handle.is-s {
  bottom: -5px;
  left: calc(50% - 5px);
  cursor: ns-resize;
}

.sfd-handle.is-sw {
  bottom: -5px;
  left: -5px;
  cursor: nesw-resize;
}

.sfd-handle.is-w {
  top: calc(50% - 5px);
  left: -5px;
  cursor: ew-resize;
}

.sfd-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.sfd-presets button {
  padding: 4px 10px;
  border: 1px solid var(--el-border-color);
  border-radius: 7px;
  background: var(--el-fill-color-blank);
  color: var(--el-text-color-regular);
  font-size: var(--md-font-caption);
  cursor: pointer;
}

.sfd-presets button:hover {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
}

.sfd-zoom {
  margin-left: auto;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

.sfd-note {
  margin: 0;
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-caption);
  line-height: 1.6;
}

.sfd-aside {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.sfd-aside-title {
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

.sfd-preview {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: 8px;
  border: 1px solid var(--el-border-color-lighter);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.12);
}

.sfd-preview-wall,
.sfd-preview-art {
  position: absolute;
  inset: 0;
  display: block;
  background-repeat: no-repeat;
  background-position: center;
} 

.sfd-preview-art {
  background-size: 100% 100%;
}

.sfd-aside-hint {
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-caption);
  line-height: 1.6;
}

.sfd-foot {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  justify-content: flex-end;
  padding: 12px 16px 14px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.sfd-btn {
  min-width: 88px;
  height: 30px;
  padding: 0 14px;
  border: 1px solid var(--el-border-color);
  border-radius: 8px;
  background: var(--el-fill-color-blank);
  color: var(--el-text-color-regular);
  font-size: 13px;
  cursor: pointer;
}

.sfd-btn.is-primary {
  border-color: var(--md-action-bg);
  background: var(--md-action-bg);
  color: var(--md-action-fg);
}

.sfd-btn:hover {
  border-color: var(--el-color-primary);
}

.sfd-btn.is-primary:hover {
  filter: brightness(1.06);
}
</style>
