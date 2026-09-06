<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, computed } from 'vue'
import { EditorView, basicSetup } from 'codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { python } from '@codemirror/lang-python'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'
import { Compartment, EditorState, EditorSelection } from '@codemirror/state'
import type { Range } from '@codemirror/state'
import { keymap, ViewPlugin, Decoration, WidgetType } from '@codemirror/view'
import type { ViewUpdate, DecorationSet } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import { search } from '@codemirror/search'
import { ElMessage } from 'element-plus'
import type { TabInfo, FileCategory } from '../../../shared/types'
import { settings, updateTabCursor, activeTabId, imageInsertRequest, claimImageInsertRequest } from '../store'
import {
  embedImageFile,
  markdownImageSyntax,
  dataUriBytes,
  dataUriMime,
  formatBytes
} from '../lib/imageEmbed'

const props = defineProps<{
  tab: TabInfo
}>()

const emit = defineEmits<{
  'update-content': [content: string]
}>()

const editorRef = ref<HTMLElement | null>(null)
let editorView: EditorView | null = null

/* 可运行时替换的扩展槽：设置变化时无需重建编辑器 */
const wrapCompartment = new Compartment()
const tabSizeCompartment = new Compartment()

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
      for (let i = 1; i <= doc.lines; i++) {
        const line = doc.line(i)
        // 先做廉价子串判断，跳过不含内嵌图片的行（含 MB 级 base64 巨行）
        if (!line.text.includes('](data:image/')) continue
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
    default: return markdown()
  }
}

function createEditor(): void {
  if (!editorRef.value) return

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      emit('update-content', update.state.doc.toString())
    }
    // 同步光标位置到状态栏
    const pos = update.state.selection.main.head
    const line = update.state.doc.lineAt(pos)
    updateTabCursor(props.tab.id, line.number, pos - line.from + 1)
  })

  const state = EditorState.create({
    doc: props.tab.content,
    extensions: [
      basicSetup,
      getLanguageExtension(props.tab.fileCategory),
      search(),
      // basicSetup 已内置 searchKeymap / commentKeymap，此处补 Tab 缩进与格式化键
      keymap.of([indentWithTab]),
      markdownFormatKeymap,
      embeddedImageViewPlugin,
      updateListener,
      wrapCompartment.of(settings.value.wordWrap ? [EditorView.lineWrapping] : []),
      tabSizeCompartment.of(EditorState.tabSize.of(settings.value.tabSize))
    ]
  })

  editorView = new EditorView({
    state,
    parent: editorRef.value
  })
}

/** 将当前设置推送到已存在的编辑器实例 */
function applyEditorSettings(): void {
  if (!editorView) return
  editorView.dispatch({
    effects: [
      wrapCompartment.reconfigure(settings.value.wordWrap ? [EditorView.lineWrapping] : []),
      tabSizeCompartment.reconfigure(EditorState.tabSize.of(settings.value.tabSize))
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
  editorView?.destroy()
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

// 切换标签时重建编辑器
watch(() => props.tab.id, () => {
  editorView?.destroy()
  editorView = null
  if (editorRef.value) {
    while (editorRef.value.firstChild) {
      editorRef.value.removeChild(editorRef.value.firstChild)
    }
    createEditor()
  }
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
  padding: 8px 0;
}

.editor-pane :deep(.cm-gutters) {
  border-right: 1px solid var(--el-border-color-lighter);
  background: var(--el-bg-color);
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
