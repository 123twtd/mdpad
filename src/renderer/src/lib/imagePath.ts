/**
 * Markdown 图片路径解析：编辑模式与预览模式必须用同一套规则，
 * 否则同一张图在两侧会一个显示、一个只剩源码。
 */

/** 取文件所在目录（同时支持 Windows 反斜杠与 POSIX 斜杠） */
export function dirOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return idx > 0 ? filePath.slice(0, idx) : ''
}

/** 规范化路径中的 . / ..，保留 Windows 盘符 */
export function normalizePath(input: string): string {
  const slashed = input.replace(/\\/g, '/')
  const drive = /^[A-Za-z]:/.exec(slashed)?.[0] ?? ''
  const isPosixAbsolute = !drive && slashed.startsWith('/')
  const rest = drive ? slashed.slice(drive.length) : slashed
  const parts = rest.split('/')
  const out: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop()
      else if (!isPosixAbsolute) out.push('..')
      continue
    }
    out.push(part)
  }
  const joined = out.join('/')
  if (drive) return `${drive}/${joined}`
  if (isPosixAbsolute) return `/${joined}`
  return joined
}

/** 绝对路径 -> file:// URL；保留中文/空格，转义 # 与 ? */
export function toFileUrl(absPath: string): string {
  const normalized = absPath.replace(/\\/g, '/')
  const encoded = encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F')
  return normalized.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`
}

/**
 * 把 Markdown 中的图片 src 重写为浏览器可加载的绝对 URL。
 * - data: / http(s): / file: 等已有协议保持不变
 * - Windows 绝对路径（C:/...）直接转 file://
 * - 相对路径以当前文档目录为基准，而不是预览页所在的 out/renderer 目录
 */
export function resolveImageSrc(src: string, docPath: string | null): string | null {
  const raw = src.trim()
  if (!raw) return null
  // Windows 绝对路径要先于“协议”判断，否则 C:/ 会被当成 c: 协议
  if (/^[A-Za-z]:[\\/]/.test(raw)) return toFileUrl(normalizePath(raw))
  // 已有协议（data: / https: / http: / file: / mailto: 等）不重写
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null
  if (!docPath) return null
  if (raw.startsWith('//')) return null // UNC / 协议相对地址交给浏览器
  const dir = dirOf(docPath)
  if (!dir) return null
  return toFileUrl(normalizePath(`${dir}/${raw}`))
}

/** 文件路径 -> file:// 地址；相对路径按文档目录补齐 */
export function toDisplaySrc(src: string, docPath: string | null): string {
  return resolveImageSrc(src, docPath) ?? src
}
