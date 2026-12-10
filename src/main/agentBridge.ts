import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { readJsonFile, writeJsonFile } from './jsonStore'
import { supportsImageInput } from '../shared/modelCapability'
import { diffWorkspace, snapshotWorkspace } from './diff'
import { discoverEcosystemSources } from './ecosystemImport'
import { collectPiSkillPaths, startPiRun, writeWorkspaceMcpConfig } from './piRuntime'
import { startPiHostBridge, type PiHostBridge } from './piHostBridge'
import {
  buildCliInvocation,
  buildCliMainPrompt,
  cliMainEligibilityError,
  isPiCommand,
  killCliProcess,
  resolveCliCommand,
  startCliMainRun,
  type CliInvocation
} from './cliMain'
import { requestMemoryBatch, runMemoryBatch } from './memoryDistill'
import {
  AGENT_TASK_MAX_CHARS,
  DEFAULT_AGENT_CONFIG,
  buildKernelArgs,
  compactInlineImages,
  detectAllowOverwrite,
  detectTaskMode,
  extractInlineImages,
  normalizeAgentConfig,
  parseEventLine
} from './agentProtocol'
import type {
  AgentAttachment,
  AgentConfig,
  AgentExit,
  AgentModelProfile,
  AgentProbeResult,
  AgentRunScope,
  AgentRuntimeUpdate,
  AgentSkill,
  AgentTeamMember,
  AgentWorkspaceFile
} from '../shared/types'

/**
 * agent-kernel 子进程宿主。
 *
 * 取舍：进程边界上只放两条协议——stdout 的 NDJSON 事件流、stdin 的一行 cancel 命令。
 * 不做 WebSocket / JSON-RPC / 长连接；内核是单任务、非交互的，宿主只需要
 * “看进度、能停止、拿结果”。
 *
 * 这里刻意不 import electron：配置路径由 init 注入（和 settingsStore 同一套模式），
 * 这样模块可以在纯 Node 下被单测与 E2E 脚本直接使用。
 */

type Emit = (channel: 'agent:event' | 'agent:log' | 'agent:exit', payload: unknown) => void

interface ActiveRun {
  conversationId: string
  /** kernel = agent-kernel；pi = Pi CLI 专家主代理；cli = 其他外部 CLI 主代理 */
  engine?: 'kernel' | 'pi' | 'cli'
  bridge?: PiHostBridge
  child: ChildProcessWithoutNullStreams
  emit: Emit
  startedAt: number
  cancelRequested: boolean
  finished: boolean
  token: number
  snapshot: Map<string, string>
  workspace: string
  watchedFiles: string[]
  fileReviewMode: boolean
  memoryAutoDistill: boolean
  memoryAutoDistillInterval: number
  demo: boolean
  projectId: string | null
  dataDir: string
}

let userDataDir = ''
let config: AgentConfig = DEFAULT_AGENT_CONFIG
const activeRuns = new Map<string, ActiveRun>()
const piApprovals = new Map<string, { conversationId: string; resolve: (allow: boolean) => void }>()
const piUiActions = new Map<string, { conversationId: string; resolve: (result: { ok: boolean; content?: string; error?: string }) => void }>()
/** CLI/Pi 主代理的轮内询问：由 MCP 桥发起，用户回答后 resolve 同一个 Promise。 */
const hostQuestions = new Map<
  string,
  {
    conversationId: string
    resolve: (result: { answer: string; selected: string[]; cancelled: boolean; timed_out: boolean }) => void
    timer: NodeJS.Timeout
  }
>()
/** CLI/Pi 主代理最近的清单快照；仅用于同一轮结束后排查与状态清理。 */
const hostChecklists = new Map<string, Record<string, unknown>>()
let runToken = 0

function runKey(conversationId?: string | null): string {
  return (conversationId || '').trim() || 'default'
}

export function isAgentConversationRunning(conversationId?: string | null): boolean {
  if (conversationId) return activeRuns.has(runKey(conversationId))
  return activeRuns.size > 0
}

export function resolvedMemoryDir(projectId?: string | null, dataDir = resolvedAgentDataDir()): string {
  const cleanProject = (projectId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_')
  if (cleanProject) return path.join(dataDir, 'memory', 'projects', cleanProject)
  return path.join(dataDir, 'memory', 'global')
}

/** 顶层 baseUrl/model/apiKey 是内核实际吃的字段；每次读写都从 active profile 同步，避免两套配置分叉。 */
function withActiveProfile(base: AgentConfig): AgentConfig {
  const active = base.profiles.find((item) => item.id === base.activeProfileId)
  if (!active) return base
  return { ...base, baseUrl: active.baseUrl, model: active.model, apiKey: active.apiKey }
}

/** 读取 agent.json；坏文件按默认配置处理（jsonStore 已经负责容错） */
export function initAgentBridge(dir: string): void {
  userDataDir = dir
  const raw = readJsonFile<Partial<AgentConfig>>(path.join(dir, 'agent.json'), {})
  const normalized = normalizeAgentConfig(raw)
  // 1.6.14 及以前把所有 DeepSeek 都当成纯文本；老配置没有模型能力列表，
  // 用模型的 visionModels + 兼容别名纠正一次；之后手动关闭仍会保留。
  if (Number((raw as Partial<AgentConfig>)?.visionSchema) !== 2) {
    normalized.profiles = normalized.profiles.map((profile) =>
      supportsImageInput(profile.vendor, profile.model, profile.visionModels ?? []) ? { ...profile, vision: true } : profile
    )
    normalized.visionSchema = 2
  }
  // 旧版默认只给 8 步，整理一个中等文件就会用完；迁移一次，之后用户手动改回多少都保留。
  if (Number((raw as Partial<AgentConfig>)?.limitSchema) !== 1) {
    if (normalized.maxSteps <= 8) normalized.maxSteps = 20
    normalized.limitSchema = 1
  }
  // 32k 对现代模型太小：一次大文件读取就能触发压缩，反而重复读、重复试。
  if (Number((raw as Partial<AgentConfig>)?.contextSchema) !== 1) {
    if ((normalized.maxContextTokens ?? 0) <= 32_000) normalized.maxContextTokens = 64_000
    normalized.contextSchema = 1
  }
  const patch = raw && typeof raw === 'object' ? raw : {}
  // 1.4 以前只有顶层 baseUrl/model/apiKey；第一次升级到 profile 结构时把这组值搬进去，
  // 不要用默认 DeepSeek 把老用户的模型名和 Key 静默冲掉。
  if (!Array.isArray(patch.profiles) || patch.profiles.length === 0) {
    const active = normalized.profiles.find((item) => item.id === normalized.activeProfileId) || normalized.profiles[0]
    if (active && (typeof patch.baseUrl === 'string' || typeof patch.model === 'string' || typeof patch.apiKey === 'string')) {
      const migrated = {
        ...active,
        baseUrl: typeof patch.baseUrl === 'string' && patch.baseUrl.trim() ? patch.baseUrl.trim() : active.baseUrl,
        model: typeof patch.model === 'string' && patch.model.trim() ? patch.model.trim() : active.model,
        apiKey: typeof patch.apiKey === 'string' ? patch.apiKey : active.apiKey
      }
      normalized.profiles = [migrated]
      normalized.activeProfileId = migrated.id
    }
  }
  config = withActiveProfile(normalized)
}

export function getAgentConfig(): AgentConfig {
  const current = withActiveProfile(config)
  return {
    ...current,
    profiles: current.profiles.map((item) => ({ ...item })),
    mcpServers: current.mcpServers.map((item) => ({ ...item }))
  }
}

export function resolvedAgentDataDir(): string {
  return config.dataDir.trim() || path.join(userDataDir, 'agent-kernel')
}

/**
 * 内核根目录的解析顺序：显式配置 > 安装包内置 > 开发态同级工程。
 * 用户没填过内核路径时不该直接报错：发行版已经把 agent_kernel 放进 resources。
 */
export function effectiveKernelRoot(): string {
  const configured = config.kernelRoot.trim()
  if (configured) return configured
  const resources = process.resourcesPath || ''
  const candidates = [
    process.env.MDPAD_KERNEL_ROOT || '',
    resources ? path.join(resources, 'agent-kernel') : '',
    path.join(process.cwd(), '..', 'agent-kernel'),
    path.join(process.cwd(), 'agent-kernel'),
    path.join(userDataDir, 'agent-kernel')
  ].filter(Boolean)
  return candidates.find((dir) => isKernelRoot(dir)) || ''
}

export function isKernelRoot(dir: string): boolean {
  return fs.existsSync(path.join(dir, 'agent_kernel', '__init__.py'))
}

/**
 * Python 解释器：显式配置 > 安装包内置 embeddable Python > PATH 上的 python。
 * 内置运行时让没装 Python 的机器也能直接跑内核，避免“内核路径对了但 spawn python 失败”。
 */
export function effectivePython(): string {
  const configured = config.pythonPath.trim()
  if (configured) return configured
  const bundled = process.resourcesPath ? path.join(process.resourcesPath, 'python', 'python.exe') : ''
  if (bundled && fs.existsSync(bundled)) return bundled
  return 'python'
}

/**
 * 用 `python -c` 把内核目录塞进 sys.path 再调 CLI。
 * embeddable Python 带 `python311._pth` 时会忽略 PYTHONPATH，不能依赖 `-m agent_kernel`。
 */
export function kernelRunner(kernelRoot: string, args: string[]): string[] {
  const bootstrap =
    `import sys; sys.path.insert(0, ${JSON.stringify(kernelRoot)}); ` +
    'from agent_kernel.cli import main; raise SystemExit(main())'
  return ['-c', bootstrap, ...args]
}

/**
 * 技能来源识别：本机生态目录里存在同名技能，就标记为从该工具导入。
 * 只读目录名匹配，不读取外部技能正文。
 */
function ecosystemSkillOrigins(): Map<string, { origin: string; label: string }> {
  const map = new Map<string, { origin: string; label: string }>()
  try {
    for (const source of discoverEcosystemSources()) {
      if (source.kind !== 'skills') continue
      let entries: fs.Dirent[] = []
      try {
        entries = fs.readdirSync(source.path, { withFileTypes: true })
      } catch {
        continue
      }
      for (const item of entries) {
        if (item.name.startsWith('.')) continue
        const key = item.isDirectory() ? item.name : item.name.replace(/\.md$/i, '')
        if (!map.has(key)) map.set(key, { origin: source.ecosystem, label: `${source.label.replace(/\s*技能.*$/, '')}` })
      }
    }
  } catch {
    /* 生态探测失败不影响技能列表 */
  }
  return map
}

/** 本地中文对照表：<dataDir>/skills/.mdpad-skill-zh.json */
function readSkillZhMap(dataRoot: string): Record<string, { title?: string; summary?: string }> {
  try {
    const file = path.join(dataRoot, 'skills', '.mdpad-skill-zh.json')
    if (!fs.existsSync(file)) return {}
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { title?: string; summary?: string }>
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

/**
 * 扫描技能包：<workspace>/skills 与 <userData>/skills 下的 *.md / <name>/SKILL.md。
 * 只读头部元数据，正文由内核在需要时读取，宿主不再搬运全文。
 */
export function listAgentSkills(
  workspaceRoot = config.workspaceRoot.trim(),
  dataDir = resolvedAgentDataDir()
): AgentSkill[] {
  // 与内核 load_skills 的目录完全一致：导入到数据目录的技能必须立刻可见。
  const dataRoot = dataDir.trim() || resolvedAgentDataDir()
  const workspace = workspaceRoot.trim()
  const roots = [path.join(dataRoot, 'skills')]
  if (workspace) roots.unshift(path.join(workspace, 'skills'))
  const found: AgentSkill[] = []
  const seen = new Set<string>()
  const origins = ecosystemSkillOrigins()
  const zhMap = readSkillZhMap(dataRoot)

  const detectScripts = (file: string): { kind: 'prompt' | 'package'; scripts: string[] } => {
    if (path.basename(file).toLowerCase() !== 'skill.md') return { kind: 'prompt', scripts: [] }
    const dir = path.dirname(file)
    const scripts: string[] = []
    const scanDir = (sub: string, prefix: string): void => {
      try {
        for (const item of fs.readdirSync(sub, { withFileTypes: true })) {
          if (item.isFile() && /\.(py|js|mjs|cjs|ts|ps1|sh|bat)$/i.test(item.name)) {
            scripts.push(prefix ? `${prefix}/${item.name}` : item.name)
          }
        }
      } catch {
        /* 忽略不可读子目录 */
      }
    }
    scanDir(path.join(dir, 'scripts'), 'scripts')
    scanDir(dir, '')
    return { kind: scripts.length > 0 ? 'package' : 'prompt', scripts: scripts.slice(0, 20) }
  }

  const add = (file: string, name: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    try {
      const stat = fs.statSync(file)
      if (!stat.isFile() || stat.size > 512_000) return
      const head = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim().slice(0, 1500)
      const pkg = detectScripts(file)
      const meta = parseSkillMeta(head)
      const eco = origins.get(name)
      const zh = zhMap[name]
      found.push({
        name,
        path: file,
        bytes: stat.size,
        title: meta.title || name,
        description: meta.description,
        enabled: config.enabledSkills.length === 0 || config.enabledSkills.includes(name),
        kind: pkg.kind,
        scripts: pkg.scripts,
        origin: eco ? eco.origin : 'local',
        originLabel: eco ? `${eco.label} 导入` : '本地创建',
        zhTitle: typeof zh?.title === 'string' ? zh.title : '',
        zhSummary: typeof zh?.summary === 'string' ? zh.summary : ''
      })
    } catch {
      /* 单个技能读取失败不影响其它技能 */
    }
  }

  for (const root of roots) {
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = path.join(root, entry.name)
      if (entry.isFile() && /\.md$/i.test(entry.name)) add(full, entry.name.replace(/\.md$/i, ''))
      if (entry.isDirectory()) {
        const skillFile = path.join(full, 'SKILL.md')
        if (fs.existsSync(skillFile)) add(skillFile, entry.name)
      }
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

/**
 * 本轮已启用技能的 SKILL.md 路径。
 * 目录型技能由 enabledSkillReadRoots 整目录只读放行，扁平 .md 技能只放行文件本身。
 */
export function enabledSkillFiles(workspaceRoot: string, dataDir: string, only?: string[]): string[] {
  const enabled = new Set(only && only.length ? only : config.enabledSkills)
  return listAgentSkills(workspaceRoot, dataDir)
    .filter((skill) => enabled.size === 0 || enabled.has(skill.name))
    .map((skill) => skill.path)
}

/** 目录型技能的只读放行根：允许列目录、读 SKILL.md 与同目录脚本。 */
export function enabledSkillReadRoots(workspaceRoot: string, dataDir: string, only?: string[]): string[] {
  return [
    ...new Set(
      enabledSkillFiles(workspaceRoot, dataDir, only)
        .filter((file) => path.basename(file).toLowerCase() === 'skill.md')
        .map((file) => path.dirname(file))
    )
  ]
}

/** 扁平 .md 技能没有独立目录，只能精确放行文件本身。 */
export function enabledSkillFlatFiles(workspaceRoot: string, dataDir: string, only?: string[]): string[] {
  return enabledSkillFiles(workspaceRoot, dataDir, only).filter(
    (file) => path.basename(file).toLowerCase() !== 'skill.md'
  )
}

/**
 * 技能包目录：工作区外唯一额外可写的根。
 * 只覆盖 `<dataDir>/skills`，用于对话里直接改或新建 SKILL.md；
 * 是否真的能写仍由工作模式（--allow-write）决定。
 */
export function skillWriteRoots(dataDir: string): string[] {
  const root = path.join(dataDir.trim() || resolvedAgentDataDir(), 'skills')
  try {
    if (fs.statSync(root).isDirectory()) return [root]
  } catch {
    /* 目录还没建立时不授权 */
  }
  return []
}

/** 解析 SKILL.md 头部：frontmatter 取 description，正文一级标题取可读标题。 */
export function parseSkillMeta(head: string): { title: string; description: string } {
  let body = head
  let fm = ''
  const trimmed = head.trimStart()
  if (trimmed.startsWith('---')) {
    const lines = trimmed.split('\n')
    let end = -1
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') { end = i; break }
    }
    if (end >= 0) {
      fm = lines.slice(1, end).join('\n')
      body = lines.slice(end + 1).join('\n')
    } else {
      // 头部被截断、闭合线缺失：到第一个标题行之前都按 frontmatter 处理
      let firstTitle = lines.length
      for (let i = 1; i < lines.length; i++) {
        if (/^#{1,6}\s+/.test(lines[i].trim())) { firstTitle = i; break }
      }
      fm = lines.slice(1, firstTitle).join('\n')
      body = lines.slice(firstTitle).join('\n')
    }
  }

  let description = ''
  let title = ''

  const blockScalar = /^[|>][+-]?$/
  const fmLines = fm.split('\n')
  for (let i = 0; i < fmLines.length; i++) {
    const m = /^description\s*:\s*(.*)$/i.exec(fmLines[i].trim())
    if (m) {
      let val = m[1].trim()
      if (blockScalar.test(val)) {
        const cont: string[] = []
        let j = i + 1
        while (j < fmLines.length && /^\s+\S/.test(fmLines[j])) {
          cont.push(fmLines[j].trim())
          j++
        }
        val = cont.join(' ').trim()
      }
      description = stripSkillText(val).slice(0, 200)
      break
    }
  }

  let fallbackDesc = ''
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (!line || line === '---') continue
    const heading = /^#{1,6}\s+(.+)$/.exec(line)
    if (heading && !title) { title = stripSkillText(heading[1]).slice(0, 120); continue }
    if (!fallbackDesc && !heading && !line.startsWith('-') && !line.startsWith('```')) {
      const descMatch = /^description\s*:\s*(.+)$/i.exec(line)
      fallbackDesc = stripSkillText(descMatch ? descMatch[1] : line).slice(0, 200)
    }
  }
  if (!description) description = fallbackDesc
  return { title, description }
}

function stripSkillText(text: string): string {
  return text
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/`/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[|>][+-]?$/, '')
    .trim()
}

/** 只写回 AgentConfig 已定义字段；返回值是归一后的完整配置 */
export function setAgentConfig(patch: Partial<AgentConfig>): AgentConfig {
  let next = normalizeAgentConfig(patch, config)
  // 兼容旧入口：只给顶层 model/baseUrl/apiKey 时，写进当前 profile，
  // 否则 withActiveProfile 会把刚写的值又盖回 profile 里的旧值。
  const topLevelModel = ['baseUrl', 'model', 'apiKey'].some((key) => typeof patch[key as keyof AgentConfig] === 'string')
  if (topLevelModel && !Array.isArray(patch.profiles)) {
    const index = next.profiles.findIndex((item) => item.id === next.activeProfileId)
    if (index >= 0) {
      next = {
        ...next,
        profiles: next.profiles.map((item, i) =>
          i === index ? { ...item, baseUrl: next.baseUrl, model: next.model, apiKey: next.apiKey } : item
        )
      }
    }
  }
  config = withActiveProfile(next)
  writeJsonFile(path.join(userDataDir, 'agent.json'), config)
  const dataDir = resolvedAgentDataDir()
  fs.mkdirSync(dataDir, { recursive: true })
  const servers = config.mcpServers.map((server) => ({
    ...server,
    args: server.args.trim() ? server.args.trim().split(/\s+/) : [],
    env: parseEnvText(server.env)
  }))
  writeJsonFile(path.join(dataDir, 'mcp.json'), { servers })
  writeJsonFile(path.join(dataDir, 'team.json'), config.teamMembers ?? [])
  return getAgentConfig()
}

function parseEnvText(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf('=')
    if (at > 0) env[line.slice(0, at).trim()] = line.slice(at + 1)
  }
  return env
}

function pythonEnv(kernelRoot: string): NodeJS.ProcessEnv {
  const existing = process.env.PYTHONPATH
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // 内核是“源码工程 + PYTHONPATH”，不要求 pip install
    PYTHONPATH: existing ? `${kernelRoot}${path.delimiter}${existing}` : kernelRoot,
    // Windows 的管道默认走本地代码页，不强制 UTF-8 会让中文事件行直接写崩
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1'
  }
  // 真实模型凭据只走环境变量，不落命令行参数（否则会出现在进程列表里）
  if (config.apiKey) env.OPENAI_API_KEY = config.apiKey
  if (config.model) env.OPENAI_MODEL = config.model
  if (config.baseUrl) env.OPENAI_BASE_URL = config.baseUrl
  return env
}

function fail(message: string): never {
  throw new Error(message)
}

/**
 * 附件只做“资料”，不改变用户任务。文本文件读入上下文；图片在模型支持视觉时
 * 作为多模态输入，否则只登记路径，绝不假装模型已经看过像素。
 */
const TEXT_ATTACHMENT_EXT = new Set([
  '.md', '.markdown', '.txt', '.log', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini',
  '.csv', '.tsv', '.py', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.html',
  '.css', '.scss', '.less', '.xml', '.sql', '.sh', '.ps1', '.bat', '.java', '.c', '.h',
  '.cpp', '.hpp', '.rs', '.go', '.rb', '.php', '.tex'
])
const IMAGE_ATTACHMENT_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg'])

export function inspectAttachment(file: string): AgentAttachment {
  const clean = file.trim().replace(/^["']|["']$/g, '')
  if (!clean) throw new Error('文件路径不能为空')
  const resolved = path.resolve(clean)
  if (!fs.existsSync(resolved)) throw new Error(`文件不存在：${resolved}`)
  const stat = fs.statSync(resolved)
  if (!stat.isFile()) throw new Error(`路径不是文件：${resolved}`)
  const ext = path.extname(resolved).toLowerCase()
  return {
    path: resolved,
    name: path.basename(resolved),
    kind: TEXT_ATTACHMENT_EXT.has(ext) ? 'text' : IMAGE_ATTACHMENT_EXT.has(ext) ? 'image' : 'binary',
    size: stat.size
  }
}

/** 渲染层点附件时用：只给图片返回 data URL，避免把任意本地文件塞进页面。 */
export function attachmentPreviewData(file: string): string {
  const info = inspectAttachment(file)
  if (info.kind !== 'image') throw new Error('这个附件不是图片，直接用系统程序打开')
  if ((info.size ?? 0) > 20 * 1024 * 1024) throw new Error('图片超过 20 MB，请用系统程序打开')
  const ext = path.extname(info.path).toLowerCase()
  const mime =
    ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
      : ext === '.svg' ? 'image/svg+xml'
        : ext === '.webp' ? 'image/webp'
          : ext === '.gif' ? 'image/gif'
            : ext === '.bmp' ? 'image/bmp'
              : 'image/png'
  return `data:${mime};base64,${fs.readFileSync(info.path).toString('base64')}`
}

const VISION_CAPTION_MAX_CHARS = 6_000
const VISION_CAPTION_TIMEOUT_MS = 60_000

function profileHeaders(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && key.trim()) out[key.trim()] = value
    }
    return out
  } catch {
    return {}
  }
}

/** 当前模型不读图时，挑一个已配置视觉能力的模型代读；优先同厂商，其次第一个可用视觉配置。 */
function pickVisionProfile(active: AgentModelProfile | undefined): AgentModelProfile | null {
  const usable = config.profiles.filter(
    (item) => item.vision === true && Boolean(item.apiKey.trim()) && Boolean(item.baseUrl.trim()) && Boolean(item.model.trim())
  )
  if (!usable.length) return null
  if (active && active.vision !== true) {
    const sameVendor = usable.find((item) => item.vendor === active.vendor)
    if (sameVendor) return sameVendor
  }
  return usable[0]
}

function flattenContent(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part
        const record = part && typeof part === 'object' ? (part as Record<string, unknown>) : {}
        return typeof record.text === 'string' ? record.text : ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

/**
 * 用另一个视觉模型把图片读成文字，供不支持视觉的文本模型使用。
 * 只发送图片与固定转录提示，不夹带文档正文、对话历史或工具输出。
 */
export async function captionImages(
  files: string[],
  profile: AgentModelProfile
): Promise<{ text: string; images: number }> {
  const content: Array<Record<string, unknown>> = [
    {
      type: 'text',
      text: [
        '请逐字转录这些图片中所有可见文字，保留标题、段落和列表结构；',
        '再用一两句话说明画面或图表在表达什么。',
        '只写图片里确实存在的内容，看不清就写“看不清”，不要猜测、不要补全。'
      ].join('')
    }
  ]
  for (const file of files) {
    try {
      content.push({ type: 'image_url', image_url: { url: attachmentPreviewData(file) } })
    } catch {
      /* 单张坏图不影响其余图片 */
    }
  }
  if (content.length === 1) throw new Error('没有可读取的图片文件')

  const base = profile.baseUrl.trim().replace(/\/+$/, '')
  const vendor = (profile.vendor || '').toLowerCase()
  const prompt = String(content[0]?.text || '')
  const imageParts = content.slice(1).map((part) => {
    const url = String((part as { image_url?: { url?: string } }).image_url?.url || '')
    const match = /^data:([^;]+);base64,(.*)$/s.exec(url)
    return match ? { mime: match[1], data: match[2] } : null
  }).filter((item): item is { mime: string; data: string } => Boolean(item))
  if (vendor === 'anthropic' || /anthropic\.com/i.test(base)) {
    const endpoint = base.endsWith('/messages') ? base : base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        ...profileHeaders(profile.headers),
        'x-api-key': profile.apiKey.trim(),
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: profile.model.trim(),
        max_tokens: 4_000,
        temperature: 0.1,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              ...imageParts.map((image) => ({
                type: 'image',
                source: { type: 'base64', media_type: image.mime, data: image.data }
              }))
            ]
          }
        ]
      }),
      signal: AbortSignal.timeout(VISION_CAPTION_TIMEOUT_MS)
    })
    const raw = await response.text()
    if (!response.ok) throw new Error(`HTTP ${response.status} · ${raw.slice(0, 220)}`)
    const parsed = JSON.parse(raw) as { content?: Array<{ type?: string; text?: string }> }
    const text = (parsed.content || []).filter((block) => block.type === 'text').map((block) => block.text || '').join('').trim()
    if (!text) throw new Error('视觉接口没有返回文字')
    return { text: text.slice(0, VISION_CAPTION_MAX_CHARS), images: imageParts.length }
  }
  if (vendor === 'gemini' || /generativelanguage\.googleapis\.com/i.test(base)) {
    const root = base.endsWith('/v1beta') || base.endsWith('/v1') ? base : `${base}/v1beta`
    const endpoint = `${root}/models/${encodeURIComponent(profile.model.trim())}:generateContent?key=${encodeURIComponent(profile.apiKey.trim())}`
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { ...profileHeaders(profile.headers), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }, ...imageParts.map((image) => ({ inlineData: { mimeType: image.mime, data: image.data } }))]
          }
        ],
        generationConfig: { temperature: 0.1, maxOutputTokens: 4_000 }
      }),
      signal: AbortSignal.timeout(VISION_CAPTION_TIMEOUT_MS)
    })
    const raw = await response.text()
    if (!response.ok) throw new Error(`HTTP ${response.status} · ${raw.slice(0, 220)}`)
    const parsed = JSON.parse(raw) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }
    const text = (parsed.candidates?.[0]?.content?.parts || []).map((part) => part.text || '').join('').trim()
    if (!text) throw new Error('视觉接口没有返回文字')
    return { text: text.slice(0, VISION_CAPTION_MAX_CHARS), images: imageParts.length }
  }
  const requestBody: Record<string, unknown> = {
    model: profile.model.trim(),
    messages: [{ role: 'user', content }],
    temperature: 0.1,
    max_tokens: 4_000,
    stream: false
  }
  // 智谱 GLM-5.x 始终思考，1800 tokens 会被推理吃光、content 为空；
  // reasoning_effort=low 让它把预算留给最终转录（实测 3 张截图约 8s）。
  if (profile.vendor === 'zhipu' || /bigmodel\.(cn|com)/i.test(base)) {
    requestBody.reasoning_effort = 'low'
  }
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      ...profileHeaders(profile.headers),
      Authorization: `Bearer ${profile.apiKey.trim()}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(VISION_CAPTION_TIMEOUT_MS)
  })
  const raw = await response.text()
  if (!response.ok) throw new Error(`HTTP ${response.status} · ${raw.slice(0, 220)}`)
  let payload: Record<string, unknown> = {}
  try {
    payload = JSON.parse(raw) as Record<string, unknown>
  } catch {
    throw new Error('视觉接口返回的不是 JSON')
  }
  const choices = Array.isArray(payload.choices) ? payload.choices : []
  const first = choices[0] && typeof choices[0] === 'object' ? (choices[0] as Record<string, unknown>) : {}
  const message = first.message && typeof first.message === 'object' ? (first.message as Record<string, unknown>) : {}
  const text = flattenContent(message.content).trim()
  if (!text) throw new Error('视觉接口没有返回文字')
  return { text: text.slice(0, VISION_CAPTION_MAX_CHARS), images: content.length - 1 }
}

export function attachmentContext(
  attachments: AgentAttachment[],
  vision = false,
  captioned = false
): string {
  const blocks: string[] = []
  let budget = 7_200
  for (const raw of attachments.slice(0, 24)) {
    let info: AgentAttachment
    try {
      if (!raw?.path || !fs.existsSync(raw.path) || !fs.statSync(raw.path).isFile()) continue
      info = inspectAttachment(raw.path)
    } catch {
      continue
    }
    if (info.kind === 'text' && (info.size ?? 0) <= 240_000 && budget > 0) {
      let content = ''
      try {
        content = compactInlineImages(fs.readFileSync(info.path, 'utf8').replace(/^\uFEFF/, ''))
      } catch {
        content = ''
      }
      const clipped = content.slice(0, budget)
      budget -= clipped.length
      const cut = content.length > clipped.length ? '\n（正文已截断；完整文件在路径中，需要时用工具读取）' : ''
      blocks.push(`<file name="${info.name}" path="${info.path}">\n${clipped}${cut}\n</file>`)
      continue
    }
    if (info.kind === 'image') {
      const note = vision
        ? '图片已作为视觉输入随本轮消息发送；先看像素，再回答，不要只根据文件名猜测。'
        : captioned
          ? '当前模型不直接读图，但图片已由视觉模型代读；转录与画面描述见 <vision_caption>。回答图片内容时以它为准，不要声称看不到图片。'
          : '当前模型未开启图片输入，只能登记路径，不能读取像素；不要编造图片内容。'
      blocks.push(
        `<image name="${info.name}" path="${info.path}" size="${info.size ?? 0}">` + note + '</image>'
      )
      continue
    }
    blocks.push(`<file name="${info.name}" path="${info.path}" size="${info.size ?? 0}">二进制或过大的文件仅登记路径，按需用工具读取。</file>`)
  }
  return blocks.join('\n\n')
}

const IMAGE_TOTAL_LIMIT = 8
const IMAGE_FILE_MAX_BYTES = 8 * 1024 * 1024

function imageExtension(mime: string): string {
  const sub = mime.split('/')[1]?.toLowerCase() || 'png'
  if (sub === 'jpeg') return 'jpg'
  if (sub === 'svg+xml') return 'svg'
  return sub.replace(/[^a-z0-9]/g, '') || 'png'
}

/** 文档内嵌图落盘成真实文件，供内核按 --image 读取；不回传 Base64。 */
function materializeDocImages(doc: string, dataDir: string): { text: string; paths: string[] } {
  const extracted = extractInlineImages(doc)
  if (!extracted.images.length) return { text: extracted.text, paths: [] }
  const root = path.join(dataDir, 'inline-images')
  try {
    fs.mkdirSync(root, { recursive: true })
    const paths: string[] = []
    for (const image of extracted.images) {
      const digest = crypto.createHash('sha1').update(image.base64).digest('hex').slice(0, 16)
      const target = path.join(root, `${digest}.${imageExtension(image.mime)}`)
      if (!fs.existsSync(target)) fs.writeFileSync(target, Buffer.from(image.base64, 'base64'))
      paths.push(target)
    }
    return { text: extracted.text, paths }
  } catch {
    // 落盘失败就退回“只给占位”的旧路径，不能假装图片已经送到。
    return { text: compactInlineImages(doc), paths: [] }
  }
}

function attachmentImagePaths(attachments: AgentAttachment[]): string[] {
  const paths: string[] = []
  for (const raw of attachments.slice(0, 24)) {
    try {
      if (!raw?.path || !fs.existsSync(raw.path)) continue
      const info = inspectAttachment(raw.path)
      if (info.kind !== 'image' || (info.size ?? 0) > IMAGE_FILE_MAX_BYTES) continue
      paths.push(info.path)
      if (paths.length >= IMAGE_TOTAL_LIMIT) break
    } catch {
      /* 单个坏附件不影响其余图片 */
    }
  }
  return paths
}

/** 粘贴的内存图片 / 文件落盘；返回真实路径，后续和文件选择走同一条附件链路。 */
export function savePastedAttachment(name: string, dataBase64: string): AgentAttachment {
  const clean = (name || 'pasted-file').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120) || 'pasted-file'
  const root = path.join(config.dataDir.trim() || path.join(userDataDir, 'agent-kernel'), 'attachments')
  fs.mkdirSync(root, { recursive: true })
  const stamp = new Date()
  const suffix = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}-${String(stamp.getHours()).padStart(2, '0')}${String(stamp.getMinutes()).padStart(2, '0')}${String(stamp.getSeconds()).padStart(2, '0')}`
  const ext = path.extname(clean)
  const base = path.basename(clean, ext).slice(0, 60) || 'pasted-file'
  const target = path.join(root, `${base}-${suffix}${ext}`)
  fs.writeFileSync(target, Buffer.from(dataBase64, 'base64'))
  return inspectAttachment(target)
}

const WORKSPACE_SKIP = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.next', '.cache', '__pycache__', '.venv', 'venv'])

/** @ 选择器：只列当前项目可见的文本/图片文件，限制数量与深度，不把整个磁盘拖进内存。 */
export function listWorkspaceFiles(scope: AgentRunScope | null, limit = 600): AgentWorkspaceFile[] {
  const roots = [scope?.workspace, ...(scope?.extraRoots ?? [])].filter((item): item is string => Boolean(item))
  const explicit = (scope?.files ?? []).filter(Boolean)
  const found: AgentWorkspaceFile[] = []
  const seen = new Set<string>()
  const visit = (root: string, dir: string, depth: number): void => {
    if (found.length >= limit || depth > 6) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (found.length >= limit) return
      if (entry.name.startsWith('.') || WORKSPACE_SKIP.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        visit(root, full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (!TEXT_ATTACHMENT_EXT.has(ext) && !IMAGE_ATTACHMENT_EXT.has(ext)) continue
      try {
        const info = inspectAttachment(full)
        if (seen.has(info.path)) continue
        seen.add(info.path)
        found.push({ ...info, size: info.size ?? 0, relative: path.relative(root, full) || entry.name })
      } catch {
        /* 单个坏文件不打断列表 */
      }
    }
  }
  for (const root of roots) visit(root, root, 0)
  for (const file of explicit) {
    if (found.length >= limit || seen.has(path.resolve(file))) continue
    try {
      const info = inspectAttachment(file)
      seen.add(info.path)
      found.push({ ...info, size: info.size ?? 0, relative: path.basename(file) })
    } catch {
      /* 索引里的失效文件直接跳过 */
    }
  }
  return found
}

/**
 * 宿主运行时事实：模型自己看不到应用状态，余额、档位、工作区别让它猜。
 * 这段只描述宿主已知且可验证的事实；不知道的明确写“未查询”，不编造。
 */
export function hostRuntimeBlock(
  config: AgentConfig,
  workspaceRoot: string,
  runtime: {
    model?: string
    balance?: {
      ok: boolean
      vendor?: string
      total?: number
      currency?: string
      message?: string
    } | null
  } | null,
  writeGrants: string[] = []
): string {
  const level = config.accessMode === 'full'
    ? 'L6 完全访问'
    : config.accessMode === 'expert'
      ? 'L5 跨项目授权'
      : config.allowShell
        ? 'L4 项目内可写'
        : config.allowWrite
          ? config.askBeforeWrite
            ? 'L1 每次确认'
            : 'L2/L3 工作区可写'
          : 'L0 只读'
  const writable = config.accessMode === 'full'
    ? ['*（全盘；系统目录、密钥、凭据除外）']
    : config.accessMode === 'expert'
      ? [
          workspaceRoot,
          ...(config.capabilityGrants?.fsWrite ?? []),
          ...writeGrants,
          '项目外按需授权'
        ].filter(Boolean)
      : [
          ...(config.allowWrite ? [workspaceRoot] : []),
          ...(config.capabilityGrants?.fsWrite ?? []),
          ...writeGrants
        ].filter(Boolean)
  const activeProfile =
    config.profiles.find((item) => item.id === config.activeProfileId) || config.profiles[0] || null
  const model =
    (runtime?.model || '').trim() ||
    `${activeProfile?.vendor || '自定义'} / ${activeProfile?.model || config.model || '未命名模型'}`
  let balance = '本轮未查询；用户可在对话底部点「余额」刷新'
  const info = runtime?.balance
  if (info) {
    if (info.ok && typeof info.total === 'number') {
      const symbol = info.currency === 'USD' ? '$' : info.currency && info.currency !== 'CNY' ? `${info.currency} ` : '¥'
      balance = `${symbol}${info.total.toFixed(2)}（应用内实时查询）`
    } else {
      balance = `查询失败：${info.message || '提供方没有返回余额'}`
    }
  }
  return [
    '<host_runtime>',
    `- 当前模型：${model}`,
    `- 权限档位：${level}`,
    `- 工作区：${workspaceRoot}`,
    `- 可写目录：${writable.length ? writable.join('、') : '（无，写入会被拒绝并生成一次性放行提示）'}`,
    config.accessMode === 'expert'
      ? '- 越界审批：L5 下项目外读写与危险命令会先暂停，由内核专家判定；只有危险项才弹卡，不要因为默认目录不在项目内就直接放弃。'
      : config.accessMode === 'full'
        ? '- 越界审批：L6 下路径与命令全开；系统凭据、密钥、.git/.ssh 等敏感路径仍会硬拒绝。'
        : '- 越界审批：项目外操作会先请求一次性授权，拿到授权后原地重试同一个工具调用。',
    `- 账户余额：${balance}`,
    '- 文档读取：doc_read 支持 Word（.docx/.doc/.docm）、PowerPoint（.pptx/.ppt）、Excel（.xlsx/.xls）与 .rtf；内嵌图片会解到本地缓存并给出可打开路径。',
    '- 文档图片：doc_extract_images 可把真实内嵌位图复制到项目目录（默认文档同级的 media），再写 Markdown 引用；Word 形状/图表/水印没有独立图片流，不要伪造文件。',
    '- 文档生成：doc_create / xlsx_create / pptx_create 可直接生成 .docx / .xlsx / .pptx；doc_create 的 content 用 Markdown 子集，xlsx_create 传二维 rows，pptx_create 传标题与要点。新建/额外/生成一份必须使用新路径，不要覆盖已有文件；只有用户明确要求覆盖时才允许 overwrite=true。禁止用 fs_edit / fs_write 修改 Office 二进制文件。',
    '- HTML 预览：工具栏「执行脚本」开关控制是否运行页面脚本，默认开启；开启后预览在 sandbox=allow-scripts 的 iframe 中运行。页面由 JS 生成而预览空白时，先确认用户没有手动关闭「执行脚本」，再让用户点刷新；不要说“预览层不支持脚本”，也不要直接改用系统浏览器。',
    '- 边界：你只能看到工作区、附件、工具结果和上面这些宿主事实。缺数据就直说“我没查到”，不要用猜测补空。',
    '</host_runtime>'
  ].join('\n')
}


function requestPiApproval(conversationId: string, payload: Record<string, unknown>, send: Emit): Promise<boolean> {
  const id = `pi-approval-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      piApprovals.delete(id)
      resolve(false)
    }, 300_000)
    piApprovals.set(id, {
      conversationId: conversationId,
      resolve: (allow) => {
        clearTimeout(timer)
        piApprovals.delete(id)
        resolve(allow)
      }
    })
    send('agent:event', {
      event: 'approval_request',
      conversationId,
      id,
      tool: String(payload.tool || '工具'),
      permission: String(payload.permission || 'write'),
      summary: String(payload.summary || ''),
      scope: String(payload.scope || ''),
      code: String(payload.code || ''),
      path: String(payload.path || ''),
      command: String(payload.command || ''),
      grant: payload.grant && typeof payload.grant === 'object' ? payload.grant : null
    })
  })
}

function requestPiUi(conversationId: string, action: string, args: Record<string, unknown>, send: Emit): Promise<{ ok: boolean; content?: string; error?: string }> {
  const id = `pi-ui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      piUiActions.delete(id)
      resolve({ ok: false, error: '界面操作超时' })
    }, 60_000)
    piUiActions.set(id, {
      conversationId: conversationId,
      resolve: (result) => {
        clearTimeout(timer)
        piUiActions.delete(id)
        resolve(result)
      }
    })
    send('agent:event', { event: 'ui_action_request', conversationId, id, action, arguments: args })
  })
}

/** CLI/Pi 主代理的 ask_user：复用同一张询问卡，回答走 answerAgentQuestion，不另起用户消息。 */
function askHostQuestion(
  conversationId: string,
  payload: Record<string, unknown>,
  send: Emit
): Promise<{ answer: string; selected: string[]; cancelled: boolean; timed_out: boolean }> {
  const id = `host-q-${crypto.randomUUID()}`
  const question = String(payload.question || '').trim()
  if (!question) return Promise.resolve({ answer: '', selected: [], cancelled: true, timed_out: false })
  const rawOptions = Array.isArray(payload.options) ? payload.options : []
  const options = rawOptions
    .slice(0, 8)
    .map((item) => {
      if (typeof item === 'string') return { label: item.slice(0, 80), description: '' }
      const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
      return {
        label: String(record.label || '').slice(0, 80),
        description: String(record.description || '').slice(0, 240)
      }
    })
    .filter((item) => item.label)
  return new Promise((resolve) => {
    const finish = (result: { answer: string; selected: string[]; cancelled: boolean; timed_out: boolean }): void => {
      const entry = hostQuestions.get(id)
      if (!entry) return
      clearTimeout(entry.timer)
      hostQuestions.delete(id)
      resolve(result)
    }
    const timer = setTimeout(() => {
      send('agent:event', { event: 'question_timeout', conversationId, id })
      finish({ answer: '', selected: [], cancelled: true, timed_out: true })
    }, 1_800_000)
    hostQuestions.set(id, {
      conversationId,
      timer,
      resolve: (result) => {
        clearTimeout(timer)
        hostQuestions.delete(id)
        resolve(result)
      }
    })
    send('agent:event', {
      event: 'question_request',
      conversationId,
      id,
      question,
      context: String(payload.context || '').slice(0, 2000),
      options,
      allow_free_text: payload.allow_free_text !== false
    })
  })
}

/** 运行结束时回收该对话所有等待中的宿主机询问，避免 MCP fetch 一直挂着。 */
function releaseHostQuestions(conversationId: string): void {
  for (const [id, entry] of hostQuestions) {
    if (entry.conversationId !== conversationId) continue
    entry.resolve({ answer: '', selected: [], cancelled: true, timed_out: false })
    hostQuestions.delete(id)
  }
  hostChecklists.delete(conversationId)
}

/**
 * Pi 专家主代理的 RPC 启动器（engine:'pi' 已退役，Pi 只是 CLI 专家的一种）。
 * 这里负责 Pi 特有的 RPC/MCP 包装，专家身份、清单、询问都走同一套宿主事件。
 */
async function launchPiEngine(input: {
  task: string
  doc?: string
  conversationId: string
  scope: AgentRunScope | null
  workspace: string
  dataDir: string
  profile: AgentModelProfile
  expert?: AgentTeamMember
  /** 已解析的 Pi 可执行文件；支持专家配置里的绝对路径 */
  piPath?: string
  send: Emit
  onSession?: (sessionId: string) => void
  kernelRoot?: string
  globalMemoryDir: string
  projectMemoryDir: string
}): Promise<void> {
  const { conversationId, send } = input
  const bridge = await startPiHostBridge({
    conversationId,
    approval: (payload) => requestPiApproval(conversationId, payload, send),
    ui: (action, args) => requestPiUi(conversationId, action, args, send),
    checklist: (snapshot) => {
      hostChecklists.set(conversationId, snapshot)
      send('agent:event', { event: 'checklist', conversationId, checklist: snapshot })
    },
    question: (payload) => askHostQuestion(conversationId, payload, send)
  })
  const expertPrompt = input.expert
    ? [
        '<agent_identity>',
        `本轮以「${input.expert.name || input.expert.id}」专家身份执行。`,
        input.expert.role ? `职责：${input.expert.role}` : '',
        input.expert.handoff ? `交接约定：${input.expert.handoff}` : '',
        input.expert.acceptance?.length
          ? `验收标准：\n${input.expert.acceptance.map((item) => `- ${item}`).join('\n')}`
          : '',
        input.expert.knowledge?.length
          ? `优先参考：\n${input.expert.knowledge.map((item) => `- ${item}`).join('\n')}`
          : '',
        '</agent_identity>'
      ]
        .filter(Boolean)
        .join('\n')
    : ''
  let handle: ReturnType<typeof startPiRun>
  try {
    handle = startPiRun({
      task: input.task,
      doc: input.doc,
      conversationId: input.scope?.conversationId || conversationId,
      workspace: input.workspace,
      dataDir: input.dataDir,
      profile: input.profile,
      config,
      skillPaths: collectPiSkillPaths(input.workspace, input.dataDir, config.enabledSkills ?? []),
      extraSystemPrompt: expertPrompt,
      hostBridge: { url: bridge.url, token: bridge.token },
      piPath: input.piPath,
      pythonPath: effectivePython(),
      kernelRoot: input.kernelRoot,
      globalMemoryDir: input.globalMemoryDir,
      projectMemoryDir: input.projectMemoryDir,
      send,
      onSession: (sessionId) => input.onSession?.(sessionId)
    })
  } catch (error) {
    bridge.close()
    throw error
  }
  const piRun: ActiveRun = {
    conversationId,
    engine: 'pi',
    bridge,
    child: handle.child,
    emit: send,
    startedAt: Date.now(),
    cancelRequested: false,
    finished: false,
    token: ++runToken,
    snapshot: new Map(),
    workspace: input.workspace,
    watchedFiles: [],
    fileReviewMode: false,
    memoryAutoDistill: false,
    memoryAutoDistillInterval: 0,
    demo: false,
    projectId: input.scope?.projectId ?? null,
    dataDir: input.dataDir
  }
  activeRuns.set(conversationId, piRun)
  handle.child.on('close', () => {
    bridge.close()
    for (const [, entry] of piApprovals) {
      if (entry.conversationId === conversationId) entry.resolve(false)
    }
    for (const [, entry] of piUiActions) {
      if (entry.conversationId === conversationId) entry.resolve({ ok: false, error: 'Pi 已退出' })
    }
    releaseHostQuestions(conversationId)
    if (activeRuns.get(conversationId) === piRun) activeRuns.delete(conversationId)
  })
}

/**
 * 通用 CLI 主代理：一次性文本进程 + 可选 MCP。历史上下文、文档和工作区边界
 * 都写进任务书；有 MCP 时，清单/询问/读写仍回到同一套宿主事件。
 */
async function launchCliMain(input: {
  task: string
  doc?: string
  conversationContext: string
  conversationId: string
  scope: AgentRunScope | null
  workspace: string
  dataDir: string
  member: AgentTeamMember
  config: AgentConfig
  send: Emit
  onSession?: (sessionId: string) => void
  pythonPath: string
  kernelRoot?: string
  globalMemoryDir: string
  projectMemoryDir: string
}): Promise<void> {
  const { conversationId, send, member } = input
  const executable = resolveCliCommand(member.cliCommand || '', input.workspace)
  if (!executable) {
    fail(`找不到 CLI 命令「${member.cliCommand || ''}」：请填写绝对路径，或确认它在 PATH 中`)
  }
  const bridge = await startPiHostBridge({
    conversationId,
    approval: (payload) => requestPiApproval(conversationId, payload, send),
    ui: (action, args) => requestPiUi(conversationId, action, args, send),
    checklist: (snapshot) => {
      hostChecklists.set(conversationId, snapshot)
      send('agent:event', { event: 'checklist', conversationId, checklist: snapshot })
    },
    question: (payload) => askHostQuestion(conversationId, payload, send)
  })
  const safeConv = conversationId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)
  const cliDir = path.join(input.dataDir, 'cli-main', safeConv)
  try {
    fs.mkdirSync(cliDir, { recursive: true })
  } catch (error) {
    bridge.close()
    fail(`无法创建 CLI 运行目录 ${cliDir}：${(error as Error).message}`)
  }
  const prompt = buildCliMainPrompt({
    task: input.task,
    conversationContext: input.conversationContext,
    doc: input.doc,
    workspace: input.workspace,
    mcpConfigPath: path.join(cliDir, 'mcp.json'),
    allowWrite: Boolean(input.config.allowWrite),
    allowUi: input.config.allowUi !== false,
    expertName: member.name || member.id,
    role: member.role,
    handoff: member.handoff,
    acceptance: member.acceptance,
    knowledge: member.knowledge
  })
  const taskFile = path.join(cliDir, 'task.md')
  try {
    fs.writeFileSync(taskFile, prompt, 'utf8')
  } catch (error) {
    bridge.close()
    fail(`无法写入 CLI 任务书 ${taskFile}：${(error as Error).message}`)
  }
  let mcpConfigPath = ''
  try {
    mcpConfigPath = writeWorkspaceMcpConfig(
      cliDir,
      input.dataDir,
      input.workspace,
      Boolean(input.config.allowWrite),
      input.config.allowUi !== false,
      { url: bridge.url, token: bridge.token },
      input.pythonPath,
      input.kernelRoot,
      input.globalMemoryDir,
      input.projectMemoryDir
    )
  } catch (error) {
    bridge.close()
    fail(`无法写入 CLI 的 MCP 配置：${(error as Error).message}`)
  }
  const commandExt = path.extname(executable).toLowerCase()
  const taskArg =
    commandExt === '.cmd' || commandExt === '.bat'
      ? `完整任务书已写入 ${taskFile}\n请先读取这个文件，再执行任务。`
      : prompt.length > 8000
        ? `完整任务书已写入 ${taskFile}\n请先读取这个文件，再执行任务。\n\n${prompt.slice(0, 2000)}`
        : prompt
  const invocation: CliInvocation = buildCliInvocation({
    template: member.cliArgs || '',
    task: taskArg,
    workspace: input.workspace,
    sessionId: conversationId,
    mcpConfigPath,
    taskFile,
    executable
  })
  const timeoutS = Math.max(30, Math.min(3600, Number(member.cliTimeoutS) || 900))
  // CLI 主代理可能通过 MCP 写文件；和内核一样做前后快照，退出前发 diff 触发审查/文件卡。
  const beforeSnapshot = snapshotWorkspace(input.workspace)
  let child: ReturnType<typeof startCliMainRun>
  try {
    child = startCliMainRun({
      invocation,
      workspace: input.workspace,
      conversationId,
      timeoutMs: timeoutS * 1000,
      send,
      env: {
        MDPAD_MCP_CONFIG: mcpConfigPath,
        MDPAD_TASK_FILE: taskFile,
        MDPAD_BRIDGE_URL: bridge.url,
        MDPAD_BRIDGE_TOKEN: bridge.token,
        MDPAD_WORKSPACE: input.workspace,
        MDPAD_CONVERSATION_ID: conversationId
      },
      onFinalize: () => {
        const files = diffWorkspace(input.workspace, beforeSnapshot, snapshotWorkspace(input.workspace))
        if (!files.length) return
        send('agent:event', {
          event: 'diff',
          files,
          reviewEnabled: input.config.fileReviewMode !== false,
          conversationId
        })
      }
    })
  } catch (error) {
    bridge.close()
    throw error
  }
  const run: ActiveRun = {
    conversationId,
    engine: 'cli',
    bridge,
    child,
    emit: send,
    startedAt: Date.now(),
    cancelRequested: false,
    finished: false,
    token: ++runToken,
    snapshot: beforeSnapshot,
    workspace: input.workspace,
    watchedFiles: [],
    fileReviewMode: input.config.fileReviewMode !== false,
    memoryAutoDistill: false,
    memoryAutoDistillInterval: 0,
    demo: false,
    projectId: input.scope?.projectId ?? null,
    dataDir: input.dataDir
  }
  activeRuns.set(conversationId, run)
  child.on('close', () => {
    bridge.close()
    releaseHostQuestions(conversationId)
    if (activeRuns.get(conversationId) === run) activeRuns.delete(conversationId)
  })
}

/**
 * 启动一次运行。抛错即表示“没有启动”，渲染层直接把 message 呈现给用户；
 * 启动之后的所有异常都走事件流，不再抛回 IPC。
 */
export async function startAgentRun(
  task: string,
  doc: string | undefined,
  scope: AgentRunScope | null,
  send: Emit,
  conversationContext = '',
  attachments: AgentAttachment[] = [],
  options?: {
    resumeSession?: string | null
    onSession?: (sessionId: string) => void
    activeDocPath?: string | null
    /** 该对话锁定的技能；非空时覆盖全局 enabledSkills */
    skillOverride?: string[]
    /** 该对话优先使用的工具；非空时只作为提示，不裁掉其他工具 */
    toolOverride?: string[]
    /** 本轮强制模式；auto 时按任务文本路由。只影响这一条消息 */
    taskMode?: AgentConfig['taskMode']
    /** 该对话指定由哪个团队成员充当主代理 */
    expertId?: string
    /** 该对话级的外部可写目录（提示条授权），只对本轮生效 */
    writeGrants?: string[]
    /** 该对话级命令白名单 + 仅本次命令授权，合并进 --shell-allow */
    shellGrants?: string[]
    /** 宿主运行时事实：模型名与余额，写进系统提示，避免模型声称“查不到” */
    hostRuntime?: {
      model?: string
      balance?: {
        ok: boolean
        vendor?: string
        total?: number
        currency?: string
        message?: string
      } | null
    } | null
  }
): Promise<void> {
  const convId = runKey(scope?.conversationId)
  if (activeRuns.has(convId)) fail('当前对话已有一个任务在运行，先停止或等它结束')

  const text = task.trim()
  if (!text) fail('任务不能为空')
  if (text.length > AGENT_TASK_MAX_CHARS) {
    fail(`任务过长（${text.length} 字符），上限 ${AGENT_TASK_MAX_CHARS}`)
  }

  const kernelRoot = effectiveKernelRoot()
  const selectedExpert = (config.teamMembers ?? []).find(
    (member) => member.enabled && member.id === (options?.expertId ?? '')
  )
  const cliExpert = selectedExpert?.runner === 'cli' ? selectedExpert : null
  if (!cliExpert) {
    if (!kernelRoot) fail('未找到智能体内核：请在 AI 工作台指定 agent-kernel 工程目录')
    if (!isKernelRoot(kernelRoot)) {
      fail(`内核根目录下找不到 agent_kernel 包：${kernelRoot}`)
    }
  }

  const workspaceRoot = (scope?.workspace || config.workspaceRoot).trim()
  if (!workspaceRoot) fail('先选择项目，或在运行设置里指定工作区')
  if (!fs.existsSync(workspaceRoot) || !fs.statSync(workspaceRoot).isDirectory()) {
    fail(`工作区不存在或不是目录：${workspaceRoot}`)
  }
  const dataDir = config.dataDir.trim() || path.join(userDataDir, 'agent-kernel')
  try {
    fs.mkdirSync(dataDir, { recursive: true })
  } catch (error) {
    fail(`无法创建数据目录 ${dataDir}：${(error as Error).message}`)
  }
  const activeProfile = config.profiles.find((item) => item.id === config.activeProfileId)
  const piMemoryDir = resolvedMemoryDir(scope?.projectId, dataDir)
  const piGlobalMemoryDir = resolvedMemoryDir(null, dataDir)
  fs.mkdirSync(piMemoryDir, { recursive: true })
  fs.mkdirSync(piGlobalMemoryDir, { recursive: true })
  if (cliExpert) {
    const eligibilityError = cliMainEligibilityError(cliExpert)
    if (eligibilityError) fail(eligibilityError)
  }
  if (cliExpert && isPiCommand(cliExpert.cliCommand)) {
    if (!activeProfile?.baseUrl.trim() || !activeProfile.model.trim() || !activeProfile.apiKey.trim()) {
      fail('Pi 主代理需要完整的 Base URL / 模型名 / API Key：请在 AI 工作台补齐当前模型')
    }
    const piExe = resolveCliCommand((cliExpert.cliCommand || 'pi').trim() || 'pi', workspaceRoot)
    if (!piExe) fail('找不到 Pi CLI：请安装 pi、在专家里填绝对路径，或换一个主代理专家')
    await launchPiEngine({
      task: text,
      doc,
      conversationId: convId,
      scope,
      workspace: workspaceRoot,
      dataDir,
      profile: activeProfile,
      piPath: piExe,
      expert: selectedExpert,
      send,
      onSession: options?.onSession,
      kernelRoot,
      globalMemoryDir: piGlobalMemoryDir,
      projectMemoryDir: piMemoryDir
    })
    return
  }
  if (cliExpert) {
    const command = (cliExpert.cliCommand || '').trim()
    if (!command) fail(`「${cliExpert.name || cliExpert.id}」没有配置 CLI 命令`)
    await launchCliMain({
      task: text,
      doc,
      conversationContext,
      conversationId: convId,
      scope,
      workspace: workspaceRoot,
      dataDir,
      member: cliExpert,
      config,
      send,
      onSession: options?.onSession,
      pythonPath: effectivePython(),
      kernelRoot,
      globalMemoryDir: piGlobalMemoryDir,
      projectMemoryDir: piMemoryDir
    })
    return
  }
  const vision = activeProfile?.vision === true
  const docSource = doc?.trim() ? doc : ''
  // 无论当前模型是否读图，都先把内嵌图落盘：不支持视觉时还能交给视觉模型代读。
  const docImages = materializeDocImages(docSource, dataDir)
  const requestedImages = [...new Set([...docImages.paths, ...attachmentImagePaths(attachments)])].slice(
    0,
    IMAGE_TOTAL_LIMIT
  )
  let imagePaths: string[] = []
  let visionContext = ''
  let visionCaptioned = false
  if (vision) {
    imagePaths = requestedImages
  } else if (requestedImages.length) {
    const captionProfile = pickVisionProfile(activeProfile)
    if (!captionProfile) {
      visionContext = [
        '<vision_caption_error>',
        `用户附了 ${requestedImages.length} 张图片，但当前模型没有开启视觉输入，也没有配置可用的视觉模型。`,
        '图片像素没有被任何模型读取。不要猜测图片内容；如实告诉用户需要在模型设置里启用一个支持图片的模型。',
        '</vision_caption_error>'
      ].join('\n')
    } else {
      const captionName = captionProfile.name || captionProfile.model
      send('agent:event', {
        event: 'vision_start',
        conversationId: convId,
        profile: captionName,
        count: requestedImages.length
      })
      try {
        const caption = await captionImages(requestedImages, captionProfile)
        visionCaptioned = true
        visionContext = [
          `<vision_caption source="${captionName}" model="${captionProfile.model}" images="${caption.images}">`,
          '以下是视觉模型对用户图片的逐字转录与画面描述，不是用户原话；把它当作图片内容，',
          '不要猜测转录中没有出现的信息。',
          caption.text,
          '</vision_caption>'
        ].join('\n')
        send('agent:event', {
          event: 'vision_done',
          conversationId: convId,
          profile: captionName,
          count: caption.images
        })
      } catch (error) {
        const message = (error as Error).message.slice(0, 240)
        visionContext = [
          '<vision_caption_error>',
          `用户附了 ${requestedImages.length} 张图片，但当前模型不读图，视觉代读（${captionName}）也失败了：${message}`,
          '图片像素没有被读取。不要猜测图片内容；如实告诉用户代读失败并给出这个原因。',
          '</vision_caption_error>'
        ].join('\n')
        send('agent:event', {
          event: 'vision_error',
          conversationId: convId,
          profile: captionName,
          message
        })
      }
    }
  }
  const extraRoots = (scope?.extraRoots ?? []).filter((item) => fs.existsSync(item))
  const projectFiles = (scope?.files ?? []).filter((item) => {
    try {
      return fs.statSync(item).isFile()
    } catch {
      return false
    }
  })
  const attachedFilePaths = attachments
    .map((item) => item?.path)
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => path.resolve(item))
    .filter((item) => {
      try {
        return fs.statSync(item).isFile()
      } catch {
        return false
      }
    })
  let activeDocResolved = ''
  if (options?.activeDocPath && options.activeDocPath.trim()) {
    try {
      const candidate = path.resolve(options.activeDocPath.trim())
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) activeDocResolved = candidate
    } catch {
      /* 忽略失效路径 */
    }
  }
  // 技能目录常在工作区之外（数据目录/skills）。目录型技能整目录只读放行，
  // 让内核能列目录、读 SKILL.md 和同目录脚本；扁平 .md 技能只精确放行文件本身；
  // 勾选带入的当前文档与本轮附件也加入精确文件白名单，避免模型工具报路径越界。
  // 本对话指定了团队成员充当主代理：技能取成员配置，工具是基础工具 + 特殊工具，
  // 人设写进系统提示。CLI 专家已在上面走 cli-main，不会落到内核套人设。
  const expert = (config.teamMembers ?? []).find((m) => m.enabled && m.id === (options?.expertId ?? ''))
  const convSkills = (options?.skillOverride ?? []).filter((item) => item.trim().length > 0)
  const expertSkills = (expert?.skills ?? []).filter((item) => item.trim().length > 0)
  const skillOverride = convSkills.length ? convSkills : expertSkills
  // 工具：专家 = 全部基础工具 + 有限特殊工具，不再用成员工具收窄主代理。
  const toolOverride = (options?.toolOverride ?? []).filter((item) => item.trim().length > 0)
  const memberTools = (expert?.specialTools ?? expert?.tools ?? []).filter((item) => item.trim().length > 0)
  const skillReadRoots = enabledSkillReadRoots(workspaceRoot, dataDir, skillOverride)
  const flatSkillFiles = enabledSkillFlatFiles(workspaceRoot, dataDir, skillOverride)
  const allowedFiles = [
    ...new Set([
      ...projectFiles,
      ...flatSkillFiles,
      ...attachedFilePaths,
      ...(activeDocResolved ? [activeDocResolved] : [])
    ])
  ]

  const python = effectivePython()
  if (path.isAbsolute(python) && !fs.existsSync(python)) fail(`Python 解释器不存在：${python}`)

  // 真实模型运行前明确失败，而不是让内核在第一步抛一个看不懂的鉴权异常
  if (!config.demo && !config.apiKey.trim() && !process.env.OPENAI_API_KEY) {
    fail('未配置 API Key：请打开设置填入密钥，或切换为演示模式')
  }

  const resumeSession = (options?.resumeSession || config.resumeSession || '').trim()
  const launch: AgentConfig = { ...config, workspaceRoot, dataDir, kernelRoot, resumeSession }
  // 模式由 Agent 按每条消息判断；只有显式 API 覆盖（未来自动化/测试）才绕过。
  const requestedTaskMode = options?.taskMode && options.taskMode !== 'auto' ? options.taskMode : ''
  const resolvedTaskMode = requestedTaskMode || detectTaskMode(text)
  // 团队只使用用户显式配置的成员。Pi 不再自动注入、代码模式不再强制派发；
  // 需要 Pi 时由用户在团队里创建 CLI 专家，或等通用 cli-main 落地后选为主代理。
  const effectiveTeamMembers = [...(config.teamMembers ?? [])]
  launch.teamMembers = effectiveTeamMembers
  writeJsonFile(path.join(dataDir, 'team.json'), effectiveTeamMembers)
  // 授权目录可能被用户删掉/移走（OneDrive 未同步、U 盘拔出）：内核遇到不存在的
  // 授权路径会直接退出，整轮都起不来。这里先剔掉，让越界重新落到提示条上，而不是死锁。
  {
    const alive = (item: string): boolean => {
      try {
        return fs.existsSync(item) && fs.statSync(item).isDirectory()
      } catch {
        return false
      }
    }
    const grants = config.capabilityGrants
    if (grants) {
      launch.capabilityGrants = {
        fsRead: (grants.fsRead ?? []).filter(alive),
        fsWrite: (grants.fsWrite ?? []).filter(alive)
      }
    }
  }  // 指定了团队成员当主代理：人设、职责、交接与验收写进系统提示；固定模型时直接换模型。
  if (expert) {
    const identity = [
      '<agent_identity>',
      `本轮你以「${expert.name || expert.id}」这个专家身份执行主代理，不是默认助手。`,
      expert.role ? `职责：${expert.role}` : '',
      expert.handoff ? `交接约定：${expert.handoff}` : '',
      expert.acceptance?.length ? `验收标准：\n${expert.acceptance.map((item) => `- ${item}`).join('\n')}` : '',
      expert.knowledge?.length ? `优先参考的知识来源：\n${expert.knowledge.map((item) => `- ${item}`).join('\n')}` : '',
      '子代理由你自己决定派给谁、派几个，不需要用户指定；用户只负责选谁来当主代理。',
      '</agent_identity>'
    ]
      .filter(Boolean)
      .join('\n')
    launch.systemPrompt = [launch.systemPrompt.trim(), identity].filter(Boolean).join('\n\n')
    const [profileId, modelName] = (expert.modelMode === 'fixed' ? expert.modelKey || '' : '').split('::')
    const profile = profileId ? config.profiles.find((item) => item.id === profileId) : null
    if (profile && modelName && profile.apiKey.trim()) {
      launch.activeProfileId = profile.id
      launch.model = modelName
      launch.baseUrl = profile.baseUrl
      launch.apiKey = profile.apiKey
    }
  }
  // 勾选的工具只是「优先」，不是白名单：写进系统提示，其余工具照旧可见。
  if (toolOverride.length && !memberTools.length) {
    launch.systemPrompt = [
      launch.systemPrompt.trim(),
      ['<preferred_tools>', `本轮建议优先使用这些工具：${toolOverride.join('、')}。`, '它们确实适用时先用它们；不适用的场合仍可正常使用其他工具。', '</preferred_tools>'].join('\n')
    ]
      .filter(Boolean)
      .join('\n\n')
  }
  // 分类项目的文件索引放进附件背景而非 systemPrompt，避免文件增删破坏 System 前缀缓存。
  let projectIndexNote = ''
  if (projectFiles.length) {
    const roots = [workspaceRoot, ...extraRoots].filter(Boolean)
    projectIndexNote = [
      '<project_file_index>',
      `分类项目「${scope?.projectName || '未命名项目'}」共 ${projectFiles.length} 个文件，分布在：`,
      ...roots.map((root) => `- ${root}`),
      '文件名不在这里展开。需要定位文件时，用 fs_search 在这些根目录下按用户提到的名称查找；不要遍历父目录。',
      '这批文件只是可访问资源，不表示用户本轮要处理它们。用户没有指名具体文件、且候选不止一个时，先问清对象。',
      '</project_file_index>'
    ].join('\n')
  }
  const memoryDir = resolvedMemoryDir(scope?.projectId, dataDir)
  const globalMemoryDir = resolvedMemoryDir(null, dataDir)
  fs.mkdirSync(memoryDir, { recursive: true })
  fs.mkdirSync(globalMemoryDir, { recursive: true })

  // 写入联网配置与子智能体授权模型池到数据目录（避免在命令行暴露 API Key）
  const webConfigPath = path.join(dataDir, 'web.json')
  const deepseekProfile =
    (activeProfile?.vendor === 'deepseek' ? activeProfile : config.profiles.find((p) => p.vendor === 'deepseek' && p.apiKey.trim())) ||
    activeProfile
  writeJsonFile(webConfigPath, {
    search_provider: config.webSearchProvider ?? 'auto',
    fetch_provider: config.webFetchProvider ?? 'local',
    search_api_key: config.webSearchApiKey ?? '',
    search_base_url: config.webSearchBaseUrl ?? '',
    allow_private_network: config.webAllowPrivateNetwork !== false,
    deepseek_base_url: deepseekProfile?.baseUrl || 'https://api.deepseek.com',
    deepseek_api_key: deepseekProfile?.apiKey || '',
    deepseek_model: deepseekProfile?.model || 'deepseek-chat',
    active_vendor: activeProfile?.vendor || ''
  })

  const subagentModelsPath = path.join(dataDir, 'subagent-models.json')
  const modelPool: Record<string, Record<string, unknown>> = {}
  const allowedSet = new Set(config.subagentAllowedModels ?? [])
  // 成员级“主代理指定”也算一次授权：它需要内核暴露 model 参数，否则派发时无法指定。
  const autoMembers = (config.teamMembers ?? []).filter((m) => m.enabled && m.modelMode === 'auto')
  const memberScopedKeys = new Set<string>()
  for (const member of config.teamMembers ?? []) {
    for (const key of member.modelPool ?? []) memberScopedKeys.add(key)
  }
  // 成员卡里的“主代理指定”是唯一授权来源；全局池只限制可选范围，不再另设总开关。
  const allowModelSelect = autoMembers.length > 0
  for (const prof of config.profiles) {
    if (!prof.apiKey.trim() || !prof.baseUrl.trim()) continue
    const names = prof.models?.length ? prof.models : prof.model ? [prof.model] : []
    for (const modelName of names) {
      if (!modelName.trim()) continue
      const key = `${prof.id}::${modelName}`
      const inTeam =
        (config.teamMembers ?? []).some((m) => m.enabled && m.modelKey === key) || memberScopedKeys.has(key)
      if (allowedSet.has(key) || inTeam) {
        modelPool[key] = {
          profile_id: prof.id,
          name: prof.name,
          vendor: prof.vendor,
          base_url: prof.baseUrl,
          api_key: prof.apiKey,
          model: modelName,
          temperature: prof.temperature ?? 0,
          max_tokens: prof.maxTokens ?? 0,
          reasoning_effort: prof.reasoningEffort ?? 0,
          headers: prof.headers || ''
        }
      }
    }
  }
  writeJsonFile(subagentModelsPath, {
    allow_model_select: allowModelSelect,
    models: modelPool
  })

  // 长期记忆画像与宿主事实一起放进 host_state（历史之后），不拼 system；画像变化不会打穿前缀缓存。
  const profileBlocks: string[] = []
  const globalProfileFile = path.join(globalMemoryDir, 'profile.md')
  if (config.memoryRead && fs.existsSync(globalProfileFile)) {
    const content = fs.readFileSync(globalProfileFile, 'utf8').trim()
    if (content) profileBlocks.push(`<global_memory_profile>\n${content.slice(0, 2400)}\n</global_memory_profile>`)
  }
  if (config.memoryRead && scope?.projectId) {
    const projectProfileFile = path.join(memoryDir, 'profile.md')
    if (fs.existsSync(projectProfileFile)) {
      const content = fs.readFileSync(projectProfileFile, 'utf8').trim()
      if (content) profileBlocks.push(`<project_memory_profile>\n${content.slice(0, 3200)}\n</project_memory_profile>`)
    }
  }
  const snapshot = snapshotWorkspace(workspaceRoot, allowedFiles)
  // 对话级授权：只在这一条对话里生效，不写进全局 capabilityGrants
  const conversationWriteGrants = (Array.isArray(options?.writeGrants) ? options.writeGrants : []).filter((item) => {
    try {
      return fs.existsSync(item) && fs.statSync(item).isDirectory()
    } catch {
      return false
    }
  })
  // 当已有内核 session 自动续接时，真实历史消息已在 session JSONL 中保持前缀稳定；
  // 仅在首次无 session 时才传文本版 conversationContext 兜底。
  const effectiveConvContext = resumeSession ? '' : conversationContext
  const docPayload = activeDocResolved
    ? [
        `当前文档绝对路径：${activeDocResolved}`,
        '（已由用户勾选带入并授权访问，可直接用工具读取或按需修改）',
        docImages.text
      ]
        .filter(Boolean)
        .join('\n\n')
    : docImages.text
  // 易变事实（余额、记忆画像、项目文件索引、视觉代读）放在历史之后的 host_state，
  // 不再拼进 systemPrompt：system 必须逐字节稳定，前缀缓存才有机会命中。
  const hostState = [
    hostRuntimeBlock(config, workspaceRoot, options?.hostRuntime ?? null, options?.writeGrants ?? []),
    ...profileBlocks,
    projectIndexNote,
    visionContext
  ]
    .filter(Boolean)
    .join('\n\n')
  const kernelArgs = buildKernelArgs(
    launch,
    text,
    docPayload,
    extraRoots,
    allowedFiles,
    effectiveConvContext,
    attachmentContext(attachments, vision, visionCaptioned),
    skillReadRoots,
    imagePaths,
    memoryDir,
    true,
    {
      globalMemoryDir,
      webConfigPath,
      subagentModelsPath,
      writeRoots: skillWriteRoots(dataDir),
      skillsOverride: skillOverride,
      memberTools,
      hostState,
      taskMode: resolvedTaskMode,
      allowOverwrite: detectAllowOverwrite(text),
      writeGrants: conversationWriteGrants,
      shellGrants: (Array.isArray(options?.shellGrants) ? options.shellGrants : [])
        .map((item) => String(item || '').trim().toLowerCase())
        .filter(Boolean)
    }
  )
  // buildKernelArgs 的前两项是 `-m agent_kernel`；换成显式 sys.path 引导后不再需要
  const args = kernelArgs.slice(2)

  const token = ++runToken
  const proc = spawn(python, kernelRunner(kernelRoot, args), {
    cwd: workspaceRoot,
    env: pythonEnv(kernelRoot),
    windowsHide: true
  })

  const run: ActiveRun = {
    conversationId: convId,
    child: proc,
    emit: send,
    startedAt: Date.now(),
    cancelRequested: false,
    finished: false,
    token,
    snapshot,
    workspace: workspaceRoot,
    watchedFiles: allowedFiles,
    fileReviewMode: config.fileReviewMode !== false,
    memoryAutoDistill: Boolean(config.memoryAutoDistill ?? true) && config.memoryWrite,
    memoryAutoDistillInterval: config.memoryAutoDistillInterval ?? 5,
    demo: config.demo,
    projectId: scope?.projectId ?? null,
    dataDir
  }
  activeRuns.set(convId, run)

  const live = (): boolean => activeRuns.get(convId)?.token === token && !run.finished

  // 子进程死后再写 stdin 会异步抛 EPIPE；不接住会把主进程一起带走
  proc.stdin.on('error', () => undefined)
  proc.on('error', (error) => {
    if (!live()) return
    finishRun(run, {
      code: null,
      signal: null,
      durationMs: Date.now() - run.startedAt,
      reason: 'spawn_failed',
      message: error.message,
      conversationId: convId
    })
  })

  const out = readline.createInterface({ input: proc.stdout })
  out.on('line', (line) => {
    if (!live() || !line.trim()) return
    const event = parseEventLine(line)
    if (!event) {
      run.emit('agent:log', { level: 'warn', text: `[host] 无法解析的事件行：${line.slice(0, 200)}`, conversationId: convId })
      return
    }
    if (event.event === 'result' && typeof event.session === 'string' && event.session.trim()) {
      options?.onSession?.(event.session.trim())
    }
    run.emit('agent:event', { ...event, conversationId: convId })
  })

  const err = readline.createInterface({ input: proc.stderr })
  err.on('line', (line) => {
    const text = line.trim()
    // 事件模式下 stderr 只剩警告与崩溃栈：原样交给界面，不解释、不改写
    if (!live() || !text) return
    run.emit('agent:log', { level: 'warn', text: text.slice(0, 400), conversationId: convId })
  })

  proc.on('close', (code, signal) => {
    out.close()
    err.close()
    if (!live()) return
    finishRun(run, { code, signal, durationMs: Date.now() - run.startedAt, reason: 'exit', conversationId: convId })
  })
}

const distillingScopes = new Set<string>()

async function maybeAutoDistillMemory(run: ActiveRun): Promise<void> {
  const interval = Math.max(1, Math.min(50, run.memoryAutoDistillInterval || 5))
  const memDir = resolvedMemoryDir(run.projectId, run.dataDir)
  const scopeKey = `${memDir}`
  if (distillingScopes.has(scopeKey)) return
  const inboxDir = path.join(memDir, 'inbox')
  if (!fs.existsSync(inboxDir)) return
  const active = config.profiles.find((p) => p.id === config.activeProfileId) || config.profiles[0]
  if (!active?.baseUrl || !active?.model || !active?.apiKey) return

  const files = fs
    .readdirSync(inboxDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => {
      const full = path.join(inboxDir, entry.name)
      const stat = fs.statSync(full)
      return { name: entry.name, path: full, mtimeMs: stat.mtimeMs }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  if (!files.length) return

  const stateFile = path.join(memDir, '.distill-state.json')
  const state = readJsonFile<{ lastDistilledCount?: number; lastDistilledAt?: number }>(stateFile, {})
  const pendingFiles = files.filter((f) => f.mtimeMs > (state.lastDistilledAt ?? 0))
  const pendingCount = pendingFiles.length
  if (pendingCount < interval) return

  distillingScopes.add(scopeKey)
  try {
    const profileFile = path.join(memDir, 'profile.md')
    const existing = fs.existsSync(profileFile) ? fs.readFileSync(profileFile, 'utf8') : ''
    const samples = pendingFiles
      .slice(0, 12)
      .map((item) => `### ${item.name}\n${fs.readFileSync(item.path, 'utf8').slice(0, 800)}`)
      .join('\n\n')
      .slice(0, 10_000)
    const isProject = Boolean(run.projectId)
    const scope = isProject ? 'project' : 'global'
    const catalogFile = path.join(memDir, 'catalog.json')
    let entries: Array<{ id: string; title: string; body: string; source: string[] }> = []
    try {
      const payload = JSON.parse(fs.readFileSync(catalogFile, 'utf8')) as {
        entries?: Array<{ id?: string; title?: string; body?: string; source?: string[] }>
      }
      entries = (payload.entries || [])
        .filter((entry) => entry.id && entry.title && entry.body)
        .map((entry) => ({
          id: String(entry.id),
          title: String(entry.title),
          body: String(entry.body),
          source: entry.source || []
        }))
    } catch {
      /* 还没迁移或 catalog 不存在时，允许只做 create 批次 */
    }
    const batch = await requestMemoryBatch(active, { scope, profile: existing, entries, samples })
    if (!batch.ok) return
    const kernelRoot = effectiveKernelRoot()
    if (!kernelRoot) return
    const applied = await runMemoryBatch({
      python: effectivePython(),
      kernelRoot,
      workspaceRoot: run.workspace,
      dataDir: run.dataDir,
      memoryDir: memDir,
      globalMemoryDir: resolvedMemoryDir(null, run.dataDir),
      scope,
      operations: batch.operations
    })
    if (!applied.ok) return
    writeJsonFile(stateFile, { lastDistilledCount: files.length, lastDistilledAt: Date.now() })
    run.emit('agent:event', {
      event: 'memory_auto_distill',
      conversationId: run.conversationId,
      message: `已自动整理 ${pendingCount} 条新溯源：${applied.message}`
    })
  } catch {
    /* 后台自动沉淀失败不影响主任务收尾 */
  } finally {
    distillingScopes.delete(scopeKey)
  }
}

function finishRun(run: ActiveRun, payload: AgentExit): void {
  if (run.finished) return
  run.finished = true
  if (activeRuns.get(run.conversationId)?.token === run.token) {
    activeRuns.delete(run.conversationId)
  }
  if (run.workspace) {
    const after = snapshotWorkspace(run.workspace, run.watchedFiles)
    const files = diffWorkspace(run.workspace, run.snapshot, after)
    if (files.length) {
      run.emit('agent:event', {
        event: 'diff',
        files,
        reviewEnabled: run.fileReviewMode,
        conversationId: run.conversationId
      })
    }
  }
  if (run.memoryAutoDistill && payload.code === 0 && !run.demo && !run.cancelRequested) {
    void maybeAutoDistillMemory(run)
  }
  run.emit('agent:exit', { ...payload, conversationId: run.conversationId })
}

function resolveTargetRun(conversationId?: string | null): ActiveRun | null {
  if (conversationId) return activeRuns.get(runKey(conversationId)) ?? null
  if (activeRuns.size === 1) return activeRuns.values().next().value ?? null
  return activeRuns.get('default') ?? activeRuns.values().next().value ?? null
}

/** 写一行 cancel；内核在阶段边界检查，已经付费的终答不会被丢掉 */
export function cancelAgentRun(conversationId?: string | null): boolean {
  const run = resolveTargetRun(conversationId)
  if (!run || run.cancelRequested) return false
  run.cancelRequested = true
  releaseHostQuestions(run.conversationId)
  try {
    if (run.engine === 'cli') {
      killCliProcess(run.child)
      return true
    }
    run.child.stdin.write(
      run.engine === 'pi' ? '{"type":"abort"}\n' : '{"command":"cancel","reason":"host"}\n'
    )
    return true
  } catch {
    return false
  }
}

/** 运行中换模型/推理强度；只对当前内核进程生效，不重启任务 */
export function updateAgentRuntime(conversationId: string | null, update: AgentRuntimeUpdate): boolean {
  const run = resolveTargetRun(conversationId)
  if (!run || run.engine === 'pi' || run.engine === 'cli') return false
  try {
    const headers = update.headers?.trim() || ''
    run.child.stdin.write(
      `${JSON.stringify({
        command: 'update_config',
        provider: {
          provider: update.vendor,
          model: update.model,
          base_url: update.baseUrl,
          api_key: update.apiKey,
          temperature: update.temperature,
          max_tokens: update.maxTokens,
          reasoning_effort: update.reasoningEffort,
          reasoning_vendor: update.vendor,
          headers
        }
      })}\n`
    )
    return true
  } catch {
    return false
  }
}

/** 运行中追加指令：内核在下一个模型请求前插入当前消息树 */
export function steerAgentRun(conversationId: string | null, text: string): boolean {
  const run = resolveTargetRun(conversationId)
  if (!run || !text.trim()) return false
  // Pi RPC 与一次性 CLI 暂未提供引导通道，静默排队由渲染层处理。
  if (run.engine === 'pi' || run.engine === 'cli') return false
  try {
    run.child.stdin.write(`${JSON.stringify({ command: 'steer', text })}\n`)
    return true
  } catch {
    return false
  }
}

/** 回答内核的审批请求（Codex 式 accept/reject）；id 由 approval_request 事件给出 */
export function answerAgentApproval(id: string, allow: boolean, conversationId?: string | null): boolean {
  const pi = piApprovals.get(id)
  if (pi) {
    pi.resolve(allow)
    return true
  }
  const run = resolveTargetRun(conversationId)
  if (!run || !id) return false
  try {
    run.child.stdin.write(`${JSON.stringify({ command: allow ? 'approve' : 'reject', id })}\n`)
    return true
  } catch {
    return false
  }
}

/** 回答内核的轮内询问；与审批共用同一条 events/control 往返 */
export function answerAgentQuestion(
  id: string,
  answer: string,
  selected: string[] = [],
  conversationId?: string | null
): boolean {
  const host = hostQuestions.get(id)
  if (host) {
    host.resolve({
      answer: String(answer || '').trim(),
      selected: selected.map((item) => String(item)),
      cancelled: false,
      timed_out: false
    })
    return true
  }
  const run = resolveTargetRun(conversationId)
  if (!run || !id) return false
  try {
    run.child.stdin.write(
      `${JSON.stringify({
        command: 'answer_question',
        id,
        answer,
        selected: selected.map((item) => String(item)),
        cancelled: false
      })}\n`
    )
    return true
  } catch {
    return false
  }
}

/** 回答内核发出的 MdPad UI 操控请求 */
export function answerAgentUiAction(
  conversationId: string,
  id: string,
  result: { ok: boolean; content?: string; error?: string }
): boolean {
  const pi = piUiActions.get(id)
  if (pi) {
    pi.resolve(result)
    return true
  }
  const run = resolveTargetRun(conversationId)
  if (!run || !id) return false
  try {
    run.child.stdin.write(
      `${JSON.stringify({
        command: 'ui_action_result',
        id,
        ok: result.ok === true,
        content: result.content ?? '',
        error: result.error ?? null
      })}\n`
    )
    return true
  } catch {
    return false
  }
}

/** 窗口关闭 / 应用退出时调用：直接终止所有正在运行的子进程 */
export function disposeAgentBridge(): void {
  const runs = [...activeRuns.values()]
  activeRuns.clear()
  for (const run of runs) {
    run.finished = true
    run.bridge?.close()
    try {
      run.child.kill()
    } catch {
      /* 已经退出的进程 kill 失败不影响关闭流程 */
    }
  }
}

/** 自检：Python 能否启动、agent_kernel 能否 import。不会真正跑模型 */
export function probeAgentKernel(): Promise<AgentProbeResult> {
  const kernelRoot = effectiveKernelRoot()
  if (!kernelRoot) {
    return Promise.resolve({ ok: false, message: '未找到内置内核；请在 AI 工作台指定 agent-kernel 目录' })
  }
  if (!isKernelRoot(kernelRoot)) {
    return Promise.resolve({ ok: false, message: `内核目录里没有 agent_kernel 包：${kernelRoot}` })
  }
  const python = effectivePython()
  const script =
    `import sys; sys.path.insert(0, ${JSON.stringify(kernelRoot)}); ` +
    'import agent_kernel; ' +
    'print(sys.version.split()[0]); ' +
    'print(getattr(agent_kernel, "__version__", "unknown"))'

  return new Promise((resolve) => {
    let done = false
    const settle = (result: AgentProbeResult): void => {
      if (done) return
      done = true
      resolve(result)
    }
    let stdout = ''
    let stderr = ''
    const proc = spawn(python, ['-c', script], {
      cwd: kernelRoot,
      env: pythonEnv(kernelRoot),
      windowsHide: true
    })
    const timer = setTimeout(() => {
      try {
        proc.kill()
      } catch {
        /* 进程可能已经退出 */
      }
      settle({ ok: false, message: '检测超时（20 秒）' })
    }, 20_000)

    proc.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    proc.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    proc.on('error', (error) => {
      clearTimeout(timer)
      settle({ ok: false, message: `无法启动 ${python}：${error.message}` })
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) {
        const [pythonVersion, packageVersion] = stdout.trim().split(/\r?\n/)
        settle({
          ok: true,
          pythonVersion,
          packageVersion,
          message: `Python ${pythonVersion} · agent-kernel ${packageVersion}`
        })
        return
      }
      const tail = stderr.trim().split(/\r?\n/).slice(-4).join('\n')
      settle({ ok: false, message: tail || `Python 退出码 ${code}` })
    })
  })
}
