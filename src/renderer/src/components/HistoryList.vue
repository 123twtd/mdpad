<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { historyList, loadHistory, openFileInTab, settings, updateSettings } from '../store'
import TypeBadge from './TypeBadge.vue'
import AppIcon from './AppIcon.vue'
import { formatBytes } from '../lib/imageEmbed'
import type { HistoryEntry } from '../../../shared/types'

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
}>()

/* ---------- 时间分组 ---------- */

const groups = computed(() => {
  const kw = searchText.value.trim().toLowerCase()
  const filtered = kw
    ? historyList.value.filter(
        (e) => e.fileName.toLowerCase().includes(kw) || e.filePath.toLowerCase().includes(kw)
      )
    : historyList.value

  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 86400000
  const startOfWeek = startOfToday - 6 * 86400000

  const buckets: { key: string; title: string; items: HistoryEntry[] }[] = [
    { key: 'pinned', title: '已固定', items: [] },
    { key: 'today', title: '今天', items: [] },
    { key: 'yesterday', title: '昨天', items: [] },
    { key: 'week', title: '本周', items: [] },
    { key: 'earlier', title: '更早', items: [] }
  ]
  const byKey = Object.fromEntries(buckets.map((b) => [b.key, b]))

  for (const e of filtered) {
    if (e.pinned) {
      byKey.pinned.items.push(e)
      continue
    }
    const t = new Date(e.lastOpened).getTime()
    if (t >= startOfToday) byKey.today.items.push(e)
    else if (t >= startOfYesterday) byKey.yesterday.items.push(e)
    else if (t >= startOfWeek) byKey.week.items.push(e)
    else byKey.earlier.items.push(e)
  }
  return buckets.filter((b) => b.items.length > 0)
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
  if (!entry.exists) {
    ElMessage.warning('文件已被删除或移动，无法打开')
    return
  }
  const tab = await openFileInTab(entry.filePath)
  if (!tab) ElMessage.error('打开文件失败，文件可能已被移动或删除')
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
const ctxEntry = ref<HistoryEntry | null>(null)

function openContextMenu(e: MouseEvent, entry: HistoryEntry): void {
  e.preventDefault()
  ctxEntry.value = entry
  ctxX.value = e.clientX
  ctxY.value = e.clientY
  ctxVisible.value = true
  const close = (): void => {
    ctxVisible.value = false
    document.removeEventListener('click', close)
  }
  setTimeout(() => document.addEventListener('click', close), 0)
}

/** 右键菜单：把历史记录中的文件直接归入分类 */
function addCurrentToCategory(): void {
  const entry = ctxEntry.value
  if (!entry || !entry.exists) return
  emit('add-to-category', entry.filePath)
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
          placeholder="搜索文件名或路径…"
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
      <div v-for="group in groups" :key="group.key" class="history-group">
        <div
          class="group-title"
          :class="{ collapsed: isCollapsed(group.key) }"
          @click="toggleGroup(group.key)"
        >
          <AppIcon
            :name="isCollapsed(group.key) ? 'chevron-right' : 'chevron-down'"
            :size="11"
            :stroke-width="2.2"
            class="group-chevron"
          />
          <span>{{ group.title }}</span>
          <span class="group-count">{{ group.items.length }}</span>
        </div>
        <div v-if="!isCollapsed(group.key)" class="group-items">
          <div
            v-for="entry in group.items"
            :key="entry.filePath"
            class="history-item"
            :class="{ missing: !entry.exists, pinned: entry.pinned }"
            :title="entry.filePath"
            draggable="true"
            @dragstart="onEntryDragStart($event, entry.filePath)"
            @click="openEntry(entry)"
            @contextmenu="openContextMenu($event, entry)"
          >
            <TypeBadge :category="entry.fileCategory" :size="16" />
            <div class="item-main">
              <div class="item-name">
                <span class="name-text" :class="{ struck: !entry.exists }">{{ entry.fileName }}</span>
                <span v-if="!entry.exists" class="missing-tag" title="文件已被删除或移动">
                  <AppIcon name="alert" :size="10" :stroke-width="2" />
                  <span>已失效</span>
                </span>
              </div>
              <div class="item-path">{{ entry.filePath }}</div>
            </div>
            <div class="item-side">
              <span class="item-time">{{ formatTime(entry.lastOpened) }}</span>
              <span class="item-size">
                {{ formatBytes(entry.fileSize) }}<template v-if="entry.openCount > 1"> · {{ entry.openCount }}×</template>
              </span>
              <button
                class="icon-btn"
                :class="{ pinned: entry.pinned }"
                :title="entry.pinned ? '取消固定' : '固定到顶部'"
                @click.stop="togglePin(entry)"
              >
                <AppIcon name="pin" :size="13" :filled="entry.pinned" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-if="groups.length === 0" class="history-empty">
        <AppIcon :name="searchText ? 'search' : 'clock'" :size="28" :stroke-width="1.3" />
        <p>{{ searchText ? '没有匹配的记录' : '暂无历史记录' }}</p>
        <p class="empty-hint">{{ searchText ? '试试其他关键词，或清除搜索框' : '打开的文件会自动记录在这里' }}</p>
      </div>
    </div>

    <!-- 右键菜单 -->
    <Teleport to="body">
      <div
        v-if="ctxVisible && ctxEntry"
        class="ctx-menu"
        :style="{ left: ctxX + 'px', top: ctxY + 'px' }"
      >
        <div class="ctx-item" :class="{ disabled: !ctxEntry.exists }" @click="ctxEntry.exists && openEntry(ctxEntry)">
          <AppIcon name="file" :size="13" /><span>打开</span>
        </div>
        <div class="ctx-item" :class="{ disabled: !ctxEntry.exists }" @click="ctxEntry.exists && showInFolder(ctxEntry)">
          <AppIcon name="external" :size="13" /><span>在资源管理器中显示</span>
        </div>
        <div class="ctx-divider"></div>
        <div class="ctx-item" @click="togglePin(ctxEntry); ctxVisible = false">
          <AppIcon name="pin" :size="13" :filled="ctxEntry.pinned" /><span>{{ ctxEntry.pinned ? '取消固定' : '固定到顶部' }}</span>
        </div>
        <div class="ctx-item" @click="addCurrentToCategory(); ctxVisible = false">
          <AppIcon name="tag" :size="13" /><span>添加到分类…</span>
        </div>
        <div class="ctx-divider"></div>
        <div class="ctx-item danger" @click="removeEntry(ctxEntry); ctxVisible = false">
          <AppIcon name="trash" :size="13" /><span>从历史中移除</span>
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
  border-bottom: 1px solid var(--el-border-color-extra-light);
}

.search-box {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 7px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 4px;
  background: var(--el-fill-color-blank);
  transition: border-color 0.15s;
}

.search-box:focus-within {
  border-color: var(--el-color-primary);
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
  font-size: 12px;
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
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.3px;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  user-select: none;
  border-radius: 4px;
}

.group-title:hover {
  background: var(--md-hover);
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
  padding: 9px 8px 9px 9px;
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
  font-size: 12.5px;
  font-weight: 500;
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
  font-size: 10.5px;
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
  font-size: 10.5px;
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
