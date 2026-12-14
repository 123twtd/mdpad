<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { SkinLayer, SkinLayerFraming } from '../../../shared/types'

/**
 * 前景取景：一个独立的裁剪窗口。
 *
 * 舞台是一块大于主窗口的工作区；选框本身就是主窗口，框内按真实底图、
 * 透明度和混合模式合成，所见即主窗口实际效果。选框比例锁死为主窗口宽高比，
 * 可以拖到素材外面 —— 窗外那部分在主窗口里就是透明的（和极简皮肤一样）。
 * 只有按「确认」才写回设置，取消不动任何东西。
 */

type Crop = { x: number; y: number; w: number; h: number }
type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

const props = defineProps<{
  visible: boolean
  assets: Record<string, string>
  layers: SkinLayer[]
  layer: SkinLayer | null
  value: SkinLayerFraming | null
  aspect: number
  /** 主窗口内容区的实际像素尺寸：舞台按这个尺寸等比缩成一扇小窗 */
  viewport: { w: number; h: number }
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
const resetting = ref(false)
let observer: ResizeObserver | null = null

const ASPECT = computed(() => (props.aspect > 0.2 ? props.aspect : 16 / 10))

/** 素材在画布（一扇完整窗口）里只占 70%，四周留出可以框到"素材外面"的余量 */
const fit = computed<{ w: number; h: number; ox: number; oy: number } | null>(() => {
  const box = card.value
  const { w: aw, h: ah } = artNatural.value
  if (!box || !aw || !ah) return null
  const s = Math.min((box.w * 0.7) / aw, (box.h * 0.7) / ah)
  return { w: aw * s, h: ah * s, ox: (box.w - aw * s) / 2, oy: (box.h - ah * s) / 2 }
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
  // 回读旧设置时也要落在舞台内，避免历史 position 把选框推到看不见的地方
  return clampCrop({ x, y, w, h })
})

const cropStyle = computed<Record<string, string>>(() => {
  const rect = crop.value
  const box = card.value
  if (!rect || !box) return {} as Record<string, string>
  return {
    left: `${box.x + rect.x}px`,
    top: `${box.y + rect.y}px`,
    width: `${rect.w}px`,
    height: `${rect.h}px`
  }
})

const artBoundsStyle = computed<Record<string, string>>(() => {
  const box = fit.value
  const cardRect = card.value
  if (!box || !cardRect) return {} as Record<string, string>
  return {
    left: `${cardRect.x + box.ox}px`,
    top: `${cardRect.y + box.oy}px`,
    width: `${box.w}px`,
    height: `${box.h}px`
  }
})

/** 全部装饰层（框架层单独贴在侧栏/标题/状态栏，不在取景舞台里重复） */
const sceneLayers = computed<SkinLayer[]>(() => props.layers.filter((item) => item.plane !== 'frame'))

/** 固定画布：一扇完整窗口，盖住整个舞台，选框在它上面移动 */
const card = computed<{ x: number; y: number; w: number; h: number } | null>(() => {
  const { w: sw, h: sh } = stageBox.value
  if (!sw || !sh) return null
  const w = Math.max(sw, sh * ASPECT.value)
  const h = w / ASPECT.value
  return { x: (sw - w) / 2, y: (sh - h) / 2, w, h }
})

const canvasStyle = computed<Record<string, string>>(() => {
  const box = card.value
  if (!box) return {} as Record<string, string>
  return {
    left: `${box.x}px`,
    top: `${box.y}px`,
    width: `${box.w}px`,
    height: `${box.h}px`
  }
})

const canvasScale = computed<number>(() => {
  const box = card.value
  const vp = props.viewport
  return box && vp.w ? box.w / vp.w : 1
})

/** 右侧最终预览固定 220px 宽：把左侧画布的选框区域原样裁过来 */
const PREVIEW_W = 220
const previewScale = computed<number>(() => {
  const rect = crop.value
  return rect && rect.w ? PREVIEW_W / rect.w : 1
})

const previewCanvasStyle = computed<Record<string, string>>(() => {
  const box = card.value
  const rect = crop.value
  if (!box || !rect) return {} as Record<string, string>
  const scale = previewScale.value
  return {
    left: `${round(-rect.x * scale)}px`,
    top: `${round(-rect.y * scale)}px`,
    width: `${round(box.w * scale)}px`,
    height: `${round(box.h * scale)}px`
  }
})

function scalePx(value: string, scale: number): string {
  if (!value || scale === 1) return value
  return value.replace(/(-?\d+(?:\.\d+)?)px/g, (_, raw: string) => `${round(Number(raw) * scale)}px`)
}

function layerHostStyle(item: SkinLayer): Record<string, string> {
  return {
    '--md-layer-opacity': String(item.opacity),
    '--md-layer-blend': item.blend || 'normal',
    '--md-layer-depth': '0'
  }
}

function layerArtStyle(item: SkinLayer, scale: number, useDraft = true): Record<string, string> {
  const url = props.assets[item.asset]
  if (!url) return {} as Record<string, string>
  const draftValue = useDraft && item.id === props.layer?.id ? draft.value : null
  return {
    backgroundImage: `url("${url}")`,
    backgroundRepeat: item.repeat,
    backgroundSize: scalePx(draftValue?.size || item.size, scale),
    backgroundPosition: scalePx(draftValue?.position || item.position, scale)
  }
}

/** 画布上的目标素材固定在自己的完整尺寸上；选框才是变量，拖框时素材不动 */
function canvasArtStyle(item: SkinLayer): Record<string, string> {
  const url = props.assets[item.asset]
  if (!url) return {} as Record<string, string>
  const box = fit.value
  if (item.id === props.layer?.id && box) {
    return {
      backgroundImage: `url("${url}")`,
      backgroundRepeat: 'no-repeat',
      backgroundSize: `${round(box.w)}px ${round(box.h)}px`,
      backgroundPosition: `${round(box.ox)}px ${round(box.oy)}px`
    }
  }
  return layerArtStyle(item, canvasScale.value, false)
}

/** 预览是左侧画布的裁剪副本：同一套图层、同样的相对坐标，只整体缩放 */
function previewArtStyle(item: SkinLayer): Record<string, string> {
  const url = props.assets[item.asset]
  if (!url) return {} as Record<string, string>
  const box = fit.value
  const scale = previewScale.value
  if (item.id === props.layer?.id && box) {
    return {
      backgroundImage: `url("${url}")`,
      backgroundRepeat: 'no-repeat',
      backgroundSize: `${round(box.w * scale)}px ${round(box.h * scale)}px`,
      backgroundPosition: `${round(box.ox * scale)}px ${round(box.oy * scale)}px`
    }
  }
  return layerArtStyle(item, canvasScale.value * scale, false)
}

/** 选框最大宽度：舞台可视区减去留边，保证把手和边框都露在外面 */
function cropLimitW(): number {
  const stageRect = stageBox.value
  const pad = 20
  return Math.max(48, Math.min(stageRect.w - pad * 2, (stageRect.h - pad * 2) * ASPECT.value))
}

function clampCrop(rect: Crop): Crop {
  const box = card.value
  if (!box) return rect
  // 选框整块留在舞台可视区里（再留 20px 给把手），不会出现“框出去多少看不见”
  const stageRect = stageBox.value
  const pad = 20
  const w = Math.min(cropLimitW(), Math.max(24, rect.w))
  const h = w / ASPECT.value
  const loX = -box.x + pad
  const loY = -box.y + pad
  const x = Math.min(Math.max(loX, rect.x), Math.max(loX, stageRect.w - box.x - w - pad))
  const y = Math.min(Math.max(loY, rect.y), Math.max(loY, stageRect.h - box.y - h - pad))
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
  const box = card.value
  return { x: event.clientX - rect.left - (box?.x ?? 0), y: event.clientY - rect.top - (box?.y ?? 0) }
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
  const cardRect = card.value
  if (!current || !box || !cardRect) return
  const factor = event.deltaY < 0 ? 0.92 : 1.08
  // 上限与 clampCrop 一致：框最大到舞台可视区，允许比素材大（窗口露出留白）
  const w = Math.min(cropLimitW(), Math.max(box.w / 4, current.w * factor))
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
    resetting.value = true
    return
  }
  if (!box || !current) return
  if (mode === 'fit') {
    // 全选素材：把整张素材装进选框，素材比窗口扁就上下留空
    const w = Math.max(box.w, box.h * ASPECT.value)
    commit({ x: box.ox + (box.w - w) / 2, y: box.oy + (box.h - w / ASPECT.value) / 2, w, h: w / ASPECT.value })
    return
  }
  if (mode === 'center') {
    commit({ x: box.ox + (box.w - current.w) / 2, y: box.oy + (box.h - current.h) / 2, w: current.w, h: current.h })
    return
  }
  // 铺满窗口：选框收到素材里面，窗口四边都被素材盖住
  const w = Math.min(box.w, box.h * ASPECT.value)
  const h = w / ASPECT.value
  commit({ x: box.ox + (box.w - w) / 2, y: box.oy + (box.h - h) / 2, w, h })
}

/* ---------- 舞台内已经是主窗口的实际合成，不再另外做右侧小预览 ---------- */

const sizeLabel = computed<string>(() => {
  const current = crop.value
  return current ? `${Math.round((fit.value!.w / current.w) * 100)}%` : '—'
})

/** 框比素材大时，直接标出多出来的比例（素材没有铺满窗口的部分） */
const outsideLabel = computed<string>(() => {
  const art = fit.value
  const current = crop.value
  if (!art || !current || current.w <= art.w + 0.5) return ''
  return `框比素材大 ${Math.round((current.w / art.w - 1) * 100)}%`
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
          <span class="sfd-sub">拖动选框取景 · 比例锁定 {{ aspectLabel }}</span>
          <button type="button" class="sfd-close" aria-label="关闭" @click="close">✕</button>
        </header>
        <div class="sfd-body">
          <div class="sfd-stage-wrap">
            <div class="sfd-stage-head">
              <span>取景区</span>
              <span class="sfd-stage-hint">拖框内平移，拖把手改大小，滚轮缩放</span>
            </div>
            <div
              ref="stage"
              class="sfd-stage"
              @pointerdown="onDown"
              @pointermove="onMove"
              @pointerup="onUp"
              @pointercancel="onUp"
              @wheel.prevent="onWheel"
            >
              <span v-if="card" class="sfd-canvas" :style="canvasStyle" aria-hidden="true">
                <span
                  v-for="item in sceneLayers"
                  :key="item.id"
                  class="md-skin-layer"
                  :data-layer-id="item.id"
                  :style="layerHostStyle(item)"
                >
                  <span
                    class="md-skin-layer-art"
                    :class="{ 'is-animated': item.animate !== 'none' }"
                    :data-animate="item.animate"
                    :style="canvasArtStyle(item)"
                  ></span>
                </span>
              </span>
              <span v-if="fit" class="sfd-art-bounds" :style="artBoundsStyle" aria-hidden="true"></span>
              <span v-if="crop" class="sfd-crop" :style="cropStyle">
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
              <span class="sfd-zoom">取景 {{ sizeLabel }}<span v-if="outsideLabel" class="sfd-extra"> · {{ outsideLabel }}</span></span>
            </div>
          </div>
          <aside class="sfd-aside">
            <span class="sfd-aside-title">窗口预览</span>
            <div class="sfd-preview" :style="{ aspectRatio: String(ASPECT) }">
              <span class="sfd-preview-canvas" :style="previewCanvasStyle">
                <span
                  v-for="item in sceneLayers"
                  :key="item.id"
                  class="md-skin-layer"
                  :data-layer-id="item.id"
                  :style="layerHostStyle(item)"
                >
                  <span
                    class="md-skin-layer-art"
                    :class="{ 'is-animated': item.animate !== 'none' }"
                    :data-animate="item.animate"
                    :style="previewArtStyle(item)"
                  ></span>
                </span>
              </span>
            </div>
            <span class="sfd-aside-hint">框内就是窗口里的最终效果。</span>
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

.sfd-stage-head {
  display: flex;
  gap: 8px;
  align-items: baseline;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

.sfd-stage-hint {
  color: var(--el-text-color-placeholder);
}

.sfd-stage {
  position: relative;
  height: 420px;
  overflow: hidden;
  border-radius: 10px;
  background-color: var(--el-fill-color);
  background-image:
    linear-gradient(rgba(128, 128, 128, 0.1) 1px, transparent 1px),
    linear-gradient(90deg, rgba(128, 128, 128, 0.1) 1px, transparent 1px);
  background-size: 24px 24px;
  background-position: 0 0, 0 0;
  cursor: crosshair;
  touch-action: none;
  user-select: none;
}

.sfd-stage.is-dragging {
  cursor: grabbing;
}

/* 固定画布：完整一扇窗口，选框在它上面移动 */
.sfd-canvas {
  position: absolute;
  z-index: 0;
  display: block;
  overflow: hidden;
  border-radius: 2px;
  background: var(--el-fill-color);
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, 0.08),
    0 10px 34px rgba(0, 0, 0, 0.18);
  isolation: isolate;
  pointer-events: none;
}

/* 取景只针对这一层的素材：其它层压暗成背景参照，免得把整张壁纸误当成取景对象 */
.sfd-canvas .md-skin-layer.is-context {
  opacity: 0.14;
}

/* 这层素材的原始范围：虚线框标出来，和背景图案区分开 */
.sfd-art-bounds {
  position: absolute;
  z-index: 1;
  border: 1px dashed color-mix(in srgb, var(--el-color-primary) 42%, transparent);
  border-radius: 2px;
  pointer-events: none;
}

.sfd-crop {
  position: absolute;
  z-index: 2;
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

.sfd-extra {
  color: var(--el-color-warning);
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
  width: 220px;
  overflow: hidden;
  border-radius: 8px;
  border: 1px solid var(--el-border-color-lighter);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.12);
  isolation: isolate;
  background: var(--el-fill-color);
}

.sfd-preview-canvas {
  position: absolute;
  display: block;
  overflow: visible;
  isolation: isolate;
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
