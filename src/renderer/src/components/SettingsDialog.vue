<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { settings, updateSettings, historyList, loadHistory, loadSettings } from '../store'
import AppIcon from './AppIcon.vue'

/**
 * 设置面板：所有修改即时生效并持久化到 %APPDATA%/MdPad/settings.json
 * 分组：外观 / 编辑器 / 行为 / 历史记录 / 关于
 */

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'clear-history': []
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

const activeGroup = ref<'appearance' | 'editor' | 'behavior' | 'history' | 'about'>('appearance')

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
  { label: "Cascadia Code（推荐）", value: "'Cascadia Code', 'Consolas', monospace" },
  { label: 'Consolas', value: "'Consolas', monospace" },
  { label: 'JetBrains Mono', value: "'JetBrains Mono', 'Consolas', monospace" },
  { label: 'Fira Code', value: "'Fira Code', 'Consolas', monospace" },
  { label: '等线 DengXian', value: "'DengXian', 'Microsoft YaHei', monospace" }
]

const missingCount = computed(() => historyList.value.filter((e) => !e.exists).length)

async function openDataDir(): Promise<void> {
  await window.mdpad.shell.openPath(dataDir.value)
}

async function resetSettings(): Promise<void> {
  await ElMessageBox.confirm('确定要恢复所有设置为默认值吗？', '恢复默认设置', {
    confirmButtonText: '恢复默认',
    cancelButtonText: '取消',
    type: 'warning'
  })
  await updateSettings({
    theme: 'system',
    defaultViewMode: 'edit',
    fontSize: 14,
    fontFamily: "'Cascadia Code', 'Consolas', monospace",
    tabSize: 2,
    wordWrap: true,
    showLineNumbers: true,
    sidebarVisible: true,
    sidebarWidth: 280,
    sidebarTab: 'history',
    confirmOnClose: true,
    autoSave: false,
    autoSaveDelay: 2000,
    restoreLastSession: true,
    maxHistoryItems: 200
  })
  await loadSettings()
  ElMessage.success('已恢复默认设置')
}

async function refreshHistory(): Promise<void> {
  await loadHistory()
}
</script>

<template>
  <el-dialog
    v-model="visible"
    title="设置"
    width="620px"
    :close-on-click-modal="false"
    class="settings-dialog"
  >
    <div class="settings-body">
      <!-- 左侧分组导航 -->
      <div class="settings-nav">
        <div class="nav-item" :class="{ active: activeGroup === 'appearance' }" @click="activeGroup = 'appearance'">
          <AppIcon name="sun" :size="15" /><span>外观</span>
        </div>
        <div class="nav-item" :class="{ active: activeGroup === 'editor' }" @click="activeGroup = 'editor'">
          <AppIcon name="pencil" :size="15" /><span>编辑器</span>
        </div>
        <div class="nav-item" :class="{ active: activeGroup === 'behavior' }" @click="activeGroup = 'behavior'">
          <AppIcon name="settings" :size="15" /><span>行为</span>
        </div>
        <div class="nav-item" :class="{ active: activeGroup === 'history' }" @click="activeGroup = 'history'">
          <AppIcon name="clock" :size="15" /><span>历史记录</span>
        </div>
        <div class="nav-item" :class="{ active: activeGroup === 'about' }" @click="activeGroup = 'about'">
          <AppIcon name="help" :size="15" /><span>关于</span>
        </div>
      </div>

      <!-- 右侧设置项 -->
      <div class="settings-panel">
        <!-- 外观 -->
        <template v-if="activeGroup === 'appearance'">
          <div class="row">
            <div class="row-label"><span>主题</span><span class="row-hint">跟随系统会随 Windows 主题自动切换</span></div>
            <el-radio-group :model-value="settings.theme" size="small" @update:model-value="(v: any) => patch('theme', v)">
              <el-radio-button value="light">浅色</el-radio-button>
              <el-radio-button value="dark">深色</el-radio-button>
              <el-radio-button value="system">跟随系统</el-radio-button>
            </el-radio-group>
          </div>
          <div class="row">
            <div class="row-label"><span>侧边栏</span><span class="row-hint">启动时是否展开侧边栏</span></div>
            <el-switch :model-value="settings.sidebarVisible" @update:model-value="(v: any) => patch('sidebarVisible', !!v)" />
          </div>
          <div class="row">
            <div class="row-label"><span>默认页签</span><span class="row-hint">侧边栏启动时显示的页签</span></div>
            <el-radio-group :model-value="settings.sidebarTab" size="small" @update:model-value="(v: any) => patch('sidebarTab', v)">
              <el-radio-button value="history">历史记录</el-radio-button>
              <el-radio-button value="category">分类管理</el-radio-button>
            </el-radio-group>
          </div>
          <div class="row">
            <div class="row-label"><span>侧边栏宽度</span><span class="row-hint">当前 {{ settings.sidebarWidth }} px（也可直接拖拽边缘调整）</span></div>
            <el-slider
              :model-value="settings.sidebarWidth"
              :min="200"
              :max="420"
              :step="10"
              size="small"
              style="width: 180px"
              @update:model-value="(v: any) => patch('sidebarWidth', Number(v))"
            />
          </div>
        </template>

        <!-- 编辑器 -->
        <template v-else-if="activeGroup === 'editor'">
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
          <div class="row">
            <div class="row-label"><span>启动时恢复上次会话</span><span class="row-hint">重新打开上次关闭时正在编辑的文件</span></div>
            <el-switch :model-value="settings.restoreLastSession" @update:model-value="(v: any) => patch('restoreLastSession', !!v)" />
          </div>
        </template>

        <!-- 历史记录 -->
        <template v-else-if="activeGroup === 'history'">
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
            <div class="row-label"><span>失效记录</span><span class="row-hint">指向已被删除或移动文件的记录</span></div>
            <el-button size="small" :disabled="missingCount === 0" @click="refreshHistory">
              重新检测（{{ missingCount }}）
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
  min-height: 320px;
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
  gap: 8px;
  padding: 8px 10px;
  font-size: 13px;
  color: var(--el-text-color-regular);
  border-radius: 4px;
  cursor: pointer;
  transition: all 0.12s;
}

.nav-item:hover {
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
}

.nav-item.active {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-weight: 500;
}

.settings-panel {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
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
</style>
