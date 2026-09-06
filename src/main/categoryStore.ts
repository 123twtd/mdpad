import fs from 'node:fs'
import path from 'node:path'
import type { CategoryData } from '../shared/types'

/**
 * 虚拟分类管理：JSON 持久化到 %APPDATA%/MdPad/categories.json
 */

let dataDir = ''

function getFilePath(): string {
  return path.join(dataDir, 'categories.json')
}

function loadData(): CategoryData {
  try {
    const raw = fs.readFileSync(getFilePath(), 'utf-8')
    return JSON.parse(raw) as CategoryData
  } catch {
    return { roots: [] }
  }
}

function saveData(data: CategoryData): void {
  fs.writeFileSync(getFilePath(), JSON.stringify(data, null, 2), 'utf-8')
}

export function initCategoryStore(dir: string): void {
  dataDir = dir
  if (!fs.existsSync(getFilePath())) {
    saveData({ roots: [] })
  }
}

export function loadCategories(): CategoryData {
  return loadData()
}

export function saveCategories(data: CategoryData): void {
  saveData(data)
}
