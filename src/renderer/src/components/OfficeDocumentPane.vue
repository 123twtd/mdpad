<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import VueOfficeDocx from '@vue-office/docx'
import VueOfficeExcel from '@vue-office/excel'
import '@vue-office/docx/lib/index.css'
import '@vue-office/excel/lib/index.css'
import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { TabInfo } from '../../../shared/types'
import AppIcon from './AppIcon.vue'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

const props = defineProps<{ tab: TabInfo }>()

type PreviewMode = 'pdf' | 'docx' | 'xlsx' | 'none'
type PdfPage = { index: number; width: number; height: number }

const loading = ref(false)
const failure = ref('')
const mode = ref<PreviewMode>('none')
const pdfData = ref<Uint8Array | null>(null)
const pdfPages = ref<PdfPage[]>([])
const pdfPagesHost = ref<HTMLElement | null>(null)
const binaryData = ref<ArrayBuffer | null>(null)
const zoom = ref(100)
const fallbackNotice = ref('')
let loadToken = 0
let pdfTask: pdfjsLib.PDFDocumentLoadingTask | null = null
let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null

const ext = computed(() => (props.tab.filePath || props.tab.fileName).split('.').pop()?.toLowerCase() || '')
const kindLabel = computed(() => {
  if (['doc', 'docx', 'docm', 'rtf'].includes(ext.value)) return 'Word'
  if (['ppt', 'pptx', 'pptm'].includes(ext.value)) return 'PPT'
  if (['xls', 'xlsx', 'xlsm'].includes(ext.value)) return 'Excel'
  if (ext.value === 'pdf') return 'PDF'
  return 'Office'
})
const isLegacy = computed(() => ['doc', 'ppt', 'xls', 'rtf'].includes(ext.value))
const canFallback = computed(() => ['docx', 'docm', 'xlsx', 'xlsm'].includes(ext.value))
const stageStyle = computed(() => ({ zoom: `${zoom.value}%` }))

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
}

function destroyPdfTask(): void {
  const task = pdfTask
  pdfTask = null
  if (task) void task.destroy()
}

function reset(): void {
  loadToken += 1
  loading.value = false
  failure.value = ''
  fallbackNotice.value = ''
  mode.value = 'none'
  pdfData.value = null
  pdfPages.value = []
  binaryData.value = null
  zoom.value = 100
  destroyPdfTask()
  pdfDoc = null
}

async function loadFallback(target: string, token: number): Promise<void> {
  if (!canFallback.value) return
  const result = await window.mdpad.office.read(target)
  if (token !== loadToken) return
  if (!result.ok || !result.data) {
    failure.value = result.error || '无法读取文档内容'
    return
  }
  binaryData.value = toArrayBuffer(result.data)
  mode.value = ext.value.startsWith('doc') ? 'docx' : 'xlsx'
  fallbackNotice.value = '纯前端兼容预览：分页与浮动版式可能和 WPS 有差异'
}

/**
 * PPT/PPTX 常由 AI 刚写入，WPS 可能还握着文件句柄；首次导出版式失败时，
 * 短暂退避后重试一次，避免用户看到不必要的兼容预览。
 */
async function requestPdf(target: string) {
  const first = await window.mdpad.office.pdf(target)
  if (first.ok && first.data && first.data.byteLength > 4) return first
  const transient = /占用|使用中|锁定|无法打开|打开.*失败|超时|timeout|busy|locked/i.test(first.error || '')
  if (ext.value.startsWith('ppt') || transient) {
    await new Promise((resolve) => setTimeout(resolve, 700))
    return window.mdpad.office.pdf(target)
  }
  return first
}

async function renderPdfPages(data: Uint8Array, token: number): Promise<boolean> {
  const task = pdfjsLib.getDocument({ data })
  pdfTask = task
  const pdf = await task.promise
  if (token !== loadToken) {
    void task.destroy()
    return false
  }
  pdfDoc = pdf
  const pages: PdfPage[] = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const viewport = page.getViewport({ scale: 1.5 })
    pages.push({ index: i, width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) })
  }
  pdfPages.value = pages
  mode.value = 'pdf'
  loading.value = false
  await nextTick()
  const canvases = pdfPagesHost.value?.querySelectorAll('canvas')
  if (!canvases) throw new Error('PDF 画布未创建')
  for (const item of pages) {
    const page = await pdf.getPage(item.index)
    const viewport = page.getViewport({ scale: 1.5 })
    const canvas = canvases[item.index - 1] as HTMLCanvasElement | undefined
    const context = canvas?.getContext('2d')
    if (!canvas || !context) throw new Error('PDF 画布不可用')
    await page.render({ canvas, viewport }).promise
    if (token !== loadToken) return false
  }
  return true
}

async function load(): Promise<void> {
  const target = props.tab.filePath
  if (!target) return
  const token = ++loadToken
  loading.value = true
  failure.value = ''
  fallbackNotice.value = ''
  pdfData.value = null
  pdfPages.value = []
  binaryData.value = null
  mode.value = 'none'
  destroyPdfTask()
  pdfDoc = null
  try {
    const result = await requestPdf(target)
    if (token !== loadToken) return
    let renderError = ''
    if (result.ok && result.data && result.data.byteLength > 4) {
      pdfData.value = result.data
      try {
        if (await renderPdfPages(result.data, token)) return
        if (token !== loadToken) return
      } catch (error) {
        // PDF 生成成功但 PDF.js 渲染失败时，仍按“版式失败”处理，
        // 不能让用户只看到一块空白画布。
        if (token !== loadToken) return
        renderError = (error as Error).message || 'PDF 渲染失败'
        pdfData.value = null
        pdfPages.value = []
        mode.value = 'none'
        destroyPdfTask()
        pdfDoc = null
      }
    }
    // PPT 的纯前端渲染会破坏分页和浮动版式，宁可不给预览，也不降级成错位页。
    if (ext.value.startsWith('ppt')) {
      failure.value = renderError || result.error || '未能生成 PPT 版式预览，请用 WPS 或 Office 打开。'
      return
    }
    await loadFallback(target, token)
    if (token === loadToken && !binaryData.value) {
      failure.value = renderError || result.error || '当前文件无法生成版式预览'
    }
  } catch (error) {
    if (token !== loadToken) return
    failure.value = (error as Error).message || '预览失败'
  } finally {
    if (token === loadToken) loading.value = false
  }
}

function onRendered(): void {
  // 渲染完成；当前只用于占位，保留事件便于后续加载指示
}

function onRenderError(error: unknown): void {
  failure.value = String(error || '渲染失败')
}

function openInSystem(): void {
  if (props.tab.filePath) void window.mdpad.shell.openPath(props.tab.filePath)
}

function setZoom(next: number): void {
  zoom.value = Math.min(180, Math.max(70, next))
}

/** Ctrl / Shift + 滚轮：以指针为锚点缩放，避免放大后找不到刚才看的位置。 */
function onWheelZoom(event: WheelEvent): void {
  if (!event.ctrlKey && !event.metaKey && !event.shiftKey) return
  event.preventDefault()
  const stage = event.currentTarget as HTMLElement | null
  if (!stage || !event.deltaY) return
  const before = zoom.value
  const next = Math.min(180, Math.max(70, before + (event.deltaY < 0 ? 10 : -10)))
  if (next === before) return
  const rect = stage.getBoundingClientRect()
  const anchorX = event.clientX - rect.left
  const anchorY = event.clientY - rect.top
  const contentX = (stage.scrollLeft + anchorX) / (before / 100)
  const contentY = (stage.scrollTop + anchorY) / (before / 100)
  zoom.value = next
  void nextTick(() => {
    const ratio = next / 100
    stage.scrollLeft = Math.max(0, contentX * ratio - anchorX)
    stage.scrollTop = Math.max(0, contentY * ratio - anchorY)
  })
}

function reload(): void {
  void load()
}

watch(() => [props.tab.filePath, props.tab.reloadToken] as const, () => {
  reset()
  void load()
}, { immediate: true })

onBeforeUnmount(() => {
  reset()
})
</script>

<template>
  <section class="office-pane" :aria-label="`${kindLabel} 预览：${tab.fileName}`">
    <header class="office-bar">
      <div class="office-id">
        <span class="office-kind">{{ kindLabel }}</span>
        <div class="office-name">
          <strong :title="tab.filePath || tab.fileName">{{ tab.fileName }}</strong>
          <span>{{ loading ? '正在生成版式…' : failure ? '预览不可用' : mode === 'pdf' ? '版式预览 · 只读' : '兼容预览 · 只读' }}</span>
        </div>
      </div>
      <div class="office-actions">
        <div v-if="!failure && !loading" class="office-zoom" aria-label="缩放">
          <button type="button" title="缩小" @click="setZoom(zoom - 10)">−</button>
          <span title="Ctrl / Shift + 滚轮缩放">{{ zoom }}%</span>
          <button type="button" title="放大" @click="setZoom(zoom + 10)">+</button>
        </div>
        <button v-if="!loading" class="office-btn icon" type="button" title="重新生成预览" aria-label="重新生成预览" @click="reload">
          <AppIcon name="refresh" :size="14" :stroke-width="1.7" />
        </button>
        <button class="office-btn primary" type="button" :title="ext === 'pdf' ? '使用系统默认 PDF 应用打开' : '使用 WPS 或系统默认 Office 应用打开并编辑'" @click="openInSystem">
          <AppIcon :name="ext === 'pdf' ? 'external' : 'pencil'" :size="13" :stroke-width="1.8" />
          {{ ext === 'pdf' ? '打开' : '编辑' }}
        </button>
      </div>
    </header>

    <div class="office-body">
      <div v-if="loading" class="office-state">
        <span class="office-spinner" />
        <strong>正在生成版式预览…</strong>
      </div>

      <div v-else-if="failure" class="office-state is-error">
        <div>
          <strong>这份文件暂时不能预览</strong>
          <p>{{ failure }}</p>
          <p v-if="isLegacy" class="office-hint">旧版 .doc/.ppt/.xls 需要本机安装 WPS 或 Office。</p>
        </div>
        <div class="office-error-actions">
          <button class="office-btn" type="button" @click="reload">重试</button>
          <button class="office-btn primary" type="button" @click="openInSystem">用系统应用打开</button>
        </div>
      </div>

      <template v-else>
        <div v-if="fallbackNotice" class="office-fallback">{{ fallbackNotice }}</div>
        <div class="office-stage" :style="stageStyle" @wheel="onWheelZoom">
          <div v-if="mode === 'pdf'" ref="pdfPagesHost" class="office-pdf-pages">
            <canvas
              v-for="page in pdfPages"
              :key="page.index"
              :width="page.width"
              :height="page.height"
            />
          </div>
          <VueOfficeDocx
            v-else-if="mode === 'docx' && binaryData"
            :src="binaryData"
            class="office-renderer"
            :options="{ breakPages: true, ignoreLastRenderedPageBreak: false }"
            @rendered="onRendered"
            @error="onRenderError"
          />
          <VueOfficeExcel
            v-else-if="mode === 'xlsx' && binaryData"
            :src="binaryData"
            class="office-renderer"
            @rendered="onRendered"
            @error="onRenderError"
          />
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.office-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  background: var(--el-bg-color);
}
.office-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
  min-height: 48px;
  padding: 7px 14px;
  border-bottom: 1px solid var(--md-border);
  background: var(--md-surface);
}
.office-id {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.office-kind {
  flex: none;
  padding: 2px 6px;
  border: 1px solid var(--md-border);
  border-radius: 5px;
  color: var(--el-text-color-secondary);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: .02em;
}
.office-name {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.35;
}
.office-name strong {
  overflow: hidden;
  color: var(--el-text-color-primary);
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.office-name span {
  color: var(--el-text-color-placeholder);
  font-size: 10px;
}
.office-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  flex: none;
}
.office-zoom {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  height: 27px;
  padding: 0 2px;
  border: 1px solid var(--md-border);
  border-radius: 6px;
  color: var(--el-text-color-secondary);
  font-size: 10px;
}
.office-zoom button {
  display: grid;
  place-items: center;
  width: 21px;
  height: 23px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font-size: 14px;
  cursor: pointer;
}
.office-zoom button:hover { background: var(--md-soft-bg); color: var(--el-text-color-primary); }
.office-zoom span { min-width: 33px; text-align: center; }
.office-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 27px;
  padding: 0 9px;
  border: 1px solid var(--md-border);
  border-radius: 6px;
  background: var(--md-surface);
  color: var(--el-text-color-regular);
  font-size: 11px;
  cursor: pointer;
}
.office-btn:hover { border-color: var(--el-color-primary-light-5); color: var(--el-color-primary); }
.office-btn.icon { width: 27px; justify-content: center; padding: 0; }
.office-btn.primary { border-color: var(--el-color-primary); background: var(--el-color-primary); color: #fff; }
.office-btn.primary:hover { opacity: .9; color: #fff; }
.office-body { position: relative; flex: 1; min-height: 0; overflow: hidden; background: #e9ecef; }
.office-stage { width: 100%; height: 100%; overflow: auto; padding: 22px 28px 60px; }
.office-renderer { min-height: 100%; background: transparent; }
.office-pdf-pages {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
  min-height: 100%;
}
.office-pdf-pages canvas {
  display: block;
  max-width: 100%;
  height: auto;
  background: #fff;
  box-shadow: 0 2px 9px rgb(0 0 0 / 18%);
}
.office-stage :deep(.docx-wrapper) { padding: 0 !important; background: transparent !important; }
.office-stage :deep(.docx-wrapper > section) { margin: 0 auto 18px !important; box-shadow: 0 2px 9px rgb(0 0 0 / 18%); }
.office-fallback {
  position: absolute;
  top: 9px;
  left: 50%;
  z-index: 2;
  transform: translateX(-50%);
  padding: 4px 9px;
  border: 1px solid color-mix(in srgb, var(--el-color-warning) 28%, var(--md-border));
  border-radius: 5px;
  background: color-mix(in srgb, var(--el-color-warning) 8%, var(--md-surface));
  color: var(--el-text-color-secondary);
  font-size: 10px;
  white-space: nowrap;
}
.office-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  height: 100%;
  padding: 30px;
  color: var(--el-text-color-secondary);
  text-align: left;
}
.office-state strong { color: var(--el-text-color-primary); font-size: 13px; font-weight: 600; }
.office-state p { margin: 4px 0 0; font-size: 11px; line-height: 1.6; }
.office-state.is-error { flex-direction: column; align-items: center; text-align: center; }
.office-state.is-error strong { color: var(--el-color-danger); }
.office-hint { color: var(--el-text-color-placeholder); }
.office-error-actions { display: flex; gap: 8px; margin-top: 4px; }
.office-spinner {
  width: 17px;
  height: 17px;
  border: 2px solid var(--el-border-color);
  border-top-color: var(--el-color-primary);
  border-radius: 50%;
  animation: office-spin .8s linear infinite;
}
@keyframes office-spin { to { transform: rotate(360deg); } }
</style>
