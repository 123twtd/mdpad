<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { settings, tabs } from '../store'
import AppIcon from './AppIcon.vue'
import type { AppIconVariant, WindowState } from '../../../shared/types'

/** 标题栏品牌标识：跟随设置中选择的程序图标，底色与字形保持一致 */
const ICON_LOOKS: Record<AppIconVariant, { bg: string; fg: string; glyph: string; font: string; fontSize: string }> = {
  a: { bg: 'linear-gradient(180deg, #3c4763, #1a2038)', fg: '#ffffff', glyph: 'M', font: "'Segoe UI', 'Microsoft YaHei', sans-serif", fontSize: '14px' },
  b: { bg: 'linear-gradient(180deg, #3c4763, #1a2038)', fg: '#ffffff', glyph: 'M↓', font: "'Segoe UI', 'Microsoft YaHei', sans-serif", fontSize: '11px' },
  c: { bg: 'linear-gradient(180deg, #fbfbfd, #e8eaf0)', fg: '#24262c', glyph: 'M', font: "'Segoe UI', 'Microsoft YaHei', sans-serif", fontSize: '14px' },
  d: { bg: '#2a2d33', fg: '#ffffff', glyph: 'M', font: "'Arial Black', 'Microsoft YaHei', sans-serif", fontSize: '11px' },
  e: { bg: 'linear-gradient(180deg, #f7f4ed, #eae4d7)', fg: '#2b2721', glyph: 'M', font: 'Georgia, "Times New Roman", serif', fontSize: '14px' },
  f: { bg: '#1d2330', fg: '#ffffff', glyph: 'M>', font: "Consolas, 'Cascadia Code', monospace", fontSize: '11px' }
}

const iconLook = computed(() => ICON_LOOKS[settings.value.appIcon] ?? ICON_LOOKS.e)

/** 应用标题栏：品牌、文件入口与窗口控制；文档操作放在工作区工具栏。 */
defineProps<{
  sidebarVisible: boolean
  floatingPanelOpen: boolean
}>()

const emit = defineEmits<{
  'toggle-sidebar': []
  'toggle-floating-panel': []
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
  'open-feature-guide': []
  'open-onboarding': []
}>()

const hasTabs = computed(() => tabs.value.length > 0)
const moreOpen = ref(false)
const moreRoot = ref<HTMLElement | null>(null)
const moreMenuRef = ref<HTMLElement | null>(null)
const moreButtonRef = ref<HTMLButtonElement | null>(null)

function enabledMenuItems(): HTMLButtonElement[] {
  if (!moreMenuRef.value) return []
  return Array.from(moreMenuRef.value.querySelectorAll<HTMLButtonElement>('.more-item:not(:disabled)'))
}

function openMoreMenu(): void {
  moreOpen.value = true
  void nextTick(() => enabledMenuItems()[0]?.focus())
}

function closeMoreMenu(refocus = false): void {
  moreOpen.value = false
  if (refocus) moreButtonRef.value?.focus()
}

/** 标准菜单键盘行为：↑/↓ 循环、Home/End 跳首尾、Esc 关闭并回焦按钮 */
function onMoreMenuKeydown(e: KeyboardEvent): void {
  const items = enabledMenuItems()
  if (items.length === 0) return
  const index = items.indexOf(document.activeElement as HTMLButtonElement)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    items[(index + 1) % items.length].focus()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    items[(index - 1 + items.length) % items.length].focus()
  } else if (e.key === 'Home') {
    e.preventDefault()
    items[0].focus()
  } else if (e.key === 'End') {
    e.preventDefault()
    items[items.length - 1].focus()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closeMoreMenu(true)
  } else if (e.key === 'Tab') {
    closeMoreMenu()
  }
}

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
    | 'open-feature-guide'
    | 'open-onboarding'
): void {
  closeMoreMenu()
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
    case 'open-feature-guide':
      emit('open-feature-guide')
      break
    case 'open-onboarding':
      emit('open-onboarding')
      break
  }
}

function onDocumentClick(event: MouseEvent): void {
  if (!moreRoot.value?.contains(event.target as Node)) closeMoreMenu()
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeMoreMenu()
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
      <span
        class="app-logo"
        :style="{ background: iconLook.bg, color: iconLook.fg, fontFamily: iconLook.font, fontSize: iconLook.fontSize }"
        aria-hidden="true"
      >{{ iconLook.glyph }}</span>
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

    <nav class="tb-menus" aria-label="应用菜单">
      <button class="tb-menu-trigger tb-settings-button" type="button" title="设置" @click="runAction('open-settings')">
        <AppIcon name="settings" :size="15" />
        <span>设置</span>
      </button>

      <div class="tb-menu">
        <button class="tb-menu-trigger" type="button" title="帮助（悬停展开）" aria-haspopup="menu">
          <AppIcon name="help" :size="15" />
          <span>帮助</span>
        </button>
        <div class="tb-menu-panel" role="menu">
          <button class="tb-menu-item" role="menuitem" @click="runAction('open-feature-guide')">
            <AppIcon name="help" :size="14" /><span>功能导引</span>
          </button>
          <button class="tb-menu-item" role="menuitem" @click="runAction('open-guide')">
            <AppIcon name="markdown" :size="14" /><span>Markdown 语法指南</span><kbd>F2</kbd>
          </button>
          <button class="tb-menu-item" role="menuitem" @click="runAction('open-onboarding')">
            <AppIcon name="spark" :size="14" /><span>首次快速导引</span>
          </button>
          <button class="tb-menu-item" role="menuitem" @click="runAction('open-shortcuts')">
            <AppIcon name="keyboard" :size="14" /><span>键盘快捷键</span><kbd>F1</kbd>
          </button>
        </div>
      </div>

      <div class="tb-menu">
        <button class="tb-menu-trigger" type="button" title="导出（悬停展开）" aria-haspopup="menu">
          <AppIcon name="download" :size="15" />
          <span>导出</span>
        </button>
        <div class="tb-menu-panel" role="menu">
          <button class="tb-menu-item" :disabled="!hasTabs" role="menuitem" @click="runAction('export-markdown')">
            <AppIcon name="markdown" :size="14" /><span>Markdown</span><small>单文件</small>
          </button>
          <button class="tb-menu-item" :disabled="!hasTabs" role="menuitem" @click="runAction('export-bundle')">
            <AppIcon name="folder" :size="14" /><span>资料包</span><small>ZIP</small>
          </button>
          <button class="tb-menu-item" :disabled="!hasTabs" role="menuitem" @click="runAction('export-html')">
            <AppIcon name="external" :size="14" /><span>HTML</span><small>单文件</small>
          </button>
        </div>
      </div>
    </nav>

    <button
      class="more-button component-toggle"
      :class="{ active: floatingPanelOpen }"
      type="button"
      :aria-pressed="floatingPanelOpen"
      :title="floatingPanelOpen ? '关闭悬浮组件' : '打开悬浮组件'"
      @click="emit('toggle-floating-panel')"
    >
      <AppIcon name="layers" :size="16" />
    </button>

    <div ref="moreRoot" class="more-wrap">
      <button
        ref="moreButtonRef"
        class="more-button"
        :class="{ active: moreOpen }"
        title="文件操作"
        aria-label="文件操作"
        aria-haspopup="menu"
        :aria-expanded="moreOpen"
        @click.stop="moreOpen ? closeMoreMenu() : openMoreMenu()"
        @keydown.down.prevent="openMoreMenu()"
      >
        <AppIcon name="more" :size="17" />
      </button>
      <div
        v-if="moreOpen"
        ref="moreMenuRef"
        class="more-menu"
        role="menu"
        @click.stop
        @keydown="onMoreMenuKeydown"
      >
        <button class="more-item" :disabled="!hasTabs" role="menuitem" @click="runAction('save-as')">
          <AppIcon name="save-as" :size="14" /><span>另存为</span><kbd>Ctrl+Shift+S</kbd>
        </button>
        <button class="more-item" :disabled="!hasTabs" role="menuitem" @click="runAction('insert-image')">
          <AppIcon name="image" :size="14" /><span>插入图片</span>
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
  position: relative;
  z-index: 40;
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
  /* 品牌标识独立于界面强调色：底色与字形跟随「设置 → 外观 → 程序图标」 */
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0;
  user-select: none;
  box-shadow: inset 0 0 0 1px rgba(127, 127, 127, 0.14);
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

/* ---------- 右侧图标菜单：与“新建 / 打开”同一行，悬停展开 ---------- */
.tb-menus {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
  margin-right: 4px;
  -webkit-app-region: no-drag;
}
.tb-menu { position: relative; }
.tb-menu-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: background 0.14s, color 0.14s, border-color 0.14s;
}
.tb-menu-trigger:hover,
.tb-menu:focus-within .tb-menu-trigger {
  border-color: var(--md-border);
  background: var(--md-hover);
  color: var(--el-text-color-primary);
}
.tb-menu-panel {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: 1000;
  width: 222px;
  padding: 5px;
  border: 1px solid var(--md-border);
  border-radius: 10px;
  background: var(--md-surface);
  box-shadow: var(--md-shadow);
  opacity: 0;
  visibility: hidden;
  transform: translateY(-3px);
  transition: opacity 0.12s, transform 0.12s, visibility 0.12s;
  pointer-events: none;
}
.tb-menu:hover .tb-menu-panel,
.tb-menu:focus-within .tb-menu-panel {
  opacity: 1;
  visibility: visible;
  transform: translateY(0);
  pointer-events: auto;
}
.tb-menu-item {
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
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.tb-menu-item > span { flex: 1; }
.tb-menu-item:hover { background: var(--md-hover); color: var(--el-text-color-primary); }
.tb-menu-item:disabled { opacity: 0.38; cursor: default; }
.tb-menu-item:disabled:hover { background: transparent; }
.tb-menu-item kbd {
  color: var(--el-text-color-placeholder);
  font-family: inherit;
  font-size: 10px;
}
.tb-menu-item small {
  color: var(--el-text-color-placeholder);
  font-size: 10px;
}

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
  .tb-menu-trigger span { display: none; }
  .tb-menu-trigger { width: 30px; padding: 0; justify-content: center; }
}

@media (max-width: 640px) {
  .title-bar { padding-left: 10px; }
  .tb-brand { min-width: auto; }
  .file-action { width: 32px; padding: 0; }
  .file-action span { display: none; }
}
</style>
