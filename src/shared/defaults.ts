import type { AppSettings } from './types'

/** 应用默认设置：主进程初始化、渲染层首次加载、恢复默认设置共用同一份数据 */
export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  appIcon: 'e',
  darkPalette: 'minimal-void',
  skinReadingTranslucency: 0,
  skinPatterns: true,
  skinForeground: true,
  skinMotion: 'idle',
  skinFraming: {},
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
  sidebarAiHeight: 270,
  sidebarHistoryOpen: true,
  sidebarCategoryOpen: true,
  sidebarAiOpen: true,
  aiCapPanelMode: 'app-drawer',
  sidebarModuleOrder: 'ai-category-history',
  sidebarModuleWeights: { ai: 270, category: 360, history: 230 },
  tabLayout: 'classic',
  workspaceSurface: 'flat',
  windowBounds: { width: 1280, height: 800 },
  maximized: false,
  maxHistoryItems: 200,
  confirmOnClose: true,
  autoSave: false,
  autoSaveDelay: 2000,
  restoreLastSession: true,
  startupAnimationEnabled: true,
  startupAnimationVariant: 'signature',
  onboardingSeenVersion: '',
  lastSessionFiles: [],
  lastSessionTabs: [],
  lastActiveTabIndex: 0,
  imageMaxWidth: 1600,
  imageStorageMode: 'embed',
  imageEmbedFormat: 'webp',
  categoryExpandedIds: [],
  categoryExpandInitialized: false,
  historyCollapsedGroups: [],
  searchResultMode: 'split',
  categoryUncategorizedHeight: 200,
  /** 未分类区默认关闭：分类树是「知识库」，只收录手动归类的文件；
   *  历史里打开过的临时文件不该自动涌进来，需要时可在设置中打开 */
  showUncategorizedFiles: false,
  aiActivityDefaultExpanded: false,
  splitRatio: 50,
  splitDirection: 'horizontal',
  splitOrder: 'editor-first',
  floatingPanels: [
    {
      id: 'component-1',
      open: false,
      x: 0,
      y: 98,
      width: 440,
      height: 560,
      dock: 'right',
      docked: false,
      collapsed: false
    }
  ]
}

/** 侧边栏宽度边界与 UI 的 CSS / 滑块 / 拖拽共用，避免三处不一致 */
export const SIDEBAR_MIN_WIDTH = 240
export const SIDEBAR_MAX_WIDTH = 420

/** 悬浮组件尺寸边界；渲染层拖拽与主进程设置归一化共用 */
export const FLOATING_PANEL_MIN_WIDTH = 360
export const FLOATING_PANEL_MAX_WIDTH = 640
export const FLOATING_PANEL_MIN_HEIGHT = 220
export const FLOATING_PANEL_MAX_HEIGHT = 720

/** 停靠态单独一套边界：三栏时保底可读，关掉侧栏后可让 AI 成为主栏 */
export const DOCK_PANEL_MIN_WIDTH = 460
export const DOCK_PANEL_MAX_WIDTH = 1200
export const DOCK_EDITOR_MIN_WIDTH = 420

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SETTINGS.sidebarWidth
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)))
}
