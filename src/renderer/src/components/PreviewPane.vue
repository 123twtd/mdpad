<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import markdownItKatex from '@vscode/markdown-it-katex'
import hljs from '../lib/highlight'
import 'katex/dist/katex.min.css'
import type { FileCategory } from '../../../shared/types'

const props = defineProps<{
  content: string
  fileCategory: FileCategory
  /** 当前文档的绝对路径；用于把相对图片解析到文档所在目录 */
  filePath: string | null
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

// 只把 ``` / ~~~ 围栏当代码块；4 空格缩进按正文段落处理。
// 这样从聊天、网页粘贴来的缩进正文不会再变成灰底代码框。
md.block.ruler.at('code', () => false)

// 缩进正文不再作为代码块，但仍按原始缩进量给段落留出左边距，
// 让“缩进”在预览里可见，而不是被 Markdown 直接吃掉。
const defaultParagraphOpen = md.renderer.rules.paragraph_open
md.renderer.rules.paragraph_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  const lines = (env as { sourceLines?: string[] } | undefined)?.sourceLines
  const start = token.map?.[0]
  if (lines && start !== undefined) {
    const spaces = (lines[start] ?? '').replace(/\t/g, '    ').match(/^ {2,}/)?.[0].length ?? 0
    if (spaces >= 4) {
      token.attrJoin('class', 'md-indented')
      token.attrSet('style', `padding-left:${Math.min(spaces / 2, 6)}em`)
    }
  }
  return defaultParagraphOpen
    ? defaultParagraphOpen(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options)
}

// markdown-it 默认 validateLink 拒绝 data: 协议，会把内嵌图片直接丢弃；
// 这里仅放行我们自己写入的 data:image/，其余链接仍走默认安全校验。
const defaultValidateLink = md.validateLink.bind(md)
md.validateLink = (url: string): boolean => {
  if (/^data:image\//i.test(url.trim())) return true
  return defaultValidateLink(url)
}

// 数学公式：行内 $...$ / 块级 $$...$$ 与 ```math 围栏
md.use(markdownItKatex, { throwOnError: false, enableFencedBlocks: true })

/* ---------- 相对路径图片解析 ---------- */

/** 取文件所在目录（同时支持 Windows 反斜杠与 POSIX 斜杠） */
function dirOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return idx > 0 ? filePath.slice(0, idx) : ''
}

/** 规范化路径中的 . / ..，保留 Windows 盘符 */
function normalizePath(input: string): string {
  const slashed = input.replace(/\\/g, '/')
  const drive = /^[A-Za-z]:/.exec(slashed)?.[0] ?? ''
  const isPosixAbsolute = !drive && slashed.startsWith('/')
  const rest = drive ? slashed.slice(drive.length) : slashed
  const parts = rest.split('/')
  const out: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop()
      else if (!isPosixAbsolute) out.push('..')
      continue
    }
    out.push(part)
  }
  const joined = out.join('/')
  if (drive) return `${drive}/${joined}`
  if (isPosixAbsolute) return `/${joined}`
  return joined
}

/** 绝对路径 -> file:// URL；保留中文/空格，转义 # 与 ? */
function toFileUrl(absPath: string): string {
  const normalized = absPath.replace(/\\/g, '/')
  const encoded = encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F')
  return normalized.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`
}

/**
 * 把 Markdown 中的图片 src 重写为浏览器可加载的绝对 URL。
 * - data: / http(s): / file: 等已有协议保持不变
 * - Windows 绝对路径（C:/...）直接转 file://
 * - 相对路径以当前文档目录为基准，而不是预览页所在的 out/renderer 目录
 */
function resolveImageSrc(src: string, docPath: string | null): string | null {
  const raw = src.trim()
  if (!raw) return null
  // Windows 绝对路径要先于“协议”判断，否则 C:/ 会被当成 c: 协议
  if (/^[A-Za-z]:[\\/]/.test(raw)) return toFileUrl(normalizePath(raw))
  // 已有协议（data: / https: / http: / file: / mailto: 等）不重写
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null
  if (!docPath) return null
  if (raw.startsWith('//')) return null // UNC / 协议相对地址交给浏览器
  const dir = dirOf(docPath)
  if (!dir) return null
  return toFileUrl(normalizePath(`${dir}/${raw}`))
}

// markdown-it 默认的图片渲染规则；在其之前改写 src，保留原有 alt/title/尺寸属性
const defaultImageRule = md.renderer.rules.image
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  const src = token.attrGet('src')
  if (typeof src === 'string' && src) {
    const rewritten = resolveImageSrc(src, props.filePath)
    if (rewritten) token.attrSet('src', rewritten)
  }
  return defaultImageRule
    ? defaultImageRule(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options)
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

/*
 * 任务列表（GFM）：markdown-it 核心不识别 - [ ] / - [x]，
 * 直接渲染会原样显示 “[ ]” 文本，而 README / 语法指南都写明支持。
 * 在 inline 阶段之后把行首标记替换成只读复选框（改动仍需回到编辑区）。
 */
md.core.ruler.after('inline', 'task-lists', (state) => {
  const tokens = state.tokens
  for (let i = 2; i < tokens.length; i++) {
    if (tokens[i].type !== 'inline') continue
    if (tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue
    const children = tokens[i].children
    const first = children?.[0]
    if (!children || !first || first.type !== 'text') continue
    const matched = /^\[([ xX])\]\s+/.exec(first.content)
    if (!matched) continue
    first.content = first.content.slice(matched[0].length)
    tokens[i].content = tokens[i].content.slice(matched[0].length)
    const checkbox = new state.Token('html_inline', '', 0)
    checkbox.content = `<input class="task-checkbox" type="checkbox" disabled${matched[1] === ' ' ? '' : ' checked'}> `
    children.unshift(checkbox)
    tokens[i - 2].attrJoin('class', 'task-list-item')
  }
})

/**
 * 预览层“救回”被代码围栏吞掉的内嵌图片。
 *
 * 场景：用户在未闭合的代码块里粘贴/插入 Base64 图片，或把结束围栏写成了
 * “```r”这类带额外字符的行。markdown-it 会按 CommonMark 把后续内容全部当成
 * 代码，于是图片只显示成一长串 `![image](data:image/...)` 文本。
 *
 * 这里只针对本应用写入的、超长的 data:image Base64 行：在图片前临时补结束围栏，
 * 图片后重新打开同一围栏，让图片能正常预览；源码本身不修改。普通代码示例里的
 * 短 data URI 不会被误伤。
 */
function liftEmbeddedImagesOutOfFencedCode(source: string): string {
  const lines = source.split('\n')
  let fence: { marker: string; length: number; info: string } | null = null
  let changed = false
  const out: string[] = []

  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence.marker &&
        fenceMatch[1].length >= fence.length &&
        fenceMatch[2].trim() === ''
      ) {
        fence = null
        out.push(line)
        continue
      }

      const isEmbeddedImage =
        line.length > 512 &&
        /^\s*!\[[^\]]*\]\(data:image\/[A-Za-z0-9+.-]+;base64,[A-Za-z0-9+/=]+\)\s*$/.test(line)
      if (isEmbeddedImage) {
        const marker = fence.marker.repeat(fence.length)
        out.push(marker, '', line, '', marker + fence.info)
        changed = true
        continue
      }

      out.push(line)
      continue
    }

    if (fenceMatch) {
      fence = { marker: fenceMatch[1][0], length: fenceMatch[1].length, info: fenceMatch[2] }
    }
    out.push(line)
  }

  return changed ? out.join('\n') : source
}

const renderedHtml = computed(() => {
  if (props.fileCategory === 'markdown') {
    const source = liftEmbeddedImagesOutOfFencedCode(props.content)
    return md.render(source, { sourceLines: source.split('\n') })
  }
  // 非 Markdown 文件：按类型高亮为代码预览，而不是整块纯黑文本
  const langMap: Record<FileCategory, string | null> = {
    markdown: null,
    json: 'json',
    yaml: 'yaml',
    xml: 'xml',
    html: 'xml',
    css: 'css',
    javascript: 'javascript',
    typescript: 'typescript',
    python: 'python',
    text: null,
    other: null
  }
  const lang = langMap[props.fileCategory]
  if (lang && hljs.getLanguage(lang)) {
    try {
      return `<pre class="hljs plain-text-preview"><code>${hljs.highlight(props.content, {
        language: lang,
        ignoreIllegals: true
      }).value}</code></pre>`
    } catch {
      /* 回退到纯文本 */
    }
  }
  return `<pre class="plain-text-preview"><code>${md.utils.escapeHtml(props.content)}</code></pre>`
})

/** 预览中的链接不能在窗口内导航（会把整个应用替换成网页），外链交给系统浏览器 */
function handleContentClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null
  const image = target?.closest('img')
  if (image) {
    e.preventDefault()
    lightbox.value = { src: image.src, alt: image.alt }
    return
  }
  const anchor = target?.closest('a')
  if (!anchor) return
  const href = anchor.getAttribute('href') ?? ''
  if (!href || href.startsWith('#')) return
  e.preventDefault()
  if (/^(https?|mailto):/i.test(href)) void window.mdpad.shell.openExternal(href)
}

/* ---------- 预览图片放大 ---------- */

const lightbox = ref<{ src: string; alt: string } | null>(null)

function closeLightbox(): void {
  lightbox.value = null
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && lightbox.value) closeLightbox()
}

/**
 * 原生 HTML <img> 不会经过 markdown-it 的图片渲染规则；
 * 渲染完成后把相对路径/Windows 绝对路径统一改写成 file:// URL。
 */
async function rewriteRawHtmlImages(): Promise<void> {
  await nextTick()
  const root = previewRef.value?.querySelector('.preview-content')
  if (!root) return
  for (const image of root.querySelectorAll('img[src]')) {
    const raw = image.getAttribute('src')?.trim()
    if (!raw) continue
    const rewritten = resolveImageSrc(raw, props.filePath)
    if (rewritten) image.setAttribute('src', rewritten)
  }
}

watch(renderedHtml, () => {
  void rewriteRawHtmlImages()
})

onMounted(() => {
  void rewriteRawHtmlImages()
  window.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="preview-pane" ref="previewRef">
    <div class="preview-content markdown-body" v-html="renderedHtml" @click="handleContentClick"></div>
  </div>

  <Teleport to="body">
    <div v-if="lightbox" class="image-lightbox" @click.self="closeLightbox">
      <button class="lightbox-close" title="关闭 (Esc)" @click="closeLightbox">
        <span>×</span>
      </button>
      <img :src="lightbox.src" :alt="lightbox.alt" @click.stop />
    </div>
  </Teleport>
</template>

<style scoped>
.preview-pane {
  flex: 1;
  overflow: auto;
  height: 100%;
  padding: 48px 64px 80px;
  background: var(--md-editor-bg);
}

.preview-content {
  max-width: 780px;
  margin: 0 auto;
  font-size: 16px;
  line-height: 1.85;
  color: var(--el-text-color-primary);
  word-wrap: break-word;
}

/* Markdown 样式 - GitHub 风格 */
.preview-content :deep(h1) {
  margin: 0.45em 0 0.7em;
  padding-bottom: 0.35em;
  border-bottom: 1px solid var(--md-border);
  font-size: 2.05em;
  font-weight: 650;
  letter-spacing: -0.045em;
  line-height: 1.25;
}
.preview-content :deep(h2) {
  margin: 1.5em 0 0.65em;
  padding-bottom: 0.3em;
  border-bottom: 1px solid var(--md-border);
  font-size: 1.45em;
  font-weight: 650;
  letter-spacing: -0.025em;
}
.preview-content :deep(h3) { margin: 1.35em 0 0.55em; font-size: 1.18em; font-weight: 650; }
.preview-content :deep(h4) { margin: 1.2em 0 0.5em; font-size: 1em; font-weight: 650; }
.preview-content :deep(p) { margin: 0.8em 0; }
.preview-content :deep(.katex-block) {
  margin: 0.4em 0 1em;
  padding: 10px 14px;
  overflow-x: auto;
  background: var(--el-fill-color-lighter);
  border-left: 3px solid var(--el-color-primary-light-5);
  border-radius: 0 6px 6px 0;
}
.preview-content :deep(.katex-block .katex-display) {
  margin: 0;
  text-align: left;
}
.preview-content :deep(.katex-block .katex) {
  text-align: left;
}
.preview-content :deep(a) { color: var(--el-color-primary); text-decoration: none; }
.preview-content :deep(a:hover) { text-decoration: underline; }
.preview-content :deep(blockquote) { margin: 1em 0; padding: 0.5em 1em; border-left: 4px solid var(--el-color-primary-light-5); background: var(--el-fill-color-light); color: var(--el-text-color-secondary); }
.preview-content :deep(code) { background: var(--el-fill-color); padding: 2px 6px; border-radius: 4px; font-size: 0.9em; font-family: 'Cascadia Code', 'Consolas', monospace; }
.preview-content :deep(pre) {
  margin: 1.2em 0;
  padding: 18px 20px;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-code-bg);
  overflow-x: auto;
}
.preview-content :deep(pre code) { background: transparent; padding: 0; }
.preview-content :deep(pre.hljs) { color: var(--md-code-text); }
.preview-content :deep(.hljs-comment),
.preview-content :deep(.hljs-quote) { color: var(--md-code-comment); font-style: italic; }
.preview-content :deep(.hljs-keyword),
.preview-content :deep(.hljs-selector-tag),
.preview-content :deep(.hljs-deletion) { color: var(--md-code-keyword); }
.preview-content :deep(.hljs-string),
.preview-content :deep(.hljs-doctag),
.preview-content :deep(.hljs-regexp),
.preview-content :deep(.hljs-link) { color: var(--md-code-string); }
.preview-content :deep(.hljs-number),
.preview-content :deep(.hljs-literal),
.preview-content :deep(.hljs-variable),
.preview-content :deep(.hljs-template-variable),
.preview-content :deep(.hljs-symbol),
.preview-content :deep(.hljs-bullet) { color: var(--md-code-number); }
.preview-content :deep(.hljs-title),
.preview-content :deep(.hljs-section),
.preview-content :deep(.hljs-selector-id),
.preview-content :deep(.hljs-type),
.preview-content :deep(.hljs-title.class_),
.preview-content :deep(.hljs-class .hljs-title) { color: var(--md-code-title); }
.preview-content :deep(.hljs-tag),
.preview-content :deep(.hljs-name),
.preview-content :deep(.hljs-attribute),
.preview-content :deep(.hljs-attr),
.preview-content :deep(.hljs-addition) { color: var(--md-code-attr); }
.preview-content :deep(.hljs-built_in),
.preview-content :deep(.hljs-builtin-name) { color: var(--md-code-builtin); }
.preview-content :deep(.hljs-meta),
.preview-content :deep(.hljs-meta .hljs-keyword) { color: var(--md-code-meta); }
.preview-content :deep(.hljs-params),
.preview-content :deep(.hljs-property),
.preview-content :deep(.hljs-operator),
.preview-content :deep(.hljs-punctuation),
.preview-content :deep(.hljs-subst) { color: var(--md-code-text); }
.preview-content :deep(.hljs-emphasis) { font-style: italic; }
.preview-content :deep(.hljs-strong) { font-weight: 700; }
.preview-content :deep(ul), .preview-content :deep(ol) { padding-left: 2em; margin: 0.5em 0; }
.preview-content :deep(li) { margin: 0.3em 0; }
.preview-content :deep(.task-list-item) { list-style: none; }
.preview-content :deep(.task-checkbox) { margin-right: 0.4em; vertical-align: middle; }
.preview-content :deep(table) { border-collapse: collapse; width: 100%; margin: 1em 0; }
.preview-content :deep(th), .preview-content :deep(td) { border: 1px solid var(--el-border-color); padding: 8px 12px; text-align: left; }
.preview-content :deep(th) { background: var(--el-fill-color-light); font-weight: 600; }
.preview-content :deep(img) {
  max-width: 100%;
  border-radius: 10px;
  box-shadow: 0 5px 20px rgba(15, 23, 42, 0.08);
  cursor: zoom-in;
}
.preview-content :deep(hr) { border: none; border-top: 1px solid var(--el-border-color-lighter); margin: 2em 0; }
/* ==高亮== 渲染目标：GitHub 风格高亮黄，深浅色主题下均可读 */
.preview-content :deep(mark) { background: rgba(255, 212, 0, 0.35); color: inherit; padding: 0.05em 0.2em; border-radius: 2px; }

.plain-text-preview {
  font-family: 'Cascadia Code', 'Consolas', monospace;
  white-space: pre;
  word-break: normal;
  font-size: 13px;
  line-height: 1.65;
  padding: 20px 24px;
  border: 1px solid var(--el-border-color-extra-light);
  border-radius: 10px;
  margin: 0;
  color: var(--md-code-text);
  background: var(--md-code-bg);
}

@media (max-width: 720px) {
  .preview-pane { padding: 28px 24px 56px; }
  .preview-content { font-size: 15px; }
}

/* 预览图片放大层 */
.image-lightbox {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 48px;
  background: rgba(0, 0, 0, 0.78);
  cursor: zoom-out;
}

.image-lightbox img {
  max-width: 92vw;
  max-height: 88vh;
  border-radius: 6px;
  box-shadow: 0 12px 48px rgba(0, 0, 0, 0.45);
  cursor: default;
}

.lightbox-close {
  position: absolute;
  top: 18px;
  right: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.35);
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.35);
  color: #ffffff;
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
}

.lightbox-close:hover {
  background: rgba(255, 255, 255, 0.18);
}
</style>
