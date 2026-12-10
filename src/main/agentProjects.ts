import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import AdmZip from 'adm-zip'
import { getAgentConfig } from './agentBridge'
import type {
  AgentConversation,
  AgentConversationMeta,
  AgentDenialRecord,
  AgentProject,
  AgentProjectDeleteOptions,
  AgentProjectDeleteResult,
  AgentRunScope
} from '../shared/types'

/**
 * 项目与对话的落盘层。
 *
 * 全部数据放在应用数据目录（安装后由主进程注入），不跟着内核 dataDir 走：
 * 换内核、改数据目录都不该让用户的对话历史失踪。没有项目的对话也要有一个
 * 真实存在的工作目录，否则内核连启动都过不了 workspace 校验。
 */

let storeRoot = ''

export function initAgentStore(root: string): void {
  storeRoot = root
  fs.mkdirSync(path.join(root, 'conversations'), { recursive: true })
  fs.mkdirSync(defaultWorkspace(), { recursive: true })
}

function requireRoot(): string {
  if (!storeRoot) throw new Error('智能体数据目录尚未初始化')
  return storeRoot
}

function projectsFile(): string {
  return path.join(requireRoot(), 'projects.json')
}

function conversationsDir(): string {
  return path.join(requireRoot(), 'conversations')
}

function conversationFile(id: string): string {
  return path.join(conversationsDir(), `${id}.json`)
}

/** 没有项目的对话固定落在这里，AI 读写都限制在它内部 */
export function defaultWorkspace(): string {
  const dir = path.join(requireRoot(), 'workspace')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  fs.renameSync(temp, file)
}

/** 会话正文是机器数据，不需要缩进；紧凑写入能少 30% IO，减少流式落盘对主线程的占用。 */
function writeConversationJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value), 'utf8')
  fs.renameSync(temp, file)
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

/* ---------------- 项目 ---------------- */

function readProjects(): AgentProject[] {
  const data = readJson<{ projects?: AgentProject[] }>(projectsFile(), {})
  return Array.isArray(data.projects) ? data.projects : []
}

function writeProjects(projects: AgentProject[]): void {
  writeJson(projectsFile(), { version: 1, projects })
}

function normalizePaths(input: string[]): string[] {
  const out: string[] = []
  for (const raw of input) {
    const value = String(raw || '').trim()
    if (!value) continue
    const resolved = path.resolve(value)
    let stat: fs.Stats
    try {
      stat = fs.statSync(resolved)
    } catch {
      throw new Error(`路径不存在：${resolved}`)
    }
    if (!stat.isDirectory()) throw new Error(`不是目录：${resolved}`)
    if (!out.includes(resolved)) out.push(resolved)
  }
  return out
}

/** 分类索引是精确文件白名单；不存在的文件不进入索引，避免内核启动时被幽灵路径拖住。 */
function normalizeFileIndex(input: string[] | undefined): string[] {
  const out: string[] = []
  for (const raw of input ?? []) {
    const value = String(raw || '').trim()
    if (!value) continue
    const resolved = path.resolve(value)
    try {
      if (!fs.statSync(resolved).isFile()) continue
    } catch {
      continue
    }
    if (!out.includes(resolved)) out.push(resolved)
  }
  return out
}

export function listProjects(): AgentProject[] {
  return readProjects().sort((a, b) => b.updatedAt - a.updatedAt)
}

export function createProject(input: {
  name?: string
  paths?: string[]
  categoryId?: string | null
  fileIndex?: string[]
}): AgentProject {
  const categoryId = (input.categoryId ?? '').trim() || null
  if (categoryId) {
    const existing = readProjects().find((item) => item.categoryId === categoryId)
    if (existing) throw new Error(`该分类已经创建过项目「${existing.name}」，不能重复创建`)
  }
  const paths = normalizePaths(input.paths ?? [])
  const fileIndex = normalizeFileIndex(input.fileIndex)
  const stamp = Date.now()
  const project: AgentProject = {
    id: randomUUID(),
    // 目录不是必填：空项目仍然有名字和对话，运行时落到应用数据目录的默认工作区。
    name: (input.name || '').trim() || path.basename(paths[0] || '') || '未命名项目',
    paths,
    archivedAt: null,
    categoryId,
    fileIndex,
    createdAt: stamp,
    updatedAt: stamp
  }
  writeProjects([...readProjects(), project])
  return project
}

export function updateProject(
  id: string,
  patch: { name?: string; paths?: string[]; fileIndex?: string[] }
): AgentProject {
  const projects = readProjects()
  const project = projects.find((item) => item.id === id)
  if (!project) throw new Error('项目不存在')
  if (typeof patch.name === 'string') project.name = patch.name.trim() || project.name
  if (patch.paths) project.paths = normalizePaths(patch.paths)
  if (patch.fileIndex) project.fileIndex = normalizeFileIndex(patch.fileIndex)
  project.updatedAt = Date.now()
  writeProjects(projects)
  return project
}

export function archiveProject(id: string, archived: boolean): AgentProject {
  const projects = readProjects()
  const project = projects.find((item) => item.id === id)
  if (!project) throw new Error('项目不存在')
  project.archivedAt = archived ? Date.now() : null
  // 归档不是内容变更，不动 updatedAt；恢复后仍回到原来的位置。
  writeProjects(projects)
  return project
}

export function deleteProject(
  id: string,
  options: AgentProjectDeleteOptions = { mode: 'delete' }
): AgentProjectDeleteResult {
  const projects = readProjects()
  const project = projects.find((item) => item.id === id)
  if (!project) throw new Error('项目不存在')
  const conversations = listConversations(id)

  let targetProjectId: string | null = null
  let exportPath: string | null = null

  if (options.mode === 'move') {
    const targetId = String(options.targetProjectId || '').trim()
    if (!targetId) throw new Error('请选择要迁入的项目')
    if (targetId === id) throw new Error('不能迁回正在删除的项目')
    if (!projects.some((item) => item.id === targetId)) throw new Error('迁入的项目不存在')
    targetProjectId = targetId
    const siblings = listConversations(targetId)
    let nextOrder = Math.max(0, ...siblings.map((item) => item.order)) + 1
    for (const meta of conversations) {
      // 只改归属与顺序：仍是目标项目下的对话，不会降级成和项目并列的普通对话。
      saveConversationMeta({ ...meta, projectId: targetId, order: nextOrder++ })
    }
  } else if (options.mode === 'export') {
    const rawPath = String(options.exportPath || '').trim()
    if (!rawPath) throw new Error('未选择导出位置')
    exportPath = /\.zip$/i.test(rawPath) ? rawPath : `${rawPath}.zip`
    const zip = new AdmZip()
    const manifest = {
      version: 1,
      kind: 'mdpad-project-conversations',
      exportedAt: new Date().toISOString(),
      project: {
        id: project.id,
        name: project.name,
        categoryId: project.categoryId ?? null,
        paths: project.paths,
        fileIndex: project.fileIndex ?? []
      },
      conversations: conversations.map((item) => ({
        id: item.id,
        title: item.title,
        turns: item.turns,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt
      }))
    }
    zip.addFile('project.json', Buffer.from(`${JSON.stringify(manifest.project, null, 2)}\n`, 'utf8'))
    zip.addFile('manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'))
    for (const meta of conversations) {
      const file = conversationFile(meta.id)
      if (!fs.existsSync(file)) continue
      const raw = fs.readFileSync(file)
      zip.addFile(`conversations/${meta.id}.json`, raw)
      const conv = readJson<AgentConversation | null>(file, null)
      const lines = [`# ${conv?.title || meta.title || '对话'}`, '']
      for (const rawTurn of conv?.turns ?? []) {
        const turn = rawTurn as Record<string, unknown>
        const role = turn.role === 'user' ? '用户' : turn.role === 'assistant' ? 'AI' : String(turn.role || '')
        const time = typeof turn.time === 'string' && turn.time ? ` · ${turn.time}` : ''
        lines.push(`## ${role}${time}`, '', String(turn.text || '').trim(), '')
      }
      zip.addFile(`conversations/${meta.id}.md`, Buffer.from(`${lines.join('\n').trim()}\n`, 'utf8'))
    }
    // 先成功写出 ZIP，再删数据；导出失败时项目与对话原样保留。
    fs.mkdirSync(path.dirname(exportPath), { recursive: true })
    zip.writeZip(exportPath)
  }

  if (options.mode !== 'move') {
    for (const meta of conversations) fs.rmSync(conversationFile(meta.id), { force: true })
  }
  writeProjects(projects.filter((item) => item.id !== id))

  return {
    projectId: id,
    mode: options.mode,
    conversations: conversations.length,
    targetProjectId,
    exportPath
  }
}

/* ---------------- 对话 ---------------- */

function readConversations(): AgentConversationMeta[] {
  const dir = conversationsDir()
  if (!fs.existsSync(dir)) return []
  const out: AgentConversationMeta[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const file = path.join(dir, entry.name)
    const data = readJson<AgentConversation | null>(file, null)
    if (!data || !data.id) continue
    out.push({
      id: data.id,
      projectId: data.projectId ?? null,
      title: data.title || '新对话',
      createdAt: data.createdAt || 0,
      updatedAt: data.updatedAt || 0,
      order: Number.isFinite(data.order) ? Number(data.order) : 0,
      turns: Array.isArray(data.turns) ? data.turns.length : 0,
      session: data.session ?? null,
      skills: Array.isArray(data.skills) ? data.skills : [],
      tools: Array.isArray(data.tools) ? data.tools : [],
      expert: data.expert ?? '',
      writeGrants: Array.isArray(data.writeGrants) ? data.writeGrants : [],
      commandGrants: Array.isArray(data.commandGrants) ? data.commandGrants : [],
      pendingDenials: Array.isArray(data.pendingDenials) ? data.pendingDenials : []
    })
  }
  return out
}

export function listConversations(projectId?: string | null): AgentConversationMeta[] {
  const all = readConversations().sort(
    (a, b) => a.order - b.order || b.createdAt - a.createdAt || a.id.localeCompare(b.id)
  )
  if (projectId === undefined) return all
  return all.filter((item) => (item.projectId ?? null) === (projectId ?? null))
}

function saveConversationMeta(meta: AgentConversationMeta): void {
  const existing = readJson<AgentConversation | null>(conversationFile(meta.id), null)
  const turns = Array.isArray(existing?.turns) ? existing!.turns : []
  // 保留 writeGrants / commandGrants / pendingDenials：搬项目不该顺手清掉授权与待处理拒绝
  writeConversationJson(conversationFile(meta.id), {
    ...(existing ?? {}),
    id: meta.id,
    projectId: meta.projectId ?? null,
    title: meta.title,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    order: meta.order,
    session: meta.session ?? null,
    skills: meta.skills ?? [],
    tools: meta.tools ?? [],
    turns
  } satisfies AgentConversation)
}

export function createConversation(input: { projectId?: string | null; title?: string }): AgentConversationMeta {
  const projectId = input.projectId ?? null
  if (projectId) {
    const project = readProjects().find((item) => item.id === projectId)
    if (!project) throw new Error('项目不存在')
  }
  const stamp = Date.now()
  const siblings = listConversations(projectId)
  const order = Math.min(0, ...siblings.map((item) => item.order)) - 1
  const meta: AgentConversationMeta = {
    id: randomUUID(),
    projectId,
    title: (input.title || '').trim() || '新对话',
    createdAt: stamp,
    updatedAt: stamp,
    order,
    turns: 0,
    session: null,
    skills: [],
    tools: []
  }
  writeConversationJson(conversationFile(meta.id), { ...meta, turns: [] } satisfies AgentConversation)
  return meta
}

export function readConversation(id: string): AgentConversation {
  const data = readJson<AgentConversation | null>(conversationFile(id), null)
  if (!data) throw new Error('对话不存在')
  return { ...data, turns: Array.isArray(data.turns) ? data.turns : [] }
}

export function saveConversation(
  id: string,
  patch: {
    title?: string
    turns?: unknown[]
    session?: string | null
    skills?: string[]
    tools?: string[]
    expert?: string
    writeGrants?: string[]
    commandGrants?: string[]
    pendingDenials?: AgentDenialRecord[]
  }
): AgentConversationMeta {
  const existing = readJson<AgentConversation | null>(conversationFile(id), null)
  if (!existing) throw new Error('对话不存在')
  const next: AgentConversation = {
    ...existing,
    title: (patch.title ?? existing.title) || '新对话',
    turns: Array.isArray(patch.turns) ? patch.turns : existing.turns ?? [],
    session: patch.session !== undefined ? patch.session : existing.session ?? null,
    skills: patch.skills !== undefined ? patch.skills : existing.skills ?? [],
    tools: patch.tools !== undefined ? patch.tools : existing.tools ?? [],
    expert: patch.expert !== undefined ? patch.expert : existing.expert ?? '',
    writeGrants: patch.writeGrants !== undefined ? patch.writeGrants : existing.writeGrants ?? [],
    commandGrants: patch.commandGrants !== undefined ? patch.commandGrants : existing.commandGrants ?? [],
    pendingDenials: patch.pendingDenials !== undefined ? patch.pendingDenials : existing.pendingDenials ?? [],
    updatedAt: Date.now()
  }
  writeConversationJson(conversationFile(id), next)
  return {
    id: next.id,
    projectId: next.projectId ?? null,
    title: next.title,
    createdAt: next.createdAt,
    updatedAt: next.updatedAt,
    order: Number.isFinite(next.order) ? Number(next.order) : 0,
    turns: next.turns.length,
    session: next.session ?? null,
    skills: next.skills ?? [],
    tools: next.tools ?? [],
    expert: next.expert ?? '',
    writeGrants: next.writeGrants ?? [],
    commandGrants: next.commandGrants ?? [],
    pendingDenials: next.pendingDenials ?? []
  }
}

/**
 * 只重排手动顺序，不动 updatedAt。
 * 目标与拖动项必须属于同一项目；跨项目拖拽在这里直接拒绝，避免 UI 漏判后写坏数据。
 */
export function reorderConversations(
  projectId: string | null,
  draggedId: string,
  targetId: string,
  position: 'before' | 'after'
): AgentConversationMeta[] {
  if (!draggedId || !targetId || draggedId === targetId) return listConversations(projectId)
  const siblings = listConversations(projectId)
  const dragged = siblings.find((item) => item.id === draggedId)
  const target = siblings.find((item) => item.id === targetId)
  if (!dragged || !target) throw new Error('对话不在同一个项目里，不能这样排序')
  const rest = siblings.filter((item) => item.id !== draggedId)
  const targetIndex = rest.findIndex((item) => item.id === targetId)
  const insertAt = position === 'after' ? targetIndex + 1 : targetIndex
  rest.splice(Math.max(0, insertAt), 0, dragged)
  rest.forEach((item, index) => {
    const data = readJson<AgentConversation | null>(conversationFile(item.id), null)
    if (!data) return
    // 手排后统一成 0..n，后续新建对话仍用负数排到最上面。
    writeConversationJson(conversationFile(item.id), { ...data, order: index } satisfies AgentConversation)
  })
  return listConversations(projectId)
}

export function deleteConversation(id: string): void {
  fs.rmSync(conversationFile(id), { force: true })
}

/* ---------------- 运行范围 ---------------- */

/**
 * 把一个对话解析成内核启动参数里的目录集合：
 * - 项目：第一个路径是主工作区，其余作为附加根，读写范围一致
 * - 项目未挂目录 / 无项目：落在应用数据目录内的 workspace，
 *   记忆与历史不跟用户目录混在一起
 */
export function resolveRunScope(projectId: string | null | undefined, conversationId?: string | null): AgentRunScope {
  const project = projectId ? readProjects().find((item) => item.id === projectId) : undefined
  if (projectId && !project) throw new Error('项目不存在')
  const paths = project ? normalizePaths(project.paths) : []
  // 普通对话跟随设置里的“默认工作区”；只有配置为空或目录失效时才回到应用数据目录。
  const configured = project ? '' : getAgentConfig().workspaceRoot.trim()
  const fallback = configured && fs.existsSync(configured) && fs.statSync(configured).isDirectory() ? configured : defaultWorkspace()
  const workspace = paths[0] || fallback
  const extras = paths.slice(1).filter((item) => !isSamePath(item, workspace))
  return {
    projectId: project?.id ?? null,
    projectName: project?.name ?? null,
    conversationId: conversationId ?? null,
    workspace,
    extraRoots: extras,
    files: normalizeFileIndex(project?.fileIndex)
  }
}

function isSamePath(a: string, b: string): boolean {
  const left = path.resolve(a)
  const right = path.resolve(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}
