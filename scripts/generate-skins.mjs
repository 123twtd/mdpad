/**
 * 随包皮肤生成器。
 * 运行：node scripts/generate-skins.mjs
 * 产物：
 *   - src/renderer/src/assets/skins/<id>/skin.json   15 套纯色皮肤包（明暗双变体）
 *   - src/renderer/src/assets/themes.css             只留默认块（:root / html.dark），避免首屏闪烁
 * 校验：生成完把 17 套随包皮肤（含手写的 emperor / jiangnan）全部过一遍
 *       validateSkinManifest，任何一套不满足对比度契约就退出 1。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  validateSkinManifest,
  hexToRgb,
  rgbToHsl,
  hslToRgb,
  rgbToHex,
  DEFAULT_LIGHT_SKIN,
  DEFAULT_DARK_SKIN,
  BUNDLED_SKIN_IDS
} from '../src/shared/skinManifest.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skinsDir = path.join(root, 'src/renderer/src/assets/skins')
const outCss = path.join(root, 'src/renderer/src/assets/themes.css')

/* ---------------- 15 套纯色皮肤规格（主模式 = 原来的那套配色） ---------------- */

const SKINS = [
  {
    // 「极简留白」与「极简黑白」合并后的默认皮肤：浅色纯白、深色纯黑，同一套 id 跟模式走
    id: 'minimal-void', name: '极简', note: '浅色纯白 · 深色纯黑 · 无纹路', mode: 'light', fx: 'none', tint: [0, 0],
    colors: { chrome: '#ffffff', sidebar: '#ffffff', surface: '#ffffff', editor: '#ffffff', accent: '#1a1a1a' },
    counterpart: { chrome: '#000000', sidebar: '#080808', surface: '#101010', editor: '#000000', accent: '#ffffff' }
  },
]

const hsl = (h, s, l) => rgbToHex(hslToRgb([h, s, l]))

/**
 * 每套皮肤的壁纸层：素材由 scripts/generate-skin-art.mjs 生成（assets/wallpaper.webp）。
 * opacity 是壁纸自身浓度，veil 是框架表面压在底图上的不透明度（越高越不透底）。
 * 主模式用满浓度；另一模式沿用同一张图但只留淡影（mirror），因为底图色调与该模式相反。
 * animate 只给「氛围型」构图，技术图纸保持静止。
 */
const WALLPAPER = {
  // 极简：浅色近白、深色只留极淡一层，叠在纯黑上必须仍然读作纯黑
  'minimal-void': { opacity: 0.9, veil: 0.7, mirror: 0.06, mirrorVeil: 0.86 }
}

const wallpaperLayer = (art, opacity) => ({
  id: 'wallpaper',
  plane: 'wallpaper',
  asset: 'assets/wallpaper.webp',
  size: 'cover',
  position: 'center',
  repeat: 'no-repeat',
  opacity,
  ...(art.animate ? { animate: art.animate, speed: art.speed ?? 0.5 } : {}),
  ...(art.parallax ? { parallax: art.parallax } : {})
})

/** 另一模式的配色：沿用同一色相与材质，只翻转明度，文字色交给求解器反推 */
function mirrorColors(spec, toMode) {
  if (spec.counterpart) return spec.counterpart
  const [h, s] = spec.tint
  const [accentHue, accentSat] = rgbToHsl(hexToRgb(spec.colors.accent))
  if (toMode === 'dark') {
    const sat = Math.min(0.32, Math.max(0.06, s * 1.1))
    return {
      chrome: hsl(h, sat, 0.055),
      sidebar: hsl(h, sat * 0.95, 0.085),
      surface: hsl(h, sat * 0.85, 0.125),
      editor: hsl(h, sat, 0.065),
      accent: hsl(accentHue, Math.min(0.78, Math.max(0.12, accentSat)), 0.72)
    }
  }
  const sat = Math.min(0.16, Math.max(0.04, s * 0.8))
  return {
    chrome: hsl(h, sat, 0.955),
    sidebar: hsl(h, sat, 0.925),
    surface: hsl(h, sat * 0.8, 0.985),
    editor: hsl(h, sat, 0.968),
    accent: hsl(accentHue, Math.min(0.72, Math.max(0.1, accentSat)), 0.36)
  }
}

function manifestFor(spec) {
  const other = spec.mode === 'light' ? 'dark' : 'light'
  const variant = (mode, colors) => ({ colors, tint: spec.tint, fx: spec.fx })
  const art = WALLPAPER[spec.id]
  const base = {
    format: 'mdpad-skin/1',
    id: spec.id,
    name: spec.name,
    version: art ? '1.1.0' : '1.0.0',
    author: 'MdPad',
    description: spec.note
  }
  if (!art) {
    return {
      ...base,
      variants: {
        [spec.mode]: variant(spec.mode, spec.colors),
        [other]: variant(other, mirrorColors(spec, other))
      }
    }
  }
  return {
    ...base,
    frameVeil: art.veil,
    layers: [wallpaperLayer(art, art.opacity)],
    variants: {
      [spec.mode]: variant(spec.mode, spec.colors),
      [other]: {
        ...variant(other, mirrorColors(spec, other)),
        ...(art.mirrorVeil ? { frameVeil: art.mirrorVeil } : {}),
        layers: [wallpaperLayer(art, art.mirror)]
      }
    }
  }
}

/* ---------------- 写皮肤包 ---------------- */

for (const spec of SKINS) {
  const dir = path.join(skinsDir, spec.id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'skin.json'), JSON.stringify(manifestFor(spec), null, 2) + '\n', 'utf-8')
}

/* ---------------- 全量校验（含手写的图案皮肤） ---------------- */

const problems = []
const solved = new Map()

for (const id of BUNDLED_SKIN_IDS) {
  const dir = path.join(skinsDir, id)
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'skin.json'), 'utf-8'))
  const assetsDir = path.join(dir, 'assets')
  const assetPaths = fs.existsSync(assetsDir)
    ? new Set(fs.readdirSync(assetsDir).map((name) => `assets/${name}`))
    : new Set()
  const samplesPath = path.join(dir, 'samples.json')
  const samples = fs.existsSync(samplesPath) ? JSON.parse(fs.readFileSync(samplesPath, 'utf-8')) : null
  const wallpaper = (manifest.layers ?? []).find((layer) => layer.plane === 'wallpaper' || layer.plane === 'reading')

  const result = validateSkinManifest(manifest, {
    builtinIds: [],
    allowVariants: true,
    assetPaths,
    patternSamples: samples ?? {},
    wallpaperSamples: samples && wallpaper ? samples[wallpaper.asset] : null
  })

  if (!result.ok) {
    problems.push(`${id}：${result.errors.join('；')}`)
    continue
  }
  solved.set(id, result.skin)
  // 渲染层直接读预构建结果：17 套皮肤在启动时现算要 800ms+，预构建后只剩读 JSON
  fs.writeFileSync(
    path.join(dir, 'skin.prebuilt.json'),
    JSON.stringify(result.skin, null, 2) + '\n',
    'utf-8'
  )
  for (const warning of result.warnings) {
    if (/已不再生效/.test(warning)) continue
    console.log(`  · ${id} ${warning}`)
  }
}

if (problems.length) {
  console.error('皮肤包校验未通过：\n' + problems.join('\n'))
  process.exit(1)
}

/* ---------------- 默认块 themes.css ---------------- */

const block = (selector, variant, comment) => {
  const lines = Object.entries(variant.tokens).map(([key, value]) => `  ${key}: ${value};`)
  return `${comment}\n${selector} {\n${lines.join('\n')}\n}\n`
}

const lightDefault = solved.get(DEFAULT_LIGHT_SKIN)?.variants.light
const darkDefault = solved.get(DEFAULT_DARK_SKIN)?.variants.dark
if (!lightDefault || !darkDefault) {
  console.error('默认皮肤缺少对应模式的变体')
  process.exit(1)
}

let css = `/* ==========================================================================
   MdPad 默认皮肤令牌（由 scripts/generate-skins.mjs 生成，请勿手改）
   这里只放默认块，避免首屏在皮肤注册表注入之前闪烁；
   其余皮肤由 src/renderer/src/lib/skinRegistry.ts 按 html[data-skin-id] 注入。
   文字色由对比度求解器反推：正文 7–12:1（默认皮肤豁免上限），
   次要 ≥4.5:1，占位 ≥3:1，代码 ≥4.5:1。
   阅读区（编辑/预览）禁止任何纹路与动效。
   ========================================================================== */\n\n`

css += block(':root', lightDefault, '/* 浅色默认：极简（纯白底 + 纯黑字） */')
css += '\n' + block('html.dark', darkDefault, '/* 深色默认：极简（纯黑底 + 纯白字） */')

fs.writeFileSync(outCss, css, 'utf-8')

const summary = [...solved.entries()]
  .map(([id, skin]) => `${id}(${Object.keys(skin.variants).join('/')})`)
  .join(' ')
console.log(`已生成 ${SKINS.length} 套纯色皮肤包并校验 ${solved.size} 套随包皮肤：${path.relative(root, skinsDir)}、${path.relative(root, outCss)}`)
console.log(`  ${summary}`)
