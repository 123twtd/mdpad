/**
 * 16 套随包皮肤的壁纸素材生成器。
 * 运行：node scripts/generate-skin-art.mjs
 * 产物：src/renderer/src/assets/skins/<id>/assets/wallpaper.webp（2048×1152）
 *
 * 构图以 SVG 字符串写在本脚本里，再用 Electron 的 canvas 光栅化成 WebP：
 * 素材只以二进制进包，不在仓库里落 SVG 源文件，改构图只改这里。
 *
 * 壁纸是「底图」：它几乎全被面板盖住，只在面板缝隙和半透的框架表面下露出来。
 * 所以构图以大块色调为主（渐变 + 光晕 + 少量粗结构），细线稿在这里几乎看不见；
 * 同时整体明度必须贴近皮肤本身的色调，否则遮罩会被对比度契约顶到接近不透明。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skinsDir = path.join(root, 'src/renderer/src/assets/skins')

const W = 1600
const H = 900
const OUT_W = 2048
const OUT_H = 1152

const f = (n) => Math.round(n * 100) / 100

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/* ---------------- 元素与 defs ---------------- */

const rect = (x, y, w, h, fill, opacity = 1, extra = '') =>
  `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="${fill}" opacity="${opacity}"${extra ? ` ${extra}` : ''}/>`
const circle = (cx, cy, r, fill, opacity = 1, extra = '') =>
  `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="${fill}" opacity="${opacity}"${extra ? ` ${extra}` : ''}/>`
const ellipse = (cx, cy, rx, ry, fill, opacity = 1, extra = '') =>
  `<ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(rx)}" ry="${f(ry)}" fill="${fill}" opacity="${opacity}"${extra ? ` ${extra}` : ''}/>`
const line = (x1, y1, x2, y2, stroke, opacity = 1, sw = 1, extra = '') =>
  `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${stroke}" opacity="${opacity}" stroke-width="${sw}"${extra ? ` ${extra}` : ''}/>`
const pathEl = (d, { stroke = 'none', fill = 'none', opacity = 1, sw = 1, extra = '' } = {}) =>
  `<path d="${d}" fill="${fill}" stroke="${stroke}" opacity="${opacity}" stroke-width="${sw}"${extra ? ` ${extra}` : ''}/>`

const stops = (list) =>
  list.map(([offset, color, alpha = 1]) => `<stop offset="${offset}" stop-color="${color}" stop-opacity="${alpha}"/>`).join('')
const linear = (id, x1, y1, x2, y2, list) =>
  `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops(list)}</linearGradient>`
const radial = (id, cx, cy, r, list) =>
  `<radialGradient id="${id}" cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" gradientUnits="userSpaceOnUse">${stops(list)}</radialGradient>`
const blur = (id, std) =>
  `<filter id="${id}" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="${std}"/></filter>`
/** 径向渐隐遮罩：让纹样只在某一片区域显现，边缘自然消失 */
const fadeMask = (id, cx, cy, r) =>
  `${radial(`${id}g`, cx, cy, r, [[0, '#fff', 1], [1, '#fff', 0]])}<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="url(#${id}g)"/></mask>`

/* ---------------- 构图零件 ---------------- */

function dotField({ step, r, fill, opacity, x0 = 0, y0 = 0, x1 = W, y1 = H, jitter = 0, rand }) {
  const out = []
  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      const jx = jitter ? (rand() - 0.5) * jitter : 0
      const jy = jitter ? (rand() - 0.5) * jitter : 0
      out.push(`<circle cx="${f(x + jx)}" cy="${f(y + jy)}" r="${r}" fill="${fill}" opacity="${opacity}"/>`)
    }
  }
  return out.join('')
}

function gridLines({ step, stroke, opacity, sw = 1, x0 = 0, y0 = 0, x1 = W, y1 = H }) {
  const out = []
  for (let x = x0; x <= x1; x += step) out.push(line(x, y0, x, y1, stroke, opacity, sw))
  for (let y = y0; y <= y1; y += step) out.push(line(x0, y, x1, y, stroke, opacity, sw))
  return out.join('')
}

function wavePath({ y, amp, len, phase, step = 16 }) {
  let d = `M0 ${f(y + Math.sin(phase) * amp)}`
  for (let x = step; x <= W; x += step) {
    d += ` L${x} ${f(y + Math.sin((x / len) * Math.PI * 2 + phase) * amp)}`
  }
  return d
}

/** 山脊 / 剖面轮廓：随机高度 + 二次曲线平滑，可选闭合到画面底部 */
function ridgePath({ base, amp, rand, step = 70, close = true }) {
  const pts = []
  for (let x = -step; x <= W + step; x += step) pts.push([x, base - rand() * amp])
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]
    const [x1, y1] = pts[i]
    d += ` Q${f(x0)} ${f(y0)} ${f((x0 + x1) / 2)} ${f((y0 + y1) / 2)}`
  }
  const last = pts[pts.length - 1]
  d += ` L${f(last[0])} ${f(last[1])}`
  if (close) d += ` L${W} ${H} L0 ${H} Z`
  return d
}

/** 等高线：绕中心的不规则闭合环 */
function contourPath({ cx, cy, r, wobble = 0.12, lobes = 3, phase = 0, squash = 1 }) {
  const n = 96
  let d = ''
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2
    const rr = r * (1 + wobble * Math.sin(lobes * t + phase))
    const x = cx + rr * Math.cos(t)
    const y = cy + rr * squash * Math.sin(t)
    d += `${i === 0 ? 'M' : 'L'}${f(x)} ${f(y)} `
  }
  return `${d}Z`
}

function tickRing({ cx, cy, r, count, stroke, opacity, len = 14, sw = 1.2 }) {
  const out = []
  for (let i = 0; i < count; i++) {
    const t = (i / count) * Math.PI * 2
    const inner = i % 6 === 0 ? r - len * 1.8 : r - len
    out.push(
      line(cx + inner * Math.cos(t), cy + inner * Math.sin(t), cx + r * Math.cos(t), cy + r * Math.sin(t), stroke, opacity, sw)
    )
  }
  return out.join('')
}

/** 底图基调：对角渐变 + 若干大光晕。返回 [defs, body] */
function backdrop({ from, to, glows = [], angle = ['0', '0', '1', '1'] }) {
  const defs = [linear('bg', angle[0], angle[1], angle[2], angle[3], [[0, from], [1, to]])]
  const body = [`<rect width="${W}" height="${H}" fill="url(#bg)"/>`]
  glows.forEach(([cx, cy, r, color, opacity], index) => {
    const id = `glow${index}`
    defs.push(blur(id, Math.round(r * 0.22)))
    body.push(circle(cx, cy, r, color, opacity, `filter="url(#${id})"`))
  })
  return [defs.join(''), body.join('')]
}

/* ---------------- 16 套壁纸构图 ---------------- */

const ART = {
  /* 极简留白：几乎全白，右下角一团暖灰与点阵 */
  'minimal-void': () => {
    const rand = mulberry32(11)
    const [defs, base] = backdrop({
      from: '#ffffff',
      to: '#f1efea',
      glows: [
        [1300, 780, 520, '#e6e2da', 0.9],
        [260, 160, 380, '#f6f4f0', 0.7]
      ]
    })
    return {
      defs: [defs, fadeMask('m', 1340, 800, 820)].join(''),
      body: [
        base,
        `<g mask="url(#m)">${dotField({ step: 26, r: 1.4, fill: '#1a1a1a', opacity: 0.16, rand })}</g>`,
        line(0, 660, W, 430, '#1a1a1a', 0.1, 1.4),
        line(0, 730, W, 500, '#1a1a1a', 0.06, 1.2)
      ].join('')
    }
  },

  /* 奶油柔光：暖奶油渐变 + 柔光团 + 细圆弧 */
  'cream-soft': () => {
    const [defs, base] = backdrop({
      from: '#fbf8f2',
      to: '#eadcc6',
      glows: [
        [240, 200, 380, '#ffffff', 0.85],
        [1360, 720, 420, '#e0c6a4', 0.6],
        [920, 120, 260, '#f7ead8', 0.55]
      ]
    })
    return {
      defs,
      body: [
        base,
        circle(1180, 460, 300, 'none', 0.16, 'stroke="#b4553f" stroke-width="1.6"'),
        circle(1180, 460, 390, 'none', 0.11, 'stroke="#b4553f" stroke-width="1.4"'),
        circle(1180, 460, 480, 'none', 0.07, 'stroke="#b4553f" stroke-width="1.2"'),
        dotField({ step: 34, r: 2, fill: '#b4553f', opacity: 0.2, x0: 40, y0: 640, x1: 560, y1: 880 })
      ].join('')
    }
  },

  /* 编辑排版：稿纸横线 + 朱红栏线 + 报头细条 */
  editorial: () => {
    const [defs, base] = backdrop({
      from: '#f8f6f1',
      to: '#e9e4da',
      glows: [
        [1240, 260, 420, '#ffffff', 0.7],
        [300, 760, 380, '#e4ddd0', 0.6]
      ]
    })
    return {
      defs,
      body: [
        base,
        gridLines({ step: 34, stroke: '#1a1a1a', opacity: 0.09, sw: 1, x0: 0, y0: 60, x1: W, y1: H }),
        rect(0, 0, W, 8, '#c0241c', 0.24),
        line(132, 0, 132, H, '#c0241c', 0.38, 2),
        line(1468, 0, 1468, H, '#1a1a1a', 0.14, 1.2),
        rect(160, 96, 260, 4, '#1a1a1a', 0.2),
        rect(160, 110, 160, 4, '#1a1a1a', 0.13),
        circle(1180, 300, 170, 'none', 0.18, 'stroke="#c0241c" stroke-width="1.6"'),
        circle(1180, 300, 8, '#c0241c', 0.34)
      ].join('')
    }
  },

  /* 报纸印刷：细横纹 + 栏线 + 右下半调网点 */
  newsprint: () => {
    const rand = mulberry32(23)
    const [defs, base] = backdrop({
      from: '#efeadd',
      to: '#d9d1bc',
      glows: [
        [1380, 800, 480, '#cdbfa4', 0.6],
        [320, 220, 360, '#f7f3e8', 0.6]
      ]
    })
    return {
      defs: [defs, fadeMask('m', 1380, 820, 760)].join(''),
      body: [
        base,
        gridLines({ step: 5, stroke: '#000000', opacity: 0.05, sw: 1 }),
        gridLines({ step: 180, stroke: '#000000', opacity: 0.1, sw: 1.2, x0: 180, y0: 96, x1: W, y1: H }),
        rect(0, 84, W, 12, '#000000', 0.16),
        `<g mask="url(#m)">${dotField({ step: 13, r: 3, fill: '#8f2d22', opacity: 0.24, rand })}</g>`,
        rect(96, 130, 340, 5, '#000000', 0.18),
        rect(96, 146, 240, 5, '#000000', 0.12)
      ].join('')
    }
  },

  /* 工程蓝图：主次网格 + 圆弧 + 十字准星 + 尺寸标注 */
  blueprint: () => {
    const [defs, base] = backdrop({
      from: '#eaf1f8',
      to: '#cfdcec',
      glows: [
        [1120, 420, 460, '#ffffff', 0.65],
        [260, 780, 380, '#c3d4e8', 0.55]
      ]
    })
    return {
      defs,
      body: [
        base,
        gridLines({ step: 16, stroke: '#1b5fa8', opacity: 0.07, sw: 1 }),
        gridLines({ step: 80, stroke: '#1b5fa8', opacity: 0.18, sw: 1.4 }),
        circle(1120, 420, 210, 'none', 0.3, 'stroke="#1b5fa8" stroke-width="2"'),
        circle(1120, 420, 120, 'none', 0.22, 'stroke="#1b5fa8" stroke-width="1.6"'),
        line(860, 420, 1380, 420, '#1b5fa8', 0.24, 1.2),
        line(1120, 160, 1120, 680, '#1b5fa8', 0.24, 1.2),
        line(180, 760, 620, 760, '#1b5fa8', 0.32, 1.8),
        line(180, 742, 180, 778, '#1b5fa8', 0.32, 1.8),
        line(620, 742, 620, 778, '#1b5fa8', 0.32, 1.8),
        rect(60, 60, 320, 100, 'none', 0.3, 'stroke="#1b5fa8" stroke-width="1.8"'),
        line(60, 110, 380, 110, '#1b5fa8', 0.22, 1.2)
      ].join('')
    }
  },

  /* 水墨纸本：三层远山 + 云气 + 朱印 */
  'ink-wash': () => {
    const rand = mulberry32(37)
    const [defs, base] = backdrop({
      from: '#f6f1e4',
      to: '#e4d9c2',
      glows: [
        [420, 300, 400, '#ffffff', 0.7],
        [1180, 210, 340, '#ffffff', 0.55]
      ]
    })
    return {
      defs: [
        defs,
        blur('b18', 18),
        blur('b9', 9),
        blur('b4', 4),
        linear('ink', '0', '0', '0', '1', [[0, '#2b2b2b', 1], [0.55, '#2b2b2b', 0.5], [1, '#2b2b2b', 0]])
      ].join(''),
      body: [
        base,
        pathEl(ridgePath({ base: 520, amp: 190, rand, step: 90 }), { fill: '#2b2b2b', opacity: 0.06, extra: 'filter="url(#b18)"' }),
        pathEl(ridgePath({ base: 620, amp: 160, rand, step: 70 }), { fill: '#2b2b2b', opacity: 0.09, extra: 'filter="url(#b9)"' }),
        pathEl(ridgePath({ base: 730, amp: 120, rand, step: 55 }), { fill: 'url(#ink)', opacity: 0.15, extra: 'filter="url(#b4)"' }),
        rect(1390, 720, 58, 58, '#a8321f', 0.3),
        rect(1402, 732, 34, 34, 'none', 0.45, 'stroke="#f6f1e4" stroke-width="2.4"')
      ].join('')
    }
  },

  /* 极简黑白：与极简留白同构，纯黑底上换成冷灰 */
  void: () => {
    const rand = mulberry32(41)
    const [defs, base] = backdrop({
      from: '#070709',
      to: '#111317',
      glows: [
        [1300, 780, 520, '#1d2026', 0.9],
        [260, 160, 380, '#14161a', 0.7]
      ]
    })
    return {
      defs: [defs, fadeMask('m', 1340, 800, 820)].join(''),
      body: [
        base,
        `<g mask="url(#m)">${dotField({ step: 26, r: 1.4, fill: '#ffffff', opacity: 0.16, rand })}</g>`,
        line(0, 660, W, 430, '#ffffff', 0.1, 1.4),
        line(0, 730, W, 500, '#ffffff', 0.06, 1.2)
      ].join('')
    }
  },

  /* 星舰指挥舱：辉光 + 扫描线 + 同心圆 + 刻度环 + 角标 */
  starship: () => {
    const [defs, base] = backdrop({
      from: '#050b18',
      to: '#0f1f3a',
      glows: [
        [1180, 430, 440, '#1d4f86', 0.42],
        [300, 760, 380, '#123a66', 0.35]
      ]
    })
    return {
      defs,
      body: [
        base,
        gridLines({ step: 4, stroke: '#6fc3ff', opacity: 0.05, sw: 1 }),
        circle(1180, 430, 130, 'none', 0.34, 'stroke="#6fc3ff" stroke-width="1.8"'),
        circle(1180, 430, 230, 'none', 0.26, 'stroke="#6fc3ff" stroke-width="1.6"'),
        circle(1180, 430, 330, 'none', 0.18, 'stroke="#6fc3ff" stroke-width="1.4"'),
        tickRing({ cx: 1180, cy: 430, r: 400, count: 72, stroke: '#6fc3ff', opacity: 0.32, len: 18, sw: 1.6 }),
        line(1180, 60, 1180, 800, '#6fc3ff', 0.16, 1.2),
        line(820, 430, 1540, 430, '#6fc3ff', 0.16, 1.2),
        rect(70, 70, 240, 4, '#6fc3ff', 0.42),
        rect(70, 70, 4, 130, '#6fc3ff', 0.42),
        rect(1290, 827, 240, 4, '#6fc3ff', 0.42),
        rect(1527, 700, 4, 130, '#6fc3ff', 0.42),
        rect(70, 780, 70, 16, '#6fc3ff', 0.26),
        rect(150, 780, 32, 16, '#6fc3ff', 0.2)
      ].join('')
    }
  },

  /* 哥特黑金：暗金辉光 + 尖拱线稿 + 玫瑰窗 */
  gothic: () => {
    const [defs, base] = backdrop({
      from: '#0b0907',
      to: '#1a140c',
      glows: [
        [1180, 330, 460, '#4a3518', 0.5],
        [360, 760, 380, '#2e2211', 0.45]
      ]
    })
    const spokes = []
    const foils = []
    for (let i = 0; i < 12; i++) {
      const t = (i / 12) * Math.PI * 2
      spokes.push(
        line(1180 + 62 * Math.cos(t), 330 + 62 * Math.sin(t), 1180 + 150 * Math.cos(t), 330 + 150 * Math.sin(t), '#cfa861', 0.24, 1.3)
      )
      foils.push(circle(1180 + 128 * Math.cos(t), 330 + 128 * Math.sin(t), 21, 'none', 0.22, 'stroke="#cfa861" stroke-width="1.3"'))
    }
    return {
      defs,
      body: [
        base,
        ...spokes,
        ...foils,
        circle(1180, 330, 150, 'none', 0.34, 'stroke="#cfa861" stroke-width="2"'),
        circle(1180, 330, 62, 'none', 0.26, 'stroke="#cfa861" stroke-width="1.4"'),
        circle(1180, 330, 20, '#cfa861', 0.2),
        pathEl('M180 860 L180 420 Q180 220 360 140 Q540 220 540 420 L540 860', { stroke: '#cfa861', opacity: 0.28, sw: 1.8 }),
        pathEl('M230 860 L230 430 Q230 280 360 210 Q490 280 490 430 L490 860', { stroke: '#cfa861', opacity: 0.18, sw: 1.4 }),
        line(360, 140, 360, 860, '#cfa861', 0.16, 1.2),
        line(60, 780, 1540, 780, '#cfa861', 0.2, 1.2),
        rect(60, 60, 200, 4, '#cfa861', 0.36),
        rect(60, 60, 4, 130, '#cfa861', 0.36)
      ].join('')
    }
  },

  /* 霓虹午夜：紫青渐变 + 光晕 + 等高波纹 + 网格 */
  synth: () => {
    const [defs, base] = backdrop({
      from: '#0b0816',
      to: '#23123f',
      glows: [
        [380, 240, 400, '#c58bff', 0.3],
        [1280, 680, 360, '#4de3ff', 0.18]
      ]
    })
    const waves = []
    for (let i = 0; i < 9; i++) {
      const y = 140 + i * 78
      waves.push(
        pathEl(wavePath({ y, amp: 22 + (i % 3) * 8, len: 380 + i * 26, phase: i * 0.7 }), {
          stroke: i % 2 ? '#4de3ff' : '#c58bff',
          opacity: i % 2 ? 0.16 : 0.22,
          sw: 1.8
        })
      )
    }
    return {
      defs,
      body: [base, gridLines({ step: 64, stroke: '#c58bff', opacity: 0.08, sw: 1 }), ...waves].join('')
    }
  },

  /* 赛博冲刺：斜切条 + 电路走线 + 节点 */
  cyber: () => {
    const [defs, base] = backdrop({
      from: '#03100d',
      to: '#0a2a24',
      glows: [
        [420, 300, 420, '#0f4a3e', 0.45],
        [1240, 700, 380, '#0c3d34', 0.4]
      ]
    })
    const tracks = [
      'M0 180 L360 180 L430 250 L820 250 L880 190 L1600 190',
      'M0 620 L240 620 L320 700 L900 700 L980 620 L1600 620',
      'M120 0 L120 420 L200 500 L200 900',
      'M1440 0 L1440 300 L1360 380 L1360 900'
    ]
    return {
      defs,
      body: [
        base,
        rect(-200, 240, 900, 90, '#2ae8c4', 0.12, 'transform="rotate(-24 400 285)"'),
        rect(-200, 520, 700, 46, '#2ae8c4', 0.18, 'transform="rotate(-24 400 543)"'),
        rect(900, 700, 900, 120, '#2ae8c4', 0.1, 'transform="rotate(-24 1200 760)"'),
        ...tracks.map((d) => pathEl(d, { stroke: '#2ae8c4', opacity: 0.3, sw: 1.8 })),
        circle(360, 180, 6, '#2ae8c4', 0.5),
        circle(820, 250, 6, '#2ae8c4', 0.5),
        circle(900, 700, 6, '#2ae8c4', 0.5),
        circle(1360, 380, 6, '#2ae8c4', 0.5),
        gridLines({ step: 40, stroke: '#2ae8c4', opacity: 0.05, sw: 1 })
      ].join('')
    }
  },

  /* 复古终端：扫描线 + 字符块 + 光标 */
  terminal: () => {
    const rand = mulberry32(53)
    const [defs, base] = backdrop({
      from: '#040c04',
      to: '#0b220b',
      glows: [
        [400, 320, 420, '#12400f', 0.4],
        [1260, 680, 380, '#0e330d', 0.35]
      ]
    })
    const rows = []
    for (let row = 0; row < 9; row++) {
      let x = 90
      const y = 120 + row * 62
      while (x < 1500) {
        const w = 14 + Math.floor(rand() * 5) * 12
        if (rand() > 0.34) rows.push(rect(x, y, w, 20, '#58d65e', 0.16))
        x += w + 12
      }
    }
    return {
      defs,
      body: [
        base,
        gridLines({ step: 3, stroke: '#58d65e', opacity: 0.08, sw: 1 }),
        ...rows,
        rect(90, 690, 18, 26, '#58d65e', 0.42),
        rect(60, 60, 1480, 780, 'none', 0.24, 'stroke="#58d65e" stroke-width="1.8"')
      ].join('')
    }
  },

  /* 雾青玻璃：雾团 + 玻璃折光斜带 */
  mist: () => {
    const [defs, base] = backdrop({
      from: '#0e1517',
      to: '#1a2c2f',
      glows: [
        [380, 300, 440, '#3f8f84', 0.28],
        [1240, 620, 460, '#2c6660', 0.3]
      ]
    })
    return {
      defs,
      body: [
        base,
        rect(-200, 300, 700, 120, '#ffffff', 0.07, 'transform="rotate(-18 300 360)"'),
        rect(-200, 460, 520, 60, '#ffffff', 0.06, 'transform="rotate(-18 300 490)"'),
        circle(1180, 300, 240, 'none', 0.18, 'stroke="#52b8aa" stroke-width="1.6"'),
        circle(1180, 300, 320, 'none', 0.11, 'stroke="#52b8aa" stroke-width="1.3"')
      ].join('')
    }
  },

  /* 石墨制图：等距网格 + 剖面线 + 圆规弧 */
  graphite: () => {
    const [defs, base] = backdrop({
      from: '#101012',
      to: '#1d1f24',
      glows: [
        [1260, 560, 440, '#2a3442', 0.45],
        [280, 220, 360, '#22252b', 0.4]
      ]
    })
    const iso = []
    for (let i = -20; i <= 40; i++) {
      iso.push(line(i * 80, 0, i * 80 - 900, H, '#82a9d2', 0.1, 1))
      iso.push(line(i * 80, 0, i * 80 + 900, H, '#82a9d2', 0.1, 1))
    }
    return {
      defs,
      body: [
        base,
        ...iso,
        rect(80, 80, 380, 300, 'none', 0.24, 'stroke="#82a9d2" stroke-width="1.6"'),
        rect(80, 80, 380, 300, '#82a9d2', 0.05),
        circle(1260, 560, 260, 'none', 0.26, 'stroke="#82a9d2" stroke-width="1.8"'),
        circle(1260, 560, 170, 'none', 0.2, 'stroke="#82a9d2" stroke-width="1.4"'),
        line(960, 560, 1560, 560, '#82a9d2', 0.2, 1.2),
        line(1260, 260, 1260, 860, '#82a9d2', 0.2, 1.2),
        rect(980, 120, 440, 4, '#82a9d2', 0.34)
      ].join('')
    }
  },

  /* 午夜航图：星点 + 等高线 + 罗盘玫瑰 + 航线 */
  midnight: () => {
    const rand = mulberry32(67)
    const [defs, base] = backdrop({
      from: '#0a1124',
      to: '#16264a',
      glows: [
        [520, 620, 460, '#24448a', 0.4],
        [1240, 280, 380, '#1d3770', 0.35]
      ]
    })
    const stars = []
    for (let i = 0; i < 170; i++) {
      stars.push(circle(rand() * W, rand() * H, 0.8 + rand() * 1.8, '#ffffff', 0.2 + rand() * 0.5))
    }
    const contours = []
    for (let i = 0; i < 6; i++) {
      contours.push(
        pathEl(contourPath({ cx: 520, cy: 620, r: 110 + i * 62, wobble: 0.14, lobes: 3, phase: i * 0.4, squash: 0.62 }), {
          stroke: '#7099f8',
          opacity: 0.2 - i * 0.02,
          sw: 1.5
        })
      )
    }
    const rose = []
    for (let i = 0; i < 8; i++) {
      const t = (i / 8) * Math.PI * 2
      const len = i % 2 ? 70 : 120
      rose.push(line(1240, 280, 1240 + len * Math.cos(t), 280 + len * Math.sin(t), '#7099f8', 0.32, 1.6))
    }
    return {
      defs,
      body: [
        base,
        ...stars,
        ...contours,
        ...rose,
        circle(1240, 280, 130, 'none', 0.24, 'stroke="#7099f8" stroke-width="1.5"'),
        pathEl('M120 180 Q520 120 880 320 T1520 760', {
          stroke: '#7099f8',
          opacity: 0.3,
          sw: 1.8,
          extra: 'stroke-dasharray="12 10"'
        })
      ].join('')
    }
  },

  /* 暖砂手账：纸纹 + 点阵 + 纸胶带 + 手写波浪 */
  warm: () => {
    const rand = mulberry32(79)
    const [defs, base] = backdrop({
      from: '#15110e',
      to: '#271d16',
      glows: [
        [1280, 260, 420, '#6a452c', 0.4],
        [380, 720, 400, '#4a3220', 0.4]
      ]
    })
    const grain = []
    for (let i = 0; i < 90; i++) {
      const x = rand() * W
      const y = rand() * H
      const len = 30 + rand() * 120
      grain.push(line(x, y, x + len, y + (rand() - 0.5) * 6, '#d2946a', 0.1, 1.2))
    }
    const waves = []
    for (let i = 0; i < 4; i++) {
      waves.push(
        pathEl(wavePath({ y: 620 + i * 44, amp: 12, len: 260 + i * 30, phase: i * 1.3 }), {
          stroke: '#d2946a',
          opacity: 0.22,
          sw: 1.8
        })
      )
    }
    return {
      defs,
      body: [
        base,
        ...grain,
        dotField({ step: 26, r: 1.8, fill: '#d2946a', opacity: 0.22 }),
        rect(-100, 200, 700, 80, '#d2946a', 0.18, 'transform="rotate(-14 300 240)"'),
        rect(-100, 320, 520, 50, '#d2946a', 0.13, 'transform="rotate(-14 300 345)"'),
        ...waves,
        circle(1280, 260, 180, 'none', 0.2, 'stroke="#d2946a" stroke-width="1.6"')
      ].join('')
    }
  }
}

const svgOf = ({ defs, body }) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">${
    defs ? `<defs>${defs}</defs>` : ''
  }${body}</svg>`

/* ---------------- 光栅化 ---------------- */

const hostPath = path.join(root, 'tests/.artifacts/art-main.cjs')
fs.mkdirSync(path.dirname(hostPath), { recursive: true })
fs.writeFileSync(
  hostPath,
  [
    "const { app, BrowserWindow } = require('electron')",
    'app.disableHardwareAcceleration()',
    'app.whenReady().then(() => {',
    "  const win = new BrowserWindow({ show: false, width: 400, height: 300 })",
    "  win.loadURL('data:text/html,<meta charset=\"utf-8\"><title>art</title>')",
    '})',
    "app.on('window-all-closed', () => app.quit())",
    ''
  ].join('\n')
)

const app = await electron.launch({ executablePath: electronPath, args: [hostPath] })
const page = await app.firstWindow()

try {
  for (const [id, make] of Object.entries(ART)) {
    const dir = path.join(skinsDir, id, 'assets')
    fs.mkdirSync(dir, { recursive: true })
    const svg = svgOf(make())
    const b64 = Buffer.from(svg, 'utf-8').toString('base64')
    const dataUrl = await page.evaluate(
      async ({ b64: source, width, height }) => {
        const img = new Image()
        img.src = `data:image/svg+xml;base64,${source}`
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        ctx.drawImage(img, 0, 0, width, height)
        return canvas.toDataURL('image/webp', 0.88)
      },
      { b64, width: OUT_W, height: OUT_H }
    )
    const file = path.join(dir, 'wallpaper.webp')
    fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'))
    console.log(`${id}: ${(fs.statSync(file).size / 1024).toFixed(1)} KB`)
  }
} finally {
  await app.close()
}
