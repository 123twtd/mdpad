import type { MarkdownIt as MarkdownItInstance } from 'markdown-it'

/**
 * 编辑器、预览和 HTML 导出共用的 Markdown 兼容层。
 *
 * 标准 Markdown 有两个容易造成“所见非所得”的行为：
 * 1. 有序列表只保留第一项的起始值，后续项由浏览器自动递增；
 * 2. 段首 0–3 个空格会被直接丢掉。
 *
 * MdPad 保留源文件里的数字和缩进意图：列表项写入 `value`，段首空格转为
 * 首行缩进，4 列以上转为整段左内边距。
 */

export const DEFAULT_TAB_SIZE = 4

/** 设置文件可能被外部改坏；界面提供 2 / 4 / 8，防御性接受 1–8 */
export function normalizeTabSize(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.min(8, Math.max(1, Math.floor(n))) : DEFAULT_TAB_SIZE
}

/** 把一行开头的制表符按列宽展开，行中间的内容不动 */
function expandLeadingWhitespace(line: string, tabSize: number): string {
  let index = 0
  let columns = 0
  while (index < line.length) {
    const char = line[index]
    if (char === ' ') {
      columns += 1
      index += 1
      continue
    }
    if (char === '\t') {
      columns += tabSize - (columns % tabSize)
      index += 1
      continue
    }
    break
  }
  return ' '.repeat(columns) + line.slice(index)
}

/**
 * 列表行的行首 Tab 按“父项内容列”展开，而不是按当前设置的列宽硬展开。
 * 否则设置成 8 时，一个 Tab 会变成 8 列，Markdown 会把它当成续行而不是子项。
 * 列表之外的行、以及没有父列表项的 Tab 仍按设置宽度展开。
 */
function expandLeadingListTabs(line: string, previous: string, tabSize: number): string {
  const match = /^(\t+)(.*)$/.exec(line)
  if (!match) return expandLeadingWhitespace(line, tabSize)
  const rest = match[2]
  if (!/^(?:[-+*]|\d+[.)])\s+/.test(rest)) return expandLeadingWhitespace(line, tabSize)

  const parent = /^( *)((?:[-+*])|(?:\d+[.)]))(\s+)/.exec(previous)
  if (!parent) return expandLeadingWhitespace(line, tabSize)

  // 父项内容列 = 父项行首缩进 + 标记宽度 + 标记后的空格
  const parentContent = parent[1].length + parent[2].length + parent[3].length
  // 第一层 Tab 精确落到父项内容列；同一行多余 Tab 每层加 2 列，避免 8 列宽时越界
  const indent = parentContent + Math.max(0, match[1].length - 1) * 2
  return ' '.repeat(indent) + rest
}

/**
 * 统一行首 Tab 的列宽。
 * 围栏代码块内部保持原样，避免把代码里的制表符改成空格。
 */
export function normalizeLeadingTabs(text: string, tabSize = DEFAULT_TAB_SIZE): string {
  const size = normalizeTabSize(tabSize)
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let fence: string | null = null
  let previous = ''
  const out: string[] = []

  for (const line of lines) {
    const marker = /^( {0,3})(`{3,}|~{3,})/.exec(line)
    if (fence) {
      out.push(line)
      if (marker && marker[2][0] === fence[0] && marker[2].length >= fence.length) fence = null
      continue
    }
    if (marker) {
      fence = marker[2]
      out.push(line)
      previous = line
      continue
    }
    out.push(expandLeadingListTabs(line, previous, size))
    if (line.trim()) previous = out[out.length - 1]
  }

  return out.join('\n')
}

/** 段落开头有多少列缩进（已假设行首 Tab 已展开） */
function leadingColumns(line: string): number {
  return /^ */.exec(line)?.[0].length ?? 0
}

export interface MarkdownCompatOptions {
  tabSize?: number
}

/**
 * GFM 任务列表：把 `- [ ]` / `- [x]` 行首标记换成 checkbox。
 * 预览和 HTML 导出都走这一份，避免导出时把 `[ ]` 当普通文本显示。
 */
export function installTaskLists(md: MarkdownItInstance): void {
  md.core.ruler.after('inline', 'task-lists', (state) => {
    const core = state as unknown as {
      tokens: Array<{
        type: string
        content: string
        map?: number[]
        children?: Array<{ type: string; content: string }> | null
        attrJoin: (name: string, value: string) => void
      }>
      Token: new (type: string, tag: string, nesting: number) => { type: string; content: string }
    }
    const tokens = core.tokens
    for (let i = 2; i < tokens.length; i++) {
      if (tokens[i].type !== 'inline') continue
      if (tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue
      const children = tokens[i].children
      const first = children?.[0]
      if (!children || !first || first.type !== 'text') continue
      const matched = /^\[([ xX])\]\s+/.exec(first.content)
      if (!matched) continue
      first.content = first.content.slice(matched[0].length)
      tokens[i].content = tokens[i].content.slice(matched[0].length)
      const checkbox = new core.Token('html_inline', '', 0)
      const sourceLine = tokens[i - 2].map?.[0] ?? -1
      checkbox.content = `<input class="task-checkbox" type="checkbox" data-task-line="${sourceLine}"${matched[1] === ' ' ? '' : ' checked'} aria-label="切换任务状态"> `
      children.unshift(checkbox)
      tokens[i - 2].attrJoin('class', 'task-list-item')
    }
  })
}

/**
 * 给 MarkdownIt 安装 MdPad 的列表 / 缩进渲染规则。
 * 必须在创建 md 后、render 前调用；preview 与 export 共用同一份规则。
 */
export function installMarkdownCompat(md: MarkdownItInstance, options: MarkdownCompatOptions = {}): void {
  const fallbackTabSize = normalizeTabSize(options.tabSize)
  const defaultListItemOpen = md.renderer.rules.list_item_open

  // markdown-it 的 li token.info 就是源文件里写的数字（例如 "0" / "2" / "3"）。
  // 写入 value 后浏览器会逐项显示源数字，而不是从列表首项开始自动递增。
  md.renderer.rules.list_item_open = (tokens, idx, renderOptions, env, self) => {
    const token = tokens[idx]
    if (token.markup === '.' || token.markup === ')') {
      if (/^\d+$/.test(token.info)) token.attrSet('value', token.info)
    }
    return defaultListItemOpen
      ? defaultListItemOpen(tokens, idx, renderOptions, env, self)
      : self.renderToken(tokens, idx, renderOptions)
  }

  const defaultParagraphOpen = md.renderer.rules.paragraph_open
  md.renderer.rules.paragraph_open = (tokens, idx, renderOptions, env, self) => {
    const token = tokens[idx]
    // 只处理顶层正文段落；列表项和引用块内部的段落已经有结构缩进
    if (token.level === 0) {
      const lines = (env as { sourceLines?: string[]; tabSize?: number } | undefined)?.sourceLines
      const start = token.map?.[0]
      if (lines && start !== undefined) {
        const tabSize = normalizeTabSize((env as { tabSize?: number } | undefined)?.tabSize ?? fallbackTabSize)
        const spaces = leadingColumns(normalizeLeadingTabs(lines[start] ?? '', tabSize))
        const classes = String(token.attrGet('class') ?? '')
        if (spaces >= 4) {
          if (!classes.split(/\s+/).includes('md-indented')) {
            token.attrJoin('class', 'md-indented')
          }
          token.attrSet('style', `padding-left:${Math.min(spaces / 2, 6)}em`)
        } else if (spaces > 0) {
          if (!classes.split(/\s+/).includes('md-first-indent')) {
            token.attrJoin('class', 'md-first-indent')
          }
          token.attrSet('style', `text-indent:${(spaces / 2).toFixed(2).replace(/\.00$/, '')}em`)
        }
      }
    }
    return defaultParagraphOpen
      ? defaultParagraphOpen(tokens, idx, renderOptions, env, self)
      : self.renderToken(tokens, idx, renderOptions)
  }

  installTaskLists(md)
}
