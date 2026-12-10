import fs from 'node:fs'
import path from 'node:path'
import { nativeImage } from 'electron'

/**
 * 皮肤素材采样：把图片缩成一小撮代表色，交给共享校验器算「图案最多能叠多浓」。
 * 主进程用 Electron 的 nativeImage 解码，不引入额外依赖；SVG 解不了就退回解析颜色属性。
 */

const HEX_RE = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/g

function parseHex(hex: string): [number, number, number] | null {
  const raw = hex.replace('#', '')
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw
  if (full.length !== 6) return null
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number]
}

/** SVG 解码不了时，把 fill / stroke / stop-color 里的颜色当作采样 */
function sampleSvgColors(file: string): number[][] {
  try {
    const text = fs.readFileSync(file, 'utf-8')
    const found = new Set<string>()
    for (const match of text.matchAll(HEX_RE)) found.add(match[0].toLowerCase())
    const colors: number[][] = []
    for (const hex of found) {
      const rgb = parseHex(hex)
      if (rgb) colors.push(rgb)
    }
    return colors
  } catch {
    return []
  }
}

function sampleBitmap(file: string, cols: number): number[][] {
  const image = nativeImage.createFromPath(file)
  if (!image || image.isEmpty()) return []
  const { width, height } = image.getSize()
  if (!width || !height) return []
  const rows = Math.max(1, Math.round((height / width) * cols))
  const bitmap = image.toBitmap() // BGRA
  const samples: number[][] = []
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const px = Math.min(width - 1, Math.floor(((x + 0.5) / cols) * width))
      const py = Math.min(height - 1, Math.floor(((y + 0.5) / rows) * height))
      const offset = (py * width + px) * 4
      const b = bitmap[offset]
      const g = bitmap[offset + 1]
      const r = bitmap[offset + 2]
      const a = bitmap[offset + 3]
      // 全透明像素不参与：它不会把颜色带到表面上
      if (a < 8) continue
      samples.push([r, g, b])
    }
  }
  return samples
}

/** 采样一个素材文件；解不出来返回空数组（校验器会退回最坏情况） */
export function sampleAssetFile(file: string, cols = 48): number[][] {
  try {
    if (!fs.existsSync(file)) return []
    if (file.toLowerCase().endsWith('.svg')) {
      const bitmapSamples = sampleBitmap(file, Math.min(cols, 24))
      if (bitmapSamples.length) return bitmapSamples
      return sampleSvgColors(file)
    }
    return sampleBitmap(file, cols)
  } catch {
    return []
  }
}

/** 采样一个皮肤目录下的全部素材：相对路径 → 代表色 */
export function sampleSkinAssets(dir: string, assetPaths: Iterable<string>): Record<string, number[][]> {
  const result: Record<string, number[][]> = {}
  for (const rel of assetPaths) {
    const samples = sampleAssetFile(path.join(dir, rel))
    if (samples.length) result[rel] = samples
  }
  return result
}
