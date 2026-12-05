import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readJsonFile, writeJsonFile } from './jsonStore'
import { lookupModelSpec } from '../shared/modelSpecs'
import type { AgentConfig, AgentModelProfile } from '../shared/types'

/**
 * Pi RPC 运行层（实验）：
 * - Pi 作为“代码对话内核”，不是 MdPad kernel 的替代品；
 * - 模型配置由 MdPad 的 profile 生成到临时 agent-dir；
 * - 事件转译成 MdPad 现有的 model_delta / tool_call / tool_result / result；
 * - 每个对话一个 Pi session id，按轮重启进程但保留会话 JSONL。
 *
 * 限制（当前 MVP）：
 * - 使用 Pi 原生工具；MdPad 的 doc_* / office / ui_* 工具尚未桥接；
 * - 不接管 Pi 的审批；运行在子进程 + 受限 cwd 中；
 * - extension UI 请求未实现，遇到会返回错误而不是静默挂起。
 */

const PI_MCP_SERVER = String.raw`
const fs = require('fs');
const path = require('path');
const root = path.resolve(process.env.MDPAD_WORKSPACE || process.cwd());
const allowWrite = process.env.MDPAD_ALLOW_WRITE === '1';
const sensitive = new Set(['.env', '.npmrc', '.pypirc', '.netrc', '.git-credentials', 'id_rsa', 'id_ed25519', 'credentials', 'secrets']);
const sensitiveDirs = new Set(['.git', '.aoci', '.ssh', '.aws', '.gnupg', '.kube', '.azure']);
function inside(target) {
  const resolved = path.resolve(target);
  return resolved === root || resolved.startsWith(root + path.sep);
}
function resolve(raw) {
  const target = path.resolve(root, String(raw || '.'));
  if (!inside(target)) throw new Error('path out of workspace: ' + target);
  const rel = path.relative(root, target);
  const parts = rel.split(/[\\/]/).filter(Boolean);
  if (parts.some((part) => sensitiveDirs.has(part.toLowerCase()))) throw new Error('sensitive directory is blocked');
  if (sensitive.has(path.basename(target).toLowerCase())) throw new Error('sensitive file is blocked');
  return target;
}
function readText(file, startLine, maxLines) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error('not a file: ' + file);
  if (stat.size > 25 * 1024 * 1024) throw new Error('file too large');
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) throw new Error('binary file is not readable');
  const lines = buf.toString('utf8').split(/\r?\n/);
  const start = Math.max(1, Number(startLine) || 1);
  const count = Math.max(1, Math.min(1000, Number(maxLines) || 200));
  return lines.slice(start - 1, start - 1 + count).map((line, index) => String(start + index).padStart(5) + ' | ' + line).join('\n');
}
function listDir(raw, depth) {
  const dir = resolve(raw);
  const maxDepth = Math.max(1, Math.min(3, Number(depth) || 1));
  const out = [];
  function walk(current, level, prefix) {
    const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    for (const entry of entries) {
      if (out.length >= 300) { out.push('...truncated'); return; }
      const full = path.join(current, entry.name);
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      let visible = true;
      try { resolve(full); } catch { visible = false; }
      if (!visible) continue;
      out.push(rel + (entry.isDirectory() ? '/' : ''));
      if (entry.isDirectory() && level < maxDepth) walk(full, level + 1, rel);
    }
  }
  walk(dir, 1, '');
  return out.join('\n') || '(empty)';
}
function search(raw, query, glob, maxResults) {
  const dir = resolve(raw);
  const needle = String(query || '');
  if (!needle) throw new Error('query is empty');
  const pattern = String(glob || '*');
  const limit = Math.max(1, Math.min(200, Number(maxResults) || 50));
  const out = [];
  function match(name) {
    if (pattern === '*') return true;
    const regex = new RegExp('^' + pattern.replace(/[.+^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
    return regex.test(name);
  }
  function walk(current) {
    if (out.length >= limit) return;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (out.length >= limit) return;
      const full = path.join(current, entry.name);
      try { resolve(full); } catch { continue; }
      if (entry.isDirectory()) { walk(full); continue; }
      if (!match(entry.name)) continue;
      let text = '';
      try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && out.length < limit; i += 1) {
        if (lines[i].toLowerCase().includes(needle.toLowerCase())) {
          out.push(path.relative(root, full).replace(/\\/g, '/') + ':' + (i + 1) + ': ' + lines[i].trim().slice(0, 300));
        }
      }
    }
  }
  if (fs.statSync(dir).isFile()) {
    const lines = fs.readFileSync(dir, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length && out.length < limit; i += 1) if (lines[i].toLowerCase().includes(needle.toLowerCase())) out.push(path.relative(root, dir).replace(/\\/g, '/') + ':' + (i + 1) + ': ' + lines[i].trim().slice(0, 300));
  } else walk(dir);
  return out.join('\n') || '(no matches)';
}
function writeFile(raw, content, overwrite) {
  if (!allowWrite) throw new Error('write is disabled by MdPad permission');
  const file = resolve(raw);
  if (fs.existsSync(file) && !overwrite) throw new Error('file exists; pass overwrite=true');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.mdpad-' + process.pid + '.tmp';
  fs.writeFileSync(temp, String(content || ''), 'utf8');
  fs.renameSync(temp, file);
  return 'written: ' + path.relative(root, file).replace(/\\/g, '/');
}
function editFile(raw, oldText, newText, replaceAll) {
  if (!allowWrite) throw new Error('write is disabled by MdPad permission');
  const file = resolve(raw);
  const original = fs.readFileSync(file, 'utf8');
  const oldValue = String(oldText || '');
  if (!oldValue) throw new Error('old_text is empty');
  const count = original.split(oldValue).length - 1;
  if (!count) throw new Error('old_text not found');
  if (count > 1 && !replaceAll) throw new Error('old_text occurs ' + count + ' times');
  const next = replaceAll ? original.split(oldValue).join(String(newText || '')) : original.replace(oldValue, String(newText || ''));
  writeFile(raw, next, true);
  return 'edited: ' + path.relative(root, file).replace(/\\/g, '/');
}
const tools = [
  { name: 'read', description: 'Read a UTF-8 text file in the MdPad workspace, with line numbers.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, max_lines: { type: 'integer' } }, required: ['path'] }, handler: (args) => readText(resolve(args.path), args.start_line, args.max_lines) },
  { name: 'list', description: 'List files and directories in the MdPad workspace.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, depth: { type: 'integer' } }, required: [] }, handler: (args) => listDir(args.path, args.depth) },
  { name: 'search', description: 'Search text files in the MdPad workspace.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, query: { type: 'string' }, glob: { type: 'string' }, max_results: { type: 'integer' } }, required: ['query'] }, handler: (args) => search(args.path, args.query, args.glob, args.max_results) }
];
if (allowWrite) {
  tools.push({ name: 'write', description: 'Write a text file in the MdPad workspace.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' }, overwrite: { type: 'boolean' } }, required: ['path', 'content'] }, handler: (args) => writeFile(args.path, args.content, args.overwrite === true) });
  tools.push({ name: 'edit', description: 'Replace exact text in an existing workspace file.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_text', 'new_text'] }, handler: (args) => editFile(args.path, args.old_text, args.new_text, args.replace_all === true) });
}
function send(value) { process.stdout.write(JSON.stringify(value) + '\n'); }
function result(id, value) { send({ jsonrpc: '2.0', id: id, result: value }); }
function error(id, message) { send({ jsonrpc: '2.0', id: id, error: { code: -32000, message: String(message) } }); }
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\n');
  while (index >= 0) {
    const line = buffer.slice(0, index).replace(/\r$/, '');
    buffer = buffer.slice(index + 1);
    if (line.trim()) {
      let message;
      try { message = JSON.parse(line); } catch { index = buffer.indexOf('\n'); continue; }
      const id = message.id;
      const method = message.method;
      if (method === 'initialize') {
        result(id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mdpad-workspace', version: '1.0.0' } });
      } else if (method === 'notifications/initialized' || method === 'initialized') {
        // notification
      } else if (method === 'ping') {
        result(id, {});
      } else if (method === 'tools/list') {
        result(id, { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) });
      } else if (method === 'tools/call') {
        const name = message.params && message.params.name;
        const args = (message.params && message.params.arguments) || {};
        const tool = tools.find((item) => item.name === name);
        if (!tool) { result(id, { content: [{ type: 'text', text: 'unknown tool: ' + name }], isError: true }); }
        else {
          try { result(id, { content: [{ type: 'text', text: String(tool.handler(args)) }] }); }
          catch (err) { result(id, { content: [{ type: 'text', text: String(err && err.message ? err.message : err) }], isError: true }); }
        }
      } else if (id !== undefined) {
        error(id, 'unsupported method: ' + method);
      }
    }
    index = buffer.indexOf('\n');
  }
});
`;

export interface PiRuntimeOptions {
  task: string
  doc?: string
  conversationId: string
  workspace: string
  dataDir: string
  profile: AgentModelProfile
  config: AgentConfig
  /** MdPad 技能目录/文件，作为 Pi --skill 注入 */
  skillPaths?: string[]
  /** 专家/团队身份提示，追加到 Pi 系统提示 */
  extraSystemPrompt?: string
  send: (channel: 'agent:event' | 'agent:log' | 'agent:exit', payload: unknown) => void
  onSession?: (sessionId: string) => void
}

export interface PiRuntimeHandle {
  child: ChildProcessWithoutNullStreams
  cancel: () => void
}

function piCommand(): string {
  if (process.platform !== 'win32') return 'pi'
  return 'pi.cmd'
}

function whichPi(): string | null {
  try {
    const result = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['pi'], {
      encoding: 'utf8',
      timeout: 4_000,
      windowsHide: true
    })
    if (result.status !== 0) return null
    const lines = String(result.stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    if (process.platform === 'win32') {
      return lines.find((line) => line.toLowerCase().endsWith('.cmd')) || lines[0] || null
    }
    return lines[0] || null
  } catch {
    return null
  }
}

export function piAvailable(): boolean {
  return Boolean(whichPi())
}

/** 收集 MdPad 技能入口，交给 Pi 的 --skill；启用的 skill 名在 enabled 里时只注入它们。 */
export function collectPiSkillPaths(workspace: string, dataDir: string, enabled: string[]): string[] {
  const roots = [path.join(workspace, 'skills'), path.join(dataDir, 'skills')]
  const wanted = new Set(enabled.map((item) => item.trim()).filter(Boolean))
  const output: string[] = []
  const seen = new Set<string>()
  for (const root of roots) {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(root, entry.name)
      const name = entry.isDirectory() ? entry.name : entry.name.replace(/\.md$/i, '')
      if (wanted.size && !wanted.has(name)) continue
      if (entry.isDirectory()) {
        if (!fs.existsSync(path.join(full, 'SKILL.md'))) continue
      } else if (!entry.name.toLowerCase().endsWith('.md')) {
        continue
      }
      if (!seen.has(full)) {
        seen.add(full)
        output.push(full)
      }
    }
  }
  return output
}

function ensurePiAgentDir(dataDir: string, profile: AgentModelProfile): string {
  const dir = path.join(dataDir, 'pi-agent')
  fs.mkdirSync(dir, { recursive: true })
  const vendor = (profile.vendor || '').toLowerCase()
  const api =
    vendor === 'anthropic' ? 'anthropic-messages'
      : vendor === 'gemini' ? 'google-generative-ai'
        : 'openai-completions'
  const spec = lookupModelSpec(vendor, profile.model)
  const models = {
    $schema: 'https://pi.dev/schemas/models.schema.json',
    providers: {
      mdpad: {
        name: 'MdPad',
        baseUrl: profile.baseUrl.trim(),
        api,
        apiKey: '$MDPAD_PI_API_KEY',
        models: [
          {
            id: profile.model.trim(),
            name: profile.model.trim(),
            contextWindow: spec.model === '*' ? 64_000 : spec.contextWindow,
            maxTokens: spec.model === '*' ? 8_192 : spec.maxOutput,
            input: profile.vision ? ['text', 'image'] : ['text'],
            reasoning: (profile.reasoningEffort || 0) > 0
          }
        ]
      }
    }
  }
  writeJsonFile(path.join(dir, 'models.json'), models)
  return dir
}

const PI_PROFESSIONAL_APPENDIX = [
  'You are running inside MdPad. Keep the same professional standards as the MdPad kernel:',
  '- Identify task type and deliverable first. For complex work, restate goal, scope and acceptance briefly.',
  '- Ground every claim in evidence: file paths/line numbers, command exit codes, links and dates. Do not invent.',
  '- Make the smallest change that solves the current problem. Read call sites before editing; do not refactor unrelated code.',
  '- Verify: run relevant tests/build for code, check structure/links/terms for documents, reopen generated Office files when possible. State what could not be verified.',
  '- Order work: confirm irreversible/out-of-scope actions; parallelize read-only work, serialize writes; one clear completion criterion per step.',
  '- Workflows: code = reproduce → minimal root cause → edit → test → diff summary; docs = audience/purpose → outline → rewrite → consistency; office = source/target first, prefer new files, read back; research = cross-check sources and separate fact from inference; UI = read state → one action → verify.',
  '- Final answer: concise Chinese, conclusion first, file paths when relevant, no large pasted source.'
].join('\n')

function writePiMcpConfig(agentDir: string, dataDir: string, workspace: string, allowWrite: boolean): void {
  const script = path.join(dataDir, 'pi-mdpad-mcp.cjs')
  fs.writeFileSync(script, PI_MCP_SERVER, 'utf8')
  writeJsonFile(path.join(agentDir, 'mcp.json'), {
    $schema: 'https://pi.dev/schemas/mcp.schema.json',
    mcpServers: {
      mdpad: {
        command: process.execPath,
        args: [script],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          MDPAD_WORKSPACE: workspace,
          MDPAD_ALLOW_WRITE: allowWrite ? '1' : '0'
        },
        description: 'MdPad workspace file tools (read/list/search/write/edit)'
      }
    }
  })
}

function promptText(task: string, doc?: string): string {
  const body = task.trim()
  if (!doc?.trim()) return body
  return `${body}\n\n<current_document>\n${doc.trim()}\n</current_document>`
}

function flattenContent(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value
    .map((block) => {
      if (typeof block === 'string') return block
      if (!block || typeof block !== 'object') return ''
      const record = block as Record<string, unknown>
      if (typeof record.text === 'string') return record.text
      return ''
    })
    .filter(Boolean)
    .join('')
}

function readPiUsage(usage: unknown): { prompt_tokens: number; completion_tokens: number; total_tokens: number; cached_tokens: number; cache_hit_rate: number } | null {
  if (!usage || typeof usage !== 'object') return null
  const record = usage as Record<string, unknown>
  const number = (key: string): number => {
    const value = Number(record[key])
    return Number.isFinite(value) ? value : 0
  }
  const input = number('input')
  const cacheRead = number('cacheRead')
  const cacheWrite = number('cacheWrite')
  const output = number('output')
  const total = number('totalTokens') || input + output
  const prompt = input + cacheRead + cacheWrite
  if (!prompt && !output && !total) return null
  return {
    prompt_tokens: prompt,
    completion_tokens: output,
    total_tokens: total,
    cached_tokens: cacheRead,
    cache_hit_rate: prompt ? cacheRead / prompt : 0
  }
}

export function startPiRun(options: PiRuntimeOptions): PiRuntimeHandle {
  const { task, doc, conversationId, workspace, dataDir, profile, config, send } = options
  const pi = whichPi()
  if (!pi) {
    send('agent:event', {
      event: 'result',
      conversationId,
      ok: false,
      final_text: '找不到 Pi CLI：请先安装 pi，并确认它在 PATH 中；或在 AI 工作台切回 MdPad 内核。',
      steps: 0,
      duration_s: 0,
      usage: null,
      session: null,
      plan: null,
      stopped_reason: 'pi_missing'
    })
    send('agent:exit', { conversationId, code: 1, reason: 'pi_missing' })
    throw new Error('找不到 Pi CLI')
  }

  const agentDir = ensurePiAgentDir(dataDir, profile)
  writePiMcpConfig(agentDir, dataDir, workspace, Boolean(config.allowWrite))
  const sessionDir = path.join(dataDir, 'pi-sessions')
  fs.mkdirSync(sessionDir, { recursive: true })
  const sessionId = `mdpad-${conversationId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)}`
  const modelId = `mdpad/${profile.model.trim()}`
  const args = [
    '--mode',
    'rpc',
    '--agent-dir',
    agentDir,
    '--session-dir',
    sessionDir,
    '--session-id',
    sessionId,
    '--model',
    modelId,
    '--no-approve',
    '--offline',
    '--no-mcp',
    '--append-system-prompt',
    PI_PROFESSIONAL_APPENDIX
  ]
  if (options.extraSystemPrompt?.trim()) {
    args.push('--append-system-prompt', options.extraSystemPrompt.trim())
  }
  const piToolCatalog = ['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls']
  let allowedTools = (config.piTools?.length ? config.piTools : piToolCatalog).filter((name) => piToolCatalog.includes(name))
  if (!config.allowWrite && config.accessMode !== 'full') {
    allowedTools = allowedTools.filter((name) => name !== 'write' && name !== 'edit')
  }
  if (!config.allowShell && config.accessMode !== 'full') {
    allowedTools = allowedTools.filter((name) => name !== 'bash')
  }
  if (!allowedTools.length) args.push('--no-tools')
  else if (allowedTools.length < piToolCatalog.length) args.push('--tools', allowedTools.join(','))
  for (const skill of options.skillPaths ?? []) {
    if (skill) args.push('--skill', skill)
  }
  if (config.allowUi === false) {
    // Pi 没有 MdPad UI 工具；这个参数目前只表达“不要加载项目扩展”的保守意图。
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MDPAD_PI_API_KEY: profile.apiKey.trim(),
    PI_OFFLINE: '1',
    NO_COLOR: '1'
  }
  const quoteWin = (value: string): string => `"${value.replace(/"/g, '\\"')}"`
  const child = (
    process.platform === 'win32'
      ? spawn(`${quoteWin(pi)} ${args.map(quoteWin).join(' ')}`, {
          cwd: workspace,
          env,
          windowsHide: true,
          shell: true,
          stdio: ['pipe', 'pipe', 'pipe']
        })
      : spawn(pi, args, {
          cwd: workspace,
          env,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        })
  ) as ChildProcessWithoutNullStreams

  const startedAt = Date.now()
  let buffer = ''
  let settled = false
  let cancelled = false
  let steps = 0
  let finalText = ''
  let usage: ReturnType<typeof readPiUsage> = null
  let session: string | null = null

  const emit = (event: string, data: Record<string, unknown>): void => {
    send('agent:event', { event, conversationId, ...data })
  }

  const finish = (ok: boolean, reason?: string, error?: string): void => {
    if (settled) return
    settled = true
    emit('result', {
      ok,
      final_text: finalText || error || (ok ? '' : 'Pi 运行结束，但没有返回文本。'),
      steps,
      duration_s: (Date.now() - startedAt) / 1000,
      usage,
      session,
      plan: null,
      stopped_reason: reason || null
    })
    send('agent:exit', { conversationId, code: ok ? 0 : 1, reason: reason || undefined, message: error })
    try {
      child.stdin.end()
    } catch {
      /* already closed */
    }
  }

  const handleRecord = (record: Record<string, unknown>): void => {
    const type = String(record.type || '')
    if (type === 'response' && record.success === false) {
      finish(false, 'pi_command_failed', String(record.error || 'Pi 命令失败'))
      return
    }
    if (type === 'session') {
      session = String(record.id || record.sessionId || session || '') || null
      if (session) options.onSession?.(session)
      return
    }
    if (type === 'turn_start') {
      steps += 1
      return
    }
    if (type === 'message_update') {
      if (record.usage) usage = readPiUsage(record.usage) || usage
      const update = record.assistantMessageEvent && typeof record.assistantMessageEvent === 'object'
        ? (record.assistantMessageEvent as Record<string, unknown>)
        : {}
      if (update.type === 'text_delta') {
        const text = String(update.delta || '')
        if (text) {
          finalText += text
          emit('model_delta', { text })
        }
      } else if (update.type === 'thinking_delta') {
        const text = String(update.delta || '')
        if (text) emit('reasoning_delta', { text })
      } else if (update.type === 'error') {
        finish(false, 'pi_provider_error', String(update.error || update.reason || 'Pi provider 错误'))
      }
      return
    }
    if (type === 'tool_execution_start') {
      emit('tool_call', {
        call_id: String(record.toolCallId || ''),
        name: String(record.toolName || ''),
        arguments: record.args && typeof record.args === 'object' ? record.args : {}
      })
      return
    }
    if (type === 'tool_execution_end') {
      const result = record.result && typeof record.result === 'object' ? (record.result as Record<string, unknown>) : {}
      const content = flattenContent(result.content)
      emit('tool_result', {
        call_id: String(record.toolCallId || ''),
        name: String(record.toolName || ''),
        ok: record.isError !== true,
        content,
        error: record.isError === true ? content || 'Pi 工具执行失败' : null
      })
      return
    }
    if (type === 'message_end') {
      const message = record.message && typeof record.message === 'object' ? (record.message as Record<string, unknown>) : {}
      if (message.role === 'assistant') {
        const text = flattenContent(message.content)
        if (text) finalText = text
        const messageUsage = readPiUsage(message.usage)
        if (messageUsage) usage = messageUsage
      }
      return
    }
    if (type === 'agent_settled') {
      const aborted = record.aborted === true || cancelled
      finish(!aborted, aborted ? 'cancelled' : undefined)
      return
    }
    if (type === 'extension_ui_request') {
      finish(false, 'pi_extension_ui_unsupported', 'Pi 扩展请求了 UI 交互，当前适配器尚未支持。')
    }
  }

  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '')
      buffer = buffer.slice(index + 1)
      if (line.trim()) {
        try {
          const record = JSON.parse(line) as Record<string, unknown>
          handleRecord(record)
        } catch {
          send('agent:log', { level: 'warn', text: `[pi] 非 JSON 行：${line.slice(0, 240)}`, conversationId })
        }
      }
      index = buffer.indexOf('\n')
    }
  })
  child.stderr.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8').trim()
    if (text) send('agent:log', { level: 'warn', text: text.slice(0, 1000), conversationId })
  })
  child.on('error', (error) => finish(false, 'pi_spawn_failed', error.message))
  child.on('close', (code) => {
    if (!settled) finish(code === 0, code === 0 ? undefined : 'pi_exited', code === 0 ? undefined : `Pi 退出码 ${code}`)
  })

  emit('run_start', {
    session: sessionId,
    task_mode: 'code',
    system_hash: '',
    prefix_hash: '',
    pi_engine: true
  })
  child.stdin.write(JSON.stringify({ id: 'prompt-1', type: 'prompt', message: promptText(task, doc) }) + '\n')
  child.stdin.write(JSON.stringify({ id: 'state-1', type: 'get_state' }) + '\n')

  return {
    child,
    cancel: () => {
      cancelled = true
      try {
        child.stdin.write(JSON.stringify({ type: 'abort' }) + '\n')
      } catch {
        /* already closed */
      }
    }
  }
}
