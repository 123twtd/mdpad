// MdPad 皮肤生成器：node scripts/generate-themes.mjs
// 16 套皮肤共用同一套令牌，文字色由对比度求解器反推，不允许手写。
// 产物：src/renderer/src/assets/themes.css 与 src/renderer/src/assets/theme-preview.json
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const outCss = path.join(root, 'src/renderer/src/assets/themes.css')
const outJson = path.join(root, 'src/renderer/src/assets/theme-preview.json')

/* ---------------- 颜色工具 ---------------- */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const hexToRgb = (hex) => {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16))
}
const rgbToHex = (rgb) => '#' + rgb.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')
const srgbToLinear = (c) => {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}
const luminance = ([r, g, b]) => 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)
export const contrast = (a, b) => {
  const la = luminance(a)
  const lb = luminance(b)
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
const rgba = (rgb, alpha) => `rgba(${rgb.map((v) => Math.round(v)).join(', ')}, ${alpha})`

const rgbToHsl = ([r, g, b]) => {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return [0, 0, l]
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return [h * 60, s, l]
}
const hslToRgb = ([h, s, l]) => {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const hp = (((h % 360) + 360) % 360) / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  const [r1, g1, b1] =
    hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x]
  const m = l - c / 2
  return [(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255]
}

/**
 * 在给定色相/饱和度下求一个文字色，使它对所有背景的最小对比度等于目标值。
 * 背景越接近目标方向越界时自动降低饱和度，保证一定解得出来。
 */
function solveText(bgs, hue, sat, target, dir) {
  const worst = (rgb) => Math.min(...bgs.map((bg) => contrast(rgb, bg)))
  for (const s of [sat, sat * 0.6, sat * 0.3, 0]) {
    let lo = dir === 'dark' ? 0 : 0
    let hi = dir === 'dark' ? 1 : 1
    // 目标方向：深色文字往黑走，浅色文字往白走
    const at = (l) => worst(hslToRgb([hue, s, l]))
    const extreme = dir === 'dark' ? at(0) : at(1)
    if (extreme < target) continue
    for (let i = 0; i < 48; i++) {
      const mid = (lo + hi) / 2
      const value = at(mid)
      // 深色文字：L 越小对比度越高；浅色文字：L 越大对比度越高
      if (dir === 'dark') {
        if (value >= target) lo = mid
        else hi = mid
      } else {
        if (value >= target) hi = mid
        else lo = mid
      }
    }
    const l = dir === 'dark' ? lo : hi
    const rgb = hslToRgb([hue, s, l])
    if (worst(rgb) >= target - 0.02) return rgb
  }
  return dir === 'dark' ? [0, 0, 0] : [255, 255, 255]
}

/* ---------------- 对比度契约 ---------------- */
// 正文 7–12:1（默认皮肤豁免上限），次要文字 ≥4.5:1，占位 ≥3:1，代码 ≥4.5:1
const TARGETS = { strong: 9.6, regular: 7.4, secondary: 4.8, placeholder: 3.2, disabled: 2.6 }
const DEFAULT_SKIN_TARGETS = { strong: 21, regular: 14, secondary: 7, placeholder: 4.5, disabled: 3 }
const CODE_TARGET = 4.6

/* ---------------- 16 套皮肤规格 ---------------- */
const THEMES = [
  // 浅色
  {
    id: 'minimal-void', mode: 'light', isDefault: true,
    chrome: '#ffffff', sidebar: '#ffffff', surface: '#ffffff', editor: '#ffffff',
    accent: '#1a1a1a', tint: [0, 0], fx: 'none'
  },
  {
    id: 'cream-soft', mode: 'light',
    chrome: '#f3eee6', sidebar: '#efe9df', surface: '#fbf8f2', editor: '#fbf8f2',
    accent: '#b4553f', tint: [28, 0.16], fx: 'soft'
  },
  {
    id: 'editorial', mode: 'light',
    chrome: '#f6f4ef', sidebar: '#f1eee7', surface: '#fffdf9', editor: '#fffdf9',
    accent: '#c0241c', tint: [20, 0.08], fx: 'rule'
  },
  {
    id: 'newsprint', mode: 'light',
    chrome: '#ece7d9', sidebar: '#e6e0cf', surface: '#f7f3e8', editor: '#f7f3e8',
    accent: '#8f2d22', tint: [38, 0.14], fx: 'news'
  },
  {
    id: 'blueprint', mode: 'light',
    chrome: '#e8eff6', sidebar: '#e2ebf4', surface: '#f8fbfe', editor: '#f8fbfe',
    accent: '#1b5fa8', tint: [210, 0.18], fx: 'grid'
  },
  {
    id: 'ink-wash', mode: 'light',
    chrome: '#f1ebdd', sidebar: '#ebe4d4', surface: '#fcfaf4', editor: '#fcfaf4',
    accent: '#a8321f', tint: [34, 0.18], fx: 'clouds'
  },
  // 深色
  {
    id: 'void', mode: 'dark', isDefault: true,
    chrome: '#000000', sidebar: '#080808', surface: '#101010', editor: '#000000',
    accent: '#ffffff', tint: [0, 0], fx: 'none'
  },
  {
    id: 'starship', mode: 'dark',
    chrome: '#050b18', sidebar: '#091326', surface: '#0e1a30', editor: '#060d1c',
    accent: '#6fc3ff', tint: [212, 0.28], fx: 'hud'
  },
  {
    id: 'gothic', mode: 'dark',
    chrome: '#0b0907', sidebar: '#120f0b', surface: '#19150f', editor: '#0c0a08',
    accent: '#cfa861', tint: [36, 0.22], fx: 'book'
  },
  {
    id: 'synth', mode: 'dark',
    chrome: '#0b0816', sidebar: '#120d21', surface: '#1a122e', editor: '#0d0918',
    accent: '#c58bff', tint: [268, 0.26], fx: 'glow'
  },
  {
    id: 'cyber', mode: 'dark',
    chrome: '#03100d', sidebar: '#061a16', surface: '#0a251f', editor: '#04120f',
    accent: '#2ae8c4', tint: [166, 0.3], fx: 'cut'
  },
  {
    id: 'terminal', mode: 'dark',
    chrome: '#040c04', sidebar: '#071507', surface: '#0b1e0b', editor: '#050d05',
    accent: '#58d65e', tint: [120, 0.26], fx: 'scan'
  },
  {
    id: 'mist', mode: 'dark',
    chrome: '#0e1517', sidebar: '#131b1e', surface: '#192326', editor: '#10181a',
    accent: '#52b8aa', tint: [178, 0.14], fx: 'soft'
  },
  {
    id: 'graphite', mode: 'dark',
    chrome: '#101012', sidebar: '#161618', surface: '#1d1d20', editor: '#111113',
    accent: '#82a9d2', tint: [220, 0.1], fx: 'grid'
  },
  {
    id: 'midnight', mode: 'dark',
    chrome: '#0a1124', sidebar: '#0f1930', surface: '#15213b', editor: '#0b1326',
    accent: '#7099f8', tint: [222, 0.24], fx: 'orbit'
  },
  {
    id: 'warm', mode: 'dark',
    chrome: '#15110e', sidebar: '#1c1712', surface: '#241d17', editor: '#171310',
    accent: '#d2946a', tint: [28, 0.2], fx: 'paper'
  }
]

const CODE_HUES = {
  keyword: [4, 0.62],
  string: [210, 0.55],
  number: [265, 0.5],
  title: [285, 0.5],
  builtin: [28, 0.6],
  attr: [150, 0.5],
  meta: [0, 0],
  comment: [0, 0]
}

function buildTheme(spec) {
  const dark = spec.mode === 'dark'
  const bgs = [spec.editor, spec.surface, spec.sidebar, spec.chrome].map(hexToRgb)
  const editorRgb = hexToRgb(spec.editor)
  const dir = dark ? 'light' : 'dark'
  const targets = spec.isDefault ? DEFAULT_SKIN_TARGETS : TARGETS
  const [hue, sat] = spec.tint

  // 正文色以阅读区（编辑区）为基准求解，保证长文落在目标对比度区间；
  // 其它表面（侧栏、浮层、chrome）再各自校验下限，不够就抬高目标重解。
  const solveWithFloor = (target, floor, s) => {
    let t = target
    for (let i = 0; i < 24; i++) {
      const rgb = solveText([editorRgb], hue, s, t, dir)
      const min = Math.min(...bgs.map((bg) => contrast(rgb, bg)))
      if (min >= floor - 0.02) return rgb
      t += 0.25
    }
    return solveText([editorRgb], hue, s, t, dir)
  }

  const text = {
    strong: spec.isDefault
      ? dark ? [255, 255, 255] : [0, 0, 0]
      : solveWithFloor(targets.strong, 7.1, sat),
    regular: solveWithFloor(targets.regular, 4.6, sat * 0.8),
    secondary: solveWithFloor(targets.secondary, 4.6, sat * 0.6),
    placeholder: solveWithFloor(targets.placeholder, 3.1, sat * 0.5),
    disabled: solveWithFloor(targets.disabled, 2.4, sat * 0.4)
  }

  const accent = hexToRgb(spec.accent)
  const surfaceRgb = hexToRgb(spec.surface)
  const sidebarRgb = hexToRgb(spec.sidebar)
  const chromeRgb = hexToRgb(spec.chrome)
  const strongRgb = text.strong

  // 软底/悬停/描边统一以“最不利表面”为基准：浅色取最暗表面，深色取最亮表面，
  // 这样同一枚令牌在任何一块表面上都保持同一方向的可辨识度。
  const anchorRgb = bgs.reduce((worst, bg) =>
    (dark ? luminance(bg) > luminance(worst) : luminance(bg) < luminance(worst)) ? bg : worst
  )
  const softBg = mix(anchorRgb, strongRgb, dark ? 0.07 : 0.045)
  const hoverBg = mix(anchorRgb, strongRgb, dark ? 0.12 : 0.08)
  const border = mix(anchorRgb, strongRgb, dark ? 0.22 : 0.18)

  const codeBg = mix(editorRgb, strongRgb, dark ? 0.06 : 0.05)
  const code = {}
  for (const [key, [h, s]] of Object.entries(CODE_HUES)) {
    code[key] = solveText([codeBg], h, s, CODE_TARGET, dir)
  }
  code.text = solveText([codeBg], hue, sat * 0.5, dark ? 9 : 9, dir)

  const ramp = (t) => mix(accent, dark ? editorRgb : [255, 255, 255], t)

  return {
    spec,
    dark,
    tokens: {
      '--md-chrome-bg': rgbToHex(chromeRgb),
      '--md-sidebar-bg': rgbToHex(sidebarRgb),
      '--md-surface': rgbToHex(surfaceRgb),
      '--md-editor-bg': rgbToHex(editorRgb),
      '--md-soft-bg': rgbToHex(softBg),
      '--md-hover': rgbToHex(hoverBg),
      '--md-border': rgbToHex(border),
      '--md-line': rgba(border, 0.72),
      '--md-line-strong': rgbToHex(border),
      '--md-text-strong': rgbToHex(text.strong),
      '--md-text-regular': rgbToHex(text.regular),
      '--md-text-secondary': rgbToHex(text.secondary),
      '--md-text-placeholder': rgbToHex(text.placeholder),
      '--md-text-disabled': rgbToHex(text.disabled),
      '--md-selection-bg': rgba(accent, dark ? 0.34 : 0.24),
      '--md-selection-fg': rgbToHex(text.strong),
      '--md-action-bg': rgbToHex(text.strong),
      '--md-action-fg': rgbToHex(editorRgb),
      '--md-action-hover': rgbToHex(mix(text.strong, editorRgb, 0.18)),
      '--md-focus-ring': `0 0 0 3px ${rgba(accent, 0.22)}`,
      '--md-shadow': dark ? '0 18px 44px rgba(0, 0, 0, 0.5)' : '0 14px 36px rgba(15, 23, 42, 0.1)',
      '--md-card-shadow': dark
        ? '0 1px 2px rgba(0, 0, 0, 0.24), 0 12px 32px rgba(0, 0, 0, 0.28)'
        : '0 1px 2px rgba(15, 23, 42, 0.04), 0 10px 30px rgba(15, 23, 42, 0.05)',
      '--md-pop-shadow': dark
        ? '0 20px 48px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.32)'
        : '0 18px 44px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.08)',
      '--el-color-primary': rgbToHex(accent),
      '--el-color-primary-light-3': rgbToHex(ramp(0.3)),
      '--el-color-primary-light-5': rgbToHex(ramp(0.5)),
      '--el-color-primary-light-7': rgbToHex(ramp(0.7)),
      '--el-color-primary-light-8': rgbToHex(ramp(0.8)),
      '--el-color-primary-light-9': rgbToHex(ramp(0.9)),
      '--el-color-primary-dark-2': rgbToHex(mix(accent, [0, 0, 0], 0.2)),
      '--el-text-color-primary': rgbToHex(text.strong),
      '--el-text-color-regular': rgbToHex(text.regular),
      '--el-text-color-secondary': rgbToHex(text.secondary),
      '--el-text-color-placeholder': rgbToHex(text.placeholder),
      '--el-text-color-disabled': rgbToHex(text.disabled),
      '--el-bg-color': rgbToHex(surfaceRgb),
      '--el-bg-color-page': rgbToHex(editorRgb),
      '--el-bg-color-overlay': rgbToHex(surfaceRgb),
      '--el-fill-color': rgbToHex(softBg),
      '--el-fill-color-light': rgbToHex(mix(softBg, surfaceRgb, 0.4)),
      '--el-fill-color-lighter': rgbToHex(mix(softBg, surfaceRgb, 0.7)),
      '--el-fill-color-extra-light': rgbToHex(mix(softBg, surfaceRgb, 0.85)),
      '--el-fill-color-dark': rgbToHex(mix(softBg, editorRgb, 0.4)),
      '--el-fill-color-blank': rgbToHex(mix(softBg, editorRgb, 0.2)),
      '--el-border-color': rgbToHex(border),
      '--el-border-color-light': rgbToHex(mix(border, editorRgb, 0.3)),
      '--el-border-color-lighter': rgbToHex(mix(border, editorRgb, 0.55)),
      '--el-border-color-extra-light': rgbToHex(mix(border, editorRgb, 0.75)),
      '--md-code-bg': rgbToHex(codeBg),
      '--md-code-text': rgbToHex(code.text),
      '--md-code-comment': rgbToHex(code.comment),
      '--md-code-keyword': rgbToHex(code.keyword),
      '--md-code-string': rgbToHex(code.string),
      '--md-code-number': rgbToHex(code.number),
      '--md-code-title': rgbToHex(code.title),
      '--md-code-builtin': rgbToHex(code.builtin),
      '--md-code-attr': rgbToHex(code.attr),
      '--md-code-meta': rgbToHex(code.meta),
      '--md-fx-accent': accent.map((v) => Math.round(v)).join(' '),
      '--md-fx-ink': strongRgb.map((v) => Math.round(v)).join(' '),
      '--md-fx-surface': surfaceRgb.map((v) => Math.round(v)).join(' ')
    },
    preview: {
      swatch: rgbToHex(chromeRgb),
      panel: rgbToHex(surfaceRgb),
      accent: rgbToHex(accent),
      text: rgbToHex(text.strong),
      mode: spec.mode,
      fx: spec.fx
    }
  }
}

const built = THEMES.map(buildTheme)
const lightDefault = built.find((t) => t.spec.id === 'minimal-void')
const darkDefault = built.find((t) => t.spec.id === 'void')

const block = (selector, theme, comment) => {
  const lines = Object.entries(theme.tokens).map(([k, v]) => `  ${k}: ${v};`)
  return `${comment}\n${selector} {\n${lines.join('\n')}\n}\n`
}

let css = `/* ==========================================================================
   MdPad 皮肤令牌（由 scripts/generate-themes.mjs 生成，请勿手改）
   16 套皮肤共用同一套令牌；文字色由对比度求解器反推：
   正文 7–12:1（默认皮肤 minimal-void / void 豁免上限），次要 ≥4.5:1，占位 ≥3:1，代码 ≥4.5:1。
   阅读区（编辑/预览）禁止任何纹路与动效，动效只出现在标题栏、侧栏、空状态与启动屏。
   ========================================================================== */\n\n`

css += block(':root', lightDefault, '/* 浅色默认：极简留白（纯白底 + 纯黑字） */')
css += '\n' + block('html.dark', darkDefault, '/* 深色默认：极简黑白（纯黑底 + 纯白字） */')

for (const theme of built) {
  const selector = theme.dark
    ? `html.dark[data-dark-palette='${theme.spec.id}']`
    : `html:not(.dark)[data-dark-palette='${theme.spec.id}']`
  css += '\n' + block(selector, theme, `/* ${theme.dark ? '深色' : '浅色'} · ${theme.spec.id} */`)
}

fs.writeFileSync(outCss, css, 'utf8')
fs.writeFileSync(outJson, JSON.stringify(Object.fromEntries(built.map((t) => [t.spec.id, t.preview])), null, 2) + '\n', 'utf8')

/* ---------------- 生成即校验 ---------------- */
const problems = []
for (const theme of built) {
  const bgs = [theme.tokens['--md-editor-bg'], theme.tokens['--md-surface'], theme.tokens['--md-sidebar-bg'], theme.tokens['--md-chrome-bg']].map(hexToRgb)
  const editorRgb = hexToRgb(theme.tokens['--md-editor-bg'])
  const check = (name, token, min, cap) => {
    const ratios = bgs.map((bg) => contrast(hexToRgb(theme.tokens[token]), bg))
    const worst = Math.min(...ratios)
    const reading = contrast(hexToRgb(theme.tokens[token]), editorRgb)
    if (worst < min) problems.push(`${theme.spec.id} ${name} 最低 ${worst.toFixed(2)} < ${min}`)
    if (cap && !theme.spec.isDefault && reading > cap) problems.push(`${theme.spec.id} ${name} 阅读区 ${reading.toFixed(2)} > ${cap}`)
  }
  check('正文', '--md-text-strong', 7, 12)
  check('常规', '--md-text-regular', 4.5)
  check('次要', '--md-text-secondary', 4.5)
  check('占位', '--md-text-placeholder', 3)
  const codeBg = hexToRgb(theme.tokens['--md-code-bg'])
  for (const key of ['text', 'comment', 'keyword', 'string', 'number', 'title', 'builtin', 'attr', 'meta']) {
    const ratio = contrast(hexToRgb(theme.tokens[`--md-code-${key}`]), codeBg)
    if (ratio < 4.5) problems.push(`${theme.spec.id} 代码 ${key} ${ratio.toFixed(2)} < 4.5`)
  }
}

if (problems.length) {
  console.error('对比度校验未通过：\n' + problems.join('\n'))
  process.exit(1)
}
console.log(`已生成 ${built.length} 套皮肤：${path.relative(root, outCss)}、${path.relative(root, outJson)}`)
