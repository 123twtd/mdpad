import fs from 'node:fs'
import path from 'node:path'

const SNAPSHOT_IGNORE = new Set(['.git', 'node_modules', '.aoci', 'dist', 'out', 'release', '__pycache__'])
const TEXT_EXTENSIONS = new Set([
  '.md', '.txt', '.json', '.jsonl', '.js', '.ts', '.tsx', '.vue',
  '.py', '.css', '.html', '.yaml', '.yml', '.toml', '.xml', '.csv'
])

export interface WorkspaceDiffFile {
  path: string
  absPath: string
  diff: string
  before: string
  after: string
  existedBefore: boolean
  existsAfter: boolean
}

export function snapshotWorkspace(root: string, extraFiles: string[] = []): Map<string, string> {
  const snapshot = new Map<string, string>()
  // 同步快照跑在主进程里，必须给总读取量封顶：200 个 512KB/5MB 文件叠加时
  // 一次任务开始/结束就能把主进程冻住好几秒，整个窗口看起来像卡死。
  const SNAPSHOT_TOTAL_MAX = 12 * 1024 * 1024
  let totalBytes = 0
  const readOne = (file: string, maxBytes: number, force = false): void => {
    try {
      const stat = fs.statSync(file)
      if (!stat.isFile() || stat.size > maxBytes) return
      if (!force && totalBytes + stat.size > SNAPSHOT_TOTAL_MAX) return
      snapshot.set(file, fs.readFileSync(file, 'utf8'))
      totalBytes += stat.size
    } catch {
      /* 二进制或不可读文件不进文本 diff */
    }
  }
  const walk = (dir: string): void => {
    if (snapshot.size >= 200 || totalBytes >= SNAPSHOT_TOTAL_MAX) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SNAPSHOT_IGNORE.has(entry.name)) walk(file)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (TEXT_EXTENSIONS.has(ext)) {
          readOne(file, ext === '.md' ? 2_000_000 : 512_000)
        }
      }
      if (snapshot.size >= 200 || totalBytes >= SNAPSHOT_TOTAL_MAX) break
    }
  }
  walk(root)
  for (const extra of extraFiles) {
    if (!extra) continue
    const resolved = path.resolve(extra)
    if (snapshot.has(resolved)) continue
    const ext = path.extname(resolved).toLowerCase()
    if (TEXT_EXTENSIONS.has(ext) || !ext) {
      // 当前打开的文档必须始终进 diff，即使工作区其他文件已经吃完预算。
      readOne(resolved, ext === '.md' ? 5_000_000 : 1_000_000, true)
    }
  }
  return snapshot
}

export function lineDiff(before: string, after: string): string {
  const a = before.replace(/\r\n/g, '\n').split('\n')
  const b = after.replace(/\r\n/g, '\n').split('\n')
  if (a.length > 400 || b.length > 400) {
    return `--- 修改前（${a.length} 行）\n+++ 修改后（${b.length} 行）\n文件较大，请打开文件审查。`
  }
  const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const lines = ['--- 修改前', '+++ 修改后']
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push(` ${a[i]}`)
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push(`-${a[i]}`)
      i += 1
    } else {
      lines.push(`+${b[j]}`)
      j += 1
    }
  }
  while (i < a.length) lines.push(`-${a[i++]}`)
  while (j < b.length) lines.push(`+${b[j++]}`)
  return lines.join('\n').slice(0, 20_000)
}

export function diffWorkspace(
  root: string,
  before: Map<string, string>,
  after: Map<string, string>
): WorkspaceDiffFile[] {
  const files: WorkspaceDiffFile[] = []
  const paths = new Set([...before.keys(), ...after.keys()])
  const rootResolved = path.resolve(root)
  for (const file of paths) {
    const existedBefore = before.has(file)
    const existsAfter = after.has(file)
    const previous = before.get(file) || ''
    const current = after.get(file) || ''
    if (previous === current) continue
    const rel = path.relative(rootResolved, path.resolve(file))
    const displayPath = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : file
    files.push({
      path: displayPath,
      absPath: file,
      diff: lineDiff(previous, current),
      before: previous,
      after: current,
      existedBefore,
      existsAfter
    })
    if (files.length >= 30) break
  }
  return files
}
