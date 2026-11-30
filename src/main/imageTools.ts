import fs from 'node:fs'
import path from 'node:path'
import { clipboard, nativeImage, net, ClipboardItem } from 'electron'

/**
 * 图片与系统剪贴板 / 文件的桥。
 *
 * 渲染层不能可靠地往系统剪贴板写位图（ClipboardItem 在 Electron 里对 image/png
 * 支持不稳定），所以复制图片、保存裁剪结果都放在主进程：拿到真实位图再写剪贴板，
 * 而不是把 Markdown 源码 `![](x.png)` 当文本塞进去——那就是用户看到的"乱码"。
 */

function localPathFrom(src: string): string | null {
  const raw = src.trim()
  if (!raw) return null
  if (/^data:/i.test(raw)) return null
  if (raw.startsWith('file://')) {
    try {
      return decodeURIComponent(new URL(raw).pathname).replace(/^\/([A-Za-z]:)/, '$1')
    } catch {
      return null
    }
  }
  if (/^[A-Za-z]:[\\/]/.test(raw)) return raw
  return raw
}

function toImage(src: string) {
  if (/^data:/i.test(src.trim())) return nativeImage.createFromDataURL(src.trim())
  const local = localPathFrom(src)
  if (!local || !fs.existsSync(local)) return null
  const image = nativeImage.createFromPath(local)
  return image.isEmpty() ? null : image
}

/** 远程图片剪贴板只能拿到字节：下载后用 NativeImage 解码 */
async function fetchRemoteImage(src: string) {
  try {
    const response = await net.fetch(src, { signal: AbortSignal.timeout(15000) })
    if (!response.ok) return null
    const bytes = Buffer.from(await response.arrayBuffer())
    if (!bytes.length) return null
    const image = nativeImage.createFromBuffer(bytes)
    return image.isEmpty() ? null : image
  } catch {
    return null
  }
}

/** 把图片本身写进系统剪贴板（Ctrl+V 可以直接粘到别的程序里）
 *
 * Electron 44 的 clipboard 已经切成 W3C 风格：只有异步 write(ClipboardItem[])，
 * 旧的 writeImage 已移除。这里直接写 image/png 的 Blob，粘出去的才是位图。
 */
export async function copyImageToClipboard(
  src: string
): Promise<{ ok: boolean; message: string }> {
  let image = toImage(src)
  if (!image && /^https?:/i.test(src.trim())) image = await fetchRemoteImage(src.trim())
  if (!image) return { ok: false, message: '读不到这张图片，无法复制到剪贴板' }
  const png = image.toPNG()
  if (!png.length) return { ok: false, message: '图片解码为空，无法复制' }
  try {
    const blob = new Blob([new Uint8Array(png)], { type: 'image/png' })
    await clipboard.write([new ClipboardItem({ 'image/png': blob })])
  } catch (e) {
    return { ok: false, message: `写入剪贴板失败：${e instanceof Error ? e.message : String(e)}` }
  }
  const size = image.getSize()
  return { ok: true, message: `已复制图片 ${size.width}×${size.height}` }
}

/** 裁剪 / 缩放结果落盘，返回相对于文档目录的引用路径 */
export function saveImageData(dataUrl: string, docPath: string, prefix = 'image'): { ok: boolean; path?: string; message: string } {
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim())
  if (!match) return { ok: false, message: '不是可保存的图片数据' }
  const subtype = match[1].toLowerCase()
  const ext = subtype === 'webp' ? '.webp' : subtype === 'jpeg' || subtype === 'jpg' ? '.jpg' : '.png'
  const safePrefix =
    prefix
      .replace(/[<>:"/\\|?*\u0000-\u001f\s]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'image'
  const dir = path.dirname(docPath)
  const assets = path.join(dir, 'assets')
  try {
    fs.mkdirSync(assets, { recursive: true })
    const stamp = new Date()
    const base = `${safePrefix}-${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}-${String(stamp.getHours()).padStart(2, '0')}${String(stamp.getMinutes()).padStart(2, '0')}${String(stamp.getSeconds()).padStart(2, '0')}`
    let name = `${base}${ext}`
    let seq = 2
    while (fs.existsSync(path.join(assets, name))) {
      name = `${base}-${seq}${ext}`
      seq += 1
    }
    const target = path.join(assets, name)
    fs.writeFileSync(target, Buffer.from(match[2], 'base64'))
    return { ok: true, path: `assets/${name}`, message: `已保存 ${name}` }
  } catch (e) {
    return { ok: false, message: `保存失败：${e instanceof Error ? e.message : String(e)}` }
  }
}
