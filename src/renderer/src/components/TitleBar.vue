<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { tabs } from '../store'
import AppIcon from './AppIcon.vue'
import type { WindowState } from '../../../shared/types'

/** 应用标题栏：品牌、文件入口与窗口控制；文档操作放在工作区工具栏。 */
defineProps<{
  sidebarVisible: boolean
}>()

const emit = defineEmits<{
  'toggle-sidebar': []
  'new-file': []
  'open-file': []
  'save-as': []
  'insert-image': []
  'export-markdown': []
  'export-bundle': []
  'export-html': []
  'open-settings': []
  'open-shortcuts': []
  'open-guide': []
}>()

const hasTabs = computed(() => tabs.value.length > 0)
const moreOpen = ref(false)
const moreRoot = ref<HTMLElement | null>(null)

function runAction(
  action:
    | 'save-as'
    | 'insert-image'
    | 'export-markdown'
    | 'export-bundle'
    | 'export-html'
    | 'open-settings'
    | 'open-shortcuts'
    | 'open-guide'
): void {
  moreOpen.value = false
  switch (action) {
    case 'save-as':
      emit('save-as')
      break
    case 'insert-image':
      emit('insert-image')
      break
    case 'export-markdown':
      emit('export-markdown')
      break
    case 'export-bundle':
      emit('export-bundle')
      break
    case 'export-html':
      emit('export-html')
      break
    case 'open-settings':
      emit('open-settings')
      break
    case 'open-shortcuts':
      emit('open-shortcuts')
      break
    case 'open-guide':
      emit('open-guide')
      break
  }
}

function onDocumentClick(event: MouseEvent): void {
  if (!moreRoot.value?.contains(event.target as Node)) moreOpen.value = false
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') moreOpen.value = false
}

/* ---------- 窗口控制 ---------- */
const isMaximized = ref(false)
let unsubState: (() => void) | null = null

onMounted(() => {
  unsubState = window.mdpad.window.onStateChange((state: WindowState) => {
    isMaximized.value = state.isMaximized
  })
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onDocumentKeydown)
})

onUnmounted(() => {
  unsubState?.()
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onDocumentKeydown)
})

function minimize(): void {
  void window.mdpad.window.minimize()
}

function toggleMaximize(): void {
  void window.mdpad.window.toggleMaximize()
}

function closeWindow(): void {
  void window.mdpad.window.close()
}
</script>

<template>
  <header class="title-bar">
    <div class="tb-drag tb-brand" @dblclick="toggleMaximize">
      <span class="app-logo"><AppIcon name="markdown" :size="17" :stroke-width="1.7" /></span>
      <span class="brand-copy">
        <strong>MdPad</strong>
        <span>Markdown 工作区</span>
      </span>
    </div>

    <span class="tb-divider" aria-hidden="true"></span>

    <button
      class="sidebar-toggle"
      :class="{ active: sidebarVisible }"
      type="button"
      :aria-pressed="sidebarVisible"
      :title="sidebarVisible ? '隐藏侧栏 (Ctrl+\\)' : '显示侧栏 (Ctrl+\\)'"
      @click="emit('toggle-sidebar')"
    >
      <AppIcon name="panel-left" :size="15" />
    </button>

    <nav class="file-actions" aria-label="文件操作">
      <button class="file-action" @click="emit('new-file')" title="新建文件 (Ctrl+N)">
        <AppIcon name="file-plus" :size="15" />
        <span>新建</span>
      </button>
      <button class="file-action" @click="emit('open-file')" title="打开文件 (Ctrl+O)">
        <AppIcon name="folder-open" :size="15" />
        <span>打开</span>
      </button>
    </nav>

    <div class="tb-drag tb-spacer" @dblclick="toggleMaximize"></div>

    <div ref="moreRoot" class="more-wrap">
      <button
        class="more-button"
        :class="{ active: moreOpen }"
        title="更多操作"
        aria-label="更多操作"
        aria-haspopup="menu"
        :aria-expanded="moreOpen"
        @click.stop="moreOpen = !moreOpen"
      >
        <AppIcon name="more" :size="17" />
      </button>
      <div v-if="moreOpen" class="more-menu" role="menu" @click.stop>
        <button class="more-item" :disabled="!hasTabs" role="menuitem" @click="runAction('save-as')">
          <AppIcon name="save-as" :size="14" /><span>另存为</span><kbd>Ctrl+Shift+S</kbd>
        </button>
        <div class="more-divider"></div>
        <button class="more-item" :disabled="!hasTabs" role="menuitem" @click="runAction('export-markdown')">
          <AppIcon name="markdown" :size="14" /><span>导出 Markdown</span><small>单文件</small>
        </button>
        <button class="more-item" :disabled="!hasTabs" role="menuitem" @click="runAction('export-bundle')">
          <AppIcon name="folder" :size="14" /><span>导出资料包</span><small>ZIP</small>
        </button>
        <button class="more-item" :disabled="!hasTabs" role="menuitem" @click="runAction('export-html')">
          <AppIcon name="external" :size="14" /><span>导出 HTML</span><small>单文件</small>
        </button>
        <button class="more-item" :disabled="!hasTabs" role="menuitem" @click="runAction('insert-image')">
          <AppIcon name="image" :size="14" /><span>插入图片</span>
        </button>
        <div class="more-divider"></div>
        <button class="more-item" role="menuitem" @click="runAction('open-settings')">
          <AppIcon name="settings" :size="14" /><span>偏好设置</span><kbd>Ctrl+,</kbd>
        </button>
        <button class="more-item" role="menuitem" @click="runAction('open-guide')">
          <AppIcon name="help" :size="14" /><span>Markdown 语法指南</span><kbd>F2</kbd>
        </button>
        <button class="more-item" role="menuitem" @click="runAction('open-shortcuts')">
          <AppIcon name="keyboard" :size="14" /><span>键盘快捷键</span><kbd>F1</kbd>
        </button>
      </div>
    </div>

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
  </header>
</template>

<style scoped>
.title-bar {
  display: flex;
  align-items: center;
  height: 48px;
  padding-left: 10px;
  background: var(--md-chrome-bg);
  border-bottom: 1px solid var(--md-border);
  -webkit-app-region: no-drag;
  user-select: none;
  flex-shrink: 0;
}

.sidebar-toggle {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-placeholder);
  cursor: pointer;
  transition: background 0.14s, color 0.14s, border-color 0.14s;
}

.sidebar-toggle:hover {
  background: var(--md-hover);
  border-color: var(--md-border);
  color: var(--el-text-color-primary);
}

.sidebar-toggle.active {
  background: transparent;
  border-color: transparent;
  color: var(--el-color-primary);
}

.sidebar-toggle.active::after {
  content: '';
  position: absolute;
  bottom: 4px;
  left: 50%;
  width: 10px;
  height: 2px;
  border-radius: 2px;
  transform: translateX(-50%);
  background: var(--el-color-primary);
  opacity: 0.7;
}

.tb-divider {
  width: 1px;
  height: 18px;
  margin: 0 12px 0 7px;
  flex-shrink: 0;
  background: var(--md-border);
}

.tb-drag { -webkit-app-region: drag; }

.tb-brand {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 170px;
  flex-shrink: 0;
}

.app-logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 27px;
  height: 27px;
  border-radius: 8px;
  background: var(--el-color-primary);
  color: #fff;
}

.brand-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  white-space: nowrap;
}

.brand-copy strong {
  color: var(--el-text-color-primary);
  font-size: 14px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.brand-copy span {
  color: var(--el-text-color-placeholder);
  font-size: 10px;
  letter-spacing: 0.02em;
}

.file-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: 18px;
}

.file-action,
.more-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.14s, color 0.14s, border-color 0.14s;
}

.file-action { padding: 0 10px; }
.file-action:hover,
.more-button:hover,
.more-button.active {
  background: var(--md-hover);
  border-color: var(--md-border);
  color: var(--el-text-color-primary);
}

.tb-spacer { flex: 1; min-width: 16px; height: 100%; }

.more-wrap {
  position: relative;
  margin-right: 8px;
}

.more-button { width: 32px; padding: 0; }

.more-menu {
  position: absolute;
  top: 37px;
  right: 0;
  z-index: 1000;
  width: 238px;
  padding: 5px;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-surface);
  box-shadow: var(--md-shadow);
}

.more-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: 32px;
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-regular);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.more-item > span { flex: 1; }
.more-item:hover { background: var(--md-hover); color: var(--el-text-color-primary); }
.more-item:disabled { opacity: 0.38; cursor: default; }
.more-item:disabled:hover { background: transparent; }

.more-item kbd {
  color: var(--el-text-color-placeholder);
  font-family: inherit;
  font-size: 10px;
}

.more-item small {
  color: var(--el-text-color-placeholder);
  font-size: 10px;
}

.more-divider {
  height: 1px;
  margin: 5px 7px;
  background: var(--md-border);
}

.window-controls {
  display: flex;
  align-items: stretch;
  align-self: stretch;
  flex-shrink: 0;
}

.win-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--el-text-color-secondary);
  transition: background 0.12s, color 0.12s;
}

.win-btn:hover { background: var(--md-hover); color: var(--el-text-color-primary); }
.win-btn.close:hover { background: #e81123; color: #fff; }

@media (max-width: 900px) {
  .brand-copy span { display: none; }
  .tb-brand { min-width: 100px; }
  .file-actions { margin-left: 8px; }
}

@media (max-width: 640px) {
  .title-bar { padding-left: 10px; }
  .tb-brand { min-width: auto; }
  .file-action { width: 32px; padding: 0; }
  .file-action span { display: none; }
}
</style>
