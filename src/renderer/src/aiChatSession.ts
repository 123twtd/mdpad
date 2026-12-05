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

const STORAGE_KEY = 'mdpad.aiChat.v2'
/** 每个对话最近一次的 system / 前缀指纹，用来解释缓存命中率变化 */
const lastRunHashes = new Map<string, { system?: string; prefix?: string }>()
export const MAX_TURNS = 30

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

let conversationLoadToken = 0
let persistTimer: number | null = null

/** 已加载过的对话正文缓存：切换回来先显示缓存，再让磁盘写队列自己追平。 */
const conversationCache = new Map<string, ChatTurn[]>()
/** 同一对话的落盘按顺序排队，避免“旧内容后写”覆盖“新内容”。 */
const saveQueues = new Map<string, Promise<void>>()

function validTurns(raw: unknown[]): ChatTurn[] {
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
        status: turn.status === 'running' ? 'stopped' : turn.status ?? 'done',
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
  const targetTurnId = (convId && activeTurnsByConversation.get(convId)) || activeTurnId.value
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
    return Array.isArray(parsed) ? validTurns(parsed) : null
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

/** 同步写 localStorage 只做窗口缓存；真正历史必须进 agent-workspace/conversations。 */
function writeCache(id: string, turns: ChatTurn[]): void {
  const plain = persistPayload(turns)
  conversationCache.set(id, validTurns(plain))
  try {
    localStorage.setItem(`${STORAGE_KEY}.${id}`, JSON.stringify(plain.slice(-MAX_TURNS)))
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
        if (item) {
          item.turns = meta.turns
          item.updatedAt = meta.updatedAt
        }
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
  return saveQueues.get(id) ?? Promise.resolve()
}

export function persistNow(targetId = loadedConversationId.value): void {
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer)
    persistTimer = null
  }
  // 只允许把当前正文写回“当前已加载”的对话。
  // 切走后的旧事件、加载中的空正文都不能再覆盖任何对话文件。
  if (!targetId || targetId !== loadedConversationId.value) return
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

/** 流式 token 每来一次都会改 messages；落盘按 400ms 合并。 */
export function persistLater(): void {
  if (persistTimer !== null) return
  persistTimer = window.setTimeout(() => {
    persistTimer = null
    persistNow()
  }, 400)
}

/** 只持久化指定对话：切换旧对话时用，绝不能把旧正文写到新 active id。 */
export function persistConversation(id: string, turns: ChatTurn[]): void {
  if (!id) return
  writeCache(id, turns)
  enqueueSave(id, turns)
}

export async function openConversation(id: string, force = false): Promise<void> {
  if (!id) return
  if (!force && loadedConversationId.value === id && conversationCache.has(id)) return

  const token = ++conversationLoadToken
  conversationError.value = ''
  conversationRecovered.value = ''
  conversationSaveError.value = ''
  activeTurnId.value = ''
  const cached = conversationCache.get(id)
  if (cached) {
    loadedConversationId.value = id
    messages.value = cached
    activeTurnId.value = activeTurnsByConversation.get(id) || ''
    conversationLoading.value = false
    // 正在运行的对话以内存实时流为准，不从磁盘回读覆盖。
    if (!force || isConversationRunning(id)) {
      void hydrateConversationFiles(id)
      return
    }
    // 强制重读期间先摘掉 loaded id，防止用户此刻发送的正文被盘上的旧版本覆盖。
    loadedConversationId.value = ''
  } else {
    // 不能继续显示上一段对话；否则用户会在旧正文上输入，加载完成后被整段替换。
    loadedConversationId.value = ''
    messages.value = []
    conversationLoading.value = true
  }

  try {
    // 同一对话可能还有排队中的保存任务；先让它落完，再读盘，避免读到旧内容。
    await flushSave(id)
    if (token !== conversationLoadToken || aiActiveConversationId.value !== id) return
    const data = await window.mdpad.agent.readConversation(id)
    if (token !== conversationLoadToken || aiActiveConversationId.value !== id) return
    const diskTurns = validTurns(Array.isArray(data.turns) ? data.turns : [])
    const recovered = recoverTurns(id, diskTurns)
    conversationCache.set(id, recovered.turns)
    loadedConversationId.value = id
    messages.value = recovered.turns
    activeTurnId.value = ''
    if (recovered.recovered > 0) {
      conversationRecovered.value = `已从本地缓存补回 ${recovered.recovered} 条未落盘记录`
      // 立刻把补回的内容写回磁盘，避免下一次启动又只剩旧文件。
      persistConversation(id, recovered.turns)
    }
    void hydrateConversationFiles(id)
  } catch (error) {
    if (token === conversationLoadToken && aiActiveConversationId.value === id) {
      loadedConversationId.value = ''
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

/**
 * 把回答里提到的真实工作区文件收成文件卡。
 * 只认工作区清单里存在的文件，避免把 URL 或幻觉路径渲染成可点击入口。
 */
type WorkspaceFile = AgentWorkspaceFile

async function loadWorkspaceFiles(conversationId: string): Promise<WorkspaceFile[]> {
  const projectId = aiConversations.value.find((item) => item.id === conversationId)?.projectId || null
  return window.mdpad.agent.listWorkspaceFiles(projectId, conversationId)
}

async function hydrateGeneratedFiles(
  turn: ChatTurn | null,
  conversationId: string,
  force = false,
  workspaceFiles?: WorkspaceFile[]
): Promise<boolean> {
  if (!turn || turn.role !== 'assistant') return false
  if (!force && turn.files?.length) return false
  const text = turn.text.trim()
  if (!text) return false
  try {
    const files = workspaceFiles ?? (await loadWorkspaceFiles(conversationId))
    if (!files.length) return false
    const written = new Set<string>()
    for (const item of turn.activity) {
      if (item.kind !== 'tool' || !['fs_write', 'fs_edit', 'fs_move', 'doc_create', 'xlsx_create', 'pptx_create'].includes(item.toolName || '')) continue
      const args = item.args || ''
      for (const file of files) {
        if (args.includes(file.name)) written.add(file.path)
      }
    }
    const picked = new Map<string, AgentAttachment>()
    const add = (file: WorkspaceFile): void => {
      if (picked.size >= 6 || picked.has(file.path)) return
      picked.set(file.path, { path: file.path, name: file.name, kind: file.kind, size: file.size })
    }
    // 工具实际写入的文件优先；其次是正文明确提到的文件。
    for (const file of files) if (written.has(file.path)) add(file)
    for (const file of files) if (text.includes(file.name)) add(file)
    if (!picked.size) return false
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
    case 'doc_create':
      return target ? `生成 Word ${target}` : '生成 Word 文档'
    case 'xlsx_create':
      return target ? `生成 Excel ${target}` : '生成 Excel 工作簿'
    case 'pptx_create':
      return target ? `生成 PPT ${target}` : '生成 PowerPoint'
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
  if (cached) persistConversation(convId, cached)
}

function toolName(call: unknown): string {
  const record = asRecord(call)
  const fn = asRecord(record.function)
  return textOf(record.name) || textOf(fn.name) || '工具'
}

/** 工具调用前的模型文本是“中间思考/说明”，移到思考卡，不混进最终答案。 */
function captureReasoning(turn: ChatTurn): void {
  const text = turn.text.trim()
  if (!text) return
  turn.activity.push({ kind: 'reasoning', text })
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

export function handleEvent(event: AgentEvent): void {
  const name = event.event
  const convId = textOf(event.conversationId) || loadedConversationId.value || aiActiveConversationId.value || 'default'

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
        last.text += delta
      } else {
        turn.activity.push({ kind: 'reasoning', text: delta, status: 'running' })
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
      const turn = activeTurn(convId)
      if (turn) {
        const last = turn.activity[turn.activity.length - 1]
        if (last && last.kind === 'reasoning' && last.status === 'running') last.status = 'ok'
        turn.text += textOf(event.text)
      }
      break
    }
    case 'tool_call': {
      const turn = activeTurn(convId)
      if (!turn) break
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
      } else if (turn) {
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
        entry.detail = '更早的回合已替换为结构化摘要，原文仍保存在会话文件中，可回放与分支。'
      }
      break
    }
    case 'run_cancelled': {
      const turn = activeTurn(convId)
      if (turn && turn.status === 'running') {
        turn.status = 'stopped'
        turn.meta = `已停止 · ${textOf(event.reason) || '手动取消'}`
        closeRunningTools(turn, 'stopped')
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
      setConversationRunning(convId, false)
      void hydrateGeneratedFiles(turn, convId).then((changed) => {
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
        }
        const duration = Number(event.duration_s)
        if (Number.isFinite(duration) && duration > 0) turn.durationS = duration
        const steps = Number(event.steps) || 0
        if (steps) turn.steps = steps
        void hydrateGeneratedFiles(turn, convId).then((changed) => {
          if (changed) persistForConversation(convId)
        })
      }
      // 只要内核报告本轮结束，就先解锁输入；进程退出事件可能晚到或丢失。
      setConversationRunning(convId, false)
      break
    }
    default:
      break
  }
  persistForConversation(convId)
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
  const convId = payload.conversationId || loadedConversationId.value || aiActiveConversationId.value || 'default'
  setConversationRunning(convId, false)
  approvalsByConversation.value = { ...approvalsByConversation.value, [convId]: null }
  const turn = activeTurn(convId)
  if (!turn || turn.status !== 'running') {
    persistForConversation(convId)
    return
  }
  if (payload.reason === 'spawn_failed') {
    turn.status = 'error'
    turn.text = payload.message ?? '进程启动失败'
    closeRunningTools(turn, 'error')
  } else if (payload.code === 0) {
    turn.status = 'done'
    if (!turn.text.trim()) turn.text = '运行结束。'
    closeRunningTools(turn, 'error')
  } else if (payload.code === 130) {
    turn.status = 'stopped'
    closeRunningTools(turn, 'stopped')
  } else {
    turn.status = 'error'
    if (!turn.text.trim()) turn.text = `内核退出（code ${payload.code ?? 'null'}）`
    closeRunningTools(turn, 'error')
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
  window.addEventListener('beforeunload', () => persistNow())
}

if (typeof window !== 'undefined') bindAgentSession()

/* 只注册一次导航监听：组件被销毁时也不会丢正文 */
watch(aiActiveConversationId, (id, oldId) => {
  // 只有旧对话确实已经加载完成时才保存它；加载中的半成品不能覆盖磁盘。
  if (oldId && oldId !== id && loadedConversationId.value === oldId) {
    persistConversation(oldId, messages.value)
  }
  loadedConversationId.value = ''
  activeTurnId.value = ''
  conversationError.value = ''
  conversationRecovered.value = ''
  conversationSaveError.value = ''
  if (!id) {
    messages.value = [introTurn()]
    conversationLoading.value = false
    return
  }
  void openConversation(id)
})

watch(aiConversationRevision, () => {
  const id = aiActiveConversationId.value
  if (!id) return
  void openConversation(id, true)
})

watch(
  messages,
  () => {
    if (!loadedConversationId.value) return
    persistLater()
  },
  { deep: true }
)

export function setSkills(next: AgentSkill[]): void {
  skills.value = next
}
