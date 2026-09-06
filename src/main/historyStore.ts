import fs from 'node:fs'
import path from 'node:path'
import type { HistoryEntry, HistoryData } from '../shared/types'

/**
 * 历史记录管理：JSON 持久化到 %APPDATA%/MdPad/history.json
 */

let dataDir = ''
const MAX_ITEMS = 200

function getFilePath(): string {
  return path.join(dataDir, 'history.json')
}

function loadData(): HistoryData {
  try {
    const raw = fs.readFileSync(getFilePath(), 'utf-8')
    return JSON.parse(raw) as HistoryData
  } catch {
    return { entries: [] }
  }
}

function saveData(data: HistoryData): void {
  fs.writeFileSync(getFilePath(), JSON.stringify(data, null, 2), 'utf-8')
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
  const existing = data.entries.find((e) => e.filePath === entry.filePath)
  if (existing) {
    // 已存在：置顶、刷新时间、累计打开次数，保留固定状态
    existing.lastOpened = new Date().toISOString()
    existing.openCount += 1
    existing.fileSize = entry.fileSize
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
  // 限制条目数（固定项不因限额被清除）
  if (data.entries.length > MAX_ITEMS) {
    const overflow = data.entries.slice(MAX_ITEMS).filter((e) => !e.pinned)
    if (overflow.length > 0) {
      const overflowSet = new Set(overflow.map((e) => e.filePath))
      data.entries = data.entries.filter((e) => e.pinned || !overflowSet.has(e.filePath))
    }
  }
  saveData(data)
}

export function removeHistory(filePath: string): void {
  const data = loadData()
  data.entries = data.entries.filter((e) => e.filePath !== filePath)
  saveData(data)
}

export function clearHistory(): void {
  // 仅清除未固定的记录，保留用户固定的常用文件
  const data = loadData()
  data.entries = data.entries.filter((e) => e.pinned)
  saveData(data)
}

export function togglePinHistory(filePath: string): void {
  const data = loadData()
  const entry = data.entries.find((e) => e.filePath === filePath)
  if (entry) {
    entry.pinned = !entry.pinned
    saveData(data)
  }
}
