import fs from 'node:fs'
import path from 'node:path'
import type { HistoryEntry, HistoryData } from '../shared/types'
import { normalizePathKey } from '../shared/pathUtils'
import { readJsonFile, writeJsonFile } from './jsonStore'
import { getSettings } from './settingsStore'

/**
 * 历史记录管理：JSON 持久化到 %APPDATA%/MdPad/history.json
 */

let dataDir = ''

function getFilePath(): string {
  return path.join(dataDir, 'history.json')
}

function dedupeEntries(entries: HistoryEntry[]): HistoryEntry[] {
  const seen = new Set<string>()
  const out: HistoryEntry[] = []
  for (const entry of entries) {
    if (!entry || typeof entry.filePath !== 'string' || !entry.filePath.trim()) continue
    const key = normalizePathKey(entry.filePath)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(entry)
  }
  return out
}

function loadData(): HistoryData {
  const data = readJsonFile<HistoryData>(getFilePath(), { entries: [] })
  return { entries: dedupeEntries(Array.isArray(data.entries) ? data.entries : []) }
}

function saveData(data: HistoryData): void {
  writeJsonFile(getFilePath(), { entries: dedupeEntries(data.entries) })
}

export function initHistoryStore(dir: string): void {
  dataDir = dir
  if (!fs.existsSync(getFilePath())) {
    saveData({ entries: [] })
  }
}

export function listHistory(): HistoryEntry[] {
  const data = loadData()
  // 读取时实时计算文件是否存在，失效文件在界面上标记但不自动删除
  for (const e of data.entries) {
    e.exists = fs.existsSync(e.filePath)
  }
  // 固定的在前，然后按时间倒序
  return data.entries.sort((a, b) => {
    if (a.pinned && !b.pinned) return -1
    if (!a.pinned && b.pinned) return 1
    return new Date(b.lastOpened).getTime() - new Date(a.lastOpened).getTime()
  })
}

export function addHistory(entry: Omit<HistoryEntry, 'lastOpened' | 'pinned' | 'openCount' | 'exists'>): void {
  const data = loadData()
  const key = normalizePathKey(entry.filePath)
  const existing = data.entries.find((e) => normalizePathKey(e.filePath) === key)
  if (existing) {
    // 已存在：刷新时间、累计打开次数，保留固定状态
    existing.lastOpened = new Date().toISOString()
    existing.openCount = (existing.openCount ?? 0) + 1
    existing.fileSize = entry.fileSize
    existing.fileName = entry.fileName
    existing.fileCategory = entry.fileCategory
    existing.pinned = !!existing.pinned
  } else {
    const newEntry: HistoryEntry = {
      ...entry,
      lastOpened: new Date().toISOString(),
      pinned: false,
      openCount: 1,
      exists: true
    }
    data.entries.unshift(newEntry)
  }

  // 超过上限时优先移除最旧的未固定记录；固定项不受上限影响
  const maxItems = Math.max(1, getSettings().maxHistoryItems)
  if (data.entries.length > maxItems) {
    const pinned = data.entries.filter((e) => e.pinned)
    const unpinned = data.entries
      .filter((e) => !e.pinned)
      .sort((a, b) => new Date(b.lastOpened).getTime() - new Date(a.lastOpened).getTime())
    const keepUnpinned = Math.max(0, maxItems - pinned.length)
    data.entries = [...pinned, ...unpinned.slice(0, keepUnpinned)]
  }
  saveData(data)
}

export function removeHistory(filePath: string): void {
  const key = normalizePathKey(filePath)
  const data = loadData()
  data.entries = data.entries.filter((e) => normalizePathKey(e.filePath) !== key)
  saveData(data)
}

export function clearHistory(): void {
  // 与界面文案保持一致（“固定项也会一并清除”）：清空即全部清空
  saveData({ entries: [] })
}

export function togglePinHistory(filePath: string): void {
  const key = normalizePathKey(filePath)
  const data = loadData()
  const entry = data.entries.find((e) => normalizePathKey(e.filePath) === key)
  if (entry) {
    entry.pinned = !entry.pinned
    saveData(data)
  }
}
