import fs from 'node:fs'
import path from 'node:path'
import type { CategoryData, CategoryNode } from '../shared/types'
import { normalizePathKey } from '../shared/pathUtils'
import { readJsonFile, writeJsonFile } from './jsonStore'

/**
 * 虚拟分类管理：JSON 持久化到 %APPDATA%/MdPad/categories.json
 */

let dataDir = ''

function getFilePath(): string {
  return path.join(dataDir, 'categories.json')
}

function sanitizeNode(value: unknown, seenIds: Set<string>, depth = 0): CategoryNode | null {
  if (!value || typeof value !== 'object' || depth > 40) return null
  const raw = value as Partial<CategoryNode>
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null

  const id = typeof raw.id === 'string' && raw.id.trim() && !seenIds.has(raw.id)
    ? raw.id
    : `cat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  seenIds.add(id)

  const children: CategoryNode[] = []
  if (Array.isArray(raw.children)) {
    for (const child of raw.children) {
      const node = sanitizeNode(child, seenIds, depth + 1)
      if (node) children.push(node)
    }
  }

  const filePaths: string[] = []
  const seenPaths = new Set<string>()
  if (Array.isArray(raw.filePaths)) {
    for (const filePath of raw.filePaths) {
      if (typeof filePath !== 'string' || !filePath.trim()) continue
      const key = normalizePathKey(filePath)
      if (seenPaths.has(key)) continue
      seenPaths.add(key)
      filePaths.push(filePath)
    }
  }

  return { id, name: raw.name.trim(), children, filePaths }
}

export function sanitizeCategoryData(value: unknown): CategoryData {
  const raw = value as Partial<CategoryData> | null
  const roots: CategoryNode[] = []
  const seenIds = new Set<string>()
  if (raw && Array.isArray(raw.roots)) {
    for (const root of raw.roots) {
      const node = sanitizeNode(root, seenIds)
      if (node) roots.push(node)
    }
  }
  return { roots }
}

export function initCategoryStore(dir: string): void {
  dataDir = dir
  if (!fs.existsSync(getFilePath())) {
    writeJsonFile(getFilePath(), { roots: [] } satisfies CategoryData)
  }
}

export function loadCategories(): CategoryData {
  return sanitizeCategoryData(readJsonFile<unknown>(getFilePath(), { roots: [] }))
}

export function saveCategories(data: CategoryData): void {
  writeJsonFile(getFilePath(), sanitizeCategoryData(data))
}

/** 文件在磁盘上重命名后，把分类里所有对旧路径的引用改成新路径 */
export function renameCategoryFile(oldPath: string, newPath: string): void {
  const oldKey = normalizePathKey(oldPath)
  const data = loadCategories()
  let changed = false
  const visit = (nodes: CategoryNode[]): void => {
    for (const node of nodes) {
      const next: string[] = []
      for (const filePath of node.filePaths) {
        if (normalizePathKey(filePath) === oldKey) {
          next.push(newPath)
          changed = true
        } else {
          next.push(filePath)
        }
      }
      node.filePaths = next
      visit(node.children)
    }
  }
  visit(data.roots)
  if (changed) saveCategories(data)
}
