import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { readJsonFile, writeJsonFile } from './jsonStore'
import { supportsImageInput } from '../shared/modelCapability'
import { diffWorkspace, snapshotWorkspace } from './diff'
import {
  AGENT_TASK_MAX_CHARS,
  DEFAULT_AGENT_CONFIG,
  DOC_IMAGE_LIMIT,
  buildKernelArgs,
  compactInlineImages,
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
  AgentSkill,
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
      const head = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim().slice(0, 400)
      const pkg = detectScripts(file)
      found.push({
        name,
        path: file,
        bytes: stat.size,
        description: describeSkill(head),
        enabled: config.enabledSkills.length === 0 || config.enabledSkills.includes(name),
        kind: pkg.kind,
        scripts: pkg.scripts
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
export function enabledSkillFiles(workspaceRoot: string, dataDir: string): string[] {
  const enabled = new Set(config.enabledSkills)
  return listAgentSkills(workspaceRoot, dataDir)
    .filter((skill) => enabled.size === 0 || enabled.has(skill.name))
    .map((skill) => skill.path)
}

/** 目录型技能的只读放行根：允许列目录、读 SKILL.md 与同目录脚本。 */
export function enabledSkillReadRoots(workspaceRoot: string, dataDir: string): string[] {
  return [
    ...new Set(
      enabledSkillFiles(workspaceRoot, dataDir)
        .filter((file) => path.basename(file).toLowerCase() === 'skill.md')
        .map((file) => path.dirname(file))
    )
  ]
}

/** 扁平 .md 技能没有独立目录，只能精确放行文件本身。 */
export function enabledSkillFlatFiles(workspaceRoot: string, dataDir: string): string[] {
  return enabledSkillFiles(workspaceRoot, dataDir).filter(
    (file) => path.basename(file).toLowerCase() !== 'skill.md'
  )
}

/** 取首行标题或 frontmatter 的 description 作为技能摘要。 */
export function describeSkill(head: string): string {
  for (const raw of head.split('\n')) {
    let line = raw.trim().replace(/^#+\s*/, '')
    if (!line) continue
    if (line.toLowerCase().startsWith('description:')) line = line.slice(12).trim()
    if (line) return line.slice(0, 200)
  }
  return ''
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
  options?: { resumeSession?: string | null; onSession?: (sessionId: string) => void; activeDocPath?: string | null }
): Promise<void> {
  const convId = runKey(scope?.conversationId)
  if (activeRuns.has(convId)) fail('当前对话已有一个任务在运行，先停止或等它结束')

  const text = task.trim()
  if (!text) fail('任务不能为空')
  if (text.length > AGENT_TASK_MAX_CHARS) {
    fail(`任务过长（${text.length} 字符），上限 ${AGENT_TASK_MAX_CHARS}`)
  }

  const kernelRoot = effectiveKernelRoot()
  if (!kernelRoot) fail('未找到智能体内核：请在设置 > AI 指定 agent-kernel 工程目录')
  if (!isKernelRoot(kernelRoot)) {
    fail(`内核根目录下找不到 agent_kernel 包：${kernelRoot}`)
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
  const skillReadRoots = enabledSkillReadRoots(workspaceRoot, dataDir)
  const flatSkillFiles = enabledSkillFlatFiles(workspaceRoot, dataDir)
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
  // 分类项目的文件索引放进附件背景而非 systemPrompt，避免文件增删破坏 System 前缀缓存。
  let projectIndexNote = ''
  if (projectFiles.length) {
    const listed = projectFiles.slice(0, 200)
    projectIndexNote = [
      '<project_file_index>',
      `这是分类项目「${scope?.projectName || '未命名项目'}」的文件索引，共 ${projectFiles.length} 个文件。`,
      '这些文件在普通工作区边界之外，只能按下面的绝对路径逐个读写；不要遍历或读取它们的父目录。',
      ...listed.map((file) => `- ${file}`),
      projectFiles.length > listed.length ? `- …其余 ${projectFiles.length - listed.length} 个文件未展开` : '',
      '</project_file_index>'
    ]
      .filter(Boolean)
      .join('\n')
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
  for (const prof of config.profiles) {
    if (!prof.apiKey.trim() || !prof.baseUrl.trim()) continue
    const names = prof.models?.length ? prof.models : prof.model ? [prof.model] : []
    for (const modelName of names) {
      if (!modelName.trim()) continue
      const key = `${prof.id}::${modelName}`
      const inTeam = (config.teamMembers ?? []).some((m) => m.enabled && m.modelKey === key)
      if ((config.subagentAllowModelSelect && (allowedSet.size === 0 || allowedSet.has(key))) || inTeam) {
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
    allow_model_select: Boolean(config.subagentAllowModelSelect),
    models: modelPool
  })

  // 注入结构化的长期记忆画像（全局用户画像 + 当前项目知识画像），保持前缀稳定以命中 Prompt Cache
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
  if (profileBlocks.length) {
    launch.systemPrompt = [launch.systemPrompt.trim(), ...profileBlocks].filter(Boolean).join('\n\n')
  }
  const snapshot = snapshotWorkspace(workspaceRoot, allowedFiles)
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
  const kernelArgs = buildKernelArgs(
    launch,
    text,
    docPayload,
    extraRoots,
    allowedFiles,
    effectiveConvContext,
    [visionContext, projectIndexNote, attachmentContext(attachments, vision, visionCaptioned)].filter(Boolean).join('\n\n'),
    skillReadRoots,
    imagePaths,
    memoryDir,
    true,
    {
      globalMemoryDir,
      webConfigPath,
      subagentModelsPath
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
  const pendingCount = files.filter((f) => f.mtimeMs > (state.lastDistilledAt ?? 0)).length
  if (pendingCount < interval) return

  distillingScopes.add(scopeKey)
  try {
    const profileFile = path.join(memDir, 'profile.md')
    const existing = fs.existsSync(profileFile) ? fs.readFileSync(profileFile, 'utf8') : ''
    const samples = files
      .slice(0, 12)
      .map((item) => `### ${item.name}\n${fs.readFileSync(item.path, 'utf8').slice(0, 800)}`)
      .join('\n\n')
      .slice(0, 10_000)
    const isProject = Boolean(run.projectId)
    const prompt = isProject
      ? [
          '请基于已有「项目知识画像」和近期「项目对话溯源记录」，静默提炼合并成精炼 Markdown 项目记忆画像（<=1200字）。',
          '建议分区：## 项目概况 / ## 关键文档与结构 / ## 已定决策 / ## 待办与风险。直接输出 Markdown 正文。',
          existing ? `\n【已有项目画像】\n${existing}` : '',
          `\n【近期溯源记录】\n${samples}`
        ].join('\n')
      : [
          '请基于已有「全局用户画像」和近期「对话溯源记录」，静默提炼合并成精炼 Markdown 全局记忆画像（<=800字）。',
          '建议分区：## 用户偏好与风格 / ## 常用工具与工作流 / ## 长期约束与习惯。直接输出 Markdown 正文。',
          existing ? `\n【已有全局画像】\n${existing}` : '',
          `\n【近期溯源记录】\n${samples}`
        ].join('\n')
    const endpoint = active.baseUrl.endsWith('/chat/completions')
      ? active.baseUrl
      : `${active.baseUrl.replace(/\/$/, '')}/chat/completions`
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${active.apiKey}`
      },
      body: JSON.stringify({
        model: active.model,
        messages: [
          { role: 'system', content: '你是知识沉淀助手，擅长把零散记录压缩成高密度的结构化 Markdown 长期记忆。' },
          { role: 'user', content: prompt }
        ],
        temperature: 0.2,
        max_tokens: 1800
      }),
      signal: AbortSignal.timeout(40_000)
    })
    if (!response.ok) return
    const parsed = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
    const text = (parsed.choices?.[0]?.message?.content || '').trim()
    if (!text) return
    fs.mkdirSync(path.dirname(profileFile), { recursive: true })
    fs.writeFileSync(profileFile, text, 'utf8')
    writeJsonFile(stateFile, { lastDistilledCount: files.length, lastDistilledAt: Date.now() })
    run.emit('agent:event', {
      event: 'memory_auto_distill',
      conversationId: run.conversationId,
      message: `已自动将 ${pendingCount} 条新溯源提炼合并进${isProject ? '项目' : '全局'}记忆画像`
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
  try {
    run.child.stdin.write('{"command":"cancel","reason":"host"}\n')
    return true
  } catch {
    return false
  }
}

/** 回答内核的审批请求（Codex 式 accept/reject）；id 由 approval_request 事件给出 */
export function answerAgentApproval(id: string, allow: boolean, conversationId?: string | null): boolean {
  const run = resolveTargetRun(conversationId)
  if (!run || !id) return false
  try {
    run.child.stdin.write(`${JSON.stringify({ command: allow ? 'approve' : 'reject', id })}\n`)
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
    return Promise.resolve({ ok: false, message: '未找到内置内核；请在设置 > AI 指定 agent-kernel 目录' })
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
