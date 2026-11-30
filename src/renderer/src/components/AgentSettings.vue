<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import { settings, updateSettings } from '../store'
import type {
  AgentConfig,
  AgentMemoryItem,
  AgentMcpServer,
  AgentModelProfile,
  AgentSkill,
  AgentToolInfo,
  AgentVendor,
  EcosystemSource
} from '../../../shared/types'
import { supportsImageInput } from '../../../shared/modelCapability'

const props = defineProps<{
  config: AgentConfig
  projectId?: string | null
}>()
const emit = defineEmits<{ save: [config: AgentConfig] }>()

type Tab = 'model' | 'tools' | 'behavior' | 'runtime' | 'labs'
type LabTab = 'memory' | 'skills' | 'team' | 'mcp'
const tabs: Array<{ id: Tab; label: string; badge?: string }> = [
  { id: 'model', label: '模型' },
  { id: 'tools', label: '工具箱' },
  { id: 'behavior', label: '提示词' },
  { id: 'runtime', label: '运行与权限' },
  { id: 'labs', label: '实验室', badge: '实验' }
]
const labTabs: Array<{ id: LabTab; label: string }> = [
  { id: 'memory', label: '记忆画像' },
  { id: 'skills', label: '技能包' },
  { id: 'team', label: '智能体团队' },
  { id: 'mcp', label: 'MCP 服务' }
]
const tab = ref<Tab>('model')
const labTab = ref<LabTab>('memory')
const form = reactive<AgentConfig>(JSON.parse(JSON.stringify(props.config)) as AgentConfig)
if (!Array.isArray(form.teamMembers)) form.teamMembers = []
const skills = ref<AgentSkill[]>([])
const tools = ref<AgentToolInfo[]>([])
const allTools = ref<AgentToolInfo[]>([])
const toolView = ref<'active' | 'all'>('active')
const selectedToolCategory = ref<string>('all')
const selectedToolName = ref<string>('')
const toolSearch = ref<string>('')
const memories = ref<AgentMemoryItem[]>([])
const selectedMemory = ref('')
const memoryDraft = ref('')
const globalProfile = ref('')
const projectProfiles = ref<Array<{ id: string; name: string; content: string }>>([])
const expandedProjectProfileId = ref<string>('')
const distilling = ref(false)
const projectInstructions = ref('')
const defaultPrompt = ref('')
const defaultPromptLoading = ref(false)
const defaultPromptError = ref('')
const defaultPromptBox = ref<HTMLDetailsElement | null>(null)
let defaultPromptRequest = 0
const status = ref('')
const busy = ref(false)
const editingSkill = ref('')
const skillDraft = ref('')
const skillQuery = ref('')
const selectedSkillPath = ref('')
const skillDirty = ref(false)
const skillImportOpen = ref(false)
const selectedTeamKey = ref('')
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
  toolView.value === 'all' ? allTools.value : tools.value
)

const TOOL_CATEGORY_LABELS: Record<string, string> = {
  file: '文件读写与管理',
  edit: '局部精确编辑',
  search: '文本与正则搜索',
  web: '网页搜索与获取',
  memory: '记忆读写与整理',
  shell: '终端命令执行',
  plan: '任务计划',
  delegate: '子代理派发',
  ui: 'MdPad 界面操控',
  mcp: 'MCP 外部工具',
  other: '其他'
}

const TOOL_CATEGORY_ORDER = ['ui', 'file', 'edit', 'search', 'web', 'memory', 'shell', 'plan', 'delegate', 'mcp', 'other']

const groupedTools = computed(() => {
  const buckets = new Map<string, AgentToolInfo[]>()
  for (const tool of displayTools.value) {
    const key = tool.category || (tool.source === 'mcp' ? 'mcp' : 'other')
    const list = buckets.get(key) ?? []
    list.push(tool)
    buckets.set(key, list)
  }
  return [...buckets.entries()]
    .sort((a, b) => {
      const ia = TOOL_CATEGORY_ORDER.indexOf(a[0])
      const ib = TOOL_CATEGORY_ORDER.indexOf(b[0])
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
    })
    .map(([key, items]) => ({
      key,
      label: TOOL_CATEGORY_LABELS[key] || key,
      items
    }))
})

const filteredToolList = computed(() => {
  const kw = toolSearch.value.trim().toLowerCase()
  return displayTools.value.filter((tool) => {
    const cat = tool.category || (tool.source === 'mcp' ? 'mcp' : 'other')
    if (selectedToolCategory.value !== 'all' && cat !== selectedToolCategory.value) return false
    if (!kw) return true
    return tool.name.toLowerCase().includes(kw) || tool.description.toLowerCase().includes(kw)
  })
})

const selectedTool = computed<AgentToolInfo | null>(() => {
  const list = filteredToolList.value
  if (!list.length) return null
  return list.find((t) => t.name === selectedToolName.value) || list[0]
})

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

function addTeamMember(selectNew = true): void {
  if (!Array.isArray(form.teamMembers)) form.teamMembers = []
  const idx = form.teamMembers.length + 1
  form.teamMembers.push({
    id: `agent-${idx}`,
    name: `专员 ${idx}`,
    description: '负责特定子任务（如资料调研、文档审校、格式整理）',
    systemPrompt: '你是团队中的专业子代理，请专注完成交代的任务并给出清晰结构化的结论。',
    tools: ['fs_list', 'fs_read', 'fs_search'],
    maxSteps: 8,
    enabled: true,
    runner: 'builtin',
    cliCommand: '',
    cliArgs: '',
    cliTimeoutS: 180
  })
  if (selectNew) selectedTeamKey.value = `custom:${form.teamMembers.length - 1}`
}

function removeTeamMember(index: number): void {
  form.teamMembers?.splice(index, 1)
  if (form.teamMembers?.length) {
    selectedTeamKey.value = `custom:${Math.max(0, Math.min(index, form.teamMembers.length - 1))}`
  } else {
    selectedTeamKey.value = 'builtin:research'
  }
}

function setMemberTools(index: number, raw: string): void {
  const member = form.teamMembers?.[index]
  if (!member) return
  member.tools = raw.split(',').map((s) => s.trim()).filter(Boolean)
}

function toggleMemberTool(index: number, toolName: string): void {
  const member = form.teamMembers?.[index]
  if (!member) return
  if (!Array.isArray(member.tools)) member.tools = []
  const pos = member.tools.indexOf(toolName)
  if (pos >= 0) member.tools.splice(pos, 1)
  else member.tools.push(toolName)
}

const TEAM_TOOL_PRESETS = [
  'fs_list',
  'fs_read',
  'fs_search',
  'fs_edit',
  'fs_write',
  'web_search',
  'web_fetch',
  'shell_run',
  'memory_read',
  'ui_list_tabs',
  'ui_open_file'
]

const BUILTIN_TEAM_ROLES = [
  {
    id: 'research',
    name: 'research · 调研员',
    description: '检索、阅读并归纳文件与资料证据，给出带路径与行号的结论，不改写文件。',
    tools: ['fs_list', 'fs_read', 'fs_search']
  },
  {
    id: 'review',
    name: 'review · 审阅员',
    description: '核查文档结构、逻辑漏洞、边界条件与一致性风险，按优先级列出问题。',
    tools: ['fs_list', 'fs_read', 'fs_search']
  },
  {
    id: 'edit',
    name: 'edit · 局部编辑员',
    description: '先读后改，使用局部替换或写入完成子任务（需父智能体本身具备写权限）。',
    tools: ['fs_list', 'fs_read', 'fs_search', 'fs_edit', 'fs_write']
  }
]

function duplicateBuiltinRole(roleId: string): void {
  const role = BUILTIN_TEAM_ROLES.find((r) => r.id === roleId)
  if (!role) return
  if (!Array.isArray(form.teamMembers)) form.teamMembers = []
  form.teamMembers.push({
    id: `${role.id}-custom`,
    name: `${role.name.split('·')[1]?.trim() || role.id}（自定义）`,
    description: role.description,
    systemPrompt: `专注承担「${role.description}」职责，输出可直接引用的结构化中文结论。`,
    tools: [...role.tools],
    maxSteps: 8,
    enabled: true,
    runner: 'builtin'
  })
  selectedTeamKey.value = `custom:${form.teamMembers.length - 1}`
}

function applyCliPreset(index: number, preset: 'codex' | 'deepseek' | 'claude' | 'qoder'): void {
  const member = form.teamMembers?.[index]
  if (!member) return
  member.runner = 'cli'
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
  }
}

const memoryScopeFilter = ref<'all' | 'project' | 'global'>('all')
const filteredMemories = computed(() => {
  if (memoryScopeFilter.value === 'all') return memories.value
  return memories.value.filter((item) => (item.scope || 'global') === memoryScopeFilter.value)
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
const currentModels = computed(() => modelOptions[currentProfile.value.id] ?? [])

function vendorOf(id: string): AgentVendor | undefined {
  return AGENT_VENDORS.value.find((item) => item.id === id)
}

function selectProfile(profileId: string): void {
  form.activeProfileId = profileId
  modelPanel.value = 'detail'
  modelNotice.value = ''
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
      const target = currentProfile.value
      if (target.id === profile.id) {
        // 拉取结果是“发现”，合并进模型库；不覆盖已有模型，也不强行改当前选择。
        const merged = [...new Set([...(target.models ?? []), ...result.models])].slice(0, 80)
        target.models = merged
        target.visionModels = visionModels
        if (!target.model && merged.length) target.model = merged[0]
        // 当前模型在列表里时，按列表的 input_modalities 校正视觉能力。
        if (target.model && result.models.includes(target.model)) {
          target.vision = visionModels.includes(target.model)
        }
      }
      modelNotice.value = result.message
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

function syncVisionForModel(): void {
  const profile = currentProfile.value
  profile.vision = visionForModel(profile, profile.model)
}

function selectModel(name: string): void {
  const profile = currentProfile.value
  profile.model = name
  profile.vision = visionForModel(profile, name)
}

function addModelName(name?: string): void {
  const clean = (name ?? newModelName.value).trim()
  if (!clean) return
  const profile = currentProfile.value
  const models = profileModelList(profile)
  if (!models.includes(clean)) profile.models = [...models, clean].slice(0, 80)
  else profile.models = models.slice(0, 80)
  profile.model = clean
  profile.vision = visionForModel(profile, clean)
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

async function loadTools(loadAll = false): Promise<void> {
  busy.value = true
  try {
    await save(false)
    tools.value = await window.mdpad.agent.listTools()
    if (loadAll || toolView.value === 'all' || !allTools.value.length) {
      allTools.value = await window.mdpad.agent.listTools(true)
    }
    status.value =
      toolView.value === 'all'
        ? `全局支持 ${allTools.value.length} 个工具（内置 + MCP）`
        : `当前授权下模型可见 ${tools.value.length} 个工具`
  } catch (error) {
    status.value = friendlyError(error)
  } finally {
    busy.value = false
  }
}

async function loadMemory(): Promise<void> {
  try {
    const [list, gProf, projects] = await Promise.all([
      window.mdpad.agent.listMemory(props.projectId ?? null),
      window.mdpad.agent.readMemoryProfile('global', null),
      window.mdpad.agent.listProjects()
    ])
    memories.value = list
    globalProfile.value = gProf
    const loadedProfiles = await Promise.all(
      projects.map(async (p) => ({
        id: p.id,
        name: p.name,
        content: await window.mdpad.agent.readMemoryProfile('project', p.id).catch(() => '')
      }))
    )
    projectProfiles.value = loadedProfiles
    if (!selectedMemory.value && memories.value[0]) selectMemory(memories.value[0].path)
  } catch (error) {
    status.value = friendlyError(error)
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
  skillDraft.value = await window.mdpad.agent.readSkill(skill.path)
  skillDirty.value = false
}

const filteredSkills = computed(() => {
  const kw = skillQuery.value.trim().toLowerCase()
  if (!kw) return skills.value
  return skills.value.filter(
    (s) => s.name.toLowerCase().includes(kw) || (s.description || '').toLowerCase().includes(kw)
  )
})

const selectedSkill = computed<AgentSkill | null>(() => {
  const list = filteredSkills.value
  if (!list.length) return null
  return list.find((s) => s.path === selectedSkillPath.value) || list[0]
})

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

const selectedBuiltinRole = computed(() => {
  if (!selectedTeamKey.value.startsWith('builtin:')) return null
  const idKey = selectedTeamKey.value.slice(8)
  return BUILTIN_TEAM_ROLES.find((r) => r.id === idKey) || null
})

const selectedMcpServer = computed(() => {
  if (!form.mcpServers.length) return null
  return form.mcpServers.find((s) => s.id === selectedMcpId.value) || form.mcpServers[0]
})

const ECO_CATALOG = [
  { id: 'codex', mark: 'CX', name: 'Codex', hint: '~/.codex' },
  { id: 'deepseek', mark: 'DS', name: 'DeepSeek Harness', hint: '~/.deepseek' },
  { id: 'claude', mark: 'CL', name: 'Claude Code', hint: '~/.claude' },
  { id: 'cursor', mark: 'CR', name: 'Cursor', hint: '~/.cursor' },
  { id: 'doubao', mark: 'DB', name: '豆包 / Trae', hint: '~/.doubao · ~/.trae' }
]

function ecoMatches(kind: 'skills' | 'mcp' | 'team', ecoId: string): EcosystemSource[] {
  return ecosystemSources.value.filter((s) => {
    if (s.kind !== kind) return false
    if (ecoId === 'doubao') return s.ecosystem === 'doubao' || s.ecosystem === 'trae'
    if (ecoId === 'codex') return s.ecosystem === 'codex' || s.ecosystem === 'agents'
    return s.ecosystem === ecoId
  })
}

async function refreshEcosystem(): Promise<void> {
  try {
    ecosystemSources.value = await window.mdpad.agent.discoverEcosystem()
    status.value = `已扫描本机配置：发现 ${ecosystemSources.value.length} 处外部源`
  } catch (error) {
    status.value = friendlyError(error)
  }
}

watch(
  [() => tab.value, () => labTab.value, () => skills.value.length],
  () => {
    if (tab.value !== 'labs') return
    if (labTab.value === 'skills' && selectedSkill.value && editingSkill.value !== selectedSkill.value.path) {
      void editSkill(selectedSkill.value)
    }
    if (labTab.value === 'team' && !selectedTeamKey.value) {
      selectedTeamKey.value = form.teamMembers?.length ? 'custom:0' : 'builtin:research'
    }
    if (labTab.value === 'mcp' && form.mcpServers.length && !selectedMcpServer.value) {
      selectedMcpId.value = form.mcpServers[0].id
    }
  },
  { immediate: true }
)

async function saveSkill(): Promise<void> {
  if (!editingSkill.value) return
  await window.mdpad.agent.saveSkill(editingSkill.value, skillDraft.value)
  skills.value = await window.mdpad.agent.listSkills()
  skillDirty.value = false
  status.value = '技能已保存'
}

async function removeSkill(skill: AgentSkill): Promise<void> {
  if (!window.confirm(`删除技能「${skill.name}」？会删除它的整个目录，无法撤销。`)) return
  try {
    await window.mdpad.agent.deleteSkill(skill.path)
    form.enabledSkills = form.enabledSkills.filter((name) => name !== skill.name)
    skills.value = await window.mdpad.agent.listSkills()
    if (editingSkill.value === skill.path) {
      editingSkill.value = ''
      skillDraft.value = ''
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
  editingSkill.value = file
  skillDraft.value = await window.mdpad.agent.readSkill(file)
  status.value = '已创建技能，可直接编辑后保存'
}

const allModelChoices = computed(() => {
  const out: Array<{ key: string; profileId: string; profileName: string; vendor: string; model: string }> = []
  for (const prof of form.profiles) {
    const names = prof.models?.length ? prof.models : prof.model ? [prof.model] : []
    for (const modelName of names) {
      if (!modelName.trim()) continue
      out.push({
        key: `${prof.id}::${modelName}`,
        profileId: prof.id,
        profileName: prof.name || vendorNameOf(prof.vendor),
        vendor: prof.vendor,
        model: modelName
      })
    }
  }
  return out
})

function toggleSubagentModel(key: string): void {
  if (!Array.isArray(form.subagentAllowedModels)) form.subagentAllowedModels = []
  const idx = form.subagentAllowedModels.indexOf(key)
  if (idx >= 0) form.subagentAllowedModels.splice(idx, 1)
  else form.subagentAllowedModels.push(key)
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
      if (!Array.isArray(form.teamMembers)) form.teamMembers = []
      const existingIds = new Set(form.teamMembers.map((m) => m.id))
      for (const m of res.members) {
        if (!existingIds.has(m.id)) form.teamMembers.push(m)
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
  status.value = '工作区 AGENTS.md 已保存'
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

function onDefaultPromptToggle(event: Event): void {
  const box = event.target as HTMLDetailsElement
  if (box.open && !defaultPrompt.value && !defaultPromptLoading.value) void loadDefaultPrompt()
}

watch(
  () => form.promptTemplate,
  () => {
    defaultPrompt.value = ''
    defaultPromptError.value = ''
    if (defaultPromptBox.value?.open) void loadDefaultPrompt()
  }
)

function setMode(value: string): void {
  form.allowWrite = value !== 'read'
  form.allowShell = value === 'full'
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
  <div class="ags" role="dialog" aria-label="AI 设置">
    <nav class="ags-tabs" aria-label="配置分类">
      <button
        v-for="item in tabs"
        :key="item.id"
        type="button"
        :class="{ active: tab === item.id }"
        @click="tab = item.id; item.id === 'tools' && !tools.length && loadTools()"
      >
        {{ item.label }}<em v-if="item.badge" class="ags-tab-badge">{{ item.badge }}</em>
      </button>
    </nav>

    <main class="ags-body" :class="{ 'ags-body-fixed': tab === 'model' }">
      <section v-if="tab === 'model'" class="ags-section model-section">
        <div class="model-shell">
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
                <span v-if="form.activeProfileId === currentProfile.id" class="provider-badge">当前使用</span>
                <button v-else type="button" @click="selectProfile(currentProfile.id)">设为当前</button>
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
                  <div><strong>模型</strong><span>一个厂商可保存多个模型；当前使用其中一个</span></div>
                  <button type="button" :disabled="busy || !currentProfile.baseUrl" @click="refreshModels">
                    {{ busy ? '拉取中…' : '获取模型列表' }}
                  </button>
                </div>
                <label class="model-current">
                  <span>当前使用</span>
                  <input
                    v-model="currentProfile.model"
                    class="ags-field"
                    list="ags-model-options"
                    placeholder="选择或手填模型名"
                    @change="syncVisionForModel"
                  />
                </label>
                <datalist id="ags-model-options">
                  <option v-for="name in profileModelList(currentProfile)" :key="name" :value="name"></option>
                </datalist>
                <div class="model-library" aria-label="该厂商的模型库">
                  <button
                    v-for="name in profileModelList(currentProfile)"
                    :key="name"
                    type="button"
                    class="model-chip"
                    :class="{ active: currentProfile.model === name }"
                    :title="`使用 ${name}`"
                    @click="selectModel(name)"
                  >
                    <span>{{ name }}</span>
                    <i role="button" tabindex="0" title="从模型库移除" @click.stop="removeModelName(name)" @keydown.enter.stop="removeModelName(name)">×</i>
                  </button>
                  <span v-if="!profileModelList(currentProfile).length" class="model-empty inline">还没有保存模型</span>
                </div>
                <div class="model-add">
                  <input
                    v-model="newModelName"
                    class="ags-field"
                    placeholder="输入模型名，或从上方接口列表选择"
                    @keydown.enter.prevent="addModelName()"
                  />
                  <button type="button" :disabled="!newModelName.trim()" @click="addModelName()">加入模型库</button>
                </div>
                <p v-if="modelNotice" class="model-notice" :class="{ ok: profileModelList(currentProfile).length }">{{ modelNotice }}</p>
                <div v-if="currentModels.length" class="model-list" aria-label="接口返回的模型">
                  <button
                    v-for="name in currentModels"
                    :key="name"
                    type="button"
                    class="model-row"
                    :class="{ active: profileModelList(currentProfile).includes(name) }"
                    :title="`加入模型库：${name}`"
                    @click="addModelName(name)"
                  >
                    <span class="model-name">{{ name }}</span>
                    <span class="model-check">{{ profileModelList(currentProfile).includes(name) ? '已入库' : '添加' }}</span>
                  </button>
                </div>
                <p v-else class="model-empty">还没有接口列表。填好地址和 Key 后点“获取模型列表”，也可以直接手填模型名加入库。</p>
                <label class="provider-vision">
                  <input v-model="currentProfile.vision" type="checkbox" />
                  <span>发送图片给该模型</span>
                  <small>优先按模型列表的 input_modalities 判断；关闭后图片只登记路径，不发送像素</small>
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
                  <small>{{ vendor.baseUrl || '手动填写 Base URL' }}</small>
                </span>
                <span class="vendor-add">添加</span>
              </button>
              <p v-if="!filteredVendors.length" class="vendor-empty">没有匹配的厂商，换一个分类或关键词。</p>
            </div>
          </div>
        </div>
      </section>

      <section v-else-if="tab === 'tools'" class="ags-section ext-tools">
        <div class="ags-row">
          <div class="tool-scope compact">
            <button type="button" :class="{ active: toolView === 'active' }" @click="toolView = 'active'">当前授权（{{ tools.length }}）</button>
            <button type="button" :class="{ active: toolView === 'all' }" @click="toolView = 'all'; loadTools(true)">全部工具（{{ allTools.length }}）</button>
          </div>
          <input v-model="toolSearch" class="ags-field" placeholder="搜索工具名或功能…" />
          <button type="button" :disabled="busy" @click="loadTools(true)">刷新</button>
        </div>

        <div class="tool-cat-pills">
          <button type="button" :class="{ active: selectedToolCategory === 'all' }" @click="selectedToolCategory = 'all'">
            全部 ({{ displayTools.length }})
          </button>
          <button
            v-for="group in groupedTools"
            :key="group.key"
            type="button"
            :class="{ active: selectedToolCategory === group.key }"
            @click="selectedToolCategory = group.key"
          >
            {{ group.label }} ({{ group.items.length }})
          </button>
        </div>

        <div v-if="filteredToolList.length" class="tool-master-detail">
          <div class="tool-list-pane">
            <button
              v-for="tool in filteredToolList"
              :key="`${toolView}-${tool.name}`"
              type="button"
              class="tool-list-item"
              :class="{ active: selectedTool?.name === tool.name, off: !tool.enabled }"
              @click="selectedToolName = tool.name"
            >
              <span class="tool-item-dot" :data-on="tool.enabled ? 'true' : 'false'"></span>
              <span class="tool-item-copy">
                <b>{{ tool.name }}</b>
                <small>{{ TOOL_CATEGORY_LABELS[tool.category || 'other'] || tool.category }} · {{ tool.permission }}</small>
              </span>
            </button>
          </div>
          <div v-if="selectedTool" class="tool-detail-pane">
            <div class="tool-detail-head">
              <div>
                <strong>{{ selectedTool.name }}</strong>
                <span class="tool-detail-badge">{{ selectedTool.source }} · {{ selectedTool.permission }}</span>
              </div>
              <label class="ags-check">
                <input type="checkbox" :checked="selectedTool.enabled" :disabled="toolView === 'all'" @change="toggleTool(selectedTool)" />
                <span>启用</span>
              </label>
            </div>
            <p class="tool-detail-desc">{{ selectedTool.description }}</p>
            <label v-if="toolView === 'active'" class="ags-check">
              <input type="checkbox" :checked="form.approvalTools.includes(selectedTool.name)" @change="toggleToolApproval(selectedTool)" />
              <span>调用此工具前始终弹窗逐项审批</span>
            </label>
            <div class="tool-params-block">
              <strong>参数列表</strong>
              <table v-if="toolParamRows(selectedTool).length" class="tool-param-table">
                <thead><tr><th>参数</th><th>类型</th><th>说明</th></tr></thead>
                <tbody>
                  <tr v-for="row in toolParamRows(selectedTool)" :key="row.name">
                    <td><code>{{ row.name }}</code><em v-if="row.required" class="req">*</em></td>
                    <td><code>{{ row.type }}</code></td>
                    <td>{{ row.description || '—' }}</td>
                  </tr>
                </tbody>
              </table>
              <p v-else class="ags-help">无参数。</p>
            </div>
          </div>
        </div>
        <p v-else class="ags-help">没有匹配的工具。点右上角“刷新”从内核加载最新工具清单。</p>
      </section>

      <section v-else-if="tab === 'behavior'" class="ags-section">
        <div class="ags-row">
          <label>回答模板
            <select v-model="form.promptTemplate">
              <option value="default">默认</option><option value="concise">简洁</option><option value="detailed">详细验证</option>
            </select>
          </label>
          <button type="button" :disabled="form.promptTemplate === 'default'" @click="resetPromptTemplate">恢复默认模板</button>
        </div>
        <label>自定义追加提示词</label>
        <textarea v-model="form.systemPrompt" class="ags-area" placeholder="这段会追加到内核默认提示词之后；用于约束回答语言、风格、工作方式等"></textarea>
        <p class="ags-help">默认提示词是只读基线，始终生效；这里只编辑追加内容。清空按钮不会改内核默认提示词。</p>
        <details ref="defaultPromptBox" class="ags-default-prompt" @toggle="onDefaultPromptToggle">
          <summary>查看内核默认提示词（只读）</summary>
          <pre v-if="defaultPrompt" class="ags-preview ags-default-prompt-text">{{ defaultPrompt }}</pre>
          <p v-else-if="defaultPromptLoading" class="ags-help">正在从内核读取默认提示词…</p>
          <p v-else-if="defaultPromptError" class="ags-help">{{ defaultPromptError }}</p>
        </details>
        <div class="ags-row"><strong>工作区 AGENTS.md</strong><button type="button" @click="saveProject">保存项目约定</button></div>
        <textarea v-model="projectInstructions" class="ags-area" placeholder="当前工作区的项目规则，保存到工作区根目录"></textarea>
        <div class="ags-row">
          <button type="button" :disabled="!form.systemPrompt" @click="clearCustomPrompt">清空自定义追加</button>
        </div>
      </section>

      <section v-else-if="tab === 'labs'" class="ags-section ext-section">
        <div class="lab-topbar">
          <div class="ext-subnav" role="tablist" aria-label="实验室模块">
            <button type="button" :class="{ active: labTab === 'memory' }" @click="labTab = 'memory'">记忆画像</button>
            <button type="button" :class="{ active: labTab === 'skills' }" @click="labTab = 'skills'">
              技能包 <em>{{ skills.length }}</em>
            </button>
            <button type="button" :class="{ active: labTab === 'team' }" @click="labTab = 'team'">
              智能体团队 <em>{{ (form.teamMembers || []).length }}</em>
            </button>
            <button type="button" :class="{ active: labTab === 'mcp' }" @click="labTab = 'mcp'">
              MCP 服务 <em>{{ form.mcpServers.length }}</em>
            </button>
          </div>
          <span class="lab-exp-note">🧪 实验性扩展工作台 · 改后点右下角“保存并应用”生效</span>
        </div>

        <!-- 实验室：记忆画像 -->
        <div v-if="labTab === 'memory'" class="ags-section">
          <div class="ags-mem-switches">
            <label class="ags-check"><input v-model="form.memoryRead" type="checkbox" />启用长期记忆注入</label>
            <label class="ags-check"><input v-model="form.memoryWrite" type="checkbox" />有效任务结束记录溯源</label>
            <label class="ags-check"><input v-model="form.compaction" type="checkbox" />上下文过长自动压缩</label>
            <label class="ags-check"><input v-model="form.memoryAutoDistill" type="checkbox" />后台自动沉淀更新画像</label>
          </div>
          <div v-if="form.memoryAutoDistill" class="ags-card">
            <div class="ags-grid">
              <label>自动沉淀间隔（每累计 N 条新溯源记录后台合并一次）
                <input v-model.number="form.memoryAutoDistillInterval" type="number" min="1" max="50" />
              </label>
              <div style="display:flex;align-items:flex-end">
                <p class="ags-help">会话中也已开放专用记忆工具 <code>memory_read</code> / <code>memory_remember</code> / <code>memory_update_profile</code> / <code>memory_forget</code>，可直接让 AI 整理长期记忆，无需放开 AppData 沙箱。</p>
              </div>
            </div>
          </div>

          <div class="ags-card">
            <div class="ags-row">
              <strong>全局用户画像（跨项目长期生效）</strong>
              <button type="button" :disabled="distilling" @click="distillProfile('global')">
                {{ distilling ? 'AI 提炼中…' : '✨ 从溯源提炼并合并' }}
              </button>
            </div>
            <p class="ags-help">记录跨项目通用的个人偏好、写作风格、常用技术栈与习惯；每次对话稳定注入前缀。</p>
            <textarea
              v-model="globalProfile"
              class="ags-area"
              placeholder="## 用户偏好与风格&#10;- 回答简洁直接，优先中文&#10;&#10;## 常用工具与工作流&#10;- ..."
            ></textarea>
            <div class="ags-row">
              <button type="button" @click="saveProfile('global')">保存全局画像</button>
            </div>
          </div>

          <div class="ags-card">
            <div class="ags-row">
              <strong>各项目知识画像索引（{{ projectProfiles.length }} 个项目）</strong>
              <button type="button" @click="loadMemory">刷新</button>
            </div>
            <p class="ags-help">每个项目独立维护自己的知识画像（也可直接在左侧栏 → 项目设置中编辑）。点击下方任意项目可展开查看或提炼。</p>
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
                      {{ distilling ? 'AI 提炼中…' : '✨ 从该项目溯源提炼' }}
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <p v-else class="ags-help">还没有创建项目。在左侧栏新建项目后，这里会自动列出各项目的记忆画像索引。</p>
          </div>

          <details class="ags-default-prompt">
            <summary>会话溯源草稿箱（{{ memories.length }} 条原始记录 · 供提炼与审计）</summary>
            <div class="ags-row" style="margin: 6px 0">
              <div class="tool-scope">
                <button type="button" :class="{ active: memoryScopeFilter === 'all' }" @click="memoryScopeFilter = 'all'">全部（{{ memories.length }}）</button>
                <button type="button" :class="{ active: memoryScopeFilter === 'project' }" @click="memoryScopeFilter = 'project'">当前项目</button>
                <button type="button" :class="{ active: memoryScopeFilter === 'global' }" @click="memoryScopeFilter = 'global'">全局溯源</button>
              </div>
              <button type="button" @click="loadMemory">刷新</button>
            </div>
            <div v-if="filteredMemories.length" class="ags-memory">
              <select v-model="selectedMemory" size="5" @change="selectMemory(selectedMemory)">
                <option v-for="item in filteredMemories" :key="item.path" :value="item.path">
                  [{{ item.scope === 'project' ? '项目' : '全局' }}] {{ item.name }}
                </option>
              </select>
              <textarea v-model="memoryDraft" class="ags-area"></textarea>
              <div class="ags-row"><button type="button" @click="saveMemory">保存草稿</button><button type="button" class="danger" @click="deleteMemory">删除草稿</button></div>
            </div>
            <p v-else class="ags-help">当前分类下还没有溯源记录。</p>
          </details>

          <details class="ags-default-prompt">
            <summary>上下文预算与压缩参数</summary>
            <div class="ags-grid" style="margin-top: 8px">
              <label>会话上下文预算（tokens）<input v-model.number="form.maxContextTokens" type="number" min="4096" max="200000" step="4096" /></label>
              <label>压缩保留比例 <input v-model.number="form.compactKeepRatio" type="number" min="0.05" max="0.8" step="0.05" /></label>
              <label>回复预留比例 <input v-model.number="form.compactReserveRatio" type="number" min="0.05" max="0.8" step="0.05" /></label>
            </div>
          </details>
        </div>

        <!-- 实验室：技能包（Master-Detail 工作台） -->
        <div v-else-if="labTab === 'skills'" class="lab-panel-col">
          <div class="lab-head-bar">
            <div class="lab-head-title">
              <strong>技能包扩展</strong>
              <span>标准目录需含 <code>SKILL.md</code> 与可选 <code>scripts/</code>；支持一键迁移 Codex / DeepSeek Harness / Claude / Cursor / 豆包</span>
            </div>
            <div class="lab-head-actions">
              <button type="button" class="lab-eco-toggle" :class="{ active: skillImportOpen }" @click="skillImportOpen = !skillImportOpen">
                ↓ 外部生态导入
              </button>
              <button type="button" @click="importSkillFolder">导入目录</button>
              <button type="button" @click="importSkill">导入 .md</button>
              <button type="button" class="primary-soft" @click="createSkill">＋ 新建</button>
            </div>
          </div>

          <div v-if="skillImportOpen || !skills.length" class="eco-panel">
            <div class="eco-panel-head">
              <strong>从主流 Agent 工具一键导入技能</strong>
              <div class="eco-panel-acts">
                <button type="button" @click="refreshEcosystem">重新扫描本机</button>
                <button type="button" @click="importEcoSkills()">浏览任意目录/文件…</button>
              </div>
            </div>
            <div class="eco-grid">
              <div v-for="eco in ECO_CATALOG" :key="eco.id" class="eco-card">
                <span class="eco-mark" :data-eco="eco.id">{{ eco.mark }}</span>
                <div class="eco-copy">
                  <b>{{ eco.name }}</b>
                  <small v-if="ecoMatches('skills', eco.id).length">
                    已发现 {{ ecoMatches('skills', eco.id).reduce((sum, x) => sum + (x.countHint || 1), 0) }} 个技能
                  </small>
                  <small v-else>{{ eco.hint }} · 未自动发现</small>
                </div>
                <button
                  v-if="ecoMatches('skills', eco.id).length"
                  type="button"
                  class="eco-btn ready"
                  @click="importEcoSkills(ecoMatches('skills', eco.id)[0].path)"
                >一键导入</button>
                <button v-else type="button" class="eco-btn" @click="importEcoSkills()">选择路径</button>
              </div>
            </div>
          </div>

          <div v-if="skills.length" class="lab-shell">
            <aside class="lab-side">
              <div class="lab-search">
                <AppIcon name="search" :size="13" />
                <input v-model="skillQuery" type="text" placeholder="筛选技能名或描述" />
              </div>
              <div class="lab-list">
                <button
                  v-for="skill in filteredSkills"
                  :key="skill.path"
                  type="button"
                  class="lab-item"
                  :class="{ active: selectedSkill?.path === skill.path, off: !skillEnabled(skill) }"
                  @click="editSkill(skill)"
                >
                  <span class="lab-dot" :data-on="skillEnabled(skill) ? 'true' : 'false'"></span>
                  <span class="lab-item-copy">
                    <b>{{ skill.name }}</b>
                    <small>{{ skill.kind === 'package' ? `脚本包 · ${skill.scripts?.length || 0} 脚本` : '纯提示词' }}</small>
                  </span>
                </button>
                <p v-if="!filteredSkills.length" class="lab-empty">无匹配技能</p>
              </div>
              <div class="lab-side-foot">
                <span class="lab-hint">{{ form.enabledSkills.length ? `已勾选 ${form.enabledSkills.length} 个` : '未限定时全部启用' }}</span>
              </div>
            </aside>

            <div v-if="selectedSkill" class="lab-detail">
              <div class="lab-detail-head">
                <div class="lab-detail-title">
                  <div class="lab-title-row">
                    <strong>{{ selectedSkill.name }}</strong>
                    <span class="skill-kind-badge" :data-kind="selectedSkill.kind || 'prompt'">
                      {{ selectedSkill.kind === 'package' ? `脚本技能包 · ${selectedSkill.scripts?.length || 0} 脚本` : '纯提示技能' }}
                    </span>
                  </div>
                  <code class="lab-path-code">{{ selectedSkill.path }}</code>
                </div>
                <div class="lab-detail-acts">
                  <label class="ags-check">
                    <input type="checkbox" :checked="skillEnabled(selectedSkill)" @change="toggleSkill(selectedSkill)" />
                    <span>启用</span>
                  </label>
                  <button type="button" class="danger" @click="removeSkill(selectedSkill)">删除</button>
                </div>
              </div>
              <p v-if="selectedSkill.description" class="lab-desc">{{ selectedSkill.description }}</p>
              <div v-if="selectedSkill.scripts?.length" class="skill-scripts">
                <code v-for="s in selectedSkill.scripts" :key="s">{{ s }}</code>
              </div>
              <label class="lab-editor-wrap">
                <span>SKILL.md 正文 <em v-if="skillDirty" class="lab-dirty">· 未保存</em></span>
                <textarea v-model="skillDraft" class="ags-area lab-tall" @input="skillDirty = true"></textarea>
              </label>
              <div class="lab-detail-foot">
                <button type="button" class="primary-soft" :disabled="!editingSkill" @click="saveSkill">保存 SKILL.md</button>
              </div>
            </div>
          </div>
          <p v-else class="lab-empty-banner">还没有安装技能包，可通过上方生态卡片一键导入，或点右上角“新建”。</p>
        </div>

        <!-- 实验室：智能体团队（支持内置子代理 & 外部 CLI 编排） -->
        <div v-else-if="labTab === 'team'" class="lab-panel-col">
          <div class="lab-head-bar">
            <div class="lab-head-title">
              <strong>多智能体编排与团队角色</strong>
              <span>支持配置内置子代理（可指定快模型与工具），也可挂载外部 CLI（Codex / DeepSeek Harness / Claude / Qoder）由主控统一调度</span>
            </div>
            <div class="lab-head-actions">
              <button type="button" class="lab-eco-toggle" :class="{ active: teamImportOpen }" @click="teamImportOpen = !teamImportOpen">
                ↓ 生态导入
              </button>
              <button type="button" class="primary-soft" @click="addTeamMember()">＋ 新增成员</button>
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
            <div class="eco-grid">
              <div v-for="eco in ECO_CATALOG" :key="eco.id" class="eco-card">
                <span class="eco-mark" :data-eco="eco.id">{{ eco.mark }}</span>
                <div class="eco-copy">
                  <b>{{ eco.name }}</b>
                  <small v-if="ecoMatches('team', eco.id).length">已发现配置文件</small>
                  <small v-else>{{ eco.hint }} · 手动选择</small>
                </div>
                <button
                  v-if="ecoMatches('team', eco.id).length"
                  type="button"
                  class="eco-btn ready"
                  @click="importEcoTeam({ filePath: ecoMatches('team', eco.id)[0].path })"
                >一键导入</button>
                <button v-else type="button" class="eco-btn" @click="importEcoTeam()">选择路径</button>
              </div>
            </div>
            <div v-if="teamPasteOpen" class="eco-paste">
              <textarea v-model="teamPasteText" class="ags-area small" placeholder="粘贴 Codex [agents.*] TOML、Claude .md 或 豆包/DeepSeek JSON"></textarea>
              <button type="button" :disabled="!teamPasteText.trim()" @click="importEcoTeam({ rawText: teamPasteText })">解析并加入团队</button>
            </div>
          </div>

          <div class="lab-shell">
            <aside class="lab-side">
              <div class="lab-list">
                <div v-if="(form.teamMembers || []).length" class="lab-group-label">自定义成员 ({{ form.teamMembers?.length }})</div>
                <button
                  v-for="(member, idx) in form.teamMembers || []"
                  :key="member.id + '-' + idx"
                  type="button"
                  class="lab-item"
                  :class="{ active: selectedCustomMemberIndex === idx, off: !member.enabled }"
                  @click="selectedTeamKey = `custom:${idx}`"
                >
                  <span class="lab-dot" :data-on="member.enabled ? 'true' : 'false'"></span>
                  <span class="lab-item-copy">
                    <b>{{ member.name || member.id }}</b>
                    <small>
                      <span class="lab-runner-pill" :data-runner="member.runner || 'builtin'">
                        {{ member.runner === 'cli' ? 'CLI' : '内置' }}
                      </span>
                      {{ member.runner === 'cli' ? (member.cliCommand || '未填命令') : member.id }}
                    </small>
                  </span>
                </button>
                <div class="lab-group-label">系统内置角色（只读）</div>
                <button
                  v-for="role in BUILTIN_TEAM_ROLES"
                  :key="role.id"
                  type="button"
                  class="lab-item"
                  :class="{ active: selectedBuiltinRole?.id === role.id }"
                  @click="selectedTeamKey = `builtin:${role.id}`"
                >
                  <span class="lab-dot" data-on="true"></span>
                  <span class="lab-item-copy">
                    <b>{{ role.name }}</b>
                    <small>内置默认角色</small>
                  </span>
                </button>
              </div>
              <div class="lab-side-foot">
                <button type="button" class="lab-side-add" @click="addTeamMember()">＋ 新增成员 / CLI 工人</button>
              </div>
            </aside>

            <div v-if="selectedCustomMember && selectedCustomMemberIndex >= 0" class="lab-detail">
              <div class="lab-detail-head">
                <div class="lab-detail-title">
                  <strong>{{ selectedCustomMember.name || selectedCustomMember.id }}</strong>
                  <span>可在对话中输入 <code>/agent</code> 或由主 Agent 按职责自动派发</span>
                </div>
                <div class="lab-detail-acts">
                  <label class="ags-check"><input v-model="selectedCustomMember.enabled" type="checkbox" /><span>启用</span></label>
                  <button type="button" class="danger" @click="removeTeamMember(selectedCustomMemberIndex)">删除</button>
                </div>
              </div>

              <div class="ags-grid">
                <label>角色 ID（英文/数字，供主控识别）
                  <input v-model="selectedCustomMember.id" class="ags-field" placeholder="如 dsh-research" />
                </label>
                <label>显示名称
                  <input v-model="selectedCustomMember.name" class="ags-field" placeholder="如 DeepSeek Harness" />
                </label>
              </div>

              <div class="runner-switch">
                <span>执行引擎</span>
                <div class="tool-scope compact">
                  <button
                    type="button"
                    :class="{ active: (selectedCustomMember.runner || 'builtin') === 'builtin' }"
                    @click="selectedCustomMember.runner = 'builtin'"
                  >内置子代理（同进程模型）</button>
                  <button
                    type="button"
                    :class="{ active: selectedCustomMember.runner === 'cli' }"
                    @click="selectedCustomMember.runner = 'cli'"
                  >外部 Agent CLI（多工具编排）</button>
                </div>
              </div>

              <label>职责描述（决定主 Agent 何时把任务派发给它）
                <input v-model="selectedCustomMember.description" class="ags-field" placeholder="说明擅长什么问题、何时该由它接手" />
              </label>

              <template v-if="selectedCustomMember.runner === 'cli'">
                <div class="cli-presets">
                  <span>快速填充外部 Agent：</span>
                  <button type="button" @click="applyCliPreset(selectedCustomMemberIndex, 'codex')">Codex CLI</button>
                  <button type="button" @click="applyCliPreset(selectedCustomMemberIndex, 'deepseek')">DeepSeek Harness (dsh)</button>
                  <button type="button" @click="applyCliPreset(selectedCustomMemberIndex, 'claude')">Claude Code</button>
                  <button type="button" @click="applyCliPreset(selectedCustomMemberIndex, 'qoder')">Qoder CLI</button>
                </div>
                <div class="ags-grid">
                  <label>CLI 可执行命令
                    <input v-model="selectedCustomMember.cliCommand" class="ags-field" placeholder="如 codex / dsh / claude" />
                  </label>
                  <label>超时上限（秒，10–600）
                    <input v-model.number="selectedCustomMember.cliTimeoutS" type="number" min="10" max="600" />
                  </label>
                </div>
                <label>参数模板（使用 <code>{task}</code> 代表主 Agent 派发的任务文本；未写时自动追加在末尾）
                  <input v-model="selectedCustomMember.cliArgs" class="ags-field" placeholder="例如 exec {task} 或 run {task}" />
                </label>
                <p class="ags-help">提示：请确保对应 CLI 已在本机安装、完成登录并位于系统 PATH 中；主 Agent 调用 <code>delegate_task(role="{{ selectedCustomMember.id }}", task="...")</code> 时会作为子进程编排执行并回收结论。</p>
              </template>

              <template v-else>
                <div class="ags-grid">
                  <label>专属模型（可选，留空跟随主会话）
                    <select v-model="selectedCustomMember.modelKey">
                      <option value="">跟随主会话模型</option>
                      <option v-for="m in allModelChoices" :key="m.key" :value="m.key">
                        {{ m.profileName }} · {{ m.model }}
                      </option>
                    </select>
                  </label>
                  <label>最大步数（1–16）
                    <input v-model.number="selectedCustomMember.maxSteps" type="number" min="1" max="16" />
                  </label>
                </div>
                <div class="tool-pill-block">
                  <span>授权工具（点击切换；子代理权限永远不超过主会话）</span>
                  <div class="tool-pill-grid">
                    <button
                      v-for="t in TEAM_TOOL_PRESETS"
                      :key="t"
                      type="button"
                      class="tool-pill"
                      :class="{ active: selectedCustomMember.tools.includes(t) }"
                      @click="toggleMemberTool(selectedCustomMemberIndex, t)"
                    >{{ t }}</button>
                  </div>
                  <input
                    :value="selectedCustomMember.tools.join(',')"
                    class="ags-field"
                    placeholder="或手填逗号分隔的工具名"
                    @change="setMemberTools(selectedCustomMemberIndex, ($event.target as HTMLInputElement).value)"
                  />
                </div>
                <label>专属系统提示词
                  <textarea v-model="selectedCustomMember.systemPrompt" class="ags-area small" placeholder="定义该成员的工作风格与输出规范"></textarea>
                </label>
              </template>
            </div>

            <div v-else-if="selectedBuiltinRole" class="lab-detail">
              <div class="lab-detail-head">
                <div class="lab-detail-title">
                  <strong>{{ selectedBuiltinRole.name }}</strong>
                  <span>内核默认角色（只读）</span>
                </div>
                <button type="button" class="primary-soft" @click="duplicateBuiltinRole(selectedBuiltinRole.id)">复制为自定义成员</button>
              </div>
              <p class="lab-desc">{{ selectedBuiltinRole.description }}</p>
              <div class="tool-pill-block">
                <span>默认授权工具</span>
                <div class="tool-pill-grid">
                  <span v-for="t in selectedBuiltinRole.tools" :key="t" class="tool-pill active static">{{ t }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 实验室：MCP 服务（Master-Detail 工作台） -->
        <div v-else class="lab-panel-col">
          <div class="lab-head-bar">
            <div class="lab-head-title">
              <strong>MCP stdio 服务</strong>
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
            <div class="eco-grid">
              <div v-for="eco in ECO_CATALOG" :key="eco.id" class="eco-card">
                <span class="eco-mark" :data-eco="eco.id">{{ eco.mark }}</span>
                <div class="eco-copy">
                  <b>{{ eco.name }}</b>
                  <small v-if="ecoMatches('mcp', eco.id).length">已发现配置文件</small>
                  <small v-else>{{ eco.hint }} · 手动选择</small>
                </div>
                <button
                  v-if="ecoMatches('mcp', eco.id).length"
                  type="button"
                  class="eco-btn ready"
                  @click="importEcoMcp({ filePath: ecoMatches('mcp', eco.id)[0].path })"
                >一键导入</button>
                <button v-else type="button" class="eco-btn" @click="importEcoMcp()">选择文件</button>
              </div>
            </div>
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

      <section v-else class="ags-section">
        <p class="ags-help">默认工作区已经填好，不需要留空：不挂目录的项目和主对话都使用这个目录。要操作别的真实目录，请在左侧栏新建项目。</p>
        <div v-for="item in [{key:'kernelRoot',label:'内核'},{key:'workspaceRoot',label:'默认工作区'},{key:'dataDir',label:'数据'}]" :key="item.key" class="ags-path">
          <span>{{ item.label }}</span><input v-model="form[item.key as 'kernelRoot']" class="ags-field" :placeholder="item.key === 'kernelRoot' ? '留空使用内置内核' : item.key === 'workspaceRoot' ? (defaultWorkspaceLoading ? '正在解析默认工作区…' : defaultWorkspacePath || '默认工作区') : '留空使用应用数据目录'" /><button type="button" @click="pickDir(item.key as 'kernelRoot')">选择</button>
        </div>
        <p v-if="defaultWorkspacePath" class="ags-help">当前默认工作区：<code>{{ defaultWorkspacePath }}</code></p>
        <label>Python 路径<input v-model="form.pythonPath" class="ags-field" placeholder="留空使用内置 Python 3.11" /></label>
        <label>文件与命令权限模式
          <select :value="form.allowShell ? 'full' : form.allowWrite ? 'write' : 'read'" @change="setMode(($event.target as HTMLSelectElement).value)">
            <option value="read">只读（写入和命令需批准）</option><option value="write">可写（命令需批准）</option><option value="full">全权（文件可写 + 命令可执行）</option>
          </select>
        </label>
        <label class="ags-check"><input :checked="form.allowUi !== false" type="checkbox" @change="form.allowUi = ($event.target as HTMLInputElement).checked" />允许操控 MdPad 界面（打开/切换选项卡、展开分类、切换视图，独立于文件写权限）</label>
        <label>额外命令白名单（逗号分隔）</label>
        <input :value="form.shellAllowlist.join(',')" class="ags-field" placeholder="例如 cargo,ruff" @change="setList('shellAllowlist', ($event.target as HTMLInputElement).value)" />
        <div class="ags-grid"><label>最大步数（默认 20，上限 60；用完时 AI 会先总结进度，回复“继续”可接着做）<input v-model.number="form.maxSteps" type="number" min="1" max="60" /></label><label>时长上限（秒）<input v-model.number="form.maxSeconds" type="number" min="0" /></label></div>
        <label class="ags-check"><input v-model="form.fileReviewMode" type="checkbox" />开启文件修改行级审查（显示红色删除与绿色新增，支持逐段 Yes/No 与 Ctrl+Shift+Y 一键接受）</label>
        <label class="ags-check"><input v-model="form.delegate" type="checkbox" />允许并行派发子代理与团队成员</label>
        <label class="ags-check"><input :checked="settings.aiActivityDefaultExpanded" type="checkbox" @change="toggleActivityExpanded(($event.target as HTMLInputElement).checked)" />AI 对话默认展开执行轨迹（关闭时可一键总体展开）</label>
        <label class="ags-check"><input v-model="form.planApproval" type="checkbox" />首次计划出现后暂停并等待批准</label>
        <label class="ags-check"><input v-model="form.traceEnabled" type="checkbox" />保存完整 JSONL 轨迹到数据目录</label>

        <div class="ags-card">
          <div class="ags-row">
            <strong>网页搜索与获取</strong>
            <label class="ags-check" style="margin-left:auto"><input v-model="form.allowWeb" type="checkbox" />启用联网能力</label>
          </div>
          <div class="ags-grid">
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
          <div v-if="['deepseek_api', 'custom'].includes(form.webSearchProvider || '')" class="ags-grid" style="margin-top:6px">
            <label>搜索 API Key（DeepSeek Search API 留空则复用当前 DeepSeek Key）
              <input v-model="form.webSearchApiKey" type="password" class="ags-field" placeholder="sk-... / Bearer Token" />
            </label>
            <label>搜索服务地址（可选，SearXNG / 自定义必填）
              <input v-model="form.webSearchBaseUrl" class="ags-field" placeholder="留空使用 DeepSeek 默认地址；自定义时必填" />
            </label>
          </div>
          <label class="ags-check" style="margin-top:6px">
            <input v-model="form.webAllowPrivateNetwork" type="checkbox" :disabled="form.allowWeb === false" />
            允许网页获取工具访问本机（localhost）和局域网内网地址
          </label>
        </div>

        <div class="ags-card">
          <strong>子智能体运行限制与模型选择</strong>
          <div class="ags-grid" style="margin-top:6px">
            <label>最大递归深度（1–3）
              <input v-model.number="form.subagentMaxDepth" type="number" min="1" max="3" />
            </label>
            <label>子智能体并行数量上限（1–8）
              <input v-model.number="form.subagentMaxWidth" type="number" min="1" max="8" />
            </label>
          </div>
          <label class="ags-check" style="margin-top:8px">
            <input v-model="form.subagentAllowModelSelect" type="checkbox" />
            允许主 Agent 为子智能体动态选择模型（从下方授权池挑选快模型降本提速）
          </label>
          <div v-if="form.subagentAllowModelSelect" class="subagent-pool">
            <p class="ags-help">留空不勾选表示允许已配置的全部可用模型；勾选后仅允许主 Agent 从勾选集合里选：</p>
            <div v-if="allModelChoices.length" class="subagent-pool-grid">
              <label v-for="choice in allModelChoices" :key="choice.key" class="ags-check subagent-model-item">
                <input
                  type="checkbox"
                  :checked="(form.subagentAllowedModels || []).includes(choice.key)"
                  @change="toggleSubagentModel(choice.key)"
                />
                <span><b>{{ choice.model }}</b> <small>({{ choice.profileName }})</small></span>
              </label>
            </div>
            <p v-else class="ags-help">请先在「模型」标签页添加模型配置。</p>
          </div>
        </div>

        <div class="ags-card">
          <strong>Agent 循环</strong>
          <div class="ags-grid" style="margin-top:6px">
            <label>并行工具调用数（1–16，默认 8）
              <input v-model.number="form.maxParallelTools" type="number" min="1" max="16" />
            </label>
            <div style="display:flex;align-items:flex-end">
              <p class="ags-help">控制同一步内最多同时并发执行多少个只读/检索/抓取工具调用。</p>
            </div>
          </div>
        </div>

        <button type="button" @click="probe">检测 Python 与内核</button>
      </section>
    </main>

    <footer class="ags-foot"><span>{{ status }}</span><button type="button" class="primary" @click="save()">保存并应用</button></footer>
  </div>
</template>

<style scoped>
.ags{position:relative;display:flex;flex-direction:column;flex:1;min-height:0;height:100%;background:transparent;color:var(--md-text);font-size:12px}
.ags-tabs{display:flex;overflow-x:auto;flex:0 0 auto;margin-bottom:2px;border-top:1px solid var(--md-border);border-bottom:1px solid var(--md-border);background:var(--md-soft-bg)}
.ags-tabs button{padding:8px 10px;border:0;border-bottom:2px solid transparent;background:none;white-space:nowrap;cursor:pointer;color:inherit}
.ags-tabs button.active{border-bottom-color:#4177c9;font-weight:600}
.ags-body{flex:1;min-height:0;overflow:auto;padding:12px}
.ags-body-fixed{display:flex;flex-direction:column;overflow:hidden}
.ags-body-fixed>.model-section{flex:1;height:auto;min-height:0}
.ags-body-fixed .model-shell{flex:1;height:auto;min-height:0}
.ags-section{display:flex;flex-direction:column;gap:10px}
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
.ags-card{padding:8px;border:1px solid var(--md-border);border-radius:6px}.ags-card p{margin:5px 0;color:color-mix(in srgb,var(--md-text) 65%,transparent);line-height:1.45;word-break:break-word}.ags-card .ags-row button{margin-left:auto}
.ags-tool-group{display:flex;flex-direction:column;gap:6px;margin-top:4px}
.ags-tool-group-head{display:flex;align-items:center;justify-content:space-between;padding:4px 2px;border-bottom:1px solid var(--md-border);font-size:11px;color:var(--el-text-color-secondary)}
.ags-tool-group-head span{padding:0 6px;border-radius:8px;background:var(--md-soft-bg);font-size:10px}
.ags-mem-switches{display:flex;flex-wrap:wrap;gap:14px}
.tool-scope.compact{flex:0 0 auto}
.ext-subnav{display:flex;gap:6px;padding-bottom:8px;border-bottom:1px solid var(--md-border)}
.ext-subnav button{padding:5px 12px;border:1px solid var(--md-border);border-radius:14px;background:var(--md-surface);color:var(--el-text-color-secondary);font-size:11.5px;cursor:pointer}
.ext-subnav button.active{border-color:var(--el-color-primary);background:var(--el-color-primary-light-9);color:var(--el-color-primary);font-weight:600}
.ext-tools{display:flex;flex-direction:column;gap:8px}
.tool-cat-pills{display:flex;flex-wrap:wrap;gap:5px}
.tool-cat-pills button{padding:3px 9px;border:1px solid var(--md-border);border-radius:12px;background:var(--md-soft-bg);color:var(--el-text-color-secondary);font-size:10.5px;cursor:pointer}
.tool-cat-pills button.active{border-color:var(--el-color-primary);background:var(--el-color-primary-light-9);color:var(--el-color-primary);font-weight:600}
.tool-master-detail{display:grid;grid-template-columns:215px minmax(0,1fr);gap:10px;min-height:320px;border:1px solid var(--md-border);border-radius:8px;overflow:hidden;background:var(--md-surface)}
.tool-list-pane{display:flex;flex-direction:column;gap:2px;max-height:420px;overflow-y:auto;padding:6px;border-right:1px solid var(--md-border);background:var(--md-soft-bg)}
.tool-list-item{display:flex;align-items:center;align-self:stretch;gap:7px;width:100%;padding:6px 8px;border:1px solid transparent;border-radius:6px;background:transparent;text-align:left;cursor:pointer}
.tool-list-item:hover{background:var(--md-surface)}
.tool-list-item.active{border-color:color-mix(in srgb,var(--el-color-primary) 30%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 8%,var(--md-surface))}
.tool-list-item.off{opacity:.55}
.tool-item-dot{width:6px;height:6px;border-radius:50%;background:var(--el-text-color-placeholder);flex-shrink:0}
.tool-item-dot[data-on='true']{background:var(--el-color-success)}
.tool-item-copy{display:flex;flex-direction:column;min-width:0}
.tool-item-copy b{font-size:11.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tool-item-copy small{font-size:9.5px;color:var(--el-text-color-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tool-detail-pane{display:flex;flex-direction:column;gap:10px;padding:12px;overflow-y:auto;max-height:420px}
.tool-detail-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--md-border)}
.tool-detail-head strong{font-size:13px;margin-right:6px}
.tool-detail-badge{padding:1px 6px;border-radius:4px;background:var(--md-soft-bg);color:var(--el-text-color-secondary);font-size:10px}
.tool-detail-desc{margin:0;line-height:1.55;color:var(--el-text-color-regular)}
.tool-params-block{display:flex;flex-direction:column;gap:6px}
.tool-param-table{width:100%;border-collapse:collapse;font-size:11px}
.tool-param-table th,.tool-param-table td{padding:5px 6px;border:1px solid var(--md-border);text-align:left;vertical-align:top}
.tool-param-table th{background:var(--md-soft-bg);font-weight:600}
.tool-param-table .req{color:var(--el-color-danger);margin-left:2px;font-style:normal}
.skill-kind-badge{padding:2px 7px;border-radius:10px;font-size:10px;background:var(--md-soft-bg);color:var(--el-text-color-secondary)}
.skill-kind-badge[data-kind='package']{background:color-mix(in srgb,var(--el-color-primary) 12%,transparent);color:var(--el-color-primary);font-weight:600}
.skill-scripts{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0}
.skill-scripts code{padding:1px 6px;border-radius:4px;background:var(--md-soft-bg);font-size:10px}
.ags-tab-badge{margin-left:4px;padding:0 4px;border-radius:6px;background:color-mix(in srgb,var(--el-color-warning) 16%,transparent);color:var(--el-color-warning);font-style:normal;font-size:9px;font-weight:600}
.labs-banner{display:flex;flex-direction:column;gap:3px;padding:8px 10px;border:1px solid color-mix(in srgb,var(--el-color-warning) 30%,var(--md-border));border-radius:7px;background:color-mix(in srgb,var(--el-color-warning) 7%,var(--md-surface));font-size:11px;line-height:1.45}
.labs-banner span{color:var(--el-text-color-secondary);font-size:10.5px}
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
.subagent-pool-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:6px}
.subagent-model-item{padding:4px 7px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface)}
.subagent-model-item span{margin-left:0!important;color:inherit!important;font-size:11px!important}
.subagent-model-item small{color:var(--el-text-color-secondary);font-weight:400}
.ags-preview{max-height:300px;overflow:auto;padding:8px;background:var(--md-soft-bg);font:11px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-word}
.ags-default-prompt{margin:2px 0 8px;padding:0 9px 8px;border:1px solid var(--md-border);border-radius:5px;background:color-mix(in srgb,var(--md-soft-bg) 45%,transparent)}
.ags-default-prompt summary{cursor:pointer;padding:8px 0;font-weight:600;color:color-mix(in srgb,var(--md-text) 78%,transparent)}
.ags-default-prompt summary:hover{color:var(--el-color-primary)}
.ags-default-prompt .ags-preview{margin-top:2px;max-height:220px}
.ags-other{margin:2px 0 8px;padding:0 9px 8px;border:1px solid var(--md-border);border-radius:5px;background:color-mix(in srgb,var(--md-soft-bg) 32%,transparent)}
.ags-other summary{cursor:pointer;padding:8px 0;font-weight:600;color:color-mix(in srgb,var(--md-text) 78%,transparent);user-select:none}
.ags-other summary:hover{color:var(--el-color-primary)}
.ags-other[open] summary{margin-bottom:6px}
.ags-other .ags-preview{margin-top:2px;max-height:320px}
.ags-help{margin:0;color:color-mix(in srgb,var(--md-text) 60%,transparent);line-height:1.5}
.ags-memory{display:flex;flex-direction:column;gap:8px}.ags-memory select{min-height:90px}
.ags-editor{display:flex;flex-direction:column;gap:8px}.ags-editor code{word-break:break-all}
.ags-path{display:grid;grid-template-columns:42px 1fr auto;align-items:center;gap:5px}.ags-path button{align-self:center!important}
.ags-foot{display:flex;align-items:center;gap:8px;padding:9px 12px;border-top:1px solid var(--md-border);background:var(--md-surface)}.ags-foot span{flex:1;min-width:0;font-size:11px;word-break:break-word}.ags-foot .primary{padding:6px 12px;border:0;border-radius:5px;background:#4177c9;color:white;cursor:pointer}

/* ---------------- 模型 / 供应商 ---------------- */
.model-section{height:100%;min-height:460px;gap:0}
.model-shell{display:grid;grid-template-columns:226px minmax(0,1fr);height:100%;min-height:0;overflow:hidden;border:1px solid var(--md-border);border-radius:8px;background:var(--md-surface)}
.provider-side{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--md-border);background:var(--md-soft-bg)}
.provider-side-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 10px 8px}
.provider-side-title{display:flex;align-items:center;gap:6px;font-size:12px}
.provider-side-title strong{font-size:12.5px;font-weight:600}
.provider-total{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:17px;padding:0 5px;border:1px solid color-mix(in srgb,var(--md-border) 70%,transparent);border-radius:9px;color:var(--el-text-color-secondary);font-size:9.5px}
.model-section .provider-add{align-self:center;padding:3px 7px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-color-primary);font-size:10.5px}
.model-section .provider-add:hover{border-color:var(--el-color-primary-light-5);background:var(--el-color-primary-light-9)}
.provider-search{display:flex;align-items:center;gap:5px;height:28px;margin:0 10px 8px;padding:0 8px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-text-color-placeholder)}
.provider-search input{flex:1;min-width:0;height:100%;border:0;background:transparent;color:var(--el-text-color-primary);font:inherit;font-size:11.5px;outline:none}
.provider-list{display:flex;flex:1;flex-direction:column;gap:3px;min-height:0;overflow-y:auto;padding:2px 6px 8px}
.model-section .provider-card{display:flex;align-items:center;align-self:stretch;gap:8px;width:100%;padding:7px 7px;border:1px solid transparent;border-radius:6px;background:transparent;color:inherit;text-align:left;white-space:normal;cursor:pointer}
.model-section .provider-card:hover{background:var(--md-surface)}
.model-section .provider-card.active{border-color:color-mix(in srgb,var(--el-color-primary) 26%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 7%,var(--md-surface))}
.provider-mark{display:inline-flex;align-items:center;justify-content:center;flex:0 0 30px;width:30px;height:30px;border:1px solid color-mix(in srgb,var(--brand,#64748b) 22%,transparent);border-radius:7px;background:color-mix(in srgb,var(--brand,#64748b) 11%,transparent);color:var(--brand,#64748b);font-size:10px;font-weight:700;letter-spacing:-0.02em}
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
.model-block{display:flex;flex-direction:column;gap:7px;padding:9px;border:1px solid var(--md-border);border-radius:6px;background:var(--md-soft-bg)}
.model-block-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.model-block-head>div{display:flex;flex-direction:column;gap:2px;min-width:0}
.model-block-head strong{font-size:11.5px;font-weight:600}
.model-block-head span{color:var(--el-text-color-secondary);font-size:9.5px;line-height:1.4}
.model-section .model-block-head button{align-self:center;flex-shrink:0;padding:3px 7px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);font-size:10px}
.model-notice{margin:0;color:var(--el-text-color-secondary);font-size:10px;line-height:1.45;word-break:break-word}
.model-notice.ok{color:var(--el-color-success)}
.model-list{display:flex;flex-direction:column;gap:2px;max-height:168px;overflow-y:auto;padding-top:3px;border-top:1px solid var(--md-border)}
.model-section .model-row{display:flex;align-items:center;justify-content:space-between;align-self:stretch;gap:8px;width:100%;min-height:27px;padding:0 7px;border:1px solid transparent;border-radius:4px;background:transparent;color:inherit;text-align:left;cursor:pointer}
.model-section .model-row:hover{background:var(--md-surface)}
.model-section .model-row.active{border-color:color-mix(in srgb,var(--el-color-primary) 24%,transparent);background:color-mix(in srgb,var(--el-color-primary) 8%,var(--md-surface))}
.model-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:11px/1.4 ui-monospace,Consolas,monospace}
.model-check{flex-shrink:0;color:var(--el-color-primary);font-size:9px}
.model-empty{margin:0;color:var(--el-text-color-placeholder);font-size:10px;line-height:1.45}
.model-empty.inline{padding:3px 0}
.provider-vision{display:flex;align-items:flex-start;gap:6px;margin-top:7px;color:var(--el-text-color-regular);font-size:10.5px;line-height:1.45}
.provider-vision input{margin:2px 0 0}
.provider-vision span{flex:0 0 auto}
.provider-vision small{color:var(--el-text-color-placeholder);font-size:9.5px;line-height:1.4}
.model-current{display:flex;align-items:center;gap:7px}
.model-current>span{flex:0 0 auto;color:var(--el-text-color-secondary);font-size:9.5px}
.model-current .ags-field{flex:1;min-width:0}
.model-library{display:flex;flex-wrap:wrap;gap:4px;min-height:24px}
.model-chip{display:inline-flex;align-items:center;gap:3px;max-width:100%;padding:2px 3px 2px 6px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-text-color-secondary);font:inherit;font-size:9.5px;cursor:pointer}
.model-chip span{overflow:hidden;max-width:210px;text-overflow:ellipsis;white-space:nowrap}
.model-chip i{display:grid;place-items:center;width:14px;height:14px;border-radius:3px;color:var(--el-text-color-placeholder);font-style:normal;font-size:11px;line-height:1;cursor:pointer}
.model-chip i:hover{background:color-mix(in srgb,var(--el-color-danger) 12%,transparent);color:var(--el-color-danger)}
.model-chip.active{border-color:color-mix(in srgb,var(--el-color-primary) 36%,transparent);background:color-mix(in srgb,var(--el-color-primary) 8%,var(--md-surface));color:var(--el-color-primary)}
.model-add{display:flex;gap:5px}
.model-add .ags-field{flex:1;min-width:0}
.model-add button{flex:0 0 auto;padding:0 8px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-text-color-secondary);font-size:9.5px;cursor:pointer}
.model-add button:hover:not(:disabled){border-color:color-mix(in srgb,var(--el-color-primary) 36%,var(--md-border));color:var(--el-color-primary)}
.model-add button:disabled{opacity:.45;cursor:default}
.provider-advanced{border-top:1px solid var(--md-border);padding-top:8px}
.provider-advanced summary{cursor:pointer;color:var(--el-text-color-secondary);font-size:11px;user-select:none}
.provider-advanced[open] summary{margin-bottom:8px}
.provider-advanced label{margin-top:8px}
.provider-foot{display:flex;align-items:center;gap:9px;margin-top:auto;padding-top:8px;border-top:1px solid var(--md-border)}
.model-section .provider-foot button{align-self:center;padding:4px 9px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);font-size:10.5px}
.provider-foot span{color:var(--el-text-color-secondary);font-size:9.5px;line-height:1.4}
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
.vendor-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px}
.model-section .vendor-card{display:flex;align-items:center;align-self:stretch;gap:9px;min-width:0;padding:9px;border:1px solid var(--md-border);border-radius:7px;background:var(--md-surface);color:inherit;text-align:left;white-space:normal;cursor:pointer}
.model-section .vendor-card:hover{border-color:color-mix(in srgb,var(--el-color-primary) 36%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 5%,var(--md-surface))}
.vendor-card-copy{display:flex;flex:1;flex-direction:column;gap:2px;min-width:0}
.vendor-card-copy strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px}
.vendor-card-copy small{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--el-text-color-secondary);font-size:9px}
.vendor-add{flex-shrink:0;color:var(--el-color-primary);font-size:9.5px}
.vendor-empty{grid-column:1/-1;margin:0;padding:18px 8px;color:var(--el-text-color-placeholder);font-size:10.5px;text-align:center}

/* ---------------- 实验室：Master-Detail Studio 与生态一键导入 ---------------- */
.lab-topbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--md-border)}
.lab-topbar .ext-subnav{padding-bottom:0;border-bottom:0}
.ext-subnav button em{margin-left:3px;padding:0 5px;border-radius:8px;background:color-mix(in srgb,var(--md-border) 60%,transparent);font-style:normal;font-size:9.5px}
.ext-subnav button.active em{background:color-mix(in srgb,var(--el-color-primary) 18%,transparent);color:var(--el-color-primary)}
.lab-exp-note{font-size:10.5px;color:var(--el-text-color-secondary)}
.lab-panel-col{display:flex;flex-direction:column;gap:10px}
.lab-head-bar{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:8px}
.lab-head-title{display:flex;flex-direction:column;gap:2px;min-width:0}
.lab-head-title strong{font-size:13px;font-weight:600}
.lab-head-title span{font-size:10.5px;color:var(--el-text-color-secondary);line-height:1.45}
.lab-head-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.lab-head-actions button.primary-soft,.lab-detail-acts button.primary-soft,.lab-detail-foot button.primary-soft,.lab-detail-head button.primary-soft{border-color:color-mix(in srgb,var(--el-color-primary) 42%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 10%,var(--md-surface));color:var(--el-color-primary);font-weight:600}
.lab-eco-toggle.active{border-color:var(--el-color-primary);background:var(--el-color-primary-light-9);color:var(--el-color-primary)}
.eco-panel{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid color-mix(in srgb,var(--el-color-primary) 26%,var(--md-border));border-radius:8px;background:color-mix(in srgb,var(--el-color-primary) 4%,var(--md-surface))}
.eco-panel-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
.eco-panel-head strong{font-size:11.5px;font-weight:600}
.eco-panel-acts{display:flex;align-items:center;gap:6px}
.eco-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(205px,1fr));gap:7px}
.eco-card{display:flex;align-items:center;gap:8px;padding:7px 8px;border:1px solid var(--md-border);border-radius:7px;background:var(--md-surface)}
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
.eco-paste{display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid var(--md-border)}
.lab-shell{display:grid;grid-template-columns:220px minmax(0,1fr);min-height:380px;border:1px solid var(--md-border);border-radius:8px;overflow:hidden;background:var(--md-surface)}
.lab-side{display:flex;flex-direction:column;border-right:1px solid var(--md-border);background:var(--md-soft-bg);min-height:0}
.lab-search{display:flex;align-items:center;gap:5px;height:28px;margin:8px 8px 4px;padding:0 8px;border:1px solid var(--md-border);border-radius:5px;background:var(--md-surface);color:var(--el-text-color-placeholder)}
.lab-search input{flex:1;min-width:0;border:0;background:transparent;color:var(--el-text-color-primary);font:inherit;font-size:11px;outline:none}
.lab-list{display:flex;flex:1;flex-direction:column;gap:2px;max-height:420px;overflow-y:auto;padding:6px}
.lab-group-label{padding:6px 6px 3px;font-size:9.5px;font-weight:600;color:var(--el-text-color-secondary);text-transform:uppercase}
.lab-item{display:flex;align-items:center;align-self:stretch;gap:7px;width:100%;padding:7px 8px;border:1px solid transparent;border-radius:6px;background:transparent;text-align:left;cursor:pointer}
.lab-item:hover{background:var(--md-surface)}
.lab-item.active{border-color:color-mix(in srgb,var(--el-color-primary) 34%,var(--md-border));background:color-mix(in srgb,var(--el-color-primary) 8%,var(--md-surface))}
.lab-item.off{opacity:.55}
.lab-dot{width:6px;height:6px;border-radius:50%;background:var(--el-text-color-placeholder);flex-shrink:0}
.lab-dot[data-on='true']{background:var(--el-color-success)}
.lab-item-copy{display:flex;flex:1;flex-direction:column;min-width:0;gap:1px}
.lab-item-copy b{font-size:11.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lab-item-copy small{display:flex;align-items:center;gap:4px;font-size:9.5px;color:var(--el-text-color-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lab-runner-pill{padding:0 4px;border-radius:3px;background:color-mix(in srgb,var(--md-border) 60%,transparent);font-size:9px;font-weight:600}
.lab-runner-pill[data-runner='cli']{background:color-mix(in srgb,#4d6bfe 16%,transparent);color:#4d6bfe}
.lab-side-foot{padding:7px 8px;border-top:1px solid var(--md-border);background:var(--md-soft-bg)}
.lab-side-add{width:100%;text-align:center;font-size:11px!important}
.lab-hint{font-size:10px;color:var(--el-text-color-secondary)}
.lab-detail{display:flex;flex-direction:column;gap:10px;padding:12px 14px;overflow-y:auto;max-height:480px;min-width:0}
.lab-detail-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding-bottom:8px;border-bottom:1px solid var(--md-border)}
.lab-detail-title{display:flex;flex-direction:column;gap:3px;min-width:0}
.lab-title-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.lab-detail-title strong{font-size:13.5px;font-weight:600}
.lab-detail-title span,.lab-path-code{font-size:10px;color:var(--el-text-color-secondary);word-break:break-all}
.lab-detail-acts{display:flex;align-items:center;gap:8px;flex-shrink:0}
.lab-desc{margin:0;color:var(--el-text-color-regular);line-height:1.5;font-size:11.5px}
.lab-editor-wrap{display:flex;flex-direction:column;gap:4px}
.lab-editor-wrap span{font-size:11px;font-weight:600}
.lab-dirty{font-style:normal;color:var(--el-color-warning);font-weight:600}
.ags-area.lab-tall{min-height:210px}
.lab-detail-foot{display:flex;align-items:center;gap:8px;padding-top:4px}
.runner-switch{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border:1px solid var(--md-border);border-radius:6px;background:var(--md-soft-bg)}
.runner-switch span{font-size:11.5px;font-weight:600}
.cli-presets{display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:11px;color:var(--el-text-color-secondary)}
.cli-presets button{padding:3px 8px;font-size:10.5px}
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
</style>
