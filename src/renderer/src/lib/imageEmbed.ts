/**
 * 图片内嵌工具
 *
 * 设计目标：让 .md 单文件即可携带图片（等价于 docx 的内嵌附件）。
 * 做法是把图片编码为 Base64 Data URI 直接写进 Markdown 文本：
 *   ![截图](data:image/webp;base64,...)
 * 这样复制 / 发送这一个文件，对方用任何支持 data: 协议的渲染器都能看到图。
 *
 * 代价与对策：Base64 会使体积膨胀约 33%，一张 4K 截图原文可达数 MB，
 * 直接内嵌会拖垮编辑器和文件读写。因此粘贴 / 插入前统一做等比降采样重编码，
 * 上限由设置项 imageMaxWidth 控制（默认 1600px，对截图与文档配图足够清晰），
 * 默认编码支持 WebP 以显著减小单文件体积。
 */
import type { ImageEmbedFormat } from '../../../shared/types'

/** 允许作为图片内嵌的扩展名（拖放分流时使用） */
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']

export function isImageFile(nameOrPath: string): boolean {
  const lower = nameOrPath.toLowerCase()
  const dot = lower.lastIndexOf('.')
  if (dot === -1) return false
  return IMAGE_EXTENSIONS.includes(lower.slice(dot))
}

export function isImageMime(mime: string): boolean {
  return mime.startsWith('image/')
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export interface EmbeddedImage {
  dataUri: string
  mime: string
  width: number
  height: number
  /** 解码后的二进制字节数（用于体积提示） */
  bytes: number
  alt: string
}

function timestamp(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function baseName(file: File | Blob): string {
  if (file instanceof File && file.name) {
    const dot = file.name.lastIndexOf('.')
    return dot > 0 ? file.name.slice(0, dot) : file.name
  }
  return `image-${timestamp()}`
}

/** 由 Data URI 反推二进制字节数（base64 每 4 字符 = 3 字节） */
export function dataUriBytes(dataUri: string): number {
  const comma = dataUri.indexOf(',')
  if (comma === -1) return 0
  const body = dataUri.slice(comma + 1)
  let padding = 0
  if (body.endsWith('==')) padding = 2
  else if (body.endsWith('=')) padding = 1
  return Math.max(0, Math.floor((body.length * 3) / 4) - padding)
}

export function dataUriMime(dataUri: string): string {
  const semi = dataUri.indexOf(';')
  const comma = dataUri.indexOf(',')
  if (semi !== -1 && semi < comma) return dataUri.slice(5, semi)
  return 'image/png'
}

/**
 * 将图片文件 / 剪贴板图片编码为内嵌 Data URI。
 * 超过 maxWidth 时等比降采样；JPEG 源重编码为 JPEG(q=0.9)，
 * 其余按 format 参数编码为 WebP(q=0.92，不支持时回落 PNG) 或 PNG（GIF 只取首帧）。
 */
export async function embedImageFile(
  file: File | Blob,
  maxWidth: number,
  altHint?: string,
  format: ImageEmbedFormat = 'webp'
): Promise<EmbeddedImage> {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = maxWidth > 0 ? Math.min(1, maxWidth / bitmap.width) : 1
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法创建画布')
    ctx.drawImage(bitmap, 0, 0, width, height)

    let dataUri: string
    if (file.type === 'image/jpeg') {
      dataUri = canvas.toDataURL('image/jpeg', 0.9)
    } else if (format === 'webp') {
      const webpUri = canvas.toDataURL('image/webp', 0.92)
      dataUri = webpUri.startsWith('data:image/webp;') ? webpUri : canvas.toDataURL('image/png')
    } else {
      dataUri = canvas.toDataURL('image/png')
    }
    return {
      dataUri,
      mime: dataUriMime(dataUri),
      width,
      height,
      bytes: dataUriBytes(dataUri),
      alt: altHint || baseName(file)
    }
  } finally {
    bitmap.close()
  }
}

/** 生成写入文档的 Markdown 图片语法 */
export function markdownImageSyntax(img: EmbeddedImage): string {
  return `![${img.alt}](${img.dataUri})`
}

export interface EmbeddedStats {
  count: number
  bytes: number
}

/**
 * 统计文档中内嵌图片的数量与总体积。
 * 用 indexOf 快速跳过无关行，避免对整篇内容做正则回溯。
 */
export function countEmbeddedImages(content: string): EmbeddedStats {
  let count = 0
  let bytes = 0
  let from = 0
  for (;;) {
    const start = content.indexOf('](data:image/', from)
    if (start === -1) break
    const end = content.indexOf(')', start + 2)
    if (end === -1) break
    bytes += dataUriBytes(content.slice(start + 2, end))
    count += 1
    from = end + 1
  }
  return { count, bytes }
}
