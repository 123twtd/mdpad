/**
 * MdPad 进度组件（Markdown 围栏块 `:::progress`）。
 *
 * 简洁模式输出一条状态行；完整模式可以在同一块里增加周期打卡、阶段表和阶段切换。
 * 日期与次数共用一套字段，所有交互最终都写回 Markdown 源码。
 */

export type ProgressMode = 'auto' | 'countdown' | 'streak' | 'percent' | 'stages'
export type ProgressPeriod = 'day' | 'week' | 'month'

export interface ProgressStage {
  name: string
  target?: string
  status?: string
  note?: string
}

export interface ProgressSpec {
  title: string
  start?: string
  target?: string
  done?: number
  total?: number
  unit: string
  mode: ProgressMode
  stage?: string
  note?: string
  period?: ProgressPeriod
  autoDate: boolean
  last?: string
  currentStage?: string
  stages: ProgressStage[]
}

export interface ProgressStageView extends ProgressStage {
  state: 'done' | 'current' | 'next'
}

export interface ProgressView {
  text: string
  mode: Exclude<ProgressMode, 'auto'>
  percent: number
  stages: ProgressStageView[]
  currentIndex: number
  note?: string
}

const KEY_ALIASES: Record<string, string> = {
  title: 'title',
  name: 'title',
  '名称': 'title',
  '标题': 'title',
  start: 'start',
  begin: 'start',
  from: 'start',
  '开始': 'start',
  '起始': 'start',
  target: 'target',
  end: 'target',
  deadline: 'target',
  due: 'target',
  '目标': 'target',
  '截止': 'target',
  '结束': 'target',
  done: 'done',
  current: 'done',
  value: 'done',
  progress: 'done',
  '已完成': 'done',
  '当前': 'done',
  '已坚持': 'done',
  total: 'total',
  goal: 'total',
  count: 'total',
  '总量': 'total',
  '总数': 'total',
  '共': 'total',
  unit: 'unit',
  '单位': 'unit',
  mode: 'mode',
  '模式': 'mode',
  stage: 'stage',
  '阶段': 'stage',
  note: 'note',
  '备注': 'note',
  '说明': 'note',
  period: 'period',
  cycle: 'period',
  repeat: 'period',
  '周期': 'period',
  autodate: 'autoDate',
  auto_date: 'autoDate',
  autotime: 'autoDate',
  auto: 'autoDate',
  '自动日期': 'autoDate',
  '自动时间': 'autoDate',
  last: 'last',
  '上次': 'last',
  currentstage: 'currentStage',
  '当前阶段': 'currentStage',
  stages: 'stages'
}

const MODE_ALIASES: Record<string, ProgressMode> = {
  auto: 'auto',
  '自动': 'auto',
  countdown: 'countdown',
  '倒计时': 'countdown',
  '剩余': 'countdown',
  streak: 'streak',
  '坚持': 'streak',
  '累计': 'streak',
  percent: 'percent',
  '百分比': 'percent',
  '完成': 'percent',
  stages: 'stages',
  stage: 'stages',
  '阶段': 'stages'
}

const PERIOD_ALIASES: Record<string, ProgressPeriod> = {
  day: 'day',
  daily: 'day',
  '天': 'day',
  '日': 'day',
  week: 'week',
  weekly: 'week',
  '周': 'week',
  month: 'month',
  monthly: 'month',
  '月': 'month'
}

function unquote(value: string): string {
  const text = value.trim()
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'")) ||
    (text.startsWith('“') && text.endsWith('”'))
  ) {
    return text.slice(1, -1).trim()
  }
  return text
}

function toNumber(value: string | undefined): number | undefined {
  if (!value) return undefined
  const match = /-?\d+(?:\.\d+)?/.exec(value.replace(/,/g, ''))
  return match ? Number(match[0]) : undefined
}

function toBoolean(value: string | undefined): boolean {
  if (!value) return false
  return /^(1|true|yes|on|是|开启|打开|自动)$/i.test(value.trim())
}

function isAutoDate(value: string | undefined): boolean {
  if (!value) return false
  return /^(auto|today|now|自动|今天|当前)$/i.test(value.trim())
}

function parseStageRow(value: string): ProgressStage | null {
  const parts = value.split(/\s*[|｜]\s*/).map((part) => part.trim()).filter(Boolean)
  if (!parts.length) return null
  const [name, second, third, fourth] = parts
  if (parts.length >= 4) return { name, target: second, status: third, note: fourth }
  if (parts.length === 3) return { name, target: second, note: third }
  if (parts.length === 2) return { name, note: second }
  return { name }
}

export function parseProgressSpec(source: string): ProgressSpec {
  const fields: Record<string, string> = {}
  const stages: ProgressStage[] = []
  let inStages = false

  for (const line of source.split(/\r?\n/)) {
    const stageMatch = /^\s*-\s*(.+)$/.exec(line)
    if (inStages && stageMatch) {
      const stage = parseStageRow(stageMatch[1])
      if (stage) stages.push(stage)
      continue
    }

    const matched = /^\s*([A-Za-z\u4e00-\u9fa5][\w\u4e00-\u9fa5-]*)\s*:\s*(.*?)\s*$/.exec(line)
    if (!matched) continue
    const rawKey = matched[1]
    const key = KEY_ALIASES[rawKey.toLowerCase()] ?? KEY_ALIASES[rawKey] ?? rawKey.toLowerCase()
    if (key === 'stages') {
      inStages = true
      if (matched[2].trim()) {
        for (const row of matched[2].split(';')) {
          const stage = parseStageRow(row)
          if (stage) stages.push(stage)
        }
      }
      continue
    }
    inStages = false
    fields[key] = unquote(matched[2])

    const numberedStage = /^stage\d+$/i.exec(rawKey)
    if (numberedStage) {
      const stage = parseStageRow(unquote(matched[2]))
      if (stage) stages.push(stage)
    }
  }

  const modeKey = (fields.mode ?? 'auto').toLowerCase()
  const mode = MODE_ALIASES[modeKey] ?? MODE_ALIASES[fields.mode ?? ''] ?? 'auto'
  const periodKey = (fields.period ?? '').toLowerCase()
  const period = PERIOD_ALIASES[periodKey] ?? PERIOD_ALIASES[fields.period ?? '']
  const total = toNumber(fields.total)
  const done = toNumber(fields.done)
  const hasDates = Boolean(fields.start || fields.target)

  return {
    title: fields.title || '目标',
    start: fields.start || undefined,
    target: fields.target || undefined,
    done,
    total: total && total > 0 ? total : undefined,
    unit: fields.unit || (hasDates ? '天' : '次'),
    mode,
    stage: fields.stage || undefined,
    note: fields.note || undefined,
    period,
    autoDate: toBoolean(fields.autoDate) || isAutoDate(fields.start),
    last: fields.last || undefined,
    currentStage: fields.currentStage || undefined,
    stages
  }
}

function parseDate(value: string | undefined): { stamp: number } | null {
  if (!value) return null
  const matched = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(value.trim())
  if (!matched) return null
  const year = Number(matched[1])
  const month = Number(matched[2])
  const day = Number(matched[3])
  const stamp = Date.UTC(year, month - 1, day)
  const check = new Date(stamp)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return { stamp }
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function localDate(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function todayStamp(now: Date): number {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
}

function dayDiff(from: number, to: number): number {
  return Math.round((to - from) / 86400000)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function percentOf(done: number | undefined, total: number | undefined): number {
  if (!total || total <= 0 || done === undefined) return 0
  return clamp(Math.round((done / total) * 100), 0, 100)
}

export function currentPeriodKey(period: ProgressPeriod = 'day', now: Date = new Date()): string {
  if (period === 'month') {
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}`
  }
  if (period === 'week') {
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const offset = (monday.getDay() + 6) % 7
    monday.setDate(monday.getDate() - offset)
    return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`
  }
  return localDate(now)
}

export function currentStageIndex(spec: ProgressSpec): number {
  if (!spec.stages.length) return -1
  const name = spec.currentStage || spec.stage || ''
  const found = spec.stages.findIndex((stage) => stage.name === name)
  return found >= 0 ? found : 0
}

function stageStatus(index: number, current: number): 'done' | 'current' | 'next' {
  if (index < current) return 'done'
  if (index === current) return 'current'
  return 'next'
}

function stageLabel(stage: ProgressStage, index: number, current: number): string {
  if (stage.status) return stage.status
  if (index < current) return '已完成'
  if (index === current) return '进行中'
  return '待开始'
}

/**
 * 把配置翻译成一条状态文案；完整阶段模式额外返回阶段表数据。
 * auto：有截止日期时显示倒计时；到截止日后改为完成百分比；无日期时按剩余次数/累计次数判断。
 */
export function buildProgressView(spec: ProgressSpec, now: Date = new Date()): ProgressView {
  const today = todayStamp(now)
  const startValue = isAutoDate(spec.start) ? localDate(now) : (spec.start || (spec.autoDate ? localDate(now) : undefined))
  const start = parseDate(startValue)
  const target = parseDate(spec.target)

  if (spec.stages.length) {
    const current = currentStageIndex(spec)
    const currentStage = spec.stages[current]
    let percent = percentOf(spec.done, spec.total)
    if (spec.done === undefined && spec.total === undefined) {
      percent = spec.stages.length <= 1 ? 100 : Math.round((current / (spec.stages.length - 1)) * 100)
    }
    return {
      text: `到达「${currentStage?.name ?? '当前阶段'}」，完成 ${percent}%`,
      mode: 'stages',
      percent,
      stages: spec.stages.map((stage, index) => ({
        ...stage,
        state: stageStatus(index, current),
        status: stageLabel(stage, index, current)
      })),
      currentIndex: current,
      note: spec.note
    }
  }

  let total = spec.total
  if (!total && start && target) total = Math.max(1, dayDiff(start.stamp, target.stamp) + 1)

  let done = spec.done
  if (done === undefined && start) {
    done = clamp(dayDiff(start.stamp, today) + 1, 0, total ?? Number.MAX_SAFE_INTEGER)
  }
  if (done === undefined && total !== undefined) done = 0

  const remainingByDate = target
    ? clamp(dayDiff(today, target.stamp), 0, total ?? Number.MAX_SAFE_INTEGER)
    : undefined
  const remainingByCount =
    total !== undefined && done !== undefined ? clamp(total - done, 0, total) : undefined
  const remaining = remainingByDate ?? remainingByCount
  const percent = percentOf(done, total)

  let mode: Exclude<ProgressMode, 'auto'>
  if (spec.mode !== 'auto') {
    mode = spec.mode
  } else if (target && today >= target.stamp) {
    mode = 'percent'
  } else if (target) {
    mode = 'countdown'
  } else if (total !== undefined && done !== undefined && done >= total) {
    mode = 'percent'
  } else if (total !== undefined && done !== undefined) {
    mode = 'countdown'
  } else if (start) {
    mode = 'streak'
  } else {
    mode = 'percent'
  }

  const unit = spec.unit || '天'
  if (mode === 'countdown') {
    if (remaining !== undefined) {
      return {
        text: `距离「${spec.title}」还有 ${remaining} ${unit}${total !== undefined ? `（共 ${total} ${unit}）` : ''}`,
        mode,
        percent,
        stages: [],
        currentIndex: -1
      }
    }
    return { text: `「${spec.title}」还没有可计算的目标`, mode, percent, stages: [], currentIndex: -1 }
  }

  if (mode === 'streak') {
    if (done !== undefined) {
      return {
        text: `已经坚持 ${done} ${unit}${total !== undefined ? `（共 ${total} ${unit}）` : ''}`,
        mode,
        percent,
        stages: [],
        currentIndex: -1
      }
    }
    return { text: `「${spec.title}」还没有可计算的起点`, mode, percent, stages: [], currentIndex: -1 }
  }

  const stage = spec.stage || (target && today >= target.stamp ? '目标' : '')
  if (total === undefined) {
    return { text: `「${spec.title}」还没有可计算的总量`, mode: 'percent', percent: 0, stages: [], currentIndex: -1 }
  }
  const prefix = stage ? `到达${stage}，` : ''
  return { text: `${prefix}完成 ${percent}%`, mode: 'percent', percent, stages: [], currentIndex: -1 }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function actionHtml(spec: ProgressSpec, view: ProgressView, now: Date, lineIndex: number): string {
  if (lineIndex < 0) return ''
  const lineAttr = `data-progress-line="${lineIndex}"`

  if (spec.period && view.mode !== 'stages') {
    const checked = spec.last === currentPeriodKey(spec.period, now)
    return (
      `<label class="mdpad-progress-check" title="完成本周期">` +
      `<input type="checkbox" class="progress-period-check" ${lineAttr} data-progress-action="period"` +
      `${checked ? ' checked' : ''} aria-label="完成本周期">` +
      `</label>`
    )
  }

  if (
    spec.done !== undefined &&
    spec.total !== undefined &&
    view.mode !== 'percent' &&
    view.mode !== 'stages'
  ) {
    return `<button class="mdpad-progress-action" type="button" ${lineAttr} data-progress-action="increment" title="完成一次">+1</button>`
  }

  if (view.mode === 'stages' && view.currentIndex >= 0 && view.currentIndex < view.stages.length - 1) {
    return `<button class="mdpad-progress-action" type="button" ${lineAttr} data-progress-action="next-stage" title="切换到下一阶段">下一阶段</button>`
  }

  return ''
}

function stageTableHtml(view: ProgressView): string {
  if (!view.stages.length) return ''
  const rows = view.stages.map((stage, index) => {
    const target = stage.target ? escapeHtml(stage.target) : ''
    const note = stage.note ? escapeHtml(stage.note) : ''
    return (
      `<tr class="mdpad-progress-stage-row mdpad-progress-stage-${stage.state}" data-stage-index="${index}">` +
      `<td class="mdpad-progress-stage-name">${escapeHtml(stage.name)}</td>` +
      `<td class="mdpad-progress-stage-target">${target}</td>` +
      `<td class="mdpad-progress-stage-status">${escapeHtml(stage.status ?? '')}</td>` +
      `<td class="mdpad-progress-stage-note">${note}</td>` +
      `</tr>`
    )
  }).join('')

  return (
    `<div class="mdpad-progress-stage-table">` +
    `<table><thead><tr><th>阶段</th><th>目标</th><th>状态</th><th>说明</th></tr></thead>` +
    `<tbody>${rows}</tbody></table></div>` +
    (view.note ? `<div class="mdpad-progress-stage-notes">备注：${escapeHtml(view.note)}</div>` : '')
  )
}

/** 单行组件 HTML；阶段模式在单行下额外挂一张阶段表。 */
export function renderProgressHtml(
  spec: ProgressSpec,
  now: Date = new Date(),
  lineIndex = -1
): string {
  const view = buildProgressView(spec, now)
  const action = actionHtml(spec, view, now, lineIndex)
  return (
    `<div class="mdpad-progress mdpad-progress-${view.mode}" data-progress-mode="${view.mode}"` +
    ` data-progress-line="${lineIndex}" data-progress-spec="${escapeHtml(JSON.stringify(spec))}"` +
    ` style="--progress:${view.percent}%" role="status"` +
    ` aria-label="${escapeHtml(view.text)}">` +
    `<span class="mdpad-progress-mark" aria-hidden="true"></span>` +
    `<span class="mdpad-progress-text">${escapeHtml(view.text)}</span>` +
    `${action}</div>` +
    stageTableHtml(view)
  )
}

export interface ProgressBlockRange {
  start: number
  end: number
  content: string
  indent: string
}

/** 用块起始行定位 `:::progress ... :::`，用于交互后回写源码。 */
export function findProgressBlock(lines: string[], openLine: number): ProgressBlockRange | null {
  const first = (lines[openLine] ?? '').trim()
  if (!/^:{3,}\s*progress\s*$/i.test(first)) return null
  for (let end = openLine + 1; end < lines.length; end += 1) {
    if (/^:{3,}\s*$/i.test((lines[end] ?? '').trim())) {
      const body = lines.slice(openLine + 1, end).join('\n')
      const firstContent = lines.slice(openLine + 1, end).find((line) => line.trim()) ?? ''
      const indent = /^(\s*)/.exec(firstContent)?.[1] ?? ''
      return { start: openLine, end, content: body.trim(), indent }
    }
  }
  return null
}

/**
 * 先写回字段，再由调用方 emit('update-content')。支持新增、改值与删除（null）。
 * 这样预览里的打卡、+1、下一阶段都能真正计入 Markdown 原文。
 */
export function updateProgressFields(
  source: string,
  openLine: number,
  patch: Record<string, string | null>
): string {
  const lines = source.split('\n')
  const block = findProgressBlock(lines, openLine)
  if (!block) return source
  let end = block.end

  for (const [key, value] of Object.entries(patch)) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const fieldRe = new RegExp(`^(\\s*${escapedKey}\\s*:\\s*)([\\s\\S]*?)(\\r?)$`, 'i')
    let found = -1
    for (let index = block.start + 1; index < end; index += 1) {
      if (fieldRe.test(lines[index])) {
        found = index
        break
      }
    }
    if (value === null) {
      if (found >= 0) {
        lines.splice(found, 1)
        end -= 1
      }
      continue
    }
    if (found >= 0) {
      lines[found] = lines[found].replace(
        fieldRe,
        (_matched, prefix: string, _old: string, cr: string) => `${prefix}${value}${cr}`
      )
    } else {
      lines.splice(end, 0, `${block.indent}${key}: ${value}`)
      end += 1
    }
  }
  return lines.join('\n')
}
