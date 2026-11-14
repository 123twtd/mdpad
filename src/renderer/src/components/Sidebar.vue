<script setup lang="ts">
import { computed, onUnmounted } from 'vue'
import {
  sidebarWidth,
  sidebarHistoryHeight,
  sidebarHistoryOpen,
  historyList,
  updateSettings,
  setSidebarWidth
} from '../store'
import { clampSidebarWidth } from '../../../shared/defaults'
import HistoryList from './HistoryList.vue'
import CategoryTree from './CategoryTree.vue'
import AppIcon from './AppIcon.vue'

/**
 * 侧栏：分类管理是常驻主模块，历史记录是底部独立抽屉。
 * 两者不再共用一组选项卡，各自拥有完整内容区，历史抽屉可折叠、可拖动高度。
 */
const emit = defineEmits<{
  'add-to-category': [filePath: string, fileName?: string]
}>()

const historyCount = computed(() => historyList.value.length)

/* ---------- 拖拽调整宽度 ---------- */
let dragging = false

function startResize(e: MouseEvent): void {
  dragging = true
  e.preventDefault()
}

function onMouseMove(e: MouseEvent): void {
  if (!dragging) return
  sidebarWidth.value = clampSidebarWidth(e.clientX)
}

function stopResize(): void {
  if (!dragging) return
  dragging = false
  void setSidebarWidth(sidebarWidth.value)
}

/* ---------- 拖拽调整历史抽屉高度 ---------- */
let historyDragging = false
let historyStartY = 0
let historyStartHeight = 0

function startHistoryResize(e: MouseEvent): void {
  if (!sidebarHistoryOpen.value) return
  historyDragging = true
  historyStartY = e.clientY
  historyStartHeight = sidebarHistoryHeight.value
  e.preventDefault()
}

function onHistoryMouseMove(e: MouseEvent): void {
  if (!historyDragging) return
  const next = historyStartHeight - (e.clientY - historyStartY)
  sidebarHistoryHeight.value = Math.min(420, Math.max(120, Math.round(next)))
}

function stopHistoryResize(): void {
  if (!historyDragging) return
  historyDragging = false
  void updateSettings({ sidebarHistoryHeight: sidebarHistoryHeight.value })
}

function toggleHistory(): void {
  sidebarHistoryOpen.value = !sidebarHistoryOpen.value
  void updateSettings({ sidebarHistoryOpen: sidebarHistoryOpen.value })
}

window.addEventListener('mousemove', onMouseMove)
window.addEventListener('mouseup', stopResize)
window.addEventListener('mousemove', onHistoryMouseMove)
window.addEventListener('mouseup', stopHistoryResize)

onUnmounted(() => {
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', stopResize)
  window.removeEventListener('mousemove', onHistoryMouseMove)
  window.removeEventListener('mouseup', stopHistoryResize)
})
</script>

<template>
  <aside class="sidebar" :style="{ width: sidebarWidth + 'px' }">
    <div class="sidebar-main">
      <CategoryTree
        @add-to-category="(path: string, name?: string) => emit('add-to-category', path, name)"
      />
    </div>

    <div
      v-if="sidebarHistoryOpen"
      class="history-resizer"
      title="拖动调整历史记录高度"
      @mousedown="startHistoryResize"
    >
      <span></span>
    </div>

    <section class="history-drawer" :class="{ open: sidebarHistoryOpen }" :style="sidebarHistoryOpen ? { height: sidebarHistoryHeight + 'px' } : undefined">
      <button
        class="drawer-head"
        :aria-expanded="sidebarHistoryOpen"
        title="历史记录：最近打开与固定的文档"
        @click="toggleHistory"
      >
        <span class="drawer-icon"><AppIcon name="clock" :size="14" /></span>
        <span class="drawer-title">历史记录</span>
        <span class="drawer-count" :title="`${historyCount} 条历史记录`">{{ historyCount }}</span>
        <span class="drawer-spacer"></span>
        <span class="drawer-action">{{ sidebarHistoryOpen ? '收起' : '展开' }}</span>
        <AppIcon :name="sidebarHistoryOpen ? 'chevron-down' : 'chevron-up'" :size="13" :stroke-width="2" />
      </button>
      <div v-if="sidebarHistoryOpen" class="drawer-body">
        <HistoryList @add-to-category="(path: string) => emit('add-to-category', path)" />
      </div>
    </section>

    <div class="resize-handle" @mousedown="startResize"></div>
  </aside>
</template>

<style scoped>
.sidebar-main {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.history-resizer {
  position: relative;
  flex: 0 0 7px;
  cursor: row-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
}

.history-resizer span {
  width: 34px;
  height: 3px;
  border-radius: 2px;
  background: var(--md-border);
  transition: background 0.15s, width 0.15s;
}

.history-resizer:hover span {
  width: 52px;
  background: var(--el-color-primary-light-5);
}

.history-drawer {
  flex: 0 0 auto;
  min-height: 38px;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--md-border);
  background: var(--md-sidebar-bg);
  overflow: hidden;
}

.drawer-head {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 0 0 38px;
  width: 100%;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.drawer-head:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}

.drawer-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  background: var(--md-soft-bg);
  flex-shrink: 0;
}

.drawer-title {
  font-weight: 600;
  color: var(--el-text-color-regular);
  letter-spacing: 0.01em;
}

.drawer-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 9px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-placeholder);
  font-size: 9px;
  font-variant-numeric: tabular-nums;
}

.drawer-spacer { flex: 1; }

.drawer-action {
  color: var(--el-text-color-placeholder);
  font-size: 10px;
}

.drawer-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--el-border-color-extra-light);
}

.resize-handle {
  position: absolute;
  top: 0;
  right: -2px;
  width: 5px;
  height: 100%;
  cursor: col-resize;
  z-index: 10;
}

.resize-handle:hover { background: var(--el-color-primary-light-5); }

.sidebar {
  position: relative;
  min-width: 240px;
  max-width: 420px;
  border-right: 1px solid var(--md-border);
  display: flex;
  flex-direction: column;
  background: var(--md-sidebar-bg);
  flex-shrink: 0;
}
</style>
