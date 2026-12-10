import { computed, ref } from 'vue'
import type {
  AgentConversationMeta,
  AgentProject,
  AgentProjectDeleteOptions,
  AgentProjectDeleteResult
} from '../../shared/types'

/**
 * AI 项目 / 对话的共享导航状态。
 *
 * 这里只放“导航与元数据”：正文仍由 AiChatPane 按需读取并落盘。
 * 侧栏、AI 面板和设置页都读写同一份 active id，避免三个入口各自维护一份选择。
 */

export const aiProjects = ref<AgentProject[]>([])
export const aiConversations = ref<AgentConversationMeta[]>([])
export const aiActiveProjectId = ref<string | null>(null)
export const aiActiveConversationId = ref<string | null>(null)
/**
 * 每次“用户明确选中了某个对话”都递增。
 *
 * active id 相同也可能需要重读：读盘失败、外部改写、点击同一个对话要求刷新时，
 * 只看 id 会让 AiChatPane 误以为已经加载过而保留旧内容。
 */
export const aiConversationRevision = ref(0)
/** 正在后台运行的对话 id 集合：允许多个对话独立运行、自由切换，不再一个跑着全锁死。 */
export const aiRunningConversations = ref<Set<string>>(new Set())
export const aiRunning = computed({
  get: () => {
    const id = aiActiveConversationId.value
    return Boolean(id && aiRunningConversations.value.has(id))
  },
  set: (value: boolean) => {
    const id = aiActiveConversationId.value
    if (!id) return
    setConversationRunning(id, value)
  }
})
export const aiScopeNotice = ref('')

export function isConversationRunning(conversationId: string | null | undefined): boolean {
  return Boolean(conversationId && aiRunningConversations.value.has(conversationId))
}

export function setConversationRunning(conversationId: string | null | undefined, value: boolean): void {
  if (!conversationId) return
  const next = new Set(aiRunningConversations.value)
  if (value) next.add(conversationId)
  else next.delete(conversationId)
  aiRunningConversations.value = next
}

export const aiActiveProject = computed(
  () => aiProjects.value.find((item) => item.id === aiActiveProjectId.value) || null
)

export const aiVisibleProjects = computed(() => aiProjects.value.filter((item) => !item.archivedAt))
export const aiArchivedProjects = computed(() => aiProjects.value.filter((item) => !!item.archivedAt))

export const aiActiveConversation = computed(
  () => aiConversations.value.find((item) => item.id === aiActiveConversationId.value) || null
)

export function aiProjectById(id: string | null | undefined): AgentProject | null {
  if (!id) return null
  return aiProjects.value.find((item) => item.id === id) || null
}

export function conversationsOf(projectId: string | null): AgentConversationMeta[] {
  return aiConversations.value
    .filter((item) => item.projectId === projectId)
    .slice()
    .sort((a, b) => a.order - b.order || b.createdAt - a.createdAt || a.id.localeCompare(b.id))
}

/** 无项目对话的第一条固定为主对话，不再作为可展开的普通对话文件夹。 */
export function mainAiConversation(): AgentConversationMeta | null {
  return conversationsOf(null)[0] || null
}

const ACTIVE_PROJECT_KEY = 'mdpad.aiProject.v1'
const CONVERSATION_PREFIX = 'mdpad.aiConv.v1.'
/** 跨项目记住最后一次打开的对话；重装/清空项目选择后也能回到原对话。 */
const LAST_CONVERSATION_KEY = 'mdpad.aiConv.last.v1'

function rememberConversation(projectId: string | null, conversationId: string): void {
  try {
    localStorage.setItem(`${CONVERSATION_PREFIX}${projectId ?? 'none'}`, conversationId)
    localStorage.setItem(LAST_CONVERSATION_KEY, conversationId)
  } catch {
    /* localStorage 不可用时只影响记忆，不影响当前会话 */
  }
}

function rememberedConversation(projectId: string | null): string | null {
  try {
    return localStorage.getItem(`${CONVERSATION_PREFIX}${projectId ?? 'none'}`)
  } catch {
    return null
  }
}

function lastConversation(): string | null {
  try {
    return localStorage.getItem(LAST_CONVERSATION_KEY)
  } catch {
    return null
  }
}

function rememberProject(projectId: string | null): void {
  try {
    if (projectId) localStorage.setItem(ACTIVE_PROJECT_KEY, projectId)
    else localStorage.removeItem(ACTIVE_PROJECT_KEY)
  } catch {
    /* 同上 */
  }
}

export async function refreshAiWorkspace(): Promise<void> {
  const [projects, conversations] = await Promise.all([
    window.mdpad.agent.listProjects(),
    window.mdpad.agent.listConversations()
  ])
  aiProjects.value = projects
  aiConversations.value = conversations
}

function pickConversation(projectId: string | null): AgentConversationMeta | null {
  const list = conversationsOf(projectId)
  const remembered = rememberedConversation(projectId)
  return (
    list.find((item) => item.id === remembered) ||
    list.slice().sort((a, b) => b.updatedAt - a.updatedAt)[0] ||
    null
  )
}

export async function selectAiProject(projectId: string | null): Promise<void> {
  aiScopeNotice.value = ''
  aiActiveProjectId.value = projectId
  rememberProject(projectId)
  let target = projectId ? pickConversation(projectId) : mainAiConversation()
  if (!target) {
    target = await window.mdpad.agent.createConversation({
      projectId,
      ...(projectId ? {} : { title: '主对话' })
    })
    await refreshAiWorkspace()
    target = aiConversations.value.find((item) => item.id === target?.id) || target
  }
  aiActiveConversationId.value = target?.id ?? null
  aiConversationRevision.value += 1
  if (target) rememberConversation(projectId, target.id)
}

export async function selectAiConversation(conversationId: string): Promise<void> {
  const meta = aiConversations.value.find((item) => item.id === conversationId)
  if (!meta) return
  aiScopeNotice.value = ''
  const changed = aiActiveConversationId.value !== meta.id
  aiActiveProjectId.value = meta.projectId
  aiActiveConversationId.value = meta.id
  // 只有真的换了对话才强制重读。点当前对话不应再触发一次读盘，
  // 否则运行中的 live 回合会被磁盘旧内容覆盖，看起来就像“自动停止”。
  if (changed) aiConversationRevision.value += 1
  rememberProject(meta.projectId)
  rememberConversation(meta.projectId, meta.id)
}

export async function createAiConversation(projectId: string | null): Promise<AgentConversationMeta | null> {
  // 主对话是固定单例：再次“新建”只回到它，不产生第二层普通对话。
  if (!projectId) {
    const existing = mainAiConversation()
    if (existing) {
      await selectAiConversation(existing.id)
      return existing
    }
  }
  const created = await window.mdpad.agent.createConversation({
    projectId,
    ...(projectId ? {} : { title: '主对话' })
  })
  await refreshAiWorkspace()
  aiActiveProjectId.value = projectId
  aiActiveConversationId.value = created.id
  aiConversationRevision.value += 1
  rememberProject(projectId)
  rememberConversation(projectId, created.id)
  return created
}

export async function renameAiConversation(conversationId: string, title: string): Promise<boolean> {
  const meta = aiConversations.value.find((item) => item.id === conversationId)
  if (!meta) return false
  if (meta.id === mainAiConversation()?.id) {
    aiScopeNotice.value = '主对话名称固定，不能改名'
    return false
  }
  const next = title.trim().replace(/\s+/g, ' ')
  if (!next) return false
  await window.mdpad.agent.saveConversation(conversationId, { title: next.slice(0, 60) })
  await refreshAiWorkspace()
  return true
}

export async function deleteAiConversation(conversationId: string): Promise<boolean> {
  if (isConversationRunning(conversationId)) {
    aiScopeNotice.value = '该对话正在运行，先停止再删除'
    return false
  }
  const meta = aiConversations.value.find((item) => item.id === conversationId)
  if (meta && meta.id === mainAiConversation()?.id) {
    aiScopeNotice.value = '主对话固定保留，不能删除'
    return false
  }
  await window.mdpad.agent.deleteConversation(conversationId)
  await refreshAiWorkspace()
  if (aiActiveConversationId.value === conversationId) {
    const projectId = aiActiveProjectId.value
    let next = pickConversation(projectId)
    if (!next) {
      next = await window.mdpad.agent.createConversation({ projectId })
      await refreshAiWorkspace()
      next = aiConversations.value.find((item) => item.id === next?.id) || next
    }
    aiActiveConversationId.value = next?.id ?? null
    aiConversationRevision.value += 1
    if (next) rememberConversation(projectId, next.id)
  }
  return true
}

export async function saveAiProject(input: {
  id?: string
  name: string
  paths: string[]
  categoryId?: string | null
  fileIndex?: string[]
}): Promise<AgentProject> {
  // Vue 的 reactive 数组是 Proxy，直接传给 ipcRenderer 会触发
  // “An object could not be cloned.”；在这里统一摊平成普通对象。
  const name = String(input.name || '')
  const paths = Array.isArray(input.paths) ? input.paths.map((item) => String(item)) : []
  const fileIndex = Array.isArray(input.fileIndex) ? input.fileIndex.map((item) => String(item)) : undefined
  const project = input.id
    ? await window.mdpad.agent.updateProject(input.id, { name, paths, ...(fileIndex ? { fileIndex } : {}) })
    : await window.mdpad.agent.createProject({
        name,
        paths,
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(fileIndex ? { fileIndex } : {})
      })
  await refreshAiWorkspace()
  await selectAiProject(project.id)
  return project
}

/** 分类菜单的“从分类创建项目”：目录仍用默认工作区，额外只放行分类里的精确文件。 */
export async function createAiProjectFromCategory(input: {
  name: string
  categoryId: string
  files: string[]
}): Promise<AgentProject> {
  // 一个分类只对应一个项目；重复点击时把已有项目指给用户，不再堆同名项目。
  const existing = aiProjects.value.find((item) => item.categoryId === input.categoryId)
  if (existing) throw new Error(`该分类已经创建过项目「${existing.name}」，不能重复创建`)
  const name = input.name.trim() || '分类项目'
  const files = Array.from(new Set(input.files.map((item) => String(item)).filter(Boolean)))
  const project = await window.mdpad.agent.createProject({
    name,
    paths: [],
    categoryId: input.categoryId,
    fileIndex: files
  })
  await refreshAiWorkspace()
  await selectAiProject(project.id)
  aiScopeNotice.value = files.length
    ? `已从分类创建项目「${project.name}」 · 索引 ${files.length} 个文件`
    : `已从分类创建项目「${project.name}」 · 该分类暂无文件`
  return project
}

export async function archiveAiProject(projectId: string, archived: boolean): Promise<void> {
  await window.mdpad.agent.archiveProject(projectId, archived)
  const wasActive = aiActiveProjectId.value === projectId
  await refreshAiWorkspace()
  if (archived && wasActive) {
    aiActiveProjectId.value = null
    rememberProject(null)
    await selectAiProject(null)
  }
}

/** 只允许同项目内手动排序；主进程会再次校验，跨项目直接拒绝。 */
export async function reorderAiConversations(
  projectId: string | null,
  draggedId: string,
  targetId: string,
  position: 'before' | 'after'
): Promise<boolean> {
  if (draggedId === targetId) return false
  const dragMeta = aiConversations.value.find((item) => item.id === draggedId)
  if (!dragMeta || dragMeta.projectId !== projectId) return false
  const targetMeta = aiConversations.value.find((item) => item.id === targetId)
  if (!targetMeta || targetMeta.projectId !== projectId) return false
  try {
    aiConversations.value = await window.mdpad.agent.setConversationOrder(
      projectId,
      draggedId,
      targetId,
      position
    )
    return true
  } catch (error) {
    aiScopeNotice.value = (error as Error).message
    return false
  }
}

export async function deleteAiProject(
  projectId: string,
  options?: { mode?: AgentProjectDeleteOptions['mode']; targetProjectId?: string | null }
): Promise<AgentProjectDeleteResult | null> {
  const wasActive = aiActiveProjectId.value === projectId
  const result = await window.mdpad.agent.deleteProject(
    projectId,
    options ? { mode: options.mode ?? 'delete', targetProjectId: options.targetProjectId ?? null } : undefined
  )
  if (!result) return null
  await refreshAiWorkspace()
  if (wasActive) {
    const nextProjectId = result.mode === 'move' ? result.targetProjectId : null
    aiActiveProjectId.value = nextProjectId
    rememberProject(nextProjectId)
    await selectAiProject(nextProjectId)
  }
  return result
}

let bootstrapPromise: Promise<void> | null = null

const MERGED_MAIN_KEY = 'mdpad.aiMainMerged.v1'

function mergedMainIds(): Set<string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(MERGED_MAIN_KEY) || '[]')
    return new Set(Array.isArray(parsed) ? parsed : [])
  } catch {
    return new Set()
  }
}

function rememberMergedMainIds(ids: string[]): void {
  try {
    const merged = mergedMainIds()
    for (const id of ids) merged.add(id)
    localStorage.setItem(MERGED_MAIN_KEY, JSON.stringify([...merged]))
  } catch {
    /* 存储不可用时只影响去重标记 */
  }
}

/**
 * 1.6.10 之前可能留下多条无项目对话。主对话是固定单例，启动时把旧的无项目
 * 对话按创建时间并入主对话，再删除旧文件；读或写失败就原样保留，绝不丢历史。
 */
async function mergeLegacyMainConversations(mainId: string): Promise<boolean> {
  const merged = mergedMainIds()
  const extras = conversationsOf(null)
    .filter((item) => item.id !== mainId && !merged.has(item.id))
    .sort((a, b) => a.createdAt - b.createdAt)
  if (!extras.length) return false
  let baseTurns: unknown[] = []
  try {
    const base = await window.mdpad.agent.readConversation(mainId)
    baseTurns = Array.isArray(base.turns) ? base.turns : []
  } catch {
    return false
  }
  const blocks: Array<{ id: string; createdAt: number; turns: unknown[] }> = []
  const mainMeta = aiConversations.value.find((item) => item.id === mainId)
  blocks.push({ id: mainId, createdAt: mainMeta?.createdAt ?? 0, turns: baseTurns })
  for (const extra of extras) {
    try {
      const data = await window.mdpad.agent.readConversation(extra.id)
      blocks.push({
        id: extra.id,
        createdAt: extra.createdAt,
        turns: Array.isArray(data.turns) ? data.turns : []
      })
    } catch {
      /* 单条读失败时保留它，下次启动再试 */
    }
  }
  if (blocks.length < 2) return false
  blocks.sort((a, b) => a.createdAt - b.createdAt)
  const seen = new Set<string>()
  const turns = blocks.flatMap((block) => block.turns).filter((turn) => {
    if (!turn || typeof turn !== 'object') return true
    const id = (turn as { id?: unknown }).id
    if (typeof id !== 'string' || !id) return true
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
  await window.mdpad.agent.saveConversation(mainId, { turns })
  rememberMergedMainIds(blocks.filter((block) => block.id !== mainId).map((block) => block.id))
  for (const block of blocks) {
    if (block.id === mainId) continue
    try {
      await window.mdpad.agent.deleteConversation(block.id)
    } catch {
      /* 已写入主对话并记过标记，删除失败也不会在下次重复合并 */
    }
  }
  return true
}

export function bootstrapAiScope(): Promise<void> {
  if (bootstrapPromise) return bootstrapPromise
  bootstrapPromise = (async () => {
    await refreshAiWorkspace()
    // 老版本把无项目对话存成“默认对话”；升到固定主对话后先归一标题，
    // 再把遗留的多条无项目对话并进主对话，侧栏只保留一条固定入口。
    const main = mainAiConversation()
    if (main) {
      if (main.title !== '主对话') {
        await window.mdpad.agent.saveConversation(main.id, { title: '主对话' })
        await refreshAiWorkspace()
      }
      if (await mergeLegacyMainConversations(main.id)) await refreshAiWorkspace()
    }
    let projectId: string | null = null
    // 先恢复最后一次打开的对话，而不是只恢复项目后回退到该项目第一条。
    // 重装会清 localStorage 的项目记忆，但 LAST_CONVERSATION_KEY 仍能指回原对话；
    // 即使项目记忆丢失，也不会把用户丢进一个没有 usage 的空对话。
    let restored = false
    try {
      const last = lastConversation()
      const meta = last ? aiConversations.value.find((item) => item.id === last) || null : null
      const archived = meta?.projectId
        ? aiProjects.value.some((item) => item.id === meta.projectId && !!item.archivedAt)
        : false
      if (meta && !archived) {
        await selectAiConversation(meta.id)
        restored = true
      }
    } catch {
      /* 记忆损坏时继续按项目选择 */
    }
    if (restored) return
    try {
      const stored = localStorage.getItem(ACTIVE_PROJECT_KEY)
      if (stored && aiProjects.value.some((item) => item.id === stored && !item.archivedAt)) projectId = stored
    } catch {
      /* 存储不可用时从主对话开始 */
    }
    await selectAiProject(projectId)
  })().catch((error) => {
    bootstrapPromise = null
    throw error
  })
  return bootstrapPromise
}
