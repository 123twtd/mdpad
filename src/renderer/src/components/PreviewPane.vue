<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import hljs from 'highlight.js'
import type { FileCategory } from '../../../shared/types'

const props = defineProps<{
  content: string
  fileCategory: FileCategory
}>()

const previewRef = ref<HTMLElement | null>(null)

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: true,
  highlight(str: string, lang: string): string {
    if (lang && hljs.getLanguage(lang)) {
      try {
        return `<pre class="hljs"><code>${hljs.highlight(str, { language: lang }).value}</code></pre>`
      } catch { /* 忽略 */ }
    }
    return `<pre class="hljs"><code>${md.utils.escapeHtml(str)}</code></pre>`
  }
})

// markdown-it 默认 validateLink 拒绝 data: 协议，会把内嵌图片直接丢弃；
// 这里仅放行我们自己写入的 data:image/，其余链接仍走默认安全校验。
const defaultValidateLink = md.validateLink.bind(md)
md.validateLink = (url: string): boolean => {
  if (/^data:image\//i.test(url.trim())) return true
  return defaultValidateLink(url)
}

/*
 * ==高亮== 语法（Typora / Obsidian 风格，markdown-it 核心不支持，自实现）：
 * - 仅同一行内成对的 ==...== 生效
 * - 内容非空且首尾不是空白，避免把 “a == b == c” 这类普通等号误判为高亮
 * - 连续三个等号（===）不处理，避免与 setext 标题等歧义
 * - 内容交给 md.parseInline 重新解析（返回 inline 包装 token，实际内容在其 children），
 *   支持 ==**加粗**== 等嵌套；行内代码规则优先级在本规则之前，
 *   反引号内的 ==x== 不受影响
 */
function markRule(state: { pos: number; posMax: number; src: string; env: unknown; tokens: unknown[]; md: { parseInline: (src: string, env: unknown) => { children?: unknown[] }[] }; push: (type: string, tag: string, nesting: number) => { markup: string } }, silent: boolean): boolean {
  const src = state.src
  const start = state.pos
  if (src.charCodeAt(start) !== 0x3d /* = */ || src.charCodeAt(start + 1) !== 0x3d) return false
  if (src.charCodeAt(start + 2) === 0x3d) return false
  let close = -1
  for (let i = start + 2; i + 1 < state.posMax; i++) {
    const c = src.charCodeAt(i)
    if (c === 0x0a) break
    if (c === 0x3d && src.charCodeAt(i + 1) === 0x3d && src.charCodeAt(i + 2) !== 0x3d) {
      close = i
      break
    }
  }
  if (close < 0) return false
  const content = src.slice(start + 2, close)
  if (content.length === 0) return false
  const isWs = (c: number): boolean => c === 0x20 || c === 0x09
  if (isWs(content.charCodeAt(0)) || isWs(content.charCodeAt(content.length - 1))) return false
  if (silent) return true
  const open = state.push('mark_open', 'mark', 1)
  open.markup = '=='
  const wrapped = state.md.parseInline(content, state.env as never)
  for (const wrapper of wrapped) {
    for (const t of wrapper.children ?? []) state.tokens.push(t)
  }
  const closing = state.push('mark_close', 'mark', -1)
  closing.markup = '=='
  state.pos = close + 2
  return true
}
md.inline.ruler.after('emphasis', 'mark', markRule as never)

const renderedHtml = computed(() => {
  if (props.fileCategory === 'markdown') {
    return md.render(props.content)
  }
  // 非 Markdown 文件：显示为代码块
  return `<pre class="plain-text-preview"><code>${md.utils.escapeHtml(props.content)}</code></pre>`
})

watch(renderedHtml, () => {
  // 内容更新后可以在这里处理滚动同步
})
</script>

<template>
  <div class="preview-pane" ref="previewRef">
    <div class="preview-content markdown-body" v-html="renderedHtml"></div>
  </div>
</template>

<style scoped>
.preview-pane {
  flex: 1;
  overflow: auto;
  height: 100%;
  padding: 20px 32px;
  background: var(--el-bg-color);
}

.preview-content {
  max-width: 860px;
  margin: 0 auto;
  line-height: 1.7;
  color: var(--el-text-color-primary);
  word-wrap: break-word;
}

/* Markdown 样式 - GitHub 风格 */
.preview-content :deep(h1) { font-size: 2em; margin: 0.67em 0; padding-bottom: 0.3em; border-bottom: 1px solid var(--el-border-color-lighter); }
.preview-content :deep(h2) { font-size: 1.5em; margin: 0.83em 0; padding-bottom: 0.3em; border-bottom: 1px solid var(--el-border-color-lighter); }
.preview-content :deep(h3) { font-size: 1.25em; margin: 1em 0; }
.preview-content :deep(h4) { font-size: 1em; margin: 1.33em 0; }
.preview-content :deep(p) { margin: 0.8em 0; }
.preview-content :deep(a) { color: var(--el-color-primary); text-decoration: none; }
.preview-content :deep(a:hover) { text-decoration: underline; }
.preview-content :deep(blockquote) { margin: 1em 0; padding: 0.5em 1em; border-left: 4px solid var(--el-color-primary-light-5); background: var(--el-fill-color-light); color: var(--el-text-color-secondary); }
.preview-content :deep(code) { background: var(--el-fill-color); padding: 2px 6px; border-radius: 4px; font-size: 0.9em; font-family: 'Cascadia Code', 'Consolas', monospace; }
.preview-content :deep(pre) { background: var(--el-fill-color); padding: 16px; border-radius: 6px; overflow-x: auto; margin: 1em 0; }
.preview-content :deep(pre code) { background: transparent; padding: 0; }
.preview-content :deep(ul), .preview-content :deep(ol) { padding-left: 2em; margin: 0.5em 0; }
.preview-content :deep(li) { margin: 0.3em 0; }
.preview-content :deep(table) { border-collapse: collapse; width: 100%; margin: 1em 0; }
.preview-content :deep(th), .preview-content :deep(td) { border: 1px solid var(--el-border-color); padding: 8px 12px; text-align: left; }
.preview-content :deep(th) { background: var(--el-fill-color-light); font-weight: 600; }
.preview-content :deep(img) { max-width: 100%; border-radius: 4px; }
.preview-content :deep(hr) { border: none; border-top: 1px solid var(--el-border-color-lighter); margin: 2em 0; }
/* ==高亮== 渲染目标：GitHub 风格高亮黄，深浅色主题下均可读 */
.preview-content :deep(mark) { background: rgba(255, 212, 0, 0.35); color: inherit; padding: 0.05em 0.2em; border-radius: 2px; }

.plain-text-preview {
  font-family: 'Cascadia Code', 'Consolas', monospace;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
