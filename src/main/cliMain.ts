import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

type Emit = (channel: 'agent:event' | 'agent:log' | 'agent:exit', payload: unknown) => void

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

/** 判断 CLI 命令是否就是 Pi；Pi 需要走 RPC/MCP，而不是一次性文本进程。 */
export function isPiCommand(command?: string): boolean {
  const base = path
    .basename((command || '').trim())
    .toLowerCase()
    .replace(/\.(cmd|exe|bat|ps1)$/, '')
  return base === 'pi'
}

/** 主代理资格守卫：CLI 专家被设成“仅子代理”时，后端也不能启动它。 */
export function cliMainEligibilityError(member: {
  name?: string
  id?: string
  runner?: string
  mainAgentEligible?: boolean
}): string | null {
  if (member.runner !== 'cli' || member.mainAgentEligible !== false) return null
  return `「${member.name || member.id || 'CLI 专家'}」没有启用主代理资格：请在团队里勾选“可当主代理”`
}

/** 把用户写的命令解析成真实可执行文件；Windows 下依赖 where.exe，返回第一条命中。 */
export function resolveCliCommand(command: string, workspace: string): string | null {
  const raw = command.trim().replace(/^"(.*)"$/, '$1')
  if (!raw) return null
  const candidate = path.isAbsolute(raw) ? raw : path.resolve(workspace, raw)
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  if (!/[/\\]/.test(raw)) {
    try {
      const tool = process.platform === 'win32' ? 'where.exe' : 'which'
      const output = execFileSync(tool, [raw], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      })
      const first = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && fs.existsSync(line))
      if (first) return first
    } catch {
      return null
    }
  }
  return fs.existsSync(raw) ? raw : null
}

/** 只做命令行级拆分：支持单双引号与反斜杠转义，占位符原样保留。 */
export function splitCliArgs(input: string): string[] {
  const text = input.trim()
  if (!text) return []
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === '\\' && index + 1 < text.length && (text[index + 1] === quote || text[index + 1] === '\\')) {
        current += text[index + 1]
        index += 1
        continue
      }
      if (char === quote) {
        quote = null
        continue
      }
      current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (current) {
        args.push(current)
        current = ''
      }
      continue
    }
    current += char
  }
  if (current) args.push(current)
  return args
}

export interface CliInvocation {
  executable: string
  args: string[]
  /** 没有 {task} 占位符时，任务文本通过 stdin 交给进程，避免 Windows 32K 命令行上限。 */
  stdin: string
  usedTaskPlaceholder: boolean
}

/** CLI 主代理的完整任务书：身份、任务、会话上下文、文档和工具边界。 */
export function buildCliMainPrompt(input: {
  task: string
  conversationContext?: string
  doc?: string
  workspace: string
  mcpConfigPath?: string
  allowWrite?: boolean
  allowUi?: boolean
  expertName?: string
  role?: string
  handoff?: string
  acceptance?: string[]
  knowledge?: string[]
}): string {
  const context = (input.conversationContext || '').trim().slice(-14_000)
  const doc = (input.doc || '').trim().slice(0, 40_000)
  const fileTools = ['read', 'list', 'search', 'doc_read']
  if (input.allowWrite) fileTools.push('write', 'edit', 'doc_create', 'xlsx_create', 'pptx_create')
  const toolLines = input.mcpConfigPath
    ? [
        `MdPad 已通过 MCP 服务「mdpad」暴露工作区工具：${fileTools.join(' / ')}。`,
        '清单：checklist_create / checklist_append / checklist_revise / checklist_update。',
        '询问：ask_user。记忆：memory_read / memory_search / memory_overview / memory_update 等。',
        input.allowUi ? '界面：ui_list_tabs / ui_open_file / ui_switch_tab 等。' : '',
        `MCP 配置路径：${input.mcpConfigPath}`,
        '如果你的 CLI 支持 MCP，请加载它；需要暂停等人决定时用 ask_user，需要给用户看进度时用 checklist_*。',
        input.allowWrite
          ? '写入/编辑会先经过 MdPad 的审批桥；用户拒绝时不要绕过。'
          : '本次只读：write/edit/doc_create 等写入工具没有暴露，不要尝试写入。',
        '不要声称自己调用了未实际调用的工具；CLI 不支持 MCP 时直接用文本结果回答，并说明没有动文件。'
      ].filter(Boolean)
    : [
        '本次启动没有可用的 MdPad MCP 配置：不要声称调用了 MdPad 工具，也不要假装读写过文件。',
        '你只能基于任务书和已有上下文输出文本结果。'
      ]
  return [
    '<cli_main_identity>',
    `你是 MdPad 本轮的主代理${input.expertName ? `，以「${input.expertName}」专家身份执行` : ''}。`,
    '你要自己拆解任务、执行、验证并给出最终答复；不要把任务退回给用户，也不要说“请让主代理处理”。',
    input.role ? `职责：${input.role}` : '',
    input.handoff ? `交接约定：${input.handoff}` : '',
    input.acceptance?.length ? `验收标准：\n${input.acceptance.map((item) => `- ${item}`).join('\n')}` : '',
    input.knowledge?.length ? `优先参考：\n${input.knowledge.map((item) => `- ${item}`).join('\n')}` : '',
    '</cli_main_identity>',
    '',
    '<workspace>',
    input.workspace,
    '</workspace>',
    '',
    '<tools>',
    ...toolLines,
    '</tools>',
    '',
    context ? `<conversation_context>\n${context}\n</conversation_context>\n` : '',
    doc ? `<document>\n${doc}\n</document>\n` : '',
    '<task>',
    input.task,
    '</task>',
    '',
    '最终答复用简体中文，结论先行；说明实际做了什么、验证了什么、还有什么没验证。'
  ]
    .filter((line) => line !== '')
    .join('\n')
}

export function buildCliInvocation(input: {
  template: string
  task: string
  workspace: string
  sessionId: string
  mcpConfigPath?: string
  taskFile?: string
  executable: string
}): CliInvocation {
  const tokens = splitCliArgs(input.template || '')
  const values: Record<string, string> = {
    task: input.task,
    workspace: input.workspace,
    session: input.sessionId,
    mcpConfig: input.mcpConfigPath || '',
    task_file: input.taskFile || ''
  }
  let usedTaskPlaceholder = false
  const args = tokens.map((token) =>
    token.replace(/\{(task|workspace|session|mcpConfig|task_file)\}/g, (_match, key: string) => {
      if (key === 'task') usedTaskPlaceholder = true
      return values[key] ?? ''
    })
  )
  // 没有 {task} 时只走 stdin：同时塞 argv 会让只读 stdin 或只读 argv 的 CLI 收到两份任务，
  // 而且长任务书在 Windows 32K 命令行上限下会被截断。
  return {
    executable: input.executable,
    args,
    stdin: usedTaskPlaceholder ? '' : input.task,
    usedTaskPlaceholder
  }
}

function quoteArg(value: string): string {
  if (!value) return '""'
  if (!/[\s"&|<>^]/.test(value)) return value
  return `"${value.replace(/"/g, '\\"')}"`
}

const cancelledChildren = new WeakSet<ChildProcessWithoutNullStreams>()

/** 终止整棵 CLI 进程树；Windows 的 cmd.exe 不会把 kill 传给真正的 CLI 子进程。 */
export function killCliProcess(child: ChildProcessWithoutNullStreams): void {
  cancelledChildren.add(child)
  if (!child.pid) {
    try {
      child.kill()
    } catch {
      /* 已退出 */
    }
    return
  }
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
        windowsHide: true,
        stdio: 'ignore'
      })
      return
    } catch {
      /* 进程可能已退出，回落到 kill */
    }
  }
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    try {
      child.kill()
    } catch {
      /* 已退出 */
    }
  }
}

/** 一次性 CLI 进程：stdout 流式进回答，stderr 作为警告进日志，退出后发 result/exit。 */
export function startCliMainRun(input: {
  invocation: CliInvocation
  workspace: string
  conversationId: string
  timeoutMs: number
  send: Emit
  env?: NodeJS.ProcessEnv
  /** 退出结果发出前调用；用于按运行前后快照计算工作区 diff。 */
  onFinalize?: () => void
}): ChildProcessWithoutNullStreams {
  const commandLine = [input.invocation.executable, ...input.invocation.args].map(quoteArg).join(' ')
  const windows = process.platform === 'win32'
  const extension = path.extname(input.invocation.executable).toLowerCase()
  // .exe 直接传 argv，避免 cmd 把任务书里的 < > & 当重定向；只有 .cmd/.bat 才经过 cmd.exe。
  const needsShell = windows && (extension === '.cmd' || extension === '.bat')
  const child = (needsShell
    ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', commandLine], {
        cwd: input.workspace,
        env: { ...process.env, ...(input.env || {}) },
        windowsHide: true,
        detached: false,
        stdio: 'pipe'
      })
    : spawn(input.invocation.executable, input.invocation.args, {
        cwd: input.workspace,
        env: { ...process.env, ...(input.env || {}) },
        windowsHide: true,
        // POSIX 下建立独立进程组，取消时才能用负 pid 杀掉整棵子进程树。
        detached: !windows,
        stdio: 'pipe'
      })) as ChildProcessWithoutNullStreams

  const MAX_OUTPUT_CHARS = 8_000_000
  let output = ''
  let outputTruncated = false
  let stderr = ''
  let finished = false
  let timedOut = false
  const startedAt = Date.now()
  const timer = setTimeout(() => {
    timedOut = true
    killCliProcess(child)
  }, input.timeoutMs)

  const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (finished) return
    finished = true
    clearTimeout(timer)
    const cancelled = cancelledChildren.has(child) && !timedOut
    const error = timedOut
      ? `CLI 执行超时（${Math.round(input.timeoutMs / 1000)} 秒），已终止进程`
      : code === 0
        ? ''
        : `CLI 退出码 ${code ?? `signal:${signal || 'unknown'}`}${stderr ? `：${stderr.slice(-400)}` : ''}`
    const finalText = output.trim()
    const truncatedPrefix = outputTruncated ? '（输出过长，以下只保留最后约 800 万字符）\n' : ''
    try {
      input.onFinalize?.()
    } catch {
      /* diff 失败不能挡住最终结果 */
    }
    input.send('agent:event', {
      event: 'result',
      conversationId: input.conversationId,
      ok: !error && !cancelled,
      final_text: finalText ? `${truncatedPrefix}${finalText}` : error ? '' : 'CLI 已结束，但没有输出文本结果。',
      code: code ?? -1,
      cancelled,
      error,
      duration_s: Math.round((Date.now() - startedAt) / 100) / 10,
      steps: 0
    })
    input.send('agent:exit', {
      conversationId: input.conversationId,
      code: code ?? -1,
      cancelled,
      error
    })
  }

  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    const text = chunk.replace(ANSI, '')
    if (!text) return
    output += text
    if (output.length > MAX_OUTPUT_CHARS) {
      output = output.slice(-MAX_OUTPUT_CHARS)
      outputTruncated = true
    }
    input.send('agent:event', { event: 'model_delta', conversationId: input.conversationId, text })
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    const text = chunk.replace(ANSI, '').trim()
    if (!text) return
    stderr = (stderr + text + '\n').slice(-4000)
    input.send('agent:log', { level: 'warn', text: text.slice(0, 400), conversationId: input.conversationId })
  })
  child.on('error', (error) => {
    stderr = `${stderr}\n${error.message}`.trim()
    finish(-1, null)
  })
  child.on('close', (code, signal) => finish(code, signal))

  if (input.invocation.stdin) {
    try {
      child.stdin.end(input.invocation.stdin)
    } catch {
      /* 进程可能已经退出 */
    }
  } else {
    child.stdin.end()
  }
  return child
}
