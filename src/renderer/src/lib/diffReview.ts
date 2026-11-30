import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  applyAcceptHunk,
  applyRejectHunk,
  computeDiffHunks,
  type DiffHunk
} from '../../../shared/diffHunks'
import { normalizePathKey } from '../../../shared/pathUtils'
import { findTabByPath, openFileInTab, tabs } from '../store'

export interface FileDiffReview {
  path: string
  absPath: string
  before: string
  after: string
  existedBefore: boolean
  existsAfter: boolean
  hunks: DiffHunk[]
}

export const pendingDiffReviews = ref<Record<string, FileDiffReview>>({})

export const pendingDiffList = computed<FileDiffReview[]>(() =>
  Object.values(pendingDiffReviews.value).filter((item) => item.hunks.length > 0)
)

export function reviewForPath(filePath?: string | null): FileDiffReview | null {
  if (!filePath) return null
  const key = normalizePathKey(filePath)
  const item = pendingDiffReviews.value[key]
  return item && item.hunks.length > 0 ? item : null
}

async function syncTabFromDisk(absPath: string, content?: string): Promise<void> {
  const tab = findTabByPath(absPath)
  if (!tab) return
  try {
    if (content !== undefined) {
      const stat = await window.mdpad.file.stat(absPath).catch(() => null)
      const next = tab.lineEnding === 'CRLF'
        ? content.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')
        : content.replace(/\r\n/g, '\n')
      tab.content = next
      tab.originalContent = next
      tab.isModified = false
      if (stat?.exists) {
        tab.fileMtimeMs = stat.mtimeMs
        tab.fileSize = stat.size
      }
      tab.reloadToken = (tab.reloadToken ?? 0) + 1
      return
    }
    const res = await window.mdpad.file.openPath(absPath)
    tab.content = res.content
    tab.originalContent = res.content
    tab.encoding = res.encoding
    tab.lineEnding = res.lineEnding
    tab.isModified = false
    tab.fileMtimeMs = res.mtimeMs
    tab.fileIdentity = res.identity
    tab.fileSize = res.size
    tab.reloadToken = (tab.reloadToken ?? 0) + 1
  } catch {
    /* 文件可能已被删除或暂不可读 */
  }
}

export async function registerDiffReviews(
  files: Array<Record<string, unknown>>
): Promise<void> {
  const next = { ...pendingDiffReviews.value }
  for (const raw of files) {
    const absPath = typeof raw.absPath === 'string' && raw.absPath ? raw.absPath : String(raw.path || '')
    const relPath = typeof raw.path === 'string' ? raw.path : absPath
    if (!absPath) continue
    const before = typeof raw.before === 'string' ? raw.before : ''
    const after = typeof raw.after === 'string' ? raw.after : ''
    const hunks = computeDiffHunks(before, after)
    if (!hunks.length) continue
    const key = normalizePathKey(absPath)
    next[key] = {
      path: relPath,
      absPath,
      before,
      after,
      existedBefore: raw.existedBefore !== false,
      existsAfter: raw.existsAfter !== false,
      hunks
    }
    if (raw.existsAfter !== false) {
      await syncTabFromDisk(absPath, after)
    }
  }
  pendingDiffReviews.value = next
}

async function writeDiskContent(absPath: string, nextContent: string): Promise<void> {
  const tab = findTabByPath(absPath)
  const encoding = tab?.encoding ?? 'utf-8'
  const lineEnding = tab?.lineEnding ?? (nextContent.includes('\r\n') ? 'CRLF' : 'LF')
  await window.mdpad.file.save({
    filePath: absPath,
    content: nextContent,
    encoding,
    lineEnding
  })
  await syncTabFromDisk(absPath, nextContent)
}

export function acceptDiffHunk(filePath: string, hunkId: string): void {
  const key = normalizePathKey(filePath)
  const review = pendingDiffReviews.value[key]
  if (!review) return
  const nextHunks = applyAcceptHunk(review.hunks, hunkId)
  const next = { ...pendingDiffReviews.value }
  if (!nextHunks.length) delete next[key]
  else next[key] = { ...review, hunks: nextHunks }
  pendingDiffReviews.value = next
}

export async function rejectDiffHunk(filePath: string, hunkId: string): Promise<void> {
  const key = normalizePathKey(filePath)
  const review = pendingDiffReviews.value[key]
  if (!review) return
  try {
    const tab = tabs.value.find((t) => t.filePath && normalizePathKey(t.filePath) === key)
    const currentText = tab
      ? tab.content
      : review.existsAfter
        ? (await window.mdpad.file.openPath(review.absPath)).content
        : review.after
    const res = applyRejectHunk(currentText, review.hunks, hunkId)
    await writeDiskContent(review.absPath, res.content)
    const next = { ...pendingDiffReviews.value }
    if (!res.hunks.length) delete next[key]
    else next[key] = { ...review, after: res.content, hunks: res.hunks }
    pendingDiffReviews.value = next
  } catch (error) {
    ElMessage.error(`撤销该段改动失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

export function acceptAllDiffHunks(filePath: string): void {
  const key = normalizePathKey(filePath)
  if (!pendingDiffReviews.value[key]) return
  const next = { ...pendingDiffReviews.value }
  delete next[key]
  pendingDiffReviews.value = next
}

export async function rejectAllDiffHunks(filePath: string): Promise<void> {
  const key = normalizePathKey(filePath)
  const review = pendingDiffReviews.value[key]
  if (!review) return
  try {
    await writeDiskContent(review.absPath, review.before)
    const next = { ...pendingDiffReviews.value }
    delete next[key]
    pendingDiffReviews.value = next
    ElMessage.info('已整文件撤销本次 AI 修改')
  } catch (error) {
    ElMessage.error(`撤销文件修改失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

export async function openReviewInTab(filePath: string): Promise<void> {
  await openFileInTab(filePath)
}
