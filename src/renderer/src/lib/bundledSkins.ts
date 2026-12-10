import { validateSkinManifest } from '../../../shared/skinManifest.mjs'
import type { InstalledSkin, SkinLayer, ValidatedSkin } from '../../../shared/types'
import emperorManifest from '../assets/skins/emperor/skin.json'
import emperorSamples from '../assets/skins/emperor/samples.json'
import emperorWallpaper from '../assets/skins/emperor/assets/wallpaper.jpg'
import emperorScales from '../assets/skins/emperor/assets/scales.svg'
import emperorCloud from '../assets/skins/emperor/assets/cloud.svg'
import jiangnanManifest from '../assets/skins/jiangnan/skin.json'
import jiangnanSamples from '../assets/skins/jiangnan/samples.json'
import jiangnanWallpaper from '../assets/skins/jiangnan/assets/wallpaper.jpg'
import jiangnanWaves from '../assets/skins/jiangnan/assets/waves.svg'
import jiangnanCrane from '../assets/skins/jiangnan/assets/crane.svg'

/**
 * 随应用一起分发的图案皮肤。
 * 与用户导入的皮肤包走同一份清单格式和同一套校验，只是素材由打包器给出 URL。
 * samples.json 由 scripts/generate-skin-samples.mjs 生成：素材改动后要重跑，
 * 否则图案浓度会按「没有采样」的最坏情况收口（等于看不见）。
 */

type Samples = Record<string, number[][]>

const SOURCES: Array<{ manifest: unknown; assets: Record<string, string>; samples: Samples }> = [
  {
    manifest: emperorManifest,
    samples: emperorSamples as Samples,
    assets: {
      'assets/wallpaper.jpg': emperorWallpaper,
      'assets/scales.svg': emperorScales,
      'assets/cloud.svg': emperorCloud
    }
  },
  {
    manifest: jiangnanManifest,
    samples: jiangnanSamples as Samples,
    assets: {
      'assets/wallpaper.jpg': jiangnanWallpaper,
      'assets/waves.svg': jiangnanWaves,
      'assets/crane.svg': jiangnanCrane
    }
  }
]

function toInstalledSkin(source: {
  manifest: unknown
  assets: Record<string, string>
  samples: Samples
}): InstalledSkin | null {
  const layers = (source.manifest as { layers?: Array<{ plane?: string; asset?: string }> }).layers ?? []
  const wallpaper = layers.find((layer) => layer.plane === 'wallpaper' || layer.plane === 'reading')
  const validated = validateSkinManifest(source.manifest, {
    builtinIds: [],
    assetPaths: new Set(Object.keys(source.assets)),
    patternSamples: source.samples,
    wallpaperSamples: wallpaper?.asset ? (source.samples[wallpaper.asset] ?? null) : null
  })
  if (!validated.ok || !validated.skin) {
    console.warn('[MdPad] 内置图案皮肤校验失败：', validated.errors.join('；'))
    return null
  }
  if (validated.warnings.length) {
    console.warn('[MdPad] 内置图案皮肤已按对比度收口：', validated.warnings.join('；'))
  }
  const skin = validated.skin as unknown as ValidatedSkin
  return {
    id: skin.id,
    name: skin.name,
    version: skin.version,
    author: skin.author,
    description: skin.description,
    mode: skin.mode,
    colors: skin.colors,
    readingVeil: skin.readingVeil,
    frameVeil: skin.frameVeil,
    previewAsset: skin.preview,
    layers: skin.layers as SkinLayer[],
    tokens: skin.tokens,
    swatch: skin.swatch,
    limits: skin.limits,
    assets: source.assets
  }
}

export function buildBundledSkins(): InstalledSkin[] {
  return SOURCES.map(toInstalledSkin).filter((skin): skin is InstalledSkin => skin !== null)
}
