<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { historyList, loadHistory, openFileInTab, settings, updateSettings } from '../store'
import TypeBadge from './TypeBadge.vue'
import AppIcon from './AppIcon.vue'
import { formatBytes } from '../lib/imageEmbed'
import { isOfficeFile } from '../lib/officePreview'
import { matchSearchText } from '../../../shared/searchMatch'
import { fitContextMenuPosition } from '../utils/contextMenuPosition'
import { bindContextMenuDismiss } from '../utils/contextMenuDismiss'
import type { HistoryContentHit, HistoryEntry, SearchResultMode } from '../../../shared/types'

/** 历史记录面板：
 * - 固定项置顶，其余按时间分组（今天/昨天/本周/更早）
 * - 支持按文件名/路径过滤
 * - 文件已删除时标记"失效"，可单独清理
 * - 右键菜单：打开 / 在资源管理器中显示 / 固定 / 移除
 */

const searchText = ref('')

/* ---------- 分组折叠（跨页签 / 重启保留） ---------- */

const collapsedGroups = ref<Set<string>>(new Set(settings.value.historyCollapsedGroups))

function isCollapsed(key: string): boolean {
  return searchText.value.trim() ? false : collapsedGroups.value.has(key)
}

function toggleGroup(key: string): void {
  const next = new Set(collapsedGroups.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  collapsedGroups.value = next
  void updateSettings({ historyCollapsedGroups: [...next] })
}

const emit = defineEmits<{
  /** 请求将某文件添加到虚拟分类（由 App 弹出选择框） */
  'add-to-category': [filePath: string]
  /** 请求重命名历史记录指向的磁盘文件 */
  'rename-file': [filePath: string]
}>()

/* ---------- 检索结果呈现 ---------- */

type SearchMatchKind = 'title' | 'filename' | 'path' | 'content'

interface DisplayRow {
  entry: HistoryEntry
  /** 仅在搜索时出现；普通历史分组为 undefined */
  matchKind?: SearchMatchKind
  /** 正文命中的行号 + 摘录 */
  excerpt?: string
}

interface SearchHit {
  entry: HistoryEntry
  matchKind: SearchMatchKind
  excerpt?: string
  score: number
}

interface DisplayGroup {
  key: string
  title: string
  rows: DisplayRow[]
}

const searchCategory = ref<'all' | SearchMatchKind>('all')
const searchMode = computed<SearchResultMode>(() => settings.value.searchResultMode ?? 'split')

const HIT_LABELS: Record<SearchMatchKind, string> = {
  title: '标题',
  filename: '文件名',
  path: '路径',
  content: '正文'
}

/** 分类胶囊空间有限，文件名用“文件”避免 5 个分类在 280px 侧栏里换行 */
const HIT_TAB_LABELS: Record<SearchMatchKind, string> = {
  title: '标题',
  filename: '文件',
  path: '路径',
  content: '正文'
}

const HIT_SECTION_TITLES: Record<SearchMatchKind, string> = {
  title: '标题精确命中',
  filename: '文件名命中',
  path: '路径命中',
  content: '正文命中'
}

const contentHits = ref<HistoryContentHit[]>([])
const contentSearching = ref(false)
let contentTimer: number | null = null
let contentSeq = 0

function clearContentTimer(): void {
  if (contentTimer !== null) {
    window.clearTimeout(contentTimer)
    contentTimer = null
  }
}

watch(searchText, (value) => {
  // 关键词变化后回到“全部”，避免停在一个已经变空的命中分类里
  searchCategory.value = 'all'
  contentHits.value = []
  clearContentTimer()
  contentSeq += 1

  const keyword = value.trim()
  if (!keyword) {
    contentSearching.value = false
    return
  }

  const seq = contentSeq
  contentSearching.value = true
  contentTimer = window.setTimeout(async () => {
    try {
      const hits = await window.mdpad.history.searchContent(keyword)
      if (seq !== contentSeq || searchText.value.trim() !== keyword) return
      contentHits.value = hits
    } catch {
      if (seq === contentSeq) contentHits.value = []
    } finally {
      if (seq === contentSeq) contentSearching.value = false
    }
  }, 300)
})

onBeforeUnmount(() => {
  contentSeq += 1
  clearContentTimer()
  closeCtxMenu()
})

function fileTitle(name: string): string {
  return name.replace(/\.[^./\\]+$/, '')
}

const searchHits = computed<SearchHit[]>(() => {
  const kw = searchText.value.trim()
  if (!kw) return []

  const hits: SearchHit[] = []
  const matchedPaths = new Set<string>()
  for (const entry of historyList.value) {
    const title = fileTitle(entry.fileName)
    const titleMatch = matchSearchText(title, kw)
    const fileNameMatch = matchSearchText(entry.fileName, kw)
    const pathMatch = matchSearchText(entry.filePath, kw)
    const matchKind: SearchMatchKind | null = titleMatch.hit
      ? 'title'
      : fileNameMatch.hit
        ? 'filename'
        : pathMatch.hit
          ? 'path'
          : null
    if (matchKind) {
      const score =
        matchKind === 'title'
          ? titleMatch.score
          : matchKind === 'filename'
            ? fileNameMatch.score
            : pathMatch.score
      hits.push({ entry, matchKind, score })
      matchedPaths.add(entry.filePath.toLowerCase())
    }
  }

  // 正文结果来自主进程的短摘录；同一文件已经以标题/文件名/路径命中时不再重复
  for (const contentHit of contentHits.value) {
    const key = contentHit.filePath.toLowerCase()
    if (matchedPaths.has(key)) continue
    const entry = historyList.value.find((item) => item.filePath.toLowerCase() === key)
    if (!entry) continue
    matchedPaths.add(key)
    hits.push({
      entry,
      matchKind: 'content',
      excerpt: `L${contentHit.line} · ${contentHit.excerpt}`,
      score: 0
    })
  }

  const weight: Record<SearchMatchKind, number> = { title: 0, filename: 1, path: 2, content: 3 }
  return hits.sort((a, b) => {
    const byWeight = weight[a.matchKind] - weight[b.matchKind]
    if (byWeight !== 0) return byWeight
    if (b.score !== a.score) return b.score - a.score
    return new Date(b.entry.lastOpened).getTime() - new Date(a.entry.lastOpened).getTime()
  })
})

const searchCategories = computed(() => {
  const hits = searchHits.value
  const counts: Record<SearchMatchKind, number> = {
    title: hits.filter((hit) => hit.matchKind === 'title').length,
    filename: hits.filter((hit) => hit.matchKind === 'filename').length,
    path: hits.filter((hit) => hit.matchKind === 'path').length,
    content: hits.filter((hit) => hit.matchKind === 'content').length
  }
  return [
    { key: 'all' as const, label: '全部', count: hits.length },
    { key: 'title' as const, label: HIT_TAB_LABELS.title, count: counts.title },
    { key: 'filename' as const, label: HIT_TAB_LABELS.filename, count: counts.filename },
    { key: 'path' as const, label: HIT_TAB_LABELS.path, count: counts.path },
    { key: 'content' as const, label: HIT_TAB_LABELS.content, count: counts.content }
  ].filter((item) => item.key === 'all' || item.count > 0)
})

const displayGroups = computed<DisplayGroup[]>(() => {
  const kw = searchText.value.trim().toLowerCase()

  if (kw) {
    const hits = searchHits.value
    if (hits.length === 0) return []

    if (searchMode.value === 'category') {
      const rows = (searchCategory.value === 'all'
        ? hits
        : hits.filter((hit) => hit.matchKind === searchCategory.value)
      ).map((hit) => ({ entry: hit.entry, matchKind: hit.matchKind, excerpt: hit.excerpt }))
      if (rows.length === 0) return []
      return [
        {
          key: 'search-category',
          title: searchCategory.value === 'all' ? '全部结果' : HIT_SECTION_TITLES[searchCategory.value],
          rows
        }
      ]
    }

    if (searchMode.value === 'split') {
      return (['title', 'filename', 'path', 'content'] as SearchMatchKind[])
        .map((kind) => ({
          key: `search-${kind}`,
          title: HIT_SECTION_TITLES[kind],
          rows: hits
            .filter((hit) => hit.matchKind === kind)
            .map((hit) => ({ entry: hit.entry, matchKind: hit.matchKind, excerpt: hit.excerpt }))
        }))
        .filter((group) => group.rows.length > 0)
    }

    return [
      {
        key: 'search-mixed',
        title: '全部结果',
        rows: hits.map((hit) => ({ entry: hit.entry, matchKind: hit.matchKind, excerpt: hit.excerpt }))
      }
    ]
  }

  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 86400000
  const startOfWeek = startOfToday - 6 * 86400000

  const buckets: Array<{ key: string; title: string; rows: DisplayRow[] }> = [
    { key: 'pinned', title: '已固定', rows: [] },
    { key: 'today', title: '今天', rows: [] },
    { key: 'yesterday', title: '昨天', rows: [] },
    { key: 'week', title: '本周', rows: [] },
    { key: 'earlier', title: '更早', rows: [] }
  ]
  const byKey = Object.fromEntries(buckets.map((bucket) => [bucket.key, bucket]))

  for (const entry of historyList.value) {
    if (entry.pinned) {
      byKey.pinned.rows.push({ entry })
      continue
    }
    const t = new Date(entry.lastOpened).getTime()
    if (t >= startOfToday) byKey.today.rows.push({ entry })
    else if (t >= startOfYesterday) byKey.yesterday.rows.push({ entry })
    else if (t >= startOfWeek) byKey.week.rows.push({ entry })
    else byKey.earlier.rows.push({ entry })
  }
  return buckets.filter((bucket) => bucket.rows.length > 0)
})

const missingCount = computed(() => historyList.value.filter((e) => !e.exists && !e.pinned).length)
const pinnedMissingCount = computed(() => historyList.value.filter((e) => !e.exists && e.pinned).length)

/* ---------- 工具 ---------- */

function formatTime(isoStr: string): string {
  const d = new Date(isoStr)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  if (sameDay) return d.toTimeString().slice(0, 5)
  return `${d.getMonth() + 1}/${d.getDate()} ${d.toTimeString().slice(0, 5)}`
}

/* ---------- 操作 ---------- */

async function openEntry(entry: HistoryEntry): Promise<void> {
  // 不直接按旧路径拦截：文件可能被外部移动，先让 openFileInTab 尝试重定位
  const tab = await openFileInTab(entry.filePath)
  if (!tab && !isOfficeFile(entry.filePath)) ElMessage.error('打开文件失败，文件可能已被移动或删除')
}

/** 历史行可拖到分类管理中的分类行，等价于加入该分类；不改变原文件位置 */
function onEntryDragStart(event: DragEvent, filePath: string): void {
  if (!event.dataTransfer) return
  event.dataTransfer.effectAllowed = 'copy'
  event.dataTransfer.setData('text/mdpad-path', filePath)
  event.dataTransfer.setData('text/plain', filePath)
}

async function togglePin(entry: HistoryEntry): Promise<void> {
  await window.mdpad.history.togglePin(entry.filePath)
  await loadHistory()
}

async function removeEntry(entry: HistoryEntry): Promise<void> {
  await window.mdpad.history.remove(entry.filePath)
  await loadHistory()
}

async function showInFolder(entry: HistoryEntry): Promise<void> {
  try {
    await window.mdpad.shell.showInFolder(entry.filePath)
  } catch (e) {
    ElMessage.error(`无法在资源管理器中显示：${e instanceof Error ? e.message : String(e)}`)
  }
}

async function purgeMissing(): Promise<void> {
  const removable = historyList.value.filter((x) => !x.exists && !x.pinned)
  if (removable.length === 0) return
  try {
    await ElMessageBox.confirm(
      `将移除 ${removable.length} 条指向已删除文件的记录${pinnedMissingCount.value ? `；${pinnedMissingCount.value} 条已固定的失效记录会保留` : ''}。`,
      '清理失效记录',
      { confirmButtonText: '清理', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }
  // 主进程每次删除都会重写 history.json，必须串行，避免并发读改写互相覆盖
  for (const entry of removable) {
    await window.mdpad.history.remove(entry.filePath)
  }
  await loadHistory()
  ElMessage.success(`已清理 ${removable.length} 条失效记录`)
}

/* ---------- 右键菜单 ---------- */

const ctxVisible = ref(false)
const ctxX = ref(0)
const ctxY = ref(0)
const ctxMenuRef = ref<HTMLElement | null>(null)
const ctxEntry = ref<HistoryEntry | null>(null)
let unbindCtxDismiss: (() => void) | null = null

function closeCtxMenu(): void {
  ctxVisible.value = false
  unbindCtxDismiss?.()
  unbindCtxDismiss = null
}

function openContextMenu(e: MouseEvent, entry: HistoryEntry): void {
  e.preventDefault()
  unbindCtxDismiss?.()
  ctxEntry.value = entry
  ctxX.value = e.clientX
  ctxY.value = e.clientY
  ctxVisible.value = true
  void nextTick(() => {
    const pos = fitContextMenuPosition(ctxMenuRef.value, e.clientX, e.clientY)
    if (!pos) return
    ctxX.value = pos.left
    ctxY.value = pos.top
  })
  unbindCtxDismiss = bindContextMenuDismiss(closeCtxMenu)
}

async function copyEntryPath(entry: HistoryEntry): Promise<void> {
  try {
    await navigator.clipboard.writeText(entry.filePath)
    ElMessage.success('路径已复制')
  } catch {
    ElMessage.error('复制失败')
  }
}

/** 右键菜单：把历史记录中的文件直接归入分类 */
function addCurrentToCategory(): void {
  const entry = ctxEntry.value
  if (!entry || !entry.exists) return
  emit('add-to-category', entry.filePath)
}

function renameCurrent(): void {
  const entry = ctxEntry.value
  closeCtxMenu()
  if (entry?.exists) emit('rename-file', entry.filePath)
}
</script>

<template>
  <div class="history-list">
    <div class="history-toolbar">
      <div class="search-box">
        <AppIcon name="search" :size="13" class="search-icon" />
        <input
          v-model="searchText"
          class="history-search"
          type="text"
          placeholder="搜索标题、路径或正文…"
          title="支持中文、全拼、首字母、中英混输"
        />
        <button v-if="searchText" class="search-clear" title="清除" @click="searchText = ''">
          <AppIcon name="close" :size="12" />
        </button>
      </div>
      <button
        v-if="missingCount > 0"
        class="toolbar-link danger"
        :title="`清理 ${missingCount} 条指向已删除文件的记录`"
        @click="purgeMissing"
      >
        <AppIcon name="refresh" :size="12" />
        <span>清理失效 {{ missingCount }}</span>
      </button>
    </div>

    <div class="history-scroll">
      <div v-if="searchText && searchMode === 'category'" class="hit-tabs" role="tablist" aria-label="检索命中分类">
        <button
          v-for="cat in searchCategories"
          :key="cat.key"
          type="button"
          class="hit-tab"
          :class="{ active: searchCategory === cat.key }"
          role="tab"
          :aria-selected="searchCategory === cat.key"
          @click="searchCategory = cat.key"
        >
          <span>{{ cat.label }}</span>
          <span class="hit-tab-count">{{ cat.count }}</span>
        </button>
      </div>

      <div v-for="group in displayGroups" :key="group.key" class="history-group">
        <div
          class="group-title"
          :class="{ collapsed: !searchText && isCollapsed(group.key), static: !!searchText }"
          @click="!searchText && toggleGroup(group.key)"
        >
          <AppIcon
            v-if="!searchText"
            :name="isCollapsed(group.key) ? 'chevron-right' : 'chevron-down'"
            :size="11"
            :stroke-width="2.2"
            class="group-chevron"
          />
          <span>{{ group.title }}</span>
          <span class="group-count">{{ group.rows.length }}</span>
        </div>
        <div v-if="searchText || !isCollapsed(group.key)" class="group-items">
          <div
            v-for="row in group.rows"
            :key="row.entry.filePath"
            class="history-item"
            :class="{ missing: !row.entry.exists, pinned: row.entry.pinned }"
            :title="row.entry.filePath"
            role="button"
            tabindex="0"
            :aria-label="`打开 ${row.entry.fileName}`"
            draggable="true"
            @dragstart="onEntryDragStart($event, row.entry.filePath)"
            @click="openEntry(row.entry)"
            @keydown.enter.prevent="openEntry(row.entry)"
            @keydown.space.prevent="openEntry(row.entry)"
            @contextmenu="openContextMenu($event, row.entry)"
          >
            <TypeBadge :category="row.entry.fileCategory" :size="16" />
            <div class="item-main">
              <div class="item-name">
                <span class="name-text" :class="{ struck: !row.entry.exists }">{{ row.entry.fileName }}</span>
                <span
                  v-if="row.matchKind"
                  class="hit-badge"
                  :class="`hit-${row.matchKind}`"
                  :title="row.matchKind === 'content' ? `正文命中 · ${row.entry.filePath}` : `${HIT_LABELS[row.matchKind]}命中`"
                >{{ HIT_LABELS[row.matchKind] }}</span>
                <span v-if="!row.entry.exists" class="missing-tag" title="文件已被删除或移动">
                  <AppIcon name="alert" :size="10" :stroke-width="2" />
                  <span>已失效</span>
                </span>
              </div>
              <div class="item-path" :class="{ 'item-excerpt': row.matchKind === 'content' }">{{ row.excerpt || row.entry.filePath }}</div>
            </div>
            <div class="item-side">
              <span class="item-time">{{ formatTime(row.entry.lastOpened) }}</span>
              <span class="item-size">
                {{ formatBytes(row.entry.fileSize) }}<template v-if="row.entry.openCount > 1"> · {{ row.entry.openCount }}×</template>
              </span>
              <button
                class="icon-btn"
                :class="{ pinned: row.entry.pinned }"
                :title="row.entry.pinned ? '取消固定' : '固定到顶部'"
                @click.stop="togglePin(row.entry)"
              >
                <AppIcon name="pin" :size="13" :filled="row.entry.pinned" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-if="searchText && contentSearching" class="search-loading" role="status">
        <i aria-hidden="true"></i>
        <span>正在检索正文…</span>
      </div>

      <div v-if="displayGroups.length === 0 && !contentSearching" class="history-empty">
        <AppIcon :name="searchText ? 'search' : 'clock'" :size="28" :stroke-width="1.3" />
        <p>{{ searchText ? (contentSearching ? '正在检索正文…' : '没有匹配的记录') : '暂无历史记录' }}</p>
        <p class="empty-hint">
          {{ searchText ? (contentSearching ? '文件名 / 路径结果会先出现' : '试试其他关键词，或清除搜索框') : '打开的文件会自动记录在这里' }}
        </p>
      </div>
    </div>

    <!-- 右键菜单 -->
    <Teleport to="body">
      <div
        v-if="ctxVisible && ctxEntry"
        ref="ctxMenuRef"
        class="ctx-menu"
        :style="{ left: ctxX + 'px', top: ctxY + 'px' }"
      >
        <div class="ctx-item" :class="{ disabled: !ctxEntry.exists }" @click="ctxEntry.exists && openEntry(ctxEntry)">
          <AppIcon name="file" :size="13" /><span>打开</span>
        </div>
        <div class="ctx-item" :class="{ disabled: !ctxEntry.exists }" @click="ctxEntry.exists && showInFolder(ctxEntry)">
          <AppIcon name="external" :size="13" /><span>在资源管理器中显示</span>
        </div>
        <div class="ctx-item" @click="copyEntryPath(ctxEntry); closeCtxMenu()">
          <AppIcon name="copy" :size="13" /><span>复制文件路径</span>
        </div>
        <div class="ctx-divider"></div>
        <div class="ctx-item" @click="togglePin(ctxEntry); closeCtxMenu()">
          <AppIcon name="pin" :size="13" :filled="ctxEntry.pinned" /><span>{{ ctxEntry.pinned ? '取消固定' : '固定到顶部' }}</span>
        </div>
        <div class="ctx-item" :class="{ disabled: !ctxEntry.exists }" @click="addCurrentToCategory(); closeCtxMenu()">
          <AppIcon name="tag" :size="13" /><span>添加到分类…</span>
        </div>
        <div class="ctx-item" :class="{ disabled: !ctxEntry.exists }" @click="renameCurrent">
          <AppIcon name="pencil" :size="13" /><span>重命名文件…</span>
        </div>
        <div class="ctx-divider"></div>
        <div class="ctx-item danger" @click="removeEntry(ctxEntry); closeCtxMenu()">
          <AppIcon name="trash" :size="13" /><span>从历史中移除（不删文件）</span>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.history-list {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.history-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--md-line);
}

.search-box {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  height: var(--md-control-h);
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
  transition: border-color 0.15s, box-shadow 0.15s, background 0.15s;
}

.search-box:focus-within {
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  background: var(--md-surface);
  box-shadow: var(--md-focus-ring);
}

.search-icon {
  color: var(--el-text-color-placeholder);
}

.search-clear {
  display: inline-flex;
  align-items: center;
  border: none;
  background: transparent;
  color: var(--el-text-color-placeholder);
  cursor: pointer;
  padding: 0;
  border-radius: 3px;
}

.search-clear:hover {
  color: var(--el-text-color-primary);
}

.history-search {
  flex: 1;
  min-width: 0;
  height: 100%;
  font-size: 12.5px;
  border: none;
  background: transparent;
  color: var(--el-text-color-primary);
  outline: none;
}

.history-search::placeholder {
  color: var(--el-text-color-placeholder);
}

.toolbar-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: none;
  background: transparent;
  font-size: 11px;
  cursor: pointer;
  color: var(--el-color-primary);
  padding: 2px 4px;
  white-space: nowrap;
  border-radius: 3px;
}

.toolbar-link:hover {
  background: var(--el-fill-color-light);
}

.toolbar-link.danger {
  color: var(--el-color-danger);
}

.history-scroll {
  flex: 1;
  overflow-y: auto;
}

.history-group {
  margin-bottom: 2px;
}

.group-title {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 9px 12px 4px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.24px;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  user-select: none;
  border-radius: 4px;
}

.group-title:hover {
  background: var(--md-hover);
}

.group-title.static {
  cursor: default;
}

.group-title.static:hover {
  background: transparent;
}

/* 检索命中分类：只在“分类切换”模式出现 */
.hit-tabs {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 7px 8px 6px;
  border-bottom: 1px solid var(--el-border-color-extra-light);
  background: var(--md-surface);
}

.hit-tab {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 20px;
  padding: 0 5px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 999px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 9.5px;
  cursor: pointer;
  transition: color 0.14s, border-color 0.14s, background 0.14s;
}

.hit-tab:hover {
  color: var(--el-text-color-primary);
  border-color: var(--el-border-color);
}

.hit-tab.active {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary-light-5);
  background: var(--el-color-primary-light-9);
}

.hit-tab-count {
  min-width: 10px;
  padding: 0 2px;
  border-radius: 999px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-placeholder);
  font-size: 9px;
}

.group-title.collapsed {
  padding-bottom: 7px;
}

.group-chevron {
  color: var(--el-text-color-placeholder);
  flex-shrink: 0;
}

.group-items {
  display: flex;
  flex-direction: column;
}

.group-count {
  font-weight: 400;
  color: var(--el-text-color-placeholder);
}

.history-item {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  margin: 1px 6px;
  padding: 10px 9px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.12s;
}

.history-item:hover {
  background: var(--md-hover);
}

.history-item.pinned {
  background: var(--el-fill-color-lighter);
}

.history-item.missing {
  opacity: 0.55;
}

.item-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.item-name {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0.005em;
  color: var(--el-text-color-primary);
}

.name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.name-text.struck {
  text-decoration: line-through;
}

/* 检索命中标记：标题 / 文件名 / 路径，各自用不同色，不做完全混合 */
.hit-badge {
  flex-shrink: 0;
  padding: 1px 4px;
  border: 1px solid transparent;
  border-radius: 3px;
  font-size: 9.5px;
  font-weight: 500;
  line-height: 14px;
}

.hit-badge.hit-title {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary-light-7);
  background: var(--el-color-primary-light-9);
}

.hit-badge.hit-filename {
  color: var(--el-color-warning-dark-2);
  border-color: var(--el-color-warning-light-7);
  background: var(--el-color-warning-light-9);
}

.hit-badge.hit-path {
  color: var(--el-color-info-dark-2);
  border-color: var(--el-color-info-light-7);
  background: var(--el-color-info-light-9);
}

.hit-badge.hit-content {
  color: var(--el-color-success-dark-2);
  border-color: var(--el-color-success-light-7);
  background: var(--el-color-success-light-9);
}

.item-excerpt {
  color: var(--el-text-color-secondary);
  font-style: italic;
}

.search-loading {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px 2px;
  color: var(--el-text-color-placeholder);
  font-size: 10px;
}

.search-loading i {
  width: 8px;
  height: 8px;
  border: 1px solid var(--el-color-primary);
  border-top-color: transparent;
  border-radius: 50%;
  animation: history-spin 0.8s linear infinite;
}

@keyframes history-spin {
  to {
    transform: rotate(360deg);
  }
}

.missing-tag {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  font-size: 10px;
  color: var(--el-color-danger);
  border: 1px solid var(--el-color-danger-light-5);
  border-radius: 3px;
  padding: 0 3px;
  line-height: 14px;
}

.item-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  line-height: 1.45;
  color: var(--el-text-color-placeholder);
}

.item-side {
  display: grid;
  grid-template-columns: auto 20px;
  grid-template-rows: auto auto;
  align-items: center;
  justify-items: end;
  column-gap: 4px;
  row-gap: 1px;
  flex-shrink: 0;
  min-width: 64px;
}

.item-time {
  grid-column: 1;
  grid-row: 1;
  font-size: 11px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}

.item-size {
  grid-column: 1 / span 2;
  grid-row: 2;
  font-size: 10px;
  color: var(--el-text-color-placeholder);
  white-space: nowrap;
}

.icon-btn {
  grid-column: 2;
  grid-row: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--el-text-color-placeholder);
  padding: 0;
  border-radius: 4px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s, color 0.15s, background 0.15s;
}

.history-item:hover .icon-btn {
  opacity: 1;
  pointer-events: auto;
}

.icon-btn:hover {
  background: var(--el-fill-color);
  color: var(--el-text-color-primary);
}

/* 已固定的条目始终显示图钉，且保持主色 */
.icon-btn.pinned {
  opacity: 1;
  pointer-events: auto;
  color: var(--el-color-primary);
}

.history-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40px 16px;
  color: var(--el-text-color-placeholder);
  font-size: 13px;
  gap: 6px;
  text-align: center;
}

.empty-hint {
  font-size: 11px;
  line-height: 1.5;
}
</style>
