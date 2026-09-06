<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { activeTab, setTabViewMode, sidebarVisible, tabs } from '../store'
import AppIcon from './AppIcon.vue'
import type { ViewMode, WindowState } from '../../../shared/types'

/**
 * 自定义标题栏
 * 关键点：drag 区域只作用于纯空白占位元素，所有可交互元素都在 drag 区域之外，
 * 避免 Windows 无边框窗口下 no-drag 子元素点击被拖拽区域吞掉。
 */

const emit = defineEmits<{
  'new-file': []
  'open-file': []
  'save': []
  'save-as': []
  'insert-image': []
  'open-settings': []
  'open-shortcuts': []
  'open-guide': []
}>()

const currentViewMode = computed(() => activeTab.value?.viewMode ?? 'edit')

/** 标题文本：文档名 - MdPad（与记事本一致） */
const titleText = computed(() => {
  const tab = activeTab.value
  if (!tab) return 'MdPad'
  return `${tab.isModified ? '● ' : ''}${tab.fileName} - MdPad`
})

const hasTabs = computed(() => tabs.value.length > 0)

function setMode(mode: ViewMode): void {
  if (activeTab.value) {
    setTabViewMode(activeTab.value.id, mode)
  }
}

/* ---------- 窗口控制 ---------- */

const isMaximized = ref(false)
let unsubState: (() => void) | null = null

onMounted(() => {
  unsubState = window.mdpad.window.onStateChange((state: WindowState) => {
    isMaximized.value = state.isMaximized
  })
})

onUnmounted(() => {
  unsubState?.()
})

function minimize(): void {
  void window.mdpad.window.minimize()
}

function toggleMaximize(): void {
  void window.mdpad.window.toggleMaximize()
}

function closeWindow(): void {
  // 主进程 close 事件会回问渲染层是否有未保存内容（见 App.vue 的 onRequestClose）
  void window.mdpad.window.close()
}

function toggleSidebar(): void {
  sidebarVisible.value = !sidebarVisible.value
}
</script>

<template>
  <div class="title-bar">
    <!-- 左侧：图标 + 文档标题（可拖拽区域） -->
    <div class="tb-drag tb-title" @dblclick="toggleMaximize">
      <span class="app-logo"><AppIcon name="markdown" :size="16" :stroke-width="1.6" /></span>
      <span class="app-title">{{ titleText }}</span>
    </div>

    <!-- 中间：操作按钮（不可拖拽） -->
    <div class="title-actions">
      <button class="tb-btn" @click="emit('new-file')" title="新建 (Ctrl+N)">
        <AppIcon name="file-plus" :size="16" />
      </button>
      <button class="tb-btn" @click="emit('open-file')" title="打开文件 (Ctrl+O)">
        <AppIcon name="folder-open" :size="16" />
      </button>
      <button class="tb-btn" :disabled="!hasTabs" @click="emit('save')" title="保存 (Ctrl+S)">
        <AppIcon name="save" :size="16" />
      </button>
      <button class="tb-btn" :disabled="!hasTabs" @click="emit('save-as')" title="另存为 (Ctrl+Shift+S)">
        <AppIcon name="save-as" :size="16" />
      </button>
      <button
        class="tb-btn"
        @click="emit('insert-image')"
        title="插入图片（Base64 内嵌到文档，单文件可携带）"
      >
        <AppIcon name="image" :size="16" />
      </button>

      <span class="tb-sep"></span>

      <button
        class="tb-btn"
        :class="{ active: currentViewMode === 'edit' }"
        :disabled="!hasTabs"
        @click="setMode('edit')"
        title="编辑模式 (Ctrl+1)"
      >
        <AppIcon name="pencil" :size="16" />
      </button>
      <button
        class="tb-btn"
        :class="{ active: currentViewMode === 'preview' }"
        :disabled="!hasTabs"
        @click="setMode('preview')"
        title="预览模式 (Ctrl+2)"
      >
        <AppIcon name="eye" :size="16" />
      </button>
      <button
        class="tb-btn"
        :class="{ active: currentViewMode === 'split' }"
        :disabled="!hasTabs"
        @click="setMode('split')"
        title="分栏模式 (Ctrl+3)"
      >
        <AppIcon name="columns" :size="16" />
      </button>

      <span class="tb-sep"></span>

      <button
        class="tb-btn"
        :class="{ active: sidebarVisible }"
        @click="toggleSidebar"
        title="显示 / 隐藏侧边栏 (Ctrl+\)"
      >
        <AppIcon name="panel-left" :size="16" />
      </button>
      <button class="tb-btn" @click="emit('open-settings')" title="设置 (Ctrl+,)">
        <AppIcon name="settings" :size="16" />
      </button>
      <button class="tb-btn" @click="emit('open-guide')" title="Markdown 语法指南 (F2)">
        <AppIcon name="help" :size="16" />
      </button>
      <button class="tb-btn" @click="emit('open-shortcuts')" title="快捷键 (F1)">
        <AppIcon name="keyboard" :size="16" />
      </button>
    </div>

    <!-- 右侧空白：可拖拽区域 -->
    <div class="tb-drag tb-spacer" @dblclick="toggleMaximize"></div>

    <!-- 窗口控制三键 -->
    <div class="window-controls">
      <button class="win-btn" @click="minimize" title="最小化">
        <AppIcon name="minimize" :size="14" :stroke-width="1.4" />
      </button>
      <button class="win-btn" @click="toggleMaximize" :title="isMaximized ? '还原' : '最大化'">
        <AppIcon :name="isMaximized ? 'restore' : 'maximize'" :size="13" :stroke-width="1.4" />
      </button>
      <button class="win-btn close" @click="closeWindow" title="关闭">
        <AppIcon name="close" :size="14" :stroke-width="1.4" />
      </button>
    </div>
  </div>
</template>

<style scoped>
/* 标题栏整体不参与拖拽，仅 .tb-drag 占位区域可拖拽 */
.title-bar {
  display: flex;
  align-items: stretch;
  height: 40px;
  background: var(--el-bg-color);
  border-bottom: 1px solid var(--el-border-color-lighter);
  -webkit-app-region: no-drag;
  user-select: none;
  flex-shrink: 0;
}

.tb-drag {
  -webkit-app-region: drag;
}

.tb-title {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 12px;
  max-width: 42%;
  overflow: hidden;
  flex-shrink: 1;
}

.app-logo {
  display: inline-flex;
  color: var(--el-color-primary);
}

.app-title {
  font-size: 12.5px;
  color: var(--el-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tb-spacer {
  flex: 1;
  min-width: 24px;
}

.title-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 0 6px;
  -webkit-app-region: no-drag;
}

.tb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 28px;
  border: none;
  background: transparent;
  border-radius: 4px;
  cursor: pointer;
  color: var(--el-text-color-regular);
  transition: background 0.12s, color 0.12s;
  padding: 0;
  -webkit-app-region: no-drag;
}

.tb-btn:hover {
  background: var(--el-fill-color);
  color: var(--el-text-color-primary);
}

.tb-btn:active {
  background: var(--el-fill-color-dark);
}

.tb-btn.active {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}

.tb-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.tb-btn:disabled:hover {
  background: transparent;
  color: var(--el-text-color-regular);
}

.tb-sep {
  width: 1px;
  height: 16px;
  background: var(--el-border-color-lighter);
  margin: 0 5px;
}

.window-controls {
  display: flex;
  align-items: stretch;
  -webkit-app-region: no-drag;
  flex-shrink: 0;
}

.win-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--el-text-color-regular);
  transition: background 0.12s, color 0.12s;
  padding: 0;
  -webkit-app-region: no-drag;
}

.win-btn:hover {
  background: var(--el-fill-color-dark);
}

.win-btn.close:hover {
  background: #e81123;
  color: #ffffff;
}
</style>
