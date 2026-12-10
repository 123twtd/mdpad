import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readJsonFile, writeJsonFile } from './jsonStore'
import { lookupModelSpec } from '../shared/modelSpecs'
import type { AgentConfig, AgentModelProfile } from '../shared/types'

/**
 * Pi 专家主代理的运行层：
 * - Pi 只是团队里 runner='cli' 的一种专家，不再是全局 engine 选项；
 * - 模型配置由 MdPad 的 profile 生成到临时 agent-dir；
 * - 事件转译成 MdPad 现有的 model_delta / tool_call / tool_result / result；
 * - 每个对话一个 Pi session id，按轮重启进程但保留会话 JSONL。
 *
 * 边界：
 * - 文件/文档/Office/记忆/清单/询问统一走宿主 MCP（mdpad）与审批桥；
 * - 原生工具只保留只读集合，bash 仅在完全访问档可用。
 */

const PI_MCP_SERVER = String.raw`const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.resolve(process.env.MDPAD_WORKSPACE || process.cwd());
const allowWrite = process.env.MDPAD_ALLOW_WRITE === '1';
const allowUi = process.env.MDPAD_ALLOW_UI === '1';
const bridgeUrl = process.env.MDPAD_BRIDGE_URL || '';
const bridgeToken = process.env.MDPAD_BRIDGE_TOKEN || '';
const pythonPath = process.env.MDPAD_PYTHON || 'python';
const kernelRoot = process.env.MDPAD_KERNEL_ROOT || '';
const globalMemoryDir = process.env.MDPAD_GLOBAL_MEMORY_DIR || '';
const projectMemoryDir = process.env.MDPAD_PROJECT_MEMORY_DIR || '';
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
function bridge(pathname, payload) {
  if (!bridgeUrl) throw new Error('MdPad host bridge is not available');
  return fetch(bridgeUrl + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-mdpad-token': bridgeToken },
    body: JSON.stringify(payload || {}),
    signal: AbortSignal.timeout(pathname === '/question' ? 1900000 : 310000)
  }).then((response) => response.json());
}
async function approve(tool, args, summary) {
  const result = await bridge('/approval', {
    tool: tool,
    permission: 'write',
    summary: summary,
    scope: root,
    path: String(args.path || args.destination || ''),
    command: '',
    args: args
  });
  if (!result || result.allow !== true) throw new Error('用户拒绝了这次写入');
}
function pythonTool(tool, args) {
  const payload = JSON.stringify({ tool: tool, args: args || {} });
  const options = {
    cwd: root,
    input: payload,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: Object.assign({}, process.env, { PYTHONPATH: kernelRoot, PYTHONUTF8: '1' }),
    timeout: 120000
  };
  const bootstrap = kernelRoot
    ? 'import sys; sys.path.insert(0, ' + JSON.stringify(kernelRoot) + '); from agent_kernel.tool_bridge import main; raise SystemExit(main())'
    : 'from agent_kernel.tool_bridge import main; raise SystemExit(main())';
  const argv = ['-c', bootstrap, '--workspace', root, '--allow-memory-write'];
  if (allowWrite) argv.push('--allow-write', '--allow-overwrite');
  if (globalMemoryDir) argv.push('--global-memory-dir', globalMemoryDir);
  if (projectMemoryDir) argv.push('--project-memory-dir', projectMemoryDir);
  const result = spawnSync(pythonPath, argv, options);
  if (result.error) throw new Error('Python tool bridge failed: ' + result.error.message);
  const text = String(result.stdout || '').trim();
  try {
    const parsed = JSON.parse(text.split(/\r?\n/).pop() || '{}');
    if (!parsed.ok) throw new Error(parsed.error || 'tool failed');
    return String(parsed.content || '').slice(0, 60000);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Python tool bridge returned invalid JSON: ' + text.slice(0, 300));
    throw error;
  }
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
      try { resolve(full); } catch { continue; }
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
    const regex = new RegExp('^' + pattern.replace(/[.+^()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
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
        if (lines[i].toLowerCase().includes(needle.toLowerCase())) out.push(path.relative(root, full).replace(/\\/g, '/') + ':' + (i + 1) + ': ' + lines[i].trim().slice(0, 300));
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
async function writeWithApproval(raw, content, overwrite) {
  await approve('write', { path: raw, content: content }, '写入 ' + raw);
  return writeFile(raw, content, overwrite);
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
  return writeFile(raw, next, true);
}
async function editWithApproval(raw, oldText, newText, replaceAll) {
  await approve('edit', { path: raw, old_text: oldText, new_text: newText }, '编辑 ' + raw);
  return editFile(raw, oldText, newText, replaceAll);
}
const tools = [
  { name: 'read', description: 'Read a UTF-8 text file in the MdPad workspace, with line numbers.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, max_lines: { type: 'integer' } }, required: ['path'] }, handler: (args) => readText(resolve(args.path), args.start_line, args.max_lines) },
  { name: 'list', description: 'List files and directories in the MdPad workspace.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, depth: { type: 'integer' } }, required: [] }, handler: (args) => listDir(args.path, args.depth) },
  { name: 'search', description: 'Search text files in the MdPad workspace.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, query: { type: 'string' }, glob: { type: 'string' }, max_results: { type: 'integer' } }, required: ['query'] }, handler: (args) => search(args.path, args.query, args.glob, args.max_results) },
  { name: 'doc_read', description: 'Read Word/Excel/PowerPoint/RTF through MdPad doc_read.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, max_chars: { type: 'integer' } }, required: ['path'] }, handler: (args) => pythonTool('doc_read', args) }
];
if (allowWrite) {
  tools.push({ name: 'write', description: 'Write a text file in the MdPad workspace (with approval).', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' }, overwrite: { type: 'boolean' } }, required: ['path', 'content'] }, handler: (args) => writeWithApproval(args.path, args.content, args.overwrite === true) });
  tools.push({ name: 'edit', description: 'Replace exact text in an existing workspace file (with approval).', inputSchema: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_text', 'new_text'] }, handler: (args) => editWithApproval(args.path, args.old_text, args.new_text, args.replace_all === true) });
  tools.push({ name: 'doc_create', description: 'Create an editable .docx through MdPad doc_create.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, content: { type: 'string' }, overwrite: { type: 'boolean' } }, required: ['path', 'content'] }, handler: (args) => approvalThen('doc_create', args, '生成 Word ' + String(args.path || '')) });
  tools.push({ name: 'xlsx_create', description: 'Create an editable .xlsx through MdPad xlsx_create.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, sheets: { type: 'array' }, overwrite: { type: 'boolean' } }, required: ['path', 'sheets'] }, handler: (args) => approvalThen('xlsx_create', args, '生成 Excel ' + String(args.path || '')) });
  tools.push({ name: 'pptx_create', description: 'Create an editable .pptx through MdPad pptx_create.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, subtitle: { type: 'string' }, slides: { type: 'array' }, overwrite: { type: 'boolean' } }, required: ['path'] }, handler: (args) => approvalThen('pptx_create', args, '生成 PPT ' + String(args.path || '')) });
}
async function approvalThen(tool, args, summary) {
  await approve(tool, args, summary);
  return pythonTool(tool, args);
}
const checklist = { goal: '', revision: 0, items: [] };
function checklistId() {
  let max = 0;
  for (const item of checklist.items) {
    const match = /^C(\d+)$/.exec(String(item.id || ''));
    if (match) max = Math.max(max, Number(match[1]));
  }
  return 'C' + (max + 1);
}
function normalizeChecklistItem(raw, index) {
  const item = raw && typeof raw === 'object' ? raw : { title: String(raw || '') };
  const title = String(item.title || '').trim();
  if (!title) throw new Error('清单项缺少 title');
  return {
    id: String(item.id || '').trim() || 'C' + (index + 1),
    title: title.slice(0, 300),
    status: String(item.status || 'pending'),
    intent: String(item.intent || '').slice(0, 1000),
    acceptance: String(item.acceptance || '').slice(0, 1000),
    verification: String(item.verification || '').slice(0, 1000),
    evidence: String(item.evidence || '').slice(0, 2000),
    note: String(item.note || '').slice(0, 1000),
    files: Array.isArray(item.files) ? item.files.map(String).slice(0, 30) : []
  };
}
function checklistSnapshot() {
  const done = checklist.items.filter((item) => ['done', 'blocked', 'failed', 'skipped'].includes(item.status)).length;
  return { goal: checklist.goal, revision: checklist.revision, items: checklist.items.map((item) => Object.assign({}, item)), done: done, total: checklist.items.length };
}
function checklistText() {
  const done = checklist.items.filter((item) => ['done', 'blocked', 'failed', 'skipped'].includes(item.status)).length;
  return '清单 ' + done + '/' + checklist.items.length + (checklist.goal ? '：' + checklist.goal : '') + '\n' + checklist.items.map((item) => '- [' + item.status + '] ' + item.id + ' ' + item.title + (item.note ? '（' + item.note + '）' : '')).join('\n');
}
async function publishChecklist() {
  checklist.revision += 1;
  await bridge('/checklist', { checklist: checklistSnapshot() });
  return checklistText();
}
const checklistTools = [
  ['checklist_create', '创建本轮执行清单。items 每项至少要有 title；可选 intent/acceptance/verification。', { type: 'object', properties: { goal: { type: 'string' }, items: { type: 'array', items: { type: 'object' } } }, required: ['items'] }, async (args) => {
    const raw = Array.isArray(args.items) ? args.items : [];
    if (!raw.length) throw new Error('items 不能为空');
    checklist.goal = String(args.goal || '').slice(0, 500);
    checklist.items = raw.map((item, index) => normalizeChecklistItem(item, index));
    return publishChecklist();
  }],
  ['checklist_append', '向当前清单追加一项或多项；不会重置已有进度。', { type: 'object', properties: { items: { type: 'array', items: { type: 'object' } } }, required: ['items'] }, async (args) => {
    const raw = Array.isArray(args.items) ? args.items : [];
    if (!raw.length) throw new Error('items 不能为空');
    for (const item of raw) checklist.items.push(normalizeChecklistItem(item, checklist.items.length));
    return publishChecklist();
  }],
  ['checklist_revise', '修改清单项的标题、意图、验收或验证方式；不改变状态。', { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, intent: { type: 'string' }, acceptance: { type: 'string' }, verification: { type: 'string' }, files: { type: 'array', items: { type: 'string' } } }, required: ['id'] }, async (args) => {
    const item = checklist.items.find((entry) => entry.id === String(args.id || ''));
    if (!item) throw new Error('找不到清单项：' + args.id);
    for (const key of ['title', 'intent', 'acceptance', 'verification', 'note']) if (args[key] !== undefined) item[key] = String(args[key]);
    if (Array.isArray(args.files)) item.files = args.files.map(String).slice(0, 30);
    return publishChecklist();
  }],
  ['checklist_update', '更新清单项状态（pending/active/done/blocked/failed/skipped），并记录证据或备注。', { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string' }, evidence: { type: 'string' }, note: { type: 'string' } }, required: ['id', 'status'] }, async (args) => {
    const item = checklist.items.find((entry) => entry.id === String(args.id || ''));
    if (!item) throw new Error('找不到清单项：' + args.id);
    const status = String(args.status || '');
    if (!['pending', 'active', 'done', 'blocked', 'failed', 'skipped'].includes(status)) throw new Error('非法状态：' + status);
    item.status = status;
    if (args.evidence !== undefined) item.evidence = String(args.evidence).slice(0, 2000);
    if (args.note !== undefined) item.note = String(args.note).slice(0, 1000);
    return publishChecklist();
  }]
];
for (const item of checklistTools) {
  tools.push({ name: item[0], description: item[1], inputSchema: item[2], handler: item[3] });
}
tools.push({
  name: 'ask_user',
  description: '在同一个 run 里暂停并向用户提一个必须由人决定的问题；只在目标不唯一、要扩大权限、要做破坏性操作、验收标准不清或与现有约束冲突时使用。',
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'string' },
      context: { type: 'string' },
      options: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } }, required: ['label'] } },
      allow_free_text: { type: 'boolean' }
    },
    required: ['question']
  },
  handler: async (args) => {
    const question = String(args.question || '').trim();
    if (!question) throw new Error('question 不能为空');
    const result = await bridge('/question', {
      question: question,
      context: args.context,
      options: args.options,
      allow_free_text: args.allow_free_text !== false
    });
    if (!result || result.cancelled || result.timed_out) throw new Error(result && result.timed_out ? '用户没有回答（超时）' : '用户取消了回答');
    const answer = String(result.answer || '').trim();
    if (!answer) throw new Error('用户没有提供有效回答');
    return answer;
  }
});
const memoryTools = [
  ['memory_read', '读取长期记忆：可按 ID 读条目，或读取全局/项目画像与近期溯源摘要。', { type: 'object', properties: { scope: { type: 'string' }, id: { type: 'string' }, category: { type: 'string' }, include_inbox: { type: 'boolean' } }, required: [] }, false],
  ['memory_search', '按关键词检索长期记忆条目。', { type: 'object', properties: { query: { type: 'string' }, scope: { type: 'string' }, category: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] }, false],
  ['memory_overview', '查看长期记忆目录：分类、条数、最近更新和条目标题。', { type: 'object', properties: { scope: { type: 'string' }, category: { type: 'string' } }, required: [] }, false],
  ['memory_remember', '追加一条长期记忆。', { type: 'object', properties: { scope: { type: 'string' }, section: { type: 'string' }, fact: { type: 'string' } }, required: ['scope', 'section', 'fact'] }, true],
  ['memory_update_profile', '更新长期画像。', { type: 'object', properties: { scope: { type: 'string' }, content: { type: 'string' } }, required: ['scope', 'content'] }, true],
  ['memory_update', '按 ID 修改一条记忆条目。', { type: 'object', properties: { scope: { type: 'string' }, id: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' }, category: { type: 'string' }, importance: { type: 'string' }, status: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, source: { type: 'array', items: { type: 'string' } } }, required: ['scope', 'id'] }, true],
  ['memory_archive', '归档或恢复一条记忆条目。', { type: 'object', properties: { scope: { type: 'string' }, id: { type: 'string' }, archived: { type: 'boolean' } }, required: ['scope', 'id'] }, true],
  ['memory_delete', '永久删除一条记忆条目；必须 confirm=true，不确定时先用 memory_archive。', { type: 'object', properties: { scope: { type: 'string' }, id: { type: 'string' }, confirm: { type: 'boolean' } }, required: ['scope', 'id', 'confirm'] }, true],
  ['memory_forget', '按关键词删除长期记忆条目。', { type: 'object', properties: { scope: { type: 'string' }, query: { type: 'string' } }, required: ['scope', 'query'] }, true],
  ['memory_rebuild_profile', '从当前作用域的 active 记忆条目重建 profile.md。', { type: 'object', properties: { scope: { type: 'string' } }, required: ['scope'] }, true]
];
for (const item of memoryTools) {
  tools.push({ name: item[0], description: item[1], inputSchema: item[2], handler: (args) => item[3] ? approvalThen(item[0], args, item[1]) : pythonTool(item[0], args) });
}
const uiTools = [
  ['ui_list_tabs', '列出当前项目的标签页', { type: 'object', properties: { include_other: { type: 'boolean' } }, required: [] }],
  ['ui_open_file', '在编辑器打开文件', { type: 'object', properties: { path: { type: 'string' }, line: { type: 'integer' } }, required: ['path'] }],
  ['ui_switch_tab', '切换标签页', { type: 'object', properties: { tab_id: { type: 'string' }, file_path: { type: 'string' }, file_name: { type: 'string' } }, required: [] }],
  ['ui_close_tab', '关闭标签页', { type: 'object', properties: { tab_id: { type: 'string' }, file_path: { type: 'string' }, force: { type: 'boolean' } }, required: [] }],
  ['ui_list_categories', '列出侧栏分类', { type: 'object', properties: {}, required: [] }],
  ['ui_open_category', '展开侧栏分类', { type: 'object', properties: { category_id: { type: 'string' }, name: { type: 'string' } }, required: [] }],
  ['ui_set_view_mode', '切换视图模式', { type: 'object', properties: { mode: { type: 'string' } }, required: ['mode'] }],
  ['ui_toggle_sidebar', '展开或收起侧栏', { type: 'object', properties: { visible: { type: 'boolean' } }, required: [] }]
];
if (allowUi) for (const item of uiTools) {
  tools.push({ name: item[0], description: item[1], inputSchema: item[2], handler: async (args) => {
    const result = await bridge('/ui', { action: item[0], arguments: args || {} });
    if (!result || result.ok !== true) throw new Error(result && result.error ? result.error : 'UI action failed');
    return String(result.content || 'ok');
  } });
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
      const handle = async () => {
        if (method === 'initialize') {
          result(id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mdpad-workspace', version: '2.0.0' } });
        } else if (method === 'notifications/initialized' || method === 'initialized') {
          return;
        } else if (method === 'ping') {
          result(id, {});
        } else if (method === 'tools/list') {
          result(id, { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) });
        } else if (method === 'tools/call') {
          const name = message.params && message.params.name;
          const args = (message.params && message.params.arguments) || {};
          const tool = tools.find((item) => item.name === name);
          if (!tool) result(id, { content: [{ type: 'text', text: 'unknown tool: ' + name }], isError: true });
          else {
            try { result(id, { content: [{ type: 'text', text: String(await tool.handler(args)) }] }); }
            catch (err) { result(id, { content: [{ type: 'text', text: String(err && err.message ? err.message : err) }], isError: true }); }
          }
        } else if (id !== undefined) {
          error(id, 'unsupported method: ' + method);
        }
      };
      void handle();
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
  /** 宿主本机桥：审批与 UI 动作 */
  hostBridge?: { url: string; token: string }
  /** 专家配置的 Pi 可执行文件；缺省时才查 PATH，保证自定义绝对路径生效 */
  piPath?: string
  pythonPath?: string
  kernelRoot?: string
  globalMemoryDir?: string
  projectMemoryDir?: string
  send: (channel: 'agent:event' | 'agent:log' | 'agent:exit', payload: unknown) => void
  onSession?: (sessionId: string) => void
}

export interface PiRuntimeHandle {
  child: ChildProcessWithoutNullStreams
  cancel: () => void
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

/**
 * 给外部 CLI 主代理写同一份 MCP 配置。Pi 只是其中一个消费者；
 * 任何支持标准 mcp.json 的 CLI 都可以把 {mcpConfig} 换成这个路径。
 */
export function writeWorkspaceMcpConfig(
  agentDir: string,
  dataDir: string,
  workspace: string,
  allowWrite: boolean,
  allowUi: boolean,
  hostBridge?: { url: string; token: string },
  pythonPath = '',
  kernelRoot = '',
  globalMemoryDir = '',
  projectMemoryDir = ''
): string {
  writePiMcpConfig(
    agentDir,
    dataDir,
    workspace,
    allowWrite,
    allowUi,
    hostBridge,
    pythonPath,
    kernelRoot,
    globalMemoryDir,
    projectMemoryDir
  )
  return path.join(agentDir, 'mcp.json')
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

function writePiMcpConfig(
  agentDir: string,
  dataDir: string,
  workspace: string,
  allowWrite: boolean,
  allowUi: boolean,
  hostBridge?: { url: string; token: string },
  pythonPath = '',
  kernelRoot = '',
  globalMemoryDir = '',
  projectMemoryDir = ''
): void {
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
          MDPAD_ALLOW_WRITE: allowWrite ? '1' : '0',
          MDPAD_ALLOW_UI: allowUi ? '1' : '0',
          MDPAD_BRIDGE_URL: hostBridge?.url || '',
          MDPAD_BRIDGE_TOKEN: hostBridge?.token || '',
          MDPAD_PYTHON: pythonPath || 'python',
          MDPAD_KERNEL_ROOT: kernelRoot,
          MDPAD_GLOBAL_MEMORY_DIR: globalMemoryDir,
          MDPAD_PROJECT_MEMORY_DIR: projectMemoryDir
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
  const pi = options.piPath?.trim() || whichPi()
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
  writePiMcpConfig(
    agentDir,
    dataDir,
    workspace,
    Boolean(config.allowWrite),
    config.allowUi !== false,
    options.hostBridge,
    options.pythonPath,
    options.kernelRoot,
    options.globalMemoryDir,
    options.projectMemoryDir
  )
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
    '--append-system-prompt',
    PI_PROFESSIONAL_APPENDIX
  ]
  if (options.extraSystemPrompt?.trim()) {
    args.push('--append-system-prompt', options.extraSystemPrompt.trim())
  }
  const piToolCatalog = ['read', 'grep', 'find', 'ls', 'bash']
  // 写入/编辑不暴露原生工具，统一走 MCP（带 MdPad 审批）；L6 才保留原生 bash。
  let allowedTools = (config.piTools?.length ? config.piTools : piToolCatalog).filter((name) => piToolCatalog.includes(name))
  if (config.accessMode !== 'full') {
    allowedTools = allowedTools.filter((name) => name !== 'bash')
  }
  if (!allowedTools.length) args.push('--no-tools')
  else args.push('--tools', allowedTools.join(','))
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
      const callId = String(record.toolCallId || '')
      const callName = String(record.toolName || '')
      const callArgs = record.args && typeof record.args === 'object' ? record.args : {}
      emit('tool_call', {
        call: {
          id: callId,
          type: 'function',
          function: { name: callName, arguments: JSON.stringify(callArgs) }
        }
      })
      return
    }
    if (type === 'tool_execution_end') {
      const result = record.result && typeof record.result === 'object' ? (record.result as Record<string, unknown>) : {}
      const content = flattenContent(result.content)
      const callId = String(record.toolCallId || '')
      const callName = String(record.toolName || '')
      emit('tool_result', {
        call: {
          id: callId,
          type: 'function',
          function: { name: callName }
        },
        result: {
          ok: record.isError !== true,
          content,
          error: record.isError === true ? content || 'Pi 工具执行失败' : null
        }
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
