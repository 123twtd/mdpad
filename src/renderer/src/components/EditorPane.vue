<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, computed, nextTick } from 'vue'
import { EditorView, basicSetup } from 'codemirror'
import { HighlightStyle, syntaxHighlighting, indentUnit } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { markdown } from '@codemirror/lang-markdown'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { python } from '@codemirror/lang-python'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'
import { EditorState, EditorSelection, Prec, StateEffect, StateField } from '@codemirror/state'
import type { Range } from '@codemirror/state'
import { keymap, ViewPlugin, Decoration, WidgetType } from '@codemirror/view'
import type { ViewUpdate, DecorationSet } from '@codemirror/view'
import { indentMore, indentLess } from '@codemirror/commands'
import { search, openSearchPanel } from '@codemirror/search'
import { ElMessage } from 'element-plus'
import type { TabInfo, FileCategory } from '../../../shared/types'
import type { DiffHunk } from '../../../shared/diffHunks'
import {
  acceptAllDiffHunks,
  acceptDiffHunk,
  rejectAllDiffHunks,
  rejectDiffHunk,
  reviewForPath
} from '../lib/diffReview'
import { settings, updateTabCursor, activeTabId, imageInsertRequest, claimImageInsertRequest, tabs, updateTabContent, updateTabScroll } from '../store'
import { fitContextMenuPosition } from '../utils/contextMenuPosition'
import { bindContextMenuDismiss } from '../utils/contextMenuDismiss'
import {
  embedImageFile,
  markdownImageSyntax,
  dataUriBytes,
  dataUriMime,
  formatBytes
} from '../lib/imageEmbed'
import { wrapCompartment, tabSizeCompartment } from '../lib/editorCompartments'
import { savedEditorStates } from '../lib/editorStateStore'
import { toDisplaySrc } from '../lib/imagePath'
import { scanImageRefs, imageExtLabel } from '../lib/imageRef'
import AppIcon from './AppIcon.vue'
import DiffCompareDialog from './DiffCompareDialog.vue'
import ImageViewer from './ImageViewer.vue'
import type { ViewerImage } from '../lib/imageViewer'

const props = defineProps<{
  tab: TabInfo
}>()

const emit = defineEmits<{
  'update-content': [content: string]
}>()

/* Markdown 原始文本里的标题保持加粗即可；默认高亮会给标题加下划线，
   在源码视图里会把 # 与标题连成一条长横线，和文档预览的克制排版不一致。 */
const markdownSyntaxStyle = HighlightStyle.define([
  { tag: tags.heading, fontWeight: '600', textDecoration: 'none' }
])

const editorRef = ref<HTMLElement | null>(null)
let editorView: EditorView | null = null

/* ---------- 编辑器右键菜单：剪切 / 复制 / 粘贴 / 全选 / 查找 ---------- */

const ctxVisible = ref(false)
const ctxX = ref(0)
const ctxY = ref(0)
const ctxMenuRef = ref<HTMLElement | null>(null)
const ctxHasSelection = ref(false)
/** 右键位置命中的图片（Markdown 原始 src）；空表示当前位置没有图片 */
const ctxImage = ref('')
let ctxImageRange: { from: number; to: number } | null = null
let unbindCtxDismiss: (() => void) | null = null

function closeCtxMenu(): void {
  ctxVisible.value = false
  unbindCtxDismiss?.()
  unbindCtxDismiss = null
}

function onEditorContextMenu(e: MouseEvent): void {
  if (!editorView) return
  e.preventDefault()
  unbindCtxDismiss?.()
  const { main } = editorView.state.selection
  ctxHasSelection.value = !main.empty
  ctxImage.value = ''
  ctxImageRange = null
  const pos = editorView.posAtCoords({ x: e.clientX, y: e.clientY })
  if (pos !== null) {
    const hit = imageAtPos(pos)
    if (hit) {
      ctxImage.value = hit.src
      ctxImageRange = hit.range
    }
  }
  ctxX.value = e.clientX
  ctxY.value = e.clientY
  ctxVisible.value = true
  void nextTick(() => {
    const pos2 = fitContextMenuPosition(ctxMenuRef.value, e.clientX, e.clientY)
    if (!pos2) return
    ctxX.value = pos2.left
    ctxY.value = pos2.top
  })
  unbindCtxDismiss = bindContextMenuDismiss(closeCtxMenu)
}

/** 光标 / 右键位置落在哪张图（含图片被折叠为 widget 的情况） */
function imageAtPos(pos: number): { src: string; range: { from: number; to: number } } | null {
  const doc = editorView?.state.doc
  if (!doc) return null
  const line = doc.lineAt(pos)
  for (const ref of scanImageRefs(line.text)) {
    const from = line.from + ref.index
    const to = from + ref.length
    if (pos >= from && pos <= to) return { src: ref.src, range: { from, to } }
  }
  return null
}

function ctxOpenImage(): void {
  closeCtxMenu()
  if (ctxImage.value) openViewerBySrc(ctxImage.value)
}

/** 复制图片位图本身。以前只把 Markdown 地址当文本复制，粘出来就是"乱码"。 */
async function ctxCopyImage(): Promise<void> {
  const src = ctxImage.value
  closeCtxMenu()
  if (!src) return
  const result = await window.mdpad.image.copy(toDisplaySrc(src, props.tab.filePath))
  if (result.ok) ElMessage.success(result.message)
  else ElMessage.error(result.message)
}

async function ctxCopyImageAddress(): Promise<void> {
  const src = ctxImage.value
  closeCtxMenu()
  if (!src) return
  try {
    await navigator.clipboard.writeText(src)
    ElMessage.success('图片地址已复制')
  } catch {
    ElMessage.error('复制失败')
  }
}

function ctxSelectImageSource(): void {
  const view = editorView
  const range = ctxImageRange
  closeCtxMenu()
  if (!view || !range) return
  view.dispatch({ selection: { anchor: range.from, head: range.to }, scrollIntoView: true })
  view.focus()
}

function selectedText(): string {
  if (!editorView) return ''
  const { main } = editorView.state.selection
  return editorView.state.sliceDoc(main.from, main.to)
}

async function ctxCopy(): Promise<void> {
  const text = selectedText()
  closeCtxMenu()
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    ElMessage.error('复制失败')
  }
}

async function ctxCut(): Promise<void> {
  const view = editorView
  const text = selectedText()
  closeCtxMenu()
  if (!view || !text) return
  try {
    await navigator.clipboard.writeText(text)
    const { main } = view.state.selection
    view.dispatch({ changes: { from: main.from, to: main.to }, userEvent: 'delete' })
    view.focus()
  } catch {
    ElMessage.error('剪切失败')
  }
}

async function ctxPaste(): Promise<void> {
  const view = editorView
  closeCtxMenu()
  if (!view) return
  try {
    const text = await navigator.clipboard.readText()
    if (!text) return
    const { main } = view.state.selection
    view.dispatch({
      changes: { from: main.from, to: main.to, insert: text },
      selection: { anchor: main.from + text.length },
      scrollIntoView: true,
      userEvent: 'input.paste'
    })
    view.focus()
  } catch {
    ElMessage.error('无法读取剪贴板，请使用 Ctrl+V')
  }
}

function ctxSelectAll(): void {
  const view = editorView
  closeCtxMenu()
  if (!view) return
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
  view.focus()
}

function ctxFind(): void {
  const view = editorView
  closeCtxMenu()
  if (!view) return
  openSearchPanel(view)
  view.focus()
}

onUnmounted(() => {
  unbindCtxDismiss?.()
  unbindCtxDismiss = null
})

/* ---------- Markdown 格式化快捷键（仅编辑器聚焦时生效） ---------- */

/** 用 marker 包裹选区；重复按下取消包裹（toggle） */
function wrapWithMarker(marker: string, placeholder: string) {
  return (view: EditorView): boolean => {
    const { state } = view
    const result = state.changeByRange((range) => {
      const selected = state.sliceDoc(range.from, range.to)
      const before = state.sliceDoc(Math.max(0, range.from - marker.length), range.from)
      const after = state.sliceDoc(range.to, Math.min(state.doc.length, range.to + marker.length))
      // 光标两侧已是 marker → 取消包裹
      if (before === marker && after === marker) {
        return {
          changes: [
            { from: range.from - marker.length, to: range.from },
            { from: range.to, to: range.to + marker.length }
          ],
          range: EditorSelection.range(range.from - marker.length, range.to - marker.length)
        }
      }
      // 选区已被 marker 包裹 → 取消包裹
      if (
        selected.length >= marker.length * 2 &&
        selected.startsWith(marker) &&
        selected.endsWith(marker)
      ) {
        const inner = selected.slice(marker.length, selected.length - marker.length)
        return {
          changes: { from: range.from, to: range.to, insert: inner },
          range: EditorSelection.range(range.from, range.from + inner.length)
        }
      }
      const body = selected || placeholder
      return {
        changes: { from: range.from, to: range.to, insert: marker + body + marker },
        range: EditorSelection.range(
          range.from + marker.length,
          range.from + marker.length + body.length
        )
      }
    })
    view.dispatch({
      changes: result.changes,
      selection: result.selection,
      scrollIntoView: true,
      userEvent: 'input'
    })
    view.focus()
    return true
  }
}

/** Ctrl+K：包裹为 [文字](url)，并选中 url 便于直接键入 */
function insertLinkCommand(view: EditorView): boolean {
  const { state } = view
  const result = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to) || '链接文字'
    const url = 'https://'
    const insert = `[${text}](${url})`
    const urlFrom = range.from + text.length + 3
    return {
      changes: { from: range.from, to: range.to, insert },
      range: EditorSelection.range(urlFrom, urlFrom + url.length)
    }
  })
  view.dispatch({
    changes: result.changes,
    selection: result.selection,
    scrollIntoView: true,
    userEvent: 'input'
  })
  view.focus()
  return true
}

const markdownFormatKeymap = keymap.of([
  { key: 'Mod-b', run: wrapWithMarker('**', '加粗文字'), preventDefault: true },
  { key: 'Mod-i', run: wrapWithMarker('*', '斜体文字'), preventDefault: true },
  { key: 'Mod-k', run: insertLinkCommand, preventDefault: true }
])

/**
 * Tab 不再使用 CodeMirror 的 indentWithTab：
 * 后者的语义是“缩进整行”，所以光标停在句尾按 Tab 会把整段往右推。
 * 这里区分两种情况：
 * - 行首（光标前只有空白）：插入一个缩进单位，用于列表 / 段落缩进；
 * - 行中、行尾：在光标处插入空格，只影响后面的文字。
 * 多行选区仍按整行缩进处理；Shift-Tab 保持整行反缩进。
 */
function tabCommand(view: EditorView, outdent: boolean): boolean {
  if (outdent) return indentLess(view)

  const state = view.state
  const unit = ' '.repeat(safeTabSize())
  const ranges = state.selection.ranges
  const spansLines = ranges.some(
    (range) => state.doc.lineAt(range.from).number !== state.doc.lineAt(range.to).number
  )
  if (spansLines) return indentMore(view)

  const range = state.selection.main
  if (!range.empty) return indentMore(view)

  // 行首插到光标处会形成行缩进；行中 / 行尾插到光标处只影响后面的文字，
  // 不会像 indentWithTab 那样把整行往右推。
  const insertAt = range.head
  view.dispatch({
    changes: { from: insertAt, insert: unit },
    selection: EditorSelection.cursor(insertAt + unit.length),
    scrollIntoView: true,
    userEvent: 'input'
  })
  return true
}

/**
 * 删除只剩下的列表 / 引用标记（如 `- `、`1. `、`> `）。
 * CodeMirror 的 markdownKeymap 在行首退格时会把标记换成空格，容易留下空引用；
 * 这里在光标位于行首、且整行只剩标记时直接删掉整行。
 */
function deleteEmptyMarkupLine(view: EditorView): boolean {
  const range = view.state.selection.main
  if (!range.empty) return false
  const line = view.state.doc.lineAt(range.head)
  if (range.head !== line.from) return false
  if (!/^\s*(?:(?:>\s*)+|(?:[-+*]|\d+[.)])\s*)$/.test(line.text)) return false

  const doc = view.state.doc
  if (line.to < doc.length) {
    view.dispatch({
      changes: { from: line.from, to: line.to + 1 },
      selection: EditorSelection.cursor(line.from),
      userEvent: 'delete'
    })
  } else if (line.from > 0) {
    view.dispatch({
      changes: { from: line.from - 1, to: line.to },
      selection: EditorSelection.cursor(line.from - 1),
      userEvent: 'delete'
    })
  } else {
    view.dispatch({
      changes: { from: line.from, to: line.to },
      selection: EditorSelection.cursor(line.from),
      userEvent: 'delete'
    })
  }
  return true
}

const emptyMarkupBackspaceKeymap = Prec.highest(
  keymap.of([{ key: 'Backspace', run: deleteEmptyMarkupLine, preventDefault: true }])
)

/** 设置文件可能被外部改坏；tabSize 非法会让 indentUnit 抛错，编辑器直接不挂载 */
function safeTabSize(): number {
  const n = Number(settings.value.tabSize)
  return Number.isFinite(n) && n > 0 ? Math.min(8, Math.floor(n)) : 2
}

/* ---------- 图片引用内联渲染（Base64 / 本地文件 / 远程地址） ---------- */
class EmbeddedImageWidget extends WidgetType {
  constructor(
    readonly displaySrc: string,
    readonly mdSrc: string,
    readonly alt: string,
    readonly badge: string,
    readonly bytes: number,
    readonly from: number,
    readonly to: number,
    readonly onOpen: (mdSrc: string, from: number) => void
  ) {
    super()
  }

  eq(other: EmbeddedImageWidget): boolean {
    return (
      other.displaySrc === this.displaySrc &&
      other.from === this.from &&
      other.to === this.to
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'md-embed-image'
    wrap.dataset.mdSrc = this.mdSrc
    wrap.title = `${this.alt || '图片'}　${this.badge}\n单击打开图片查看器（缩放 / 裁剪 / 复制）　Alt+单击选中源码`
    const img = document.createElement('img')
    img.alt = this.alt
    img.draggable = false
    // 图片解码完成前高度为 0，解码完成后会突然撑高；CodeMirror 不会自动
    // 监听子元素图片的 load，必须显式重测，否则高度表按 0 计算会露白。
    // 监听必须挂在 src 赋值之前：命中缓存时 load 会立即触发。
    const remeasure = (): void => {
      if (view.dom.isConnected) view.requestMeasure()
    }
    img.addEventListener('load', remeasure, { once: true })
    img.addEventListener('error', remeasure, { once: true })
    img.src = this.displaySrc
    const badge = document.createElement('span')
    badge.className = 'md-embed-badge'
    badge.textContent = this.badge
    wrap.append(img, badge)
    // 单击 = 打开查看器；Alt+单击 = 选中整段源码，方便直接删除
    wrap.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.altKey) {
        view.dispatch({ selection: { anchor: this.from, head: this.to }, scrollIntoView: true })
        view.focus()
        return
      }
      this.onOpen(this.mdSrc, this.from)
    })
    return wrap
  }

  ignoreEvent(): boolean {
    return false
  }
}


/** 扫描全文，把图片引用整段替换为缩略图 widget（data URI 与本地/远程图片同一套） */
function createImageWidgetPlugin(
  getDocPath: () => string | null,
  onOpen: (mdSrc: string, from: number) => void
) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      constructor(view: EditorView) {
        this.decorations = this.build(view)
      }

      update(u: ViewUpdate): void {
        // 不能只在 viewportChanged 时重建：图片滚出视口后如果丢掉 replace 装饰，
        // 原本被折叠的 1.3M 字符 base64 行会重新参与高度估算，滚动高度来回跳，
        // 快速滚动时就可能出现整片空白。装饰必须覆盖全文并在文档变化时重建。
        if (u.docChanged) this.decorations = this.build(u.view)
      }

      build(view: EditorView): DecorationSet {
        const ranges: Range<Decoration>[] = []
        const doc = view.state.doc
        const docPath = getDocPath()
        // 图片行通常很少；逐行扫描全文，保证 offscreen 图片也一直有 replace 装饰。
        for (let lineNo = 1; lineNo <= doc.lines; lineNo++) {
          const line = doc.line(lineNo)
          if (!line.text.includes('](')) continue
          for (const ref of scanImageRefs(line.text)) {
            const from = line.from + ref.index
            const to = from + ref.length
            const isData = /^data:image\//i.test(ref.src)
            const bytes = isData ? dataUriBytes(ref.src) : 0
            const badge = isData
              ? `${dataUriMime(ref.src).replace('image/', '').toUpperCase()} · ${formatBytes(bytes)}`
              : imageExtLabel(ref.src)
            ranges.push(
              Decoration.replace({
                widget: new EmbeddedImageWidget(
                  isData ? ref.src : toDisplaySrc(ref.src, docPath),
                  ref.src,
                  ref.alt,
                  badge,
                  bytes,
                  from,
                  to,
                  onOpen
                )
              }).range(from, to)
            )
          }
        }
        return Decoration.set(ranges, true)
      }
    },
    {
      decorations: (v) => v.decorations,
      // 把图片区间声明为原子区间（CodeMirror 官方机制）：
      // 1) 方向键 / 鼠标拖选会整段跨过，光标不会落进 base64 内部；
      // 2) Backspace / Delete / Ctrl+Backspace 等删除命令命中区间时整段删除——
      //    否则删掉一个字符（如结尾 ')'）就破坏 Markdown 语法，
      //    整段 base64 会以明文形式炸开暴露在编辑区。
      // 写法参照 @codemirror/view 内部 plugin→decorations facet 的接线方式：
      // facet 输入是函数，消费端（删除命令 / 光标移动）读 facet 后用实时 view
      // 调用，view.plugin() 会强制刷新插件，所以永远拿到最新区间。
      // 不能用 Facet.compute：它的 get 收到的是 state（无 .plugin），且
      // plugin 依赖槽位是静态的，区间变更不会触发重算。
      provide: (plugin) =>
        EditorView.atomicRanges.of(
          (view) => view.plugin(plugin)?.decorations ?? Decoration.none
        )
    }
  )
}

/* 图片解码 / 装饰重建后内容高度可能变小；如果 scrollTop 已被顶到旧高度之外，
   视口会落到一段没有行的空白区。几何变化后把越界的滚动位置夹回可滚动范围。 */
const viewportScrollGuard = ViewPlugin.fromClass(
  class {
    update(u: ViewUpdate): void {
      if (!u.geometryChanged) return
      const dom = u.view.scrollDOM
      const max = Math.max(0, dom.scrollHeight - dom.clientHeight)
      if (dom.scrollTop > max + 1) dom.scrollTop = max
    }
  }
)

/* ---------- AI 行级 Diff 审查装饰（红删块 + 绿增行 + 逐段 Yes/No） ---------- */

const setDiffReviewEffect = StateEffect.define<{
  filePath: string
  hunks: DiffHunk[]
}>()

class DiffOldHunkWidget extends WidgetType {
  constructor(
    readonly filePath: string,
    readonly hunk: DiffHunk,
    readonly index: number,
    readonly total: number
  ) {
    super()
  }

  eq(other: DiffOldHunkWidget): boolean {
    return (
      other.filePath === this.filePath &&
      other.hunk.id === this.hunk.id &&
      other.index === this.index &&
      other.total === this.total &&
      other.hunk.oldLines.length === this.hunk.oldLines.length &&
      other.hunk.newCount === this.hunk.newCount
    )
  }

  toDOM(): HTMLElement {
    const box = document.createElement('div')
    box.className = 'cm-ai-diff-block'

    const head = document.createElement('div')
    head.className = 'cm-ai-diff-hunk-head'

    const label = document.createElement('span')
    label.className = 'cm-ai-diff-hunk-title'
    label.textContent = `改动 ${this.index + 1}/${this.total}（-${this.hunk.oldLines.length} / +${this.hunk.newCount}）`
    head.appendChild(label)

    const actions = document.createElement('span')
    actions.className = 'cm-ai-diff-hunk-actions'

    const acceptBtn = document.createElement('button')
    acceptBtn.type = 'button'
    acceptBtn.className = 'cm-ai-diff-btn accept'
    acceptBtn.textContent = '✓ 接受'
    acceptBtn.onmousedown = (e) => e.preventDefault()
    acceptBtn.onclick = (e) => {
      e.stopPropagation()
      acceptDiffHunk(this.filePath, this.hunk.id)
    }

    const rejectBtn = document.createElement('button')
    rejectBtn.type = 'button'
    rejectBtn.className = 'cm-ai-diff-btn reject'
    rejectBtn.textContent = '✕ 拒绝'
    rejectBtn.onmousedown = (e) => e.preventDefault()
    rejectBtn.onclick = (e) => {
      e.stopPropagation()
      void rejectDiffHunk(this.filePath, this.hunk.id)
    }

    actions.appendChild(acceptBtn)
    actions.appendChild(rejectBtn)
    head.appendChild(actions)
    box.appendChild(head)

    if (this.hunk.oldLines.length) {
      const delWrap = document.createElement('div')
      delWrap.className = 'cm-ai-diff-del-lines'
      for (const lineText of this.hunk.oldLines.slice(0, 60)) {
        const row = document.createElement('div')
        row.className = 'cm-ai-diff-del-line'
        row.textContent = `- ${lineText}`
        delWrap.appendChild(row)
      }
      if (this.hunk.oldLines.length > 60) {
        const more = document.createElement('div')
        more.className = 'cm-ai-diff-del-line'
        more.textContent = `…其余 ${this.hunk.oldLines.length - 60} 行已折叠`
        delWrap.appendChild(more)
      }
      box.appendChild(delWrap)
    }
    return box
  }

  ignoreEvent(): boolean {
    return true
  }
}

function buildDiffDecorations(doc: EditorState['doc'], filePath: string, hunks: DiffHunk[]): DecorationSet {
  if (!filePath || !hunks.length) return Decoration.none
  const ranges: Range<Decoration>[] = []
  const totalLines = doc.lines
  const total = hunks.length

  hunks.forEach((hunk, idx) => {
    const startLineNo = Math.min(Math.max(1, hunk.newStart), totalLines)
    const startLine = doc.line(startLineNo)
    const insertSide = hunk.newStart > totalLines && hunk.newCount === 0 ? 1 : -1
    const widgetPos = insertSide === 1 ? startLine.to : startLine.from
    ranges.push(
      Decoration.widget({
        widget: new DiffOldHunkWidget(filePath, hunk, idx, total),
        block: true,
        side: insertSide
      }).range(widgetPos)
    )
    for (let offset = 0; offset < hunk.newCount; offset += 1) {
      const lineNo = hunk.newStart + offset
      if (lineNo < 1 || lineNo > totalLines) continue
      const line = doc.line(lineNo)
      ranges.push(Decoration.line({ class: 'cm-ai-diff-add' }).range(line.from))
    }
  })
  return Decoration.set(ranges, true)
}

const diffReviewField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDiffReviewEffect)) {
        return buildDiffDecorations(tr.state.doc, effect.value.filePath, effect.value.hunks)
      }
    }
    return tr.docChanged ? decos.map(tr.changes) : decos
  },
  provide: (field) => EditorView.decorations.from(field)
})

const activeDiffReview = computed(() => reviewForPath(props.tab.filePath))
const diffHunkCursor = ref(0)
const diffCompareVisible = ref(false)
const diffStats = computed(() => {
  const review = activeDiffReview.value
  if (!review) return { count: 0, added: 0, removed: 0 }
  let added = 0
  let removed = 0
  for (const h of review.hunks) {
    added += h.newCount
    removed += h.oldLines.length
  }
  return { count: review.hunks.length, added, removed }
})

function syncDiffDecorationsToView(): void {
  if (!editorView) return
  const review = reviewForPath(props.tab.filePath)
  editorView.dispatch({
    effects: setDiffReviewEffect.of({
      filePath: props.tab.filePath || '',
      hunks: review ? review.hunks : []
    })
  })
}

function scrollToDiffHunk(target: DiffHunk): boolean {
  if (!editorView) return false
  const lineNo = Math.min(Math.max(1, target.newStart), editorView.state.doc.lines)
  const line = editorView.state.doc.line(lineNo)
  editorView.dispatch({
    selection: { anchor: line.from },
    effects: EditorView.scrollIntoView(line.from, { y: 'center' })
  })
  editorView.focus()
  return true
}

function jumpDiffHunk(step: -1 | 1): boolean {
  const review = activeDiffReview.value
  if (!review || !review.hunks.length || !editorView) return false
  const total = review.hunks.length
  diffHunkCursor.value = (diffHunkCursor.value + step + total) % total
  return scrollToDiffHunk(review.hunks[diffHunkCursor.value])
}

function jumpToDiffHunk(target: DiffHunk): void {
  const review = activeDiffReview.value
  if (!review) return
  const index = review.hunks.findIndex((item) => item.id === target.id)
  if (index >= 0) diffHunkCursor.value = index
  diffCompareVisible.value = false
  void nextTick(() => scrollToDiffHunk(target))
}

function openDiffCompare(): void {
  if (!activeDiffReview.value) return
  diffCompareVisible.value = true
}

function acceptAllActiveDiff(): boolean {
  const path = props.tab.filePath
  if (!path || !reviewForPath(path)) return false
  acceptAllDiffHunks(path)
  ElMessage.success('已全部接受本文件的 AI 修改')
  return true
}

function rejectAllActiveDiff(): boolean {
  const path = props.tab.filePath
  if (!path || !reviewForPath(path)) return false
  void rejectAllDiffHunks(path)
  return true
}

/* ---------- 图片查看器（与预览模式共用同一组件） ---------- */

const viewerImages = ref<ViewerImage[]>([])
const viewerIndex = ref(-1)

/** 扫全文，得到与编辑器里缩略图一一对应的图片清单 */
function collectEditorImages(): ViewerImage[] {
  const doc = editorView?.state.doc
  if (!doc) return []
  const out: ViewerImage[] = []
  for (let lineNo = 1; lineNo <= doc.lines; lineNo++) {
    const text = doc.line(lineNo).text
    if (!text.includes('](')) continue
    for (const ref of scanImageRefs(text)) {
      out.push({
        src: toDisplaySrc(ref.src, props.tab.filePath),
        alt: ref.alt,
        mdSrc: ref.src,
        at: doc.line(lineNo).from + ref.index
      })
    }
  }
  return out
}

/** from 是点击的那张图的文档偏移；同一张图被引用多次时不再跳回第一张 */
function openViewerBySrc(mdSrc: string, from?: number): void {
  const images = collectEditorImages()
  if (!images.length) return
  let at = -1
  if (typeof from === 'number') at = images.findIndex((item) => item.at === from)
  if (at < 0) at = images.findIndex((item) => item.mdSrc === mdSrc)
  viewerImages.value = images
  viewerIndex.value = at >= 0 ? at : 0
}

function closeViewer(): void {
  viewerIndex.value = -1
}

/** 裁剪 / 缩放产生的新图贴着「正在查看的这张图」插入，文档仍是标准 Markdown。
 *  不能一律插在光标处：用户在看第 3 张图时，光标可能停在文件开头。 */
function insertFromViewer(markdown: string): void {
  const view = editorView
  const anchorSrc = viewerImages.value[viewerIndex.value]?.mdSrc
  if (view && anchorSrc) {
    const text = view.state.doc.toString()
    const at = text.indexOf(`](${anchorSrc})`)
    if (at >= 0) {
      const lineEnd = text.indexOf('\n', at)
      const insertAt = lineEnd < 0 ? text.length : lineEnd
      view.dispatch({
        changes: { from: insertAt, insert: `\n\n${markdown}` },
        userEvent: 'input'
      })
      ElMessage.success('已插入图片引用')
      return
    }
  }
  insertTextAtCursor(`${markdown}\n`)
  ElMessage.success('已插入图片引用')
}

/* ---------- 图片插入（粘贴 / 拖放 / 工具栏共用） ---------- */

function insertTextAtCursor(text: string): void {
  if (!editorView) return
  const sel = editorView.state.selection.main
  editorView.dispatch({
    changes: { from: sel.from, to: sel.to, insert: text },
    selection: { anchor: sel.from + text.length },
    scrollIntoView: true,
    userEvent: 'input'
  })
  editorView.focus()
}

/**
 * 逐张嵌入并插入。targetTabId 是认领请求时的活动标签：嵌入是异步的
 * （缩放 / Base64 编码），期间用户可能已切到别的标签（编辑器随 key 重建或
 * 随 SplitView 复用重绑），剩余图片必须中止，不能写进切换后的文档。
 */
async function insertImages(files: File[], targetTabId: string): Promise<void> {
  for (const file of files) {
    try {
      const img = await embedImageFile(
        file,
        settings.value.imageMaxWidth,
        undefined,
        settings.value.imageEmbedFormat
      )
      if (props.tab.id !== targetTabId || !editorView) return
      if (settings.value.imageStorageMode === 'assets' && props.tab.filePath) {
        const saved = await window.mdpad.image.save(img.dataUri, props.tab.filePath, img.alt)
        if (props.tab.id !== targetTabId || !editorView) return
        if (saved.ok && saved.path) {
          insertTextAtCursor(`![${img.alt}](${saved.path})\n`)
          continue
        }
        ElMessage.warning(saved.message || '保存到 assets/ 失败，已改用 Base64 内嵌')
      }
      insertTextAtCursor(`${markdownImageSyntax(img)}\n`)
    } catch (e) {
      ElMessage.error(`图片插入失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }
}

const editorFontSize = computed(() => `${settings.value.fontSize}px`)
const editorFontFamily = computed(() => settings.value.fontFamily)

function getLanguageExtension(category: FileCategory) {
  switch (category) {
    case 'markdown': return markdown()
    case 'json': return json()
    case 'javascript': return javascript()
    case 'typescript': return javascript({ typescript: true })
    case 'html': return html()
    case 'css': return css()
    case 'python': return python()
    case 'xml': return xml()
    case 'yaml': return yaml()
    // 纯文本 / 未知类型不做语法高亮：套用 Markdown 会把 #、* 等符号误染色
    default: return []
  }
}

/* ---------- 按标签保存编辑器状态 ---------- */

/**
 * savedEditorStates 在 ../lib/editorStateStore 中定义，必须是模块级单例；
 * 这里只保留当前挂载标签的局部游标。
 */
let mountedTabId = props.tab.id
let mountedCategory: FileCategory = props.tab.fileCategory
let scrollRaf = 0

/** CodeMirror 的 doc 统一使用 \n；store 里可能保留文件原始的 \r\n，比较前先归一化 */
function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function createStateForTab(
  tabId: string,
  category: FileCategory,
  content: string,
  cursorLine = 1,
  cursorCol = 1
): EditorState {
  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      // 直接写 store，而不是 emit 给父组件：
      // 保存下来的 EditorState 可能在另一个组件实例里复用，listener 不能捕获旧实例
      updateTabContent(tabId, update.state.doc.toString())
    }
    // 同步光标位置到状态栏
    const pos = update.state.selection.main.head
    const line = update.state.doc.lineAt(pos)
    updateTabCursor(tabId, line.number, pos - line.from + 1)
  })

  const state = EditorState.create({
    doc: content,
    extensions: [
      basicSetup,
      syntaxHighlighting(markdownSyntaxStyle),
      getLanguageExtension(category),
      search(),
      // basicSetup 已内置 searchKeymap / commentKeymap，此处补 Tab 缩进、格式化及 AI Diff 审查快捷键
      keymap.of([
        { key: 'Tab', run: (view) => tabCommand(view, false), preventDefault: true },
        { key: 'Shift-Tab', run: (view) => tabCommand(view, true), preventDefault: true },
        { key: 'Mod-Shift-y', run: () => acceptAllActiveDiff(), preventDefault: true },
        { key: 'Mod-Shift-n', run: () => rejectAllActiveDiff(), preventDefault: true },
        { key: 'Alt-]', run: () => jumpDiffHunk(1), preventDefault: true },
        { key: 'Alt-[', run: () => jumpDiffHunk(-1), preventDefault: true }
      ]),
      // 加粗 / 斜体 / 链接只在 Markdown 文档里生效：
      // 在 .json / .py 中按 Ctrl+B 插入 ** 包裹属于误操作
      ...(category === 'markdown' ? [markdownFormatKeymap, emptyMarkupBackspaceKeymap] : []),
      createImageWidgetPlugin(() => props.tab.filePath, (mdSrc, from) => openViewerBySrc(mdSrc, from)),
      diffReviewField,
      viewportScrollGuard,
      updateListener,
      wrapCompartment.of(settings.value.wordWrap ? [EditorView.lineWrapping] : []),
      tabSizeCompartment.of([
        EditorState.tabSize.of(safeTabSize()),
        indentUnit.of(' '.repeat(safeTabSize()))
      ])
    ]
  })

  // 新建 state 时默认在开头；按标签记录的行列恢复光标
  if (cursorLine > 1 || cursorCol > 1) {
    const line = state.doc.line(Math.min(Math.max(cursorLine, 1), state.doc.lines))
    const pos = line.from + Math.min(Math.max(cursorCol - 1, 0), line.length)
    return state.update({ selection: { anchor: pos } }).state
  }
  return state
}

function saveCurrentState(): void {
  if (!editorView) return
  const top = editorView.scrollDOM.scrollTop
  const left = editorView.scrollDOM.scrollLeft
  savedEditorStates.set(mountedTabId, {
    state: editorView.state,
    category: mountedCategory,
    scrollTop: top,
    scrollLeft: left
  })
  updateTabScroll(mountedTabId, top)
}

function restoreScroll(top: number, left: number): void {
  if (!editorView) return
  const targetTabId = mountedTabId
  const apply = (): void => {
    if (!editorView || mountedTabId !== targetTabId) return
    editorView.scrollDOM.scrollTop = top
    editorView.scrollDOM.scrollLeft = left
  }
  // 先同步写回一次，避免 dispatch 后第一帧就露出被重置的视口；
  // setState 后 CodeMirror 还会重新测量，再在后续几帧持续写回。
  apply()
  requestAnimationFrame(() => {
    apply()
    requestAnimationFrame(apply)
  })
  setTimeout(apply, 120)
}

function handleEditorScroll(): void {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    if (!editorView) return
    updateTabScroll(mountedTabId, editorView.scrollDOM.scrollTop)
  })
}

function activateTab(nextTab: TabInfo): void {
  if (!editorView) {
    mountedTabId = nextTab.id
    mountedCategory = nextTab.fileCategory
    createEditor()
    return
  }

  const hadFocus = editorView.hasFocus
  saveCurrentState()
  mountedTabId = nextTab.id
  mountedCategory = nextTab.fileCategory

  const saved = savedEditorStates.get(nextTab.id)
  if (
    saved &&
    saved.category === nextTab.fileCategory &&
    normalizeEol(saved.state.doc.toString()) === normalizeEol(nextTab.content)
  ) {
    editorView.setState(saved.state)
  } else {
    savedEditorStates.delete(nextTab.id)
    editorView.setState(
      createStateForTab(
        nextTab.id,
        nextTab.fileCategory,
        nextTab.content,
        nextTab.cursorLine,
        nextTab.cursorCol
      )
    )
  }

  applyEditorSettings()
  restoreScroll(saved?.scrollTop ?? nextTab.scrollTop ?? 0, saved?.scrollLeft ?? 0)
  if (hadFocus) editorView.focus()

  const pos = editorView.state.selection.main.head
  const line = editorView.state.doc.lineAt(pos)
  updateTabCursor(nextTab.id, line.number, pos - line.from + 1)
}

function createEditor(): void {
  if (!editorRef.value) return

  const saved = savedEditorStates.get(props.tab.id)
  const state =
    saved &&
    saved.category === props.tab.fileCategory &&
    normalizeEol(saved.state.doc.toString()) === normalizeEol(props.tab.content)
      ? saved.state
      : createStateForTab(
          props.tab.id,
          props.tab.fileCategory,
          props.tab.content,
          props.tab.cursorLine,
          props.tab.cursorCol
        )

  editorView = new EditorView({
    state,
    parent: editorRef.value
  })
  mountedTabId = props.tab.id
  mountedCategory = props.tab.fileCategory
  applyEditorSettings()
  restoreScroll(saved?.scrollTop ?? props.tab.scrollTop ?? 0, saved?.scrollLeft ?? 0)
  editorView.scrollDOM.addEventListener('scroll', handleEditorScroll, { passive: true })
}

/** 将当前设置推送到已存在的编辑器实例 */
function applyEditorSettings(): void {
  if (!editorView) return
  editorView.dispatch({
    effects: [
      wrapCompartment.reconfigure(settings.value.wordWrap ? [EditorView.lineWrapping] : []),
      tabSizeCompartment.reconfigure([
        EditorState.tabSize.of(safeTabSize()),
        indentUnit.of(' '.repeat(safeTabSize()))
      ])
    ]
  })
  syncDiffDecorationsToView()
}

// 待审查 Diff 变化时即时刷新编辑区内的红删绿增标记
watch(activeDiffReview, (review) => {
  if (!review) diffCompareVisible.value = false
  diffHunkCursor.value = 0
  syncDiffDecorationsToView()
})

onMounted(() => {
  createEditor()
  // 请求发出时编辑器可能尚未挂载（如预览模式下粘贴自动切回编辑模式），
  // 挂载后认领尚未被消费的一次性请求
  if (props.tab.id === activeTabId.value) {
    const files = claimImageInsertRequest()
    if (files) void insertImages(files, props.tab.id)
  }
})

onUnmounted(() => {
  saveCurrentState()
  // 标签已关闭才丢弃状态；切换视图模式 / 分屏只是暂时卸载，状态要保留
  if (!tabs.value.some((t) => t.id === mountedTabId)) {
    savedEditorStates.delete(mountedTabId)
  }
  if (scrollRaf) {
    cancelAnimationFrame(scrollRaf)
    scrollRaf = 0
  }
  if (editorView) {
    editorView.scrollDOM.removeEventListener('scroll', handleEditorScroll)
    editorView.destroy()
  }
  editorView = null
})

// 设置变化实时生效（无需重开标签）
watch(() => [settings.value.wordWrap, settings.value.tabSize], applyEditorSettings)

// 图片插入请求（粘贴 / 拖放 / 工具栏）：只由当前活动标签的编辑器认领，
// 请求是一次性的（认领即清空），不会被后续挂载的编辑器重放
watch(imageInsertRequest, (req) => {
  if (!req) return
  if (props.tab.id !== activeTabId.value) return
  const files = claimImageInsertRequest()
  if (files) void insertImages(files, props.tab.id)
})

// 切换标签时复用同一个 EditorView，换入目标标签保存的 EditorState，
// 撤销栈、光标、选区与滚动位置都不会丢
watch(() => props.tab.id, () => {
  if (props.tab.id === mountedTabId) return
  activateTab(props.tab)
})

// 外部文件被重新加载：丢弃旧 EditorState，用新内容重建
watch(() => props.tab.reloadToken, () => {
  if (!editorView) return
  const top = props.tab.scrollTop ?? 0
  savedEditorStates.delete(props.tab.id)
  editorView.setState(
    createStateForTab(props.tab.id, props.tab.fileCategory, props.tab.content, 1, 1)
  )
  applyEditorSettings()
  restoreScroll(top, 0)
})

// 预览里的复选框会直接写回内容；编辑区必须接收这次外部变更，
// 否则会出现“预览已取消勾选、源码仍勾着”。保留当前光标位置。
watch(() => props.tab.content, (next) => {
  if (!editorView || props.tab.id !== mountedTabId) return
  const current = editorView.state.doc.toString()
  if (normalizeEol(current) === normalizeEol(next)) return
  const inserted = normalizeEol(next)
  const top = editorView.scrollDOM.scrollTop
  const left = editorView.scrollDOM.scrollLeft

  // 只替换真正变化的片段，而不是整篇重建。预览里的 +1、勾选、下一阶段
  // 通常只改一行，局部替换不会改变可视区域高度，也不会把视口甩回顶部。
  let from = 0
  const maxPrefix = Math.min(current.length, inserted.length)
  while (from < maxPrefix && current.charCodeAt(from) === inserted.charCodeAt(from)) from += 1
  let toCurrent = current.length
  let toInserted = inserted.length
  while (
    toCurrent > from &&
    toInserted > from &&
    current.charCodeAt(toCurrent - 1) === inserted.charCodeAt(toInserted - 1)
  ) {
    toCurrent -= 1
    toInserted -= 1
  }

  const changes = editorView.state.changes({
    from,
    to: toCurrent,
    insert: inserted.slice(from, toInserted)
  })
  editorView.dispatch({
    changes,
    selection: editorView.state.selection.map(changes),
    scrollIntoView: false
  })
  // 兼容极端情况下 CodeMirror 的重新测量：再把用户原来的滚动位置写回。
  restoreScroll(top, left)
})

// 另存为可能改变文件类型（如 .txt -> .md）：语言扩展需要重建，
// 但这是显式换类型，允许丢失旧的撤销栈
watch(() => props.tab.fileCategory, (next) => {
  if (props.tab.id !== mountedTabId) return
  if (next === mountedCategory) return
  if (!editorView) {
    mountedCategory = next
    createEditor()
    return
  }
  const top = editorView.scrollDOM.scrollTop
  const left = editorView.scrollDOM.scrollLeft
  savedEditorStates.delete(props.tab.id)
  mountedCategory = next
  editorView.setState(
    createStateForTab(props.tab.id, next, props.tab.content, props.tab.cursorLine, props.tab.cursorCol)
  )
  applyEditorSettings()
  restoreScroll(top, left)
})
</script>

<template>
  <div class="editor-pane-shell">
    <div v-if="activeDiffReview" class="diff-review-bar" role="region" aria-label="AI 修改审查">
      <span class="diff-review-info">
        <b>AI 修改审查</b>
        <span>剩 {{ diffStats.count }} 处（<em class="add">+{{ diffStats.added }}</em> / <em class="del">-{{ diffStats.removed }}</em>）</span>
      </span>
      <div class="diff-review-actions">
        <button type="button" class="compare" title="并排查看修改前后的完整内容" @click="openDiffCompare">
          前后对比
        </button>
        <button type="button" title="上一处 (Alt+[)" @click="jumpDiffHunk(-1)">↑ 上一处</button>
        <button type="button" title="下一处 (Alt+])" @click="jumpDiffHunk(1)">↓ 下一处</button>
        <button type="button" class="accept" title="一键全部接受 (Ctrl+Shift+Y)" @click="acceptAllActiveDiff">
          ✓ 全部接受 <kbd>Ctrl+Shift+Y</kbd>
        </button>
        <button type="button" class="reject" title="全部撤销 (Ctrl+Shift+N)" @click="rejectAllActiveDiff">
          ✕ 全部拒绝 <kbd>Ctrl+Shift+N</kbd>
        </button>
      </div>
    </div>
    <div
      class="editor-pane"
      :class="{ 'no-gutter': !settings.showLineNumbers }"
      ref="editorRef"
      @contextmenu="onEditorContextMenu"
    ></div>
  </div>

  <DiffCompareDialog
    :visible="diffCompareVisible"
    :review="activeDiffReview"
    @close="diffCompareVisible = false"
    @jump="jumpToDiffHunk"
  />

  <Teleport to="body">
    <div
      v-if="ctxVisible"
      ref="ctxMenuRef"
      class="ctx-menu"
      :style="{ left: ctxX + 'px', top: ctxY + 'px' }"
    >
      <div class="ctx-item" :class="{ disabled: !ctxHasSelection }" @click="ctxCut">
        <AppIcon name="close" :size="13" /><span>剪切</span><kbd>Ctrl+X</kbd>
      </div>
      <div class="ctx-item" :class="{ disabled: !ctxHasSelection }" @click="ctxCopy">
        <AppIcon name="copy" :size="13" /><span>复制</span><kbd>Ctrl+C</kbd>
      </div>
      <div class="ctx-item" @click="ctxPaste">
        <AppIcon name="file" :size="13" /><span>粘贴</span><kbd>Ctrl+V</kbd>
      </div>
      <div class="ctx-item" @click="ctxSelectAll">
        <AppIcon name="columns" :size="13" /><span>全选</span><kbd>Ctrl+A</kbd>
      </div>
      <div class="ctx-divider"></div>
      <div class="ctx-item" @click="ctxFind">
        <AppIcon name="search" :size="13" /><span>查找替换</span><kbd>Ctrl+F</kbd>
      </div>
      <template v-if="ctxImage">
        <div class="ctx-divider"></div>
        <div class="ctx-item" @click="ctxOpenImage">
          <AppIcon name="image" :size="13" /><span>打开图片查看器</span>
        </div>
        <div class="ctx-item" @click="ctxCopyImage">
          <AppIcon name="copy" :size="13" /><span>复制图片</span><kbd>位图</kbd>
        </div>
        <div class="ctx-item" @click="ctxCopyImageAddress">
          <AppIcon name="external" :size="13" /><span>复制图片地址</span>
        </div>
        <div class="ctx-item" @click="ctxSelectImageSource">
          <AppIcon name="markdown" :size="13" /><span>选中图片源码</span>
        </div>
      </template>
    </div>
  </Teleport>

  <Teleport to="body">
    <ImageViewer
      v-if="viewerIndex >= 0"
      :images="viewerImages"
      :start-index="viewerIndex"
      :doc-path="tab.filePath"
      @close="closeViewer"
      @insert="insertFromViewer"
    />
  </Teleport>
</template>

<style scoped>
.editor-pane-shell {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

.diff-review-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--el-color-primary) 26%, var(--md-border));
  background: color-mix(in srgb, var(--el-color-primary) 8%, var(--md-surface));
  font-size: 12px;
  flex-shrink: 0;
}

.diff-review-info {
  display: flex;
  align-items: center;
  gap: 8px;
}

.diff-review-info em {
  font-style: normal;
  font-weight: 600;
}

.diff-review-info em.add {
  color: #1f883d;
}

.diff-review-info em.del {
  color: #cf222e;
}

.diff-review-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.diff-review-actions button {
  padding: 3px 9px;
  border: 1px solid var(--md-border);
  border-radius: 5px;
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  font-size: 11.5px;
  cursor: pointer;
}

.diff-review-actions button.compare {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
  font-weight: 600;
}

.diff-review-actions button.accept {
  border-color: #1f883d;
  background: #1f883d;
  color: #fff;
}

.diff-review-actions button.reject {
  border-color: #cf222e;
  color: #cf222e;
}

.diff-review-actions kbd {
  margin-left: 4px;
  padding: 0 4px;
  border: 1px solid currentColor;
  border-radius: 3px;
  font-size: 9.5px;
  opacity: 0.8;
}

.editor-pane {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--md-reading-bg);
}

.editor-pane :deep(.cm-ai-diff-add) {
  background: color-mix(in srgb, #2da44e 18%, transparent);
}

.editor-pane :deep(.cm-ai-diff-block) {
  margin: 4px 0 2px;
  border: 1px solid color-mix(in srgb, var(--md-border) 85%, transparent);
  border-left: 3px solid #cf222e;
  border-radius: 5px;
  background: color-mix(in srgb, #ff8182 10%, var(--md-surface));
  overflow: hidden;
  font-size: 12px;
}

.editor-pane :deep(.cm-ai-diff-hunk-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 8px;
  background: color-mix(in srgb, var(--md-soft-bg) 80%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--md-border) 60%, transparent);
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.editor-pane :deep(.cm-ai-diff-hunk-actions) {
  display: inline-flex;
  gap: 5px;
}

.editor-pane :deep(.cm-ai-diff-btn) {
  padding: 1px 8px;
  border: 1px solid var(--md-border);
  border-radius: 4px;
  background: var(--md-surface);
  font-size: 11px;
  cursor: pointer;
}

.editor-pane :deep(.cm-ai-diff-btn.accept) {
  border-color: #1f883d;
  background: #1f883d;
  color: #fff;
}

.editor-pane :deep(.cm-ai-diff-btn.reject) {
  border-color: #cf222e;
  color: #cf222e;
}

.editor-pane :deep(.cm-ai-diff-del-lines) {
  padding: 2px 0;
}

.editor-pane :deep(.cm-ai-diff-del-line) {
  padding: 0 10px;
  background: color-mix(in srgb, #f85149 18%, transparent);
  color: color-mix(in srgb, #b62324 88%, var(--el-text-color-primary));
  text-decoration: line-through;
  white-space: pre-wrap;
  word-break: break-all;
}

.editor-pane :deep(.cm-editor) {
  height: 100%;
  font-size: v-bind(editorFontSize);
}

.editor-pane :deep(.cm-scroller) {
  overflow: auto;
  font-family: v-bind(editorFontFamily);
  line-height: 1.65;
}

.editor-pane :deep(.cm-content) {
  padding: 24px 28px 56px;
}

.editor-pane :deep(.cm-gutters) {
  border-right: 1px solid var(--md-border);
  background: var(--md-reading-bg);
}

.editor-pane :deep(.cm-activeLineGutter) {
  background: var(--el-color-primary-light-9);
}

/* 关闭行号时隐藏 gutter */
.editor-pane.no-gutter :deep(.cm-gutters) {
  display: none;
}

.editor-pane :deep(.cm-searchMatch) {
  background: var(--el-color-warning-light-7);
}

.editor-pane :deep(.cm-searchMatch-selected) {
  background: var(--el-color-primary-light-5);
}

/* CodeMirror 默认浅色选区在深色主题里会形成浅底浅字；统一改为跟随强调色的深色半透明选区 */
.editor-pane :deep(.cm-selectionBackground) {
  background: var(--md-selection-bg) !important;
}

.editor-pane :deep(.cm-content) ::selection {
  background: var(--md-selection-bg);
  color: var(--md-selection-fg);
}

/* 内嵌图片缩略图（Base64 Data URI 的可视化表示） */
.editor-pane :deep(.md-embed-image) {
  position: relative;
  display: inline-block;
  margin: 6px 0;
  padding: 4px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
  cursor: pointer;
  vertical-align: top;
  max-width: 100%;
}

.editor-pane :deep(.md-embed-image:hover) {
  border-color: var(--el-color-primary);
}

.editor-pane :deep(.md-embed-image img) {
  display: block;
  max-width: 100%;
  max-height: 220px;
  border-radius: 4px;
}

.editor-pane :deep(.md-embed-badge) {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 1px 6px;
  border-radius: 3px;
  background: rgba(0, 0, 0, 0.55);
  color: #ffffff;
  font-size: 10px;
  line-height: 1.6;
  pointer-events: none;
}
</style>
