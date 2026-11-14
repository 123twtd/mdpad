<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { settings, updateSettings, historyList, loadHistory, resetAppSettings } from '../store'
import AppIcon from './AppIcon.vue'
import type { StartupAnimationVariant } from '../../../shared/types'

/**
 * 设置面板：所有修改即时生效并持久化到 %APPDATA%/MdPad/settings.json
 * 分组：外观 / 启动 / 编辑器 / 行为 / 历史记录 / 关于
 */

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'clear-history': []
  'preview-startup': [variant: StartupAnimationVariant]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

const activeGroup = ref<'appearance' | 'startup' | 'editor' | 'behavior' | 'history' | 'about'>('appearance')

const dataDir = ref('')
const appVersion = ref('')

watch(visible, async (v) => {
  if (v) {
    dataDir.value = await window.mdpad.app.getDataDir()
    appVersion.value = await window.mdpad.app.getVersion()
  }
})

/* ---------- 即时写入 ---------- */

function patch<K extends keyof typeof settings.value>(key: K, value: (typeof settings.value)[K]): void {
  void updateSettings({ [key]: value } as never)
}

const FONT_OPTIONS = [
  { label: "Cascadia Code（推荐）", value: "'Cascadia Code', 'Consolas', 'Microsoft YaHei', monospace" },
  { label: 'Consolas', value: "'Consolas', 'Microsoft YaHei', monospace" },
  { label: 'JetBrains Mono', value: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei', monospace" },
  { label: 'Fira Code', value: "'Fira Code', 'Consolas', 'Microsoft YaHei', monospace" },
  { label: '等线 DengXian', value: "'DengXian', 'Microsoft YaHei', monospace" }
]

const STARTUP_VARIANTS = [
  { value: 'signature', name: '品牌仪式', description: '深色品牌页，过渡到浅色系统状态' },
  { value: 'focus', name: '深色专注', description: '全程深色，轻量状态与环形动效' }
] as const

const missingCount = computed(() => historyList.value.filter((e) => !e.exists && !e.pinned).length)
const pinnedMissingCount = computed(() => historyList.value.filter((e) => !e.exists && e.pinned).length)

async function openDataDir(): Promise<void> {
  await window.mdpad.shell.openPath(dataDir.value)
}

async function resetSettings(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定要恢复所有界面设置为默认值吗？会话、历史与分类不会被清除。', '恢复默认设置', {
      confirmButtonText: '恢复默认',
      cancelButtonText: '取消',
      type: 'warning'
    })
  } catch {
    return
  }
  await resetAppSettings()
  ElMessage.success('已恢复默认设置')
}

async function purgeMissing(): Promise<void> {
  const removable = historyList.value.filter((e) => !e.exists && !e.pinned)
  if (removable.length === 0) return
  try {
    await ElMessageBox.confirm(
      `将移除 ${removable.length} 条失效记录${pinnedMissingCount.value ? `；${pinnedMissingCount.value} 条已固定的失效记录会保留` : ''}。`,
      '清理失效记录',
      { confirmButtonText: '清理', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }
  // 与历史面板一致：串行删除，避免并发读改写 history.json
  for (const entry of removable) {
    await window.mdpad.history.remove(entry.filePath)
  }
  await loadHistory()
  ElMessage.success(`已清理 ${removable.length} 条失效记录`)
}
</script>

<template>
  <el-dialog
    v-model="visible"
    title="设置"
    width="760px"
    :close-on-click-modal="false"
    class="settings-dialog"
  >
    <div class="settings-body">
      <!-- 左侧分组导航 -->
      <div class="settings-nav" aria-label="设置分组">
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'appearance' }" @click="activeGroup = 'appearance'">
          <AppIcon name="sun" :size="15" /><span>外观</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'startup' }" @click="activeGroup = 'startup'">
          <AppIcon name="monitor" :size="15" /><span>启动</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'editor' }" @click="activeGroup = 'editor'">
          <AppIcon name="pencil" :size="15" /><span>编辑器</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'behavior' }" @click="activeGroup = 'behavior'">
          <AppIcon name="settings" :size="15" /><span>行为</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'history' }" @click="activeGroup = 'history'">
          <AppIcon name="clock" :size="15" /><span>历史记录</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: activeGroup === 'about' }" @click="activeGroup = 'about'">
          <AppIcon name="help" :size="15" /><span>关于</span>
        </button>
      </div>

      <!-- 右侧设置项 -->
      <div class="settings-panel">
        <!-- 外观 -->
        <template v-if="activeGroup === 'appearance'">
          <div class="panel-heading"><strong>外观</strong><span>工作台主题与侧栏布局</span></div>
          <div class="row">
            <div class="row-label"><span>主题</span><span class="row-hint">跟随系统会随 Windows 主题自动切换</span></div>
            <el-radio-group :model-value="settings.theme" size="small" @update:model-value="(v: any) => patch('theme', v)">
              <el-radio-button value="light">浅色</el-radio-button>
              <el-radio-button value="dark">深色</el-radio-button>
              <el-radio-button value="system">跟随系统</el-radio-button>
            </el-radio-group>
          </div>
          <div class="row">
            <div class="row-label"><span>侧边栏</span><span class="row-hint">控制侧边栏当前是否显示，并记住折叠状态</span></div>
            <el-switch :model-value="settings.sidebarVisible" @update:model-value="(v: any) => patch('sidebarVisible', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>历史记录抽屉</span><span class="row-hint">固定在侧栏底部，可随时收起，也可拖动分隔条调整高度</span></div>
            <el-switch :model-value="settings.sidebarHistoryOpen" @update:model-value="(v: any) => patch('sidebarHistoryOpen', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>侧边栏宽度</span><span class="row-hint">当前 {{ settings.sidebarWidth }} px（也可直接拖拽边缘调整）</span></div>
            <el-slider
              :model-value="settings.sidebarWidth"
              :min="240"
              :max="420"
              :step="10"
              size="small"
              style="width: 180px"
              @update:model-value="(v: any) => patch('sidebarWidth', Number(v))"
            />
          </div>
          <div class="row">
            <div class="row-label"><span>未分类区域高度</span><span class="row-hint">当前 {{ settings.categoryUncategorizedHeight }} px（也可拖拽分类管理中的分隔条）</span></div>
            <el-slider
              :model-value="settings.categoryUncategorizedHeight"
              :min="120"
              :max="420"
              :step="10"
              size="small"
              style="width: 180px"
              @update:model-value="(v: any) => patch('categoryUncategorizedHeight', Number(v))"
            />
          </div>
        </template>
        <template v-else-if="activeGroup === 'startup'">
          <div class="panel-heading"><strong>启动</strong><span>开屏动画与上次会话</span></div>
          <div class="row">
            <div class="row-label"><span>开屏动画</span><span class="row-hint">完整约 9 秒；可在卡片右侧预览，Esc 或关闭按钮退出</span></div>
            <el-switch :model-value="settings.startupAnimationEnabled" @update:model-value="(v: any) => patch('startupAnimationEnabled', !!v)" />
          </div>
          <div class="startup-options" :class="{ disabled: !settings.startupAnimationEnabled }">
            <div
              v-for="variant in STARTUP_VARIANTS"
              :key="variant.value"
              class="startup-option"
              :class="{ active: settings.startupAnimationVariant === variant.value }"
              role="button"
              :tabindex="settings.startupAnimationEnabled ? 0 : -1"
              :aria-pressed="settings.startupAnimationVariant === variant.value"
              :aria-disabled="!settings.startupAnimationEnabled"
              @click="settings.startupAnimationEnabled && patch('startupAnimationVariant', variant.value)"
              @keydown.enter.self.prevent="settings.startupAnimationEnabled && patch('startupAnimationVariant', variant.value)"
              @keydown.space.self.prevent="settings.startupAnimationEnabled && patch('startupAnimationVariant', variant.value)"
            >
              <span class="option-preview" :class="variant.value"><span class="option-mark">M<span>D</span></span></span>
              <span class="option-copy"><strong>{{ variant.name }}</strong><small>{{ variant.description }}</small></span>
              <button
                class="option-play"
                type="button"
                :disabled="!settings.startupAnimationEnabled"
                :title="`预览${variant.name}开屏动画`"
                @click.stop="emit('preview-startup', variant.value)"
              >
                <AppIcon name="eye" :size="13" />
                <span>预览</span>
              </button>
            </div>
          </div>
          <div class="row">
            <div class="row-label"><span>恢复上次会话</span><span class="row-hint">启动时重新打开上次关闭前的文件与标签</span></div>
            <el-switch :model-value="settings.restoreLastSession" @update:model-value="(v: any) => patch('restoreLastSession', !!v)" />
          </div>
        </template>

        <!-- 编辑器 -->
        <template v-else-if="activeGroup === 'editor'">
          <div class="panel-heading"><strong>编辑器</strong><span>输入、阅读与 Markdown 预览</span></div>
          <div class="row">
            <div class="row-label"><span>字号</span><span class="row-hint">当前 {{ settings.fontSize }} px</span></div>
            <el-slider
              :model-value="settings.fontSize"
              :min="10"
              :max="28"
              :step="1"
              size="small"
              style="width: 180px"
              @update:model-value="(v: any) => patch('fontSize', Number(v))"
            />
          </div>
          <div class="row">
            <div class="row-label"><span>字体</span><span class="row-hint">编辑区使用的等宽字体</span></div>
            <el-select
              :model-value="settings.fontFamily"
              size="small"
              style="width: 220px"
              @update:model-value="(v: any) => patch('fontFamily', String(v))"
            >
              <el-option v-for="f in FONT_OPTIONS" :key="f.value" :label="f.label" :value="f.value" />
            </el-select>
          </div>
          <div class="row">
            <div class="row-label"><span>缩进宽度</span><span class="row-hint">Tab 对应的空格数</span></div>
            <el-radio-group :model-value="settings.tabSize" size="small" @update:model-value="(v: any) => patch('tabSize', Number(v))">
              <el-radio-button :value="2">2</el-radio-button>
              <el-radio-button :value="4">4</el-radio-button>
              <el-radio-button :value="8">8</el-radio-button>
            </el-radio-group>
          </div>
          <div class="row">
            <div class="row-label"><span>自动换行</span><span class="row-hint">长行是否在编辑区内折行显示</span></div>
            <el-switch :model-value="settings.wordWrap" @update:model-value="(v: any) => patch('wordWrap', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>显示行号</span><span class="row-hint">编辑区左侧的行号槽</span></div>
            <el-switch :model-value="settings.showLineNumbers" @update:model-value="(v: any) => patch('showLineNumbers', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>粘贴图片最大宽度</span><span class="row-hint">超过后等比降采样再内嵌；图片以 Base64 写入 .md，单文件即可携带</span></div>
            <el-select
              :model-value="settings.imageMaxWidth"
              size="small"
              style="width: 140px"
              @update:model-value="(v: any) => patch('imageMaxWidth', Number(v))"
            >
              <el-option :value="0" label="原始尺寸" />
              <el-option :value="1280" label="1280 px" />
              <el-option :value="1600" label="1600 px" />
              <el-option :value="2000" label="2000 px" />
            </el-select>
          </div>
          <div class="row">
            <div class="row-label"><span>默认视图模式</span><span class="row-hint">新建 / 打开文件时的初始视图</span></div>
            <el-radio-group :model-value="settings.defaultViewMode" size="small" @update:model-value="(v: any) => patch('defaultViewMode', v)">
              <el-radio-button value="edit">编辑</el-radio-button>
              <el-radio-button value="preview">预览</el-radio-button>
              <el-radio-button value="split">分栏</el-radio-button>
            </el-radio-group>
          </div>
        </template>

        <!-- 行为 -->
        <template v-else-if="activeGroup === 'behavior'">
          <div class="panel-heading"><strong>行为</strong><span>保存、关闭与文件变更处理</span></div>
          <div class="row">
            <div class="row-label"><span>关闭窗口前确认</span><span class="row-hint">存在未保存内容时弹出确认（含 Alt+F4）</span></div>
            <el-switch :model-value="settings.confirmOnClose" @update:model-value="(v: any) => patch('confirmOnClose', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>自动保存</span><span class="row-hint">仅对已保存到磁盘的文件生效，新文件不会自动创建</span></div>
            <el-switch :model-value="settings.autoSave" @update:model-value="(v: any) => patch('autoSave', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>自动保存延迟</span><span class="row-hint">停止输入后多少毫秒写入（{{ (settings.autoSaveDelay / 1000).toFixed(1) }} 秒）</span></div>
            <el-slider
              :model-value="settings.autoSaveDelay"
              :min="500"
              :max="10000"
              :step="500"
              :disabled="!settings.autoSave"
              size="small"
              style="width: 180px"
              @update:model-value="(v: any) => patch('autoSaveDelay', Number(v))"
            />
          </div>
        </template>
        <template v-else-if="activeGroup === 'history'">
          <div class="panel-heading"><strong>历史记录</strong><span>保留数量与失效记录清理</span></div>
          <div class="row">
            <div class="row-label"><span>最大记录数</span><span class="row-hint">超出后自动移除最旧的未固定记录（当前 {{ historyList.length }} 条）</span></div>
            <el-input-number
              :model-value="settings.maxHistoryItems"
              :min="20"
              :max="2000"
              :step="50"
              size="small"
              controls-position="right"
              @update:model-value="(v: any) => patch('maxHistoryItems', Number(v) || 200)"
            />
          </div>
          <div class="row">
            <div class="row-label"><span>失效记录</span><span class="row-hint">指向已被删除或移动文件的记录；固定项不会被清理</span></div>
            <el-button size="small" :disabled="missingCount === 0" @click="purgeMissing">
              清理失效（{{ missingCount }}）
            </el-button>
          </div>
          <div class="row">
            <div class="row-label"><span>清空历史记录</span><span class="row-hint">固定项也会一并清除，此操作不可撤销</span></div>
            <el-button size="small" type="danger" plain @click="emit('clear-history')">清空</el-button>
          </div>
        </template>

        <!-- 关于 -->
        <template v-else>
          <div class="about">
            <div class="about-logo"><AppIcon name="markdown" :size="34" :stroke-width="1.4" /></div>
            <div class="about-name">MdPad</div>
            <div class="about-version">版本 {{ appVersion || '—' }}</div>
            <div class="about-desc">Markdown 管理器与多标签文本编辑器</div>
            <div class="row">
              <div class="row-label"><span>数据目录</span><span class="row-hint">{{ dataDir || '读取中…' }}</span></div>
              <el-button size="small" @click="openDataDir">
                <AppIcon name="external" :size="13" style="margin-right: 4px" />打开
              </el-button>
            </div>
            <div class="row">
              <div class="row-label"><span>恢复默认设置</span><span class="row-hint">不影响已保存的历史记录与分类</span></div>
              <el-button size="small" @click="resetSettings">恢复默认</el-button>
            </div>
          </div>
        </template>
      </div>
    </div>

    <template #footer>
      <span class="footer-hint">所有修改即时生效并自动保存</span>
      <el-button type="primary" @click="visible = false">完成</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.settings-body {
  display: flex;
  gap: 16px;
  min-height: 300px;
  align-items: stretch;
}

:global(.settings-dialog) {
  border-radius: 12px;
  overflow: hidden;
}

:global(.settings-dialog .el-dialog__header) {
  margin: 0;
  padding: 17px 22px 13px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

:global(.settings-dialog .el-dialog__title) {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

:global(.settings-dialog .el-dialog__body) {
  padding: 16px 22px 10px;
}

:global(.settings-dialog .el-dialog__footer) {
  padding: 11px 22px 14px;
  border-top: 1px solid var(--el-border-color-lighter);
}

:global(.settings-dialog .el-dialog__headerbtn) {
  top: 12px;
  right: 14px;
}

.settings-nav {
  width: 132px;
  flex-shrink: 0;
  border-right: 1px solid var(--el-border-color-lighter);
  padding-right: 8px;
}

.nav-item {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 8px;
  padding: 9px 10px;
  border: 0;
  background: transparent;
  text-align: left;
  font: inherit;
  font-size: 13px;
  color: var(--el-text-color-regular);
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.15s, color 0.15s, box-shadow 0.15s;
}

.nav-item:hover {
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
}

.nav-item.active {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-weight: 600;
  box-shadow: inset 3px 0 0 var(--el-color-primary);
}

.settings-panel {
  flex: 1;
  min-width: 0;
  max-height: min(540px, 62vh);
  overflow-y: auto;
  scrollbar-gutter: stable;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-right: 4px;
}

.panel-heading {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.panel-heading strong {
  font-size: 16px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.panel-heading span {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.row-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  font-size: 13px;
  color: var(--el-text-color-primary);
}

.row-hint {
  font-size: 11px;
  color: var(--el-text-color-placeholder);
  line-height: 1.4;
  word-break: break-all;
}

.startup-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.startup-option {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--md-surface);
  color: var(--el-text-color-primary);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
}

.startup-option:focus-visible {
  outline: 2px solid var(--el-color-primary-light-5);
  outline-offset: 1px;
}

.startup-option:hover {
  border-color: var(--el-color-primary-light-5);
}

.startup-option.active {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  box-shadow: 0 0 0 1px var(--el-color-primary-light-7);
}

.startup-options.disabled .startup-option {
  cursor: not-allowed;
  opacity: 0.45;
}

.option-preview {
  display: grid;
  place-items: center;
  width: 52px;
  height: 40px;
  flex: 0 0 52px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 700;
  color: #72c2aa;
}

.option-preview.signature { background: linear-gradient(135deg, #10191b 0 52%, #edf0eb 52% 100%); }
.option-preview.focus { background: #10191b; }
.option-mark {
  display: inline-flex;
  align-items: center;
  padding: 3px 5px;
  border: 1px solid currentColor;
  border-radius: 5px;
  letter-spacing: -0.08em;
}
.option-mark span { color: #72c2aa; }
.option-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.option-copy strong { font-size: 12px; font-weight: 600; }
.option-copy small { color: var(--el-text-color-secondary); font-size: 10px; line-height: 1.4; }

.option-play {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--el-color-primary-light-7);
  border-radius: 6px;
  background: var(--md-surface);
  color: var(--el-color-primary);
  font: inherit;
  font-size: 10px;
  cursor: pointer;
  transition: background 0.14s, border-color 0.14s, color 0.14s;
}

.option-play:hover {
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-5);
}

.option-play:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.about {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding-top: 8px;
}

.about-logo {
  color: var(--el-color-primary);
  margin-bottom: 4px;
}

.about-name {
  font-size: 18px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.about-version,
.about-desc {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.about .row {
  width: 100%;
  margin-top: 10px;
}

.footer-hint {
  float: left;
  font-size: 11px;
  color: var(--el-text-color-placeholder);
  line-height: 32px;
}

@media (max-width: 720px) {
  .settings-nav { width: 108px; }
  .startup-options { grid-template-columns: 1fr; }
  .row { align-items: flex-start; flex-wrap: wrap; }
}
</style>
