import fs from 'node:fs'
import path from 'node:path'
import iconv from 'iconv-lite'
import type {
  FileReadResult,
  FileRelocateParams,
  FileRelocateResult,
  FileSaveParams,
  TextEncoding
} from '../shared/types'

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

const MAX_TEXT_BYTES = 64 * 1024 * 1024

/**
 * 文本读取护栏：未知扩展名的 PDF/ZIP/EXE 如果直接按 UTF-8 解码，会变成几十万行乱码，
 * CodeMirror 很容易把渲染进程拖死。UTF-16 文本天然含 0x00，不能用零字节一刀切。
 */
function assertTextPayload(buffer: Buffer, encoding: TextEncoding): void {
  if (buffer.length > MAX_TEXT_BYTES) {
    throw new Error(`文件超过 ${Math.round(MAX_TEXT_BYTES / 1024 / 1024)} MB，不能用文本编辑器打开`)
  }
  if (encoding === 'utf-16le' || encoding === 'utf-16be') return
  const sample = Math.min(buffer.length, 8192)
  let suspicious = 0
  for (let i = 0; i < sample; i += 1) {
    const byte = buffer[i]
    if (byte === 0) {
      throw new Error('这是二进制文件，不能用文本编辑器打开；请使用对应的系统应用或预览')
    }
    if (byte < 7 || (byte > 13 && byte < 32)) suspicious += 1
  }
  if (sample > 0 && suspicious / sample > 0.02) {
    throw new Error('这是二进制文件，不能用文本编辑器打开；请使用对应的系统应用或预览')
  }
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

/**
 * 文件系统身份：dev + inode + birthtime。
 * Windows 的 inode 数值会超过 Number 的安全整数范围，所以统一用 BigInt stat，
 * 避免把身份序列化成浮点数后丢失精度。
 */
export function fileIdentity(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}

/** 异步判断路径是否存在；用于重命名前的目标冲突检查 */
async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.promises.access(targetPath)
    return true
  } catch {
    return false
  }
}

/** 读取文件 */
export function readFile(filePath: string): FileReadResult {
  const buffer = fs.readFileSync(filePath)
  const stat = fs.statSync(filePath, { bigint: true })
  const encoding = detectEncoding(buffer)
  assertTextPayload(buffer, encoding)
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
  return {
    content,
    encoding,
    lineEnding,
    size,
    mtimeMs: Number(stat.mtimeMs),
    identity: fileIdentity(stat)
  }
}

/** 重命名同一目录下的文件；返回新路径。异步执行，避免云盘占位文件卡住主进程。 */
export async function renameFile(filePath: string, nextName: string): Promise<string> {
  if (!(await pathExists(filePath))) throw new Error(`文件不存在: ${filePath}`)
  const next = nextName.trim()
  if (!next) throw new Error('文件名不能为空')
  if (next === '.' || next === '..' || /[\\/]/.test(next)) {
    throw new Error('文件名不能包含路径分隔符')
  }

  const dir = path.dirname(filePath)
  const oldName = path.basename(filePath)
  const oldExt = path.extname(oldName)
  // 只输入主文件名时沿用原扩展名；显式输入扩展名则尊重输入
  const finalName = path.extname(next) || !oldExt ? next : `${next}${oldExt}`
  const target = path.join(dir, finalName)
  if (path.resolve(target) === path.resolve(filePath)) return filePath
  if (await pathExists(target)) throw new Error(`目标文件已存在: ${finalName}`)

  await fs.promises.rename(filePath, target)
  return target
}

/** 外部移动后可能落在这些目录；跳过明显的依赖 / 构建 / 系统目录，避免全盘扫描 */
const RELOCATE_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'out',
  'release',
  'dist',
  'build',
  'coverage',
  '.screenshots',
  'appdata',
  'windows',
  'program files',
  'program files (x86)',
  '$recycle.bin',
  'system volume information'
])
const RELOCATE_MAX_ENTRIES = 8000
const RELOCATE_MAX_DIRS = 700
const RELOCATE_MAX_DEPTH = 5
const RELOCATE_MAX_MS = 2600

function pathKey(filePath: string): string {
  const resolved = path.resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function pruneRoots(roots: string[]): string[] {
  const unique = [...new Set(roots.filter(Boolean).map((root) => path.resolve(root)))]
  // 第一个根目录是旧文件所在目录，必须保留；其余目录去重后限制数量，
  // 避免历史记录很多时一次移动触发过多目录扫描。
  return unique.slice(0, 16)
}

/**
 * 文件被外部移动后，按文件身份（dev + inode + birthtime）找回新路径。
 * 同一卷内的移动身份不变；跨卷移动（复制 + 删除）会换身份，此时只在
 * 名称、大小、修改时间全部吻合且候选唯一时兜底，避免误认同名文件。
 *
 * 只在旧路径已经消失时调用；扫描有目录数、条目数、深度和耗时上限。
 */
export async function relocateFile(
  params: FileRelocateParams,
  searchRoots: string[]
): Promise<FileRelocateResult | null> {
  const oldPath = path.resolve(params.oldPath)
  try {
    const stat = await fs.promises.stat(oldPath, { bigint: true })
    if (stat.isFile()) {
      return {
        path: oldPath,
        size: Number(stat.size),
        mtimeMs: Number(stat.mtimeMs),
        identity: fileIdentity(stat),
        matchedBy: 'identity'
      }
    }
  } catch {
    // 旧路径不存在，继续找新位置
  }

  const roots = pruneRoots([
    path.dirname(oldPath),
    path.dirname(path.dirname(oldPath)),
    ...searchRoots
  ])
  const nameKey = params.fileName.toLowerCase()
  const candidates: Array<{
    path: string
    size: number
    mtimeMs: number
    identity: string
  }> = []
  const queue: Array<{ dir: string; depth: number }> = roots.map((dir) => ({ dir, depth: 0 }))
  const seenDirs = new Set<string>()
  const candidatePaths = new Set<string>()
  const startedAt = Date.now()
  let visited = 0
  let directories = 0

  while (queue.length > 0) {
    if (Date.now() - startedAt > RELOCATE_MAX_MS) break
    const current = queue.shift()
    if (!current) break
    if (current.depth > RELOCATE_MAX_DEPTH) continue
    const currentKey = pathKey(current.dir)
    if (seenDirs.has(currentKey)) continue
    seenDirs.add(currentKey)
    if (directories++ > RELOCATE_MAX_DIRS) break

    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (Date.now() - startedAt > RELOCATE_MAX_MS) break
      if (++visited > RELOCATE_MAX_ENTRIES) break
      if (entry.isSymbolicLink()) continue

      const fullPath = path.join(current.dir, entry.name)
      if (entry.isDirectory()) {
        if (RELOCATE_SKIP_DIRS.has(entry.name.toLowerCase())) continue
        if (entry.name.startsWith('.')) continue
        queue.push({ dir: fullPath, depth: current.depth + 1 })
        continue
      }
      if (!entry.isFile()) continue

      let stat: fs.BigIntStats
      try {
        stat = await fs.promises.stat(fullPath, { bigint: true })
      } catch {
        continue
      }
      if (!stat.isFile()) continue

      const identity = fileIdentity(stat)
      if (params.identity && identity === params.identity) {
        return {
          path: fullPath,
          size: Number(stat.size),
          mtimeMs: Number(stat.mtimeMs),
          identity,
          matchedBy: 'identity'
        }
      }

      // 跨卷移动会换 inode，用名称 + 大小 + 修改时间兜底；
      // 只有候选唯一时才自动采用，多个同名文件一律不猜。
      if (!nameKey || entry.name.toLowerCase() !== nameKey) continue
      if (params.size !== undefined && Number(stat.size) !== params.size) continue
      if (
        params.mtimeMs !== undefined &&
        Math.abs(Number(stat.mtimeMs) - params.mtimeMs) > 5000
      ) {
        continue
      }
      const candidateKey = pathKey(fullPath)
      if (candidatePaths.has(candidateKey)) continue
      candidatePaths.add(candidateKey)
      candidates.push({
        path: fullPath,
        size: Number(stat.size),
        mtimeMs: Number(stat.mtimeMs),
        identity
      })
    }
    if (visited > RELOCATE_MAX_ENTRIES) break
  }

  if (candidates.length !== 1) return null
  const candidate = candidates[0]
  if (!candidate) return null
  return { ...candidate, matchedBy: 'name' }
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
