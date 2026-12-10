/**
 * 内置皮肤令牌生成器。
 * 运行：node scripts/generate-themes.mjs
 * 产物：src/renderer/src/assets/themes.css、src/renderer/src/assets/theme-preview.json
 * 令牌求解与对比度契约来自 src/shared/skinManifest.mjs（与自定义皮肤导入共用同一份逻辑）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSkinTokens, checkSkinTokens } from '../src/shared/skinManifest.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outCss = path.join(root, 'src/renderer/src/assets/themes.css')
const outJson = path.join(root, 'src/renderer/src/assets/theme-preview.json')

/* ---------------- 16 套内置皮肤规格 ---------------- */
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

const built = THEMES.map((spec) => ({ spec, ...buildSkinTokens(spec) }))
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
fs.writeFileSync(
  outJson,
  JSON.stringify(
    Object.fromEntries(built.map((t) => [t.spec.id, { ...t.preview, fx: t.spec.fx }])),
    null,
    2
  ) + '\n',
  'utf8'
)

/* ---------------- 生成即校验 ---------------- */
const problems = []
for (const theme of built) {
  for (const problem of checkSkinTokens(theme.tokens, { isDefault: !!theme.spec.isDefault })) {
    problems.push(`${theme.spec.id} ${problem}`)
  }
}

if (problems.length) {
  console.error('对比度校验未通过：\n' + problems.join('\n'))
  process.exit(1)
}
console.log(`已生成 ${built.length} 套皮肤：${path.relative(root, outCss)}、${path.relative(root, outJson)}`)
