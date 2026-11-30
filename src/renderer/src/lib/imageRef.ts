/**
 * Markdown 图片引用扫描：编辑模式的缩略图、查看器的图片清单、右键命中判定
 * 都基于同一份解析结果，避免三处各写一套正则后行为漂移。
 */

/** 普通图片引用：`![alt](路径)`，路径里允许 <...> 包裹的空格写法 */
const IMAGE_LINK_SOURCE = String.raw`!\[([^\]]*)\]\((<[^>]+>|[^()\s]+)\)`
const IMAGE_EXT = /\.(?:png|jpg|jpeg|gif|webp|bmp|svg|avif)(?:[?#].*)?$/i

export interface ImageRef {
  alt: string
  /** Markdown 里写的原始 src（已去掉 <> 包裹） */
  src: string
  /** 在所在行文本中的偏移与长度，调用方加上行起点得到文档位置 */
  index: number
  length: number
}

/** 取 Markdown 里的引用主体，去掉 <> 包裹 */
export function unwrapImageSrc(src: string): string {
  const raw = src.trim()
  return raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1).trim() : raw
}

/**
 * 图片引用是不是一张能显示的图：
 * - data:image 内嵌图
 * - http(s) / file: 这类明确地址
 * - 本地路径且扩展名是图片
 * 其余（`![说明](notes.md)`）当作普通文字引用，保持源码。
 */
export function looksLikeImage(src: string): boolean {
  const raw = unwrapImageSrc(src)
  if (!raw) return false
  if (/^data:image\//i.test(raw)) return true
  if (/^(?:https?:|file:)/i.test(raw)) return true
  return IMAGE_EXT.test(raw)
}

/** 行内所有「看起来是图片」的引用 */
export function scanImageRefs(text: string): ImageRef[] {
  const out: ImageRef[] = []
  if (!text.includes('](')) return out
  const re = new RegExp(IMAGE_LINK_SOURCE, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++
      continue
    }
    const src = unwrapImageSrc(m[2])
    if (!looksLikeImage(src)) continue
    out.push({ alt: m[1] || 'image', src, index: m.index, length: m[0].length })
  }
  return out
}

/** 缩略图右下角徽标：本地图显示扩展名，远程地址显示 LINK */
export function imageExtLabel(src: string): string {
  const raw = unwrapImageSrc(src)
  const ext = /\.(png|jpg|jpeg|gif|webp|bmp|svg|avif)(?:[?#].*)?$/i.exec(raw)?.[1]
  if (ext) return ext.toUpperCase()
  if (/^https?:/i.test(raw)) return 'LINK'
  if (/^file:/i.test(raw)) return 'FILE'
  return 'IMG'
}
