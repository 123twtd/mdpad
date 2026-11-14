<script setup lang="ts">
import { computed, ref } from 'vue'
import { activeTab, activeTabId, setTabViewMode, tabs } from '../store'
import TypeBadge from './TypeBadge.vue'
import AppIcon from './AppIcon.vue'
import type { TabInfo, ViewMode } from '../../../shared/types'

const emit = defineEmits<{
  'close-tab': [tabId: string]
  'close-other': [tabId: string]
  'close-all': []
  'new-tab': []
  'add-to-category': [tabId: string]
  'save': []
}>()

const currentViewMode = computed(() => activeTab.value?.viewMode ?? 'edit')

function activateTab(tabId: string): void {
  activeTabId.value = tabId
}

function setMode(mode: ViewMode): void {
  if (activeTab.value) setTabViewMode(activeTab.value.id, mode)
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
    <div class="tab-scroll">
      <div class="tab-list" role="tablist" aria-label="打开的文档">
        <div
          v-for="tab in tabs"
          :key="tab.id"
          class="tab-item"
          :class="{ active: tab.id === activeTabId }"
          :title="tab.filePath || '未保存的新文件'"
          role="tab"
          tabindex="0"
          :aria-selected="tab.id === activeTabId"
          @click="activateTab(tab.id)"
          @keydown.enter.prevent="activateTab(tab.id)"
          @keydown.space.prevent="activateTab(tab.id)"
          @contextmenu="handleContextMenu($event, tab)"
          @mousedown.middle.prevent="handleClose($event, tab.id)"
        >
          <TypeBadge :category="tab.fileCategory" :size="12" />
          <span class="tab-name">{{ tab.fileName }}</span>
          <span v-if="tab.isModified" class="tab-modified" title="未保存的修改">
            <AppIcon name="dot" :size="7" :stroke-width="2" filled />
          </span>
          <button
            type="button"
            class="tab-close"
            :class="{ 'always-show': tab.isModified }"
            @click="handleClose($event, tab.id)"
            title="关闭 (Ctrl+W)"
            aria-label="关闭标签"
          >
            <AppIcon name="close" :size="12" :stroke-width="2" />
          </button>
        </div>
      </div>
      <button class="tab-add" @click="emit('new-tab')" title="新建标签 (Ctrl+N)">
        <AppIcon name="plus" :size="14" />
      </button>
    </div>

    <div v-if="activeTab" class="workspace-actions">
      <div class="view-switch" aria-label="视图模式">
        <button
          v-for="mode in (['edit', 'preview', 'split'] as ViewMode[])"
          :key="mode"
          class="view-button"
          :class="{ active: currentViewMode === mode }"
          :disabled="!activeTab"
          :title="`${mode === 'edit' ? '编辑' : mode === 'preview' ? '预览' : '分栏'}模式 (Ctrl+${mode === 'edit' ? '1' : mode === 'preview' ? '2' : '3'})`"
          @click="setMode(mode)"
        >
          <AppIcon :name="mode === 'edit' ? 'pencil' : mode === 'preview' ? 'eye' : 'columns'" :size="13" />
          <span>{{ mode === 'edit' ? '编辑' : mode === 'preview' ? '预览' : '分栏' }}</span>
        </button>
      </div>
      <button
        class="save-action"
        :class="{ dirty: activeTab?.isModified }"
        :disabled="!activeTab"
        title="保存 (Ctrl+S)"
        @click="emit('save')"
      >
        <AppIcon name="save" :size="14" />
        <span class="save-label">保存</span>
      </button>
    </div>
  </div>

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
  align-items: flex-end;
  gap: 12px;
  height: 46px;
  padding: 6px 12px 0;
  background: var(--md-chrome-bg);
  border-bottom: 1px solid var(--md-border);
  user-select: none;
  flex-shrink: 0;
}

.tab-scroll {
  display: flex;
  align-items: flex-end;
  flex: 1;
  min-width: 0;
  height: 100%;
  gap: 3px;
  overflow-x: auto;
  overflow-y: hidden;
}

.tab-scroll::-webkit-scrollbar { height: 3px; }
.tab-scroll::-webkit-scrollbar-thumb { background: var(--md-border); border-radius: 2px; }

.tab-list {
  display: flex;
  align-items: flex-end;
  gap: 3px;
  min-width: max-content;
  height: 100%;
}

.tab-item {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 124px;
  max-width: 224px;
  height: 34px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: 8px 8px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.14s, color 0.14s, border-color 0.14s;
  flex-shrink: 0;
}

.tab-item:hover { background: var(--md-hover); color: var(--el-text-color-primary); }

.tab-item.active {
  background: var(--md-editor-bg);
  border-color: var(--md-border);
  color: var(--el-text-color-primary);
  box-shadow: inset 0 2px 0 var(--el-color-primary);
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
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: all 0.14s;
  flex-shrink: 0;
}

.tab-item:hover .tab-close,
.tab-item.active .tab-close,
.tab-close.always-show {
  opacity: 0.62;
  pointer-events: auto;
}

.tab-close:hover {
  opacity: 1 !important;
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}

.tab-add {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin: 0 0 3px 2px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  flex-shrink: 0;
}

.tab-add:hover { background: var(--md-hover); border-color: var(--md-border); color: var(--el-color-primary); }

.workspace-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding-bottom: 5px;
  flex-shrink: 0;
}

.view-switch {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 32px;
  padding-right: 9px;
  border-right: 1px solid var(--md-border);
}

.view-button {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  padding: 0 9px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  cursor: pointer;
  transition: color 0.14s, border-color 0.14s, background 0.14s;
}

.view-button:hover {
  color: var(--el-text-color-primary);
  background: var(--md-hover);
}

.view-button.active {
  border-bottom-color: var(--el-color-primary);
  color: var(--el-color-primary);
  font-weight: 600;
}

.view-button:disabled { opacity: 0.4; cursor: default; }

.save-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 29px;
  padding: 0 11px;
  border: 1px solid var(--md-border);
  border-radius: 7px;
  background: var(--md-surface);
  color: var(--el-text-color-secondary);
  font-size: 11px;
  cursor: pointer;
  transition: background 0.14s, color 0.14s, border-color 0.14s;
}

.save-action:hover:not(:disabled) { border-color: var(--el-color-primary-light-5); color: var(--el-color-primary); }
.save-action.dirty { border-color: var(--el-color-primary-light-5); background: var(--el-color-primary-light-9); color: var(--el-color-primary); }
.save-action:disabled { opacity: 0.4; cursor: default; }

@media (max-width: 980px) {
  .save-label { display: none; }
  .save-action { width: 30px; padding: 0; }
  .view-button { padding: 0 7px; }
}

@media (max-width: 720px) {
  .view-switch { display: none; }
}
</style>
