<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import AppIcon from './AppIcon.vue'
import type { ViewerImage } from '../lib/imageViewer'

const props = defineProps<{
  images: ViewerImage[]
  startIndex?: number
  /** 当前文档路径，用于把裁剪结果保存到同目录 assets/ */
  docPath: string | null
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'insert', markdown: string, message: string): void
}>()

const index = ref(Math.min(Math.max(props.startIndex ?? 0, 0), Math.max(props.images.length - 1, 0)))
const scale = ref(1)
const fit = ref(true)
const offset = reactive({ x: 0, y: 0 })
const dragging = ref(false)
const notice = ref('')
const naturalSize = reactive({ width: 0, height: 0 })
const imageRef = ref<HTMLImageElement | null>(null)

const current = computed<ViewerImage>(() => props.images[index.value] ?? { src: '' })
const count = computed(() => props.images.length)
const percent = computed(() => Math.round(scale.value * 100))

/* ---------- 裁剪 ---------- */

const cropping = ref(false)
const maskAlpha = ref(0.55)
const rect = reactive({ x: 0, y: 0, w: 0, h: 0 })
/**
 * 裁剪输出就是选框本身（屏幕像素 1:1），提示里显示的也必须是这个尺寸：
 * 若显示原图像素，用户会以为裁出来是 615 宽，实际插进文档却是 543。
 */
const cropPixels = computed(() => ({
  width: Math.round(rect.w),
  height: Math.round(rect.h)
}))

function clampScale(value: number): number {
  // 上限 4 倍：再大的显示倍数只会让浏览器把原图拉成巨大的贴图
  const rounded = Number(value.toFixed(2))
  return Math.min(4, Math.max(0.1, rounded))
}

function applyScale(next: number): void {
  scale.value = clampScale(next)
  fit.value = false
}

function fitToWindow(): void {
  fit.value = true
  scale.value = 1
  offset.x = 0
  offset.y = 0
}

function actualSize(): void {
  fit.value = false
  scale.value = 1
  offset.x = 0
  offset.y = 0
}

function go(step: number): void {
  if (!count.value) return
  index.value = (index.value + step + count.value) % count.value
  cropping.value = false
  rect.w = 0
  rect.h = 0
  // 换图后先清空上一张的尺寸，避免图没解码完就显示成旧尺寸
  naturalSize.width = 0
  naturalSize.height = 0
  fitToWindow()
  notice.value = ''
}

function onImageLoad(): void {
  const el = imageRef.value
  if (!el) return
  naturalSize.width = el.naturalWidth
  naturalSize.height = el.naturalHeight
}

function onWheel(event: WheelEvent): void {
  event.preventDefault()
  const next = scale.value * (event.deltaY < 0 ? 1.12 : 1 / 1.12)
  applyScale(next)
  if (fit.value) fit.value = false
}

/* 拖动：放大后按住图片平移，便于核对细节 */
let dragStart = { x: 0, y: 0, ox: 0, oy: 0 }

function onPointerDown(event: PointerEvent): void {
  if (cropping.value) return
  if (event.button !== 0) return
  dragging.value = true
  dragStart = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function onPointerMove(event: PointerEvent): void {
  if (dragging.value) {
    offset.x = dragStart.ox + (event.clientX - dragStart.x)
    offset.y = dragStart.oy + (event.clientY - dragStart.y)
    return
  }
  if (!cropping.value || !cropStart.active) return
  const point = localPoint(event)
  rect.x = Math.min(cropStart.x, point.x)
  rect.y = Math.min(cropStart.y, point.y)
  rect.w = Math.abs(point.x - cropStart.x)
  rect.h = Math.abs(point.y - cropStart.y)
}

function onPointerUp(event: PointerEvent): void {
  if (dragging.value) {
    dragging.value = false
    return
  }
  if (cropping.value && cropStart.active) cropStart.active = false
  void event
}

const cropStart = reactive({ active: false, x: 0, y: 0 })

function localPoint(event: PointerEvent | MouseEvent): { x: number; y: number } {
  const el = imageRef.value
  if (!el) return { x: 0, y: 0 }
  const bounds = el.getBoundingClientRect()
  const x = Math.min(Math.max(event.clientX - bounds.left, 0), bounds.width)
  const y = Math.min(Math.max(event.clientY - bounds.top, 0), bounds.height)
  return { x, y }
}

function beginCrop(event: PointerEvent): void {
  if (!cropping.value) return
  event.preventDefault()
  const point = localPoint(event)
  cropStart.active = true
  cropStart.x = point.x
  cropStart.y = point.y
  rect.x = point.x
  rect.y = point.y
  rect.w = 0
  rect.h = 0
}

function toggleCrop(): void {
  cropping.value = !cropping.value
  rect.w = 0
  rect.h = 0
  if (cropping.value) fitToWindow()
}

/* ---------- 输出 ---------- */

async function copyImage(): Promise<void> {
  const result = await window.mdpad.image.copy(current.value.src)
  notice.value = result.message
}

function loadBitmap(): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('图片加载失败'))
    image.src = current.value.src
  })
}

/** 把当前可见区域按选区裁剪，输出 PNG（保留原始透明通道） */
async function cropAndInsert(): Promise<void> {
  if (!props.docPath) {
    notice.value = '先把文档保存到磁盘，才能写入裁剪图片'
    return
  }
  if (rect.w < 6 || rect.h < 6) {
    notice.value = '先在图片上拖出一个裁剪框'
    return
  }
  const el = imageRef.value
  if (!el) return
  const bitmap = await loadBitmap()
  const ratio = bitmap.naturalWidth / el.clientWidth
  // 输出尺寸按「选框在屏幕上的大小」1:1 出图：插回文档后，图片宽度正好是
  // 你裁出来的那块宽度，分栏或全屏下都不会再被放大一圈。
  const size = outputSize(rect.w, rect.h)
  if (!size) return
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.drawImage(
    bitmap,
    Math.round(rect.x * ratio),
    Math.round(rect.y * ratio),
    Math.round(rect.w * ratio),
    Math.round(rect.h * ratio),
    0,
    0,
    canvas.width,
    canvas.height
  )
  const saved = await window.mdpad.image.save(canvas.toDataURL('image/png'), props.docPath, 'crop')
  if (!saved.ok || !saved.path) {
    notice.value = saved.message
    return
  }
  emit('insert', `![裁剪图](${saved.path})`, `${saved.message} · ${canvas.width}×${canvas.height}`)
  cropping.value = false
  notice.value = saved.message
}

/** 生成图的边长上限：超大原图放大后再落盘会吃光内存 */
const MAX_OUTPUT_EDGE = 12000

function outputSize(width: number, height: number): { width: number; height: number } | null {
  if (width > MAX_OUTPUT_EDGE || height > MAX_OUTPUT_EDGE) {
    notice.value = `输出尺寸 ${width}×${height} 超过 ${MAX_OUTPUT_EDGE}px 上限，请减小缩放比例或裁剪范围`
    return null
  }
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }
}

/** 按当前缩放比例生成新图，写入文档；原图保持不变 */
async function scaleAndInsert(): Promise<void> {
  if (!props.docPath) {
    notice.value = '先把文档保存到磁盘，才能写入缩放图片'
    return
  }
  if (fit.value || Math.abs(scale.value - 1) < 0.02) {
    notice.value = '先滚轮缩放到目标大小（当前是 100%）'
    return
  }
  const bitmap = await loadBitmap()
  const size = outputSize(bitmap.naturalWidth * scale.value, bitmap.naturalHeight * scale.value)
  if (!size) return
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const saved = await window.mdpad.image.save(canvas.toDataURL('image/png'), props.docPath, 'scaled')
  if (!saved.ok || !saved.path) {
    notice.value = saved.message
    return
  }
  emit('insert', `![缩放图](${saved.path})`, `${saved.message} · ${canvas.width}×${canvas.height}`)
  notice.value = saved.message
}

/* ---------- 键盘 ---------- */

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    if (cropping.value) {
      cropping.value = false
      return
    }
    emit('close')
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    go(-1)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    go(1)
  } else if (event.key === '0') {
    actualSize()
  } else if (event.key === 'f' || event.key === 'F') {
    fitToWindow()
  } else if ((event.ctrlKey || event.metaKey) && (event.key === 'c' || event.key === 'C')) {
    // 复制的是位图，不是 Markdown 源码
    event.preventDefault()
    void copyImage()
  }
  // 查看器是模态层：按键不再落到下面的编辑器，避免在看图时把字符打进文档
  event.stopPropagation()
}

onMounted(() => window.addEventListener('keydown', onKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <div class="iv" role="dialog" aria-label="图片查看器" @click.self="emit('close')">
    <div class="iv-bar">
      <span class="iv-title">
        <b>{{ index + 1 }} / {{ count }}</b>
        <span class="iv-alt">{{ current.alt || '图片' }}</span>
      </span>
      <span class="iv-spacer"></span>
      <button type="button" :class="{ on: fit }" title="适应窗口 (F)" @click="fitToWindow">适应</button>
      <button type="button" :class="{ on: !fit && percent === 100 }" title="原始像素 (0)" @click="actualSize">100%</button>
      <span class="iv-zoom">
        <button type="button" title="缩小" @click="applyScale(scale - 0.1)">−</button>
        <span>{{ percent }}%</span>
        <button type="button" title="放大" @click="applyScale(scale + 0.1)">+</button>
      </span>
      <button type="button" :class="{ on: cropping }" title="拖出裁剪框" @click="toggleCrop">裁剪</button>
      <button type="button" title="把图片位图复制到剪贴板 (Ctrl+C)" @click="copyImage">复制图片</button>
      <button type="button" title="按当前缩放写入新图并插入文档" @click="scaleAndInsert">写入缩放图</button>
      <button type="button" class="iv-close" title="关闭 (Esc)" @click="emit('close')">
        <AppIcon name="close" :size="14" />
      </button>
    </div>

    <div
      class="iv-stage"
      :class="{ cropping, dragging }"
      @wheel="onWheel"
      @pointerdown="beginCrop"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @dblclick="fitToWindow"
    >
      <div class="iv-frame" :style="{ transform: fit ? 'none' : `translate(${offset.x}px, ${offset.y}px)` }">
        <img
          ref="imageRef"
          :src="current.src"
          :alt="current.alt"
          :style="fit ? { maxWidth: '92%', maxHeight: 'calc(100vh - 130px)' } : { width: `${(naturalSize.width || 1) * scale}px` }"
          draggable="false"
          @load="onImageLoad"
          @pointerdown="onPointerDown"
        />
        <div
          v-if="cropping && rect.w"
          class="iv-crop"
          :style="{
            left: `${rect.x}px`,
            top: `${rect.y}px`,
            width: `${rect.w}px`,
            height: `${rect.h}px`,
            boxShadow: `0 0 0 9999px rgba(0, 0, 0, ${maskAlpha})`
          }"
        ></div>
      </div>
    </div>

    <div class="iv-foot">
      <template v-if="cropping">
        <span class="iv-hint">拖出裁剪框 · {{ cropPixels.width }}×{{ cropPixels.height }} px</span>
        <label class="iv-masklabel">遮罩<input v-model.number="maskAlpha" type="range" min="0" max="0.95" step="0.05" /></label>
        <button type="button" class="iv-primary" :disabled="rect.w < 6" @click="cropAndInsert">裁剪并插入文档</button>
        <button type="button" @click="toggleCrop">取消</button>
      </template>
      <template v-else>
        <span class="iv-hint">{{ naturalSize.width }}×{{ naturalSize.height }} px · ← → 切换 · 滚轮缩放 · 双击复位</span>
      </template>
      <span v-if="notice" class="iv-notice">{{ notice }}</span>
      <span class="iv-spacer"></span>
      <button type="button" :disabled="count < 2" title="上一张 (←)" @click="go(-1)">上一张</button>
      <button type="button" :disabled="count < 2" title="下一张 (→)" @click="go(1)">下一张</button>
    </div>
  </div>
</template>

<style scoped>
.iv {
  position: fixed;
  inset: 0;
  z-index: 2400;
  display: flex;
  flex-direction: column;
  background: rgba(12, 13, 15, 0.92);
  color: #f2f3f5;
  backdrop-filter: blur(6px);
}

.iv-bar,
.iv-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 12px;
  background: rgba(255, 255, 255, 0.06);
}

.iv-bar {
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
}

.iv-foot {
  border-top: 1px solid rgba(255, 255, 255, 0.12);
}

.iv-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.iv-alt {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.7;
}

.iv-spacer {
  flex: 1;
}

.iv-bar button,
.iv-foot button {
  padding: 4px 9px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font-size: 12px;
  cursor: pointer;
}

.iv-bar button:hover,
.iv-foot button:hover {
  background: rgba(255, 255, 255, 0.16);
}

.iv-bar button.on {
  border-color: #5b9dff;
  background: rgba(91, 157, 255, 0.28);
}

.iv-bar button:disabled,
.iv-foot button:disabled {
  opacity: 0.4;
  cursor: default;
}

.iv-primary {
  border-color: #2f7a4b !important;
  background: #2f7a4b !important;
}

.iv-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  padding: 0 !important;
}

.iv-zoom {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 6px;
}

.iv-zoom button {
  border: 0;
  background: transparent;
  width: 22px;
}

.iv-stage {
  position: relative;
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  cursor: grab;
}

.iv-stage.dragging {
  cursor: grabbing;
}

.iv-stage.cropping {
  cursor: crosshair;
}

.iv-frame {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  will-change: transform;
}

.iv-frame img {
  display: block;
  max-width: 100%;
  user-select: none;
  -webkit-user-drag: none;
  box-shadow: 0 8px 40px rgba(0, 0, 0, 0.45);
}

.iv-crop {
  position: absolute;
  border: 1px solid #5b9dff;
  background: transparent;
  pointer-events: none;
}

.iv-crop::before,
.iv-crop::after {
  content: '';
  position: absolute;
  background: rgba(255, 255, 255, 0.55);
}

.iv-crop::before {
  left: 33.3%;
  right: 33.3%;
  top: 0;
  bottom: 0;
  border-left: 1px dashed rgba(255, 255, 255, 0.35);
  border-right: 1px dashed rgba(255, 255, 255, 0.35);
  background: transparent;
}

.iv-crop::after {
  top: 33.3%;
  bottom: 33.3%;
  left: 0;
  right: 0;
  border-top: 1px dashed rgba(255, 255, 255, 0.35);
  border-bottom: 1px dashed rgba(255, 255, 255, 0.35);
  background: transparent;
}

.iv-hint {
  opacity: 0.66;
  font-size: 11px;
}

.iv-notice {
  color: #8fd6a2;
  font-size: 11px;
}

.iv-masklabel {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  opacity: 0.8;
}

.iv-masklabel input {
  width: 88px;
}
</style>
