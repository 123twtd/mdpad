import type { SkinLayer, SkinMotion } from '../../../shared/types'

/**
 * 皮肤图层挂载器。
 *
 * 四个平面：
 *  - wallpaper：铺满窗口、位于所有内容之下（app-container 内的 z-index:-1 宿主）
 *  - frame：挂进标题栏 / 侧栏 / 状态栏 / 空状态，位于自身背景之上、文字之下
 *  - reading：与壁纸同一宿主，只有阅读区透底时才挂（否则被不透明正文挡住）
 *  - foreground：压在文字之上，pointer-events: none，可随鼠标视差移动
 *
 * 所有样式值都来自校验过的清单，不接受任意 CSS。
 */

const FRAME_HOSTS = ['title-bar', 'sidebar', 'status-bar', 'empty-state'] as const

export interface SkinLayerOptions {
  /** 皮肤 id，只用于判断是否需要重建 */
  skinId: string
  /** 当前模式下的那套图层 */
  layers: SkinLayer[]
  /** 包内素材相对路径 → URL */
  assets: Record<string, string>
  /** 阅读区透出底图的比例（0 = 完全不透明），已由调用方按对比度上限收口 */
  readingTranslucency: number
  foreground: boolean
  motion: SkinMotion
  /** 逐层取景覆盖（键为图层 id），用户在设置页拖出来的值优先于清单 */
  framing?: Record<string, { size: string; position: string }>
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

function createLayer(options: SkinLayerOptions, layer: SkinLayer, behind: boolean): HTMLElement | null {
  const url = options.assets[layer.asset]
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
  // 用户拖出来的取景优先；清单里的值只是默认
  const override = options.framing?.[layer.id]
  // 背景层定过取景就按原始尺寸静态绘制，否则动效外扩会让取景窗和窗口对不上
  if (override && layer.plane === 'wallpaper') art.classList.add('is-framed')
  art.style.backgroundImage = `url(${JSON.stringify(url)})`
  art.style.backgroundRepeat = layer.repeat
  art.style.backgroundSize = override?.size || layer.size
  art.style.backgroundPosition = override?.position || layer.position
  art.style.setProperty('--md-layer-speed', String(layer.speed))
  el.appendChild(art)
  return el
}

function hasParallax(options: SkinLayerOptions): boolean {
  return options.layers.some((layer) => layer.parallax > 0)
}

function applyHtmlClasses(options: SkinLayerOptions): void {
  const html = document.documentElement
  const layers = options.layers
  const wallpaper = layers.find((layer) => layer.plane === 'wallpaper' && options.assets[layer.asset])
  const hasWallpaper = Boolean(wallpaper)
  const hasFrame = layers.some((layer) => layer.plane === 'frame')
  const translucency = hasWallpaper ? Math.min(1, Math.max(0, options.readingTranslucency)) : 0
  html.classList.toggle('md-skin-wallpaper', hasWallpaper)
  html.classList.toggle('md-skin-layers', hasFrame || hasWallpaper)
  html.classList.toggle('md-skin-reading-translucent', translucency > 0)
  html.classList.toggle('md-skin-motion-always', options.motion === 'always')
  html.classList.toggle('md-skin-motion-idle', options.motion === 'idle')
  html.classList.toggle('md-skin-motion-off', options.motion === 'off')
  if (translucency > 0) {
    html.style.setProperty('--md-skin-reading-veil', `${Math.round((1 - translucency) * 100)}%`)
    // 阅读区底色底下垫的就是这张壁纸本身：不依赖工作壳层的底色，透出多少就真能看见多少
    html.style.setProperty(
      '--md-reading-art',
      wallpaper ? `url(${JSON.stringify(options.assets[wallpaper.asset])})` : 'none'
    )
  } else {
    html.style.removeProperty('--md-skin-reading-veil')
    html.style.removeProperty('--md-reading-art')
  }
}

function mount(options: SkinLayerOptions): void {
  clearLayers()
  applyHtmlClasses(options)

  const layers = options.layers
  const root = container()
  if (!layers.length || !root) return

  const translucent =
    options.readingTranslucency > 0 && layers.some((layer) => layer.plane === 'wallpaper')

  // 壁纸 + 阅读区图层共用最底层宿主
  const backLayers = layers.filter(
    (layer) => layer.plane === 'wallpaper' || (layer.plane === 'reading' && translucent)
  )
  if (backLayers.length) {
    const host = document.createElement('div')
    host.className = 'md-skin-host-wallpaper'
    for (const layer of backLayers) {
      const el = createLayer(options, layer, false)
      if (el) host.appendChild(el)
    }
    root.insertBefore(host, root.firstChild)
  }

  // 框架图层：挂进各自的宿主
  for (const layer of layers) {
    if (layer.plane !== 'frame') continue
    const targets = layer.target === 'all' ? FRAME_HOSTS : [layer.target]
    for (const target of targets) {
      const host = root.querySelector<HTMLElement>(`.${target}`)
      if (!host) continue
      const el = createLayer(options, layer, true)
      if (el) host.appendChild(el)
    }
  }

  // 前景装饰：压在文字之上
  const frontLayers = options.foreground ? layers.filter((layer) => layer.plane === 'foreground') : []
  if (frontLayers.length) {
    const host = document.createElement('div')
    host.className = 'md-skin-host-foreground'
    for (const layer of frontLayers) {
      const el = createLayer(options, layer, false)
      if (el) host.appendChild(el)
    }
    root.appendChild(host)
  }

  bindParallax(hasParallax(options) && options.motion !== 'off' && !reducedMotion())
  bindRoar(
    options.foreground &&
      layers.some((layer) => layer.animate === 'swim') &&
      options.motion !== 'off' &&
      !reducedMotion()
  )
}

/** 宿主（空状态等）会随界面状态出现或消失，用签名判断是否需要重建 */
function computeSignature(options: SkinLayerOptions): string {
  const root = container()
  const hosts = FRAME_HOSTS.map((name) => (root?.querySelector(`.${name}`) ? name : '-')).join(',')
  return [
    options.skinId,
    `n${options.layers.length}`,
    options.readingTranslucency.toFixed(3),
    options.foreground ? 'f1' : 'f0',
    options.motion,
    root ? 'root' : 'noroot',
    hosts,
    Object.entries(options.framing ?? {})
      .map(([id, value]) => `${id}=${value.size}@${value.position}`)
      .join(';')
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
  unbindRoar()
}

/* ---------- 惊起（点击窗口时主体向前一扑） ----------
   只有带 swim 前景图层的皮肤才有这个反应；点按钮 / 输入框这类可交互元素不触发，
   免得每次点操作都被特效打断。纯装饰，全部由 CSS 关键帧完成，不产生任何逻辑副作用。 */

const ROAR_MS = 1250
let roarBound = false
let roarTimer = 0

function onPointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null
  if (
    target?.closest(
      'button, a, input, textarea, select, summary, label, [contenteditable="true"], [role="button"], [role="menuitem"], [role="tab"]'
    )
  ) {
    return
  }
  const html = document.documentElement
  html.classList.add('md-skin-roar')
  if (roarTimer) window.clearTimeout(roarTimer)
  roarTimer = window.setTimeout(() => {
    roarTimer = 0
    html.classList.remove('md-skin-roar')
  }, ROAR_MS)
}

function bindRoar(enabled: boolean): void {
  if (enabled && !roarBound) {
    window.addEventListener('pointerdown', onPointerDown, { passive: true })
    roarBound = true
  } else if (!enabled && roarBound) {
    unbindRoar()
  }
}

function unbindRoar(): void {
  if (!roarBound) return
  window.removeEventListener('pointerdown', onPointerDown)
  roarBound = false
  if (roarTimer) window.clearTimeout(roarTimer)
  roarTimer = 0
  document.documentElement.classList.remove('md-skin-roar')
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
