/**
 * 开屏动画的统一时间线。
 * 启动页、App 隐藏时机与设置里的预览窗都从这里取值，避免三处毫秒数漂移。
 * 单位：毫秒。
 */
export const STARTUP_TIMELINE = {
  /** 品牌页完整展示，之后切到系统页并开始光圈过场 */
  brand: 2800,
  /** 会话恢复阶段开始 */
  restore: 4000,
  /** 进入工作区阶段开始 */
  ready: 5200,
  /** 启动页开始上掀退场 */
  holdUntil: 8200,
  /** 退场动画时长 */
  exit: 1000
} as const

/** 从启动页挂载到完全退场的总时长 */
export const STARTUP_TOTAL_MS =
  STARTUP_TIMELINE.holdUntil + STARTUP_TIMELINE.exit
