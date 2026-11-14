<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, computed } from 'vue'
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
import { EditorState, EditorSelection } from '@codemirror/state'
import type { Range } from '@codemirror/state'
import { keymap, ViewPlugin, Decoration, WidgetType } from '@codemirror/view'
import type { ViewUpdate, DecorationSet } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import { search } from '@codemirror/search'
import { ElMessage } from 'element-plus'
import type { TabInfo, FileCategory } from '../../../shared/types'
import { settings, updateTabCursor, activeTabId, imageInsertRequest, claimImageInsertRequest, tabs, updateTabContent, updateTabScroll } from '../store'
import {
  embedImageFile,
  markdownImageSyntax,
  dataUriBytes,
  dataUriMime,
  formatBytes
} from '../lib/imageEmbed'
import { wrapCompartment, tabSizeCompartment } from '../lib/editorCompartments'
import { savedEditorStates } from '../lib/editorStateStore'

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

/* ---------- 内嵌图片（Base64 Data URI）内联渲染 ---------- */

const DATA_IMAGE_RE = /!\[([^\]]*)\]\((data:image\/[A-Za-z0-9+.-]+;base64,[^)\s]+)\)/g

class EmbeddedImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly bytes: number,
    readonly from: number,
    readonly to: number
  ) {
    super()
  }

  eq(other: EmbeddedImageWidget): boolean {
    return other.src === this.src && other.from === this.from && other.to === this.to
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'md-embed-image'
    wrap.title = `${this.alt}　${formatBytes(this.bytes)}（Base64 内嵌于文档）\n单击选中源码，可直接删除或复制`
    const img = document.createElement('img')
    img.src = this.src
    img.alt = this.alt
    img.draggable = false
    const badge = document.createElement('span')
    badge.className = 'md-embed-badge'
    badge.textContent = `${dataUriMime(this.src).replace('image/', '').toUpperCase()} · ${formatBytes(this.bytes)}`
    wrap.append(img, badge)
    // 点击缩略图 = 选中整段 Markdown 源码，删除 / 复制都直观
    wrap.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      view.dispatch({ selection: { anchor: this.from, head: this.to }, scrollIntoView: true })
      view.focus()
    })
    return wrap
  }

  ignoreEvent(): boolean {
    return false
  }
}

/** 扫描全文，把 ![alt](data:image/...) 整段替换为缩略图 widget */
const embeddedImageViewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = this.build(view)
    }

    update(u: ViewUpdate): void {
      if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view)
    }

    build(view: EditorView): DecorationSet {
      const ranges: Range<Decoration>[] = []
      const doc = view.state.doc
      // 只扫描当前可见区域：大文档里逐行扫全文会拖慢每次按键；
      // 滚动时 viewportChanged 会重新构建可见区域的装饰。
      for (const visible of view.visibleRanges) {
        let pos = visible.from
        while (pos <= visible.to) {
          const line = doc.lineAt(pos)
          if (line.text.includes('](data:image/')) {
            DATA_IMAGE_RE.lastIndex = 0
            let m: RegExpExecArray | null
            while ((m = DATA_IMAGE_RE.exec(line.text)) !== null) {
              if (m[0].length === 0) {
                DATA_IMAGE_RE.lastIndex++
                continue
              }
              const from = line.from + m.index
              const to = from + m[0].length
              ranges.push(
                Decoration.replace({
                  widget: new EmbeddedImageWidget(m[2], m[1] || 'image', dataUriBytes(m[2]), from, to)
                }).range(from, to)
              )
            }
          }
          if (line.to >= visible.to) break
          pos = line.to + 1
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
      const img = await embedImageFile(file, settings.value.imageMaxWidth)
      if (props.tab.id !== targetTabId || !editorView) return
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
      // basicSetup 已内置 searchKeymap / commentKeymap，此处补 Tab 缩进与格式化键
      keymap.of([indentWithTab]),
      // 加粗 / 斜体 / 链接只在 Markdown 文档里生效：
      // 在 .json / .py 中按 Ctrl+B 插入 ** 包裹属于误操作
      ...(category === 'markdown' ? [markdownFormatKeymap] : []),
      embeddedImageViewPlugin,
      updateListener,
      wrapCompartment.of(settings.value.wordWrap ? [EditorView.lineWrapping] : []),
      tabSizeCompartment.of([
        EditorState.tabSize.of(settings.value.tabSize),
        indentUnit.of(' '.repeat(settings.value.tabSize))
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
  // setState 后 CodeMirror 会重新测量、把选区滚入视野，可能把 scrollTop 归零；
  // 在后续几帧持续写回，等布局稳定后再交付滚动位置。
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
        EditorState.tabSize.of(settings.value.tabSize),
        indentUnit.of(' '.repeat(settings.value.tabSize))
      ])
    ]
  })
}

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
  <div
    class="editor-pane"
    :class="{ 'no-gutter': !settings.showLineNumbers }"
    ref="editorRef"
  ></div>
</template>

<style scoped>
.editor-pane {
  flex: 1;
  overflow: auto;
  height: 100%;
  background: var(--md-editor-bg);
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
  background: var(--md-editor-bg);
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
