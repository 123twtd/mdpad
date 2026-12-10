<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { activeTab, aiConfigVersion, bumpAiConfig, historyList, openAiWorkbench, openFileInTab, settings, tabs } from '../store'
import { acceptAllDiffHunks, openReviewInTab, pendingDiffList } from '../lib/diffReview'
import AppIcon from './AppIcon.vue'
import {
  aiActiveConversation,
  aiActiveConversationId,
  aiActiveProject,
  aiActiveProjectId,
  aiConversations,
  aiRunningConversations,
  aiScopeNotice,
  bootstrapAiScope,
  selectAiConversation
} from '../aiWorkspace'
import {
  activeTurn,
  approval,
  bindAgentSession,
  conversationError,
  conversationLoading,
  conversationRecovered,
  conversationSaveError,
  createId,
  draft,
  formatDuration,
  loadedConversationId,
  messages,
  migrateLegacyConversation,
  nowLabel,
  openConversation,
  persistNow,
  question,
  resetSession,
  retryConversationSave,
  running,
  runStartedAt,
  setActiveTurn,
  skills,
  toolStateLabel,
  type Activity,
  type ChatTurn
} from '../aiChatSession'
import type {
  AgentAttachment,
  AgentBalance,
  AgentConfig,
  AgentDenialRecord,
  AgentModelProfile,
  AgentTeamMember,
  AgentToolInfo,
  AgentWorkspaceFile,
  AiCapPanelMode
} from '../../../shared/types'
import { analyzeTextStats, countChars } from '../utils/textStats'
import { buildContextUsage } from '../lib/contextUsage'
import { isOfficeFile } from '../lib/officePreview'
import { lookupModelSpec } from '../../../shared/modelSpecs'
import MarkdownIt from 'markdown-it'

const markdown = new MarkdownIt({ html: false, linkify: true })

/**
 * Markdown 渲染缓存。
 *
 * 之前模板里的 `renderMarkdown(turn.text)` 会在每个流式 token 到达时，把整段
 * 会话里所有历史回答重新解析一遍；会话到 1MB 后，一次 token 就是几百毫秒的
 * 同步解析，主线程被占满，侧栏、切换、滚动全部卡住。
 *
 * 历史消息的正文不会变，按“原文”缓存 HTML 即可；流式中的当前回合不缓存，
 * 避免把每一个前缀都留在内存里。缓存有硬上限，防止大文档把内存吃穿。
 */
const MARKDOWN_CACHE_ENTRIES = 160
const MARKDOWN_CACHE_CHARS = 6_000_000
const MARKDOWN_SINGLE_CACHE_LIMIT = 600_000
const LIVE_ANSWER_RENDER_LIMIT = 60_000
const markdownCache = new Map<string, { html: string; size: number }>()
let markdownCacheChars = 0

function renderMarkdown(text: string, cache = true): string {
  if (!text) return ''
  if (!cache) return markdown.render(text)
  const hit = markdownCache.get(text)
  if (hit) {
    // Map 的插入顺序就是 LRU 顺序；命中后移到末尾。
    markdownCache.delete(text)
    markdownCache.set(text, hit)
    return hit.html
  }
  const html = markdown.render(text)
  const size = text.length + html.length
  if (text.length > MARKDOWN_SINGLE_CACHE_LIMIT || size > MARKDOWN_SINGLE_CACHE_LIMIT) return html
  while (
    markdownCache.size >= MARKDOWN_CACHE_ENTRIES ||
    markdownCacheChars + size > MARKDOWN_CACHE_CHARS
  ) {
    const oldest = markdownCache.keys().next().value as string | undefined
    if (oldest === undefined) break
    const entry = markdownCache.get(oldest)
    markdownCache.delete(oldest)
    if (entry) markdownCacheChars -= entry.size
  }
  markdownCache.set(text, { html, size })
  markdownCacheChars += size
  return html
}

/** 流式回答只渲染末尾一段：完整正文仍在 turn.text 里，可复制、可落盘。 */
function answerMarkdown(turn: ChatTurn): string {
  const text = (turn.text || '').trim()
  if (!text) return ''
  if (turn.status !== 'running' || text.length <= LIVE_ANSWER_RENDER_LIMIT) {
    return renderMarkdown(text, turn.status !== 'running')
  }
  const head = `…（实时只渲染最后 ${Math.round(LIVE_ANSWER_RENDER_LIMIT / 10_000)} 万字，完整内容已保留）\n\n`
  return renderMarkdown(head + text.slice(-LIVE_ANSWER_RENDER_LIMIT), false)
}

function activityMarkdown(item: Activity): string {
  return renderMarkdown(item.text || '', item.status !== 'running')
}

const props = withDefaults(
  defineProps<{
    docked?: boolean
  }>(),
  { docked: false }
)

const emit = defineEmits<{
  'float-panel': []
  'close-panel': []
  'dock-drag': [event: PointerEvent]
}>()

/** 停靠时没有浮窗标题栏：拖第一行标题离开边缘恢复浮窗，边缘手柄负责改尺寸。 */
function onHeadPointerDown(event: PointerEvent): void {
  if (!props.docked) return
  if ((event.target as HTMLElement).closest('button, summary, input, a')) return
  emit('dock-drag', event)
}

const form = reactive<AgentConfig>({
  pythonPath: '',
  kernelRoot: '',
  workspaceRoot: '',
  dataDir: '',
  demo: true,
  baseUrl: '',
  model: '',
  apiKey: '',
  allowWrite: false,
  allowShell: false,
  accessMode: 'project',
  allowUi: true,
  taskMode: 'auto',
  delegate: true,
  teamMembers: [],
  maxSteps: 8,
  maxSeconds: 0,
  followUpMode: 'queue',
  maxContextTokens: 64_000,
  profiles: [],
  activeProfileId: '',
  systemPrompt: '',
  promptTemplate: 'default',
  memoryRead: true,
  memoryWrite: true,
  compaction: true,
  compactKeepRatio: 0.3,
  compactReserveRatio: 0.2,
  enabledSkills: [],
  allowedTools: [],
  disabledTools: [],
  approvalTools: [],
  shellAllowlist: [],
  mcpServers: [],
  traceEnabled: false,
  resumeSession: '',
  planApproval: false
})

const config = ref<AgentConfig | null>(null)

// “带上当前文档”只在当前标签、当前对话内由用户手动选择：不跨标签、不跨对话、不跨重启。
// 旧版本把勾选状态写进 localStorage，重开应用或换标签后仍会默认带上，用户会以为是自己没打开却被发送了。
const includeDoc = ref(false)
/** 当前对话上一次发送的文档指纹：未变化时只发一个短标记，避免每轮重复整篇文档。 */
const lastDocSignature = ref('')

function docFingerprint(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16)
}

watch(
  [() => activeTab.value?.id ?? '', aiActiveConversationId],
  () => {
    includeDoc.value = false
    lastDocSignature.value = ''
  }
)
watch(includeDoc, (on) => {
  if (!on) lastDocSignature.value = ''
})

const attachments = ref<AgentAttachment[]>([])
const attachmentBusy = ref(false)
const attachmentError = ref('')
const attachmentPreview = ref<{ name: string; url: string; path: string } | null>(null)
const attachmentPreviewBusy = ref('')
type FollowUpMode = 'queue' | 'steer'
interface QueuedMessage {
  id: string
  conversationId: string
  text: string
  attachments: AgentAttachment[]
}
const followUpMode = computed<FollowUpMode>(() => (form.followUpMode === 'steer' ? 'steer' : 'queue'))
const queuedMessages = ref<QueuedMessage[]>([])
const unavailableAttachments = ref<string[]>([])
let attachmentCheckKey = ''
let drainingQueue = false
const workspaceFiles = ref<AgentWorkspaceFile[]>([])
const workspaceFilesLoading = ref(false)
let workspaceFilesRequest = 0
const atOpen = ref(false)
const atIndex = ref(-1)
const atQuery = ref('')
const atPicked = ref(0)
const scopeNotice = aiScopeNotice
const copiedKey = ref('')
let copiedTimer: ReturnType<typeof setTimeout> | null = null
let scopeNoticeTimer: ReturnType<typeof setTimeout> | null = null
watch(scopeNotice, (text) => {
  if (scopeNoticeTimer) clearTimeout(scopeNoticeTimer)
  scopeNoticeTimer = null
  if (!text) return
  // 提示是临时反馈，不能关掉面板再打开还挂着上一轮的“已切换模型”。
  scopeNoticeTimer = setTimeout(() => {
    if (scopeNotice.value === text) scopeNotice.value = ''
  }, 7000)
})
const logEl = ref<HTMLElement | null>(null)
const composerEl = ref<HTMLTextAreaElement | null>(null)
const stickToBottom = ref(true)
const outlineActive = ref(-1)
const outlineHover = ref(-1)
let scrollFrame = 0
/** 切对话后短暂锁住“是否贴底”的判断，避免清空/换 DOM 触发的 scroll 把贴底状态误判成用户上滚。 */
let scrollSettleUntil = 0
let logResizeObserver: ResizeObserver | null = null
let logMutationObserver: MutationObserver | null = null

/** 贴底只写一个超大 scrollTop，让浏览器自己夹到最大值；读 scrollHeight 会强制整页布局。 */
function stickLogToBottom(): void {
  const el = logEl.value
  if (el) el.scrollTop = 1e9
}

let bottomFrame = 0

/** 观察器、定时器和 rAF 可能在同一帧一起要求贴底，合并成一次写入。 */
function scheduleStickLogToBottom(): void {
  if (bottomFrame) return
  bottomFrame = requestAnimationFrame(() => {
    bottomFrame = 0
    if (stickToBottom.value) stickLogToBottom()
  })
}

/** 图片、KaTeX、代码块会在首帧之后继续把消息撑高；只要还在贴底，就跟着长高继续贴底。 */
function observeLogChildren(): void {
  const el = logEl.value
  if (!el || !logResizeObserver) return
  logResizeObserver.disconnect()
  for (const child of Array.from(el.children)) logResizeObserver.observe(child)
}

function setupLogObservers(): void {
  const el = logEl.value
  if (!el) return
  if (!logResizeObserver) {
    logResizeObserver = new ResizeObserver(() => {
      if (!stickToBottom.value) return
      scheduleStickLogToBottom()
    })
  }
  if (!logMutationObserver) {
    logMutationObserver = new MutationObserver(() => {
      observeLogChildren()
      if (!stickToBottom.value) return
      scheduleStickLogToBottom()
    })
    logMutationObserver.observe(el, { childList: true })
  }
  observeLogChildren()
}

/**
 * 长对话只挂最近一段 DOM。45 轮 / 500 条活动全量渲染会生成一万多个节点，
 * 切对话、开侧栏时整棵子树一起重排，主线程直接被打满。
 * 旧回合仍完整留在 messages 里，点“加载更早”只是增加渲染窗口，不丢数据。
 */
const INITIAL_VISIBLE_TURNS = 12
const LOAD_MORE_TURNS = 24
const HUGE_TURN_CHARS = 600_000
const LARGE_TURN_CHARS = 180_000
const visibleTurnLimit = ref(INITIAL_VISIBLE_TURNS)
const expandedTraceIds = reactive(new Set<string>())
let loadingEarlier = false

/**
 * 1.5MB 级对话即使只挂 12 个回合，Markdown 解析和活动块挂载仍然能打出 200ms+ 长任务。
 * 首屏按正文体积再收一档，用户仍可用“加载更早”或定位条按需扩窗。
 */
function initialVisibleLimit(): number {
  let chars = 0
  for (const turn of messages.value) {
    chars += turn.text?.length || 0
    if (chars > HUGE_TURN_CHARS) return 6
    for (const item of turn.activity ?? []) {
      chars += (item.text?.length || 0) + (item.output?.length || 0)
      if (chars > HUGE_TURN_CHARS) return 6
    }
  }
  return chars > LARGE_TURN_CHARS ? 9 : INITIAL_VISIBLE_TURNS
}

const visibleTurnStart = computed(() => {
  const list = messages.value
  let start = Math.max(0, list.length - visibleTurnLimit.value)
  // 不要把一轮回答和它的提问切开：窗口起点回退到最近的用户消息。
  while (start > 0 && list[start]?.role !== 'user') start -= 1
  return start
})
const visibleMessages = computed(() => messages.value.slice(visibleTurnStart.value))
const hiddenTurnCount = computed(() => visibleTurnStart.value)

function loadEarlierTurns(): void {
  if (loadingEarlier || hiddenTurnCount.value <= 0) return
  const el = logEl.value
  const previousHeight = el?.scrollHeight ?? 0
  const previousTop = el?.scrollTop ?? 0
  loadingEarlier = true
  visibleTurnLimit.value += LOAD_MORE_TURNS
  void nextTick(() => {
    if (el) el.scrollTop = previousTop + (el.scrollHeight - previousHeight)
    loadingEarlier = false
  })
}

function onLogScroll(): void {
  const el = logEl.value
  if (!el) return
  // 换对话时 messages 会先变空再填入，浏览器会补发 scroll；这时不能把它当成用户上滚，
  // 否则新对话会停在顶部，用户得手动滑到底。
  if (conversationLoading.value) return
  if (Date.now() < scrollSettleUntil) return
  stickToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 72
  // 只在用户明确点“加载更早”时扩窗；滚动到顶部自动扩窗会被切换/布局触发的
  // scroll 事件误判，一次切回就把 45 轮全挂回来，窗口化白做。
  scheduleOutlineActive()
}

function onLogWheel(): void {
  // 用户一滚就把“打开即贴底”的补滚停掉，避免刚打开时抢滚轮。
  scrollSettleUntil = 0
  stickToBottom.value = false
}

function pinConversationBottom(): void {
  stickToBottom.value = true
  scrollSettleUntil = Date.now() + 700
  const apply = (): void => {
    if (!stickToBottom.value) return
    scheduleStickLogToBottom()
  }
  void nextTick(() => {
    setupLogObservers()
    apply()
    requestAnimationFrame(updateOutlineActive)
  })
  // 代码块、KaTeX 和图片的后续撑高交给 ResizeObserver；这里只保留一次迟到的兜底。
  window.setTimeout(apply, 160)
}

watch(loadedConversationId, () => {
  visibleTurnLimit.value = initialVisibleLimit()
  expandedTraceIds.clear()
  loadingEarlier = false
  outlineWindowStart.value = Number.MAX_SAFE_INTEGER
  outlineHover.value = -1
  outlineActive.value = -1
  pinConversationBottom()
})

function isTraceExpanded(turn: ChatTurn): boolean {
  return defaultExpanded.value || turn.status === 'running' || expandedTraceIds.has(turn.id)
}

function onTraceToggle(turn: ChatTurn, event: Event): void {
  const target = event.currentTarget as HTMLDetailsElement | null
  if (!target) return
  if (target.open) expandedTraceIds.add(turn.id)
  else expandedTraceIds.delete(turn.id)
}

const outlineRounds = computed(() => {
  const out: Array<{ id: string; index: number; prompt: string; answer: string; status: string }> = []
  messages.value.forEach((turn, index) => {
    if (turn.role !== 'user' || !isTurnVisible(turn)) return
    const assistant = messages.value.slice(index + 1).find((item) => item.role === 'assistant' && isTurnVisible(item))
    out.push({
      id: turn.id,
      index: out.length + 1,
      prompt: turn.text.trim().slice(0, 120),
      answer: (assistant?.text || '').trim().slice(0, 160),
      status: assistant?.status || 'running'
    })
  })
  return out
})

const OUTLINE_MAX_TICKS = 14
const outlineWindowStart = ref(0)

const outlineVisibleRounds = computed(() => {
  const rounds = outlineRounds.value
  if (rounds.length <= OUTLINE_MAX_TICKS) return rounds
  const maxStart = Math.max(0, rounds.length - OUTLINE_MAX_TICKS)
  const start = Math.min(Math.max(0, outlineWindowStart.value), maxStart)
  return rounds.slice(start, start + OUTLINE_MAX_TICKS)
})

const outlineActiveEdge = computed(() => {
  const rounds = outlineRounds.value
  if (outlineActive.value < 0 || rounds.length <= OUTLINE_MAX_TICKS) return 0
  const visible = outlineVisibleRounds.value
  if (!visible.length) return 0
  const first = visible[0].index - 1
  const last = visible[visible.length - 1].index - 1
  if (outlineActive.value < first) return -1
  if (outlineActive.value > last) return 1
  return 0
})

const outlineTitle = computed(() => {
  const count = outlineRounds.value.length
  if (count <= OUTLINE_MAX_TICKS) return `点击跳转；滚轮浏览刻度（共 ${count} 轮）`
  const first = outlineVisibleRounds.value[0]?.index ?? 1
  const last = outlineVisibleRounds.value[outlineVisibleRounds.value.length - 1]?.index ?? count
  return `第 ${first}–${last} 轮 / 共 ${count} 轮；滚轮浏览，点击跳转`
})

/** 轮次多时只保留一段固定长度的刻度窗口；浏览或阅读位置到边缘时只平移一格。 */
function revealOutlineWindow(index: number): void {
  const count = outlineRounds.value.length
  if (count <= OUTLINE_MAX_TICKS) {
    outlineWindowStart.value = 0
    return
  }
  const maxStart = Math.max(0, count - OUTLINE_MAX_TICKS)
  const start = Math.min(Math.max(0, outlineWindowStart.value), maxStart)
  const end = start + OUTLINE_MAX_TICKS - 1
  if (index < start) outlineWindowStart.value = Math.max(0, index)
  else if (index > end) outlineWindowStart.value = Math.min(maxStart, index - OUTLINE_MAX_TICKS + 1)
}

/** 窗口内每一轮一颗刻度，等比铺满；窗口外的轮次用上下边缘小标记提示。 */
function outlineTickTop(index: number): string {
  const count = outlineVisibleRounds.value.length
  if (count <= 1) return '50%'
  const ratio = index / (count - 1)
  return `calc(${(ratio * 100).toFixed(3)}% + ${(8 - ratio * 16).toFixed(2)}px)`
}

/**
 * 悬停刻度时只做一条局部“渐变峰”：鼠标所在刻度最长最深，向两侧逐级变短变浅。
 * 这里只影响视觉，不改 outlineActive，也不触发滚动；跳转仍然只由 click 决定。
 */
function outlinePeak(roundIndex: number): number {
  const hover = outlineHover.value
  if (hover < 0) return 0
  const distance = Math.abs(roundIndex - hover)
  return [1, 0.62, 0.36, 0.18, 0.08][distance] ?? 0
}

function outlineTickStyle(index: number, roundIndex: number): Record<string, string> {
  return { top: outlineTickTop(index), '--peak': String(outlinePeak(roundIndex)) }
}

function updateOutlineActive(): void {
  const el = logEl.value
  if (!el) return
  const rounds = outlineRounds.value
  // 贴底时当前轮就是最后一轮，不需要遍历消息读 offsetTop；启动和流式输出时
  // 这些读取会让尚未稳定的整页布局反复重排。
  if (stickToBottom.value && rounds.length > 0) {
    outlineActive.value = rounds.length - 1
    revealOutlineWindow(outlineActive.value)
    return
  }
  const nodes = [...el.querySelectorAll<HTMLElement>('.ai-message.user[data-turn-id]')]
  const marker = el.scrollTop + 72
  const indexById = new Map(rounds.map((item, index) => [item.id, index]))
  let active = -1
  nodes.forEach((node) => {
    if (node.offsetTop > marker) return
    const id = node.dataset.turnId || ''
    const roundIndex = indexById.get(id) ?? -1
    if (roundIndex > active) active = roundIndex
  })
  outlineActive.value = active
  if (active >= 0) revealOutlineWindow(active)
}

let outlineActiveFrame = 0
function scheduleOutlineActive(): void {
  // scroll 事件每帧可能来多次；offsetTop 会触发布局，合并到一帧只算一次。
  if (outlineActiveFrame) return
  outlineActiveFrame = requestAnimationFrame(() => {
    outlineActiveFrame = 0
    updateOutlineActive()
  })
}

function scrollToRound(id: string): void {
  const el = logEl.value
  if (!el) return
  // 先锁住“贴底”，否则刚离开底部的那几帧会被 onLogScroll 判成仍在底部，
  // ResizeObserver 立刻把位置抢回最下面，点击定位条看起来就像没反应。
  stickToBottom.value = false
  scrollSettleUntil = Date.now() + 260
  const findNode = (): HTMLElement | null =>
    el.querySelector<HTMLElement>(`.ai-message.user[data-turn-id="${CSS.escape(id)}"]`)
  let node = findNode()
  const round = outlineRounds.value.find((item) => item.id === id)
  const isLastRound = !!round && round.index === outlineRounds.value.length
  if (isLastRound) {
    // 最后一轮直接贴底；懒渲染还会继续把内容撑高，交给 pin 的 ResizeObserver 跟着补。
    pinConversationBottom()
    return
  }
  const jump = (target: HTMLElement): void => {
    // 内容带 content-visibility，点击时 offsetTop 可能还是估算值；直接设置 scrollTop，
    // 不做平滑动画，避免滚动途中被贴底逻辑或懒渲染二次改位。
    el.scrollTop = Math.max(0, target.offsetTop - 16)
    if (round) {
      outlineActive.value = round.index - 1
      revealOutlineWindow(outlineActive.value)
    }
  }
  if (!node) {
    // 目标回合在渲染窗口之外：先把它拉进窗口，再等 DOM 挂载后滚动。
    const turnIndex = messages.value.findIndex((turn) => turn.id === id)
    if (turnIndex < 0) return
    visibleTurnLimit.value = Math.max(visibleTurnLimit.value, messages.value.length - turnIndex + 1)
    void nextTick(() => {
      node = findNode()
      if (!node) return
      jump(node)
    })
    return
  }
  jump(node)
}

function onOutlineWheel(event: WheelEvent): void {
  // 定位条滚轮只平移刻度窗口，不滚对话、不切当前轮，也不点亮悬停峰/预览。
  event.preventDefault()
  event.stopPropagation()
  const rounds = outlineRounds.value
  if (rounds.length <= OUTLINE_MAX_TICKS || !event.deltaY) return
  const maxStart = Math.max(0, rounds.length - OUTLINE_MAX_TICKS)
  const current = Math.min(Math.max(outlineWindowStart.value, 0), maxStart)
  const next = Math.min(Math.max(current + (event.deltaY > 0 ? 1 : -1), 0), maxStart)
  if (next === current) return
  const hoverSlot = outlineHover.value >= current && outlineHover.value < current + OUTLINE_MAX_TICKS
    ? outlineHover.value - current
    : -1
  outlineWindowStart.value = next
  // 悬停峰跟随鼠标所在的槽位，不随滚轮凭空出现；滚轮只换窗口内容。
  outlineHover.value = hoverSlot >= 0 ? Math.min(next + hoverSlot, rounds.length - 1) : -1
}

function onOutlineTickEnter(roundIndex: number): void {
  if (outlineHover.value === roundIndex) return
  outlineHover.value = roundIndex
}

function onOutlineLeave(): void {
  outlineHover.value = -1
}

const activeFileMeta = computed(() => {
  const tab = activeTab.value
  if (!tab) return '未打开文件'
  const stats = analyzeTextStats(tab.content)
  return `${tab.fileName} · ${stats.lines} 行 / ${stats.words} 字 / ${stats.charsNoSpace} 字符（不含空白）`
})
// 仅未保存的空白标签页不提供“带上当前文档”；已保存文件即使是空文件也允许勾选带入（授权模型读写该路径）。
const docContextAvailable = computed(() => Boolean(activeTab.value && (activeTab.value.content.trim() || activeTab.value.filePath)))

const scopePaths = computed(() => {
  const project = aiActiveProject.value
  if (!project) return '主对话 · 历史存应用数据目录'
  if (!project.paths.length) {
    return form.workspaceRoot
      ? `默认工作区 · ${form.workspaceRoot}`
      : '默认工作区 · 应用数据目录'
  }
  return project.paths.join('  ·  ')
})

const compactScope = computed(() => {
  const project = aiActiveProject.value
  if (!project) return '主对话'
  return project.name
})

const mode = computed<'read' | 'ask' | 'write' | 'full' | 'expert' | 'full-access'>(() => {
  if (form.accessMode === 'full') return 'full-access'
  if (form.accessMode === 'expert') return 'expert'
  if (form.allowWrite && form.allowShell) return 'full'
  if (form.allowWrite) return form.askBeforeWrite ? 'ask' : 'write'
  return 'read'
})

const PERMISSION_MODES = [
  { id: 'read', label: '只读', level: 'L0', summary: '只能读取工作区与已授权目录' },
  { id: 'ask', label: '每次确认', level: 'L1', summary: '每次写入都先确认；拒绝即放弃这一步' },
  { id: 'write', label: '工作区可写', level: 'L2', summary: '工作区与已授权目录内直接写入，越界时暂停审批' },
  { id: 'full', label: '项目内可写', level: 'L4', summary: '项目内直接写入与执行，项目外越界时暂停审批' },
  { id: 'expert', label: '跨项目授权', level: 'L5', summary: '项目内放行；跨项目操作按风险判定，危险项才确认' },
  { id: 'full-access', label: '完全访问', level: 'L6', summary: '任意路径与全部命令；系统目录、密钥等敏感路径仍拒绝' }
] as const

/**
 * 权限档与内核 policy._preset 完全对齐，界面不在旁边另造一套说法：
 * L0 只读 / L1 可写但每次问 / L2 工作区可写 / L3 再加外部可写目录 /
 * L4 项目内可写 / L5 跨项目授权 / L6 完全访问。
 */
function presetOf(
  allowWrite = form.allowWrite,
  allowShell = form.allowShell,
  grants: string[] = form.capabilityGrants?.fsWrite ?? [],
  ask = form.askBeforeWrite === true
): 'L0' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6' {
  if (form.accessMode === 'full') return 'L6'
  if (form.accessMode === 'expert') return 'L5'
  if (!allowWrite) return 'L0'
  if (allowShell) return 'L4'
  if (ask) return 'L1'
  return grants.length ? 'L3' : 'L2'
}

const PRESET_LABELS: Record<string, string> = {
  L0: '只读',
  L1: '每次确认',
  L2: '工作区可写',
  L3: '工作区可写',
  L4: '项目内可写',
  L5: '跨项目授权',
  L6: '完全访问'
}

/** 全局授权（设置里写死的可写目录） */
const globalWriteDirs = computed(() => form.capabilityGrants?.fsWrite ?? [])
/** 本对话临时授权（提示条点出来的），只影响这一条对话 */
const convWriteDirs = computed(() => convWriteGrants.value)
/** 判定"已授权"时两类都要算：所以用并集，且按大小写不敏感去重 */
const grantedWriteDirs = computed(() => {
  const out: string[] = []
  const seen = new Set<string>()
  for (const dir of [...convWriteDirs.value, ...globalWriteDirs.value]) {
    const key = dir.replace(/[\\/]+$/, '').toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(dir)
  }
  return out
})

const workspaceName = computed(() => {
  const root = (form.workspaceRoot || '').trim()
  return root.split(/[\\/]/).filter(Boolean).pop() || root || '未设置'
})

function shortDir(dir: string): string {
  return dir.split(/[\\/]/).filter(Boolean).pop() || dir
}

/** 撤销某个外部可写目录：只改授权表，不碰磁盘上的任何文件 */
async function revokeWriteDir(dir: string, scope: 'conversation' | 'global' = 'conversation'): Promise<void> {
  if (permissionBusy.value) return
  permissionBusy.value = true
  permissionError.value = ''
  try {
    const convId = scope === 'conversation' ? aiActiveConversationId.value : null
    if (scope === 'conversation' && !convId) return
    await window.mdpad.agent.revokeWriteDir(dir, convId ?? null)
    if (scope === 'conversation') {
      convWriteGrants.value = convWriteGrants.value.filter((item) => item !== dir)
    } else {
      const saved = await window.mdpad.agent.getConfig()
      config.value = saved
      Object.assign(form, saved)
    }
    scopeNotice.value =
      scope === 'conversation'
        ? `已撤销本对话对「${shortDir(dir)}」的授权`
        : `已撤销全局对「${shortDir(dir)}」的授权`
  } catch (error) {
    permissionError.value = `撤销失败：${(error as Error).message}`
  } finally {
    permissionBusy.value = false
  }
}

/** 撤销命令授权：对话级只影响当前对话，全局才进设置 */
async function revokeCommand(command: string, scope: 'conversation' | 'global' = 'conversation'): Promise<void> {
  if (permissionBusy.value) return
  permissionBusy.value = true
  permissionError.value = ''
  try {
    const convId = scope === 'conversation' ? aiActiveConversationId.value : null
    if (scope === 'conversation' && !convId) return
    await window.mdpad.agent.revokeCommand(command, convId ?? null)
    if (scope === 'conversation') {
      convCommandGrants.value = convCommandGrants.value.filter((item) => item.toLowerCase() !== command.toLowerCase())
    } else {
      const saved = await window.mdpad.agent.getConfig()
      config.value = saved
      Object.assign(form, saved)
    }
    scopeNotice.value =
      scope === 'conversation' ? `已撤销本对话对「${command}」的授权` : `已撤销全局对「${command}」的授权`
  } catch (error) {
    permissionError.value = `撤销失败：${(error as Error).message}`
  } finally {
    permissionBusy.value = false
  }
}

/** 触发器文案把「外部授权」带出来，避免"显示可写、实际写不进去"的错觉 */
const permissionLabel = computed(() => {
  if (mode.value === 'read') return '只读'
  if (mode.value === 'full-access') return '完全访问'
  if (mode.value === 'expert') return '跨项目'
  if (mode.value === 'full') return '项目内'
  if (mode.value === 'ask') return '询问'
  return grantedWriteDirs.value.length ? `可写·${grantedWriteDirs.value.length}目录` : '可写'
})

const permissionMenu = ref<HTMLDetailsElement | null>(null)
const permissionPopover = ref<HTMLElement | null>(null)
const permissionOpen = ref(false)
const permissionPosition = reactive({ top: 0, left: 0, width: 300, maxHeight: 620 })
const permissionStyle = computed(() => ({
  top: `${permissionPosition.top}px`,
  left: `${permissionPosition.left}px`,
  width: `${permissionPosition.width}px`,
  maxHeight: `${permissionPosition.maxHeight}px`
}))
const permissionObserver = ref<ResizeObserver | null>(null)
const permissionBusy = ref(false)
const permissionError = ref('')

function placePermissionMenu(): void {
  const anchor = permissionMenu.value?.querySelector('summary') as HTMLElement | null
  if (!anchor) return
  const margin = 12
  const gap = 6
  const width = Math.min(300, window.innerWidth - margin * 2)
  const rect = anchor.getBoundingClientRect()
  const naturalHeight = Math.min(permissionPopover.value?.scrollHeight || 460, 620)
  let top = rect.bottom + gap
  let maxHeight = Math.min(naturalHeight, window.innerHeight - top - margin)
  // 下方放不下时翻到上方；两侧都不够就选空间更大的一侧，并让菜单内部滚动。
  const above = rect.top - gap - margin
  if (maxHeight < Math.min(260, naturalHeight) && above > maxHeight) {
    maxHeight = Math.min(naturalHeight, above)
    top = rect.top - gap - maxHeight
  }
  permissionPosition.top = Math.max(margin, Math.round(top))
  permissionPosition.left = Math.round(Math.min(Math.max(margin, rect.right - width), window.innerWidth - width - margin))
  permissionPosition.width = width
  permissionPosition.maxHeight = Math.max(180, Math.round(maxHeight))
}

function onPermissionToggle(event: Event): void {
  const el = event.currentTarget as HTMLDetailsElement
  if (running.value) {
    if (el.open) el.open = false
    permissionOpen.value = false
    scopeNotice.value = '运行中权限档已锁定；本轮按开工快照执行，结束后可切换'
    return
  }
  permissionOpen.value = el.open
  if (el.open) {
    void nextTick(() => {
      placePermissionMenu()
      attachPermissionObserver()
    })
  } else {
    detachPermissionObserver()
  }
}

function attachPermissionObserver(): void {
  detachPermissionObserver()
  if (typeof ResizeObserver === 'undefined' || !permissionMenu.value) return
  // 停靠面板拖宽/窗口缩放时，锚点会移动；跟随重新贴边，而不是让浮层留在旧位置。
  permissionObserver.value = new ResizeObserver(() => placePermissionMenu())
  permissionObserver.value.observe(permissionMenu.value)
}

function detachPermissionObserver(): void {
  permissionObserver.value?.disconnect()
  permissionObserver.value = null
}

function onPermissionViewportChange(event?: Event): void {
  if (!permissionOpen.value) return
  if (event?.type === 'resize') {
    if (!permissionObserver.value) void nextTick(placePermissionMenu)
    return
  }
  // 菜单自身滚动不关闭；页面/面板滚动才关闭，避免浮层跟丢锚点。
  if (event?.type === 'scroll' && event.target instanceof Node && permissionPopover.value?.contains(event.target)) return
  closePermissionMenu()
}

function closePermissionMenu(): void {
  permissionOpen.value = false
  detachPermissionObserver()
  if (permissionMenu.value) permissionMenu.value.open = false
}

async function setPermission(next: 'read' | 'ask' | 'write' | 'full' | 'expert' | 'full-access'): Promise<void> {
  closePermissionMenu()
  if (permissionBusy.value || next === mode.value) return
  permissionBusy.value = true
  permissionError.value = ''
  try {
    const saved = await window.mdpad.agent.setConfig({
      accessMode: next === 'expert' ? 'expert' : next === 'full-access' ? 'full' : 'project',
      allowWrite: next !== 'read',
      allowShell: next === 'full' || next === 'expert' || next === 'full-access',
      askBeforeWrite: next === 'ask'
    })
    config.value = saved
    Object.assign(form, saved)
  } catch (error) {
    permissionError.value = `权限保存失败：${(error as Error).message}`
  } finally {
    permissionBusy.value = false
  }
}

async function toggleUiPermission(allow: boolean): Promise<void> {
  if (permissionBusy.value) return
  permissionBusy.value = true
  permissionError.value = ''
  try {
    const saved = await window.mdpad.agent.setConfig({ allowUi: allow })
    config.value = saved
    Object.assign(form, saved)
    scopeNotice.value = allow ? '已开启 MdPad 界面操控权限（选项卡/分类/视图）' : '已关闭 MdPad 界面操控权限'
  } catch (error) {
    permissionError.value = `权限保存失败：${(error as Error).message}`
  } finally {
    permissionBusy.value = false
  }
}

/**
 * 权限拒绝的出口。
 *
 * 优先读内核的结构化 denial（result.meta.denial）：code 决定这是写入还是命令，
 * 目标路径/命令原样来自内核，不再从中文文案里正则抠。旧内核没有 denial 时
 * 才回退到原来的文案匹配，保证升级期间不瞎。
 * 待处理拒绝另有持久化副本（pendingDenials），切走对话再回来仍能接着点。
 */
const WRITE_DENIAL_CODES = new Set([
  'path_out_of_bounds',
  'write_not_enabled',
  'write_target_is_root',
  'sensitive_path',
  'target_is_directory',
  'policy_denied'
])
const COMMAND_DENIAL_CODES = new Set([
  'shell_not_enabled',
  'command_not_allowlisted',
  'shell_path_out_of_bounds',
  'command_denied',
  'command_argv_invalid',
  'policy_denied'
])

function isWriteDenial(item: AgentDenialRecord): boolean {
  return item.permission === 'write' || /^fs_(write|edit)/.test(item.tool)
}

function isCommandDenial(item: AgentDenialRecord): boolean {
  return item.permission === 'exec' || /^shell_/.test(item.tool)
}

interface WriteBlock {
  dir: string
  path: string
  reason: string
  code: string
  denial?: AgentDenialRecord
}

/** 用户点过「忽略」的拒绝：只影响本对话本次界面，不撤销任何权限 */
const ignoredDenialKeys = ref<string[]>([])

function denialKeyOf(code: string, target: string): string {
  return `${code}|${String(target || '').toLowerCase()}`
}

/** 已经成功写入过的目录：旧失败记录不该在重试成功后继续挂提示条 */
const succeededWriteDirs = computed(() => {
  const out = new Set<string>()
  for (const turn of messages.value) {
    if (turn.role !== 'assistant') continue
    for (const item of turn.activity) {
      if (item.kind !== 'tool' || item.status !== 'ok') continue
      if (!/^(fs_(write|edit)|doc_create|xlsx_create|pptx_create)$/.test(item.toolName ?? '')) continue
      try {
        const target = String((JSON.parse(item.args || '{}') as { path?: unknown }).path || '')
        if (!target) continue
        const dir = /[\\/]$/.test(target) ? target.replace(/[\\/]+$/, '') : target.replace(/[\\/][^\\/]*$/, '')
        if (dir) out.add(dir.replace(/[\\/]+$/, '').toLowerCase())
      } catch {
        /* 参数不是 JSON 就跳过 */
      }
    }
  }
  return out
})

/** 已经成功执行过的命令：同样用于收敛旧的失败提示 */
const succeededCommands = computed(() => {
  const out = new Set<string>()
  for (const turn of messages.value) {
    if (turn.role !== 'assistant') continue
    for (const item of turn.activity) {
      if (item.kind !== 'tool' || item.status !== 'ok') continue
      if (!/^shell_/.test(item.toolName ?? '')) continue
      try {
        const argv = (JSON.parse(item.args || '{}') as { argv?: unknown }).argv
        if (Array.isArray(argv) && argv[0]) out.add(String(argv[0]).toLowerCase())
      } catch {
        /* 参数不是 JSON 就跳过 */
      }
    }
  }
  return out
})

const writeBlock = computed<WriteBlock | null>(() => {
  const granted = grantedWriteDirs.value.map((item) => item.replace(/[\\/]+$/, '').toLowerCase())
  const build = (rawPath: string, code: string, reason: string, denial?: AgentDenialRecord): WriteBlock | null => {
    const target = String(rawPath || '').trim().replace(/^["']|["']$/g, '')
    if (!target) return null
    if (code === 'write_not_enabled' && form.allowWrite) return null
    const dir = /[\\/]$/.test(target) ? target.replace(/[\\/]+$/, '') : target.replace(/[\\/][^\\/]*$/, '')
    if (!dir) return null
    const key = dir.replace(/[\\/]+$/, '').toLowerCase()
    if (granted.includes(key) || succeededWriteDirs.value.has(key)) return null
    if (ignoredDenialKeys.value.includes(denialKeyOf(code, target))) return null
    return { dir, path: target, reason, code, denial }
  }

  // 1) 持久化的待处理拒绝：不受"最近一轮"限制
  for (const item of pendingDenials.value) {
    if (!isWriteDenial(item) || !WRITE_DENIAL_CODES.has(item.code)) continue
    const built = item.path ? build(item.path, item.code, item.message, item) : null
    if (built) return built
  }
  // 2) 本轮工具卡上的结构化拒绝（落盘事件还没回来时的即时出口）
  for (let index = messages.value.length - 1; index >= 0; index -= 1) {
    const turn = messages.value[index]
    if (turn.role === 'user') break
    if (turn.role !== 'assistant' || turn.status === 'running') continue
    for (let step = turn.activity.length - 1; step >= 0; step -= 1) {
      const item = turn.activity[step]
      if (item.kind !== 'tool') continue
      if (item.denial && isWriteDenial(item.denial) && WRITE_DENIAL_CODES.has(item.denial.code)) {
        const built = item.denial.path ? build(item.denial.path, item.denial.code, item.denial.message, item.denial) : null
        if (built) return built
      }
      // 3) 旧内核回退：文案匹配
      const output = item.output || ''
      const hit = /(路径越界|未授权写入|不能把授权的目录根当文件写|未授权执行命令)/.exec(output)
      if (!hit) continue
      let fromArgs = ''
      try {
        fromArgs = String((JSON.parse(item.args || '{}') as { path?: unknown }).path || '')
      } catch {
        fromArgs = ''
      }
      const stated = /路径越界[：:]\s*([^\r\n]+)/.exec(output)?.[1]?.trim() || ''
      const built = build(fromArgs || stated, 'legacy', hit[1])
      if (built) return built
    }
  }
  return null
})

const writeGrantBusy = ref(false)

interface CommandBlock {
  command: string
  code: string
  denial?: AgentDenialRecord
}

/** 命令不在白名单时的出口；已知命令（全局或本对话）不再提示 */
const cmdBlock = computed<CommandBlock | null>(() => {
  const known = new Set(
    [...(form.shellAllowlist ?? []), ...convCommandGrants.value].map((item) => item.trim().toLowerCase())
  )
  const build = (raw: string, code: string, denial?: AgentDenialRecord): CommandBlock | null => {
    const command = String(raw || '').trim().replace(/^["']|["']$/g, '')
    if (!command || known.has(command.toLowerCase()) || succeededCommands.value.has(command.toLowerCase())) return null
    if (ignoredDenialKeys.value.includes(denialKeyOf(code, command))) return null
    return { command, code, denial }
  }

  for (const item of pendingDenials.value) {
    // 档位不放行命令由 shellBlock 单独提示，这里不再叠一条"不在白名单"
    if (item.code === 'shell_not_enabled') continue
    if (!isCommandDenial(item) || !COMMAND_DENIAL_CODES.has(item.code)) continue
    const command = item.command || item.argv?.[0] || ''
    const built = command ? build(command, item.code, item) : null
    if (built) return built
  }
  for (let index = messages.value.length - 1; index >= 0; index -= 1) {
    const turn = messages.value[index]
    if (turn.role === 'user') break
    if (turn.role !== 'assistant' || turn.status === 'running') continue
    for (let step = turn.activity.length - 1; step >= 0; step -= 1) {
      const item = turn.activity[step]
      if (item.kind !== 'tool') continue
      if (item.denial && item.denial.code !== 'shell_not_enabled' && isCommandDenial(item.denial) && COMMAND_DENIAL_CODES.has(item.denial.code)) {
        const command = item.denial.command || item.denial.argv?.[0] || ''
        const built = command ? build(command, item.denial.code, item.denial) : null
        if (built) return built
      }
      const hit = /命令不在白名单[：:]\s*([^\s，。、"']+)/.exec(item.output || '')
      const built = hit?.[1] ? build(hit[1], 'legacy') : null
      if (built) return built
    }
  }
  return null
})

/** 当前档位根本不放行命令（L0/L1/L2）时的出口：明说只能升到 L4 */
const shellBlock = computed<boolean>(() => {
  // 档位已经放行命令时，这条提示天然过期（旧拒绝还留在消息里也不该继续挂着）
  if (form.allowShell) return false
  for (const item of pendingDenials.value) {
    if (item.code === 'shell_not_enabled') return true
  }
  for (let index = messages.value.length - 1; index >= 0; index -= 1) {
    const turn = messages.value[index]
    if (turn.role === 'user') break
    if (turn.role !== 'assistant' || turn.status === 'running') continue
    for (let step = turn.activity.length - 1; step >= 0; step -= 1) {
      const item = turn.activity[step]
      if (item.kind !== 'tool') continue
      if (item.denial?.code === 'shell_not_enabled') return true
      if (/未授权执行命令/.test(item.output || '')) return true
    }
  }
  return false
})

/** 这些拒绝授权目录/命令就能解决；其余（敏感路径、根目录、参数非法）给按钮只会骗人 */
const WRITE_SCOPE_CODES = new Set(['path_out_of_bounds', 'policy_denied', 'legacy'])
const COMMAND_SCOPE_CODES = new Set(['command_not_allowlisted', 'policy_denied', 'legacy'])

const writeScopeable = computed(() => {
  const block = writeBlock.value
  if (!block || !WRITE_SCOPE_CODES.has(block.code)) return false
  // 只给绝对路径授权：相对路径会按主进程 cwd 解析，授出去的目录跟用户看到的不是一回事
  return /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(block.dir)
})
const commandScopeable = computed(() => !!cmdBlock.value && COMMAND_SCOPE_CODES.has(cmdBlock.value.code))

/** 标签只讲"哪一类拒绝"，具体路径/命令单独一行，避免同一串路径出现两遍 */
const WRITE_DENIAL_LABELS: Record<string, string> = {
  path_out_of_bounds: '路径越界',
  write_not_enabled: '当前是只读档',
  write_target_is_root: '不能把授权的目录根当文件写',
  target_is_directory: '目标是目录，不是文件',
  policy_denied: '权限不足'
}
const writeTag = computed(() => {
  const block = writeBlock.value
  if (!block) return ''
  return WRITE_DENIAL_LABELS[block.code] || block.reason || '写入被拒'
})

const COMMAND_DENIAL_LABELS: Record<string, string> = {
  command_not_allowlisted: '命令不在白名单',
  shell_path_out_of_bounds: '命令参数越界',
  command_argv_invalid: '命令参数非法',
  command_denied: '这条命令被拒绝',
  policy_denied: '命令被权限拦截'
}
const cmdTag = computed(() => {
  const block = cmdBlock.value
  if (!block) return ''
  return COMMAND_DENIAL_LABELS[block.code] || block.denial?.message || '命令被拒绝'
})

type GrantScope = 'once' | 'conversation' | 'global'

/**
 * 旧版拒绝提示条的授权收尾。
 *
 * 新内核在工具执行前就暂停并弹审批卡，不再产生 path_out_of_bounds 的 denial；
 * 能走到这里的只有旧运行留下的持久拒绝或“授权也解决不了”的硬拒绝。
 * 旧拒绝没有可恢复的 ToolCall，绝不自动 send() 重造一轮模型请求——那正是
 * 之前重复烧 token 的根因。授权已写入，用户下一次发送时生效。
 */
async function retryAfterGrant(
  notice: string,
  filter: { code: string; path?: string; command?: string },
  draftText: string
): Promise<void> {
  const convId = aiActiveConversationId.value
  if (convId) {
    try {
      const next = await window.mdpad.agent.dismissDenial(convId, filter)
      if (Array.isArray(next)) pendingDenials.value = next
    } catch {
      /* 清记录失败不挡授权 */
    }
  }
  scopeNotice.value = `${notice}（旧拒绝没有可恢复的工具调用，已停在这一轮；下一次发送直接生效）`
  draft.value = draftText
  await nextTick()
  syncComposerHeight()
  composerEl.value?.focus()
}

/** 忽略一条拒绝：只收起提示条，不改授权表 */
async function ignoreDenial(code: string, target: string): Promise<void> {
  const key = denialKeyOf(code, target)
  if (!ignoredDenialKeys.value.includes(key)) ignoredDenialKeys.value = [...ignoredDenialKeys.value, key]
  const convId = aiActiveConversationId.value
  if (!convId) return
  const filter: { code: string; path?: string; command?: string } = { code }
  if (target) {
    if (code === 'legacy' || /[\\/]/.test(target)) filter.path = target
    else filter.command = target
  }
  try {
    const next = await window.mdpad.agent.dismissDenial(convId, filter)
    if (Array.isArray(next)) pendingDenials.value = next
  } catch {
    /* 本地已收起，持久记录下轮再清 */
  }
}

async function allowShellMode(): Promise<void> {
  if (permissionBusy.value || running.value) return
  permissionBusy.value = true
  permissionError.value = ''
  try {
    const saved = await window.mdpad.agent.setConfig({ accessMode: 'project', allowWrite: true, allowShell: true, askBeforeWrite: false })
    config.value = saved
    Object.assign(form, saved)
    // 升档后旧的「档位不放行」记录作废，否则提示条会一直挂着
    const convId = aiActiveConversationId.value
    if (convId) {
      try {
        const next = await window.mdpad.agent.dismissDenial(convId, { code: 'shell_not_enabled' })
        if (Array.isArray(next)) pendingDenials.value = next
      } catch {
        /* 清记录失败不影响升档 */
      }
    }
    scopeNotice.value = '已切到“项目内可写”；旧拒绝没有可恢复的工具调用，下一次发送直接生效'
    draft.value = '继续上一次的任务，现在可以执行命令了'
    await nextTick()
    syncComposerHeight()
  } catch (error) {
    permissionError.value = `切换权限失败：${(error as Error).message}`
  } finally {
    permissionBusy.value = false
  }
}

/** 刚授权的目录：随后针对同一目标的写入审批直接放行，避免"授权完还要再点一次" */
const autoApproveDir = ref('')

watch(approval, (card) => {
  if (!card || !autoApproveDir.value) return
  if (!card.summary.toLowerCase().includes(autoApproveDir.value.toLowerCase())) return
  autoApproveDir.value = ''
  void nextTick(() => answerApproval(true))
})

// 授权只对紧随其后的那一次重试有效，本轮结束就作废
watch(running, (value) => {
  if (!value) autoApproveDir.value = ''
})

/**
 * 写入授权：仅本次 / 本对话 / 全局。
 * 只有本对话与全局会落盘；仅本次进内存，下一次运行拉起后即消费。
 */
async function allowWriteDir(scope: GrantScope = 'conversation'): Promise<void> {
  const blocked = writeBlock.value
  if (!blocked || writeGrantBusy.value || running.value) return
  writeGrantBusy.value = true
  permissionError.value = ''
  const wasRead = !form.allowWrite
  const convId = aiActiveConversationId.value
  // 没有对话 id 时"本对话"无处可写，退化成全局，提示语也照实说
  const effective: GrantScope = scope === 'conversation' && !convId ? 'global' : scope
  try {
    if (effective === 'once') {
      await window.mdpad.agent.grantOnce('write', blocked.dir, convId ?? null)
    } else {
      // 有对话就只授权给它：别让 A 对话的放行变成 B 对话的后门
      const result = await window.mdpad.agent.grantWriteDir(
        blocked.dir,
        effective === 'conversation' ? convId ?? null : null
      )
      if (result.scope === 'conversation') convWriteGrants.value = [...result.fsWrite]
      const saved = await window.mdpad.agent.getConfig()
      config.value = saved
      Object.assign(form, saved)
      form.capabilityGrants = {
        fsRead: [...(saved.capabilityGrants?.fsRead ?? [])],
        fsWrite: [...(saved.capabilityGrants?.fsWrite ?? [])]
      }
    }
    // 「始终询问」档不预设放行：那一档的意义就是让用户亲眼看一次审批
    autoApproveDir.value = form.askBeforeWrite ? '' : blocked.dir
    const label = shortDir(blocked.dir)
    const notice =
      effective === 'once'
        ? `本次运行允许写入「${label}」，正在重试`
        : effective === 'conversation'
          ? wasRead
            ? `已把档位切到可写（全局）并允许本对话写入「${label}」，正在重试`
            : `已允许本对话写入「${label}」，正在重试`
          : `已全局允许写入「${label}」，正在重试`
    await retryAfterGrant(notice, { code: blocked.code, path: blocked.path }, '继续上一次的任务，把结果写进刚才授权的目录')
  } catch (error) {
    permissionError.value = `授权失败：${(error as Error).message}`
  } finally {
    writeGrantBusy.value = false
  }
}

/** 命令授权：仅本次 / 本对话 / 全局；只有后两者落盘 */
async function allowShellCommand(scope: GrantScope = 'conversation'): Promise<void> {
  const blocked = cmdBlock.value
  if (!blocked || writeGrantBusy.value || running.value) return
  writeGrantBusy.value = true
  permissionError.value = ''
  const convId = aiActiveConversationId.value
  const effective: GrantScope = scope === 'conversation' && !convId ? 'global' : scope
  try {
    if (effective === 'once') {
      await window.mdpad.agent.grantOnce('command', blocked.command, convId ?? null)
    } else {
      const result = await window.mdpad.agent.grantCommand(
        blocked.command,
        effective === 'conversation' ? convId ?? null : null
      )
      if (result.scope === 'conversation') {
        convCommandGrants.value = [...result.commands]
      } else {
        const saved = await window.mdpad.agent.getConfig()
        config.value = saved
        Object.assign(form, saved)
      }
    }
    const notice =
      effective === 'once'
        ? `本次运行允许执行「${blocked.command}」，正在重试`
        : effective === 'conversation'
          ? `已允许本对话执行「${blocked.command}」，正在重试`
          : `已把「${blocked.command}」加入全局命令白名单，正在重试`
    await retryAfterGrant(notice, { code: blocked.code, command: blocked.command }, '继续上一次的任务，刚才那条命令已经加进白名单')
  } catch (error) {
    permissionError.value = `加白名单失败：${(error as Error).message}`
  } finally {
    writeGrantBusy.value = false
  }
}

const backgroundRunningItems = computed(() => {
  const activeId = aiActiveConversationId.value
  const out: Array<{ id: string; title: string }> = []
  for (const id of aiRunningConversations.value) {
    if (id === activeId) continue
    const meta = aiConversations.value.find((item) => item.id === id)
    out.push({ id, title: meta?.title || '后台对话' })
  }
  return out
})
const statusTone = computed(() => {
  if (running.value) return 'run'
  if (mainAgentIsCli.value) return 'ready'
  if (config.value?.demo) return 'demo'
  return 'ready'
})

const modelTrigger = ref<HTMLElement | null>(null)
const modelMenuOpen = ref(false)
const modelBusy = ref(false)
const balance = ref<AgentBalance | null>(null)
const balanceBusy = ref(false)
let balanceFetchedAt = 0

const activeProfile = computed<AgentModelProfile | null>(() => {
  const id = form.activeProfileId
  return form.profiles.find((item) => item.id === id) || form.profiles[0] || null
})
const visionEnabled = computed(() => activeProfile.value?.vision === true)
const visionFallback = computed<AgentModelProfile | null>(() => {
  const active = activeProfile.value
  if (!active) return null
  return (
    form.profiles.find(
      (item) =>
        item.id !== active.id &&
        item.vision === true &&
        Boolean(item.apiKey?.trim()) &&
        Boolean(item.baseUrl?.trim()) &&
        Boolean(item.model?.trim())
    ) || null
  )
})
const reasoningLevel = computed(() => Math.max(0, Math.min(4, activeProfile.value?.reasoningEffort ?? 0)))
const reasoningPending = ref(reasoningLevel.value)
const reasoningSaving = ref(false)
watch(
  () => [activeProfile.value?.id || '', reasoningLevel.value] as const,
  () => {
    reasoningPending.value = reasoningLevel.value
  },
  { immediate: true }
)

const REASONING_LABELS = ['自动', '低', '中', '高', '最高'] as const

function reasoningLabel(level: number): string {
  return REASONING_LABELS[Math.max(0, Math.min(4, Math.round(level)))] || '自动'
}

function previewReasoning(event: Event): void {
  reasoningPending.value = Math.max(0, Math.min(4, Number((event.target as HTMLInputElement).value) || 0))
}

async function commitReasoning(): Promise<void> {
  const profile = activeProfile.value
  if (!profile || reasoningSaving.value) return
  const next = reasoningPending.value
  if ((profile.reasoningEffort ?? 0) === next) return
  reasoningSaving.value = true
  try {
    const profiles = form.profiles.map((item) =>
      item.id === profile.id ? { ...item, reasoningEffort: next } : item
    )
    const payload = JSON.parse(JSON.stringify({ activeProfileId: form.activeProfileId, profiles })) as {
      activeProfileId: string
      profiles: AgentModelProfile[]
    }
    const saved = await window.mdpad.agent.setConfig(payload)
    config.value = saved
    Object.assign(form, saved)
    bumpAiConfig()
    const picked = saved.profiles.find((item) => item.id === saved.activeProfileId)
    const hot = running.value && picked
      ? await window.mdpad.agent.updateRuntime(aiActiveConversationId.value, {
          profileId: picked.id,
          model: picked.model,
          vendor: picked.vendor,
          baseUrl: picked.baseUrl,
          apiKey: picked.apiKey,
          temperature: picked.temperature ?? 0,
          maxTokens: picked.maxTokens ?? 0,
          reasoningEffort: next,
          headers: picked.headers || ''
        }).catch(() => false)
      : false
    scopeNotice.value = `推理强度：${reasoningLabel(next)}${next === 0 ? '（不额外发送思考参数）' : ''} · ${hot ? '本轮下一次请求生效' : '下一条消息生效'}`
  } catch (error) {
    reasoningPending.value = profile.reasoningEffort ?? 0
    scopeNotice.value = `保存推理强度失败：${(error as Error).message}`
  } finally {
    reasoningSaving.value = false
  }
}

const modelLabel = computed(() => {
  if (!config.value) return '读取配置…'
  if (mainAgentIsCli.value) return `外部 CLI · ${selectedExpertMember.value?.name || '自定义命令'}`
  if (form.demo) return '演示模式'
  const profile = activeProfile.value
  if (profile) return profile.model?.trim() || profile.name?.trim() || '当前模型'
  return form.model || '默认模型'
})

/**
 * 用户看到的始终是“当前 model”，不是 profile 名。
 * 默认 profile 的 name 往往也等于某个模型名；再把两者拼起来就会出现
 * “deepseek-flash / deepseek-v4-pro”这种第二个模型带两个名字的歧义。
 */
const activeModelLabel = computed(() => {
  if (mainAgentIsCli.value) return selectedExpertMember.value?.name || '外部 CLI'
  const profile = activeProfile.value
  if (!profile) return '未配置模型'
  return profile.model?.trim() || profile.name?.trim() || profile.vendor?.trim() || '未填写模型'
})

interface ModelOption {
  key: string
  profile: AgentModelProfile
  model: string
  hint: string
}

function modelOptionHint(profile: AgentModelProfile, model: string): string {
  const vendor = profile.vendor?.trim()
  const spec = lookupModelSpec(vendor || '', model)
  const parts: string[] = []
  if (vendor && vendor !== model) parts.push(vendor)
  if (spec.model !== '*') {
    parts.push(`${Math.round(spec.contextWindow / 1000)}k 上下文`)
    if (spec.vision) parts.push('读图')
    if (spec.thinking) parts.push('思考')
  } else {
    parts.push(profile.baseUrl?.trim() || '自定义接口')
  }
  return parts.join(' · ')
}

const modelOptions = computed<ModelOption[]>(() => {
  const seen = new Set<string>()
  const options: ModelOption[] = []
  for (const profile of form.profiles) {
    for (const model of profileModels(profile)) {
      if (!model || model === '（未填写模型）') continue
      const key = `${profile.id}::${model}`
      if (seen.has(key)) continue
      if ((form.hiddenModels || []).includes(key) && model !== profile.model) continue
      seen.add(key)
      options.push({ key, profile, model, hint: modelOptionHint(profile, model) })
    }
  }
  return options
})

const canQueryBalance = computed(() => {
  if (form.demo) return false
  const profile = activeProfile.value
  if (!profile?.apiKey || !profile.baseUrl) return false
  return (
    profile.vendor === 'deepseek' ||
    profile.vendor === 'moonshot' ||
    /deepseek|moonshot|api\.kimi/i.test(profile.baseUrl)
  )
})

/** 已配置的非 DeepSeek 厂商也保留一个只读的“余额 --”，明确说明没有统一接口，而不是假装支持。 */
const showsBalance = computed(() => {
  if (form.demo) return false
  const profile = activeProfile.value
  return Boolean(profile?.apiKey && profile.baseUrl)
})

/** 智谱国内站没有公开余额 API，只能给官网财务页入口；不伪造数字。 */
const balanceConsoleUrl = computed(() => {
  const profile = activeProfile.value
  if (!profile) return ''
  if (profile.vendor === 'zhipu' || /bigmodel\.(cn|com)/i.test(profile.baseUrl)) {
    return 'https://bigmodel.cn/finance-center/finance/overview'
  }
  return ''
})

const balanceText = computed(() => {
  if (balanceConsoleUrl.value) return '余额 官网'
  if (!canQueryBalance.value) return '余额 --'
  const info = balance.value
  if (balanceBusy.value) return '余额…'
  if (!info?.ok || typeof info.total !== 'number') return '余额 --'
  const symbol = info.currency === 'USD' ? '$' : info.currency === 'CNY' || !info.currency ? '¥' : `${info.currency} `
  return `${symbol}${info.total.toFixed(2)}`
})

const balanceTitle = computed(() => {
  if (form.demo) return '演示模式不查询真实余额；关闭演示并填入 DeepSeek Key 后显示'
  if (balanceConsoleUrl.value) {
    return '智谱开放平台没有公开的余额 API；点击打开财务控制台查看余额、资源包与账单'
  }
  if (!canQueryBalance.value) {
    const profile = activeProfile.value
    if (!profile) return '还没有配置模型'
    if (!profile.apiKey) return '当前模型没有填写 API Key'
    return `${profile.name || profile.vendor} 没有统一的余额接口；目前自动查询支持 DeepSeek / Kimi`
  }
  const info = balance.value
  if (!info) return '点击查询当前模型账户余额'
  if (!info.ok) return info.message || '余额查询失败'
  const parts = [`可用余额 ${info.total?.toFixed(2)} ${info.currency || ''}`.trim()]
  if (typeof info.granted === 'number') parts.push(`赠送 ${info.granted.toFixed(2)}`)
  if (typeof info.toppedUp === 'number') parts.push(`充值 ${info.toppedUp.toFixed(2)}`)
  parts.push('点击刷新')
  return parts.join(' · ')
})

function closeModelMenu(): void {
  modelMenuOpen.value = false
  document.removeEventListener('pointerdown', onModelOutside, true)
  window.removeEventListener('resize', closeModelMenu)
}

function onModelOutside(event: PointerEvent): void {
  const target = event.target as Node | null
  if (target && (modelTrigger.value?.contains(target) || (target as HTMLElement).closest?.('.ai-model-pop'))) return
  closeModelMenu()
}

function toggleModelMenu(): void {
  if (modelMenuOpen.value) {
    closeModelMenu()
    return
  }
  // 浮层挂在输入区同一层绝对定位。安装版窗口的自定义标题栏会让 body 上的
  // position: fixed 浮层产生视觉与命中区域错位，点模型行会落到上一行。
  modelMenuOpen.value = true
  document.addEventListener('pointerdown', onModelOutside, true)
  window.addEventListener('resize', closeModelMenu)
}

function profileModels(profile: AgentModelProfile): string[] {
  const seen = new Set<string>()
  const models: string[] = []
  for (const name of [...(profile.models ?? []), profile.model]) {
    const clean = (name || '').trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    models.push(clean)
  }
  return models.length ? models : ['（未填写模型）']
}

function modelActive(profile: AgentModelProfile, model: string): boolean {
  return profile.id === form.activeProfileId && (profile.model || '') === model
}

async function switchModel(profileId: string, modelName?: string): Promise<void> {
  const profile = form.profiles.find((item) => item.id === profileId)
  if (modelBusy.value || !profile) {
    closeModelMenu()
    return
  }
  const nextModel = (modelName || profile.model || '').trim()
  if (profile.id === form.activeProfileId && (!nextModel || nextModel === profile.model)) {
    closeModelMenu()
    return
  }
  modelBusy.value = true
  try {
    // 同一厂商保留完整模型库，只改当前使用的 model；不把其它模型从库里删掉。
    const models = profileModels(profile).filter((name) => name !== '（未填写模型）')
    if (nextModel && !models.includes(nextModel)) models.unshift(nextModel)
    const profiles = form.profiles.map((item) =>
      item.id === profileId ? { ...item, model: nextModel || item.model, models } : item
    )
    // Vue reactive 代理不能直接过 Electron IPC：structured clone 会报 An object could not be cloned。
    const payload = JSON.parse(JSON.stringify({ activeProfileId: profileId, profiles })) as {
      activeProfileId: string
      profiles: AgentModelProfile[]
    }
    const saved = await window.mdpad.agent.setConfig(payload)
    config.value = saved
    Object.assign(form, saved)
    bumpAiConfig()
    const picked = saved.profiles.find((item) => item.id === saved.activeProfileId)
    const hot = running.value && picked
      ? await window.mdpad.agent.updateRuntime(aiActiveConversationId.value, {
          profileId: picked.id,
          model: picked.model,
          vendor: picked.vendor,
          baseUrl: picked.baseUrl,
          apiKey: picked.apiKey,
          temperature: picked.temperature ?? 0,
          maxTokens: picked.maxTokens ?? 0,
          reasoningEffort: picked.reasoningEffort ?? 0,
          headers: picked.headers || ''
        }).catch(() => false)
      : false
    const activeModel = picked?.model?.trim() || nextModel || picked?.name?.trim() || '模型'
    scopeNotice.value = `已切换到 ${activeModel} · ${hot ? '本轮下一次请求生效' : '下一条消息生效'}`
    balance.value = null
    balanceFetchedAt = 0
  } catch (error) {
    scopeNotice.value = `切换模型失败：${(error as Error).message}`
  } finally {
    modelBusy.value = false
    closeModelMenu()
  }
}

async function refreshBalance(force = false): Promise<void> {
  if (!canQueryBalance.value) return
  if (!force && balance.value?.ok && Date.now() - balanceFetchedAt < 60_000) return
  balanceBusy.value = true
  try {
    balance.value = await window.mdpad.agent.getBalance()
    balanceFetchedAt = Date.now()
  } catch (error) {
    balance.value = { ok: false, vendor: activeProfile.value?.vendor || '', message: (error as Error).message }
  } finally {
    balanceBusy.value = false
  }
}

function openBalanceConsole(): void {
  if (balanceConsoleUrl.value) void window.mdpad.shell.openExternal(balanceConsoleUrl.value)
}

const canSend = computed(() => draft.value.trim().length > 0 && !modelBusy.value)
const visibleQueue = computed(() =>
  queuedMessages.value.filter((item) => item.conversationId === (aiActiveConversationId.value || 'default'))
)

const runningSeconds = computed(() => {
  if (!running.value || !runStartedAt.value) return ''
  const seconds = Math.max(1, Math.round((Date.now() - runStartedAt.value) / 1000))
  return `${seconds}s`
})

const defaultExpanded = computed(() => settings.value.aiActivityDefaultExpanded === true)

const rememberedTurns = computed(
  () => messages.value.filter((turn) => turn.id !== 'ai-intro' && turn.status !== 'running' && turn.text.trim()).length
)

const lastAssistant = computed(() => {
  for (let index = messages.value.length - 1; index >= 0; index -= 1) {
    const turn = messages.value[index]
    if (turn.role === 'assistant' && turn.text.trim()) return turn
  }
  return null
})

function formatTokens(value: number | undefined): string {
  if (!value || !Number.isFinite(value)) return ''
  const abs = Math.abs(value)
  const trim = (n: number, digits: number) => n.toFixed(digits).replace(/\.0+$/, '')
  if (abs >= 1_000_000_000_000) return `${trim(value / 1_000_000_000_000, 2)}T`
  if (abs >= 1_000_000_000) return `${trim(value / 1_000_000_000, 2)}G`
  if (abs >= 1_000_000) return `${trim(value / 1_000_000, 2)}M`
  if (abs >= 10_000) return `${trim(value / 1_000, 1)}K`
  return value.toLocaleString('en-US')
}

/** 常驻上下文条统一用 K/M/G/T，避免 1,043 / 12K 这种混排。 */
function formatContextTokens(value: number): string {
  if (!value) return '0'
  const abs = Math.abs(value)
  const trim = (n: number, digits: number) => n.toFixed(digits).replace(/\.0+$/, '')
  if (abs >= 1_000_000_000_000) return `${trim(value / 1_000_000_000_000, 2)}T`
  if (abs >= 1_000_000_000) return `${trim(value / 1_000_000_000, 2)}G`
  if (abs >= 1_000_000) return `${trim(value / 1_000_000, 2)}M`
  if (abs >= 1_000) return `${trim(value / 1_000, 1)}K`
  return String(value)
}

function contextPercent(turn: ChatTurn): number | null {
  const used = turn.contextTokens || turn.usage?.promptTokens || 0
  const limit = turn.contextLimit || 64_000
  if (!used || !limit) return null
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)))
}

function cachePercent(turn: ChatTurn): number | null {
  const usage = turn.usage
  // 运行中优先看最近一步；没有 step 数据就不要拿上一轮的 0% 冒充本轮。
  if (turn.status === 'running' && turn.cacheSteps?.length) {
    const last = turn.cacheSteps[turn.cacheSteps.length - 1]
    // 首步本来就没有前缀可命中；显示 0% 会像算法坏了，等第二步再报。
    if (turn.cacheSteps.length === 1 && last?.rate === 0) return null
    return typeof last?.rate === 'number' ? Math.max(0, Math.min(100, last.rate)) : null
  }
  if (!usage) return null
  // 旧会话没有 cacheSteps，且 provider 没报缓存时 usage 会是全 0；这表示“没数据”，不是 0% 命中。
  if (!turn.cacheSteps?.length && !usage.cachedTokens && !usage.cacheHitRate) return null
  if (typeof usage.cacheHitRate === 'number' && Number.isFinite(usage.cacheHitRate)) {
    return Math.max(0, Math.min(100, Math.round(usage.cacheHitRate * 100)))
  }
  if (!usage.promptTokens) return null
  return Math.max(0, Math.min(100, Math.round(((usage.cachedTokens || 0) / usage.promptTokens) * 100)))
}

function shortHash(value?: string): string {
  return value ? value.slice(0, 8) : '—'
}

function cacheAuditLines(turn: ChatTurn): string[] {
  const lines: string[] = []
  if (turn.taskMode) lines.push(`内部任务类型：${turn.taskMode}（Agent 按消息自动判断，不是用户开关）`)
  if (turn.systemHash || turn.prefixHash) {
    lines.push(`system：${shortHash(turn.systemHash)} · prefix：${shortHash(turn.prefixHash)}`)
  }
  if (turn.cacheSteps?.length) {
    lines.push(`每步缓存：${turn.cacheSteps.slice(-8).map((step) => `第${step.step}步 ${step.rate}%`).join(' / ')}`)
  }
  if (turn.cacheBreak) lines.push(`判断：${turn.cacheBreak}`)
  return lines
}

interface RunCacheRow {
  label: string
  value: string
}

function runCacheRows(turn: ChatTurn): RunCacheRow[] {
  const steps = turn.cacheSteps?.length
    ? turn.cacheSteps.slice(-12).map((step) => `第${step.step}步 ${step.rate}%`).join(' · ')
    : '未记录（旧会话或非内核运行）'
  return [
    { label: '内部任务类型', value: turn.taskMode || '未记录（Agent 按消息自动判断）' },
    { label: 'System 指纹', value: shortHash(turn.systemHash) },
    { label: '前缀指纹', value: shortHash(turn.prefixHash) },
    { label: '每步缓存', value: steps },
    { label: '判断', value: turn.cacheBreak || '未记录' }
  ]
}

/** 输入区常驻指标：取最近一次有 token 数据的 assistant 回合，不随气泡折叠消失。 */
const contextState = computed(() => {
  const assistants = [...messages.value].reverse().filter((item) => item.role === 'assistant' && item.id !== 'ai-intro')
  const latestAssistant = assistants[0]
  const liveTurn = assistants.find((item) => item.contextTokens || item.usage?.promptTokens) || latestAssistant
  // 运行中优先显示本轮最近一步；还没拿到 step 时显示“—”，不拿上一轮的 0% 冒充本轮。
  const runningNow = latestAssistant?.status === 'running'
  const cacheTurn = runningNow ? latestAssistant : liveTurn
  const breakdown = liveTurn?.contextBreakdown || (liveTurn?.status === 'running' ? {} : cacheTurn?.contextBreakdown) || {}
  const breakdownTotal = Object.values(breakdown).reduce((sum, value) => sum + value, 0)
  // 旧对话可能只有分类估算、没有 usage；先回退到分类合计，避免把“有数据”显示成 0%。
  const used = liveTurn?.contextTokens || liveTurn?.usage?.promptTokens || breakdownTotal || 0
  const hasUsage = used > 0
  const configuredLimit = Number(form.maxContextTokens) || 0
  const limit = configuredLimit || liveTurn?.contextLimit || 64_000
  const percent = hasUsage && limit ? Math.max(0, Math.round((used / limit) * 100)) : 0
  const cache = cacheTurn ? cachePercent(cacheTurn) : null
  const cacheLabel = runningNow ? '本轮缓存' : '缓存命中率'
  return {
    used,
    limit,
    percent,
    percentLabel: hasUsage ? `${percent}%` : '—',
    hasUsage,
    overBudget: hasUsage && used > limit,
    breakdown,
    breakdownTotal,
    cache,
    cacheLabel,
    title: hasUsage
      ? [
          `上下文约 ${used.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')} tokens（${percent}%）`,
          '口径：最近一次模型请求的实际 prompt tokens（含 system/历史/工具结果），不是整个对话累计，也不是模型原生窗口',
          `上限：设置里的单轮会话预算 ${limit.toLocaleString('en-US')}，不是模型原生上下文窗口`,
          `${cacheLabel} ${cache === null ? '无数据' : `${cache}%`}`,
          '缓存命中率 = 服务商前缀缓存命中的 tokens / 本轮 prompt tokens',
          used > limit ? '注意：实际 prompt 略超估算预算；这是内核按字符估算与厂商实际 usage 的差异，不代表模型原生窗口超限。下一轮会按预算裁剪。' : '',
          '每步缓存与指纹诊断见“运行视图”。'
        ].filter(Boolean).join('\n')
      : liveTurn
        ? `本轮还没有拿到 token usage；当前为估算预算 ${limit.toLocaleString('en-US')} tokens（不是模型原生窗口）。重启后若这里长期为“—”，说明选中的对话本身没有 usage 记录，可在运行视图确认。`
        : `还没有请求数据；内核默认会话预算 ${limit.toLocaleString('en-US')} tokens（不是模型原生窗口）`
  }
})

const contextPopoverOpen = ref(false)
const headEl = ref<HTMLElement | null>(null)
const contextPopTop = ref(78)
let headObserver: ResizeObserver | null = null
const contextBudgetOptions = [64_000, 128_000, 256_000, 512_000, 1_000_000]

function syncContextPopTop(): void {
  const height = headEl.value?.getBoundingClientRect().height ?? 0
  if (height > 0) contextPopTop.value = Math.round(height) + 4
}

const contextUsage = computed(() =>
  buildContextUsage(contextState.value.used, contextState.value.limit, contextState.value.breakdown)
)
const contextSegments = computed(() => contextUsage.value.segments)
const contextHasOther = computed(() => contextUsage.value.unaccountedTokens > 0)

function toggleContextPopover(): void {
  contextPopoverOpen.value = !contextPopoverOpen.value
}

function closeContextPopover(): void {
  contextPopoverOpen.value = false
}

async function applyContextBudget(value: number): Promise<void> {
  if (!Number.isFinite(value) || value < 4096 || value > 1_000_000) return
  form.maxContextTokens = value
  const lastTurn = [...messages.value].reverse().find((item) => item.role === 'assistant')
  if (lastTurn) lastTurn.contextLimit = value
  try {
    const saved = await window.mdpad.agent.setConfig({ maxContextTokens: value })
    Object.assign(form, saved)
    bumpAiConfig()
  } catch (error) {
    scopeNotice.value = `保存上下文预算失败：${(error as Error).message}`
  }
}

function onContextDocClick(event: MouseEvent): void {
  if (!contextPopoverOpen.value) return
  const target = event.target as HTMLElement | null
  if (target?.closest('.ai-context-pop, .ai-head-metrics')) return
  contextPopoverOpen.value = false
}

function durationLabel(seconds?: number): string {
  if (!seconds || seconds <= 0) return ''
  if (seconds < 1) return `${Math.max(1, Math.round(seconds * 1000))}ms`
  if (seconds < 60) return `${Math.round(seconds)}s`
  const total = Math.round(seconds)
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  if (minutes < 60) return rest ? `${minutes}m ${rest}s` : `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const remain = minutes % 60
  return remain ? `${hours}h ${remain}m` : `${hours}h`
}

function turnMeta(turn: ChatTurn): string {
  if (turn.status === 'running') return '正在处理'
  const usage = turn.usage
  const hasUsage = Boolean(usage && (usage.totalTokens || usage.promptTokens))
  if (turn.steps || usage) {
    const parts = [
      turn.steps ? `${turn.steps} 步` : '',
      durationLabel(turn.durationS),
      hasUsage ? `${formatTokens(usage?.totalTokens)} tokens` : '',
      !hasUsage ? '用量未返回' : ''
    ].filter(Boolean)
    if (parts.length) return parts.join(' · ')
  }
  if (turn.meta) return turn.meta
  if (turn.status === 'error') return '失败'
  if (turn.status === 'stopped') return '已停止'
  return ''
}

function turnMetaTitle(turn: ChatTurn): string {
  const usage = turn.usage
  if (!usage || (!usage.totalTokens && !usage.promptTokens)) {
    const context = contextPercent(turn)
    if (context !== null) return `上下文：${turn.contextTokens || 0} / ${turn.contextLimit || 64_000} tokens\n模型本次没有返回 token 用量，缓存命中无法计算。`
    return turn.meta || ''
  }
  const lines = [
    `本次总计：${usage.totalTokens || 0} tokens`,
    `输入：${usage.promptTokens || 0} · 输出：${usage.completionTokens || 0}`,
    `上下文：${turn.contextTokens || usage.promptTokens || 0} / ${turn.contextLimit || 64_000} tokens`,
    `缓存命中率：${usage.cachedTokens || 0} / ${usage.promptTokens || 0}${cachePercent(turn) !== null ? `（${cachePercent(turn)}%）` : ''}（服务商前缀缓存）`
  ]
  if (turn.costUsd) lines.push(`本次成本：$${turn.costUsd.toFixed(4)}`)
  return lines.join('\n')
}

function isAskUserToolName(name?: string): boolean {
  return (name || '').replace(/^mcp__[^_]+__/, '') === 'ask_user'
}

function timelineItems(turn: ChatTurn) {
  return turn.activity.filter((item) => {
    if (item.kind === 'skill' || item.kind === 'phase' || item.kind === 'step') return false
    // 询问本身就是下方那张卡；工具调用参数只是宿主桥的内部载荷，不能把 options JSON 再摊一遍。
    if (item.kind === 'tool' && isAskUserToolName(item.toolName)) return false
    return true
  })
}

/** 只有“本轮仍在运行，且这是当前最后一条思考”才显示正在思考并展开。 */
function isLiveReasoning(turn: ChatTurn, item: Activity, index: number): boolean {
  const items = timelineItems(turn)
  return (
    turn.status === 'running' &&
    index === items.length - 1 &&
    item.kind === 'reasoning' &&
    item.status === 'running'
  )
}

function traceReasoningLabel(turn: ChatTurn, item: Activity): string {
  if (isLiveReasoning(turn, item, timelineItems(turn).indexOf(item))) return '正在思考…'
  if (item.status === 'error') return '思考中断'
  if (item.status === 'stopped') return '思考已停止'
  return '思考过程'
}

function traceSummary(turn: ChatTurn): string {
  const items = timelineItems(turn)
  const thinkCount = items.filter((item) => item.kind === 'reasoning').length
  const toolCount = items.filter((item) => item.kind === 'tool').length
  const subCount = items.filter((item) => item.kind === 'delegate').length
  if (turn.status === 'running') {
    const latest = items[items.length - 1]
    if (latest?.kind === 'tool' && latest.status === 'running') return `正在执行 · ${latest.toolSummary || latest.toolName}`
    if (latest?.kind === 'delegate' && latest.status === 'running') return `子代理运行中 · ${latest.text}`
    if (latest?.kind === 'reasoning' && latest.status === 'running') return '正在思考…'
    return `执行中 · 已进行 ${items.length} 步`
  }
  const parts: string[] = []
  if (turn.steps) parts.push(`${turn.steps} 步`)
  if (thinkCount) parts.push(`思考 ${thinkCount}`)
  if (toolCount) parts.push(`工具 ${toolCount}`)
  if (subCount) parts.push(`子代理 ${subCount}`)
  if (turn.durationS) parts.push(durationLabel(turn.durationS))
  return parts.length ? `执行轨迹 · ${parts.join(' · ')}` : `执行轨迹 · ${items.length} 项`
}

function delegateRoleLabel(role?: string): string {
  const map: Record<string, string> = {
    research: '调研',
    review: '审阅',
    edit: '编辑',
    general: '子代理'
  }
  return map[role || 'general'] || role || '子代理'
}

function planStepIcon(status?: string): string {
  if (status === 'done') return '✓'
  if (status === 'active') return '●'
  if (status === 'failed') return '✗'
  if (status === 'skipped') return '–'
  return '○'
}

/** 运行视图：每轮的任务目标 + 开工条件（DoR）+ 收工检查（DoD），只展示能被现有事件证实的事实。 */
interface RunCheck {
  label: string
  ok: boolean | null
  detail: string
}
interface RunEntry {
  turn: ChatTurn
  prompt: string
}

const runViewOpen = ref(false)
const runSelectedId = ref('')

const runEntries = computed<RunEntry[]>(() => {
  const list: RunEntry[] = []
  let prompt = ''
  for (const turn of messages.value) {
    if (!isTurnVisible(turn)) continue
    if (turn.role === 'user') {
      prompt = turn.text
      continue
    }
    list.push({ turn, prompt })
  }
  return list.reverse()
})

const selectedRun = computed<RunEntry | null>(() => {
  const found = runEntries.value.find((entry) => entry.turn.id === runSelectedId.value)
  return found || runEntries.value[0] || null
})

/** 下一轮开工前的就绪检查：只读当前表单，不写配置。 */
const nextRunDoR = computed<RunCheck[]>(() => {
  const profile = form.profiles.find((item) => item.id === form.activeProfileId)
  const model = profile?.model || form.model
  const preset = presetOf()
  const team = (form.teamMembers ?? []).filter((member) => member.enabled)
  return [
    { label: '模型', ok: mainAgentIsCli.value || Boolean(model) || form.demo, detail: mainAgentIsCli.value ? `外部 CLI · ${selectedExpertMember.value?.name || '自定义命令'}（不请求内置模型）` : form.demo ? '演示模式 · 不请求真实模型' : model || '未选择模型' },
    { label: '工作区', ok: Boolean(form.workspaceRoot), detail: form.workspaceRoot || '未设置工作区' },
    { label: '权限档', ok: true, detail: `${preset} ${PRESET_LABELS[preset]}${grantedWriteDirs.value.length ? ` · 外部 ${grantedWriteDirs.value.length} 个目录` : ''}` },
    { label: '派发', ok: true, detail: form.delegate ? `已开启${team.length ? ` · 团队 ${team.length} 人` : ' · 无自定义成员'}` : '未开启（单智能体）' }
  ]
})

function openRunView(): void {
  runViewOpen.value = true
  if (runEntries.value[0]) runSelectedId.value = runEntries.value[0].turn.id
}

let runWheelLockUntil = 0
function onRunWheel(event: WheelEvent): void {
  if (!runEntries.value.length) return
  event.preventDefault()
  const now = Date.now()
  if (now < runWheelLockUntil) return
  runWheelLockUntil = now + 110
  const index = runEntries.value.findIndex((entry) => entry.turn.id === runSelectedId.value)
  const current = index < 0 ? 0 : index
  const next = Math.max(0, Math.min(runEntries.value.length - 1, current + (event.deltaY > 0 ? 1 : -1)))
  if (next !== current) runSelectedId.value = runEntries.value[next].turn.id
}

function runDoR(entry: RunEntry): RunCheck[] {
  const run = entry.turn.run
  return [
    {
      label: '模型',
      ok: run ? Boolean(run.model || run.demo || run.expert) : null,
      detail: run ? (run.expert ? `外部 CLI · ${(form.teamMembers ?? []).find((member) => member.id === run.expert)?.name || run.expert}（不请求内置模型）` : run.demo ? '演示模式 · 不请求真实模型' : run.model || '未配置模型') : '未记录（旧会话）'
    },
    { label: '工作区', ok: run ? Boolean(run.workspace) : null, detail: run?.workspace || '未记录（旧会话）' },
    { label: '权限档', ok: run?.preset ? true : null, detail: run?.preset ? `${run.preset} ${PRESET_LABELS[run.preset] ?? ''} · 开工时快照` : '未记录（旧会话）' },
    {
      label: '派发',
      ok: run ? true : null,
      detail: run ? (run.delegate ? `已开启${run.team?.length ? ` · 团队 ${run.team.length} 人` : ' · 无自定义成员'}` : '未开启（单智能体）') : '未记录（旧会话）'
    }
  ]
}

function runDoD(turn: ChatTurn): RunCheck[] {
  const tools = turn.activity.filter((item) => item.kind === 'tool')
  const failedTools = tools.filter((item) => item.status === 'error')
  const delegates = turn.activity.filter((item) => item.kind === 'delegate')
  const runningDelegates = delegates.filter((item) => item.status === 'running')
  const diffs = turn.activity.filter((item) => item.kind === 'diff')
  return [
    {
      label: '最终回答',
      ok: Boolean(turn.text.trim()),
      detail: turn.text.trim() ? `${countChars(turn.text)} 字` : '尚无正文'
    },
    {
      label: '运行结束',
      ok: turn.status === 'done' ? true : turn.status === 'running' ? null : false,
      detail: turn.status === 'done' ? '正常结束' : turn.status === 'running' ? '仍在运行' : `异常结束（${turn.status}）`
    },
    {
      label: '工具',
      ok: failedTools.length === 0 ? true : false,
      detail: tools.length ? `${tools.length} 次 · 失败 ${failedTools.length}` : '未调用工具'
    },
    {
      label: '子任务',
      ok: runningDelegates.length === 0 ? true : null,
      detail: delegates.length ? `${delegates.length} 个 · 未收口 ${runningDelegates.length}` : '无派发'
    },
    {
      label: '文件改动',
      ok: null,
      detail: diffs.length ? `${diffs.length} 处，按审查模式人工确认` : '无改动记录'
    }
  ]
}

function runMembers(turn: ChatTurn): AgentTeamMember[] {
  const roles = new Set(
    turn.activity
      .filter((item) => item.kind === 'delegate')
      // delegateRole 可能是「成员 · 模型」，只取成员段
      .map((item) => (item.delegateRole || 'general').split(' · ')[0].trim())
  )
  return (form.teamMembers ?? []).filter((member) => roles.has(member.id) || (member.name ? roles.has(member.name) : false))
}

function runMetricLabel(turn: ChatTurn): string {
  const parts: string[] = []
  if (turn.run?.preset) parts.push(turn.run.preset)
  if (turn.steps) parts.push(`${turn.steps} 步`)
  if (turn.durationS) parts.push(durationLabel(turn.durationS))
  if (turn.usage?.totalTokens) parts.push(`${turn.usage.totalTokens} tokens`)
  return parts.join(' · ') || '未记录指标'
}

function runStatusLabel(turn: ChatTurn): string {
  if (turn.status === 'running') return '运行中'
  if (turn.status === 'done') return '完成'
  if (turn.status === 'error') return '失败'
  return turn.status
}

/** 空回合不占版面：旧数据里重复事件会留下“只有头像、没有正文”的回合。 */
function isTurnVisible(turn: ChatTurn): boolean {
  if (turn.id === 'ai-intro') return false
  if (turn.role === 'user') return Boolean(turn.text?.trim())
  return turn.status === 'running' || Boolean(turn.text?.trim()) || turn.activity.length > 0
}

function useSuggestion(text: string): void {
  draft.value = text
  void nextTick(() => {
    composerEl.value?.focus()
    syncComposerHeight()
  })
}

function plainAttachments(): AgentAttachment[] {
  // Vue ref 数组元素是 Proxy，直接过 Electron IPC 会触发
  // “An object could not be cloned.”；发送前摊平成纯对象。
  return attachments.value.map((file) => ({
    path: String(file.path),
    name: String(file.name),
    kind: file.kind,
    size: file.size
  }))
}

function queueCurrentMessage(input: string, files: AgentAttachment[]): void {
  queuedMessages.value.push({
    id: createId(),
    conversationId: aiActiveConversationId.value || 'default',
    text: input,
    attachments: files
  })
  draft.value = ''
  attachmentError.value = ''
  attachments.value = []
  scopeNotice.value = `已加入队列（第 ${visibleQueue.value.length} 条），本轮结束后自动发送`
  void nextTick(() => composerEl.value?.focus())
}

async function submitDuringRun(input: string): Promise<void> {
  if (input.startsWith('/')) {
    scopeNotice.value = '运行中先不要执行快捷指令；等本轮结束或先停止'
    return
  }
  const files = plainAttachments()
  if (followUpMode.value === 'steer' && files.length === 0) {
    const sent = await window.mdpad.agent
      .steer(aiActiveConversationId.value, input)
      .catch(() => false)
    if (sent) {
      messages.value.push({
        id: createId(),
        role: 'user',
        text: input,
        time: nowLabel(),
        status: 'done',
        activity: [],
        steered: true
      })
      draft.value = ''
      scopeNotice.value = '已插入当前任务，下一次模型请求前生效'
      void nextTick(() => composerEl.value?.focus())
      return
    }
  }
  queueCurrentMessage(input, files)
}

async function drainQueue(): Promise<void> {
  if (drainingQueue || running.value || conversationLoading.value || !queuedMessages.value.length) return
  const targetId = aiActiveConversationId.value || 'default'
  // 对话还在加载或加载的不是队列所属对话时先不动队列，避免把消息写进错的对话
  if (loadedConversationId.value && loadedConversationId.value !== targetId) return
  const index = queuedMessages.value.findIndex((item) => item.conversationId === targetId)
  if (index < 0) return
  drainingQueue = true
  const next = queuedMessages.value.splice(index, 1)[0]
  attachments.value = next.attachments
  draft.value = next.text
  await nextTick()
  try {
    await send()
  } finally {
    drainingQueue = false
  }
}

// 用户主动停止后不自动发下一条，队列保留给用户决定何时继续
let suppressNextDrain = false

watch(running, (value) => {
  if (value) return
  if (suppressNextDrain) {
    suppressNextDrain = false
    return
  }
  void nextTick(drainQueue)
})

// 别的对话跑完再切回来时，running 早已是 false，不会再触发上面的 watch；
// 切换完成、正文加载好后主动补一次队列检查。
watch([aiActiveConversationId, conversationLoading], ([, loading]) => {
  if (loading) return
  void nextTick(drainQueue)
})

function removeQueued(id: string): void {
  queuedMessages.value = queuedMessages.value.filter((item) => item.id !== id)
}

async function sendQueued(item: QueuedMessage): Promise<void> {
  if (running.value) return
  removeQueued(item.id)
  attachments.value = item.attachments
  draft.value = item.text
  await nextTick()
  await send()
}

async function steerQueued(item: QueuedMessage): Promise<void> {
  if (!running.value || item.attachments.length) return
  const sent = await window.mdpad.agent
    .steer(aiActiveConversationId.value, item.text)
    .catch(() => false)
  if (!sent) {
    scopeNotice.value = '当前内核没有响应引导，保留在队列里'
    return
  }
  removeQueued(item.id)
  messages.value.push({
    id: createId(),
    role: 'user',
    text: item.text,
    time: nowLabel(),
    status: 'done',
    activity: [],
    steered: true
  })
  scopeNotice.value = '已把队列中的指令插入当前任务'
}

async function send(inputOverride?: string): Promise<void> {
  const input = (inputOverride ?? draft.value).trim()
  if (!input) return
  if (running.value) {
    await submitDuringRun(input)
    return
  }
  if (input.startsWith('/')) {
    draft.value = ''
    void runSlashCommand(input)
    void nextTick(() => {
      syncComposerHeight()
      composerEl.value?.focus()
    })
    return
  }
  if (approval.value) {
    scopeNotice.value = '先处理上面的审批：Enter 允许，Esc 拒绝'
    return
  }
  const activeId = aiActiveConversationId.value
  if (conversationLoading.value || (activeId && loadedConversationId.value !== activeId)) {
    scopeNotice.value = '对话还在加载，等它打开后再发送，避免把这轮内容写进错的对话'
    return
  }

  // 若用户直接键入了 @绝对路径（未从下拉选择）而直接按回车发送，发送前自动检验并加入附件
  const inlinePathMatches = input.matchAll(/(?:^|[\s\n])@(["'](?:[a-zA-Z]:[\\/]|\\\\|\/)[^@"\r\n]+["']|(?:[a-zA-Z]:[\\/]|\\\\|\/)[^\s@\r\n]+)/g)
  for (const m of inlinePathMatches) {
    const raw = (m[1] || '').trim().replace(/^["']|["']$/g, '')
    if (!raw) continue
    try {
      const inspected = await window.mdpad.agent.inspectAttachment(raw)
      addAttachment(inspected)
    } catch {
      /* 非有效文件路径时保留原文交给模型 */
    }
  }

  const conversationContext = buildConversationContext()
  const pendingAttachments = plainAttachments()
  const activeDocPath = includeDoc.value && activeTab.value?.filePath ? activeTab.value.filePath : null
  const currentDoc = buildDoc()
  const currentDocHash = currentDoc ? docFingerprint(currentDoc) : ''
  const sameDoc = Boolean(currentDoc && currentDocHash && currentDocHash === lastDocSignature.value)
  const docForSend = sameDoc
    ? `<document_unchanged hash="${currentDocHash}" path="${activeDocPath || ''}">当前文档与上一轮相同，正文不再重复发送；需要时用 fs_read 读取上面的路径。</document_unchanged>`
    : currentDoc
  if (pendingAttachments.some((file) => file.kind === 'image') && !visionEnabled.value) {
    scopeNotice.value = visionFallback.value
      ? `当前模型不读图，已交给「${visionFallback.value.name || visionFallback.value.model}」代读图片`
      : '当前模型不读图：图片没有作为视觉输入发送。切到支持视觉的模型，或在模型设置里打开“发送图片”。'
  }
  messages.value.push({
    id: createId(),
    role: 'user',
    text: input,
    time: nowLabel(),
    status: 'done',
    activity: [],
    attachments: pendingAttachments
  })
  const sentUserTurn = messages.value[messages.value.length - 1]
  const meta = aiActiveConversation.value
  if (meta && meta.title === '新对话') {
    meta.title = input.slice(0, 24)
    void window.mdpad.agent.saveConversation(meta.id, { title: meta.title }).catch(() => undefined)
  }
  const turn: ChatTurn = {
    id: createId(),
    role: 'assistant',
    text: '',
    time: nowLabel(),
    status: 'running',
    activity: [],
    skills: assemblySkillNames(),
    expert: convExpert.value,
    run: {
      preset: presetOf(),
      model: form.profiles.find((item) => item.id === form.activeProfileId)?.model || form.model || '',
      workspace: form.workspaceRoot,
      delegate: form.delegate,
      demo: form.demo,
      expert: convExpert.value,
      team: (form.teamMembers ?? []).filter((member) => member.enabled).map((member) => member.id)
    }
  }
  messages.value.push(turn)
  setActiveTurn(turn.id, activeId || undefined)
  draft.value = ''
  running.value = true
  runStartedAt.value = Date.now()
  scrollToBottom(true)
  void nextTick(syncComposerHeight)
  // 余额是宿主事实：后台补一次，不阻塞发送；用户问“还剩多少”时通常已经拿到
  if (canQueryBalance.value && !balance.value?.ok) void refreshBalance()

  try {
    await window.mdpad.agent.start(
      input,
      docForSend,
      aiActiveProjectId.value,
      aiActiveConversationId.value,
      conversationContext,
      pendingAttachments,
      activeDocPath,
      // 展开成纯数组：响应式代理过不了 IPC 结构化克隆
      {
        skills: [...convSkills.value],
        tools: [...convTools.value],
        // 让内核知道本轮由哪个模型跑、账户还剩多少：截图里「我查不到余额」的根因
        hostRuntime: {
          model: activeProfile.value
            ? `${activeProfile.value.name || activeProfile.value.vendor} / ${activeProfile.value.model}`
            : '',
          balance: balance.value
            ? {
                ok: balance.value.ok,
                vendor: balance.value.vendor,
                total: balance.value.total,
                currency: balance.value.currency,
                message: balance.value.message
              }
            : null
        }
      }
    )
    attachments.value = []
    attachmentError.value = ''
    if (currentDoc) lastDocSignature.value = currentDocHash
  } catch (error) {
    const message = (error as Error).message || '启动失败'
    // 主进程还在收尾上一轮时，不能把用户消息摔成一条报错；撤回气泡并排到队首，
    // 等旧进程真正 exit、运行态解锁后由 drainQueue 自动续发。
    if (message.includes('已有一个任务在运行')) {
      messages.value = messages.value.filter((item) => item.id !== turn.id && item.id !== sentUserTurn.id)
      queuedMessages.value = [
        {
          id: createId(),
          conversationId: activeId || 'default',
          text: input,
          attachments: pendingAttachments
        },
        ...queuedMessages.value
      ]
      draft.value = ''
      attachments.value = []
      attachmentError.value = ''
      scopeNotice.value = '上一轮还在收尾，这条消息已排到下一轮自动发送'
      setActiveTurn('')
      persistNow(activeId || undefined)
      return
    }
    // 启动失败不要立刻把队列里的下一条也送上去，否则会连续弹出同样的错误。
    suppressNextDrain = true
    running.value = false
    turn.status = 'error'
    turn.text = message
    scrollToBottom()
  }
  persistNow(activeId || undefined)
}

function assemblySkillNames(): string[] {
  if (form.enabledSkills.length) return form.enabledSkills.slice(0, 20)
  return skills.value.map((item) => item.name).slice(0, 12)
}

function buildDoc(): string | undefined {
  const tab = activeTab.value
  if (!includeDoc.value || !tab) return undefined
  if (!tab.content.trim() && !tab.filePath) return undefined
  return tab.content
}

/** 只带最近几轮的纯文本，作为“指代与连续性”背景；工具轨迹不重复塞进上下文。 */
function buildConversationContext(): string {
  const history = messages.value
    .filter((turn) => turn.id !== 'ai-intro' && turn.status !== 'running')
    .slice(-8)
  if (!history.length) return ''
  const userIndexes = history.map((turn, index) => (turn.role === 'user' ? index : -1)).filter((index) => index >= 0)
  const splitAt = userIndexes.length >= 2 ? userIndexes[userIndexes.length - 2] : 0
  const format = (list: typeof history, limit: number): string => {
    const lines: string[] = []
    let budget = limit
    for (const turn of list) {
      const text = (turn.text || '').trim()
      if (!text) continue
      const clipped = text.slice(0, Math.min(1600, budget))
      budget -= clipped.length
      lines.push(`${turn.role === 'user' ? '用户' : '助手'}：${clipped}`)
      if (budget <= 0) break
    }
    return lines.join('\n\n')
  }
  return [
    '<conversation_context>',
    '以下内容只用于理解承接关系，权重低于本轮新消息。',
    '<recent_user_intent priority="high">',
    format(history.slice(splitAt), 2600) || '（无）',
    '</recent_user_intent>',
    '<earlier_context priority="low">',
    '仅作背景。这里出现过的文件、项目、路径，不表示本轮要继续处理它们。',
    format(history.slice(0, splitAt), 3200) || '（无）',
    '</earlier_context>',
    '</conversation_context>'
  ].join('\n')
}

const ATTACH_TEXT_EXT = new Set([
  '.md', '.markdown', '.txt', '.log', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini',
  '.csv', '.tsv', '.py', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.html',
  '.css', '.scss', '.less', '.xml', '.sql', '.sh', '.ps1', '.bat', '.java', '.c', '.h',
  '.cpp', '.hpp', '.rs', '.go', '.rb', '.php', '.tex'
])
const ATTACH_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg'])

function pathExt(name: string): string {
  const index = name.lastIndexOf('.')
  return index >= 0 ? name.slice(index).toLowerCase() : ''
}

function attachmentKind(name: string): AgentAttachment['kind'] {
  const ext = pathExt(name)
  if (ATTACH_TEXT_EXT.has(ext)) return 'text'
  if (ATTACH_IMAGE_EXT.has(ext)) return 'image'
  return 'binary'
}

async function openAttachment(file: AgentAttachment): Promise<void> {
  if (!file?.path) return
  if (attachmentPreviewBusy.value) return
  const exists = await window.mdpad.file.exists(file.path).catch(() => true)
  if (!exists) {
    const key = file.path.toLowerCase()
    if (!unavailableAttachments.value.includes(key)) {
      unavailableAttachments.value = [...unavailableAttachments.value, key]
    }
    attachmentError.value = `文件已不存在或已移动，无法打开：${file.path}`
    return
  }
  if (file.kind === 'image') {
    attachmentPreviewBusy.value = file.path
    try {
      const url = await window.mdpad.agent.previewAttachment(file.path)
      if (!url) throw new Error('图片读不出内容（文件可能已移动或超过 20MB）')
      attachmentPreview.value = { name: file.name, url, path: file.path }
    } catch (error) {
      attachmentError.value = `预览附件失败：${(error as Error).message}`
    } finally {
      attachmentPreviewBusy.value = ''
    }
    return
  }
  // Office 文档也走编辑区标签：版式预览在标签内完成，编辑时再交给 WPS/Office
  if (isOfficeFile(file.path)) {
    try {
      const opened = await openFileInTab(file.path)
      if (opened) return
    } catch {
      /* 标签打开失败时退回系统默认程序 */
    }
  }
  if (file.kind === 'text') {
    try {
      const opened = await openFileInTab(file.path)
      if (opened) return
    } catch {
      /* 选项卡打开失败时退回系统默认程序 */
    }
  }
  try {
    await window.mdpad.shell.openPath(file.path)
  } catch (error) {
    attachmentError.value = `打开附件失败：${(error as Error).message}`
  }
}

function closeAttachmentPreview(): void {
  attachmentPreview.value = null
}

function revealAttachment(path: string): void {
  if (path) void window.mdpad.shell.showInFolder(path)
}

function addAttachment(file: AgentAttachment): void {
  if (!file?.path) return
  if (attachments.value.some((item) => item.path === file.path)) return
  if (attachments.value.length >= 12) {
    attachmentError.value = '最多一次带 12 个附件，先删掉一些再加'
    return
  }
  attachmentError.value = ''
  attachments.value.push(file)
}

async function pickAttachments(): Promise<void> {
  if (attachmentBusy.value) return
  attachmentBusy.value = true
  attachmentError.value = ''
  try {
    const picked = await window.mdpad.agent.pickAttachments()
    for (const file of picked) addAttachment(file)
  } catch (error) {
    attachmentError.value = `选择附件失败：${(error as Error).message}`
  } finally {
    attachmentBusy.value = false
  }
}

function removeAttachment(path: string): void {
  attachments.value = attachments.value.filter((item) => item.path !== path)
}

function formatAttachmentSize(size?: number): string {
  if (!size) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

const isAbsolutePathQuery = (q: string): boolean => /^["']?([a-zA-Z]:[\\/]|\\\\|\/)/.test(q.trim())

const historyAttachmentFiles = computed<AgentWorkspaceFile[]>(() => {
  const seen = new Set<string>()
  const unavailable = new Set(unavailableAttachments.value)
  const out: AgentWorkspaceFile[] = []
  for (let i = messages.value.length - 1; i >= 0; i -= 1) {
    const list = messages.value[i]?.attachments
    if (!Array.isArray(list)) continue
    for (const file of list) {
      if (!file?.path) continue
      const key = file.path.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      if (unavailable.has(key)) continue
      const name = file.name || file.path.split(/[\\/]/).pop() || file.path
      out.push({
        path: file.path,
        name,
        relative: name,
        kind: file.kind,
        size: file.size ?? 0,
        source: 'history'
      })
    }
  }
  return out
})

function isAttachmentMissing(file: AgentAttachment): boolean {
  return unavailableAttachments.value.includes(file.path.toLowerCase())
}

/** 历史里可能已经删掉/移走的文件：候选列表剔除，旧消息里的卡片保留并标注。 */
async function checkAttachmentAvailability(): Promise<void> {
  const paths = [
    ...new Set(
      messages.value
        .flatMap((turn) => turn.attachments || [])
        .map((file) => file.path)
        .filter(Boolean)
    )
  ]
  const key = paths.slice().sort().join('|')
  if (key === attachmentCheckKey) return
  attachmentCheckKey = key
  if (!paths.length) {
    unavailableAttachments.value = []
    return
  }
  const results = await Promise.all(
    paths.map((filePath) => window.mdpad.file.exists(filePath).catch(() => true))
  )
  unavailableAttachments.value = paths
    .filter((_filePath, index) => !results[index])
    .map((filePath) => filePath.toLowerCase())
}

const recentHistoryFiles = computed<AgentWorkspaceFile[]>(() => {
  const seen = new Set<string>()
  const out: AgentWorkspaceFile[] = []
  const push = (filePath: string, name: string, size = 0): void => {
    if (!filePath) return
    const key = filePath.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      path: filePath,
      name,
      relative: filePath,
      kind: attachmentKind(name || filePath),
      size,
      source: 'recent'
    })
  }
  for (const tab of tabs.value) {
    if (tab.filePath) push(tab.filePath, tab.fileName, tab.fileSize ?? 0)
  }
  for (const entry of historyList.value) {
    if (entry.exists !== false) push(entry.filePath, entry.fileName, entry.fileSize ?? 0)
  }
  return out
})

function filterAndSortAt(list: AgentWorkspaceFile[], query: string, limit: number): AgentWorkspaceFile[] {
  const matched = list.filter((file) => {
    if (!query) return true
    return (
      file.relative.toLowerCase().includes(query) ||
      file.name.toLowerCase().includes(query) ||
      file.path.toLowerCase().includes(query)
    )
  })
  return matched
    .sort((a, b) => {
      const aPrefix = Number(a.name.toLowerCase().startsWith(query) || a.relative.toLowerCase().startsWith(query))
      const bPrefix = Number(b.name.toLowerCase().startsWith(query) || b.relative.toLowerCase().startsWith(query))
      return bPrefix - aPrefix
    })
    .slice(0, limit)
}

interface AtSection {
  id: string
  label: string
  items: Array<AgentWorkspaceFile & { flatIndex: number }>
}

const atSections = computed<AtSection[]>(() => {
  const rawQuery = atQuery.value.trim()
  const query = rawQuery.toLowerCase()
  const sections: Array<{ id: string; label: string; items: AgentWorkspaceFile[] }> = []

  if (isAbsolutePathQuery(rawQuery)) {
    const cleanPath = rawQuery.replace(/^["']|["']$/g, '').trim()
    const fileName = cleanPath.split(/[\\/]/).pop() || cleanPath
    sections.push({
      id: 'direct',
      label: '直接带入绝对路径（作为附件并授权读取）',
      items: [
        {
          path: cleanPath,
          relative: cleanPath,
          name: fileName,
          kind: attachmentKind(fileName),
          size: 0,
          source: 'direct'
        }
      ]
    })
  }

  const historyMatches = filterAndSortAt(historyAttachmentFiles.value, query, 12)
  if (historyMatches.length) {
    sections.push({ id: 'history', label: '附件历史', items: historyMatches })
  }

  const historyKeys = new Set(historyAttachmentFiles.value.map((f) => f.path.toLowerCase()))
  const recentMatches = filterAndSortAt(
    recentHistoryFiles.value.filter((f) => !historyKeys.has(f.path.toLowerCase())),
    query,
    14
  )
  if (recentMatches.length) {
    sections.push({ id: 'recent', label: '文件历史', items: recentMatches })
  }

  const seenKeys = new Set<string>([...historyKeys, ...recentHistoryFiles.value.map((f) => f.path.toLowerCase())])
  const wsMatches = filterAndSortAt(
    workspaceFiles.value.filter((f) => !seenKeys.has(f.path.toLowerCase())).map((f) => ({ ...f, source: 'workspace' as const })),
    query,
    18
  )
  if (wsMatches.length) {
    sections.push({ id: 'workspace', label: '工作区文件', items: wsMatches })
  }

  let flatIndex = 0
  return sections.map((sec) => ({
    ...sec,
    items: sec.items.map((item) => ({ ...item, flatIndex: flatIndex++ }))
  }))
})

const atItems = computed(() => atSections.value.flatMap((sec) => sec.items))

async function loadWorkspaceFiles(): Promise<void> {
  const request = ++workspaceFilesRequest
  workspaceFilesLoading.value = true
  const projectId = aiActiveProjectId.value
  const conversationId = aiActiveConversationId.value
  try {
    const files = await window.mdpad.agent.listWorkspaceFiles(projectId, conversationId)
    // 切换项目/对话后，上一轮慢请求不能把旧目录的文件写回来。
    if (request !== workspaceFilesRequest) return
    workspaceFiles.value = files
  } catch (error) {
    if (request !== workspaceFilesRequest) return
    attachmentError.value = `读取工作区文件失败：${(error as Error).message}`
    workspaceFiles.value = []
  } finally {
    if (request === workspaceFilesRequest) workspaceFilesLoading.value = false
  }
}

function resetWorkspaceFiles(): void {
  atOpen.value = false
  atIndex.value = -1
  atQuery.value = ''
  workspaceFiles.value = []
  attachments.value = []
  attachmentError.value = ''
  void loadWorkspaceFiles()
}

function syncAtMenu(): void {
  const el = composerEl.value
  if (!el) {
    atOpen.value = false
    return
  }
  const position = el.selectionStart ?? draft.value.length
  const before = draft.value.slice(0, position)
  // 支持 @+绝对路径（含引号或空格，如 @C:\Users\...\MDPAD 文档\草稿.md）以及普通 @文件名
  const absMatch = before.match(/(^|[\s\n])@(["'](?:[a-zA-Z]:[\\/]|\\\\|\/)[^@"\r\n]*["']?|(?:[a-zA-Z]:[\\/]|\\\\|\/)[^@\r\n]*)$/)
  const match = absMatch || before.match(/(^|[\s\n])@([^\s@]*)$/)
  if (!match) {
    atOpen.value = false
    atIndex.value = -1
    return
  }
  atIndex.value = before.length - match[2].length - 1
  atQuery.value = match[2]
  atOpen.value = true
  atPicked.value = 0
  if (!workspaceFiles.value.length) void loadWorkspaceFiles()
}

async function chooseWorkspaceFile(file: AgentWorkspaceFile): Promise<void> {
  const el = composerEl.value
  const position = el?.selectionStart ?? draft.value.length
  const start = atIndex.value >= 0 ? atIndex.value : position - atQuery.value.length - 1
  const caret = Math.max(0, start)
  const head = draft.value.slice(0, caret)
  const tail = draft.value.slice(position)

  let attached: AgentAttachment
  if (file.source === 'direct') {
    try {
      attached = await window.mdpad.agent.inspectAttachment(file.path)
    } catch (error) {
      attachmentError.value = `无法带入路径：${(error as Error).message}`
      return
    }
  } else {
    attached = {
      path: file.path,
      name: file.name,
      kind: file.kind,
      size: file.size
    }
  }

  // @ 只是选择入口，不是正文：选中后只留附件 chip，输入框里不再保留 @文件名。
  draft.value = head && tail && !/\s$/.test(head) && !/^\s/.test(tail) ? `${head} ${tail}` : `${head}${tail}`
  atOpen.value = false
  atIndex.value = -1
  atQuery.value = ''
  addAttachment(attached)
  void nextTick(() => {
    const next = Math.min(draft.value.length, caret)
    el?.focus()
    el?.setSelectionRange(next, next)
    syncComposerHeight()
  })
}

function chooseAt(index = atPicked.value): void {
  const file = atItems.value[index]
  if (file) void chooseWorkspaceFile(file)
}

function onComposerInput(): void {
  syncComposerHeight()
  syncAtMenu()
}

async function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error || new Error('读取粘贴文件失败'))
    reader.onload = () => {
      const result = String(reader.result || '')
      resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result)
    }
    reader.readAsDataURL(file)
  })
}

async function onComposerPaste(event: ClipboardEvent): Promise<void> {
  const data = event.clipboardData
  if (!data) return
  const files = [...data.items]
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file))
  if (!files.length) return
  event.preventDefault()
  attachmentBusy.value = true
  attachmentError.value = ''
  try {
    for (const file of files) {
      const path = window.mdpad.app.getPathForFile(file)
      if (path) {
        addAttachment({ path, name: file.name || path.split(/[\\/]/).pop() || 'file', kind: attachmentKind(file.name || path), size: file.size })
        continue
      }
      // 剪贴板里的截图没有真实路径，先落盘再走同一条附件链路。
      const ext = file.type.startsWith('image/') ? file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png' : ''
      const name = file.name || `pasted-${Date.now()}${ext ? `.${ext}` : ''}`
      const base64 = await readFileAsBase64(file)
      const saved = await window.mdpad.agent.saveAttachment(name, base64)
      addAttachment(saved)
    }
  } catch (error) {
    attachmentError.value = `添加附件失败：${(error as Error).message}`
  } finally {
    attachmentBusy.value = false
  }
}

async function stop(): Promise<void> {
  const convId = aiActiveConversationId.value
  const sent = await window.mdpad.agent.cancel(convId).catch(() => false)
  const turn = activeTurn(convId || undefined)
  if (turn && turn.status === 'running') {
    turn.status = sent ? 'stopped' : 'error'
    turn.meta = sent ? '已请求停止' : '内核没有在运行'
  }
  suppressNextDrain = true
  running.value = false
  persistNow(convId || undefined)
  scrollToBottom()
}

function clearChat(): void {
  if (running.value) {
    scopeNotice.value = '运行中不能清空会话，先停止本轮'
    return
  }
  resetSession()
  void nextTick(() => composerEl.value?.focus())
}

const approvalBusy = ref(false)
const approvalError = ref('')
watch(() => approval.value?.id, () => {
  approvalError.value = ''
  approvalBusy.value = false
})

const questionBusy = ref(false)
const questionError = ref('')
const questionDraft = ref('')
const currentChecklist = computed(() => activeTurn(aiActiveConversationId.value || undefined)?.checklist ?? null)
function checklistLabel(status: string): string {
  return (
    {
      pending: '待办',
      active: '进行中',
      done: '完成',
      blocked: '卡住',
      failed: '失败',
      skipped: '跳过'
    }[status] || status
  )
}
watch(() => question.value?.id, () => {
  questionError.value = ''
  questionBusy.value = false
  questionDraft.value = ''
})

async function answerQuestion(answer: string, selected: string[] = []): Promise<void> {
  const card = question.value
  if (!card || questionBusy.value) return
  const text = answer.trim()
  if (!text && !selected.length) {
    questionError.value = '写一句回答，或选一个选项'
    return
  }
  const convId = aiActiveConversationId.value
  questionBusy.value = true
  questionError.value = ''
  const ok = await window.mdpad.agent
    .answerQuestion(card.id, text, convId, selected)
    .catch((error: Error) => {
      questionError.value = `回答回传失败：${error.message}`
      return false
    })
  questionBusy.value = false
  if (!ok) {
    if (!questionError.value) questionError.value = '回答没有送达内核，先别重复点；可以停止本轮后重发'
    return
  }
  if (question.value?.id === card.id) question.value = null
  void nextTick(() => composerEl.value?.focus())
}

function chooseQuestionOption(option: { label: string }): void {
  void answerQuestion(option.label, [option.label])
}

function submitQuestionDraft(): void {
  void answerQuestion(questionDraft.value)
}

async function answerApproval(allow: boolean): Promise<void> {
  const card = approval.value
  if (!card || approvalBusy.value) return
  const convId = aiActiveConversationId.value
  approvalBusy.value = true
  approvalError.value = ''
  const ok = await window.mdpad.agent.approve(card.id, allow, convId).catch((error: Error) => {
    approvalError.value = `审批回传失败：${error.message}`
    return false
  })
  approvalBusy.value = false
  if (!ok) {
    if (!approvalError.value) approvalError.value = '审批没有送达内核，先别重复点；可以停止本轮后重发'
    return
  }
  if (approval.value?.id === card.id) approval.value = null
  void nextTick(() => composerEl.value?.focus())
}

function scrollToBottom(force = false): void {
  if (force) stickToBottom.value = true
  if (scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    if (!stickToBottom.value) return
    stickLogToBottom()
  })
}

function jumpToBottom(): void {
  pinConversationBottom()
  window.setTimeout(updateOutlineActive, 260)
}

function onComposerKeydown(event: KeyboardEvent): void {
  if (atOpen.value) {
    if (event.key === 'ArrowDown' && atItems.value.length) {
      event.preventDefault()
      atPicked.value = (atPicked.value + 1) % atItems.value.length
      return
    }
    if (event.key === 'ArrowUp' && atItems.value.length) {
      event.preventDefault()
      atPicked.value = (atPicked.value - 1 + atItems.value.length) % atItems.value.length
      return
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && atItems.value.length) {
      event.preventDefault()
      chooseAt()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      atOpen.value = false
      return
    }
  }
  if (slashOpen.value) {
    if (event.key === 'ArrowDown' && slashItems.value.length) {
      event.preventDefault()
      slashIndex.value = (slashIndex.value + 1) % slashItems.value.length
      return
    }
    if (event.key === 'ArrowUp' && slashItems.value.length) {
      event.preventDefault()
      slashIndex.value = (slashIndex.value - 1 + slashItems.value.length) % slashItems.value.length
      return
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && slashItems.value.length) {
      event.preventDefault()
      executeSlash(slashItems.value[slashIndex.value] || slashItems.value[0])
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      draft.value = ''
      return
    }
  }
  if (approval.value && event.key === 'Enter' && !event.shiftKey) {
    if (event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    answerApproval(true)
    return
  }
  if (approval.value && event.key === 'Escape') {
    event.preventDefault()
    answerApproval(false)
    return
  }
  if (event.key === 'Escape' && running.value) {
    event.preventDefault()
    void stop()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') {
    event.preventDefault()
    void copyLastAnswer()
    return
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    if (event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    void send()
  }
}

function syncComposerHeight(): void {
  const el = composerEl.value
  if (!el) return
  // 空输入固定单行：启动时正文和 9 个标签已经挂满，读 scrollHeight 会为一行空文本
  // 强制整页布局，代价可达 90ms。只有真正有内容时才量高度。
  if (!el.value) {
    el.style.height = ''
    return
  }
  el.style.height = 'auto'
  el.style.height = `${Math.min(160, el.scrollHeight)}px`
}

async function writeClipboard(text: string): Promise<void> {
  // 优先走主进程：Electron 的 clipboard.writeText 不受 renderer 安全上下文限制。
  if (window.mdpad.clipboard?.writeText) {
    try {
      await window.mdpad.clipboard.writeText(text)
      return
    } catch {
      /* 老版本主进程没有这个通道时，继续走浏览器剪贴板 */
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    /* 最后用隐藏 textarea + execCommand 兜底 */
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.left = '-9999px'
  area.style.top = '0'
  document.body.appendChild(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  } finally {
    area.remove()
  }
  if (!ok) throw new Error('剪贴板不可用')
}

function markCopied(key: string): void {
  if (!key) return
  copiedKey.value = key
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    if (copiedKey.value === key) copiedKey.value = ''
  }, 1800)
}

function isCopied(key: string): boolean {
  return copiedKey.value === key
}

async function copyText(text: string, label = '已复制', key = ''): Promise<void> {
  if (!text) return
  try {
    await writeClipboard(text)
    markCopied(key)
    scopeNotice.value = `${label} · ${countChars(text)} 字符`
  } catch {
    scopeNotice.value = '复制失败：剪贴板不可用'
  }
}

function copyTurn(turn: ChatTurn): void {
  const text = turn.text.trim()
  if (!text) return
  void copyText(text, turn.role === 'user' ? '已复制你的消息' : '已复制回答', `turn:${turn.id}`)
}

function turnPairTranscript(assistant: ChatTurn): string {
  const index = messages.value.findIndex((turn) => turn.id === assistant.id)
  const user = index >= 0
    ? messages.value.slice(0, index).reverse().find((turn) => turn.role === 'user' && turn.text.trim())
    : undefined
  const parts: string[] = []
  if (user?.text.trim()) parts.push(`我：\n${user.text.trim()}`)
  if (assistant.text.trim()) parts.push(`${turnAuthor(assistant)}：\n${assistant.text.trim()}`)
  return parts.join('\n\n---\n\n')
}

function copyTurnPair(turn: ChatTurn): void {
  const text = turnPairTranscript(turn)
  if (!text) return
  void copyText(text, '已复制本轮问答', `turn-pair:${turn.id}`)
}

function copyLastAnswer(): void {
  void copyText(lastAssistant.value?.text || lastAnswerFallback(), '已复制回答', 'last-answer')
}

function lastAnswerFallback(): string {
  for (let index = messages.value.length - 1; index >= 0; index -= 1) {
    const turn = messages.value[index]
    if (turn.role === 'assistant' && turn.text) return turn.text
  }
  return ''
}

function conversationTranscript(): string {
  return messages.value
    .filter((turn) => turn.id !== 'ai-intro' && turn.text.trim())
    .map((turn) => `${turn.role === 'user' ? '我' : turnAuthor(turn)}：\n${turn.text.trim()}`)
    .join('\n\n---\n\n')
}

function copyConversation(): void {
  void copyText(conversationTranscript(), '已复制整段对话', 'conversation')
}

async function exportLog(): Promise<void> {
  const lines = ['# MdPad AI 会话与运行轨迹', '']
  for (const turn of messages.value) {
    lines.push(`## ${turn.role === 'user' ? '用户' : '智能体'} · ${turn.time}`, '', turn.text, '')
    for (const item of turn.activity) {
      if (item.kind === 'tool') {
        const duration = formatDuration(item.durationMs)
        lines.push(
          `### 工具 · ${item.toolName || item.text} · ${toolStateLabel(item)}${duration ? ` · ${duration}` : ''}`,
          ''
        )
        if (item.args) lines.push('参数：', '', '```json', item.args, '```', '')
        if (item.output) lines.push('输出：', '', '```text', item.output, '```', '')
        continue
      }
      lines.push(`### ${item.kind} · ${item.text}`, '', item.detail || '', '')
    }
    if (turn.meta) lines.push(`> ${turn.meta}`, '')
  }
  await window.mdpad.file.saveAs(lines.join('\n'), 'mdpad-ai-trace.md', 'utf-8', 'LF')
}

const SLASH_HELP =
  '/mode 权限模式（只读 / 每次确认 / 工作区可写 / 项目内可写 / 跨项目授权 / 完全访问） · /ui 界面操控开关 · /skill 技能面板 · /tool 工具面板 · /agent 指定团队成员 · /model 切换模型 · /clear 清空会话 · /settings 扩展与设置'

function openModelMenu(): void {
  if (modelMenuOpen.value) return
  toggleModelMenu()
}

function openPermissionMenu(): void {
  if (running.value) {
    scopeNotice.value = '运行中权限档已锁定；本轮按开工快照执行，结束后可切换'
    return
  }
  if (!permissionMenu.value) return
  closePermissionMenu()
  void nextTick(() => {
    if (permissionMenu.value) permissionMenu.value.open = true
  })
}

async function runSlashCommand(raw: string): Promise<void> {
  const tokens = raw.slice(1).trim().split(/\s+/)
  const command = (tokens[0] || '').toLowerCase()
  const arg = tokens.slice(1).join(' ').trim()
  switch (command) {
    case 'mode':
    case 'permissions': {
      const aliases: Record<string, 'read' | 'ask' | 'write' | 'full' | 'expert' | 'full-access'> = {
        read: 'read',
        只读: 'read',
        ask: 'ask',
        每次确认: 'ask',
        write: 'write',
        可写: 'write',
        工作区可写: 'write',
        full: 'full',
        项目内可写: 'full',
        expert: 'expert',
        跨项目授权: 'expert',
        'full-access': 'full-access',
        完全访问: 'full-access'
      }
      const next = aliases[arg.toLowerCase()] ?? aliases[arg]
      if (next) void setPermission(next)
      else openPermissionMenu()
      break
    }
    case 'ui':
      void toggleUiPermission(form.allowUi === false)
      break
    case 'skill':
    case 'skills': {
      // 用卡片面板选，而不是把几十个技能名塞进提示条
      if (!skills.value.length) await refreshSkills()
      openCapPanel('skills')
      if (arg) {
        const hit = skills.value.find((item) => item.name === arg || (item.zhTitle || '').includes(arg))
        if (hit) capDraft.value = [...new Set([...capDraft.value, hit.name])]
      }
      break
    }
    case 'tool':
    case 'tools': {
      if (!toolCatalog.value.length) await loadToolCatalog()
      openCapPanel('tools')
      if (arg) {
        const hit = toolCatalog.value.find((item) => item.name === arg || (item.title || '').includes(arg))
        if (hit) capDraft.value = [...new Set([...capDraft.value, hit.name])]
      }
      break
    }
    case 'agent': {
      // 用户只选「谁来当主代理」，子代理由主代理自己决定派给谁
      openCapPanel('experts')
      scopeNotice.value = '选谁当本轮主代理；子代理由它自己决定派给谁'
      break
    }
    case 'clear':
      if (running.value) {
        scopeNotice.value = '运行中不能清空会话，先停止本轮'
        break
      }
      clearChat()
      break
    case 'model':
      openModelMenu()
      break
    case 'settings':
      void openAiSettings()
      break
    case 'help':
    case '':
      scopeNotice.value = SLASH_HELP
      break
    default:
      scopeNotice.value = `未知命令 /${command} · ${SLASH_HELP}`
      break
  }
}

interface SlashCommand {
  name: string
  label: string
  description: string
  icon: 'list' | 'layers' | 'shield' | 'zap' | 'trash' | 'copy' | 'help' | 'settings'
}

/** 面板里只留三个常用入口；权限模式、模型、清空这类改到窗口里操作，不再挤快捷指令 */
const slashCommands: SlashCommand[] = [
  { name: 'skill', label: '技能面板', description: '用卡片勾选这个对话要用的技能（可多选）', icon: 'zap' },
  { name: 'tool', label: '工具面板', description: '用卡片勾选这个对话优先使用的工具', icon: 'list' },
  { name: 'agent', label: '指定专家', description: '选一个团队成员当本轮主代理，子代理由它自己派', icon: 'layers' }
]

const slashOpen = computed(() => {
  const value = draft.value
  return value.startsWith('/') && !/\s/.test(value)
})

const slashItems = computed(() => {
  const query = draft.value.slice(1).toLowerCase()
  if (!query) return slashCommands
  return slashCommands.filter(
    (item) =>
      item.name.includes(query) ||
      item.label.includes(query) ||
      item.description.includes(query)
  )
})

const slashIndex = ref(0)

watch([slashOpen, () => slashItems.value.length], () => {
  slashIndex.value = 0
})

watch(slashIndex, () => {
  void nextTick(() => {
    document.querySelector('.ai-slash-item[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  })
})

function executeSlash(item: SlashCommand): void {
  draft.value = ''
  void runSlashCommand(`/${item.name}`)
  void nextTick(() => {
    syncComposerHeight()
    composerEl.value?.focus()
  })
}

function openSlashMenu(): void {
  draft.value = '/'
  void nextTick(() => {
    syncComposerHeight()
    composerEl.value?.focus()
  })
}

async function loadConfig(): Promise<void> {
  try {
    config.value = await window.mdpad.agent.getConfig()
    Object.assign(form, config.value)
  } catch {
    config.value = null
  }
  if (canQueryBalance.value) void refreshBalance()
  await refreshSkills()
}

async function openAiSettings(tab: 'model' | 'behavior' | 'runtime' | 'tools' | 'exts' = 'model'): Promise<void> {
  scopeNotice.value = ''
  await loadConfig()
  openAiWorkbench(tab)
}

async function refreshSkills(): Promise<void> {
  try {
    skills.value = await window.mdpad.agent.listSkills()
  } catch {
    skills.value = []
  }
}

/* ---- 本对话的能力范围：技能锁定 + 工具白名单，用卡片面板多选 ---- */
const toolCatalog = ref<AgentToolInfo[]>([])
const toolCatalogLoading = ref(false)
const toolCatalogError = ref('')
const convSkills = ref<string[]>([])
const convTools = ref<string[]>([])
/** 本对话级的外部可写目录（提示条授权的结果，不动全局配置） */
const convWriteGrants = ref<string[]>([])
/** 本对话级的命令白名单（提示条「本对话允许」的结果，不动全局配置） */
const convCommandGrants = ref<string[]>([])
/** 已经在全局白名单里的命令不再重复列出，避免菜单里出现两个同名 chip */
const convOnlyCommands = computed(() => {
  const global = new Set((form.shellAllowlist ?? []).map((item) => item.toLowerCase()))
  return convCommandGrants.value.filter((item) => !global.has(item.toLowerCase()))
})
/** 尚未处理的权限拒绝：从对话文件读回，跨轮次留存 */
const pendingDenials = ref<AgentDenialRecord[]>([])
/** 本对话指定的专家（团队成员 id）；空表示默认 MdPad AI 当主代理 */
const convExpert = ref('')
/** 当前选中的专家是否是外部 CLI：决定状态、模型条与开工资讯的真实口径。 */
const selectedExpertMember = computed<AgentTeamMember | null>(() => {
  if (!convExpert.value) return null
  return (form.teamMembers ?? []).find((member) => member.id === convExpert.value) || null
})
const mainAgentIsCli = computed(() => selectedExpertMember.value?.runner === 'cli')
const capOpen = ref(false)
const capKind = ref<'skills' | 'tools' | 'experts'>('skills')
const capDraft = ref<string[]>([])
const capQuery = ref('')
const capGroup = ref('all')
/** 面板形态由设置里的「组件」页决定：整页 / 右侧抽屉 / 居中浮层 */
const capMode = ref<AiCapPanelMode>('drawer')
/** 窗口级形态要脱离对话区，挂到 body 上铺满整个应用窗口 */
const capAppLevel = computed(() => capMode.value === 'app-full' || capMode.value === 'app-drawer')

async function loadCapPanelMode(): Promise<void> {
  try {
    const current = await window.mdpad.settings.get()
    if (current.aiCapPanelMode) capMode.value = current.aiCapPanelMode
  } catch {
    /* 设置读不到就沿用默认抽屉形态 */
  }
}

const TOOL_DOMAIN_TEXT: Record<string, string> = {
  fs: '文件',
  shell: '命令',
  net: '网络',
  ui: '界面',
  memory: '记忆',
  plan: '计划',
  agent: '智能体',
  mcp: '外部服务',
  other: '其他'
}

interface CapItem {
  id: string
  title: string
  summary: string
  tags: string[]
  group: string
  kind: 'skill' | 'tool'
  /** 详情页用的完整说明，卡片上只显示两行截断 */
  desc: string
  /** 详情页的键值信息（来源、类型、路径、权限…） */
  rows: Array<{ k: string; v: string }>
  /** 技能取 SKILL.md 需要的绝对路径 */
  path?: string
  /** 工具参数 schema 的格式化文本 */
  paramsText?: string
}

async function loadToolCatalog(): Promise<void> {
  if (toolCatalogLoading.value) return
  toolCatalogLoading.value = true
  toolCatalogError.value = ''
  try {
    // 内核刚起来时第一次读可能拿到空清单，重试两次再判失败
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const list = await window.mdpad.agent.listTools()
        if (list.length) {
          toolCatalog.value = list
          return
        }
      } catch (error) {
        toolCatalogError.value = (error as Error).message
      }
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 350))
    }
    toolCatalog.value = []
    if (!toolCatalogError.value) toolCatalogError.value = '没读到任何工具'
  } finally {
    toolCatalogLoading.value = false
  }
}

const capItems = computed<CapItem[]>(() => {
  if (capKind.value === 'skills') {
    return skills.value.map((skill) => {
      const origin = (skill.originLabel || '本地创建').replace(/\s*导入$/, '')
      const rows: Array<{ k: string; v: string }> = [
        { k: '来源', v: origin },
        { k: '类型', v: skill.kind === 'package' ? `技能包${skill.scripts?.length ? ` · ${skill.scripts.length} 个脚本` : ''}` : '纯提示' },
        { k: '体积', v: `${Math.max(1, Math.round(skill.bytes / 1024))} KB` },
        { k: '目录', v: skill.path }
      ]
      if (skill.scripts?.length) rows.splice(3, 0, { k: '脚本', v: skill.scripts.join('、') })
      return {
        id: skill.name,
        title: skill.zhTitle || skill.title || skill.name,
        summary: skill.zhSummary || skill.description || skill.name,
        tags: [origin, skill.kind === 'package' ? '技能包' : '纯提示', ...(skill.scripts?.length ? [`${skill.scripts.length} 个脚本`] : [])],
        group: skill.origin || 'local',
        kind: 'skill' as const,
        desc: skill.description || skill.zhSummary || '这个技能没有写说明，打开正文看它要求做什么。',
        rows,
        path: skill.path
      }
    })
  }
  return toolCatalog.value.map((tool) => {
    const domain = tool.domain || (tool.source === 'mcp' ? 'mcp' : 'other')
    const rows: Array<{ k: string; v: string }> = [
      { k: '能力域', v: TOOL_DOMAIN_TEXT[domain] || domain },
      { k: '权限', v: tool.permission || '未标注' },
      { k: '来源', v: tool.source === 'mcp' ? 'MCP 服务器' : '内核内置' },
      { k: '名称', v: tool.name }
    ]
    if (tool.boundaries) rows.splice(2, 0, { k: '边界', v: tool.boundaries })
    return {
      id: tool.name,
      title: tool.title || tool.name,
      summary: tool.summary || tool.description || tool.name,
      tags: [TOOL_DOMAIN_TEXT[domain] || domain, tool.source === 'mcp' ? 'MCP' : '内置'],
      group: domain,
      kind: 'tool' as const,
      desc: tool.description || tool.summary || '这个工具没有写说明。',
      rows,
      paramsText: JSON.stringify(tool.parameters ?? {}, null, 2)
    }
  })
})

const capGroups = computed(() => {
  const counts = new Map<string, number>()
  for (const item of capItems.value) counts.set(item.group, (counts.get(item.group) || 0) + 1)
  return [...counts.entries()]
    .map(([key, count]) => ({
      key,
      count,
      label:
        capKind.value === 'skills'
          ? (skills.value.find((s) => (s.origin || 'local') === key)?.originLabel || '本地创建').replace(/\s*导入$/, '')
          : TOOL_DOMAIN_TEXT[key] || key
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'))
})

const capList = computed(() => {
  const tokens = capQuery.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return capItems.value.filter((item) => {
    if (capGroup.value !== 'all' && item.group !== capGroup.value) return false
    if (!tokens.length) return true
    const hay = [item.title, item.summary, item.id, ...item.tags].join(' ').toLowerCase()
    return tokens.every((token) => hay.includes(token))
  })
})

/** 专家清单：用户只选「谁来当主代理」，子代理由主代理自己派发 */
interface ExpertOption {
  id: string
  name: string
  role: string
  summary: string
  tags: string[]
}

const expertOptions = computed<ExpertOption[]>(() => {
  const list: ExpertOption[] = [
    {
      id: '',
      name: 'MdPad AI',
      role: '默认主代理',
      summary: '不套专家人设，按全局的技能与权限执行；需要并行时自己派子代理。',
      tags: ['默认', '全部工具']
    }
  ]
  for (const member of form.teamMembers ?? []) {
    if (!member.enabled) continue
    // CLI 专家与内置专家都走 mainAgentEligible；CLI 由宿主 cli-main 真正启动，不再套内核人设。
    if (member.mainAgentEligible === false) continue
    list.push({
      id: member.id,
      name: member.name || member.id,
      role: member.role || '自定义专家',
      summary: member.role || member.handoff || '没有填写职责说明',
      tags: [
        member.tools?.length ? `${member.tools.length} 个特殊工具` : '基础工具全开',
        member.skills?.length ? `${member.skills.length} 个技能` : '全部技能'
      ]
    })
  }
  return list
})

const expertName = computed(() => {
  if (!convExpert.value) return 'MdPad AI'
  return expertOptions.value.find((item) => item.id === convExpert.value)?.name || convExpert.value
})

/** 历史气泡按当轮记录的主代理显示，切专家后不把旧回答误标成新专家。 */
function turnAuthor(turn: ChatTurn): string {
  if (!turn.expert) return 'MdPad AI'
  return expertOptions.value.find((item) => item.id === turn.expert)?.name || turn.expert
}

/** 历史对话选了已停用/已取消主代理资格的专家：读回时清掉，避免名实不符。 */
function dropIneligibleExpert(): void {
  if (!convExpert.value) return
  if (expertOptions.value.some((item) => item.id === convExpert.value)) return
  convExpert.value = ''
  const convId = aiActiveConversationId.value
  if (convId) {
    void window.mdpad.agent.saveConversation(convId, { expert: '' }).catch(() => undefined)
  }
  scopeNotice.value = '原对话指定的专家已停用或不再允许当主代理，已恢复默认 MdPad AI 主代理'
}

/** 底栏只留一个「组件」入口：数字是本对话已选的技能 + 工具 + 专家合计 */
const scopePickedTotal = computed(
  () => convSkills.value.length + convTools.value.length + (convExpert.value ? 1 : 0)
)
const scopeSummary = computed(() => {
  const parts = [
    `技能 ${convSkills.value.length ? `${convSkills.value.length} 个（本对话锁定）` : `${skills.value.length} 个（跟随全局）`}`,
    `工具 ${convTools.value.length ? `${convTools.value.length} 个（优先使用）` : '按权限模式放行'}`,
    `专家 ${expertName.value}`
  ]
  return `点开用卡片选择 · ${parts.join(' · ')}`
})

/** 已选技能 / 工具 / 专家在输入框里显示成可移除的组件，和附件卡片区分开 */
interface ScopeChip {
  key: string
  kind: 'skill' | 'tool' | 'expert'
  label: string
  title: string
  /** null 表示这是「还有 N 个」的汇总项，点了打开面板 */
  name: string | null
}

const SCOPE_CHIP_LIMIT = 3

const scopeChips = computed<ScopeChip[]>(() => {
  const out: ScopeChip[] = []
  const push = (kind: ScopeChip['kind'], ids: string[], labelOf: (id: string) => string): void => {
    for (const id of ids.slice(0, SCOPE_CHIP_LIMIT)) {
      out.push({ key: `${kind}:${id}`, kind, label: labelOf(id), title: `${kind === 'skill' ? '技能' : '工具'}：${id}（点击 × 移除）`, name: id })
    }
    if (ids.length > SCOPE_CHIP_LIMIT) {
      out.push({
        key: `${kind}:more`,
        kind,
        label: `+${ids.length - SCOPE_CHIP_LIMIT}`,
        title: `还有 ${ids.length - SCOPE_CHIP_LIMIT} 个，点开面板查看`,
        name: null
      })
    }
  }
  push('skill', convSkills.value, (id) => {
    const hit = skills.value.find((item) => item.name === id)
    return hit?.zhTitle || hit?.title || id
  })
  push('tool', convTools.value, (id) => {
    const hit = toolCatalog.value.find((item) => item.name === id)
    return hit?.title || id
  })
  if (convExpert.value) {
    out.push({ key: `expert:${convExpert.value}`, kind: 'expert', label: expertName.value, title: '本轮主代理（点击 × 恢复默认）', name: convExpert.value })
  }
  return out
})

async function removeScopeChip(chip: ScopeChip): Promise<void> {
  if (chip.name === null) return
  if (chip.kind === 'skill') convSkills.value = convSkills.value.filter((id) => id !== chip.name)
  else if (chip.kind === 'tool') convTools.value = convTools.value.filter((id) => id !== chip.name)
  else convExpert.value = ''
  const convId = aiActiveConversationId.value
  if (!convId) {
    scopeNotice.value = `移除只在本次会话内生效（没有对话 id）`
    return
  }
  try {
    // 必须传纯数组：Vue 的响应式代理过不了 IPC 的结构化克隆
    await window.mdpad.agent.saveConversation(
      convId,
      chip.kind === 'skill'
        ? { skills: [...convSkills.value] }
        : chip.kind === 'tool'
          ? { tools: [...convTools.value] }
          : { expert: '' }
    )
  } catch (error) {
    scopeNotice.value = `移除没写进磁盘：${(error as Error).message}`
  }
}

/** 详情子视图：点卡片右下角「详情」进来，看完整说明 / SKILL.md 正文 / 工具参数 */
const capDetail = ref<CapItem | null>(null)
const capDetailBody = ref('')
const capDetailLoading = ref(false)
let capDetailSeq = 0

async function openCapDetail(item: CapItem): Promise<void> {
  capDetail.value = item
  capDetailBody.value = ''
  if (item.kind !== 'skill' || !item.path) return
  const seq = ++capDetailSeq
  capDetailLoading.value = true
  try {
    const text = await window.mdpad.agent.readSkill(item.path)
    // 正文顶部的 YAML frontmatter 只是给内核看的元数据，详情里去掉，直接从标题读起
    const body = typeof text === 'string' ? text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '') : ''
    if (seq === capDetailSeq && capDetail.value?.id === item.id) capDetailBody.value = body
  } catch {
    if (seq === capDetailSeq) capDetailBody.value = ''
  } finally {
    if (seq === capDetailSeq) capDetailLoading.value = false
  }
}

function closeCapDetail(): void {
  capDetailSeq += 1
  capDetail.value = null
  capDetailBody.value = ''
  capDetailLoading.value = false
}

function openCapPanel(kind: 'skills' | 'tools' | 'experts'): void {
  capKind.value = kind
  capOpen.value = true
  capQuery.value = ''
  capGroup.value = 'all'
  closeCapDetail()
  capDraft.value = kind === 'experts' ? (convExpert.value ? [convExpert.value] : []) : [...(kind === 'skills' ? convSkills.value : convTools.value)]
  void loadCapPanelMode()
  if (kind === 'skills' && !skills.value.length) void refreshSkills()
  if (kind === 'tools' && !toolCatalog.value.length) void loadToolCatalog()
}

function closeCapPanel(): void {
  capOpen.value = false
  capDraft.value = []
  closeCapDetail()
}

/** 面板里切换技能/工具时，草稿必须换成对应类别的已选，否则会把两类混在一起提交。 */
function switchCapKind(kind: 'skills' | 'tools' | 'experts'): void {
  if (capKind.value === kind) return
  capKind.value = kind
  capQuery.value = ''
  capGroup.value = 'all'
  capDraft.value = kind === 'experts' ? (convExpert.value ? [convExpert.value] : []) : [...(kind === 'skills' ? convSkills.value : convTools.value)]
  if (kind === 'skills' && !skills.value.length) void refreshSkills()
  if (kind === 'tools' && !toolCatalog.value.length) void loadToolCatalog()
}

function pickExpert(id: string): void {
  capDraft.value = id ? [id] : []
}

function toggleCapItem(id: string): void {
  const index = capDraft.value.indexOf(id)
  if (index >= 0) capDraft.value.splice(index, 1)
  else capDraft.value.push(id)
}

function capSelectAll(): void {
  capDraft.value = capList.value.map((item) => item.id)
}

function capClearAll(): void {
  capDraft.value = []
}

async function commitCapPanel(): Promise<void> {
  const picked = [...new Set(capDraft.value)]
  const kind = capKind.value
  if (kind === 'skills') convSkills.value = picked
  else if (kind === 'tools') convTools.value = picked
  else convExpert.value = picked[0] || ''
  closeCapPanel()
  const convId = aiActiveConversationId.value
  if (convId) {
    try {
      const meta = await window.mdpad.agent.saveConversation(
        convId,
        kind === 'skills' ? { skills: picked } : kind === 'tools' ? { tools: picked } : { expert: picked[0] || '' }
      )
      const item = aiConversations.value.find((entry) => entry.id === convId)
      if (item) Object.assign(item, meta)
    } catch {
      scopeNotice.value = '保存失败：这条对话的范围没有写进磁盘，只在本次会话内生效'
      return
    }
  }
  scopeNotice.value =
    kind === 'skills'
      ? picked.length
        ? `本轮只用选中的 ${picked.length} 个技能，其余技能不会交给模型`
        : '技能已恢复为跟随全局「技能包」开关'
      : kind === 'tools'
        ? picked.length
          ? `本轮优先使用这 ${picked.length} 个工具，其余工具照旧可用`
          : '已取消工具偏好，按普通轮次执行'
        : convExpert.value
          ? `本轮由「${expertName.value}」当主代理，子代理由它自己派`
          : '已恢复默认 MdPad AI 主代理'
}

/** 打开/切换对话时把该对话已保存的能力范围读回来。 */
async function syncConversationScope(): Promise<void> {
  const convId = aiActiveConversationId.value
  capOpen.value = false
  if (!convId) {
    convSkills.value = []
    convTools.value = []
    convExpert.value = ''
    convWriteGrants.value = []
    convCommandGrants.value = []
    pendingDenials.value = []
    ignoredDenialKeys.value = []
    return
  }
  // 侧栏元数据已经带着这些字段；切换对话时不再把 1MB 级正文整份读出来只为取权限。
  const meta = aiConversations.value.find((item) => item.id === convId)
  if (meta) {
    convSkills.value = Array.isArray(meta.skills) ? meta.skills : []
    convTools.value = Array.isArray(meta.tools) ? meta.tools : []
    convExpert.value = typeof meta.expert === 'string' ? meta.expert : ''
    dropIneligibleExpert()
    convWriteGrants.value = Array.isArray(meta.writeGrants) ? meta.writeGrants : []
    convCommandGrants.value = Array.isArray(meta.commandGrants) ? meta.commandGrants : []
    pendingDenials.value = Array.isArray(meta.pendingDenials) ? meta.pendingDenials : []
    ignoredDenialKeys.value = []
    return
  }
  try {
    const data = await window.mdpad.agent.readConversation(convId)
    if (aiActiveConversationId.value !== convId) return
    convSkills.value = Array.isArray(data.skills) ? data.skills : []
    convTools.value = Array.isArray(data.tools) ? data.tools : []
    convExpert.value = typeof data.expert === 'string' ? data.expert : ''
    dropIneligibleExpert()
    convWriteGrants.value = Array.isArray(data.writeGrants) ? data.writeGrants : []
    convCommandGrants.value = Array.isArray(data.commandGrants) ? data.commandGrants : []
    pendingDenials.value = Array.isArray(data.pendingDenials) ? data.pendingDenials : []
    ignoredDenialKeys.value = []
  } catch {
    convSkills.value = []
    convTools.value = []
    convExpert.value = ''
    convWriteGrants.value = []
    convCommandGrants.value = []
    pendingDenials.value = []
    ignoredDenialKeys.value = []
  }
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (attachmentPreview.value) {
      event.preventDefault()
      closeAttachmentPreview()
      return
    }
    if (modelMenuOpen.value) {
      event.preventDefault()
      closeModelMenu()
      return
    }
    if (permissionMenu.value?.open) {
      event.preventDefault()
      closePermissionMenu()
      return
    }
    if (capOpen.value) {
      event.preventDefault()
      if (capDetail.value) closeCapDetail()
      else closeCapPanel()
      return
    }
  }
  if (!(event.ctrlKey || event.metaKey)) return
  const panel = document.querySelector('.ai-chat')
  if (!panel?.contains(document.activeElement)) return
  if (event.key.toLowerCase() === 'o') {
    event.preventDefault()
    copyLastAnswer()
  }
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null
  if (!target) return
  const inPermission = permissionMenu.value?.contains(target) || permissionPopover.value?.contains(target)
  if (permissionOpen.value && !inPermission) closePermissionMenu()
  if (modelMenuOpen.value && !target.closest('.ai-model-pop') && !modelTrigger.value?.contains(target)) {
    closeModelMenu()
  }
  if (atOpen.value && !target.closest('.ai-compose')) atOpen.value = false
  if (slashOpen.value && !target.closest('.ai-compose')) draft.value = ''
}

onMounted(async () => {
  document.addEventListener('pointerdown', onContextDocClick)
  bindAgentSession()
  setupLogObservers()
  pinConversationBottom()
  syncComposerHeight()
  void loadConfig()
  try {
    await bootstrapAiScope()
    if (aiActiveConversationId.value && loadedConversationId.value !== aiActiveConversationId.value) {
      await openConversation(aiActiveConversationId.value)
    }
    await migrateLegacyConversation()
  } catch (error) {
    scopeNotice.value = (error as Error).message
  }
  resetWorkspaceFiles()
  void syncConversationScope()
  void loadToolCatalog()
  void loadCapPanelMode()
  window.addEventListener('keydown', onWindowKeydown)
  document.addEventListener('pointerdown', onDocumentPointerDown)
  window.addEventListener('resize', onPermissionViewportChange)
  window.addEventListener('scroll', onPermissionViewportChange, true)
  syncContextPopTop()
  if (typeof ResizeObserver !== 'undefined' && headEl.value) {
    headObserver = new ResizeObserver(syncContextPopTop)
    headObserver.observe(headEl.value)
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onContextDocClick)
  window.removeEventListener('keydown', onWindowKeydown)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('resize', onPermissionViewportChange)
  window.removeEventListener('scroll', onPermissionViewportChange, true)
  detachPermissionObserver()
  headObserver?.disconnect()
  headObserver = null
  if (scopeNoticeTimer) clearTimeout(scopeNoticeTimer)
  scopeNoticeTimer = null
  if (outlineRefreshTimer) clearTimeout(outlineRefreshTimer)
  outlineRefreshTimer = null
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = null
  // 面板关闭后重新打开时，不应继续展示上一次操作的临时提示。
  scopeNotice.value = ''
  closeModelMenu()
  if (scrollFrame) cancelAnimationFrame(scrollFrame)
  scrollFrame = 0
  logResizeObserver?.disconnect()
  logResizeObserver = null
  logMutationObserver?.disconnect()
  logMutationObserver = null
})

// 配置变更后刷新，不改动正在进行的会话
watch(aiConfigVersion, () => {
  void loadConfig()
})

// 一轮结束后余额通常已经变化；只在面板确实能看到时刷新一次
watch(running, (now, before) => {
  if (now) closePermissionMenu()
  if (before && !now && canQueryBalance.value) void refreshBalance(true)
})

// 切会话时重新跟随底部，避免沿用上一段对话的滚动状态。
watch(aiActiveConversationId, () => {
  pinConversationBottom()
  void syncConversationScope()
})
watch(activeTab, () => {
  lastDocSignature.value = ''
})

// 项目/对话一换，@ 候选与已选附件都必须跟着新 scope 走；旧列表绝不能跨项目残留。
watch([aiActiveProjectId, aiActiveConversationId], () => {
  attachmentCheckCount = -1
  resetWorkspaceFiles()
})

// 流式输出跟随到底部；用户主动上滚后停止跟随，避免抢滚动位置。
//
// 这里不能再对整个 messages 做深度监听：深度遍历会在每个 token 到达时把整段
// 会话（1MB 级别）走一遍，还会触发两次 nextTick 的 DOM 查询。
// 只读取“最后一个回合的长度/状态”几个轻量字段，滚动交给 rAF 合并。
let outlineRefreshTimer: ReturnType<typeof setTimeout> | null = null
let attachmentCheckCount = -1
function scheduleOutlineRefresh(): void {
  if (outlineRefreshTimer !== null) return
  outlineRefreshTimer = setTimeout(() => {
    outlineRefreshTimer = null
    updateOutlineActive()
  }, 600)
}
watch(
  () => {
    const list = messages.value
    const last = list[list.length - 1]
    return [
      list.length,
      last?.id || '',
      last?.status || '',
      last?.text.length || 0,
      last?.activity.length || 0
    ] as const
  },
  () => {
    if (stickToBottom.value) scrollToBottom()
    scheduleOutlineRefresh()
    if (messages.value.length !== attachmentCheckCount) {
      attachmentCheckCount = messages.value.length
      void nextTick(checkAttachmentAvailability)
    }
  },
  { flush: 'post' }
)
</script>

<template>
  <section class="ai-chat" :class="{ 'is-docked': props.docked }" aria-label="AI 对话">
    <header ref="headEl" class="ai-head">
      <div class="ai-head-row is-drag" :title="props.docked ? '拖动标题转回悬浮窗' : ''" @pointerdown="onHeadPointerDown">
        <span class="ai-head-mark" aria-hidden="true"><AppIcon name="spark" :size="15" :stroke-width="1.7" /></span>
        <strong class="ai-head-title">AI 对话</strong>
        <span class="ai-state" :data-tone="statusTone" :title="running ? '正在运行' : mainAgentIsCli ? '外部 CLI 主代理' : form.demo ? '演示模式' : '就绪'">
          <i></i>
          <span>{{ running ? `运行 ${runningSeconds || ''}`.trim() : mainAgentIsCli ? '外部 CLI' : form.demo ? '演示' : '就绪' }}</span>
        </span>
        <div class="ai-head-actions">
          <button v-if="props.docked" class="ai-tool-btn icon-only" type="button" title="转为悬浮" aria-label="转为悬浮" @click="emit('float-panel')">
            <AppIcon name="external" :size="14" :stroke-width="1.7" />
          </button>
          <button v-if="props.docked" class="ai-tool-btn icon-only" type="button" title="关闭 AI 对话" aria-label="关闭 AI 对话" @click="emit('close-panel')">
            <AppIcon name="close" :size="14" :stroke-width="1.9" />
          </button>
        </div>
      </div>
      <div class="ai-head-row is-sub">
        <span class="ai-state is-compact" :data-tone="statusTone" :title="running ? '正在运行' : mainAgentIsCli ? '外部 CLI 主代理' : form.demo ? '演示模式' : '就绪'">
          <i></i>
          <span>{{ running ? runningSeconds || '0s' : mainAgentIsCli ? '外部 CLI' : form.demo ? '演示' : '就绪' }}</span>
        </span>
        <span class="ai-head-scope" :title="scopePaths">{{ compactScope }}<template v-if="aiActiveProject && aiActiveConversation"> / {{ aiActiveConversation.title }}</template></span>
        <div class="ai-head-actions">
          <details
            ref="permissionMenu"
            class="ai-perm"
            :class="{ 'is-locked': running }"
            @toggle="onPermissionToggle"
          >
            <summary class="ai-tool-btn" :title="running ? `运行中锁定 · ${presetOf()} ${PRESET_LABELS[presetOf()]}` : `权限档 ${presetOf()} · ${PRESET_LABELS[presetOf()]}`">
              <AppIcon name="shield" :size="14" :stroke-width="1.7" />
              <span>{{ permissionLabel }}</span>
            </summary>
            <Teleport to="body">
            <div v-if="permissionOpen" ref="permissionPopover" class="ai-perm-menu is-floating" :style="permissionStyle">
              <div class="ai-perm-head">
                <span>运行权限</span>
              </div>
              <div class="ai-perm-scope">
                <div class="ai-perm-scope-row">
                  <span>工作区</span>
                  <b :title="form.workspaceRoot">{{ workspaceName }}</b>
                </div>
                <details v-if="convWriteDirs.length || globalWriteDirs.length || convOnlyCommands.length || (form.shellAllowlist ?? []).length" class="ai-perm-grants">
                  <summary>
                    <span>已授权</span>
                    <b>{{ grantedWriteDirs.length }} 目录<template v-if="convOnlyCommands.length || (form.shellAllowlist ?? []).length"> · {{ convOnlyCommands.length + (form.shellAllowlist ?? []).length }} 命令</template></b>
                  </summary>
                  <div class="ai-perm-grant-body">
                    <template v-if="convWriteDirs.length">
                      <div class="ai-perm-grant-label">本对话可写</div>
                      <div class="ai-perm-dirs">
                        <span v-for="dir in convWriteDirs" :key="`conv-${dir}`" class="ai-perm-dir" :title="dir">
                          <span class="ai-perm-dir-name">{{ shortDir(dir) }}</span>
                          <button type="button" class="ai-perm-dir-x" :disabled="permissionBusy" title="撤销本对话授权" @click="revokeWriteDir(dir, 'conversation')">×</button>
                        </span>
                      </div>
                    </template>
                    <template v-if="globalWriteDirs.length">
                      <div class="ai-perm-grant-label">全局可写</div>
                      <div class="ai-perm-dirs">
                        <span v-for="dir in globalWriteDirs" :key="`global-${dir}`" class="ai-perm-dir" :title="dir">
                          <span class="ai-perm-dir-name">{{ shortDir(dir) }}</span>
                          <button type="button" class="ai-perm-dir-x" :disabled="permissionBusy" title="撤销全局授权" @click="revokeWriteDir(dir, 'global')">×</button>
                        </span>
                      </div>
                    </template>
                    <template v-if="convOnlyCommands.length">
                      <div class="ai-perm-grant-label">本对话命令</div>
                      <div class="ai-perm-dirs">
                        <span v-for="command in convOnlyCommands" :key="`conv-cmd-${command}`" class="ai-perm-dir" :title="command">
                          <span class="ai-perm-dir-name">{{ command }}</span>
                          <button type="button" class="ai-perm-dir-x" :disabled="permissionBusy" title="撤销本对话授权" @click="revokeCommand(command, 'conversation')">×</button>
                        </span>
                      </div>
                    </template>
                    <template v-if="(form.shellAllowlist ?? []).length">
                      <div class="ai-perm-grant-label">全局命令</div>
                      <div class="ai-perm-dirs">
                        <span v-for="command in form.shellAllowlist ?? []" :key="`global-cmd-${command}`" class="ai-perm-dir" :title="command">
                          <span class="ai-perm-dir-name">{{ command }}</span>
                          <button type="button" class="ai-perm-dir-x" :disabled="permissionBusy" title="撤销全局授权" @click="revokeCommand(command, 'global')">×</button>
                        </span>
                      </div>
                    </template>
                  </div>
                </details>
              </div>
              <div class="ai-perm-list" role="radiogroup" aria-label="权限档位">
                <button
                  v-for="item in PERMISSION_MODES"
                  :key="item.id"
                  type="button"
                  class="ai-perm-item"
                  role="radio"
                  :aria-checked="mode === item.id"
                  :data-active="mode === item.id ? 'true' : undefined"
                  :disabled="permissionBusy"
                  :title="item.summary"
                  @click="setPermission(item.id)"
                >
                  <span class="ai-perm-item-name">{{ item.label }}</span>
                  <small class="ai-perm-level">{{ item.level }}</small>
                  <AppIcon v-if="mode === item.id" name="check" :size="12" :stroke-width="2" />
                </button>
              </div>
              <label class="ai-perm-ui-toggle" title="允许 AI 打开选项卡、展开分类与切换视图；不影响文件读写">
                <span>允许操控界面</span>
                <span class="ai-perm-switch">
                  <input
                    type="checkbox"
                    :checked="form.allowUi !== false"
                    :disabled="permissionBusy"
                    @change="toggleUiPermission(($event.target as HTMLInputElement).checked)"
                  />
                  <i />
                </span>
              </label>
              <p v-if="permissionError" class="ai-perm-error">{{ permissionError }}</p>
              <button class="ai-perm-more" type="button" @click="openAiSettings('runtime')">权限详情</button>
            </div>
            </Teleport>
          </details>
          <button class="ai-tool-btn icon-only" type="button" title="运行视图（DoR / DoD）" aria-label="运行视图" @click="openRunView">
            <AppIcon name="list" :size="14" :stroke-width="1.7" />
          </button>
          <button class="ai-tool-btn icon-only" type="button" title="AI 工作台" aria-label="AI 工作台" @click="openAiSettings()">
            <AppIcon name="settings" :size="14" :stroke-width="1.7" />
          </button>
          <button class="ai-tool-btn icon-only" type="button" title="复制整段对话" aria-label="复制整段对话" @click="copyConversation">
            <AppIcon name="copy" :size="14" :stroke-width="1.7" />
          </button>
          <button class="ai-tool-btn icon-only" type="button" title="导出对话与工具轨迹" aria-label="导出" @click="exportLog">
            <AppIcon name="download" :size="14" :stroke-width="1.7" />
          </button>
          <button class="ai-tool-btn icon-only" type="button" title="清空当前对话" aria-label="清空对话" @click="clearChat">
            <AppIcon name="trash" :size="14" :stroke-width="1.7" />
          </button>
        </div>
      </div>
      <div
        class="ai-head-metrics is-clickable"
        :data-over="contextState.overBudget ? 'true' : undefined"
        role="button"
        tabindex="0"
        :aria-expanded="contextPopoverOpen"
        :aria-label="contextState.overBudget ? '查看上下文用量明细，已超出单轮预算' : '查看上下文用量明细'"
        @click.stop="toggleContextPopover"
        @keydown.enter.stop="toggleContextPopover"
        @keydown.space.prevent.stop="toggleContextPopover"
        :title="rememberedTurns ? `${contextState.title} · 本对话已进行 ${rememberedTurns} 条消息（多轮会自动续接内核会话以保持前缀缓存）` : contextState.title"
      >
        <span class="ai-head-metrics-context" :class="{ 'is-empty': !contextState.hasUsage }">上下文 <b>{{ contextState.percentLabel }}</b></span>
        <span class="ai-context-strip-track" :class="{ 'is-over': contextState.overBudget }" aria-hidden="true">
          <i :style="{ width: `${Math.min(100, Math.max(0, contextState.percent))}%` }"></i>
        </span>
        <span v-if="contextState.overBudget" class="ai-context-over-badge" title="已超出单轮预算">!</span>
        <span class="ai-head-metrics-cache">{{ contextState.cacheLabel }} <b>{{ contextState.cache === null ? '—' : `${contextState.cache}%` }}</b></span>
        <AppIcon
          name="chevron-down"
          :size="10"
          :stroke-width="2"
          class="ai-context-strip-caret"
          :class="{ 'is-open': contextPopoverOpen }"
        />
      </div>
    </header>

    <div
      v-if="contextPopoverOpen"
      class="ai-context-pop"
      :style="{ top: `${contextPopTop}px`, maxHeight: `calc(100% - ${contextPopTop + 10}px)` }"
      @click.stop
    >
      <div class="ai-context-pop-head">
        <strong>上下文用量</strong>
        <button type="button" title="关闭" aria-label="关闭上下文用量" @click="closeContextPopover">
          <AppIcon name="close" :size="13" :stroke-width="1.8" />
        </button>
      </div>
      <div class="ai-context-pop-total">
        <b>{{ contextState.percentLabel }}</b>
        <span>已使用 {{ contextState.hasUsage ? formatContextTokens(contextState.used) : '—' }} / {{ formatContextTokens(contextState.limit) }}</span>
      </div>
      <p class="ai-context-pop-sub">最近一次请求 · 分类为内核估算，差额归入“其他”</p>
      <div class="ai-context-pop-stack" aria-hidden="true">
        <i
          v-for="segment in contextSegments"
          :key="segment.key"
          :style="{ width: `${segment.width}%`, background: segment.color }"
        ></i>
      </div>
      <ul class="ai-context-pop-legend">
        <li v-for="segment in contextSegments" :key="segment.key">
          <i :style="{ background: segment.color }"></i>
          <span>{{ segment.label }}</span>
          <b>{{ segment.percent }}%</b>
        </li>
      </ul>
      <p v-if="contextHasOther" class="ai-context-pop-other-note">“其他”是实际 prompt 与内核字符估算的差额，主要来自 tokenizer、工具 schema 与图片等未逐项归类的内容。</p>
      <p v-if="!contextState.breakdownTotal" class="ai-context-pop-empty">还没有分类数据；第一次运行后会按用途填充。</p>
      <div class="ai-context-pop-budget">
        <span>单轮预算</span>
        <select :value="form.maxContextTokens" @change="applyContextBudget(Number(($event.target as HTMLSelectElement).value))">
          <option v-for="value in contextBudgetOptions" :key="value" :value="value">{{ formatContextTokens(value) }}</option>
        </select>
      </div>
      <p class="ai-context-pop-note">这是单轮请求预算，不是模型原生上下文窗口；按当前模型窗口的 60% 选择通常更稳妥。</p>
    </div>

    <div v-if="runViewOpen" class="ai-run-layer">
      <button class="ai-run-backdrop" type="button" aria-label="关闭运行视图" @click="runViewOpen = false"></button>
      <aside class="ai-run-drawer" aria-label="运行视图">
        <header class="ai-run-head">
          <div>
            <strong>运行视图</strong>
            <small>按轮次核对开工与收工</small>
          </div>
          <button class="ai-tool-btn icon-only" type="button" aria-label="关闭" @click="runViewOpen = false">
            <AppIcon name="close" :size="14" :stroke-width="1.9" />
          </button>
        </header>
        <p v-if="!runEntries.length" class="ai-run-empty">还没有运行记录。发送一次任务后，这里会按轮次列出开工条件和收工检查。</p>
        <template v-else>
          <div class="ai-run-toolbar">
            <label class="ai-run-picker" title="滚轮切换轮次" @wheel="onRunWheel">
              <span>轮次</span>
              <select v-model="runSelectedId" aria-label="选择运行轮次">
                <option
                  v-for="(entry, index) in runEntries"
                  :key="entry.turn.id"
                  :value="entry.turn.id"
                >
                  第 {{ runEntries.length - index }} 轮 · {{ runStatusLabel(entry.turn) }}
                </option>
              </select>
            </label>
            <span class="ai-run-count">{{ runEntries.length }} 轮记录</span>
          </div>
          <div v-if="selectedRun" class="ai-run-body">
            <p class="ai-run-goal">{{ selectedRun.prompt || '（未记录任务目标）' }}</p>
            <p class="ai-run-meta">{{ runMetricLabel(selectedRun.turn) }}</p>

            <section class="ai-run-section">
              <h4>缓存诊断 <span>Cache</span></h4>
              <ul class="ai-run-cache">
                <li v-for="row in runCacheRows(selectedRun.turn)" :key="row.label">
                  <b>{{ row.label }}</b>
                  <span>{{ row.value }}</span>
                </li>
              </ul>
              <p class="ai-run-note">每步缓存来自内核的 model_response；运行中缓存条只显示上一完成回合，避免流式事件让数字跳动。</p>
            </section>

            <section class="ai-run-section">
              <h4>开工条件 <span>DoR</span></h4>
              <ul class="ai-run-checks">
                <li
                  v-for="check in runDoR(selectedRun)"
                  :key="check.label"
                  :data-ok="check.ok === null ? 'na' : check.ok ? 'yes' : 'no'"
                >
                  <i>{{ check.ok === null ? '–' : check.ok ? '✓' : '✕' }}</i>
                  <b>{{ check.label }}</b>
                  <span>{{ check.detail }}</span>
                </li>
              </ul>
            </section>

            <section class="ai-run-section">
              <h4>收工检查 <span>DoD</span></h4>
              <ul class="ai-run-checks">
                <li
                  v-for="check in runDoD(selectedRun.turn)"
                  :key="check.label"
                  :data-ok="check.ok === null ? 'na' : check.ok ? 'yes' : 'no'"
                >
                  <i>{{ check.ok === null ? '–' : check.ok ? '✓' : '✕' }}</i>
                  <b>{{ check.label }}</b>
                  <span>{{ check.detail }}</span>
                </li>
              </ul>
            </section>

            <section v-if="runMembers(selectedRun.turn).length" class="ai-run-section">
              <h4>成员验收标准 <span>人工确认</span></h4>
              <div v-for="member in runMembers(selectedRun.turn)" :key="member.id" class="ai-run-member">
                <b>{{ member.name }}</b>
                <ul v-if="member.acceptance?.length">
                  <li v-for="line in member.acceptance" :key="line">{{ line }}</li>
                </ul>
                <p v-else>该成员未填写验收标准</p>
              </div>
            </section>

            <p class="ai-run-note">DoR 取本轮开工时的配置快照；DoD 只判定现有事件能证实的事实，语义是否达标由你确认。</p>

            <details class="ai-run-next">
              <summary>
                <span>下一轮配置</span>
                <small>{{ nextRunDoR.filter((check) => check.ok).length }}/{{ nextRunDoR.length }} 项就绪</small>
              </summary>
              <ul class="ai-run-checks">
                <li
                  v-for="check in nextRunDoR"
                  :key="check.label"
                  :data-ok="check.ok === null ? 'na' : check.ok ? 'yes' : 'no'"
                >
                  <i>{{ check.ok === null ? '–' : check.ok ? '✓' : '✕' }}</i>
                  <b>{{ check.label }}</b>
                  <span>{{ check.detail }}</span>
                </li>
              </ul>
            </details>
          </div>
        </template>
      </aside>
    </div>

    <div v-if="backgroundRunningItems.length" class="ai-bg-running" role="status">
      <span class="ai-bg-dot" aria-hidden="true"></span>
      <span>后台任务运行中：</span>
      <button
        v-for="item in backgroundRunningItems"
        :key="item.id"
        type="button"
        class="ai-bg-chip"
        :title="`点击切回正在运行的对话：${item.title}`"
        @click="selectAiConversation(item.id)"
      >
        {{ item.title }}
      </button>
    </div>
    <div v-if="scopeNotice" class="ai-notice">{{ scopeNotice }}</div>
    <div v-if="conversationRecovered" class="ai-notice is-recovered">{{ conversationRecovered }}</div>
    <button
      v-if="conversationSaveError"
      type="button"
      class="ai-notice is-error ai-save-error"
      @click="retryConversationSave"
    >
      {{ conversationSaveError }} · 点此重试
    </button>

    <div class="ai-log-wrap">
    <div ref="logEl" class="ai-log" aria-live="polite" @scroll.passive="onLogScroll" @wheel.passive="onLogWheel">
      <div v-if="conversationLoading" class="ai-conversation-skeleton" aria-label="正在打开对话">
        <div class="ai-skeleton-row">
          <span class="ai-skeleton-avatar"></span>
          <span class="ai-skeleton-line is-title"></span>
        </div>
        <span class="ai-skeleton-line is-body"></span>
        <span class="ai-skeleton-line is-body short"></span>
        <div class="ai-skeleton-row is-user">
          <span class="ai-skeleton-bubble"></span>
        </div>
      </div>
      <div v-else-if="conversationError" class="ai-conversation-state is-error">
        读取对话失败：{{ conversationError }}
      </div>

      <div v-if="messages.length <= 1 && !conversationLoading && !conversationError" class="ai-welcome">
        <div class="ai-welcome-mark"><AppIcon name="spark" :size="22" :stroke-width="1.4" /></div>
        <h3>今天想做什么？</h3>
        <p>{{ scopePaths }}</p>
        <div class="ai-suggestions" aria-label="快捷任务">
          <button type="button" @click="useSuggestion('列出工作区里的 Markdown 文件，按修改时间排序')">
            <AppIcon name="folder" :size="13" />盘点工作区
          </button>
          <button type="button" @click="useSuggestion('检查当前文档的结构问题，先不要改写，只给结论')">
            <AppIcon name="file" :size="13" />审阅当前文档
          </button>
          <button type="button" @click="useSuggestion('给当前文档补一个三级大纲，写回文件前先给我看')">
            <AppIcon name="list" :size="13" />生成大纲
          </button>
        </div>
      </div>

      <button
        v-if="hiddenTurnCount > 0 && !conversationLoading && !conversationError"
        type="button"
        class="ai-load-earlier"
        @click="loadEarlierTurns"
      >
        加载更早的 {{ Math.min(hiddenTurnCount, LOAD_MORE_TURNS) }} 条（还有 {{ hiddenTurnCount }} 条）
      </button>

      <div
        v-for="turn in visibleMessages"
        v-show="!conversationLoading && !conversationError && isTurnVisible(turn)"
        :key="turn.id"
        :data-turn-id="turn.id"
        class="ai-message"
        :class="turn.role"
      >
        <span v-if="turn.role === 'assistant'" class="ai-avatar" aria-hidden="true">
          <AppIcon name="spark" :size="13" :stroke-width="1.7" />
        </span>
        <div class="ai-message-main">
          <div v-if="turn.role === 'user'" class="ai-user-bubble">{{ turn.text }}</div>
          <span v-if="turn.steered" class="ai-steer-tag">运行中插入</span>
          <div v-if="turn.role === 'user' && turn.attachments?.length" class="ai-user-files">
            <button
              v-for="file in turn.attachments"
              :key="file.path"
              type="button"
              class="ai-user-file"
              :class="{ 'is-missing': isAttachmentMissing(file) }"
              :title="isAttachmentMissing(file) ? `文件已不存在或已移动：${file.path}` : `${file.path}\n点击${file.kind === 'image' ? '预览' : '用系统程序打开'}`"
              @click="openAttachment(file)"
            >
              <AppIcon :name="file.kind === 'image' ? 'image' : 'file'" :size="11" />
              <b>{{ file.name }}</b>
              <small>{{ isAttachmentMissing(file) ? '已失效' : formatAttachmentSize(file.size) }}</small>
            </button>
          </div>
          <div v-if="turn.role === 'user' && turn.text.trim()" class="ai-user-actions">
            <button
              class="ai-text-action"
              :class="{ 'is-copied': isCopied(`turn:${turn.id}`) }"
              type="button"
              title="复制这条消息"
              @click="copyTurn(turn)"
            >
              <AppIcon :name="isCopied(`turn:${turn.id}`) ? 'check' : 'copy'" :size="11" />
              {{ isCopied(`turn:${turn.id}`) ? '已复制' : '复制' }}
            </button>
            <span v-if="turn.time" class="ai-user-time">{{ turn.time }}</span>
          </div>

          <template v-if="turn.role !== 'user'">
            <div class="ai-author">
              <b>{{ turnAuthor(turn) }}</b>
              <span v-if="turnMeta(turn)" :title="turnMetaTitle(turn)">{{ turnMeta(turn) }}</span>
              <span v-else-if="turn.status === 'error'" class="ai-bad">失败</span>
              <span v-else-if="turn.status === 'stopped'" class="ai-warn">已停止</span>
            </div>

            <details
              v-if="timelineItems(turn).length"
              :key="`trace-${turn.id}-${turn.status}`"
              class="ai-trace-group"
              :data-running="turn.status === 'running' ? 'true' : undefined"
              :open="isTraceExpanded(turn)"
              @toggle="onTraceToggle(turn, $event)"
            >
              <summary class="ai-trace-summary">
                <span class="ai-trace-dot" aria-hidden="true"></span>
                <span>{{ traceSummary(turn) }}</span>
                <AppIcon name="chevron-down" :size="12" class="ai-fold-chevron" />
              </summary>
              <div v-if="isTraceExpanded(turn)" class="ai-timeline">
              <template v-for="(item, index) in timelineItems(turn)" :key="`${index}-${item.status || 'none'}`">
                <details
                  v-if="item.kind === 'reasoning'"
                  class="ai-fold ai-fold-think"
                  :open="defaultExpanded || isLiveReasoning(turn, item, index)"
                >
                  <summary>
                    <AppIcon name="spark" :size="12" />
                    <span>{{ traceReasoningLabel(turn, item) }}</span>
                    <AppIcon name="chevron-down" :size="12" class="ai-fold-chevron" />
                  </summary>
                  <div class="ai-fold-body ai-think-body">
                    <div class="ai-markdown" v-html="activityMarkdown(item)"></div>
                  </div>
                </details>

                <details
                  v-else-if="item.kind === 'tool'"
                  class="ai-tool-card"
                  :data-state="item.status || (item.ok === false ? 'error' : 'ok')"
                  :open="defaultExpanded || (turn.status === 'running' && item.status === 'running')"
                >
                  <summary>
                    <span class="ai-tool-dot" aria-hidden="true"></span>
                    <b>{{ item.toolSummary || item.toolName || item.text }}</b>
                    <span class="ai-tool-state">{{ toolStateLabel(item) }}</span>
                    <span v-if="item.durationMs !== undefined" class="ai-tool-duration">{{ formatDuration(item.durationMs) }}</span>
                  </summary>
                  <div class="ai-tool-body">
                    <div v-if="item.args" class="ai-tool-section">
                      <span>参数（{{ item.toolName }}）</span>
                      <pre>{{ item.args }}</pre>
                    </div>
                    <div v-if="item.output" class="ai-tool-section">
                      <span>输出</span>
                      <pre>{{ item.output }}</pre>
                    </div>
                  </div>
                </details>

                <details
                  v-else-if="item.kind === 'plan'"
                  class="ai-fold ai-fold-plan"
                  :open="true"
                >
                  <summary>
                    <AppIcon name="list" :size="12" />
                    <span>{{ item.text }}</span>
                    <AppIcon name="chevron-down" :size="12" class="ai-fold-chevron" />
                  </summary>
                  <div v-if="item.planSteps?.length" class="ai-fold-body ai-plan-steps">
                    <div
                      v-for="(step, sIdx) in item.planSteps"
                      :key="step.id || sIdx"
                      class="ai-plan-step"
                      :data-status="step.status"
                    >
                      <span class="ai-plan-mark">{{ planStepIcon(step.status) }}</span>
                      <span>{{ step.title }}</span>
                    </div>
                  </div>
                </details>

                <details
                  v-else-if="item.kind === 'delegate'"
                  class="ai-fold ai-fold-delegate"
                  :data-state="item.status || (item.ok === false ? 'error' : 'ok')"
                  :open="defaultExpanded || (turn.status === 'running' && item.status === 'running')"
                >
                  <summary>
                    <span class="ai-tool-dot" aria-hidden="true"></span>
                    <span class="ai-delegate-role">{{ delegateRoleLabel(item.delegateRole) }}</span>
                    <b>{{ item.text }}</b>
                    <span class="ai-tool-state">{{ toolStateLabel(item) }}</span>
                    <span v-if="item.delegateSteps" class="ai-tool-duration">{{ item.delegateSteps }} 步</span>
                    <span v-if="item.durationMs !== undefined" class="ai-tool-duration">{{ formatDuration(item.durationMs) }}</span>
                  </summary>
                  <div class="ai-fold-body">
                    <div v-if="item.subEvents?.length" class="ai-delegate-subs">
                      <div
                        v-for="(sub, subIdx) in item.subEvents"
                        :key="subIdx"
                        class="ai-delegate-sub"
                        :data-ok="sub.ok === false ? 'false' : sub.ok === true ? 'true' : undefined"
                      >
                        <i></i><span>{{ sub.text }}</span>
                      </div>
                    </div>
                    <p v-else class="ai-delegate-empty">{{ item.status === 'running' ? '子代理执行中…' : '无子步骤记录' }}</p>
                    <pre v-if="item.detail">{{ item.detail }}</pre>
                  </div>
                </details>

                <details v-else-if="item.detail" class="ai-process-detail">
                  <summary><i></i><span>{{ item.text }}</span></summary>
                  <pre>{{ item.detail }}</pre>
                </details>

                <div v-else class="ai-process-row" :data-kind="item.kind" :data-ok="item.ok === false ? 'false' : undefined">
                  <i></i><span>{{ item.text }}</span>
                </div>
              </template>
              </div>
            </details>

            <div v-if="turn.text && turn.text.trim()" class="ai-answer ai-markdown" v-html="answerMarkdown(turn)"></div>
            <div v-if="turn.files?.length" class="ai-file-cards" aria-label="本轮写入或生成的文件">
              <div class="ai-file-cards-title">
                <AppIcon name="file" :size="11" />
                <span>本轮写入 / 生成</span>
              </div>
              <button
                v-for="file in turn.files"
                :key="file.path"
                type="button"
                class="ai-file-card"
                :title="`${file.path}\n点击在右侧打开`"
                @click="openAttachment(file)"
              >
                <span class="ai-file-card-icon"><AppIcon :name="file.kind === 'image' ? 'image' : 'markdown'" :size="15" /></span>
                <span class="ai-file-card-copy">
                  <b>{{ file.name }}</b>
                  <small>{{ file.size ? formatAttachmentSize(file.size) : '点击在右侧打开' }}</small>
                </span>
                <AppIcon name="chevron-right" :size="12" class="ai-file-card-arrow" />
              </button>
            </div>
            <div v-else-if="!turn.text?.trim() && turn.status === 'running'" class="ai-typing" aria-label="正在运行">
              <i></i><i></i><i></i>
            </div>

            <div class="ai-turn-foot">
              <button
                v-if="turn.text && turn.text.trim()"
                class="ai-text-action"
                :class="{ 'is-copied': isCopied(`turn:${turn.id}`) }"
                type="button"
                title="复制这条回答"
                @click="copyTurn(turn)"
              >
                <AppIcon :name="isCopied(`turn:${turn.id}`) ? 'check' : 'copy'" :size="12" />
                {{ isCopied(`turn:${turn.id}`) ? '已复制' : '复制' }}
              </button>
              <button
                v-if="turn === lastAssistant && turn.status !== 'running' && messages.length > 2"
                class="ai-text-action"
                :class="{ 'is-copied': isCopied(`turn-pair:${turn.id}`) }"
                type="button"
                title="复制本轮提问与回答"
                @click="copyTurnPair(turn)"
              >
                <AppIcon :name="isCopied(`turn-pair:${turn.id}`) ? 'check' : 'copy'" :size="12" />
                {{ isCopied(`turn-pair:${turn.id}`) ? '已复制问答' : '复制本轮问答' }}
              </button>
              <span>{{ turn.time }}</span>
              <span v-if="turn.status === 'error'" class="ai-bad">失败</span>
              <span v-else-if="turn.status === 'stopped'" class="ai-warn">已停止</span>
            </div>

            <div v-if="turn === lastAssistant && turn.status !== 'running'" class="ai-followups">
              <button type="button" @click="useSuggestion('把上一条回答压缩成 5 条以内，保留结论、依据和风险')">再短一点</button>
              <button type="button" @click="useSuggestion('把上一条回答整理成可执行清单，标明先后顺序')">整理成清单</button>
              <button type="button" @click="useSuggestion('继续展开上一条回答里最关键但没讲透的一点')">继续追问</button>
            </div>
          </template>
        </div>
      </div>
    </div>

    <div
      v-if="outlineRounds.length > 2"
      class="ai-outline"
      aria-label="对话大纲"
      :title="outlineTitle"
      @wheel.prevent.stop="onOutlineWheel"
      @mouseleave="onOutlineLeave"
    >
      <span v-if="outlineActiveEdge === -1" class="ai-outline-current-edge is-top" aria-hidden="true"></span>
      <span v-else-if="outlineActiveEdge === 1" class="ai-outline-current-edge is-bottom" aria-hidden="true"></span>
      <button
        v-for="(round, index) in outlineVisibleRounds"
        :key="round.id"
        type="button"
        class="ai-outline-tick"
        :class="{ 'is-active': outlineActive === round.index - 1, 'is-running': round.status === 'running', 'is-peak': outlineHover === round.index - 1 }"
        :style="outlineTickStyle(index, round.index - 1)"
        :title="`第 ${round.index} 轮`"
        :aria-label="`跳到第 ${round.index} 轮`"
        @click="scrollToRound(round.id)"
        @mousemove="onOutlineTickEnter(round.index - 1)"
      >
        <span v-if="outlineHover === round.index - 1" class="ai-outline-tip" aria-hidden="true">
          <span class="ai-outline-tip-head">
            <i></i>
            <b>第 {{ round.index }} 轮</b>
            <span>提问</span>
          </span>
          <span v-if="round.prompt" class="ai-outline-tip-prompt">{{ round.prompt }}</span>
          <span v-if="round.answer" class="ai-outline-tip-answer">{{ round.answer }}</span>
        </span>
      </button>
    </div>

    <button
      v-if="!stickToBottom && !conversationLoading && messages.length > 1"
      type="button"
      class="ai-back-bottom"
      title="回到底部"
      aria-label="回到底部"
      @click="jumpToBottom"
    >
      <AppIcon name="chevron-down" :size="12" :stroke-width="2" />
      <span>回到底部</span>
    </button>
    </div>

    <details
      v-if="currentChecklist"
      class="ai-checklist"
      :open="currentChecklist.done < currentChecklist.total"
    >
      <summary>
        <span class="ai-checklist-tag">执行清单</span>
        <b>{{ currentChecklist.done }}/{{ currentChecklist.total }}</b>
        <span class="ai-checklist-goal" :title="currentChecklist.goal">{{ currentChecklist.goal }}</span>
      </summary>
      <ol>
        <li v-for="item in currentChecklist.items" :key="item.id" :class="`is-${item.status}`">
          <span class="ai-checklist-state">{{ checklistLabel(item.status) }}</span>
          <span class="ai-checklist-title">{{ item.title }}</span>
          <small v-if="item.evidence" :title="item.evidence">{{ item.evidence }}</small>
        </li>
      </ol>
    </details>

    <div v-if="question" class="ai-question" role="dialog" aria-label="等待回答">
      <div class="ai-question-head">
        <span class="ai-question-tag">需要你决定</span>
        <span class="ai-question-hint">回答后同一轮继续</span>
      </div>
      <p v-if="question.context" class="ai-question-context">{{ question.context }}</p>
      <p class="ai-question-body">{{ question.question }}</p>
      <div v-if="question.options.length" class="ai-question-options">
        <button
          v-for="option in question.options"
          :key="option.label"
          type="button"
          :disabled="questionBusy"
          :title="option.description || option.label"
          @click="chooseQuestionOption(option)"
        >
          <b>{{ option.label }}</b>
          <small v-if="option.description">{{ option.description }}</small>
        </button>
      </div>
      <div v-if="question.allowFreeText" class="ai-question-free">
        <input
          v-model="questionDraft"
          type="text"
          :disabled="questionBusy"
          placeholder="也可以直接写你的回答…"
          @keydown.enter.prevent="submitQuestionDraft"
        />
        <button type="button" :disabled="questionBusy || !questionDraft.trim()" @click="submitQuestionDraft">
          发送
        </button>
      </div>
      <p v-if="questionError" class="ai-question-error">{{ questionError }}</p>
    </div>

    <div v-if="approval" class="ai-approval" role="alertdialog" aria-label="等待批准">
      <div class="ai-approval-head">
        <span class="ai-approval-tag">等待批准</span>
        <b>{{ approval.tool }}</b>
        <span v-if="approval.permission" class="ai-approval-perm">{{ approval.permission }}</span>
      </div>
      <p class="ai-approval-body">{{ approval.summary || '内核请求执行该操作' }}</p>
      <dl v-if="approval.path || approval.command || approval.scope" class="ai-approval-facts">
        <template v-if="approval.path"><dt>目标</dt><dd :title="approval.path">{{ approval.path }}</dd></template>
        <template v-if="approval.command"><dt>命令</dt><dd><code>{{ approval.command }}</code></dd></template>
        <template v-if="approval.scope"><dt>作用域</dt><dd :title="approval.scope">{{ approval.scope }}</dd></template>
      </dl>
      <p v-if="approval.code" class="ai-approval-code">{{ approval.code }}</p>
      <p v-if="approvalError" class="ai-approval-error">{{ approvalError }}</p>
      <div class="ai-approval-actions">
        <button class="ai-approval-allow" type="button" :disabled="approvalBusy" @click="answerApproval(true)">允许 <kbd>Enter</kbd></button>
        <button class="ai-approval-deny" type="button" :disabled="approvalBusy" @click="answerApproval(false)">拒绝 <kbd>Esc</kbd></button>
      </div>
    </div>

    <div v-if="pendingDiffList.length" class="ai-diff-strip" role="region" aria-label="待审查修改">
      <span class="ai-diff-strip-label">待审查修改</span>
      <button
        v-for="item in pendingDiffList"
        :key="item.absPath"
        type="button"
        class="ai-diff-chip"
        :title="`点击在编辑器中逐段审查：${item.absPath}`"
        @click="openReviewInTab(item.absPath)"
      >
        <b>{{ item.path }}</b>
        <small>{{ item.hunks.length }} 处</small>
      </button>
      <button
        type="button"
        class="ai-diff-accept-all"
        title="全部接受所有待审查修改"
        @click="pendingDiffList.forEach((d) => acceptAllDiffHunks(d.absPath))"
      >
        ✓ 全部接受
      </button>
    </div>

    <div v-if="writeBlock" class="ai-grant-strip" role="region" aria-label="写入被拒">
      <div class="ai-grant-copy">
        <span class="ai-grant-tag">{{ writeTag }}</span>
        <span class="ai-grant-path" :title="`${writeBlock.reason}：${writeBlock.path}`">{{ writeBlock.dir }}</span>
      </div>
      <div class="ai-grant-scopes">
        <template v-if="writeScopeable">
          <button
            class="ai-grant-allow"
            type="button"
            :disabled="writeGrantBusy || running"
            :title="`只让这一次运行写入 ${writeBlock.dir}，不写入任何配置`"
            @click="allowWriteDir('once')"
          >
            仅本次
          </button>
          <button
            class="ai-grant-allow is-quiet"
            type="button"
            :disabled="writeGrantBusy || running"
            :title="`只让当前对话写入 ${writeBlock.dir}，其他对话不受影响`"
            @click="allowWriteDir('conversation')"
          >
            本对话
          </button>
          <button
            class="ai-grant-allow is-quiet"
            type="button"
            :disabled="writeGrantBusy || running"
            :title="`把 ${writeBlock.dir} 写进全局可写目录，对所有对话生效`"
            @click="allowWriteDir('global')"
          >
            全局
          </button>
        </template>
        <button
          v-else-if="writeBlock.code === 'write_not_enabled'"
          class="ai-grant-allow"
          type="button"
          :disabled="writeGrantBusy || running"
          :title="`当前是只读档：切到可写并把 ${writeBlock.dir} 加入本对话可写目录后重试`"
          @click="allowWriteDir('conversation')"
        >
          {{ writeGrantBusy ? '授权中…' : '切到可写并重试' }}
        </button>
        <button
          class="ai-grant-allow is-ghost"
          type="button"
          title="只收起这条提示，不改任何授权"
          @click="ignoreDenial(writeBlock.code, writeBlock.path)"
        >
          忽略
        </button>
      </div>
    </div>

    <div v-if="shellBlock" class="ai-grant-strip" role="region" aria-label="命令档位被拒">
      <div class="ai-grant-copy">
        <span class="ai-grant-tag">当前档位不放行命令</span>
        <span class="ai-grant-path">{{ PRESET_LABELS[presetOf()] }}</span>
      </div>
      <div class="ai-grant-scopes">
        <button
          class="ai-grant-allow"
          type="button"
          :disabled="permissionBusy || running"
          title="切到“项目内可写”；旧的拒绝已经结束这一轮，下一次发送直接生效"
          @click="allowShellMode"
        >
          {{ permissionBusy ? '切换中…' : '切到 L4' }}
        </button>
        <button
          class="ai-grant-allow is-ghost"
          type="button"
          title="只收起这条提示，不改档位与白名单"
          @click="ignoreDenial('shell_not_enabled', '')"
        >
          忽略
        </button>
      </div>
    </div>

    <div v-if="cmdBlock" class="ai-grant-strip" role="region" aria-label="命令被拒">
      <div class="ai-grant-copy">
        <span class="ai-grant-tag">{{ cmdTag }}</span>
        <span class="ai-grant-path" :title="cmdBlock.command">{{ cmdBlock.command }}</span>
      </div>
      <div class="ai-grant-scopes">
        <template v-if="commandScopeable">
          <button
            class="ai-grant-allow"
            type="button"
            :disabled="writeGrantBusy || running"
            :title="`只让这一次运行执行 ${cmdBlock.command}，不写入任何配置`"
            @click="allowShellCommand('once')"
          >
            仅本次
          </button>
          <button
            class="ai-grant-allow is-quiet"
            type="button"
            :disabled="writeGrantBusy || running"
            :title="`只让当前对话执行 ${cmdBlock.command}，其他对话不受影响`"
            @click="allowShellCommand('conversation')"
          >
            本对话
          </button>
          <button
            class="ai-grant-allow is-quiet"
            type="button"
            :disabled="writeGrantBusy || running"
            :title="`把 ${cmdBlock.command} 写进全局命令白名单，对所有对话生效`"
            @click="allowShellCommand('global')"
          >
            全局
          </button>
        </template>
        <button
          class="ai-grant-allow is-ghost"
          type="button"
          title="只收起这条提示，不改白名单"
          @click="ignoreDenial(cmdBlock.code, cmdBlock.command)"
        >
          忽略
        </button>
      </div>
    </div>

    <div class="ai-compose-host">
      <div class="ai-compose">
      <div v-if="atOpen" class="ai-at" role="listbox" aria-label="引用文件与附件">
        <div class="ai-slash-head">
          <span>引用文件（支持 @绝对路径）</span>
          <small>↑↓ 选择 · Enter 带入 · Esc 关闭</small>
        </div>
        <p v-if="workspaceFilesLoading && !atSections.length" class="ai-slash-empty">正在读取工作区…</p>
        <template v-else>
          <div v-for="section in atSections" :key="section.id" class="ai-at-section">
            <div class="ai-at-group-head">{{ section.label }}</div>
            <button
              v-for="file in section.items"
              :key="`${section.id}-${file.path}`"
              type="button"
              class="ai-at-item"
              :data-active="file.flatIndex === atPicked ? 'true' : undefined"
              role="option"
              :aria-selected="file.flatIndex === atPicked"
              :title="file.path"
              @mousedown.prevent="chooseWorkspaceFile(file)"
              @mouseenter="atPicked = file.flatIndex"
            >
              <AppIcon :name="file.kind === 'image' ? 'image' : 'file'" :size="12" />
              <span class="ai-at-copy">
                <b>{{ file.source === 'direct' ? file.path : file.name }}</b>
                <small>
                  <span v-if="file.source === 'direct'" class="ai-at-tag">回车直接作为附件加入</span>
                  <span v-else-if="file.source === 'recent'" class="ai-at-path">{{ file.relative }}</span>
                  <span v-else-if="file.source === 'workspace' && file.relative !== file.name" class="ai-at-path">{{ file.relative }}</span>
                  <template v-if="file.size">{{ formatAttachmentSize(file.size) }}</template>
                </small>
              </span>
            </button>
          </div>
          <p v-if="!atItems.length" class="ai-slash-empty">没有匹配的文件，也可直接输入 @C:\... 绝对路径带入。</p>
        </template>
      </div>
      <div v-if="slashOpen" class="ai-slash" role="listbox" aria-label="快捷指令">
        <div class="ai-slash-head">
          <span>快捷指令</span>
          <small>↑↓ 选择 · Enter 执行 · Esc 关闭</small>
        </div>
        <button
          v-for="(item, index) in slashItems"
          :key="item.name"
          type="button"
          class="ai-slash-item"
          :data-active="index === slashIndex ? 'true' : undefined"
          role="option"
          :aria-selected="index === slashIndex"
          @mousedown.prevent="executeSlash(item)"
        >
          <span class="ai-slash-icon"><AppIcon :name="item.icon" :size="12" /></span>
          <span class="ai-slash-copy">
            <b><em>/{{ item.name }}</em>{{ item.label }}</b>
            <small>{{ item.description }}</small>
          </span>
          <kbd v-if="index === slashIndex">Enter</kbd>
        </button>
        <p v-if="!slashItems.length" class="ai-slash-empty">没有匹配的指令。输入 / 查看全部。</p>
      </div>
      <div v-if="visibleQueue.length" class="ai-queue" aria-label="待发送消息">
        <div class="ai-queue-head">
          <span>待发送 {{ visibleQueue.length }}</span>
          <button type="button" @click="queuedMessages = queuedMessages.filter((item) => item.conversationId !== (aiActiveConversationId || 'default'))">清空</button>
        </div>
        <div v-for="item in visibleQueue" :key="item.id" class="ai-queue-item">
          <span>{{ item.text }}</span>
          <button
            type="button"
            :disabled="running && item.attachments.length > 0"
            :title="running ? (item.attachments.length ? '带附件的消息只能排队' : '插入当前任务') : '现在发送'"
            @click="running ? steerQueued(item) : sendQueued(item)"
          >{{ running ? '引导' : '发送' }}</button>
          <button type="button" title="移除" @click="removeQueued(item.id)">×</button>
        </div>
      </div>
      <div class="ai-compose-box">
        <div v-if="scopeChips.length" class="ai-scope-row">
          <span
            v-for="chip in scopeChips"
            :key="chip.key"
            class="ai-scope-chip"
            :data-kind="chip.kind"
            :title="chip.title"
          >
            <AppIcon :name="chip.kind === 'skill' ? 'layers' : chip.kind === 'tool' ? 'tool' : 'spark'" :size="11" :stroke-width="1.8" />
            <b>{{ chip.label }}</b>
            <button v-if="chip.name !== null" type="button" :aria-label="`移除 ${chip.label}`" @click.stop="removeScopeChip(chip)">
              <AppIcon name="close" :size="9" :stroke-width="2.2" />
            </button>
            <button v-else type="button" :aria-label="`查看全部 ${chip.label}`" @click.stop="openCapPanel(chip.kind === 'skill' ? 'skills' : chip.kind === 'tool' ? 'tools' : 'experts')">…</button>
          </span>
        </div>
        <div v-if="attachments.length || attachmentError" class="ai-attachments">
          <span
            v-for="file in attachments"
            :key="file.path"
            class="ai-attachment is-clickable"
            :title="`${file.path}\n点击${file.kind === 'image' ? '预览图片' : '在选项卡中打开'}`"
            @click="openAttachment(file)"
          >
            <AppIcon :name="file.kind === 'image' ? 'image' : 'file'" :size="11" />
            <b>{{ file.name }}</b>
            <small>{{ formatAttachmentSize(file.size) }}</small>
            <button type="button" title="移除附件" :aria-label="`移除 ${file.name}`" @click.stop="removeAttachment(file.path)">
              <AppIcon name="close" :size="10" :stroke-width="2" />
            </button>
          </span>
          <span v-if="attachmentError" class="ai-attachment-error">{{ attachmentError }}</span>
          <span v-else-if="attachments.some((file) => file.kind === 'image')" class="ai-attachment-note">
            {{ visionEnabled ? '图片会随本轮消息作为视觉输入发送' : visionFallback ? `当前模型不读图，发送时会用「${visionFallback.name || visionFallback.model}」代读图片` : '当前模型不读图，图片只登记路径；到设置里打开“发送图片”或配置一个视觉模型' }}
          </span>
        </div>
        <textarea
          ref="composerEl"
          v-model="draft"
          class="ai-input"
          rows="1"
          placeholder="描述要做的事；输入 / 快捷指令，@ 引用工作区文件，可直接粘贴图片"
          aria-label="对话输入"
          @input="onComposerInput"
          @paste="onComposerPaste"
          @keydown="onComposerKeydown"
        ></textarea>
        <div class="ai-compose-foot">
          <button
            ref="modelTrigger"
            class="ai-model-chip"
            type="button"
            :title="mainAgentIsCli ? '当前主代理是外部 CLI，不使用内置模型' : `当前模型：${modelLabel}。点击切换厂商或模型`"
            :disabled="modelBusy || mainAgentIsCli"
            @click.stop="toggleModelMenu"
          >
            <i :data-tone="statusTone"></i>
            <span>{{ activeModelLabel }}</span>
            <AppIcon name="chevron-down" :size="10" :stroke-width="1.8" class="ai-model-chevron" />
          </button>
          <button class="ai-icon-trigger" type="button" title="添加附件（也可直接粘贴）" aria-label="添加附件" :disabled="attachmentBusy" @click="pickAttachments">
            <AppIcon name="file-plus" :size="13" :stroke-width="1.7" />
          </button>
          <button class="ai-slash-trigger" type="button" title="快捷指令（输入 /）" aria-label="打开快捷指令" @click="openSlashMenu">/</button>
          <label
            v-if="docContextAvailable"
            class="ai-context-doc"
            :data-on="includeDoc ? 'true' : 'false'"
            :title="`${includeDoc ? '会把当前文档作为背景资料发送；仍以你的问题为准' : '默认不发送文档正文；勾选后才作为背景资料'} · ${activeFileMeta}`"
          >
            <input v-model="includeDoc" type="checkbox" aria-label="把当前文档作为背景资料一起发送" />
            <AppIcon name="file" :size="11" :stroke-width="1.7" />
            <span class="ai-context-doc-state">{{ includeDoc ? '文档背景' : '不带文档' }}</span>
          </label>
          <span v-else class="ai-context-empty">
            <AppIcon name="file" :size="11" />{{ activeTab ? '空文档不发送' : '未打开' }}
          </span>
          <button
            class="ai-context-scope"
            type="button"
            :data-on="scopePickedTotal ? 'true' : undefined"
            :title="scopeSummary"
            @click="openCapPanel('skills')"
          >
            <AppIcon name="layers" :size="11" :stroke-width="1.7" />
            <span>组件</span>
            <b v-if="scopePickedTotal">{{ scopePickedTotal }}</b>
          </button>
          <span
            v-if="showsBalance"
            class="ai-balance"
            :data-off="canQueryBalance || balanceConsoleUrl ? undefined : 'true'"
            :title="balanceTitle"
            @click="balanceConsoleUrl ? openBalanceConsole() : canQueryBalance && refreshBalance(true)"
          >{{ balanceText }}</span>
          <button v-if="running" class="ai-send ai-send-stop" type="button" title="停止" aria-label="停止" @click="stop">
            <AppIcon name="stop" :size="12" :stroke-width="1.8" />
          </button>
          <button
            v-if="running && draft.trim()"
            class="ai-send ai-send-followup"
            type="button"
            :disabled="modelBusy"
            :title="followUpMode === 'queue' ? '加入队列（Enter）' : '插入当前任务（Enter）'"
            :aria-label="followUpMode === 'queue' ? '加入队列' : '插入当前任务'"
            @click="send()"
          >
            <AppIcon name="send" :size="12" :stroke-width="1.9" />
          </button>
          <button v-else-if="!running" class="ai-send" type="button" :disabled="!canSend" title="发送（Enter）" aria-label="发送" @click="send()">
            <AppIcon name="send" :size="13" :stroke-width="1.9" />
          </button>
        </div>
      </div>
    </div>

      <div v-if="modelMenuOpen" class="ai-model-pop" @pointerdown.stop>
        <div class="ai-model-head">
          <span>选择模型</span>
          <small>{{ modelOptions.length }} 个可用模型</small>
        </div>
        <div class="ai-model-list">
          <button
            v-for="option in modelOptions"
            :key="option.key"
            type="button"
            class="ai-model-item"
            :data-active="modelActive(option.profile, option.model) ? 'true' : undefined"
            :disabled="modelBusy"
            @click="switchModel(option.profile.id, option.model)"
          >
            <span class="ai-model-item-icon"><AppIcon name="spark" :size="14" :stroke-width="1.6" /></span>
            <span class="ai-model-item-copy">
              <b>{{ option.model }}</b>
              <small>{{ option.hint }}</small>
            </span>
            <span class="ai-model-item-side">
              <AppIcon v-if="modelActive(option.profile, option.model)" name="check" :size="13" :stroke-width="2" />
            </span>
          </button>
        </div>
        <p v-if="!modelOptions.length" class="ai-model-empty">还没有可用模型，先去设置里补齐模型名。</p>
        <p v-if="running" class="ai-model-note">运行中可切换；本轮下一次模型请求生效。</p>
        <div class="ai-reason" :class="{ disabled: !activeProfile || reasoningSaving }">
          <div class="ai-reason-head">
            <span>推理强度</span>
            <b>{{ reasoningSaving ? '保存中…' : reasoningLabel(reasoningPending) }}</b>
          </div>
          <input
            type="range"
            min="0"
            max="4"
            step="1"
            :value="reasoningPending"
            :disabled="!activeProfile || reasoningSaving"
            :style="{ '--reason-progress': `${(reasoningPending / 4) * 100}%` }"
            :aria-label="`推理强度：${reasoningLabel(reasoningPending)}`"
            @input="previewReasoning"
            @change="commitReasoning"
          />
          <div class="ai-reason-scale"><span>自动</span><span>低</span><span>中</span><span>高</span><span>最高</span></div>
          <p>按当前厂商自动映射；不是所有模型都支持，报错时退回“自动”。</p>
        </div>
        <div class="ai-model-foot">
          <button class="ai-model-manage" type="button" @click="openAiSettings()">管理厂商、模型与 Key…</button>
        </div>
      </div>
    </div>

    <div v-if="attachmentPreview" class="ai-lightbox" @click.self="closeAttachmentPreview">
      <div class="ai-lightbox-card" role="dialog" aria-modal="true" :aria-label="attachmentPreview.name">
        <div class="ai-lightbox-head">
          <b :title="attachmentPreview.path">{{ attachmentPreview.name }}</b>
          <div>
            <button type="button" @click="revealAttachment(attachmentPreview.path)">定位</button>
            <button type="button" title="关闭预览" @click="closeAttachmentPreview">
              <AppIcon name="close" :size="13" :stroke-width="2" />
            </button>
          </div>
        </div>
        <img :src="attachmentPreview.url" :alt="attachmentPreview.name" />
      </div>
    </div>
      <Teleport to="body" :disabled="!capAppLevel">
      <div v-if="capOpen" class="ai-cap-mask" :data-mode="capMode" @click.self="closeCapPanel">
        <div class="ai-cap" :data-mode="capMode" :data-kind="capKind" role="dialog" aria-modal="true" :aria-label="capKind === 'skills' ? '选择技能' : capKind === 'tools' ? '选择工具' : '指定专家'">
          <button class="ai-cap-close" type="button" aria-label="关闭面板" @click="closeCapPanel">
            <AppIcon name="close" :size="12" :stroke-width="1.9" />
          </button>
          <header class="ai-cap-head">
            <div v-if="capDetail" class="ai-cap-title">
              <button class="ai-cap-back" type="button" @click="closeCapDetail">← 返回列表</button>
              <strong>{{ capDetail.title }}</strong>
              <span>{{ capDetail.kind === 'skill' ? '技能' : '工具' }}</span>
            </div>
            <template v-else>
              <div class="ai-cap-title">
                <strong>{{ capKind === 'skills' ? '技能面板' : capKind === 'tools' ? '工具面板' : '专家（主代理）' }}</strong>
                <span v-if="capKind === 'skills'">{{ capItems.length }} 个可选 · 勾选后本对话只用这些技能</span>
                <span v-else-if="capKind === 'tools'">{{ capItems.length }} 个可选 · 勾选只是「优先使用」，其余工具照旧可见</span>
                <span v-else>选谁以主代理身份执行本轮；子代理由它自己派发</span>
              </div>
              <label v-if="capKind !== 'experts'" class="ai-cap-search">
                <AppIcon name="search" :size="12" />
                <input v-model="capQuery" :placeholder="capKind === 'skills' ? '搜索技能、用途或来源…' : '搜索工具、能力域…'" />
                <button v-if="capQuery" type="button" aria-label="清空搜索" @click="capQuery = ''">×</button>
              </label>
              <div class="ai-cap-tabs">
                <button type="button" :data-active="capKind === 'skills' ? 'true' : undefined" @click="switchCapKind('skills')">
                  技能 <em>{{ skills.length }}</em>
                </button>
                <button type="button" :data-active="capKind === 'tools' ? 'true' : undefined" @click="switchCapKind('tools')">
                  工具 <em>{{ toolCatalog.length }}</em>
                </button>
                <button type="button" :data-active="capKind === 'experts' ? 'true' : undefined" @click="switchCapKind('experts')">
                  专家 <em>{{ expertOptions.length }}</em>
                </button>
              </div>
              <div v-if="capKind !== 'experts'" class="ai-cap-filters">
                <button type="button" :data-active="capGroup === 'all' ? 'true' : undefined" @click="capGroup = 'all'">
                  全部 <em>{{ capItems.length }}</em>
                </button>
                <button
                  v-for="group in capGroups"
                  :key="group.key"
                  type="button"
                  :data-active="capGroup === group.key ? 'true' : undefined"
                  @click="capGroup = group.key"
                >
                  {{ group.label }} <em>{{ group.count }}</em>
                </button>
              </div>
            </template>
          </header>

          <div v-if="!capDetail && capKind === 'experts'" class="ai-cap-experts">
            <div
              v-for="item in expertOptions"
              :key="`expert-${item.id || 'main'}`"
              class="ai-cap-card"
              role="radio"
              tabindex="0"
              :aria-checked="capDraft.includes(item.id) || (!item.id && !capDraft.length)"
              :data-picked="capDraft.includes(item.id) || (!item.id && !capDraft.length) ? 'true' : undefined"
              @click="pickExpert(item.id)"
              @keydown.enter.prevent="pickExpert(item.id)"
              @keydown.space.prevent="pickExpert(item.id)"
            >
              <span class="ai-cap-mark" data-kind="expert">
                <AppIcon name="spark" :size="14" :stroke-width="1.7" />
              </span>
              <span class="ai-cap-body">
                <b>{{ item.name }}</b>
                <small>{{ item.summary }}</small>
                <span class="ai-cap-meta">
                  <span class="ai-cap-tags">
                    <i>{{ item.role }}</i>
                    <i v-for="(tag, i) in item.tags" :key="`${item.id}-tag-${i}`">{{ tag }}</i>
                  </span>
                </span>
              </span>
              <span class="ai-cap-check">{{ capDraft.includes(item.id) || (!item.id && !capDraft.length) ? '✓' : '' }}</span>
            </div>
          </div>

          <div v-if="capDetail" class="ai-cap-detail">
            <p class="ai-cap-detail-desc">{{ capDetail.desc }}</p>
            <dl class="ai-cap-detail-meta">
              <template v-for="row in capDetail.rows" :key="`${capDetail.id}-${row.k}`">
                <dt>{{ row.k }}</dt>
                <dd>{{ row.v }}</dd>
              </template>
            </dl>
            <template v-if="capDetail.kind === 'tool'">
              <h4 class="ai-cap-detail-h">参数</h4>
              <pre class="ai-cap-detail-code">{{ capDetail.paramsText }}</pre>
            </template>
            <template v-else>
              <h4 class="ai-cap-detail-h">SKILL.md</h4>
              <p v-if="capDetailLoading" class="ai-cap-detail-hint">读取中…</p>
              <div v-else-if="capDetailBody" class="ai-cap-detail-md ai-markdown" v-html="renderMarkdown(capDetailBody)"></div>
              <p v-else class="ai-cap-detail-hint">读不到正文，可能已被移动或删除。</p>
            </template>
          </div>

          <div v-else-if="capKind !== 'experts' && capList.length" class="ai-cap-grid">
            <div
              v-for="item in capList"
              :key="item.id"
              class="ai-cap-card"
              role="button"
              tabindex="0"
              :data-picked="capDraft.includes(item.id) ? 'true' : undefined"
              :aria-pressed="capDraft.includes(item.id)"
              @click="toggleCapItem(item.id)"
              @keydown.enter.prevent="toggleCapItem(item.id)"
              @keydown.space.prevent="toggleCapItem(item.id)"
            >
              <span class="ai-cap-mark" :data-kind="item.kind">
                <AppIcon :name="item.kind === 'skill' ? 'layers' : 'tool'" :size="14" :stroke-width="1.7" />
              </span>
              <span class="ai-cap-body">
                <b>{{ item.title }}</b>
                <small>{{ item.summary }}</small>
                <span class="ai-cap-meta">
                  <span class="ai-cap-tags">
                    <i v-for="(tag, i) in item.tags" :key="`${item.id}-${i}`">{{ tag }}</i>
                  </span>
                  <button class="ai-cap-more" type="button" :aria-label="`查看 ${item.title} 的详情`" @click.stop="openCapDetail(item)">
                    详情<span aria-hidden="true">›</span>
                  </button>
                </span>
              </span>
              <span class="ai-cap-check">{{ capDraft.includes(item.id) ? '✓' : '' }}</span>
            </div>
          </div>
          <p v-else-if="capKind !== 'experts'" class="ai-cap-empty">
            <template v-if="capItems.length">没有匹配项，换个关键词或分类。</template>
            <template v-else-if="capKind === 'skills'">还没有安装技能包，先去「AI 工作台 > 扩展」导入。</template>
            <template v-else-if="toolCatalogLoading">正在读取工具清单…</template>
            <template v-else>工具清单为空：{{ toolCatalogError || '内核没有返回工具' }}
              <button class="ai-cap-retry" type="button" @click.stop="loadToolCatalog">重新读取</button>
            </template>
          </p>
          <footer v-if="!capDetail" class="ai-cap-foot">
            <span v-if="capKind === 'experts'">当前：{{ expertName }}</span>
            <span v-else>已选 {{ capDraft.length }} 个</span>
            <div class="ai-cap-foot-acts">
              <template v-if="capKind !== 'experts'">
                <button type="button" @click="capSelectAll">全选当前筛选</button>
                <button type="button" @click="capClearAll">清空</button>
              </template>
              <button type="button" @click="closeCapPanel">取消</button>
              <button type="button" class="is-primary" @click="commitCapPanel">确定</button>
            </div>
          </footer>
          <footer v-else class="ai-cap-foot">
            <span>{{ capDraft.includes(capDetail.id) ? '本对话已勾选' : '本对话未勾选' }}</span>
            <div class="ai-cap-foot-acts">
              <button type="button" @click="closeCapDetail">返回列表</button>
              <button type="button" class="is-primary" @click="toggleCapItem(capDetail.id)">
                {{ capDraft.includes(capDetail.id) ? '取消勾选' : '勾选这个' }}
              </button>
            </div>
          </footer>
        </div>
      </div>
      </Teleport>
  </section>
</template>

<style scoped>
.ai-chat {
  position: relative;
  z-index: 1;
  display: flex;
  flex: 1;
  min-height: 0;
  container-type: inline-size;
  flex-direction: column;
  color: var(--el-text-color-primary);
  background:
    radial-gradient(700px 260px at 82% -8%, color-mix(in srgb, var(--el-color-primary) 7%, transparent), transparent 70%),
    var(--md-surface);
}

/* ---------------- 运行视图：右侧抽屉 ---------------- */
.ai-run-layer {
  position: absolute;
  inset: 0;
  z-index: 60;
  display: flex;
  justify-content: flex-end;
}
.ai-run-backdrop {
  position: absolute;
  inset: 0;
  border: 0;
  padding: 0;
  background: color-mix(in srgb, #000 18%, transparent);
  cursor: default;
}
.ai-run-drawer {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(420px, 96%);
  height: 100%;
  min-height: 0;
  border-left: 1px solid var(--md-border);
  background: var(--md-surface);
  box-shadow: -18px 0 40px color-mix(in srgb, #000 16%, transparent);
  animation: ai-run-in 160ms ease-out;
}
@keyframes ai-run-in {
  from { transform: translateX(14px); opacity: 0; }
  to { transform: translateX(0); opacity: 1; }
}
.ai-run-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--md-border) 70%, transparent);
}
.ai-run-head strong { display: block; font-size: 13px; }
.ai-run-head small { display: block; margin-top: 2px; font-size: 11px; color: var(--el-text-color-secondary); }
.ai-run-empty {
  margin: 16px 14px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-secondary);
}
.ai-run-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  padding: 8px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--md-border) 55%, transparent);
}
.ai-run-picker {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
}
.ai-run-picker > span { flex: none; }
.ai-run-picker select {
  flex: 1;
  min-width: 0;
  height: 29px;
  padding: 0 8px;
  border: 1px solid var(--md-border);
  border-radius: 6px;
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.ai-run-picker select:focus { outline: none; border-color: color-mix(in srgb, var(--el-color-primary) 45%, var(--md-border)); }
.ai-run-count { flex: none; color: var(--el-text-color-placeholder); font-size: 10px; font-variant-numeric: tabular-nums; }
.ai-run-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px 18px;
}
.ai-run-goal {
  margin: 0 0 4px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.ai-run-meta { margin: 0 0 10px; font-size: 11px; color: var(--el-text-color-secondary); }
.ai-run-section { margin-top: 12px; }
.ai-run-section h4 {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 0 0 6px;
  font-size: 12px;
}
.ai-run-section h4 span {
  font-size: 10px;
  font-weight: 500;
  letter-spacing: .04em;
  color: var(--el-text-color-secondary);
}
.ai-run-cache {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.ai-run-cache li {
  display: grid;
  grid-template-columns: 82px minmax(0, 1fr);
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid color-mix(in srgb, var(--md-border) 72%, transparent);
  border-radius: 6px;
  background: color-mix(in srgb, var(--md-surface) 72%, transparent);
  font-size: 10px;
  line-height: 1.45;
}
.ai-run-cache b { color: var(--el-text-color-secondary); font-weight: 600; }
.ai-run-cache span { min-width: 0; color: var(--el-text-color-regular); word-break: break-word; }
.ai-run-checks { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
.ai-run-checks li {
  display: grid;
  grid-template-columns: 16px 58px minmax(0, 1fr);
  align-items: baseline;
  gap: 4px;
  padding: 4px 6px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--md-border) 18%, transparent);
  font-size: 11px;
}
.ai-run-checks i { font-style: normal; font-weight: 700; }
.ai-run-checks b { font-weight: 600; }
.ai-run-checks span { color: var(--el-text-color-secondary); overflow-wrap: anywhere; }
.ai-run-checks li[data-ok="yes"] i { color: #2f9e5f; }
.ai-run-checks li[data-ok="no"] i { color: #d05353; }
.ai-run-checks li[data-ok="na"] i { color: var(--el-text-color-secondary); }
.ai-run-member { padding: 6px 8px; border: 1px solid var(--md-border); border-radius: 6px; font-size: 11px; }
.ai-run-member + .ai-run-member { margin-top: 6px; }
.ai-run-member ul { margin: 4px 0 0; padding-left: 16px; color: var(--el-text-color-secondary); line-height: 1.6; }
.ai-run-member p { margin: 4px 0 0; color: var(--el-text-color-secondary); }
.ai-run-note { margin: 14px 0 0; font-size: 10px; line-height: 1.6; color: var(--el-text-color-secondary); }
.ai-run-next {
  margin-top: 14px;
  border: 1px solid color-mix(in srgb, var(--md-border) 72%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--md-border) 10%, transparent);
}
.ai-run-next summary {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  list-style: none;
  cursor: pointer;
}
.ai-run-next summary::-webkit-details-marker { display: none; }
.ai-run-next summary span { font-size: 11.5px; font-weight: 600; }
.ai-run-next summary small { margin-left: auto; color: var(--el-text-color-placeholder); font-size: 10px; font-weight: 400; }
.ai-run-next summary::after { content: '▾'; color: var(--el-text-color-placeholder); font-size: 9px; transition: transform .15s; }
.ai-run-next[open] summary::after { transform: rotate(180deg); }
.ai-run-next .ai-run-checks { padding: 0 8px 8px; }

/* ---------------- 顶部：固定两行，窄面板也不把标题压成竖排 ---------------- */
.ai-head {
  display: flex;
  align-items: stretch;
  gap: 0;
  flex: 0 0 auto;
  min-width: 0;
  padding: 8px 12px 6px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--md-border) 52%, transparent);
  background: color-mix(in srgb, var(--md-surface) 78%, transparent);
  backdrop-filter: blur(14px);
}
.ai-head-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  width: 100%;
}
.ai-head {
  flex-direction: column;
}
.ai-head-row:first-child { min-height: 26px; }
.ai-chat.is-docked .ai-head-row.is-drag { cursor: grab; user-select: none; }
.ai-chat.is-docked .ai-head-row.is-drag:active { cursor: grabbing; }
.ai-head-row.is-sub {
  min-height: 24px;
  padding-top: 1px;
}
.ai-head-mark {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  flex: 0 0 22px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
}
.ai-head-title {
  flex: 0 0 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 12px;
  font-weight: 650;
  letter-spacing: 0.01em;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
  writing-mode: horizontal-tb;
}
.ai-context-pop {
  position: absolute;
  top: 78px;
  right: 8px;
  z-index: 50;
  box-sizing: border-box;
  width: min(360px, calc(100% - 16px));
  max-height: calc(100% - 88px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--md-border) 85%, transparent);
  border-radius: 12px;
  background: var(--md-surface);
  box-shadow: 0 18px 40px -18px rgb(0 0 0 / 35%);
}
.ai-context-pop-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.ai-context-pop-head strong { font-size: 12px; }
.ai-context-pop-head button { border: 0; background: transparent; color: var(--el-text-color-secondary); cursor: pointer; padding: 2px; }
.ai-context-pop-total { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }
.ai-context-pop-total b { font-size: 24px; line-height: 1; color: var(--el-text-color-primary); }
.ai-context-pop-total span { color: var(--el-text-color-secondary); font-size: 10px; }
.ai-context-pop-sub { margin: 0 0 8px; color: var(--el-text-color-placeholder); font-size: 9.5px; line-height: 1.45; }
.ai-context-pop-stack { display: flex; width: 100%; height: 6px; overflow: hidden; border-radius: 99px; background: color-mix(in srgb, var(--md-border) 55%, transparent); margin-bottom: 8px; }
.ai-context-pop-stack i { display: block; height: 100%; }
.ai-context-pop-legend { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; list-style: none; }
.ai-context-pop-legend li { display: flex; align-items: center; gap: 7px; font-size: 10.5px; color: var(--el-text-color-secondary); }
.ai-context-pop-legend i { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 7px; }
.ai-context-pop-legend b { margin-left: auto; color: var(--el-text-color-primary); font-weight: 600; }
.ai-context-pop-budget { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; padding-top: 9px; border-top: 1px solid var(--md-border); font-size: 10.5px; color: var(--el-text-color-secondary); }
.ai-context-pop-budget select { border: 1px solid var(--md-border); border-radius: 6px; background: var(--md-surface); color: inherit; padding: 3px 6px; font: inherit; }
.ai-context-pop-note { margin: 8px 0 0; color: var(--el-text-color-placeholder); font-size: 9.5px; line-height: 1.5; }
.ai-context-pop-other-note { margin: 6px 0 0; color: var(--el-text-color-placeholder); font-size: 9.5px; line-height: 1.5; }
.ai-context-pop-empty { margin: 6px 0; color: var(--el-text-color-placeholder); font-size: 10px; }
.ai-head-metrics.is-clickable { cursor: pointer; }
.ai-head-metrics {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 0 0 auto;
  box-sizing: border-box;
  width: 100%;
  height: 24px;
  margin-top: 4px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, var(--md-border) 82%, transparent);
  border-radius: 6px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.ai-head-metrics:hover {
  border-color: color-mix(in srgb, var(--el-color-primary) 28%, var(--md-border));
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}
.ai-head-metrics:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--el-color-primary) 42%, transparent);
  outline-offset: 1px;
}
.ai-head-metrics > span:not(.ai-context-strip-track) { flex: 0 0 auto; }
.ai-head-metrics b { color: var(--el-text-color-regular); font-weight: 650; }
.ai-head-metrics-context { flex: 0 0 auto; }
.ai-head-metrics-context.is-empty,
.ai-head-metrics-context.is-empty b { color: var(--el-text-color-placeholder); font-weight: 500; }
.ai-context-strip-track {
  flex: 0 1 96px;
  width: 96px;
  min-width: 64px;
  max-width: 96px;
  height: 5px;
  overflow: hidden;
  border-radius: 99px;
  background: color-mix(in srgb, var(--md-border) 62%, transparent);
}
.ai-context-strip-track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--el-color-primary);
  transition: width 0.2s;
}
.ai-context-strip-track.is-over {
  background: color-mix(in srgb, var(--el-color-danger) 16%, transparent);
}
.ai-context-strip-track.is-over i {
  background: repeating-linear-gradient(
    135deg,
    var(--el-color-danger) 0 3px,
    color-mix(in srgb, var(--el-color-danger) 45%, var(--md-surface)) 3px 6px
  );
}
.ai-context-over-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 14px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--el-color-danger);
  color: #fff;
  font-size: 9px;
  font-weight: 800;
  line-height: 1;
  cursor: help;
}
.ai-head-metrics-cache { flex: 0 0 auto; margin-left: auto; color: var(--el-text-color-secondary); }
.ai-context-strip-caret {
  flex: 0 0 auto;
  color: var(--el-text-color-placeholder);
  transition: transform 0.15s;
}
.ai-context-strip-caret.is-open { transform: rotate(180deg); }
.ai-head-metrics[data-over='true'] .ai-head-metrics-context,
.ai-head-metrics[data-over='true'] .ai-head-metrics-context b,
.ai-head-metrics[data-over='true'] .ai-head-metrics-cache,
.ai-head-metrics[data-over='true'] .ai-head-metrics-cache b { color: var(--el-color-danger); }
.ai-head-scope {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--el-text-color-placeholder);
  font-size: 9.5px;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-chat:not(.is-docked) .ai-head {
  padding: 6px 10px 5px 12px;
}
/* 悬浮时 FloatingPanel 已有标题栏，这里不再重复一行“AI 对话”。 */
.ai-chat:not(.is-docked) .ai-head-row.is-drag { display: none; }
.ai-chat.is-docked .ai-state.is-compact { display: none; }
.ai-state.is-compact { max-width: 54px; font-size: 8.5px; }
.ai-chat:not(.is-docked) .ai-head-mark { display: none; }
.ai-state {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
  max-width: 92px;
  overflow: hidden;
  color: var(--el-text-color-secondary);
  font-size: 9px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-state > span { overflow: hidden; text-overflow: ellipsis; }
.ai-state i {
  width: 5px;
  height: 5px;
  flex: 0 0 5px;
  border-radius: 50%;
  background: var(--el-color-success);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-success) 12%, transparent);
}
.ai-state[data-tone='demo'] i { background: var(--el-color-warning); box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-warning) 12%, transparent); }
.ai-state[data-tone='run'] i { background: var(--el-color-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-primary) 16%, transparent); }
.ai-state b { font-weight: 500; opacity: 0.72; }
.ai-model-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: min(42%, 190px);
  height: 22px;
  padding: 0 6px;
  border: 1px solid color-mix(in srgb, var(--md-border) 85%, transparent);
  border-radius: 6px;
  background: color-mix(in srgb, var(--md-soft-bg) 62%, transparent);
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 9px;
  cursor: pointer;
}
.ai-model-chip > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-model-chip:hover { border-color: color-mix(in srgb, var(--el-color-primary) 34%, var(--md-border)); color: var(--el-text-color-primary); }
.ai-model-chip:disabled { opacity: 0.6; cursor: default; }
.ai-model-chip i {
  width: 5px;
  height: 5px;
  flex: 0 0 5px;
  border-radius: 50%;
  background: var(--el-color-success);
}
.ai-model-chip i[data-tone='demo'] { background: var(--el-color-warning); }
.ai-model-chip i[data-tone='run'] { background: var(--el-color-primary); }
.ai-model-chevron { flex: 0 0 auto; opacity: 0.55; }
.ai-model-pop {
  position: absolute;
  bottom: calc(100% - 2px);
  left: 50%;
  z-index: 4000;
  display: flex;
  width: min(880px, calc(100% - clamp(32px, 8vw, 72px)));
  max-height: min(460px, 58vh);
  flex-direction: column;
  overflow: hidden;
  padding: 8px 8px 0;
  border: 1px solid color-mix(in srgb, var(--md-border) 78%, transparent);
  border-radius: 22px;
  background: color-mix(in srgb, var(--md-surface) 96%, var(--md-soft-bg));
  box-shadow:
    0 28px 70px rgb(15 23 42 / 20%),
    0 4px 14px rgb(15 23 42 / 8%);
  transform: translateX(-50%);
}
.ai-model-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 12px 10px;
  color: var(--el-text-color-regular);
  font-size: 12px;
  font-weight: 600;
}
.ai-model-head small { color: var(--el-text-color-placeholder); font-size: 9.5px; font-weight: 400; }
.ai-model-list {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  overflow: auto;
  padding: 0 2px 8px;
  overscroll-behavior: contain;
}
.ai-model-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  padding: 7px 10px;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: var(--el-text-color-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ai-model-item:hover { background: color-mix(in srgb, var(--md-soft-bg) 72%, transparent); }
.ai-model-item[data-active='true'] { background: color-mix(in srgb, var(--el-color-primary) 8%, transparent); }
.ai-model-item:disabled { opacity: 0.5; cursor: default; }
.ai-model-item-icon {
  display: grid;
  flex: 0 0 24px;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--el-color-primary) 7%, transparent);
  color: var(--el-text-color-secondary);
}
.ai-model-item-copy { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 2px; }
.ai-model-item-copy b { overflow: hidden; font-size: 12px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.ai-model-item-copy small { overflow: hidden; color: var(--el-text-color-placeholder); font-size: 9.5px; text-overflow: ellipsis; white-space: nowrap; }
.ai-model-item-side { display: grid; flex: 0 0 18px; place-items: center; color: var(--el-color-primary); }
.ai-model-empty, .ai-model-note { margin: 4px 12px 8px; color: var(--el-text-color-placeholder); font-size: 10px; line-height: 1.6; }
.ai-reason { padding: 9px 12px 10px; border-top: 1px solid color-mix(in srgb, var(--md-border) 64%, transparent); }
.ai-reason.disabled { opacity: 0.55; }
.ai-reason-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--el-text-color-secondary); font-size: 10px; }
.ai-reason-head b { color: var(--el-color-primary); font-size: 10px; font-weight: 600; }
.ai-reason input[type='range'] { width: 100%; height: 16px; margin: 5px 0 0; appearance: none; -webkit-appearance: none; background: transparent; cursor: pointer; }
.ai-reason input[type='range']::-webkit-slider-runnable-track { height: 6px; border-radius: 99px; background: linear-gradient(90deg, var(--el-color-primary) 0%, var(--el-color-primary) var(--reason-progress, 0%), color-mix(in srgb, var(--md-border) 72%, transparent) var(--reason-progress, 0%), color-mix(in srgb, var(--md-border) 72%, transparent) 100%); }
.ai-reason input[type='range']::-webkit-slider-thumb { width: 15px; height: 15px; margin-top: -4.5px; appearance: none; -webkit-appearance: none; border: 2px solid var(--el-color-primary); border-radius: 50%; background: var(--md-surface); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18); }
.ai-reason input[type='range']:focus-visible { outline: none; }
.ai-reason input[type='range']:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-primary) 22%, transparent); }
.ai-reason.disabled input[type='range'] { cursor: not-allowed; }
.ai-reason-scale { display: flex; justify-content: space-between; margin-top: 1px; color: var(--el-text-color-placeholder); font-size: 8.5px; }
.ai-reason p { margin: 5px 0 0; color: var(--el-text-color-placeholder); font-size: 9px; line-height: 1.45; }
.ai-model-foot { flex: 0 0 auto; border-top: 1px solid color-mix(in srgb, var(--md-border) 64%, transparent); }
.ai-model-manage {
  width: 100%;
  padding: 11px 12px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 10.5px;
  text-align: left;
  cursor: pointer;
}
.ai-model-manage:hover { color: var(--el-color-primary); }
.ai-balance {
  flex: 0 0 auto;
  padding: 2px 5px;
  border: 1px solid color-mix(in srgb, var(--el-color-success) 24%, transparent);
  border-radius: 5px;
  background: color-mix(in srgb, var(--el-color-success) 7%, transparent);
  color: color-mix(in srgb, var(--el-color-success) 82%, var(--el-text-color-primary));
  font: inherit;
  font-size: 9px;
  cursor: pointer;
  white-space: nowrap;
}
.ai-balance:disabled { opacity: 0.55; cursor: default; }
.ai-balance[data-off='true'] { border-color: color-mix(in srgb, var(--md-border) 80%, transparent); background: transparent; color: var(--el-text-color-placeholder); opacity: 0.8; }
.ai-head-actions { display: flex; flex: 0 0 auto; align-items: center; gap: 2px; }
.ai-tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 9.5px;
  cursor: pointer;
  white-space: nowrap;
}
.ai-tool-btn:hover { background: color-mix(in srgb, var(--md-soft-bg) 76%, transparent); color: var(--el-text-color-primary); }
.ai-tool-btn.icon-only { width: 26px; padding: 0; justify-content: center; }
.ai-perm { position: relative; flex: 0 0 auto; }
.ai-perm > summary { list-style: none; }
.ai-perm > summary::-webkit-details-marker { display: none; }
.ai-perm.is-locked > summary { opacity: .72; cursor: not-allowed; }
.ai-perm-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  width: 268px;
  padding: 9px;
  border: 1px solid var(--md-border);
  border-radius: 12px;
  background: var(--md-surface);
  box-shadow: 0 16px 38px rgb(0 0 0 / 18%);
}
.ai-perm-menu.is-floating {
  position: fixed;
  right: auto;
  top: auto;
  z-index: 1200;
  box-sizing: border-box;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.ai-perm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 1px 3px 8px;
  color: var(--el-text-color-placeholder);
  font-size: 9.5px;
  letter-spacing: .03em;
}
.ai-perm-scope {
  margin: 0 0 7px;
  padding: 7px 9px;
  border: 1px solid color-mix(in srgb, var(--md-border) 78%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--md-soft-bg) 58%, transparent);
}
.ai-perm-scope-row { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; font-size: 10px; color: var(--el-text-color-secondary); }
.ai-perm-scope-row b { min-width: 0; overflow: hidden; color: var(--el-text-color-primary); font-size: 10.5px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.ai-perm-grants { margin-top: 5px; padding-top: 5px; border-top: 1px solid color-mix(in srgb, var(--md-border) 65%, transparent); }
.ai-perm-grants summary { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; color: var(--el-text-color-placeholder); font-size: 9.5px; cursor: pointer; list-style: none; }
.ai-perm-grants summary::-webkit-details-marker { display: none; }
.ai-perm-grants summary b { color: var(--el-text-color-secondary); font-size: 9.5px; font-weight: 500; }
.ai-perm-grant-body { display: flex; flex-direction: column; gap: 4px; padding: 6px 0 1px; }
.ai-perm-grant-label { color: var(--el-text-color-placeholder); font-size: 8.5px; }
.ai-perm-dirs { display: flex; flex-wrap: wrap; gap: 4px; }
.ai-perm-dir { display: inline-flex; align-items: center; gap: 2px; max-width: 100%; padding: 1px 2px 1px 6px; border: 1px solid var(--md-border); border-radius: 5px; background: var(--md-surface); font-size: 9px; }
.ai-perm-dir-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--el-text-color-regular); }
.ai-perm-dir-x { display: grid; place-items: center; width: 13px; height: 13px; border: 0; border-radius: 3px; background: transparent; color: var(--el-text-color-placeholder); font-size: 10px; line-height: 1; cursor: pointer; }
.ai-perm-dir-x:hover:not(:disabled) { background: color-mix(in srgb, var(--el-color-danger) 12%, transparent); color: var(--el-color-danger); }
.ai-perm-dir-x:disabled { opacity: .5; cursor: default; }
.ai-perm-list { display: flex; flex-direction: column; gap: 1px; }
.ai-perm-item {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ai-perm-item:hover { background: var(--md-soft-bg); }
.ai-perm-item[data-active='true'] { background: color-mix(in srgb, var(--el-color-primary) 9%, transparent); color: var(--el-color-primary); }
.ai-perm-item:disabled { opacity: .55; cursor: wait; }
.ai-perm-item-name { flex: 1; font-size: 11.5px; font-weight: 550; }
.ai-perm-level { color: var(--el-text-color-placeholder); font-size: 8.5px; font-weight: 500; letter-spacing: .02em; }
.ai-perm-item[data-active='true'] .ai-perm-level { color: color-mix(in srgb, var(--el-color-primary) 72%, var(--el-text-color-secondary)); }
.ai-perm-item > :deep(svg) { flex: none; }
.ai-perm-error { margin: 5px 4px 0; color: var(--el-color-danger); font-size: 9.5px; line-height: 1.4; }
.ai-perm-ui-toggle { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 5px; padding: 8px 8px 1px; border-top: 1px solid color-mix(in srgb, var(--md-border) 65%, transparent); color: var(--el-text-color-secondary); font-size: 10px; cursor: pointer; }
.ai-perm-switch { position: relative; display: inline-flex; width: 28px; height: 16px; flex: none; }
.ai-perm-switch input { position: absolute; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.ai-perm-switch i { position: absolute; inset: 0; border-radius: 999px; background: var(--el-border-color); transition: background .15s; pointer-events: none; }
.ai-perm-switch i::after { content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgb(0 0 0 / 18%); transition: transform .15s; }
.ai-perm-switch input:checked + i { background: var(--el-color-primary); }
.ai-perm-switch input:checked + i::after { transform: translateX(12px); }
.ai-perm-switch input:disabled { cursor: wait; }
.ai-perm-more { width: 100%; margin-top: 5px; padding: 7px 7px 1px; border: 0; border-top: 1px solid color-mix(in srgb, var(--md-border) 64%, transparent); background: transparent; color: var(--el-text-color-placeholder); font-size: 9.5px; text-align: left; cursor: pointer; }
.ai-perm-more:hover { color: var(--el-color-primary); }

.ai-notice {
  flex: 0 0 auto;
  padding: 5px 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--md-border) 56%, transparent);
  background: color-mix(in srgb, var(--el-color-warning) 8%, var(--md-surface));
  color: var(--el-color-warning);
  font-size: 10px;
  line-height: 1.5;
}
.ai-notice.is-recovered {
  background: color-mix(in srgb, var(--el-color-success) 8%, var(--md-surface));
  color: var(--el-color-success);
}
.ai-notice.is-error {
  background: color-mix(in srgb, var(--el-color-danger) 8%, var(--md-surface));
  color: var(--el-color-danger);
}
.ai-save-error {
  width: 100%;
  border-top: 0;
  border-right: 0;
  border-left: 0;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.ai-save-error:hover { text-decoration: underline; }

/* ---------------- 消息区：助手不套气泡，用户用右对齐柔气泡 ---------------- */
.ai-log-wrap { position: relative; display: flex; flex: 1; min-height: 0; }
.ai-outline {
  position: absolute;
  top: 50%;
  right: 8px;
  z-index: 100;
  display: block;
  width: 18px;
  height: clamp(176px, 54%, 380px);
  padding: 8px 0;
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-surface) 62%, transparent);
  opacity: .72;
  transform: translateY(-50%);
  transition: opacity .16s, background .16s;
}
.ai-outline:hover { background: color-mix(in srgb, var(--md-surface) 90%, transparent); opacity: 1; box-shadow: 0 5px 18px color-mix(in srgb, #000 8%, transparent); }
.ai-outline-current-edge {
  position: absolute;
  left: 4px;
  z-index: 3;
  width: 10px;
  height: 3px;
  border-radius: 99px;
  background: var(--el-text-color-primary);
  opacity: .38;
  pointer-events: none;
}
.ai-outline-current-edge.is-top { top: 2px; }
.ai-outline-current-edge.is-bottom { bottom: 2px; }
.ai-outline-tick { position: absolute; left: 0; width: 18px; height: 10px; padding: 0; border: 0; background: transparent; cursor: pointer; transform: translateY(-50%); }
.ai-outline-tick::before {
  content: '';
  position: absolute;
  top: 50%;
  /* 悬停峰：中心 22×3.8，向两侧平滑收成 7×2 的浅灰短线。 */
  left: calc(6px - (var(--peak, 0) * 8px));
  width: calc(7px + (var(--peak, 0) * 15px));
  height: calc(2px + (var(--peak, 0) * 1.8px));
  border-radius: 99px;
  background: var(--el-text-color-primary);
  opacity: calc(.28 + (var(--peak, 0) * .6));
  transform: translateY(-50%);
  transition: background .14s, width .16s, height .16s, left .16s, opacity .14s, box-shadow .16s;
}
.ai-outline-tick.is-active::before {
  left: 5px;
  width: 9px;
  height: 3px;
  background: var(--el-text-color-primary);
  opacity: .46;
}
.ai-outline-tick.is-peak { z-index: 2; }
.ai-outline-tick.is-peak::before {
  left: -2px;
  width: 22px;
  height: 3.8px;
  background: var(--el-text-color-primary);
  opacity: .88;
  box-shadow: 0 1px 2px color-mix(in srgb, #000 16%, transparent);
}
.ai-outline-tick.is-running::before { background: var(--el-color-warning); }
.ai-outline-tick.is-active.is-running::before { background: var(--el-color-warning); }
.ai-outline-tick.is-peak.is-running::before { background: var(--el-color-warning); }
.ai-outline-tip {
  position: absolute;
  top: 50%;
  right: 24px;
  display: flex;
  width: 248px;
  max-width: min(248px, calc(100vw - 72px));
  flex-direction: column;
  gap: 6px;
  padding: 11px 13px 12px;
  border: 1px solid color-mix(in srgb, var(--md-border) 58%, transparent);
  border-radius: 14px;
  background: var(--md-surface);
  box-shadow: 0 10px 28px color-mix(in srgb, #000 12%, transparent), 0 2px 6px color-mix(in srgb, #000 5%, transparent);
  text-align: left;
  pointer-events: none;
  transform: translateY(-50%);
  z-index: 10;
}
.ai-outline-tip::after {
  content: '';
  position: absolute;
  top: 50%;
  right: -5px;
  width: 9px;
  height: 9px;
  border-top: 1px solid color-mix(in srgb, var(--md-border) 58%, transparent);
  border-right: 1px solid color-mix(in srgb, var(--md-border) 58%, transparent);
  border-radius: 1px;
  background: var(--md-surface);
  transform: translateY(-50%) rotate(45deg);
}
.ai-outline-tip-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ai-outline-tip-head i { flex: none; width: 5px; height: 5px; border-radius: 50%; background: var(--el-text-color-primary); opacity: .55; box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-text-color-primary) 10%, transparent); }
.ai-outline-tip-head b { flex: none; color: var(--el-text-color-secondary); font-size: 10px; font-weight: 600; letter-spacing: .04em; white-space: nowrap; }
.ai-outline-tip-head span { margin-left: auto; color: var(--el-text-color-placeholder); font-size: 9px; letter-spacing: .06em; white-space: nowrap; }
.ai-outline-tip-prompt {
  display: -webkit-box;
  overflow: hidden;
  color: var(--el-text-color-primary);
  font-size: 12px;
  line-height: 1.55;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.ai-outline-tip-answer {
  overflow: hidden;
  border-top: 1px solid color-mix(in srgb, var(--md-border) 45%, transparent);
  padding-top: 6px;
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-back-bottom {
  position: absolute;
  right: 18px;
  bottom: 14px;
  z-index: 6;
  display: inline-flex;
  height: 30px;
  padding: 0 10px 0 8px;
  align-items: center;
  gap: 3px;
  border: 1px solid color-mix(in srgb, var(--md-border) 78%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-surface) 94%, transparent);
  color: var(--el-text-color-regular);
  box-shadow: 0 5px 16px color-mix(in srgb, #000 10%, transparent);
  backdrop-filter: blur(10px);
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
  transition: color .14s, border-color .14s, transform .14s;
}
.ai-back-bottom:hover { color: var(--el-text-color-primary); border-color: color-mix(in srgb, var(--el-color-primary) 42%, var(--md-border)); transform: translateY(-1px); }
.ai-back-bottom:active { transform: translateY(0); }
@container (max-width: 380px) { .ai-outline { display: none; } }
.ai-back-bottom span { white-space: nowrap; }
.ai-log {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 20px;
  padding: 22px clamp(20px, 3vw, 36px) 24px clamp(16px, 2.6vw, 30px);
  overflow-x: hidden;
  overflow-y: auto;
  /* 右侧定位条就是滚动指示器；再留原生滚动条会出现两条竖轨，视觉上像多了个假滑块。 */
  scrollbar-width: none;
}
.ai-log::-webkit-scrollbar { width: 0; height: 0; display: none; }
.ai-log::-webkit-scrollbar-thumb { background: transparent; }
.ai-log > .ai-message,
.ai-log > .ai-welcome {
  width: 100%;
  max-width: min(1120px, 100%);
  margin-right: auto;
  margin-left: auto;
}
.ai-load-earlier {
  align-self: center;
  flex: 0 0 auto;
  padding: 5px 12px;
  border: 1px solid var(--md-border);
  border-radius: 999px;
  background: var(--md-surface);
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
}
.ai-load-earlier:hover {
  border-color: color-mix(in srgb, var(--el-color-primary) 42%, var(--md-border));
  color: var(--el-color-primary);
}
.ai-conversation-state { margin: auto; padding: 24px 10px; color: var(--el-text-color-secondary); font-size: 11.5px; text-align: center; }
.ai-conversation-state.is-error { color: var(--el-color-danger, #c45656); }
/* 切对话时先给一张有呼吸感的骨架，避免正文区整块空白。 */
.ai-conversation-skeleton {
  display: flex;
  width: 100%;
  max-width: min(880px, 100%);
  margin: 0 auto;
  padding: 18px 2px;
  flex-direction: column;
  gap: 10px;
  opacity: .72;
}
.ai-skeleton-row { display: flex; align-items: center; gap: 9px; }
.ai-skeleton-row.is-user { justify-content: flex-end; margin-top: 8px; }
.ai-skeleton-avatar {
  width: 24px;
  height: 24px;
  flex: 0 0 24px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--el-text-color-primary) 8%, var(--md-soft-bg));
}
.ai-skeleton-line,
.ai-skeleton-bubble {
  display: block;
  height: 10px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--el-text-color-primary) 7%, transparent) 0%,
    color-mix(in srgb, var(--el-text-color-primary) 13%, transparent) 42%,
    color-mix(in srgb, var(--el-text-color-primary) 7%, transparent) 78%
  );
  background-size: 220% 100%;
  animation: ai-skeleton-shimmer 1.25s ease-in-out infinite;
}
.ai-skeleton-line.is-title { width: 34%; height: 8px; }
.ai-skeleton-line.is-body { width: 88%; height: 11px; margin-left: 33px; }
.ai-skeleton-line.is-body.short { width: 63%; }
.ai-skeleton-bubble { width: min(58%, 320px); height: 38px; border-radius: 14px 14px 5px 14px; }
@keyframes ai-skeleton-shimmer {
  0% { background-position: 100% 0; }
  100% { background-position: -100% 0; }
}
@media (prefers-reduced-motion: reduce) {
  .ai-skeleton-line,
  .ai-skeleton-bubble { animation: none; }
}

.ai-welcome {
  display: flex;
  flex: 1;
  min-height: 340px;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 11px;
  padding: 34px 0;
  text-align: center;
}
.ai-welcome-mark {
  display: grid;
  place-items: center;
  width: 54px;
  height: 54px;
  margin-bottom: 4px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 20%, var(--md-border));
  border-radius: 18px;
  background:
    radial-gradient(circle at 30% 20%, color-mix(in srgb, #fff 58%, transparent), transparent 58%),
    color-mix(in srgb, var(--el-color-primary) 9%, var(--md-surface));
  color: var(--el-color-primary);
  box-shadow: 0 12px 32px color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.ai-welcome h3 { font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
.ai-welcome p { max-width: 460px; color: var(--el-text-color-secondary); font-size: 11.5px; line-height: 1.7; }
.ai-suggestions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 12px; }
.ai-suggestions button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 13px;
  border: 1px solid color-mix(in srgb, var(--md-border) 80%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-surface) 84%, transparent);
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, transform 0.15s;
}
.ai-suggestions button:hover { border-color: color-mix(in srgb, var(--el-color-primary) 40%, transparent); color: var(--el-color-primary); transform: translateY(-1px); }

.ai-message { display: flex; align-items: flex-start; gap: 8px; width: 100%; content-visibility: auto; contain-intrinsic-size: auto 520px; }
.ai-message.user { justify-content: flex-end; }
.ai-avatar {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
  margin-top: 1px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 18%, var(--md-border));
  border-radius: 8px;
  background: color-mix(in srgb, var(--el-color-primary) 7%, var(--md-surface));
  color: var(--el-color-primary);
}
.ai-message-main { display: flex; flex: 1; min-width: 0; max-width: calc(100% - 34px); flex-direction: column; gap: 7px; }
.ai-message.user .ai-message-main { align-items: flex-end; max-width: 74%; }
.ai-author {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-height: 16px;
  margin-bottom: 0;
  color: var(--el-text-color-placeholder);
  font-size: 9.5px;
}
.ai-author b {
  flex: 0 0 auto;
  color: var(--el-text-color-primary);
  font-size: 11.5px;
  font-weight: 650;
  letter-spacing: -0.01em;
  white-space: nowrap;
}
.ai-author span { min-width: 0; overflow: hidden; color: var(--el-text-color-secondary); font-size: 9px; font-variant-numeric: tabular-nums; text-overflow: ellipsis; white-space: nowrap; }
.ai-author span.ai-bad { color: var(--el-color-danger); }
.ai-author span.ai-warn { color: var(--el-color-warning); }
.ai-user-bubble {
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 13%, transparent);
  border-radius: 15px 15px 5px 15px;
  background: color-mix(in srgb, var(--el-color-primary) 6%, var(--md-surface));
  box-shadow: 0 2px 8px color-mix(in srgb, var(--el-color-primary) 5%, transparent);
  color: var(--el-text-color-primary);
  font-size: 12px;
  line-height: 1.64;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ai-user-files { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 5px; margin-top: 6px; }
.ai-user-file { display: inline-flex; align-items: center; gap: 5px; max-width: min(280px, 100%); padding: 4px 7px; border: 1px solid color-mix(in srgb, var(--md-border) 80%, transparent); border-radius: 6px; background: color-mix(in srgb, var(--md-surface) 88%, transparent); color: var(--el-text-color-regular); cursor: pointer; font: inherit; }
.ai-user-file:hover { border-color: color-mix(in srgb, var(--el-color-primary) 34%, transparent); color: var(--el-color-primary); }
.ai-user-file.is-missing { border-style: dashed; color: var(--el-text-color-placeholder); opacity: .72; }
.ai-user-file.is-missing small { color: var(--el-color-danger); }
.ai-user-file b { min-width: 0; overflow: hidden; font-size: 10px; font-weight: 550; text-overflow: ellipsis; white-space: nowrap; }
.ai-user-file small { flex-shrink: 0; color: var(--el-text-color-placeholder); font-size: 9px; }
.ai-lightbox { position: fixed; z-index: 80; inset: 0; display: grid; place-items: center; padding: 24px; background: rgba(14, 14, 18, 0.62); backdrop-filter: blur(3px); }
.ai-lightbox-card { display: flex; flex-direction: column; max-width: min(1080px, 92vw); max-height: 90vh; border: 1px solid color-mix(in srgb, var(--md-border) 80%, transparent); border-radius: 12px; background: var(--md-surface); box-shadow: 0 18px 50px rgba(0, 0, 0, 0.35); overflow: hidden; }
.ai-lightbox-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 7px 9px 7px 12px; border-bottom: 1px solid color-mix(in srgb, var(--md-border) 65%, transparent); }
.ai-lightbox-head b { min-width: 0; overflow: hidden; font-size: 10.5px; font-weight: 550; text-overflow: ellipsis; white-space: nowrap; }
.ai-lightbox-head div { display: flex; gap: 4px; }
.ai-lightbox-head button { padding: 3px 7px; border: 0; border-radius: 5px; background: transparent; color: var(--el-text-color-secondary); cursor: pointer; font: inherit; font-size: 9.5px; }
.ai-lightbox-head button:hover { background: var(--md-soft-bg); color: var(--el-text-color-primary); }
.ai-lightbox-card img { display: block; max-width: 100%; max-height: calc(90vh - 40px); object-fit: contain; background: #111; }
.ai-answer {
  font-size: 12.5px;
  line-height: 1.72;
  overflow-wrap: anywhere;
}
.ai-answer :deep(p) { margin: 0 0 7px; }
.ai-answer :deep(p:empty), .ai-answer :deep(p:has(> br:only-child)) { display: none; }
.ai-answer :deep(p:last-child) { margin-bottom: 0; }
.ai-answer :deep(h1), .ai-answer :deep(h2), .ai-answer :deep(h3), .ai-answer :deep(h4) { margin: 13px 0 6px; font-weight: 650; line-height: 1.38; }
.ai-answer :deep(h1:first-child), .ai-answer :deep(h2:first-child), .ai-answer :deep(h3:first-child) { margin-top: 0; }
.ai-answer :deep(pre) { overflow: auto; margin: 7px 0; padding: 9px 11px; border: 1px solid color-mix(in srgb, var(--md-border) 76%, transparent); border-radius: 8px; background: color-mix(in srgb, var(--md-soft-bg) 55%, transparent); font-size: 10.5px; line-height: 1.5; }
.ai-answer :deep(code) { font-family: ui-monospace, Consolas, monospace; font-size: 0.94em; overflow-wrap: anywhere; word-break: break-word; }
.ai-answer :deep(ul), .ai-answer :deep(ol) { margin: 5px 0 7px; padding-left: 19px; }
.ai-answer :deep(li) { margin: 2px 0; }
.ai-answer :deep(blockquote) { margin: 7px 0; padding: 3px 9px; border-left: 2px solid color-mix(in srgb, var(--el-color-primary) 40%, transparent); color: var(--el-text-color-secondary); }
.ai-answer :deep(table) { width: 100%; margin: 8px 0; border-collapse: collapse; font-size: 10.5px; }
.ai-answer :deep(th), .ai-answer :deep(td) { padding: 5px 7px; border: 1px solid var(--md-border); text-align: left; }
.ai-answer :deep(a) { color: var(--el-color-primary); text-underline-offset: 2px; }

.ai-file-cards { display: grid; gap: 6px; margin-top: 10px; }
.ai-file-cards-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--el-text-color-placeholder);
  font-size: 9.5px;
  letter-spacing: .02em;
}
.ai-file-card {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 20%, var(--md-border));
  border-radius: 8px;
  background: color-mix(in srgb, var(--el-color-primary) 5%, var(--md-surface));
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color .16s ease, background .16s ease, transform .16s ease;
}
.ai-file-card:hover {
  border-color: color-mix(in srgb, var(--el-color-primary) 42%, var(--md-border));
  background: color-mix(in srgb, var(--el-color-primary) 9%, var(--md-surface));
}
.ai-file-card:active { transform: translateY(1px); }
.ai-file-card-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
}
.ai-file-card-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.ai-file-card-copy b { overflow: hidden; font-size: 11.5px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.ai-file-card-copy small { color: var(--el-text-color-placeholder); font-size: 9.5px; }
.ai-file-card-arrow { flex: 0 0 auto; color: var(--el-text-color-placeholder); }

.ai-user-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: -2px; }
.ai-user-time { color: var(--el-text-color-placeholder); font-size: 9.5px; font-variant-numeric: tabular-nums; }
.ai-turn-foot { display: flex; align-items: center; gap: 4px; color: var(--el-text-color-secondary); font-size: 10px; }
.ai-text-action { display: inline-flex; align-items: center; gap: 4px; padding: 3px 7px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--el-text-color-secondary); font: inherit; font-size: 10.5px; cursor: pointer; transition: background .15s, border-color .15s, color .15s; }
.ai-text-action:hover { border-color: color-mix(in srgb, var(--md-border) 72%, transparent); background: var(--md-soft-bg); color: var(--el-color-primary); }
.ai-text-action.is-copied { border-color: color-mix(in srgb, var(--el-color-success) 22%, transparent); background: color-mix(in srgb, var(--el-color-success) 8%, transparent); color: var(--el-color-success); }
.ai-bad { color: var(--el-color-danger); }
.ai-warn { color: var(--el-color-warning); }
.ai-followups { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 1px; }
.ai-followups button { padding: 6px 10px; border: 1px solid color-mix(in srgb, var(--md-border) 76%, transparent); border-radius: 999px; background: transparent; color: var(--el-text-color-secondary); font: inherit; font-size: 10px; cursor: pointer; }
.ai-followups button:hover { border-color: color-mix(in srgb, var(--el-color-primary) 34%, transparent); color: var(--el-color-primary); }

/* ---------------- 折叠：思考 / 过程 / 工具 / 技能分开 ---------------- */
.ai-fold {
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--md-border) 72%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--md-soft-bg) 25%, transparent);
  font-size: 10.5px;
}
.ai-fold > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 29px;
  padding: 0 9px;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  list-style: none;
  user-select: none;
}
.ai-fold > summary::-webkit-details-marker { display: none; }
.ai-fold > summary:hover { color: var(--el-text-color-primary); }
.ai-fold > summary > span:first-of-type { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-fold-chevron { margin-left: auto; flex: 0 0 auto; opacity: 0.62; transition: transform 0.16s; }
.ai-fold[open] .ai-fold-chevron { transform: rotate(180deg); }
.ai-fold-state { margin-left: auto; color: var(--el-text-color-placeholder); font-size: 9px; white-space: nowrap; }
.ai-fold-state[data-state='running'] { color: var(--el-color-primary); }
.ai-fold-state[data-state='error'] { color: var(--el-color-danger); }
.ai-fold-body { padding: 0 9px 9px; border-top: 1px solid color-mix(in srgb, var(--md-border) 60%, transparent); }
.ai-fold-process { border-left: 2px solid color-mix(in srgb, var(--md-border) 90%, transparent); }
.ai-fold-tools { border-left: 2px solid color-mix(in srgb, #c8922f 58%, transparent); }
.ai-fold-skills { border-left: 2px solid color-mix(in srgb, var(--el-color-success) 52%, transparent); }
.ai-fold-think { border-left: 2px solid color-mix(in srgb, var(--el-color-primary) 52%, transparent); background: color-mix(in srgb, var(--el-color-primary) 3%, transparent); }
.ai-think-body { display: flex; flex-direction: column; gap: 7px; padding-top: 8px; color: var(--el-text-color-secondary); font-size: 11px; line-height: 1.68; }
.ai-think-body :deep(p) { margin: 0 0 6px; }
.ai-think-body :deep(p:last-child) { margin-bottom: 0; }
.ai-think-body :deep(pre) { overflow: auto; padding: 7px; border-radius: 6px; background: var(--md-soft-bg); }
.ai-process-row { display: flex; align-items: baseline; gap: 6px; padding: 4px 0; color: var(--el-text-color-secondary); font-size: 10px; line-height: 1.45; }
.ai-process-row i { width: 3px; height: 3px; flex: 0 0 3px; border-radius: 50%; background: color-mix(in srgb, var(--el-text-color-secondary) 58%, transparent); }
.ai-process-row[data-kind='warn'] i, .ai-process-row[data-ok='false'] i { background: var(--el-color-danger); }
.ai-process-row[data-kind='plan'] i { background: var(--el-color-success); }
.ai-process-row[data-kind='context'] i { background: var(--el-color-primary); }
.ai-process-row span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-process-detail { padding: 2px 0; }
.ai-process-detail > summary { display: flex; align-items: center; gap: 6px; color: var(--el-text-color-secondary); font-size: 10px; cursor: pointer; list-style: none; }
.ai-process-detail > summary::-webkit-details-marker { display: none; }
.ai-process-detail > summary i { width: 3px; height: 3px; flex: 0 0 3px; border-radius: 50%; background: var(--el-color-primary); }
.ai-process-detail pre { max-height: 180px; overflow: auto; margin: 5px 0 6px 9px; padding: 6px 7px; border-radius: 5px; background: var(--md-soft-bg); color: var(--el-text-color-secondary); font: 9.5px/1.5 ui-monospace, Consolas, monospace; white-space: pre-wrap; }
.ai-tool-list { display: flex; flex-direction: column; gap: 4px; padding-top: 7px; }
.ai-tool-card { overflow: hidden; border: 1px solid color-mix(in srgb, var(--md-border) 80%, transparent); border-radius: 6px; background: color-mix(in srgb, var(--md-surface) 88%, var(--md-soft-bg)); font-size: 10px; }
.ai-tool-card > summary { display: flex; align-items: center; gap: 6px; min-height: 27px; padding: 0 8px; cursor: pointer; list-style: none; }
.ai-tool-card > summary::-webkit-details-marker { display: none; }
.ai-tool-dot { width: 5px; height: 5px; flex: 0 0 5px; border-radius: 50%; background: var(--el-color-success); }
.ai-tool-card[data-state='running'] .ai-tool-dot { background: #d19a2a; animation: ai-tool-pulse 1.1s ease-in-out infinite; }
.ai-tool-card[data-state='error'] .ai-tool-dot { background: var(--el-color-danger); }
.ai-tool-card[data-state='stopped'] .ai-tool-dot { background: var(--el-text-color-placeholder); }
.ai-tool-card b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.ai-tool-state { margin-left: auto; color: var(--el-text-color-secondary); font-size: 9px; white-space: nowrap; }
.ai-tool-card[data-state='error'] .ai-tool-state { color: var(--el-color-danger); }
.ai-tool-duration { color: var(--el-text-color-placeholder); font-size: 9px; font-variant-numeric: tabular-nums; }
.ai-tool-body { padding: 0 8px 8px; border-top: 1px solid color-mix(in srgb, var(--md-border) 60%, transparent); }
.ai-tool-section { margin-top: 7px; }
.ai-tool-section > span { display: block; margin-bottom: 3px; color: var(--el-text-color-placeholder); font-size: 9px; letter-spacing: 0.04em; }
.ai-tool-section pre { max-height: 220px; overflow: auto; margin: 0; padding: 6px 7px; border-radius: 4px; background: var(--md-soft-bg); white-space: pre-wrap; word-break: break-word; font: 9.5px/1.45 ui-monospace, Consolas, monospace; }
.ai-skill-list { display: flex; flex-wrap: wrap; gap: 5px; padding-top: 8px; }
.ai-skill-chip { padding: 2px 6px; border: 1px solid color-mix(in srgb, var(--el-color-primary) 22%, transparent); border-radius: 4px; background: color-mix(in srgb, var(--el-color-primary) 7%, transparent); color: var(--el-color-primary); font-size: 9.5px; }

.ai-typing { display: inline-flex; align-items: center; gap: 4px; min-width: 38px; padding: 2px 0; }
.ai-typing i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; opacity: 0.34; animation: ai-blink 1.1s infinite ease-in-out; }
.ai-typing i:nth-child(2) { animation-delay: 0.18s; }
.ai-typing i:nth-child(3) { animation-delay: 0.36s; }

/* ---------------- 输入区：一张卡片，脚注放里面，减少“工具栏感” ---------------- */
.ai-compose-host { position: relative; z-index: 30; flex: 0 0 auto; min-width: 0; }
.ai-compose { position: relative; flex: 0 0 auto; padding: 10px clamp(16px, 4vw, 36px) 14px; background: linear-gradient(180deg, transparent, color-mix(in srgb, var(--md-surface) 90%, transparent) 32%); }
.ai-slash {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 880px;
  max-height: min(310px, 42vh);
  margin: 0 auto 7px;
  padding: 6px;
  overflow: auto;
  border: 1px solid color-mix(in srgb, var(--md-border) 90%, transparent);
  border-radius: 12px;
  background: color-mix(in srgb, var(--md-surface) 98%, var(--md-soft-bg));
  box-shadow: 0 18px 46px color-mix(in srgb, #000 14%, transparent);
}
.ai-slash-head { display: flex; align-items: center; justify-content: space-between; padding: 3px 7px 5px; color: var(--el-text-color-secondary); font-size: 10px; }
.ai-slash-head small { color: var(--el-text-color-placeholder); font-size: 8.5px; }
.ai-at {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 880px;
  max-height: min(300px, 40vh);
  margin: 0 auto 7px;
  padding: 6px;
  overflow: auto;
  border: 1px solid color-mix(in srgb, var(--md-border) 90%, transparent);
  border-radius: 12px;
  background: color-mix(in srgb, var(--md-surface) 98%, var(--md-soft-bg));
  box-shadow: 0 18px 46px color-mix(in srgb, #000 14%, transparent);
}
.ai-at-item {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 5px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ai-at-item[data-active='true'] { background: color-mix(in srgb, var(--el-color-primary) 10%, transparent); }
.ai-at-item > svg { flex: 0 0 auto; color: var(--el-text-color-placeholder); }
.ai-at-copy { display: flex; flex: 1; min-width: 0; align-items: baseline; justify-content: space-between; gap: 8px; }
.ai-at-copy b { overflow: hidden; font-size: 10.5px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.ai-at-copy small { flex: 0 0 auto; color: var(--el-text-color-placeholder); font-size: 8.5px; }
.ai-slash-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ai-slash-item[data-active='true'] { background: color-mix(in srgb, var(--el-color-primary) 10%, transparent); }
.ai-slash-icon { display: grid; place-items: center; width: 22px; height: 22px; flex: 0 0 22px; border-radius: 6px; background: color-mix(in srgb, var(--md-soft-bg) 82%, transparent); color: var(--el-text-color-secondary); }
.ai-slash-item[data-active='true'] .ai-slash-icon { background: color-mix(in srgb, var(--el-color-primary) 15%, transparent); color: var(--el-color-primary); }
.ai-slash-copy { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 1px; }
.ai-slash-copy b { display: flex; align-items: baseline; gap: 7px; font-size: 10.5px; font-weight: 600; }
.ai-slash-copy em { color: var(--el-color-primary); font-style: normal; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 9.5px; }
.ai-slash-copy small { overflow: hidden; color: var(--el-text-color-placeholder); font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
.ai-slash-item kbd { padding: 1px 4px; border: 1px solid var(--md-border); border-radius: 3px; color: var(--el-text-color-placeholder); font: inherit; font-size: 8.5px; }
.ai-slash-empty { margin: 0; padding: 14px 7px; color: var(--el-text-color-placeholder); font-size: 10px; text-align: center; }
.ai-compose-box {
  max-width: 880px;
  margin: 0 auto;
  padding: 11px 12px 9px;
  border: 1px solid color-mix(in srgb, var(--md-border) 86%, transparent);
  border-radius: 15px;
  background: color-mix(in srgb, var(--md-surface) 94%, var(--md-soft-bg));
  box-shadow: 0 10px 32px color-mix(in srgb, #000 6%, transparent);
  transition: border-color 0.16s, box-shadow 0.16s;
}
.ai-queue { display: flex; flex-direction: column; gap: 4px; max-width: 880px; margin: 0 auto 7px; padding: 7px 9px; border: 1px solid color-mix(in srgb, var(--el-color-primary) 18%, var(--md-border)); border-radius: 10px; background: color-mix(in srgb, var(--el-color-primary) 4%, var(--md-surface)); }
.ai-queue-head { display: flex; align-items: center; justify-content: space-between; color: var(--el-text-color-secondary); font-size: 10px; font-weight: 600; }
.ai-queue-head button, .ai-queue-item button { padding: 1px 6px; border: 0; border-radius: 5px; background: transparent; color: var(--el-text-color-placeholder); font: inherit; font-size: 9.5px; cursor: pointer; }
.ai-queue-head button:hover, .ai-queue-item button:hover:not(:disabled) { background: var(--md-soft-bg); color: var(--el-color-primary); }
.ai-queue-item { display: flex; align-items: center; gap: 5px; min-width: 0; color: var(--el-text-color-regular); font-size: 10.5px; }
.ai-queue-item > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-queue-item button:disabled { opacity: .4; cursor: default; }
.ai-send-followup { background: color-mix(in srgb, var(--el-color-primary) 82%, #000); }
.ai-steer-tag { align-self: flex-end; padding: 1px 6px; border-radius: 999px; background: color-mix(in srgb, var(--el-color-warning) 10%, transparent); color: var(--el-color-warning); font-size: 9px; }
.ai-compose-box:focus-within { border-color: color-mix(in srgb, var(--el-color-primary) 44%, var(--md-border)); box-shadow: 0 10px 34px color-mix(in srgb, var(--el-color-primary) 9%, transparent); }
.ai-input {
  display: block;
  width: 100%;
  max-height: 160px;
  min-height: 26px;
  padding: 3px 3px 5px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--el-text-color-primary);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.7;
  resize: none;
}
.ai-input::placeholder { color: var(--el-text-color-placeholder); }
.ai-input::-webkit-scrollbar { width: 0; height: 0; }
.ai-attachments { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 0 2px 6px; }
/* 已选技能 / 工具 / 专家：胶囊组件，和附件的方角文件卡区分 */
.ai-scope-row { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; padding: 0 2px 7px; }
.ai-scope-chip { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 3px 5px 3px 7px; border: 1px solid var(--md-border); border-radius: 999px; background: color-mix(in srgb, var(--el-text-color-primary) 5%, transparent); color: var(--el-text-color-regular); font-size: 9.5px; }
.ai-scope-chip b { overflow: hidden; max-width: 132px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.ai-scope-chip button { display: grid; place-items: center; width: 14px; height: 14px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--el-text-color-placeholder); cursor: pointer; }
.ai-scope-chip button:hover { background: color-mix(in srgb, var(--el-text-color-primary) 10%, transparent); color: var(--el-color-danger); }
.ai-scope-chip[data-kind="skill"] { border-color: color-mix(in srgb, #6b4a2a 26%, var(--md-border)); background: color-mix(in srgb, #6b4a2a 8%, transparent); color: color-mix(in srgb, #6b4a2a 88%, var(--el-text-color-primary)); }
.ai-scope-chip[data-kind="tool"] { border-color: color-mix(in srgb, #8a6a2f 26%, var(--md-border)); background: color-mix(in srgb, #8a6a2f 8%, transparent); color: color-mix(in srgb, #8a6a2f 88%, var(--el-text-color-primary)); }
.ai-scope-chip[data-kind="expert"] { border-color: color-mix(in srgb, var(--el-color-primary) 30%, var(--md-border)); background: color-mix(in srgb, var(--el-color-primary) 8%, transparent); color: var(--el-color-primary); }
.ai-attachment {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 4px 2px 6px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 18%, var(--md-border));
  border-radius: 5px;
  background: color-mix(in srgb, var(--el-color-primary) 5%, transparent);
  color: var(--el-text-color-secondary);
  font-size: 9px;
}
.ai-attachment b { overflow: hidden; max-width: 180px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.ai-attachment small { color: var(--el-text-color-placeholder); font-size: 8px; }
.ai-attachment button { display: grid; place-items: center; width: 14px; height: 14px; padding: 0; border: 0; border-radius: 3px; background: transparent; color: var(--el-text-color-placeholder); cursor: pointer; }
.ai-attachment button:hover { background: var(--md-soft-bg); color: var(--el-color-danger); }
.ai-attachment-error { color: var(--el-color-danger); font-size: 9px; }
.ai-attachment-note { color: var(--el-text-color-placeholder); font-size: 8.5px; line-height: 1.4; }
.ai-context-bar { display: flex; align-items: center; gap: 5px; min-width: 0; margin-top: 4px; color: var(--el-text-color-placeholder); font-size: 8.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.ai-context-bar-label { flex: 0 0 auto; color: var(--el-text-color-secondary); font-size: 9px; }
.ai-context-bar-track { flex: 1 1 40px; min-width: 22px; height: 4px; overflow: hidden; border-radius: 99px; background: color-mix(in srgb, var(--md-border) 64%, transparent); }
.ai-context-bar-track i { display: block; width: 0; height: 100%; border-radius: inherit; background: color-mix(in srgb, var(--el-color-primary) 76%, transparent); transition: width 0.25s ease; }
.ai-context-bar b { flex: 0 0 auto; color: var(--el-text-color-regular); font-size: 9px; font-weight: 600; }
.ai-context-bar small { flex: 0 0 auto; font-size: 8.5px; }
.ai-context-bar-cache { flex: 0 0 auto; margin-left: auto; color: var(--el-text-color-secondary); font-size: 8.5px; }
.ai-compose-foot { display: flex; align-items: center; gap: 5px; min-width: 0; padding-top: 5px; }
.ai-icon-trigger {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex: 0 0 20px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--md-border) 88%, transparent);
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
}
.ai-icon-trigger:hover { border-color: color-mix(in srgb, var(--el-color-primary) 40%, var(--md-border)); color: var(--el-color-primary); }
.ai-icon-trigger:disabled { opacity: 0.5; cursor: default; }
.ai-context-doc, .ai-context-empty { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 40%; overflow: hidden; color: var(--el-text-color-placeholder); font-size: 9px; white-space: nowrap; }
.ai-context-doc { padding: 2px 5px; border: 1px solid transparent; border-radius: 5px; cursor: pointer; }
.ai-context-doc:hover { background: var(--md-soft-bg); }
.ai-context-doc[data-on='true'] { border-color: color-mix(in srgb, var(--el-color-primary) 22%, transparent); background: color-mix(in srgb, var(--el-color-primary) 7%, transparent); color: var(--el-text-color-secondary); }
.ai-context-doc input { width: 11px; height: 11px; margin: 0; accent-color: var(--el-color-primary); }
.ai-context-doc-state { flex: 0 0 auto; font-weight: 600; }
.ai-context-doc[data-on='true'] .ai-context-doc-state { color: var(--el-color-primary); }
.ai-context-doc span, .ai-context-empty { overflow: hidden; text-overflow: ellipsis; }
.ai-slash-trigger {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex: 0 0 20px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--md-border) 88%, transparent);
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
}
.ai-slash-trigger:hover { border-color: color-mix(in srgb, var(--el-color-primary) 40%, var(--md-border)); color: var(--el-color-primary); }
.ai-context-scope { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 3px; padding: 1px 7px; border: 1px solid transparent; border-radius: 999px; background: color-mix(in srgb, var(--el-text-color-primary) 6%, transparent); color: color-mix(in srgb, var(--el-text-color-primary) 62%, transparent); font-size: 8.5px; cursor: pointer; font-family: inherit; }
.ai-context-scope:hover { border-color: color-mix(in srgb, var(--el-color-primary) 40%, var(--md-border)); color: var(--el-color-primary); }
.ai-context-scope[data-on="true"] { border-color: color-mix(in srgb, var(--el-color-primary) 30%, var(--md-border)); background: color-mix(in srgb, var(--el-color-primary) 8%, transparent); color: var(--el-color-primary); }
.ai-context-scope b { padding: 0 4px; border-radius: 999px; background: var(--el-color-primary); color: #fff; font-size: 8px; font-weight: 600; line-height: 13px; }

/* 技能/工具卡片选择面板：贴着输入区弹出，双列卡片，多选 */
.ai-cap-mask { position: absolute; inset: 0; z-index: 40; display: flex; align-items: center; justify-content: center; padding: 12px; background: color-mix(in srgb, #000 24%, transparent); }
.ai-cap-mask[data-mode="drawer"] { align-items: stretch; justify-content: flex-end; padding: 0; }
.ai-cap-mask[data-mode="full"] { align-items: stretch; padding: 0; }
/* 窗口级：脱离对话区挂到 body，铺满整个应用窗口，层级高于设置页弹层 */
.ai-cap-mask[data-mode="app-full"] { position: fixed; z-index: 4000; padding: 24px; background: color-mix(in srgb, #000 32%, transparent); }
.ai-cap-mask[data-mode="app-drawer"] { position: fixed; z-index: 4000; align-items: stretch; justify-content: flex-end; padding: 0; background: color-mix(in srgb, #000 18%, transparent); }
.ai-cap { position: relative; display: flex; flex-direction: column; max-height: 100%; border: 1px solid var(--md-border); background: var(--md-surface); overflow: hidden; }
.ai-cap[data-mode="float"] { width: min(100%, 480px); max-height: min(100%, 520px); border-radius: 14px; box-shadow: 0 18px 42px rgba(0, 0, 0, 0.22); }
.ai-cap[data-mode="drawer"] { width: min(100%, 460px); height: 100%; border-radius: 14px 0 0 14px; border-right: 0; box-shadow: -14px 0 36px rgba(0, 0, 0, 0.14); }
.ai-cap[data-mode="full"] { width: 100%; height: 100%; border: 0; }
.ai-cap[data-mode="app-full"] { width: min(1320px, 100%); height: 100%; border-radius: 14px; box-shadow: 0 28px 80px rgba(0, 0, 0, 0.34); }
.ai-cap[data-mode="app-drawer"] { width: min(480px, 100%); height: 100%; border-radius: 0; border-top: 0; border-bottom: 0; border-right: 0; box-shadow: -18px 0 48px rgba(0, 0, 0, 0.22); }
.ai-cap-experts { flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding: 10px 14px; }
.ai-cap-experts .ai-cap-card { padding-right: 34px; }
.ai-cap-mark[data-kind="expert"] { background: color-mix(in srgb, var(--el-color-primary) 82%, #000); }
.ai-cap-head { flex: 0 0 auto; display: flex; flex-direction: column; gap: 8px; padding: 12px 14px 8px; border-bottom: 1px solid var(--md-border); }
.ai-cap-close { position: absolute; top: 9px; right: 10px; z-index: 2; display: grid; place-items: center; width: 20px; height: 20px; border: 0; border-radius: 6px; background: transparent; color: color-mix(in srgb, var(--el-text-color-primary) 55%, transparent); cursor: pointer; }
.ai-cap-close:hover { background: color-mix(in srgb, var(--el-text-color-primary) 8%, transparent); color: var(--el-text-color-primary); }
.ai-cap-head { padding-right: 36px; }
.ai-cap-title { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.ai-cap-title strong { font-size: 13px; }
.ai-cap-title span { color: color-mix(in srgb, var(--el-text-color-primary) 50%, transparent); font-size: 10.5px; }
.ai-cap-search { display: flex; align-items: center; gap: 6px; height: 30px; padding: 0 9px; border: 1px solid var(--md-border); border-radius: 8px; background: var(--md-surface); color: color-mix(in srgb, var(--el-text-color-primary) 45%, transparent); }
.ai-cap-search input { flex: 1; min-width: 0; border: 0; background: transparent; color: var(--el-text-color-primary); font-size: 11.5px; outline: none; font-family: inherit; }
.ai-cap-search button { border: 0; background: transparent; color: inherit; font-size: 12px; cursor: pointer; }
.ai-cap-tabs { display: flex; gap: 4px; }
.ai-cap-tabs button { padding: 3px 10px; border: 1px solid var(--md-border); border-radius: 6px; background: transparent; color: color-mix(in srgb, var(--el-text-color-primary) 62%, transparent); font-size: 10.5px; cursor: pointer; font-family: inherit; }
.ai-cap-tabs button[data-active="true"] { border-color: var(--el-color-primary); background: color-mix(in srgb, var(--el-color-primary) 10%, transparent); color: var(--el-color-primary); font-weight: 600; }
.ai-cap-tabs em, .ai-cap-filters em { font-style: normal; opacity: 0.6; }
.ai-cap-filters { display: flex; gap: 4px; overflow-x: auto; padding-bottom: 2px; scrollbar-width: none; }
.ai-cap-filters::-webkit-scrollbar { display: none; }
.ai-cap-filters button { flex: 0 0 auto; padding: 2px 8px; border: 1px solid transparent; border-radius: 999px; background: color-mix(in srgb, var(--el-text-color-primary) 5%, transparent); color: color-mix(in srgb, var(--el-text-color-primary) 60%, transparent); font-size: 10px; cursor: pointer; font-family: inherit; }
.ai-cap-filters button[data-active="true"] { border-color: color-mix(in srgb, var(--el-color-primary) 45%, var(--md-border)); background: color-mix(in srgb, var(--el-color-primary) 9%, transparent); color: var(--el-color-primary); }
.ai-cap-grid { flex: 1 1 auto; min-height: 0; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(212px, 1fr)); gap: 8px; padding: 10px 14px 16px; align-content: start; }
.ai-cap-empty { flex: 1 1 auto; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; margin: 0; padding: 28px 16px; color: color-mix(in srgb, var(--el-text-color-primary) 45%, transparent); font-size: 11.5px; text-align: center; }
.ai-cap-retry { padding: 3px 10px; border: 1px solid var(--md-border); border-radius: 6px; background: var(--md-surface); color: var(--el-text-color-primary); font-size: 10.5px; cursor: pointer; font-family: inherit; }
.ai-cap-retry:hover { border-color: var(--el-color-primary); color: var(--el-color-primary); }
.ai-cap-card { position: relative; display: flex; gap: 9px; padding: 9px 30px 9px 9px; border: 1px solid var(--md-border); border-radius: 10px; background: var(--md-surface); text-align: left; cursor: pointer; font-family: inherit; }
.ai-cap-card:hover { border-color: color-mix(in srgb, var(--el-color-primary) 45%, var(--md-border)); }
.ai-cap-card[data-picked="true"] { border-color: var(--el-color-primary); background: color-mix(in srgb, var(--el-color-primary) 6%, var(--md-surface)); }
.ai-cap-meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-top: 3px; }
.ai-cap-more { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 2px; padding: 2px 6px; border: 1px solid color-mix(in srgb, var(--el-color-primary) 34%, var(--md-border)); border-radius: 6px; background: var(--md-surface); color: var(--el-color-primary); font-size: 9.5px; font-weight: 600; cursor: pointer; font-family: inherit; }
.ai-cap-more:hover { border-color: var(--el-color-primary); background: color-mix(in srgb, var(--el-color-primary) 10%, transparent); }
.ai-cap-mark { flex: 0 0 auto; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: color-mix(in srgb, var(--el-text-color-primary) 82%, #000); color: #fff; }
.ai-cap-mark[data-kind="skill"] { background: color-mix(in srgb, #6b4a2a 78%, #000); }
.ai-cap-body { flex: 1 1 auto; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.ai-cap-body b { overflow: hidden; color: var(--el-text-color-primary); font-size: 11.5px; font-weight: 600; line-height: 16px; text-overflow: ellipsis; white-space: nowrap; }
.ai-cap-body small { display: -webkit-box; overflow: hidden; color: color-mix(in srgb, var(--el-text-color-primary) 55%, transparent); font-size: 10px; line-height: 1.45; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.ai-cap-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
.ai-cap-tags i { padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--el-text-color-primary) 6%, transparent); color: color-mix(in srgb, var(--el-text-color-primary) 58%, transparent); font-size: 9px; font-style: normal; }
.ai-cap-check { position: absolute; top: 8px; right: 8px; display: grid; place-items: center; width: 15px; height: 15px; border: 1px solid var(--md-border); border-radius: 50%; background: var(--md-surface); color: #fff; font-size: 9px; }
.ai-cap-card[data-picked="true"] .ai-cap-check { border-color: var(--el-color-primary); background: var(--el-color-primary); }
.ai-cap-back { padding: 2px 7px; border: 1px solid var(--md-border); border-radius: 6px; background: var(--md-surface); color: color-mix(in srgb, var(--el-text-color-primary) 72%, transparent); font-size: 10px; cursor: pointer; font-family: inherit; }
.ai-cap-back:hover { border-color: var(--el-color-primary); color: var(--el-color-primary); }
.ai-cap-detail { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 12px 14px 16px; }
.ai-cap-detail-desc { margin: 0 0 12px; color: color-mix(in srgb, var(--el-text-color-primary) 80%, transparent); font-size: 11.5px; line-height: 1.7; }
.ai-cap-detail-meta { display: grid; grid-template-columns: 58px minmax(0, 1fr); gap: 6px 10px; margin: 0 0 14px; }
.ai-cap-detail-meta dt { color: color-mix(in srgb, var(--el-text-color-primary) 46%, transparent); font-size: 10.5px; line-height: 1.6; }
.ai-cap-detail-meta dd { margin: 0; color: color-mix(in srgb, var(--el-text-color-primary) 78%, transparent); font-size: 10.5px; line-height: 1.6; word-break: break-word; }
.ai-cap-detail-h { margin: 0 0 6px; color: color-mix(in srgb, var(--el-text-color-primary) 55%, transparent); font-size: 10px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.ai-cap-detail-code { margin: 0; padding: 9px 10px; border: 1px solid var(--md-border); border-radius: 8px; background: color-mix(in srgb, var(--el-text-color-primary) 4%, transparent); color: color-mix(in srgb, var(--el-text-color-primary) 78%, transparent); font-size: 10px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }
.ai-cap-detail-hint { margin: 0; color: color-mix(in srgb, var(--el-text-color-primary) 45%, transparent); font-size: 10.5px; }
.ai-cap-detail-md { font-size: 11.5px; line-height: 1.7; }
.ai-cap-detail-md h1 { margin: 4px 0 8px; font-size: 15px; line-height: 1.4; }
.ai-cap-detail-md h2 { margin: 12px 0 6px; font-size: 13px; line-height: 1.4; }
.ai-cap-detail-md h3 { margin: 10px 0 5px; font-size: 12px; }
.ai-cap-detail-md p { margin: 0 0 8px; }
.ai-cap-detail-md ul, .ai-cap-detail-md ol { margin: 0 0 8px; padding-left: 18px; }
.ai-cap-detail-md li { margin: 2px 0; }
.ai-cap-detail-md pre { margin: 0 0 8px; padding: 8px 10px; border: 1px solid var(--md-border); border-radius: 8px; font-size: 10px; overflow-x: auto; }
.ai-cap-detail-md code { font-size: 10px; }
.ai-cap-foot { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 14px; border-top: 1px solid var(--md-border); background: var(--md-surface); }
.ai-cap-foot > span { flex: 0 0 auto; color: color-mix(in srgb, var(--el-text-color-primary) 55%, transparent); font-size: 10.5px; white-space: nowrap; }
.ai-cap-foot-acts { display: flex; gap: 6px; min-width: 0; }
.ai-cap-foot-acts button { flex: 0 0 auto; padding: 4px 10px; border: 1px solid var(--md-border); border-radius: 6px; background: var(--md-surface); color: var(--el-text-color-primary); font-size: 10.5px; white-space: nowrap; cursor: pointer; font-family: inherit; }
.ai-cap-foot-acts button.is-primary { border-color: var(--el-color-primary); background: var(--el-color-primary); color: #fff; font-weight: 600; }
.ai-send { display: grid; place-items: center; width: 27px; height: 27px; flex: 0 0 27px; margin-left: auto; padding: 0; border: 0; border-radius: 8px; background: var(--el-color-primary); color: #fff; cursor: pointer; }
.ai-send:disabled { opacity: 0.38; cursor: default; }
.ai-send-stop { background: color-mix(in srgb, var(--el-color-danger) 88%, #000 0%); }

/* 审批卡仍留在输入框上方 */
.ai-checklist { flex: 0 0 auto; width: calc(100% - 2 * clamp(16px, 4vw, 36px)); max-width: 880px; margin: 0 auto 6px; padding: 8px 10px; border: 1px solid var(--md-border); border-radius: 10px; background: color-mix(in srgb, var(--md-surface) 92%, transparent); font-size: 11px; }
.ai-checklist summary { display: flex; align-items: center; gap: 6px; min-width: 0; cursor: pointer; list-style: none; }
.ai-checklist summary::-webkit-details-marker { display: none; }
.ai-checklist-tag { flex: 0 0 auto; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--el-text-color-primary) 10%, transparent); color: color-mix(in srgb, var(--el-text-color-primary) 72%, transparent); font-size: 9px; letter-spacing: .02em; }
.ai-checklist summary b { flex: 0 0 auto; font-size: 10.5px; font-variant-numeric: tabular-nums; }
.ai-checklist-goal { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: color-mix(in srgb, var(--el-text-color-primary) 66%, transparent); }
.ai-checklist ol { display: grid; gap: 3px; max-height: 168px; margin: 6px 0 0; padding: 7px 0 0; overflow: auto; border-top: 1px solid color-mix(in srgb, var(--md-border) 72%, transparent); list-style: none; }
.ai-checklist li { display: flex; align-items: baseline; gap: 7px; min-width: 0; line-height: 1.45; }
.ai-checklist-state { flex: 0 0 38px; font-size: 9.5px; color: color-mix(in srgb, var(--el-text-color-primary) 58%, transparent); }
.ai-checklist-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-checklist li small { flex: 0 1 42%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: color-mix(in srgb, var(--el-text-color-primary) 44%, transparent); font-size: 9.5px; }
.ai-checklist li.is-active .ai-checklist-state { color: #a96616; font-weight: 600; }
.ai-checklist li.is-done .ai-checklist-state { color: #2f7a5b; }
.ai-checklist li.is-blocked .ai-checklist-state, .ai-checklist li.is-failed .ai-checklist-state { color: #a84438; }
.ai-checklist li.is-skipped { opacity: .55; }

.ai-question { flex: 0 0 auto; width: calc(100% - 2 * clamp(16px, 4vw, 36px)); max-width: 880px; margin: 0 auto 8px; padding: 10px 11px; border: 1px solid color-mix(in srgb, #3f6f9f 55%, var(--md-border)); border-radius: 10px; background: color-mix(in srgb, #3f6f9f 12%, var(--md-surface)); }
.ai-question-head { display: flex; align-items: center; gap: 7px; }
.ai-question-tag { padding: 1px 5px; border-radius: 4px; background: #3f6f9f; color: #fff; font-size: 9px; }
.ai-question-hint { margin-left: auto; color: color-mix(in srgb, var(--el-text-color-primary) 58%, transparent); font-size: 9.5px; }
.ai-question-context { margin: 6px 0 0; color: color-mix(in srgb, var(--el-text-color-primary) 66%, transparent); font-size: 10.5px; line-height: 1.5; }
.ai-question-body { margin: 6px 0 8px; color: var(--el-text-color-primary); font-size: 12px; line-height: 1.55; word-break: break-word; }
.ai-question-options { display: flex; flex-wrap: wrap; gap: 6px; }
.ai-question-options button { flex: 1 1 140px; min-width: 0; padding: 5px 8px; border: 1px solid color-mix(in srgb, #3f6f9f 32%, var(--md-border)); border-radius: 7px; background: var(--md-surface); color: var(--el-text-color-primary); text-align: left; cursor: pointer; }
.ai-question-options button:hover:not(:disabled) { border-color: #3f6f9f; background: color-mix(in srgb, #3f6f9f 18%, var(--md-surface)); }
.ai-question-options b { display: block; font-size: 11px; font-weight: 600; }
.ai-question-options small { display: block; margin-top: 1px; color: color-mix(in srgb, var(--el-text-color-primary) 60%, transparent); font-size: 9.5px; line-height: 1.35; }
.ai-question-free { display: flex; gap: 6px; margin-top: 8px; }
.ai-question-free input { flex: 1; min-width: 0; height: 28px; padding: 0 8px; border: 1px solid var(--md-border); border-radius: 6px; background: var(--md-surface); color: var(--el-text-color-primary); font-size: 11px; outline: none; }
.ai-question-free input:focus { border-color: #3f6f9f; }
.ai-question-free button { flex: 0 0 auto; padding: 0 12px; border: 1px solid #3f6f9f; border-radius: 6px; background: #3f6f9f; color: #fff; font-size: 11px; cursor: pointer; }
.ai-question-free button:disabled { opacity: .5; cursor: default; }
.ai-question-error { margin: 6px 0 0; color: var(--el-color-danger); font-size: 10px; line-height: 1.45; }

.ai-approval { flex: 0 0 auto; width: calc(100% - 2 * clamp(16px, 4vw, 36px)); max-width: 880px; margin: 0 auto 8px; padding: 9px 11px; border: 1px solid color-mix(in srgb, #c08a30 55%, var(--md-border)); border-radius: 10px; background: color-mix(in srgb, #f6e7c8 72%, var(--md-surface)); }
.ai-approval-head { display: flex; align-items: center; gap: 6px; font-size: 11.5px; }
.ai-approval-tag { padding: 1px 5px; border-radius: 4px; background: #c08a30; color: #fff; font-size: 9px; }
.ai-approval-perm { margin-left: auto; font-size: 9.5px; color: color-mix(in srgb, var(--el-text-color-primary) 55%, transparent); }
.ai-approval-body { margin: 6px 0 8px; font-size: 11px; line-height: 1.5; word-break: break-word; }
.ai-approval-facts { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 8px; margin: 0 0 6px; font-size: 10.5px; }
.ai-approval-facts dt { color: color-mix(in srgb, var(--el-text-color-primary) 52%, transparent); }
.ai-approval-facts dd { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-approval-facts code { font-size: 10.5px; }
.ai-approval-code { margin: 0 0 6px; font-size: 9.5px; color: color-mix(in srgb, #8a5a18 80%, var(--el-text-color-primary)); }
.ai-approval-error { margin: 0 0 6px; font-size: 10px; line-height: 1.45; color: var(--el-color-danger); }
.ai-approval-actions { display: flex; gap: 6px; }
.ai-approval-actions button { flex: 1; padding: 4px 8px; border-radius: 6px; border: 1px solid var(--md-border); background: var(--md-surface); color: var(--el-text-color-primary); font-size: 11px; cursor: pointer; }
.ai-approval-allow { border-color: #2f7a4b !important; background: #2f7a4b !important; color: #fff !important; }
.ai-approval-actions kbd { margin-left: 4px; padding: 0 3px; border: 1px solid currentColor; border-radius: 3px; font-size: 9px; opacity: 0.75; }

/* ---------------- 组件语言：与工作台共用同一套表面、几何与主操作 ---------------- */
.ai-chat {
  background: var(--md-surface);
}

.ai-head {
  padding: 10px 12px 8px 14px;
  border-bottom: 1px solid var(--md-line);
  background: var(--md-surface);
  backdrop-filter: none;
}

.ai-head-row:first-child { min-height: 30px; }
.ai-head-row.is-sub { min-height: 22px; padding-top: 0; }

.ai-head-mark {
  width: 24px;
  height: 24px;
  flex-basis: 24px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}

.ai-head-title {
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0;
}

.ai-head-scope { font-size: 10.5px; }
.ai-state {
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  background: var(--md-soft-bg);
  font-size: 10.5px;
}
.ai-state.is-compact { max-width: 72px; height: 22px; font-size: 10.5px; }

.ai-model-chip {
  height: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  font-size: 10.5px;
}

.ai-model-chip:hover {
  border-color: transparent;
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.ai-tool-btn {
  height: 28px;
  padding: 0 7px;
  border-radius: 6px;
  font-size: var(--md-font-caption);
}

.ai-tool-btn:hover { background: var(--md-hover); }
.ai-tool-btn.icon-only { width: 28px; }
.ai-head-actions { gap: 2px; }
.ai-head-row.is-sub { min-height: 28px; }
.ai-head-row.is-sub .ai-head-actions + .ai-head-actions {
  margin-left: 4px;
  padding-left: 6px;
  border-left: 1px solid var(--md-line);
}

.ai-log { gap: 20px; padding: 22px clamp(14px, 2.4vw, 26px) 24px; }

.ai-welcome-mark {
  width: 46px;
  height: 46px;
  border: 0;
  border-radius: 12px;
  background: var(--md-soft-bg);
  box-shadow: none;
}

.ai-welcome h3 { font-size: 18px; font-weight: 600; }
.ai-welcome p { font-size: 12px; }

.ai-suggestions button {
  height: var(--md-control-h);
  padding: 0 12px;
  border: 0;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
  font-size: var(--md-font-meta);
}

.ai-suggestions button:hover {
  border-color: transparent;
  background: var(--md-hover);
  color: var(--el-text-color-primary);
  transform: none;
}

.ai-avatar {
  width: 24px;
  height: 24px;
  flex-basis: 24px;
  border: 0;
  border-radius: 6px;
  background: color-mix(in srgb, var(--el-color-primary) 8%, transparent);
}

.ai-author { min-height: 16px; font-size: 9.5px; }
.ai-author b { font-size: 11.5px; font-weight: 600; }
.ai-author span { font-size: 9px; }
.ai-message-main { gap: 7px; }

.ai-user-bubble {
  padding: 8px 12px;
  border: 0;
  border-radius: 12px 12px 4px 12px;
  background: color-mix(in srgb, var(--el-color-primary) 7%, var(--md-surface));
  box-shadow: none;
  font-size: 12px;
  line-height: 1.64;
}

.ai-user-file {
  min-height: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
}

.ai-user-file b { font-size: 10.5px; }
.ai-user-file small { font-size: 9.5px; }
.ai-user-time { font-size: 10px; }
.ai-turn-foot { font-size: 10.5px; }
.ai-text-action { font-size: 10.5px; }
.ai-text-action:hover { border-color: transparent; background: var(--md-hover); color: var(--el-text-color-primary); }

.ai-answer { font-size: 12.5px; line-height: 1.72; }
.ai-answer :deep(pre) { border-color: var(--md-line); background: var(--md-soft-bg); border-radius: 8px; font-size: 10.5px; }
.ai-answer :deep(th),
.ai-answer :deep(td) { border-color: var(--md-line); }

.ai-file-card {
  padding: 8px 10px;
  border: 1px solid var(--md-line);
  border-radius: var(--md-radius-sm);
  background: var(--md-surface);
}

.ai-file-card:hover {
  border-color: var(--md-line-strong);
  background: var(--md-soft-bg);
}

.ai-file-card-icon {
  width: 26px;
  height: 26px;
  flex-basis: 26px;
  border-radius: 6px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
}

.ai-file-card-copy b { font-size: 11.5px; }
.ai-file-card-copy small { font-size: 10px; }

.ai-followups button {
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  font-size: 10.5px;
}

.ai-followups button:hover {
  border-color: transparent;
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.ai-timeline { border-left-color: var(--md-line); }
.ai-trace-group { border-color: var(--md-line); border-radius: 8px; background: var(--md-soft-bg); }
.ai-trace-summary { font-size: 10.5px; }
.ai-plan-step { font-size: 10.5px; }
.ai-delegate-sub { font-size: 10px; }

.ai-compose {
  padding: 10px 14px 12px;
  border-top: 1px solid var(--md-line);
  background: var(--md-surface);
}

.ai-compose-box {
  padding: 10px 11px 8px;
  border: 1px solid var(--md-line);
  border-radius: 12px;
  background: var(--md-surface);
  box-shadow: none;
}

.ai-compose-box:focus-within {
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  box-shadow: var(--md-focus-ring);
}

.ai-input {
  min-height: 28px;
  padding: 3px 3px 4px;
  font-size: 12.5px;
}

.ai-compose-foot { gap: 6px; padding-top: 8px; }

.ai-icon-trigger,
.ai-slash-trigger {
  width: 24px;
  height: 24px;
  flex-basis: 24px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  font-size: 10.5px;
}

.ai-slash-trigger { font-size: 12px; font-weight: 600; }

.ai-icon-trigger:hover,
.ai-slash-trigger:hover {
  border-color: transparent;
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.ai-context-doc {
  min-height: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  font-size: 10px;
}

.ai-context-doc[data-on='true'] {
  border-color: transparent;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
}

.ai-context-scope {
  height: 22px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  font-size: 10.5px;
}

.ai-context-scope:hover {
  border-color: transparent;
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.ai-context-scope[data-on='true'] {
  border-color: transparent;
  background: color-mix(in srgb, var(--el-color-primary) 9%, transparent);
  color: var(--el-color-primary);
}

.ai-context-scope b {
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 4px;
  font-size: 9px;
  line-height: 15px;
}

.ai-context-bar {
  gap: 6px;
  margin-top: 6px;
  font-size: 9.5px;
}

.ai-context-bar-label,
.ai-context-bar b,
.ai-context-bar-cache { font-size: 9.5px; }
.ai-context-bar small { font-size: 9px; }
.ai-context-bar-track { height: 5px; background: var(--md-soft-bg); }

.ai-attachments { gap: 5px; padding: 0 0 6px; }

.ai-attachment {
  min-height: 24px;
  padding: 0 5px 0 8px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  font-size: 10px;
}

.ai-attachment b { font-size: 10px; }
.ai-attachment small { font-size: 9px; }
.ai-attachment button { width: 16px; height: 16px; border-radius: 4px; }
.ai-attachment-error { font-size: 10px; }
.ai-attachment-note { font-size: 9.5px; }

.ai-scope-row { gap: 5px; padding: 0 0 7px; }

.ai-scope-chip {
  height: 22px;
  padding: 0 5px 0 8px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  font-size: 10px;
}

.ai-scope-chip b { font-size: 10px; }
.ai-scope-chip button { width: 16px; height: 16px; border-radius: 4px; }
.ai-scope-chip[data-kind] { border-color: transparent; }

.ai-queue {
  margin-bottom: 8px;
  padding: 8px 10px;
  border: 1px solid var(--md-line);
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
}

.ai-queue-head { font-size: 10.5px; }
.ai-queue-head button,
.ai-queue-item button { font-size: 10px; }
.ai-queue-item { font-size: 11px; }

.ai-steer-tag {
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  font-size: 9.5px;
  line-height: 20px;
}

.ai-send {
  width: var(--md-control-h);
  height: var(--md-control-h);
  flex-basis: var(--md-control-h);
  border-radius: var(--md-radius-sm);
  background: var(--md-action-bg);
  color: var(--md-action-fg);
}

.ai-send:hover:not(:disabled) { background: var(--md-action-hover); }
.ai-send-followup { background: var(--md-action-bg); }
.ai-send-stop { background: color-mix(in srgb, var(--el-color-danger) 88%, transparent); }

.ai-model-pop {
  right: auto;
  left: 50%;
  width: min(880px, calc(100% - 28px));
  transform: translateX(-50%);
  padding: 6px 6px 0;
  border: 1px solid var(--md-line);
  border-radius: 14px;
  background: var(--md-surface);
  box-shadow: var(--md-pop-shadow);
}

.ai-model-head { padding: 9px 10px; font-size: 12px; }
.ai-model-head small { font-size: 10px; }
.ai-model-list { padding: 0 0 6px; gap: 2px; }

.ai-model-item {
  min-height: 40px;
  padding: 6px 9px;
  border-radius: 8px;
}

.ai-model-item:hover { background: var(--md-hover); }
.ai-model-item[data-active='true'] { background: var(--md-soft-bg); }

.ai-model-item-icon {
  width: 24px;
  height: 24px;
  flex-basis: 24px;
  border-radius: 6px;
  background: var(--md-soft-bg);
}

.ai-model-item-copy b { font-size: 11.5px; font-weight: 500; }
.ai-model-item-copy small { font-size: 10px; }
.ai-model-empty,
.ai-model-note { font-size: 10.5px; }

.ai-reason-head { font-size: 10.5px; }
.ai-reason-head b { font-size: 10.5px; }
.ai-reason-scale { font-size: 9.5px; }
.ai-reason p { font-size: 9.5px; }
.ai-model-foot { border-top-color: var(--md-line); }
.ai-model-manage { padding: 10px; font-size: 10.5px; }

.ai-context-pop {
  border: 1px solid var(--md-line);
  border-radius: 12px;
  box-shadow: var(--md-pop-shadow);
}

.ai-context-pop-head strong { font-size: 12.5px; }
.ai-context-pop-total span { font-size: 10px; }
.ai-context-pop-legend li { font-size: 10.5px; }
.ai-context-pop-budget { font-size: 10.5px; }
.ai-context-pop-note { font-size: 10px; }
.ai-context-pop-empty { font-size: 10.5px; }

.ai-slash,
.ai-at {
  border: 1px solid var(--md-line);
  border-radius: 12px;
  background: var(--md-surface);
  box-shadow: var(--md-pop-shadow);
}

.ai-slash-head { font-size: 10.5px; }
.ai-slash-head small { font-size: 9.5px; }
.ai-at-copy b { font-size: 10.5px; }
.ai-at-copy small { font-size: 9.5px; }
.ai-slash-copy b { font-size: 10.5px; }
.ai-slash-copy em { font-size: 10px; }
.ai-slash-copy small { font-size: 9.5px; }
.ai-slash-empty { font-size: 10.5px; }

.ai-run-drawer { border-left: 1px solid var(--md-line); box-shadow: var(--md-pop-shadow); }
.ai-run-head { padding: 12px 14px; border-bottom: 1px solid var(--md-line); }
.ai-run-head strong { font-size: 13px; }
.ai-run-head small { font-size: 11px; }
.ai-run-toolbar { padding: 8px 14px; border-bottom: 1px solid var(--md-line); }
.ai-run-picker { font-size: 10.5px; }
.ai-run-picker select { height: 30px; border: 0; border-radius: 6px; background: var(--md-soft-bg); font-size: 11px; }
.ai-run-picker select:focus { border-color: transparent; box-shadow: var(--md-focus-ring); }
.ai-run-count { font-size: 10.5px; }
.ai-run-body { padding: 12px 14px 18px; }
.ai-run-goal { font-size: 12.5px; }
.ai-run-meta { font-size: 11px; }
.ai-run-section h4 { font-size: 12px; }
.ai-run-section h4 span { font-size: 10.5px; letter-spacing: 0; }
.ai-run-cache li { padding: 6px 8px; border: 1px solid var(--md-line); border-radius: 6px; background: var(--md-surface); font-size: 10.5px; }
.ai-run-checks li { font-size: 11px; }
.ai-run-member { border: 1px solid var(--md-line); border-radius: 6px; font-size: 11px; }
.ai-run-note { font-size: 10.5px; }
.ai-run-next { border: 1px solid var(--md-line); border-radius: 8px; background: var(--md-soft-bg); }
.ai-run-next summary span { font-size: 11.5px; }
.ai-run-next summary small { font-size: 10px; }

/* 技能/工具选择层：与设置页同一套卡片和分段器 */
.ai-cap-head { border-bottom: 1px solid var(--md-line); }
.ai-cap-title strong { font-size: 13.5px; }
.ai-cap-title span { font-size: 10.5px; }
.ai-cap-search { height: var(--md-control-h); border: 1px solid transparent; border-radius: var(--md-radius-sm); background: var(--md-soft-bg); }
.ai-cap-search:focus-within { border-color: color-mix(in srgb, var(--el-color-primary) 40%, transparent); background: var(--md-surface); box-shadow: var(--md-focus-ring); }
.ai-cap-search input { font-size: var(--md-font-body); }
.ai-cap-tabs button {
  height: var(--md-control-h-sm);
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  font-size: var(--md-font-caption);
}
.ai-cap-tabs button[data-active='true'] { border-color: transparent; background: var(--md-surface); color: var(--el-text-color-primary); font-weight: 600; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.07); }
.ai-cap-filters button { height: 24px; padding: 0 8px; border: 0; border-radius: 6px; font-size: var(--md-font-caption); }
.ai-cap-filters button[data-active='true'] { border-color: transparent; background: var(--md-soft-bg); color: var(--el-text-color-primary); font-weight: 600; }
.ai-cap-card { border: 1px solid var(--md-line); border-radius: var(--md-radius-sm); }
.ai-cap-card:hover { border-color: var(--md-line-strong); }
.ai-cap-card[data-picked='true'] { border-color: color-mix(in srgb, var(--el-color-primary) 40%, transparent); background: color-mix(in srgb, var(--el-color-primary) 5%, var(--md-surface)); }
.ai-cap-body b { font-size: 11.5px; }
.ai-cap-body small { font-size: 10px; }
.ai-cap-foot { border-top: 1px solid var(--md-line); }
.ai-cap-foot-acts button { height: var(--md-control-h-sm); padding: 0 10px; border: 0; border-radius: 6px; background: var(--md-soft-bg); font-size: var(--md-font-caption); }
.ai-cap-foot-acts button.is-primary { background: var(--md-action-bg); color: var(--md-action-fg); }

@keyframes ai-blink { 0%, 80%, 100% { opacity: 0.22; } 40% { opacity: 0.9; } }
@keyframes ai-tool-pulse { 0%, 100% { opacity: 0.45; transform: scale(0.85); } 50% { opacity: 1; transform: scale(1.15); } }

/* 窄面板：不靠压缩标题，直接去掉次要信息，保证输入区一行不被挤爆 */
@container (max-width: 430px) {
  .ai-context-doc { max-width: 40%; }
  .ai-model-chip { max-width: 46%; }
  .ai-head-scope { max-width: 120px; font-size: 9px; }
  .ai-head-actions { gap: 0; }
  .ai-head-actions .ai-tool-btn.icon-only { width: 24px; }
  .ai-perm > summary span { max-width: 64px; overflow: hidden; text-overflow: ellipsis; }
  .ai-attachment b { max-width: 120px; }
}
@container (max-width: 380px) {
  .ai-head-scope { display: none; }
  .ai-head-actions { gap: 0; }
  .ai-head-actions .ai-tool-btn.icon-only { width: 23px; }
  .ai-author { flex-wrap: wrap; gap: 2px 8px; }
  .ai-author span { flex: 1 0 100%; overflow: visible; line-height: 1.45; text-overflow: clip; white-space: normal; }
}
@container (max-width: 360px) {
  .ai-context-doc,
  .ai-context-empty { display: none; }
  .ai-head-title { font-size: 11px; }
  .ai-head-actions .ai-tool-btn.icon-only { width: 22px; }
  .ai-perm > summary { padding-inline: 4px; }
  .ai-model-chip { max-width: 44%; }
  .ai-balance { max-width: 48px; overflow: hidden; padding-inline: 4px; text-overflow: ellipsis; white-space: nowrap; }
  .ai-context-bar-cache { display: none; }
}

.ai-timeline { display: flex; flex-direction: column; gap: 5px; margin-top: 6px; padding-left: 8px; border-left: 2px solid color-mix(in srgb, var(--md-border) 85%, transparent); }
.ai-trace-group { margin-bottom: 8px; border: 1px solid color-mix(in srgb, var(--md-border) 75%, transparent); border-radius: 6px; padding: 5px 9px; background: color-mix(in srgb, var(--md-soft-bg) 45%, transparent); }
.ai-trace-summary { display: flex; align-items: center; gap: 7px; list-style: none; cursor: pointer; font-size: 11px; color: var(--el-text-color-secondary); user-select: none; }
.ai-trace-summary::-webkit-details-marker { display: none; }
.ai-trace-summary:hover { color: var(--el-text-color-primary); }
.ai-trace-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--el-color-success); flex-shrink: 0; }
.ai-trace-group[data-running='true'] .ai-trace-dot { background: var(--el-color-primary); animation: ai-pulse 1.2s ease-in-out infinite; }
.ai-trace-group[open] > .ai-trace-summary .ai-fold-chevron { transform: rotate(180deg); }
.ai-bg-running { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 6px 12px; border-bottom: 1px solid color-mix(in srgb, var(--el-color-primary) 24%, var(--md-border)); background: color-mix(in srgb, var(--el-color-primary) 8%, var(--md-surface)); font-size: 11px; color: var(--el-color-primary); }
.ai-bg-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--el-color-primary); animation: ai-pulse 1.2s ease-in-out infinite; flex-shrink: 0; }
.ai-bg-chip { padding: 1px 7px; border: 1px solid color-mix(in srgb, var(--el-color-primary) 35%, transparent); border-radius: 10px; background: var(--md-surface); color: var(--el-color-primary); font: inherit; font-size: 10.5px; cursor: pointer; }
.ai-bg-chip:hover { background: var(--el-color-primary); color: #fff; }
@keyframes ai-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.ai-plan-steps { display: flex; flex-direction: column; gap: 4px; padding: 4px 2px; }
.ai-plan-step { display: flex; align-items: baseline; gap: 6px; font-size: 11px; line-height: 1.45; color: var(--el-text-color-regular); }
.ai-plan-step[data-status='done'] { color: var(--el-text-color-secondary); text-decoration: line-through; }
.ai-plan-step[data-status='active'] { color: var(--el-color-primary); font-weight: 500; }
.ai-plan-step[data-status='failed'] { color: var(--el-color-danger); }
.ai-plan-mark { width: 12px; flex: 0 0 12px; text-align: center; font-size: 10px; }
.ai-delegate-role { padding: 0 5px; border-radius: 3px; background: color-mix(in srgb, var(--el-color-primary) 12%, transparent); color: var(--el-color-primary); font-size: 9.5px; font-weight: 600; flex-shrink: 0; }
.ai-delegate-subs { display: flex; flex-direction: column; gap: 3px; padding: 2px 0; }
.ai-delegate-sub { display: flex; align-items: center; gap: 6px; font-size: 10.5px; color: var(--el-text-color-secondary); }
.ai-delegate-sub i { width: 5px; height: 5px; border-radius: 50%; background: var(--el-text-color-placeholder); flex-shrink: 0; }
.ai-delegate-sub[data-ok='true'] i { background: var(--el-color-success); }
.ai-delegate-sub[data-ok='false'] i { background: var(--el-color-danger); }
.ai-delegate-empty { margin: 0; font-size: 10.5px; color: var(--el-text-color-placeholder); }
.ai-at-tag { display: inline-block; margin-right: 5px; padding: 0 4px; border-radius: 3px; background: color-mix(in srgb, var(--el-color-primary) 12%, transparent); color: var(--el-color-primary); font-size: 9px; }
.ai-at-section + .ai-at-section { margin-top: 4px; padding-top: 4px; border-top: 1px solid color-mix(in srgb, var(--md-border) 60%, transparent); }
.ai-at-group-head { padding: 3px 7px; font-size: 9.5px; font-weight: 600; color: var(--el-text-color-secondary); }
.ai-at-path { display: inline-block; max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; margin-right: 5px; opacity: 0.78; }
.ai-attachment.is-clickable { cursor: pointer; }
.ai-attachment.is-clickable:hover { border-color: color-mix(in srgb, var(--el-color-primary) 42%, var(--md-border)); background: color-mix(in srgb, var(--el-color-primary) 10%, transparent); }
.ai-diff-strip { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; width: calc(100% - 2 * clamp(16px, 4vw, 36px)); max-width: 880px; margin: 0 auto 6px; padding: 6px 10px; border: 1px solid color-mix(in srgb, var(--el-color-primary) 26%, var(--md-border)); border-radius: 8px; background: color-mix(in srgb, var(--el-color-primary) 6%, var(--md-surface)); font-size: 11px; }
.ai-diff-strip-label { font-weight: 600; color: var(--el-color-primary); }
.ai-diff-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border: 1px solid var(--md-border); border-radius: 6px; background: var(--md-surface); color: inherit; cursor: pointer; font: inherit; }
.ai-diff-chip:hover { border-color: var(--el-color-primary); color: var(--el-color-primary); }
.ai-diff-chip small { color: var(--el-text-color-secondary); font-size: 10px; }
.ai-diff-accept-all { margin-left: auto; padding: 2px 8px; border: 1px solid #1f883d; border-radius: 5px; background: #1f883d; color: #fff; font: inherit; font-size: 10.5px; cursor: pointer; }
/* 写入被拒：左侧说明卡住的目录，右侧一键授权，不再让人去设置里翻输入框 */
.ai-grant-strip { display: flex; align-items: center; gap: 10px; width: calc(100% - 2 * clamp(16px, 4vw, 36px)); max-width: 880px; margin: 0 auto 6px; padding: 7px 10px; border: 1px solid color-mix(in srgb, var(--el-color-warning) 40%, var(--md-border)); border-radius: 8px; background: color-mix(in srgb, var(--el-color-warning) 8%, var(--md-surface)); font-size: 11px; }
.ai-grant-copy { display: flex; align-items: baseline; gap: 8px; min-width: 0; flex: 1 1 auto; }
.ai-grant-tag { flex: 0 0 auto; font-weight: 600; color: var(--el-color-warning-dark-2, #b26a00); }
.ai-grant-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--el-text-color-regular); font-family: var(--md-font-mono, ui-monospace, Consolas, monospace); font-size: 10.5px; }
.ai-grant-allow { flex: 0 0 auto; padding: 3px 10px; border: 1px solid var(--el-color-primary); border-radius: 6px; background: var(--el-color-primary); color: #fff; font: inherit; font-size: 11px; cursor: pointer; }
.ai-grant-scopes { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.ai-grant-allow.is-quiet { background: transparent; color: var(--el-color-primary); border-color: color-mix(in srgb, var(--el-color-primary) 55%, var(--md-border)); }
.ai-grant-allow.is-ghost { background: transparent; color: var(--el-text-color-secondary); border-color: transparent; }
.ai-grant-allow.is-quiet:hover:not(:disabled), .ai-grant-allow.is-ghost:hover:not(:disabled) { filter: none; background: color-mix(in srgb, var(--el-color-primary) 8%, transparent); }
.ai-grant-allow:hover:not(:disabled) { filter: brightness(1.06); }
.ai-grant-allow:disabled { opacity: .6; cursor: default; }
</style>
