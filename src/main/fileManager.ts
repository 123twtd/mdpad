import fs from 'node:fs'
import path from 'node:path'
import iconv from 'iconv-lite'
import type { FileCategory, FileReadResult, FileSaveParams } from '../shared/types'

/**
 * 文件管理器：处理文件读写、编码检测、类型判断
 */

/** 根据扩展名判断文件类型分类 */
export function detectFileCategory(filePath: string): FileCategory {
  const ext = path.extname(filePath).toLowerCase()
  const map: Record<string, FileCategory> = {
    '.md': 'markdown',
    '.markdown': 'markdown',
    '.json': 'json',
    '.yaml': 'yaml',
    '.yml': 'yaml',
    '.xml': 'xml',
    '.svg': 'xml',
    '.html': 'html',
    '.htm': 'html',
    '.css': 'css',
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.py': 'python',
    '.txt': 'text',
    '.log': 'text',
    '.ini': 'text',
    '.cfg': 'text',
    '.conf': 'text',
    '.env': 'text',
    '.csv': 'text',
    '.sh': 'text',
    '.bat': 'text',
    '.ps1': 'text',
    '.sql': 'text',
    '.toml': 'text',
    '.properties': 'text'
  }
  return map[ext] ?? 'other'
}

/** 检测文件编码：检查 BOM 或使用启发式检测 */
function detectEncoding(buffer: Buffer): 'utf-8' | 'gbk' {
  // 检查 UTF-8 BOM
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return 'utf-8'
  }
  // 检查 UTF-16 BOM
  if (buffer.length >= 2) {
    if ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff)) {
      return 'utf-8' // 简化处理，UTF-16 按 utf-8 读取
    }
  }
  // 尝试 UTF-8 解码，如果失败则认为是 GBK
  try {
    const text = buffer.toString('utf-8')
    // 检查是否有替换字符（U+FFFD），这是无效 UTF-8 的标志
    if (text.includes('\uFFFD')) {
      return 'gbk'
    }
    return 'utf-8'
  } catch {
    return 'gbk'
  }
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
  const encoding = detectEncoding(buffer)
  const size = buffer.length

  let content: string
  if (encoding === 'gbk') {
    content = iconv.decode(buffer, 'gbk')
  } else {
    // 去除 BOM
    content = buffer.toString('utf-8')
    if (content.charCodeAt(0) === 0xfeff) {
      content = content.slice(1)
    }
  }

  const lineEnding = detectLineEnding(content)
  return { content, encoding, lineEnding, size }
}

/** 保存文件 */
export function saveFile(params: FileSaveParams): void {
  let { content, encoding, lineEnding } = params
  const { filePath } = params

  // 统一行尾符
  if (lineEnding === 'CRLF') {
    content = content.replace(/(?<!\r)\n/g, '\r\n')
  } else {
    content = content.replace(/\r\n/g, '\n')
  }

  let buffer: Buffer
  if (encoding === 'gbk') {
    buffer = iconv.encode(content, 'gbk')
  } else {
    buffer = Buffer.from(content, 'utf-8')
  }

  fs.writeFileSync(filePath, buffer)
}

/** 获取文件名 */
export function getFileName(filePath: string): string {
  return path.basename(filePath)
}
