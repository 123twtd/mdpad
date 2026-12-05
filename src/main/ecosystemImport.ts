import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentMcpServer, AgentTeamMember, EcosystemSource } from '../shared/types'

/**
 * 兼容并导入主流 Agent 工具的技能、MCP 与智能体配置：
 * - Codex (`~/.codex/config.toml` `[mcp_servers.*]` / `[agents.*]` / `skills/`)
 * - Claude Code (`~/.claude.json`, `.mcp.json`, `~/.claude/skills/`, `~/.claude/agents/*.md`)
 * - Cursor (`~/.cursor/mcp.json`, `~/.cursor/skills/`)
 * - 豆包 / Trae (`skill.json`, `mcp.json`, agents JSON)
 * - DeepSeek Harness (`SKILL.md` / `skill.json`, `mcp.json`, `agents/*.md` 或 JSON)
 */

function stripQuotes(text: string): string {
  const s = text.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1)
  }
  return s
}

function splitTopLevelCommas(raw: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  let depth = 0
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (quote) {
      cur += ch
      if (ch === '\\' && i + 1 < raw.length) {
        cur += raw[i + 1]
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '[' || ch === '{') depth += 1
    else if (ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

function parseTomlValue(raw: string): unknown {
  const s = raw.trim()
  if (!s) return ''
  if (s === 'true') return true
  if (s === 'false') return false
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s)
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"')
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    return splitTopLevelCommas(s.slice(1, -1)).map((item) => parseTomlValue(item))
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const obj: Record<string, unknown> = {}
    for (const pair of splitTopLevelCommas(s.slice(1, -1))) {
      const eq = pair.indexOf('=')
      if (eq > 0) {
        const k = stripQuotes(pair.slice(0, eq))
        const v = parseTomlValue(pair.slice(eq + 1))
        obj[k] = v
      }
    }
    return obj
  }
  return s
}

function stripTomlComment(line: string): string {
  let quote: string | null = null
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#') return line.slice(0, i)
  }
  return line
}

function splitSectionKeys(header: string): string[] {
  const keys: string[] = []
  let cur = ''
  let quote: string | null = null
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i]
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '.') {
      if (cur.trim()) keys.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) keys.push(cur.trim())
  return keys
}

export function parseSimpleToml(rawText: string): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  let current = root
  const lines = rawText.replace(/\r\n/g, '\n').split('\n')

  for (let i = 0; i < lines.length; i += 1) {
    const cleaned = stripTomlComment(lines[i]).trim()
    if (!cleaned) continue
    if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
      const header = cleaned.replace(/^\[+|\]+$/g, '').trim()
      const parts = splitSectionKeys(header)
      let target = root
      for (const key of parts) {
        if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) {
          target[key] = {}
        }
        target = target[key] as Record<string, unknown>
      }
      current = target
      continue
    }
    const eq = cleaned.indexOf('=')
    if (eq <= 0) continue
    const key = stripQuotes(cleaned.slice(0, eq))
    let valText = cleaned.slice(eq + 1).trim()
    // 多行数组或大括号拼接
    while (
      i + 1 < lines.length &&
      ((valText.startsWith('[') && !valText.endsWith(']')) ||
        (valText.startsWith('{') && !valText.endsWith('}')))
    ) {
      i += 1
      const nextPart = stripTomlComment(lines[i]).trim()
      if (nextPart) valText += ' ' + nextPart
    }
    current[key] = parseTomlValue(valText)
  }
  return root
}

function envRecordToText(env: unknown): string {
  if (!env) return ''
  if (typeof env === 'string') return env.trim()
  if (typeof env === 'object' && !Array.isArray(env)) {
    return Object.entries(env as Record<string, unknown>)
      .map(([k, v]) => `${k}=${String(v ?? '')}`)
      .join('\n')
  }
  return ''
}

function argsToText(args: unknown): string {
  if (Array.isArray(args)) return args.map((item) => String(item ?? '')).filter(Boolean).join(' ')
  if (typeof args === 'string') return args.trim()
  return ''
}

function toMcpServer(name: string, spec: Record<string, unknown>, idx: number): AgentMcpServer | null {
  const command = String(spec.command || '').trim()
  if (!command) return null
  const enabled = spec.disabled === true ? false : spec.enabled !== false
  return {
    id: `mcp-imp-${Date.now().toString(36)}-${idx}`,
    name: String(spec.name || name || `MCP ${idx + 1}`).trim(),
    command,
    args: argsToText(spec.args),
    env: envRecordToText(spec.env),
    enabled
  }
}

export function parseMcpConfigText(rawText: string): AgentMcpServer[] {
  const text = rawText.trim()
  if (!text) return []

  // 先尝试 JSON（Claude / Cursor / 豆包 / DeepSeek / MdPad），失败则回落为 TOML
  if (text.startsWith('{') || text.startsWith('[')) {
    let parsed: unknown = null
    let isJson = false
    try {
      parsed = JSON.parse(text) as unknown
      isJson = true
    } catch {
      isJson = false
    }
    if (isJson) {
      const out: AgentMcpServer[] = []
      if (Array.isArray(parsed)) {
        parsed.forEach((item, idx) => {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>
            const server = toMcpServer(String(rec.name || rec.id || `server-${idx + 1}`), rec, idx)
            if (server) out.push(server)
          }
        })
        return out
      }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>
        const mcpNested = obj.mcp && typeof obj.mcp === 'object' ? (obj.mcp as Record<string, unknown>) : null
        const candidates = obj.mcpServers || obj.mcp_servers || mcpNested?.servers || obj.servers
        if (Array.isArray(candidates)) {
          candidates.forEach((item, idx) => {
            if (item && typeof item === 'object') {
              const rec = item as Record<string, unknown>
              const server = toMcpServer(String(rec.name || rec.id || `server-${idx + 1}`), rec, idx)
              if (server) out.push(server)
            }
          })
          return out
        }
        if (candidates && typeof candidates === 'object') {
          Object.entries(candidates as Record<string, unknown>).forEach(([name, val], idx) => {
            if (val && typeof val === 'object') {
              const server = toMcpServer(name, val as Record<string, unknown>, idx)
              if (server) out.push(server)
            }
          })
          return out
        }
        // 可能是单个服务器对象或 name -> config map
        if (typeof obj.command === 'string') {
          const one = toMcpServer(String(obj.name || 'imported-mcp'), obj, 0)
          return one ? [one] : []
        }
        Object.entries(obj).forEach(([name, val], idx) => {
          if (val && typeof val === 'object') {
            const server = toMcpServer(name, val as Record<string, unknown>, idx)
            if (server) out.push(server)
          }
        })
        return out
      }
      return []
    }
  }

  // TOML（Codex config.toml: [mcp_servers.*]）
  const toml = parseSimpleToml(text)
  const serversMap = (toml.mcp_servers || toml.mcpServers) as Record<string, unknown> | undefined
  if (!serversMap || typeof serversMap !== 'object') return []
  const out: AgentMcpServer[] = []
  Object.entries(serversMap).forEach(([name, val], idx) => {
    if (val && typeof val === 'object') {
      const server = toMcpServer(name, val as Record<string, unknown>, idx)
      if (server) out.push(server)
    }
  })
  return out
}

function parseFrontmatterMarkdown(raw: string): { meta: Record<string, unknown>; body: string } {
  const norm = raw.replace(/\r\n/g, '\n')
  if (!norm.startsWith('---\n')) return { meta: {}, body: norm.trim() }
  const end = norm.indexOf('\n---', 4)
  if (end === -1) return { meta: {}, body: norm.trim() }
  const yamlBlock = norm.slice(4, end)
  const body = norm.slice(end + 4).trim()
  const meta: Record<string, unknown> = {}
  for (const line of yamlBlock.split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    const val = line.slice(colon + 1).trim()
    if (val.startsWith('[') && val.endsWith(']')) {
      meta[key] = val
        .slice(1, -1)
        .split(',')
        .map((s) => stripQuotes(s))
        .filter(Boolean)
    } else {
      meta[key] = stripQuotes(val)
    }
  }
  return { meta, body }
}

const TOOL_NAME_MAP: Record<string, string> = {
  read: 'fs_read',
  read_file: 'fs_read',
  write: 'fs_write',
  write_file: 'fs_write',
  edit: 'fs_edit',
  replace_file_content: 'fs_edit',
  grep: 'fs_search',
  grep_search: 'fs_search',
  glob: 'fs_list',
  ls: 'fs_list',
  bash: 'shell_run',
  shell: 'shell_run',
  websearch: 'web_search',
  web_search: 'web_search',
  webfetch: 'web_fetch',
  web_fetch: 'web_fetch'
}

function mapToolsList(rawTools: unknown): string[] {
  let list: string[] = []
  if (Array.isArray(rawTools)) list = rawTools.map((x) => String(x || '').trim()).filter(Boolean)
  else if (typeof rawTools === 'string') list = rawTools.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
  const mapped = list.map((name) => TOOL_NAME_MAP[name.toLowerCase()] || name)
  return mapped.length ? [...new Set(mapped)] : ['fs_list', 'fs_read', 'fs_search']
}

function toTeamMember(key: string, spec: Record<string, unknown>, fallbackPrompt = ''): AgentTeamMember {
  const id = String(spec.id || key || 'agent')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'agent'
  const rawSteps = Number(spec.maxSteps ?? spec.max_steps ?? 8)
  return {
    id,
    name: String(spec.name || spec.title || key || id).trim(),
    description: String(spec.description || spec.role || spec.summary || '').trim(),
    systemPrompt: String(
      spec.systemPrompt || spec.system_prompt || spec.developer_instructions || spec.instructions || spec.prompt || fallbackPrompt
    ).trim(),
    tools: mapToolsList(spec.tools || spec.allowed_tools),
    maxSteps: Number.isFinite(rawSteps) ? Math.min(16, Math.max(1, Math.round(rawSteps))) : 8,
    enabled: spec.enabled !== false,
    ...(typeof spec.modelKey === 'string' && spec.modelKey ? { modelKey: spec.modelKey } : {})
  }
}

export function parseTeamConfigText(rawText: string, fileNameHint = 'agent'): AgentTeamMember[] {
  const text = rawText.trim()
  if (!text) return []

  if (text.startsWith('{') || text.startsWith('[')) {
    let parsed: unknown = null
    let isJson = false
    try {
      parsed = JSON.parse(text) as unknown
      isJson = true
    } catch {
      isJson = false
    }
    if (isJson) {
      if (Array.isArray(parsed)) {
        return parsed
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
          .map((rec, idx) => toTeamMember(String(rec.id || rec.name || `agent-${idx + 1}`), rec))
      }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>
        const arr = obj.teamMembers || obj.agents || obj.members || obj.bots
        if (Array.isArray(arr)) {
          return arr
            .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
            .map((rec, idx) => toTeamMember(String(rec.id || rec.name || `agent-${idx + 1}`), rec))
        }
        if (obj.agents && typeof obj.agents === 'object' && !Array.isArray(obj.agents)) {
          return Object.entries(obj.agents as Record<string, unknown>)
            .filter(([, v]) => v && typeof v === 'object')
            .map(([k, v]) => toTeamMember(k, v as Record<string, unknown>))
        }
        if (obj.name || obj.systemPrompt || obj.system_prompt || obj.prompt || obj.instructions) {
          return [toTeamMember(String(obj.id || obj.name || fileNameHint), obj)]
        }
        return Object.entries(obj)
          .filter(([, v]) => v && typeof v === 'object')
          .map(([k, v]) => toTeamMember(k, v as Record<string, unknown>))
      }
      return []
    }
  }

  // Claude / Cursor / DeepSeek Harness `.md` agent file (YAML frontmatter + prompt body)
  if (text.startsWith('---') || /^#\s+/m.test(text)) {
    const { meta, body } = parseFrontmatterMarkdown(text)
    const fallbackId = path.basename(fileNameHint, path.extname(fileNameHint)) || 'agent'
    return [toTeamMember(String(meta.id || meta.name || fallbackId), meta, body)]
  }

  // Codex TOML ([agents.*] / [profiles.*])
  const toml = parseSimpleToml(text)
  const sections = (toml.agents || toml.profiles) as Record<string, unknown> | undefined
  if (sections && typeof sections === 'object') {
    return Object.entries(sections)
      .filter(([, v]) => v && typeof v === 'object')
      .map(([k, v]) => toTeamMember(k, v as Record<string, unknown>))
  }
  return []
}

function copyDirOrConvertSkill(src: string, targetRoot: string): string | null {
  const stat = fs.statSync(src)
  if (stat.isFile()) {
    const base = path.basename(src)
    if (/\.md$/i.test(base) && !/^readme\.md$/i.test(base)) {
      const dest = path.join(targetRoot, base)
      fs.copyFileSync(src, dest)
      return path.basename(base, path.extname(base))
    }
    if (/\.json$/i.test(base)) {
      const raw = JSON.parse(fs.readFileSync(src, 'utf8')) as Record<string, unknown>
      const name = String(raw.name || raw.title || path.basename(src, '.json')).trim()
      const desc = String(raw.description || '').trim()
      const body = String(raw.instructions || raw.prompt || raw.systemPrompt || raw.content || '').trim()
      const folderName = name.replace(/[<>:"/\\|?*\s]+/g, '-').slice(0, 50) || 'skill'
      const dir = path.join(targetRoot, folderName)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${desc || '从外部工具导入的技能'}\n---\n\n${body || '（由外部技能配置导入）'}\n`,
        'utf8'
      )
      return name
    }
    return null
  }

  if (!stat.isDirectory()) return null
  const skillMd = path.join(src, 'SKILL.md')
  const skillJson = path.join(src, 'skill.json')
  const manifestJson = path.join(src, 'manifest.json')
  if (fs.existsSync(skillMd)) {
    const dest = path.join(targetRoot, path.basename(src))
    fs.cpSync(src, dest, { recursive: true, force: true })
    return path.basename(src)
  }
  const jsonFile = fs.existsSync(skillJson) ? skillJson : fs.existsSync(manifestJson) ? manifestJson : ''
  if (jsonFile) {
    const dest = path.join(targetRoot, path.basename(src))
    fs.cpSync(src, dest, { recursive: true, force: true })
    const raw = JSON.parse(fs.readFileSync(jsonFile, 'utf8')) as Record<string, unknown>
    const name = String(raw.name || raw.title || path.basename(src)).trim()
    const desc = String(raw.description || '').trim()
    const body = String(raw.instructions || raw.prompt || raw.systemPrompt || raw.content || '').trim()
    fs.writeFileSync(
      path.join(dest, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${desc || '从外部技能包导入'}\n---\n\n${body || '请参考同目录脚本或资源执行任务。'}\n`,
      'utf8'
    )
    return name
  }
  return null
}

export function importEcosystemSkillsFromPath(sourcePath: string, targetSkillsRoot: string): { count: number; names: string[] } {
  const src = path.resolve(sourcePath)
  if (!fs.existsSync(src)) throw new Error(`路径不存在：${src}`)
  fs.mkdirSync(targetSkillsRoot, { recursive: true })

  const names: string[] = []
  const direct = copyDirOrConvertSkill(src, targetSkillsRoot)
  if (direct) {
    return { count: 1, names: [direct] }
  }
  if (fs.statSync(src).isDirectory()) {
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const child = path.join(src, entry.name)
      try {
        const imported = copyDirOrConvertSkill(child, targetSkillsRoot)
        if (imported) names.push(imported)
      } catch {
        /* 跳过单个损坏子项 */
      }
    }
  }
  return { count: names.length, names }
}

export function importEcosystemMcpFromPath(sourcePath: string): AgentMcpServer[] {
  const resolved = path.resolve(sourcePath)
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`找不到配置文件：${resolved}`)
  }
  return parseMcpConfigText(fs.readFileSync(resolved, 'utf8'))
}

export function importEcosystemTeamFromPath(sourcePath: string): AgentTeamMember[] {
  const resolved = path.resolve(sourcePath)
  if (!fs.existsSync(resolved)) throw new Error(`路径不存在：${resolved}`)
  const stat = fs.statSync(resolved)
  if (stat.isFile()) {
    return parseTeamConfigText(fs.readFileSync(resolved, 'utf8'), path.basename(resolved))
  }
  const members: AgentTeamMember[] = []
  for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(md|json|toml)$/i.test(entry.name)) continue
    try {
      members.push(...parseTeamConfigText(fs.readFileSync(path.join(resolved, entry.name), 'utf8'), entry.name))
    } catch {
      /* 忽略无法解析的单文件 */
    }
  }
  return members
}

function isImportableSkillEntry(entryPath: string, entry: fs.Dirent): boolean {
  if (entry.isFile()) {
    if (/^readme\.md$/i.test(entry.name)) return false
    return /\.(md|json)$/i.test(entry.name)
  }
  if (!entry.isDirectory()) return false
  return ['SKILL.md', 'skill.json', 'manifest.json'].some((name) => fs.existsSync(path.join(entryPath, name)))
}

/**
 * 按真正可导入的条目计数，而不是数目录里的所有子项。
 * 否则 README、缓存目录、点文件会把「已发现 N 个技能」撑大，
 * 与导入后实际落盘的技能数不一致。
 */
function countImportableSkills(dir: string): number {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith('.') && isImportableSkillEntry(path.join(dir, entry.name), entry))
      .length
  } catch {
    return 0
  }
}

export function discoverEcosystemSources(homeDir = os.homedir()): EcosystemSource[] {
  const sources: EcosystemSource[] = []
  const checkSkillsDir = (ecosystem: string, label: string, relPartsList: string[][]): void => {
    for (const relParts of relPartsList) {
      const target = path.join(homeDir, ...relParts)
      if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) continue
      const countHint = countImportableSkills(target)
      if (countHint > 0) {
        sources.push({ kind: 'skills', ecosystem, label, path: target, countHint })
        return
      }
    }
  }
  const checkFile = (kind: 'mcp' | 'team', ecosystem: string, label: string, relParts: string[]): void => {
    const target = path.join(homeDir, ...relParts)
    if (!fs.existsSync(target)) return
    sources.push({ kind, ecosystem, label, path: target })
  }

  checkSkillsDir('codex', 'Codex 技能目录', [['.codex', 'skills']])
  checkSkillsDir('agents', '通用 Agents 技能目录', [['.agents', 'skills']])
  checkSkillsDir('claude', 'Claude Code 技能目录', [['.claude', 'skills']])
  checkSkillsDir('cursor', 'Cursor 技能目录', [['.cursor', 'skills'], ['.cursor', 'skills-cursor']])
  checkSkillsDir('deepseek', 'DeepSeek Harness 技能', [['.deepseek', 'skills']])
  checkSkillsDir('doubao', '豆包 / Trae 技能', [['.doubao', 'skills']])
  checkSkillsDir('trae', 'Trae 技能目录', [['.trae', 'skills']])

  checkFile('mcp', 'codex', 'Codex config.toml', ['.codex', 'config.toml'])
  checkFile('mcp', 'claude', 'Claude Code (.claude.json)', ['.claude.json'])
  checkFile('mcp', 'cursor', 'Cursor (mcp.json)', ['.cursor', 'mcp.json'])
  checkFile('mcp', 'deepseek', 'DeepSeek Harness (mcp.json)', ['.deepseek', 'mcp.json'])
  checkFile('mcp', 'doubao', '豆包 (mcp.json)', ['.doubao', 'mcp.json'])
  checkFile('mcp', 'trae', 'Trae (mcp.json)', ['.trae', 'mcp.json'])

  checkFile('team', 'codex', 'Codex 智能体 (config.toml)', ['.codex', 'config.toml'])
  checkFile('team', 'codex', 'Codex Agents 目录', ['.codex', 'agents'])
  checkFile('team', 'claude', 'Claude Agents 目录', ['.claude', 'agents'])
  checkFile('team', 'deepseek', 'DeepSeek Agents 目录', ['.deepseek', 'agents'])
  checkFile('team', 'doubao', '豆包 Agents 目录', ['.doubao', 'agents'])

  return sources
}
