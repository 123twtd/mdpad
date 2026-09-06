<script setup lang="ts">
import { onUnmounted } from 'vue'
import { sidebarTab, sidebarVisible, sidebarWidth, updateSettings } from '../store'
import HistoryList from './HistoryList.vue'
import CategoryTree from './CategoryTree.vue'
import AppIcon from './AppIcon.vue'

/** 侧边栏容器：向上透传"添加到分类"请求 */
const emit = defineEmits<{
  'add-to-category': [filePath: string]
}>()

function switchTab(tab: 'history' | 'category'): void {
  sidebarTab.value = tab
  void updateSettings({ sidebarTab: tab })
}

/* ---------- 拖拽调整宽度 ---------- */

let dragging = false

function startResize(e: MouseEvent): void {
  dragging = true
  e.preventDefault()
}

function onMouseMove(e: MouseEvent): void {
  if (!dragging) return
  const w = Math.max(200, Math.min(420, e.clientX))
  sidebarWidth.value = w
}

function stopResize(): void {
  if (!dragging) return
  dragging = false
  void updateSettings({ sidebarWidth: sidebarWidth.value })
}

window.addEventListener('mousemove', onMouseMove)
window.addEventListener('mouseup', stopResize)

onUnmounted(() => {
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', stopResize)
})
</script>

<template>
  <div class="sidebar" :style="{ width: sidebarWidth + 'px' }">
    <div class="sidebar-tabs">
      <div
        class="sidebar-tab"
        :class="{ active: sidebarTab === 'history' }"
        title="历史记录"
        @click="switchTab('history')"
      >
        <AppIcon name="clock" :size="14" />
        <span>历史记录</span>
      </div>
      <div
        class="sidebar-tab"
        :class="{ active: sidebarTab === 'category' }"
        title="虚拟分类"
        @click="switchTab('category')"
      >
        <AppIcon name="tag" :size="14" />
        <span>分类管理</span>
      </div>
      <button class="sidebar-collapse" title="隐藏侧边栏 (Ctrl+B)" @click="sidebarVisible = false">
        <AppIcon name="panel-left" :size="14" />
      </button>
    </div>
    <div class="sidebar-content">
      <HistoryList v-if="sidebarTab === 'history'" @add-to-category="(p) => emit('add-to-category', p)" />
      <CategoryTree v-else />
    </div>
    <!-- 拖拽手柄 -->
    <div class="resize-handle" @mousedown="startResize"></div>
  </div>
</template>

<style scoped>
.sidebar {
  position: relative;
  min-width: 200px;
  max-width: 420px;
  border-right: 1px solid var(--el-border-color-lighter);
  display: flex;
  flex-direction: column;
  background: var(--el-bg-color);
  flex-shrink: 0;
}

.sidebar-tabs {
  display: flex;
  align-items: stretch;
  border-bottom: 1px solid var(--el-border-color-lighter);
  flex-shrink: 0;
}

.sidebar-tab {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 9px 0;
  font-size: 12px;
  cursor: pointer;
  color: var(--el-text-color-secondary);
  transition: all 0.15s;
  box-shadow: inset 0 -2px 0 transparent;
}

.sidebar-collapse {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  border: none;
  background: transparent;
  color: var(--el-text-color-placeholder);
  cursor: pointer;
  flex-shrink: 0;
  border-left: 1px solid var(--el-border-color-extra-light);
}

.sidebar-collapse:hover {
  color: var(--el-color-primary);
  background: var(--el-fill-color-light);
}

.sidebar-tab:hover {
  color: var(--el-text-color-primary);
  background: var(--el-fill-color-light);
}

.sidebar-tab.active {
  color: var(--el-color-primary);
  box-shadow: inset 0 -2px 0 var(--el-color-primary);
  font-weight: 500;
}

.sidebar-content {
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/* 拖拽手柄：贴右边缘 4px */
.resize-handle {
  position: absolute;
  top: 0;
  right: -2px;
  width: 5px;
  height: 100%;
  cursor: col-resize;
  z-index: 10;
}

.resize-handle:hover {
  background: var(--el-color-primary-light-5);
}
</style>
