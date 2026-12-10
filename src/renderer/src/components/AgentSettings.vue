<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import AppIcon from './AppIcon.vue'
import researchAvatar from '../assets/team/research.jpg'
import reviewAvatar from '../assets/team/review.jpg'
import editAvatar from '../assets/team/edit.jpg'
import { settings, updateSettings } from '../store'
import type {
  AgentCapabilitySnapshot,
  AgentConfig,
  AgentMemoryCatalog,
  AgentMemoryEntry,
  AgentMemoryEntryPatch,
  AgentMemoryInjectionPreview,
  AgentMemoryItem,
  AgentMcpServer,
  AgentModelProfile,
  AgentSkill,
  AgentTeamMember,
  AgentToolInfo,
  AgentVendor,
  EcosystemSource
} from '../../../shared/types'
import { supportsImageInput } from '../../../shared/modelCapability'
import { lookupModelSpec } from '../../../shared/modelSpecs'

const props = defineProps<{
  config: AgentConfig
  projectId?: string | null
  /** 从对话里的「细粒度设置」进来时直接落在指定分组 */
  initialTab?: Tab
}>()
const emit = defineEmits<{ save: [config: AgentConfig] }>()

type Tab = 'model' | 'behavior' | 'runtime' | 'tools' | 'exts'
type ToolSection = 'builtin' | 'mcp'
type ContextSection = 'rules' | 'knowledge' | 'memory'
type PromptPane = 'custom' | 'default' | 'workspace'
type ExtTab = 'skills' | 'team'
type ModelSection = 'providers' | 'enable'
const tabs: Array<{ id: Tab; label: string }> = [
  { id: 'model', label: '模型' },
  { id: 'behavior', label: '规则与记忆' },
  { id: 'runtime', label: '运行与权限' },
  { id: 'tools', label: '工具' },
  { id: 'exts', label: '扩展' }
]
const toolSections: Array<{ id: ToolSection; label: string }> = [
  { id: 'builtin', label: '工具清单' },
  { id: 'mcp', label: 'MCP 服务器' }
]
/** 「组件」形态属于界面样式，已移到通用设置 → 外观 */
const tab = ref<Tab>(props.initialTab ?? 'model')
const toolSection = ref<ToolSection>('builtin')
const contextSection = ref<ContextSection>('rules')
const promptPane = ref<PromptPane>('custom')
const extTab = ref<ExtTab>('skills')
const modelSection = ref<ModelSection>('providers')
const form = reactive<AgentConfig>(JSON.parse(JSON.stringify(props.config)) as AgentConfig)
if (!Array.isArray(form.teamMembers)) form.teamMembers = []
if (!Array.isArray(form.hiddenModels)) form.hiddenModels = []
type RuntimeSection = 'kernel' | 'permissions' | 'loop' | 'team' | 'web' | 'behavior'
const runtimeSection = ref<RuntimeSection>('kernel')
watch(tab, (value) => {
  if (value === 'runtime') runtimeSection.value = 'kernel'
})

function recommendedContextBudget(): number {
  const profile = form.profiles.find((item) => item.id === form.activeProfileId)
  const spec = lookupModelSpec(profile?.vendor || '', profile?.model || form.model || '')
  const window = spec.model === '*' ? 128_000 : spec.contextWindow
  return Math.max(32_000, Math.min(256_000, Math.round(window * 0.6)))
}

function applyRecommendedContextBudget(): void {
  form.maxContextTokens = recommendedContextBudget()
}

const runtimeSections: Array<{ id: RuntimeSection; label: string }> = [
  { id: 'kernel', label: '内核与环境' },
  { id: 'permissions', label: '权限' },
  { id: 'loop', label: '循环' },
  { id: 'team', label: '子智能体' },
  { id: 'web', label: '网络' },
  { id: 'behavior', label: '行为与记录' }
]
const skills = ref<AgentSkill[]>([])
const tools = ref<AgentToolInfo[]>([])
const allTools = ref<AgentToolInfo[]>([])
const toolsLoading = ref(false)
const selectedToolCategory = ref<string>('all')
const toolSearch = ref<string>('')
const memories = ref<AgentMemoryItem[]>([])
const selectedMemory = ref('')
const memoryDraft = ref('')
const memoryCatalog = ref<{ global: AgentMemoryCatalog; project: AgentMemoryCatalog | null } | null>(null)
const memoryCatalogScope = ref<'global' | 'project'>('global')
const memoryCategoryFilter = ref('')
const memoryMigrating = ref(false)
const memoryEntryEditingId = ref('')
const memoryEntryBusyId = ref('')
const memoryEntryDraft = reactive<{
  title: string
  body: string
  category: string
  importance: 'high' | 'normal' | 'low'
  tags: string
}>({
  title: '',
  body: '',
  category: '',
  importance: 'normal',
  tags: ''
})
const memorySourceEntry = ref<{ id: string; text: string } | null>(null)
const memorySourceLoading = ref(false)
const memoryInjection = ref<{
  global?: AgentMemoryInjectionPreview
  project?: AgentMemoryInjectionPreview
} | null>(null)
const memoryInjectionOpen = ref(false)
const memoryInjectionLoading = ref(false)
const memoryInjectionError = ref('')
const memoryInjectionScopes = ['global', 'project'] as const
const globalProfile = ref('')
const projectProfiles = ref<Array<{ id: string; name: string; content: string }>>([])
const expandedProjectProfileId = ref<string>('')
const distilling = ref(false)
const projectInstructions = ref('')
const defaultPrompt = ref('')
const defaultPromptLoading = ref(false)
const defaultPromptError = ref('')
let defaultPromptRequest = 0
const status = ref('')
const busy = ref(false)
const editingSkill = ref('')
const skillDraft = ref('')
const skillQuery = ref('')
const skillSourceFilter = ref<string>('all')
const collapsedSkillGroups = ref<Set<string>>(new Set())
const selectedSkillPath = ref('')
const skillDirty = ref(false)
const skillDetailOpen = ref(false)
const skillEditing = ref(false)
const skillImportOpen = ref(false)
/** 新建技能会先落一个草稿目录；只有点保存才把它当正式技能，取消/返回会删除草稿。 */
const newSkillPath = ref('')
const newSkillName = ref('')
const selectedTeamKey = ref('')
const teamQuery = ref('')
const teamFilter = ref<'all' | 'builtin' | 'custom' | 'cli'>('all')
const builtinDetailId = ref('')
const teamImportOpen = ref(false)
const selectedMcpId = ref('')
const mcpImportOpen = ref(false)
const mcpTestResults = reactive<Record<string, { ok: boolean; message: string; tools: string[] }>>({})
const defaultWorkspacePath = ref('')
const defaultWorkspaceLoading = ref(false)
const ecosystemSources = ref<EcosystemSource[]>([])
const mcpPasteText = ref('')
const mcpPasteOpen = ref(false)
const teamPasteText = ref('')
const teamPasteOpen = ref(false)

if (form.allowWeb === undefined) form.allowWeb = true
if (!form.webSearchProvider) form.webSearchProvider = 'auto'
if (!form.webFetchProvider) form.webFetchProvider = 'local'
if (form.webSearchApiKey === undefined) form.webSearchApiKey = ''
if (form.webSearchBaseUrl === undefined) form.webSearchBaseUrl = ''
if (form.webAllowPrivateNetwork === undefined) form.webAllowPrivateNetwork = true
if (!form.subagentMaxDepth) form.subagentMaxDepth = 1
if (!form.subagentMaxWidth) form.subagentMaxWidth = 3
if (form.subagentAllowModelSelect === undefined) form.subagentAllowModelSelect = false
if (!Array.isArray(form.subagentAllowedModels)) form.subagentAllowedModels = []
if (!form.maxParallelTools) form.maxParallelTools = 8
if (form.memoryAutoDistill === undefined) form.memoryAutoDistill = true
if (!form.memoryAutoDistillInterval) form.memoryAutoDistillInterval = 5
if (form.fileReviewMode === undefined) form.fileReviewMode = true

function friendlyError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function id(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
}

/** 厂商与模型列表：模型名既可从 /models 拉取选择，也允许手填（不是每个兼容网关都实现列表接口） */
const AGENT_VENDORS = ref<AgentVendor[]>([])
const modelOptions = reactive<Record<string, string[]>>({})
const modelVision = reactive<Record<string, string[]>>({})
const modelNotice = ref('')
const MODEL_CACHE_PREFIX = 'mdpad.agent.models.'
const MODEL_VISION_CACHE_PREFIX = 'mdpad.agent.models.vision.'

/** 模型列表是发现结果，不是配置：按配置 id 缓存，重开设置不必再拉一次 */
function cachedModels(profileId: string): string[] {
  try {
    const raw = localStorage.getItem(`${MODEL_CACHE_PREFIX}${profileId}`)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string').slice(0, 300) : []
  } catch {
    return []
  }
}

function cachedVisionModels(profileId: string): string[] {
  try {
    const raw = localStorage.getItem(`${MODEL_VISION_CACHE_PREFIX}${profileId}`)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string').slice(0, 300) : []
  } catch {
    return []
  }
}

function cacheModels(profileId: string, models: string[], visionModels: string[] = []): void {
  modelOptions[profileId] = models
  modelVision[profileId] = visionModels
  try {
    localStorage.setItem(`${MODEL_CACHE_PREFIX}${profileId}`, JSON.stringify(models.slice(0, 300)))
    localStorage.setItem(`${MODEL_VISION_CACHE_PREFIX}${profileId}`, JSON.stringify(visionModels.slice(0, 300)))
  } catch {}
}

function forgetCachedModels(profileId: string): void {
  delete modelOptions[profileId]
  delete modelVision[profileId]
  try {
    localStorage.removeItem(`${MODEL_CACHE_PREFIX}${profileId}`)
    localStorage.removeItem(`${MODEL_VISION_CACHE_PREFIX}${profileId}`)
  } catch {}
}

type ModelPanel = 'detail' | 'vendors'
type VendorFilter = 'all' | 'domestic' | 'global' | 'custom'
const modelPanel = ref<ModelPanel>('detail')
const providerQuery = ref('')
const vendorQuery = ref('')
const vendorFilter = ref<VendorFilter>('all')
const vendorFilters: Array<{ id: VendorFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'domestic', label: '国内' },
  { id: 'global', label: '海外' },
  { id: 'custom', label: '自定义' }
]
const VENDOR_CATEGORY: Record<string, 'domestic' | 'global' | 'custom'> = {
  deepseek: 'domestic',
  moonshot: 'domestic',
  zhipu: 'domestic',
  dashscope: 'domestic',
  siliconflow: 'domestic',
  openai: 'global',
  openrouter: 'global',
  custom: 'custom'
}
const VENDOR_MARKS: Record<string, string> = {
  deepseek: 'DS',
  openai: 'AI',
  moonshot: 'KM',
  zhipu: 'GL',
  dashscope: 'QW',
  siliconflow: 'SF',
  openrouter: 'OR',
  custom: '＋'
}
const FALLBACK_VENDOR: AgentVendor = {
  id: 'custom',
  name: '自定义',
  baseUrl: '',
  listable: true,
  note: '自己填 Base URL 与模型名'
}

const galleryVendors = computed(() =>
  AGENT_VENDORS.value.length ? AGENT_VENDORS.value : [FALLBACK_VENDOR]
)

const filteredVendors = computed(() => {
  const keyword = vendorQuery.value.trim().toLowerCase()
  return galleryVendors.value.filter((vendor) => {
    if (vendorFilter.value !== 'all' && vendorCategoryOf(vendor.id) !== vendorFilter.value) return false
    if (!keyword) return true
    return [vendor.name, vendor.id, vendor.baseUrl, vendor.note || ''].some((value) =>
      value.toLowerCase().includes(keyword)
    )
  })
})

const displayTools = computed<AgentToolInfo[]>(() =>
  allTools.value.length ? allTools.value : tools.value
)

const TOOL_DOMAIN_LABELS: Record<string, string> = {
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

const TOOL_DOMAIN_ORDER = ['fs', 'shell', 'net', 'ui', 'memory', 'plan', 'agent', 'mcp', 'other']

const TOOL_PERMISSION_LABELS: Record<string, string> = {
  read: '只读',
  write: '可写',
  exec: '可执行',
  delegate: '可派发',
  state: '内核状态'
}

const groupedTools = computed(() => {
  const buckets = new Map<string, AgentToolInfo[]>()
  for (const tool of displayTools.value) {
    const key = tool.domain || (tool.source === 'mcp' ? 'mcp' : 'other')
    const list = buckets.get(key) ?? []
    list.push(tool)
    buckets.set(key, list)
  }
  return [...buckets.entries()]
    .sort((a, b) => {
      const ia = TOOL_DOMAIN_ORDER.indexOf(a[0])
      const ib = TOOL_DOMAIN_ORDER.indexOf(b[0])
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
    })
    .map(([key, items]) => ({
      key,
      label: TOOL_DOMAIN_LABELS[key] || key,
      items
    }))
})

function normalizeSearchText(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[_\-\/\\:.#|]+/g, ' ')
    .replace(/[^a-z0-9一-鿿\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function baseNameOf(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath
}

function toolMatchText(tool: AgentToolInfo): string {
  const domain = toolDomainOf(tool)
  return [
    tool.name,
    tool.title,
    tool.category,
    TOOL_DOMAIN_LABELS[domain] || domain,
    TOOL_PERMISSION_LABELS[tool.permission] || tool.permission,
    tool.source === 'mcp' ? 'MCP 外部服务' : '内置'
  ].map(normalizeSearchText).join(' ')
}

function toolStrongText(tool: AgentToolInfo): string {
  return [toolMatchText(tool), tool.summary].map(normalizeSearchText).join(' ')
}

function toolWeakText(tool: AgentToolInfo): string {
  return [tool.description, tool.boundaries].map(normalizeSearchText).join(' ')
}

function toolMatchesQuery(tool: AgentToolInfo, tokens: string[]): boolean {
  if (!tokens.length) return true
  const matchText = toolMatchText(tool)
  return tokens.every((token) => matchText.includes(token))
}

function toolSearchScore(tool: AgentToolInfo, tokens: string[]): number {
  const title = normalizeSearchText(tool.title || tool.name)
  const name = normalizeSearchText(tool.name)
  const summary = normalizeSearchText(tool.summary)
  const strong = toolStrongText(tool)
  const weak = toolWeakText(tool)
  let score = 0
  for (const token of tokens) {
    if (title.includes(token)) score += 4
    if (name.includes(token)) score += 3
    if (summary.includes(token)) score += 2
    if (strong.includes(token)) score += 1.5
    if (weak.includes(token)) score += 0.5
  }
  return score
}

const filteredToolList = computed(() => {
  const tokens = normalizeSearchText(toolSearch.value).split(' ').filter(Boolean)
  const domainOrder = (tool: AgentToolInfo): number => {
    const index = TOOL_DOMAIN_ORDER.indexOf(tool.domain || (tool.source === 'mcp' ? 'mcp' : 'other'))
    return index < 0 ? 99 : index
  }
  return displayTools.value
    .filter((tool) => {
      const domain = tool.domain || (tool.source === 'mcp' ? 'mcp' : 'other')
      if (selectedToolCategory.value !== 'all' && domain !== selectedToolCategory.value) return false
      return toolMatchesQuery(tool, tokens)
    })
    .sort((a, b) => {
      const byScore = toolSearchScore(b, tokens) - toolSearchScore(a, tokens)
      if (byScore !== 0) return byScore
      const byDomain = domainOrder(a) - domainOrder(b)
      if (byDomain !== 0) return byDomain
      return (a.title || a.name).localeCompare(b.title || b.name, 'zh-CN')
    })
})

const toolDetailKey = ref('')
const toolDetailOpen = computed({
  get: () => Boolean(toolDetailKey.value),
  set: (open: boolean) => {
    if (!open) toolDetailKey.value = ''
  }
})
const toolDetail = computed<AgentToolInfo | null>(() => {
  if (!toolDetailKey.value) return null
  return displayTools.value.find((tool) => `${tool.name}-${tool.source}` === toolDetailKey.value) || null
})
const toolDetailParamRows = computed(() => (toolDetail.value ? toolParamRows(toolDetail.value) : []))
const toolDetailRequiredCount = computed(() => toolDetailParamRows.value.filter((row) => row.required).length)

function openToolDetail(tool: AgentToolInfo): void {
  toolDetailKey.value = `${tool.name}-${tool.source}`
}

function toolDomainOf(tool: AgentToolInfo): string {
  return tool.domain || (tool.source === 'mcp' ? 'mcp' : 'other')
}

function toolDomainLabel(tool: AgentToolInfo): string {
  const domain = toolDomainOf(tool)
  return TOOL_DOMAIN_LABELS[domain] || domain
}

function toolPermissionLabel(tool: AgentToolInfo): string {
  return TOOL_PERMISSION_LABELS[tool.permission] || tool.permission || '未标注'
}

function toolIconName(tool: AgentToolInfo): 'folder' | 'tool' | 'zap' | 'external' | 'layers' | 'archive' | 'list' | 'spark' {
  switch (toolDomainOf(tool)) {
    case 'fs':
      return 'folder'
    case 'shell':
      return 'zap'
    case 'net':
      return 'external'
    case 'ui':
      return 'layers'
    case 'memory':
      return 'archive'
    case 'plan':
      return 'list'
    case 'agent':
      return 'spark'
    case 'mcp':
      return 'tool'
    default:
      return 'tool'
  }
}


const enabledToolCount = computed(() => filteredToolList.value.filter((tool) => tool.enabled).length)

function toolParamRows(tool: AgentToolInfo): Array<{ name: string; type: string; required: boolean; description: string }> {
  const schema = tool.parameters as {
    properties?: Record<string, { type?: string; description?: string }>
    required?: string[]
  }
  const propsMap = schema?.properties || {}
  const req = new Set(Array.isArray(schema?.required) ? schema.required : [])
  return Object.entries(propsMap).map(([name, def]) => ({
    name,
    type: def?.type || 'any',
    required: req.has(name),
    description: def?.description || ''
  }))
}

function toolRawJson(tool: AgentToolInfo): string {
  return JSON.stringify(
    {
      name: tool.name,
      title: tool.title,
      domain: tool.domain,
      permission: tool.permission,
      category: tool.category,
      source: tool.source,
      modelDescription: tool.description,
      parameters: tool.parameters
    },
    null,
    2
  )
}

function addTeamMember(selectNew = true, runner: 'builtin' | 'cli' = 'builtin'): void {
  const prefix = runner === 'cli' ? 'cli' : 'agent'
  const teamMembers = form.teamMembers!
  let idx = teamMembers.length + 1
  while (teamMembers.some((member) => member.id === `${prefix}-${idx}`)) idx += 1
  teamMembers.push({
    id: `${prefix}-${idx}`,
    name: runner === 'cli' ? `CLI 工人 ${idx}` : `专员 ${idx}`,
    description: runner === 'cli' ? '外部命令按任务载入，产出回传主控。' : '负责特定子任务（如资料调研、文档审校、格式整理）',
    systemPrompt: '你是团队中的专业子代理，请专注完成交代的任务并给出清晰结构化的结论。',
    tools: [],
    specialTools: [],
    baseTools: ['*'],
    mainAgentEligible: true,
    maxSteps: 8,
    enabled: true,
    role: '',
    skills: [],
    knowledge: [],
    acceptance: [],
    handoff: '',
    modes: ['dispatch', 'parallel'],
    runner,
    cliCommand: '',
    cliArgs: '',
    cliTimeoutS: 180
  })
  if (selectNew) void editTeamMember(teamMembers.length - 1)
}

function removeTeamMember(index: number): void {
  form.teamMembers?.splice(index, 1)
  if (form.teamMembers?.length) {
    selectedTeamKey.value = `custom:${Math.max(0, Math.min(index, form.teamMembers.length - 1))}`
  } else {
    selectedTeamKey.value = ''
  }
}

function closeTeamEditor(): void {
  selectedTeamKey.value = ''
}

async function editTeamMember(index: number): Promise<void> {
  selectedTeamKey.value = `custom:${index}`
  await nextTick()
  // 直接进团队页时工具清单可能还没拉过，授权选择页只能显示空壳。
  if (!displayTools.value.length) await loadTools()
  // 同理：技能清单未拉取时 03 节会是 0 个可选。
  if (!skills.value.length) await ensureSkills()
}

/** 技能清单只在部分入口加载；抽屉里要用就必须保证有数据。 */
function ensureSkills(): Promise<void> {
  return window.mdpad.agent
    .listSkills()
    .then((list) => {
      skills.value = list
    })
    .catch(() => {})
}

function toggleMemberTool(index: number, toolName: string): void {
  const member = form.teamMembers?.[index]
  if (!member) return
  if (!Array.isArray(member.tools)) member.tools = []
  const pos = member.tools.indexOf(toolName)
  if (pos >= 0) member.tools.splice(pos, 1)
  else member.tools.push(toolName)
}

/** 模型范围芯片上的 ×：只改 auto 模式下的可指定范围。 */
function toggleMemberModel(key: string): void {
  const member = selectedCustomMember.value
  if (!member) return
  if (!Array.isArray(member.modelPool)) member.modelPool = []
  const pos = member.modelPool.indexOf(key)
  if (pos >= 0) member.modelPool.splice(pos, 1)
  else member.modelPool.push(key)
}

const COLLAB_MODES = [
  { id: 'dispatch', label: '派发', desc: '接主智能体的一次性任务' },
  { id: 'serial', label: '串行', desc: '按顺序接续前一步产物' },
  { id: 'parallel', label: '并行', desc: '与其他成员同时开工' },
  { id: 'review', label: '评审', desc: '独立复核别人的产物' },
  { id: 'relay', label: '接力', desc: '产出交给下一个成员继续' },
  { id: 'escalate', label: '升级', desc: '越界时交回主智能体裁决' }
] as const

function toggleMemberMode(index: number, mode: string): void {
  const member = form.teamMembers?.[index]
  if (!member) return
  if (!Array.isArray(member.modes)) member.modes = []
  const pos = member.modes.indexOf(mode)
  if (pos >= 0) member.modes.splice(pos, 1)
  else member.modes.push(mode)
}

function setMemberLines(index: number, key: 'knowledge' | 'acceptance', raw: string): void {
  const member = form.teamMembers?.[index]
  if (!member) return
  member[key] = raw.split('\n').map((s) => s.trim()).filter(Boolean)
}

function toggleMemberSkill(index: number, name: string): void {
  const member = form.teamMembers?.[index]
  if (!member) return
  if (!Array.isArray(member.skills)) member.skills = []
  const pos = member.skills.indexOf(name)
  if (pos >= 0) member.skills.splice(pos, 1)
  else member.skills.push(name)
}

function memberPermSummary(member: AgentTeamMember): string {
  const preset = capability.value?.presetLabel || '工作区读写'
  const toolCount = member.tools?.length || 0
  return `继承父级授权池（${preset}）；基础工具自动可用，特殊工具追加 ${toolCount} 个，实际调用仍受运行与权限约束。`
}

const BUILTIN_TEAM_ROLES = [
  {
    id: 'research',
    name: '调研员',
    avatar: researchAvatar,
    description: '检索、阅读并归纳文件与资料证据，给出带路径与行号的结论，不改写文件。',
    tags: ['资料检索', '证据归纳', '引用溯源'],
    useCases: [
      '需要查清一个事实、文件位置或历史结论时，先让它找证据。',
      '需要带路径、行号的结论，不接受没有出处的回答。',
      '只读检查：可以把材料翻透，但不改任何文件。'
    ],
    modes: ['dispatch', 'serial', 'parallel'],
    tools: ['fs_list', 'fs_read', 'fs_search']
  },
  {
    id: 'review',
    name: '审阅员',
    avatar: reviewAvatar,
    description: '核查文档结构、逻辑漏洞、边界条件与一致性风险，按优先级列出问题。',
    tags: ['结构审查', '风险清单', '一致性'],
    useCases: [
      '文档、方案或报告交付前，做一轮结构与逻辑审查。',
      '代码改动后，按严重程度列出风险与遗漏，而不是直接改。',
      '需要独立验收视角时，让它和产出者分开工作。'
    ],
    modes: ['dispatch', 'review', 'serial'],
    tools: ['fs_list', 'fs_read', 'fs_search']
  },
  {
    id: 'edit',
    name: '局部编辑员',
    avatar: editAvatar,
    description: '先读后改，使用局部替换或写入完成子任务（需父智能体本身具备写权限）。',
    tags: ['局部改写', '批量替换', '落地写入'],
    useCases: [
      '修改点已经明确，让它按指定文件与位置做局部替换。',
      '批量改写多个文件，同时保留上下文与格式。',
      '需要子代理直接落文件时使用，父级必须已有写权限。'
    ],
    modes: ['serial', 'relay', 'review'],
    tools: ['fs_list', 'fs_read', 'fs_search', 'fs_edit', 'fs_write', 'doc_create', 'xlsx_create', 'pptx_create']
  }
]

const TEAM_TOOL_LABELS: Record<string, string> = {
  fs_list: '列目录',
  fs_read: '读文件',
  fs_search: '检索文件',
  fs_edit: '局部改写',
  fs_write: '写文件',
  doc_read: '读文档',
  doc_extract_images: '提取文档图片',
  doc_create: '生成 Word',
  xlsx_create: '生成 Excel',
  pptx_create: '生成 PPT',
  web_search: '网页搜索',
  web_fetch: '抓取网页',
  shell_run: '执行命令',
  memory_read: '读记忆',
  ui_list_tabs: '列标签页',
  ui_scroll_tabs: '滚动标签页',
  ui_open_file: '打开文件'
}

function teamToolLabel(tool: string): string {
  return TEAM_TOOL_LABELS[tool] || tool
}

function modeLabels(ids: readonly string[] | undefined): string[] {
  const labels: Array<string | undefined> = (ids || []).map(
    (id) => COLLAB_MODES.find((mode) => mode.id === id)?.label
  )
  return labels.filter((label): label is string => Boolean(label))
}

function teamModeLabels(member: AgentTeamMember): string[] {
  return modeLabels(member.modes)
}

const teamMembersList = computed(() => form.teamMembers || [])
const teamCustomCount = computed(() => teamMembersList.value.filter((m) => m.runner !== 'cli').length)
const teamCliCount = computed(() => teamMembersList.value.filter((m) => m.runner === 'cli').length)
const teamKeyword = computed(() => teamQuery.value.trim().toLowerCase())

const filteredTeamMembers = computed(() => {
  return teamMembersList.value
    .map((member, index) => ({ member, index }))
    .filter(({ member }) => {
      if (teamFilter.value === 'builtin') return false
      if (teamFilter.value === 'custom' && member.runner === 'cli') return false
      if (teamFilter.value === 'cli' && member.runner !== 'cli') return false
      if (!teamKeyword.value) return true
      return [member.name, member.id, member.description, member.role].some((value) =>
        String(value || '').toLowerCase().includes(teamKeyword.value)
      )
    })
})

const filteredBuiltinRoles = computed(() => {
  if (teamFilter.value === 'custom' || teamFilter.value === 'cli') return []
  return BUILTIN_TEAM_ROLES.filter((role) => {
    if (!teamKeyword.value) return true
    return [role.name, role.id, role.description, ...role.tags].some((value) =>
      String(value || '').toLowerCase().includes(teamKeyword.value)
    )
  })
})

const teamFilterOptions = computed(() => [
  { id: 'all' as const, label: '全部', count: BUILTIN_TEAM_ROLES.length + teamMembersList.value.length },
  { id: 'builtin' as const, label: '内置角色', count: BUILTIN_TEAM_ROLES.length },
  { id: 'custom' as const, label: '我的成员', count: teamCustomCount.value },
  { id: 'cli' as const, label: 'CLI 工人', count: teamCliCount.value }
])

const selectedBuiltinRole = computed(
  () => BUILTIN_TEAM_ROLES.find((role) => role.id === builtinDetailId.value) || null
)
const builtinDetailOpen = computed({
  get: () => Boolean(selectedBuiltinRole.value),
  set: (open: boolean) => {
    if (!open) builtinDetailId.value = ''
  }
})

function openBuiltinRole(roleId: string): void {
  builtinDetailId.value = roleId
}

function memberAvatar(member: AgentTeamMember): string {
  if (member.id.startsWith('research')) return researchAvatar
  if (member.id.startsWith('review')) return reviewAvatar
  if (member.id.startsWith('edit')) return editAvatar
  return ''
}

function memberInitial(member: AgentTeamMember): string {
  return (member.name || member.id || '员').slice(0, 1)
}

function duplicateBuiltinRole(roleId: string): void {
  const role = BUILTIN_TEAM_ROLES.find((r) => r.id === roleId)
  if (!role) return
  const teamMembers = form.teamMembers!
  const existingIds = new Set(teamMembers.map((member) => member.id))
  let id = `${role.id}-custom`
  let suffix = 2
  while (existingIds.has(id)) id = `${role.id}-custom-${suffix++}`
  teamMembers.push({
    id,
    name: `${role.name}（自定义）`,
    description: role.description,
    systemPrompt: `专注承担「${role.description}」职责，输出可直接引用的结构化中文结论。`,
    tools: [],
    specialTools: [],
    baseTools: ['*'],
    mainAgentEligible: true,
    maxSteps: 8,
    enabled: true,
    role: role.description.slice(0, 40),
    modes: ['dispatch', 'serial', 'review'],
    runner: 'builtin'
  })
  selectedTeamKey.value = `custom:${teamMembers.length - 1}`
  builtinDetailId.value = ''
  void editTeamMember(teamMembers.length - 1)
}

function setMemberRunner(member: AgentTeamMember, runner: 'builtin' | 'cli'): void {
  member.runner = runner
  // 通用 cli-main 已接通：CLI 专家默认具备主代理资格，用户仍可在详情里关掉。
  member.mainAgentEligible = true
}

function applyCliPreset(index: number, preset: 'codex' | 'deepseek' | 'claude' | 'qoder' | 'pi'): void {
  const member = form.teamMembers?.[index]
  if (!member) return
  member.runner = 'cli'
  member.mainAgentEligible = true
  if (preset === 'codex') {
    member.cliCommand = 'codex'
    member.cliArgs = 'exec {task}'
    if (/^agent-\d+$/.test(member.id)) member.id = 'codex-worker'
    if (/^专员 \d+$/.test(member.name)) member.name = 'Codex CLI'
    if (!member.description || member.description.includes('负责特定子任务')) {
      member.description = '调用本机 Codex CLI 执行复杂代码分析或独立重构任务'
    }
  } else if (preset === 'deepseek') {
    member.cliCommand = 'dsh'
    member.cliArgs = 'run {task}'
    if (/^agent-\d+$/.test(member.id)) member.id = 'dsh-worker'
    if (/^专员 \d+$/.test(member.name)) member.name = 'DeepSeek Harness'
    if (!member.description || member.description.includes('负责特定子任务')) {
      member.description = '调用 DeepSeek Harness (dsh) 协同执行多步检索与分析任务'
    }
  } else if (preset === 'claude') {
    member.cliCommand = 'claude'
    member.cliArgs = '-p {task}'
    if (/^agent-\d+$/.test(member.id)) member.id = 'claude-worker'
    if (/^专员 \d+$/.test(member.name)) member.name = 'Claude Code CLI'
  } else if (preset === 'qoder') {
    member.cliCommand = 'qoder'
    member.cliArgs = '{task}'
    if (/^agent-\d+$/.test(member.id)) member.id = 'qoder-worker'
    if (/^专员 \d+$/.test(member.name)) member.name = 'Qoder CLI'
  } else if (preset === 'pi') {
    member.cliCommand = 'pi'
    member.cliArgs = '--print {task}'
    if (/^agent-\d+$/.test(member.id)) member.id = 'pi-worker'
    if (/^专员 \d+$/.test(member.name)) member.name = 'Pi 专家'
    if (!member.description || member.description.includes('负责特定子任务')) {
      member.description = '可选外部 Pi CLI 专家：既可由 cli-main 当主代理，也可作为子代理接收自包含 brief'
    }
  }
}

const memoryScopeFilter = ref<'all' | 'project' | 'global'>('all')
const projectMemoryCount = computed(() => memories.value.filter((item) => (item.scope || 'global') === 'project').length)
const globalMemoryCount = computed(() => memories.value.filter((item) => (item.scope || 'global') === 'global').length)
const memoryEmptyText = computed(() => {
  if (memoryScopeFilter.value === 'project') return '当前工作区还没有项目内的溯源记录。'
  if (memoryScopeFilter.value === 'global') return '还没有全局范围的溯源记录。'
  return '还没有任何溯源记录。开启「记录任务溯源」并完成一次有效任务后，这里会出现原始记录。'
})
const filteredMemories = computed(() => {
  if (memoryScopeFilter.value === 'all') return memories.value
  return memories.value.filter((item) => (item.scope || 'global') === memoryScopeFilter.value)
})

const currentMemoryCatalog = computed<AgentMemoryCatalog | null>(() => {
  if (!memoryCatalog.value) return null
  if (memoryCatalogScope.value === 'project') return memoryCatalog.value.project
  return memoryCatalog.value.global
})
const memoryCatalogEntries = computed<AgentMemoryEntry[]>(() => {
  const catalog = currentMemoryCatalog.value
  if (!catalog) return []
  if (!memoryCategoryFilter.value) return catalog.entries
  return catalog.entries.filter((entry) => entry.category === memoryCategoryFilter.value)
})
const memoryCatalogHint = computed(() => {
  const catalog = currentMemoryCatalog.value
  if (!catalog) return '正在读取记忆目录…'
  if (!catalog.total) return '还没有记忆条目；可以先迁移旧画像，或在对话中让 AI 记住一条稳定事实。'
  if (!catalog.migrated) return `当前展示的是旧画像解析出的 ${catalog.total} 条虚拟条目，尚未落成 entries/*.md。`
  return `${catalog.categories.length} 个分类 · ${catalog.total} 条稳定条目 · 最近更新 ${catalog.updated || '未知'}`
})

const filteredProfiles = computed(() => {  const keyword = providerQuery.value.trim().toLowerCase()
  if (!keyword) return form.profiles
  return form.profiles.filter((profile) =>
    [profile.name, profile.vendor, profile.baseUrl, profile.model].some((value) =>
      value.toLowerCase().includes(keyword)
    )
  )
})

function vendorCategoryOf(vendorId: string): 'domestic' | 'global' | 'custom' {
  return VENDOR_CATEGORY[vendorId] || 'custom'
}

function vendorNameOf(vendorId: string): string {
  return vendorOf(vendorId)?.name || '自定义'
}

function vendorMark(vendorId: string): string {
  return VENDOR_MARKS[vendorId] || vendorNameOf(vendorId).slice(0, 2).toUpperCase()
}

function profileSubtitle(profile: AgentModelProfile): string {
  return `${vendorNameOf(profile.vendor)} · ${profile.model || '未选模型'}`
}

function uniqueProfileName(base: string): string {
  const name = base.trim() || '新供应商'
  const used = new Set(form.profiles.map((item) => item.name.trim()))
  if (!used.has(name)) return name
  let index = 2
  while (used.has(`${name} ${index}`)) index += 1
  return `${name} ${index}`
}

function blankProfile(vendorId = 'deepseek'): AgentModelProfile {
  const preset = vendorOf(vendorId)
  return {
    id: id('model'),
    name: uniqueProfileName(preset?.name || '新供应商'),
    vendor: vendorId,
    baseUrl: preset?.baseUrl || '',
    model: '',
    models: [],
    apiKey: '',
    temperature: 0,
    maxTokens: 0,
    reasoningEffort: 0,
    vision: supportsImageInput(vendorId, ''),
    headers: ''
  }
}

function activeProfile(): AgentModelProfile {
  let profile = form.profiles.find((item) => item.id === form.activeProfileId)
  if (!profile) {
    profile = form.profiles[0]
    if (profile) form.activeProfileId = profile.id
  }
  if (!profile) {
    const vendorId = form.baseUrl && !form.baseUrl.includes('api.deepseek.com') ? 'custom' : 'deepseek'
    profile = {
      ...blankProfile(vendorId),
      name: '当前模型',
      baseUrl: form.baseUrl,
      model: form.model,
      apiKey: form.apiKey
    }
    form.profiles.push(profile)
    form.activeProfileId = profile.id
  }
  return profile
}

const currentProfile = computed(() => activeProfile())

function vendorOf(id: string): AgentVendor | undefined {
  return AGENT_VENDORS.value.find((item) => item.id === id)
}

function selectProfile(profileId: string): void {
  form.activeProfileId = profileId
  modelPanel.value = 'detail'
  modelNotice.value = ''
  modelPickerOpen.value = false
  modelPickerSelection.value = []
}

/** 高级选项显式写回当前 profile，避免 computed 链上的 v-model 在保存回填时丢值。 */
function setProfileNumber(key: 'temperature' | 'maxTokens', event: Event): void {
  const raw = (event.target as HTMLInputElement).value.trim()
  const value = raw === '' ? 0 : Number(raw)
  activeProfile()[key] = Number.isFinite(value) ? value : 0
}

function setProfileHeaders(event: Event): void {
  activeProfile().headers = (event.target as HTMLTextAreaElement).value
}

function openVendorGallery(): void {
  modelPanel.value = 'vendors'
  vendorQuery.value = ''
  vendorFilter.value = 'all'
}

function addVendor(vendor: AgentVendor): void {
  const profile = blankProfile(vendor.id)
  profile.name = uniqueProfileName(vendor.name)
  profile.baseUrl = vendor.baseUrl
  form.profiles.push(profile)
  form.activeProfileId = profile.id
  modelPanel.value = 'detail'
  modelNotice.value = ''
}

function addProfile(): void {
  addVendor(vendorOf('deepseek') || FALLBACK_VENDOR)
}

/** 换厂商只覆盖地址，不覆盖已经填好的 Key 与模型名 */
function setVendor(vendorId: string): void {
  const profile = currentProfile.value
  profile.vendor = vendorId
  const preset = vendorOf(vendorId)
  if (preset && preset.baseUrl) profile.baseUrl = preset.baseUrl
  profile.vision = supportsImageInput(vendorId, profile.model)
  modelNotice.value = ''
}

async function refreshModels(): Promise<void> {
  const profile = JSON.parse(JSON.stringify(currentProfile.value)) as AgentModelProfile
  busy.value = true
  modelNotice.value = '正在拉取模型列表…'
  try {
    const result = await window.mdpad.agent.listModels(profile)
    if (result.ok) {
      const visionModels = Array.isArray(result.visionModels) ? result.visionModels : []
      // 请求可能跨厂商耗时；列表必须写回发起请求的那个配置，不能跟着当前选择跑
      cacheModels(profile.id, result.models, visionModels)
      // 拉取结果是“发现”，不是配置：只打开多选面板，等用户勾选后再加入。
      if (currentProfile.value.id === profile.id) {
        modelPickerSelection.value = []
        modelPickerOpen.value = true
        modelNotice.value = result.models.length
          ? '已获取模型列表，勾选后加入配置；加入不会自动启用。'
          : '接口没有返回模型，可关闭面板后手动输入模型名。'
      } else {
        modelNotice.value = `已更新「${profile.name}」的模型发现列表。`
      }
    } else {
      modelNotice.value = result.message
    }
  } catch (error) {
    modelNotice.value = friendlyError(error)
  } finally {
    busy.value = false
  }
}

const newModelName = ref('')
const modelPickerOpen = ref(false)
const modelPickerSelection = ref<string[]>([])

function discoveredModelList(profile: AgentModelProfile): string[] {
  return modelOptions[profile.id] ?? []
}

function isModelConfigured(profile: AgentModelProfile, name: string): boolean {
  return profileModelList(profile).includes(name)
}

function toggleDiscoveredModel(name: string): void {
  if (isModelConfigured(currentProfile.value, name)) return
  const selected = modelPickerSelection.value
  modelPickerSelection.value = selected.includes(name)
    ? selected.filter((item) => item !== name)
    : [...selected, name]
}

function selectAllDiscovered(): void {
  const profile = currentProfile.value
  modelPickerSelection.value = discoveredModelList(profile).filter(
    (name) => !isModelConfigured(profile, name)
  )
}

function addSelectedModels(): void {
  const profile = currentProfile.value
  const selected = modelPickerSelection.value.filter(
    (name) => name.trim() && !profileModelList(profile).includes(name)
  )
  if (!selected.length) {
    modelPickerOpen.value = false
    return
  }
  profile.models = [...profileModelList(profile), ...selected].slice(0, 80)
  if (!profile.model) {
    profile.model = selected[0]
    profile.vision = visionForModel(profile, selected[0])
  }
  modelNotice.value = '已加入所选模型；到「模型启用」打开后才会进入对话。'
  modelPickerSelection.value = []
  modelPickerOpen.value = false
}

/** 当前配置的模型库：已保存的 models + 发现缓存 + 当前选择，去重但绝不互相覆盖。 */
function profileModelList(profile: AgentModelProfile): string[] {
  const seen = new Set<string>()
  const list: string[] = []
  for (const name of [...(profile.models ?? []), profile.model]) {
    const clean = (name || '').trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    list.push(clean)
  }
  return list
}

function visionModelsFor(profile: AgentModelProfile): string[] {
  const cached = modelVision[profile.id]
  if (cached?.length) return cached
  return profile.visionModels ?? []
}

/** 先信 /models 的 input_modalities；列表里没有的手填模型才用名称兜底。 */
function visionForModel(profile: AgentModelProfile, name: string): boolean {
  const clean = (name || '').trim()
  if (!clean) return false
  const visionModels = visionModelsFor(profile)
  if (visionModels.includes(clean)) return true
  const listed = modelOptions[profile.id] ?? []
  // 只有拿到了明确的模型能力列表，才把“不在视觉列表里”判定为不支持；
  // 兼容网关不返回 modalities 时仍走名称兜底。
  if (visionModels.length && listed.includes(clean)) return false
  return supportsImageInput(profile.vendor, clean, visionModels)
}

function addModelName(name?: string): void {
  const clean = (name ?? newModelName.value).trim()
  if (!clean) return
  const profile = currentProfile.value
  const models = profileModelList(profile)
  if (!models.includes(clean)) profile.models = [...models, clean].slice(0, 80)
  else profile.models = models.slice(0, 80)
  if (!profile.model) {
    profile.model = clean
    profile.vision = visionForModel(profile, clean)
  }
  modelNotice.value = '已加入配置；要让它进入对话，请到「模型启用」打开。'
  newModelName.value = ''
}

function removeModelName(name: string): void {
  const profile = currentProfile.value
  profile.models = profileModelList(profile).filter((item) => item !== name)
  if (profile.model === name) {
    profile.model = profile.models[0] || ''
    profile.vision = visionForModel(profile, profile.model)
  }
}

function removeProfile(profileId: string): void {
  const index = form.profiles.findIndex((item) => item.id === profileId)
  if (index < 0) return
  form.profiles.splice(index, 1)
  forgetCachedModels(profileId)
  if (form.activeProfileId === profileId) form.activeProfileId = form.profiles[0]?.id || ''
  if (!form.profiles.length) addProfile()
  modelPanel.value = 'detail'
  modelNotice.value = ''
}

function removeCurrentProfile(): void {
  removeProfile(currentProfile.value.id)
}

async function testModel(): Promise<void> {
  busy.value = true
  status.value = '正在请求模型接口…'
  try {
    const result = await window.mdpad.agent.testModel(JSON.parse(JSON.stringify(activeProfile())) as AgentModelProfile)
    status.value = result.message
  } catch (error) {
    status.value = friendlyError(error)
  } finally {
    busy.value = false
  }
}

async function loadDefaultWorkspace(): Promise<void> {
  defaultWorkspaceLoading.value = true
  try {
    const scope = await window.mdpad.agent.resolveScope(null, null)
    defaultWorkspacePath.value = scope.workspace
    // 设置页不再留空：默认工作区直接显示真实路径，用户想改再点“选择”。
    if (!String(form.workspaceRoot || '').trim()) form.workspaceRoot = scope.workspace
  } catch {
    defaultWorkspacePath.value = ''
  } finally {
    defaultWorkspaceLoading.value = false
  }
}

function toggleActivityExpanded(value: boolean): void {
  void updateSettings({ aiActivityDefaultExpanded: value })
  status.value = value ? 'AI 对话默认展开思考、过程与工具' : 'AI 对话默认折叠思考、过程与工具'
}

async function loadAll(): Promise<void> {
  const results = await Promise.allSettled([
    window.mdpad.agent.listSkills(),
    window.mdpad.agent.readProjectInstructions(props.projectId),
    window.mdpad.agent.listVendors(),
    window.mdpad.agent.discoverEcosystem()
  ])
  if (results[0].status === 'fulfilled') skills.value = results[0].value
  if (results[1].status === 'fulfilled') projectInstructions.value = results[1].value
  if (results[2].status === 'fulfilled') AGENT_VENDORS.value = results[2].value
  if (results[3].status === 'fulfilled') ecosystemSources.value = results[3].value
  // 首次未配置时保留“缺少内核/工作区”的引导，不被辅助列表的查询错误覆盖。
  const failed = results.find((item) => item.status === 'rejected') as PromiseRejectedResult | undefined
  if (failed && !status.value) status.value = friendlyError(failed.reason)
}

let toolsTask: Promise<void> | null = null

/** 拉工具清单；并发调用共享同一次请求，避免“正在加载”时调用方被静默跳过。 */
function loadTools(_loadAll = false): Promise<void> {
  if (toolsTask) return toolsTask
  toolsTask = (async () => {
    toolsLoading.value = true
    busy.value = true
    try {
      await save(false)
      tools.value = await window.mdpad.agent.listTools()
      allTools.value = await window.mdpad.agent.listTools(true)
      status.value = `工具清单 ${allTools.value.length} 项；启用只影响候选清单，不改运行权限`
    } catch (error) {
      status.value = friendlyError(error)
    } finally {
      toolsLoading.value = false
      busy.value = false
    }
  })().finally(() => {
    toolsTask = null
  })
  return toolsTask
}

/** 进入智能体团队先补工具清单：授权选择页的数据源就是它，未拉取时会是空白。 */
function openTeamTab(): void {
  extTab.value = 'team'
  if (!displayTools.value.length) void loadTools()
  if (!skills.value.length) void ensureSkills()
}

async function loadMemory(): Promise<void> {
  try {
    const firstLoad = memoryCatalog.value === null
    const [list, gProf, projects, catalog] = await Promise.all([
      window.mdpad.agent.listMemory(props.projectId ?? null),
      window.mdpad.agent.readMemoryProfile('global', null),
      window.mdpad.agent.listProjects(),
      window.mdpad.agent.memoryCatalog(props.projectId ?? null).catch(() => null)
    ])
    memories.value = list
    globalProfile.value = gProf
    if (catalog) {
      memoryCatalog.value = catalog
      if (!catalog.project) memoryCatalogScope.value = 'global'
      else if (firstLoad) memoryCatalogScope.value = 'project'
      if (memoryCategoryFilter.value && !currentMemoryCatalog.value?.categories.some((item) => item.name === memoryCategoryFilter.value)) {
        memoryCategoryFilter.value = ''
      }
    }
    const loadedProfiles = await Promise.all(
      projects.map(async (p) => ({
        id: p.id,
        name: p.name,
        content: await window.mdpad.agent.readMemoryProfile('project', p.id).catch(() => '')
      }))
    )
    projectProfiles.value = loadedProfiles
    if (!selectedMemory.value && memories.value[0]) selectMemory(memories.value[0].path)
    if (memoryInjectionOpen.value) await loadMemoryInjection()
  } catch (error) {
    status.value = friendlyError(error)
  }
}

async function migrateMemoryToEntries(): Promise<void> {
  if (memoryMigrating.value) return
  memoryMigrating.value = true
  try {
    const scope = memoryCatalogScope.value
    const res = await window.mdpad.agent.migrateMemory(scope, props.projectId ?? null)
    status.value = res.message
    await loadMemory()
  } catch (error) {
    status.value = friendlyError(error)
  } finally {
    memoryMigrating.value = false
  }
}

function beginMemoryEdit(entry: AgentMemoryEntry): void {
  memoryEntryEditingId.value = entry.id
  memorySourceEntry.value = null
  memoryEntryDraft.title = entry.title
  memoryEntryDraft.body = entry.body
  memoryEntryDraft.category = entry.category
  memoryEntryDraft.importance =
    entry.importance === 'high' || entry.importance === 'low' ? entry.importance : 'normal'
  memoryEntryDraft.tags = (entry.tags || []).join('、')
}

function cancelMemoryEdit(): void {
  memoryEntryEditingId.value = ''
}

async function saveMemoryEdit(entry: AgentMemoryEntry): Promise<void> {
  if (memoryEntryBusyId.value) return
  memoryEntryBusyId.value = entry.id
  try {
    const tags = memoryEntryDraft.tags
      .split(/[,，、]/)
      .map((item) => item.trim())
      .filter(Boolean)
    const patch: AgentMemoryEntryPatch = {
      title: memoryEntryDraft.title.trim(),
      body: memoryEntryDraft.body.trim(),
      category: memoryEntryDraft.category,
      importance: memoryEntryDraft.importance,
      tags
    }
    const res = await window.mdpad.agent.updateMemoryEntry(
      memoryCatalogScope.value,
      entry.id,
      patch,
      props.projectId ?? null
    )
    status.value = res.message
    memoryEntryEditingId.value = ''
    await loadMemory()
  } catch (error) {
    status.value = friendlyError(error)
  } finally {
    memoryEntryBusyId.value = ''
  }
}

async function toggleMemoryArchive(entry: AgentMemoryEntry): Promise<void> {
  if (memoryEntryBusyId.value) return
  memoryEntryBusyId.value = entry.id
  try {
    const archived = entry.status !== 'archived'
    const res = await window.mdpad.agent.archiveMemoryEntry(
      memoryCatalogScope.value,
      entry.id,
      archived,
      props.projectId ?? null
    )
    status.value = res.message
    await loadMemory()
  } catch (error) {
    status.value = friendlyError(error)
  } finally {
    memoryEntryBusyId.value = ''
  }
}

async function deleteMemoryEntry(entry: AgentMemoryEntry): Promise<void> {
  if (memoryEntryBusyId.value) return
  if (!window.confirm(`永久删除记忆条目「${entry.title}」？\n\n删除不可恢复；如果只是不想再注入，请用“归档”。`)) return
  memoryEntryBusyId.value = entry.id
  try {
    const res = await window.mdpad.agent.deleteMemoryEntry(
      memoryCatalogScope.value,
      entry.id,
      props.projectId ?? null
    )
    status.value = res.message
    if (memoryEntryEditingId.value === entry.id) memoryEntryEditingId.value = ''
    await loadMemory()
  } catch (error) {
    status.value = friendlyError(error)
  } finally {
    memoryEntryBusyId.value = ''
  }
}

async function rebuildMemoryProfile(): Promise<void> {
  if (memoryEntryBusyId.value === '__profile__') return
  memoryEntryBusyId.value = '__profile__'
  try {
    const res = await window.mdpad.agent.rebuildMemoryProfile(
      memoryCatalogScope.value,
      props.projectId ?? null
    )
    status.value = res.message
    await loadMemory()
  } catch (error) {
    status.value = friendlyError(error)
  } finally {
    memoryEntryBusyId.value = ''
  }
}

async function viewMemorySource(entry: AgentMemoryEntry): Promise<void> {
  if (memorySourceEntry.value?.id === entry.id) {
    memorySourceEntry.value = null
    return
  }
  memorySourceLoading.value = true
  try {
    const text = await window.mdpad.agent.readMemoryEntry(
      memoryCatalogScope.value,
      entry.id,
      props.projectId ?? null
    )
    memorySourceEntry.value = { id: entry.id, text }
  } catch (error) {
    status.value = friendlyError(error)
  } finally {
    memorySourceLoading.value = false
  }
}

async function toggleMemoryInjection(): Promise<void> {
  if (memoryInjectionOpen.value) {
    memoryInjectionOpen.value = false
    return
  }
  memoryInjectionOpen.value = true
  if (memoryInjection.value || memoryInjectionLoading.value) return
  await loadMemoryInjection()
}

async function loadMemoryInjection(): Promise<void> {
  if (memoryInjectionLoading.value) return
  memoryInjectionLoading.value = true
  memoryInjectionError.value = ''
  try {
    memoryInjection.value = await window.mdpad.agent.memoryInjection('', props.projectId ?? null)
  } catch (error) {
    const message = friendlyError(error)
    memoryInjectionError.value = message
    status.value = message
  } finally {
    memoryInjectionLoading.value = false
  }
}

async function saveProfile(scope: 'global' | 'project', targetProjectId?: string): Promise<void> {
  try {
    if (scope === 'global') {
      await window.mdpad.agent.saveMemoryProfile('global', globalProfile.value, null)
      status.value = '全局长期画像已保存'
      return
    }
    const pid = targetProjectId || props.projectId || ''
    const item = projectProfiles.value.find((p) => p.id === pid)
    if (!item) return
    await window.mdpad.agent.saveMemoryProfile('project', item.content, pid)
    status.value = `项目「${item.name}」的知识画像已保存`
  } catch (error) {
    status.value = friendlyError(error)
  }
}

async function distillProfile(scope: 'global' | 'project', targetProjectId?: string): Promise<void> {
  if (distilling.value) return
  distilling.value = true
  status.value = `正在调用模型提炼${scope === 'global' ? '全局' : '项目'}记忆画像…`
  try {
    const pid = scope === 'project' ? (targetProjectId || props.projectId || null) : null
    const res = await window.mdpad.agent.distillMemories(scope, pid)
    status.value = res.message
    if (res.ok) await loadMemory()
    if (res.ok && typeof res.content === 'string') {
      if (scope === 'global') {
        globalProfile.value = res.content
      } else if (pid) {
        const item = projectProfiles.value.find((p) => p.id === pid)
        if (item) item.content = res.content
      }
    }
  } catch (error) {
    status.value = friendlyError(error)
  } finally {
    distilling.value = false
  }
}

function selectMemory(file: string): void {
  selectedMemory.value = file
  memoryDraft.value = memories.value.find((item) => item.path === file)?.content || ''
}

async function saveMemory(): Promise<void> {
  if (!selectedMemory.value) return
  await window.mdpad.agent.saveMemory(selectedMemory.value, memoryDraft.value)
  await loadMemory()
  status.value = '记忆已保存，下次检索会使用新内容'
}

async function deleteMemory(): Promise<void> {
  if (!selectedMemory.value) return
  await window.mdpad.agent.deleteMemory(selectedMemory.value)
  selectedMemory.value = ''
  memoryDraft.value = ''
  await loadMemory()
  status.value = '记忆已删除'
}

function skillEnabled(skill: AgentSkill): boolean {
  return form.enabledSkills.length === 0 || form.enabledSkills.includes(skill.name)
}

function toggleSkill(skill: AgentSkill): void {
  if (form.enabledSkills.length === 0) form.enabledSkills = skills.value.map((item) => item.name)
  const index = form.enabledSkills.indexOf(skill.name)
  if (index >= 0) form.enabledSkills.splice(index, 1)
  else form.enabledSkills.push(skill.name)
}

async function editSkill(skill: AgentSkill): Promise<void> {
  selectedSkillPath.value = skill.path
  editingSkill.value = skill.path
  skillDetailOpen.value = true
  skillEditing.value = false
  await nextTick()
  scrollSkillDetailToTop()
  skillDraft.value = await window.mdpad.agent.readSkill(skill.path)
  skillDirty.value = false
}

let listScrollTop = 0

function scrollSkillDetailToTop(): void {
  const body = document.querySelector<HTMLElement>('.ags-body')
  if (body) {
    listScrollTop = body.scrollTop
    body.scrollTo({ top: 0 })
  }
  const pane = document.querySelector<HTMLElement>('.skill-detail-scroll')
  if (pane) pane.scrollTop = 0
}

async function discardNewSkill(): Promise<boolean> {
  const skillPath = newSkillPath.value
  if (!skillPath) return true
  const name = newSkillName.value
  try {
    await window.mdpad.agent.deleteSkill(skillPath)
  } catch (error) {
    status.value = friendlyError(error)
    return false
  }
  newSkillPath.value = ''
  newSkillName.value = ''
  if (name) form.enabledSkills = form.enabledSkills.filter((item) => item !== name)
  skills.value = await window.mdpad.agent.listSkills()
  return true
}

async function closeSkillDetail(): Promise<void> {
  if (newSkillPath.value) {
    const discarded = await discardNewSkill()
    if (!discarded) return
    status.value = '已取消新建，草稿已删除'
  }
  skillDetailOpen.value = false
  selectedSkillPath.value = ''
  editingSkill.value = ''
  skillDraft.value = ''
  skillDirty.value = false
  skillEditing.value = false
  void nextTick(() => {
    document.querySelector<HTMLElement>('.ags-body')?.scrollTo({ top: listScrollTop })
  })
}

onBeforeUnmount(() => {
  // 关闭设置窗时不要把未保存的新建草稿留在技能目录里
  if (!newSkillPath.value) return
  const skillPath = newSkillPath.value
  newSkillPath.value = ''
  newSkillName.value = ''
  void window.mdpad.agent.deleteSkill(skillPath)
})

const skillOriginOptions = computed(() => {
  const counts = new Map<string, number>()
  for (const skill of skills.value) {
    if (skill.origin === 'local') continue
    const label = (skill.originLabel || '外部工具').replace(/\s*导入$/, '')
    counts.set(label, (counts.get(label) || 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label, count]) => ({ id: `ext:${label}`, label, count }))
})

const localSkillCount = computed(() => skills.value.filter((skill) => skill.origin === 'local').length)

function skillOriginMatches(skill: AgentSkill): boolean {
  const filter = skillSourceFilter.value
  if (filter === 'all') return true
  if (filter === 'local') return skill.origin === 'local'
  if (filter.startsWith('ext:')) return (skill.originLabel || '外部工具').replace(/\s*导入$/, '') === filter.slice(4)
  return true
}

const filteredSkills = computed(() => {
  const tokens = normalizeSearchText(skillQuery.value).split(' ').filter(Boolean)
  return skills.value.filter((s) => {
    if (!skillOriginMatches(s)) return false
    if (!tokens.length) return true
    const haystack = normalizeSearchText([
      s.name,
      s.title || '',
      s.description || '',
      s.zhTitle || '',
      s.zhSummary || '',
      s.originLabel || '',
      (s.scripts || []).join(' ')
    ].join(' '))
    return tokens.every((token) => haystack.includes(token))
  })
})

/** 按来源分段：本地在前，每个外部来源各自一组；默认展开，组头可单独收起。 */
const skillGroups = computed(() => {
  const groups: Array<{
    id: string
    label: string
    hint: string
    origin: string
    items: AgentSkill[]
    emptyText?: string
  }> = []
  const local = filteredSkills.value.filter((s) => s.origin === 'local')
  if (local.length || skillSourceFilter.value === 'local') {
    groups.push({
      id: 'local',
      label: 'MdPad 本地技能',
      hint: '在 MdPad 里新建或改过的技能',
      origin: 'local',
      items: local,
      emptyText: '还没有自建技能。点上方「新建」写一个，或用「导入」从别的工具搬一份进来。'
    })
  }
  const imported = filteredSkills.value.filter((s) => s.origin !== 'local')
  const byOrigin = new Map<string, AgentSkill[]>()
  for (const skill of imported) {
    const label = (skill.originLabel || '外部工具').replace(/\s*导入$/, '')
    const bucket = byOrigin.get(label) || []
    bucket.push(skill)
    byOrigin.set(label, bucket)
  }
  for (const [label, items] of byOrigin) {
    groups.push({
      id: `ext:${label}`,
      label: `${label} 导入`,
      hint: `复制到 MdPad 的副本 · 删除不影响 ${label} 原目录`,
      origin: items[0]?.origin || 'external',
      items
    })
  }
  return groups
})

function isSkillGroupCollapsed(id: string): boolean {
  return collapsedSkillGroups.value.has(id)
}

function toggleSkillGroup(id: string): void {
  const next = new Set(collapsedSkillGroups.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  collapsedSkillGroups.value = next
}

function skillDisplayTitle(skill: AgentSkill): string {
  return skill.zhTitle || skill.title || skill.name
}

function skillDisplaySummary(skill: AgentSkill): string {
  return skill.zhSummary || skill.description || '暂无说明，点击查看完整内容。'
}

type SkillCardIcon =
  | 'markdown' | 'layers' | 'shield' | 'zap' | 'monitor' | 'spark'
  | 'file' | 'external' | 'settings' | 'pencil' | 'clock' | 'image' | 'tool' | 'list' | 'message'

const SKILL_ICON_RULES: Array<[RegExp, SkillCardIcon]> = [
  [/\bagent\b|subagent|智能体|子智能体|coze|meeting|会议|协作/, 'spark'],
  [/canvas|看板|browser|浏览器|playwright|monitor/, 'monitor'],
  [/diagram|图表|流程图|visualize|可视化|drawio|mermaid|chart|架构图/, 'image'],
  [/skill|技能|migrate|迁移|sdk/, 'layers'],
  [/review|审查|security|安全|bugbot|\bpr\b|合并|养护|冲突|规则|rule/, 'shield'],
  [/automation|自动化|hook|钩子|loop|循环|goal|目标|onboard|引导/, 'zap'],
  [/repo|仓库|share|分享|origin|deploy|部署|vercel|url|网页|网站|fetch/, 'external'],
  [/writer|写作|content|排版|markdown|论文|paper|改写|文案/, 'pencil'],
  [/config|settings|配置|状态栏|statusline|cli-config|settings\.json/, 'settings'],
  [/shell|terminal|命令行|\bcli\b|\bcommand\b|脚本/, 'tool'],
  [/pdf|file|文档|document|附件/, 'file'],
  [/rename|会话|chat|message|命名/, 'message']
]

function skillIconPrimaryText(skill: AgentSkill): string {
  return [skill.title || '', skill.name, skill.zhTitle || ''].join(' ').toLowerCase()
}

function skillIconSecondaryText(skill: AgentSkill): string {
  return [skill.description || '', skill.zhSummary || '', (skill.scripts || []).join(' ')].join(' ').toLowerCase()
}

function matchSkillIcon(text: string): SkillCardIcon | null {
  for (const [pattern, icon] of SKILL_ICON_RULES) {
    if (pattern.test(text)) return icon
  }
  return null
}

/** 按技能用途选图标；标题/名称优先，描述只做兜底，避免说明词把图标带偏。 */
function skillCardIcon(skill: AgentSkill): SkillCardIcon {
  return matchSkillIcon(skillIconPrimaryText(skill))
    || matchSkillIcon(skillIconSecondaryText(skill))
    || (skill.kind === 'package' ? 'layers' : 'markdown')
}

function formatSkillBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`
}

const selectedSkill = computed<AgentSkill | null>(() => {
  const list = filteredSkills.value
  if (!list.length) return null
  return list.find((s) => s.path === selectedSkillPath.value) || list[0]
})

const editingSkillName = computed(() => baseNameOf(editingSkill.value))
const canAddSkillScript = computed(() => Boolean(selectedSkill.value && (selectedSkill.value.origin === 'local' || newSkillPath.value)))

const skillMd = new MarkdownIt({ html: false, linkify: true, breaks: true })

function stripSkillFrontmatter(src: string): string {
  const m = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(src)
  return m ? src.slice(m[0].length) : src
}

const skillReadHtml = computed<string>(() => {
  const body = stripSkillFrontmatter(skillDraft.value || '').trim()
  if (!body) return '<p class="skill-read-empty">暂无正文说明，点「编辑源码」补充 SKILL.md 内容。</p>'
  // 卡片头部已经给出中文标题，正文首行的同名 H1 只会重复一遍英文标题
  const withoutHeading = body.replace(/^#\s+[^\r\n]*\r?\n+/, '').trim()
  return skillMd.render(withoutHeading || body)
})

async function cancelSkillEdit(): Promise<void> {
  if (!editingSkill.value) return
  if (newSkillPath.value) {
    await closeSkillDetail()
    return
  }
  skillDraft.value = await window.mdpad.agent.readSkill(editingSkill.value)
  skillDirty.value = false
  skillEditing.value = false
}


const selectedCustomMemberIndex = computed(() => {
  if (!selectedTeamKey.value.startsWith('custom:')) return -1
  const idx = Number(selectedTeamKey.value.slice(7))
  if (!Number.isInteger(idx) || idx < 0 || idx >= (form.teamMembers?.length || 0)) return -1
  return idx
})

const selectedCustomMember = computed(() => {
  const idx = selectedCustomMemberIndex.value
  return idx >= 0 && form.teamMembers ? form.teamMembers[idx] : null
})

const teamEditorOpen = computed({
  get: () => selectedCustomMemberIndex.value >= 0,
  set: (open: boolean) => { if (!open) closeTeamEditor() }
})

const memberToolOptions = computed<AgentToolInfo[]>(() => {
  const order = (tool: AgentToolInfo): number => {
    const domain = tool.domain || (tool.source === 'mcp' ? 'mcp' : 'other')
    const index = TOOL_DOMAIN_ORDER.indexOf(domain)
    return index < 0 ? 99 : index
  }
  return displayTools.value.slice().sort((a, b) => order(a) - order(b) || (a.title || a.name).localeCompare(b.title || b.name, 'zh-CN'))
})

const unknownMemberTools = computed(() => {
  const member = selectedCustomMember.value
  if (!member) return []
  const known = new Set(memberToolOptions.value.map((tool) => tool.name))
  return (member.tools || []).filter((name) => !known.has(name))
})

/** 06 工具区只展示“已授权”的芯片，选择动作放到独立的选择页里。 */
const selectedMemberTools = computed(() => {
  const member = selectedCustomMember.value
  if (!member) return []
  const byName = new Map(memberToolOptions.value.map((tool) => [tool.name, tool]))
  return (member.tools || []).map((name) => {
    const tool = byName.get(name)
    return {
      name,
      title: tool ? tool.title || tool.name : name,
      domain: tool ? toolDomainLabel(tool) : '',
      known: Boolean(tool)
    }
  })
})

const selectedMemberSkills = computed(() => {
  const member = selectedCustomMember.value
  if (!member) return []
  const byName = new Map(skills.value.map((skill) => [skill.name, skill]))
  return (member.skills || []).map((name) => {
    const skill = byName.get(name)
    return {
      name,
      title: skill ? skill.zhTitle || skill.title || skill.name : name,
      known: Boolean(skill)
    }
  })
})

const selectedMemberModels = computed(() => {
  const member = selectedCustomMember.value
  if (!member) return []
  const byKey = new Map(allModelChoices.value.map((choice) => [choice.key, choice]))
  return (member.modelPool || []).map((key) => {
    const choice = byKey.get(key)
    return {
      key,
      title: choice ? choice.model : key,
      subtitle: choice ? choice.profileName : '',
      known: Boolean(choice)
    }
  })
})

type MemberPickerKind = 'tools' | 'skills' | 'models'
type PickerIcon = 'folder' | 'tool' | 'zap' | 'external' | 'layers' | 'archive' | 'list' | 'spark' | 'markdown' | 'file'

interface MemberPickerItem {
  id: string
  title: string
  summary: string
  tags: string[]
  icon: PickerIcon
  iconClass: 'tool-market-icon' | 'skill-card-icon'
  /** 厂商缩写；有值时替代图标，用字母章区分模型来源 */
  mark?: string
  group: string
  domain?: string
  skillKind?: 'prompt' | 'package'
  tool?: AgentToolInfo
  skill?: AgentSkill
}

const memberPickerOpen = ref(false)
const memberPickerKind = ref<MemberPickerKind>('tools')
const memberPickerDraft = ref<string[]>([])
const memberPickerQuery = ref('')
const memberPickerGroup = ref('all')

const MEMBER_PICKER_COPY: Record<MemberPickerKind, { title: string; noun: string; hint: string; empty: string }> = {
  tools: {
    title: '工具清单',
    noun: '工具',
    hint: '勾选后授权给',
    empty: '没有匹配的工具，换个关键词或能力域。'
  },
  skills: {
    title: '技能清单',
    noun: '技能',
    hint: '勾选后加入',
    empty: '没有匹配的技能，换个关键词或来源。'
  },
  models: {
    title: '模型清单',
    noun: '模型',
    hint: '勾选后允许主 Agent 为',
    empty: '没有已启用的模型。先到「模型启用」打开要用的模型。'
  }
}

const memberPickerCopy = computed(() => MEMBER_PICKER_COPY[memberPickerKind.value])

const memberPickerItems = computed<MemberPickerItem[]>(() => {
  if (memberPickerKind.value === 'tools') {
    return memberToolOptions.value.map((tool) => {
      const domain = tool.domain || (tool.source === 'mcp' ? 'mcp' : 'other')
      return {
        id: tool.name,
        title: tool.title || tool.name,
        summary: tool.summary || tool.description || tool.name,
        tags: [
          TOOL_DOMAIN_LABELS[domain] || domain,
          toolPermissionLabel(tool),
          tool.source === 'mcp' ? 'MCP' : '内置'
        ],
        icon: toolIconName(tool),
        iconClass: 'tool-market-icon',
        group: domain,
        domain,
        tool
      }
    })
  }
  if (memberPickerKind.value === 'skills') {
    return skills.value.map((skill) => ({
      id: skill.name,
      title: skill.zhTitle || skill.title || skill.name,
      summary: skill.zhSummary || skill.description || skill.name,
      tags: [
        (skill.originLabel || '本地创建').replace(/\s*导入$/, ''),
        skill.kind === 'package' ? '技能包' : '纯提示',
        ...(skill.scripts?.length ? [`${skill.scripts.length} 个脚本`] : [])
      ],
      icon: skill.kind === 'package' ? 'layers' : 'markdown',
      iconClass: 'skill-card-icon',
      group: skill.origin || 'local',
      skillKind: skill.kind === 'package' ? 'package' : 'prompt',
      skill
    }))
  }
  return allModelChoices.value.filter((choice) => isModelEnabled(choice.key)).map((choice) => {
    const vendorLabel = vendorNameOf(choice.vendor)
    const sameName = choice.profileName.trim().toLowerCase() === vendorLabel.trim().toLowerCase()
    const tags = [...new Set([vendorLabel, ...(sameName ? [] : [choice.profileName]), choice.vision ? '可读图' : '纯文本'])]
    return {
      id: choice.key,
      title: choice.model,
      summary: sameName ? `${vendorLabel} 模型` : `配置：${choice.profileName}`,
      tags,
      icon: 'zap' as PickerIcon,
      mark: vendorMark(choice.vendor),
      iconClass: 'tool-market-icon' as const,
      group: choice.vendor || 'other'
    }
  })
})

const memberPickerGroups = computed(() => {
  const counts = new Map<string, { label: string; count: number }>()
  for (const item of memberPickerItems.value) {
    const current = counts.get(item.group)
    if (current) current.count += 1
    else {
      let label = item.group
      if (memberPickerKind.value === 'tools') label = TOOL_DOMAIN_LABELS[item.group] || item.group
      else if (memberPickerKind.value === 'skills') {
        label = (skills.value.find((s) => (s.origin || 'local') === item.group)?.originLabel || '本地创建').replace(/\s*导入$/, '')
      } else label = vendorNameOf(item.group)
      counts.set(item.group, { label, count: 1 })
    }
  }
  const order = (key: string): number => {
    if (memberPickerKind.value === 'tools') {
      const index = TOOL_DOMAIN_ORDER.indexOf(key)
      return index < 0 ? 99 : index
    }
    return 0
  }
  return [...counts.entries()]
    .sort((a, b) => order(a[0]) - order(b[0]) || a[1].label.localeCompare(b[1].label, 'zh-CN'))
    .map(([key, value]) => ({ key, label: value.label, count: value.count }))
})

const memberPickerList = computed<MemberPickerItem[]>(() => {
  const tokens = normalizeSearchText(memberPickerQuery.value).split(' ').filter(Boolean)
  const matched = memberPickerItems.value.filter((item) => {
    if (memberPickerGroup.value !== 'all' && item.group !== memberPickerGroup.value) return false
    if (!tokens.length) return true
    const hay = normalizeSearchText([item.title, item.summary, item.id, ...item.tags].join(' '))
    return tokens.every((token) => hay.includes(token))
  })
  if (memberPickerKind.value !== 'tools' || !tokens.length) return matched
  return matched.slice().sort((a, b) => toolSearchScore(b.tool!, tokens) - toolSearchScore(a.tool!, tokens))
})

async function openMemberPicker(kind: MemberPickerKind): Promise<void> {
  const member = selectedCustomMember.value
  if (!member) return
  memberPickerKind.value = kind
  memberPickerGroup.value = 'all'
  memberPickerQuery.value = ''
  if (kind === 'tools') {
    memberPickerDraft.value = [...(member.tools || [])]
    // 选择页不能空着打开：先等当前请求，失败/为空再补一次。
    if (!displayTools.value.length) {
      await loadTools()
      if (!displayTools.value.length) await loadTools()
    }
  } else if (kind === 'skills') {
    memberPickerDraft.value = [...(member.skills || [])]
    if (!skills.value.length) await ensureSkills()
    if (!skills.value.length) await ensureSkills()
  } else {
    memberPickerDraft.value = [...(member.modelPool || [])]
  }
  memberPickerOpen.value = true
  closeMemberPickerDetail()
}

/** 选择页里的详情子视图：技能看 SKILL.md，工具看说明与参数 */
const memberPickerDetail = ref<MemberPickerItem | null>(null)
const memberPickerBody = ref('')
const memberPickerLoading = ref(false)
let memberPickerSeq = 0

function closeMemberPickerDetail(): void {
  memberPickerSeq += 1
  memberPickerDetail.value = null
  memberPickerBody.value = ''
  memberPickerLoading.value = false
}

async function openMemberPickerDetail(item: MemberPickerItem): Promise<void> {
  memberPickerDetail.value = item
  memberPickerBody.value = ''
  const skillPath = item.skill?.path
  if (!skillPath) return
  const seq = ++memberPickerSeq
  memberPickerLoading.value = true
  try {
    const text = await window.mdpad.agent.readSkill(skillPath)
    const body = typeof text === 'string' ? stripSkillFrontmatter(text) : ''
    if (seq === memberPickerSeq && memberPickerDetail.value?.id === item.id) memberPickerBody.value = body
  } catch {
    if (seq === memberPickerSeq) memberPickerBody.value = ''
  } finally {
    if (seq === memberPickerSeq) memberPickerLoading.value = false
  }
}

function memberPickerDetailRows(item: MemberPickerItem): Array<{ k: string; v: string }> {
  if (item.tool) {
    const rows: Array<{ k: string; v: string }> = [
      { k: '能力域', v: TOOL_DOMAIN_LABELS[item.group] || item.group },
      { k: '权限', v: toolPermissionLabel(item.tool) },
      { k: '来源', v: item.tool.source === 'mcp' ? 'MCP 服务器' : '内核内置' },
      { k: '名称', v: item.tool.name }
    ]
    if (item.tool.boundaries) rows.splice(2, 0, { k: '边界', v: item.tool.boundaries })
    return rows
  }
  if (item.skill) {
    const rows: Array<{ k: string; v: string }> = [
      { k: '来源', v: (item.skill.originLabel || '本地创建').replace(/\s*导入$/, '') },
      { k: '类型', v: item.skill.kind === 'package' ? '技能包' : '纯提示' },
      { k: '体积', v: `${Math.max(1, Math.round(item.skill.bytes / 1024))} KB` },
      { k: '目录', v: item.skill.path }
    ]
    if (item.skill.scripts?.length) rows.splice(2, 0, { k: '脚本', v: item.skill.scripts.join('、') })
    return rows
  }
  return []
}

function memberPickerParams(item: MemberPickerItem): string {
  return JSON.stringify(item.tool?.parameters ?? {}, null, 2)
}

function toggleMemberPickerItem(id: string): void {
  const pos = memberPickerDraft.value.indexOf(id)
  if (pos >= 0) memberPickerDraft.value.splice(pos, 1)
  else memberPickerDraft.value.push(id)
}

function pickerSelectAll(): void {
  const ids = memberPickerList.value.map((item) => item.id)
  memberPickerDraft.value = [...new Set([...memberPickerDraft.value, ...ids])]
}

function pickerClearAll(): void {
  memberPickerDraft.value = []
}

function commitMemberPicker(): void {
  const member = selectedCustomMember.value
  const kind = memberPickerKind.value
  if (member) {
    if (kind === 'tools') member.tools = [...memberPickerDraft.value]
    else if (kind === 'skills') member.skills = [...memberPickerDraft.value]
    else {
      member.modelPool = [...memberPickerDraft.value]
      member.modelMode = 'auto'
      member.modelKey = ''
    }
  }
  memberPickerOpen.value = false
  closeMemberPickerDetail()
}

/** 模型来源：老数据只有 modelKey，没有 modelMode 时按“有 key 即固定”兼容。 */
function memberModelMode(member: NonNullable<typeof selectedCustomMember.value>): 'inherit' | 'fixed' | 'auto' {
  if (member.modelMode === 'auto') return 'auto'
  if (member.modelMode === 'fixed') return 'fixed'
  return member.modelKey ? 'fixed' : 'inherit'
}

function setMemberModelMode(member: NonNullable<typeof selectedCustomMember.value>, mode: 'inherit' | 'fixed' | 'auto'): void {
  member.modelMode = mode
  if (mode !== 'fixed') member.modelKey = ''
  if (mode === 'fixed' && !member.modelKey) member.modelKey = enabledModelChoices.value[0]?.key || ''
}

const selectedMcpServer = computed(() => {
  if (!form.mcpServers.length) return null
  return form.mcpServers.find((s) => s.id === selectedMcpId.value) || form.mcpServers[0]
})

const ECO_CATALOG = [
  { id: 'codex', mark: 'CX', name: 'Codex' },
  { id: 'deepseek', mark: 'DS', name: 'DeepSeek Harness' },
  { id: 'claude', mark: 'CL', name: 'Claude Code' },
  { id: 'cursor', mark: 'CR', name: 'Cursor' },
  { id: 'doubao', mark: 'DB', name: '豆包 / Trae' }
]

function ecoMatches(kind: 'skills' | 'mcp' | 'team', ecoId: string): EcosystemSource[] {
  return ecosystemSources.value.filter((s) => {
    if (s.kind !== kind) return false
    if (ecoId === 'doubao') return s.ecosystem === 'doubao' || s.ecosystem === 'trae'
    if (ecoId === 'codex') return s.ecosystem === 'codex'
    return s.ecosystem === ecoId
  })
}

function ecoCatalog(kind: 'skills' | 'mcp' | 'team') {
  const matched = ECO_CATALOG.filter((e) => ecoMatches(kind, e.id).length > 0)
  const unmatched = ECO_CATALOG.filter((e) => ecoMatches(kind, e.id).length === 0)
  return { matched, unmatched }
}

async function refreshEcosystem(): Promise<void> {
  try {
    ecosystemSources.value = await window.mdpad.agent.discoverEcosystem()
    const matched = ecoCatalog('skills').matched
    status.value = matched.length
      ? `已扫描 ${ECO_CATALOG.length} 类主流工具，检测到 ${matched.length} 处技能源：${matched.map((item) => item.name).join('、')}`
      : `已扫描 ${ECO_CATALOG.length} 类主流工具，未检测到可导入技能源`
  } catch (error) {
    status.value = friendlyError(error)
  }
}

watch(
  [() => tab.value, () => toolSection.value, () => extTab.value, () => skills.value.length],
  () => {
    if (tab.value === 'tools' && toolSection.value === 'mcp' && form.mcpServers.length && !selectedMcpServer.value) {
      selectedMcpId.value = form.mcpServers[0].id
    }
    if (tab.value !== 'exts' || extTab.value !== 'skills') {
      if (skillDetailOpen.value && newSkillPath.value) void closeSkillDetail()
      else skillDetailOpen.value = false
      return
    }
  },
  { immediate: true }
)

async function saveSkill(): Promise<void> {
  if (!editingSkill.value) return
  try {
    await window.mdpad.agent.saveSkill(editingSkill.value, skillDraft.value)
    skills.value = await window.mdpad.agent.listSkills()
    newSkillPath.value = ''
    newSkillName.value = ''
    skillDirty.value = false
    skillEditing.value = false
    status.value = '技能已保存'
  } catch (error) {
    status.value = friendlyError(error)
  }
}

async function removeSkill(skill: AgentSkill): Promise<void> {
  const imported = skill.origin !== 'local'
  const origin = (skill.originLabel || '外部工具').replace(/\s*导入$/, '')
  const message = imported
    ? `移除技能「${skill.name}」？只会删除 MdPad 技能目录里的导入副本，不会改动 ${origin} 的原目录。`
    : `删除技能「${skill.name}」？会删除 MdPad 技能目录里的整个文件夹，无法撤销。`
  if (!window.confirm(message)) return
  try {
    await window.mdpad.agent.deleteSkill(skill.path)
    form.enabledSkills = form.enabledSkills.filter((name) => name !== skill.name)
    skills.value = await window.mdpad.agent.listSkills()
    if (newSkillPath.value === skill.path) {
      newSkillPath.value = ''
      newSkillName.value = ''
    }
    if (editingSkill.value === skill.path) {
      void closeSkillDetail()
    }
    status.value = `已删除技能 ${skill.name}`
  } catch (error) {
    status.value = friendlyError(error)
  }
}

async function importSkill(): Promise<void> {
  const count = await window.mdpad.agent.importSkill()
  skills.value = await window.mdpad.agent.listSkills()
  status.value = count ? `已导入 ${count} 个单文件技能` : '未选择技能文件'
}

async function importSkillFolder(): Promise<void> {
  try {
    const count = await window.mdpad.agent.importSkillFolder()
    skills.value = await window.mdpad.agent.listSkills()
    status.value = count ? '已导入技能包目录（含 SKILL.md 与脚本资源）' : '未选择技能包目录'
  } catch (error) {
    status.value = friendlyError(error)
  }
}

async function createSkill(): Promise<void> {
  const file = await window.mdpad.agent.createSkill()
  skills.value = await window.mdpad.agent.listSkills()
  newSkillPath.value = file
  newSkillName.value = skills.value.find((skill) => skill.path === file)?.name || ''
  editingSkill.value = file
  selectedSkillPath.value = file
  skillDetailOpen.value = true
  skillEditing.value = true
  await nextTick()
  scrollSkillDetailToTop()
  skillDraft.value = await window.mdpad.agent.readSkill(file)
  status.value = '已创建技能草稿，保存后才生效；取消会丢弃'
}

async function addSkillScript(skill: AgentSkill): Promise<void> {
  try {
    const script = await window.mdpad.agent.addSkillScript(skill.path)
    skills.value = await window.mdpad.agent.listSkills()
    const next = skills.value.find((item) => item.path === skill.path) || skill
    selectedSkillPath.value = next.path
    editingSkill.value = script
    skillEditing.value = true
    skillDraft.value = await window.mdpad.agent.readSkill(script)
    skillDirty.value = false
    status.value = '已创建 scripts/main.py；修改脚本后点保存'
  } catch (error) {
    status.value = friendlyError(error)
  }
}

const allModelChoices = computed(() => {
  const out: Array<{
    key: string
    profileId: string
    profileName: string
    vendor: string
    model: string
    vision: boolean
  }> = []
  for (const prof of form.profiles) {
    const names = prof.models?.length ? prof.models : prof.model ? [prof.model] : []
    const visionNames = prof.visionModels?.length ? prof.visionModels : modelVision[prof.id] || []
    for (const modelName of names) {
      if (!modelName.trim()) continue
      out.push({
        key: `${prof.id}::${modelName}`,
        profileId: prof.id,
        profileName: prof.name || vendorNameOf(prof.vendor),
        vendor: prof.vendor,
        model: modelName,
        vision: Boolean(prof.vision) && (visionNames.includes(modelName) || visionNames.length === 0)
      })
    }
  }
  return out
})

function isModelEnabled(key: string): boolean {
  return !(form.hiddenModels || []).includes(key)
}

const enabledModelChoices = computed(() => allModelChoices.value.filter((choice) => isModelEnabled(choice.key)))

function setModelEnabled(key: string, enabled: boolean): void {
  const hiddenModels = form.hiddenModels!
  const hiddenIndex = hiddenModels.indexOf(key)
  if (enabled && hiddenIndex >= 0) hiddenModels.splice(hiddenIndex, 1)
  if (!enabled && hiddenIndex < 0) hiddenModels.push(key)

  const allowedModels = form.subagentAllowedModels!
  const allowedIndex = allowedModels.indexOf(key)
  if (enabled && allowedIndex < 0) allowedModels.push(key)
  if (!enabled && allowedIndex >= 0) allowedModels.splice(allowedIndex, 1)
}

function setAllModelsEnabled(enabled: boolean): void {
  const keys = allModelChoices.value.map((choice) => choice.key)
  form.hiddenModels = enabled ? [] : keys
  form.subagentAllowedModels = enabled ? keys : []
}

function syncModelEnableLists(): void {
  form.subagentAllowedModels = allModelChoices.value
    .filter((choice) => !(form.hiddenModels || []).includes(choice.key))
    .map((choice) => choice.key)
}

async function importEcoSkills(sourcePath?: string): Promise<void> {
  try {
    const res = await window.mdpad.agent.importEcosystemSkills(sourcePath)
    skills.value = await window.mdpad.agent.listSkills()
    status.value = res.message
  } catch (error) {
    status.value = friendlyError(error)
  }
}

async function importEcoMcp(input?: { filePath?: string; rawText?: string }): Promise<void> {
  try {
    const res = await window.mdpad.agent.importEcosystemMcp(input)
    if (res.servers.length) {
      const existingNames = new Set(form.mcpServers.map((s) => s.name))
      for (const s of res.servers) {
        if (!existingNames.has(s.name)) form.mcpServers.push(s)
      }
      mcpPasteText.value = ''
      mcpPasteOpen.value = false
    }
    status.value = res.message
  } catch (error) {
    status.value = friendlyError(error)
  }
}

async function importEcoTeam(input?: { filePath?: string; rawText?: string }): Promise<void> {
  try {
    const res = await window.mdpad.agent.importEcosystemTeam(input)
    if (res.members.length) {
      const teamMembers = form.teamMembers!
      const existingIds = new Set(teamMembers.map((m) => m.id))
      for (const m of res.members) {
        if (!existingIds.has(m.id)) teamMembers.push(m)
      }
      teamPasteText.value = ''
      teamPasteOpen.value = false
    }
    status.value = res.message
  } catch (error) {
    status.value = friendlyError(error)
  }
}

function clearCustomPrompt(): void {
  form.systemPrompt = ''
  status.value = '自定义追加内容已清空；内核默认提示词始终只读生效，保存后应用'
}

function resetPromptTemplate(): void {
  form.promptTemplate = 'default'
  status.value = '回答模板已恢复默认；保存后生效'
}

function toggleTool(tool: AgentToolInfo): void {
  const index = form.disabledTools.indexOf(tool.name)
  if (index >= 0) form.disabledTools.splice(index, 1)
  else form.disabledTools.push(tool.name)
  tool.enabled = index >= 0
}

function toggleToolApproval(tool: AgentToolInfo): void {
  const index = form.approvalTools.indexOf(tool.name)
  if (index >= 0) form.approvalTools.splice(index, 1)
  else form.approvalTools.push(tool.name)
}

function addMcp(): void {
  const nextId = id('mcp')
  form.mcpServers.push({ id: nextId, name: `服务器 ${form.mcpServers.length + 1}`, command: '', args: '', env: '', enabled: true })
  selectedMcpId.value = nextId
}

function removeMcp(server: AgentMcpServer): void {
  const idx = form.mcpServers.indexOf(server)
  if (idx >= 0) form.mcpServers.splice(idx, 1)
  selectedMcpId.value = form.mcpServers[Math.max(0, idx - 1)]?.id || form.mcpServers[0]?.id || ''
}

async function testMcp(server: AgentMcpServer): Promise<void> {
  busy.value = true
  status.value = `正在连接 ${server.name}…`
  try {
    const result = await window.mdpad.agent.testMcp(JSON.parse(JSON.stringify(server)) as AgentMcpServer)
    mcpTestResults[server.id] = result
    status.value = `${server.name}：${result.message}${result.tools.length ? ` · ${result.tools.join('、')}` : ''}`
  } catch (error) {
    const msg = friendlyError(error)
    mcpTestResults[server.id] = { ok: false, message: msg, tools: [] }
    status.value = msg
  } finally {
    busy.value = false
  }
}

async function saveProject(): Promise<void> {
  await window.mdpad.agent.saveProjectInstructions(projectInstructions.value, props.projectId)
  status.value = '工作区规则已保存到 AGENTS.md'
}

async function loadDefaultPrompt(): Promise<void> {
  const request = ++defaultPromptRequest
  defaultPromptLoading.value = true
  defaultPromptError.value = ''
  try {
    const text = await window.mdpad.agent.defaultPrompt(form.promptTemplate)
    if (request === defaultPromptRequest) defaultPrompt.value = text
  } catch (error) {
    if (request === defaultPromptRequest) defaultPromptError.value = friendlyError(error)
  } finally {
    if (request === defaultPromptRequest) defaultPromptLoading.value = false
  }
}

function setPromptPane(pane: PromptPane): void {
  promptPane.value = pane
  if (pane === 'default' && !defaultPrompt.value && !defaultPromptLoading.value) {
    void loadDefaultPrompt()
  }
}

async function copyDefaultPrompt(): Promise<void> {
  if (!defaultPrompt.value && !defaultPromptLoading.value) await loadDefaultPrompt()
  if (!defaultPrompt.value) return
  try {
    await navigator.clipboard.writeText(defaultPrompt.value)
    status.value = '内核默认提示词已复制'
  } catch {
    status.value = '复制失败，请手动选中文本复制'
  }
}

watch(
  () => form.promptTemplate,
  () => {
    defaultPrompt.value = ''
    defaultPromptError.value = ''
    if (promptPane.value === 'default') void loadDefaultPrompt()
  }
)

const CAPABILITY_PRESETS = [
  { id: 'read', label: 'L0 只读', desc: '只能读取' },
  { id: 'ask', label: 'L1 每次确认', desc: '每次写入都先确认' },
  { id: 'write', label: 'L2 工作区可写', desc: '工作区与已授权目录内直接写入' },
  {
    id: 'full',
    label: 'L4 项目内可写',
    desc: '项目内直接写入与执行，出项目再确认'
  },
  {
    id: 'expert',
    label: 'L5 跨项目授权',
    desc: '项目内放行；跨项目操作按风险判定'
  },
  {
    id: 'full-access',
    label: 'L6 完全访问',
    desc: '全盘与全部命令；敏感路径仍拒绝'
  }
] as const
const capability = ref<AgentCapabilitySnapshot | null>(null)
const capabilityError = ref('')
const capabilityLoading = ref(false)
const grantDraft = reactive<{ path: string }>({ path: '' })
const currentPreset = computed(() => {
  if (form.accessMode === 'full') return 'full-access'
  if (form.accessMode === 'expert') return 'expert'
  return form.allowShell ? 'full' : form.allowWrite ? (form.askBeforeWrite ? 'ask' : 'write') : 'read'
})

function presetActive(id: string): boolean {
  const actual = capability.value?.preset
  if (actual) {
    return (
      ({ L0: 'read', L1: 'ask', L2: 'write', L3: 'write', L4: 'full', L5: 'expert', L6: 'full-access' } as Record<
        string,
        string
      >)[actual] === id
    )
  }
  return currentPreset.value === id
}

let capabilitySeq = 0

async function loadCapabilities(): Promise<boolean> {
  const seq = ++capabilitySeq
  capabilityLoading.value = true
  capabilityError.value = ''
  try {
    const snapshot = await window.mdpad.agent.capabilities()
    if (seq !== capabilitySeq) return true
    capability.value = snapshot
    return true
  } catch (error) {
    if (seq !== capabilitySeq) return true
    capabilityError.value = friendlyError(error)
    return false
  } finally {
    if (seq === capabilitySeq) capabilityLoading.value = false
  }
}

function grantList(kind: 'read' | 'write'): string[] {
  if (!form.capabilityGrants) form.capabilityGrants = { fsRead: [], fsWrite: [] }
  return kind === 'read' ? form.capabilityGrants.fsRead : form.capabilityGrants.fsWrite
}

function grantSnapshot(): { fsRead: string[]; fsWrite: string[] } {
  return {
    fsRead: [...(form.capabilityGrants?.fsRead ?? [])],
    fsWrite: [...(form.capabilityGrants?.fsWrite ?? [])]
  }
}

/** 授权先落盘再拉矩阵；内核拒绝（路径不存在/越池）时回滚配置，避免坏路径拖垮后续运行 */
async function reloadAfterGrant(previous: { fsRead: string[]; fsWrite: string[] }, attempted = ''): Promise<void> {
  await save(false)
  if (await loadCapabilities()) return
  const message = capabilityError.value
  form.capabilityGrants = previous
  await save(false)
  await loadCapabilities()
  capabilityError.value = `授权未生效：${message}`
  if (attempted) grantDraft.path = attempted
}

/** 目录选择器：授权路径不用手敲，也不会因为少一个反斜杠就白跑一次内核 */
async function pickGrantDir(): Promise<void> {
  try {
    const dir = await window.mdpad.agent.pickDirectory()
    if (dir) grantDraft.path = dir
  } catch (error) {
    capabilityError.value = friendlyError(error)
  }
}

function addGrant(kind: 'read' | 'write'): void {
  const value = grantDraft.path.trim().replace(/[\\/]+$/, '')
  if (!value) return
  if (/^[a-zA-Z]:$/.test(value) || value === '/') {
    capabilityError.value = '不能把整个磁盘根目录作为授权范围，请指定具体目录'
    return
  }
  const list = grantList(kind)
  if (list.includes(value)) return
  const previous = grantSnapshot()
  list.push(value)
  grantDraft.path = ''
  void reloadAfterGrant(previous, value)
}

function removeGrant(kind: 'read' | 'write', target: string): void {
  const list = grantList(kind)
  const index = list.indexOf(target)
  if (index < 0) return
  const previous = grantSnapshot()
  list.splice(index, 1)
  void reloadAfterGrant(previous)
}

function capSource(source: string): string {
  return ({ default: '默认', grant: '逐项授权', project: '项目授权', conversation: '对话授权' } as Record<string, string>)[source] || source
}

function capDomainHint(id: string): string {
  if (id === 'shell') return '命令白名单在下方「额外命令白名单」里编辑；L4 预设会放开内核安全命令表。'
  if (id === 'memory') return '记忆的读写在下方「记忆」开关里控制，范围由内核按项目/全局分目录。'
  return ''
}

function setMode(value: string): void {
  form.accessMode = value === 'expert' ? 'expert' : value === 'full-access' ? 'full' : 'project'
  form.allowWrite = value !== 'read'
  form.allowShell = value === 'full' || value === 'expert' || value === 'full-access'
  form.askBeforeWrite = value === 'ask'
  void save(false).then(loadCapabilities)
}

function setList(key: 'allowedTools' | 'shellAllowlist', value: string): void {
  form[key] = value.split(',').map((item) => item.trim()).filter(Boolean)
}

async function pickDir(key: 'kernelRoot' | 'workspaceRoot' | 'dataDir'): Promise<void> {
  const dir = await window.mdpad.agent.pickDirectory()
  if (dir) form[key] = dir
}

async function probe(): Promise<void> {
  await save(false)
  const result = await window.mdpad.agent.probe()
  status.value = result.message
}

async function save(close = true): Promise<void> {
  const profile = activeProfile()
  form.baseUrl = profile.baseUrl
  form.model = profile.model
  form.apiKey = profile.apiKey
  syncModelEnableLists()
  try {
    const saved = await window.mdpad.agent.setConfig(JSON.parse(JSON.stringify(form)) as AgentConfig)
    Object.assign(form, saved)
    const savedProfile = saved.profiles.find((item) => item.id === saved.activeProfileId) || saved.profiles[0]
    const temperature = savedProfile?.temperature ?? 0
    const maxTokens = savedProfile?.maxTokens ?? 0
    status.value = `设置已保存：温度 ${temperature} · 最大输出 ${maxTokens > 0 ? maxTokens : '默认'} · 请求头 ${savedProfile?.headers.trim() ? '已配置' : '未配置'}`
    if (close) emit('save', saved)
  } catch (error) {
    status.value = friendlyError(error)
  }
}

onMounted(() => {
  activeProfile()
  for (const profile of form.profiles) {
    const cached = cachedModels(profile.id)
    if (cached.length) modelOptions[profile.id] = cached
    const cachedVision = cachedVisionModels(profile.id)
    if (cachedVision.length) modelVision[profile.id] = cachedVision
  }
  void loadAll()
  void loadMemory()
  void loadDefaultWorkspace()
})

// 设置窗是复用的：关闭再打开、外部写入 agent.json 后，表单必须重新对齐最新配置，
// 否则会拿上一次打开时的旧模型/路径覆盖用户刚保存的内容。
watch(
  () => props.config,
  (next) => {
    if (!next) return
    Object.assign(form, JSON.parse(JSON.stringify(next)) as AgentConfig)
    if (!Array.isArray(form.subagentAllowedModels)) form.subagentAllowedModels = []
    if (!Array.isArray(form.teamMembers)) form.teamMembers = []
    activeProfile()
    if (!String(form.workspaceRoot || '').trim()) {
      if (defaultWorkspacePath.value) form.workspaceRoot = defaultWorkspacePath.value
      else void loadDefaultWorkspace()
    }
  }
)
</script>

<template>
  <div class="ags" role="dialog" aria-label="AI 工作台">
    <nav class="ags-tabs" aria-label="配置分类">
      <button
        v-for="item in tabs"
        :key="item.id"
        type="button"
        :class="{ active: tab === item.id }"
        @click="tab = item.id; item.id === 'tools' && !tools.length && loadTools(); item.id === 'runtime' && loadCapabilities()"
      >
        {{ item.label }}
      </button>
    </nav>

    <main
      class="ags-body"
      :class="{
        'ags-body-fixed': tab === 'model' && modelSection === 'providers',
        'ags-body-lock': tab === 'exts' && extTab === 'skills' && skillDetailOpen
      }"
    >
      <section v-if="tab === 'model'" class="ags-section model-section">
        <div class="model-subnav" role="tablist" aria-label="模型页面分区">
          <button type="button" :class="{ active: modelSection === 'providers' }" @click="modelSection = 'providers'">供应商配置</button>
          <button type="button" :class="{ active: modelSection === 'enable' }" @click="modelSection = 'enable'">模型启用</button>
        </div>
        <div v-if="modelSection === 'providers'" class="model-shell">
          <aside class="provider-side">
            <div class="provider-side-head">
              <div class="provider-side-title">
                <strong>供应商</strong>
                <span class="provider-total">{{ form.profiles.length }}</span>
              </div>
              <button type="button" class="provider-add" @click="openVendorGallery">＋ 添加</button>
            </div>
            <div class="provider-search">
              <AppIcon name="search" :size="13" />
              <input v-model="providerQuery" type="text" placeholder="搜索供应商" />
            </div>
            <div class="provider-list">
              <button
                v-for="profile in filteredProfiles"
                :key="profile.id"
                type="button"
                class="provider-card"
                :class="{ active: profile.id === form.activeProfileId }"
                @click="selectProfile(profile.id)"
              >
                <span class="provider-mark" :data-vendor="profile.vendor">{{ vendorMark(profile.vendor) }}</span>
                <span class="provider-copy">
                  <span class="provider-name">{{ profile.name }}</span>
                  <span class="provider-sub">{{ profileSubtitle(profile) }}</span>
                </span>
                <span v-if="profile.id === form.activeProfileId" class="provider-current">当前</span>
              </button>
              <p v-if="!filteredProfiles.length" class="provider-empty">没有匹配的供应商</p>
            </div>
            <label class="provider-demo">
              <input v-model="form.demo" type="checkbox" />
              <span>演示模式</span>
              <small>不请求真实模型</small>
            </label>
          </aside>

          <div v-if="modelPanel === 'detail'" class="provider-detail">
            <div class="provider-detail-head">
              <div class="provider-title">
                <span class="provider-mark lg" :data-vendor="currentProfile.vendor">{{ vendorMark(currentProfile.vendor) }}</span>
                <div class="provider-title-copy">
                  <strong>{{ currentProfile.name || '未命名供应商' }}</strong>
                  <span>{{ profileSubtitle(currentProfile) }}</span>
                </div>
              </div>
              <div class="provider-head-actions">
                <button v-if="form.activeProfileId !== currentProfile.id" type="button" @click="selectProfile(currentProfile.id)">设为当前</button>
                <button type="button" class="danger" :disabled="busy" @click="removeCurrentProfile">删除</button>
              </div>
            </div>

            <div class="provider-detail-scroll">
              <div class="provider-form">
              <div class="ags-grid">
                <label>配置名称
                  <input v-model="currentProfile.name" class="ags-field" placeholder="例如 DeepSeek 主力" />
                </label>
                <label>厂商
                  <select :value="currentProfile.vendor" @change="setVendor(($event.target as HTMLSelectElement).value)">
                    <option v-for="vendor in galleryVendors" :key="vendor.id" :value="vendor.id">{{ vendor.name }}</option>
                  </select>
                </label>
              </div>

              <label>API Key
                <input
                  v-model="currentProfile.apiKey"
                  class="ags-field"
                  type="password"
                  placeholder="sk-…（仅本机保存）"
                  autocomplete="off"
                />
              </label>

              <label>请求地址
                <input v-model="currentProfile.baseUrl" class="ags-field" placeholder="Base URL（选厂商后自动填，自定义时手填）" />
              </label>

              <div class="model-block">
                <div class="model-block-head">
                  <div><strong>模型配置</strong><span>这里只保存候选模型；到「模型启用」打开的模型才会进入对话</span></div>
                  <button type="button" class="model-refresh" :disabled="busy || !currentProfile.baseUrl" @click="refreshModels">
                    {{ busy ? '拉取中…' : '获取模型列表' }}
                  </button>
                </div>

                <div v-if="modelPickerOpen" class="model-discovery">
                  <div class="model-discovery-head">
                    <div>
                      <strong>接口返回的模型</strong>
                      <span>勾选后加入配置，不会自动启用，也不会改变当前默认模型。</span>
                    </div>
                    <div class="model-discovery-actions">
                      <button type="button" @click="selectAllDiscovered">全选未配置</button>
                      <button type="button" @click="modelPickerOpen = false">关闭</button>
                    </div>
                  </div>
                  <div v-if="discoveredModelList(currentProfile).length" class="model-discovery-list">
                    <label
                      v-for="name in discoveredModelList(currentProfile)"
                      :key="name"
                      class="model-discovery-item"
                      :class="{ configured: isModelConfigured(currentProfile, name) }"
                    >
                      <input
                        type="checkbox"
                        :value="name"
                        :checked="modelPickerSelection.includes(name)"
                        :disabled="isModelConfigured(currentProfile, name)"
                        @change="toggleDiscoveredModel(name)"
                      />
                      <span class="model-discovery-name">{{ name }}</span>
                      <span v-if="isModelConfigured(currentProfile, name)" class="model-discovery-state">已配置</span>
                    </label>
                  </div>
                  <p v-else class="model-empty">接口没有返回模型，或当前地址不可达。可关闭后手动输入模型名。</p>
                  <div class="model-discovery-foot">
                    <span>{{ modelPickerSelection.length ? `已选 ${modelPickerSelection.length} 个` : '尚未选择模型' }}</span>
                    <div>
                      <button type="button" @click="modelPickerOpen = false">取消</button>
                      <button type="button" class="primary" :disabled="!modelPickerSelection.length" @click="addSelectedModels">加入配置</button>
                    </div>
                  </div>
                </div>

                <div v-if="profileModelList(currentProfile).length" class="model-config-list" role="list" aria-label="已配置模型">
                  <div v-for="name in profileModelList(currentProfile)" :key="name" class="model-config-row" role="listitem">
                    <span class="model-config-name">{{ name }}</span>
                    <button type="button" class="model-option-remove" title="从配置移除" @click="removeModelName(name)">移除</button>
                  </div>
                </div>
                <p v-else class="model-empty">还没有配置模型。先获取模型列表并多选加入，或在下方手动输入模型名。</p>

                <div class="model-add">
                  <input
                    v-model="newModelName"
                    class="ags-field"
                    placeholder="输入模型名，回车加入配置"
                    @keydown.enter.prevent="addModelName()"
                  />
                  <button type="button" :disabled="!newModelName.trim()" @click="addModelName()">加入配置</button>
                </div>

                <p v-if="modelNotice" class="model-notice">{{ modelNotice }}</p>

                <label class="provider-vision">
                  <input v-model="currentProfile.vision" type="checkbox" />
                  <span>默认模型接收图片</span>
                  <small>按所选模型的 input_modalities 自动判断；关闭后只登记路径，不发送像素</small>
                </label>
              </div>

              <details class="provider-advanced">
                <summary>高级选项</summary>
                <div class="ags-grid">
                  <label>温度（0–2，默认 0）<input :value="currentProfile.temperature" type="number" min="0" max="2" step="0.1" @input="setProfileNumber('temperature', $event)" /></label>
                  <label>最大输出 token（0 默认）<input :value="currentProfile.maxTokens" type="number" min="0" @input="setProfileNumber('maxTokens', $event)" /></label>
                </div>
                <label>自定义请求头
                  <textarea :value="currentProfile.headers" class="ags-area small" placeholder='JSON，例如 {"X-Provider":"custom"}' @input="setProfileHeaders($event)"></textarea>
                </label>
              </details>
            </div>

            <div class="provider-foot">
              <button type="button" :disabled="busy || form.demo" @click="testModel">测试连接</button>
              <span>{{ form.demo ? '演示模式下不会请求真实模型' : '会向当前请求地址发起一次最小对话请求' }}</span>
            </div>
            </div>
          </div>

          <div v-else class="vendor-gallery">
            <div class="vendor-gallery-head">
              <div><strong>添加供应商</strong><span>同一厂商可以添加多份配置；预设只填地址，Key 与模型由你决定。</span></div>
              <button type="button" @click="modelPanel = 'detail'">返回</button>
            </div>
            <div class="vendor-search">
              <AppIcon name="search" :size="13" />
              <input v-model="vendorQuery" type="text" placeholder="搜索厂商或请求地址" />
            </div>
            <div class="vendor-filters">
              <button
                v-for="filter in vendorFilters"
                :key="filter.id"
                type="button"
                :class="{ active: vendorFilter === filter.id }"
                @click="vendorFilter = filter.id"
              >{{ filter.label }}</button>
            </div>
            <div class="vendor-grid">
              <button
                v-for="vendor in filteredVendors"
                :key="vendor.id"
                type="button"
                class="vendor-card"
                @click="addVendor(vendor)"
              >
                <span class="provider-mark lg" :data-vendor="vendor.id">{{ vendorMark(vendor.id) }}</span>
                <span class="vendor-card-copy">
                  <strong>{{ vendor.name }}</strong>
                  <small :title="vendor.baseUrl || '手动填写 Base URL'">{{ vendor.baseUrl || '手动填写 Base URL' }}</small>
                </span>
                <span class="vendor-add">添加</span>
              </button>
              <p v-if="!filteredVendors.length" class="vendor-empty">没有匹配的厂商，换一个分类或关键词。</p>
            </div>
          </div>
        </div>

        <div v-else class="model-enable">
          <div class="ags-card model-enable-card">
            <div class="model-enable-head">
              <div>
                <strong>已配置模型</strong>
                <span>打开开关后才会进入对话；也作为专家可选的模型范围</span>
              </div>
              <div class="model-enable-bulk">
                <button type="button" @click="setAllModelsEnabled(true)">全部启用</button>
                <button type="button" @click="setAllModelsEnabled(false)">全部停用</button>
              </div>
            </div>
            <p class="ags-help">启用后，该模型会出现在输入框模型菜单，也允许主代理在派发子智能体时指定；关闭只影响入口，不删除供应商配置。</p>
            <div v-if="allModelChoices.length" class="model-matrix">
              <div class="model-matrix-head" aria-hidden="true">
                <span>模型</span>
                <span>启用</span>
              </div>
              <div v-for="choice in allModelChoices" :key="choice.key" class="model-matrix-row">
                <span class="model-matrix-name">
                  <b>{{ choice.model }}</b>
                  <small>{{ choice.profileName }}</small>
                </span>
                <label
                  class="model-matrix-switch"
                  :title="isModelEnabled(choice.key) ? '已启用：对话与子代理都可用' : '已关闭：不出现在对话模型菜单，也不授权给子代理'"
                >
                  <input
                    type="checkbox"
                    :checked="isModelEnabled(choice.key)"
                    :aria-label="`${choice.model} ${isModelEnabled(choice.key) ? '已启用' : '已关闭'}`"
                    @change="setModelEnabled(choice.key, ($event.target as HTMLInputElement).checked)"
                  />
                  <span aria-hidden="true"><i></i></span>
                </label>
              </div>
            </div>
            <p v-else class="ags-help">还没有已配置模型。先到“供应商配置”添加厂商与模型。</p>
          </div>
        </div>
      </section>

      <section v-if="tab === 'tools'" class="ags-section ext-tools">
        <div class="lab-topbar">
          <div class="ext-subnav" role="tablist" aria-label="工具页面分区">
            <button
              v-for="sec in toolSections"
              :key="sec.id"
              type="button"
              :class="{ active: toolSection === sec.id }"
              @click="toolSection = sec.id"
            >{{ sec.label }}</button>
          </div>
        </div>

        <div v-if="toolSection === 'builtin'" class="tool-catalog">
          <div class="tool-sticky-head">
          <div class="tool-hero">
            <div class="tool-hero-copy">
              <div class="tool-hero-title">
                <strong>工具清单</strong>
                <span>{{ displayTools.length }} 个可用</span>
              </div>
              <p>按能力域浏览内置工具与 MCP 工具。启用只决定是否进入候选清单，实际调用仍受「运行与权限」约束。</p>
            </div>
            <div class="tool-hero-tools">
              <label class="tool-search">
                <AppIcon name="search" :size="13" />
                <input v-model="toolSearch" placeholder="搜索工具、用途或分类…" />
              </label>
              <button type="button" class="tool-refresh" :disabled="busy" @click="loadTools(true)">
                <AppIcon name="refresh" :size="13" />{{ busy ? '加载中' : '刷新' }}
              </button>
            </div>
          </div>

          <div class="tool-filter-bar">
            <button type="button" :class="{ active: selectedToolCategory === 'all' }" @click="selectedToolCategory = 'all'">
              全部工具 <em>{{ displayTools.length }}</em>
            </button>
            <button
              v-for="group in groupedTools"
              :key="group.key"
              type="button"
              :class="{ active: selectedToolCategory === group.key }"
              @click="selectedToolCategory = group.key"
            >
              {{ group.label }} <em>{{ group.items.length }}</em>
            </button>
          </div>
          </div>

          <div class="tool-market-head">
            <span>{{ filteredToolList.length }} 个工具 · 已启用 {{ enabledToolCount }}</span>
            <span>点卡片看参数与调用边界</span>
          </div>

          <div v-if="filteredToolList.length" class="tool-market-grid">
            <article
              v-for="tool in filteredToolList"
              :key="`${tool.name}-${tool.source}`"
              class="tool-market-card"
              :class="{ off: !tool.enabled }"
              tabindex="0"
              role="button"
              @click="openToolDetail(tool)"
              @keydown.enter="openToolDetail(tool)"
              @keydown.space.prevent="openToolDetail(tool)"
            >
              <div class="tool-market-icon" :data-domain="toolDomainOf(tool)">
                <AppIcon :name="toolIconName(tool)" :size="20" :stroke-width="1.7" />
              </div>
              <div class="tool-market-body">
                <div class="tool-market-title-row">
                  <strong>{{ tool.title || tool.name }}</strong>
                  <span v-if="!tool.enabled" class="tool-market-badge is-off">已停用</span>
                </div>
                <p>{{ tool.summary || tool.description }}</p>
                <div class="tool-market-tags">
                  <span class="tool-market-tag is-domain" :data-domain="toolDomainOf(tool)">{{ toolDomainLabel(tool) }}</span>
                  <span class="tool-market-tag">{{ toolPermissionLabel(tool) }}</span>
                  <span class="tool-market-tag">{{ tool.source === 'mcp' ? 'MCP' : '内置' }}</span>
                  <span v-if="form.approvalTools.includes(tool.name)" class="tool-market-tag is-warn">需审批</span>
                </div>
              </div>
              <button
                type="button"
                class="tool-market-toggle"
                :class="{ on: tool.enabled }"
                :aria-pressed="tool.enabled"
                :title="tool.enabled ? '移出候选工具清单' : '加入候选工具清单'"
                @click.stop="toggleTool(tool)"
              >
                <AppIcon :name="tool.enabled ? 'check' : 'plus'" :size="12" />
                {{ tool.enabled ? '已启用' : '启用' }}
              </button>
            </article>
          </div>
          <div v-else class="tool-empty tool-empty-market">
            <div class="tool-empty-mark"><AppIcon name="search" :size="22" /></div>
            <div>
              <strong>没有匹配的工具</strong>
              <p>换一个关键词或分类；也可以清除筛选后重新浏览全部 {{ displayTools.length }} 个工具。</p>
            </div>
            <button type="button" @click="toolSearch = ''; selectedToolCategory = 'all'">清除搜索和筛选</button>
          </div>
        </div>

        <el-drawer
          v-model="toolDetailOpen"
          class="tool-detail-drawer"
          size="540px"
          :with-header="false"
          append-to-body
        >
          <div v-if="toolDetail" class="tool-detail-sheet">
            <div class="tool-detail-sheet-head">
              <div class="tool-detail-sheet-title">
                <div class="tool-market-icon is-large" :data-domain="toolDomainOf(toolDetail)">
                  <AppIcon :name="toolIconName(toolDetail)" :size="24" :stroke-width="1.7" />
                </div>
                <div>
                  <div class="tool-detail-name-line">
                    <strong>{{ toolDetail.title || toolDetail.name }}</strong>
                    <span class="tool-source-badge">{{ toolDetail.source === 'mcp' ? 'MCP 工具' : '内置工具' }}</span>
                  </div>
                  <p>{{ toolDomainLabel(toolDetail) }} · {{ toolPermissionLabel(toolDetail) }}</p>
                </div>
              </div>
              <button type="button" class="tool-drawer-close" title="关闭" @click="toolDetailOpen = false">
                <AppIcon name="close" :size="16" />
              </button>
            </div>

            <div class="tool-detail-enable-row">
              <label class="tool-enable-switch">
                <input type="checkbox" :checked="toolDetail.enabled" @change="toggleTool(toolDetail)" />
                <span>{{ toolDetail.enabled ? '已加入候选工具清单' : '已移出候选工具清单' }}</span>
              </label>
              <span class="tool-detail-enable-note">只影响模型可见工具，不等于授权</span>
            </div>

            <div class="tool-detail-facts">
              <div class="tool-detail-fact">
                <span>所需权限</span>
                <strong>{{ toolPermissionLabel(toolDetail) }}</strong>
              </div>
              <div class="tool-detail-fact">
                <span>分类</span>
                <strong>{{ toolDomainLabel(toolDetail) }}</strong>
              </div>
              <div class="tool-detail-fact" :class="{ 'is-warn': form.approvalTools.includes(toolDetail.name) }">
                <span>审批</span>
                <strong>{{ form.approvalTools.includes(toolDetail.name) ? '每次调用' : '未单独开启' }}</strong>
              </div>
            </div>

            <div class="tool-detail-block">
              <h4>能做什么</h4>
              <p>{{ toolDetail.description || toolDetail.summary }}</p>
            </div>

            <div v-if="toolDetail.boundaries" class="tool-detail-block">
              <h4>调用边界</h4>
              <p class="tool-detail-boundary">{{ toolDetail.boundaries }}</p>
            </div>

            <div class="tool-detail-block">
              <h4>调用前确认</h4>
              <label class="ags-check tool-approval">
                <input type="checkbox" :checked="form.approvalTools.includes(toolDetail.name)" @change="toggleToolApproval(toolDetail)" />
                <span>每次调用前弹窗确认</span>
              </label>
              <p class="tool-detail-model-desc">不改变工具权限，只增加一次确认步骤。</p>
            </div>

            <div class="tool-detail-block">
              <div class="tool-params-head">
                <h4>参数</h4>
                <span>{{ toolDetailParamRows.length }} 项 · {{ toolDetailRequiredCount ? `${toolDetailRequiredCount} 项必填` : '均可选' }}</span>
              </div>
              <table v-if="toolDetailParamRows.length" class="tool-param-table">
                <thead><tr><th>参数</th><th>必填</th><th>类型</th><th>说明</th></tr></thead>
                <tbody>
                  <tr v-for="row in toolDetailParamRows" :key="row.name">
                    <td><code>{{ row.name }}</code></td>
                    <td><span class="tool-req" :class="{ on: row.required }">{{ row.required ? '必填' : '可选' }}</span></td>
                    <td><code>{{ row.type }}</code></td>
                    <td>{{ row.description || '—' }}</td>
                  </tr>
                </tbody>
              </table>
              <p v-else class="tool-detail-model-desc">无参数，模型可直接调用。</p>
            </div>

            <details class="tool-raw">
              <summary>技术信息：内部代号、模型说明与 JSON Schema</summary>
              <pre>{{ toolRawJson(toolDetail) }}</pre>
            </details>
          </div>
        </el-drawer>

        <div v-if="toolSection === 'mcp'" class="lab-panel-col">
          <div class="lab-head-bar">
            <div class="lab-head-title">
              <strong>MCP 服务器</strong>
              <span>由内核统一拉起并注入工具清单；可直接从 Codex <code>config.toml</code>、Claude、Cursor、豆包/DeepSeek <code>mcp.json</code> 导入</span>
            </div>
            <div class="lab-head-actions">
              <button type="button" class="lab-eco-toggle" :class="{ active: mcpImportOpen }" @click="mcpImportOpen = !mcpImportOpen">
                ↓ 生态导入
              </button>
              <button type="button" class="primary-soft" @click="addMcp">＋ 新增服务器</button>
            </div>
          </div>

          <div v-if="mcpImportOpen || !form.mcpServers.length" class="eco-panel">
            <div class="eco-panel-head">
              <strong>从主流工具导入 MCP 配置</strong>
              <div class="eco-panel-acts">
                <button type="button" @click="refreshEcosystem">重新扫描本机</button>
                <button type="button" @click="importEcoMcp()">选择配置文件…</button>
                <button type="button" @click="mcpPasteOpen = !mcpPasteOpen">{{ mcpPasteOpen ? '收起粘贴' : '粘贴片段' }}</button>
              </div>
            </div>
            <div v-if="ecoCatalog('mcp').matched.length" class="eco-grid">
              <div v-for="eco in ecoCatalog('mcp').matched" :key="eco.id" class="eco-card">
                <span class="eco-mark" :data-eco="eco.id">{{ eco.mark }}</span>
                <div class="eco-copy">
                  <b>{{ eco.name }}</b>
                  <small>已发现配置文件</small>
                </div>
                <button
                  type="button"
                  class="eco-btn ready"
                  @click="importEcoMcp({ filePath: ecoMatches('mcp', eco.id)[0].path })"
                >一键导入</button>
              </div>
            </div>
            <p v-if="!ecoCatalog('mcp').matched.length" class="eco-empty-hint">
              未检测到 {{ ecoCatalog('mcp').unmatched.map((e) => e.name).join('、') || '其它工具' }} 的本地 MCP 配置，可点上方「选择配置文件…」手动导入。
            </p>
            <div v-if="mcpPasteOpen" class="eco-paste">
              <textarea v-model="mcpPasteText" class="ags-area small" placeholder='粘贴 {"mcpServers":{...}} 或 Codex [mcp_servers.xxx] 配置片段'></textarea>
              <button type="button" :disabled="!mcpPasteText.trim()" @click="importEcoMcp({ rawText: mcpPasteText })">解析并添加服务器</button>
            </div>
          </div>

          <div v-if="form.mcpServers.length" class="lab-shell">
            <aside class="lab-side">
              <div class="lab-list">
                <button
                  v-for="server in form.mcpServers"
                  :key="server.id"
                  type="button"
                  class="lab-item"
                  :class="{ active: selectedMcpServer?.id === server.id, off: !server.enabled }"
                  @click="selectedMcpId = server.id"
                >
                  <span class="lab-dot" :data-on="server.enabled ? 'true' : 'false'"></span>
                  <span class="lab-item-copy">
                    <b>{{ server.name || '未命名服务器' }}</b>
                    <small>{{ server.command ? `${server.command} ${server.args}`.trim() : '未填写命令' }}</small>
                  </span>
                </button>
              </div>
              <div class="lab-side-foot">
                <button type="button" class="lab-side-add" @click="addMcp">＋ 新增服务器</button>
              </div>
            </aside>

            <div v-if="selectedMcpServer" class="lab-detail">
              <div class="lab-detail-head">
                <div class="lab-detail-title">
                  <strong>{{ selectedMcpServer.name || '未命名服务器' }}</strong>
                  <span>stdio 子进程接入</span>
                </div>
                <div class="lab-detail-acts">
                  <label class="ags-check"><input v-model="selectedMcpServer.enabled" type="checkbox" /><span>启用</span></label>
                  <button type="button" class="danger" @click="removeMcp(selectedMcpServer)">删除</button>
                </div>
              </div>
              <div class="ags-grid">
                <label>服务器名称
                  <input v-model="selectedMcpServer.name" class="ags-field" placeholder="例如 context7" />
                </label>
                <label>启动命令
                  <input v-model="selectedMcpServer.command" class="ags-field" placeholder="例如 npx / uvx / python" />
                </label>
              </div>
              <label>启动参数
                <input v-model="selectedMcpServer.args" class="ags-field" placeholder="例如 -y @modelcontextprotocol/server-filesystem F:/docs" />
              </label>
              <label>环境变量（每行一个 KEY=VALUE）
                <textarea v-model="selectedMcpServer.env" class="ags-area small" placeholder="API_TOKEN=..."></textarea>
              </label>
              <div class="mcp-test-box">
                <div class="ags-row">
                  <button type="button" class="primary-soft" :disabled="busy || !selectedMcpServer.command" @click="testMcp(selectedMcpServer)">
                    {{ busy ? '连接探测中…' : '测试连接并发现工具' }}
                  </button>
                  <span v-if="mcpTestResults[selectedMcpServer.id]" class="mcp-test-msg" :class="{ ok: mcpTestResults[selectedMcpServer.id].ok }">
                    {{ mcpTestResults[selectedMcpServer.id].message }}
                  </span>
                </div>
                <div v-if="mcpTestResults[selectedMcpServer.id]?.tools.length" class="skill-scripts">
                  <code v-for="toolName in mcpTestResults[selectedMcpServer.id].tools" :key="toolName">{{ toolName }}</code>
                </div>
              </div>
            </div>
          </div>
          <p v-else class="lab-empty-banner">还没有配置 MCP 服务器，可在上方选择外部配置导入或点“新增服务器”。</p>
        </div>
      </section>

      <section v-if="tab === 'behavior'" class="ags-section context-page">
        <div class="context-subnav" role="tablist" aria-label="规则与记忆分区">
          <button type="button" :class="{ active: contextSection === 'rules' }" @click="contextSection = 'rules'">运行规则</button>
          <button type="button" :class="{ active: contextSection === 'knowledge' }" @click="contextSection = 'knowledge'">知识库</button>
          <button type="button" :class="{ active: contextSection === 'memory' }" @click="contextSection = 'memory'">用户记忆</button>
        </div>

        <div v-if="contextSection === 'rules'" class="context-pane rules-pane">
          <div class="context-hero">
            <div class="context-hero-copy">
              <span class="context-kicker">系统提示 · 运行约束</span>
              <h3>运行规则</h3>
              <p>内核默认提示词是只读基线；你的追加要求与当前工作区 AGENTS.md 依次叠加，决定 AI 在这台机器上如何工作。</p>
            </div>
            <label class="context-template">
              <span>回答模板</span>
              <select v-model="form.promptTemplate">
                <option value="default">默认</option>
                <option value="concise">简洁</option>
                <option value="detailed">详细验证</option>
              </select>
            </label>
          </div>

          <div class="prompt-pane-switch" role="tablist" aria-label="提示词视图">
            <button type="button" :class="{ active: promptPane === 'custom' }" @click="setPromptPane('custom')">
              <AppIcon name="pencil" :size="13" /><span>我的追加</span>
            </button>
            <button type="button" :class="{ active: promptPane === 'default' }" @click="setPromptPane('default')">
              <AppIcon name="eye" :size="13" /><span>内核默认</span>
            </button>
            <button type="button" :class="{ active: promptPane === 'workspace' }" @click="setPromptPane('workspace')">
              <AppIcon name="folder" :size="13" /><span>工作区规则</span>
            </button>
          </div>

          <div v-if="promptPane === 'custom'" class="prompt-editor-card">
            <div class="prompt-editor-head">
              <div>
                <strong>追加要求</strong>
                <span>写在这段里的内容会追加到内核默认提示词之后，不会改动只读基线。</span>
              </div>
              <button type="button" :disabled="!form.systemPrompt" @click="clearCustomPrompt">清空</button>
            </div>
            <textarea
              v-model="form.systemPrompt"
              class="ags-area prompt-editor prompt-editor-large"
              placeholder="例如：&#10;- 回答先给结论，再给必要细节&#10;- 涉及事实、版本或命令时先验证&#10;- 代码修改保持现有组件语言"
            ></textarea>
            <div class="prompt-editor-foot">
              <span>{{ form.systemPrompt.length }} 字符</span>
              <span>保存并应用后生效</span>
            </div>
          </div>

          <div v-else-if="promptPane === 'default'" class="prompt-reader-card">
            <div class="prompt-reader-head">
              <div>
                <strong>内核默认提示词</strong>
                <span>当前模板：{{ form.promptTemplate === 'concise' ? '简洁' : form.promptTemplate === 'detailed' ? '详细验证' : '默认' }} · 只读基线，始终生效</span>
              </div>
              <div class="prompt-reader-actions">
                <span class="prompt-readonly-badge">只读</span>
                <button type="button" @click="loadDefaultPrompt">刷新</button>
                <button type="button" class="primary-soft" @click="copyDefaultPrompt">复制全文</button>
              </div>
            </div>
            <pre v-if="defaultPrompt" class="prompt-reader">{{ defaultPrompt }}</pre>
            <div v-else-if="defaultPromptLoading" class="prompt-reader-state">正在从内核读取默认提示词…</div>
            <div v-else-if="defaultPromptError" class="prompt-reader-state error">{{ defaultPromptError }}</div>
            <div v-else class="prompt-reader-state">切到「内核默认」时自动加载。</div>
            <div class="prompt-editor-foot">
              <span>不在本页编辑，避免把基线误改成项目规则</span>
              <button type="button" :disabled="form.promptTemplate === 'default'" @click="resetPromptTemplate">恢复默认模板</button>
            </div>
          </div>

          <div v-else class="prompt-editor-card">
            <div class="prompt-editor-head">
              <div>
                <strong>工作区规则 · AGENTS.md</strong>
                <span>仅对当前工作区生效；保存到工作区根目录的 AGENTS.md，换工作区时自动切换。</span>
              </div>
              <button type="button" class="primary" @click="saveProject">保存到 AGENTS.md</button>
            </div>
            <textarea
              v-model="projectInstructions"
              class="ags-area prompt-editor prompt-editor-large"
              placeholder="写下这个工作区的规则、约束与协作方式。例如：&#10;- 所有文档使用中文&#10;- 修改代码前先读现有结构&#10;- 交付前必须跑当前项目的回归命令"
            ></textarea>
            <div class="prompt-editor-foot">
              <span class="prompt-path" :title="form.workspaceRoot || '默认工作区'">{{ form.workspaceRoot || '默认工作区' }}</span>
              <span>{{ projectInstructions.length }} 字符</span>
            </div>
          </div>
        </div>

        <div v-else-if="contextSection === 'knowledge'" class="context-pane knowledge-pane">
          <div class="knowledge-hero">
            <span class="knowledge-mark"><AppIcon name="archive" :size="22" /></span>
            <div>
              <span class="context-kicker">知识库 · 资料源</span>
              <h3>让 AI 先读你的资料</h3>
              <p>独立知识库暂未开放配置。当前版本先把工作区文件、分类文档和技能包作为可检索资料，不额外复制一份数据。</p>
            </div>
          </div>
          <div class="knowledge-source-list">
            <div class="knowledge-source">
              <span class="knowledge-source-icon"><AppIcon name="folder" :size="16" /></span>
              <div><b>当前工作区</b><small>{{ form.workspaceRoot || '默认工作区' }}</small></div>
              <span class="knowledge-source-state ready">已连接</span>
            </div>
            <div class="knowledge-source">
              <span class="knowledge-source-icon"><AppIcon name="list" :size="16" /></span>
              <div><b>分类文档</b><small>左侧分类树中手动归类的文件</small></div>
              <span class="knowledge-source-state">按需读取</span>
            </div>
            <div class="knowledge-source">
              <span class="knowledge-source-icon"><AppIcon name="layers" :size="16" /></span>
              <div><b>独立知识库</b><small>后续接入向量库、外部资料或团队共享库</small></div>
              <span class="knowledge-source-state pending">待开放</span>
            </div>
          </div>
          <p class="knowledge-footnote">这里不放置空开关或假入口；等独立知识库真正可用时，再接入索引、来源与命中范围。</p>
        </div>

        <div v-else class="context-pane memory-pane">
          <div class="context-hero">
            <div class="context-hero-copy">
              <span class="context-kicker">用户记忆 · 长期画像</span>
              <h3>越用越了解你</h3>
              <p>全局画像跨项目生效；项目画像只描述各自的知识与决策。有效任务结束后记录溯源，再从溯源提炼成稳定记忆。</p>
            </div>
            <button type="button" @click="loadMemory">刷新记忆</button>
          </div>

          <div class="ags-card memory-catalog-card">
            <div class="memory-catalog-head">
              <div>
                <strong>记忆条目</strong>
                <p class="ags-help">目录、分类与稳定 ID。可编辑、归档或删除条目；AI 需要细节时会用 memory_read 按 ID 取全文。</p>
              </div>
              <div class="memory-catalog-head-actions">
                <div class="memory-scope-tabs" role="tablist" aria-label="记忆条目范围">
                  <button
                    type="button"
                    :class="{ active: memoryCatalogScope === 'global' }"
                    @click="memoryCatalogScope = 'global'; memoryCategoryFilter = ''; memoryEntryEditingId = ''; memorySourceEntry = null"
                  >
                    全局 {{ memoryCatalog?.global.total || 0 }}
                  </button>
                  <button
                    v-if="memoryCatalog?.project"
                    type="button"
                    :class="{ active: memoryCatalogScope === 'project' }"
                    @click="memoryCatalogScope = 'project'; memoryCategoryFilter = ''; memoryEntryEditingId = ''; memorySourceEntry = null"
                  >
                    项目 {{ memoryCatalog.project.total }}
                  </button>
                </div>
                <button type="button" @click="toggleMemoryInjection">
                  {{ memoryInjectionOpen ? '收起注入' : '查看注入' }}
                </button>
                <button type="button" :disabled="memoryEntryBusyId === '__profile__'" @click="rebuildMemoryProfile">
                  重建画像
                </button>
                <button type="button" @click="loadMemory">刷新目录</button>
              </div>
            </div>

            <div v-if="currentMemoryCatalog" class="memory-catalog-body">
              <div class="memory-catalog-summary">
                <span>{{ memoryCatalogHint }}</span>
                <button
                  v-if="!currentMemoryCatalog.migrated && currentMemoryCatalog.total > 0"
                  type="button"
                  class="primary"
                  :disabled="memoryMigrating"
                  @click="migrateMemoryToEntries"
                >
                  {{ memoryMigrating ? '迁移中…' : '迁移为条目' }}
                </button>
              </div>

              <div v-if="currentMemoryCatalog.categories.length" class="memory-category-row">
                <button
                  type="button"
                  class="memory-category-chip"
                  :class="{ active: !memoryCategoryFilter }"
                  @click="memoryCategoryFilter = ''"
                >
                  全部 <em>{{ currentMemoryCatalog.total }}</em>
                </button>
                <button
                  v-for="category in currentMemoryCatalog.categories"
                  :key="category.name"
                  type="button"
                  class="memory-category-chip"
                  :class="{ active: memoryCategoryFilter === category.name }"
                  @click="memoryCategoryFilter = memoryCategoryFilter === category.name ? '' : category.name"
                >
                  {{ category.name }} <em>{{ category.count }}</em>
                </button>
              </div>

              <div v-if="memoryCatalogEntries.length" class="memory-entry-list">
                <details v-for="entry in memoryCatalogEntries" :key="entry.id" class="memory-entry">
                  <summary>
                    <span class="memory-entry-id">{{ entry.id }}</span>
                    <span class="memory-entry-title">{{ entry.title }}</span>
                    <span class="memory-entry-meta">{{ entry.category }} · {{ entry.updated }}</span>
                    <span v-if="entry.status === 'archived'" class="memory-archived-chip">已归档</span>
                    <span v-if="entry.legacy" class="memory-legacy-chip">legacy</span>
                  </summary>
                  <div class="memory-entry-body">
                    <div v-if="memoryEntryEditingId === entry.id" class="memory-entry-editor">
                      <label>标题<input v-model="memoryEntryDraft.title" type="text" maxlength="60" /></label>
                      <div class="memory-editor-row">
                        <label>分类
                          <select v-model="memoryEntryDraft.category">
                            <option v-for="category in currentMemoryCatalog?.categories || []" :key="category.name" :value="category.name">
                              {{ category.name }}
                            </option>
                          </select>
                        </label>
                        <label>重要度
                          <select v-model="memoryEntryDraft.importance">
                            <option value="high">high</option>
                            <option value="normal">normal</option>
                            <option value="low">low</option>
                          </select>
                        </label>
                      </div>
                      <label>正文<textarea v-model="memoryEntryDraft.body" rows="5" maxlength="2000" /></label>
                      <label>标签<input v-model="memoryEntryDraft.tags" type="text" placeholder="用、分隔，可留空" /></label>
                      <div class="memory-editor-actions">
                        <button type="button" class="primary" :disabled="memoryEntryBusyId === entry.id" @click="saveMemoryEdit(entry)">
                          {{ memoryEntryBusyId === entry.id ? '保存中…' : '保存' }}
                        </button>
                        <button type="button" :disabled="memoryEntryBusyId === entry.id" @click="cancelMemoryEdit">取消</button>
                      </div>
                    </div>
                    <template v-else>
                      <div class="memory-entry-content">{{ entry.body }}</div>
                      <div v-if="entry.tags.length || entry.source.length" class="memory-entry-foot">
                        <span v-if="entry.tags.length">标签：{{ entry.tags.join('、') }}</span>
                        <span v-if="entry.source.length">来源：{{ entry.source.join('、') }}</span>
                      </div>
                      <div class="memory-entry-actions">
                        <button type="button" :disabled="memoryEntryBusyId === entry.id" @click="beginMemoryEdit(entry)">编辑</button>
                        <button type="button" :disabled="memoryEntryBusyId === entry.id" @click="toggleMemoryArchive(entry)">
                          {{ entry.status === 'archived' ? '恢复' : '归档' }}
                        </button>
                        <button v-if="!entry.legacy" type="button" :disabled="memorySourceLoading" @click="viewMemorySource(entry)">
                          {{ memorySourceEntry?.id === entry.id ? '收起源码' : 'View Source' }}
                        </button>
                        <button type="button" class="danger" :disabled="memoryEntryBusyId === entry.id" @click="deleteMemoryEntry(entry)">删除</button>
                      </div>
                      <pre v-if="memorySourceEntry?.id === entry.id" class="memory-source">{{ memorySourceEntry.text }}</pre>
                    </template>
                  </div>
                </details>
              </div>
              <p v-else class="ags-help">该分类下还没有条目。</p>
            </div>
            <p v-else class="ags-help">正在读取记忆目录…</p>
          </div>

          <div v-if="memoryInjectionOpen" class="ags-card memory-injection-card">
            <div class="memory-injection-head">
              <strong>本轮注入预览</strong>
              <span>{{ memoryInjectionLoading ? '读取中…' : '画像 + memory_map + 关键词召回' }}</span>
            </div>
            <div v-if="memoryInjection" class="memory-injection-body">
              <div v-for="scope in memoryInjectionScopes" :key="scope">
                <template v-if="memoryInjection[scope]">
                  <h4>{{ scope === 'global' ? '全局' : '项目' }} · {{ memoryInjection[scope]?.map }}</h4>
                  <pre>{{ memoryInjection[scope]?.profile || '（暂无画像）' }}</pre>
                  <p v-if="memoryInjection[scope]?.recall" class="memory-injection-recall">{{ memoryInjection[scope]?.recall }}</p>
                </template>
              </div>
            </div>
            <p v-else-if="memoryInjectionError" class="ags-help memory-injection-error">{{ memoryInjectionError }}</p>
            <p v-else class="ags-help">正在拼装注入内容…</p>
          </div>

          <div class="memory-switch-grid">
            <label class="memory-switch">
              <input v-model="form.memoryRead" type="checkbox" />
              <span><b>长期记忆注入</b><small>每次对话前注入全局与项目画像</small></span>
            </label>
            <label class="memory-switch">
              <input v-model="form.memoryWrite" type="checkbox" />
              <span><b>记录任务溯源</b><small>有效任务结束后保存原始记录</small></span>
            </label>
            <label class="memory-switch">
              <input v-model="form.compaction" type="checkbox" />
              <span><b>上下文自动压缩</b><small>过长时保留关键决策与未完成项</small></span>
            </label>
            <label class="memory-switch">
              <input v-model="form.memoryAutoDistill" type="checkbox" />
              <span><b>后台自动沉淀</b><small>累计新溯源后自动合并画像</small></span>
            </label>
          </div>

          <div v-if="form.memoryAutoDistill" class="memory-auto-card">
            <label>自动沉淀间隔
              <span class="memory-inline-input"><input v-model.number="form.memoryAutoDistillInterval" type="number" min="1" max="50" /><em>条新溯源</em></span>
            </label>
            <p>会话中也可直接让 AI 调用 <code>memory_overview</code> / <code>memory_search</code> / <code>memory_read</code> / <code>memory_remember</code> / <code>memory_migrate</code>，无需放开 AppData 沙箱。</p>
          </div>

          <div class="ags-card profile-card">
            <div class="profile-card-head">
              <div>
                <strong>全局用户画像</strong>
                <p class="ags-help">跨项目长期生效。记录通用的个人偏好、写作风格、常用技术栈与习惯，每次对话稳定注入前缀。</p>
              </div>
              <div class="profile-card-actions">
                <button type="button" class="profile-distill" :disabled="distilling" @click="distillProfile('global')">
                  {{ distilling ? 'AI 提炼中…' : '从溯源提炼并合并' }}
                </button>
                <button type="button" class="primary" @click="saveProfile('global')">保存全局画像</button>
              </div>
            </div>
            <textarea
              v-model="globalProfile"
              class="ags-area profile-editor"
              placeholder="## 用户偏好与风格&#10;- 回答简洁直接，优先中文&#10;&#10;## 常用工具与工作流&#10;- ..."
            ></textarea>
            <div class="profile-card-foot">
              <span>{{ globalProfile.length }} 字符 · 跨项目生效</span>
            </div>
          </div>

          <div class="ags-card project-memory-card">
            <div class="project-memory-head">
              <div>
                <strong>项目知识画像</strong>
                <span>{{ projectProfiles.length }} 个项目 · 按项目分别提炼，只在对应项目对话中注入</span>
              </div>
              <button type="button" @click="loadMemory">刷新</button>
            </div>
            <div v-if="projectProfiles.length" class="proj-mem-list">
              <div v-for="proj in projectProfiles" :key="proj.id" class="proj-mem-item">
                <button
                  type="button"
                  class="proj-mem-head"
                  @click="expandedProjectProfileId = expandedProjectProfileId === proj.id ? '' : proj.id"
                >
                  <b>{{ proj.name }}</b>
                  <span class="proj-mem-status" :data-has="proj.content.trim() ? 'true' : 'false'">
                    {{ proj.content.trim() ? `已沉淀 · ${proj.content.trim().length} 字符` : '未建画像' }}
                  </span>
                </button>
                <div v-if="expandedProjectProfileId === proj.id" class="proj-mem-body">
                  <textarea
                    v-model="proj.content"
                    class="ags-area"
                    placeholder="## 项目概况&#10;- ...&#10;&#10;## 关键文档与结构&#10;- ...&#10;&#10;## 已定决策&#10;- ..."
                  ></textarea>
                  <div class="ags-row">
                    <button type="button" @click="saveProfile('project', proj.id)">保存该项目画像</button>
                    <button type="button" :disabled="distilling" @click="distillProfile('project', proj.id)">
                      {{ distilling ? 'AI 提炼中…' : '从该项目溯源提炼' }}
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <p v-else class="ags-help">还没有创建项目。在左侧栏新建项目后，这里会自动列出各项目的记忆画像索引。</p>
          </div>

          <div class="memory-ledger-card">
            <div class="memory-ledger-head">
              <div>
                <strong>会话溯源</strong>
                <span>{{ memories.length }} 条原始记录 · 项目内仅当前工作区；供画像提炼、纠错与审计</span>
              </div>
              <div class="memory-scope-tabs" role="tablist" aria-label="溯源范围">
                <button type="button" :class="{ active: memoryScopeFilter === 'all' }" @click="memoryScopeFilter = 'all'">全部 {{ memories.length }}</button>
                <button type="button" :class="{ active: memoryScopeFilter === 'project' }" @click="memoryScopeFilter = 'project'">项目内 {{ projectMemoryCount }}</button>
                <button type="button" :class="{ active: memoryScopeFilter === 'global' }" @click="memoryScopeFilter = 'global'">全局 {{ globalMemoryCount }}</button>
              </div>
            </div>
            <div v-if="filteredMemories.length" class="memory-ledger-body">
              <div class="memory-ledger-list" role="listbox" aria-label="溯源记录">
                <button
                  v-for="item in filteredMemories"
                  :key="item.path"
                  type="button"
                  class="memory-ledger-item"
                  :class="{ active: selectedMemory === item.path }"
                  role="option"
                  :aria-selected="selectedMemory === item.path"
                  @click="selectMemory(item.path)"
                >
                  <span class="memory-scope-chip" :data-scope="item.scope || 'global'">{{ item.scope === 'project' ? '项目' : '全局' }}</span>
                  <span class="memory-ledger-name">{{ item.name }}</span>
                </button>
              </div>
              <div class="memory-ledger-editor">
                <div class="memory-ledger-editor-head">
                  <strong>{{ filteredMemories.find((item) => item.path === selectedMemory)?.name || '选择一条溯源' }}</strong>
                  <span>编辑后保存，下一次提炼与检索会使用新内容</span>
                </div>
                <textarea v-model="memoryDraft" class="ags-area memory-editor" placeholder="选择左侧一条溯源记录后编辑"></textarea>
                <div class="memory-ledger-actions">
                  <button type="button" :disabled="!selectedMemory" @click="saveMemory">保存草稿</button>
                  <button type="button" class="danger" :disabled="!selectedMemory" @click="deleteMemory">删除草稿</button>
                </div>
              </div>
            </div>
            <p v-else class="memory-ledger-empty">{{ memoryEmptyText }}</p>
          </div>

          <details class="memory-advanced">
            <summary>上下文预算与压缩参数</summary>
            <div class="ags-grid">
              <label>压缩保留比例 <input v-model.number="form.compactKeepRatio" type="number" min="0.05" max="0.8" step="0.05" /></label>
              <label>回复预留比例 <input v-model.number="form.compactReserveRatio" type="number" min="0.05" max="0.8" step="0.05" /></label>
            </div>
          </details>
        </div>
      </section>

      <section v-if="tab === 'exts'" class="ags-section ext-section">
        <div class="lab-topbar">
          <div class="ext-subnav" role="tablist" aria-label="扩展模块">
            <button type="button" :class="{ active: extTab === 'skills' }" @click="extTab = 'skills'">
              技能包 <em>{{ skills.length }}</em>
            </button>
            <button type="button" :class="{ active: extTab === 'team' }" @click="openTeamTab">智能体团队</button>
          </div>
        </div>

        <!-- 扩展：技能包（Master-Detail 工作台） -->
        <div v-if="extTab === 'skills'" class="lab-panel-col skill-panel">
          <div v-if="!skillDetailOpen" class="lab-head-bar">
            <div class="lab-head-title">
              <strong>技能包扩展</strong>
              <span v-if="!skillDetailOpen">标准目录需含 <code>SKILL.md</code> 与可选 <code>scripts/</code>；支持一键迁移 Codex / DeepSeek Harness / Claude / Cursor / 豆包</span>
            </div>
            <div v-if="!skillDetailOpen" class="lab-head-actions">
              <button type="button" class="lab-eco-toggle" :class="{ active: skillImportOpen }" @click="skillImportOpen = !skillImportOpen">
                ↓ 外部生态导入
              </button>
              <button type="button" @click="importSkillFolder">导入目录</button>
              <button type="button" @click="importSkill">导入 .md</button>
              <button type="button" class="primary-soft" @click="createSkill">＋ 新建</button>
            </div>
          </div>

          <div v-if="!skillDetailOpen && skillImportOpen" class="eco-panel">
            <div class="eco-panel-head">
              <strong>从主流 Agent 工具一键导入技能</strong>
              <div class="eco-panel-acts">
                <button type="button" @click="refreshEcosystem">重新扫描本机</button>
                <button type="button" @click="importEcoSkills()">浏览任意目录/文件…</button>
              </div>
            </div>
            <p class="eco-skip-hint" style="margin: 0 0 10px">
              导入是复制到 MdPad 技能目录，不会移动或修改 Cursor / Codex 等原文件；同名技能会更新 MdPad 里的副本。
            </p>
            <div v-if="ecoCatalog('skills').matched.length" class="eco-grid">
              <div v-for="eco in ecoCatalog('skills').matched" :key="eco.id" class="eco-card">
                <span class="eco-mark" :data-eco="eco.id">{{ eco.mark }}</span>
                <div class="eco-copy">
                  <b>{{ eco.name }}</b>
                  <small>已发现 {{ ecoMatches('skills', eco.id).reduce((sum, x) => sum + (x.countHint || 1), 0) }} 个技能</small>
                </div>
                <button
                  type="button"
                  class="eco-btn ready"
                  @click="importEcoSkills(ecoMatches('skills', eco.id)[0].path)"
                >一键导入</button>
              </div>
            </div>
            <p v-if="!ecoCatalog('skills').matched.length" class="eco-empty-hint">
              未检测到 {{ ecoCatalog('skills').unmatched.map((e) => e.name).join('、') || '其它 Agent 工具' }} 的本地技能目录，可点上方「浏览任意目录/文件」手动选择。
            </p>
            <p v-else-if="ecoCatalog('skills').unmatched.length" class="eco-skip-hint">
              其它未检测到：{{ ecoCatalog('skills').unmatched.map((e) => e.name).join('、') }}
            </p>
          </div>

          <div v-if="skills.length" class="skill-shell">
            <template v-if="!skillDetailOpen">
              <div class="skill-toolbar">
                <div class="lab-search">
                  <AppIcon name="search" :size="13" />
                  <input v-model="skillQuery" type="text" placeholder="搜索技能名称或用途" />
                </div>
                <div class="skill-filters">
                  <button type="button" :class="{ active: skillSourceFilter === 'all' }" @click="skillSourceFilter = 'all'">全部 {{ skills.length }}</button>
                  <button type="button" :class="{ active: skillSourceFilter === 'local' }" @click="skillSourceFilter = 'local'">本地 {{ localSkillCount }}</button>
                  <button
                    v-for="origin in skillOriginOptions"
                    :key="origin.id"
                    type="button"
                    :class="{ active: skillSourceFilter === origin.id }"
                    @click="skillSourceFilter = origin.id"
                  >{{ origin.label }} {{ origin.count }}</button>
                </div>
              </div>

              <template v-for="group in skillGroups" :key="group.id">
                <div class="skill-group">
                  <button
                    type="button"
                    class="skill-group-head is-collapsible"
                    :data-origin="group.origin"
                    :aria-expanded="!isSkillGroupCollapsed(group.id)"
                    @click="toggleSkillGroup(group.id)"
                  >
                    <span class="skill-group-name">
                      <i class="skill-group-dot" :data-origin="group.origin"></i>
                      <strong>{{ group.label }}</strong>
                      <em class="skill-group-count">{{ group.items.length }}</em>
                    </span>
                    <span class="skill-group-hint">{{ group.hint }}</span>
                    <span class="skill-group-toggle">
                      {{ isSkillGroupCollapsed(group.id) ? '展开' : '收起' }}
                      <AppIcon name="chevron-down" :size="11" :class="{ 'is-collapsed': isSkillGroupCollapsed(group.id) }" />
                    </span>
                  </button>

                  <div v-if="group.emptyText && !group.items.length" class="skill-empty-card">
                    <div class="skill-empty-copy">
                      <strong>还没有自建技能</strong>
                      <span>点上方「新建」写一个，或从外部工具导入副本</span>
                    </div>
                    <div class="skill-empty-acts">
                      <button type="button" class="skill-empty-primary" @click="createSkill">新建技能</button>
                    </div>
                  </div>

                  <div v-else-if="group.items.length && !isSkillGroupCollapsed(group.id)" class="skill-grid">
                    <article
                      v-for="skill in group.items"
                      :key="skill.path"
                      class="skill-card"
                      :class="{ off: !skillEnabled(skill) }"
                      :data-origin="skill.origin || 'local'"
                      tabindex="0"
                      :aria-label="`${skillDisplayTitle(skill)}，${skillEnabled(skill) ? '已启用' : '已停用'}，点击查看详情`"
                      @click="editSkill(skill)"
                      @keydown.enter.prevent="editSkill(skill)"
                      @keydown.space.prevent="editSkill(skill)"
                    >
                      <div class="skill-card-head">
                        <span class="skill-card-icon" :data-kind="skill.kind || 'prompt'">
                          <AppIcon :name="skillCardIcon(skill)" :size="18" />
                        </span>
                        <div class="skill-card-heading">
                          <h4 class="skill-card-title">{{ skillDisplayTitle(skill) }}</h4>
                          <span v-if="skill.kind === 'package'" class="skill-card-kind" data-kind="package">
                            脚本 / 资源 · {{ skill.scripts?.length || 0 }}
                          </span>
                        </div>
                        <button
                          type="button"
                          class="skill-card-toggle"
                          :class="{ on: skillEnabled(skill) }"
                          :aria-pressed="skillEnabled(skill)"
                          :aria-label="skillEnabled(skill) ? '停用技能' : '启用技能'"
                          :title="skillEnabled(skill) ? '已启用，点击停用' : '已停用，点击启用'"
                          @keydown.stop
                          @click.stop="toggleSkill(skill)"
                        >
                          <span class="skill-card-switch" aria-hidden="true"><i></i></span>
                        </button>
                      </div>
                      <p class="skill-card-desc">{{ skillDisplaySummary(skill) }}</p>
                      <div class="skill-card-foot">
                        <span v-if="formatSkillBytes(skill.bytes)" class="skill-card-size">{{ formatSkillBytes(skill.bytes) }}</span>
                        <span class="skill-card-open">查看<AppIcon name="chevron-right" :size="11" /></span>
                      </div>
                    </article>
                  </div>
                </div>
              </template>
              <p v-if="!filteredSkills.length && !skillGroups.some((g) => g.emptyText && !g.items.length)" class="lab-empty">无匹配技能</p>
            </template>

            <div v-else-if="selectedSkill" class="skill-detail">
              <div class="skill-detail-bar">
                <button type="button" class="skill-back" @click="closeSkillDetail">
                  <AppIcon name="chevron-left" :size="14" /> 返回技能列表
                </button>
                <div class="skill-detail-acts">
                  <label class="ags-check">
                    <input type="checkbox" :checked="skillEnabled(selectedSkill)" @change="toggleSkill(selectedSkill)" />
                    <span>启用</span>
                  </label>
                  <template v-if="!skillEditing">
                    <button type="button" class="primary-soft" @click="skillEditing = true">编辑源码</button>
                    <button type="button" class="danger" @click="removeSkill(selectedSkill)">删除</button>
                  </template>
                  <template v-else>
                    <button type="button" @click="cancelSkillEdit">取消</button>
                    <button type="button" class="primary-soft" :disabled="!editingSkill" @click="saveSkill">保存</button>
                  </template>
                </div>
              </div>

              <div class="skill-detail-head">
                <span class="skill-detail-icon" :data-kind="selectedSkill.kind || 'prompt'">
                  <AppIcon :name="skillCardIcon(selectedSkill)" :size="19" />
                </span>
                <div class="skill-detail-title">
                  <div class="lab-title-row">
                    <strong>{{ skillDisplayTitle(selectedSkill) }}</strong>
                    <span class="skill-kind-badge" :data-kind="selectedSkill.kind || 'prompt'">
                      {{ selectedSkill.kind === 'package' ? `脚本 / 资源 · ${selectedSkill.scripts?.length || 0} 个文件` : '说明型技能' }}
                    </span>
                    <span class="skill-origin" :data-local="selectedSkill.origin === 'local'">{{ selectedSkill.originLabel || '本地创建' }}</span>
                  </div>
                  <p class="lab-desc">{{ skillDisplaySummary(selectedSkill) }}</p>
                  <code class="lab-path-code" :title="selectedSkill.path">{{ selectedSkill.path }}</code>
                </div>
              </div>

              <div class="skill-detail-scroll">
                <div class="skill-script-panel">
                  <div v-if="selectedSkill.scripts?.length" class="skill-scripts">
                    <code v-for="s in selectedSkill.scripts" :key="s">{{ s }}</code>
                  </div>
                  <button
                    v-if="canAddSkillScript"
                    type="button"
                    class="skill-script-add"
                    @click="addSkillScript(selectedSkill)"
                  >
                    添加脚本 / 工作流
                  </button>
                </div>

                <div v-if="!skillEditing" class="skill-read" v-html="skillReadHtml"></div>

                <label v-else class="lab-editor-wrap">
                  <span>{{ editingSkillName || 'SKILL.md' }} 正文 <em v-if="skillDirty" class="lab-dirty">· 未保存</em></span>
                  <textarea v-model="skillDraft" class="ags-area lab-tall" @input="skillDirty = true"></textarea>
                </label>
              </div>
            </div>
          </div>

          <div v-if="!skills.length" class="lab-empty-banner">
            <p>还没有安装技能包，可从外部生态一键导入，或新建一个技能。</p>
            <div class="lab-empty-acts">
              <button type="button" class="lab-eco-toggle" :class="{ active: skillImportOpen }" @click="skillImportOpen = !skillImportOpen">↓ 外部生态导入</button>
              <button type="button" class="primary-soft" @click="createSkill">＋ 新建</button>
            </div>
          </div>
        </div>

        <!-- 扩展：智能体团队（支持内置子代理 & 外部 CLI 编排） -->
        <div v-else-if="extTab === 'team'" class="lab-panel-col">
          <div class="team-sticky-head">
          <div class="team-hero">
            <div class="team-hero-copy">
              <div class="team-hero-title">
                <strong>智能体团队</strong>
                <span>{{ BUILTIN_TEAM_ROLES.length + teamMembersList.length }} 个角色</span>
              </div>
              <p>把固定职责交给固定角色。内置角色可直接派发，也可以复制成可改的成员。</p>
            </div>
            <div class="team-hero-tools">
              <label class="team-search">
                <AppIcon name="search" :size="14" />
                <input v-model="teamQuery" type="search" placeholder="搜索角色或职责" />
              </label>
              <button type="button" class="primary-soft" @click="addTeamMember(true, 'builtin')">＋ 新建成员</button>
              <button type="button" @click="addTeamMember(true, 'cli')">＋ CLI 工人</button>
              <button type="button" class="lab-eco-toggle" :class="{ active: teamImportOpen }" @click="teamImportOpen = !teamImportOpen">
                生态导入
              </button>
            </div>
          </div>

          <div class="team-filter-bar">
            <button
              v-for="filter in teamFilterOptions"
              :key="filter.id"
              type="button"
              :class="{ active: teamFilter === filter.id }"
              @click="teamFilter = filter.id"
            >
              {{ filter.label }}
              <em v-if="filter.count || filter.id === 'all'">{{ filter.count }}</em>
            </button>
          </div>
          </div>

          <div v-if="teamImportOpen" class="eco-panel">
            <div class="eco-panel-head">
              <strong>导入 Codex / DeepSeek Harness / Claude / 豆包 Agent 配置</strong>
              <div class="eco-panel-acts">
                <button type="button" @click="refreshEcosystem">重新扫描本机</button>
                <button type="button" @click="importEcoTeam()">选择文件/目录…</button>
                <button type="button" @click="teamPasteOpen = !teamPasteOpen">{{ teamPasteOpen ? '收起粘贴' : '粘贴片段' }}</button>
              </div>
            </div>
            <div v-if="ecoCatalog('team').matched.length" class="eco-grid">
              <div v-for="eco in ecoCatalog('team').matched" :key="eco.id" class="eco-card">
                <span class="eco-mark" :data-eco="eco.id">{{ eco.mark }}</span>
                <div class="eco-copy">
                  <b>{{ eco.name }}</b>
                  <small>已发现配置文件</small>
                </div>
                <button
                  type="button"
                  class="eco-btn ready"
                  @click="importEcoTeam({ filePath: ecoMatches('team', eco.id)[0].path })"
                >一键导入</button>
              </div>
            </div>
            <p v-if="!ecoCatalog('team').matched.length" class="eco-empty-hint">
              未检测到 {{ ecoCatalog('team').unmatched.map((e) => e.name).join('、') || '其它工具' }} 的本地团队配置，可点上方「选择文件/目录…」手动导入。
            </p>
            <div v-if="teamPasteOpen" class="eco-paste">
              <textarea v-model="teamPasteText" class="ags-area small" placeholder="粘贴 Codex [agents.*] TOML、Claude .md 或 豆包/DeepSeek JSON"></textarea>
              <button type="button" :disabled="!teamPasteText.trim()" @click="importEcoTeam({ rawText: teamPasteText })">解析并加入团队</button>
            </div>
          </div>

          <div class="team-gallery">
            <section v-if="teamFilter !== 'builtin'" class="team-section">
              <div class="team-section-head">
                <div>
                  <strong>我的团队</strong>
                  <span>{{ teamCustomCount }} 个自定义 · {{ teamCliCount }} 个 CLI；只有启用的成员参与派发</span>
                </div>
              </div>

              <div v-if="filteredTeamMembers.length" class="partner-grid">
                <article
                  v-for="{ member, index } in filteredTeamMembers"
                  :key="member.id + '-' + index"
                  class="partner-card"
                  :class="{ off: !member.enabled, active: selectedCustomMemberIndex === index }"
                  @click="editTeamMember(index)"
                >
                  <div class="partner-avatar">
                    <img v-if="memberAvatar(member)" :src="memberAvatar(member)" alt="" />
                    <span v-else>{{ memberInitial(member) }}</span>
                  </div>
                  <div class="partner-main">
                    <div class="partner-title">
                      <b>{{ member.name || member.id }}</b>
                      <span class="partner-badge">{{ member.runner === 'cli' ? 'CLI' : '自定义' }}</span>
                    </div>
                    <p>{{ member.role || member.description || '未填写职责' }}</p>
                    <div class="partner-tags">
                      <span v-for="label in teamModeLabels(member)" :key="label" class="partner-tag">{{ label }}</span>
                      <span v-if="(member.tools || []).length" class="partner-tag">{{ member.tools.length }} 个特殊工具</span>
                    </div>
                  </div>
                  <div class="partner-side" @click.stop>
                    <label class="team-switch" :title="member.enabled ? '已启用' : '已停用'">
                      <input v-model="member.enabled" type="checkbox" />
                      <span></span>
                    </label>
                    <button type="button" class="partner-action" @click="editTeamMember(index)">编辑</button>
                  </div>
                </article>
              </div>

              <div v-else class="team-empty-row">
                <span v-if="teamKeyword">没有匹配的{{ teamFilter === 'cli' ? ' CLI 工人' : '成员' }}。</span>
                <span v-else>{{ teamFilter === 'cli' ? '还没有 CLI 工人，可把本机 Codex / DeepSeek Harness 接进来。' : '还没有自定义成员。内置角色可以直接用，也可以复制成可改的成员。' }}</span>
                <div>
                  <button v-if="teamFilter === 'cli'" type="button" class="primary-soft" @click="addTeamMember(true, 'cli')">＋ CLI 工人</button>
                  <template v-else>
                    <button type="button" class="primary-soft" @click="addTeamMember(true, 'builtin')">新建成员</button>
                    <button type="button" @click="duplicateBuiltinRole('research')">从调研员复制</button>
                  </template>
                </div>
              </div>
            </section>

            <section v-if="teamFilter !== 'custom' && teamFilter !== 'cli' && (filteredBuiltinRoles.length || !teamKeyword)" class="team-section">
              <div class="team-section-head">
                <div>
                  <strong>内置角色</strong>
                  <span>内核自带、只读；点卡片看职责与用法，复制后可改技能与验收</span>
                </div>
              </div>
              <div class="partner-grid">
                <article
                  v-for="role in filteredBuiltinRoles"
                  :key="role.id"
                  class="partner-card is-builtin"
                  @click="openBuiltinRole(role.id)"
                >
                  <div class="partner-avatar is-builtin">
                    <img :src="role.avatar" alt="" />
                  </div>
                  <div class="partner-main">
                    <div class="partner-title">
                      <b>{{ role.name }}</b>
                      <span class="partner-badge is-builtin">内置</span>
                    </div>
                    <p>{{ role.description }}</p>
                    <div class="partner-tags">
                      <span v-for="tag in role.tags" :key="tag" class="partner-tag">{{ tag }}</span>
                    </div>
                  </div>
                  <div class="partner-side" @click.stop>
                    <button type="button" class="partner-action" @click="duplicateBuiltinRole(role.id)">＋ 复制</button>
                  </div>
                </article>
              </div>
            </section>

            <div v-if="teamKeyword && !filteredTeamMembers.length && !filteredBuiltinRoles.length" class="team-no-result">
              <span>没有找到“{{ teamQuery.trim() }}”相关的角色或成员。</span>
              <button type="button" @click="teamQuery = ''; teamFilter = 'all'">清空筛选</button>
            </div>
          </div>

          <el-drawer
            v-model="builtinDetailOpen"
            :with-header="false"
            size="400px"
            append-to-body
            class="team-role-drawer"
            modal-class="team-role-overlay"
          >
            <div v-if="selectedBuiltinRole" class="team-role-detail">
              <div class="team-role-detail-head">
                <img :src="selectedBuiltinRole.avatar" alt="" />
                <div>
                  <div class="team-role-detail-name">
                    <strong>{{ selectedBuiltinRole.name }}</strong>
                    <span class="partner-badge is-builtin">内置</span>
                  </div>
                  <small>内置角色 · 只读</small>
                </div>
                <button type="button" class="team-role-close" aria-label="关闭" @click="builtinDetailId = ''">
                  <AppIcon name="close" :size="16" />
                </button>
              </div>

              <div class="team-role-detail-sec">
                <h4><AppIcon name="spark" :size="14" />角色介绍</h4>
                <p>{{ selectedBuiltinRole.description }}</p>
                <div class="partner-tags">
                  <span v-for="tag in selectedBuiltinRole.tags" :key="tag" class="partner-tag">{{ tag }}</span>
                </div>
              </div>

              <div class="team-role-detail-sec">
                <h4><AppIcon name="list" :size="14" />怎么使用</h4>
                <ul>
                  <li v-for="item in selectedBuiltinRole.useCases" :key="item">{{ item }}</li>
                </ul>
              </div>

              <div class="team-role-detail-sec">
                <h4><AppIcon name="layers" :size="14" />建议配合</h4>
                <div class="partner-tags">
                  <span v-for="label in modeLabels(selectedBuiltinRole.modes)" :key="label" class="partner-tag is-mode">{{ label }}</span>
                </div>
              </div>

              <div class="team-role-detail-sec">
                <h4><AppIcon name="tool" :size="14" />可调用工具</h4>
                <div class="partner-tags">
                  <span v-for="tool in selectedBuiltinRole.tools" :key="tool" class="partner-tag">{{ teamToolLabel(tool) }}</span>
                </div>
              </div>

              <div class="team-role-detail-foot">
                <button type="button" class="primary-soft" @click="duplicateBuiltinRole(selectedBuiltinRole.id)">复制为自定义成员</button>
                <small>复制后可在「我的团队」里改职责、工具与验收。</small>
              </div>
            </div>
          </el-drawer>

            <el-drawer
              v-model="teamEditorOpen"
              :with-header="false"
              size="640px"
              append-to-body
              class="team-editor-drawer"
              modal-class="team-editor-overlay"
            >
              <div v-if="selectedCustomMember && selectedCustomMemberIndex >= 0" class="tse">
                <header class="tse-head">
                  <span class="tse-avatar">{{ (selectedCustomMember.name || selectedCustomMember.id || '专').slice(0, 1) }}</span>
                  <div class="tse-head-copy">
                    <strong>{{ selectedCustomMember.name || selectedCustomMember.id }}</strong>
                    <span>{{ selectedCustomMember.id }} · {{ (selectedCustomMember.runner || 'builtin') === 'cli' ? `外部 Agent CLI · ${selectedCustomMember.mainAgentEligible ? '可当主代理' : '仅子代理'}` : '内置专家 · 可当主代理，也可被派发' }}</span>
                  </div>
                  <div class="tse-head-acts">
                    <button
                      v-if="selectedCustomMember.runner === 'cli'"
                      type="button"
                      class="tse-toggle"
                      :class="{ on: selectedCustomMember.mainAgentEligible }"
                      :aria-pressed="!!selectedCustomMember.mainAgentEligible"
                      title="允许这个 CLI 专家出现在对话的主代理选择器里"
                      @click="selectedCustomMember.mainAgentEligible = !selectedCustomMember.mainAgentEligible"
                    >
                      <i></i>{{ selectedCustomMember.mainAgentEligible ? '可当主代理' : '仅子代理' }}
                    </button>
                    <button
                      type="button"
                      class="tse-toggle"
                      :class="{ on: selectedCustomMember.enabled }"
                      :aria-pressed="!!selectedCustomMember.enabled"
                      @click="selectedCustomMember.enabled = !selectedCustomMember.enabled"
                    >
                      <i></i>{{ selectedCustomMember.enabled ? '启用' : '停用' }}
                    </button>
                    <button type="button" class="tse-ghost is-danger" @click="removeTeamMember(selectedCustomMemberIndex)">删除</button>
                    <button type="button" class="tse-ghost" aria-label="关闭" @click="closeTeamEditor">✕</button>
                  </div>
                </header>

                <div class="tse-body">
                  <div class="tse-sec"><em>01</em>身份</div>
                  <div class="tse-grid">
                    <label class="tse-field">角色 ID（英文/数字，供主控识别）
                      <input v-model="selectedCustomMember.id" class="tse-input" placeholder="如 dsh-research" />
                    </label>
                    <label class="tse-field">显示名称
                      <input v-model="selectedCustomMember.name" class="tse-input" placeholder="如 DeepSeek Harness" />
                    </label>
                  </div>
                  <div class="tse-field">
                    <span>执行引擎</span>
                    <div class="tse-seg">
                      <button
                        type="button"
                        :class="{ active: (selectedCustomMember.runner || 'builtin') === 'builtin' }"
                        @click="setMemberRunner(selectedCustomMember, 'builtin')"
                      >内置子代理（同进程模型）</button>
                      <button
                        type="button"
                        :class="{ active: selectedCustomMember.runner === 'cli' }"
                        @click="setMemberRunner(selectedCustomMember, 'cli')"
                      >外部 Agent CLI</button>
                    </div>
                  </div>

                  <div class="tse-sec"><em>02</em>职责</div>
                  <label class="tse-field">一句话职责（决定主 Agent 何时把任务派发给它）
                    <input v-model="selectedCustomMember.role" class="tse-input" placeholder="如：只做资料核查，不改稿" />
                  </label>
                  <label class="tse-field">派发说明（主 Agent 看到的“何时该找它”）
                    <input v-model="selectedCustomMember.description" class="tse-input" placeholder="说明擅长什么问题、何时该由它接手" />
                  </label>

                  <div class="tse-sec"><em>03</em>技能</div>
                  <div class="tse-tools-head">
                    <span>只影响提示词里的技能清单，不改变工具权限</span>
                    <b>已选 {{ (selectedCustomMember.skills || []).length }} 个</b>
                  </div>
                  <div class="tse-tool-box">
                    <template v-if="selectedMemberSkills.length">
                      <span
                        v-for="item in selectedMemberSkills"
                        :key="item.name"
                        class="tse-tool-chip"
                        :class="{ legacy: !item.known }"
                        :title="item.name"
                      >
                        {{ item.title }}
                        <i role="button" tabindex="0" title="移出" @click.stop="toggleMemberSkill(selectedCustomMemberIndex, item.name)" @keydown.enter.stop="toggleMemberSkill(selectedCustomMemberIndex, item.name)">×</i>
                      </span>
                    </template>
                    <span v-else class="tse-tools-empty">还没有选技能，点下面按入口从技能清单里选。</span>
                  </div>
                  <button type="button" class="tse-pick-btn" @click="openMemberPicker('skills')">
                    <AppIcon name="plus" :size="13" />从技能清单选择
                  </button>

                  <div class="tse-sec"><em>04</em>知识</div>
                  <label class="tse-field">知识来源（一行一个：文件、目录或记忆条目）
                    <textarea
                      :value="(selectedCustomMember.knowledge || []).join('\n')"
                      class="tse-area"
                      placeholder="D:\资料\接口规范.md&#10;F:\WorkSpace\项目\docs"
                      @change="setMemberLines(selectedCustomMemberIndex, 'knowledge', ($event.target as HTMLTextAreaElement).value)"
                    ></textarea>
                  </label>

                  <template v-if="selectedCustomMember.runner === 'cli'">
                    <div class="cli-presets">
                      <span>快速填充外部 Agent：</span>
                      <button type="button" @click="applyCliPreset(selectedCustomMemberIndex, 'codex')">Codex CLI</button>
                      <button type="button" @click="applyCliPreset(selectedCustomMemberIndex, 'deepseek')">DeepSeek Harness (dsh)</button>
                      <button type="button" @click="applyCliPreset(selectedCustomMemberIndex, 'claude')">Claude Code</button>
                      <button type="button" @click="applyCliPreset(selectedCustomMemberIndex, 'qoder')">Qoder CLI</button>
                      <button type="button" @click="applyCliPreset(selectedCustomMemberIndex, 'pi')">Pi 专家</button>
                    </div>
                    <div class="tse-grid">
                      <label class="tse-field">CLI 可执行命令
                        <input v-model="selectedCustomMember.cliCommand" class="tse-input" placeholder="如 codex / dsh / claude" />
                      </label>
                      <label class="tse-field">超时上限（秒，10–600）
                        <input v-model.number="selectedCustomMember.cliTimeoutS" class="tse-input" type="number" min="10" max="600" />
                      </label>
                    </div>
                    <label class="tse-field">参数模板（用 <code>{task}</code> 代表任务书；未写时任务书走 stdin，避免 Windows 命令行长度上限）
                      <input v-model="selectedCustomMember.cliArgs" class="tse-input" placeholder="例如 exec {task} 或 run {task}" />
                    </label>
                    <p class="tse-note">提示：请确保对应 CLI 已在本机安装、完成登录并位于系统 PATH 中；主 Agent 调用 <code>delegate_task(role="{{ selectedCustomMember.id }}", task="...")</code> 时会作为子进程编排执行并回收结论。</p>
                    <p class="tse-warn">外部 CLI 以本机子进程运行，只受超时约束，不受内核工具白名单与权限卡限制；要用能力矩阵约束的成员请选内置子代理。</p>
                  </template>

                  <template v-else>
                    <div class="tse-sec"><em>05</em>模型</div>
                    <div class="tse-field">
                      <span>模型来源</span>
                      <div class="tse-seg">
                        <button
                          type="button"
                          :class="{ active: memberModelMode(selectedCustomMember) === 'inherit' }"
                          @click="setMemberModelMode(selectedCustomMember, 'inherit')"
                        >跟随主会话</button>
                        <button
                          type="button"
                          :class="{ active: memberModelMode(selectedCustomMember) === 'fixed' }"
                          @click="setMemberModelMode(selectedCustomMember, 'fixed')"
                        >固定模型</button>
                        <button
                          type="button"
                          :class="{ active: memberModelMode(selectedCustomMember) === 'auto' }"
                          @click="setMemberModelMode(selectedCustomMember, 'auto')"
                        >主代理指定</button>
                      </div>
                    </div>
                    <div v-if="memberModelMode(selectedCustomMember) === 'fixed'" class="tse-grid">
                      <label class="tse-field">指定模型
                        <select
                          class="tse-select"
                          :value="selectedCustomMember.modelKey ?? ''"
                          @change="selectedCustomMember.modelKey = ($event.target as HTMLSelectElement).value"
                        >
                          <option value="" disabled>选择一个模型</option>
                          <option v-for="m in enabledModelChoices" :key="m.key" :value="m.key">
                            {{ m.profileName }} · {{ m.model }}
                          </option>
                        </select>
                      </label>
                      <label class="tse-field">推理强度
                        <select
                          class="tse-select"
                          :value="String(selectedCustomMember.reasoningEffort ?? 0)"
                          @change="selectedCustomMember.reasoningEffort = Number(($event.target as HTMLSelectElement).value)"
                        >
                          <option value="0">跟随模型默认</option>
                          <option value="1">低</option>
                          <option value="2">中</option>
                          <option value="3">高</option>
                          <option value="4">更高</option>
                        </select>
                      </label>
                    </div>
                    <template v-else-if="memberModelMode(selectedCustomMember) === 'auto'">
                      <div class="tse-tools-head">
                        <span>主 Agent 派发时用 model 参数从下面的范围里挑；不勾选＝可用全部授权模型</span>
                        <b>范围 {{ selectedMemberModels.length ? selectedMemberModels.length + ' 个' : '不限' }}</b>
                      </div>
                      <div class="tse-tool-box">
                        <template v-if="selectedMemberModels.length">
                          <span
                            v-for="item in selectedMemberModels"
                            :key="item.key"
                            class="tse-tool-chip"
                            :class="{ legacy: !item.known }"
                            :title="item.key"
                          >
                            {{ item.title }}
                            <i role="button" tabindex="0" title="移出" @click.stop="toggleMemberModel(item.key)" @keydown.enter.stop="toggleMemberModel(item.key)">×</i>
                          </span>
                        </template>
                        <span v-else class="tse-tools-empty">不限范围：主 Agent 可从「运行与权限」授权的子智能体模型里任意指定。</span>
                      </div>
                      <button type="button" class="tse-pick-btn" :disabled="!enabledModelChoices.length" @click="openMemberPicker('models')">
                        <AppIcon name="plus" :size="13" />选择可指定范围
                      </button>
                      <p v-if="!enabledModelChoices.length" class="tse-note">还没有已启用的模型。先到「模型启用」打开模型，再给专家指定。</p>
                      <label class="tse-field" style="max-width:180px">推理强度
                        <select
                          class="tse-select"
                          :value="String(selectedCustomMember.reasoningEffort ?? 0)"
                          @change="selectedCustomMember.reasoningEffort = Number(($event.target as HTMLSelectElement).value)"
                        >
                          <option value="0">跟随模型默认</option>
                          <option value="1">低</option>
                          <option value="2">中</option>
                          <option value="3">高</option>
                          <option value="4">更高</option>
                        </select>
                      </label>
                    </template>
                    <template v-else>
                      <p class="tse-hint">跟随主会话当前模型与推理强度；切换主对话模型时子代理一起变。</p>
                    </template>

                    <div class="tse-sec"><em>06</em>特殊工具</div>
                    <div class="tse-tools-head">
                      <span>基础工具自动继承；这里只追加特殊工具（如 doc_create / xlsx_create），不是白名单</span>
                      <b>已追加 {{ (selectedCustomMember.tools || []).length }} 个</b>
                    </div>
                    <div class="tse-tool-box">
                      <template v-if="selectedMemberTools.length">
                        <span
                          v-for="item in selectedMemberTools"
                          :key="item.name"
                          class="tse-tool-chip"
                          :class="{ legacy: !item.known }"
                          :title="item.name"
                        >
                          {{ item.title }}
                          <i role="button" tabindex="0" title="取消追加" @click.stop="toggleMemberTool(selectedCustomMemberIndex, item.name)" @keydown.enter.stop="toggleMemberTool(selectedCustomMemberIndex, item.name)">×</i>
                        </span>
                      </template>
                      <span v-else class="tse-tools-empty">还没有特殊工具；读文件、搜索、写文件等基础工具已经自动可用。</span>
                    </div>
                    <button type="button" class="tse-pick-btn" @click="openMemberPicker('tools')">
                      <AppIcon name="plus" :size="13" />从工具清单追加
                    </button>
                    <p v-if="unknownMemberTools.length" class="tse-hint">
                      清单里已不存在、但配置里保留的工具：{{ unknownMemberTools.join('、') }}
                    </p>

                    <div class="tse-sec"><em>07</em>权限</div>
                    <p class="tse-note">{{ memberPermSummary(selectedCustomMember) }}</p>

                    <div class="tse-sec"><em>08</em>预算</div>
                    <div class="tse-grid">
                      <label class="tse-field">最大步数（1–16，硬上限）
                        <input v-model.number="selectedCustomMember.maxSteps" class="tse-input" type="number" min="1" max="16" />
                      </label>
                    </div>
                    <p class="tse-hint">时间预算跟随父级会话：{{ form.maxSeconds > 0 ? `${form.maxSeconds} 秒` : '不限' }}；子代理不单独设时长。</p>

                    <label class="tse-field">专属系统提示词
                      <textarea v-model="selectedCustomMember.systemPrompt" class="tse-area" placeholder="定义该成员的工作风格与输出规范"></textarea>
                    </label>
                  </template>

                  <div class="tse-sec"><em>09</em>交接</div>
                  <label class="tse-field">产物交给谁、用什么格式
                    <input v-model="selectedCustomMember.handoff" class="tse-input" placeholder="如：把结论交给 edit 成员，附文件路径与待改行号" />
                  </label>

                  <div class="tse-sec"><em>10</em>验收</div>
                  <label class="tse-field">验收标准（一行一条，写进子任务简报）
                    <textarea
                      :value="(selectedCustomMember.acceptance || []).join('\n')"
                      class="tse-area"
                      placeholder="结论必须带文件路径与行号&#10;改动只限指定文件，不新增依赖"
                      @change="setMemberLines(selectedCustomMemberIndex, 'acceptance', ($event.target as HTMLTextAreaElement).value)"
                    ></textarea>
                  </label>

                  <div class="tse-sec"><em>＋</em>配合模式</div>
                  <p class="tse-hint">告诉主 Agent 这个成员能参与哪些编排方式；不选则按默认派发处理。</p>
                  <div class="collab-mode-grid">
                    <button
                      v-for="mode in COLLAB_MODES"
                      :key="mode.id"
                      type="button"
                      class="collab-mode"
                      :class="{ active: (selectedCustomMember.modes || []).includes(mode.id) }"
                      @click="toggleMemberMode(selectedCustomMemberIndex, mode.id)"
                    >
                      <strong>{{ (selectedCustomMember.modes || []).includes(mode.id) ? '✓ ' : '' }}{{ mode.label }}</strong><small>{{ mode.desc }}</small>
                    </button>
                  </div>
                </div>

                <footer class="tse-foot">
                  <span class="tse-hint">改动会随右下角「保存并应用」一起写入</span>
                  <button type="button" class="tse-primary" @click="closeTeamEditor">完成</button>
                </footer>
              </div>
            </el-drawer>

            <el-drawer
              v-model="memberPickerOpen"
              :with-header="false"
              size="760px"
              append-to-body
              class="member-picker-drawer"
              modal-class="member-picker-overlay"
            >
              <div class="tpk">
                <header class="tpk-head">
                  <div v-if="memberPickerDetail" class="tpk-title">
                    <button class="tpk-back" type="button" @click="closeMemberPickerDetail">← 返回列表</button>
                    <strong>{{ memberPickerDetail.title }}</strong>
                    <span>{{ memberPickerDetail.tool ? '工具' : '技能' }}</span>
                  </div>
                  <template v-else>
                    <div class="tpk-title">
                      <strong>{{ memberPickerCopy.title }}</strong>
                      <span>{{ memberPickerItems.length }} 个可选 · {{ memberPickerCopy.hint }}「{{ selectedCustomMember?.name || '该成员' }}」</span>
                    </div>
                    <label class="tpk-search">
                      <AppIcon name="search" :size="13" />
                      <input v-model="memberPickerQuery" :placeholder="`搜索${memberPickerCopy.noun}、用途或分类…`" />
                      <button v-if="memberPickerQuery" type="button" class="tpk-clear" @click="memberPickerQuery = ''">×</button>
                    </label>
                    <div class="tpk-filters">
                      <button type="button" :class="{ active: memberPickerGroup === 'all' }" @click="memberPickerGroup = 'all'">
                        全部 <em>{{ memberPickerItems.length }}</em>
                      </button>
                      <button
                        v-for="group in memberPickerGroups"
                        :key="group.key"
                        type="button"
                        :class="{ active: memberPickerGroup === group.key }"
                        @click="memberPickerGroup = group.key"
                      >
                        {{ group.label }} <em>{{ group.count }}</em>
                      </button>
                    </div>
                  </template>
                </header>

                <div v-if="memberPickerDetail" class="tpk-detail">
                  <p class="tpk-detail-desc">{{ memberPickerDetail.summary }}</p>
                  <dl class="tpk-detail-meta">
                    <template v-for="row in memberPickerDetailRows(memberPickerDetail)" :key="row.k">
                      <dt>{{ row.k }}</dt>
                      <dd>{{ row.v }}</dd>
                    </template>
                  </dl>
                  <template v-if="memberPickerDetail.tool">
                    <h4 class="tpk-detail-h">参数</h4>
                    <pre class="tpk-detail-code">{{ memberPickerParams(memberPickerDetail) }}</pre>
                  </template>
                  <template v-else>
                    <h4 class="tpk-detail-h">SKILL.md</h4>
                    <p v-if="memberPickerLoading" class="tpk-detail-hint">读取中…</p>
                    <div v-else-if="memberPickerBody" class="tpk-detail-md ai-markdown" v-html="skillMd.render(memberPickerBody)" />
                    <p v-else class="tpk-detail-hint">读不到正文，可能已被移动或删除。</p>
                  </template>
                </div>

                <div v-else-if="memberPickerList.length" class="tpk-grid">
                  <div
                    v-for="item in memberPickerList"
                    :key="item.id"
                    class="tpk-card"
                    :class="{ picked: memberPickerDraft.includes(item.id) }"
                    role="button"
                    tabindex="0"
                    :aria-pressed="memberPickerDraft.includes(item.id)"
                    @click="toggleMemberPickerItem(item.id)"
                    @keydown.enter.prevent="toggleMemberPickerItem(item.id)"
                    @keydown.space.prevent="toggleMemberPickerItem(item.id)"
                  >
                    <div :class="item.iconClass" :data-domain="item.domain" :data-kind="item.skillKind">
                      <span v-if="item.mark" class="tpk-mark">{{ item.mark }}</span>
                      <AppIcon v-else :name="item.icon" :size="17" :stroke-width="1.7" />
                    </div>
                    <div class="tpk-body">
                      <strong>{{ item.title }}</strong>
                      <p>{{ item.summary }}</p>
                      <div class="tpk-tags">
                        <span
                          v-for="(tag, i) in item.tags"
                          :key="`${item.id}-${i}`"
                          class="tool-market-tag"
                          :class="{ 'is-domain': i === 0 && !!item.domain }"
                          :data-domain="item.domain"
                        >{{ tag }}</span>
                        <button
                          v-if="memberPickerKind !== 'models'"
                          class="tpk-more"
                          type="button"
                          :aria-label="`查看 ${item.title} 的详情`"
                          @click.stop="openMemberPickerDetail(item)"
                        >详情</button>
                      </div>
                    </div>
                    <span class="tpk-check">{{ memberPickerDraft.includes(item.id) ? '✓' : '' }}</span>
                  </div>
                </div>
                <div v-else class="tpk-empty">
                  <p>{{ memberPickerCopy.empty }}</p>
                  <button
                    v-if="memberPickerKind === 'tools' && !toolsLoading"
                    type="button"
                    class="tpk-ghost"
                    @click="loadTools(true)"
                  >重新读取工具</button>
                  <button
                    v-else-if="memberPickerKind === 'skills' && !skills.length"
                    type="button"
                    class="tpk-ghost"
                    @click="ensureSkills().then(() => void 0)"
                  >重新读取技能</button>
                </div>

                <footer class="tpk-foot">
                  <template v-if="memberPickerDetail">
                    <span class="tpk-foot-copy">
                      该{{ memberPickerDetail.tool ? '工具' : '技能' }}
                      <b>{{ memberPickerDraft.includes(memberPickerDetail.id) ? '已勾选' : '未勾选' }}</b>
                    </span>
                    <div class="tpk-acts">
                      <button type="button" class="tpk-ghost" @click="closeMemberPickerDetail">返回列表</button>
                      <button type="button" class="tpk-primary" @click="toggleMemberPickerItem(memberPickerDetail.id)">
                        {{ memberPickerDraft.includes(memberPickerDetail.id) ? '取消勾选' : '勾选这个' }}
                      </button>
                    </div>
                  </template>
                  <template v-else>
                    <span class="tpk-foot-copy">已选 <b>{{ memberPickerDraft.length }}</b> 个{{ memberPickerCopy.noun }}</span>
                    <div class="tpk-acts">
                      <button type="button" class="tpk-ghost" :disabled="!memberPickerList.length" @click="pickerSelectAll">全选当前筛选</button>
                      <button type="button" class="tpk-ghost" :disabled="!memberPickerDraft.length" @click="pickerClearAll">清空</button>
                      <button type="button" class="tpk-ghost" @click="memberPickerOpen = false">取消</button>
                      <button type="button" class="tpk-primary" @click="commitMemberPicker">确定</button>
                    </div>
                  </template>
                </footer>
              </div>
            </el-drawer>
          </div>

      </section>

      <section v-if="tab === 'runtime'" class="ags-section runtime-page">
        <div class="rt-subnav-wrap">
          <div class="rt-subnav" role="tablist" aria-label="运行与权限分区">
            <button
              v-for="item in runtimeSections"
              :key="item.id"
              type="button"
              :class="{ active: runtimeSection === item.id }"
              @click="runtimeSection = item.id"
            >{{ item.label }}</button>
          </div>
        </div>
        <div v-if="runtimeSection === 'kernel'" class="rt-section">
          <div class="rt-head">
            <div>
              <h3>运行环境</h3>
              <p>默认工作区已经填好，不需要留空：不挂目录的项目和主对话都使用这个目录。要操作别的真实目录，请在左侧栏新建项目。</p>
            </div>
            <button type="button" class="rt-ghost" @click="probe">检测 Python 与内核</button>
          </div>
          <div class="rt-card rt-env">
            <div v-for="item in [{key:'kernelRoot',label:'内核'},{key:'workspaceRoot',label:'默认工作区'},{key:'dataDir',label:'数据'}]" :key="item.key" class="rt-row">
              <span class="rt-label">{{ item.label }}</span>
              <input v-model="form[item.key as 'kernelRoot']" class="ags-field" :placeholder="item.key === 'kernelRoot' ? '留空使用内置内核' : item.key === 'workspaceRoot' ? (defaultWorkspaceLoading ? '正在解析默认工作区…' : defaultWorkspacePath || '默认工作区') : '留空使用应用数据目录'" />
              <button type="button" @click="pickDir(item.key as 'kernelRoot')">选择</button>
            </div>
            <div class="rt-row">
              <span class="rt-label">Python</span>
              <input v-model="form.pythonPath" class="ags-field" placeholder="留空使用内置 Python 3.11" />
              <span class="rt-row-note">留空即内置运行时</span>
            </div>
            <p v-if="defaultWorkspacePath" class="rt-footnote">当前默认工作区：<code>{{ defaultWorkspacePath }}</code></p>
          </div>
        </div>

        <div v-if="runtimeSection === 'permissions'" class="rt-section">
          <div class="rt-head">
            <div>
              <h3>权限与能力</h3>
              <p>预设与逐项授权点选后立即保存生效；其余开关仍按底部「保存并应用」。超出父级授权池的范围会被内核直接拒绝。</p>
            </div>
            <div class="rt-head-actions">
              <span class="cap-badge">{{ capability ? capability.preset + ' · ' + capability.presetLabel : CAPABILITY_PRESETS.find((p) => p.id === currentPreset)?.label }}</span>
              <button type="button" class="rt-ghost" :disabled="capabilityLoading" @click="loadCapabilities()">{{ capabilityLoading ? '读取中…' : '刷新' }}</button>
            </div>
          </div>
          <div class="rt-card cap-panel">
            <div class="cap-presets">
              <button v-for="preset in CAPABILITY_PRESETS" :key="preset.id" type="button" :class="['cap-preset-btn', { active: presetActive(preset.id) }]" @click="setMode(preset.id)">
                <strong>{{ preset.label }}</strong><small>{{ preset.desc }}</small>
              </button>
            </div>
            <div class="cap-matrix">
              <div v-for="domain in capability?.domains || []" :key="domain.id" class="cap-domain" :class="{ unmanaged: !domain.managed }">
                <div class="cap-domain-head">
                  <span>{{ domain.label }}</span>
                  <span v-if="!domain.managed" class="cap-tag">未接管</span>
                </div>
                <div v-for="action in domain.actions" :key="action.id" class="cap-action">
                  <span class="cap-action-label">{{ action.label }}</span>
                  <span v-if="!action.scopes.length" class="cap-none">未授权</span>
                  <code v-for="scope in action.scopes" :key="scope" class="cap-scope" :title="scope">{{ scope }}</code>
                  <span v-if="action.source && action.source !== 'default' && action.scopes.length" class="cap-source">{{ capSource(action.source) }}</span>
                </div>
                <p v-if="domain.note" class="cap-note">{{ domain.note }}</p>
                <p v-if="capDomainHint(domain.id)" class="cap-note">{{ capDomainHint(domain.id) }}</p>
                <div v-if="domain.id === 'fs'" class="cap-add">
                  <input v-model="grantDraft.path" class="ags-field" placeholder="追加全局授权目录（绝对路径）" @keyup.enter="addGrant('read')" />
                  <button type="button" class="cap-add-btn cap-add-pick" title="从磁盘选择目录" @click="pickGrantDir">选择</button>
                  <button type="button" class="cap-add-btn" @click="addGrant('read')">授权读</button>
                  <button type="button" class="cap-add-btn" @click="addGrant('write')">授权读写</button>
                </div>
              </div>
            </div>
            <p v-if="capabilityError" class="cap-error">{{ capabilityError }}</p>
            <div v-if="(form.capabilityGrants?.fsRead.length || form.capabilityGrants?.fsWrite.length)" class="cap-grants">
              <span class="cap-grants-title">全局逐项授权</span>
              <span v-for="target in form.capabilityGrants?.fsRead || []" :key="'r' + target" class="cap-grant-chip">读 · {{ target }}<button type="button" @click="removeGrant('read', target)">×</button></span>
              <span v-for="target in form.capabilityGrants?.fsWrite || []" :key="'w' + target" class="cap-grant-chip">写 · {{ target }}<button type="button" @click="removeGrant('write', target)">×</button></span>
            </div>
            <div class="rt-divider"></div>
            <label class="rt-field-block">额外命令白名单（逗号分隔）
              <input :value="form.shellAllowlist.join(',')" class="ags-field" placeholder="例如 cargo,ruff" @change="setList('shellAllowlist', ($event.target as HTMLInputElement).value)" />
            </label>
          </div>
        </div>

        <div class="rt-cols">
          <div v-if="runtimeSection === 'loop'" class="rt-section">
            <div class="rt-head">
              <div><h3>Agent 循环</h3><p>单次任务的步数、时长与并发上限。</p></div>
            </div>
            <div class="rt-card">
              <div class="rt-form-grid">
                <label>最大步数（默认 20，上限 60）
                  <input v-model.number="form.maxSteps" type="number" min="1" max="60" />
                </label>
                <label>时长上限（秒）
                  <input v-model.number="form.maxSeconds" type="number" min="0" />
                </label>
              </div>
              <label class="rt-field-block">单轮上下文预算（tokens，4096–1,000,000）
                <span class="rt-inline-action">
                  <input v-model.number="form.maxContextTokens" type="number" min="4096" max="1000000" step="4096" />
                  <button type="button" class="rt-ghost" @click="applyRecommendedContextBudget">按模型窗口推荐（{{ recommendedContextBudget() }}）</button>
                </span>
              </label>
              <label class="rt-field-block">并行工具调用数（1–16，默认 8）
                <input v-model.number="form.maxParallelTools" type="number" min="1" max="16" />
              </label>
              <label class="rt-field-block">运行中继续发消息
                <select v-model="form.followUpMode">
                  <option value="queue">排队：本轮结束后自动发送</option>
                  <option value="steer">引导：插入当前任务，下一次模型请求前生效</option>
                </select>
              </label>
            </div>
          </div>
          <aside v-if="runtimeSection === 'loop'" class="rt-aside">
            <div class="rt-aside-head"><strong>这些上限怎么生效</strong><span>保存后立即生效</span></div>
            <dl class="rt-aside-list">
              <div><dt>最大步数</dt><dd>单次任务最多发起多少轮模型请求。用完会先总结进度，回复「继续」可以接着做。</dd></div>
              <div><dt>时长上限</dt><dd>填 0 表示不限制；到达上限会中止本轮并保留执行轨迹。</dd></div>
              <div><dt>上下文预算</dt><dd>这是单轮请求预算，不是模型原生窗口。值过大会增加费用，过小会频繁压缩。</dd></div>
              <div><dt>并行工具</dt><dd>只作用于只读、检索、抓取类调用；写操作仍然串行，避免相互覆盖。</dd></div>
            </dl>
            <p class="rt-aside-note">建议先保持默认：20 步、8 路并行，遇到长任务再单独放宽。</p>
          </aside>

          <div v-if="runtimeSection === 'team'" class="rt-section">
            <div class="rt-head">
              <div><h3>子智能体</h3><p>递归深度、并行宽度与派发边界。</p></div>
            </div>
            <div class="rt-card">
              <div class="rt-form-grid">
                <label>最大递归深度（1–3）
                  <input v-model.number="form.subagentMaxDepth" type="number" min="1" max="3" />
                </label>
                <label>并行数量上限（1–8）
                  <input v-model.number="form.subagentMaxWidth" type="number" min="1" max="8" />
                </label>
              </div>
              <div class="rt-block-title">外部 CLI 专家</div>
              <p class="rt-footnote">Pi 等外部 CLI 已改成团队里的可选专家，不再按代码模式自动注入，也不再强制把新建/大改代码派给它。需要时在「我的团队」里手动创建或选择。</p>
            </div>
          </div>
          <aside v-if="runtimeSection === 'team'" class="rt-aside">
            <div class="rt-aside-head"><strong>派发边界</strong><span>团队与模型分开管理</span></div>
            <dl class="rt-aside-list">
              <div><dt>递归深度</dt><dd>1 表示主代理只向下派一层；数值越大链路越长，出错后也更难回收。</dd></div>
              <div><dt>并行宽度</dt><dd>同一轮最多同时派几个子智能体；实际还会受启用模型与工具限流影响。</dd></div>
              <div><dt>模型范围</dt><dd>专家只能从已启用模型里选，入口在「模型 → 模型启用」；团队页不再重复配置模型池。</dd></div>
              <div><dt>外部 CLI</dt><dd>CLI 专家当子代理时由内核调用；勾选「可当主代理」后由通用 cli-main 直接启动，不再套内核人设。Pi 是其中一种预设。</dd></div>
            </dl>
            <p class="rt-aside-note">先用 1 层深度、2–3 路并行；确认团队分工稳定后再加宽。</p>
          </aside>
        </div>

        <div v-if="runtimeSection === 'web'" class="rt-section">
          <div class="rt-head">
            <div>
              <h3>网页搜索与获取</h3>
              <p>联网能力的开关、提供方与内网访问边界。</p>
            </div>
            <label class="ags-check rt-head-toggle"><input v-model="form.allowWeb" type="checkbox" />启用联网能力</label>
          </div>
          <div class="rt-card">
            <div class="rt-form-grid">
              <label>网页搜索提供方
                <select v-model="form.webSearchProvider" :disabled="form.allowWeb === false">
                  <option value="auto">自动选择（DeepSeek 服务端搜索，需要 DeepSeek Key；配了搜索 Key 时可再试 Search API）</option>
                  <option value="deepseek">DeepSeek 服务端搜索</option>
                  <option value="deepseek_api">DeepSeek Search API</option>
                  <option value="custom">自定义 Search API</option>
                </select>
              </label>
              <label>网页获取提供方
                <select v-model="form.webFetchProvider" :disabled="form.allowWeb === false">
                  <option value="local">本机直接获取（免费，可访问内网和本机；不支持 JS 渲染与 PDF）</option>
                  <option value="jina">Jina Reader (r.jina.ai，适合动态网页，失败自动回退本机)</option>
                </select>
              </label>
            </div>
            <div v-if="['deepseek_api', 'custom'].includes(form.webSearchProvider || '')" class="rt-form-grid">
              <label>搜索 API Key（DeepSeek Search API 留空则复用当前 DeepSeek Key）
                <input v-model="form.webSearchApiKey" type="password" class="ags-field" placeholder="sk-... / Bearer Token" />
              </label>
              <label>搜索服务地址（可选，SearXNG / 自定义必填）
                <input v-model="form.webSearchBaseUrl" class="ags-field" placeholder="留空使用 DeepSeek 默认地址；自定义时必填" />
              </label>
            </div>
            <label class="ags-check rt-check">
              <input v-model="form.webAllowPrivateNetwork" type="checkbox" :disabled="form.allowWeb === false" />
              允许网页获取工具访问本机（localhost）和局域网内网地址
            </label>
          </div>
        </div>

        <div v-if="runtimeSection === 'behavior'" class="rt-section">
          <div class="rt-head">
            <div><h3>行为与记录</h3><p>审批方式、界面操作与执行轨迹。</p></div>
          </div>
          <div class="rt-card rt-toggle-grid">
            <label class="ags-check"><input :checked="form.allowUi !== false" type="checkbox" @change="form.allowUi = ($event.target as HTMLInputElement).checked" />允许操控 MdPad 界面（打开/切换选项卡、展开分类、切换视图，独立于文件写权限）</label>
            <label class="ags-check"><input v-model="form.fileReviewMode" type="checkbox" />开启文件修改行级审查（显示红色删除与绿色新增，支持逐段 Yes/No 与 Ctrl+Shift+Y 一键接受）</label>
            <label class="ags-check"><input v-model="form.delegate" type="checkbox" />允许并行派发子代理与团队成员</label>
            <label class="ags-check"><input :checked="settings.aiActivityDefaultExpanded" type="checkbox" @change="toggleActivityExpanded(($event.target as HTMLInputElement).checked)" />AI 对话默认展开执行轨迹（关闭时可一键总体展开）</label>
            <label class="ags-check"><input v-model="form.planApproval" type="checkbox" />首次计划出现后暂停并等待批准</label>
            <label class="ags-check"><input v-model="form.traceEnabled" type="checkbox" />保存完整 JSONL 轨迹到数据目录</label>
          </div>
        </div>
      </section>

    </main>

    <footer class="ags-foot"><span>{{ status }}</span><button type="button" class="primary" @click="save()">保存并应用</button></footer>
  </div>
</template>

<style scoped>
.ags{position:relative;display:grid;grid-template-columns:176px minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto;flex:1;min-width:0;min-height:0;height:100%;background:transparent;color:var(--el-text-color-primary);font-size:12px}
/* 一级导航走 TRAE 设置页的左侧竖栏：内容区独占剩余宽度，不再被横向标签挤成一条窄带 */
.ags-tabs{display:flex;flex-direction:column;grid-column:1;grid-row:1;gap:2px;min-height:0;overflow-y:auto;padding:10px 8px;border-top:0;border-right:1px solid var(--md-border);border-bottom:0;background:var(--md-soft-bg)}
.ags-tabs button{padding:7px 10px;border:0;border-radius:6px;background:none;text-align:left;white-space:nowrap;cursor:pointer;color:var(--el-text-color-secondary);font-size:12px}
.ags-tabs button:hover{background:var(--md-hover);color:var(--el-text-color-primary)}
.ags-tabs button.active{border-bottom-color:transparent;background:var(--md-surface);color:var(--el-color-primary);font-weight:600;box-shadow:inset 0 0 0 1px var(--md-border)}
.ags-body{grid-column:2;grid-row:1;flex:1;min-width:0;min-height:0;overflow:auto;scrollbar-gutter:stable;padding:16px 18px}
.ags-body-fixed{display:flex;flex-direction:column;overflow:hidden}
/* 技能详情：整页锁定外层滚动，只由详情卡内部滚动，头部永不与正文重叠 */
.ags-body-lock{display:flex;flex-direction:column;overflow:hidden}
.ags-body-lock>.ext-section{flex:1;min-height:0}
.ags-body-lock .skill-panel{flex:1;min-height:0}
.ags-body-lock .skill-panel>.skill-shell{flex:1;min-height:0}
.ags-body-lock .skill-detail{flex:1;min-height:0}
.ags-body-fixed>.model-section{flex:1;height:auto;min-height:0}
.ags-body-fixed .model-shell{flex:1;height:auto;min-height:0}
.ags-section{display:flex;flex-direction:column;gap:10px}
/* 运行与权限：整宽分区卡片，不再把内容挤在 720px 左栏里
   参考 TRAE 设置页：标题 + 说明在左，动作在右；卡片占满可用宽度，内部再分栏。 */
.runtime-page{max-width:none;gap:18px}
.rt-block-title {
  margin-top: 8px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  font-weight: 600;
}
.rt-inline-action { display: flex; align-items: center; gap: 8px; }
.rt-inline-action input { flex: 1; min-width: 0; }
.rt-inline-action button { align-self: stretch; }
.rt-seg {
  display: inline-flex;
  align-self: flex-start;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--md-border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--md-surface) 60%, transparent);
}
.rt-seg button {
  border: 0;
  background: transparent;
  color: var(--el-text-color-secondary);
  border-radius: 5px;
  padding: 4px 8px;
  font-size: 10.5px;
  cursor: pointer;
}
.rt-seg button.active {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
  font-weight: 600;
}
.rt-subnav-wrap{
  position:sticky;
  top:calc(-1 * var(--ags-body-pad-y, 20px));
  z-index:5;
  padding:14px 18px 10px;
  margin:0 -18px 10px;
  background:var(--md-surface);
  box-shadow:0 10px 14px -14px color-mix(in srgb,#000 32%,transparent);
}
.rt-section{display:flex;flex-direction:column;gap:8px;min-width:0}
.rt-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:0 2px}
.rt-head h3{margin:0 0 3px;font-size:13px;font-weight:650;letter-spacing:.01em}
.rt-head p{margin:0;max-width:78ch;font-size:11.5px;line-height:1.55;color:var(--el-text-color-secondary)}
.rt-head-actions{display:flex;align-items:center;gap:8px;flex:0 0 auto}
.rt-ghost{align-self:flex-start!important;height:var(--md-control-h)!important;padding:0 10px!important;border:0!important;border-radius:var(--md-radius-sm)!important;background:var(--md-soft-bg)!important;color:var(--el-text-color-regular)!important;font-size:var(--md-font-meta)!important;cursor:pointer;white-space:nowrap}
.rt-ghost:hover{background:var(--md-hover)!important;color:var(--el-text-color-primary)!important}
.rt-ghost:disabled{opacity:.45}
.rt-card{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border:1px solid var(--md-line);border-radius:12px;background:var(--md-surface)}
.rt-env{gap:0;padding-top:10px;padding-bottom:12px}
.rt-row{display:grid;grid-template-columns:88px minmax(0,1fr) auto;align-items:center;gap:10px;padding:9px 0;border-top:1px dashed var(--md-border)}
.rt-row:first-child{border-top:0;padding-top:2px}
.rt-label{font-size:11.5px;color:var(--el-text-color-secondary);white-space:nowrap}
.rt-row button{align-self:center!important;height:var(--md-control-h)!important;padding:0 10px!important;border:0!important;border-radius:var(--md-radius-sm)!important;background:var(--md-soft-bg)!important;color:var(--el-text-color-regular)!important;font-size:var(--md-font-meta)!important;cursor:pointer}
.rt-row button:hover{background:var(--md-hover)!important;color:var(--el-text-color-primary)!important}
.rt-row-note{font-size:10.5px;color:var(--el-text-color-placeholder);white-space:nowrap}
.rt-footnote{margin:4px 0 0;font-size:11px;line-height:1.55;color:var(--el-text-color-secondary)}
.rt-footnote code{padding:1px 5px;border-radius:4px;background:var(--md-soft-bg);font-size:10.5px;word-break:break-all}
.rt-divider{height:1px;margin:2px 0;background:var(--md-border)}
.rt-field-block{display:flex;flex-direction:column;gap:6px;font-size:11.5px;color:var(--el-text-color-regular)}
.rt-field-block select{height:30px;padding:0 8px;border:1px solid var(--md-line);border-radius:7px;background:var(--md-surface);color:inherit;font:inherit}
.rt-cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;align-items:start}
.rt-aside{display:flex;flex-direction:column;gap:12px;padding:16px 17px;border:1px solid var(--md-line);border-radius:12px;background:color-mix(in srgb,var(--md-soft-bg) 62%,var(--md-surface))}
.rt-aside-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding-bottom:10px;border-bottom:1px solid var(--md-line)}
.rt-aside-head strong{font-size:12.5px;color:var(--el-text-color-primary)}
.rt-aside-head span{flex:0 0 auto;font-size:10.5px;color:var(--el-text-color-placeholder)}
.rt-aside-list{display:flex;flex-direction:column;gap:11px;margin:0}
.rt-aside-list>div{display:grid;grid-template-columns:72px minmax(0,1fr);gap:10px}
.rt-aside-list dt{margin:0;font-size:11.5px;font-weight:600;color:var(--el-text-color-primary)}
.rt-aside-list dd{margin:0;font-size:11px;line-height:1.6;color:var(--el-text-color-secondary)}
.rt-aside-note{margin:0;padding-top:10px;border-top:1px dashed var(--md-line);font-size:10.5px;line-height:1.55;color:var(--el-text-color-placeholder)}
.rt-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.rt-form-grid>label{display:flex;flex-direction:column;gap:5px;font-size:11.5px;color:var(--el-text-color-regular)}
.rt-check{margin-top:2px}
.rt-toggle-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 18px}
.rt-toggle-grid .ags-check{flex-direction:row!important;align-items:flex-start!important;gap:7px;line-height:1.5;color:var(--el-text-color-regular)}
.rt-toggle-grid .ags-check input{margin-top:2px}
.rt-head-toggle{flex:0 0 auto;align-self:center;font-size:11.5px;white-space:nowrap}
@media (max-width: 900px){.rt-cols,.rt-toggle-grid,.rt-form-grid{grid-template-columns:1fr}}
@media (max-width: 900px){
  .ags{grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr) auto}
  .ags-tabs{grid-column:1;grid-row:1;flex-direction:row;overflow-x:auto;overflow-y:hidden;padding:6px;border-right:0;border-bottom:1px solid var(--md-border)}
  .ags-tabs button{padding:6px 9px}
  .ags-body{grid-column:1;grid-row:2;--ags-body-pad-y:12px;padding:12px}
  .ags-foot{grid-row:3}
}
.ags-section label{display:flex;flex-direction:column;gap:4px}
.ags-row{display:flex;align-items:center;gap:6px}.ags-row label{flex:1}.ags-row strong{margin-right:auto}.ags-row .ags-field{flex:1;min-width:0;width:auto}
.tool-scope{display:flex;gap:4px;padding:2px;border:1px solid var(--md-border);border-radius:6px;background:var(--md-soft-bg)}
.tool-scope button{flex:1;padding:5px 8px;border:0;border-radius:4px;background:transparent;color:var(--el-text-color-secondary);font:inherit;font-size:10px;cursor:pointer}
.tool-scope button.active{background:var(--md-surface);color:var(--el-color-primary);box-shadow:0 1px 3px rgb(0 0 0 / 8%)}
.ags-field,.ags-section select,.ags-section input[type=number]{box-sizing:border-box;width:100%;padding:6px 8px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:inherit;font:inherit}
.ags-area{box-sizing:border-box;width:100%;min-height:110px;resize:vertical;padding:8px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:inherit;font:12px/1.5 ui-monospace,Consolas,monospace}.ags-area.small{min-height:58px}.ags-area.tall{min-height:240px}
.ags-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.ags-check{flex-direction:row!important;align-items:center;gap:6px}.ags-check input{width:auto}.ags-check span{margin-left:auto;color:gray;font-size:10px}
.ags-section button{align-self:flex-start;padding:5px 9px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:inherit;cursor:pointer;white-space:nowrap}.ags-section button:disabled{opacity:.45}.ags-section button.danger{color:#b33}
.ags-card{padding:8px;border:1px solid var(--md-border);border-radius:6px}.ags-card p{margin:5px 0;color:color-mix(in srgb,var(--el-text-color-primary) 65%,transparent);line-height:1.45;word-break:break-word}.ags-card .ags-row button{margin-left:auto}
.ags-tool-group{display:flex;flex-direction:column;gap:6px;margin-top:4px}
.ags-tool-group-head{display:flex;align-items:center;justify-content:space-between;padding:4px 2px;border-bottom:1px solid var(--md-border);font-size:11px;color:var(--el-text-color-secondary)}
.ags-tool-group-head span{padding:0 6px;border-radius:8px;background:var(--md-soft-bg);font-size:10px}
.tool-scope.compact{flex:0 0 auto}
.ext-tools{display:flex;flex-direction:column;gap:8px}
.tool-cat-pills{display:flex;flex-wrap:wrap;gap:5px}
.tool-cat-pills button{padding:3px 9px;border:1px solid var(--md-border);border-radius:12px;background:var(--md-soft-bg);color:var(--el-text-color-secondary);font-size:10.5px;cursor:pointer}
.tool-cat-pills button.active{border-color:var(--el-color-primary);background:var(--el-color-primary-light-9);color:var(--el-color-primary);font-weight:600}
.tool-empty{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:20px 16px;border:1px dashed var(--md-border);border-radius:8px;background:var(--md-soft-bg)}
.tool-empty p{margin:0;font-size:12px;color:var(--el-text-color-secondary)}
.tool-source-badge{padding:1px 6px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-soft-bg);color:var(--el-text-color-secondary);font-size:9.5px;font-weight:500}
.tool-approval{display:flex;align-items:center;justify-content:flex-start;gap:8px}
.tool-approval span{margin-left:0;font-size:12px;color:var(--el-text-color-regular)}
.tool-raw{border-top:1px dashed var(--md-border);padding-top:8px}.tool-raw summary{cursor:pointer;font-size:12px;color:var(--el-text-color-secondary)}
.tool-raw pre{margin:8px 0 0;max-height:260px;overflow:auto;padding:10px;border-radius:8px;background:var(--md-soft-bg);font-size:11.5px;line-height:1.5;white-space:pre-wrap;word-break:break-all}
.tool-param-table{width:100%;border-collapse:collapse;font-size:11px}
.tool-param-table th,.tool-param-table td{padding:5px 6px;border:1px solid var(--md-border);text-align:left;vertical-align:top}
.tool-param-table th{background:var(--md-soft-bg);font-weight:600}
.tool-param-table th:nth-child(2){width:44px}
.tool-req{display:inline-block;padding:1px 5px;border-radius:8px;background:var(--md-soft-bg);color:var(--el-text-color-secondary);font-size:9.5px;white-space:nowrap}
.tool-req.on{background:color-mix(in srgb,var(--el-color-danger) 9%,transparent);color:var(--el-color-danger);font-weight:500}
.cap-panel{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface)}
.cap-head{display:flex;align-items:center;gap:8px}
.cap-head strong{font-size:13px}
.cap-badge{display:inline-flex;align-items:center;height:22px;padding:0 7px;border-radius:6px;background:color-mix(in srgb,var(--el-color-primary) 10%,transparent);color:var(--el-color-primary);font-size:var(--md-font-caption);font-weight:600}
.cap-refresh{margin-left:auto!important;padding:3px 10px!important;border:1px solid var(--md-border)!important;border-radius:5px!important;background:var(--md-soft-bg)!important;color:var(--el-text-color-regular)!important;font-size:11px!important;cursor:pointer}
.cap-presets{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.cap-preset-btn{display:flex!important;flex-direction:column;align-items:flex-start;justify-content:flex-start;gap:3px;min-height:64px;padding:11px 12px!important;border:1px solid var(--md-border)!important;border-radius:8px!important;background:var(--md-soft-bg)!important;color:var(--el-text-color-regular)!important;text-align:left;cursor:pointer}
.cap-preset-btn strong{font-size:12.5px;color:var(--el-text-color-primary)}
.cap-preset-btn small{font-size:10.5px;line-height:1.45;color:var(--el-text-color-secondary)}
.cap-preset-btn.active{border-color:var(--el-color-primary)!important;background:color-mix(in srgb,var(--el-color-primary) 8%,var(--md-surface))!important}
.cap-preset-btn.active strong{color:var(--el-color-primary)}
.cap-matrix{display:flex;flex-direction:column;border:1px solid var(--md-border);border-radius:6px;overflow:hidden}
.cap-domain{padding:7px 9px;border-top:1px solid var(--md-border)}
.cap-domain:first-child{border-top:0}
.cap-domain.unmanaged{background:var(--md-soft-bg)}
.cap-domain-head{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600}
.cap-tag{padding:1px 6px;border-radius:8px;background:color-mix(in srgb,var(--el-color-warning) 15%,transparent);color:var(--el-color-warning);font-size:10px;font-weight:500}
.cap-action{display:flex;align-items:center;flex-wrap:wrap;gap:5px;margin-top:5px}
.cap-action-label{min-width:44px;font-size:11px;color:var(--el-text-color-secondary)}
.cap-none{font-size:11px;color:var(--el-text-color-placeholder)}
.cap-scope{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 6px;border-radius:4px;background:var(--md-soft-bg);font-size:10.5px;color:var(--el-text-color-regular)}
.cap-source{font-size:10px;color:var(--el-text-color-placeholder)}
.cap-note{margin:4px 0 0;font-size:10.5px;color:var(--el-text-color-secondary)}
.cap-add{display:flex;align-items:center;gap:6px;margin-top:6px;flex-wrap:wrap}
.cap-add .ags-field{flex:1 1 160px;min-width:0;font-size:11px}
.cap-add-btn{padding:3px 8px!important;border:1px solid var(--md-border)!important;border-radius:5px!important;background:var(--md-surface)!important;color:var(--el-text-color-regular)!important;font-size:11px!important;white-space:nowrap;cursor:pointer}
.cap-error{margin:0;font-size:11px;color:var(--el-color-danger);line-height:1.5}
.cap-grants{display:flex;flex-wrap:wrap;align-items:center;gap:5px;padding-top:6px;border-top:1px dashed var(--md-border)}
.cap-grants-title{font-size:11px;color:var(--el-text-color-secondary)}
.cap-grant-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:2px 6px;border:1px solid var(--md-border);border-radius:10px;background:var(--md-soft-bg);font-size:10.5px;color:var(--el-text-color-regular)}
.cap-grant-chip button{padding:0 2px!important;border:0!important;background:none!important;color:var(--el-text-color-secondary)!important;font-size:12px!important;line-height:1;cursor:pointer}
.skill-kind-badge{padding:2px 7px;border-radius:10px;font-size:10px;background:var(--md-soft-bg);color:var(--el-text-color-secondary)}
.skill-kind-badge[data-kind='package']{background:color-mix(in srgb,var(--el-color-primary) 12%,transparent);color:var(--el-color-primary);font-weight:600}
.skill-scripts{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0}
.skill-scripts code{padding:1px 6px;border-radius:4px;background:var(--md-soft-bg);font-size:10px}
.skill-script-panel{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:4px 0 10px}
.skill-script-add{height:26px;padding:0 10px;border:1px dashed var(--md-border);border-radius: 6px;background:transparent;color:var(--el-text-color-secondary);font-size:12px;cursor:pointer}
.skill-script-add:hover{border-color:var(--el-color-primary);color:var(--el-color-primary)}
.proj-mem-list{display:flex;flex-direction:column;gap:6px;margin-top:4px}
.proj-mem-item{border:1px solid var(--md-border);border-radius:6px;overflow:hidden;background:var(--md-surface)}
.proj-mem-head{display:flex;align-items:center;justify-content:space-between;align-self:stretch;width:100%;padding:7px 9px;border:0;background:var(--md-soft-bg);color:inherit;text-align:left;cursor:pointer}
.proj-mem-head:hover{background:color-mix(in srgb,var(--el-color-primary) 6%,var(--md-soft-bg))}
.proj-mem-status{font-size:10px;color:var(--el-text-color-secondary)}
.proj-mem-status[data-has='true']{color:var(--el-color-success)}
.proj-mem-body{display:flex;flex-direction:column;gap:6px;padding:8px;border-top:1px solid var(--md-border)}
.eco-discover-bar{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:6px 8px;border:1px dashed color-mix(in srgb,var(--el-color-primary) 35%,var(--md-border));border-radius:6px;background:color-mix(in srgb,var(--el-color-primary) 5%,var(--md-surface));font-size:11px}
.eco-chip{padding:2px 8px;border:1px solid color-mix(in srgb,var(--el-color-primary) 30%,var(--md-border));border-radius:12px;background:var(--md-surface);color:var(--el-color-primary);font-size:10.5px;cursor:pointer}
.eco-chip:hover{background:var(--el-color-primary);color:#fff}
.subagent-pool{margin-top:6px;padding:8px;border:1px solid var(--md-border);border-radius:6px;background:var(--md-soft-bg);display:flex;flex-direction:column;gap:6px}
.model-enable { flex: 1; min-height: 0; overflow: auto; }
.model-enable-card { padding: 14px 16px; }
.model-enable-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; margin-bottom: 4px; }
.model-enable-head strong { display: block; font-size: 13px; }
.model-enable-head span { display: block; margin-top: 2px; color: var(--el-text-color-placeholder); font-size: 10.5px; }
.model-enable-bulk { display: flex; flex-wrap: wrap; gap: 4px; }
.model-enable-bulk button { padding: 3px 7px; border: 1px solid var(--md-border); border-radius: 5px; background: var(--md-surface); color: var(--el-text-color-secondary); font: inherit; font-size: 10px; cursor: pointer; }
.model-enable-bulk button:hover { border-color: var(--el-color-primary); color: var(--el-color-primary); }
.model-matrix { margin-top: 10px; overflow: hidden; border: 1px solid var(--md-border); border-radius: 8px; }
.model-matrix-head, .model-matrix-row { display: grid; grid-template-columns: minmax(0, 1fr) 64px; align-items: center; gap: 8px; padding: 7px 11px; }
.model-matrix-head { background: var(--md-soft-bg); color: var(--el-text-color-placeholder); font-size: 10px; }
.model-matrix-head span:not(:first-child), .model-matrix-switch { text-align: center; }
.model-matrix-row { border-top: 1px solid color-mix(in srgb, var(--md-border) 70%, transparent); font-size: 11px; }
.model-matrix-row:hover { background: color-mix(in srgb, var(--el-color-primary) 3%, transparent); }
.model-matrix-name { display: flex; min-width: 0; flex-direction: column; gap: 1px; }
.model-matrix-name b { overflow: hidden; font-size: 11.5px; font-weight: 550; text-overflow: ellipsis; white-space: nowrap; }
.model-matrix-name small { color: var(--el-text-color-placeholder); font-size: 9.5px; }
.model-matrix-switch { position: relative; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.model-matrix-switch input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.model-matrix-switch > span { position: relative; display: block; width: 24px; height: 14px; border-radius: 999px; background: color-mix(in srgb, var(--md-border) 76%, var(--el-text-color-placeholder)); transition: background .15s; }
.model-matrix-switch > span i { position: absolute; left: 2px; top: 2px; width: 10px; height: 10px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px color-mix(in srgb, #000 18%, transparent); transition: transform .15s; }
.model-matrix-switch input:checked + span { background: var(--el-color-primary); }
.model-matrix-switch input:checked + span i { transform: translateX(10px); }
.model-matrix-switch input:focus-visible + span { box-shadow: var(--md-focus-ring); }
.subagent-pool-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:6px}
.subagent-model-item{padding:4px 7px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface)}
.subagent-model-item span{margin-left:0!important;color:inherit!important;font-size:11px!important}
.subagent-model-item small{color:var(--el-text-color-secondary);font-weight:400}
.ags-preview{max-height:300px;overflow:auto;padding:8px;background:var(--md-soft-bg);font:11px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-word}
.ags-help{margin:0;color:color-mix(in srgb,var(--el-text-color-primary) 60%,transparent);line-height:1.5}
.ags-editor{display:flex;flex-direction:column;gap:8px}.ags-editor code{word-break:break-all}
.ags-path{display:grid;grid-template-columns:42px 1fr auto;align-items:center;gap:5px}.ags-path button{align-self:center!important}
.ags-foot{display:flex;grid-column:1/-1;grid-row:2;align-items:center;flex-wrap:wrap;gap:8px;padding:9px 12px;border-top:1px solid var(--md-border);background:var(--md-surface)}.ags-foot span{flex:1;min-width:0;font-size:11px;line-height:1.5;word-break:break-word}.ags-foot .primary{padding:6px 12px;border:0;border-radius:5px;background:var(--el-color-primary);color:#fff;cursor:pointer;margin-left:auto}

/* ---------------- 模型 / 供应商 ---------------- */
.model-section{display:flex;flex-direction:column;height:100%;min-height:460px;gap:8px}
.model-shell{display:grid;flex:1;grid-template-columns:220px minmax(0,1fr);height:auto;min-height:0;overflow:hidden;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface)}
.provider-side{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--md-border);background:var(--md-soft-bg)}
.provider-side-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 10px 8px}
.provider-side-title{display:flex;align-items:center;gap:6px;font-size:12px}
.provider-side-title strong{font-size:12.5px;font-weight:600}
.provider-total{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:17px;padding:0 5px;border:1px solid color-mix(in srgb,var(--md-border) 70%,transparent);border-radius: 8px;color:var(--el-text-color-secondary);font-size:9.5px}
.model-section .provider-add{align-self:center;padding:3px 7px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-color-primary);font-size:10.5px}
.model-section .provider-add:hover{border-color:var(--el-color-primary-light-5);background:var(--el-color-primary-light-9)}
.provider-search{display:flex;align-items:center;gap:5px;height:28px;margin:0 10px 8px;padding:0 8px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-text-color-placeholder)}
.provider-search input{flex:1;min-width:0;height:100%;border:0;background:transparent;color:var(--el-text-color-primary);font:inherit;font-size:11.5px;outline:none}
.provider-list{display:flex;flex:1;flex-direction:column;gap:3px;min-height:0;overflow-y:auto;padding:2px 6px 8px}
.model-section .provider-card{display:flex;align-items:center;align-self:stretch;gap:8px;width:100%;padding:7px 7px;border:1px solid transparent;border-radius:6px;background:transparent;color:inherit;text-align:left;white-space:normal;cursor:pointer}
.model-section .provider-card:hover{background:var(--md-surface)}
.model-section .provider-card.active{border-color:color-mix(in srgb,var(--el-color-primary) 26%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 7%,var(--md-surface))}
.provider-mark{display:inline-flex;align-items:center;justify-content:center;flex:0 0 30px;width:30px;height:30px;border:1px solid color-mix(in srgb,var(--brand,#64748b) 22%,transparent);border-radius: 6px;background:color-mix(in srgb,var(--brand,#64748b) 11%,transparent);color:var(--brand,#64748b);font-size:10px;font-weight:700;letter-spacing:-0.02em}
.provider-mark.lg{flex-basis:36px;width:36px;height:36px;border-radius:8px;font-size:11.5px}
.provider-mark[data-vendor='deepseek']{--brand:#4d6bfe}
.provider-mark[data-vendor='openai']{--brand:#10a37f}
.provider-mark[data-vendor='moonshot']{--brand:#7c5cff}
.provider-mark[data-vendor='zhipu']{--brand:#3b6ef6}
.provider-mark[data-vendor='dashscope']{--brand:#6a4cff}
.provider-mark[data-vendor='siliconflow']{--brand:#0e9f9a}
.provider-mark[data-vendor='openrouter']{--brand:#7c3aed}
.provider-mark[data-vendor='custom']{--brand:#64748b}
.provider-copy{display:flex;flex:1;flex-direction:column;gap:1px;min-width:0}
.provider-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;font-weight:500;color:var(--el-text-color-primary)}
.provider-sub{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:9.5px;color:var(--el-text-color-secondary)}
.provider-current{flex:0 0 auto;padding:0 4px;border:1px solid color-mix(in srgb,var(--el-color-primary) 32%,transparent);border-radius:3px;color:var(--el-color-primary);font-size:8.5px;line-height:14px}
.provider-empty{margin:0;padding:14px 8px;color:var(--el-text-color-placeholder);font-size:10.5px;text-align:center}
.model-section .provider-demo{display:flex;flex-direction:row;align-items:center;gap:6px;margin-top:auto;padding:8px 10px;border-top:1px solid var(--md-border);color:var(--el-text-color-secondary);font-size:10.5px;cursor:pointer}
.model-section .provider-demo input{flex:0 0 14px;width:14px;height:14px;margin:0}
.model-section .provider-demo span{flex:0 0 auto}
.model-section .provider-demo small{flex:1 1 auto;min-width:0;margin-left:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--el-text-color-placeholder);font-size:9px;text-align:right}
.provider-detail{display:flex;flex-direction:column;gap:0;min-width:0;min-height:0;overflow:hidden;padding:14px}
.provider-detail-head{flex:0 0 auto;display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:0 0 10px;border-bottom:1px solid var(--md-border)}
.provider-detail-scroll{display:flex;flex:1;flex-direction:column;gap:12px;min-height:0;overflow-y:auto;padding-top:12px}
.provider-title{display:flex;align-items:center;gap:9px;min-width:0}
.provider-title-copy{display:flex;flex-direction:column;gap:2px;min-width:0}
.provider-title-copy strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:600}
.provider-title-copy span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--el-text-color-secondary);font-size:10.5px}
.provider-head-actions{display:flex;align-items:center;gap:6px;flex-shrink:0}
.model-section .provider-head-actions button{align-self:center;padding:3px 7px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);font-size:10.5px}
.provider-badge{padding:2px 6px;border:1px solid color-mix(in srgb,var(--el-color-primary) 32%,transparent);border-radius:4px;background:var(--el-color-primary-light-9);color:var(--el-color-primary);font-size:9.5px;white-space:nowrap}
.model-section .provider-head-actions button.danger{color:var(--el-color-danger)}
.provider-form{display:flex;flex-direction:column;gap:10px}
.provider-form label{display:flex;flex-direction:column;gap:4px}
.model-block{display:flex;flex-direction:column;gap:12px;padding:14px;border:1px solid var(--md-border);border-radius:12px;background:var(--md-surface)}
.model-block-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.model-block-head>div{display:flex;flex-direction:column;gap:3px;min-width:0}
.model-block-head strong{font-size:var(--md-font-body);font-weight:600}
.model-block-head span{color:var(--el-text-color-secondary);font-size:var(--md-font-caption);line-height:1.45}
.model-block .model-refresh{flex:0 0 auto;height:var(--md-control-h-sm);padding:0 9px;border:1px solid var(--md-border);border-radius:6px;background:var(--md-surface);color:var(--el-text-color-secondary);font:inherit;font-size:var(--md-font-caption);cursor:pointer}
.model-block .model-refresh:hover:not(:disabled){border-color:color-mix(in srgb,var(--el-color-primary) 36%,var(--md-border));color:var(--el-color-primary)}
.model-block .model-refresh:disabled{opacity:.45;cursor:default}
.model-discovery{overflow:hidden;border:1px solid var(--md-border);border-radius:10px;background:var(--md-surface)}
.model-discovery-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:11px 12px;border-bottom:1px solid var(--md-border);background:color-mix(in srgb,var(--md-soft-bg) 48%,var(--md-surface))}
.model-discovery-head>div:first-child{display:flex;flex-direction:column;gap:2px;min-width:0}
.model-discovery-head strong{font-size:var(--md-font-meta);font-weight:600}
.model-discovery-head span{color:var(--el-text-color-placeholder);font-size:10.5px;line-height:1.4}
.model-discovery-actions{display:flex;flex:0 0 auto;gap:4px}
.model-discovery-list{display:flex;flex-direction:column;gap:0;max-height:240px;padding:0;overflow-y:auto}
.ags-section .model-discovery-item{display:flex;flex-direction:row;align-items:center;gap:8px;min-width:0;min-height:38px;padding:0 12px;border-top:1px solid var(--md-line);border-radius:0;cursor:pointer}
.ags-section .model-discovery-item:first-child{border-top:0}
.model-discovery-item:hover{background:var(--md-hover)}
.model-discovery-item.configured{opacity:.52;cursor:default}
.model-discovery-item input{flex:0 0 auto;width:13px;height:13px;margin:0;accent-color:var(--md-action-bg)}
.model-discovery-name{min-width:0;overflow:hidden;color:var(--el-text-color-primary);font:11px/1.4 ui-monospace,Consolas,monospace;text-overflow:ellipsis;white-space:nowrap}
.model-discovery-state{flex:0 0 auto;margin-left:auto;color:var(--el-text-color-placeholder);font-size:9.5px}
.model-discovery-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;border-top:1px solid var(--md-border);background:color-mix(in srgb,var(--md-soft-bg) 38%,var(--md-surface))}
.model-discovery-foot>span{color:var(--el-text-color-placeholder);font-size:10.5px}
.model-discovery-foot>div{display:flex;gap:5px}
.model-block .model-discovery-foot .primary{background:var(--md-action-bg);color:var(--md-action-fg)}
.model-block .model-discovery-foot .primary:hover:not(:disabled){background:var(--md-action-hover);color:var(--md-action-fg)}
.model-config-list{display:flex;flex-direction:column;border:1px solid var(--md-line);border-radius:8px;overflow:hidden}
.model-config-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:36px;padding:0 10px;border-top:1px solid var(--md-line);background:var(--md-surface)}
.model-config-row:first-child{border-top:0}
.model-config-row:hover{background:color-mix(in srgb,var(--md-soft-bg) 55%,var(--md-surface))}
.model-config-name{min-width:0;overflow:hidden;color:var(--el-text-color-primary);font:11.5px/1.4 ui-monospace,Consolas,monospace;text-overflow:ellipsis;white-space:nowrap}
.model-block .model-option-remove{flex:0 0 auto;height:24px;padding:0 7px;border:0;border-radius:5px;background:transparent;color:var(--el-text-color-placeholder);font:inherit;font-size:10px;cursor:pointer}
.model-block .model-option-remove:hover{background:color-mix(in srgb,var(--el-color-danger) 9%,transparent);color:var(--el-color-danger)}
.model-add{display:flex;gap:6px}
.model-add .ags-field{flex:1;min-width:0}
.model-block .model-add button{flex:0 0 auto;height:var(--md-control-h);padding:0 10px;border:0;border-radius:6px;background:var(--md-soft-bg);color:var(--el-text-color-secondary);font:inherit;font-size:var(--md-font-caption);cursor:pointer}
.model-block .model-add button:hover:not(:disabled){background:var(--md-hover);color:var(--el-text-color-primary)}
.model-block .model-add button:disabled{opacity:.45;cursor:default}
.model-notice{margin:0;color:var(--el-text-color-secondary);font-size:var(--md-font-caption);line-height:1.45;word-break:break-word}
.model-notice.ok{color:var(--el-color-success)}
.model-empty{margin:0;padding:4px 0 0;color:var(--el-text-color-placeholder);font-size:var(--md-font-caption);line-height:1.45}
.model-block .provider-vision{display:flex;flex-direction:row;align-items:flex-start;gap:7px;padding-top:2px;color:var(--el-text-color-regular);font-size:var(--md-font-caption);line-height:1.45}
.model-block .provider-vision input{margin:2px 0 0}
.model-block .provider-vision span{flex:0 0 auto}
.model-block .provider-vision small{flex:1 1 auto;min-width:0;color:var(--el-text-color-placeholder);font-size:9.5px;line-height:1.4}
.provider-advanced{border-top:1px solid var(--md-border);padding-top:8px}
.provider-advanced summary{display:inline-flex;align-items:center;height:var(--md-control-h);padding:0 10px;border-radius:var(--md-radius-sm);background:var(--md-soft-bg);cursor:pointer;color:var(--el-text-color-secondary);font-size:var(--md-font-meta);user-select:none}
.provider-advanced summary:hover{background:var(--md-hover);color:var(--el-text-color-primary)}
.provider-advanced[open] summary{margin-bottom:8px}
.provider-advanced label{margin-top:8px}
.provider-foot{display:flex;align-items:center;gap:9px;margin-top:auto;padding-top:8px;border-top:1px solid var(--md-line)}
.model-section .provider-foot button{align-self:center;height:var(--md-control-h-sm);padding:0 9px;border:0;border-radius:6px;background:var(--md-soft-bg);color:var(--el-text-color-secondary);font-size:var(--md-font-caption)}
.model-section .provider-foot button:hover:not(:disabled){background:var(--md-hover);color:var(--el-text-color-primary)}
.provider-foot span{color:var(--el-text-color-secondary);font-size:var(--md-font-caption);line-height:1.4}
.vendor-gallery{min-width:0;min-height:0;overflow-y:auto;padding:14px}
.vendor-gallery-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding-bottom:10px;border-bottom:1px solid var(--md-border)}
.vendor-gallery-head>div{display:flex;flex-direction:column;gap:3px}
.vendor-gallery-head strong{font-size:13px;font-weight:600}
.vendor-gallery-head span{color:var(--el-text-color-secondary);font-size:10.5px;line-height:1.45}
.model-section .vendor-gallery-head button{align-self:flex-start;padding:3px 8px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);font-size:10.5px}
.vendor-search{display:flex;align-items:center;gap:5px;height:29px;margin:10px 0 8px;padding:0 8px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-text-color-placeholder)}
.vendor-search input{flex:1;min-width:0;height:100%;border:0;background:transparent;color:var(--el-text-color-primary);font:inherit;font-size:11.5px;outline:none}
.vendor-filters{display:flex;align-items:center;gap:4px;margin-bottom:10px}
.model-section .vendor-filters button{align-self:center;padding:2px 8px;border:1px solid transparent;border-radius:10px;background:transparent;color:var(--el-text-color-secondary);font-size:10.5px}
.model-section .vendor-filters button.active{border-color:color-mix(in srgb,var(--el-color-primary) 30%,transparent);background:var(--el-color-primary-light-9);color:var(--el-color-primary)}
.vendor-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.model-section .vendor-card{display:flex;align-items:center;align-self:stretch;gap:10px;min-height:54px;min-width:0;padding:10px 11px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface);color:inherit;text-align:left;white-space:normal;cursor:pointer}
.model-section .vendor-card:hover{border-color:color-mix(in srgb,var(--el-color-primary) 36%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 5%,var(--md-surface))}
.vendor-card-copy{display:flex;flex:1;flex-direction:column;gap:3px;min-width:0}
.vendor-card-copy strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px}
.vendor-card-copy small{min-width:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:var(--el-text-color-secondary);font-size:9.5px;line-height:1.35;overflow-wrap:anywhere}
.vendor-add{flex-shrink:0;padding:3px 6px;border-radius:5px;background:var(--md-soft-bg);color:var(--el-color-primary);font-size:10px}
@media (max-width:900px){.vendor-grid{grid-template-columns:1fr}}
.vendor-empty{grid-column:1/-1;margin:0;padding:18px 8px;color:var(--el-text-color-placeholder);font-size:10.5px;text-align:center}

/* ---------------- 扩展：Master-Detail Studio 与生态一键导入 ---------------- */
.lab-topbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.lab-panel-col{display:flex;flex-direction:column;gap:10px}
.lab-head-bar{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:8px}
.lab-head-title{display:flex;flex-direction:column;gap:2px;min-width:0}
.lab-head-title strong{font-size:13px;font-weight:600}
.lab-head-title span{font-size:10.5px;color:var(--el-text-color-secondary);line-height:1.45}
.lab-head-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.lab-head-actions button{padding:5px 10px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-text-color-secondary);font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.lab-head-actions button.primary-soft,.lab-detail-acts button.primary-soft,.lab-detail-head button.primary-soft{border-color:color-mix(in srgb,var(--el-color-primary) 42%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 10%,var(--md-surface));color:var(--el-color-primary);font-weight:600}
.lab-eco-toggle{padding:5px 10px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-text-color-secondary);font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.lab-eco-toggle.active{border-color:var(--el-color-primary);background:var(--el-color-primary-light-9);color:var(--el-color-primary)}
.eco-panel{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid color-mix(in srgb,var(--el-color-primary) 26%,var(--md-border));border-radius:8px;background:color-mix(in srgb,var(--el-color-primary) 4%,var(--md-surface))}
.eco-panel-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
.eco-panel-head strong{font-size:11.5px;font-weight:600}
.eco-panel-acts{display:flex;align-items:center;gap:6px}
.eco-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(205px,1fr));gap:7px}
.eco-card{display:flex;align-items:center;gap:8px;padding:7px 8px;border:1px solid var(--md-border);border-radius: 6px;background:var(--md-surface)}
.eco-mark{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;background:var(--md-soft-bg);color:var(--el-text-color-primary);font-size:10px;font-weight:700;flex-shrink:0}
.eco-mark[data-eco='codex']{background:color-mix(in srgb,#10a37f 14%,transparent);color:#10a37f}
.eco-mark[data-eco='deepseek']{background:color-mix(in srgb,#4d6bfe 14%,transparent);color:#4d6bfe}
.eco-mark[data-eco='claude']{background:color-mix(in srgb,#d97706 14%,transparent);color:#b45309}
.eco-mark[data-eco='cursor']{background:color-mix(in srgb,#6366f1 14%,transparent);color:#4f46e5}
.eco-mark[data-eco='doubao']{background:color-mix(in srgb,#0ea5e9 14%,transparent);color:#0284c7}
.eco-copy{display:flex;flex:1;flex-direction:column;min-width:0;gap:1px}
.eco-copy b{font-size:11px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.eco-copy small{font-size:9.5px;color:var(--el-text-color-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.eco-btn{padding:3px 7px!important;font-size:10px!important;flex-shrink:0}
.eco-btn.ready{border-color:var(--el-color-primary)!important;background:var(--el-color-primary)!important;color:#fff!important}
.eco-empty-hint{margin:2px 0 0;font-size:11px;line-height:1.6;color:var(--el-text-color-secondary)}
.eco-skip-hint{margin:2px 0 0;font-size:10px;color:var(--el-text-color-placeholder)}
.eco-paste{display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid var(--md-border)}
.skill-shell{display:flex;flex-direction:column;gap:10px;min-height:380px}
.skill-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:1px 0}
.skill-toolbar .lab-search{margin:0;flex:1;min-width:220px;height:30px;border-radius: 6px;background:color-mix(in srgb,var(--md-soft-bg) 34%,var(--md-surface))}
.skill-filters{display:flex;align-items:center;gap:2px;padding:3px;border:1px solid var(--md-border);border-radius: 8px;background:color-mix(in srgb,var(--md-soft-bg) 68%,var(--md-surface));flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}
.skill-filters::-webkit-scrollbar{display:none}
.skill-filters button{flex-shrink:0;padding:4px 9px;border:0;border-radius:6px;background:transparent;color:var(--el-text-color-secondary);font:inherit;font-size:11px;cursor:pointer;transition:background .15s,color .15s}
.skill-filters button:hover{background:color-mix(in srgb,var(--md-surface) 62%,transparent);color:var(--el-text-color-primary)}
.skill-filters button.active{background:var(--md-surface);color:var(--el-color-primary);font-weight:600;box-shadow:0 1px 4px color-mix(in srgb,var(--md-border) 58%,transparent)}
.skill-group{display:flex;flex-direction:column;gap:10px}
.skill-group .skill-group-head{display:flex;align-items:center;gap:8px;width:100%;min-width:0;padding:0 0 8px;border:0;border-bottom:1px solid color-mix(in srgb,var(--md-border) 68%,transparent);border-radius:0;background:transparent;font:inherit;text-align:left;flex-wrap:nowrap;white-space:normal}
.skill-group .skill-group-head:disabled{opacity:1}
.skill-group .skill-group-head:hover .skill-group-toggle{color:var(--el-color-primary)}
.skill-group-head.collapsible,.skill-group-head.is-collapsible{cursor:pointer}
.skill-group-name{display:inline-flex;align-items:center;gap:7px;flex-shrink:0;min-width:0}
.skill-group-dot{width:8px;height:8px;border-radius:50%;background:var(--source-accent,#8a8f98);box-shadow:0 0 0 3px color-mix(in srgb,var(--source-accent,#8a8f98) 10%,transparent)}
.skill-card[data-origin='local'],.skill-group-head[data-origin='local']{--source-accent:#b7791f}
.skill-card[data-origin='cursor'],.skill-group-head[data-origin='cursor']{--source-accent:#4f46e5}
.skill-card[data-origin='codex'],.skill-group-head[data-origin='codex']{--source-accent:#10a37f}
.skill-card[data-origin='agents'],.skill-group-head[data-origin='agents']{--source-accent:#7c5cff}
.skill-card[data-origin='claude'],.skill-group-head[data-origin='claude']{--source-accent:#b45309}
.skill-card[data-origin='deepseek'],.skill-group-head[data-origin='deepseek']{--source-accent:#4d6bfe}
.skill-card[data-origin='doubao'],.skill-group-head[data-origin='doubao'],.skill-card[data-origin='trae'],.skill-group-head[data-origin='trae']{--source-accent:#0284c7}
.skill-group-head strong{font-size:12.5px;font-weight:600;color:var(--el-text-color-primary);flex-shrink:0}
.skill-group-count{font-style:normal;flex-shrink:0;padding:0 7px;border-radius: 8px;background:color-mix(in srgb,var(--source-accent,#8a8f98) 7%,var(--md-soft-bg));font-size:10px;color:var(--el-text-color-secondary);line-height:17px}
.skill-group-hint{flex:1;min-width:0;font-size:10.5px;color:var(--el-text-color-placeholder);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.skill-group-toggle{display:inline-flex;align-items:center;gap:2px;flex-shrink:0;font-size:10.5px;color:var(--el-text-color-secondary);font-weight:600;transition:color .15s}
.skill-group-toggle .is-collapsed{transform:rotate(-90deg)}
.skill-group-toggle svg{transition:transform .15s}
.skill-empty-card{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px dashed color-mix(in srgb,var(--md-border) 82%,var(--el-color-primary));border-radius:10px;background:linear-gradient(135deg,color-mix(in srgb,var(--el-color-primary) 3.5%,var(--md-surface)),var(--md-surface) 58%)}
.skill-empty-copy{display:flex;align-items:baseline;flex:1;min-width:0;gap:7px;flex-wrap:wrap}
.skill-empty-copy strong{font-size:11.5px;font-weight:600;color:var(--el-text-color-primary)}
.skill-empty-copy span{font-size:10.5px;line-height:1.45;color:var(--el-text-color-secondary)}
.skill-empty-acts{display:flex;align-items:center;gap:6px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end}
.skill-empty-acts button{padding:4px 8px!important;border-radius:6px!important;font-size:10.5px!important}
.skill-empty-acts .skill-empty-primary{border-color:transparent;background:var(--el-color-primary);color:#fff}
.skill-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(236px,1fr));gap:11px;align-items:stretch}
.skill-card{position:relative;display:flex;flex-direction:column;gap:7px;min-width:0;min-height:118px;padding:12px 12px 10px;border:1px solid var(--md-border);border-radius:14px;background:var(--md-surface);box-shadow:0 1px 2px color-mix(in srgb,#000 5%,transparent);cursor:pointer;text-align:left;transition:border-color .15s,box-shadow .15s,transform .15s,background .15s,opacity .15s}
.skill-card:hover{border-color:color-mix(in srgb,var(--source-accent,var(--el-color-primary)) 32%,var(--md-border));box-shadow:0 10px 24px color-mix(in srgb,#000 9%,transparent);transform:translateY(-1px)}
.skill-card:focus-visible{outline:2px solid color-mix(in srgb,var(--el-color-primary) 52%,transparent);outline-offset:2px}
.skill-card.off{background:var(--md-surface);opacity:.72}
.skill-card.off .skill-card-icon{filter:grayscale(.4);opacity:.82}
.skill-card.off .skill-card-title{color:var(--el-text-color-secondary)}
.skill-card-head{display:flex;align-items:flex-start;gap:9px;min-width:0}
.skill-card-icon{display:flex;align-items:center;justify-content:center;width:38px;height:38px;flex-shrink:0;border:0;border-radius:50%;background:linear-gradient(145deg,#34343c,#656570);color:#fff;box-shadow:inset 0 0 0 1px color-mix(in srgb,#fff 14%,transparent)}
.skill-card-icon[data-kind='package']{background:linear-gradient(145deg,#7a5416,#b7791f)}
.skill-card-heading{display:flex;flex:1;flex-direction:column;gap:4px;min-width:0;padding-top:1px}
.skill-card-title{display:-webkit-box;margin:0;overflow:hidden;font-size:13px;font-weight:600;line-height:1.38;color:var(--el-text-color-primary);-webkit-box-orient:vertical;-webkit-line-clamp:2}
.skill-card-kind{align-self:flex-start;max-width:100%;overflow:hidden;padding:1px 7px;border-radius:999px;background:color-mix(in srgb,#b7791f 9%,transparent);color:#9a6713;font-size:9px;font-weight:600;line-height:1.45;text-overflow:ellipsis;white-space:nowrap}
.skill-card-toggle{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:0 0 auto;margin:0 -2px 0 0;padding:0;border:0;border-radius:8px;background:transparent;cursor:pointer;transition:background .15s}
.skill-card-toggle:hover{background:var(--md-soft-bg)}
.skill-card-toggle:focus-visible{outline:2px solid color-mix(in srgb,var(--el-color-primary) 46%,transparent);outline-offset:0}
.skill-card-switch{position:relative;display:block;width:24px;height:14px;flex:0 0 24px;border-radius:999px;background:color-mix(in srgb,var(--md-border) 76%,var(--el-text-color-placeholder));transition:background .15s}
.skill-card-switch i{position:absolute;left:2px;top:2px;width:10px;height:10px;border-radius:50%;background:#fff;box-shadow:0 1px 2px color-mix(in srgb,#000 18%,transparent);transition:transform .15s}
.skill-card-toggle.on .skill-card-switch{background:var(--el-color-primary)}
.skill-card-toggle.on .skill-card-switch i{transform:translateX(10px)}
.skill-card-desc{display:-webkit-box;flex:1 1 auto;margin:0;overflow:hidden;font-size:11px;line-height:1.5;color:var(--el-text-color-secondary);-webkit-box-orient:vertical;-webkit-line-clamp:2}
.skill-card-foot{display:flex;align-items:center;gap:6px;min-width:0;margin-top:2px;padding-top:2px;font-size:10px;color:var(--el-text-color-placeholder)}
.skill-card-size{flex-shrink:0;white-space:nowrap}
.skill-card-open{display:inline-flex;align-items:center;gap:2px;flex-shrink:0;margin-left:auto;color:var(--el-text-color-secondary);font-weight:600;opacity:0;transform:translateX(-2px);transition:color .15s,opacity .15s,transform .15s}
.skill-card:hover .skill-card-open,.skill-card:focus-visible .skill-card-open{color:var(--el-color-primary);opacity:1;transform:translateX(0)}
.skill-origin{padding:1px 7px;border-radius: 8px;font-size:9.5px;background:var(--md-soft-bg);color:var(--el-text-color-secondary);white-space:nowrap}
.skill-origin[data-local='true']{background:color-mix(in srgb,var(--el-color-success) 14%,transparent);color:color-mix(in srgb,var(--el-color-success) 80%,var(--el-text-color-primary))}
.skill-detail{display:flex;flex-direction:column;min-width:0;min-height:0;border:1px solid var(--md-border);border-radius:14px;background:var(--md-surface);overflow:hidden}
.skill-detail-bar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:8px 12px;border-bottom:1px solid var(--md-border);background:var(--md-surface);flex-shrink:0}
.skill-back{display:inline-flex;align-items:center;gap:5px;padding:6px 12px;border:1px solid color-mix(in srgb,var(--el-color-primary) 40%,var(--md-border));border-radius: 6px;background:color-mix(in srgb,var(--el-color-primary) 9%,var(--md-surface));color:var(--el-color-primary);font:inherit;font-size:12px;font-weight:600;cursor:pointer;transition:background .15s,border-color .15s}
.skill-back:hover{background:color-mix(in srgb,var(--el-color-primary) 15%,var(--md-surface));border-color:var(--el-color-primary)}
.skill-detail-acts{display:flex;align-items:center;flex-wrap:wrap;justify-content:flex-end;gap:7px}
.skill-detail-acts .ags-check{flex-direction:row;align-items:center;gap:5px;font-size:11.5px}
.skill-detail-acts input[type=checkbox]{width:14px;height:14px;margin:0;accent-color:var(--el-color-primary);cursor:pointer}
.skill-detail-head{display:flex;align-items:flex-start;gap:12px;padding:12px 14px;border-bottom:1px solid var(--md-border);background:color-mix(in srgb,var(--md-soft-bg) 60%,var(--md-surface));flex-shrink:0}
.skill-detail-icon{display:flex;align-items:center;justify-content:center;width:42px;height:42px;border-radius:50%;background:linear-gradient(145deg,#34343c,#656570);color:#fff;flex-shrink:0;box-shadow:inset 0 0 0 1px color-mix(in srgb,#fff 14%,transparent)}
.skill-detail-icon[data-kind='package']{background:linear-gradient(145deg,#7a5416,#b7791f)}
.skill-detail-title{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.skill-detail-title strong{font-size:14.5px;font-weight:600;color:var(--el-text-color-primary);line-height:1.35}
.skill-detail-title .lab-desc{margin:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.skill-detail-title .lab-path-code{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85}
.skill-detail-scroll{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:10px;padding:12px 14px}
.ags-body::-webkit-scrollbar,.skill-detail-scroll::-webkit-scrollbar{width:10px;height:10px}
.ags-body::-webkit-scrollbar-button,.skill-detail-scroll::-webkit-scrollbar-button{display:none;width:0;height:0}
.ags-body::-webkit-scrollbar-thumb,.skill-detail-scroll::-webkit-scrollbar-thumb{border:3px solid transparent;border-radius:8px;background:color-mix(in srgb,var(--el-text-color-placeholder) 45%,transparent);background-clip:content-box}
.ags-body::-webkit-scrollbar-thumb:hover,.skill-detail-scroll::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--el-text-color-placeholder) 70%,transparent);background-clip:content-box}
.ags-body::-webkit-scrollbar-track,.skill-detail-scroll::-webkit-scrollbar-track{background:transparent}
.skill-detail-scroll .skill-read{padding:0;border:0;border-radius:0;background:transparent}
.skill-read{padding:14px 16px;border:1px solid var(--md-border);border-radius:14px;background:var(--md-surface);font-size:12.5px;line-height:1.7;color:var(--el-text-color-regular)}
.skill-read-empty{margin:0;color:var(--el-text-color-placeholder);font-size:12px}
.skill-read :deep(h1),.skill-read :deep(h2),.skill-read :deep(h3),.skill-read :deep(h4){margin:14px 0 6px;font-weight:600;color:var(--el-text-color-primary);line-height:1.4}
.skill-read :deep(h1:first-child),.skill-read :deep(h2:first-child),.skill-read :deep(h3:first-child),.skill-read :deep(h4:first-child){margin-top:0}
.skill-read :deep(h1){font-size:15px}
.skill-read :deep(h2){font-size:14px}
.skill-read :deep(h3){font-size:13px}
.skill-read :deep(h4){font-size:12px}
.skill-read :deep(p){margin:6px 0}
.skill-read :deep(ul),.skill-read :deep(ol){margin:6px 0;padding-left:18px}
.skill-read :deep(li){margin:3px 0}
.skill-read :deep(code){padding:1px 5px;border-radius:4px;background:var(--md-soft-bg);font-family:ui-monospace,Consolas,monospace;font-size:11px}
.skill-read :deep(pre){margin:8px 0;padding:10px;border-radius:8px;background:var(--md-soft-bg);overflow:auto;white-space:pre-wrap;word-break:break-word}
.skill-read :deep(pre code){padding:0;background:transparent}
.skill-read :deep(a){color:var(--el-color-primary)}
.skill-read :deep(hr){margin:12px 0;border:0;border-top:1px solid var(--md-border)}
/* 智能体团队：工作伙伴式卡片 + 右侧角色详情 + 按需展开的编辑区 */
.team-hero{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:2px 0 10px}
.team-hero-copy{flex:1;min-width:260px}
.team-hero-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.team-hero-title strong{font-size:16px;font-weight:650;color:var(--el-text-color-primary);letter-spacing:.1px}
.team-hero-title span{padding:1px 7px;border:1px solid var(--md-border);border-radius:999px;font-size:10px;color:var(--el-text-color-secondary)}
.team-hero-copy p{margin:4px 0 0;max-width:580px;font-size:11.5px;line-height:1.6;color:var(--el-text-color-secondary)}
.team-hero-tools{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap}
.team-hero-tools>button{height:30px;padding:0 10px;border-radius:8px;font-size:11.5px}
.team-hero-tools button.primary-soft{border-color:var(--el-color-primary)!important;background:var(--el-color-primary)!important;color:var(--md-surface)!important;font-weight:600}
.team-hero-tools button.primary-soft:hover{filter:brightness(1.08)}
.team-empty-row button.primary-soft{border-color:color-mix(in srgb,var(--el-color-primary) 30%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 10%,var(--md-surface));color:var(--el-color-primary);font-weight:600}
.team-empty-row button.primary-soft:hover{background:color-mix(in srgb,var(--el-color-primary) 16%,var(--md-surface));border-color:var(--el-color-primary)}
.team-role-detail-foot button.primary-soft{border-color:var(--el-color-primary)!important;background:var(--el-color-primary)!important;color:var(--md-surface)!important;font-weight:600}
.team-role-detail-foot button.primary-soft:hover{filter:brightness(1.08)}
.team-hero .team-search{flex-direction:row;align-items:center;justify-content:flex-start}
.team-search{display:flex;flex-direction:row;align-items:center;gap:6px;width:210px;height:30px;padding:0 9px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface);color:var(--el-text-color-placeholder)}
.team-search input{flex:1;min-width:0;border:0;background:transparent;color:var(--el-text-color-primary);font:inherit;font-size:11.5px;outline:none}
.team-search input::placeholder{color:var(--el-text-color-placeholder)}
.team-filter-bar{display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding:2px 0 10px;margin-bottom:14px;border-bottom:1px solid var(--md-border)}
.team-filter-bar button{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border:1px solid transparent;border-radius:999px;background:transparent;color:var(--el-text-color-secondary);font:inherit;font-size:11.5px;cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.team-filter-bar button:hover{background:var(--md-soft-bg);color:var(--el-text-color-primary)}
.team-filter-bar button.active{border-color:color-mix(in srgb,var(--el-color-primary) 24%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 10%,var(--md-surface));color:var(--el-color-primary);font-weight:600}
.team-filter-bar em{font-style:normal;font-size:10px;opacity:.8}
.team-gallery{display:flex;flex-direction:column;gap:18px}
.team-section{display:flex;flex-direction:column;gap:9px;min-width:0}
.team-section-head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap}
.team-section-head strong{display:block;font-size:13px;color:var(--el-text-color-primary)}
.team-section-head span{display:block;margin-top:2px;font-size:11px;color:var(--el-text-color-secondary)}
.partner-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:10px}
.partner-card{display:flex;align-items:flex-start;gap:11px;min-width:0;padding:13px;border:1px solid var(--md-border);border-radius:12px;background:var(--md-surface);cursor:pointer;transition:border-color .15s,box-shadow .15s,transform .15s}
.partner-card:hover{border-color:color-mix(in srgb,var(--el-color-primary) 30%,var(--md-border));box-shadow:0 6px 18px color-mix(in srgb,#000 8%,transparent);transform:translateY(-1px)}
.partner-card.active{border-color:color-mix(in srgb,var(--el-color-primary) 52%,var(--md-border));box-shadow:0 0 0 1px color-mix(in srgb,var(--el-color-primary) 18%,transparent)}
.partner-card.off{opacity:.55}
.partner-card.is-builtin{background:color-mix(in srgb,var(--md-surface) 86%,var(--md-soft-bg))}
.partner-avatar{display:grid;place-items:center;flex:0 0 auto;width:52px;height:52px;border-radius:50%;overflow:hidden;background:linear-gradient(145deg,#34343c,#656570);color:#fff;font-size:18px;font-weight:700;box-shadow:inset 0 0 0 1px color-mix(in srgb,#fff 14%,transparent)}
.partner-avatar img{display:block;width:100%;height:100%;object-fit:cover}
.partner-avatar.is-builtin{background:color-mix(in srgb,var(--md-border) 22%,var(--md-surface));color:var(--el-text-color-secondary);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--md-border) 80%,transparent)}
.partner-main{display:flex;flex:1;flex-direction:column;gap:3px;min-width:0}
.partner-title{display:flex;align-items:center;gap:6px;min-width:0}
.partner-title b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13.5px;font-weight:650;color:var(--el-text-color-primary)}
.partner-badge{flex:0 0 auto;padding:1px 6px;border:1px solid var(--md-border);border-radius:999px;font-size:9px;line-height:1.5;color:var(--el-text-color-secondary)}
.partner-badge.is-builtin{border-color:color-mix(in srgb,var(--el-color-primary) 22%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 8%,transparent);color:var(--el-color-primary)}
.partner-main p{display:-webkit-box;min-height:33px;margin:0;overflow:hidden;font-size:11px;line-height:1.5;color:var(--el-text-color-secondary);-webkit-box-orient:vertical;-webkit-line-clamp:2}
.partner-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:2px;max-height:40px;overflow:hidden}
.partner-tag{padding:1px 6px;border-radius:999px;background:color-mix(in srgb,var(--md-border) 24%,transparent);font-size:9.5px;line-height:16px;color:var(--el-text-color-secondary);white-space:nowrap}
.partner-tag.is-mode{background:color-mix(in srgb,var(--el-color-primary) 9%,transparent);color:var(--el-color-primary)}
.partner-side{display:flex;flex:0 0 auto;flex-direction:column;align-items:flex-end;gap:8px}
.partner-action{padding:3px 9px!important;border-color:var(--md-border)!important;border-radius: 6px!important;background:var(--md-surface)!important;color:var(--el-text-color-regular)!important;font-size:10.5px!important}
.partner-action:hover{border-color:color-mix(in srgb,var(--el-color-primary) 45%,var(--md-border))!important;background:color-mix(in srgb,var(--el-color-primary) 8%,var(--md-surface))!important;color:var(--el-color-primary)!important}
.team-switch{flex:0 0 auto;cursor:pointer}
.team-switch input{display:none}
.team-switch span{position:relative;display:block;width:28px;height:16px;border-radius:999px;background:color-mix(in srgb,var(--el-text-color-placeholder) 45%,transparent);transition:background .15s}
.team-switch span::after{content:'';position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.18);transition:transform .15s}
.team-switch input:checked+span{background:var(--el-color-primary)}
.team-switch input:checked+span::after{transform:translateX(12px)}
.team-empty-row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:13px 16px;border:1px dashed var(--md-border);border-radius:12px;background:var(--md-soft-bg);font-size:11.5px;line-height:1.6;color:var(--el-text-color-secondary)}
.team-empty-row>div{display:flex;gap:6px;flex-wrap:wrap}
.team-empty-row button{padding:3px 9px!important;font-size:10.5px!important}
.team-no-result{display:flex;align-items:center;justify-content:center;gap:10px;padding:30px 16px;font-size:12px;color:var(--el-text-color-secondary)}
.team-no-result button{padding:3px 9px!important;font-size:11px!important}
.team-role-drawer{border-radius:14px 0 0 14px;background:var(--md-surface)}
.team-role-drawer .el-drawer__body{display:flex;flex-direction:column;height:100%;padding:0}
.team-role-detail{display:flex;flex:1;flex-direction:column;gap:18px;min-height:0;overflow:auto;padding:20px 20px 16px}
.team-role-detail-head{position:relative;display:flex;align-items:center;gap:12px;padding-right:28px}
.team-role-detail-head img{width:64px;height:64px;border-radius:50%;object-fit:cover;flex:0 0 auto;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--md-border) 80%,transparent)}
.team-role-detail-name{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.team-role-detail-name strong{font-size:17px;font-weight:650;color:var(--el-text-color-primary)}
.team-role-detail-head small{display:block;margin-top:3px;font-size:10.5px;color:var(--el-text-color-secondary)}
.team-role-close{position:absolute;top:-4px;right:-4px;display:grid;place-items:center;width:28px;height:28px;border:0;border-radius: 6px;background:transparent;color:var(--el-text-color-secondary);cursor:pointer}
.team-role-close:hover{background:var(--md-soft-bg);color:var(--el-text-color-primary)}
.team-role-detail-sec{display:flex;flex-direction:column;gap:7px}
.team-role-detail-sec h4{display:flex;align-items:center;gap:6px;margin:0;font-size:12px;font-weight:600;color:var(--el-text-color-primary)}
.team-role-detail-sec h4 svg{color:var(--el-text-color-secondary)}
.team-role-detail-sec p{margin:0;font-size:12px;line-height:1.75;color:var(--el-text-color-regular)}
.team-role-detail-sec ul{margin:0;padding-left:18px;font-size:12px;line-height:1.7;color:var(--el-text-color-regular)}
.team-role-detail-sec li{margin:4px 0}
.team-role-detail-foot{display:flex;flex-direction:column;gap:7px;margin-top:auto;padding-top:16px;border-top:1px solid var(--md-border)}
.team-role-detail-foot button{height:34px;border-radius: 8px;font-size:12px}
.team-role-detail-foot small{font-size:10.5px;line-height:1.55;color:var(--el-text-color-secondary);text-align:center}
.team-editor-drawer{background:var(--md-surface)}
.team-editor-drawer .el-drawer__body{padding:0;overflow:hidden}
.member-picker-drawer{background:var(--md-surface)}
.member-picker-drawer .el-drawer__body{padding:0;overflow:hidden}
.tse,.tpk{display:flex;flex-direction:column;height:100%;min-height:0}
.tse-head{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--md-border)}
.tse-avatar{display:grid;place-items:center;flex:0 0 auto;width:34px;height:34px;border-radius:50%;background:linear-gradient(145deg,#34343c,#656570);color:#fff;font-size:13px;font-weight:600;box-shadow:inset 0 0 0 1px color-mix(in srgb,#fff 14%,transparent)}
.tse-head-copy{display:flex;flex:1;flex-direction:column;gap:2px;min-width:0}
.tse-head-copy strong{font-size:13px;font-weight:600;color:var(--el-text-color-primary);line-height:1.3}
.tse-head-copy span{overflow:hidden;color:var(--el-text-color-secondary);font-size:10px;line-height:1.4;text-overflow:ellipsis;white-space:nowrap}
.tse-head-acts{display:flex;flex:0 0 auto;align-items:center;gap:6px}
.tse-toggle{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px 0 4px;border:1px solid var(--md-border);border-radius:999px;background:var(--md-surface);color:var(--el-text-color-secondary);font-family:inherit;font-size:11px;cursor:pointer;transition:border-color .15s,color .15s}
.tse-toggle i{position:relative;width:26px;height:15px;border-radius:999px;background:color-mix(in srgb,var(--el-text-color-secondary) 30%,transparent);transition:background .18s}
.tse-toggle i::after{content:'';position:absolute;top:2px;left:2px;width:11px;height:11px;border-radius:50%;background:#fff;box-shadow:0 1px 2px color-mix(in srgb,#000 22%,transparent);transition:transform .18s}
.tse-toggle.on{border-color:color-mix(in srgb,var(--el-color-primary) 45%,var(--md-border));color:var(--el-text-color-primary)}
.tse-toggle.on i{background:var(--el-color-primary)}
.tse-toggle.on i::after{transform:translateX(11px)}
.tse-ghost{height:26px;padding:0 10px;border:1px solid var(--md-border);border-radius: 6px;background:var(--md-surface);color:var(--el-text-color-regular);font-size:11px;cursor:pointer}
.tse-ghost:hover{border-color:color-mix(in srgb,var(--el-color-primary) 45%,var(--md-border));color:var(--el-color-primary)}
.tse-ghost.is-danger{color:var(--el-color-danger);border-color:color-mix(in srgb,var(--el-color-danger) 26%,var(--md-border))}
.tse-body{display:flex;flex:1;flex-direction:column;gap:10px;min-height:0;overflow-y:auto;padding:16px 18px 22px}
.tse-sec{display:flex;align-items:center;gap:7px;margin-top:6px;color:var(--el-text-color-secondary);font-size:10.5px;font-weight:600;letter-spacing:.04em}
.tse-sec:first-child{margin-top:0}
.tse-sec em{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:17px;padding:0 4px;border-radius:5px;background:var(--md-soft-bg);color:var(--el-text-color-secondary);font-size:9.5px;font-style:normal;font-weight:600}
.tse-sec::after{content:'';flex:1;height:1px;background:var(--md-border)}
.tse-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.tse-field{display:flex;flex-direction:column;gap:5px;color:var(--el-text-color-regular);font-size:11px;line-height:1.4}
.tse-input,.tse-select{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface);color:var(--el-text-color-primary);font-family:inherit;font-size:12px}
.tse-area{box-sizing:border-box;width:100%;min-height:62px;padding:8px 10px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface);color:var(--el-text-color-primary);font-family:inherit;font-size:12px;line-height:1.55;resize:vertical}
.tse-input:focus,.tse-select:focus,.tse-area:focus{outline:none;border-color:color-mix(in srgb,var(--el-color-primary) 55%,var(--md-border));box-shadow:0 0 0 3px color-mix(in srgb,var(--el-color-primary) 12%,transparent)}
.tse-seg{display:flex;gap:2px;padding:2px;border:1px solid var(--md-border);border-radius: 8px;background:var(--md-soft-bg)}
.tse-seg button{flex:1;height:26px;border:0;border-radius: 6px;background:transparent;color:var(--el-text-color-secondary);font-size:11px;cursor:pointer}
.tse-seg button.active{background:var(--md-surface);color:var(--el-text-color-primary);font-weight:600;box-shadow:0 1px 2px color-mix(in srgb,#000 8%,transparent)}
.tse-hint{margin:0;color:var(--el-text-color-placeholder);font-size:10.5px;line-height:1.6}
.tse-note{margin:0;padding:7px 10px;border-radius:8px;background:var(--md-soft-bg);color:var(--el-text-color-regular);font-size:10.5px;line-height:1.6}
.tse-warn{margin:0;padding:7px 10px;border-radius:8px;background:color-mix(in srgb,var(--el-color-danger) 8%,transparent);color:var(--el-color-danger);font-size:10.5px;line-height:1.6}
.tse-fold{border:1px solid var(--md-border);border-radius:8px;padding:0 10px}
.tse-fold summary{display:flex;align-items:center;gap:6px;padding:7px 0;color:var(--el-text-color-secondary);font-size:11px;cursor:pointer;list-style:none}
.tse-fold summary::-webkit-details-marker{display:none}
.tse-fold summary::before{content:'';width:5px;height:5px;border-right:1.4px solid currentColor;border-bottom:1.4px solid currentColor;transform:rotate(-45deg);transition:transform .15s}
.tse-fold[open] summary::before{transform:rotate(45deg)}
.tse-fold[open] summary{border-bottom:1px solid var(--md-border)}
.tse-fold .tool-pill-grid{max-height:168px;overflow-x:hidden;overflow-y:auto;padding:8px 2px 8px 0}
.tse-tools-head{display:flex;align-items:center;justify-content:space-between;gap:10px;color:var(--el-text-color-secondary);font-size:10.5px;line-height:1.5}
.tse-tools-head b{flex:0 0 auto;color:var(--el-color-primary);font-weight:600}
.tse-tool-box{display:flex;flex-wrap:wrap;align-items:flex-start;gap:6px;min-height:38px;padding:8px 9px;border:1px solid var(--md-border);border-radius: 8px;background:var(--md-surface)}
.tse-tool-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 4px 2px 9px;border:1px solid color-mix(in srgb,var(--el-color-primary) 26%,var(--md-border));border-radius:999px;background:color-mix(in srgb,var(--el-color-primary) 9%,transparent);color:var(--el-text-color-primary);font-size:11px;line-height:18px}
.tse-tool-chip i{display:grid;place-items:center;width:14px;height:14px;border-radius:50%;background:color-mix(in srgb,var(--el-color-primary) 18%,transparent);color:var(--el-color-primary);font-size:10px;font-style:normal;cursor:pointer}
.tse-tool-chip i:hover{background:var(--el-color-danger);color:#fff}
.tse-tool-chip.legacy{padding:2px 8px;border-color:var(--md-border);background:var(--md-soft-bg);color:var(--el-text-color-secondary)}
.tse-tool-chip.legacy i{background:var(--md-border);color:var(--el-text-color-secondary)}
.tse-tools-empty{color:var(--el-text-color-placeholder);font-size:11px;line-height:22px}
.tse-pick-btn{display:inline-flex;align-self:flex-start;align-items:center;gap:5px;height:30px;padding:0 12px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface);color:var(--el-text-color-regular);font-size:11.5px;cursor:pointer}
.tse-pick-btn:hover{border-color:color-mix(in srgb,var(--el-color-primary) 50%,var(--md-border));color:var(--el-color-primary)}
.tse-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 18px;border-top:1px solid var(--md-border);background:var(--md-surface)}
.tse-primary{height:30px;padding:0 18px;border:0;border-radius:8px;background:var(--el-color-primary);color:#fff;font-size:11.5px;font-weight:600;cursor:pointer}
.tpk-head{display:flex;flex:0 0 auto;flex-direction:column;gap:9px;padding:15px 18px 11px;border-bottom:1px solid var(--md-border)}
.tpk-title{display:flex;align-items:baseline;gap:8px;min-width:0}
.tpk-title strong{color:var(--el-text-color-primary);font-size:15px;font-weight:650;letter-spacing:-.01em}
.tpk-title span{overflow:hidden;color:var(--el-text-color-secondary);font-size:10.5px;text-overflow:ellipsis;white-space:nowrap}
.tpk-search{display:flex;flex-direction:row;align-items:center;gap:6px;height:32px;padding:0 10px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface);color:var(--el-text-color-placeholder)}
.tpk-search input{flex:1;min-width:0;border:0;background:transparent;color:var(--el-text-color-primary);font-family:inherit;font-size:12px;outline:none}
.tpk-clear{display:grid;place-items:center;width:16px;height:16px;border:0;border-radius:50%;background:var(--md-soft-bg);color:var(--el-text-color-secondary);font-size:10px;cursor:pointer}
.tpk-filters{display:flex;flex-wrap:wrap;gap:6px}
.tpk-filters button{height:24px;padding:0 9px;border:1px solid var(--md-border);border-radius:999px;background:var(--md-surface);color:var(--el-text-color-secondary);font-size:10.5px;cursor:pointer}
.tpk-filters button.active{border-color:color-mix(in srgb,var(--el-color-primary) 55%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 9%,transparent);color:var(--el-color-primary);font-weight:600}
.tpk-filters em{margin-left:3px;font-style:normal;opacity:.75}
.tpk-grid{display:grid;flex:1;grid-template-columns:repeat(2,minmax(0,1fr));align-content:start;align-items:stretch;gap:8px;min-height:0;overflow-y:auto;padding:13px 18px 18px}
.tpk-card{position:relative;display:flex;gap:9px;padding:10px;border:1px solid var(--md-border);border-radius:10px;background:var(--md-surface);text-align:left;cursor:pointer;transition:border-color .15s,background .15s}
.tpk-card:hover{border-color:color-mix(in srgb,var(--el-color-primary) 45%,var(--md-border))}
.tpk-card.picked{border-color:var(--el-color-primary);background:color-mix(in srgb,var(--el-color-primary) 7%,var(--md-surface))}
.tpk-card .tool-market-icon,.tpk-card .skill-card-icon{width:34px;height:34px}
.tpk-mark{font-size:10px;font-weight:700;letter-spacing:.02em}
.tpk-body{display:flex;flex:1;flex-direction:column;gap:4px;min-width:0;padding-right:16px}
.tpk-body strong{flex:0 0 auto;overflow:hidden;color:var(--el-text-color-primary);font-size:12px;font-weight:600;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.tpk-body p{display:-webkit-box;margin:0;overflow:hidden;color:var(--el-text-color-secondary);font-size:10.5px;line-height:1.5;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.tpk-tags{display:flex;flex:0 0 auto;flex-wrap:wrap;align-items:center;gap:4px;margin-top:auto}
.tpk-more{margin-left:auto;padding:1px 6px;border:1px solid color-mix(in srgb,var(--el-color-primary) 34%,var(--md-border));border-radius:6px;background:var(--md-surface);color:var(--el-color-primary);font-size:9.5px;font-weight:600;cursor:pointer;font-family:inherit}
.tpk-more:hover{background:color-mix(in srgb,var(--el-color-primary) 10%,transparent)}
.tpk-back{height:22px;padding:0 8px;border:1px solid var(--md-border);border-radius:6px;background:var(--md-surface);color:var(--el-text-color-secondary);font-size:10.5px;cursor:pointer;font-family:inherit}
.tpk-back:hover{border-color:var(--el-color-primary);color:var(--el-color-primary)}
.tpk-detail{flex:1;min-height:0;overflow-y:auto;padding:14px 18px 18px}
.tpk-detail-desc{margin:0 0 12px;color:color-mix(in srgb,var(--el-text-color-primary) 80%,transparent);font-size:11.5px;line-height:1.7}
.tpk-detail-meta{display:grid;grid-template-columns:62px minmax(0,1fr);gap:6px 12px;margin:0 0 16px}
.tpk-detail-meta dt{color:var(--el-text-color-secondary);font-size:10.5px;line-height:1.6}
.tpk-detail-meta dd{margin:0;color:color-mix(in srgb,var(--el-text-color-primary) 78%,transparent);font-size:10.5px;line-height:1.6;word-break:break-word}
.tpk-detail-h{margin:0 0 6px;color:var(--el-text-color-secondary);font-size:10px;font-weight:600;letter-spacing:.04em}
.tpk-detail-code{margin:0;padding:9px 10px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-soft-bg);color:color-mix(in srgb,var(--el-text-color-primary) 78%,transparent);font-size:10px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.tpk-detail-hint{margin:0;color:var(--el-text-color-placeholder);font-size:10.5px}
.tpk-detail-md{font-size:11.5px;line-height:1.7}
.tpk-detail-md h1{margin:4px 0 8px;font-size:15px;line-height:1.4}
.tpk-detail-md h2{margin:12px 0 6px;font-size:13px;line-height:1.4}
.tpk-detail-md h3{margin:10px 0 5px;font-size:12px}
.tpk-detail-md p{margin:0 0 8px}
.tpk-detail-md ul,.tpk-detail-md ol{margin:0 0 8px;padding-left:18px}
.tpk-detail-md li{margin:2px 0}
.tpk-detail-md pre{margin:0 0 8px;padding:8px 10px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-soft-bg);font-size:10px;overflow-x:auto}
.tpk-detail-md code{font-size:10px}
.tpk-check{position:absolute;top:9px;right:9px;display:grid;place-items:center;width:16px;height:16px;border:1px solid var(--md-border);border-radius:50%;background:var(--md-surface);color:#fff;font-size:10px}
.tpk-card.picked .tpk-check{border-color:var(--el-color-primary);background:var(--el-color-primary)}
.tpk-empty{display:flex;flex:1;flex-direction:column;align-items:center;justify-content:center;gap:9px;padding:24px;color:var(--el-text-color-placeholder);font-size:11.5px}
.tpk-empty p{margin:0}
.tpk-foot{display:flex;flex:0 0 auto;align-items:center;justify-content:space-between;gap:10px;padding:11px 18px;border-top:1px solid var(--md-border);background:var(--md-surface)}
.tpk-foot-copy{color:var(--el-text-color-secondary);font-size:11px}
.tpk-foot-copy b{color:var(--el-color-primary);font-weight:600}
.tpk-acts{display:flex;align-items:center;gap:7px}
.tpk-ghost{height:28px;padding:0 11px;border:1px solid var(--md-border);border-radius: 6px;background:var(--md-surface);color:var(--el-text-color-regular);font-size:11px;cursor:pointer}
.tpk-ghost:disabled{opacity:.45;cursor:default}
.tpk-primary{height:28px;padding:0 16px;border:0;border-radius: 6px;background:var(--el-color-primary);color:#fff;font-size:11px;font-weight:600;cursor:pointer}
.lab-shell{display:flex;flex-direction:column;min-height:380px;border:1px solid var(--md-border);border-radius:8px;overflow:visible;background:var(--md-surface)}
.lab-side{display:flex;flex-direction:column;border-right:0;border-bottom:1px solid var(--md-border);border-radius:8px 8px 0 0;background:var(--md-soft-bg);min-height:0}
.lab-search{display:flex;align-items:center;gap:5px;height:28px;margin:8px 8px 4px;padding:0 8px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-text-color-placeholder)}
.lab-search input{flex:1;min-width:0;border:0;background:transparent;color:var(--el-text-color-primary);font:inherit;font-size:11px;outline:none}
.lab-list{display:flex;flex:1;flex-direction:row;flex-wrap:wrap;align-items:center;gap:4px;max-height:none;overflow:visible;padding:6px}
.lab-group-label{width:100%;padding:6px 4px 2px;font-size:9.5px;font-weight:600;color:var(--el-text-color-secondary);text-transform:uppercase}
.lab-item{display:flex;align-items:center;align-self:auto;gap:7px;width:auto;max-width:260px;padding:6px 9px;border:1px solid transparent;border-radius:6px;background:transparent;text-align:left;cursor:pointer}
.lab-item:hover{background:var(--md-surface)}
.lab-item.active{border-color:color-mix(in srgb,var(--el-color-primary) 34%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 8%,var(--md-surface))}
.lab-item.off{opacity:.55}
.lab-dot{width:6px;height:6px;border-radius:50%;background:var(--el-text-color-placeholder);flex-shrink:0}
.lab-dot[data-on='true']{background:var(--el-color-success)}
.lab-item-copy{display:flex;flex:1;flex-direction:column;min-width:0;gap:1px}
.lab-item-copy b{font-size:11.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lab-item-copy small{display:flex;align-items:center;gap:4px;font-size:9.5px;color:var(--el-text-color-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lab-item-copy .lab-item-role{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;color:var(--el-text-color-regular)}
.lab-runner-pill{padding:0 4px;border-radius:3px;background:color-mix(in srgb,var(--md-border) 60%,transparent);font-size:9px;font-weight:600}
.lab-runner-pill[data-runner='cli']{background:color-mix(in srgb,#4d6bfe 16%,transparent);color:#4d6bfe}
.lab-side-foot{padding:7px 8px;border-top:1px solid var(--md-border);background:var(--md-soft-bg)}
.lab-side-add{width:100%;text-align:center;font-size:11px!important}
.lab-hint{font-size:10px;color:var(--el-text-color-secondary)}
.lab-detail{display:flex;flex-direction:column;gap:10px;padding:12px 14px;min-width:0}
.lab-detail-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding-bottom:8px;border-bottom:1px solid var(--md-border)}
.collab-mode-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.collab-mode{display:flex!important;flex-direction:column;align-items:flex-start;gap:2px;padding:6px 8px!important;border:1px solid var(--md-border)!important;border-radius:6px!important;background:var(--md-soft-bg)!important;color:var(--el-text-color-regular)!important;text-align:left;cursor:pointer}
.collab-mode strong{font-size:11.5px;color:var(--el-text-color-primary)}
.collab-mode small{font-size:10px;line-height:1.4;color:var(--el-text-color-secondary)}
.collab-mode.active{border-color:var(--el-color-primary)!important;background:color-mix(in srgb,var(--el-color-primary) 8%,var(--md-surface))!important}
.collab-mode.active strong{color:var(--el-color-primary)}
.lab-detail-title{display:flex;flex-direction:column;gap:3px;min-width:0}
.lab-title-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.lab-detail-title strong{font-size:13.5px;font-weight:600}
.lab-detail-title span{font-size:10px;color:var(--el-text-color-secondary);word-break:break-all}
.lab-path-code{font-size:10px;color:var(--el-text-color-secondary);word-break:break-word;overflow-wrap:anywhere}
.lab-detail-acts{display:flex;align-items:center;gap:8px;flex-shrink:0}
.lab-desc{margin:0;color:var(--el-text-color-regular);line-height:1.5;font-size:11.5px}
.lab-editor-wrap{display:flex;flex-direction:column;gap:4px}
.lab-editor-wrap span{font-size:11px;font-weight:600}
.lab-dirty{font-style:normal;color:var(--el-color-warning);font-weight:600}
.ags-area.lab-tall{min-height:160px}
.cli-presets{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:7px 9px;border-radius:8px;background:var(--md-soft-bg);font-size:10.5px;color:var(--el-text-color-secondary)}
.cli-presets button{padding:2px 8px;border:1px solid var(--md-border);border-radius:6px;background:var(--md-surface);color:var(--el-text-color-regular);font-size:10.5px;cursor:pointer}
.cli-presets button:hover{border-color:color-mix(in srgb,var(--el-color-primary) 45%,var(--md-border));color:var(--el-color-primary)}
.tool-pill-block{display:flex;flex-direction:column;gap:6px}
.tool-pill-block>span{font-size:11px;color:var(--el-text-color-secondary)}
.tool-pill-grid{display:flex;flex-wrap:wrap;gap:5px}
.tool-pill{padding:3px 8px!important;border:1px solid var(--md-border)!important;border-radius:12px!important;background:var(--md-soft-bg)!important;color:var(--el-text-color-secondary)!important;font-size:10.5px!important;font-family:ui-monospace,Consolas,monospace}
.tool-pill.active{border-color:color-mix(in srgb,var(--el-color-primary) 45%,transparent)!important;background:color-mix(in srgb,var(--el-color-primary) 12%,var(--md-surface))!important;color:var(--el-color-primary)!important;font-weight:600}
.tool-pill.static{cursor:default}
.mcp-test-box{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid var(--md-border);border-radius:6px;background:var(--md-soft-bg)}
.mcp-test-msg{font-size:11px;color:var(--el-color-danger)}
.mcp-test-msg.ok{color:var(--el-color-success)}
.lab-empty,.lab-empty-banner{margin:0;padding:18px 10px;text-align:center;color:var(--el-text-color-placeholder);font-size:11px}
.lab-empty-banner p{margin:0 0 12px}
.lab-empty-acts{display:flex;justify-content:center;align-items:center;gap:8px;flex-wrap:wrap}

/* ---------------- 工具市场：分类导航 + 卡片陈列 + 右侧详情抽屉 ---------------- */
.tool-catalog{display:flex;flex-direction:column;gap:0;min-width:0}
.tool-hero{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:2px 0 12px}
.tool-hero-copy{flex:1;min-width:260px}
.tool-hero-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tool-hero-title strong{font-size:16px;font-weight:650;color:var(--el-text-color-primary);letter-spacing:.1px}
.tool-hero-title span{padding:1px 7px;border:1px solid var(--md-border);border-radius:999px;font-size:10px;color:var(--el-text-color-secondary)}
.tool-hero-copy p{margin:4px 0 0;max-width:620px;font-size:11.5px;line-height:1.6;color:var(--el-text-color-secondary)}
.tool-hero-tools{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap}
.ags-section label.tool-search{display:flex;flex-direction:row;align-items:center;gap:6px;width:290px;height:31px;padding:0 9px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface);color:var(--el-text-color-placeholder)}
.tool-sticky-head,
.team-sticky-head {
  position: sticky;
  top: calc(-1 * var(--ags-body-pad-y, 20px));
  z-index: 4;
  background: var(--md-surface);
  padding: 16px 18px 6px;
  margin: 0 -18px 6px;
  box-shadow: 0 10px 14px -14px color-mix(in srgb, #000 32%, transparent);
}
.skill-toolbar {
  position: sticky;
  top: 0;
  z-index: 4;
  background: var(--md-surface);
  padding: 4px 0 8px;
}
.tool-search input{flex:1;min-width:0;height:100%;border:0;background:transparent;color:var(--el-text-color-primary);font:inherit;font-size:11.5px;outline:none}
.tool-search input::placeholder{color:var(--el-text-color-placeholder)}
.tool-refresh{display:inline-flex;align-items:center;gap:4px;height:31px;padding:0 10px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface);color:var(--el-text-color-regular);font:inherit;font-size:11.5px;cursor:pointer}
.tool-refresh:hover{border-color:color-mix(in srgb,var(--el-color-primary) 30%,var(--md-border));color:var(--el-color-primary)}
.tool-refresh:disabled{opacity:.55;cursor:default}
.tool-filter-bar{display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding:2px 0 10px;margin-bottom:11px;border-bottom:1px solid var(--md-border)}
.tool-filter-bar button{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border:1px solid transparent;border-radius:999px;background:transparent;color:var(--el-text-color-secondary);font:inherit;font-size:11.5px;cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.tool-filter-bar button:hover{background:var(--md-soft-bg);color:var(--el-text-color-primary)}
.tool-filter-bar button.active{border-color:color-mix(in srgb,var(--el-color-primary) 24%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 10%,var(--md-surface));color:var(--el-color-primary);font-weight:600}
.tool-filter-bar em{font-style:normal;font-size:10px;opacity:.8}
.tool-market-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:9px;font-size:11px;color:var(--el-text-color-secondary)}
.tool-market-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px;align-items:stretch}
.tool-market-card{display:flex;align-items:flex-start;gap:11px;min-width:0;min-height:122px;padding:14px;border:1px solid var(--md-border);border-radius:14px;background:var(--md-surface);cursor:pointer;text-align:left;transition:border-color .15s,box-shadow .15s,transform .15s,background .15s}
.tool-market-card:hover{border-color:color-mix(in srgb,var(--el-color-primary) 30%,var(--md-border));box-shadow:0 6px 18px color-mix(in srgb,#000 8%,transparent);transform:translateY(-1px)}
.tool-market-card:focus-visible{outline:2px solid color-mix(in srgb,var(--el-color-primary) 55%,transparent);outline-offset:2px}
.tool-market-card.off{background:color-mix(in srgb,var(--md-surface) 82%,var(--md-soft-bg))}
.tool-market-card.off .tool-market-icon{filter:grayscale(.35);opacity:.82}
.tool-market-icon{display:grid;place-items:center;flex:0 0 auto;width:40px;height:40px;border-radius:50%;background:linear-gradient(145deg,#34343c,#656570);color:#fff;border:0;box-shadow:inset 0 0 0 1px color-mix(in srgb,#fff 14%,transparent)}
.tool-market-icon.is-large{width:48px;height:48px}
.tool-market-icon[data-domain='fs']{--tool-accent:#4f7cff}
.tool-market-icon[data-domain='shell']{--tool-accent:#c47a0a}
.tool-market-icon[data-domain='net']{--tool-accent:#0f9f6e}
.tool-market-icon[data-domain='ui']{--tool-accent:#7c5cff}
.tool-market-icon[data-domain='memory']{--tool-accent:#c2417a}
.tool-market-icon[data-domain='plan']{--tool-accent:#4f6f8f}
.tool-market-icon[data-domain='agent']{--tool-accent:#b7791f}
.tool-market-icon[data-domain='mcp']{--tool-accent:#0f766e}
.tool-market-icon[data-domain='other']{--tool-accent:#6b7280}
.tool-market-body{display:flex;flex:1;flex-direction:column;gap:5px;min-width:0}
.tool-market-title-row{display:flex;align-items:flex-start;gap:6px;min-width:0;flex-wrap:wrap}
.tool-market-title-row strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13.5px;font-weight:650;line-height:1.35;color:var(--el-text-color-primary)}
.tool-market-badge{padding:1px 7px;border-radius:999px;background:color-mix(in srgb,var(--el-text-color-placeholder) 14%,transparent);color:var(--el-text-color-regular);font-size:10px;line-height:1.5;white-space:nowrap}
.tool-market-badge.is-off{background:color-mix(in srgb,var(--el-color-danger) 10%,transparent);color:var(--el-color-danger)}
.tool-market-body p{display:-webkit-box;min-height:36px;margin:1px 0 0;overflow:hidden;font-size:12px;line-height:1.55;color:var(--el-text-color-regular);-webkit-box-orient:vertical;-webkit-line-clamp:2}
.tool-market-tags{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:auto}
.tool-market-tag{padding:1px 7px;border-radius:999px;background:color-mix(in srgb,var(--md-border) 26%,transparent);color:var(--el-text-color-regular);font-size:10px;line-height:17px;white-space:nowrap}
.tool-market-tag.is-domain{background:color-mix(in srgb,var(--tool-accent,var(--el-color-primary)) 12%,transparent);color:var(--tool-accent,var(--el-color-primary));font-weight:600}
.tool-market-tag.is-domain[data-domain='fs']{--tool-accent:#4f7cff}
.tool-market-tag.is-domain[data-domain='shell']{--tool-accent:#c47a0a}
.tool-market-tag.is-domain[data-domain='net']{--tool-accent:#0f9f6e}
.tool-market-tag.is-domain[data-domain='ui']{--tool-accent:#7c5cff}
.tool-market-tag.is-domain[data-domain='memory']{--tool-accent:#c2417a}
.tool-market-tag.is-domain[data-domain='plan']{--tool-accent:#4f6f8f}
.tool-market-tag.is-domain[data-domain='agent']{--tool-accent:#b7791f}
.tool-market-tag.is-domain[data-domain='mcp']{--tool-accent:#0f766e}
.tool-market-tag.is-warn{background:color-mix(in srgb,var(--el-color-warning) 13%,transparent);color:color-mix(in srgb,var(--el-color-warning) 82%,var(--el-text-color-primary));font-weight:600}
.tool-market-toggle{display:inline-flex;align-items:center;gap:3px;flex:0 0 auto;margin-top:1px;padding:4px 8px;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface);color:var(--el-text-color-secondary);font:inherit;font-size:10.5px;cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s,color .15s}
.tool-market-toggle:hover{border-color:color-mix(in srgb,var(--el-color-primary) 32%,var(--md-border));color:var(--el-color-primary)}
.tool-market-toggle.on{border-color:color-mix(in srgb,var(--el-color-success) 28%,var(--md-border));background:color-mix(in srgb,var(--el-color-success) 10%,var(--md-surface));color:color-mix(in srgb,var(--el-color-success) 82%,var(--el-text-color-primary));font-weight:600}
.tool-empty-market{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:18px 20px}
.tool-empty-mark{display:grid;place-items:center;width:44px;height:44px;flex:0 0 auto;border-radius:13px;border:1px dashed var(--md-border);background:var(--md-surface);color:var(--el-text-color-placeholder)}
.tool-empty-market>div:nth-child(2){flex:1;min-width:180px}
.tool-empty-market strong{display:block;font-size:13px;color:var(--el-text-color-primary)}
.tool-empty-market p{margin:3px 0 0;font-size:11.5px;line-height:1.6;color:var(--el-text-color-secondary)}
.tool-empty-market>button{padding:5px 10px;border:1px solid var(--md-border);border-radius: 6px;background:var(--md-surface);color:var(--el-text-color-regular);font:inherit;font-size:11px;cursor:pointer}
.tool-empty-market>button:hover{border-color:var(--el-color-primary);color:var(--el-color-primary)}

/* 详情抽屉：阅读态优先，技术字段全部收进折叠区 */
:global(.tool-detail-drawer){--el-drawer-padding-primary:0}
:global(.tool-detail-drawer .el-drawer__body){padding:0;overflow:hidden}
.tool-detail-sheet{display:flex;flex-direction:column;gap:14px;height:100%;overflow-y:auto;padding:20px 22px 26px;background:var(--md-surface)}
.tool-detail-sheet-head{position:sticky;top:-20px;z-index:2;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin:-20px -22px 0;padding:18px 22px 14px;border-bottom:1px solid var(--md-border);background:var(--md-surface)}
.tool-detail-sheet-title{display:flex;align-items:flex-start;gap:12px;min-width:0}
.tool-detail-name-line{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.tool-detail-name-line strong{font-size:16px;font-weight:650;line-height:1.35;color:var(--el-text-color-primary)}
.tool-detail-sheet-title p{margin:3px 0 0;font-size:11.5px;color:var(--el-text-color-secondary)}
.tool-drawer-close{display:grid;place-items:center;width:28px;height:28px;flex:0 0 auto;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface);color:var(--el-text-color-secondary);cursor:pointer}
.tool-drawer-close:hover{color:var(--el-color-primary);border-color:color-mix(in srgb,var(--el-color-primary) 30%,var(--md-border))}
.tool-detail-enable-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--md-border);border-radius:10px;background:var(--md-soft-bg)}
.tool-enable-switch{display:inline-flex;align-items:center;gap:7px;font-size:12px;font-weight:600;color:var(--el-text-color-primary);cursor:pointer}
.tool-enable-switch input{width:15px;height:15px;margin:0;accent-color:var(--el-color-primary);cursor:pointer}
.tool-detail-enable-note{font-size:10.5px;color:var(--el-text-color-secondary)}
.tool-detail-facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.tool-detail-fact{display:flex;flex-direction:column;gap:3px;padding:9px 11px;border:1px solid var(--md-border);border-radius: 8px;background:var(--md-surface)}
.tool-detail-fact span{font-size:10px;color:var(--el-text-color-secondary)}
.tool-detail-fact strong{font-size:12px;line-height:1.35;color:var(--el-text-color-primary)}
.tool-detail-fact.is-warn{border-color:color-mix(in srgb,var(--el-color-warning) 30%,var(--md-border));background:color-mix(in srgb,var(--el-color-warning) 7%,var(--md-surface))}
.tool-detail-fact.is-warn strong{color:var(--el-color-warning)}
.tool-detail-block{display:flex;flex-direction:column;gap:7px}
.tool-detail-block h4,.tool-params-head h4{margin:0;font-size:12.5px;font-weight:650;color:var(--el-text-color-primary)}
.tool-detail-block>p{margin:0;font-size:12.5px;line-height:1.7;color:var(--el-text-color-regular)}
.tool-detail-model-desc{margin:0;font-size:11.5px;line-height:1.7;color:var(--el-text-color-secondary)}
.tool-detail-boundary{margin:0;padding:9px 11px;border-left:2px solid color-mix(in srgb,var(--el-color-primary) 40%,var(--md-border));border-radius:0 8px 8px 0;background:var(--md-soft-bg);font-size:12px;line-height:1.65;color:var(--el-text-color-regular)}
.tool-detail-block .tool-approval{margin:0}
.tool-detail-block .tool-approval span{font-size:12px;color:var(--el-text-color-regular)}
.tool-params-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap}
.tool-params-head span{font-size:10.5px;color:var(--el-text-color-secondary)}
.tool-param-table{width:100%;border-collapse:collapse;font-size:11.5px}
.tool-param-table th,.tool-param-table td{padding:6px 7px;border:1px solid var(--md-border);text-align:left;vertical-align:top}
.tool-param-table th{background:var(--md-soft-bg);font-weight:600;color:var(--el-text-color-primary)}
.tool-param-table td{color:var(--el-text-color-regular)}
.tool-param-table th:nth-child(2){width:48px}
.tool-param-table code{padding:1px 4px;border-radius:4px;background:var(--md-soft-bg);font-family:ui-monospace,Consolas,monospace;font-size:10px}
.tool-req{display:inline-block;padding:1px 5px;border-radius:8px;background:var(--md-soft-bg);color:var(--el-text-color-secondary);font-size:9.5px;white-space:nowrap}
.tool-req.on{background:color-mix(in srgb,var(--el-color-danger) 10%,transparent);color:var(--el-color-danger);font-weight:600}
.tool-raw{border-top:1px dashed var(--md-border);padding-top:10px}
.tool-raw summary{cursor:pointer;font-size:11.5px;color:var(--el-text-color-secondary)}
.tool-raw pre{margin:8px 0 0;max-height:280px;overflow:auto;padding:10px;border-radius:8px;background:var(--md-soft-bg);font-size:10.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word}

/* ---------------- 组件语言：工作台只用一套表面、几何与主操作 ---------------- */
.ags {
  grid-template-columns: 168px minmax(0, 1fr);
  background: var(--md-surface);
  font-size: var(--md-font-body);
}

.ags-tabs {
  gap: 2px;
  padding: 16px 10px;
  border-right: 1px solid var(--md-line);
  background: var(--md-surface);
}

.ags-tabs button {
  height: 34px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--md-radius-sm);
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-body);
  font-weight: 500;
}

.ags-tabs button:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.ags-tabs button.active {
  background: var(--md-soft-bg);
  color: var(--el-text-color-primary);
  font-weight: 600;
  box-shadow: none;
}

.ags-body {
  --ags-body-pad-y: 20px;
  padding: var(--ags-body-pad-y) 24px 22px;
}

.ags-section {
  gap: 14px;
}

.ags-section label,
.provider-form label {
  gap: 6px;
  font-size: var(--md-font-meta);
}

.ags-field,
.ags-section select,
.ags-section input[type='number'],
.provider-form input:not([type='checkbox']):not([type='radio']) {
  box-sizing: border-box;
  height: var(--md-control-h);
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
  color: var(--el-text-color-primary);
  font: inherit;
  font-size: var(--md-font-body);
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s, background 0.15s;
}

.ags-field:focus,
.ags-section select:focus,
.ags-section input[type='number']:focus,
.provider-form input:not([type='checkbox']):not([type='radio']):focus {
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  background: var(--md-surface);
  box-shadow: var(--md-focus-ring);
}

.ags-area {
  min-height: 112px;
  max-height: 360px;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
  font: 11.5px/1.6 ui-monospace, Consolas, monospace;
  field-sizing: content;
  resize: none;
}

.ags-area:focus {
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  background: var(--md-surface);
  box-shadow: var(--md-focus-ring);
  outline: none;
}

.context-page {
  max-width: none;
  gap: 12px;
}

.context-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.context-hero {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  padding: 2px 0;
}

.context-hero-copy {
  min-width: 0;
  max-width: 760px;
}

.context-kicker {
  display: block;
  margin-bottom: 4px;
  color: var(--el-color-primary);
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.08em;
}

.context-hero h3,
.knowledge-hero h3 {
  margin: 0;
  color: var(--el-text-color-primary);
  font-size: 18px;
  font-weight: 650;
  letter-spacing: -0.025em;
}

.context-hero p,
.knowledge-hero p {
  margin: 5px 0 0;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-meta);
  line-height: 1.65;
}

.context-template {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  padding-top: 2px;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-meta);
}

.context-template select {
  height: var(--md-control-h);
  padding: 0 24px 0 9px;
  border: 1px solid var(--md-border);
  border-radius: 6px;
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  font: inherit;
}

.prompt-pane-switch {
  display: inline-flex;
  align-self: flex-start;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: var(--md-soft-bg);
}

.prompt-pane-switch button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: var(--md-font-meta);
  cursor: pointer;
}

.prompt-pane-switch button:hover {
  color: var(--el-text-color-primary);
}

.prompt-pane-switch button.active {
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.07);
}

.prompt-editor-card,
.prompt-reader-card {
  overflow: hidden;
  border: 1px solid var(--md-border);
  border-radius: 12px;
  background: var(--md-surface);
}

.prompt-editor-head,
.prompt-reader-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--md-border);
}

.prompt-editor-head > div,
.prompt-reader-head > div:first-child {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.prompt-editor-head strong,
.prompt-reader-head strong {
  color: var(--el-text-color-primary);
  font-size: var(--md-font-body);
  font-weight: 650;
}

.prompt-editor-head span,
.prompt-reader-head span {
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  line-height: 1.5;
}

.prompt-reader-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
}

.prompt-readonly-badge {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: 5px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.prompt-editor-head .primary {
  height: 30px;
  padding: 0 12px;
  border: 0;
  border-radius: 6px;
  background: var(--md-action-bg);
  color: var(--md-action-fg);
  font-size: var(--md-font-caption);
  font-weight: 600;
}

.prompt-editor-head .primary:hover:not(:disabled) {
  background: var(--md-action-hover);
  color: var(--md-action-fg);
}

.prompt-editor-card .prompt-editor {
  display: block;
  width: 100%;
  min-height: 320px;
  max-height: none;
  padding: 16px 18px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--el-text-color-primary);
  font: 12px/1.75 ui-monospace, Consolas, 'Microsoft YaHei', monospace;
  field-sizing: content;
  resize: none;
}

.prompt-editor-card .prompt-editor:focus {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--el-color-primary) 28%, transparent);
}

.prompt-editor-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 16px;
  border-top: 1px solid var(--md-border);
  background: color-mix(in srgb, var(--md-soft-bg) 48%, var(--md-surface));
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-caption);
}

.prompt-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.prompt-reader {
  min-height: 360px;
  max-height: 520px;
  margin: 0;
  padding: 18px 20px;
  overflow: auto;
  background: color-mix(in srgb, var(--md-soft-bg) 34%, var(--md-surface));
  color: var(--el-text-color-regular);
  font: 11.5px/1.75 ui-monospace, Consolas, 'Microsoft YaHei', monospace;
  white-space: pre-wrap;
  word-break: break-word;
}

.prompt-reader-state {
  display: grid;
  place-items: center;
  min-height: 360px;
  padding: 24px;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-meta);
}

.prompt-reader-state.error {
  color: var(--el-color-danger);
}

.knowledge-hero {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  padding: 20px;
  border: 1px solid var(--md-border);
  border-radius: 14px;
  background: var(--md-surface);
}

.knowledge-mark {
  display: grid;
  flex: 0 0 48px;
  place-items: center;
  width: 48px;
  height: 48px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--el-color-primary) 9%, var(--md-soft-bg));
  color: var(--el-color-primary);
}

.knowledge-source-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.knowledge-source {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-surface);
}

.knowledge-source-icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
}

.knowledge-source > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.knowledge-source b {
  font-size: var(--md-font-body);
  font-weight: 600;
}

.knowledge-source small {
  overflow: hidden;
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.knowledge-source-state {
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: 10px;
  white-space: nowrap;
}

.knowledge-source-state.ready {
  background: color-mix(in srgb, var(--el-color-success) 10%, transparent);
  color: var(--el-color-success);
}

.knowledge-source-state.pending {
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
  color: var(--el-color-warning);
}

.knowledge-footnote {
  margin: 0;
  padding: 0 2px;
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-caption);
  line-height: 1.6;
}

.memory-catalog-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 20px;
}

.memory-catalog-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
}

.memory-catalog-head > div:first-child {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.memory-catalog-head strong {
  font-size: 15px;
  font-weight: 700;
}

.memory-catalog-head .ags-help {
  max-width: 620px;
  margin: 0;
}

.memory-catalog-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.memory-catalog-head-actions > button {
  white-space: nowrap;
}

.memory-catalog-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.memory-catalog-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--md-soft-bg) 72%, transparent);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  line-height: 1.55;
}

.memory-catalog-summary .primary {
  flex: 0 0 auto;
  white-space: nowrap;
}

.memory-category-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.memory-category-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border: 1px solid var(--md-border);
  border-radius: 999px;
  background: var(--md-surface);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  cursor: pointer;
}

.memory-category-chip:hover {
  border-color: color-mix(in srgb, var(--el-color-primary) 40%, var(--md-border));
  color: var(--el-text-color-primary);
}

.memory-category-chip.active {
  border-color: color-mix(in srgb, var(--el-color-primary) 55%, var(--md-border));
  background: color-mix(in srgb, var(--el-color-primary) 12%, var(--md-surface));
  color: var(--el-color-primary);
}

.memory-category-chip em {
  font-style: normal;
  opacity: 0.72;
}

.memory-entry-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.memory-entry {
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-surface);
  overflow: hidden;
}

.memory-entry > summary {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  cursor: pointer;
  list-style: none;
}

.memory-entry > summary::-webkit-details-marker {
  display: none;
}

.memory-entry > summary:hover {
  background: color-mix(in srgb, var(--md-soft-bg) 70%, transparent);
}

.memory-entry-id {
  flex: 0 0 auto;
  color: var(--el-text-color-placeholder);
  font-family: var(--md-font-mono, ui-monospace, monospace);
  font-size: 11px;
}

.memory-entry-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: var(--md-font-body);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.memory-entry-meta {
  flex: 0 0 auto;
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-caption);
}

.memory-legacy-chip {
  flex: 0 0 auto;
  padding: 1px 6px;
  border: 1px solid color-mix(in srgb, var(--el-color-warning) 35%, var(--md-border));
  border-radius: 999px;
  color: var(--el-color-warning);
  font-size: 10px;
}

.memory-entry-body {
  padding: 0 12px 12px;
}

.memory-entry-content {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-regular);
  font-size: var(--md-font-caption);
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.memory-entry-foot {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  padding-top: 8px;
  color: var(--el-text-color-placeholder);
  font-size: 11px;
}

.memory-archived-chip {
  flex: 0 0 auto;
  padding: 1px 6px;
  border: 1px solid var(--md-border);
  border-radius: 999px;
  color: var(--el-text-color-placeholder);
  font-size: 10px;
}

.memory-entry-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 9px;
}

.ags-section .memory-entry-actions button,
.memory-entry-actions button {
  align-self: auto;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--md-border);
  border-radius: 6px;
  background: var(--md-surface);
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.ags-section .memory-entry-actions button:hover:not(:disabled),
.memory-entry-actions button:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--el-color-primary) 40%, var(--md-border));
  background: var(--md-soft-bg);
  color: var(--el-text-color-primary);
}

.ags-section .memory-entry-actions button.danger,
.memory-entry-actions button.danger {
  border-color: color-mix(in srgb, var(--el-color-danger) 28%, var(--md-border));
  color: var(--el-color-danger);
}

.memory-entry-editor {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 12px;
  border: 1px solid var(--md-border);
  border-radius: 9px;
  background: color-mix(in srgb, var(--md-soft-bg) 58%, var(--md-surface));
}

.memory-entry-editor label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.memory-entry-editor input,
.memory-entry-editor select,
.memory-entry-editor textarea {
  width: 100%;
  padding: 7px 9px;
  border: 1px solid var(--md-border);
  border-radius: 7px;
  outline: 0;
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  font: inherit;
  font-size: var(--md-font-caption);
  line-height: 1.55;
  resize: vertical;
}

.memory-entry-editor input:focus,
.memory-entry-editor select:focus,
.memory-entry-editor textarea:focus {
  border-color: color-mix(in srgb, var(--el-color-primary) 48%, var(--md-border));
}

.memory-editor-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.memory-editor-actions {
  display: flex;
  gap: 8px;
  padding-top: 2px;
}

.memory-source {
  max-height: 260px;
  margin: 9px 0 0;
  padding: 10px 12px;
  overflow: auto;
  border: 1px solid var(--md-border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--md-soft-bg) 76%, transparent);
  color: var(--el-text-color-regular);
  font: 11px/1.65 ui-monospace, Consolas, 'Microsoft YaHei', monospace;
  white-space: pre-wrap;
  word-break: break-word;
}

.memory-injection-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px;
}

.memory-injection-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.memory-injection-head span {
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-caption);
}

.memory-injection-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.memory-injection-body h4 {
  margin: 0 0 5px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  font-weight: 600;
}

.memory-injection-body pre {
  max-height: 220px;
  margin: 0;
  padding: 10px 12px;
  overflow: auto;
  border: 1px solid var(--md-border);
  border-radius: 8px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-regular);
  font: 11px/1.65 ui-monospace, Consolas, 'Microsoft YaHei', monospace;
  white-space: pre-wrap;
  word-break: break-word;
}

.memory-injection-recall {
  margin: 6px 0 0;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  line-height: 1.6;
  white-space: pre-wrap;
}

.memory-injection-error {
  color: var(--el-color-danger);
}

.memory-switch-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.ags-section label.memory-switch {
  flex-direction: row;
  align-items: flex-start;
}

.memory-switch {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 11px 12px;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-surface);
  cursor: pointer;
}

.memory-switch input {
  margin-top: 2px;
  accent-color: var(--el-color-primary);
}

.memory-switch span {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.memory-switch b {
  color: var(--el-text-color-primary);
  font-size: var(--md-font-meta);
  font-weight: 600;
}

.memory-switch small {
  color: var(--el-text-color-placeholder);
  font-size: 10.5px;
  line-height: 1.45;
}

.ags-section .memory-auto-card > label {
  flex-direction: row;
  align-items: center;
  white-space: nowrap;
}

.memory-auto-card {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 12px 14px;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-soft-bg);
}

.memory-auto-card > label {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  color: var(--el-text-color-regular);
  font-size: var(--md-font-meta);
}

.memory-inline-input {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.memory-inline-input input {
  width: 52px;
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--md-border);
  border-radius: 5px;
  background: var(--md-surface);
  color: inherit;
  font: inherit;
}

.ags-section .memory-inline-input input[type='number'] {
  flex: 0 0 52px;
  width: 52px;
}

.memory-inline-input em {
  color: var(--el-text-color-placeholder);
  font-style: normal;
  font-size: 10.5px;
}

.memory-auto-card p {
  margin: 0;
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
  line-height: 1.5;
}

.project-memory-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.project-memory-head > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.project-memory-head strong {
  font-size: var(--md-font-body);
  font-weight: 650;
}

.project-memory-head span {
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

.memory-ledger-card {
  overflow: hidden;
  border: 1px solid var(--md-border);
  border-radius: 12px;
  background: var(--md-surface);
}

.memory-ledger-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 13px 15px;
  border-bottom: 1px solid var(--md-border);
}

.memory-ledger-head > div:first-child {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.memory-ledger-head strong {
  font-size: var(--md-font-body);
  font-weight: 650;
}

.memory-ledger-head span {
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

.memory-scope-tabs {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: var(--md-soft-bg);
}

.memory-scope-tabs button {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
}

.memory-scope-tabs button.active {
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.07);
}

.memory-ledger-body {
  display: grid;
  grid-template-columns: 250px minmax(0, 1fr);
  min-height: 320px;
}

.memory-ledger-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 420px;
  padding: 6px;
  overflow-y: auto;
  border-right: 1px solid var(--md-border);
  background: color-mix(in srgb, var(--md-soft-bg) 45%, var(--md-surface));
}

.memory-ledger-item {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-regular);
  text-align: left;
  cursor: pointer;
}

.memory-ledger-item:hover {
  background: var(--md-hover);
}

.memory-ledger-item.active {
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  box-shadow: inset 0 0 0 1px var(--md-border);
}

.memory-scope-chip {
  flex: 0 0 auto;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: 9.5px;
  line-height: 15px;
}

.memory-scope-chip[data-scope='project'] {
  background: color-mix(in srgb, var(--el-color-primary) 9%, transparent);
  color: var(--el-color-primary);
}

.memory-ledger-name {
  min-width: 0;
  overflow: hidden;
  font-size: var(--md-font-meta);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.memory-ledger-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 12px;
}

.memory-ledger-editor-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.memory-ledger-editor-head strong {
  font-size: var(--md-font-meta);
  font-weight: 600;
}

.memory-ledger-editor-head span {
  color: var(--el-text-color-placeholder);
  font-size: 10.5px;
}

.memory-editor {
  flex: 1;
  min-height: 220px;
  max-height: 360px;
}

.memory-ledger-actions {
  display: flex;
  gap: 6px;
}

.memory-ledger-empty {
  margin: 0;
  padding: 30px 20px;
  color: var(--el-text-color-placeholder);
  font-size: var(--md-font-meta);
  line-height: 1.6;
  text-align: center;
}

.project-memory-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
}

.memory-advanced {
  padding: 0 12px 12px;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-surface);
}

.memory-advanced summary {
  padding: 10px 0;
  color: var(--el-text-color-regular);
  font-size: var(--md-font-meta);
  font-weight: 600;
  cursor: pointer;
}

.memory-advanced .ags-grid {
  margin-top: 6px;
}

.profile-editor {
  min-height: 180px;
  max-height: none;
}

.profile-card {
  gap: 12px;
  padding: 16px;
  border-radius: 12px;
  background: var(--md-surface);
}

.profile-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px 16px;
}

.profile-card-head > div {
  min-width: 0;
}

.profile-card-head > div:first-child {
  flex: 1 1 320px;
}

.profile-card-head strong {
  display: block;
  font-size: var(--md-font-body);
  font-weight: 650;
}

.profile-card-head .ags-help {
  max-width: 760px;
  margin: 4px 0 0;
  font-size: var(--md-font-meta);
}

.profile-card-actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.profile-card .profile-distill {
  flex: 0 0 auto;
  height: var(--md-control-h-sm);
  padding: 0 10px;
  border: 1px solid var(--md-border);
  border-radius: 6px;
  background: var(--md-surface);
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: var(--md-font-caption);
  cursor: pointer;
}

.profile-card .profile-distill:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--el-color-primary) 32%, var(--md-border));
  color: var(--el-color-primary);
}

.profile-card .profile-distill:disabled {
  opacity: 0.45;
  cursor: default;
}

.profile-card-actions .primary {
  height: var(--md-control-h-sm);
  padding: 0 12px;
  border: 0;
  border-radius: 6px;
  background: var(--md-action-bg);
  color: var(--md-action-fg);
  font: inherit;
  font-size: var(--md-font-caption);
  font-weight: 600;
  cursor: pointer;
}

.profile-card-actions .primary:hover {
  background: var(--md-action-hover);
}

.profile-card-foot {
  display: flex;
  align-items: center;
  gap: 12px;
}

.profile-card-foot span {
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

.ags-section button {
  align-self: flex-start;
  height: var(--md-control-h);
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
  color: var(--el-text-color-regular);
  font: inherit;
  font-size: var(--md-font-meta);
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s, color 0.14s, border-color 0.14s;
}

.ags-section button:hover:not(:disabled) {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.ags-section button.danger {
  background: color-mix(in srgb, var(--el-color-danger) 7%, transparent);
  color: var(--el-color-danger);
}

.ags-card {
  padding: 14px;
  border: 0;
  border-radius: var(--md-radius-md);
  background: var(--md-soft-bg);
}

.ags-help {
  margin: 0;
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-meta);
  line-height: 1.6;
}

.ags-tool-group-head {
  padding: 6px 2px;
  border-bottom: 1px solid var(--md-line);
  font-size: var(--md-font-meta);
}

.ags-tool-group-head span {
  border-radius: 6px;
  background: var(--md-soft-bg);
  font-size: var(--md-font-caption);
}

.ags-foot {
  gap: 12px;
  padding: 10px 18px;
  border-top: 1px solid var(--md-line);
  background: var(--md-surface);
}

.ags-foot span {
  font-size: var(--md-font-caption);
}

.ags-foot .primary {
  height: var(--md-control-h);
  margin-left: auto;
  padding: 0 14px;
  border: 0;
  border-radius: var(--md-radius-sm);
  background: var(--md-action-bg);
  color: var(--md-action-fg);
  font: inherit;
  font-size: var(--md-font-meta);
  font-weight: 600;
  cursor: pointer;
}

.ags-foot .primary:hover {
  background: var(--md-action-hover);
}

/* 工作台二级导航：统一为 26px 分段器，和模型页保持同一套控件语言 */
.ext-subnav,
.model-subnav,
.rt-subnav,
.context-subnav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  width: max-content;
  max-width: 100%;
  padding: 3px;
  border: 0;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
}

.ext-subnav button,
.model-subnav button,
.rt-subnav button,
.context-subnav button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: var(--md-control-h-sm);
  padding: 0 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: var(--md-font-meta);
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}

.ext-subnav button:hover,
.model-subnav button:hover,
.rt-subnav button:hover,
.context-subnav button:hover {
  background: color-mix(in srgb, var(--md-surface) 60%, transparent);
  color: var(--el-text-color-primary);
}

.ext-subnav button.active,
.model-subnav button.active,
.rt-subnav button.active,
.context-subnav button.active {
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.07);
}

.ext-subnav button em {
  margin-left: 5px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-border) 55%, transparent);
  font-style: normal;
  font-size: 9.5px;
  line-height: 15px;
}

.ext-subnav button.active em {
  background: color-mix(in srgb, var(--el-color-primary) 9%, var(--md-surface));
  color: var(--el-color-primary);
}

.model-shell {
  grid-template-columns: 208px minmax(0, 1fr);
  border: 0;
  border-radius: 12px;
  background: var(--md-soft-bg);
}

.provider-side {
  border-right: 0;
  background: transparent;
}

.provider-side-head {
  padding: 14px 12px 8px;
}

.provider-side-title {
  font-size: var(--md-font-body);
}

.provider-side-title strong {
  font-size: var(--md-font-body);
  font-weight: 600;
}

.provider-total {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border: 0;
  border-radius: 6px;
  background: var(--md-surface);
  font-size: var(--md-font-caption);
}

.provider-side .provider-add {
  height: var(--md-control-h-sm);
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: var(--md-surface);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

.provider-side .provider-add:hover {
  color: var(--el-text-color-primary);
}

.provider-search {
  height: var(--md-control-h);
  margin: 0 10px 8px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-surface);
}

.provider-search:focus-within {
  border-color: color-mix(in srgb, var(--el-color-primary) 40%, transparent);
  box-shadow: var(--md-focus-ring);
}

.provider-search input {
  font-size: var(--md-font-body);
}

.provider-list {
  gap: 2px;
  padding: 2px 8px 8px;
}

.model-section .provider-card {
  gap: 9px;
  min-height: 44px;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
}

.model-section .provider-card:hover {
  background: color-mix(in srgb, var(--md-surface) 60%, transparent);
}

.model-section .provider-card.active {
  border-color: transparent;
  background: var(--md-surface);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
}

.provider-mark {
  flex-basis: 28px;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  font-size: var(--md-font-caption);
}

.provider-mark.lg {
  flex-basis: 34px;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  font-size: var(--md-font-meta);
}

.provider-name {
  font-size: var(--md-font-body);
  font-weight: 500;
}

.provider-sub {
  font-size: var(--md-font-caption);
}

.provider-current {
  height: 22px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: color-mix(in srgb, var(--el-color-primary) 9%, transparent);
  color: var(--el-color-primary);
  font-size: var(--md-font-caption);
  line-height: 22px;
}

.provider-demo {
  font-size: var(--md-font-caption);
}

.provider-detail {
  padding: 16px 18px;
  border-radius: 0 12px 12px 0;
  background: var(--md-surface);
}

.provider-detail-head {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--md-line);
}

.provider-title-copy strong {
  font-size: var(--md-font-title);
}

.provider-title-copy span {
  font-size: var(--md-font-caption);
}

.provider-head-actions {
  gap: 4px;
}

.model-section .provider-head-actions button {
  height: var(--md-control-h-sm);
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

.model-section .provider-head-actions button:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.model-section .provider-head-actions button.danger {
  background: color-mix(in srgb, var(--el-color-danger) 7%, transparent);
  color: var(--el-color-danger);
}

.provider-badge {
  height: 22px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: color-mix(in srgb, var(--el-color-primary) 9%, transparent);
  color: var(--el-color-primary);
  font-size: var(--md-font-caption);
  line-height: 22px;
}

.provider-form {
  gap: 12px;
}

.model-enable-card {
  padding: 18px;
  border: 0;
  border-radius: 12px;
  background: var(--md-soft-bg);
}

.model-enable-head strong {
  font-size: 13.5px;
}

.model-enable-head span {
  margin-top: 3px;
  font-size: var(--md-font-meta);
}

.model-enable-bulk {
  gap: 4px;
}

.model-enable-bulk button {
  height: var(--md-control-h-sm);
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: var(--md-surface);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

.model-enable-bulk button:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.model-matrix {
  margin-top: 12px;
  border: 0;
  border-radius: var(--md-radius-md);
  background: var(--md-surface);
}

.model-matrix-head {
  height: 34px;
  border-bottom: 1px solid var(--md-line);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
}

.model-matrix-row {
  min-height: 40px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--md-line);
}

.model-matrix-row:last-child {
  border-bottom: 0;
}

.model-matrix-name b {
  font-size: var(--md-font-body);
  font-weight: 500;
}

.model-matrix-name small {
  font-size: var(--md-font-caption);
}

/* 工具页与工作台同源：输入、筛选、卡片和开关共用一套几何 */
.ags-section label.tool-search {
  height: var(--md-control-h);
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
}

.ags-section label.tool-search:focus-within {
  border-color: color-mix(in srgb, var(--el-color-primary) 40%, transparent);
  background: var(--md-surface);
  box-shadow: var(--md-focus-ring);
}

.tool-search input {
  font-size: var(--md-font-body);
}

.tool-refresh {
  height: var(--md-control-h);
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-meta);
}

.tool-refresh:hover:not(:disabled) {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
  border-color: transparent;
}

.tool-filter-bar {
  gap: 4px;
  padding: 2px 0 10px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--md-line);
}

.tool-filter-bar button {
  height: var(--md-control-h-sm);
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  font-size: var(--md-font-caption);
}

.tool-filter-bar button:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.tool-filter-bar button.active {
  border: 0;
  background: var(--md-soft-bg);
  color: var(--el-text-color-primary);
  font-weight: 600;
}

.tool-filter-bar em {
  font-size: var(--md-font-caption);
}

.tool-market-head {
  font-size: var(--md-font-caption);
}

.tool-market-card {
  border: 1px solid var(--md-line);
  border-radius: 12px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.025);
}

.tool-market-card:hover {
  border-color: var(--md-line-strong);
  box-shadow: var(--md-card-shadow);
}

.tool-market-title-row strong {
  font-size: 13px;
}

.tool-market-body p {
  font-size: var(--md-font-meta);
}

.tool-market-badge,
.tool-market-tag {
  border-radius: 6px;
  font-size: var(--md-font-caption);
}

.tool-market-toggle {
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  font-size: var(--md-font-caption);
}

.tool-market-toggle:hover {
  background: var(--md-hover);
  border-color: transparent;
  color: var(--el-text-color-primary);
}

.tool-market-toggle.on {
  border-color: transparent;
  background: color-mix(in srgb, var(--el-color-success) 10%, transparent);
  color: color-mix(in srgb, var(--el-color-success) 82%, var(--el-text-color-primary));
}

.tool-empty-market > button {
  height: var(--md-control-h);
  padding: 0 10px;
  border: 0;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
  font-size: var(--md-font-meta);
}

.tool-empty-market > button:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.tool-drawer-close {
  width: var(--md-control-h);
  height: var(--md-control-h);
  border: 0;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
}

.tool-drawer-close:hover {
  border-color: transparent;
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

@media (max-width: 860px) {
  .ags {
    grid-template-columns: 1fr;
  }

  .ags-tabs {
    flex-direction: row;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 8px 10px;
    border-right: 0;
    border-bottom: 1px solid var(--md-line);
  }

  .ags-tabs button {
    height: var(--md-control-h);
    white-space: nowrap;
  }

  .ags-body {
    --ags-body-pad-y: 16px;
    padding: 16px;
  }

  .ags-foot {
    grid-row: 3;
  }
}

@media (max-width: 720px) {
  .tool-market-grid { grid-template-columns: 1fr; }
  .ags-section label.tool-search { width: 100%; }
  .tool-hero-tools { width: 100%; }
  .tool-detail-sheet { padding: 16px; }
  .tool-detail-sheet-head { top: -16px; margin: -16px -16px 0; padding: 14px 16px 12px; }
  .tool-detail-facts { grid-template-columns: 1fr; }
}
</style>
