<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { activeTab, aiConfigVersion, bumpAiConfig, historyList, openFileInTab, openSettings, settings, tabs } from '../store'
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
  introTurn,
  loadedConversationId,
  messages,
  migrateLegacyConversation,
  nowLabel,
  openConversation,
  persistNow,
  resetSession,
  retryConversationSave,
  running,
  runStartedAt,
  setActiveTurn,
  skills,
  toolStateLabel,
  type ChatTurn
} from '../aiChatSession'
import type {
  AgentAttachment,
  AgentBalance,
  AgentConfig,
  AgentModelProfile,
  AgentSkill,
  AgentWorkspaceFile
} from '../../../shared/types'
import { analyzeTextStats, countChars } from '../utils/textStats'
import MarkdownIt from 'markdown-it'

const markdown = new MarkdownIt({ html: false, linkify: true })
function renderMarkdown(text: string): string {
  return markdown.render(text)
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
  allowUi: true,
  delegate: true,
  teamMembers: [],
  maxSteps: 8,
  maxSeconds: 0,
  maxContextTokens: 32_000,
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
watch(
  [() => activeTab.value?.id ?? '', aiActiveConversationId],
  () => {
    includeDoc.value = false
  }
)
const attachments = ref<AgentAttachment[]>([])
const attachmentBusy = ref(false)
const attachmentError = ref('')
const attachmentPreview = ref<{ name: string; url: string; path: string } | null>(null)
const attachmentPreviewBusy = ref('')
const workspaceFiles = ref<AgentWorkspaceFile[]>([])
const workspaceFilesLoading = ref(false)
let workspaceFilesRequest = 0
const atOpen = ref(false)
const atIndex = ref(-1)
const atQuery = ref('')
const atPicked = ref(0)
const scopeNotice = aiScopeNotice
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
let scrollFrame = 0

function onLogScroll(): void {
  const el = logEl.value
  if (!el) return
  stickToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 72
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

const mode = computed<'read' | 'write' | 'full'>(() => {
  if (form.allowWrite && form.allowShell) return 'full'
  if (form.allowWrite) return 'write'
  return 'read'
})

const PERMISSION_MODES = [
  { id: 'read', label: '只读', summary: '只能读；写入和执行都会被内核拒绝' },
  { id: 'write', label: '可写', summary: '可改工作区文件；命令仍受白名单限制' },
  { id: 'full', label: '全部允许', summary: '可写 + 可执行；工作区边界内自动放行' }
] as const

const permissionMenu = ref<HTMLDetailsElement | null>(null)
const permissionBusy = ref(false)
const permissionError = ref('')

function closePermissionMenu(): void {
  if (permissionMenu.value) permissionMenu.value.open = false
}

async function setPermission(next: 'read' | 'write' | 'full'): Promise<void> {
  closePermissionMenu()
  if (permissionBusy.value || next === mode.value) return
  permissionBusy.value = true
  permissionError.value = ''
  try {
    const saved = await window.mdpad.agent.setConfig({
      allowWrite: next !== 'read',
      allowShell: next === 'full'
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
    scopeNotice.value = `推理强度：${reasoningLabel(next)}${next === 0 ? '（不额外发送思考参数）' : ''} · 下一条消息生效`
  } catch (error) {
    reasoningPending.value = profile.reasoningEffort ?? 0
    scopeNotice.value = `保存推理强度失败：${(error as Error).message}`
  } finally {
    reasoningSaving.value = false
  }
}

const modelLabel = computed(() => {
  if (running.value) return '正在工作'
  if (!config.value) return '读取配置…'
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
  // profile.name 在旧配置里常常就是另一个模型名；它不能出现在模型行副标题，
  // 否则第二行看起来就像“两个模型名叠在一起”。这里只保留厂商/接口信息。
  if (vendor && vendor !== model) return vendor
  return profile.baseUrl?.trim() || '自定义接口'
}

const modelOptions = computed<ModelOption[]>(() => {
  const seen = new Set<string>()
  const options: ModelOption[] = []
  for (const profile of form.profiles) {
    for (const model of profileModels(profile)) {
      if (!model || model === '（未填写模型）') continue
      const key = `${profile.id}::${model}`
      if (seen.has(key)) continue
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
    return 'https://bigmodel.cn/finance-center/overview'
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
    return '智谱国内开放平台没有公开的余额查询 API；点击打开官网查看余额与资源包'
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
  if (modelBusy.value || running.value || !profile) {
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
    const activeModel = picked?.model?.trim() || nextModel || picked?.name?.trim() || '模型'
    scopeNotice.value = `已切换到 ${activeModel} · 下一条消息生效`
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

const canSend = computed(() => draft.value.trim().length > 0 && !running.value)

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
  const limit = turn.contextLimit || 32_000
  if (!used || !limit) return null
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)))
}

function cachePercent(turn: ChatTurn): number | null {
  const usage = turn.usage
  if (!usage) return null
  if (typeof usage.cacheHitRate === 'number' && Number.isFinite(usage.cacheHitRate)) {
    return Math.max(0, Math.min(100, Math.round(usage.cacheHitRate * 100)))
  }
  if (!usage.promptTokens) return null
  return Math.max(0, Math.min(100, Math.round(((usage.cachedTokens || 0) / usage.promptTokens) * 100)))
}

/** 输入区常驻指标：取最近一次有 token 数据的 assistant 回合，不随气泡折叠消失。 */
const contextState = computed(() => {
  const turn = [...messages.value]
    .reverse()
    .find((item) => item.role === 'assistant' && (item.contextTokens || item.usage?.promptTokens))
  const used = turn?.contextTokens || turn?.usage?.promptTokens || 0
  const limit = turn?.contextLimit || 32_000
  const percent = used && limit ? Math.max(0, Math.min(100, Math.round((used / limit) * 100))) : 0
  const cache = turn ? cachePercent(turn) : null
  return {
    used,
    limit,
    percent,
    cache,
    title: turn
      ? `上下文约 ${used.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')} tokens（${percent}%）\n这是内核会话预算，不是模型原生上下文窗口\n缓存命中率 ${cache === null ? '无数据' : `${cache}%`}（服务商前缀缓存：只有请求开头连续相同的 token 才命中）`
      : `还没有请求数据；内核默认会话预算 ${limit.toLocaleString('en-US')} tokens（不是模型原生窗口）`
  }
})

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
    if (context !== null) return `上下文：${turn.contextTokens || 0} / ${turn.contextLimit || 32_000} tokens\n模型本次没有返回 token 用量，缓存命中无法计算。`
    return turn.meta || ''
  }
  const lines = [
    `本次总计：${usage.totalTokens || 0} tokens`,
    `输入：${usage.promptTokens || 0} · 输出：${usage.completionTokens || 0}`,
    `上下文：${turn.contextTokens || usage.promptTokens || 0} / ${turn.contextLimit || 32_000} tokens`,
    `缓存命中率：${usage.cachedTokens || 0} / ${usage.promptTokens || 0}${cachePercent(turn) !== null ? `（${cachePercent(turn)}%）` : ''}（服务商前缀缓存）`
  ]
  if (turn.costUsd) lines.push(`本次成本：$${turn.costUsd.toFixed(4)}`)
  return lines.join('\n')
}

function timelineItems(turn: ChatTurn) {
  return turn.activity.filter((item) => item.kind !== 'skill' && item.kind !== 'phase' && item.kind !== 'step')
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

function turnSkills(turn: ChatTurn): string[] {
  const used = turn.activity.filter((item) => item.kind === 'skill').map((item) => item.text)
  return [...new Set([...(turn.skills ?? []), ...used])].filter(Boolean)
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

async function send(): Promise<void> {
  const input = draft.value.trim()
  if (!input || running.value) return
  if (input.startsWith('/')) {
    draft.value = ''
    runSlashCommand(input)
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
    skills: assemblySkillNames()
  }
  messages.value.push(turn)
  setActiveTurn(turn.id, activeId || undefined)
  draft.value = ''
  running.value = true
  runStartedAt.value = Date.now()
  scrollToBottom(true)
  void nextTick(syncComposerHeight)

  try {
    await window.mdpad.agent.start(
      input,
      buildDoc(),
      aiActiveProjectId.value,
      aiActiveConversationId.value,
      conversationContext,
      pendingAttachments,
      activeDocPath
    )
    attachments.value = []
    attachmentError.value = ''
  } catch (error) {
    running.value = false
    turn.status = 'error'
    turn.text = (error as Error).message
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
  const lines: string[] = []
  let budget = 5800
  for (const turn of history) {
    const text = (turn.text || '').trim()
    if (!text) continue
    const clipped = text.slice(0, Math.min(1600, budget))
    budget -= clipped.length
    lines.push(`${turn.role === 'user' ? '用户' : '助手'}：${clipped}`)
    if (budget <= 0) break
  }
  return lines.join('\n\n')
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
  const out: AgentWorkspaceFile[] = []
  for (let i = messages.value.length - 1; i >= 0; i -= 1) {
    const list = messages.value[i]?.attachments
    if (!Array.isArray(list)) continue
    for (const file of list) {
      if (!file?.path) continue
      const key = file.path.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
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

function answerApproval(allow: boolean): void {
  const card = approval.value
  if (!card) return
  const convId = aiActiveConversationId.value
  approval.value = null
  void window.mdpad.agent.approve(card.id, allow, convId).catch(() => false)
  void nextTick(() => composerEl.value?.focus())
}

function scrollToBottom(force = false): void {
  if (force) stickToBottom.value = true
  if (scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    if (!stickToBottom.value) return
    const el = logEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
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
  el.style.height = 'auto'
  el.style.height = `${Math.min(160, el.scrollHeight)}px`
}

async function copyText(text: string, label = '已复制'): Promise<void> {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    scopeNotice.value = `${label} · ${countChars(text)} 字符`
  } catch {
    scopeNotice.value = '复制失败：剪贴板不可用'
  }
}

function copyLastAnswer(): void {
  void copyText(lastAssistant.value?.text || lastAnswerFallback(), '已复制回答')
}

function lastAnswerFallback(): string {
  for (let index = messages.value.length - 1; index >= 0; index -= 1) {
    const turn = messages.value[index]
    if (turn.role === 'assistant' && turn.text) return turn.text
  }
  return ''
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
  '/mode 权限模式 · /ui 界面操控开关 · /skill 指定技能 · /agent 指定团队成员 · /model 切换模型 · /clear 清空会话 · /settings 扩展与设置'

function openModelMenu(): void {
  if (modelMenuOpen.value) return
  toggleModelMenu()
}

function openPermissionMenu(): void {
  if (!permissionMenu.value) {
    scopeNotice.value = '运行中不能切换权限，等本轮结束或先停止'
    return
  }
  closePermissionMenu()
  void nextTick(() => {
    if (permissionMenu.value) permissionMenu.value.open = true
  })
}

function runSlashCommand(raw: string): void {
  const tokens = raw.slice(1).trim().split(/\s+/)
  const command = (tokens[0] || '').toLowerCase()
  const arg = tokens.slice(1).join(' ').trim()
  switch (command) {
    case 'mode':
    case 'permissions':
      if (arg === 'read' || arg === '只读') void setPermission('read')
      else if (arg === 'write' || arg === '可写') void setPermission('write')
      else if (arg === 'full' || arg === '全权') void setPermission('full')
      else openPermissionMenu()
      break
    case 'ui':
      void toggleUiPermission(form.allowUi === false)
      break
    case 'skill':
    case 'skills': {
      const names = skills.value.map((item) => item.name)
      if (!names.length) {
        scopeNotice.value = '还没有安装技能包，请在「AI 设置 > 扩展中心」导入'
        break
      }
      const picked = arg || names[0]
      draft.value = `请使用技能「${picked}」来完成以下任务：`
      scopeNotice.value = `可用技能：${names.join('、')}`
      break
    }
    case 'agent': {
      const team = (form.teamMembers ?? []).filter((m) => m.enabled)
      const roles = team.length ? team.map((m) => `${m.id}(${m.name})`) : ['research(调研)', 'review(审阅)', 'edit(编辑)']
      const picked = arg || (team[0]?.id ?? 'research')
      draft.value = `请派发给子代理「${picked}」执行：`
      scopeNotice.value = `可用子代理：${roles.join('、')}`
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

const slashCommands: SlashCommand[] = [
  { name: 'mode', label: '权限模式', description: '切换文件只读 / 可写 / 全权（/mode read|write|full）', icon: 'shield' },
  { name: 'ui', label: '界面操控开关', description: '独立开关 AI 操控选项卡、分类与视图的权限', icon: 'list' },
  { name: 'skill', label: '指定技能', description: '指定本轮使用的技能包（可跟技能名）', icon: 'zap' },
  { name: 'agent', label: '指定子代理', description: '指定派发给某个智能体团队成员或角色', icon: 'layers' },
  { name: 'model', label: '切换模型', description: '直接切换当前模型，不打开设置', icon: 'layers' },
  { name: 'clear', label: '清空会话', description: '清空当前对话并重置会话缓存', icon: 'trash' },
  { name: 'settings', label: 'AI 扩展与设置', description: '管理模型、记忆画像、工具、技能与团队', icon: 'settings' }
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
  runSlashCommand(`/${item.name}`)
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

async function openAiSettings(): Promise<void> {
  scopeNotice.value = ''
  await loadConfig()
  openSettings('ai')
}

async function refreshSkills(): Promise<void> {
  try {
    skills.value = await window.mdpad.agent.listSkills()
  } catch {
    skills.value = []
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
  if (modelMenuOpen.value && target && !target.closest('.ai-model-pop') && !modelTrigger.value?.contains(target)) {
    closeModelMenu()
  }
  if (atOpen.value && target && !target.closest('.ai-compose')) atOpen.value = false
  if (slashOpen.value && target && !target.closest('.ai-compose')) draft.value = ''
}

onMounted(async () => {
  bindAgentSession()
  scrollToBottom()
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
  window.addEventListener('keydown', onWindowKeydown)
  document.addEventListener('pointerdown', onDocumentPointerDown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  if (scopeNoticeTimer) clearTimeout(scopeNoticeTimer)
  scopeNoticeTimer = null
  // 面板关闭后重新打开时，不应继续展示上一次操作的临时提示。
  scopeNotice.value = ''
  closeModelMenu()
  if (scrollFrame) cancelAnimationFrame(scrollFrame)
  scrollFrame = 0
})

// 配置变更后刷新，不改动正在进行的会话
watch(aiConfigVersion, () => {
  void loadConfig()
})

// 一轮结束后余额通常已经变化；只在面板确实能看到时刷新一次
watch(running, (now, before) => {
  if (before && !now && canQueryBalance.value) void refreshBalance(true)
})

// 切会话时重新跟随底部，避免沿用上一段对话的滚动状态。
watch(aiActiveConversationId, () => {
  stickToBottom.value = true
  scrollToBottom()
})

// 项目/对话一换，@ 候选与已选附件都必须跟着新 scope 走；旧列表绝不能跨项目残留。
watch([aiActiveProjectId, aiActiveConversationId], resetWorkspaceFiles)

// 流式输出跟随到底部；用户主动上滚后停止跟随，避免抢滚动位置。
watch(
  messages,
  () => {
    if (stickToBottom.value) scrollToBottom()
  },
  { deep: true }
)
</script>

<template>
  <section class="ai-chat" :class="{ 'is-docked': props.docked }" aria-label="AI 对话">
    <header class="ai-head">
      <div class="ai-head-row is-drag" :title="props.docked ? '拖动标题转回悬浮窗' : ''" @pointerdown="onHeadPointerDown">
        <span class="ai-head-mark" aria-hidden="true"><AppIcon name="spark" :size="15" :stroke-width="1.7" /></span>
        <strong class="ai-head-title">AI 对话</strong>
        <span class="ai-state" :data-tone="statusTone" :title="running ? '正在运行' : form.demo ? '演示模式' : '就绪'">
          <i></i>
          <span>{{ running ? `运行 ${runningSeconds || ''}`.trim() : form.demo ? '演示' : '就绪' }}</span>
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
        <span class="ai-state is-compact" :data-tone="statusTone" :title="running ? '正在运行' : form.demo ? '演示模式' : '就绪'">
          <i></i>
          <span>{{ running ? `${runningSeconds || 0}s` : form.demo ? '演示' : '就绪' }}</span>
        </span>
        <span class="ai-head-scope" :title="scopePaths">{{ compactScope }}<template v-if="aiActiveProject && aiActiveConversation"> / {{ aiActiveConversation.title }}</template></span>
        <div class="ai-head-actions">
          <details v-if="!running" ref="permissionMenu" class="ai-perm">
            <summary class="ai-tool-btn" title="权限范围：只读 / 可写 / 全部允许">
              <AppIcon name="shield" :size="14" :stroke-width="1.7" />
              <span>{{ mode === 'read' ? '只读' : mode === 'write' ? '可写' : '全权' }}</span>
            </summary>
            <div class="ai-perm-menu">
              <div class="ai-perm-head">本次工作区权限</div>
              <button
                v-for="item in PERMISSION_MODES"
                :key="item.id"
                type="button"
                class="ai-perm-item"
                :data-active="mode === item.id ? 'true' : undefined"
                :disabled="permissionBusy"
                @click="setPermission(item.id)"
              >
                <b>{{ item.label }}</b>
                <span>{{ item.summary }}</span>
              </button>
              <label class="ai-perm-ui-toggle" title="独立控制是否允许 AI 打开/切换选项卡、展开分类与切换视图，不影响本地文件读写限制">
                <input
                  type="checkbox"
                  :checked="form.allowUi !== false"
                  :disabled="permissionBusy"
                  @change="toggleUiPermission(($event.target as HTMLInputElement).checked)"
                />
                <span>
                  <b>允许操控 MdPad 界面</b>
                  <small>打开选项卡 / 展开分类 / 切换视图（独立于文件写权限）</small>
                </span>
              </label>
              <p v-if="permissionError" class="ai-perm-error">{{ permissionError }}</p>
              <button class="ai-perm-more" type="button" @click="openAiSettings">细粒度设置…</button>
            </div>
          </details>
          <button class="ai-tool-btn icon-only" type="button" title="AI 设置" aria-label="AI 设置" @click="openAiSettings">
            <AppIcon name="settings" :size="14" :stroke-width="1.7" />
          </button>
          <button class="ai-tool-btn icon-only" type="button" title="导出对话与工具轨迹" aria-label="导出" @click="exportLog">
            <AppIcon name="download" :size="14" :stroke-width="1.7" />
          </button>
          <button class="ai-tool-btn icon-only" type="button" title="清空当前对话" aria-label="清空对话" @click="clearChat">
            <AppIcon name="trash" :size="14" :stroke-width="1.7" />
          </button>
        </div>
      </div>
    </header>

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

    <div ref="logEl" class="ai-log" aria-live="polite" @scroll.passive="onLogScroll">
      <div v-if="conversationLoading" class="ai-conversation-state">正在打开对话…</div>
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

      <div
        v-for="turn in messages"
        v-show="!conversationLoading && !conversationError && isTurnVisible(turn)"
        :key="turn.id"
        class="ai-message"
        :class="turn.role"
      >
        <span v-if="turn.role === 'assistant'" class="ai-avatar" aria-hidden="true">
          <AppIcon name="spark" :size="13" :stroke-width="1.7" />
        </span>
        <div class="ai-message-main">
          <div v-if="turn.role === 'user'" class="ai-user-bubble">{{ turn.text }}</div>
          <div v-if="turn.role === 'user' && turn.attachments?.length" class="ai-user-files">
            <button
              v-for="file in turn.attachments"
              :key="file.path"
              type="button"
              class="ai-user-file"
              :title="`${file.path}\n点击${file.kind === 'image' ? '预览' : '用系统程序打开'}`"
              @click="openAttachment(file)"
            >
              <AppIcon :name="file.kind === 'image' ? 'image' : 'file'" :size="11" />
              <b>{{ file.name }}</b>
              <small>{{ formatAttachmentSize(file.size) }}</small>
            </button>
          </div>

          <template v-if="turn.role !== 'user'">
            <div class="ai-author">
              <b>MdPad AI</b>
              <span v-if="turnMeta(turn)" :title="turnMetaTitle(turn)">{{ turnMeta(turn) }}</span>
              <span v-else-if="turn.status === 'error'" class="ai-bad">失败</span>
              <span v-else-if="turn.status === 'stopped'" class="ai-warn">已停止</span>
            </div>

            <details
              v-if="timelineItems(turn).length"
              class="ai-trace-group"
              :data-running="turn.status === 'running' ? 'true' : undefined"
              :open="defaultExpanded || turn.status === 'running'"
            >
              <summary class="ai-trace-summary">
                <span class="ai-trace-dot" aria-hidden="true"></span>
                <span>{{ traceSummary(turn) }}</span>
                <AppIcon name="chevron-down" :size="12" class="ai-fold-chevron" />
              </summary>
              <div class="ai-timeline">
              <template v-for="(item, index) in timelineItems(turn)" :key="index">
                <details
                  v-if="item.kind === 'reasoning'"
                  class="ai-fold ai-fold-think"
                  :open="defaultExpanded || item.status === 'running'"
                >
                  <summary>
                    <AppIcon name="spark" :size="12" />
                    <span>{{ item.status === 'running' ? '正在思考…' : '思考过程' }}</span>
                    <AppIcon name="chevron-down" :size="12" class="ai-fold-chevron" />
                  </summary>
                  <div class="ai-fold-body ai-think-body">
                    <div class="ai-markdown" v-html="renderMarkdown(item.text)"></div>
                  </div>
                </details>

                <details
                  v-else-if="item.kind === 'tool'"
                  class="ai-tool-card"
                  :data-state="item.status || (item.ok === false ? 'error' : 'ok')"
                  :open="defaultExpanded || item.status === 'running'"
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
                  :open="defaultExpanded || item.status === 'running'"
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

            <div v-if="turn.text && turn.text.trim()" class="ai-answer ai-markdown" v-html="renderMarkdown(turn.text.trim())"></div>
            <div v-else-if="turn.status === 'running'" class="ai-typing" aria-label="正在运行">
              <i></i><i></i><i></i>
            </div>

            <div class="ai-turn-foot">
              <button
                v-if="turn.text && turn.text.trim()"
                class="ai-text-action"
                type="button"
                title="复制这条回答"
                @click="copyText(turn.text.trim(), '已复制回答')"
              >
                <AppIcon name="copy" :size="12" />复制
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

    <div v-if="approval" class="ai-approval" role="alertdialog" aria-label="等待批准">
      <div class="ai-approval-head">
        <span class="ai-approval-tag">等待批准</span>
        <b>{{ approval.tool }}</b>
        <span v-if="approval.permission" class="ai-approval-perm">{{ approval.permission }}</span>
      </div>
      <p class="ai-approval-body">{{ approval.summary || '内核请求执行该操作' }}</p>
      <div class="ai-approval-actions">
        <button class="ai-approval-allow" type="button" @click="answerApproval(true)">允许 <kbd>Enter</kbd></button>
        <button class="ai-approval-deny" type="button" @click="answerApproval(false)">拒绝 <kbd>Esc</kbd></button>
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
      <div class="ai-compose-box">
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
        <div class="ai-context-bar" :title="contextState.title">
          <span class="ai-context-bar-label">上下文</span>
          <div class="ai-context-bar-track" aria-hidden="true">
            <i :style="{ width: `${contextState.percent}%` }"></i>
          </div>
          <b>{{ contextState.percent }}%</b>
          <small>{{ formatContextTokens(contextState.used) }} / {{ formatContextTokens(contextState.limit) }}</small>
          <span class="ai-context-bar-cache" title="缓存命中率 = 服务商前缀缓存命中的 tokens / 本轮 prompt tokens；只有请求开头连续相同的 token 才命中，不是本地缓存">缓存命中率 {{ contextState.cache === null ? '—' : `${contextState.cache}%` }}</span>
        </div>
        <div class="ai-compose-foot">
          <button
            ref="modelTrigger"
            class="ai-model-chip"
            type="button"
            :title="`当前模型：${modelLabel}。点击切换厂商或模型`"
            :disabled="modelBusy || running"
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
            <span class="ai-context-doc-meta">{{ activeTab?.fileName }}</span>
          </label>
          <span v-else class="ai-context-empty">
            <AppIcon name="file" :size="11" />{{ activeTab ? '空文档不发送' : '未打开文件' }}
          </span>
          <span v-if="rememberedTurns" class="ai-context-memory" title="当前对话已进行的有效消息数；多轮对话会自动续接内核会话以保持前缀缓存">对话 {{ rememberedTurns }} 条</span>
          <span v-if="skills.length" class="ai-context-skill">技能 {{ skills.length }}</span>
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
          <button v-else class="ai-send" type="button" :disabled="!canSend" title="发送（Enter）" aria-label="发送" @click="send">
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
            :disabled="modelBusy || running"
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
        <p v-if="running" class="ai-model-note">运行中不能切换，等本轮结束或先停止。</p>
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
          <button class="ai-model-manage" type="button" @click="openAiSettings">管理厂商、模型与 Key…</button>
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

/* ---------------- 顶部：固定两行，窄面板也不把标题压成竖排 ---------------- */
.ai-head {
  display: flex;
  align-items: stretch;
  gap: 0;
  flex: 0 0 auto;
  min-width: 0;
  padding: 5px 8px 4px 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--md-border) 68%, transparent);
  background: color-mix(in srgb, var(--md-surface) 86%, transparent);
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
  padding: 4px 8px 3px 10px;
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
.ai-perm-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  width: 244px;
  padding: 7px;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-surface);
  box-shadow: 0 14px 34px rgb(0 0 0 / 16%);
}
.ai-perm-head { padding: 1px 3px 6px; color: var(--el-text-color-placeholder); font-size: 9.5px; letter-spacing: 0.04em; }
.ai-perm-item { display: block; width: 100%; padding: 7px; border: 0; border-radius: 6px; background: transparent; color: var(--el-text-color-primary); text-align: left; cursor: pointer; }
.ai-perm-item:hover { background: var(--md-soft-bg); }
.ai-perm-item[data-active='true'] { background: color-mix(in srgb, var(--el-color-primary) 10%, transparent); }
.ai-perm-item:disabled { opacity: 0.55; cursor: wait; }
.ai-perm-item b { display: block; font-size: 10.5px; font-weight: 600; }
.ai-perm-item span { display: block; margin-top: 2px; color: var(--el-text-color-secondary); font-size: 9.5px; line-height: 1.4; }
.ai-perm-error { margin: 4px 3px; color: var(--el-color-danger); font-size: 9.5px; line-height: 1.35; }
.ai-perm-more { width: 100%; margin-top: 4px; padding: 6px 7px 2px; border: 0; border-top: 1px solid color-mix(in srgb, var(--md-border) 64%, transparent); background: transparent; color: var(--el-color-primary); font-size: 9.5px; text-align: left; cursor: pointer; }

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
.ai-log {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 24px;
  padding: 24px clamp(16px, 4vw, 36px) 28px;
  overflow: auto;
  scrollbar-width: thin;
}
.ai-log > .ai-message,
.ai-log > .ai-welcome {
  width: 100%;
  max-width: 880px;
  margin-right: auto;
  margin-left: auto;
}
.ai-conversation-state { margin: auto; padding: 24px 10px; color: var(--el-text-color-secondary); font-size: 11.5px; text-align: center; }
.ai-conversation-state.is-error { color: var(--el-color-danger, #c45656); }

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

.ai-message { display: flex; align-items: flex-start; gap: 10px; width: 100%; }
.ai-message.user { justify-content: flex-end; }
.ai-avatar {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
  margin-top: 1px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 18%, var(--md-border));
  border-radius: 9px;
  background: color-mix(in srgb, var(--el-color-primary) 7%, var(--md-surface));
  color: var(--el-color-primary);
}
.ai-message-main { display: flex; flex: 1; min-width: 0; max-width: calc(100% - 36px); flex-direction: column; gap: 9px; }
.ai-message.user .ai-message-main { align-items: flex-end; max-width: 78%; }
.ai-author {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-height: 18px;
  margin-bottom: 1px;
  color: var(--el-text-color-placeholder);
  font-size: 10px;
}
.ai-author b {
  flex: 0 0 auto;
  color: var(--el-text-color-primary);
  font-size: 12px;
  font-weight: 650;
  letter-spacing: -0.01em;
  white-space: nowrap;
}
.ai-author span { min-width: 0; overflow: hidden; color: var(--el-text-color-secondary); font-size: 9.5px; font-variant-numeric: tabular-nums; text-overflow: ellipsis; white-space: nowrap; }
.ai-author span.ai-bad { color: var(--el-color-danger); }
.ai-author span.ai-warn { color: var(--el-color-warning); }
.ai-user-bubble {
  padding: 9px 13px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 16%, transparent);
  border-radius: 15px 15px 4px 15px;
  background: color-mix(in srgb, var(--el-color-primary) 7%, var(--md-surface));
  color: var(--el-text-color-primary);
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ai-user-files { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 5px; margin-top: 6px; }
.ai-user-file { display: inline-flex; align-items: center; gap: 5px; max-width: min(280px, 100%); padding: 4px 7px; border: 1px solid color-mix(in srgb, var(--md-border) 80%, transparent); border-radius: 7px; background: color-mix(in srgb, var(--md-surface) 88%, transparent); color: var(--el-text-color-regular); cursor: pointer; font: inherit; }
.ai-user-file:hover { border-color: color-mix(in srgb, var(--el-color-primary) 34%, transparent); color: var(--el-color-primary); }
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
  font-size: 13px;
  line-height: 1.82;
  overflow-wrap: anywhere;
}
.ai-answer :deep(p) { margin: 0 0 9px; }
.ai-answer :deep(p:empty), .ai-answer :deep(p:has(> br:only-child)) { display: none; }
.ai-answer :deep(p:last-child) { margin-bottom: 0; }
.ai-answer :deep(h1), .ai-answer :deep(h2), .ai-answer :deep(h3), .ai-answer :deep(h4) { margin: 16px 0 7px; font-weight: 650; line-height: 1.4; }
.ai-answer :deep(h1:first-child), .ai-answer :deep(h2:first-child), .ai-answer :deep(h3:first-child) { margin-top: 0; }
.ai-answer :deep(pre) { overflow: auto; margin: 9px 0; padding: 10px 12px; border: 1px solid color-mix(in srgb, var(--md-border) 76%, transparent); border-radius: 8px; background: color-mix(in srgb, var(--md-soft-bg) 55%, transparent); font-size: 11px; line-height: 1.55; }
.ai-answer :deep(code) { font-family: ui-monospace, Consolas, monospace; font-size: 0.94em; overflow-wrap: anywhere; word-break: break-word; }
.ai-answer :deep(ul), .ai-answer :deep(ol) { margin: 6px 0 9px; padding-left: 21px; }
.ai-answer :deep(li) { margin: 3px 0; }
.ai-answer :deep(blockquote) { margin: 8px 0; padding: 4px 10px; border-left: 2px solid color-mix(in srgb, var(--el-color-primary) 40%, transparent); color: var(--el-text-color-secondary); }
.ai-answer :deep(table) { width: 100%; margin: 10px 0; border-collapse: collapse; font-size: 11px; }
.ai-answer :deep(th), .ai-answer :deep(td) { padding: 6px 8px; border: 1px solid var(--md-border); text-align: left; }
.ai-answer :deep(a) { color: var(--el-color-primary); text-underline-offset: 2px; }

.ai-turn-foot { display: flex; align-items: center; gap: 8px; color: var(--el-text-color-placeholder); font-size: 10px; }
.ai-text-action { display: inline-flex; align-items: center; gap: 4px; padding: 0; border: 0; background: transparent; color: var(--el-text-color-placeholder); font: inherit; font-size: 10px; cursor: pointer; }
.ai-text-action:hover { color: var(--el-color-primary); }
.ai-bad { color: var(--el-color-danger); }
.ai-warn { color: var(--el-color-warning); }
.ai-followups { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 1px; }
.ai-followups button { padding: 6px 10px; border: 1px solid color-mix(in srgb, var(--md-border) 76%, transparent); border-radius: 999px; background: transparent; color: var(--el-text-color-secondary); font: inherit; font-size: 10px; cursor: pointer; }
.ai-followups button:hover { border-color: color-mix(in srgb, var(--el-color-primary) 34%, transparent); color: var(--el-color-primary); }

/* ---------------- 折叠：思考 / 过程 / 工具 / 技能分开 ---------------- */
.ai-fold {
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--md-border) 72%, transparent);
  border-radius: 9px;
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
.ai-tool-card { overflow: hidden; border: 1px solid color-mix(in srgb, var(--md-border) 80%, transparent); border-radius: 7px; background: color-mix(in srgb, var(--md-surface) 88%, var(--md-soft-bg)); font-size: 10px; }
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
.ai-compose { flex: 0 0 auto; padding: 10px clamp(16px, 4vw, 36px) 14px; background: linear-gradient(180deg, transparent, color-mix(in srgb, var(--md-surface) 90%, transparent) 32%); }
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
  border-radius: 7px;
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
.ai-context-doc-meta { overflow: hidden; opacity: 0.72; text-overflow: ellipsis; }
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
.ai-context-skill { flex: 0 0 auto; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--el-color-primary) 9%, transparent); color: var(--el-color-primary); font-size: 8.5px; }
.ai-context-memory { flex: 0 0 auto; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--el-color-success) 9%, transparent); color: var(--el-color-success); font-size: 8.5px; white-space: nowrap; }
.ai-send { display: grid; place-items: center; width: 27px; height: 27px; flex: 0 0 27px; margin-left: auto; padding: 0; border: 0; border-radius: 9px; background: var(--el-color-primary); color: #fff; cursor: pointer; }
.ai-send:disabled { opacity: 0.38; cursor: default; }
.ai-send-stop { background: color-mix(in srgb, var(--el-color-danger) 88%, #000 0%); }

/* 审批卡仍留在输入框上方 */
.ai-approval { flex: 0 0 auto; width: calc(100% - 2 * clamp(16px, 4vw, 36px)); max-width: 880px; margin: 0 auto 8px; padding: 9px 11px; border: 1px solid color-mix(in srgb, #c08a30 55%, var(--md-border)); border-radius: 10px; background: color-mix(in srgb, #f6e7c8 72%, var(--md-surface)); }
.ai-approval-head { display: flex; align-items: center; gap: 6px; font-size: 11.5px; }
.ai-approval-tag { padding: 1px 5px; border-radius: 4px; background: #c08a30; color: #fff; font-size: 9px; }
.ai-approval-perm { margin-left: auto; font-size: 9.5px; color: color-mix(in srgb, var(--md-text) 55%, transparent); }
.ai-approval-body { margin: 6px 0 8px; font-size: 11px; line-height: 1.5; word-break: break-word; }
.ai-approval-actions { display: flex; gap: 6px; }
.ai-approval-actions button { flex: 1; padding: 4px 8px; border-radius: 6px; border: 1px solid var(--md-border); background: var(--md-surface); color: var(--md-text); font-size: 11px; cursor: pointer; }
.ai-approval-allow { border-color: #2f7a4b !important; background: #2f7a4b !important; color: #fff !important; }
.ai-approval-actions kbd { margin-left: 4px; padding: 0 3px; border: 1px solid currentColor; border-radius: 3px; font-size: 9px; opacity: 0.75; }

@keyframes ai-blink { 0%, 80%, 100% { opacity: 0.22; } 40% { opacity: 0.9; } }
@keyframes ai-tool-pulse { 0%, 100% { opacity: 0.45; transform: scale(0.85); } 50% { opacity: 1; transform: scale(1.15); } }

/* 窄面板：不靠压缩标题，直接去掉次要信息，保证输入区一行不被挤爆 */
@container (max-width: 430px) {
  .ai-context-doc-meta,
  .ai-context-skill,
  .ai-context-memory { display: none; }
  .ai-context-doc { max-width: 34%; }
  .ai-model-chip { max-width: 46%; }
  .ai-head-scope { font-size: 9px; }
  .ai-attachment b { max-width: 120px; }
}
@container (max-width: 380px) {
  .ai-author { flex-wrap: wrap; gap: 2px 8px; }
  .ai-author span { flex: 1 0 100%; overflow: visible; line-height: 1.45; text-overflow: clip; white-space: normal; }
}
@container (max-width: 360px) {
  .ai-context-doc,
  .ai-context-empty { display: none; }
  .ai-model-chip { max-width: 44%; }
  .ai-balance { max-width: 48px; overflow: hidden; padding-inline: 4px; text-overflow: ellipsis; white-space: nowrap; }
  .ai-context-bar-cache { display: none; }
}

.ai-timeline { display: flex; flex-direction: column; gap: 5px; margin-top: 6px; padding-left: 8px; border-left: 2px solid color-mix(in srgb, var(--md-border) 85%, transparent); }
.ai-trace-group { margin-bottom: 8px; border: 1px solid color-mix(in srgb, var(--md-border) 75%, transparent); border-radius: 7px; padding: 5px 9px; background: color-mix(in srgb, var(--md-soft-bg) 45%, transparent); }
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
.ai-perm-ui-toggle { display: flex; align-items: flex-start; gap: 7px; margin-top: 6px; padding: 7px 8px; border-top: 1px solid var(--md-border); font-size: 11px; cursor: pointer; }
.ai-perm-ui-toggle input { margin: 2px 0 0; }
.ai-perm-ui-toggle span { display: flex; flex-direction: column; gap: 2px; }
.ai-perm-ui-toggle small { color: var(--el-text-color-secondary); font-size: 9.5px; line-height: 1.35; }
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
</style>
