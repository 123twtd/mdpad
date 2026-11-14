import type { AppSettings } from './types'

/** 应用默认设置：主进程初始化、渲染层首次加载、恢复默认设置共用同一份数据 */
export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  defaultViewMode: 'edit',
  fontSize: 14,
  fontFamily: "'Cascadia Code', 'Consolas', 'Microsoft YaHei', monospace",
  tabSize: 2,
  wordWrap: true,
  showLineNumbers: true,
  sidebarVisible: true,
  sidebarWidth: 280,
  sidebarTab: 'history',
  sidebarHistoryHeight: 230,
  sidebarHistoryOpen: true,
  windowBounds: { width: 1280, height: 800 },
  maximized: false,
  maxHistoryItems: 200,
  confirmOnClose: true,
  autoSave: false,
  autoSaveDelay: 2000,
  restoreLastSession: true,
  startupAnimationEnabled: true,
  startupAnimationVariant: 'signature',
  lastSessionFiles: [],
  lastSessionTabs: [],
  lastActiveTabIndex: 0,
  imageMaxWidth: 1600,
  categoryExpandedIds: [],
  categoryExpandInitialized: false,
  historyCollapsedGroups: [],
  categoryUncategorizedHeight: 200,
  splitRatio: 50
}

/** 侧边栏宽度边界与 UI 的 CSS / 滑块 / 拖拽共用，避免三处不一致 */
export const SIDEBAR_MIN_WIDTH = 240
export const SIDEBAR_MAX_WIDTH = 420

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SETTINGS.sidebarWidth
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)))
}
