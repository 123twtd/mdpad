import type { AgentConfig, AgentEvent, AgentMcpServer, AgentModelProfile, AgentTaskMode } from '../shared/types'
import { supportsImageInput } from '../shared/modelCapability'

/**
 * agent-kernel 宿主协议：纯函数部分（配置归一、启动参数、事件行解析）。
 * 这里不碰子进程也不碰 Electron，单测可以直接覆盖；
 * 进程生命周期在 agentBridge.ts。
 */

/** 内核自己的任务长度上限是 8000 字符，宿主不能悄悄截断 */
export const AGENT_TASK_MAX_CHARS = 8000
export const AGENT_MAX_STEPS = 60
export const AGENT_MAX_SECONDS = 3600
/** 并行派发宽度；内核上限为 4，宿主固定用 3，避免在 UI 里再暴露一个维度 */
const DELEGATE_WIDTH = 3

/** 新装只预填 DeepSeek 地址；模型不设默认值，由用户从 /models 列表选择，避免编号过期。 */
export const DEFAULT_AGENT_PROFILE: AgentModelProfile = {
  id: 'deepseek-default',
  name: 'DeepSeek',
  vendor: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  model: '',
  models: [],
  apiKey: '',
  temperature: 0,
  maxTokens: 0,
  reasoningEffort: 0,
  vision: false,
  headers: ''
}

export const DEFAULT_AGENT_CONFIG: AgentConfig = {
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
  askBeforeWrite: false,
  accessMode: 'project',
  allowUi: true,
  taskMode: 'auto',
  piTools: ['read', 'grep', 'find', 'ls'],
  delegate: true,
  teamMembers: [],
  maxSteps: 20,
  maxSeconds: 0,
  followUpMode: 'queue',
  maxContextTokens: 64_000,
  profiles: [{ ...DEFAULT_AGENT_PROFILE }],
  hiddenModels: [],
  activeProfileId: DEFAULT_AGENT_PROFILE.id,
  visionSchema: 2,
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
  capabilityGrants: { fsRead: [], fsWrite: [] },
  mcpServers: [],
  traceEnabled: false,
  resumeSession: '',
  planApproval: false,
  allowWeb: true,
  webSearchProvider: 'auto',
  webFetchProvider: 'local',
  webSearchApiKey: '',
  webSearchBaseUrl: '',
  webAllowPrivateNetwork: true,
  subagentMaxDepth: 1,
  subagentMaxWidth: DELEGATE_WIDTH,
  subagentAllowModelSelect: false,
  subagentAllowedModels: [],
  maxParallelTools: 8,
  memoryAutoDistill: true,
  memoryAutoDistillInterval: 5,
  fileReviewMode: true
}

function pickText(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function pickBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.trunc(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function stringList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return [...fallback]
  return [...new Set(value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))]
}

function numberIn(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function normalizeProfiles(value: unknown, base: AgentModelProfile[]): AgentModelProfile[] {
  if (!Array.isArray(value)) return base.map((item) => ({ ...item }))
  return value.filter((item) => item && typeof item === 'object').slice(0, 20).map((raw, index) => {
    const item = raw as Partial<AgentModelProfile>
    const model = pickText(item.model, '')
    const seen = new Set<string>()
    const models: string[] = []
    for (const rawName of Array.isArray(item.models) ? item.models : []) {
      const name = typeof rawName === 'string' ? rawName.trim() : ''
      if (!name || seen.has(name)) continue
      seen.add(name)
      models.push(name)
      if (models.length >= 40) break
    }
    if (model && !seen.has(model)) models.unshift(model)
    const vendor = pickText(item.vendor, 'custom') || 'custom'
    const currentModel = model || models[0] || ''
    const visionModels = stringList(item.visionModels, []).slice(0, 80)
    return {
      id: pickText(item.id, '') || `model-${index + 1}`,
      name: pickText(item.name, '') || `配置 ${index + 1}`,
      vendor,
      baseUrl: pickText(item.baseUrl, ''),
      model: currentModel,
      models,
      visionModels,
      apiKey: typeof item.apiKey === 'string' ? item.apiKey.trim() : '',
      temperature: numberIn(item.temperature, 0, 2, 0),
      maxTokens: clampInt(item.maxTokens, 0, 200000, 0),
      reasoningEffort: clampInt(item.reasoningEffort, 0, 4, 0),
      // 没存过这个字段时按模型列表的能力给默认值；旧配置兼容别名只用于兜底。
      vision: pickBool(item.vision, supportsImageInput(vendor, currentModel, visionModels)),
      headers: pickText(item.headers, '')
    }
  })
}

function normalizeMcp(value: unknown, base: AgentMcpServer[]): AgentMcpServer[] {
  if (!Array.isArray(value)) return base.map((item) => ({ ...item }))
  return value.filter((item) => item && typeof item === 'object').slice(0, 20).map((raw, index) => {
    const item = raw as Partial<AgentMcpServer>
    return {
      id: pickText(item.id, '') || `mcp-${index + 1}`,
      name: pickText(item.name, '') || `MCP ${index + 1}`,
      command: pickText(item.command, ''),
      args: pickText(item.args, ''),
      env: pickText(item.env, ''),
      enabled: pickBool(item.enabled, true)
    }
  })
}

/**
 * 归一配置：只认已知字段，非法值回落到 base（默认为默认配置）。
 * 读取磁盘上的 agent.json 时也走这里，坏文件不会把界面变成 NaN。
 */
function normalizeTeam(value: unknown, base: AgentConfig['teamMembers']): NonNullable<AgentConfig['teamMembers']> {
  const fallback = Array.isArray(base) ? base.map((item) => ({ ...item, tools: [...item.tools] })) : []
  if (!Array.isArray(value)) return fallback
  return value
    .filter((item) => item && typeof item === 'object')
    .slice(0, 16)
    .map((raw, index) => {
      const item = raw as Partial<NonNullable<AgentConfig['teamMembers']>[number]>
      const eff = typeof item.reasoningEffort === 'number' ? clampInt(item.reasoningEffort, 0, 4, 0) : undefined
      const runner = item.runner === 'cli' ? 'cli' : 'builtin'
      const cliCommand = pickText(item.cliCommand, '')
      const cliArgs = pickText(item.cliArgs, '')
      const legacyTools = stringList(item.tools, [])
      const specialTools = stringList(item.specialTools, legacyTools)
      const baseTools = stringList(item.baseTools, ['*'])
      const mainAgentEligible = pickBool(item.mainAgentEligible, true)
      return {
        id: pickText(item.id, '') || `member-${index + 1}`,
        name: pickText(item.name, '') || `成员 ${index + 1}`,
        description: pickText(item.description, ''),
        systemPrompt: typeof item.systemPrompt === 'string' ? item.systemPrompt.trim() : '',
        tools: [...specialTools],
        specialTools,
        baseTools,
        mainAgentEligible,
        maxSteps: clampInt(item.maxSteps, 1, 16, 8),
        enabled: pickBool(item.enabled, true),
        runner,
        ...(pickText(item.role, '') ? { role: pickText(item.role, '') } : {}),
        ...(stringList(item.skills, []).length ? { skills: stringList(item.skills, []).slice(0, 20) } : {}),
        ...(stringList(item.knowledge, []).length ? { knowledge: stringList(item.knowledge, []).slice(0, 20) } : {}),
        ...(pickText(item.handoff, '') ? { handoff: pickText(item.handoff, '') } : {}),
        ...(stringList(item.acceptance, []).length ? { acceptance: stringList(item.acceptance, []).slice(0, 12) } : {}),
        ...(stringList(item.modes, []).length ? { modes: stringList(item.modes, []) } : {}),
        ...(cliCommand ? { cliCommand } : {}),
        ...(cliArgs ? { cliArgs } : {}),
        ...(runner === 'cli' ? { cliTimeoutS: clampInt(item.cliTimeoutS, 10, 600, 180) } : {}),
        ...(pickText(item.modelKey, '') ? { modelKey: pickText(item.modelKey, '') } : {}),
        ...(item.modelMode === 'auto' || item.modelMode === 'fixed' || item.modelMode === 'inherit'
          ? { modelMode: item.modelMode }
          : {}),
        ...(stringList(item.modelPool, []).length
          ? { modelPool: stringList(item.modelPool, []).slice(0, 12) }
          : {}),
        ...(eff !== undefined ? { reasoningEffort: eff } : {})
      }
    })
}

const WEB_SEARCH_PROVIDERS = new Set(['auto', 'deepseek', 'deepseek_api', 'custom'])

export function normalizeAgentConfig(raw: unknown, base: AgentConfig = DEFAULT_AGENT_CONFIG): AgentConfig {
  const patch = (raw && typeof raw === 'object' ? raw : {}) as Partial<AgentConfig>
  const rawSearch = String(patch.webSearchProvider || base.webSearchProvider || 'auto')
  const rawFetch = String(patch.webFetchProvider || base.webFetchProvider || 'local')
  const result: AgentConfig = {
    pythonPath: pickText(patch.pythonPath, base.pythonPath),
    kernelRoot: pickText(patch.kernelRoot, base.kernelRoot),
    workspaceRoot: pickText(patch.workspaceRoot, base.workspaceRoot),
    dataDir: pickText(patch.dataDir, base.dataDir),
    demo: pickBool(patch.demo, base.demo),
    baseUrl: pickText(patch.baseUrl, base.baseUrl),
    model: pickText(patch.model, base.model),
    apiKey: pickText(patch.apiKey, base.apiKey),
    allowWrite: pickBool(patch.allowWrite, base.allowWrite),
    allowShell: pickBool(patch.allowShell, base.allowShell),
    askBeforeWrite: pickBool(patch.askBeforeWrite, base.askBeforeWrite ?? false),
    accessMode:
      (patch.accessMode ?? base.accessMode) === 'expert' || (patch.accessMode ?? base.accessMode) === 'full'
        ? ((patch.accessMode ?? base.accessMode) as 'expert' | 'full')
        : 'project',
    allowUi: pickBool(patch.allowUi, base.allowUi ?? true),
    taskMode: normalizeTaskMode(patch.taskMode, base.taskMode),
    piTools: stringList(patch.piTools, base.piTools ?? ['read', 'grep', 'find', 'ls']),
    delegate: pickBool(patch.delegate, base.delegate),
    teamMembers: normalizeTeam(patch.teamMembers, base.teamMembers),
    maxSteps: clampInt(patch.maxSteps, 1, AGENT_MAX_STEPS, base.maxSteps),
    maxSeconds: clampInt(patch.maxSeconds, 0, AGENT_MAX_SECONDS, base.maxSeconds),
    followUpMode: (patch.followUpMode ?? base.followUpMode) === 'steer' ? 'steer' : 'queue',
    maxContextTokens: clampInt(patch.maxContextTokens, 4096, 1_000_000, base.maxContextTokens ?? 64_000),
    profiles: normalizeProfiles(patch.profiles, base.profiles),
    hiddenModels: stringList(patch.hiddenModels, base.hiddenModels ?? []),
    activeProfileId: pickText(patch.activeProfileId, base.activeProfileId),
    visionSchema: clampInt(patch.visionSchema, 0, 99, base.visionSchema ?? 2),
    limitSchema: clampInt(patch.limitSchema, 0, 99, 0),
    systemPrompt: typeof patch.systemPrompt === 'string' ? patch.systemPrompt : base.systemPrompt,
    promptTemplate: ['default', 'concise', 'detailed'].includes(String(patch.promptTemplate))
      ? (patch.promptTemplate as AgentConfig['promptTemplate'])
      : base.promptTemplate,
    memoryRead: pickBool(patch.memoryRead, base.memoryRead),
    memoryWrite: pickBool(patch.memoryWrite, base.memoryWrite),
    compaction: pickBool(patch.compaction, base.compaction),
    compactKeepRatio: numberIn(patch.compactKeepRatio, 0.05, 0.8, base.compactKeepRatio),
    compactReserveRatio: numberIn(patch.compactReserveRatio, 0.05, 0.8, base.compactReserveRatio),
    enabledSkills: stringList(patch.enabledSkills, base.enabledSkills),
    allowedTools: stringList(patch.allowedTools, base.allowedTools),
    disabledTools: stringList(patch.disabledTools, base.disabledTools),
    approvalTools: stringList(patch.approvalTools, base.approvalTools),
    shellAllowlist: stringList(patch.shellAllowlist, base.shellAllowlist),
    capabilityGrants: {
      fsRead: stringList(patch.capabilityGrants?.fsRead, base.capabilityGrants?.fsRead ?? []).slice(0, 40),
      fsWrite: stringList(patch.capabilityGrants?.fsWrite, base.capabilityGrants?.fsWrite ?? []).slice(0, 40)
    },
    mcpServers: normalizeMcp(patch.mcpServers, base.mcpServers),
    traceEnabled: pickBool(patch.traceEnabled, base.traceEnabled),
    resumeSession: pickText(patch.resumeSession, base.resumeSession),
    planApproval: pickBool(patch.planApproval, base.planApproval),
    allowWeb: pickBool(patch.allowWeb, base.allowWeb ?? true),
    webSearchProvider: WEB_SEARCH_PROVIDERS.has(rawSearch)
      ? (rawSearch as AgentConfig['webSearchProvider'])
      : 'auto',
    webFetchProvider: rawFetch === 'jina' ? 'jina' : 'local',
    webSearchApiKey: pickText(patch.webSearchApiKey, base.webSearchApiKey ?? ''),
    webSearchBaseUrl: pickText(patch.webSearchBaseUrl, base.webSearchBaseUrl ?? ''),
    webAllowPrivateNetwork: pickBool(patch.webAllowPrivateNetwork, base.webAllowPrivateNetwork ?? true),
    subagentMaxDepth: clampInt(patch.subagentMaxDepth, 1, 3, base.subagentMaxDepth ?? 1),
    subagentMaxWidth: clampInt(patch.subagentMaxWidth, 1, 8, base.subagentMaxWidth ?? DELEGATE_WIDTH),
    subagentAllowModelSelect: pickBool(patch.subagentAllowModelSelect, base.subagentAllowModelSelect ?? false),
    subagentAllowedModels: stringList(patch.subagentAllowedModels, base.subagentAllowedModels ?? []),
    maxParallelTools: clampInt(patch.maxParallelTools, 1, 16, base.maxParallelTools ?? 8),
    memoryAutoDistill: pickBool(patch.memoryAutoDistill, base.memoryAutoDistill ?? true),
    memoryAutoDistillInterval: clampInt(patch.memoryAutoDistillInterval, 1, 50, base.memoryAutoDistillInterval ?? 5),
    fileReviewMode: pickBool(patch.fileReviewMode, base.fileReviewMode ?? true)
  }
  // 老配置可能把 profiles 留空；没有可选项时补回 DeepSeek 入口，
  // 但不替用户填 Key，也不强制关掉 demo。
  if (!result.profiles.length) result.profiles = [{ ...DEFAULT_AGENT_PROFILE }]
  if (!result.profiles.some((item) => item.id === result.activeProfileId)) {
    result.activeProfileId = result.profiles[0]?.id || ''
  }
  return result
}

export const TASK_MODES: AgentTaskMode[] = ['auto', 'doc', 'office', 'code', 'research', 'ui']

export const TASK_MODE_LABELS: Record<AgentTaskMode, string> = {
  auto: '自动',
  doc: '文档',
  office: '办公文件',
  code: '代码',
  research: '调研',
  ui: '界面'
}

function normalizeTaskMode(value: unknown, fallback: AgentTaskMode | undefined): AgentTaskMode {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return TASK_MODES.includes(text as AgentTaskMode) ? (text as AgentTaskMode) : fallback || 'auto'
}

/** 确定性规则路由：与 kernel 的 modes.detect_mode 保持同一优先级，避免 UI 显示与执行不一致。 */
export function detectTaskMode(task: string): AgentTaskMode {
  const text = task.trim().toLowerCase()
  if (!text) return 'auto'
  const uiWords = ['选项卡', '标签页', '标签', '侧栏', '侧边栏', '视图', '分栏', '预览模式', '打开文件', '切换到', '关闭']
  const codeWords = ['代码', '仓库', '函数', '报错', '异常', '编译', '测试', '依赖', '重构', 'bug', '调试', 'src/', '.ts', '.py', '.js', '.vue', '.java', '.go', '.rs', 'git ', 'npm ', 'pytest', 'html', 'css', 'javascript', 'typescript', '网页', '前端', '小游戏', 'canvas', 'react', '脚本']
  const officeWords = ['ppt', '幻灯片', '演示文稿', 'word', 'docx', 'excel', 'xlsx', '表格文件', '工作簿', '生成文档', '导出为']
  const researchWords = ['搜索', '搜一下', '查一下', '调研', '资料', '网页', '最新', '来源', '链接']
  const docWords = ['文档', '文章', '润色', '改写', '总结', '摘要', '错别字', '标题', '正文', '这一段', '全文']
  const has = (words: string[]): boolean => words.some((word) => text.includes(word))
  if (has(uiWords) && !has([...codeWords, ...officeWords])) return 'ui'
  if (has(officeWords)) return 'office'
  if (has(codeWords)) return 'code'
  if (has(researchWords)) return 'research'
  if (has(docWords)) return 'doc'
  return 'auto'
}

/** 只有用户明确说“覆盖/替换原文件”时才允许覆盖已有文件。 */
export function detectAllowOverwrite(task: string): boolean {
  return /(覆盖|替换原|在原\s*(文件|文档|ppt|excel|表格|工作簿)\s*上|overwrite|update the existing)/i.test(task)
}

/**
 * 组装 `python -m agent_kernel` 的参数。
 * 顺序固定，便于 E2E 脚本与单元测试断言；task 必须是最后一个位置参数。
 * dataDir / workspaceRoot 必须已经解析成绝对路径（空值在 bridge 里展开）。
 */
export function buildKernelArgs(
  config: AgentConfig,
  task: string,
  doc?: string,
  extraRoots: string[] = [],
  allowedFiles: string[] = [],
  conversationContext = '',
  attachmentContext = '',
  readRoots: string[] = [],
  imagePaths: string[] = [],
  memoryDir = '',
  hostUi = true,
  extraOptions?: {
    globalMemoryDir?: string
    webConfigPath?: string
    subagentModelsPath?: string
    writeRoots?: string[]
    /** 本对话锁定的技能；非空时覆盖全局 enabledSkills */
    skillsOverride?: string[]
    /** 宿主每轮状态（标签页、项目根、余额、记忆画像）；放在历史之后，避免打断前缀缓存 */
    hostState?: string
    /** 显式任务模式；auto 时宿主按任务文本路由 */
    taskMode?: AgentTaskMode
    /** 用户明确要求覆盖已有文件 */
    allowOverwrite?: boolean
    /** 本对话专家的特殊工具：追加到基础工具，不是白名单 */
    memberTools?: string[]
    /** 本对话临时授权的可写目录（提示条授权），只对本轮生效，不写全局配置 */
    writeGrants?: string[]
    /** 本对话命令白名单 + 仅本次命令授权，与全局 shellAllowlist 合并后下发 */
    shellGrants?: string[]
  }
): string[] {
  const args = [
    '-m',
    'agent_kernel',
    // 宿主只用两条协议：stdout 的 NDJSON 与 stdin 的 cancel / approve / ui_action_result
    '--events',
    '--control',
    '--stream',
    '--workspace',
    config.workspaceRoot
  ]
  if (hostUi && config.allowUi !== false) args.push('--host-ui')
  if (memoryDir.trim()) args.push('--memory-dir', memoryDir.trim())
  if (extraOptions?.globalMemoryDir?.trim()) {
    args.push('--global-memory-dir', extraOptions.globalMemoryDir.trim())
  }
  if ((config.teamMembers ?? []).some((m) => m.enabled)) {
    args.push('--team-json', `${config.dataDir}/team.json`)
  }
  // 项目挂载的其他目录：内核把每个根都当合法边界，写权限与主根一致
  for (const root of extraRoots) {
    if (root && root !== config.workspaceRoot) args.push('--workspace-extra', root)
  }
  // 分类项目：精确文件白名单，不把父目录整体放进来
  for (const file of allowedFiles) {
    if (file) args.push('--allow-file', file)
  }
  // 技能目录：工作区外只读放行，允许列目录、读正文与脚本，但不获得写权限
  for (const root of readRoots) {
    if (root) args.push('--allow-read-dir', root)
  }
  // 技能包目录额外授权改写：对话里能直接改/新建 SKILL.md，仍需工作模式放开写入
  for (const root of extraOptions?.writeRoots ?? []) {
    if (root) args.push('--allow-write-dir', root)
  }
  // 视觉输入：只传本地绝对路径，由内核在请求前读取并编码；不把 Base64 塞进命令行。
  for (const image of imagePaths) {
    if (image) args.push('--image', image)
  }
  args.push(
    '--data-dir',
    config.dataDir,
    '--max-steps',
    String(config.maxSteps),
    '--max-context-tokens',
    String(config.maxContextTokens ?? 64000)
  )
  // 模型接入：只在用户显式配置时才覆盖内核默认值，避免写死某家服务
  const profile = config.profiles.find((item) => item.id === config.activeProfileId)
  if (config.model) args.push('--model', config.model)
  if (config.baseUrl) args.push('--base-url', config.baseUrl)
  if (profile?.vendor) args.push('--provider', profile.vendor)
  if (config.demo) args.push('--demo')
  const temperature = profile?.temperature ?? 0
  const maxTokens = profile?.maxTokens ?? 0
  if (temperature > 0) args.push('--temperature', String(temperature))
  if (maxTokens > 0) args.push('--max-tokens', String(maxTokens))
  if ((profile?.reasoningEffort ?? 0) > 0) {
    args.push('--reasoning-effort', String(profile?.reasoningEffort), '--reasoning-vendor', profile?.vendor || 'custom')
  }
  if (profile?.headers.trim()) args.push('--headers-json', profile.headers)
  if (config.systemPrompt.trim()) args.push('--system-prompt', config.systemPrompt)
  args.push('--task-mode', extraOptions?.taskMode || config.taskMode || 'auto')
  if (extraOptions?.allowOverwrite) args.push('--allow-overwrite')
  if (config.promptTemplate !== 'default') args.push('--prompt-template', config.promptTemplate)
  if (!config.memoryRead) args.push('--no-memory-read')
  if (!config.memoryWrite) args.push('--no-memory-write')
  if (!config.compaction) args.push('--no-compaction')
  args.push('--compact-keep-ratio', String(config.compactKeepRatio))
  args.push('--compact-reserve-ratio', String(config.compactReserveRatio))
  const skillList = extraOptions?.skillsOverride?.length ? extraOptions.skillsOverride : config.enabledSkills
  // 专家工具 = 基础工具 + 特殊工具，不是收窄：
  // allowedTools 为空表示「全部基础工具」，不能被特殊工具覆盖成只有特殊工具。
  const specialTools = extraOptions?.memberTools ?? []
  const toolList = config.allowedTools.length
    ? [...new Set([...config.allowedTools, ...specialTools])]
    : []
  if (skillList.length) args.push('--skills', skillList.join(','))
  if (toolList.length) args.push('--allow-tools', toolList.join(','))
  if (config.disabledTools.length) args.push('--exclude-tools', config.disabledTools.join(','))
  if (config.approvalTools.length) args.push('--approval-tools', config.approvalTools.join(','))
  const shellList = [
    ...new Set(
      [...config.shellAllowlist, ...(extraOptions?.shellGrants ?? [])]
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean)
    )
  ]
  if (shellList.length) args.push('--shell-allow', shellList.join(','))
  // 逐项授权：只在用户显式加了范围时才传；范围本身由内核校验存在性与池上限
  for (const path of config.capabilityGrants?.fsRead ?? []) {
    if (path.trim()) args.push('--grant', `fs.read=${path.trim()}`)
  }
  for (const path of config.capabilityGrants?.fsWrite ?? []) {
    if (path.trim()) args.push('--grant', `fs.write=${path.trim()}`)
  }
  for (const path of extraOptions?.writeGrants ?? []) {
    if (path.trim()) args.push('--grant', `fs.write=${path.trim()}`)
  }
  if (config.mcpServers.some((item) => item.enabled)) args.push('--mcp-config', `${config.dataDir}/mcp.json`)
  if (config.traceEnabled) args.push('--trace-dir', `${config.dataDir}/traces`)
  else args.push('--no-trace')
  if (config.resumeSession) args.push('--resume', config.resumeSession)
  if (config.planApproval) args.push('--plan-approval')
  // 权限档位只走 --work-mode；full-access 是 work-mode 的取值，不再额外下发旧开关
  args.push('--work-mode', workModeOf(config))
  if (config.delegate) {
    args.push('--delegate', '--delegate-width', String(config.subagentMaxWidth ?? DELEGATE_WIDTH))
    if ((config.subagentMaxDepth ?? 1) > 1) {
      args.push('--delegate-depth', String(config.subagentMaxDepth))
    }
    if (extraOptions?.subagentModelsPath?.trim()) {
      args.push('--subagent-models-json', extraOptions.subagentModelsPath.trim())
    }
  }
  if ((config.maxParallelTools ?? 8) !== 8) {
    args.push('--max-parallel-tools', String(config.maxParallelTools))
  }
  if (config.allowWeb !== false) {
    args.push('--allow-web')
    if (extraOptions?.webConfigPath?.trim()) {
      args.push('--web-config', extraOptions.webConfigPath.trim())
    }
  }
  if (config.maxSeconds > 0) args.push('--max-seconds', String(config.maxSeconds))
  if (doc?.trim()) args.push('--doc-text', clipContextText(compactInlineImages(doc), DOC_MAX_CHARS, '文档'))
  if (conversationContext.trim()) {
    args.push('--conversation-context', clipContextText(compactInlineImages(conversationContext), 6000, '对话上下文'))
  }
  if (extraOptions?.hostState?.trim()) {
    args.push('--host-state', clipContextText(compactInlineImages(extraOptions.hostState), 12000, '宿主状态'))
  }
  if (attachmentContext.trim()) args.push('--attachment-text', attachmentContext.trim().slice(0, 8000))
  args.push(task)
  return args
}

const DOC_MAX_CHARS = 6000
export const DOC_IMAGE_LIMIT = 6
const DOC_IMAGE_MAX_BYTES = 8 * 1024 * 1024

export interface InlineImageData {
  alt: string
  mime: string
  base64: string
  bytes: number
}

/**
 * 把文档正文里的内嵌图片拆出来，交给视觉模型；返回的正文只保留短占位。
 * 必须和 compactInlineImages 共用“不吞后文”的边界：Base64 未闭合时不匹配。
 */
export function extractInlineImages(text: string): { text: string; images: InlineImageData[] } {
  if (!text || !/data:image\//i.test(text)) return { text, images: [] }
  const images: InlineImageData[] = []
  const take = (alt: string, mime: string, raw: string): string => {
    const base64 = raw.replace(/\s+/g, '')
    const bytes = Math.floor((base64.length * 3) / 4)
    if (images.length >= DOC_IMAGE_LIMIT || bytes > DOC_IMAGE_MAX_BYTES || !base64) {
      return `[内嵌图片未发送：${alt || 'image'}，约 ${Math.max(1, Math.round(bytes / 1024))} KB]`
    }
    images.push({ alt: alt || 'image', mime, base64, bytes })
    return `![${alt || 'image'}](inline-image-attached "内嵌图片已作为视觉输入")`
  }

  let out = text.replace(
    /!\[([^\]]*)\]\(\s*data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s_-]*?)\s*\)/gi,
    (_match, alt: string, mime: string, base64: string) => take(alt, mime, base64)
  )
  out = out.replace(/<img\b[^>]*>/gi, (match) => {
    if (!/data:image\//i.test(match)) return match
    const src = match.match(/\bsrc\s*=\s*["']data:(image\/[a-z0-9.+-]+);base64,([^"']+)["']/i)
    if (!src) return match
    const alt = match.match(/\balt\s*=\s*["']([^"']*)["']/i)?.[1] || 'image'
    return take(alt, src[1], src[2])
  })
  out = out.replace(
    /data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)/gi,
    (_match, mime: string, base64: string) => take('image', mime, base64)
  )
  return { text: out, images }
}

/**
 * 文本模型不读取图片像素，内嵌 Base64 却会按普通正文占用上下文预算。
 * 在进入任何截断之前先把 Data URI 换成短占位，保留 alt、类型和大致体积，
 * 避免一张截图把整篇文档顶掉；图片文件本身仍按路径登记，需要时可用工具读取。
 */
export function compactInlineImages(text: string): string {
  if (!text || !/data:image\//i.test(text)) return text
  const sizeNote = (sample: string): string => `${Math.max(1, Math.round(sample.length / 1024))} KB`
  return text
    .replace(/!\[([^\]]*)\]\(\s*data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s_-]*?\)/gi, (match, alt: string) => {
      return `![${alt || 'image'}](inline-image-omitted "内嵌图片已省略，约 ${sizeNote(match)}")`
    })
    .replace(/<img\b[^>]*\bsrc\s*=\s*["']data:image\/[^"'>]+["'][^>]*>/gi, (match) => {
      return `<img src="inline-image-omitted" alt="内嵌图片已省略" title="约 ${sizeNote(match)}" />`
    })
    .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, (match) => {
      return `[内嵌图片已省略：约 ${sizeNote(match)}]`
    })
}

/** 截断时留下明确标记，避免模型把“没送到”误判成“原文到此为止”。 */
function clipContextText(text: string, limit: number, label: string): string {
  const body = text.trim()
  if (body.length <= limit) return body
  const marker = `\n\n（${label}超过 ${limit} 字符，已截断；后续内容未随消息发送，需要时用工具读取完整文件，不要臆测）`
  return body.slice(0, Math.max(0, limit - marker.length)) + marker
}

/** 六档：只读 / 每次确认 / 工作区可写 / 项目内可写 / 跨项目授权 / 完全访问。 */
export function workModeOf(
  config: AgentConfig
): 'suggest' | 'ask-edit' | 'auto-edit' | 'full-auto' | 'expert' | 'full-access' {
  if (config.accessMode === 'full') return 'full-access'
  if (config.accessMode === 'expert') return 'expert'
  if (config.allowWrite && config.allowShell) return 'full-auto'
  if (config.allowWrite) return config.askBeforeWrite ? 'ask-edit' : 'auto-edit'
  return 'suggest'
}

/**
 * 解析一行 NDJSON。任何非对象、缺 event 字段、坏 JSON 都返回 null，
 * 由 bridge 转成一条可读的日志，绝不让整条流中断。
 */
export function parseEventLine(line: string): AgentEvent | null {
  const text = line.trim()
  if (!text) return null
  try {
    const value = JSON.parse(text) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const event = (value as Record<string, unknown>).event
    if (typeof event !== 'string' || !event) return null
    return value as AgentEvent
  } catch {
    return null
  }
}
