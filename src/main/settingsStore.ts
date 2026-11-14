import fs from 'node:fs'
import path from 'node:path'
import type { AppSettings, SessionTabState, ViewMode } from '../shared/types'
import { DEFAULT_SETTINGS, clampSidebarWidth } from '../shared/defaults'
import { readJsonFile, writeJsonFile } from './jsonStore'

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
        : 0
    })
  }
  return tabs
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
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
  const bounds = merged.windowBounds ?? DEFAULT_SETTINGS.windowBounds
  const sessionTabs = normalizeSessionTabs(merged.lastSessionTabs)
  const activeTabIndex = Number(merged.lastActiveTabIndex)
  const maxActiveTabIndex = Math.max(0, sessionTabs.length - 1)

  // 只写回 AppSettings 已定义的字段，避免旧版本残留键随每次保存不断扩散
  return {
    theme: merged.theme === 'light' || merged.theme === 'dark' || merged.theme === 'system'
      ? merged.theme
      : DEFAULT_SETTINGS.theme,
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
    sidebarHistoryOpen: booleanOr(merged.sidebarHistoryOpen, DEFAULT_SETTINGS.sidebarHistoryOpen),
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
    lastSessionFiles: stringArray(merged.lastSessionFiles, []),
    lastSessionTabs: sessionTabs,
    lastActiveTabIndex: Number.isFinite(activeTabIndex)
      ? Math.min(maxActiveTabIndex, Math.max(0, Math.round(activeTabIndex)))
      : 0,
    imageMaxWidth: Number.isFinite(imageMaxWidth)
      ? Math.min(3000, Math.max(0, Math.round(imageMaxWidth)))
      : DEFAULT_SETTINGS.imageMaxWidth,
    categoryExpandedIds: stringArray(merged.categoryExpandedIds, []),
    categoryExpandInitialized: booleanOr(
      merged.categoryExpandInitialized,
      DEFAULT_SETTINGS.categoryExpandInitialized
    ),
    historyCollapsedGroups: stringArray(merged.historyCollapsedGroups, []),
    categoryUncategorizedHeight: Number.isFinite(categoryUncategorizedHeight)
      ? Math.min(420, Math.max(120, Math.round(categoryUncategorizedHeight)))
      : DEFAULT_SETTINGS.categoryUncategorizedHeight,
    splitRatio: Number.isFinite(splitRatio)
      ? Math.min(80, Math.max(20, Math.round(splitRatio)))
      : DEFAULT_SETTINGS.splitRatio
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
