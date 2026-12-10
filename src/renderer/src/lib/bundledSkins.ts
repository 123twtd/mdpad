import type { InstalledSkin, ValidatedSkin } from '../../../shared/types'
import { BUNDLED_SKIN_IDS } from '../../../shared/skinManifest.mjs'

/**
 * 随应用一起分发的皮肤（16 套纯色 + 2 套图案）。
 *
 * 清单与校验都在构建期完成：scripts/generate-skins.mjs 把每套皮肤校验后的结果写成
 * skin.prebuilt.json，渲染层只读结果，不在启动时重算对比度（现算 18 套要 800ms+）。
 * 改了 skin.json / 素材之后必须重跑生成器，否则预构建结果会与清单不一致
 * （tests/unit.test.mjs 里有对账用例兜底）。
 */

const prebuilt = import.meta.glob('../assets/skins/*/skin.prebuilt.json', {
  eager: true,
  import: 'default'
}) as Record<string, ValidatedSkin>

const assetUrls = import.meta.glob('../assets/skins/*/assets/*', {
  eager: true,
  query: '?url',
  import: 'default'
}) as Record<string, string>

const PREBUILT_RE = /\.\.\/assets\/skins\/([^/]+)\/skin\.prebuilt\.json$/
const ASSET_RE = /\.\.\/assets\/skins\/([^/]+)\/(assets\/.+)$/

function collectAssets(): Map<string, Record<string, string>> {
  const map = new Map<string, Record<string, string>>()
  for (const [key, url] of Object.entries(assetUrls)) {
    const matched = ASSET_RE.exec(key)
    if (!matched) continue
    const [, id, rel] = matched
    const bucket = map.get(id) ?? {}
    bucket[rel] = url
    map.set(id, bucket)
  }
  return map
}

function buildBundledSkins(): InstalledSkin[] {
  const assetsById = collectAssets()
  const skins: InstalledSkin[] = []
  for (const id of BUNDLED_SKIN_IDS) {
    const entry = Object.entries(prebuilt).find(([key]) => PREBUILT_RE.exec(key)?.[1] === id)
    if (!entry) {
      console.warn(`[MdPad] 随包皮肤 ${id} 缺少 skin.prebuilt.json，请重跑 scripts/generate-skins.mjs`)
      continue
    }
    const skin = entry[1]
    skins.push({
      id: skin.id,
      name: skin.name,
      version: skin.version,
      author: skin.author,
      description: skin.description,
      variants: skin.variants,
      previewAsset: skin.preview,
      assets: assetsById.get(id) ?? {},
      bundled: true
    })
  }
  return skins
}

export const bundledSkins: InstalledSkin[] = buildBundledSkins()
