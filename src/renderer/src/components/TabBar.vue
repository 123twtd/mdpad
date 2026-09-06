<script setup lang="ts">
import { ref } from 'vue'
import { tabs, activeTabId } from '../store'
import TypeBadge from './TypeBadge.vue'
import AppIcon from './AppIcon.vue'
import type { TabInfo } from '../../../shared/types'

const emit = defineEmits<{
  'close-tab': [tabId: string]
  'close-other': [tabId: string]
  'close-all': []
  'new-tab': []
  'add-to-category': [tabId: string]
}>()

function activateTab(tabId: string): void {
  activeTabId.value = tabId
}

function handleClose(e: Event, tabId: string): void {
  e.stopPropagation()
  emit('close-tab', tabId)
}

/* ---------- 右键菜单 ---------- */

const contextMenuVisible = ref(false)
const contextMenuX = ref(0)
const contextMenuY = ref(0)
const contextMenuTab = ref<TabInfo | null>(null)

function handleContextMenu(e: MouseEvent, tab: TabInfo): void {
  e.preventDefault()
  contextMenuTab.value = tab
  contextMenuX.value = e.clientX
  contextMenuY.value = e.clientY
  contextMenuVisible.value = true
  const close = (): void => {
    contextMenuVisible.value = false
    document.removeEventListener('click', close)
  }
  setTimeout(() => document.addEventListener('click', close), 0)
}

function handleCtxCloseTab(): void {
  if (contextMenuTab.value) emit('close-tab', contextMenuTab.value.id)
  contextMenuVisible.value = false
}

function handleCtxCloseOther(): void {
  if (contextMenuTab.value) emit('close-other', contextMenuTab.value.id)
  contextMenuVisible.value = false
}

function handleCtxCloseAll(): void {
  emit('close-all')
  contextMenuVisible.value = false
}

function handleCtxAddToCategory(): void {
  if (contextMenuTab.value?.filePath) emit('add-to-category', contextMenuTab.value.id)
  contextMenuVisible.value = false
}

async function handleCtxCopyPath(): Promise<void> {
  if (contextMenuTab.value?.filePath) {
    await navigator.clipboard.writeText(contextMenuTab.value.filePath)
  }
  contextMenuVisible.value = false
}

async function handleCtxShowInFolder(): Promise<void> {
  if (contextMenuTab.value?.filePath) {
    await window.mdpad.shell.showInFolder(contextMenuTab.value.filePath)
  }
  contextMenuVisible.value = false
}
</script>

<template>
  <div class="tab-bar">
    <div class="tab-list">
      <div
        v-for="tab in tabs"
        :key="tab.id"
        class="tab-item"
        :class="{ active: tab.id === activeTabId }"
        :title="tab.filePath || '未保存的新文件'"
        @click="activateTab(tab.id)"
        @contextmenu="handleContextMenu($event, tab)"
        @mousedown.middle.prevent="handleClose($event, tab.id)"
      >
        <TypeBadge :category="tab.fileCategory" :size="12" />
        <span class="tab-name">{{ tab.fileName }}</span>
        <span v-if="tab.isModified" class="tab-modified" title="未保存的修改">
          <AppIcon name="dot" :size="8" :stroke-width="2" filled />
        </span>
        <span
          class="tab-close"
          :class="{ 'always-show': tab.isModified }"
          @click="handleClose($event, tab.id)"
          title="关闭 (Ctrl+W)"
        >
          <AppIcon name="close" :size="12" :stroke-width="2" />
        </span>
      </div>
    </div>
    <button class="tab-add" @click="emit('new-tab')" title="新建标签 (Ctrl+N)">
      <AppIcon name="plus" :size="14" />
    </button>
  </div>

  <!-- 右键菜单 -->
  <Teleport to="body">
    <div
      v-if="contextMenuVisible"
      class="ctx-menu"
      :style="{ left: contextMenuX + 'px', top: contextMenuY + 'px' }"
    >
      <div class="ctx-item" @click="handleCtxCloseTab">
        <AppIcon name="close" :size="13" /><span>关闭标签</span><kbd>Ctrl+W</kbd>
      </div>
      <div class="ctx-item" @click="handleCtxCloseOther">
        <AppIcon name="columns" :size="13" /><span>关闭其他标签</span>
      </div>
      <div class="ctx-item" @click="handleCtxCloseAll">
        <AppIcon name="trash" :size="13" /><span>关闭所有标签</span><kbd>Ctrl+Shift+W</kbd>
      </div>
      <div class="ctx-divider"></div>
      <div class="ctx-item" :class="{ disabled: !contextMenuTab?.filePath }" @click="handleCtxAddToCategory">
        <AppIcon name="tag" :size="13" /><span>添加到分类…</span>
      </div>
      <div class="ctx-item" :class="{ disabled: !contextMenuTab?.filePath }" @click="handleCtxCopyPath">
        <AppIcon name="copy" :size="13" /><span>复制文件路径</span>
      </div>
      <div class="ctx-item" :class="{ disabled: !contextMenuTab?.filePath }" @click="handleCtxShowInFolder">
        <AppIcon name="external" :size="13" /><span>在资源管理器中显示</span>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tab-bar {
  display: flex;
  align-items: stretch;
  height: 36px;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color-lighter);
  overflow-x: auto;
  overflow-y: hidden;
  user-select: none;
  flex-shrink: 0;
}

.tab-bar::-webkit-scrollbar {
  height: 3px;
}

.tab-bar::-webkit-scrollbar-thumb {
  background: var(--el-border-color);
  border-radius: 2px;
}

.tab-list {
  display: flex;
  flex: 1;
  min-width: 0;
}

.tab-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  min-width: 120px;
  max-width: 200px;
  cursor: pointer;
  border-right: 1px solid var(--el-border-color-lighter);
  font-size: 12px;
  color: var(--el-text-color-regular);
  transition: background 0.15s;
  flex-shrink: 0;
}

.tab-item:hover {
  background: var(--el-fill-color);
}

.tab-item.active {
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  box-shadow: inset 0 -2px 0 var(--el-color-primary);
}

.tab-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.tab-modified {
  display: inline-flex;
  align-items: center;
  color: var(--el-color-warning);
  flex-shrink: 0;
}

.tab-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 3px;
  opacity: 0;
  transition: all 0.15s;
  flex-shrink: 0;
}

.tab-item:hover .tab-close,
.tab-item.active .tab-close {
  opacity: 0.55;
}

/* 含未保存修改的标签始终显示关闭按钮，降低误关风险 */
.tab-close.always-show {
  opacity: 0.55;
}

.tab-close:hover {
  opacity: 1 !important;
  background: var(--el-color-danger-light-5);
  color: var(--el-color-danger);
}

.tab-add {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--el-text-color-secondary);
  flex-shrink: 0;
  padding: 0;
  border-radius: 4px;
  margin: 4px;
  height: calc(100% - 8px);
}

.tab-add:hover {
  color: var(--el-text-color-primary);
  background: var(--el-fill-color);
}
</style>
