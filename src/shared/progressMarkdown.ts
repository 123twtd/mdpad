import type { MarkdownIt as MarkdownItInstance, Token } from 'markdown-it'
import { parseProgressSpec, renderProgressHtml } from './progressDirective'

/** `:::progress` 块在预览与 HTML 导出中的同一套解析/渲染规则。 */
interface ProgressBlockState {
  bMarks: number[]
  tShift: number[]
  eMarks: number[]
  src: string
  line: number
  push: (type: string, tag: string, nesting: number) => {
    block: boolean
    map?: number[]
    content: string
  }
  getLines: (begin: number, end: number, indent: number, keepLastLF: boolean) => string
}

export function installProgressBlock(md: MarkdownItInstance): void {
  const rule = (state: ProgressBlockState, startLine: number, endLine: number, silent: boolean): boolean => {
    const start = state.bMarks[startLine] + state.tShift[startLine]
    const firstLine = state.src.slice(start, state.eMarks[startLine]).trim()
    if (!/^:{3,}\s*progress\s*$/i.test(firstLine)) return false

    let closeLine = -1
    for (let line = startLine + 1; line < endLine; line += 1) {
      const lineStart = state.bMarks[line] + state.tShift[line]
      if (/^:{3,}\s*$/.test(state.src.slice(lineStart, state.eMarks[line]).trim())) {
        closeLine = line
        break
      }
    }
    if (closeLine < 0) return false
    if (silent) return true

    const token = state.push('mdpad_progress', 'div', 0)
    token.block = true
    token.map = [startLine, closeLine + 1]
    token.content = state.getLines(startLine + 1, closeLine, 0, false).trim()
    state.line = closeLine + 1
    return true
  }

  md.block.ruler.before('fence', 'mdpad-progress', rule as never)
  md.renderer.rules.mdpad_progress = (tokens: Token[], idx: number, _options: unknown, env: unknown) => {
    const now = (env as { progressNow?: Date } | undefined)?.progressNow ?? new Date()
    return renderProgressHtml(parseProgressSpec(tokens[idx].content), now, tokens[idx].map?.[0] ?? -1)
  }
}
