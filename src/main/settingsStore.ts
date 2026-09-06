import fs from 'node:fs'
import path from 'node:path'
import type { AppSettings } from '../shared/types'

/**
 * 应用设置管理：JSON 持久化到 %APPDATA%/MdPad/settings.json
 */

let dataDir = ''

const DEFAULT_SETTINGS: AppSettings = {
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
  windowBounds: { width: 1280, height: 800 },
  maximized: false,
  recentFiles: [],
  maxHistoryItems: 200,
  associatedExtensions: ['.md', '.markdown', '.txt'],
  confirmOnClose: true,
  autoSave: false,
  autoSaveDelay: 2000,
  restoreLastSession: true,
  lastSessionFiles: [],
  imageMaxWidth: 1600
}

function getFilePath(): string {
  return path.join(dataDir, 'settings.json')
}

function loadSettings(): AppSettings {
  try {
    const raw = fs.readFileSync(getFilePath(), 'utf-8')
    const saved = JSON.parse(raw) as Partial<AppSettings>
    return { ...DEFAULT_SETTINGS, ...saved }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function persistSettings(settings: AppSettings): void {
  fs.writeFileSync(getFilePath(), JSON.stringify(settings, null, 2), 'utf-8')
}

export function initSettingsStore(dir: string): void {
  dataDir = dir
  if (!fs.existsSync(getFilePath())) {
    persistSettings(DEFAULT_SETTINGS)
  }
}

export function getSettings(): AppSettings {
  return loadSettings()
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadSettings()
  const updated = { ...current, ...patch }
  persistSettings(updated)
  return updated
}
