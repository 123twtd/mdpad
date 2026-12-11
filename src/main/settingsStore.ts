import fs from 'node:fs'
import path from 'node:path'
import type { AppIconVariant, AppSettings, DarkPalette, FloatingPanelState, SessionTabState, SidebarModuleOrder, SidebarModuleWeights, ViewMode } from '../shared/types'
import {
  DEFAULT_SETTINGS,
  DOCK_PANEL_MAX_WIDTH,
  FLOATING_PANEL_MAX_HEIGHT,
  FLOATING_PANEL_MAX_WIDTH,
  FLOATING_PANEL_MIN_HEIGHT,
  FLOATING_PANEL_MIN_WIDTH,
  clampSidebarWidth
} from '../shared/defaults'
import { readJsonFile, writeJsonFile } from './jsonStore'
import { installedSkinIds } from './skinStore'
import { BUNDLED_SKIN_IDS, MAX_READING_TRANSLUCENCY } from '../shared/skinManifest.mjs'

const APP_ICON_VARIANTS: AppIconVariant[] = ['a', 'b', 'c', 'd', 'e', 'f']

/** 随包 7 套 + 已安装的自定义皮肤都算合法 id */
function isKnownPalette(value: unknown): boolean {
  if (typeof value !== 'string' || !value) return false
  return BUNDLED_SKIN_IDS.includes(value) || installedSkinIds().includes(value)
}

/**
 * 阅读区透底比例：0 = 正文完全不透明，上限由皮肤自己的对比度契约夹住。
 * 旧版本存的是布尔开关，迁移成一个小数值，避免用户升级后透底突然消失。
 */
function normalizeReadingTranslucency(input: Partial<AppSettings>): number {
  const legacy = (input as { skinReadingTranslucent?: unknown }).skinReadingTranslucent
  const raw = (input as { skinReadingTranslucency?: unknown }).skinReadingTranslucency
  if (raw !== undefined && Number.isFinite(Number(raw))) {
    return Math.min(MAX_READING_TRANSLUCENCY, Math.max(0, Number(raw)))
  }
  if (legacy === true) return 0.15
  return DEFAULT_SETTINGS.skinReadingTranslucency
}

/**
 * 图层取景覆盖：值会被直接写进 CSS 的 background-size / background-position，
 * 所以只放行数字、单位、百分比与少数定位关键字，括号 / 分号 / url() 一律丢弃。
 */
const FRAMING_VALUE = /^[A-Za-z0-9%.,\-\s]{1,60}$/

function normalizeSkinFraming(value: unknown): Record<string, { size: string; position: string }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, { size: string; position: string }> = {}
  let count = 0
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 200) break
    if (typeof key !== 'string' || key.length > 120 || !/^[a-z0-9_-]+:(light|dark):[a-z0-9_-]+$/i.test(key)) continue
    if (!raw || typeof raw !== 'object') continue
    const size = (raw as { size?: unknown }).size
    const position = (raw as { position?: unknown }).position
    if (typeof size !== 'string' || typeof position !== 'string') continue
    if (!FRAMING_VALUE.test(size) || !FRAMING_VALUE.test(position)) continue
    out[key] = { size: size.trim(), position: position.trim() }
    count += 1
  }
  return out
}

const SIDEBAR_MODULE_ORDERS: SidebarModuleOrder[] = [
  'ai-category-history',
  'ai-history-category',
  'category-ai-history',
  'category-history-ai',
  'history-ai-category',
  'history-category-ai'
]

function normalizeSidebarModuleOrder(value: unknown): SidebarModuleOrder {
  if (value === 'category-history') return 'ai-category-history'
  if (value === 'history-category') return 'ai-history-category'
  if (SIDEBAR_MODULE_ORDERS.includes(value as SidebarModuleOrder)) {
    return value as SidebarModuleOrder
  }
  return DEFAULT_SETTINGS.sidebarModuleOrder
}

/** 三段高度权重必须全为正数；旧设置没有该字段时用旧 AI/历史高度估一个初始比例。 */
function normalizeSidebarModuleWeights(value: unknown, legacyAiHeight?: unknown, legacyHistoryHeight?: unknown): SidebarModuleWeights {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const fallback = DEFAULT_SETTINGS.sidebarModuleWeights
  const legacyAi = Number(legacyAiHeight)
  const legacyHistory = Number(legacyHistoryHeight)
  const pick = (key: keyof SidebarModuleWeights, legacy: number): number => {
    const current = Number(source[key])
    if (Number.isFinite(current) && current > 0) return Math.min(4000, Math.max(20, current))
    if (Number.isFinite(legacy) && legacy > 0) return Math.min(4000, Math.max(20, legacy))
    return fallback[key]
  }
  return {
    ai: pick('ai', legacyAi),
    category: pick('category', fallback.category),
    history: pick('history', legacyHistory)
  }
}

/**
 * 应用设置管理：JSON 持久化到 %APPDATA%/MdPad/settings.json
 */

let dataDir = ''

function getFilePath(): string {
  return path.join(dataDir, 'settings.json')
}

function isViewMode(value: unknown): value is ViewMode {
  return value === 'edit' || value === 'preview' || value === 'split'
}

function stringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
}

function isEncoding(value: unknown): value is SessionTabState['encoding'] {
  return value === 'utf-8' || value === 'gbk' || value === 'utf-16le' || value === 'utf-16be'
}

function isFileCategory(value: unknown): value is SessionTabState['fileCategory'] {
  return (
    value === 'markdown' ||
    value === 'json' ||
    value === 'yaml' ||
    value === 'xml' ||
    value === 'html' ||
    value === 'css' ||
    value === 'javascript' ||
    value === 'typescript' ||
    value === 'python' ||
    value === 'text' ||
    value === 'other'
  )
}

function normalizeSessionTabs(value: unknown): SessionTabState[] {
  if (!Array.isArray(value)) return []
  const tabs: SessionTabState[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const tab = item as Partial<SessionTabState>
    if (typeof tab.fileName !== 'string' || !isViewMode(tab.viewMode)) continue
    tabs.push({
      filePath: typeof tab.filePath === 'string' && tab.filePath.trim() ? tab.filePath : null,
      fileName: tab.fileName || '无标题.md',
      // 只保留未保存正文；正常保存过的文件重新从磁盘读取
      content:
        typeof tab.content === 'string' && tab.isModified === true ? tab.content : undefined,
      encoding: isEncoding(tab.encoding) ? tab.encoding : 'utf-8',
      lineEnding: tab.lineEnding === 'LF' ? 'LF' : 'CRLF',
      fileCategory: isFileCategory(tab.fileCategory) ? tab.fileCategory : 'text',
      isModified: tab.isModified === true,
      viewMode: tab.viewMode,
      cursorLine: Number.isFinite(Number(tab.cursorLine))
        ? Math.max(1, Math.round(Number(tab.cursorLine)))
        : 1,
      cursorCol: Number.isFinite(Number(tab.cursorCol))
        ? Math.max(1, Math.round(Number(tab.cursorCol)))
        : 1,
      scrollTop: Number.isFinite(Number(tab.scrollTop))
        ? Math.max(0, Number(tab.scrollTop))
        : 0,
      fileIdentity:
        typeof tab.fileIdentity === 'string' && tab.fileIdentity.trim()
          ? tab.fileIdentity
          : undefined,
      fileSize: Number.isFinite(Number(tab.fileSize))
        ? Math.max(0, Number(tab.fileSize))
        : undefined
    })
  }
  return tabs
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function numberInRange(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(max, Math.max(min, Math.round(numeric)))
}

function normalizeFloatingPanels(value: unknown): FloatingPanelState[] {
  if (!Array.isArray(value)) {
    return DEFAULT_SETTINGS.floatingPanels.map((panel) => ({ ...panel }))
  }

  const panels: FloatingPanelState[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const panel = item as Partial<FloatingPanelState>
    if (typeof panel.id !== 'string' || !panel.id.trim() || seen.has(panel.id)) continue

    seen.add(panel.id)
    const dock =
      panel.dock === 'left' ||
      panel.dock === 'right' ||
      panel.dock === 'top' ||
      panel.dock === 'bottom'
        ? panel.dock
        : 'none'
    const docked = dock !== 'none' && booleanOr(panel.docked, false)
    const widthMax = docked ? DOCK_PANEL_MAX_WIDTH : FLOATING_PANEL_MAX_WIDTH
    panels.push({
      id: panel.id,
      open: booleanOr(panel.open, false),
      x: numberInRange(panel.x, 0, 0, 5000),
      y: numberInRange(panel.y, 98, 98, 5000),
      width: numberInRange(panel.width, 440, FLOATING_PANEL_MIN_WIDTH, widthMax),
      height: numberInRange(panel.height, 560, FLOATING_PANEL_MIN_HEIGHT, FLOATING_PANEL_MAX_HEIGHT),
      dock,
      docked,
      // 停靠态使用整条容器；折叠只属于悬浮态，避免出现一条空占位的窄栏
      collapsed: docked ? false : booleanOr(panel.collapsed, false)
    })

    // 现阶段只保留一个默认容器；上限留出后续多实例的空间。
    if (panels.length >= 4) break
  }

  return panels.length > 0
    ? panels
    : DEFAULT_SETTINGS.floatingPanels.map((panel) => ({ ...panel }))
}

export function normalizeSettings(input: Partial<AppSettings>): AppSettings {
  const merged = { ...DEFAULT_SETTINGS, ...input }

  const fontSize = Number(merged.fontSize)
  const tabSize = Number(merged.tabSize)
  const maxHistoryItems = Number(merged.maxHistoryItems)
  const autoSaveDelay = Number(merged.autoSaveDelay)
  const imageMaxWidth = Number(merged.imageMaxWidth)
  const splitRatio = Number(merged.splitRatio)
  const categoryUncategorizedHeight = Number(merged.categoryUncategorizedHeight)
  const sidebarHistoryHeight = Number(merged.sidebarHistoryHeight)
  const sidebarAiHeight = Number(merged.sidebarAiHeight)
  const bounds = merged.windowBounds ?? DEFAULT_SETTINGS.windowBounds
  const sessionTabs = normalizeSessionTabs(merged.lastSessionTabs)
  const activeTabIndex = Number(merged.lastActiveTabIndex)
  const maxActiveTabIndex = Math.max(0, sessionTabs.length - 1)

  // 只写回 AppSettings 已定义的字段，避免旧版本残留键随每次保存不断扩散
  return {
    theme: merged.theme === 'light' || merged.theme === 'dark' || merged.theme === 'system'
      ? merged.theme
      : DEFAULT_SETTINGS.theme,
    appIcon: APP_ICON_VARIANTS.includes(merged.appIcon as AppIconVariant)
      ? (merged.appIcon as AppIconVariant)
      : DEFAULT_SETTINGS.appIcon,
    darkPalette: isKnownPalette(merged.darkPalette)
      ? (merged.darkPalette as DarkPalette)
      : DEFAULT_SETTINGS.darkPalette,
    skinReadingTranslucency: normalizeReadingTranslucency(input),
    skinPatterns: booleanOr(merged.skinPatterns, DEFAULT_SETTINGS.skinPatterns),
    skinForeground: booleanOr(merged.skinForeground, DEFAULT_SETTINGS.skinForeground),
    skinMotion:
      merged.skinMotion === 'off' || merged.skinMotion === 'idle' || merged.skinMotion === 'always'
        ? merged.skinMotion
        : DEFAULT_SETTINGS.skinMotion,
    skinFraming: normalizeSkinFraming((merged as { skinFraming?: unknown }).skinFraming),
    defaultViewMode: isViewMode(merged.defaultViewMode)
      ? merged.defaultViewMode
      : DEFAULT_SETTINGS.defaultViewMode,
    fontSize: Number.isFinite(fontSize)
      ? Math.min(28, Math.max(10, Math.round(fontSize)))
      : DEFAULT_SETTINGS.fontSize,
    fontFamily: typeof merged.fontFamily === 'string' && merged.fontFamily.trim()
      ? merged.fontFamily
      : DEFAULT_SETTINGS.fontFamily,
    tabSize: tabSize === 4 || tabSize === 8 ? tabSize : 2,
    wordWrap: booleanOr(merged.wordWrap, DEFAULT_SETTINGS.wordWrap),
    showLineNumbers: booleanOr(merged.showLineNumbers, DEFAULT_SETTINGS.showLineNumbers),
    sidebarVisible: booleanOr(merged.sidebarVisible, DEFAULT_SETTINGS.sidebarVisible),
    sidebarWidth: clampSidebarWidth(Number(merged.sidebarWidth)),
    sidebarTab: merged.sidebarTab === 'category' ? 'category' : 'history',
    sidebarHistoryHeight: Number.isFinite(sidebarHistoryHeight)
      ? Math.min(420, Math.max(120, Math.round(sidebarHistoryHeight)))
      : DEFAULT_SETTINGS.sidebarHistoryHeight,
    sidebarAiHeight: Number.isFinite(sidebarAiHeight)
      ? Math.min(520, Math.max(160, Math.round(sidebarAiHeight)))
      : DEFAULT_SETTINGS.sidebarAiHeight,
    sidebarHistoryOpen: booleanOr(merged.sidebarHistoryOpen, DEFAULT_SETTINGS.sidebarHistoryOpen),
    sidebarCategoryOpen: booleanOr(merged.sidebarCategoryOpen, DEFAULT_SETTINGS.sidebarCategoryOpen),
    sidebarAiOpen: booleanOr(merged.sidebarAiOpen, DEFAULT_SETTINGS.sidebarAiOpen),
    aiCapPanelMode:
      merged.aiCapPanelMode === 'full' ||
      merged.aiCapPanelMode === 'float' ||
      merged.aiCapPanelMode === 'drawer' ||
      merged.aiCapPanelMode === 'app-full' ||
      merged.aiCapPanelMode === 'app-drawer'
        ? merged.aiCapPanelMode
        : DEFAULT_SETTINGS.aiCapPanelMode,
    sidebarModuleOrder: normalizeSidebarModuleOrder(merged.sidebarModuleOrder),
    sidebarModuleWeights: normalizeSidebarModuleWeights(
      merged.sidebarModuleWeights,
      merged.sidebarAiHeight,
      merged.sidebarHistoryHeight
    ),
    tabLayout: merged.tabLayout === 'compact' ? 'compact' : 'classic',
    workspaceSurface: merged.workspaceSurface === 'rounded' ? 'rounded' : 'flat',
    windowBounds: {
      x: Number.isFinite(bounds.x) ? bounds.x : undefined,
      y: Number.isFinite(bounds.y) ? bounds.y : undefined,
      width: Number.isFinite(bounds.width) ? Math.max(800, bounds.width) : 1280,
      height: Number.isFinite(bounds.height) ? Math.max(600, bounds.height) : 800
    },
    maximized: booleanOr(merged.maximized, DEFAULT_SETTINGS.maximized),
    maxHistoryItems: Number.isFinite(maxHistoryItems)
      ? Math.min(2000, Math.max(20, Math.round(maxHistoryItems)))
      : DEFAULT_SETTINGS.maxHistoryItems,
    confirmOnClose: booleanOr(merged.confirmOnClose, DEFAULT_SETTINGS.confirmOnClose),
    autoSave: booleanOr(merged.autoSave, DEFAULT_SETTINGS.autoSave),
    autoSaveDelay: Number.isFinite(autoSaveDelay)
      ? Math.min(10000, Math.max(500, Math.round(autoSaveDelay)))
      : DEFAULT_SETTINGS.autoSaveDelay,
    restoreLastSession: booleanOr(merged.restoreLastSession, DEFAULT_SETTINGS.restoreLastSession),
    startupAnimationEnabled: booleanOr(merged.startupAnimationEnabled, DEFAULT_SETTINGS.startupAnimationEnabled),
    startupAnimationVariant: merged.startupAnimationVariant === 'focus' ? 'focus' : 'signature',
    onboardingSeenVersion: typeof merged.onboardingSeenVersion === 'string'
      ? merged.onboardingSeenVersion
      : DEFAULT_SETTINGS.onboardingSeenVersion,
    lastSessionFiles: stringArray(merged.lastSessionFiles, []),
    lastSessionTabs: sessionTabs,
    lastActiveTabIndex: Number.isFinite(activeTabIndex)
      ? Math.min(maxActiveTabIndex, Math.max(0, Math.round(activeTabIndex)))
      : 0,
    imageMaxWidth: Number.isFinite(imageMaxWidth)
      ? Math.min(3000, Math.max(0, Math.round(imageMaxWidth)))
      : DEFAULT_SETTINGS.imageMaxWidth,
    imageStorageMode: merged.imageStorageMode === 'assets' ? 'assets' : 'embed',
    imageEmbedFormat: merged.imageEmbedFormat === 'png' ? 'png' : 'webp',
    categoryExpandedIds: stringArray(merged.categoryExpandedIds, []),
    categoryExpandInitialized: booleanOr(
      merged.categoryExpandInitialized,
      DEFAULT_SETTINGS.categoryExpandInitialized
    ),
    historyCollapsedGroups: stringArray(merged.historyCollapsedGroups, []),
    searchResultMode: merged.searchResultMode === 'category' || merged.searchResultMode === 'mixed'
      ? merged.searchResultMode
      : 'split',
    categoryUncategorizedHeight: Number.isFinite(categoryUncategorizedHeight)
      ? Math.min(420, Math.max(120, Math.round(categoryUncategorizedHeight)))
      : DEFAULT_SETTINGS.categoryUncategorizedHeight,
    showUncategorizedFiles: booleanOr(
      merged.showUncategorizedFiles,
      DEFAULT_SETTINGS.showUncategorizedFiles
    ),
    aiActivityDefaultExpanded: booleanOr(
      merged.aiActivityDefaultExpanded,
      DEFAULT_SETTINGS.aiActivityDefaultExpanded
    ),
    splitRatio: Number.isFinite(splitRatio)
      ? Math.min(80, Math.max(20, Math.round(splitRatio)))
      : DEFAULT_SETTINGS.splitRatio,
    splitDirection: merged.splitDirection === 'vertical' ? 'vertical' : 'horizontal',
    splitOrder: merged.splitOrder === 'preview-first' ? 'preview-first' : 'editor-first',
    floatingPanels: normalizeFloatingPanels(merged.floatingPanels)
  }
}

function loadSettings(): AppSettings {
  return normalizeSettings(readJsonFile<Partial<AppSettings>>(getFilePath(), {}))
}

export function initSettingsStore(dir: string): void {
  dataDir = dir
  if (!fs.existsSync(getFilePath())) {
    writeJsonFile(getFilePath(), DEFAULT_SETTINGS)
  }
}

export function getSettings(): AppSettings {
  return loadSettings()
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadSettings()
  const updated = normalizeSettings({ ...current, ...patch })
  writeJsonFile(getFilePath(), updated)
  return updated
}
