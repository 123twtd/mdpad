/**
 * 随包皮肤生成器。
 * 运行：node scripts/generate-skins.mjs
 * 产物：
 *   - src/renderer/src/assets/skins/<id>/skin.json   16 套纯色皮肤包（明暗双变体）
 *   - src/renderer/src/assets/themes.css             只留默认块（:root / html.dark），避免首屏闪烁
 * 校验：生成完把 18 套随包皮肤（含手写的 emperor / jiangnan）全部过一遍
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

/* ---------------- 16 套纯色皮肤规格（主模式 = 原来的那套配色） ---------------- */

const SKINS = [
  {
    id: 'minimal-void', name: '极简留白', note: '纯白底 · 纯黑字 · 无纹路', mode: 'light', fx: 'none', tint: [0, 0],
    colors: { chrome: '#ffffff', sidebar: '#ffffff', surface: '#ffffff', editor: '#ffffff', accent: '#1a1a1a' },
    counterpart: { chrome: '#101012', sidebar: '#161618', surface: '#1d1d20', editor: '#111113', accent: '#e6e6ea' }
  },
  {
    id: 'cream-soft', name: '奶油柔光', note: '暖纸 · 两侧柔光晕', mode: 'light', fx: 'soft', tint: [28, 0.16],
    colors: { chrome: '#f3eee6', sidebar: '#efe9df', surface: '#fbf8f2', editor: '#fbf8f2', accent: '#b4553f' }
  },
  {
    id: 'editorial', name: '编辑排版', note: '暖白 · 朱红规则线', mode: 'light', fx: 'rule', tint: [20, 0.08],
    colors: { chrome: '#f6f4ef', sidebar: '#f1eee7', surface: '#fffdf9', editor: '#fffdf9', accent: '#c0241c' }
  },
  {
    id: 'newsprint', name: '报纸印刷', note: '报刊米黄 · 细横纹', mode: 'light', fx: 'news', tint: [38, 0.14],
    colors: { chrome: '#ece7d9', sidebar: '#e6e0cf', surface: '#f7f3e8', editor: '#f7f3e8', accent: '#8f2d22' }
  },
  {
    id: 'blueprint', name: '工程蓝图', note: '冷白 · 工程网格', mode: 'light', fx: 'grid', tint: [210, 0.18],
    colors: { chrome: '#e8eff6', sidebar: '#e2ebf4', surface: '#f8fbfe', editor: '#f8fbfe', accent: '#1b5fa8' }
  },
  {
    id: 'ink-wash', name: '水墨纸本', note: '宣纸 · 祥云缭绕', mode: 'light', fx: 'clouds', tint: [34, 0.18],
    colors: { chrome: '#f1ebdd', sidebar: '#ebe4d4', surface: '#fcfaf4', editor: '#fcfaf4', accent: '#a8321f' }
  },
  {
    id: 'void', name: '极简黑白', note: '纯黑底 · 纯白字 · 无纹路', mode: 'dark', fx: 'none', tint: [0, 0],
    colors: { chrome: '#000000', sidebar: '#080808', surface: '#101010', editor: '#000000', accent: '#ffffff' },
    counterpart: { chrome: '#f7f7f5', sidebar: '#f1f0ee', surface: '#fbfbf9', editor: '#f7f7f5', accent: '#141414' }
  },
  {
    id: 'starship', name: '星舰指挥舱', note: '深蓝 · HUD 扫描线', mode: 'dark', fx: 'hud', tint: [212, 0.28],
    colors: { chrome: '#050b18', sidebar: '#091326', surface: '#0e1a30', editor: '#060d1c', accent: '#6fc3ff' }
  },
  {
    id: 'gothic', name: '哥特黑金', note: '墨黑 · 双金线', mode: 'dark', fx: 'book', tint: [36, 0.22],
    colors: { chrome: '#0b0907', sidebar: '#120f0b', surface: '#19150f', editor: '#0c0a08', accent: '#cfa861' }
  },
  {
    id: 'synth', name: '霓虹午夜', note: '紫夜 · 霓虹光晕', mode: 'dark', fx: 'glow', tint: [268, 0.26],
    colors: { chrome: '#0b0816', sidebar: '#120d21', surface: '#1a122e', editor: '#0d0918', accent: '#c58bff' }
  },
  {
    id: 'cyber', name: '赛博冲刺', note: '墨绿 · 硬边折线', mode: 'dark', fx: 'cut', tint: [166, 0.3],
    colors: { chrome: '#03100d', sidebar: '#061a16', surface: '#0a251f', editor: '#04120f', accent: '#2ae8c4' }
  },
  {
    id: 'terminal', name: '复古终端', note: '墨绿 · 扫描线', mode: 'dark', fx: 'scan', tint: [120, 0.26],
    colors: { chrome: '#040c04', sidebar: '#071507', surface: '#0b1e0b', editor: '#050d05', accent: '#58d65e' }
  },
  {
    id: 'mist', name: '雾青玻璃', note: '雾青 · 柔光晕', mode: 'dark', fx: 'soft', tint: [178, 0.14],
    colors: { chrome: '#0e1517', sidebar: '#131b1e', surface: '#192326', editor: '#10181a', accent: '#52b8aa' }
  },
  {
    id: 'graphite', name: '石墨制图', note: '石墨 · 工程网格', mode: 'dark', fx: 'grid', tint: [220, 0.1],
    colors: { chrome: '#101012', sidebar: '#161618', surface: '#1d1d20', editor: '#111113', accent: '#82a9d2' }
  },
  {
    id: 'midnight', name: '午夜航图', note: '午夜蓝 · 星环', mode: 'dark', fx: 'orbit', tint: [222, 0.24],
    colors: { chrome: '#0a1124', sidebar: '#0f1930', surface: '#15213b', editor: '#0b1326', accent: '#7099f8' }
  },
  {
    id: 'warm', name: '暖砂手账', note: '暖砂 · 纸纹', mode: 'dark', fx: 'paper', tint: [28, 0.2],
    colors: { chrome: '#15110e', sidebar: '#1c1712', surface: '#241d17', editor: '#171310', accent: '#d2946a' }
  }
]

const hsl = (h, s, l) => rgbToHex(hslToRgb([h, s, l]))

/**
 * 每套皮肤的壁纸层：素材由 scripts/generate-skin-art.mjs 生成（assets/wallpaper.webp）。
 * opacity 是壁纸自身浓度，veil 是框架表面压在底图上的不透明度（越高越不透底）。
 * 主模式用满浓度；另一模式沿用同一张图但只留淡影（mirror），因为底图色调与该模式相反。
 * animate 只给「氛围型」构图，技术图纸保持静止。
 */
const WALLPAPER = {
  'minimal-void': { opacity: 0.9, veil: 0.7, mirror: 0.2 },
  'cream-soft': { opacity: 0.9, veil: 0.7, mirror: 0.18, mirrorVeil: 0.84, animate: 'drift', speed: 0.5, parallax: 0.2 },
  editorial: { opacity: 0.9, veil: 0.7, mirror: 0.18, mirrorVeil: 0.8 },
  newsprint: { opacity: 0.9, veil: 0.7, mirror: 0.18, mirrorVeil: 0.78 },
  blueprint: { opacity: 0.9, veil: 0.7, mirror: 0.18 },
  'ink-wash': { opacity: 0.9, veil: 0.7, mirror: 0.18, mirrorVeil: 0.84, animate: 'drift', speed: 0.45, parallax: 0.2 },
  void: { opacity: 0.85, veil: 0.7, mirror: 0.2, mirrorVeil: 0.86 },
  starship: { opacity: 0.9, veil: 0.7, mirror: 0.18 },
  gothic: { opacity: 0.9, veil: 0.7, mirror: 0.18 },
  synth: { opacity: 0.9, veil: 0.7, mirror: 0.18, animate: 'drift', speed: 0.5, parallax: 0.2 },
  cyber: { opacity: 0.9, veil: 0.7, mirror: 0.18 },
  terminal: { opacity: 0.9, veil: 0.7, mirror: 0.18 },
  mist: { opacity: 0.9, veil: 0.7, mirror: 0.18, animate: 'drift', speed: 0.5, parallax: 0.2 },
  graphite: { opacity: 0.85, veil: 0.7, mirror: 0.18 },
  midnight: { opacity: 0.9, veil: 0.7, mirror: 0.18, animate: 'drift', speed: 0.4, parallax: 0.2 },
  warm: { opacity: 0.9, veil: 0.7, mirror: 0.18 }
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
  // 渲染层直接读预构建结果：18 套皮肤在启动时现算要 800ms+，预构建后只剩读 JSON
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

css += block(':root', lightDefault, '/* 浅色默认：极简留白（纯白底 + 纯黑字） */')
css += '\n' + block('html.dark', darkDefault, '/* 深色默认：极简黑白（纯黑底 + 纯白字） */')

fs.writeFileSync(outCss, css, 'utf-8')

const summary = [...solved.entries()]
  .map(([id, skin]) => `${id}(${Object.keys(skin.variants).join('/')})`)
  .join(' ')
console.log(`已生成 ${SKINS.length} 套纯色皮肤包并校验 ${solved.size} 套随包皮肤：${path.relative(root, skinsDir)}、${path.relative(root, outCss)}`)
console.log(`  ${summary}`)
