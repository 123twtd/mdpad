<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import markdownItKatex from '@vscode/markdown-it-katex'
import katex from 'katex'
import hljs from '../lib/highlight'
import 'katex/dist/katex.min.css'
import type { FileCategory } from '../../../shared/types'
import { installMarkdownCompat, normalizeLeadingTabs, normalizeTabSize } from '../../../shared/markdownCompat'
import { installProgressBlock } from '../../../shared/progressMarkdown'
import { settings } from '../store'
import AppIcon from './AppIcon.vue'
import ImageViewer from './ImageViewer.vue'
import type { ViewerImage } from '../lib/imageViewer'
import { resolveImageSrc } from '../lib/imagePath'
import { fitContextMenuPosition } from '../utils/contextMenuPosition'
import { bindContextMenuDismiss } from '../utils/contextMenuDismiss'
import {
  currentPeriodKey,
  currentStageIndex,
  findProgressBlock,
  parseProgressSpec,
  updateProgressFields
} from '../../../shared/progressDirective'

const props = defineProps<{
  content: string
  fileCategory: FileCategory
  /** 当前文档的绝对路径；用于把相对图片解析到文档所在目录 */
  filePath: string | null
}>()

const emit = defineEmits<{
  'update-content': [content: string]
}>()

const previewRef = ref<HTMLElement | null>(null)
const copyNotice = ref('')
let copyNoticeTimer: ReturnType<typeof setTimeout> | null = null
const progressNow = ref(new Date())
let progressClock: ReturnType<typeof setInterval> | null = null

/**
 * 预览渲染的输入源。小文档继续逐键即时更新；
 * 大文档改为停手后再渲染，避免每个按键都同步跑整篇 markdown + KaTeX。
 */
const PREVIEW_IMMEDIATE_LIMIT = 16000
const PREVIEW_DEBOUNCE_MS = 200
const previewContent = ref(props.content)
/**
 * HTML 预览默认执行脚本：现代 HTML 页面（尤其 Canvas 游戏）通常由 JS 生成主体，
 * 默认关闭会只剩静态 HUD，用户会误判为黑屏。脚本仍限制在 sandbox iframe 内，
 * 需要静态预览时可手动关闭。
 */
const allowHtmlScripts = ref(true)
const htmlFrameRef = ref<HTMLIFrameElement | null>(null)
/** sandbox 与 key 同一次刷新一起切换，避免先改 sandbox 再改 key 造成二次重载。 */
const htmlFrameSandbox = ref('allow-scripts')
const htmlFrameLoading = ref(false)
let htmlLoadingTimer: ReturnType<typeof setTimeout> | null = null
/** 改变 key 会销毁并重建 iframe，用来实现真正的“刷新预览”。 */
const htmlFrameKey = ref(0)
let previewTimer: ReturnType<typeof setTimeout> | null = null
let htmlFrameCleanup: (() => void) | null = null

function cancelPreviewTimer(): void {
  if (previewTimer !== null) {
    clearTimeout(previewTimer)
    previewTimer = null
  }
}

function beginHtmlFrameLoad(): void {
  if (htmlLoadingTimer !== null) {
    clearTimeout(htmlLoadingTimer)
    htmlLoadingTimer = null
  }
  htmlFrameLoading.value = props.fileCategory === 'html'
  if (!htmlFrameLoading.value) return
  // load 事件丢失时不能让“加载中”永久盖住页面。
  htmlLoadingTimer = setTimeout(() => {
    htmlFrameLoading.value = false
    htmlLoadingTimer = null
  }, 4000)
}

function finishHtmlFrameLoad(): void {
  if (htmlLoadingTimer !== null) {
    clearTimeout(htmlLoadingTimer)
    htmlLoadingTimer = null
  }
  // load 之后脚本还要跑一帧；短暂保留提示，避免正好看到 canvas 还是 0 的那一帧。
  htmlLoadingTimer = setTimeout(() => {
    htmlFrameLoading.value = false
    htmlLoadingTimer = null
  }, 120)
}

function setHtmlScripts(enabled: boolean): void {
  if (allowHtmlScripts.value === enabled) return
  allowHtmlScripts.value = enabled
  htmlFrameSandbox.value = enabled ? 'allow-scripts' : 'allow-same-origin'
  beginHtmlFrameLoad()
  htmlFrameKey.value += 1
  flashCopyNotice(enabled ? '已开启脚本执行' : '已关闭脚本执行')
}

function onHtmlScriptToggle(event: Event): void {
  const target = event.target as HTMLInputElement | null
  setHtmlScripts(Boolean(target?.checked))
}

watch(
  () => props.content,
  (value) => {
    if (value.length <= PREVIEW_IMMEDIATE_LIMIT) {
      cancelPreviewTimer()
      previewContent.value = value
      return
    }
    cancelPreviewTimer()
    previewTimer = setTimeout(() => {
      previewContent.value = value
      previewTimer = null
    }, PREVIEW_DEBOUNCE_MS)
  }
)

// 切换标签时立即换成新文件内容，不能在防抖窗口里先显示上一个文件
watch(
  () => props.filePath,
  () => {
    allowHtmlScripts.value = true
    htmlFrameSandbox.value = 'allow-scripts'
    cancelPreviewTimer()
    detachHtmlFrameGuards()
    beginHtmlFrameLoad()
    htmlFrameKey.value += 1
    previewContent.value = props.content
  }
)

function flashCopyNotice(text: string): void {
  copyNotice.value = text
  if (copyNoticeTimer) clearTimeout(copyNoticeTimer)
  copyNoticeTimer = setTimeout(() => {
    copyNotice.value = ''
    copyNoticeTimer = null
  }, 1600)
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // file:// 或受限环境下退回临时 textarea
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    area.remove()
  }
}

async function copyAll(): Promise<void> {
  await copyText(props.content)
  flashCopyNotice('全文已复制')
}

/** 把预览内链接交给系统处理，绝不让 iframe 自己导航成白屏。 */
function handlePreviewNavigation(href: string, rawHref = ''): void {
  const target = href.trim()
  const raw = rawHref.trim()
  if (!target && !raw) {
    flashCopyNotice('预览内表单提交已拦截')
    return
  }
  // 只有用户明确写出的 http(s)/mailto 外链才交给系统浏览器；
  // 相对链接和 file: 链接一律拦截，避免打开不存在的文件或把整个 iframe 导航走。
  if (/^(https?|mailto):/i.test(raw) || (!raw && /^(https?|mailto):/i.test(target))) {
    void window.mdpad.shell.openExternal(raw || target)
    flashCopyNotice('已在系统浏览器打开链接')
    return
  }
  flashCopyNotice('已拦截预览内跳转')
}

/** 真正重建 iframe；脚本开关保持当前状态。 */
function refreshHtmlPreview(): void {
  cancelPreviewTimer()
  previewContent.value = props.content
  beginHtmlFrameLoad()
  htmlFrameKey.value += 1
  flashCopyNotice('预览已刷新')
}

function detachHtmlFrameGuards(): void {
  htmlFrameCleanup?.()
  htmlFrameCleanup = null
}

/** 脚本关闭时 iframe 与父页面同源，直接在 iframe document 上拦链接。 */
function guardHtmlFrame(): void {
  detachHtmlFrameGuards()
  const frame = htmlFrameRef.value
  if (!frame) return
  let doc: Document | null = null
  try {
    doc = frame.contentDocument
  } catch {
    doc = null
  }
  if (!doc) return
  const onClick = (event: MouseEvent): void => {
    if (event.defaultPrevented) return
    const target = event.target as HTMLElement | null
    const anchor = target?.closest('a[href]') as HTMLAnchorElement | null
    if (!anchor) return
    const raw = anchor.getAttribute('href') ?? ''
    if (!raw || raw.startsWith('#')) return
    event.preventDefault()
    event.stopPropagation()
    handlePreviewNavigation(anchor.href || raw, raw)
  }
  const onSubmit = (event: Event): void => {
    event.preventDefault()
    flashCopyNotice('预览内表单提交已拦截')
  }
  doc.addEventListener('click', onClick, false)
  doc.addEventListener('submit', onSubmit, false)
  htmlFrameCleanup = () => {
    doc?.removeEventListener('click', onClick, false)
    doc?.removeEventListener('submit', onSubmit, false)
  }
}

function onHtmlFrameLoad(): void {
  finishHtmlFrameLoad()
  const frame = htmlFrameRef.value
  let href = ''
  try {
    href = frame?.contentWindow?.location.href || ''
  } catch {
    href = ''
  }
  // 兜底：如果链接仍然让 iframe 整页导航走了，立刻重建回原 srcdoc，避免白屏。
  if (href && href !== 'about:srcdoc' && !href.startsWith('about:srcdoc#') && !href.startsWith('about:blank')) {
    htmlFrameKey.value += 1
    flashCopyNotice('预览内跳转已拦截，已恢复原页面')
    return
  }
  guardHtmlFrame()
}

/** 脚本开启时 iframe 是独立 origin，由注入脚本 postMessage 回来。 */
function onHtmlFrameMessage(event: MessageEvent): void {
  if (event.source !== htmlFrameRef.value?.contentWindow) return
  const data = event.data as { __mdpadHtmlNav?: unknown; href?: unknown; raw?: unknown } | null
  if (!data || data.__mdpadHtmlNav !== true) return
  handlePreviewNavigation(
    typeof data.href === 'string' ? data.href : '',
    typeof data.raw === 'string' ? data.raw : ''
  )
}

/**
 * sandbox=allow-scripts 时父页面拿不到 contentDocument。
 * 在 HTML 里注入一段只做导航拦截的脚本，避免组件点击把 iframe 导航到不存在的页面。
 */
function htmlNavigationGuard(): string {
  return `<script>(function(){var send=function(href,raw){try{parent.postMessage({__mdpadHtmlNav:true,href:href,raw:raw},'*')}catch(e){}};document.addEventListener('click',function(e){if(e.defaultPrevented)return;var t=e.target;var a=t&&t.closest?t.closest('a[href]'):null;if(!a)return;var raw=a.getAttribute('href')||'';if(!raw||raw.charAt(0)==='#')return;e.preventDefault();send(a.href||raw,raw)},false);document.addEventListener('submit',function(e){e.preventDefault();send('','')},false)})();<\/script>`
}

/**
 * 游戏/Canvas 页面常在 iframe 还没完成布局时执行 resize()，拿到 0 宽高后把画布锁死。
 * 在 load 后的几个帧里补发 resize，让页面有机会按真实视口重新计算。
 */
function htmlResizeKick(): string {
  return `<script>(function(){var kick=function(){try{window.dispatchEvent(new Event('resize'))}catch(e){}};var raf=window.requestAnimationFrame||function(fn){return setTimeout(fn,16)};var boot=function(){raf(function(){raf(kick)});setTimeout(kick,120);setTimeout(kick,480)};if(document.readyState==='complete')boot();else window.addEventListener('load',boot,{once:true})})();<\/script>`
}

function applyHtmlScriptNonce(html: string): string {
  const nonce = window.mdpad?.cspNonce || ''
  if (!nonce) return html
  // 只改 <script> 开始标签；先去掉用户自带 nonce，避免重复属性让旧值生效。
  return html.replace(/<script\b[^>]*>/gi, (tag) => {
    const cleaned = tag.replace(/\snonce\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    return cleaned.replace(/^<script\b/i, `<script nonce="${nonce}"`)
  })
}

function injectHtmlPreviewScripts(html: string): string {
  const scripts = `${htmlNavigationGuard()}${htmlResizeKick()}`
  let injected = html
  if (/<\/body>/i.test(html)) injected = html.replace(/<\/body>/i, `${scripts}</body>`)
  else if (/<\/html>/i.test(html)) injected = html.replace(/<\/html>/i, `${scripts}</html>`)
  else injected = `${html}${scripts}`
  return applyHtmlScriptNonce(injected)
}

/* ---------- 预览内查找（Ctrl+F / F3） ----------
 * 用 CSS Custom Highlight API 上色，不往渲染结果里插 DOM，
 * 因此不会破坏 KaTeX、代码高亮和任务复选框的结构。 */

const FIND_LIMIT = 5000
const HL_ALL = 'mdpad-find'
const HL_CURRENT = 'mdpad-find-current'

const findVisible = ref(false)
const findQuery = ref('')
const findIndex = ref(0)
const findCount = ref(0)
const findInputRef = ref<HTMLInputElement | null>(null)
let findRanges: Range[] = []
let findTimer: ReturnType<typeof setTimeout> | null = null

const highlightCtor = (window as unknown as {
  Highlight?: new (...ranges: Range[]) => unknown
}).Highlight
const highlightRegistry = (CSS as unknown as {
  highlights?: Map<string, unknown>
}).highlights

function clearFindHighlights(): void {
  highlightRegistry?.delete(HL_ALL)
  highlightRegistry?.delete(HL_CURRENT)
}

function collectFindRanges(query: string): Range[] {
  const root = previewRef.value?.querySelector('.preview-content')
  if (!root || !query) return []
  const needle = query.toLowerCase()
  const ranges: Range[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode() as Text | null
  while (node && ranges.length < FIND_LIMIT) {
    // 跳过复制按钮等控件文字，只搜正文
    if (!node.parentElement?.closest('button, script, style')) {
      const haystack = (node.textContent ?? '').toLowerCase()
      let at = haystack.indexOf(needle)
      while (at !== -1 && ranges.length < FIND_LIMIT) {
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + needle.length)
        ranges.push(range)
        at = haystack.indexOf(needle, at + needle.length)
      }
    }
    node = walker.nextNode() as Text | null
  }
  return ranges
}

function applyFindHighlights(): void {
  clearFindHighlights()
  if (!highlightCtor || !highlightRegistry || findRanges.length === 0) return
  highlightRegistry.set(HL_ALL, new highlightCtor(...findRanges))
  const current = findRanges[findIndex.value]
  if (current) highlightRegistry.set(HL_CURRENT, new highlightCtor(current))
}

function scrollCurrentFindIntoView(): void {
  const range = findRanges[findIndex.value]
  const scroller = previewRef.value?.querySelector('.preview-scroll')
  if (!range || !scroller) return
  const rect = range.getBoundingClientRect()
  const box = scroller.getBoundingClientRect()
  if (rect.top < box.top + 24 || rect.bottom > box.bottom - 24) {
    scroller.scrollBy({ top: rect.top - box.top - scroller.clientHeight / 2, behavior: 'auto' })
  }
}

function refreshFind(resetIndex = true): void {
  findRanges = collectFindRanges(findQuery.value.trim())
  findCount.value = findRanges.length
  if (resetIndex || findIndex.value >= findRanges.length) findIndex.value = 0
  applyFindHighlights()
  if (findRanges.length > 0) scrollCurrentFindIntoView()
}

function openFind(): void {
  findVisible.value = true
  void nextTick(() => {
    findInputRef.value?.focus()
    findInputRef.value?.select()
    if (findQuery.value.trim()) refreshFind(false)
  })
}

function closeFind(): void {
  findVisible.value = false
  if (findTimer) { clearTimeout(findTimer); findTimer = null }
  findRanges = []
  findCount.value = 0
  findIndex.value = 0
  clearFindHighlights()
}

function findStep(delta: number): void {
  if (findRanges.length === 0) return
  findIndex.value = (findIndex.value + delta + findRanges.length) % findRanges.length
  applyFindHighlights()
  scrollCurrentFindIntoView()
}

function onFindInput(): void {
  if (findTimer) clearTimeout(findTimer)
  findTimer = setTimeout(() => {
    findTimer = null
    refreshFind()
  }, 120)
}

function onFindKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter') {
    e.preventDefault()
    findStep(e.shiftKey ? -1 : 1)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closeFind()
  }
}

/* ---------- 预览右键菜单 ---------- */

const pctxVisible = ref(false)
const pctxX = ref(0)
const pctxY = ref(0)
const pctxMenuRef = ref<HTMLElement | null>(null)
const pctxSelection = ref('')
const pctxLink = ref('')
const pctxImage = ref('')
/** 图片在 Markdown 里的原始写法，复制地址时给用户的就是它，不暴露 file:// */
const pctxImageMd = ref('')
let pctxImageNode: HTMLImageElement | null = null
let unbindPctxDismiss: (() => void) | null = null

function closePctx(): void {
  pctxVisible.value = false
  unbindPctxDismiss?.()
  unbindPctxDismiss = null
}

function onPreviewContextMenu(e: MouseEvent): void {
  e.preventDefault()
  unbindPctxDismiss?.()
  const target = e.target as HTMLElement | null
  pctxSelection.value = window.getSelection()?.toString() ?? ''
  pctxLink.value = target?.closest('a[href]')?.getAttribute('href') ?? ''
  pctxImageNode = target?.closest('img') ?? null
  pctxImage.value = pctxImageNode?.getAttribute('src') ?? ''
  pctxImageMd.value = pctxImageNode?.dataset.mdSrc ?? pctxImage.value
  pctxX.value = e.clientX
  pctxY.value = e.clientY
  pctxVisible.value = true
  void nextTick(() => {
    const pos = fitContextMenuPosition(pctxMenuRef.value, e.clientX, e.clientY)
    if (!pos) return
    pctxX.value = pos.left
    pctxY.value = pos.top
  })
  unbindPctxDismiss = bindContextMenuDismiss(closePctx)
}

async function pctxCopySelection(): Promise<void> {
  const text = pctxSelection.value
  closePctx()
  if (!text) return
  await copyText(text)
  flashCopyNotice('选中文本已复制')
}

async function pctxCopyValue(value: string, notice: string): Promise<void> {
  closePctx()
  if (!value) return
  await copyText(value)
  flashCopyNotice(notice)
}

function pctxOpenLink(): void {
  const href = pctxLink.value
  closePctx()
  if (href) void window.mdpad.shell.openExternal(href)
}

function pctxFind(): void {
  closePctx()
  openFind()
}

function pctxOpenViewer(): void {
  const node = pctxImageNode
  closePctx()
  if (node) openViewer(node)
}

/** 复制图片位图。之前这里只把 Markdown 地址当文本复制，粘出来就是"乱码"。 */
async function pctxCopyImage(): Promise<void> {
  const src = pctxImage.value
  closePctx()
  if (!src) return
  const result = await window.mdpad.image.copy(src)
  flashCopyNotice(result.message)
}

/** 预览里的任务复选框：点击后直接改 Markdown 源码，编辑区同步为 [x] / [ ] */
const TASK_LINE_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+\.)\s+\[)([ xX])(\])/

function toggleTaskLine(lineIndex: number, checked: boolean): void {
  const lines = props.content.split('\n')
  const line = lines[lineIndex]
  if (line === undefined) return
  const updated = line.replace(
    TASK_LINE_RE,
    (_match, head: string, _state: string, tail: string) => `${head}${checked ? 'x' : ' '}${tail}`
  )
  if (updated === line) return
  lines[lineIndex] = updated
  emit('update-content', lines.join('\n'))
  // 浏览器对已操作过的 checkbox 有 dirty checked 状态，v-html 重绘不会自动清掉它。
  // 等父组件把新内容传回来后再按源码校准一次，避免“源码已取消勾选、预览仍勾着”。
  void nextTick(syncTaskCheckboxes)
}

/** 把预览中的 checkbox 状态强制对齐当前 Markdown 源码 */
function syncTaskCheckboxes(): void {
  const root = previewRef.value?.querySelector('.preview-content')
  if (!root) return
  const lines = props.content.split('\n')
  for (const input of root.querySelectorAll<HTMLInputElement>('input.task-checkbox')) {
    const lineIndex = Number(input.dataset.taskLine)
    if (!Number.isInteger(lineIndex) || lineIndex < 0) continue
    const matched = TASK_LINE_RE.exec(lines[lineIndex] ?? '')
    if (matched) input.checked = matched[2] !== ' '
  }
}

/* ---------- 进度组件的预览快捷操作 ---------- */

function progressAt(lineIndex: number): ReturnType<typeof parseProgressSpec> | null {
  if (!Number.isInteger(lineIndex) || lineIndex < 0) return null
  const block = findProgressBlock(props.content.split('\n'), lineIndex)
  return block ? parseProgressSpec(block.content) : null
}

function patchProgress(lineIndex: number, patch: Record<string, string | null>): void {
  const updated = updateProgressFields(props.content, lineIndex, patch)
  if (updated !== props.content) emit('update-content', updated)
}

function togglePeriodProgress(lineIndex: number, checked: boolean): void {
  const spec = progressAt(lineIndex)
  if (!spec) return
  const period = spec.period ?? 'day'
  const periodKey = currentPeriodKey(period)
  if (checked && spec.last === periodKey) return
  const currentDone = spec.done ?? 0
  const nextDone = checked
    ? Math.min(spec.total ?? Number.MAX_SAFE_INTEGER, currentDone + 1)
    : Math.max(0, currentDone - 1)
  patchProgress(lineIndex, {
    done: String(nextDone),
    last: checked ? periodKey : null
  })
}

function incrementProgress(lineIndex: number): void {
  const spec = progressAt(lineIndex)
  if (!spec || spec.done === undefined || spec.total === undefined) return
  if (spec.done >= spec.total) return
  patchProgress(lineIndex, { done: String(spec.done + 1) })
}

function nextProgressStage(lineIndex: number): void {
  const spec = progressAt(lineIndex)
  if (!spec) return
  const index = currentStageIndex(spec)
  if (index < 0 || index >= spec.stages.length - 1) return
  patchProgress(lineIndex, { stage: spec.stages[index + 1].name })
}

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

// 缩进正文不再作为代码块，段落缩进由共享的 installMarkdownCompat 统一处理。
// 不在这里再写一套，否则会和导出 / 设置切换后的规则叠成两层。

// markdown-it 默认 validateLink 拒绝 data: 协议，会把内嵌图片直接丢弃；
// 这里仅放行我们自己写入的 data:image/，其余链接仍走默认安全校验。
const defaultValidateLink = md.validateLink.bind(md)
md.validateLink = (url: string): boolean => {
  if (/^data:image\//i.test(url.trim())) return true
  return defaultValidateLink(url)
}

// 数学公式：行内 $...$ / 块级 $$...$$ 与 ```math 围栏
const katexPlugin =
  (markdownItKatex as unknown as { default?: typeof markdownItKatex }).default ?? markdownItKatex
md.use(katexPlugin, { throwOnError: false, enableFencedBlocks: true })

// 列表保留源数字、段首空格转为可见缩进，和编辑器 / HTML 导出共用
installMarkdownCompat(md)

/**
 * KaTeX 是整篇预览里最贵的部分：同一份 50 KB 文档就有 600+ 个公式、
 * 生成 2 万多 span。逐键重算时每次都把每个公式重新排版，输入自然卡。
 *
 * 这里做三件事：
 * 1. 公式级缓存，正文没改的公式直接复用 HTML；
 * 2. 大文档只用 KaTeX 的 HTML 输出（MathML 对肉眼不可见，却让 DOM 接近翻倍）；
 * 3. 渲染入口仍由下方 debounce 控制，避免每个按键都跑一遍整篇。
 */
const katexCache = new Map<string, string>()
const KATEX_CACHE_LIMIT = 2000
let katexOutputMode: 'html' | 'htmlAndMathml' = 'htmlAndMathml'

function renderKatex(tex: string, displayMode: boolean): string {
  const key = `${katexOutputMode}\u0000${displayMode ? 'd' : 'i'}\u0000${tex}`
  const cached = katexCache.get(key)
  if (cached !== undefined) return cached

  let html: string
  try {
    html = katex.renderToString(tex, {
      throwOnError: false,
      displayMode,
      output: katexOutputMode
    })
  } catch (error) {
    html = `<span class="katex-error" title="${md.utils.escapeHtml(tex)}">${md.utils.escapeHtml(String(error))}</span>`
  }

  if (katexCache.size >= KATEX_CACHE_LIMIT) katexCache.clear()
  katexCache.set(key, html)
  return html
}

md.renderer.rules.math_inline = (tokens, idx) => {
  let content = tokens[idx].content
  // 与插件保持一致：支持 $`1+1=2`$ 这种带反引号的写法
  if (content.length > 2 && content[0] === '`' && content[content.length - 1] === '`') {
    content = content.slice(1, -1)
  }
  return renderKatex(content, false)
}
md.renderer.rules.math_inline_block = (tokens, idx) =>
  `<p class="katex-block">${renderKatex(tokens[idx].content, true)}</p>\n`
md.renderer.rules.math_inline_bare_block = md.renderer.rules.math_inline_block
md.renderer.rules.math_block = md.renderer.rules.math_inline_block

// ```math 围栏也走同一个缓存；其余围栏保持原有高亮逻辑
const defaultFence = md.renderer.rules.fence
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  if (token.info.trim().toLowerCase() === 'math') {
    return `<p class="katex-block">${renderKatex(token.content, true)}</p>\n`
  }
  return defaultFence
    ? defaultFence(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options)
}

// markdown-it 默认的图片渲染规则；在其之前改写 src，保留原有 alt/title/尺寸属性
const defaultImageRule = md.renderer.rules.image
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  const src = token.attrGet('src')
  if (typeof src === 'string' && src) {
    // 记住 Markdown 里的原始写法，查看器插入裁剪图时要凭它回到源码位置
    token.attrSet('data-md-src', src)
    const rewritten = resolveImageSrc(src, props.filePath)
    if (rewritten) token.attrSet('src', rewritten)
    // 大图/长文里不要一次性解码所有图片；滚动到附近再解码，避免切侧栏时整页重排卡死。
    token.attrSet('loading', 'lazy')
    token.attrSet('decoding', 'async')
  }
  return defaultImageRule
    ? defaultImageRule(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options)
}

/*
 * 宽表格横向滚动：Markdown 表格列数多、单元格内容长时，直接让 table 撑开会
 * 把整个预览区推出横向滚动条。这里给表格套一个局部滚动容器，表格保留自身
 * 自然宽度，不再压缩列宽，也不会影响正文其他块。
 */
md.renderer.rules.table_open = (tokens, idx, options, _env, self) =>
  `<div class="md-table-wrap">${self.renderToken(tokens, idx, options)}`
md.renderer.rules.table_close = (tokens, idx, options, _env, self) =>
  `${self.renderToken(tokens, idx, options)}</div>`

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

// 单行进度组件：解析与渲染规则放在 shared，HTML 导出复用同一份。
installProgressBlock(md)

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

/**
 * 引用块缩进：行首 Tab / 4 个空格后再写 `>`，转换为嵌套引用。
 * Markdown-it 会把行首缩进直接吃掉，导致 `    > 内容` 和 `> 内容` 看起来同级；
 * 这里按缩进深度补 `>`，让预览出现真实的内层引用缩进，源码保持不变。
 */
function liftIndentedBlockquotes(source: string): string {
  const lines = source.split('\n')
  let fence: { marker: string; length: number } | null = null
  return lines.map((line) => {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence.marker &&
        fenceMatch[1].length >= fence.length &&
        fenceMatch[2].trim() === ''
      ) {
        fence = null
      }
      return line
    }
    if (fenceMatch) {
      fence = { marker: fenceMatch[1][0], length: fenceMatch[1].length }
      return line
    }
    const quoted = /^([\t ]+)(>.*)$/.exec(line)
    if (!quoted) return line
    const width = quoted[1].replace(/\t/g, '    ').length
    if (width < 4) return line
    const depth = Math.max(1, Math.floor(width / 4))
    return `${'> '.repeat(depth)}${quoted[2]}`
  }).join('\n')
}

/**
 * LaTeX 定界符兼容：`\[...\]` / `\(...\)` 是很多 AI / 教材输出的默认写法，
 * markdown-it 会把反斜杠当转义符吃掉，只剩 `[ ... ]` 文本。
 * 在渲染前换成 KaTeX 能识别的 `$$...$$` / `$...$`，并跳过围栏代码与行内代码。
 */
function normalizeLatexDelimiters(source: string): string {
  const lines = source.split('\n')
  let fence: { marker: string; length: number } | null = null
  return lines.map((line) => {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence.marker &&
        fenceMatch[1].length >= fence.length &&
        fenceMatch[2].trim() === ''
      ) {
        fence = null
      }
      return line
    }
    if (fenceMatch) {
      fence = { marker: fenceMatch[1][0], length: fenceMatch[1].length }
      return line
    }

    let out = ''
    let inCode = false
    for (let i = 0; i < line.length; i++) {
      const char = line[i]
      if (char === '`') {
        inCode = !inCode
        out += char
        continue
      }
      if (!inCode && char === '\\' && i + 1 < line.length) {
        const next = line[i + 1]
        if (next === '[' || next === ']') {
          out += '$$'
          i++
          continue
        }
        if (next === '(' || next === ')') {
          out += '$'
          i++
          continue
        }
      }
      out += char
    }
    return out
  }).join('\n')
}

/** HTML 文件用 sandbox iframe 真正渲染：默认执行脚本，CSS/图片可显示；编辑态仍看源码。 */
const htmlPreviewDoc = computed(() => {
  if (props.fileCategory !== 'html') return ''
  const source = previewContent.value
  let base = ''
  if (props.filePath && !/<base\s/i.test(source)) {
    const normalized = props.filePath.replace(/\\/g, '/')
    const dir = normalized.slice(0, normalized.lastIndexOf('/') + 1)
    const url = encodeURI(`file:///${dir}`)
    base = `<base href="${url}">`
  }
  if (/<head[^>]*>/i.test(source)) {
    return injectHtmlPreviewScripts(source.replace(/<head([^>]*)>/i, `<head$1>${base}<meta charset="utf-8">`))
  }
  if (/<html[^>]*>/i.test(source)) {
    return injectHtmlPreviewScripts(
      source.replace(/<html([^>]*)>/i, `<html$1><head>${base}<meta charset="utf-8"></head>`)
    )
  }
  return injectHtmlPreviewScripts(
    `<!doctype html><html><head><meta charset="utf-8">${base}</head><body>${source}</body></html>`
  )
})

const renderedHtml = computed(() => {
  if (props.fileCategory === 'markdown') {
    const tabSize = normalizeTabSize(settings.value.tabSize)
    const source = normalizeLatexDelimiters(liftIndentedBlockquotes(liftEmbeddedImagesOutOfFencedCode(normalizeLeadingTabs(previewContent.value, tabSize))))
    // 大文档去掉肉眼不可见的 MathML 副本，DOM 节点与解析成本都会明显下降
    katexOutputMode = source.length > PREVIEW_IMMEDIATE_LIMIT ? 'html' : 'htmlAndMathml'
    return md.render(source, { sourceLines: source.split('\n'), progressNow: progressNow.value, tabSize })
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

  const progressAction =
    (target?.closest('[data-progress-action]') as HTMLElement | null) ??
    (target?.closest('label.mdpad-progress-check')?.querySelector<HTMLInputElement>('input') ?? null)
  if (progressAction) {
    const line = Number(progressAction.dataset.progressLine)
    const action = progressAction.dataset.progressAction
    if (action === 'period') {
      const input =
        progressAction instanceof HTMLInputElement
          ? progressAction
          : progressAction.querySelector<HTMLInputElement>('input')
      if (input) togglePeriodProgress(line, input.checked)
    } else if (action === 'increment') {
      incrementProgress(line)
    } else if (action === 'next-stage') {
      nextProgressStage(line)
    }
    return
  }

  const checkbox = target?.closest('input.task-checkbox') as HTMLInputElement | null
  if (checkbox) {
    const line = Number(checkbox.dataset.taskLine)
    if (Number.isInteger(line) && line >= 0) toggleTaskLine(line, checkbox.checked)
    return
  }
  const image = target?.closest('img')
  if (image) {
    e.preventDefault()
    openViewer(image)
    return
  }
  const anchor = target?.closest('a')
  if (!anchor) return
  const href = anchor.getAttribute('href') ?? ''
  if (!href || href.startsWith('#')) return
  e.preventDefault()
  if (/^(https?|mailto):/i.test(href)) void window.mdpad.shell.openExternal(href)
}

/* ---------- 图片查看器（与编辑模式共用） ---------- */

const viewerImages = ref<ViewerImage[]>([])
const viewerIndex = ref(-1)

function collectImages(): HTMLImageElement[] {
  return Array.from(
    previewRef.value?.querySelectorAll<HTMLImageElement>('.preview-content img') ?? []
  )
}

function openViewer(image?: HTMLImageElement | null) {
  const nodes = collectImages()
  if (!nodes.length) return
  viewerImages.value = nodes.map((node) => ({
    src: node.currentSrc || node.src,
    alt: node.alt,
    mdSrc: node.dataset.mdSrc ?? null
  }))
  const at = image ? nodes.indexOf(image) : 0
  viewerIndex.value = at >= 0 ? at : 0
}

function closeViewer(): void {
  viewerIndex.value = -1
}

/** 把裁剪/缩放产生的新图插到原图所在行之后；找不到原图就追加到文末 */
function insertViewerImage(markdown: string): void {
  const currentImage = viewerImages.value[viewerIndex.value]
  const content = props.content
  const mdSrc = currentImage?.mdSrc
  if (mdSrc) {
    const at = content.indexOf(`](${mdSrc})`)
    if (at >= 0) {
      const lineEnd = content.indexOf('\n', at)
      const insertAt = lineEnd < 0 ? content.length : lineEnd
      emit('update-content', `${content.slice(0, insertAt)}\n\n${markdown}${content.slice(insertAt)}`)
      return
    }
  }
  const suffix = content.length && !content.endsWith('\n') ? '\n\n' : content.length ? '\n' : ''
  emit('update-content', `${content}${suffix}${markdown}\n`)
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (findVisible.value) { closeFind(); return }
    if (viewerIndex.value >= 0) closeViewer()
    return
  }
  // 弹窗打开时让位；焦点在编辑器（分栏模式）时 Ctrl+F 交给 CodeMirror
  const overlayOpen = Array.from(document.querySelectorAll<HTMLElement>('.el-overlay')).some(
    (el) => el.style.display !== 'none' && el.getClientRects().length > 0
  )
  if (overlayOpen) return
  const active = document.activeElement as HTMLElement | null
  if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
    if (active?.closest('.cm-editor')) return
    e.preventDefault()
    openFind()
    return
  }
  if (findVisible.value && e.key === 'F3') {
    e.preventDefault()
    findStep(e.shiftKey ? -1 : 1)
  }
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

/** 给每个代码块挂一个只在悬停时出现的复制按钮；复制的是代码原文，不带行号 */
async function decorateCodeBlocks(): Promise<void> {
  await nextTick()
  const root = previewRef.value?.querySelector('.preview-content')
  if (!root) return
  for (const pre of root.querySelectorAll('pre')) {
    if (pre.querySelector('.code-copy')) continue
    const code = pre.querySelector('code')?.textContent ?? pre.textContent ?? ''
    if (!code.trim()) continue
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'code-copy'
    button.title = '复制此代码块'
    button.textContent = '复制'
    button.addEventListener('click', async (event) => {
      event.preventDefault()
      event.stopPropagation()
      await copyText(code)
      button.textContent = '已复制'
      setTimeout(() => { button.textContent = '复制' }, 1400)
    })
    pre.appendChild(button)
  }
}

watch(renderedHtml, () => {
  void rewriteRawHtmlImages()
  void decorateCodeBlocks()
  void nextTick(syncTaskCheckboxes)
  // 渲染结果整体替换后旧 Range 失效，查找必须重算
  if (findVisible.value && findQuery.value.trim()) {
    void nextTick(() => refreshFind(false))
  }
})

onMounted(() => {
  void rewriteRawHtmlImages()
  void decorateCodeBlocks()
  void nextTick(syncTaskCheckboxes)
  progressClock = setInterval(() => {
    progressNow.value = new Date()
  }, 60000)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('message', onHtmlFrameMessage)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('message', onHtmlFrameMessage)
  detachHtmlFrameGuards()
  if (copyNoticeTimer) clearTimeout(copyNoticeTimer)
  if (htmlLoadingTimer) clearTimeout(htmlLoadingTimer)
  htmlLoadingTimer = null
  cancelPreviewTimer()
  if (progressClock) clearInterval(progressClock)
  progressClock = null
  closeFind()
  closePctx()
})
</script>

<template>
  <div class="preview-pane" ref="previewRef">
    <div class="preview-toolbar">
      <div class="preview-caption">
        <span class="preview-dot"></span>
        预览
        <span class="preview-hint">复选框可直接勾选，代码块悬停复制</span>
      </div>
      <div class="preview-tools">
        <span v-if="copyNotice" class="preview-copy-notice">{{ copyNotice }}</span>
        <button
          v-if="fileCategory === 'html'"
          class="preview-refresh"
          title="重新加载 HTML 预览（不改变脚本开关）"
          aria-label="刷新 HTML 预览"
          @click="refreshHtmlPreview"
        >
          <AppIcon name="refresh" :size="13" />
          <span>刷新</span>
        </button>
        <label v-if="fileCategory === 'html'" class="preview-script-toggle" title="HTML 预览默认执行页面脚本；取消勾选后只渲染静态内容和原生 HTML 交互">
          <input :checked="allowHtmlScripts" type="checkbox" @change="onHtmlScriptToggle" />
          <AppIcon name="shield" :size="12" :stroke-width="1.7" />
          <span>执行脚本</span>
        </label>
        <button v-else class="preview-copy-all" title="复制当前文档的 Markdown 原文" @click="copyAll">
          <AppIcon name="copy" :size="13" />
          <span>复制全文</span>
        </button>
      </div>
    </div>
    <div v-if="findVisible" class="preview-find" role="search">
      <AppIcon name="search" :size="13" />
      <input
        ref="findInputRef"
        v-model="findQuery"
        class="preview-find-input"
        type="text"
        placeholder="在预览中查找…"
        @input="onFindInput"
        @keydown="onFindKeydown"
      />
      <span class="preview-find-count" :class="{ empty: findQuery.trim() && findCount === 0 }">
        {{ findQuery.trim() ? (findCount > 0 ? `${findIndex + 1} / ${findCount}` : '无结果') : '' }}
      </span>
      <button class="preview-find-btn" title="上一个 (Shift+Enter)" :disabled="findCount === 0" @click="findStep(-1)">
        <AppIcon name="chevron-left" :size="13" />
      </button>
      <button class="preview-find-btn" title="下一个 (Enter)" :disabled="findCount === 0" @click="findStep(1)">
        <AppIcon name="chevron-right" :size="13" />
      </button>
      <button class="preview-find-btn" title="关闭 (Esc)" @click="closeFind">
        <AppIcon name="close" :size="13" />
      </button>
    </div>
    <div class="preview-scroll" :class="{ 'preview-scroll-html': fileCategory === 'html' }">
      <div v-if="fileCategory === 'html'" class="preview-html-frame">
        <iframe
          :key="htmlFrameKey"
          ref="htmlFrameRef"
          :srcdoc="htmlPreviewDoc"
          :sandbox="htmlFrameSandbox"
          title="HTML 预览"
          referrerpolicy="no-referrer"
          @load="onHtmlFrameLoad"
        ></iframe>
        <div v-if="htmlFrameLoading" class="preview-html-loading" aria-live="polite">
          <span class="preview-html-spinner" aria-hidden="true"></span>
          <span>{{ allowHtmlScripts ? '正在运行页面脚本…' : '正在加载页面…' }}</span>
        </div>
      </div>
      <div
        v-else
        class="preview-content markdown-body"
        v-html="renderedHtml"
        @click="handleContentClick"
        @contextmenu="onPreviewContextMenu"
      ></div>
    </div>
  </div>

  <Teleport to="body">
    <div
      v-if="pctxVisible"
      ref="pctxMenuRef"
      class="ctx-menu"
      :style="{ left: pctxX + 'px', top: pctxY + 'px' }"
    >
      <div class="ctx-item" :class="{ disabled: !pctxSelection }" @click="pctxCopySelection">
        <AppIcon name="copy" :size="13" /><span>复制选中文本</span>
      </div>
      <div v-if="fileCategory === 'html'" class="ctx-item" @click="refreshHtmlPreview(); closePctx()">
        <AppIcon name="refresh" :size="13" /><span>刷新预览</span>
      </div>
      <div v-if="fileCategory === 'html'" class="ctx-item" @click="setHtmlScripts(!allowHtmlScripts); closePctx()">
        <AppIcon name="shield" :size="13" /><span>{{ allowHtmlScripts ? '关闭脚本执行' : '允许脚本执行' }}</span>
      </div>
      <div v-else class="ctx-item" @click="copyAll(); closePctx()">
        <AppIcon name="markdown" :size="13" /><span>复制全文 Markdown</span>
      </div>
      <div class="ctx-item" @click="pctxFind">
        <AppIcon name="search" :size="13" /><span>在预览中查找</span><kbd>Ctrl+F</kbd>
      </div>
      <template v-if="pctxLink || pctxImage">
        <div class="ctx-divider"></div>
        <div v-if="pctxLink" class="ctx-item" @click="pctxOpenLink">
          <AppIcon name="external" :size="13" /><span>打开链接</span>
        </div>
        <div v-if="pctxLink" class="ctx-item" @click="pctxCopyValue(pctxLink, '链接已复制')">
          <AppIcon name="copy" :size="13" /><span>复制链接地址</span>
        </div>
        <template v-if="pctxImage">
          <div class="ctx-item" @click="pctxOpenViewer">
            <AppIcon name="image" :size="13" /><span>打开图片查看器</span>
          </div>
          <div class="ctx-item" @click="pctxCopyImage">
            <AppIcon name="copy" :size="13" /><span>复制图片</span><kbd>位图</kbd>
          </div>
          <div class="ctx-item" @click="pctxCopyValue(pctxImageMd, '图片地址已复制')">
            <AppIcon name="external" :size="13" /><span>复制图片地址</span>
          </div>
        </template>
      </template>
    </div>
  </Teleport>

  <Teleport to="body">
    <ImageViewer
      v-if="viewerIndex >= 0"
      :images="viewerImages"
      :start-index="viewerIndex"
      :doc-path="filePath"
      @close="closeViewer"
      @insert="insertViewerImage"
    />
  </Teleport>
</template>

<style scoped>
.preview-pane {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow: hidden;
  height: 100%;
  background: var(--md-reading-bg);
  container-type: inline-size;
}

.preview-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: 0 0 auto;
  height: 36px;
  min-width: 0;
  padding: 0 clamp(10px, 2%, 18px);
  border-bottom: 1px solid var(--md-line);
  background: transparent;
}

.preview-caption {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-meta);
  letter-spacing: 0;
}

.preview-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--el-color-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-primary) 16%, transparent);
}

.preview-hint {
  margin-left: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--el-text-color-placeholder);
  letter-spacing: 0;
}

.preview-script-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  cursor: pointer;
  user-select: none;
}
.preview-script-toggle input { margin: 0; }
.preview-script-toggle:has(input:checked) { border-color: color-mix(in srgb, var(--el-color-warning) 35%, transparent); color: var(--el-color-warning); }
.preview-tools {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
}

.preview-copy-notice {
  color: var(--el-color-primary);
  font-size: 11px;
  white-space: nowrap;
}

.preview-copy-all,
.preview-refresh {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  height: 28px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-meta);
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.14s, color 0.14s;
}

@container (max-width: 360px) {
  .preview-toolbar { gap: 6px; padding: 0 9px; }
  .preview-hint { display: none; }
  .preview-copy-all { gap: 0; padding: 0 6px; }
  .preview-copy-all span { display: none; }
  .preview-refresh { gap: 0; padding: 0 6px; }
  .preview-refresh span { display: none; }
}

.preview-copy-all:hover,
.preview-refresh:hover {
  color: var(--el-text-color-primary);
  background: var(--md-hover);
}

.preview-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  /* 分栏被拖窄时，固定 64px 内边距会把正文压成 0；按容器宽度收敛左右留白。 */
  padding: 48px clamp(16px, 5%, 64px) 80px;
}

.preview-scroll-html {
  padding: 0;
  overflow: hidden;
}
.preview-html-frame {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: #fff;
}
.preview-html-frame iframe {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: #fff;
}
.preview-html-loading {
  position: absolute;
  left: 50%;
  top: 50%;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 8px;
  background: rgba(13, 18, 26, 0.86);
  color: #e8edf5;
  font-size: 12px;
  line-height: 1;
  pointer-events: none;
  transform: translate(-50%, -50%);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}
.preview-html-spinner {
  width: 12px;
  height: 12px;
  border: 2px solid rgba(255, 255, 255, 0.24);
  border-top-color: #35efd2;
  border-radius: 50%;
  animation: preview-html-spin 0.7s linear infinite;
}
@keyframes preview-html-spin {
  to { transform: rotate(360deg); }
}
.preview-content {
  max-width: 780px;
  min-width: 0;
  margin: 0 auto;
  font-size: 16px;
  line-height: 1.85;
  color: var(--el-text-color-primary);
  word-wrap: break-word;
  overflow-wrap: anywhere;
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
  margin: 1.1em 0;
  padding: 14px 18px;
  overflow-x: auto;
  background: var(--el-fill-color-lighter);
  border: 1px solid var(--md-border);
  border-radius: 8px;
}
.preview-content :deep(.katex-block .katex-display) {
  margin: 0;
  text-align: center;
}
.preview-content :deep(.katex-block .katex) {
  text-align: center;
}
.preview-content :deep(a) { color: var(--el-color-primary); text-decoration: none; }
.preview-content :deep(a:hover) { text-decoration: underline; }
.preview-content :deep(blockquote) { margin: 1em 0; padding: 0.5em 1em; border-left: 4px solid var(--el-color-primary-light-5); border-radius: 0 4px 4px 0; background: var(--el-fill-color-light); color: var(--el-text-color-secondary); }
.preview-content :deep(blockquote blockquote) { margin: 0.35em 0 0.35em 0.6em; padding: 0.3em 0.85em; border-left-width: 3px; background: var(--el-fill-color-lighter); }
.preview-content :deep(code) { background: var(--el-fill-color); padding: 2px 6px; border-radius: 4px; font-size: 0.9em; font-family: 'Cascadia Code', 'Consolas', monospace; }
.preview-content :deep(pre) {
  margin: 1.2em 0;
  padding: 18px 20px;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-code-bg);
  overflow-x: auto;
  position: relative;
}
.preview-content :deep(.code-copy) {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 2;
  padding: 3px 7px;
  border: 1px solid var(--md-border);
  border-radius: 4px;
  background: color-mix(in srgb, var(--md-code-bg) 82%, var(--md-surface));
  color: var(--el-text-color-secondary);
  font-family: inherit;
  font-size: 10px;
  line-height: 1.3;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s, color 0.12s, border-color 0.12s;
}
.preview-content :deep(pre:hover .code-copy),
.preview-content :deep(pre:focus-within .code-copy) {
  opacity: 1;
}
.preview-content :deep(.code-copy:hover) {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary-light-5);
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
.preview-content :deep(.task-checkbox) { margin-right: 0.4em; vertical-align: middle; cursor: pointer; accent-color: var(--el-color-primary); }

/* 单行进度组件：背景填充表示进度，永远只占一行 */
.preview-content :deep(.mdpad-progress) {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 14px 0;
  padding: 8px 14px;
  min-height: 34px;
  overflow: hidden;
  white-space: nowrap;
  border: 1px solid var(--el-border-color-lighter);
  border-left: 3px solid var(--el-color-primary);
  border-radius: 8px;
  background: var(--el-fill-color-lighter);
  color: var(--el-text-color-primary);
  box-shadow: 0 1px 0 rgba(15, 23, 42, 0.03);
}
.preview-content :deep(.mdpad-progress::before) {
  content: "";
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--progress, 0%);
  background: var(--el-color-primary-light-9);
  opacity: 0.8;
  pointer-events: none;
}
.preview-content :deep(.mdpad-progress-mark) {
  position: relative;
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--el-color-primary);
}
.preview-content :deep(.mdpad-progress-text) {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 13px;
  line-height: 1.5;
}
.preview-content :deep(.mdpad-progress-check) {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  cursor: pointer;
}
.preview-content :deep(.progress-period-check) {
  width: 15px;
  height: 15px;
  margin: 0;
  cursor: pointer;
  accent-color: var(--el-color-primary);
}
.preview-content :deep(.mdpad-progress-action) {
  position: relative;
  flex: 0 0 auto;
  min-height: 23px;
  padding: 2px 9px;
  border: 1px solid var(--el-border-color);
  border-radius: 999px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font: inherit;
  font-size: 11px;
  line-height: 1.4;
  cursor: pointer;
  white-space: nowrap;
}
.preview-content :deep(.mdpad-progress-action:hover) {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-8);
}
.preview-content :deep(.mdpad-progress-percent) {
  border-left-color: var(--el-color-success);
}
.preview-content :deep(.mdpad-progress-percent .mdpad-progress-mark) {
  background: var(--el-color-success);
}
.preview-content :deep(.mdpad-progress-stage-table) {
  margin: -6px 0 14px;
  overflow-x: auto;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-blank);
}
.preview-content :deep(.mdpad-progress-stage-table table) {
  width: 100%;
  margin: 0;
  border-collapse: collapse;
  font-size: 12px;
  table-layout: auto;
}
.preview-content :deep(.mdpad-progress-stage-table th),
.preview-content :deep(.mdpad-progress-stage-table td) {
  padding: 7px 10px;
  border: 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
  text-align: left;
  vertical-align: top;
  white-space: nowrap;
}
.preview-content :deep(.mdpad-progress-stage-table th) {
  color: var(--el-text-color-secondary);
  font-weight: 500;
  background: var(--el-fill-color-lighter);
}
.preview-content :deep(.mdpad-progress-stage-table tr:last-child td) {
  border-bottom: 0;
}
.preview-content :deep(.mdpad-progress-stage-current td) {
  color: var(--el-text-color-primary);
  background: var(--el-color-primary-light-9);
  font-weight: 600;
}
.preview-content :deep(.mdpad-progress-stage-done td) {
  color: var(--el-text-color-secondary);
}
.preview-content :deep(.mdpad-progress-stage-note) {
  max-width: 260px;
  white-space: normal;
  color: var(--el-text-color-regular);
}
.preview-content :deep(.mdpad-progress-stage-notes) {
  margin: -8px 0 14px;
  padding: 0 2px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.preview-content :deep(.md-table-wrap) {
  max-width: 100%;
  margin: 1em 0;
  overflow-x: auto;
  overflow-y: hidden;
  border-radius: 4px;
}
.preview-content :deep(.md-table-wrap table) {
  width: max-content;
  min-width: 100%;
  margin: 0;
}
.preview-content :deep(table) { border-collapse: collapse; margin: 1em 0; }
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
  .preview-scroll { padding: 28px 24px 56px; }
  .preview-content { font-size: 15px; }
  .preview-hint { display: none; }
}

.preview-find {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  padding: 6px clamp(10px, 2%, 18px);
  border-bottom: 1px solid var(--md-border);
  background: var(--md-surface);
  color: var(--el-text-color-secondary);
}

.preview-find-input {
  flex: 1;
  min-width: 60px;
  max-width: 320px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 5px;
  background: var(--el-fill-color-blank);
  color: var(--el-text-color-primary);
  font-size: 12px;
  outline: none;
}

.preview-find-input:focus {
  border-color: var(--el-color-primary);
}

.preview-find-count {
  min-width: 52px;
  font-size: 11px;
  color: var(--el-text-color-placeholder);
  white-space: nowrap;
}

.preview-find-count.empty {
  color: var(--el-color-danger);
}

.preview-find-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
}

.preview-find-btn:hover:not(:disabled) {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.preview-find-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
</style>

<style>
/* Custom Highlight API 是全局伪元素，不能放在 scoped 样式里 */
::highlight(mdpad-find) {
  background: rgba(250, 204, 21, 0.4);
}

::highlight(mdpad-find-current) {
  background: #f59e0b;
  color: #1f2937;
}
</style>
