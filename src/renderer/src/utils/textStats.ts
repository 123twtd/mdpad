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
  if (!text || !/data:image\//i.test(text)) return text
  return text.replace(INLINE_DATA_URI_RE, '')
}

export function countChars(text: string, ignoreWhitespace = false): number {
  const clean = stripInlineImageData(text)
  return Array.from(ignoreWhitespace ? clean.replace(/\s/g, '') : clean).length
}

export function countWords(text: string): number {
  const clean = stripInlineImageData(text)
  const cjk = clean.match(CJK_CHAR_RE)?.length ?? 0
  const latin = clean.match(LATIN_WORD_RE)?.length ?? 0
  return cjk + latin
}

export function analyzeTextStats(text: string): TextStats {
  const clean = stripInlineImageData(text)
  const lines = text ? text.split(/\r?\n/).length : 0
  return {
    words: countWords(clean),
    chars: Array.from(clean).length,
    charsNoSpace: Array.from(clean.replace(/\s/g, '')).length,
    lines
  }
}
