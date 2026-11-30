import MarkdownIt from 'markdown-it'
import markdownItKatex from '@vscode/markdown-it-katex'
import hljs from 'highlight.js'
import { installMarkdownCompat } from '../shared/markdownCompat'
import { installProgressBlock } from '../shared/progressMarkdown'

/**
 * 导出 HTML 使用的 MarkdownIt 实例。
 *
 * 单独放在这里，便于让导出链路和预览共用同一套列表 / 缩进规则，
 * 也便于在不启动 Electron 的情况下验证插件模块形状。
 */
export function createMarkdown() {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: true,
    highlight(str: string, lang: string): string {
      if (lang && hljs.getLanguage(lang)) {
        try {
          return `<pre class="hljs"><code>${hljs.highlight(str, { language: lang }).value}</code></pre>`
        } catch {
          /* 回退到转义 */
        }
      }
      return `<pre class="hljs"><code>${md.utils.escapeHtml(str)}</code></pre>`
    }
  })

  // @vscode/markdown-it-katex 是 CJS 默认导出；主进程按 CJS 加载时
  // require(...) 得到的是 { default: plugin }，直接 md.use() 会报
  // "plugin.apply is not a function"。
  const katexPlugin =
    (markdownItKatex as unknown as { default?: typeof markdownItKatex }).default ?? markdownItKatex
  md.use(katexPlugin, { throwOnError: false, enableFencedBlocks: true })
  md.block.ruler.at('code', () => false)

  // 导出 HTML 需要离线显示内嵌图片，放行 data:image/；其余链接仍走默认安全校验
  const defaultValidateLink = md.validateLink.bind(md)
  md.validateLink = (url: string): boolean =>
    /^data:image\//i.test(url.trim()) ? true : defaultValidateLink(url)

  // 列表保留源数字、段首空格转为可见缩进，与预览保持一致
  installMarkdownCompat(md)
  // 导出静态页也要渲染进度卡，而不是把 :::progress 原样显示
  installProgressBlock(md)
  return md
}
