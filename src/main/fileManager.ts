import fs from 'node:fs'
import path from 'node:path'
import iconv from 'iconv-lite'
import type { FileReadResult, FileSaveParams, TextEncoding } from '../shared/types'

/**
 * 文件管理器：处理文件读写、编码检测
 */

/** 同目录临时文件 + rename：避免写到一半时崩溃导致原文件被截断 */
function writeFileAtomic(filePath: string, buffer: Buffer): void {
  const dir = path.dirname(filePath)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`
  )
  try {
    fs.writeFileSync(tempPath, buffer)
    fs.renameSync(tempPath, filePath)
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath)
    } catch {
      /* 临时文件清理失败不掩盖原始错误 */
    }
    throw error
  }
}

/** 检测文件编码：优先看 BOM，其次用 UTF-16 的零字节分布做启发式判断 */
function detectEncoding(buffer: Buffer): TextEncoding {
  // UTF-8 BOM
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return 'utf-8'
  }
  // UTF-16 BOM
  if (buffer.length >= 2) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) return 'utf-16le'
    if (buffer[0] === 0xfe && buffer[1] === 0xff) return 'utf-16be'
  }
  // 无 BOM 的 UTF-16 常见于 Windows 记事本导出的文件：
  // 文本字节与 0x00 交替出现，用零字节的奇偶分布判断
  if (buffer.length >= 4) {
    const sample = Math.min(buffer.length, 512)
    let evenNul = 0
    let oddNul = 0
    for (let i = 0; i < sample; i++) {
      if (buffer[i] !== 0) continue
      if (i % 2 === 0) evenNul++
      else oddNul++
    }
    const threshold = sample * 0.25
    if (oddNul > threshold && evenNul < sample * 0.05) return 'utf-16le'
    if (evenNul > threshold && oddNul < sample * 0.05) return 'utf-16be'
  }
  // 尝试 UTF-8 解码，如果失败则认为是 GBK
  const text = buffer.toString('utf-8')
  // 检查是否有替换字符（U+FFFD），这是无效 UTF-8 的标志
  if (text.includes('\uFFFD')) {
    return 'gbk'
  }
  return 'utf-8'
}

/** 去掉字符串开头的 BOM（UTF-16 解码后常带 U+FEFF） */
function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
}

/** 检测行尾符 */
function detectLineEnding(content: string): 'CRLF' | 'LF' {
  const crlfCount = (content.match(/\r\n/g) || []).length
  const lfCount = (content.match(/(?<!\r)\n/g) || []).length
  return crlfCount >= lfCount ? 'CRLF' : 'LF'
}

/** 读取文件 */
export function readFile(filePath: string): FileReadResult {
  const buffer = fs.readFileSync(filePath)
  const stat = fs.statSync(filePath)
  const encoding = detectEncoding(buffer)
  const size = buffer.length

  let content: string
  switch (encoding) {
    case 'gbk':
      content = iconv.decode(buffer, 'gbk')
      break
    case 'utf-16le':
      content = stripBom(iconv.decode(buffer, 'utf-16le'))
      break
    case 'utf-16be':
      content = stripBom(iconv.decode(buffer, 'utf-16be'))
      break
    default:
      content = stripBom(buffer.toString('utf-8'))
      break
  }

  const lineEnding = detectLineEnding(content)
  return { content, encoding, lineEnding, size, mtimeMs: stat.mtimeMs }
}

/** 保存文件 */
export function saveFile(params: FileSaveParams): void {
  let { content, encoding, lineEnding } = params
  const { filePath } = params

  // 写入前读取原文件是否带 UTF-8 BOM：读取时会剥离 BOM，保存时补回，
  // 避免 Windows 上原本带 BOM 的 UTF-8 文件被静默改成无 BOM。
  let utf8Bom = false
  if (encoding === 'utf-8') {
    try {
      const existing = fs.readFileSync(filePath)
      utf8Bom =
        existing.length >= 3 &&
        existing[0] === 0xef &&
        existing[1] === 0xbb &&
        existing[2] === 0xbf
    } catch {
      /* 新文件或无法读取时按无 BOM 处理 */
    }
  }

  // 统一行尾符
  if (lineEnding === 'CRLF') {
    content = content.replace(/(?<!\r)\n/g, '\r\n')
  } else {
    content = content.replace(/\r\n/g, '\n')
  }

  let buffer: Buffer
  switch (encoding) {
    case 'gbk': {
      buffer = iconv.encode(content, 'gbk')
      // iconv 对 GBK 不能表示的字符会静默写成 '?'，这里做一次往返校验，避免保存即丢字
      const roundTrip = iconv.decode(buffer, 'gbk')
      if (roundTrip !== content) {
        throw new Error('当前文件编码为 GBK，正文包含 GBK 无法表示的字符；请先另存为 UTF-8')
      }
      break
    }
    case 'utf-16le':
      // 保留 BOM，否则 Windows 记事本等工具可能无法识别 UTF-16LE
      buffer = iconv.encode(`\ufeff${content}`, 'utf-16le')
      break
    case 'utf-16be':
      buffer = iconv.encode(`\ufeff${content}`, 'utf-16be')
      break
    default:
      buffer = Buffer.from(content, 'utf-8')
      if (utf8Bom) {
        buffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), buffer])
      }
      break
  }

  writeFileAtomic(filePath, buffer)
}
