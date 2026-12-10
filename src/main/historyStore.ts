import fs from 'node:fs'
import path from 'node:path'
import type { HistoryEntry, HistoryData, HistoryContentHit } from '../shared/types'
import { normalizePathKey } from '../shared/pathUtils'
import { isAsciiPinyinQuery, matchSearchText } from '../shared/searchMatch'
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

export async function listHistory(): Promise<HistoryEntry[]> {
  const data = loadData()
  // 读取时实时计算文件是否存在；并发 stat，避免 OneDrive 占位文件逐个卡住主进程
  await Promise.all(
    data.entries.map(async (entry) => {
      try {
        await fs.promises.access(entry.filePath)
        entry.exists = true
      } catch {
        entry.exists = false
      }
    })
  )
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

/** 文件在磁盘上重命名后，同步历史记录中的路径与文件名，保留固定状态和打开次数 */
export function renameHistoryEntry(oldPath: string, newPath: string, newFileName: string): void {
  const oldKey = normalizePathKey(oldPath)
  const newKey = normalizePathKey(newPath)
  const data = loadData()
  const entry = data.entries.find((e) => normalizePathKey(e.filePath) === oldKey)
  if (!entry) return
  // 目标路径已经有一条记录时合并：保留目标记录，移除旧记录后再覆盖路径
  data.entries = data.entries.filter((e) => normalizePathKey(e.filePath) !== newKey || e === entry)
  entry.filePath = newPath
  entry.fileName = newFileName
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

/**
 * 在历史文件 / 指定文件里检索正文。
 *
 * 只读传入的文件，不遍历整个磁盘；限制文件数与单文件大小，
 * 避免一次搜索把主进程拖住。返回短摘录而不是全文，渲染层不持有正文。
 */
export async function searchHistoryContent(
  query: string,
  filePaths?: string[]
): Promise<HistoryContentHit[]> {
  const keyword = query.trim()
  if (keyword.length < 1 || keyword.length > 200) return []
  const pinyinQuery = isAsciiPinyinQuery(keyword)
  const directKeyword = keyword.toLowerCase()

  const MAX_FILES = 100
  const MAX_FILE_BYTES = 2 * 1024 * 1024
  const MAX_TOTAL_BYTES = 64 * 1024 * 1024
  const MAX_RESULTS = 24
  const MAX_PER_FILE = 4
  const MAX_PINYIN_LINES = 20000
  const EXCERPT_LENGTH = 180

  const sourcePaths = filePaths
    ? filePaths
        .filter((filePath) => typeof filePath === 'string' && filePath.trim())
        .slice(0, MAX_FILES)
        .map((filePath) => ({ filePath, fileName: path.basename(filePath) }))
    : loadData()
        .entries.filter((entry) => typeof entry.filePath === 'string' && entry.filePath.trim())
        .slice(0, MAX_FILES)
        .map((entry) => ({ filePath: entry.filePath, fileName: entry.fileName }))

  const hits: HistoryContentHit[] = []
  const seenPaths = new Set<string>()
  let totalBytes = 0
  for (const entry of sourcePaths) {
    if (hits.length >= MAX_RESULTS || totalBytes >= MAX_TOTAL_BYTES) break
    const key = normalizePathKey(entry.filePath)
    if (seenPaths.has(key)) continue
    seenPaths.add(key)

    try {
      // 搜索可能跨 OneDrive / 网络盘：全部走异步 IO，读完一个文件就让出事件循环，
      // 不能再用 readFileSync 把主进程和窗口消息泵一起卡住。
      const stat = await fs.promises.stat(entry.filePath)
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue
      if (totalBytes + stat.size > MAX_TOTAL_BYTES) break
      totalBytes += stat.size
      const raw = await fs.promises.readFile(entry.filePath)
      let text: string
      if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
        text = raw.subarray(2).toString('utf16le')
      } else if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
        text = Buffer.from(raw.subarray(2)).swap16().toString('utf16le')
      } else {
        if (raw.includes(0)) continue // 无 BOM 且含 NUL，按二进制跳过
        text = raw.toString('utf8')
      }
      if (!text) continue

      let line = 0
      let perFile = 0
      let pinyinLines = 0
      for (const lineText of text.split(/\r?\n/)) {
        line += 1
        // 中文查询先做一次廉价的原文预筛；拼音查询必须逐行转换
        if (!pinyinQuery && !lineText.toLowerCase().includes(directKeyword)) continue
        if (pinyinQuery) {
          pinyinLines += 1
          if (pinyinLines > MAX_PINYIN_LINES) break
        }
        if (!matchSearchText(lineText, keyword).hit) continue
        const excerpt = lineText.trim().replace(/\s+/g, ' ').slice(0, EXCERPT_LENGTH)
        hits.push({ filePath: entry.filePath, fileName: entry.fileName, line, excerpt })
        perFile += 1
        if (perFile >= MAX_PER_FILE || hits.length >= MAX_RESULTS) break
      }
    } catch {
      // 单个文件读失败不影响其它结果
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return hits
}
