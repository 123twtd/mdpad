import type { InstalledSkin, SkinLayer, SkinMotion } from '../../../shared/types'

/**
 * 皮肤图层挂载器。
 *
 * 四个平面：
 *  - wallpaper：铺满窗口、位于所有内容之下（app-container 内的 z-index:-1 宿主）
 *  - frame：挂进标题栏 / 侧栏 / 状态栏 / 空状态，位于自身背景之上、文字之下
 *  - reading：与壁纸同一宿主，只有打开「阅读区透出底图」时才挂（否则被不透明正文挡住）
 *  - foreground：压在文字之上，pointer-events: none，可随鼠标视差移动
 *
 * 所有样式值都来自校验过的清单，不接受任意 CSS。
 */

const FRAME_HOSTS = ['title-bar', 'sidebar', 'status-bar', 'empty-state'] as const

export interface SkinLayerOptions {
  skin: InstalledSkin | null
  /** 总开关：关掉后皮肤退回纯色 */
  patterns: boolean
  readingTranslucent: boolean
  foreground: boolean
  motion: SkinMotion
}

let current: SkinLayerOptions | null = null
let signature = ''
let observer: MutationObserver | null = null
let parallaxBound = false
let parallaxFrame = 0
let parallaxTarget = { x: 0, y: 0 }
let parallaxCurrent = { x: 0, y: 0 }

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

function container(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.app-container')
}

function clearLayers(): void {
  for (const node of Array.from(
    document.querySelectorAll('.md-skin-host-wallpaper, .md-skin-host-foreground, .md-skin-layer')
  )) {
    // 宿主类名与 html 上的开关类不同名；这里再兜一层，绝不碰根元素
    if (node === document.documentElement || node === document.body) continue
    node.remove()
  }
}

function createLayer(skin: InstalledSkin, layer: SkinLayer, behind: boolean): HTMLElement | null {
  const url = skin.assets[layer.asset]
  if (!url) return null
  const el = document.createElement('div')
  el.className = behind ? 'md-skin-layer is-behind' : 'md-skin-layer'
  el.dataset.layerId = layer.id
  el.dataset.plane = layer.plane
  el.style.setProperty('--md-layer-opacity', String(layer.opacity))
  el.style.setProperty('--md-layer-blend', layer.blend)
  el.style.setProperty('--md-layer-depth', String(layer.parallax))

  const art = document.createElement('div')
  art.className = layer.animate === 'none' ? 'md-skin-layer-art' : 'md-skin-layer-art is-animated'
  art.dataset.animate = layer.animate
  art.style.backgroundImage = `url(${JSON.stringify(url)})`
  art.style.backgroundRepeat = layer.repeat
  art.style.backgroundSize = layer.size
  art.style.backgroundPosition = layer.position
  art.style.setProperty('--md-layer-speed', String(layer.speed))
  el.appendChild(art)
  return el
}

function hasParallax(skin: InstalledSkin): boolean {
  return skin.layers.some((layer) => layer.parallax > 0)
}

function applyHtmlClasses(options: SkinLayerOptions): void {
  const html = document.documentElement
  const skin = options.patterns ? options.skin : null
  const hasWallpaper = !!skin && skin.layers.some((layer) => layer.plane === 'wallpaper' || layer.plane === 'reading')
  const hasFrame = !!skin && skin.layers.some((layer) => layer.plane === 'frame')
  html.classList.toggle('md-skin-wallpaper', hasWallpaper)
  html.classList.toggle('md-skin-layers', hasFrame || hasWallpaper)
  html.classList.toggle('md-skin-reading-translucent', hasWallpaper && options.readingTranslucent)
  html.classList.toggle('md-skin-motion-always', options.motion === 'always')
  html.classList.toggle('md-skin-motion-idle', options.motion === 'idle')
  html.classList.toggle('md-skin-motion-off', options.motion === 'off')
}

function mount(options: SkinLayerOptions): void {
  clearLayers()
  applyHtmlClasses(options)

  const skin = options.patterns ? options.skin : null
  const root = container()
  if (!skin || !root) return

  // 壁纸 + 阅读区图层共用最底层宿主
  const backLayers = skin.layers.filter(
    (layer) => layer.plane === 'wallpaper' || (layer.plane === 'reading' && options.readingTranslucent)
  )
  if (backLayers.length) {
    const host = document.createElement('div')
    host.className = 'md-skin-host-wallpaper'
    for (const layer of backLayers) {
      const el = createLayer(skin, layer, false)
      if (el) host.appendChild(el)
    }
    root.insertBefore(host, root.firstChild)
  }

  // 框架图层：挂进各自的宿主
  for (const layer of skin.layers) {
    if (layer.plane !== 'frame') continue
    const targets = layer.target === 'all' ? FRAME_HOSTS : [layer.target]
    for (const target of targets) {
      const host = root.querySelector<HTMLElement>(`.${target}`)
      if (!host) continue
      const el = createLayer(skin, layer, true)
      if (el) host.appendChild(el)
    }
  }

  // 前景装饰：压在文字之上
  const frontLayers = options.foreground ? skin.layers.filter((layer) => layer.plane === 'foreground') : []
  if (frontLayers.length) {
    const host = document.createElement('div')
    host.className = 'md-skin-host-foreground'
    for (const layer of frontLayers) {
      const el = createLayer(skin, layer, false)
      if (el) host.appendChild(el)
    }
    root.appendChild(host)
  }

  bindParallax(!!skin && hasParallax(skin) && options.motion !== 'off' && !reducedMotion())
}

/** 宿主（空状态等）会随界面状态出现或消失，用签名判断是否需要重建 */
function computeSignature(options: SkinLayerOptions): string {
  const root = container()
  const hosts = FRAME_HOSTS.map((name) => (root?.querySelector(`.${name}`) ? name : '-')).join(',')
  const skin = options.patterns ? options.skin : null
  return [
    skin?.id ?? 'none',
    options.patterns ? 'p1' : 'p0',
    options.readingTranslucent ? 'r1' : 'r0',
    options.foreground ? 'f1' : 'f0',
    options.motion,
    root ? 'root' : 'noroot',
    hosts
  ].join('|')
}

/** 应用图层（皮肤 / 开关 / 动效策略变化时调用） */
export function applySkinLayers(options: SkinLayerOptions): void {
  current = options
  signature = computeSignature(options)
  mount(options)
}

/** 监听宿主变化，必要时重建图层 */
export function startSkinLayerWatcher(): void {
  if (observer || typeof document === 'undefined') return
  let timer: ReturnType<typeof setTimeout> | null = null
  observer = new MutationObserver(() => {
    if (!current) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      const next = computeSignature(current as SkinLayerOptions)
      if (next !== signature) {
        signature = next
        mount(current as SkinLayerOptions)
      }
    }, 120)
  })
  const root = container()
  if (root) observer.observe(root, { childList: true, subtree: true })
}

export function stopSkinLayerWatcher(): void {
  observer?.disconnect()
  observer = null
  unbindParallax()
}

/* ---------- 视差 ---------- */

function onPointerMove(event: PointerEvent): void {
  const nx = (event.clientX / Math.max(1, window.innerWidth)) * 2 - 1
  const ny = (event.clientY / Math.max(1, window.innerHeight)) * 2 - 1
  parallaxTarget = { x: -nx * 18, y: -ny * 14 }
  if (!parallaxFrame) parallaxFrame = requestAnimationFrame(stepParallax)
}

function stepParallax(): void {
  parallaxFrame = 0
  parallaxCurrent.x += (parallaxTarget.x - parallaxCurrent.x) * 0.12
  parallaxCurrent.y += (parallaxTarget.y - parallaxCurrent.y) * 0.12
  const html = document.documentElement
  html.style.setProperty('--md-px', `${parallaxCurrent.x.toFixed(2)}px`)
  html.style.setProperty('--md-py', `${parallaxCurrent.y.toFixed(2)}px`)
  const settled =
    Math.abs(parallaxTarget.x - parallaxCurrent.x) < 0.05 &&
    Math.abs(parallaxTarget.y - parallaxCurrent.y) < 0.05
  if (!settled) parallaxFrame = requestAnimationFrame(stepParallax)
}

function bindParallax(enabled: boolean): void {
  if (enabled && !parallaxBound) {
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    parallaxBound = true
  } else if (!enabled && parallaxBound) {
    unbindParallax()
  }
}

function unbindParallax(): void {
  if (!parallaxBound) return
  window.removeEventListener('pointermove', onPointerMove)
  parallaxBound = false
  if (parallaxFrame) cancelAnimationFrame(parallaxFrame)
  parallaxFrame = 0
  parallaxTarget = { x: 0, y: 0 }
  parallaxCurrent = { x: 0, y: 0 }
  document.documentElement.style.removeProperty('--md-px')
  document.documentElement.style.removeProperty('--md-py')
}
