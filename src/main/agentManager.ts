import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  getAgentConfig,
  resolvedAgentDataDir,
  resolvedMemoryDir,
  effectiveKernelRoot,
  effectivePython,
  kernelRunner,
  setAgentConfig
} from './agentBridge'
import { defaultWorkspace, readConversation, resolveRunScope, saveConversation } from './agentProjects'
import { workModeOf } from './agentProtocol'
import { requestMemoryBatch } from './memoryDistill'
import type {
  AgentBalance,
  AgentCapabilitySnapshot,
  AgentConfig,
  AgentMemoryCatalog,
  AgentMemoryEntry,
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
  if (!kernelRoot) throw new Error('未找到智能体内核：请在 AI 工作台指定 agent-kernel 工程目录')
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

/**
 * 对话里「允许写入此目录」的一步式授权。
 *
 * 目标目录不存在时先建出来：用户说的是"把结果放到这个分类下面"，
 * 内核的 fs_write 不会替他建父级，缺目录会让 --grant 直接报"授权路径不存在"，
 * 整个运行起不来。这里把目录补上，再写进 capabilityGrants.fsWrite，并按需打开写权限。
 */
export function grantAgentWriteDir(target: string, conversationId?: string | null): { fsWrite: string[]; scope: 'conversation' | 'global' } {
  const raw = String(target || '').trim().replace(/[\\/]+$/, '')
  if (!raw) throw new Error('没有取到要授权的目录')
  const dir = path.resolve(raw)
  if (/^[a-zA-Z]:$/.test(dir) || dir === path.parse(dir).root) {
    throw new Error('不能把整个磁盘根目录作为可写范围，请指定具体目录')
  }
  fs.mkdirSync(dir, { recursive: true })
  const config = getAgentConfig()
  const same = (item: string) =>
    process.platform === 'win32' ? path.resolve(item).toLowerCase() === dir.toLowerCase() : path.resolve(item) === dir
  const convId = String(conversationId || '').trim()
  // 有对话就只授权给它：在 A 对话点「允许写入」，B 对话不该跟着变成可写
  if (convId) {
    const conv = readConversation(convId)
    const grants = Array.isArray(conv.writeGrants) ? [...conv.writeGrants] : []
    if (!grants.some(same)) grants.push(dir)
    if (!config.allowWrite) setAgentConfig({ allowWrite: true })
    saveConversation(convId, { writeGrants: grants.slice(0, 40) })
    return { fsWrite: grants.slice(0, 40), scope: 'conversation' }
  }
  const fsRead = [...(config.capabilityGrants?.fsRead ?? [])]
  const fsWrite = [...(config.capabilityGrants?.fsWrite ?? [])]
  if (!fsWrite.some(same)) fsWrite.push(dir)
  const next = setAgentConfig({ allowWrite: true, capabilityGrants: { fsRead, fsWrite: fsWrite.slice(0, 40) } })
  return { fsWrite: next.capabilityGrants?.fsWrite ?? [], scope: 'global' }
}

/** 撤销对话级或全局的外部可写目录：只改授权表，不碰磁盘 */
export function revokeAgentWriteDir(target: string, conversationId?: string | null): { fsWrite: string[]; scope: 'conversation' | 'global' } {
  const raw = String(target || '').trim().replace(/[\\/]+$/, '')
  if (!raw) throw new Error('没有取到要撤销的目录')
  const dir = path.resolve(raw)
  const same = (item: string) =>
    process.platform === 'win32' ? path.resolve(item).toLowerCase() === dir.toLowerCase() : path.resolve(item) === dir
  const convId = String(conversationId || '').trim()
  if (convId) {
    const conv = readConversation(convId)
    const grants = (Array.isArray(conv.writeGrants) ? conv.writeGrants : []).filter((item) => !same(item))
    saveConversation(convId, { writeGrants: grants })
    return { fsWrite: grants, scope: 'conversation' }
  }
  const config = getAgentConfig()
  const fsWrite = (config.capabilityGrants?.fsWrite ?? []).filter((item) => !same(item))
  const next = setAgentConfig({
    capabilityGrants: { fsRead: [...(config.capabilityGrants?.fsRead ?? [])], fsWrite }
  })
  return { fsWrite: next.capabilityGrants?.fsWrite ?? [], scope: 'global' }
}

/** 命令名归一：内核按 argv[0] 的 basename 匹配，宿主不能把整条命令行当白名单项 */
function normalizeCommandName(target: string): string {
  const raw = String(target || '').trim().replace(/^["']|["']$/g, '')
  if (!raw) throw new Error('没有取到要授权的命令')
  const base = raw.split(/[\\/]/).filter(Boolean).pop() || raw
  const name = base.replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase()
  if (!name || /[\s,，。;；]/.test(name)) throw new Error(`命令名不合法：${raw}`)
  return name
}

/**
 * 命令白名单授权：对话级只写进这条对话，全局才进设置。
 *
 * 注意这里不顺手把 allowShell 打开：命令白名单回答的是"允许哪些命令"，
 * 档位回答的是"允不允许命令"。替用户跨档位升级会把 L0/L1 静默变成 L4。
 */
export function grantAgentCommand(
  target: string,
  conversationId?: string | null
): { commands: string[]; scope: 'conversation' | 'global' } {
  const name = normalizeCommandName(target)
  const convId = String(conversationId || '').trim()
  if (convId) {
    const conv = readConversation(convId)
    const grants = (Array.isArray(conv.commandGrants) ? [...conv.commandGrants] : []).map((item) => String(item).toLowerCase())
    if (!grants.includes(name)) grants.push(name)
    const next = grants.slice(0, 40)
    saveConversation(convId, { commandGrants: next })
    return { commands: next, scope: 'conversation' }
  }
  const config = getAgentConfig()
  const commands = [...config.shellAllowlist]
  if (!commands.map((item) => item.toLowerCase()).includes(name)) commands.push(name)
  const next = setAgentConfig({ shellAllowlist: commands.slice(0, 40) })
  return { commands: next.shellAllowlist, scope: 'global' }
}

/** 撤销命令授权；对话级撤销只影响当前对话，全局撤销进设置 */
export function revokeAgentCommand(
  target: string,
  conversationId?: string | null
): { commands: string[]; scope: 'conversation' | 'global' } {
  const name = normalizeCommandName(target)
  const convId = String(conversationId || '').trim()
  if (convId) {
    const conv = readConversation(convId)
    const grants = (Array.isArray(conv.commandGrants) ? conv.commandGrants : []).filter(
      (item) => String(item).toLowerCase() !== name
    )
    saveConversation(convId, { commandGrants: grants })
    return { commands: grants, scope: 'conversation' }
  }
  const config = getAgentConfig()
  const next = setAgentConfig({
    shellAllowlist: config.shellAllowlist.filter((item) => String(item).toLowerCase() !== name)
  })
  return { commands: next.shellAllowlist, scope: 'global' }
}

/**
 * 「仅本次」授权：只对下一次运行有效，进程内存，绝不落盘。
 *
 * key 用对话 id；无对话的运行归到 `__global__`。运行成功启动后由 ipc 消费，
 * 启动失败则保留——用户点的是"这一次可以试"，不该因为内核没起来就作废。
 */
const onceGrants = new Map<string, { write: string[]; command: string[] }>()

function onceKey(conversationId?: string | null): string {
  return String(conversationId || '').trim() || '__global__'
}

export function grantAgentOnce(
  kind: 'write' | 'command',
  target: string,
  conversationId?: string | null
): { write: string[]; command: string[] } {
  const key = onceKey(conversationId)
  const slot = onceGrants.get(key) ?? { write: [], command: [] }
  if (kind === 'write') {
    const raw = String(target || '').trim().replace(/[\\/]+$/, '')
    if (!raw) throw new Error('没有取到要授权的目录')
    const dir = path.resolve(raw)
    if (/^[a-zA-Z]:$/.test(dir) || dir === path.parse(dir).root) {
      throw new Error('不能把整个磁盘根目录作为可写范围，请指定具体目录')
    }
    // 一次性写入也必须先建目录：内核的 --grant 对不存在的路径直接抛错
    fs.mkdirSync(dir, { recursive: true })
    const same = (item: string) => item.toLowerCase() === dir.toLowerCase()
    if (!slot.write.some(same)) slot.write.push(dir)
  } else {
    const name = normalizeCommandName(target)
    if (!slot.command.includes(name)) slot.command.push(name)
  }
  onceGrants.set(key, slot)
  return slot
}

/** 读一次性授权但不消费：参数要在 spawn 前组装 */
export function peekAgentOnceGrants(conversationId?: string | null): { write: string[]; command: string[] } {
  const slot = onceGrants.get(onceKey(conversationId))
  return slot ? { write: [...slot.write], command: [...slot.command] } : { write: [], command: [] }
}

/** 运行成功启动后消费，保证"仅本次"真的只有一次 */
export function consumeAgentOnceGrants(conversationId?: string | null): void {
  onceGrants.delete(onceKey(conversationId))
}

export async function listAgentTools(all = false): Promise<AgentToolInfo[]> {
  const config = requireConfig()
  const dataDir = resolvedAgentDataDir()
  const args = [
    '--workspace', config.workspaceRoot,
    '--data-dir', dataDir,
    '--global-memory-dir', resolvedMemoryDir(null, dataDir),
    '--work-mode', all ? 'full-access' : workModeOf(config),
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
    title?: string
    domain?: string
    summary?: string
    boundaries?: string
    function?: { name?: string; description?: string; parameters?: Record<string, unknown> }
  }>
  return raw.map((item) => {
    const name = item.function?.name || ''
    return {
      name,
      title: item.title || name,
      domain: item.domain || (name.startsWith('mcp_') ? 'mcp' : inferToolCategory(name, item.category)),
      summary: item.summary || '',
      boundaries: item.boundaries || '',
      description: item.function?.description || '',
      parameters: item.function?.parameters || {},
      source: name.startsWith('mcp_') ? 'mcp' : 'builtin',
      category: inferToolCategory(name, item.category),
      permission: item.permission || (/write|edit|delete|move|mkdir|shell|exec|command/.test(name) ? 'write/exec' : 'read'),
      enabled: !config.disabledTools.includes(name)
    }
  })
}

export async function readAgentCapabilities(): Promise<AgentCapabilitySnapshot> {
  const config = requireConfig()
  const dataDir = resolvedAgentDataDir()
  const skillRoot = path.join(dataDir, 'skills')
  const args = [
    '--workspace', config.workspaceRoot,
    '--data-dir', dataDir,
    '--global-memory-dir', resolvedMemoryDir(null, dataDir),
    '--work-mode', workModeOf(config),
    '--print-capabilities'
  ]
  if (config.allowUi !== false) args.push('--host-ui')
  if (config.delegate) args.push('--delegate')
  if (config.allowWeb !== false) args.push('--allow-web')
  if (fs.existsSync(skillRoot)) args.push('--allow-write-dir', skillRoot)
  if (config.shellAllowlist.length) args.push('--shell-allow', config.shellAllowlist.join(','))
  for (const target of config.capabilityGrants?.fsRead ?? []) {
    if (target.trim()) args.push('--grant', `fs.read=${target.trim()}`)
  }
  for (const target of config.capabilityGrants?.fsWrite ?? []) {
    if (target.trim()) args.push('--grant', `fs.write=${target.trim()}`)
  }
  const result = await runAgentCli(args)
  if (result.code !== 0) {
    // 内核把原因写成最后一行（如 ValueError: 授权路径不存在），不要把整段 traceback 甩给界面
    const detail = result.stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .pop() || '权限矩阵读取失败'
    throw new Error(detail.replace(/^[A-Za-z]*Error:\s*/, ''))
  }
  return JSON.parse(result.stdout) as AgentCapabilitySnapshot
}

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
  const base = profile.baseUrl.replace(/\/$/, '')
  const vendor = (profile.vendor || '').toLowerCase()
  if (vendor === 'anthropic' || /anthropic\.com/i.test(base)) {
    const endpoint = base.endsWith('/messages') ? base : base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          ...profileHeaders(profile.headers),
          'x-api-key': profile.apiKey.trim(),
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ model: profile.model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
        signal: AbortSignal.timeout(20_000)
      })
      const text = await response.text()
      if (!response.ok) return { ok: false, message: `HTTP ${response.status} · ${text.slice(0, 240)}` }
      return { ok: true, message: `连接成功 · HTTP ${response.status}（Anthropic Messages）` }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  }
  if (vendor === 'gemini' || /generativelanguage\.googleapis\.com/i.test(base)) {
    const root = base.endsWith('/v1beta') || base.endsWith('/v1') ? base : `${base}/v1beta`
    const endpoint = `${root}/models/${encodeURIComponent(profile.model)}:generateContent?key=${encodeURIComponent(profile.apiKey.trim())}`
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { ...profileHeaders(profile.headers), 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 1 } }),
        signal: AbortSignal.timeout(20_000)
      })
      const text = await response.text()
      if (!response.ok) return { ok: false, message: `HTTP ${response.status} · ${text.slice(0, 240)}` }
      return { ok: true, message: `连接成功 · HTTP ${response.status}（Gemini generateContent）` }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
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
      consoleUrl: 'https://bigmodel.cn/finance-center/finance/overview',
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
  fs.writeFileSync(
    file,
    `description: 描述这个技能何时使用。\n\n# 新技能\n\n## 何时使用\n\n写清楚触发条件：用户问什么、上下文满足什么时应由这个技能接手。\n\n## 操作步骤\n\n1. 先确认目标与边界。\n2. 按固定流程处理，约束写在这里。\n3. 给出可直接引用的结果或文件。\n\n## 可选脚本 / 工作流\n\n如需脚本，在本目录新建 \`scripts/\`，例如 \`scripts/main.py\`；在下面写清调用时机、入参、输出和失败处理。纯说明型技能可以保留这一节为空。\n`,
    'utf8'
  )
  return file
}

const SCRIPT_WORKFLOW_SCAFFOLD = `#!/usr/bin/env python3
"""脚本工作流入口：按技能需要修改参数、步骤和输出格式。"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="技能脚本工作流")
    parser.add_argument("--input", default="", help="输入内容或输入文件路径")
    parser.add_argument("--output", default="", help="输出文件路径，留空则打印到标准输出")
    return parser.parse_args()


def run(args: argparse.Namespace) -> dict[str, object]:
    # TODO: 1. 读取输入；2. 执行技能步骤；3. 校验并写出结果。
    input_path = Path(args.input) if args.input else None
    output_path = Path(args.output) if args.output else None
    return {
        "ok": True,
        "input": str(input_path) if input_path else args.input,
        "output": str(output_path) if output_path else "",
        "message": "脚本工作流已就位，按 SKILL.md 中的步骤补充处理逻辑。",
    }


def main() -> int:
    args = parse_args()
    try:
        result = run(args)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1

    if args.output:
        Path(args.output).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    else:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
`

export function addAgentSkillScript(skillFile: string): string {
  readAgentSkill(skillFile)
  const skillDir = path.dirname(path.resolve(skillFile))
  const scriptsDir = path.join(skillDir, 'scripts')
  fs.mkdirSync(scriptsDir, { recursive: true })
  const script = path.join(scriptsDir, 'main.py')
  assertInside(skillDir, script)
  if (!fs.existsSync(script)) {
    fs.writeFileSync(script, SCRIPT_WORKFLOW_SCAFFOLD, 'utf8')
  }
  return script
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

export async function getAgentMemoryCatalog(projectId?: string | null): Promise<{
  global: AgentMemoryCatalog
  project: AgentMemoryCatalog | null
}> {
  const config = requireConfig()
  const dataDir = resolvedAgentDataDir()
  const memoryDir = resolvedMemoryDir(projectId, dataDir)
  const globalMemoryDir = resolvedMemoryDir(null, dataDir)
  fs.mkdirSync(memoryDir, { recursive: true })
  fs.mkdirSync(globalMemoryDir, { recursive: true })
  const result = await runAgentCli([
    '--workspace', config.workspaceRoot,
    '--data-dir', dataDir,
    '--memory-dir', memoryDir,
    '--global-memory-dir', globalMemoryDir,
    '--memory-catalog', 'all',
    '--json'
  ])
  if (result.code !== 0) throw new Error(result.stderr.trim() || '读取记忆目录失败')
  const payload = JSON.parse(result.stdout || '{}') as Record<string, AgentMemoryCatalog>
  const empty = (scope: 'global' | 'project'): AgentMemoryCatalog => ({
    scope,
    total: 0,
    migrated: false,
    updated: '',
    categories: [],
    entries: []
  })
  return {
    global: payload.global || empty('global'),
    project: payload.project || null
  }
}

export async function migrateAgentMemory(
  scope: 'global' | 'project',
  projectId?: string | null
): Promise<{ ok: boolean; migrated: number; message: string }> {
  if (scope === 'project' && !projectId) {
    return { ok: false, migrated: 0, message: '请先选择一个项目再迁移项目记忆' }
  }
  const config = requireConfig()
  const dataDir = resolvedAgentDataDir()
  const memoryDir = resolvedMemoryDir(projectId, dataDir)
  const globalMemoryDir = resolvedMemoryDir(null, dataDir)
  const result = await runAgentCli([
    '--workspace', config.workspaceRoot,
    '--data-dir', dataDir,
    '--memory-dir', memoryDir,
    '--global-memory-dir', globalMemoryDir,
    '--memory-migrate', scope,
    '--json'
  ])
  if (result.code !== 0) throw new Error(result.stderr.trim() || '迁移记忆失败')
  const payload = JSON.parse(result.stdout || '{}') as Record<string, { migrated?: number }>
  const migrated = Number(payload[scope]?.migrated || 0)
  return {
    ok: true,
    migrated,
    message: migrated
      ? `已迁移 ${migrated} 条记忆条目，目录与总览已重建`
      : '没有可迁移的旧画像，或条目已经存在'
  }
}

type AgentMemoryPatch = Partial<
  Pick<AgentMemoryEntry, 'title' | 'body' | 'category' | 'importance' | 'status' | 'tags' | 'source'>
>

function memoryCommandBase(projectId?: string | null): {
  dataDir: string
  memoryDir: string
  globalMemoryDir: string
  workspaceRoot: string
} {
  const config = requireConfig()
  const dataDir = resolvedAgentDataDir()
  return {
    dataDir,
    memoryDir: resolvedMemoryDir(projectId, dataDir),
    globalMemoryDir: resolvedMemoryDir(null, dataDir),
    workspaceRoot: config.workspaceRoot
  }
}

function withTempJson<T>(payload: unknown, action: (file: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-mem-'))
  const file = path.join(dir, 'payload.json')
  fs.writeFileSync(file, JSON.stringify(payload), 'utf8')
  return action(file).finally(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
}

export async function updateAgentMemoryEntry(
  scope: 'global' | 'project',
  id: string,
  patch: AgentMemoryPatch,
  projectId?: string | null
): Promise<{ ok: boolean; id: string; message: string }> {
  if (scope === 'project' && !projectId) throw new Error('请先选择一个项目再编辑项目记忆')
  const roots = memoryCommandBase(projectId)
  return withTempJson(patch, async (file) => {
    const result = await runAgentCli([
      '--workspace', roots.workspaceRoot,
      '--data-dir', roots.dataDir,
      '--memory-dir', roots.memoryDir,
      '--global-memory-dir', roots.globalMemoryDir,
      '--memory-scope', scope,
      '--memory-update-entry', id,
      '--memory-update-file', file,
      '--json'
    ])
    if (result.code !== 0) throw new Error(result.stderr.trim() || '更新记忆条目失败')
    const payload = JSON.parse(result.stdout || '{}') as { ok?: boolean; id?: string }
    return { ok: Boolean(payload.ok), id: payload.id || id, message: `已更新条目 ${payload.id || id}` }
  })
}

export async function archiveAgentMemoryEntry(
  scope: 'global' | 'project',
  id: string,
  archived: boolean,
  projectId?: string | null
): Promise<{ ok: boolean; id: string; status: string; message: string }> {
  if (scope === 'project' && !projectId) throw new Error('请先选择一个项目再归档项目记忆')
  const roots = memoryCommandBase(projectId)
  const args = [
    '--workspace', roots.workspaceRoot,
    '--data-dir', roots.dataDir,
    '--memory-dir', roots.memoryDir,
    '--global-memory-dir', roots.globalMemoryDir,
    '--memory-scope', scope,
    '--memory-archive-entry', id,
    '--json'
  ]
  if (!archived) args.push('--memory-unarchive')
  const result = await runAgentCli(args)
  if (result.code !== 0) throw new Error(result.stderr.trim() || '归档记忆条目失败')
  const payload = JSON.parse(result.stdout || '{}') as { ok?: boolean; id?: string; status?: string }
  return {
    ok: Boolean(payload.ok),
    id: payload.id || id,
    status: payload.status || (archived ? 'archived' : 'active'),
    message: `${archived ? '已归档' : '已恢复'}条目 ${payload.id || id}`
  }
}

export async function deleteAgentMemoryEntry(
  scope: 'global' | 'project',
  id: string,
  projectId?: string | null
): Promise<{ ok: boolean; id: string; message: string }> {
  if (scope === 'project' && !projectId) throw new Error('请先选择一个项目再删除项目记忆')
  const roots = memoryCommandBase(projectId)
  const result = await runAgentCli([
    '--workspace', roots.workspaceRoot,
    '--data-dir', roots.dataDir,
    '--memory-dir', roots.memoryDir,
    '--global-memory-dir', roots.globalMemoryDir,
    '--memory-scope', scope,
    '--memory-delete-entry', id,
    '--json'
  ])
  if (result.code !== 0) throw new Error(result.stderr.trim() || '删除记忆条目失败')
  const payload = JSON.parse(result.stdout || '{}') as { ok?: boolean; id?: string }
  return { ok: Boolean(payload.ok), id: payload.id || id, message: `已永久删除条目 ${payload.id || id}` }
}

export async function rebuildAgentMemoryProfile(
  scope: 'global' | 'project',
  projectId?: string | null
): Promise<{ ok: boolean; chars: number; message: string }> {
  if (scope === 'project' && !projectId) throw new Error('请先选择一个项目再重建项目画像')
  const roots = memoryCommandBase(projectId)
  const result = await runAgentCli([
    '--workspace', roots.workspaceRoot,
    '--data-dir', roots.dataDir,
    '--memory-dir', roots.memoryDir,
    '--global-memory-dir', roots.globalMemoryDir,
    '--memory-rebuild-profile', scope,
    '--json'
  ])
  if (result.code !== 0) throw new Error(result.stderr.trim() || '重建记忆画像失败')
  const payload = JSON.parse(result.stdout || '{}') as Record<string, { chars?: number }>
  const chars = Number(payload[scope]?.chars || 0)
  return { ok: true, chars, message: `已从条目重建画像（${chars} 字符）` }
}

export function readAgentMemoryEntry(
  scope: 'global' | 'project',
  id: string,
  projectId?: string | null
): string {
  if (scope === 'project' && !projectId) throw new Error('请先选择一个项目再读取项目记忆')
  const roots = memoryCommandBase(projectId)
  const file = path.join(roots.memoryDir, 'entries', `${String(id || '').trim()}.md`)
  assertInside(roots.memoryDir, file)
  if (!fs.existsSync(file)) throw new Error(`未找到记忆条目：${id}`)
  return fs.readFileSync(file, 'utf8')
}

export async function previewAgentMemoryInjection(
  query: string,
  projectId?: string | null
): Promise<{ global?: Record<string, unknown>; project?: Record<string, unknown> }> {
  const roots = memoryCommandBase(projectId)
  const result = await runAgentCli([
    '--workspace', roots.workspaceRoot,
    '--data-dir', roots.dataDir,
    '--memory-dir', roots.memoryDir,
    '--global-memory-dir', roots.globalMemoryDir,
    '--memory-preview', 'all',
    '--memory-preview-query', query || '当前任务',
    '--json'
  ])
  if (result.code !== 0) throw new Error(result.stderr.trim() || '读取注入预览失败')
  return JSON.parse(result.stdout || '{}') as { global?: Record<string, unknown>; project?: Record<string, unknown> }
}

export async function applyAgentMemoryBatch(
  scope: 'global' | 'project',
  operations: unknown,
  projectId?: string | null
): Promise<{ ok: boolean; created: string[]; updated: string[]; archived: string[]; superseded: string[]; message: string }> {
  if (scope === 'project' && !projectId) throw new Error('请先选择一个项目再写入项目记忆批次')
  const roots = memoryCommandBase(projectId)
  return withTempJson({ operations }, async (file) => {
    const result = await runAgentCli([
      '--workspace', roots.workspaceRoot,
      '--data-dir', roots.dataDir,
      '--memory-dir', roots.memoryDir,
      '--global-memory-dir', roots.globalMemoryDir,
      '--memory-scope', scope,
      '--memory-apply-batch', file,
      '--json'
    ])
    if (result.code !== 0) throw new Error(result.stderr.trim() || '写入记忆批次失败')
    const payload = JSON.parse(result.stdout || '{}') as {
      ok?: boolean
      created?: string[]
      updated?: string[]
      archived?: string[]
      superseded?: string[]
    }
    return {
      ok: Boolean(payload.ok),
      created: payload.created || [],
      updated: payload.updated || [],
      archived: payload.archived || [],
      superseded: payload.superseded || [],
      message: `批次完成：新增 ${(payload.created || []).length} · 更新 ${(payload.updated || []).length} · 归档 ${(payload.archived || []).length}`
    }
  })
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
  const catalog = await getAgentMemoryCatalog(projectId)
  const current = scope === 'global' ? catalog.global : catalog.project
  const batch = await requestMemoryBatch(active, {
    scope,
    profile: existing,
    entries: (current?.entries || []).map((entry) => ({
      id: entry.id,
      title: entry.title,
      body: entry.body,
      source: entry.source
    })),
    samples
  })
  if (!batch.ok) return { ok: false, message: batch.message }
  try {
    const applied = await applyAgentMemoryBatch(scope, batch.operations, projectId)
    return {
      ok: applied.ok,
      message: applied.ok
        ? `已从 ${items.length} 条溯源整理${scope === 'global' ? '全局' : '项目'}记忆：${applied.message}`
        : applied.message
    }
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
