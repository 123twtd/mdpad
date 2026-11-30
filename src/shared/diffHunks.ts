/**
 * 行级 Diff Hunk 计算与逐段接受/拒绝纯函数。
 * 供主进程 diff、渲染层 diffReview 状态以及 EditorPane CodeMirror 装饰共用。
 */

export interface DiffHunk {
  id: string
  /** 1-based line number in new content where oldLines appear right before; can equal lines.length + 1 for pure deletion at EOF */
  newStart: number
  /** Number of added lines in new content belonging to this hunk (0 if pure deletion) */
  newCount: number
  oldLines: string[]
  newLines: string[]
}

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized) return []
  return normalized.split('\n')
}

export function computeDiffHunks(before: string, after: string): DiffHunk[] {
  const normBefore = before.replace(/\r\n/g, '\n')
  const normAfter = after.replace(/\r\n/g, '\n')
  if (normBefore === normAfter) return []

  const a = splitLines(normBefore)
  const b = splitLines(normAfter)

  // 超大文件（如含多张极长行或超过 2500 行）退化为单块审查，保证 LCS O(N*M) 不卡死界面
  if (a.length > 2500 || b.length > 2500) {
    return [
      {
        id: 'hunk-1',
        newStart: 1,
        newCount: b.length,
        oldLines: a,
        newLines: b
      }
    ]
  }

  // 去掉首尾相同行以大幅缩小 DP 矩阵
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const aMid = a.slice(prefix, a.length - suffix)
  const bMid = b.slice(prefix, b.length - suffix)
  const n = aMid.length
  const m = bMid.length

  if (n * m > 4_000_000) {
    return [
      {
        id: 'hunk-1',
        newStart: prefix + 1,
        newCount: bMid.length,
        oldLines: aMid,
        newLines: bMid
      }
    ]
  }

  const dp = new Int32Array((n + 1) * (m + 1))
  const cols = m + 1
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (aMid[i] === bMid[j]) {
        dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1
      } else {
        const down = dp[(i + 1) * cols + j]
        const right = dp[i * cols + (j + 1)]
        dp[i * cols + j] = down >= right ? down : right
      }
    }
  }

  const hunks: DiffHunk[] = []
  let i = 0
  let j = 0
  let curOld: string[] = []
  let curNew: string[] = []
  let curNewStart = prefix + 1

  const flush = (): void => {
    if (!curOld.length && !curNew.length) return
    hunks.push({
      id: `hunk-${hunks.length + 1}`,
      newStart: curNewStart,
      newCount: curNew.length,
      oldLines: curOld,
      newLines: curNew
    })
    curOld = []
    curNew = []
  }

  while (i < n && j < m) {
    if (aMid[i] === bMid[j]) {
      flush()
      i += 1
      j += 1
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      if (!curOld.length && !curNew.length) curNewStart = prefix + j + 1
      curOld.push(aMid[i])
      i += 1
    } else {
      if (!curOld.length && !curNew.length) curNewStart = prefix + j + 1
      curNew.push(bMid[j])
      j += 1
    }
  }
  while (i < n) {
    if (!curOld.length && !curNew.length) curNewStart = prefix + j + 1
    curOld.push(aMid[i])
    i += 1
  }
  while (j < m) {
    if (!curOld.length && !curNew.length) curNewStart = prefix + j + 1
    curNew.push(bMid[j])
    j += 1
  }
  flush()
  return hunks
}

export function applyAcceptHunk(hunks: DiffHunk[], hunkId: string): DiffHunk[] {
  return hunks.filter((h) => h.id !== hunkId)
}

export function applyRejectHunk(
  content: string,
  hunks: DiffHunk[],
  hunkId: string
): { content: string; hunks: DiffHunk[] } {
  const target = hunks.find((h) => h.id === hunkId)
  if (!target) return { content, hunks }

  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = splitLines(content.replace(/\r\n/g, '\n'))
  const startIdx = Math.max(0, Math.min(lines.length, target.newStart - 1))
  const delCount = Math.max(0, Math.min(lines.length - startIdx, target.newCount))
  lines.splice(startIdx, delCount, ...target.oldLines)

  const delta = target.oldLines.length - delCount
  const nextHunks = hunks
    .filter((h) => h.id !== hunkId)
    .map((h) => (h.newStart > target.newStart ? { ...h, newStart: Math.max(1, h.newStart + delta) } : h))

  return {
    content: lines.join(eol),
    hunks: nextHunks
  }
}
