import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  getAgentConfig,
  resolvedAgentDataDir,
  resolvedMemoryDir,
  effectiveKernelRoot,
  effectivePython,
  kernelRunner
} from './agentBridge'
import { defaultWorkspace, resolveRunScope } from './agentProjects'
import type {
  AgentBalance,
  AgentConfig,
  AgentMemoryItem,
  AgentMcpServer,
  AgentModelProfile,
  AgentProbeResult,
  AgentSessionItem,
  AgentToolInfo
} from '../shared/types'

function requireConfig() {
  const config = getAgentConfig()
  const kernelRoot = config.kernelRoot.trim() || effectiveKernelRoot()
  if (!kernelRoot) throw new Error('未找到智能体内核：请在设置 > AI 指定 agent-kernel 工程目录')
  // 没设工作区时落到应用数据目录里的默认对话工作区：
  // 用户不配路径也能查工具、预览提示，不必先填一个本地目录。
  return { ...config, kernelRoot, workspaceRoot: config.workspaceRoot || defaultWorkspace() }
}

export function runAgentCli(args: string[], timeoutMs = 30_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const config = requireConfig()
  const python = effectivePython()
  return new Promise((resolve, reject) => {
    const proc = spawn(python, kernelRunner(config.kernelRoot, args), {
      cwd: config.workspaceRoot,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONPATH: config.kernelRoot,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1'
      }
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      proc.kill()
      reject(new Error('内核查询超时'))
    }, timeoutMs)
    proc.stdout.on('data', (chunk) => { stdout += String(chunk) })
    proc.stderr.on('data', (chunk) => { stderr += String(chunk) })
    proc.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

function inferToolCategory(name: string, explicit?: string): string {
  if (explicit && explicit !== 'general') return explicit
  if (name.startsWith('mcp_')) return 'mcp'
  if (name.startsWith('ui_')) return 'ui'
  if (name.startsWith('web_')) return 'web'
  if (name.startsWith('memory_')) return 'memory'
  if (name === 'delegate_task') return 'delegate'
  if (name.startsWith('plan_')) return 'plan'
  if (name.includes('search')) return 'search'
  if (name === 'fs_edit' || name === 'fs_write') return 'edit'
  if (name.startsWith('fs_')) return 'file'
  if (name.startsWith('shell_')) return 'shell'
  return 'other'
}

export async function listAgentTools(all = false): Promise<AgentToolInfo[]> {
  const config = requireConfig()
  const dataDir = resolvedAgentDataDir()
  const args = [
    '--workspace', config.workspaceRoot,
    '--data-dir', dataDir,
    '--global-memory-dir', resolvedMemoryDir(null, dataDir),
    '--work-mode', all ? 'full-auto' : config.allowShell ? 'full-auto' : config.allowWrite ? 'auto-edit' : 'suggest',
    '--host-ui',
    '--list-tools'
  ]
  if (all || config.delegate) args.push('--delegate')
  if (all || config.allowWeb !== false) args.push('--allow-web')
  // “全部工具”是全局能力清单：不带白名单/排除项，能真正看到内核内置 + UI + MCP 的并集；
  // 日常视图仍按当前授权过滤，避免把不可用的写工具说成“已启用”。
  if (!all && config.allowedTools.length) args.push('--allow-tools', config.allowedTools.join(','))
  if (!all && config.disabledTools.length) args.push('--exclude-tools', config.disabledTools.join(','))
  if (config.mcpServers.some((item) => item.enabled)) args.push('--mcp-config', path.join(dataDir, 'mcp.json'))
  const result = await runAgentCli(args)
  if (result.code !== 0) throw new Error(result.stderr.trim() || '工具查询失败')
  const raw = JSON.parse(result.stdout) as Array<{
    category?: string
    permission?: string
    function?: { name?: string; description?: string; parameters?: Record<string, unknown> }
  }>
  return raw.map((item) => {
    const name = item.function?.name || ''
    return {
      name,
      description: item.function?.description || '',
      parameters: item.function?.parameters || {},
      source: name.startsWith('mcp_') ? 'mcp' : 'builtin',
      category: inferToolCategory(name, item.category),
      permission: item.permission || (/write|edit|delete|move|mkdir|shell|exec|command/.test(name) ? 'write/exec' : 'read'),
      enabled: !config.disabledTools.includes(name)
    }
  })
}

export async function testAgentModel(profile: AgentModelProfile): Promise<AgentProbeResult> {
  if (!profile.baseUrl || !profile.model) return { ok: false, message: 'Base URL 与模型名不能为空' }
  let headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (profile.apiKey) headers.Authorization = `Bearer ${profile.apiKey}`
  try {
    if (profile.headers.trim()) {
      const extra = JSON.parse(profile.headers) as Record<string, unknown>
      for (const [key, value] of Object.entries(extra)) headers[key] = String(value)
    }
  } catch {
    return { ok: false, message: '自定义请求头不是合法 JSON 对象' }
  }
  const endpoint = profile.baseUrl.endsWith('/chat/completions')
    ? profile.baseUrl
    : `${profile.baseUrl.replace(/\/$/, '')}/chat/completions`
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: profile.model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
      signal: AbortSignal.timeout(20_000)
    })
    const text = await response.text()
    if (!response.ok) return { ok: false, message: `HTTP ${response.status} · ${text.slice(0, 240)}` }
    return { ok: true, message: `连接成功 · HTTP ${response.status}` }
  } catch (error) {
    return { ok: false, message: (error as Error).message }
  }
}

export async function getAgentBalance(): Promise<AgentBalance> {
  const config = getAgentConfig()
  const profile =
    config.profiles.find((item) => item.id === config.activeProfileId) || config.profiles[0] || null
  const vendor = profile?.vendor || 'custom'
  if (config.demo) return { ok: false, vendor, message: '演示模式不查询真实余额' }
  if (!profile) return { ok: false, vendor, message: '还没有配置模型' }
  if (!profile.apiKey) return { ok: false, vendor, message: '当前模型没有填写 API Key' }
  if (vendor === 'zhipu' || /bigmodel\.(cn|com)/i.test(profile.baseUrl)) {
    return {
      ok: false,
      vendor,
      consoleUrl: 'https://bigmodel.cn/finance-center/overview',
      message: '智谱国内开放平台没有公开的余额查询 API；点此打开后台查看余额与资源包'
    }
  }
  if (vendor === 'moonshot' || /moonshot\.(cn|ai)|api\.kimi/i.test(profile.baseUrl)) {
    let kimiOrigin = 'https://api.moonshot.cn'
    try {
      kimiOrigin = new URL(profile.baseUrl).origin
    } catch {
      return { ok: false, vendor, message: 'Base URL 不是合法地址' }
    }
    try {
      const response = await fetch(`${kimiOrigin}/v1/users/me/balance`, {
        headers: { Authorization: `Bearer ${profile.apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000)
      })
      const text = await response.text()
      if (!response.ok) {
        return { ok: false, vendor, message: `余额查询失败 · HTTP ${response.status} · ${text.slice(0, 160)}` }
      }
      const payload = JSON.parse(text) as {
        status?: boolean
        data?: {
          available_balance?: number
          voucher_balance?: number
          cash_balance?: number
        }
      }
      const data = payload.data
      if (!data || !Number.isFinite(Number(data.available_balance))) {
        return { ok: false, vendor, message: '接口没有返回可用余额' }
      }
      return {
        ok: true,
        vendor,
        currency: 'CNY',
        total: Number(data.available_balance),
        granted: Number.isFinite(Number(data.voucher_balance)) ? Number(data.voucher_balance) : undefined,
        toppedUp: Number.isFinite(Number(data.cash_balance)) ? Number(data.cash_balance) : undefined,
        message: payload.status === false ? '账户当前不可用，请检查余额或配额' : '余额查询成功'
      }
    } catch (error) {
      return { ok: false, vendor, message: `余额查询失败：${(error as Error).message}` }
    }
  }
  if (!(vendor === 'deepseek' || /deepseek/i.test(profile.baseUrl))) {
    return { ok: false, vendor, message: `${profile.name || vendor} 没有统一的余额查询接口` }
  }
  let origin = 'https://api.deepseek.com'
  try {
    origin = new URL(profile.baseUrl).origin
  } catch {
    return { ok: false, vendor, message: 'Base URL 不是合法地址' }
  }
  try {
    const response = await fetch(`${origin}/user/balance`, {
      headers: { Authorization: `Bearer ${profile.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000)
    })
    const text = await response.text()
    if (!response.ok) {
      return { ok: false, vendor, message: `余额查询失败 · HTTP ${response.status} · ${text.slice(0, 160)}` }
    }
    const payload = JSON.parse(text) as {
      is_available?: boolean
      balance_infos?: Array<{
        currency?: string
        total_balance?: string
        granted_balance?: string
        topped_up_balance?: string
      }>
    }
    const infos = Array.isArray(payload.balance_infos) ? payload.balance_infos : []
    const info = infos.find((item) => item.currency === 'CNY') || infos[0]
    if (!info) return { ok: false, vendor, message: '接口没有返回余额信息' }
    const total = Number(info.total_balance)
    if (!Number.isFinite(total)) return { ok: false, vendor, message: '余额字段无法解析' }
    return {
      ok: true,
      vendor,
      currency: info.currency || 'CNY',
      total,
      granted: Number.isFinite(Number(info.granted_balance)) ? Number(info.granted_balance) : undefined,
      toppedUp: Number.isFinite(Number(info.topped_up_balance)) ? Number(info.topped_up_balance) : undefined,
      message: payload.is_available === false ? '账户当前不可用，请检查余额或配额' : '余额查询成功'
    }
  } catch (error) {
    return { ok: false, vendor, message: `余额查询失败：${(error as Error).message}` }
  }
}

export async function testAgentMcp(server: AgentMcpServer): Promise<{ ok: boolean; message: string; tools: string[] }> {
  const config = requireConfig()
  const dataDir = resolvedAgentDataDir()
  fs.mkdirSync(dataDir, { recursive: true })
  const file = path.join(dataDir, 'mcp-probe.json')
  const env: Record<string, string> = {}
  for (const line of server.env.split(/\r?\n/)) {
    const at = line.indexOf('=')
    if (at > 0) env[line.slice(0, at)] = line.slice(at + 1)
  }
  fs.writeFileSync(file, JSON.stringify({ servers: [{ ...server, enabled: true, args: server.args.trim().split(/\s+/).filter(Boolean), env }] }))
  try {
    const result = await runAgentCli(['--workspace', config.workspaceRoot, '--data-dir', dataDir, '--mcp-config', file, '--list-tools'], 20_000)
    if (result.code !== 0) return { ok: false, message: result.stderr.trim().slice(-500) || 'MCP 连接失败', tools: [] }
    const parsed = JSON.parse(result.stdout) as Array<{ function?: { name?: string } }>
    const tools = parsed.map((item) => item.function?.name || '').filter((name) => name.startsWith('mcp_'))
    return { ok: true, message: `连接成功 · ${tools.length} 个工具`, tools }
  } catch (error) {
    return { ok: false, message: (error as Error).message, tools: [] }
  } finally {
    fs.rmSync(file, { force: true })
  }
}

function assertInside(root: string, target: string): void {
  const resolved = path.resolve(target)
  if (resolved !== path.resolve(root) && !resolved.startsWith(path.resolve(root) + path.sep)) throw new Error('路径越界')
}

export function readAgentSkill(file: string): string {
  const config = requireConfig()
  const roots = [path.join(config.workspaceRoot, 'skills'), path.join(resolvedAgentDataDir(), 'skills')]
  if (!roots.some((root) => {
    try { return path.resolve(file).startsWith(path.resolve(root) + path.sep) } catch { return false }
  })) throw new Error('只能编辑技能目录内的文件')
  return fs.readFileSync(file, 'utf8')
}

export function saveAgentSkill(file: string, content: string): void {
  readAgentSkill(file)
  fs.writeFileSync(file, content, 'utf8')
}

/** 删除技能：只允许删除技能目录内的 SKILL.md 或 skills 根下直接导入的 .md，不能拿这个接口删任意文件。 */
export function deleteAgentSkill(file: string): void {
  readAgentSkill(file)
  const target = path.resolve(file)
  const dir = path.dirname(target)
  const parent = path.dirname(dir)
  if (path.basename(target).toLowerCase() === 'skill.md' && path.basename(parent).toLowerCase() === 'skills') {
    fs.rmSync(dir, { recursive: true, force: true })
    return
  }
  if (path.basename(dir).toLowerCase() === 'skills' && /\.md$/i.test(target)) {
    fs.rmSync(target, { force: true })
    return
  }
  throw new Error('只能删除技能目录里的 SKILL.md，或 skills 目录下直接导入的 .md')
}

export function importAgentSkills(files: string[]): number {
  const root = path.join(resolvedAgentDataDir(), 'skills')
  fs.mkdirSync(root, { recursive: true })
  let count = 0
  for (const file of files) {
    if (!/\.md$/i.test(file)) continue
    fs.copyFileSync(file, path.join(root, path.basename(file)))
    count += 1
  }
  return count
}

/** 导入完整技能包目录（包含 SKILL.md、scripts/ 脚本、资源文件等）。 */
export function importAgentSkillFolder(folder: string): number {
  const src = path.resolve(folder)
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) return 0
  const skillFile = path.join(src, 'SKILL.md')
  if (!fs.existsSync(skillFile)) {
    throw new Error('所选目录中未找到 SKILL.md，请选择标准技能包目录')
  }
  const root = path.join(resolvedAgentDataDir(), 'skills')
  fs.mkdirSync(root, { recursive: true })
  const dest = path.join(root, path.basename(src))
  fs.cpSync(src, dest, { recursive: true, force: true })
  return 1
}

export function createAgentSkill(): string {
  const root = path.join(resolvedAgentDataDir(), 'skills')
  fs.mkdirSync(root, { recursive: true })
  let index = 1
  while (fs.existsSync(path.join(root, `new-skill-${index}`))) index += 1
  const dir = path.join(root, `new-skill-${index}`)
  const file = path.join(dir, 'SKILL.md')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, '# 新技能\n\ndescription: 描述这个技能何时使用。\n\n## 操作说明\n\n在这里写清楚步骤、约束和输出格式。\n', 'utf8')
  return file
}

export async function previewAgentMemory(query: string, projectId?: string | null): Promise<string> {
  const config = requireConfig()
  const memDir = resolvedMemoryDir(projectId, resolvedAgentDataDir())
  const result = await runAgentCli([
    '--workspace', config.workspaceRoot,
    '--data-dir', resolvedAgentDataDir(),
    '--memory-dir', memDir,
    '--memory-search', query || '当前任务',
    '--json'
  ])
  if (result.code !== 0) throw new Error(result.stderr.trim() || '记忆预览失败')
  const info = JSON.parse(result.stdout) as { context?: string; candidates?: number; injected?: number; injected_chars?: number }
  return `候选 ${info.candidates || 0} 条 · 注入 ${info.injected || 0} 条 / ${info.injected_chars || 0} 字符\n\n${info.context || '没有命中记忆'}`
}

function memoryBaseRoot(): string {
  return path.join(resolvedAgentDataDir(), 'memory')
}

function readMemoryDir(dir: string, scope: 'global' | 'project'): AgentMemoryItem[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => {
      const file = path.join(dir, entry.name)
      const stat = fs.statSync(file)
      return { path: file, name: entry.name, content: fs.readFileSync(file, 'utf8'), modifiedAt: stat.mtimeMs, scope }
    })
}

export function listAgentMemory(projectId?: string | null): AgentMemoryItem[] {
  const dataDir = resolvedAgentDataDir()
  const items: AgentMemoryItem[] = []
  const seen = new Set<string>()
  const push = (list: AgentMemoryItem[]): void => {
    for (const item of list) {
      if (seen.has(item.path)) continue
      seen.add(item.path)
      items.push(item)
    }
  }
  if (projectId) {
    push(readMemoryDir(path.join(resolvedMemoryDir(projectId, dataDir), 'inbox'), 'project'))
  }
  push(readMemoryDir(path.join(resolvedMemoryDir(null, dataDir), 'inbox'), 'global'))
  // 兼容旧版本落在 memory/inbox 下的历史记忆
  push(readMemoryDir(path.join(dataDir, 'memory', 'inbox'), 'global'))
  return items.sort((a, b) => b.modifiedAt - a.modifiedAt)
}

export function saveAgentMemory(file: string, content: string): void {
  assertInside(memoryBaseRoot(), file)
  fs.writeFileSync(file, content, 'utf8')
}

export function deleteAgentMemory(file: string): void {
  assertInside(memoryBaseRoot(), file)
  fs.rmSync(file, { force: true })
}

function memoryProfileFile(scope: 'global' | 'project', projectId?: string | null): string {
  const dir = resolvedMemoryDir(scope === 'project' ? projectId : null, resolvedAgentDataDir())
  return path.join(dir, 'profile.md')
}

export function readMemoryProfile(scope: 'global' | 'project', projectId?: string | null): string {
  if (scope === 'project' && !projectId) return ''
  const file = memoryProfileFile(scope, projectId)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

export function saveMemoryProfile(scope: 'global' | 'project', content: string, projectId?: string | null): void {
  if (scope === 'project' && !projectId) throw new Error('请先选择一个项目再保存项目记忆画像')
  const file = memoryProfileFile(scope, projectId)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
}

/**
 * 提炼沉淀：读取当前范围的溯源草稿（inbox/*.md），调用当前模型将其压缩、去重、合并到结构化的 profile.md。
 */
export async function distillAgentMemories(
  scope: 'global' | 'project',
  projectId?: string | null
): Promise<{ ok: boolean; message: string; content?: string }> {
  if (scope === 'project' && !projectId) {
    return { ok: false, message: '当前未选中项目，无法提炼项目记忆' }
  }
  const config = getAgentConfig()
  const active = config.profiles.find((p) => p.id === config.activeProfileId) || config.profiles[0]
  if (config.demo || !active?.baseUrl || !active?.model || !active?.apiKey) {
    return { ok: false, message: '请先配置真实模型与 API Key（并关闭演示模式）再执行 AI 提炼' }
  }
  const existing = readMemoryProfile(scope, projectId)
  const items = listAgentMemory(projectId).filter((item) => (item.scope || 'global') === scope).slice(0, 15)
  if (!items.length) {
    return { ok: false, message: '当前范围下没有待提炼的溯源记录' }
  }
  const samples = items
    .map((item) => `### ${item.name}\n${item.content.slice(0, 800)}`)
    .join('\n\n')
    .slice(0, 12_000)

  const prompt =
    scope === 'global'
      ? [
          '请基于以下已有「全局用户画像」和近期「对话溯源记录」，提炼合并成一份精炼、结构化的 Markdown 全局记忆画像。',
          '要求：只保留跨项目长期有效的用户偏好、写作风格、常用技术栈/工具习惯与明确约束；丢弃一次性提问、闲聊、报错记录和重复条目。',
          '建议分区：## 用户偏好与风格 / ## 常用工具与工作流 / ## 长期约束与习惯。控制在 800 字以内，直接输出 Markdown 正文。',
          existing ? `\n【已有全局画像】\n${existing}` : '',
          `\n【近期溯源记录】\n${samples}`
        ].join('\n')
      : [
          '请基于以下已有「项目知识画像」和近期「项目对话溯源记录」，提炼合并成一份精炼、结构化的 Markdown 项目记忆画像。',
          '要求：只保留该项目的背景目标、核心文档与目录结构、已确定的关键决策、未决事项与注意点；丢弃寒暄、报错和重复内容。',
          '建议分区：## 项目概况 / ## 关键文档与结构 / ## 已定决策 / ## 待办与风险。控制在 1200 字以内，直接输出 Markdown 正文。',
          existing ? `\n【已有项目画像】\n${existing}` : '',
          `\n【近期溯源记录】\n${samples}`
        ].join('\n')

  const endpoint = active.baseUrl.endsWith('/chat/completions')
    ? active.baseUrl
    : `${active.baseUrl.replace(/\/$/, '')}/chat/completions`
  try {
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
        max_tokens: 2000
      }),
      signal: AbortSignal.timeout(45_000)
    })
    const raw = await response.text()
    if (!response.ok) return { ok: false, message: `提炼失败 · HTTP ${response.status} · ${raw.slice(0, 160)}` }
    const parsed = JSON.parse(raw) as { choices?: Array<{ message?: { content?: string } }> }
    const text = (parsed.choices?.[0]?.message?.content || '').trim()
    if (!text) return { ok: false, message: '模型未返回提炼内容' }
    saveMemoryProfile(scope, text, projectId)
    return { ok: true, message: `已从 ${items.length} 条记录提炼并更新${scope === 'global' ? '全局' : '项目'}记忆画像`, content: text }
  } catch (error) {
    return { ok: false, message: `提炼失败：${(error as Error).message}` }
  }
}

export function sessionTask(lines: string[]): string {
  for (const line of lines.slice(0, 80)) {
    try {
      const entry = JSON.parse(line) as {
        type?: string
        data?: { message?: { role?: string; content?: unknown } }
      }
      if (entry.type !== 'message') continue
      const message = entry.data?.message
      if (message?.role !== 'user') continue
      const content = message.content
      if (typeof content !== 'string') continue
      let text = content
        .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, ' ')
        .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      // 内核会把历史/附件包装在同一条 user 消息里，真正的问题在“用户：”之后。
      const marker = text.lastIndexOf('用户：')
      if (marker >= 0) text = text.slice(marker + 3).trim()
      const assistant = text.indexOf('助手：')
      if (assistant >= 0) text = text.slice(0, assistant).trim()
      const knowledge = text.indexOf('## 相关知识库条目')
      if (knowledge >= 0) text = text.slice(0, knowledge).trim()
      if (!text) continue
      if (text.startsWith('这些是用户随当前消息附加的资料')) continue
      if (text.startsWith('这是同一对话里较早的回合')) continue
      return text.slice(0, 80)
    } catch {
      // 半行或损坏行不影响其它会话
    }
  }
  return ''
}

export function listAgentSessions(): AgentSessionItem[] {
  const root = path.join(resolvedAgentDataDir(), 'sessions')
  if (!fs.existsSync(root)) return []
  const result: AgentSessionItem[] = []
  for (const bucket of fs.readdirSync(root, { withFileTypes: true })) {
    if (!bucket.isDirectory()) continue
    for (const entry of fs.readdirSync(path.join(root, bucket.name), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const file = path.join(root, bucket.name, entry.name)
      const stat = fs.statSync(file)
      let title = entry.name.replace(/\.jsonl$/, '')
      let status = '可续跑'
      try {
        const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/)
        const first = JSON.parse(lines[0] || '{}') as { task?: string; title?: string }
        title = first.title || first.task || sessionTask(lines) || title
        const last = JSON.parse(lines.at(-1) || '{}') as { type?: string; ok?: boolean }
        if (last.type === 'run_end') status = last.ok === false ? '已停止' : '已完成'
      } catch { /* 保留文件名 */ }
      result.push({ id: entry.name.replace(/\.jsonl$/, ''), path: file, title: title.slice(0, 100), updatedAt: stat.mtimeMs, status })
    }
  }
  return result.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 50)
}

export function readProjectInstructions(projectId?: string | null): string {
  const config = getAgentConfig()
  // 项目约定跟着项目走：选了项目就读它的主目录，普通对话才落到默认工作区
  const workspace = projectId
    ? resolveRunScope(projectId, null).workspace
    : config.workspaceRoot.trim() || defaultWorkspace()
  const file = path.join(workspace, 'AGENTS.md')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

export function saveProjectInstructions(content: string, projectId?: string | null): void {
  const config = getAgentConfig()
  const workspace = projectId
    ? resolveRunScope(projectId, null).workspace
    : config.workspaceRoot.trim() || defaultWorkspace()
  fs.writeFileSync(path.join(workspace, 'AGENTS.md'), content, 'utf8')
}

export async function previewAgentPrompt(task: string, projectId?: string | null): Promise<string> {
  const config = requireConfig()
  const dataDir = resolvedAgentDataDir()
  const scope = projectId ? resolveRunScope(projectId, null) : null
  const args = [
    '--workspace', scope?.workspace || config.workspaceRoot,
    '--data-dir', dataDir,
    '--demo',
    '--preview-prompt',
    '--system-prompt', config.systemPrompt,
    '--prompt-template', config.promptTemplate
  ]
  for (const root of scope?.extraRoots ?? []) args.push('--workspace-extra', root)
  for (const file of scope?.files ?? []) args.push('--allow-file', file)
  if (config.enabledSkills.length) args.push('--skills', config.enabledSkills.join(','))
  args.push(task || '预览当前任务')
  const result = await runAgentCli(args)
  if (result.code !== 0) throw new Error(result.stderr.trim() || '提示预览失败')
  const messages = JSON.parse(result.stdout) as Array<{ role: string; content: string }>
  return messages.map((item) => `## ${item.role}\n\n${item.content}`).join('\n\n---\n\n')
}

/** 只取内核稳定提示词（含回答模板），不含用户追加的 <user_instructions>。 */
export async function defaultAgentPrompt(template: AgentConfig['promptTemplate'] = 'default'): Promise<string> {
  const config = requireConfig()
  const workspace = config.workspaceRoot.trim() || defaultWorkspace()
  const args = [
    '--workspace', workspace,
    '--data-dir', resolvedAgentDataDir(),
    '--demo',
    '--preview-prompt',
    '--prompt-template', template
  ]
  args.push('预览默认提示词')
  const result = await runAgentCli(args)
  if (result.code !== 0) throw new Error(result.stderr.trim() || '默认提示词读取失败')
  const messages = JSON.parse(result.stdout) as Array<{ role: string; content: string }>
  return messages.find((item) => item.role === 'system')?.content?.trim() || ''
}
