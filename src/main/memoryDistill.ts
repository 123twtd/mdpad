import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentModelProfile } from '../shared/types'

export interface MemoryDistillEntry {
  id: string
  title: string
  body: string
  source?: string[]
}

export interface MemoryDistillInput {
  scope: 'global' | 'project'
  profile: string
  entries: MemoryDistillEntry[]
  samples: string
}

export interface MemoryBatchResult {
  ok: boolean
  operations: Array<Record<string, unknown>>
  message: string
}

const GLOBAL_CATEGORIES = [
  '身份与长期背景',
  '偏好与表达风格',
  '技术栈与工具',
  '工作流与决策原则',
  '重要经历与时间线',
  '其他'
]
const PROJECT_CATEGORIES = ['项目概况与目标', '关键文档与结构', '已定决策', '待办与风险', '变更时间线', '其他']

export function buildMemoryDistillMessages(input: MemoryDistillInput): {
  system: string
  user: string
} {
  const categories = input.scope === 'global' ? GLOBAL_CATEGORIES : PROJECT_CATEGORIES
  const scopeLabel = input.scope === 'global' ? '全局用户记忆' : '当前项目记忆'
  const existing = input.entries.length
    ? input.entries
        .slice(0, 40)
        .map((entry) => {
          const source = entry.source?.length ? `；来源 ${entry.source.join('、')}` : ''
          return `- [${entry.id}] ${entry.title}：${entry.body.slice(0, 500)}${source}`
        })
        .join('\n')
    : '（暂无稳定条目）'
  return {
    system:
      '你是记忆整理器。你只输出严格 JSON，不输出 Markdown、解释或代码围栏。你负责把新的对话溯源压成可审计的稳定记忆条目，绝不编造来源。',
    user: [
      `请整理${scopeLabel}。只保留跨会话长期有效、会影响后续行为的事实；丢弃寒暄、一次性任务、报错流水账和重复内容。`,
      `分类只能使用：${categories.join(' / ')}。`,
      '输出格式：{"operations":[...]}，最多 12 条操作。',
      '可用操作：',
      '- create：{"op":"create","category":"分类","title":"短标题","body":"一条精炼事实","importance":"high|normal|low","tags":["..."],"source":["inbox/文件名"]}',
      '- update：{"op":"update","id":"已有条目 ID","title":"新标题","body":"新正文","source":["inbox/文件名"]}；至少给一个要改的字段，ID 不能换。',
      '- supersede：{"op":"supersede","id":"被替代的旧 ID","category":"分类","title":"新标题","body":"新正文","source":["inbox/文件名"]}',
      '- archive：{"op":"archive","id":"过期或无效的旧 ID"}',
      '硬约束：create/supersede 必须带 source；source 只能取下面出现的 inbox 文件名，写成 inbox/文件名；每条 body 不超过 300 字；不要输出没有来源的事实。',
      input.profile ? `\n【已有画像】\n${input.profile.slice(0, 4000)}` : '',
      `\n【已有稳定条目】\n${existing}`,
      `\n【本轮新增溯源】\n${input.samples.slice(0, 12000)}`
    ].join('\n')
  }
}

export function parseMemoryBatch(text: string): Array<Record<string, unknown>> {
  const raw = String(text || '').trim()
  if (!raw) return []
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = (fenced?.[1] || raw).trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as { operations?: unknown }
    if (!Array.isArray(parsed.operations)) return []
    return parsed.operations.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
  } catch {
    return []
  }
}

export async function requestMemoryBatch(
  profile: AgentModelProfile,
  input: MemoryDistillInput
): Promise<MemoryBatchResult> {
  if (!profile.baseUrl?.trim() || !profile.model?.trim() || !profile.apiKey?.trim()) {
    return { ok: false, operations: [], message: '未配置真实模型或 API Key' }
  }
  const messages = buildMemoryDistillMessages(input)
  const endpoint = profile.baseUrl.endsWith('/chat/completions')
    ? profile.baseUrl
    : `${profile.baseUrl.replace(/\/$/, '')}/chat/completions`
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(profile.headers
          ? Object.fromEntries(
              profile.headers
                .split('\n')
                .map((line) => line.split(':', 2))
                .filter((parts) => parts.length === 2 && parts[0].trim())
                .map((parts) => [parts[0].trim(), parts[1].trim()])
            )
          : {}),
        Authorization: `Bearer ${profile.apiKey.trim()}`
      },
      body: JSON.stringify({
        model: profile.model,
        messages: [
          { role: 'system', content: messages.system },
          { role: 'user', content: messages.user }
        ],
        temperature: 0.2,
        max_tokens: 2400
      }),
      signal: AbortSignal.timeout(50_000)
    })
    const raw = await response.text()
    if (!response.ok) {
      return { ok: false, operations: [], message: `模型返回 HTTP ${response.status}：${raw.slice(0, 160)}` }
    }
    const parsed = JSON.parse(raw) as { choices?: Array<{ message?: { content?: string } }> }
    const text = parsed.choices?.[0]?.message?.content || ''
    const operations = parseMemoryBatch(text)
    if (!operations.length) {
      return { ok: false, operations: [], message: '模型没有返回可解析的 operations 批次' }
    }
    return { ok: true, operations, message: `模型返回 ${operations.length} 条记忆操作` }
  } catch (error) {
    return { ok: false, operations: [], message: `记忆批次请求失败：${(error as Error).message}` }
  }
}

export interface MemoryBatchRunOptions {
  python: string
  kernelRoot: string
  workspaceRoot: string
  dataDir: string
  memoryDir: string
  globalMemoryDir: string
  scope: 'global' | 'project'
  operations: Array<Record<string, unknown>>
  timeoutMs?: number
}

/** 给后台自动沉淀用：不依赖 agentManager，避免与 agentBridge 形成循环依赖。 */
export function runMemoryBatch(options: MemoryBatchRunOptions): Promise<{
  ok: boolean
  created: string[]
  updated: string[]
  archived: string[]
  superseded: string[]
  message: string
}> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-mem-'))
  const payloadFile = path.join(tempDir, 'batch.json')
  fs.writeFileSync(payloadFile, JSON.stringify({ operations: options.operations }), 'utf8')
  const bootstrap =
    `import sys; sys.path.insert(0, ${JSON.stringify(options.kernelRoot)}); ` +
    'from agent_kernel.cli import main; raise SystemExit(main())'
  const args = [
    '-c',
    bootstrap,
    '--workspace',
    options.workspaceRoot,
    '--data-dir',
    options.dataDir,
    '--memory-dir',
    options.memoryDir,
    '--global-memory-dir',
    options.globalMemoryDir,
    '--memory-scope',
    options.scope,
    '--memory-apply-batch',
    payloadFile,
    '--json'
  ]
  return new Promise((resolve) => {
    const proc = spawn(options.python, args, {
      cwd: options.workspaceRoot,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONPATH: options.kernelRoot,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1'
      }
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      proc.kill()
      resolve({ ok: false, created: [], updated: [], archived: [], superseded: [], message: '记忆批次写入超时' })
    }, options.timeoutMs ?? 60_000)
    proc.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    proc.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    proc.on('error', (error) => {
      clearTimeout(timer)
      resolve({ ok: false, created: [], updated: [], archived: [], superseded: [], message: error.message })
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      fs.rmSync(tempDir, { recursive: true, force: true })
      if (code !== 0) {
        resolve({
          ok: false,
          created: [],
          updated: [],
          archived: [],
          superseded: [],
          message: stderr.trim() || `记忆批次写入失败（exit ${code}）`
        })
        return
      }
      try {
        const payload = JSON.parse(stdout || '{}') as {
          ok?: boolean
          created?: string[]
          updated?: string[]
          archived?: string[]
          superseded?: string[]
        }
        resolve({
          ok: Boolean(payload.ok),
          created: payload.created || [],
          updated: payload.updated || [],
          archived: payload.archived || [],
          superseded: payload.superseded || [],
          message: `新增 ${(payload.created || []).length} · 更新 ${(payload.updated || []).length}`
        })
      } catch {
        resolve({ ok: false, created: [], updated: [], archived: [], superseded: [], message: '记忆批次返回无法解析' })
      }
    })
  })
}
