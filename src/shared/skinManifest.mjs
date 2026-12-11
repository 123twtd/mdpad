/**
 * 皮肤包（skin package）共享模块：格式定义、校验、令牌求解。
 *
 * 同一份逻辑被四处复用：
 *  - scripts/generate-skins.mjs：生成随包 15 套纯色皮肤包与默认 themes.css；
 *  - src/main/skinStore.ts：导入 zip 时校验皮肤包；
 *  - src/renderer/src/lib/bundledSkins.ts：校验随包皮肤（含明暗双变体）；
 *  - 渲染层：皮肤令牌 CSS 注入。
 *
 * 皮肤包只走清单驱动：skin.json + assets/ 素材，不允许携带任意 CSS，
 * 因此第三方皮肤无法破坏界面结构，文字对比度也能被统一校验。
 *
 * 变体约定：
 *  - 随包皮肤可以写 variants.light / variants.dark 两套配色（模式分段器在两套之间切换）；
 *  - 导入的皮肤包只有一套配色（mode + colors），模式分段器对它不生效。
 */

/* ---------------- 格式常量 ---------------- */

export const SKIN_FORMAT = 'mdpad-skin/1'

/** 内置皮肤 id（自定义皮肤不得占用）
 *  「极简留白」与「极简黑白」已合并成一套「极简」（浅色纯白 / 深色纯黑），旧的 void id 不再随包：
 *  存了 void 的旧设置在 normalizeSettings 里会被判为未知皮肤，自动回落到默认的 minimal-void。
 *  1.8.0-alpha.18 起随包只留 7 套：极简 + 6 套图案皮肤，其余纯色皮肤（奶油柔光、编辑排版、
 *  工程蓝图、霓虹午夜、赛博冲刺、复古终端、雾青玻璃、石墨制图、午夜航图、暖砂手账）已下线，
 *  旧设置里的这些 id 同 void 一样按未知皮肤回落到默认。 */
export const BUILTIN_SKIN_IDS = ['minimal-void']

/** 随包分发的图案皮肤 id：与内置纯色皮肤一样，不允许被自定义皮肤包占用 */
export const BUNDLED_PATTERN_SKIN_IDS = ['ink-wash', 'starship', 'gothic', 'newsprint', 'emperor', 'jiangnan']

/** 全部随包皮肤 id（画廊里的「随包」一档） */
export const BUNDLED_SKIN_IDS = [...BUILTIN_SKIN_IDS, ...BUNDLED_PATTERN_SKIN_IDS]

/** 所有不可被自定义皮肤占用的 id */
export const RESERVED_SKIN_IDS = BUNDLED_SKIN_IDS

/** 默认皮肤：浅色纯白、深色纯黑两个变体都在同一套「极简」里 */
export const DEFAULT_LIGHT_SKIN = 'minimal-void'
export const DEFAULT_DARK_SKIN = 'minimal-void'

/** 材质纹路：只按名字取值，具体画法在 theme-atmosphere.css 里按 html[data-skin-fx] 决定 */
export const FX = [
  'none', 'soft', 'rule', 'news', 'grid', 'clouds', 'hud', 'book', 'glow', 'cut', 'scan', 'orbit', 'paper',
  'imperial'
]

/** 阅读区最多能透出多少底图：再多就不是「点缀」而是「干扰正文」了 */
export const MAX_READING_TRANSLUCENCY = 0.5

/**
 * 阅读区遮罩下限按采样百分位反推：允许极少数（最亮 / 最暗的）采样点不满足契约，
 * 否则一张带高光笔触的底图会把透底行程压成 0。框架层同样按百分位放行，
 * 只是比阅读区更严格一点——侧栏文字比正文短，但也不能被一整片亮斑吃掉。
 */
export const READING_SAMPLE_PERCENTILE = 0.9
export const FRAME_SAMPLE_PERCENTILE = 0.85

/** 图层所在平面：壁纸（最底）/ 框架（标题栏、侧栏、状态栏、空状态）/ 阅读区 / 前景（压在文字之上） */
export const PLANES = ['wallpaper', 'frame', 'reading', 'foreground']
export const FRAME_TARGETS = ['all', 'title-bar', 'sidebar', 'status-bar', 'empty-state']
export const ANIMATIONS = ['none', 'drift', 'breathe', 'float', 'scan', 'spin', 'swim', 'rise']
export const REPEATS = ['no-repeat', 'repeat', 'repeat-x', 'repeat-y']
export const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'soft-light', 'luminosity']
export const ASSET_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'svg']

export const LIMITS = {
  zipBytes: 24 * 1024 * 1024,
  assetBytes: 8 * 1024 * 1024,
  totalAssetBytes: 32 * 1024 * 1024,
  entries: 200,
  layers: 12,
  nameLength: 24
}

/** 阅读区图层与前景图层的透明度上限：它们压在文字附近，必须比框架层克制 */
export const OPACITY_CAPS = { wallpaper: 1, frame: 1, reading: 0.35, foreground: 0.35 }

/* ---------------- 颜色与对比度 ---------------- */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export const hexToRgb = (hex) => {
  const raw = String(hex).trim().replace(/^#/, '')
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw
  if (!/^[0-9a-fA-F]{6}$/.test(full)) throw new Error(`非法颜色：${hex}`)
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16))
}

export const rgbToHex = (rgb) =>
  '#' + rgb.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')

const srgbToLinear = (c) => {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export const luminance = ([r, g, b]) =>
  0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)

/** 对比度（WCAG 2.x）。参数可以是 hex 字符串或 [r,g,b] */
export const contrast = (a, b) => {
  const la = luminance(typeof a === 'string' ? hexToRgb(a) : a)
  const lb = luminance(typeof b === 'string' ? hexToRgb(b) : b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
const rgba = (rgb, alpha) => `rgba(${rgb.map((v) => Math.round(v)).join(', ')}, ${alpha})`

export const rgbToHsl = ([r, g, b]) => {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6
  else if (max === gn) h = ((bn - rn) / d + 2) / 6
  else h = ((rn - gn) / d + 4) / 6
  return [h * 360, s, l]
}

export const hslToRgb = ([h, s, l]) => {
  const hn = (((h % 360) + 360) % 360) / 360
  if (s === 0) return [l * 255, l * 255, l * 255]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const channel = (t) => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  return [channel(hn + 1 / 3) * 255, channel(hn) * 255, channel(hn - 1 / 3) * 255]
}

/**
 * 在给定色相/饱和度下求一个文字色，使它对所有背景的最小对比度等于目标值。
 * 背景越接近目标方向越界时自动降低饱和度，保证一定解得出来。
 */
export function solveText(bgs, hue, sat, target, dir) {
  const worst = (rgb) => Math.min(...bgs.map((bg) => contrast(rgb, bg)))
  for (const s of [sat, sat * 0.6, sat * 0.3, 0]) {
    let lo = 0
    let hi = 1
    const at = (l) => worst(hslToRgb([hue, s, l]))
    const extreme = dir === 'dark' ? at(0) : at(1)
    if (extreme < target) continue
    for (let i = 0; i < 48; i++) {
      const mid = (lo + hi) / 2
      const value = at(mid)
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

/** 正文 7–12:1（默认皮肤豁免上限），次要 ≥4.5:1，占位 ≥3:1，代码 ≥4.5:1 */
export const TARGETS = { strong: 9.6, regular: 7.4, secondary: 4.8, placeholder: 3.2, disabled: 2.6 }
export const DEFAULT_SKIN_TARGETS = { strong: 21, regular: 14, secondary: 7, placeholder: 4.5, disabled: 3 }
export const CODE_TARGET = 4.6

export const CODE_KEYS = ['text', 'comment', 'keyword', 'string', 'number', 'title', 'builtin', 'attr', 'meta']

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

/* ---------------- 令牌求解 ---------------- */

/**
 * 由皮肤规格求出一整套令牌。
 * spec: { mode, isDefault?, chrome, sidebar, surface, editor, accent, tint?, text?, code? }
 *   text / code 显式给出时直接使用（由 checkSkinTokens 负责校验），否则由求解器反推。
 */
export function buildSkinTokens(spec) {
  const dark = spec.mode === 'dark'
  const bgs = [spec.editor, spec.surface, spec.sidebar, spec.chrome].map(hexToRgb)
  const editorRgb = hexToRgb(spec.editor)
  const dir = dark ? 'light' : 'dark'
  const targets = spec.isDefault ? DEFAULT_SKIN_TARGETS : TARGETS
  const [hue, sat] = spec.tint ?? [0, 0]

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

  const explicitText = spec.text ?? null
  const pick = (key, fallback) => (explicitText && explicitText[key] ? hexToRgb(explicitText[key]) : fallback)

  // 带图案的皮肤需要给文字留出「图案透上来」的余量：把次要 / 占位 / 常规文字的目标对比度抬高，
  // 图案才叠得上去。headroom 由校验器按需逐步加大，不是无脑拉满。
  const headroom = Number.isFinite(spec.headroom) ? Math.max(0, spec.headroom) : 0

  const text = {
    strong: pick('strong', spec.isDefault ? (dark ? [255, 255, 255] : [0, 0, 0]) : solveWithFloor(targets.strong, 7.1, sat)),
    regular: pick('regular', solveWithFloor(targets.regular + headroom, 4.6 + headroom, sat * 0.8)),
    secondary: pick('secondary', solveWithFloor(targets.secondary + headroom, 4.6 + headroom, sat * 0.6)),
    placeholder: pick('placeholder', solveWithFloor(targets.placeholder + headroom, 3.1 + headroom, sat * 0.5)),
    disabled: pick('disabled', solveWithFloor(targets.disabled, 2.4, sat * 0.4))
  }

  const accent = hexToRgb(spec.accent)
  const surfaceRgb = hexToRgb(spec.surface)
  const sidebarRgb = hexToRgb(spec.sidebar)
  const chromeRgb = hexToRgb(spec.chrome)
  const strongRgb = text.strong

  // 软底/悬停/描边统一以“最不利表面”为基准：浅色取最暗表面，深色取最亮表面。
  const anchorRgb = bgs.reduce((worst, bg) =>
    (dark ? luminance(bg) > luminance(worst) : luminance(bg) < luminance(worst)) ? bg : worst
  )
  const softBg = mix(anchorRgb, strongRgb, dark ? 0.07 : 0.045)
  const hoverBg = mix(anchorRgb, strongRgb, dark ? 0.12 : 0.08)
  const border = mix(anchorRgb, strongRgb, dark ? 0.22 : 0.18)

  const codeBg = mix(editorRgb, strongRgb, dark ? 0.06 : 0.05)
  const explicitCode = spec.code ?? null
  const code = {}
  // 代码色同样要留余量：代码块底色一旦透出底图，4.6:1 的目标会立刻掉到契约以下
  const codeTarget = CODE_TARGET + headroom
  for (const [key, [h, s]] of Object.entries(CODE_HUES)) {
    code[key] =
      explicitCode && explicitCode[key] ? hexToRgb(explicitCode[key]) : solveText([codeBg], h, s, codeTarget, dir)
  }
  code.text =
    explicitCode && explicitCode.text ? hexToRgb(explicitCode.text) : solveText([codeBg], hue, sat * 0.5, 9 + headroom, dir)

  const ramp = (t) => mix(accent, dark ? editorRgb : [255, 255, 255], t)

  const tokens = {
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
  }

  return {
    dark,
    tokens,
    preview: {
      swatch: rgbToHex(chromeRgb),
      panel: rgbToHex(surfaceRgb),
      accent: rgbToHex(accent),
      text: rgbToHex(text.strong),
      mode: spec.mode
    }
  }
}

/** 校验一套令牌是否满足对比度契约，返回问题列表（空数组表示通过） */
export function checkSkinTokens(tokens, { isDefault = false } = {}) {
  const problems = []
  const bgs = ['--md-editor-bg', '--md-surface', '--md-sidebar-bg', '--md-chrome-bg'].map((k) => hexToRgb(tokens[k]))
  const editorRgb = hexToRgb(tokens['--md-editor-bg'])
  const check = (name, token, min, cap) => {
    const worst = Math.min(...bgs.map((bg) => contrast(hexToRgb(tokens[token]), bg)))
    const reading = contrast(hexToRgb(tokens[token]), editorRgb)
    if (worst < min) problems.push(`${name} 最低对比度 ${worst.toFixed(2)} < ${min}`)
    if (cap && !isDefault && reading > cap) problems.push(`${name} 阅读区对比度 ${reading.toFixed(2)} > ${cap}`)
  }
  check('正文', '--md-text-strong', 7, 12)
  check('常规文字', '--md-text-regular', 4.5)
  check('次要文字', '--md-text-secondary', 4.5)
  check('占位文字', '--md-text-placeholder', 3)
  const codeBg = hexToRgb(tokens['--md-code-bg'])
  for (const key of CODE_KEYS) {
    const ratio = contrast(hexToRgb(tokens[`--md-code-${key}`]), codeBg)
    if (ratio < 4.5) problems.push(`代码 ${key} 对比度 ${ratio.toFixed(2)} < 4.5`)
  }
  const action = contrast(hexToRgb(tokens['--md-action-fg']), hexToRgb(tokens['--md-action-bg']))
  if (action < 4.5) problems.push(`主按钮对比度 ${action.toFixed(2)} < 4.5`)
  return problems
}

/** 变体令牌 → CSS 规则体。id 已校验过字符集，可安全插值。 */
function variantTokenBody(variant) {
  const lines = Object.entries(variant.tokens).map(([key, value]) => `  ${key}: ${value};`)
  lines.push(`  --md-skin-chrome: ${variant.colors.chrome};`)
  lines.push(`  --md-skin-sidebar: ${variant.colors.sidebar};`)
  lines.push(`  --md-skin-surface: ${variant.colors.surface};`)
  lines.push(`  --md-skin-frame-veil: ${Math.round(variant.frameVeil * 100)}%;`)
  return lines.join('\n')
}

/** 单个变体的 CSS 规则：只对它的模式生效 */
export function skinVariantCss(id, variant) {
  const selector =
    variant.mode === 'dark'
      ? `html.dark[data-skin-id='${id}']`
      : `html:not(.dark)[data-skin-id='${id}']`
  return `${selector} {\n${variantTokenBody(variant)}\n}\n`
}

/**
 * 整套皮肤的 CSS：明暗双变体各写各的；只有一套时两种模式都注入同一套令牌
 * （导入包只有一套配色，模式分段器对它不生效）。
 */
export function skinCss(id, variants) {
  const light = variants.light
  const dark = variants.dark
  if (light && dark) return skinVariantCss(id, light) + skinVariantCss(id, dark)
  const only = light ?? dark
  if (!only) return ''
  return `html.dark[data-skin-id='${id}'],\nhtml:not(.dark)[data-skin-id='${id}'] {\n${variantTokenBody(only)}\n}\n`
}

/* ---------------- 图层透底上限 ---------------- */

/**
 * 图层压在文字下面时，底图 / 纹样的像素会透上来，文字对比度会被拉低。
 * 校验时拿不到像素就按最坏情况兜底（纯白 + 纯黑）；主进程导入皮肤包时会把素材
 * 采样成一小撮代表色传进来，这样图案能按真实画面尽量放开，又不会把文字对比度拉出契约。
 */
const EXTREME_SAMPLES = [
  [255, 255, 255],
  [0, 0, 0]
]

const FRAME_SURFACE_KEYS = ['--md-chrome-bg', '--md-sidebar-bg', '--md-surface']
const FRAME_BLEED_NEEDS = [
  ['--md-text-strong', 7],
  ['--md-text-regular', 4.5],
  ['--md-text-secondary', 4.5],
  ['--md-text-placeholder', 3]
]

const READING_BLEED_NEEDS = [
  ['--md-text-strong', 7],
  ['--md-text-regular', 7],
  ['--md-text-secondary', 4.5],
  ['--md-text-placeholder', 3]
]

const CODE_BLEED_NEEDS = CODE_KEYS.map((key) => [`--md-code-${key}`, 4.5])

const round3 = (value) => Math.round(value * 1000) / 1000

/** 对比度只取决于亮度，按亮度排序后等距取样即可代表整张图（含最亮与最暗） */
export function reduceSamples(samples, count = 12) {
  const valid = (samples ?? []).filter(
    (s) => Array.isArray(s) && s.length >= 3 && s.every((v) => Number.isFinite(v))
  )
  if (valid.length <= count) return valid
  const sorted = [...valid].sort((a, b) => luminance(a) - luminance(b))
  const picked = []
  for (let i = 0; i < count; i++) {
    picked.push(sorted[Math.round((i / (count - 1)) * (sorted.length - 1))])
  }
  return picked
}

function pairsHold(tokens, bg, pairs) {
  for (const [token, min] of pairs) {
    if (contrast(hexToRgb(tokens[token]), bg) < min - 0.01) return false
  }
  return true
}

/**
 * 框架纹样叠在表面上的最大透明度。
 * samples 缺省时按最坏情况（纯白 / 纯黑）算，结果通常接近 0——即「没有采样就不敢放图案」。
 */
export function maxPatternOpacity(tokens, samples = EXTREME_SAMPLES, { percentile = 1 } = {}) {
  const picked = reduceSamples(samples)
  if (!picked.length) return 0
  const surfaces = FRAME_SURFACE_KEYS.map((k) => hexToRgb(tokens[k]))
  const ok = (p) => {
    let pass = 0
    for (const sample of picked) {
      for (const surface of surfaces) {
        if (pairsHold(tokens, mix(surface, sample, p), FRAME_BLEED_NEEDS)) pass++
      }
    }
    return pass / (picked.length * surfaces.length) >= percentile - 1e-9
  }
  if (!ok(0)) return 0
  if (ok(1)) return 1
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (ok(mid)) lo = mid
    else hi = mid
  }
  return round3(lo)
}

/**
 * 底图透上来时，表面至少要有多少不透明度（frameVeil / readingVeil 的下限）。
 * veil 是「表面不透明度」：1 = 完全不透明（看不到底图），0 = 整张底图直接透上来。
 * layerOpacity 是壁纸图层自身的透明度；底图之下还有窗口底色（chrome）。
 * percentile < 1 时允许一小撮最极端的采样点不满足契约（只给阅读区用）。
 */
export function minBackdropVeil(
  tokens,
  samples = EXTREME_SAMPLES,
  { layerOpacity = 1, reading = false, percentile = 1 } = {}
) {
  const picked = reduceSamples(samples)
  if (!picked.length) return 1
  const ratio = (veil) => backdropPassRatio(tokens, picked, { layerOpacity, reading, veil })
  const ok = (veil) => ratio(veil) >= percentile - 1e-9
  if (!ok(1)) return 1
  if (ok(0)) return 0
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (ok(mid)) hi = mid
    else lo = mid
  }
  return round3(hi)
}

/** 给定表面不透明度，底图透上来之后还有多少比例的采样点满足契约 */
function backdropPassRatio(tokens, picked, { layerOpacity, reading, veil }) {
  const base = hexToRgb(tokens['--md-chrome-bg'])
  const surfaces = (reading ? ['--md-editor-bg'] : FRAME_SURFACE_KEYS).map((k) => hexToRgb(tokens[k]))
  const pairs = reading ? READING_BLEED_NEEDS : FRAME_BLEED_NEEDS
  const codeBg = hexToRgb(tokens['--md-code-bg'])
  let pass = 0
  for (const sample of picked) {
    const wall = mix(base, sample, layerOpacity)
    if (!surfaces.every((surface) => pairsHold(tokens, mix(wall, surface, veil), pairs))) continue
    if (reading && !pairsHold(tokens, mix(wall, codeBg, veil), CODE_BLEED_NEEDS)) continue
    pass++
  }
  return pass / picked.length
}

/**
 * 某个遮罩浓度下契约是否成立。用来判断「完全不透明时是否已经兜得住」——
 * 兜不住说明文字色本身不够，得靠 headroom 把目标对比度抬上去，而不是靠遮罩。
 */
export function backdropHoldsAtVeil(
  tokens,
  samples = EXTREME_SAMPLES,
  { layerOpacity = 1, reading = false, percentile = 1, veil = 1 } = {}
) {
  const picked = reduceSamples(samples)
  if (!picked.length) return true
  return backdropPassRatio(tokens, picked, { layerOpacity, reading, veil }) >= percentile - 1e-9
}

/**
 * 底图与框架纹样同时存在时，纹样还能叠多少：
 * 表面按 veil（表面不透明度）压在底图上，再叠纹样，两者共用同一份对比度预算。
 */
export function maxPatternOpacityWithBackdrop(
  tokens,
  patternSamples = EXTREME_SAMPLES,
  wallSamples = EXTREME_SAMPLES,
  { veil = 1, layerOpacity = 1, percentile = 1 } = {}
) {
  const patterns = reduceSamples(patternSamples)
  const walls = reduceSamples(wallSamples)
  if (!patterns.length) return 0
  const base = hexToRgb(tokens['--md-chrome-bg'])
  const surfaces = FRAME_SURFACE_KEYS.map((k) => hexToRgb(tokens[k]))
  const unders = []
  for (const surface of surfaces) {
    if (!walls.length || veil >= 1) {
      unders.push(surface)
      continue
    }
    for (const wall of walls) unders.push(mix(mix(base, wall, layerOpacity), surface, veil))
  }
  const ok = (p) => {
    let pass = 0
    for (const sample of patterns) {
      for (const under of unders) {
        if (pairsHold(tokens, mix(under, sample, p), FRAME_BLEED_NEEDS)) pass++
      }
    }
    return pass / (patterns.length * unders.length) >= percentile - 1e-9
  }
  if (!ok(0)) return 0
  if (ok(1)) return 1
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (ok(mid)) lo = mid
    else hi = mid
  }
  return round3(lo)
}

/* ---------------- 清单校验 ---------------- */

const ID_RE = /^[a-z0-9][a-z0-9-]{1,30}$/
const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/
/** background-size / position 只允许纯数值与关键字，杜绝把 url() / 分号塞进来 */
const SAFE_CSS_VALUE_RE = /^[a-z0-9\s.,%()/-]{1,80}$/i

const COLOR_KEYS = ['chrome', 'sidebar', 'surface', 'editor', 'accent']
const TEXT_KEYS = ['strong', 'regular', 'secondary', 'placeholder', 'disabled']

const isHex = (value) => typeof value === 'string' && HEX_RE.test(value.trim())

function normalizeAssetPath(value) {
  const raw = String(value ?? '').trim().replace(/\\/g, '/')
  if (!raw) return null
  if (raw.startsWith('/') || raw.includes('..') || raw.includes(':')) return null
  const ext = raw.split('.').pop()?.toLowerCase() ?? ''
  if (!ASSET_EXTENSIONS.includes(ext)) return null
  return raw
}

function normalizeLayer(raw, index, errors, warnings = errors, where = 'layers') {
  const at = `${where}[${index}]`
  if (!raw || typeof raw !== 'object') {
    errors.push(`${at} 必须是对象`)
    return null
  }
  const plane = raw.plane
  if (!PLANES.includes(plane)) {
    errors.push(`${at}.plane 必须是 ${PLANES.join(' / ')} 之一`)
    return null
  }
  const asset = normalizeAssetPath(raw.asset)
  if (!asset) {
    errors.push(`${at}.asset 必须是包内相对路径，且扩展名为 ${ASSET_EXTENSIONS.join(' / ')}`)
    return null
  }
  const opacity = raw.opacity === undefined ? (plane === 'wallpaper' ? 0.6 : 0.35) : Number(raw.opacity)
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
    errors.push(`${at}.opacity 必须是 0–1 的数值`)
    return null
  }
  const cap = OPACITY_CAPS[plane]
  const opacityCapped = Math.min(opacity, cap)
  // 超上限不算错误：前景层压在文字上，本来就该压得更淡，按上限收口即可
  if (opacity > cap) warnings.push(`${at}.opacity ${opacity} 超过 ${plane} 平面上限 ${cap}，已按上限处理`)

  const animate = raw.animate === undefined ? 'none' : raw.animate
  if (!ANIMATIONS.includes(animate)) {
    errors.push(`${at}.animate 必须是 ${ANIMATIONS.join(' / ')} 之一`)
    return null
  }
  if (plane === 'reading' && animate !== 'none') {
    errors.push(`${at}：阅读区图层不允许动效`)
    return null
  }

  const repeat = raw.repeat === undefined ? (plane === 'frame' ? 'repeat' : 'no-repeat') : raw.repeat
  if (!REPEATS.includes(repeat)) {
    errors.push(`${at}.repeat 必须是 ${REPEATS.join(' / ')} 之一`)
    return null
  }
  const size = raw.size === undefined ? (plane === 'wallpaper' ? 'cover' : 'auto') : String(raw.size)
  if (!SAFE_CSS_VALUE_RE.test(size) || /url\(/i.test(size)) {
    errors.push(`${at}.size 只允许尺寸关键字或数值`)
    return null
  }
  const position = raw.position === undefined ? 'center' : String(raw.position)
  if (!SAFE_CSS_VALUE_RE.test(position) || /url\(/i.test(position)) {
    errors.push(`${at}.position 只允许位置关键字或数值`)
    return null
  }
  const blend = raw.blend === undefined ? 'normal' : raw.blend
  if (!BLENDS.includes(blend)) {
    errors.push(`${at}.blend 必须是 ${BLENDS.join(' / ')} 之一`)
    return null
  }
  const parallax = raw.parallax === undefined ? 0 : Number(raw.parallax)
  if (!Number.isFinite(parallax) || parallax < 0 || parallax > 1) {
    errors.push(`${at}.parallax 必须是 0–1 的数值`)
    return null
  }
  const speed = raw.speed === undefined ? 1 : Number(raw.speed)
  if (!Number.isFinite(speed) || speed < 0.2 || speed > 3) {
    errors.push(`${at}.speed 必须是 0.2–3 的数值`)
    return null
  }
  const target = plane === 'frame' ? (raw.target === undefined ? 'all' : raw.target) : 'all'
  if (plane === 'frame' && !FRAME_TARGETS.includes(target)) {
    errors.push(`${at}.target 必须是 ${FRAME_TARGETS.join(' / ')} 之一`)
    return null
  }
  const id = typeof raw.id === 'string' && /^[a-z0-9][a-z0-9-]{0,23}$/i.test(raw.id) ? raw.id : `layer-${index + 1}`

  return { id, plane, target, asset, repeat, size, position, opacity: opacityCapped, blend, parallax, animate, speed }
}

function normalizeLayers(rawLayers, where, errors, warnings, assetPaths) {
  if (!Array.isArray(rawLayers)) {
    errors.push(`${where} 必须是数组`)
    return []
  }
  if (rawLayers.length > LIMITS.layers) {
    errors.push(`${where} 最多 ${LIMITS.layers} 层`)
    return []
  }
  const layers = []
  const seen = new Set()
  rawLayers.slice(0, LIMITS.layers).forEach((layer, index) => {
    const normalized = normalizeLayer(layer, index, errors, warnings, where)
    if (!normalized) return
    if (seen.has(normalized.id)) {
      errors.push(`${where}[${index}].id "${normalized.id}" 重复`)
      return
    }
    seen.add(normalized.id)
    if (assetPaths && !assetPaths.has(normalized.asset)) {
      errors.push(`${where}[${index}].asset 引用的 ${normalized.asset} 不在包内`)
      return
    }
    layers.push(normalized)
  })
  return layers
}

/** text / code：既可以写 "auto" 让求解器反推，也可以只给部分颜色 */
function normalizeColorMap(rawValue, keys, where, errors) {
  if (rawValue === undefined || rawValue === 'auto') return 'auto'
  if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
    errors.push(`${where} 必须是 "auto" 或颜色对象`)
    return 'auto'
  }
  const map = {}
  for (const key of keys) {
    if (rawValue[key] === undefined) continue
    if (!isHex(rawValue[key])) errors.push(`${where}.${key} 必须是 #rgb 或 #rrggbb`)
    else map[key] = rawValue[key].trim()
  }
  if (Object.keys(map).length === 0) {
    errors.push(`${where} 至少要给出一个颜色，或直接写 "auto"`)
    return 'auto'
  }
  return map
}

function normalizeFrameVeil(rawValue, where, errors) {
  if (rawValue === undefined) return null
  const value = Number(rawValue)
  if (!Number.isFinite(value) || value < 0.7 || value > 1) {
    errors.push(`${where}frameVeil 必须是 0.7–1 的数值`)
    return null
  }
  return value
}

/** 一套配色（变体）的原始规格；单套皮肤与 variants.<mode> 共用 */
function normalizeVariantSpec(raw, mode, where, errors, warnings, assetPaths) {
  const colors = raw.colors ?? {}
  for (const key of COLOR_KEYS) {
    if (!isHex(colors[key])) errors.push(`${where}colors.${key} 必须是 #rgb 或 #rrggbb`)
  }

  let fx = 'none'
  if (raw.fx !== undefined) {
    if (!FX.includes(raw.fx)) errors.push(`${where}fx 必须是 ${FX.join(' / ')} 之一`)
    else fx = raw.fx
  }

  let tint = null
  if (raw.tint !== undefined) {
    if (!Array.isArray(raw.tint) || raw.tint.length !== 2) {
      errors.push(`${where}tint 必须是 [色相, 饱和度]`)
    } else {
      tint = [Number(raw.tint[0]) || 0, clamp(Number(raw.tint[1]) || 0, 0, 0.6)]
    }
  }

  return {
    mode,
    colors,
    text: normalizeColorMap(raw.text, TEXT_KEYS, `${where}text`, errors),
    code: normalizeColorMap(raw.code, CODE_KEYS, `${where}code`, errors),
    fx,
    tint,
    layers: raw.layers === undefined ? null : normalizeLayers(raw.layers, `${where}layers`, errors, warnings, assetPaths),
    frameVeil: normalizeFrameVeil(raw.frameVeil, where, errors)
  }
}

function deriveTint(accentHex) {
  const [h, s] = rgbToHsl(hexToRgb(accentHex))
  return [h, clamp(s * 0.8, 0, 0.3)]
}

/** 默认皮肤的两套配色豁免「阅读区对比度上限」：纯白 / 纯黑本来就该是 21:1 */
function isDefaultVariant(id, mode) {
  return (mode === 'light' && id === DEFAULT_LIGHT_SKIN) || (mode === 'dark' && id === DEFAULT_DARK_SKIN)
}

/**
 * 求解单个变体：文字色 → 契约校验 → 图层透底上限 / 遮罩下限 → 按上限收口。
 * 返回的 variant 已经是可以直接注入渲染层的最终形态。
 */
function solveVariant(id, spec, baseLayers, baseFrameVeil, options, warnings, label) {
  const layers = (spec.layers ?? baseLayers).map((layer) => ({ ...layer }))
  const requested = new Map(layers.map((layer) => [layer.id, layer.opacity]))
  const frameLayers = layers.filter((layer) => layer.plane === 'frame')
  const backdropLayers = layers.filter((layer) => layer.plane === 'wallpaper' || layer.plane === 'reading')
  const hasBackdrop = backdropLayers.length > 0
  const wallpaperOpacity = backdropLayers.reduce((max, layer) => Math.max(max, layer.opacity), 0)
  const requestedFrameVeil = spec.frameVeil ?? baseFrameVeil
  const wantsPatterns = frameLayers.length > 0 || hasBackdrop
  const headrooms = wantsPatterns ? [0, 0.6, 1.2, 1.8, 2.4] : [0]
  const isDefault = isDefaultVariant(id, spec.mode)
  const tint = spec.tint ?? deriveTint(spec.colors.accent)
  const wallpaperSamples = options.wallpaperSamples ?? null
  const patternSamples = options.patternSamples ?? {}
  const framePercentile = options.framePercentile ?? FRAME_SAMPLE_PERCENTILE
  const readingPercentile = options.readingPercentile ?? READING_SAMPLE_PERCENTILE

  const tokenSpec = {
    mode: spec.mode,
    isDefault,
    chrome: spec.colors.chrome.trim(),
    sidebar: spec.colors.sidebar.trim(),
    surface: spec.colors.surface.trim(),
    editor: spec.colors.editor.trim(),
    accent: spec.colors.accent.trim(),
    tint,
    text: spec.text === 'auto' ? null : spec.text,
    code: spec.code === 'auto' ? null : spec.code
  }

  // 图层透底上限：按素材的真实采样色（没有采样就按纯白 / 纯黑最坏情况）反推。
  // 图案想叠上去，文字就得先留出余量：这里按 headroom 逐步抬高次要 / 占位 / 常规文字的
  // 目标对比度，直到清单里写的图案浓度与遮罩浓度都能满足契约；仍然放不下的再按上限收口。
  const evaluate = (headroom) => {
    const candidate = buildSkinTokens({ ...tokenSpec, headroom })
    const problems = checkSkinTokens(candidate.tokens, { isDefault })
    if (problems.length) return { ok: false, candidate, problems }
    const minFrame = hasBackdrop
      ? minBackdropVeil(candidate.tokens, wallpaperSamples ?? undefined, {
          layerOpacity: wallpaperOpacity,
          percentile: framePercentile
        })
      : 1
    const minReading = hasBackdrop
      ? minBackdropVeil(candidate.tokens, wallpaperSamples ?? undefined, {
          layerOpacity: wallpaperOpacity,
          reading: true,
          percentile: readingPercentile
        })
      : 1
    const caps = new Map()
    const veil = Math.max(requestedFrameVeil, minFrame)
    for (const layer of frameLayers) {
      const samples = patternSamples[layer.asset]
      const cap = hasBackdrop
        ? maxPatternOpacityWithBackdrop(candidate.tokens, samples, wallpaperSamples ?? undefined, {
            veil,
            layerOpacity: wallpaperOpacity,
            percentile: framePercentile
          })
        : maxPatternOpacity(candidate.tokens, samples, { percentile: framePercentile })
      caps.set(layer.id, Math.min(OPACITY_CAPS.frame, cap))
    }
    // 阅读区完全不透明时就得兜得住：兜不住说明文字色本身不够，要靠 headroom 抬高目标对比度
    const readingHolds = hasBackdrop
      ? backdropHoldsAtVeil(candidate.tokens, wallpaperSamples ?? undefined, {
          layerOpacity: wallpaperOpacity,
          reading: true,
          percentile: readingPercentile,
          veil: 1
        })
      : true
    const fits =
      readingHolds &&
      frameLayers.every((layer) => (requested.get(layer.id) ?? 0) <= (caps.get(layer.id) ?? 0) + 1e-6) &&
      (!hasBackdrop || requestedFrameVeil >= minFrame - 1e-6)
    return { ok: true, candidate, problems, minFrame, minReading, caps, fits }
  }

  let best = null
  let chosenHeadroom = 0
  for (const headroom of headrooms) {
    const result = evaluate(headroom)
    if (!result.ok) {
      if (!best) best = result
      continue
    }
    best = result
    chosenHeadroom = headroom
    if (result.fits) break
  }

  if (!best || !best.ok) {
    return { ok: false, problems: best?.problems ?? ['无法求解出满足契约的配色'] }
  }

  const built = best.candidate
  if (chosenHeadroom > 0) {
    warnings.push(`${label}图案需要文字留余量：次要 / 占位 / 常规文字的目标对比度已抬高 ${chosenHeadroom}`)
  }

  let frameVeil = requestedFrameVeil
  if (hasBackdrop && frameVeil < best.minFrame) {
    warnings.push(`${label}frameVeil ${frameVeil} 低于对比度下限 ${best.minFrame}，已按下限处理`)
    frameVeil = best.minFrame
  }

  const frameCaps = best.caps
  for (const layer of frameLayers) {
    const limited = frameCaps.get(layer.id) ?? 0
    if (layer.opacity > limited) {
      warnings.push(`${label}图层 ${layer.id} 透明度 ${layer.opacity} 超过对比度上限 ${limited}，已按上限处理`)
      layer.opacity = limited
    }
  }

  const minReadingVeil = best.minReading
  const maxReadingTranslucency = round3(clamp(1 - minReadingVeil, 0, MAX_READING_TRANSLUCENCY))

  return {
    ok: true,
    variant: {
      mode: spec.mode,
      colors: {
        chrome: spec.colors.chrome.trim(),
        sidebar: spec.colors.sidebar.trim(),
        surface: spec.colors.surface.trim(),
        editor: spec.colors.editor.trim(),
        accent: spec.colors.accent.trim()
      },
      text: spec.text,
      code: spec.code,
      tint,
      fx: spec.fx,
      layers,
      frameVeil,
      readingVeil: minReadingVeil,
      tokens: built.tokens,
      swatch: built.preview,
      limits: {
        minFrameVeil: best.minFrame,
        minReadingVeil,
        maxReadingTranslucency,
        frameCaps: Object.fromEntries(frameCaps)
      }
    }
  }
}

/**
 * 校验皮肤包清单。
 * @param raw skin.json 解析结果
 * @param options.builtinIds 已被占用的 id（内置 + 已安装）
 * @param options.assetPaths 包内素材路径集合；给出时会检查图层引用的素材是否真的存在
 * @param options.allowVariants 是否允许 variants（只有随包皮肤可以带明暗两套）
 * @param options.patternSamples / wallpaperSamples 素材采样色（[r,g,b] 列表）
 * @returns {{ ok: boolean, errors: string[], warnings: string[], skin: object | null }}
 */
export function validateSkinManifest(raw, options = {}) {
  const errors = []
  const warnings = []
  const builtinIds = options.builtinIds ?? BUILTIN_SKIN_IDS
  const assetPaths = options.assetPaths ?? null
  const allowVariants = options.allowVariants === true

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['skin.json 必须是 JSON 对象'], warnings, skin: null }
  }
  if (raw.format !== SKIN_FORMAT) {
    errors.push(`format 必须是 "${SKIN_FORMAT}"`)
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!ID_RE.test(id)) {
    errors.push('id 只能是小写字母、数字与连字符，长度 2–31，且以字母或数字开头')
  } else if (builtinIds.includes(id)) {
    errors.push(`id "${id}" 已被占用（内置皮肤或已安装皮肤）`)
  }

  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!name) errors.push('name 不能为空')
  else if (name.length > LIMITS.nameLength) errors.push(`name 最长 ${LIMITS.nameLength} 个字符`)

  let previewAsset = null
  if (raw.preview !== undefined) {
    previewAsset = normalizeAssetPath(raw.preview)
    if (!previewAsset) errors.push('preview 必须是包内相对图片路径')
    else if (assetPaths && !assetPaths.has(previewAsset)) errors.push(`preview 引用的 ${previewAsset} 不在包内`)
  }

  // readingVeil 保留校验（老包还能导入），但不再参与渲染：透底多少由设置页滑块决定
  if (raw.readingVeil !== undefined) {
    const value = Number(raw.readingVeil)
    if (!Number.isFinite(value) || value < 0.5 || value > 1) errors.push('readingVeil 必须是 0.5–1 的数值')
    else warnings.push('readingVeil 已不再生效：阅读区透出底图由「外观」里的滑块控制，上限由对比度契约夹住')
  }

  const hasVariants = raw.variants !== undefined
  const specs = {}
  let baseLayers = []
  let baseFrameVeil = 0.82

  if (hasVariants) {
    if (!allowVariants) {
      errors.push('导入的皮肤包只支持单套配色（mode + colors），不支持 variants')
    } else if (!raw.variants || typeof raw.variants !== 'object' || Array.isArray(raw.variants)) {
      errors.push('variants 必须是对象，键为 light / dark')
    } else {
      for (const key of Object.keys(raw.variants)) {
        if (key !== 'light' && key !== 'dark') errors.push(`variants.${key} 不是合法模式（只支持 light / dark）`)
      }
      for (const mode of ['light', 'dark']) {
        const variant = raw.variants[mode]
        if (variant === undefined) continue
        if (!variant || typeof variant !== 'object' || Array.isArray(variant)) {
          errors.push(`variants.${mode} 必须是对象`)
          continue
        }
        specs[mode] = normalizeVariantSpec(variant, mode, `variants.${mode}.`, errors, warnings, assetPaths)
      }
      if (!specs.light && !specs.dark) errors.push('variants 至少要给出 light 或 dark 一套')
      for (const key of ['mode', 'colors', 'text', 'code', 'tint', 'fx']) {
        if (raw[key] !== undefined) errors.push(`使用 variants 时不要再写顶层 ${key}`)
      }
      // 顶层 layers / frameVeil 是各变体的共享默认值，变体自己写了就覆盖
      if (raw.layers !== undefined) baseLayers = normalizeLayers(raw.layers, 'layers', errors, warnings, assetPaths)
      const veil = normalizeFrameVeil(raw.frameVeil, '', errors)
      if (veil !== null) baseFrameVeil = veil
    }
  } else {
    const mode = raw.mode
    if (mode !== 'light' && mode !== 'dark') {
      errors.push('mode 必须是 light 或 dark')
    } else {
      const spec = normalizeVariantSpec(raw, mode, '', errors, warnings, assetPaths)
      specs[mode] = spec
      baseLayers = spec.layers ?? []
      baseFrameVeil = spec.frameVeil ?? 0.82
    }
  }

  if (errors.length) return { ok: false, errors, warnings, skin: null }

  const variants = {}
  const variantErrors = []
  for (const mode of ['light', 'dark']) {
    const spec = specs[mode]
    if (!spec) continue
    const label = hasVariants ? `[${mode}] ` : ''
    const solved = solveVariant(id, spec, baseLayers, baseFrameVeil, options, warnings, label)
    if (!solved.ok) {
      variantErrors.push(
        ...solved.problems.map((p) => `${label}对比度不达标：${p}（把 text 改成 "auto" 可由求解器自动反推）`)
      )
      continue
    }
    variants[mode] = solved.variant
  }

  if (variantErrors.length) return { ok: false, errors: variantErrors, warnings, skin: null }

  return {
    ok: true,
    errors,
    warnings,
    skin: {
      format: SKIN_FORMAT,
      id,
      name,
      version: typeof raw.version === 'string' ? raw.version.slice(0, 20) : '1.0.0',
      author: typeof raw.author === 'string' ? raw.author.slice(0, 40) : '',
      description: typeof raw.description === 'string' ? raw.description.slice(0, 120) : '',
      preview: previewAsset,
      variants
    }
  }
}
