import { watch } from 'vue'
import { aiRunning } from '../aiWorkspace'

/**
 * 氛围动效开关。
 *
 * 材质层（theme-atmosphere.css）里的花纹默认全部 paused，只有两种情况才允许跑：
 *  - html.md-fx-busy：AI 正在生成内容；
 *  - html.md-fx-idle：长时间没有任何操作。
 *
 * 阅读区（编辑/预览）不参与动效，这里只负责给 documentElement 打类。
 */

/** 多久没操作才算「闲置」，单位毫秒 */
const IDLE_AFTER_MS = 45_000
/** 一次操作最多多长的间隔才算连续活动，避免鼠标抖动把人从 idle 里踢出来 */
const ACTIVITY_EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const

let idleTimer: ReturnType<typeof setTimeout> | null = null
let stopWatch: (() => void) | null = null
let started = false

function setClass(name: string, on: boolean): void {
  document.documentElement.classList.toggle(name, on)
}

function armIdleTimer(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => setClass('md-fx-idle', true), IDLE_AFTER_MS)
}

function onActivity(): void {
  setClass('md-fx-idle', false)
  armIdleTimer()
}

function onVisibility(): void {
  // 窗口不可见时动效没有意义，直接停掉
  if (document.hidden) setClass('md-fx-idle', false)
  else armIdleTimer()
}

/** 启动氛围动效开关，返回清理函数 */
export function startAmbientFx(): () => void {
  if (started) return () => undefined
  started = true

  for (const event of ACTIVITY_EVENTS) {
    window.addEventListener(event, onActivity, { passive: true })
  }
  document.addEventListener('visibilitychange', onVisibility)
  armIdleTimer()

  stopWatch = watch(
    aiRunning,
    (running) => setClass('md-fx-busy', !!running),
    { immediate: true }
  )

  return () => {
    started = false
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    for (const event of ACTIVITY_EVENTS) {
      window.removeEventListener(event, onActivity)
    }
    document.removeEventListener('visibilitychange', onVisibility)
    stopWatch?.()
    stopWatch = null
    setClass('md-fx-idle', false)
    setClass('md-fx-busy', false)
  }
}
