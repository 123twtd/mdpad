/**
 * 文本统计统一口径：
 * - 先剥离内嵌 Base64 Data URI（避免一张截图把字符数/字数撑爆几十万）
 * - words（字数）：中文/CJK 单字 + 英文/数字连续词，符合日常“字数”认知
 * - chars（字符数）：含空白的 Unicode 码点数
 * - charsNoSpace（不含空白字符数）：去掉空白后的 Unicode 码点数
 */

const INLINE_DATA_URI_RE = /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s_-]+/gi
const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g
const LATIN_WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g

export interface TextStats {
  /** 语义字数：汉字/CJK 字 + 英文/数字词 */
  words: number
  /** 总字符数（含空白，不含 Base64 图片数据） */
  chars: number
  /** 字符数（不含空白，不含 Base64 图片数据） */
  charsNoSpace: number
  /** 行数 */
  lines: number
}

export function stripInlineImageData(text: string): string {
  if (!text || (text.indexOf('data:image/') < 0 && text.indexOf('DATA:IMAGE/') < 0)) return text
  return text.replace(INLINE_DATA_URI_RE, '')
}

/** 与 JS `\s` 对齐的空白码点，避免逐字符跑正则。 */
function isWhitespaceCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 11 ||
    code === 12 ||
    code === 13 ||
    code === 160 ||
    code === 5760 ||
    (code >= 8192 && code <= 8202) ||
    code === 8232 ||
    code === 8233 ||
    code === 8239 ||
    code === 8287 ||
    code === 12288 ||
    code === 65279
  )
}

/**
 * 一次遍历完成码点数、去空白码点数、行数。
 * 1.5MB 文档下 `Array.from(text)` 会额外分配上百万个单字符，启动时能打出 100ms+ 与大量 GC。
 */
function scanText(text: string): { chars: number; charsNoSpace: number; lines: number } {
  let chars = 0
  let charsNoSpace = 0
  let lines = text ? 1 : 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 10) lines += 1
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
    }
    chars += 1
    if (!isWhitespaceCode(code)) charsNoSpace += 1
  }
  return { chars, charsNoSpace, lines }
}

function wordsFromClean(clean: string): number {
  const cjk = clean.match(CJK_CHAR_RE)?.length ?? 0
  const latin = clean.match(LATIN_WORD_RE)?.length ?? 0
  return cjk + latin
}

export function countChars(text: string, ignoreWhitespace = false): number {
  const scan = scanText(stripInlineImageData(text))
  return ignoreWhitespace ? scan.charsNoSpace : scan.chars
}

export function countWords(text: string): number {
  return wordsFromClean(stripInlineImageData(text))
}

/**
 * AI 面板和状态栏会对同一份正文各算一次；切换对话、流式更新时还会重复触发。
 * 只缓存最近 4 份正文，既避免反复扫 1.5MB 字符串，也不会无限留住旧文档。
 */
const statsCache = new Map<string, TextStats>()
const STATS_CACHE_MAX = 4

export function analyzeTextStats(text: string): TextStats {
  const cached = statsCache.get(text)
  if (cached) return cached
  const clean = stripInlineImageData(text)
  const scan = scanText(clean)
  const stats: TextStats = {
    words: wordsFromClean(clean),
    chars: scan.chars,
    charsNoSpace: scan.charsNoSpace,
    lines: scan.lines
  }
  if (statsCache.size >= STATS_CACHE_MAX) {
    const oldest = statsCache.keys().next().value
    if (oldest !== undefined) statsCache.delete(oldest)
  }
  statsCache.set(text, stats)
  return stats
}
