import { computed, ref, watch } from 'vue'
import {
  aiActiveConversationId,
  aiConversationRevision,
  aiConversations,
  aiRunning,
  isConversationRunning,
  setConversationRunning
} from './aiWorkspace'
import { executeAgentUiAction } from './agentUiBridge'
import { registerDiffReviews } from './lib/diffReview'
import type {
  AgentAttachment,
  AgentDenialRecord,
  AgentEvent,
  AgentLog,
  AgentSkill,
  AgentWorkspaceFile
} from '../../shared/types'

/**
 * 一次 AI 对话的共享状态。
 *
 * 关键点：状态不能放在 AiChatPane 的 setup 里。浮窗、侧栏、停靠面板切换时
 * Vue 会销毁并重建组件；如果 messages / 已加载 id / 事件订阅都跟着实例走，
 * 旧实例的异步落盘还没完成，新实例就已经读到空文件，于是“内容消失”。
 * 这里把会话、订阅、落盘串行化都放到模块级，只保留一个真实来源。
 */

export type TurnStatus = 'running' | 'done' | 'stopped' | 'error'

export interface ActivitySubEvent {
  kind: 'tool' | 'reasoning' | 'plan' | 'info'
  text: string
  ok?: boolean
}

export interface PlanStepItem {
  id?: string
  title: string
  status: string
}

export interface Activity {
  kind:
    | 'reasoning'
    | 'phase'
    | 'step'
    | 'tool'
    | 'plan'
    | 'memory'
    | 'delegate'
    | 'info'
    | 'warn'
    | 'diff'
    | 'context'
    | 'skill'
  text: string
  ok?: boolean
  detail?: string
  toolName?: string
  toolSummary?: string
  callId?: string
  status?: 'running' | 'ok' | 'error' | 'stopped'
  startedAt?: number
  durationMs?: number
  args?: string
  output?: string
  /** 内核给出的结构化拒绝：提示条与授权按钮只认这个，不再解析 output 文案 */
  denial?: AgentDenialRecord
  /** 单步指标：只在本步模型响应事件里出现，用于说明这一步实际送了多少上下文 */
  usage?: ChatTurnUsage
  /** 结构化计划步骤 */
  planSteps?: PlanStepItem[]
  /** 子代理轨迹信息 */
  delegateId?: string
  delegateRole?: string
  delegateSteps?: number
  subEvents?: ActivitySubEvent[]
}

export interface ChatTurnUsage {
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  cachedTokens?: number
  cacheHitRate?: number
}

export interface ChatRunSnapshot {
  /** 本轮开始时的权限档位（L0/L2/L3/L4） */
  preset?: string
  model?: string
  workspace?: string
  delegate?: boolean
  /** 演示模式不请求真实模型 */
  demo?: boolean
  /** 本轮主代理专家 id；空/缺省表示默认 MdPad AI */
  expert?: string
  /** 本轮开始时可用的团队成员 id */
  team?: string[]
}

export interface ChatCacheStep {
  step: number
  promptTokens: number
  cachedTokens: number
  rate: number
}

export interface ChatTurn {
  id: string
  role: 'user' | 'assistant'
  text: string
  time: string
  status: TurnStatus
  activity: Activity[]
  /** 用户这一轮的附件；必须随 turn 落盘，刷新/重开对话后仍可点开 */
  attachments?: AgentAttachment[]
  /** 运行中插入的指令，不占新一轮任务入口 */
  steered?: boolean
  /** 回答里提到、且在工作区真实存在的文件；渲染成可点击文件卡 */
  files?: AgentAttachment[]
  /** 本次运行装配的技能（不是声称“已调用”，只如实展示可用集合） */
  skills?: string[]
  /** 本轮主代理专家 id；空/缺省表示默认 MdPad AI，用于历史气泡显示真实作者 */
  expert?: string
  meta?: string
  hint?: string
  steps?: number
  durationS?: number
  usage?: ChatTurnUsage
  /** 最近一次请求装配后的上下文 token；上限由设置中的会话预算决定（默认 32k） */
  contextTokens?: number
  contextLimit?: number
  costUsd?: number
  /** 开工前的条件快照；旧会话没有，运行视图会标注“未记录” */
  run?: ChatRunSnapshot
  /** 本轮 Agent 内部路由到的任务模式；只用于诊断，不是用户开关 */
  taskMode?: string
  /** 本轮 system / 前缀指纹，用于判断缓存为什么失效 */
  systemHash?: string
  prefixHash?: string
  /** 与上一条运行的指纹对比结论 */
  cacheBreak?: string
  /** 每一步模型调用的缓存命中率 */
  cacheSteps?: ChatCacheStep[]
  /** 最近一次请求的估算分布（system/tools/conversation/mcp/skills） */
  contextBreakdown?: Record<string, number>
  /** 本轮执行清单；随 turn 落盘，刷新/重开对话后仍可回看 */
  checklist?: ChecklistSnapshot
}

export interface ApprovalCard {
  id: string
  tool: string
  permission: string
  summary: string
  scope?: string
  code?: string
  path?: string
  command?: string
  grant?: { kind?: string; path?: string; argv?: string[] } | null
}

export interface QuestionOption {
  label: string
  description?: string
}

export interface QuestionCard {
  id: string
  question: string
  context?: string
  options: QuestionOption[]
  allowFreeText: boolean
}

export interface ChecklistItemView {
  id: string
  title: string
  status: string
  intent?: string
  acceptance?: string
  verification?: string
  evidence?: string
  note?: string
  files?: string[]
}

export interface ChecklistSnapshot {
  goal: string
  done: number
  total: number
  revision?: number
  items: ChecklistItemView[]
}

const STORAGE_KEY = 'mdpad.aiChat.v2'
/** 每个对话最近一次的 system / 前缀指纹，用来解释缓存命中率变化 */
const lastRunHashes = new Map<string, { system?: string; prefix?: string }>()
/** 单条对话保留的最大回合数（user+assistant 各算一条）；200 约等于 100 轮。 */
export const MAX_TURNS = 200

export function nowLabel(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

export function createId(): string {
  return `ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

export function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || filePath
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** 内核 denial → 界面记录；字段不合法时返回 undefined，旧内核仍然走正则回退 */
export function parseDenial(result: Record<string, unknown>): AgentDenialRecord | undefined {
  const meta = asRecord(result.meta)
  const denial = asRecord(meta.denial)
  const code = textOf(denial.code)
  if (!code) return undefined
  const argv = Array.isArray(denial.argv) ? denial.argv.map((item) => String(item)) : undefined
  return {
    code,
    tool: textOf(denial.tool) || textOf(meta.tool),
    permission: textOf(denial.permission) || textOf(meta.permission),
    message: textOf(denial.reason) || textOf(result.error) || '权限不足',
    path: textOf(denial.path) || undefined,
    argv,
    command: textOf(denial.command) || argv?.[0] || undefined,
    at: Date.now()
  }
}

/** 内核 checklist 快照 → 渲染层结构；字段坏了就跳过，不让一条脏数据拖垮整轮。 */
export function parseChecklist(raw: unknown): ChecklistSnapshot {
  const data = asRecord(raw)
  const items = (Array.isArray(data.items) ? data.items : [])
    .map((item) => asRecord(item))
    .map((item) => ({
      id: textOf(item.id),
      title: textOf(item.title) || '未命名条目',
      status: textOf(item.status) || 'pending',
      intent: textOf(item.intent) || undefined,
      acceptance: textOf(item.acceptance) || undefined,
      verification: textOf(item.verification) || undefined,
      evidence: textOf(item.evidence) || undefined,
      note: textOf(item.note) || undefined,
      files: Array.isArray(item.files) ? item.files.map((file) => String(file)) : undefined
    }))
    .filter((item) => item.id || item.title)
  const total = Number(data.total) || items.length
  const done = Number.isFinite(Number(data.done)) ? Number(data.done) : items.filter((item) => ['done', 'blocked', 'failed', 'skipped'].includes(item.status)).length
  return {
    goal: textOf(data.goal),
    done,
    total,
    revision: Number(data.revision) || undefined,
    items
  }
}

export function prettyArgs(value: unknown): string {
  let raw = value
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return String(raw)
    }
  }
  try {
    return JSON.stringify(raw ?? {}, null, 2)
  } catch {
    return String(raw ?? '')
  }
}

export function truncateOutput(text: string): string {
  const limit = 8000
  return text.length > limit ? `${text.slice(0, limit)}\n…（已截断显示）` : text
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return ''
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
}

export function toolStateLabel(item: Activity): string {
  if (item.status === 'running') return '运行中'
  if (item.status === 'stopped') return '已停止'
  if (item.status === 'error' || item.ok === false) return '失败'
  return '完成'
}

export function introTurn(): ChatTurn {
  return {
    id: 'ai-intro',
    role: 'assistant',
    text: '在这个窗口里直接说要做的事：它会在工作区里读写文件、跑命令、查记忆，并把每一步显示在气泡上方。',
    hint: '左侧栏选项目（挂目录）或主对话；模型、权限与团队在标题栏「AI」工作台里配置。',
    time: nowLabel(),
    status: 'done',
    activity: []
  }
}

export const messages = ref<ChatTurn[]>([introTurn()])
export const draft = ref('')
export const running = aiRunning
const approvalsByConversation = ref<Record<string, ApprovalCard | null>>({})
export const approval = computed<ApprovalCard | null>({
  get: () => {
    const id = aiActiveConversationId.value || 'default'
    return approvalsByConversation.value[id] ?? null
  },
  set: (value) => {
    const id = aiActiveConversationId.value || 'default'
    approvalsByConversation.value = { ...approvalsByConversation.value, [id]: value }
  }
})
const questionsByConversation = ref<Record<string, QuestionCard | null>>({})
export const question = computed<QuestionCard | null>({
  get: () => {
    const id = aiActiveConversationId.value || 'default'
    return questionsByConversation.value[id] ?? null
  },
  set: (value) => {
    const id = aiActiveConversationId.value || 'default'
    questionsByConversation.value = { ...questionsByConversation.value, [id]: value }
  }
})
const startedAtByConversation = ref<Record<string, number>>({})
export const runStartedAt = computed<number>({
  get: () => {
    const id = aiActiveConversationId.value || 'default'
    return startedAtByConversation.value[id] ?? 0
  },
  set: (value) => {
    const id = aiActiveConversationId.value || 'default'
    startedAtByConversation.value = { ...startedAtByConversation.value, [id]: value }
  }
})
export const skills = ref<AgentSkill[]>([])
export const conversationLoading = ref(false)
export const conversationError = ref('')
/** 从 localStorage 缓存补回未落盘记录时的提示。 */
export const conversationRecovered = ref('')
/** 当前对话保存失败时的可见提示；不能再让 IPC 克隆错误静默吞掉。 */
export const conversationSaveError = ref('')
export const loadedConversationId = ref('')
export const activeTurnId = ref('')
const activeTurnsByConversation = new Map<string, string>()

/**
 * 流式正文先在缓冲区里合并，再每 100ms 刷进响应式 turn.text。
 * 模型每 token 都触发一次整段消息列表重渲染，会把主线程钉死；合并后
 * 渲染频率从几十次/秒降到十几次/秒，同时不改变最终正文。
 */
const STREAM_FLUSH_MS = 100
const MAX_TURN_TEXT = 2_000_000
const MAX_REASONING_TEXT = 200_000
const streamBuffers = new Map<string, { turn: ChatTurn; text: string; conversationId: string }>()
let streamFlushTimer: number | null = null
const streamPersistAt = new Map<string, number>()

function appendCapped(turn: ChatTurn, text: string): void {
  if (!text) return
  const room = MAX_TURN_TEXT - turn.text.length
  if (room <= 0) return
  turn.text += room >= text.length ? text : text.slice(0, room)
}

function flushStreamDeltas(persist = true): void {
  if (streamFlushTimer !== null) {
    window.clearTimeout(streamFlushTimer)
    streamFlushTimer = null
  }
  if (!streamBuffers.size) return
  const touched = new Set<string>()
  for (const [, buffer] of streamBuffers) {
    appendCapped(buffer.turn, buffer.text)
    touched.add(buffer.conversationId)
  }
  streamBuffers.clear()
  if (!persist) return
  const now = Date.now()
  for (const convId of touched) {
    // 长流式输出期间也要落盘，但不能每个 80ms 都整份序列化。
    if (now - (streamPersistAt.get(convId) ?? 0) >= 1500) {
      streamPersistAt.set(convId, now)
      persistForConversation(convId)
    }
  }
}

function queueStreamDelta(turn: ChatTurn, conversationId: string, delta: string): void {
  if (!delta) return
  const key = `${conversationId}:${turn.id}`
  const buffer = streamBuffers.get(key)
  if (buffer) buffer.text += delta
  else streamBuffers.set(key, { turn, text: delta, conversationId })
  if (streamFlushTimer === null) {
    streamFlushTimer = window.setTimeout(() => {
      streamFlushTimer = null
      flushStreamDeltas()
    }, STREAM_FLUSH_MS)
  }
}

function trimActivity(turn: ChatTurn): void {
  if (turn.activity.length <= 400) return
  const running = turn.activity.filter((item) => item.status === 'running')
  const finished = turn.activity.filter((item) => item.status !== 'running').slice(-380)
  turn.activity = [...finished, ...running].slice(-400)
}

let conversationLoadToken = 0
let persistTimer: number | null = null

/** 已加载过的对话正文缓存：切换回来先显示缓存，再让磁盘写队列自己追平。 */
const conversationCache = new Map<string, ChatTurn[]>()
/** 同一对话的落盘按顺序排队，避免“旧内容后写”覆盖“新内容”。 */
const saveQueues = new Map<string, Promise<void>>()

function validTurns(raw: unknown[], conversationId?: string): ChatTurn[] {
  const liveRun = conversationId ? isConversationRunning(conversationId) : false
  const parsed = raw
    .filter((item) => item && typeof item === 'object' && typeof (item as ChatTurn).id === 'string')
    .map((item): ChatTurn => {
      const turn = item as ChatTurn
      const activity = (Array.isArray(turn.activity) ? turn.activity : [])
        // 1.6.4 每一步都会写一条“上下文已裁剪”，即使没有真裁剪；新逻辑只保留真实事件
        .filter((entry) => !(entry?.kind === 'info' && /^上下文已裁剪$/.test(entry.text || '')))
        // 旧版把 init→request、request→decode、第 N 步这种内核阶段逐条摊开，用户读不懂；
        // 新版本不再记录 phase/step，旧会话加载时一并清掉。
        .filter((entry) => entry?.kind !== 'phase' && entry?.kind !== 'step')
        .map((entry) => {
          if (entry?.kind === 'context' && !entry.detail) {
            return {
              ...entry,
              detail:
                '这是内核装配本轮提示时对旧上下文的裁剪，只影响本次发给模型的内容，不改磁盘上的会话原文。'
            }
          }
          // 旧文案改成人话，但只改展示文本，不改变事件本身。
          if (entry?.kind === 'memory' && /^命中记忆 /.test(entry.text || '')) {
            return { ...entry, text: entry.text.replace('命中记忆 ', '参考了 ').replace(/ 条$/, ' 条历史记忆') }
          }
          return entry
        })
        .slice(-200)
      return {
        ...turn,
        role: turn.role === 'user' ? 'user' : 'assistant',
        // 只有“确实没有活着的运行”才把磁盘里的 running 改成 stopped；
        // 否则切走再切回来会把仍在执行的任务误标成已停止。
        status: turn.status === 'running' && !liveRun ? 'stopped' : turn.status ?? 'done',
        activity,
        skills: Array.isArray(turn.skills) ? turn.skills.filter((name) => typeof name === 'string').slice(0, 30) : undefined
      }
    })
  // 旧版本在事件重复时会落下一批“有角色、没正文、没活动”的空回合；它们会在界面上形成空行。
  const rendered = parsed.filter((turn) => {
    if (turn.id === 'ai-intro') return true
    const hasText = typeof turn.text === 'string' && turn.text.trim().length > 0
    return hasText || turn.activity.length > 0 || (turn.skills?.length ?? 0) > 0
  })
  return rendered.length ? rendered.slice(-MAX_TURNS) : [introTurn()]
}

export function activeTurn(conversationId?: string): ChatTurn | null {
  const convId = conversationId || loadedConversationId.value || aiActiveConversationId.value || ''
  // 后台对话必须只认自己的活动回合。之前这里会回退到全局 activeTurnId，
  // 切换对话后旧对话的事件可能被写到新对话的回合里，表现为“切走就停/串内容”。
  const scopedTurnId = convId
    ? activeTurnsByConversation.get(convId) || (convId === loadedConversationId.value ? activeTurnId.value : '')
    : activeTurnId.value
  const targetTurnId = scopedTurnId
  if (!targetTurnId) return null
  if (!convId || convId === loadedConversationId.value) {
    return messages.value.find((item) => item.id === targetTurnId) ?? null
  }
  const cached = conversationCache.get(convId)
  return cached?.find((item) => item.id === targetTurnId) ?? null
}

export function setActiveTurn(id: string, conversationId?: string): void {
  activeTurnId.value = id
  const convId = conversationId || loadedConversationId.value || aiActiveConversationId.value || ''
  if (convId) {
    if (id) activeTurnsByConversation.set(convId, id)
    else activeTurnsByConversation.delete(convId)
  }
}

export function resetSession(): void {
  messages.value = [introTurn()]
  setActiveTurn('')
  draft.value = ''
  persistNow()
  const convId = loadedConversationId.value
  if (convId) {
    void window.mdpad.agent.saveConversation(convId, { session: null }).catch(() => undefined)
  }
}

/**
 * Vue 的 ref/reactive 会把数组和嵌套活动项变成 Proxy。
 * Electron 的 IPC structured clone 不认 Proxy，会直接报
 * “An object could not be cloned.”；必须在这里深拷贝成纯对象再落盘。
 */
function toPlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function persistPayload(turns: ChatTurn[]): unknown[] {
  return toPlain(
    turns.map((item) => ({
      ...item,
      activity: (item.activity ?? []).slice(-200)
    }))
  )
}

/** localStorage 只当窗口缓存；真正历史仍以 conversations/*.json 为准。 */
function storedTurns(id: string): ChatTurn[] | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_KEY}.${id}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? validTurns(parsed, id) : null
  } catch {
    return null
  }
}

/**
 * 旧版本保存失败时，正文其实还在 localStorage 缓存里。
 * 只有“磁盘回合是缓存回合的子集”时才用缓存回补，避免把外部删除/清空的内容复活。
 */
function recoverTurns(id: string, disk: ChatTurn[]): { turns: ChatTurn[]; recovered: number } {
  const cached = storedTurns(id)
  if (!cached || cached.length <= disk.length) return { turns: disk, recovered: 0 }
  const diskIds = new Set(disk.map((turn) => turn.id))
  const cacheIds = new Set(cached.map((turn) => turn.id))
  if ([...diskIds].some((turnId) => !cacheIds.has(turnId))) return { turns: disk, recovered: 0 }
  const recovered = cached.filter((turn) => !diskIds.has(turn.id) && turn.id !== 'ai-intro').length
  if (!recovered) return { turns: disk, recovered: 0 }
  return { turns: cached, recovered }
}

/** 粗略估算正文体积，避免为了判断“要不要写 localStorage”而先整份深拷贝。 */
function turnsSize(turns: ChatTurn[]): number {
  let size = 0
  for (const turn of turns) {
    size += (turn.text?.length || 0) + 160
    for (const item of turn.activity ?? []) {
      size += (item.text?.length || 0) + (item.output?.length || 0) + (item.args?.length || 0) + (item.detail?.length || 0) + 80
      if (size > 500_000) return size
    }
  }
  return size
}

const LOCAL_CACHE_MAX_CHARS = 400_000

/** 同步写 localStorage 只做窗口缓存；真正历史必须进 agent-workspace/conversations。 */
function writeCache(id: string, turns: ChatTurn[]): void {
  // 关键：缓存里放“活”的回合数组，不要再 validTurns 复制一份。
  // 复制会把 running 改成 stopped，切走再回来就会把仍在跑的任务显示成已停止。
  conversationCache.set(id, turns)
  const key = `${STORAGE_KEY}.${id}`
  // 1MB 级会话每次落盘都写 localStorage 会持续分配大字符串，直接把缓存降级为“只留磁盘”。
  if (turnsSize(turns) > LOCAL_CACHE_MAX_CHARS) {
    try {
      localStorage.removeItem(key)
    } catch {
      /* 忽略 */
    }
    return
  }
  try {
    localStorage.setItem(key, JSON.stringify(persistPayload(turns).slice(-MAX_TURNS)))
  } catch {
    /* 存储满不影响当前会话 */
  }
}

function enqueueSave(id: string, turns: ChatTurn[]): void {
  const payload = persistPayload(turns.slice(-MAX_TURNS))
  const previous = saveQueues.get(id) ?? Promise.resolve()
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      try {
        const meta = await window.mdpad.agent.saveConversation(id, { turns: payload })
        // 只更新侧栏元数据，不碰当前正文；否则慢请求会把用户刚看到的内容换掉
        const item = aiConversations.value.find((entry) => entry.id === id)
        if (item) Object.assign(item, meta)
        if (id === loadedConversationId.value) conversationSaveError.value = ''
      } catch (error) {
        const message = (error as Error).message || '未知错误'
        if (id === loadedConversationId.value) {
          conversationSaveError.value = `会话保存失败：${message}`
        }
        console.error('[MdPad] 会话落盘失败', id, error)
        throw error
      }
    })
    .then(() => undefined)
    .catch(() => undefined)
  saveQueues.set(id, next)
}

/** 切到某个对话前，先等它自己的旧保存任务结束，避免读到半旧文件。 */
function flushSave(id: string): Promise<void> {
  flushScheduledPersist(id)
  return saveQueues.get(id) ?? Promise.resolve()
}

export function persistNow(targetId = loadedConversationId.value): void {
  // 用户点停止/切走/关闭前，先把 100ms 缓冲里的正文刷进 turn.text，不能丢最后一段。
  flushStreamDeltas(false)
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer)
    persistTimer = null
  }
  // 只允许把当前正文写回“当前已加载”的对话。
  // 切走后的旧事件、加载中的空正文都不能再覆盖任何对话文件。
  if (!targetId || targetId !== loadedConversationId.value) return
  cancelScheduledPersist(targetId)
  const turns = messages.value
  writeCache(targetId, turns)
  enqueueSave(targetId, turns)
}

/** 保存失败后的显式重试入口，不再静默丢数据。 */
export function retryConversationSave(): void {
  if (!loadedConversationId.value) return
  conversationSaveError.value = ''
  persistNow()
}

/** 流式 token 每来一次都会改 messages；落盘按 1200ms 合并。 */
export function persistLater(): void {
  if (persistTimer !== null) return
  persistTimer = window.setTimeout(() => {
    persistTimer = null
    persistNow()
  }, 1200)
}

/** 只持久化指定对话：切换旧对话时用，绝不能把旧正文写到新 active id。 */
export function persistConversation(id: string, turns: ChatTurn[]): void {
  if (!id) return
  cancelScheduledPersist(id)
  writeCache(id, turns)
  enqueueSave(id, turns)
}

/**
 * 旧对话的流式事件不应该每个都同步深拷贝 1MB 正文。
 * 先更新内存缓存，真正落盘合并到一个短延迟里；切回该对话或退出前再强制 flush。
 */
const scheduledPersist = new Map<string, number>()

function cancelScheduledPersist(id: string): void {
  const timer = scheduledPersist.get(id)
  if (timer === undefined) return
  window.clearTimeout(timer)
  scheduledPersist.delete(id)
}

function scheduleConversationPersist(id: string, turns: ChatTurn[], delay = 1200): void {
  if (!id) return
  // 只更新活缓存，不在这里同步 JSON.stringify / localStorage；落盘时再统一写一次。
  conversationCache.set(id, turns)
  if (scheduledPersist.has(id)) return
  const timer = window.setTimeout(() => {
    scheduledPersist.delete(id)
    const latest = conversationCache.get(id)
    if (latest) {
      writeCache(id, latest)
      enqueueSave(id, latest)
    }
  }, delay)
  scheduledPersist.set(id, timer)
}

function flushScheduledPersist(id: string): void {
  const timer = scheduledPersist.get(id)
  if (timer === undefined) return
  window.clearTimeout(timer)
  scheduledPersist.delete(id)
  const latest = conversationCache.get(id)
  if (latest) enqueueSave(id, latest)
}

function flushAllScheduledPersist(): void {
  for (const id of [...scheduledPersist.keys()]) flushScheduledPersist(id)
}

/** 内存缓存优先，其次窗口级 localStorage；两者都算“可以立刻画出来”的正文。 */
function cachedTurnsFor(id: string): ChatTurn[] | null {
  const memory = conversationCache.get(id)
  if (memory) return memory
  const stored = storedTurns(id)
  if (stored) conversationCache.set(id, stored)
  return stored
}

/**
 * 切回一个仍在后台运行的对话时，磁盘上的 running 可能已经被旧版本写成 stopped。
 * 只要主进程的 run 还活着，就把该对话自己的活动回合恢复成 running；
 * 绝不能借用别的对话的 activeTurnId。
 */
function restoreLiveTurn(id: string): void {
  const turns = conversationCache.get(id)
  if (!turns) return
  const turnId = activeTurnsByConversation.get(id)
  const active = turnId ? turns.find((item) => item.id === turnId) : null
  const turn = active?.status === 'running'
    ? active
    : turns.slice().reverse().find((item) => item.role === 'assistant' && item.status === 'running')
  if (!turn) {
    // 旧版本可能把仍在跑的回合写成 stopped；最后一个助手回合就是当前 run 时，
    // 以主进程的 running 集合为准把它恢复回来。
    const last = turns.slice().reverse().find((item) => item.role === 'assistant')
    if (last && (last.status === 'stopped' || last.status === 'error')) {
      last.status = 'running'
      last.meta = ''
    }
    return
  }
  if (turn.status !== 'running') {
    turn.status = 'running'
    turn.meta = ''
  }
}

export async function openConversation(id: string, force = false): Promise<void> {
  if (!id) return
  const live = isConversationRunning(id)
  if (!force && loadedConversationId.value === id && cachedTurnsFor(id)) return

  const token = ++conversationLoadToken
  conversationError.value = ''
  conversationRecovered.value = ''
  conversationSaveError.value = ''
  const cached = cachedTurnsFor(id)

  if (cached) {
    // 先画缓存：切换对话时不要先清空正文再等磁盘，白屏就是这么来的。
    loadedConversationId.value = id
    messages.value = cached
    activeTurnId.value = activeTurnsByConversation.get(id) || ''
    conversationLoading.value = false
    if (live) restoreLiveTurn(id)
    // 后台仍在跑时，磁盘不是最新状态；强制读盘只会把 live 回合盖掉。
    if (!force || live) {
      void hydrateConversationFiles(id)
      return
    }
    // force 且不在运行：保留旧正文做骨架，后台读盘后原地替换，不闪白。
  } else {
    // 真正没有缓存才清空；同时用骨架屏占位，而不是只留一句“正在打开”。
    loadedConversationId.value = ''
    messages.value = []
    activeTurnId.value = ''
    conversationLoading.value = true
  }

  try {
    // 同一对话可能还有排队/待合并的保存任务；先让它落完，再读盘，避免读到旧内容。
    await flushSave(id)
    if (token !== conversationLoadToken || aiActiveConversationId.value !== id) return
    const data = await window.mdpad.agent.readConversation(id)
    if (token !== conversationLoadToken || aiActiveConversationId.value !== id) return
    const diskTurns = validTurns(Array.isArray(data.turns) ? data.turns : [], id)
    const recovered = recoverTurns(id, diskTurns)
    conversationCache.set(id, recovered.turns)
    loadedConversationId.value = id
    messages.value = recovered.turns
    activeTurnId.value = activeTurnsByConversation.get(id) || ''
    if (live) restoreLiveTurn(id)
    if (recovered.recovered > 0) {
      conversationRecovered.value = `已从本地缓存补回 ${recovered.recovered} 条未落盘记录`
      // 立刻把补回的内容写回磁盘，避免下一次启动又只剩旧文件。
      persistConversation(id, recovered.turns)
    }
    void hydrateConversationFiles(id)
  } catch (error) {
    if (token === conversationLoadToken && aiActiveConversationId.value === id) {
      // 有缓存时读盘失败也保留缓存，不要把已经画出来的对话清掉。
      if (!cached) loadedConversationId.value = ''
      conversationError.value = (error as Error).message
    }
  } finally {
    if (token === conversationLoadToken) conversationLoading.value = false
  }
}

/** 新对话第一次发消息时，把 localStorage 里的旧版单会话迁进去。 */
export async function migrateLegacyConversation(): Promise<void> {
  const legacy = localStorage.getItem(STORAGE_KEY)
  if (!legacy) return
  // 旧版本只有一个 key，没有绑定对话；只在当前对话为空时迁移一次。
  const current = aiActiveConversationId.value
  if (!current || loadedConversationId.value !== current) return
  try {
    const turns = validTurns(JSON.parse(legacy) as unknown[])
    if (turns.length > 1) {
      messages.value = turns
      persistNow(current)
      localStorage.removeItem(STORAGE_KEY)
    }
  } catch {
    localStorage.removeItem(STORAGE_KEY)
  }
}

function closeRunningTools(turn: ChatTurn | null, status: 'error' | 'stopped'): void {
  if (!turn) return
  const now = Date.now()
  for (const item of turn.activity) {
    if (item.kind !== 'tool' || item.status !== 'running') continue
    item.status = status
    item.ok = false
    item.durationMs = item.startedAt ? now - item.startedAt : undefined
  }
}

/** 运行结束时把仍在“正在思考”的卡片收口；否则历史记录会永久停在运行态。 */
function closeRunningReasoning(
  turn: ChatTurn | null,
  status: 'ok' | 'error' | 'stopped'
): void {
  if (!turn) return
  for (const item of turn.activity) {
    if (item.kind === 'reasoning' && item.status === 'running') item.status = status
  }
}

/**
 * 文件卡只收“本轮实际创建/修改/生成”的文件。
 * 仅被读取、打开、提到或作为当前选项卡引用的文件不附卡；读取不算交付。
 */
type WorkspaceFile = AgentWorkspaceFile

const FILE_CARD_WRITE_TOOLS = new Set([
  'fs_write',
  'fs_edit',
  'fs_move',
  'doc_create',
  'xlsx_create',
  'pptx_create'
])
const FILE_CARD_PATH_KEYS = new Set([
  'path',
  'file',
  'filepath',
  'file_path',
  'filename',
  'file_name',
  'name',
  'target',
  'targetpath',
  'target_path',
  'destination',
  'dest',
  'output',
  'outputpath',
  'output_path',
  'out',
  'files'
])
const FILE_CARD_EXT = /\.(?:md|markdown|html?|docx?|xlsx?|pptx?|pdf|txt|csv|json|ya?ml)$/i

function collectPathCandidates(value: unknown, out: Set<string>, depth = 0): void {
  if (depth > 5) return
  if (typeof value === 'string') {
    const text = value.trim()
    if (text && FILE_CARD_EXT.test(text)) out.add(text)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPathCandidates(item, out, depth + 1)
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (FILE_CARD_PATH_KEYS.has(key.toLowerCase())) collectPathCandidates(item, out, depth + 1)
  }
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      return asRecord(JSON.parse(raw))
    } catch {
      return {}
    }
  }
  return asRecord(raw)
}

/** 只取写入目标；fs_move 取 destination，不把 source 当成新交付。 */
function writtenPathsFromTool(toolName: string, rawArgs: unknown): string[] {
  const args = parseToolArgs(rawArgs)
  if (toolName === 'fs_move') {
    const dest =
      textOf(args.destination) ||
      textOf(args.target) ||
      textOf(args.target_path) ||
      textOf(args.to) ||
      textOf(args.new_path) ||
      textOf(args.output) ||
      ''
    return dest && FILE_CARD_EXT.test(dest) ? [dest] : []
  }
  const out = new Set<string>()
  collectPathCandidates(args, out)
  return [...out]
}

function fileMatchesCandidate(file: WorkspaceFile, candidate: string): boolean {
  const normalized = candidate.replace(/\\/g, '/').toLowerCase()
  const path = file.path.replace(/\\/g, '/').toLowerCase()
  const relative = file.relative.replace(/\\/g, '/').toLowerCase()
  const base = normalized.split('/').pop() || normalized
  return normalized === path || normalized === relative || base === file.name.toLowerCase()
}

function isAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value) || value.startsWith('/')
}

async function loadWorkspaceFiles(conversationId: string): Promise<WorkspaceFile[]> {
  const projectId = aiConversations.value.find((item) => item.id === conversationId)?.projectId || null
  return window.mdpad.agent.listWorkspaceFiles(projectId, conversationId)
}

async function hydrateGeneratedFiles(
  turn: ChatTurn | null,
  conversationId: string,
  force = false,
  workspaceFiles?: WorkspaceFile[],
  allowExternal = false
): Promise<boolean> {
  if (!turn || turn.role !== 'assistant') return false
  if (!force && turn.files?.length) return false
  const text = turn.text.trim()
  try {
    const files = workspaceFiles ?? (await loadWorkspaceFiles(conversationId))
    const writtenPaths = new Set<string>()
    for (const item of turn.activity) {
      if (item.kind !== 'tool' || !FILE_CARD_WRITE_TOOLS.has(item.toolName || '')) continue
      if (item.ok === false || (item.status && item.status !== 'ok')) continue
      for (const path of writtenPathsFromTool(item.toolName || '', item.args)) writtenPaths.add(path)
    }
    const matched = new Set<string>()
    const picked = new Map<string, AgentAttachment>()
    const add = (file: AgentAttachment): void => {
      if (picked.size >= 6 || picked.has(file.path)) return
      picked.set(file.path, file)
    }
    for (const candidate of writtenPaths) {
      const file = files.find((item) => fileMatchesCandidate(item, candidate))
      if (file) {
        matched.add(candidate)
        add({ path: file.path, name: file.name, kind: file.kind, size: file.size })
      }
    }
    // 生成到项目工作区之外的文件（例如导出到桌面）也应有卡片；
    // 只在当前轮结束后做这次存在性检查，历史回填不逐条访问磁盘。
    if (allowExternal) {
      for (const candidate of writtenPaths) {
        if (matched.has(candidate) || picked.size >= 6 || !isAbsolutePath(candidate)) continue
        try {
          add(await window.mdpad.agent.inspectAttachment(candidate))
        } catch {
          /* 路径不存在或没有权限：不附卡，也不影响正文 */
        }
      }
    }
    // 正文回退只认“已生成 / 已写入 / 已保存”等完成语义，并且必须在文件名附近；
    // 仅提到文件名，或“无未保存修改”这种否定句，不再生成文件卡。
    if (text) {
      const completion = /(?:已生成|已写入|已保存|已修改|已更新|已创建|已导出|生成好了|写好了|保存好了|修改好了|更新好了|创建好了|导出好了)/
      for (const file of files) {
        if (picked.size >= 6) break
        const index = text.indexOf(file.name)
        if (index < 0) continue
        const context = text.slice(Math.max(0, index - 60), index + file.name.length + 60)
        if (completion.test(context)) add({ path: file.path, name: file.name, kind: file.kind, size: file.size })
      }
    }
    if (!picked.size) {
      if (force && turn.files?.length) {
        turn.files = []
        return true
      }
      return false
    }
    turn.files = [...picked.values()]
    return true
  } catch {
    /* 工作区读不到时只是没有文件卡，不影响正文 */
    return false
  }
}

async function hydrateConversationFiles(conversationId: string): Promise<void> {
  const turns = conversationCache.get(conversationId) || messages.value
  const targets = turns.filter((turn) => turn.role === 'assistant' && turn.text.trim() && !turn.files?.length)
  if (!targets.length) return
  try {
    // 一轮对话只扫一次工作区，避免历史里每条回答都重复读盘。
    const workspaceFiles = await loadWorkspaceFiles(conversationId)
    if (!workspaceFiles.length) return
    let changed = false
    for (const turn of targets) {
      if (await hydrateGeneratedFiles(turn, conversationId, false, workspaceFiles)) changed = true
    }
    if (changed) persistConversation(conversationId, turns)
  } catch {
    /* 同上：历史里的文件卡失败不影响正文 */
  }
}

function note(kind: Activity['kind'], text: string, ok?: boolean, conversationId?: string): Activity | null {
  const turn = activeTurn(conversationId)
  if (!turn) return null
  const last = turn.activity[turn.activity.length - 1]
  if (last && last.kind === kind && last.text === text) return last
  const entry: Activity = { kind, text, ok }
  turn.activity.push(entry)
  if (turn.activity.length > 200) turn.activity.splice(0, turn.activity.length - 200)
  return entry
}

function summarizeToolCall(name: string, rawArgs: unknown): string {
  // Pi 的 MCP 工具名是 mcp__mdpad__read；显示时折叠成和 kernel 一致的工具语义。
  name = name.replace(/^mcp__[^_]+__/, '')
  const args = asRecord(
    typeof rawArgs === 'string'
      ? (() => {
          try {
            return JSON.parse(rawArgs)
          } catch {
            return {}
          }
        })()
      : rawArgs
  )
  const target = textOf(args.path) || textOf(args.file_path) || textOf(args.file_name) || textOf(args.name)
  switch (name) {
    case 'read':
      return target ? `读取 ${target}${args.start_line ? ` (L${args.start_line})` : ''}` : '读取文件'
    case 'list':
      return `列目录 ${target || '.'}`
    case 'search':
      return `搜索 "${textOf(args.query).slice(0, 32)}"${target && target !== '.' ? ` · ${target}` : ''}`
    case 'write':
      return target ? `写入 ${target}` : '写入文件'
    case 'edit':
      return target ? `局部编辑 ${target}` : '局部编辑文件'
    case 'doc_read':
      return target ? `读取文档 ${target}` : '读取办公文档'
    case 'memory_read':
      return '读取长期记忆'
    case 'memory_remember':
      return '写入长期记忆'
    case 'memory_update_profile':
      return '更新记忆画像'
    case 'memory_forget':
      return '删除记忆条目'
    case 'ask_user':
      return '等待你决定'
    case 'doc_create':
      return target ? `生成 Word ${target}` : '生成 Word 文档'
    case 'xlsx_create':
      return target ? `生成 Excel ${target}` : '生成 Excel 工作簿'
    case 'pptx_create':
      return target ? `生成 PPT ${target}` : '生成 PowerPoint'
    case 'fs_read':
      return target ? `读取 ${target}${args.start_line ? ` (L${args.start_line})` : ''}` : '读取文件'
    case 'fs_list':
      return `列目录 ${target || '.'}`
    case 'fs_search':
      return `搜索 "${textOf(args.query).slice(0, 32)}"${target && target !== '.' ? ` · ${target}` : ''}`
    case 'fs_edit':
      return target ? `局部编辑 ${target}` : '局部编辑文件'
    case 'fs_write':
      return target ? `写入 ${target}` : '写入文件'
    case 'fs_delete':
      return target ? `删除 ${target}` : '删除文件'
    case 'fs_move':
      return target ? `移动 ${target} → ${textOf(args.destination)}` : '移动文件'
    case 'fs_mkdir':
      return target ? `创建目录 ${target}` : '创建目录'
    case 'shell_run': {
      const argv = Array.isArray(args.argv) ? args.argv.map(String).join(' ') : ''
      return argv ? `执行 ${argv.slice(0, 48)}` : '执行命令'
    }
    case 'plan_set':
      return '制定执行计划'
    case 'plan_update':
      return `更新计划步骤 ${textOf(args.step_id)} → ${textOf(args.status)}`
    case 'delegate_task': {
      const role = textOf(args.role)
      const task = textOf(args.task)
      const tasks = Array.isArray(args.tasks) ? args.tasks.length : 0
      if (tasks) return `并行派发 ${tasks} 个${role ? ` ${role}` : ''} 子任务`
      return `派发子任务${role ? ` (${role})` : ''}：${task.slice(0, 36)}`
    }
    case 'ui_list_tabs':
      return '查看已打开选项卡'
    case 'ui_scroll_tabs': {
      const direction = textOf(args.direction)
      if (target) return `滚动到选项卡 ${baseName(target)}`
      if (direction === 'left') return '向左滚动选项卡栏'
      if (direction === 'right') return '向右滚动选项卡栏'
      return '滚动选项卡栏'
    }
    case 'ui_open_file':
      return target ? `在编辑器打开 ${baseName(target)}` : '打开文件选项卡'
    case 'ui_switch_tab':
      return `切换选项卡 ${target || textOf(args.tab_id)}`
    case 'ui_close_tab':
      return `关闭选项卡 ${target || textOf(args.tab_id) || '当前'}`
    case 'ui_list_categories':
      return '查看侧栏分类'
    case 'ui_open_category':
      return `展开分类 ${target || textOf(args.category_id)}`
    case 'ui_set_view_mode':
      return `切换视图为 ${textOf(args.mode)}`
    case 'ui_toggle_sidebar':
      return args.visible === true ? '展开侧边栏' : args.visible === false ? '收起侧边栏' : '切换侧边栏'
    default:
      return target ? `${name} · ${target}` : name
  }
}

function persistForConversation(conversationId?: string): void {
  const convId = conversationId || loadedConversationId.value
  if (!convId) return
  if (convId === loadedConversationId.value) {
    persistLater()
    return
  }
  const cached = conversationCache.get(convId)
  if (cached) scheduleConversationPersist(convId, cached, 1200)
}

/**
 * result / run_end / exit 是终态：延迟合并只适合流式中间态，
 * 终态必须立刻落盘，否则刚结束的清单、答案和停止原因会留在内存里，
 * 崩溃或立即切走时就丢。
 */
function persistFinishedConversation(conversationId?: string): void {
  const convId = conversationId || loadedConversationId.value
  if (!convId) return
  if (convId === loadedConversationId.value) {
    persistNow(convId)
    return
  }
  const cached = conversationCache.get(convId)
  if (cached) persistConversation(convId, cached)
}

function toolName(call: unknown): string {
  const record = asRecord(call)
  const fn = asRecord(record.function)
  return textOf(record.name) || textOf(fn.name) || '工具'
}

function isAskUserToolName(name: string): boolean {
  return name.replace(/^mcp__[^_]+__/, '') === 'ask_user'
}

/** 工具调用前的模型文本是“中间思考/说明”，移到思考卡，不混进最终答案。 */
function captureReasoning(turn: ChatTurn): void {
  const text = turn.text.trim()
  if (!text) return
  turn.activity.push({ kind: 'reasoning', text, status: 'ok' })
  turn.text = ''
}

function readUsage(raw: unknown): ChatTurnUsage | null {
  const usage = asRecord(raw)
  const promptTokens = Number(usage.prompt_tokens) || 0
  const completionTokens = Number(usage.completion_tokens) || 0
  const totalTokens = Number(usage.total_tokens) || promptTokens + completionTokens
  const cachedTokens = Number(usage.cached_tokens) || 0
  const reportedRate = Number(usage.cache_hit_rate)
  const cacheHitRate = Number.isFinite(reportedRate)
    ? reportedRate
    : promptTokens
      ? cachedTokens / promptTokens
      : 0
  if (!promptTokens && !completionTokens && !totalTokens && !cachedTokens && !Number.isFinite(reportedRate)) {
    return null
  }
  return { promptTokens, completionTokens, totalTokens, cachedTokens, cacheHitRate }
}

/**
 * 后台对话的事件如果比本地正文更早到达（例如刚切走、缓存还没回填），
 * 这里给它补一个属于该对话的占位回合，事件就不会因为 activeTurn 为空被丢掉。
 */
function ensureLiveTurn(convId: string): ChatTurn | null {
  const existing = activeTurn(convId)
  // 活动指针可能还停在上一轮已完成的回合上；新一轮 run_start 必须新建回合，
  // 否则后续 delta 会写进已结束的答案里。
  if (existing && existing.status === 'running') return existing
  const turns = conversationCache.get(convId) || (convId === loadedConversationId.value ? messages.value : null)
  if (!turns) return null
  const turn: ChatTurn = {
    id: createId(),
    role: 'assistant',
    text: '',
    time: nowLabel(),
    status: 'running',
    activity: []
  }
  turns.push(turn)
  conversationCache.set(convId, turns)
  activeTurnsByConversation.set(convId, turn.id)
  return turn
}

export function handleEvent(event: AgentEvent): void {
  const name = event.event
  // 事件自带 conversationId 时以它为准；没有时才回退，且优先当前激活对话。
  const convId = textOf(event.conversationId) || aiActiveConversationId.value || loadedConversationId.value || 'default'
  // 运行开始时就把该对话标记为 running：切走再切回、甚至窗口重载后，
  // 都不会把仍在跑的任务显示成“已停止”。
  if (name === 'run_start') {
    setConversationRunning(convId, true)
    ensureLiveTurn(convId)
  }
  // 非流式事件到达时，先把上一段流式正文落到 turn.text，保证工具调用/结果看到完整前文。
  if (name !== 'model_delta') flushStreamDeltas()

  if (name === 'ui_action_request') {
    const rid = textOf(event.id)
    const action = textOf(event.action)
    const args = asRecord(event.arguments)
    void executeAgentUiAction(action, args).then((result) => {
      void window.mdpad?.agent?.answerUiAction(convId, rid, result).catch(() => undefined)
    })
    return
  }

  switch (name) {
    case 'phase': {
      break
    }
    case 'reasoning_delta': {
      const turn = activeTurn(convId)
      const delta = textOf(event.text)
      if (!turn || !delta) break
      const last = turn.activity[turn.activity.length - 1]
      if (last && last.kind === 'reasoning' && last.status === 'running') {
        last.text = (last.text + delta).slice(-MAX_REASONING_TEXT)
      } else {
        turn.activity.push({ kind: 'reasoning', text: delta.slice(-MAX_REASONING_TEXT), status: 'running' })
      }
      break
    }
    case 'context_usage': {
      const turn = activeTurn(convId)
      if (!turn) break
      const breakdown = asRecord(event.breakdown)
      const values: Record<string, number> = {}
      for (const [key, value] of Object.entries(breakdown)) {
        const number = Number(value)
        if (Number.isFinite(number) && number > 0) values[key] = number
      }
      if (Object.keys(values).length) turn.contextBreakdown = values
      const limit = Number(event.limit)
      if (Number.isFinite(limit) && limit > 0) turn.contextLimit = limit
      break
    }
    case 'run_start': {
      const turn = activeTurn(convId)
      if (!turn) break
      const systemHash = textOf(event.system_hash)
      const prefixHash = textOf(event.prefix_hash)
      const previous = lastRunHashes.get(convId)
      turn.taskMode = textOf(event.task_mode) || undefined
      turn.systemHash = systemHash || undefined
      turn.prefixHash = prefixHash || undefined
      turn.cacheBreak = !previous
        ? '首次运行，没有上轮指纹可比较'
        : previous.system && systemHash && previous.system !== systemHash
          ? 'system prompt 变了（模式/指令/团队配置变化）'
          : previous.prefix && prefixHash && previous.prefix !== prefixHash
            ? '前缀变了（工具定义/历史消息/模型变化）'
            : '指纹未变；低命中更可能是服务商缓存过期或网关未报告缓存'
      lastRunHashes.set(convId, { system: systemHash, prefix: prefixHash })
      if (event.checklist && typeof event.checklist === 'object') {
        turn.checklist = parseChecklist(event.checklist)
      }
      break
    }
    case 'model_response': {
      const content = textOf(event.content)
      const reasoning = textOf(event.reasoning)
      const calls = Array.isArray(event.tool_calls) ? event.tool_calls.length : 0
      const turn = activeTurn(convId)
      const usage = readUsage(event.usage)
      // 结束当前正在流式的思考块
      if (turn) {
        const last = turn.activity[turn.activity.length - 1]
        if (last && last.kind === 'reasoning' && last.status === 'running') {
          last.status = 'ok'
        } else if (reasoning && (!last || last.kind !== 'reasoning' || last.text !== reasoning)) {
          turn.activity.push({ kind: 'reasoning', text: reasoning, status: 'ok' })
        }
        if (usage?.promptTokens) {
          turn.contextTokens = usage.promptTokens
        }
        if (usage?.promptTokens) {
          const step = Number(event.step) || (turn.cacheSteps?.length || 0) + 1
          const rate = Math.max(0, Math.min(100, Math.round((usage.cacheHitRate || 0) * 100)))
          turn.cacheSteps = [...(turn.cacheSteps || []), { step, promptTokens: usage.promptTokens, cachedTokens: usage.cachedTokens || 0, rate }].slice(-20)
        }
      }
      // 非流式 provider 不会先发 model_delta：有工具调用时把 content 当中间说明
      if (turn && content && calls && !turn.text.trim()) {
        turn.activity.push({ kind: 'reasoning', text: content, status: 'ok' })
      }
      break
    }
    case 'model_delta': {
      const turn = ensureLiveTurn(convId)
      if (turn) {
        const last = turn.activity[turn.activity.length - 1]
        if (last && last.kind === 'reasoning' && last.status === 'running') last.status = 'ok'
        queueStreamDelta(turn, convId, textOf(event.text))
      }
      // 高频 token 不在这里整份落盘；由 flushStreamDeltas 限频保存。
      return
    }
    case 'tool_call': {
      const turn = activeTurn(convId)
      if (!turn) break
      const previous = turn.activity[turn.activity.length - 1]
      if (previous && previous.kind === 'reasoning' && previous.status === 'running') {
        previous.status = 'ok'
      }
      captureReasoning(turn)
      const call = asRecord(event.call)
      const tool = toolName(event.call)
      const rawArgs = call.arguments ?? asRecord(call.function).arguments ?? {}
      const args = prettyArgs(rawArgs)
      const summary = summarizeToolCall(tool, rawArgs)
      turn.activity.push({
        kind: 'tool',
        toolName: tool,
        toolSummary: summary,
        callId: textOf(call.id),
        text: summary,
        status: 'running',
        startedAt: Date.now(),
        args,
        detail: args
      })
      break
    }
    case 'tool_result': {
      const turn = activeTurn(convId)
      const result = asRecord(event.result)
      const ok = result.ok !== false
      const denial = ok ? undefined : parseDenial(result)
      const output = truncateOutput(textOf(result.error) || textOf(result.content) || '（无输出）')
      const tool = toolName(event.call)
      const callId = textOf(asRecord(event.call).id)
      const block =
        turn?.activity
          .slice()
          .reverse()
          .find(
            (item) =>
              item.kind === 'tool' &&
              item.status === 'running' &&
              ((callId && item.callId === callId) || (!callId && item.toolName === tool))
          ) ??
        turn?.activity
          .slice()
          .reverse()
          .find((item) => item.kind === 'tool' && item.status === 'running' && item.toolName === tool)
      if (block) {
        block.status = ok ? 'ok' : 'error'
        block.ok = ok
        block.output = output
        block.denial = denial
        block.durationMs = block.startedAt ? Date.now() - block.startedAt : undefined
      } else if (turn && !isAskUserToolName(tool)) {
        turn.activity.push({
          kind: 'tool',
          toolName: tool,
          toolSummary: tool,
          callId,
          text: tool,
          status: ok ? 'ok' : 'error',
          ok,
          output,
          denial,
          durationMs: undefined
        })
      }
      if (!ok && isAskUserToolName(tool)) {
        note('warn', `询问失败：${output}`, false, convId)
      }
      break
    }
    case 'diff': {
      const files = Array.isArray(event.files) ? event.files : []
      for (const raw of files) {
        const file = asRecord(raw)
        const entry = note('diff', `改动 ${textOf(file.path)}`, true, convId)
        if (entry) entry.detail = textOf(file.diff)
      }
      if (files.length && event.reviewEnabled !== false) {
        void registerDiffReviews(files as Array<Record<string, unknown>>)
      }
      break
    }
    case 'approval_request': {
      const card: ApprovalCard = {
        id: textOf(event.id),
        tool: textOf(event.tool) || '工具',
        permission: textOf(event.permission),
        summary: textOf(event.summary),
        scope: textOf(event.scope),
        code: textOf(event.code),
        path: textOf(event.path),
        command: textOf(event.command),
        grant: (event.grant && typeof event.grant === 'object' ? event.grant : null) as ApprovalCard['grant']
      }
      approvalsByConversation.value = { ...approvalsByConversation.value, [convId]: card }
      note('info', `等待批准 · ${card.tool}`, undefined, convId)
      break
    }
    case 'approval_timeout':
      approvalsByConversation.value = { ...approvalsByConversation.value, [convId]: null }
      note('warn', '审批超时，已按拒绝处理', false, convId)
      break
    case 'question_request': {
      const rawOptions = Array.isArray(event.options) ? event.options : []
      const options: QuestionOption[] = rawOptions
        .map((option) => asRecord(option))
        .map((option) => ({
          label: textOf(option.label),
          description: textOf(option.description) || undefined
        }))
        .filter((option) => option.label)
      const card: QuestionCard = {
        id: textOf(event.id),
        question: textOf(event.question) || '需要你确认一下',
        context: textOf(event.context) || undefined,
        options,
        allowFreeText: event.allow_free_text !== false
      }
      questionsByConversation.value = { ...questionsByConversation.value, [convId]: card }
      note('info', '等待回答 · 需要你决定', undefined, convId)
      break
    }
    case 'question_timeout':
      questionsByConversation.value = { ...questionsByConversation.value, [convId]: null }
      note('warn', '询问超时，智能体已按“未回答”继续', false, convId)
      break
    case 'checklist': {
      const turn = activeTurn(convId)
      const snapshot = parseChecklist(event.checklist)
      if (turn) turn.checklist = snapshot
      break
    }
    case 'checklist_reminder':
      note('warn', '执行清单还有未完成项，已提醒智能体先收口', false, convId)
      break
    case 'checklist_incomplete':
      note('warn', '执行清单未全部完成，回答可能只覆盖了一部分', false, convId)
      break
    case 'plan': {
      const turn = activeTurn(convId)
      const plan = asRecord(event.plan)
      const total = Number(plan.total) || 0
      const done = Number(plan.done) || 0
      const rawSteps = Array.isArray(plan.steps) ? plan.steps : []
      const planSteps: PlanStepItem[] = rawSteps
        .map((s) => asRecord(s))
        .map((s) => ({
          id: textOf(s.id),
          title: textOf(s.title) || '步骤',
          status: textOf(s.status) || 'pending'
        }))
      if (turn && (total || planSteps.length)) {
        const label = `计划 · ${done}/${total || planSteps.length}`
        const existing = [...turn.activity].reverse().find((item) => item.kind === 'plan')
        if (existing) {
          existing.text = label
          existing.planSteps = planSteps
        } else {
          turn.activity.push({ kind: 'plan', text: label, planSteps })
        }
      }
      break
    }
    case 'plan_incomplete':
      note('warn', '计划未全部完成', false, convId)
      break
    case 'memory_retrieve': {
      const hits = Array.isArray(event.hits) ? event.hits.length : 0
      if (hits) note('memory', `参考了 ${hits} 条历史记忆`, true, convId)
      break
    }
    case 'memory_write':
      note('memory', `已保存记忆：${baseName(textOf(event.path))}`, true, convId)
      break
    case 'memory_auto_distill':
      note('memory', textOf(event.message) || '已自动沉淀长期记忆画像', true, convId)
      break
    case 'vision_start':
      note(
        'info',
        `正在用 ${textOf(event.profile) || '视觉模型'} 代读 ${Number(event.count) || 0} 张图片…`,
        undefined,
        convId
      )
      break
    case 'vision_done':
      note(
        'info',
        `已用 ${textOf(event.profile) || '视觉模型'} 代读 ${Number(event.count) || 0} 张图片`,
        true,
        convId
      )
      break
    case 'vision_error':
      note(
        'warn',
        `视觉代读失败（${textOf(event.profile) || '视觉模型'}）：${textOf(event.message) || '没有返回内容'}`,
        false,
        convId
      )
      break
    case 'delegate_batch':
      note('info', `并行派发 ${Number(event.count) || 0} 个子代理任务`, undefined, convId)
      break
    case 'delegate_start': {
      const turn = activeTurn(convId)
      if (!turn) break
      const delegateId = textOf(event.delegate_id) || textOf(event.session) || createId()
      const role = textOf(event.role) || 'general'
      const model = textOf(event.model)
      const taskText = textOf(event.task).slice(0, 80)
      turn.activity.push({
        kind: 'delegate',
        delegateId,
        delegateRole: model ? `${role} · ${model}` : role,
        text: taskText || '子代理任务',
        status: 'running',
        startedAt: Date.now(),
        subEvents: []
      })
      break
    }
    case 'delegate_event': {
      const turn = activeTurn(convId)
      if (!turn) break
      const delegateId = textOf(event.delegate_id)
      const inner = textOf(event.inner_event)
      const data = asRecord(event.data)
      const card = [...turn.activity]
        .reverse()
        .find((item) => item.kind === 'delegate' && (!delegateId || item.delegateId === delegateId))
      if (!card) break
      if (!card.subEvents) card.subEvents = []
      if (inner === 'tool_call') {
        const call = asRecord(data.call)
        const tool = toolName(call)
        const rawArgs = call.arguments ?? asRecord(call.function).arguments ?? {}
        card.subEvents.push({ kind: 'tool', text: summarizeToolCall(tool, rawArgs) })
      } else if (inner === 'tool_result') {
        const result = asRecord(data.result)
        const ok = result.ok !== false
        const lastTool = [...card.subEvents].reverse().find((s) => s.kind === 'tool' && s.ok === undefined)
        if (lastTool) lastTool.ok = ok
      } else if (inner === 'plan') {
        const plan = asRecord(data.plan)
        card.subEvents.push({ kind: 'plan', text: `子计划 ${Number(plan.done) || 0}/${Number(plan.total) || 0}` })
      }
      if (card.subEvents.length > 40) card.subEvents.splice(0, card.subEvents.length - 40)
      break
    }
    case 'delegate_end': {
      const turn = activeTurn(convId)
      if (!turn) break
      const delegateId = textOf(event.delegate_id) || textOf(event.session)
      const ok = event.ok !== false && !event.error
      const card = [...turn.activity]
        .reverse()
        .find((item) => item.kind === 'delegate' && item.status === 'running' && (!delegateId || item.delegateId === delegateId))
      if (card) {
        card.status = ok ? 'ok' : 'error'
        card.ok = ok
        card.delegateSteps = Number(event.steps) || undefined
        card.durationMs =
          typeof event.duration_s === 'number'
            ? Math.round(event.duration_s * 1000)
            : card.startedAt
              ? Date.now() - card.startedAt
              : undefined
        if (event.error) card.detail = textOf(event.error)
      } else {
        note('delegate', `子任务结束${ok ? '' : '（失败）'}`, ok, convId)
      }
      break
    }
    case 'context_trim': {
      const report = asRecord(event.report)
      const droppedUnits = Number(report.dropped_units) || 0
      const before = Number(report.before) || 0
      const after = Number(report.after) || 0
      const truncated = report.truncated === true
      const turn = activeTurn(convId)
      if (turn && before) {
        turn.contextTokens = before
        turn.contextLimit = Number(event.limit) || 32_000
      }
      if (!truncated && droppedUnits === 0 && before === after) break
      const entry = note(
        'context',
        truncated || droppedUnits
          ? `上下文已裁剪：丢弃 ${droppedUnits} 段 · ${before} → ${after} tokens`
          : `上下文已裁剪：${before} → ${after} tokens`,
        true,
        convId
      )
      if (entry) {
        entry.detail = '只影响本次发给模型的上下文，不改磁盘上的会话原文；稳定头部让相同前缀更容易命中缓存。'
      }
      break
    }
    case 'compaction': {
      const before = Number(event.tokens_before || event.before) || 0
      const after = Number(event.tokens_after || event.after) || 0
      const entry = note('context', `上下文已压缩：${before} → ${after} tokens`, true, convId)
      if (entry) {
        const summary = textOf(event.summary)
        entry.detail = summary
          ? `更早的回合已替换为结构化摘要，原文仍保存在会话文件中，可回放与分支。\n\n${summary}`
          : '更早的回合已替换为结构化摘要，原文仍保存在会话文件中，可回放与分支。'
      }
      break
    }
    case 'run_cancelled': {
      const turn = activeTurn(convId)
      if (turn && turn.status === 'running') {
        turn.status = 'stopped'
        turn.meta = `已停止 · ${textOf(event.reason) || '手动取消'}`
        closeRunningTools(turn, 'stopped')
        closeRunningReasoning(turn, 'stopped')
      }
      setConversationRunning(convId, false)
      break
    }
    case 'error': {
      const turn = activeTurn(convId)
      const message = textOf(event.message) || textOf(event.error) || '模型调用失败'
      if (turn && turn.status === 'running') {
        turn.status = 'error'
        turn.meta = message.slice(0, 160)
        closeRunningTools(turn, 'error')
        closeRunningReasoning(turn, 'error')
      }
      // provider 报错后内核不一定还能发出 run_end；这里先解除输入锁。
      setConversationRunning(convId, false)
      note('warn', message.slice(0, 160), false, convId)
      break
    }
    case 'result': {
      const turn = activeTurn(convId)
      if (!turn) break
      const finalText = textOf(event.final_text)
      if (finalText) turn.text = finalText
      const ok = event.ok !== false
      turn.status = ok ? 'done' : 'error'
      const steps = Number(event.steps) || 0
      const usage = readUsage(event.usage)
      const promptTokens = usage?.promptTokens || 0
      const totalTokens = usage?.totalTokens || 0
      const cacheHitRate = usage?.cacheHitRate || 0
      turn.steps = steps
      turn.durationS = Number(event.duration_s) || undefined
      turn.usage = usage ?? undefined
      const cost = Number(event.cost_usd)
      if (Number.isFinite(cost) && cost > 0) turn.costUsd = cost
      if (!turn.contextTokens && promptTokens) turn.contextTokens = promptTokens
      turn.meta = [
        steps ? `${steps} 步` : '',
        turn.durationS ? `${Math.round(turn.durationS)}s` : '',
        totalTokens ? `${totalTokens} tokens` : '',
        cacheHitRate ? `缓存 ${Math.round(cacheHitRate * 100)}%` : ''
      ]
        .filter(Boolean)
        .join(' · ')
      closeRunningTools(turn, 'error')
      closeRunningReasoning(turn, ok ? 'ok' : 'error')
      void hydrateGeneratedFiles(turn, convId, true, undefined, true).then((changed) => {
        if (changed) persistForConversation(convId)
      })
      break
    }
    case 'run_end': {
      const turn = activeTurn(convId)
      if (turn) {
        if (turn.status === 'running') {
          const ok = event.ok !== false
          turn.status = ok ? 'done' : 'error'
          if (!turn.meta) turn.meta = `${Number(event.steps) || 0} 步`
          closeRunningTools(turn, 'error')
          closeRunningReasoning(turn, ok ? 'ok' : 'error')
        }
        const duration = Number(event.duration_s)
        if (Number.isFinite(duration) && duration > 0) turn.durationS = duration
        const steps = Number(event.steps) || 0
        if (steps) turn.steps = steps
        if (event.checklist && typeof event.checklist === 'object') {
          turn.checklist = parseChecklist(event.checklist)
        }
        void hydrateGeneratedFiles(turn, convId, true, undefined, true).then((changed) => {
          if (changed) persistForConversation(convId)
        })
      }
      // 运行态只在 agent:exit 解锁：内核先发 run_end/result，进程随后才退出；
      // 若这里提前解锁，排队消息会在主进程仍持有 activeRuns 时启动，报“已有任务在运行”。
      break
    }
    default:
      break
  }
  const currentTurn = activeTurn(convId)
  if (currentTurn) trimActivity(currentTurn)
  if (event.event === 'result' || event.event === 'run_end' || event.event === 'error') {
    persistFinishedConversation(convId)
  } else {
    persistForConversation(convId)
  }
}

export function handleLog(log: AgentLog): void {
  const text = log.text.trim()
  if (!text) return
  if (!/traceback|error|exception|失败|错误/i.test(text)) return
  const convId = log.conversationId || loadedConversationId.value || aiActiveConversationId.value || undefined
  note('warn', text.slice(0, 160), false, convId)
  persistForConversation(convId)
}

export function handleExit(payload: { code: number | null; reason: string; message?: string; conversationId?: string }): void {
  // 进程退出前可能还有最后几十毫秒的输出在缓冲区里，先落到 turn.text 再收尾。
  flushStreamDeltas(false)
  const convId = payload.conversationId || loadedConversationId.value || aiActiveConversationId.value || 'default'
  setConversationRunning(convId, false)
  approvalsByConversation.value = { ...approvalsByConversation.value, [convId]: null }
  questionsByConversation.value = { ...questionsByConversation.value, [convId]: null }
  const turn = activeTurn(convId)
  if (!turn || turn.status !== 'running') {
    persistForConversation(convId)
    return
  }
  if (payload.reason === 'spawn_failed') {
    turn.status = 'error'
    turn.text = payload.message ?? '进程启动失败'
    closeRunningTools(turn, 'error')
    closeRunningReasoning(turn, 'error')
  } else if (payload.code === 0) {
    turn.status = 'done'
    if (!turn.text.trim()) turn.text = '运行结束。'
    closeRunningTools(turn, 'error')
    closeRunningReasoning(turn, 'ok')
  } else if (payload.code === 130) {
    turn.status = 'stopped'
    closeRunningTools(turn, 'stopped')
    closeRunningReasoning(turn, 'stopped')
  } else {
    turn.status = 'error'
    if (!turn.text.trim()) turn.text = `内核退出（code ${payload.code ?? 'null'}）`
    closeRunningTools(turn, 'error')
    closeRunningReasoning(turn, 'error')
  }
  if (convId === loadedConversationId.value) persistNow(convId)
  else {
    const cached = conversationCache.get(convId)
    if (cached) persistConversation(convId, cached)
  }
}

let unsubscribers: Array<() => void> = []

export function bindAgentSession(): void {
  if (unsubscribers.length) return
  const agent = window.mdpad?.agent
  if (!agent) return
  unsubscribers = [
    agent.onEvent(handleEvent),
    agent.onLog(handleLog),
    agent.onExit(handleExit)
  ]
  window.addEventListener('beforeunload', () => {
    persistNow()
    flushAllScheduledPersist()
  })
}

if (typeof window !== 'undefined') bindAgentSession()

/* 只注册一次导航监听：组件被销毁时也不会丢正文 */
watch(aiActiveConversationId, (id, oldId) => {
  // 只有旧对话确实已经加载完成时才保存它；加载中的半成品不能覆盖磁盘。
  if (oldId && oldId !== id && loadedConversationId.value === oldId) {
    flushStreamDeltas(false)
    // 切走时先更新内存缓存，把 1MB 级深拷贝/落盘让到切换动画之后，避免点击后整段卡住。
    scheduleConversationPersist(oldId, messages.value, 800)
  }
  // 不在切换瞬间把 loadedConversationId 摘空：openConversation 会先画缓存，
  // 这段空窗正是“切对话先白一下”的来源。真正没有缓存时由 openConversation 清理。
  activeTurnId.value = ''
  conversationError.value = ''
  conversationRecovered.value = ''
  conversationSaveError.value = ''
  if (!id) {
    loadedConversationId.value = ''
    messages.value = [introTurn()]
    conversationLoading.value = false
    return
  }
  void openConversation(id)
})

watch(aiConversationRevision, () => {
  const id = aiActiveConversationId.value
  if (!id) return
  // 切回已缓存对话时先画内存，不强制读盘：1MB 级 JSON 的解析/校验会卡主线程。
  // 真正没有缓存（新建、重启）时 openConversation 仍会读盘。
  void openConversation(id)
})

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
    if (!loadedConversationId.value) return
    persistLater()
  },
  { flush: 'post' }
)

export function setSkills(next: AgentSkill[]): void {
  skills.value = next
}
