<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import type { AppUpdateCheckResult } from '../../../shared/types'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  modelValue: boolean
  state: AppUpdateCheckResult | null
  loading: boolean
  changelog: string
  initialTab?: 'update' | 'log'
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  check: []
  skip: [version: string]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const tab = ref<'update' | 'log'>('update')
const md = new MarkdownIt({ html: false, linkify: true, breaks: true })

watch(
  () => props.modelValue,
  (open) => {
    if (open) tab.value = props.initialTab === 'log' ? 'log' : 'update'
  }
)

const release = computed(() => props.state?.release || null)
const hasUpdate = computed(() => Boolean(props.state?.hasUpdate))
const releaseHtml = computed(() => (release.value?.notes ? md.render(release.value.notes) : ''))
const changelogHtml = computed(() => {
  if (!props.changelog) return '<p class="mdpad-update-muted">正在读取更新日志…</p>'
  const body = props.changelog
    .replace(/^#\s+Changelog\s*(?:\r?\n)+/i, '')
    .split(/\r?\n(?=##\s)/)
    .filter((section) => !/^##\s+未发布/.test(section))
    .join('\n')
  return md.render(body)
})

const publishedLabel = computed(() => {
  const value = release.value?.publishedAt
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
})

const statusText = computed(() => {
  if (props.loading) return '正在连接 GitHub 检查版本…'
  if (!props.state) return '尚未检查'
  if (props.state.error) return `检查失败：${props.state.error}`
  if (props.state.hasUpdate) return `发现新版本 ${props.state.latestVersion || ''}`
  if (!props.state.latestVersion) return 'GitHub 暂无正式 Release'
  return '当前已是最新版本'
})

function openExternal(url: string | undefined): void {
  if (!url) return
  void window.mdpad.shell.openExternal(url)
}

function onBodyClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  const anchor = target?.closest('a')
  if (!anchor) return
  const href = anchor.getAttribute('href') || ''
  if (!/^https?:\/\//i.test(href)) return
  event.preventDefault()
  openExternal(href)
}

function skipVersion(): void {
  const version = props.state?.latestVersion
  if (version) emit('skip', version)
  visible.value = false
}
</script>

<template>
  <el-dialog
    v-model="visible"
    class="update-dialog"
    width="min(680px, 94vw)"
    :close-on-click-modal="false"
    append-to-body
  >
    <template #header>
      <div class="update-dialog-head">
        <div class="update-dialog-mark" :class="{ available: hasUpdate }">
          <AppIcon :name="hasUpdate ? 'download' : 'refresh'" :size="22" :stroke-width="1.7" />
        </div>
        <div class="update-dialog-heading">
          <strong>{{ hasUpdate ? '发现新版本' : '版本与更新' }}</strong>
          <span>{{ statusText }}</span>
        </div>
      </div>
    </template>

    <div class="update-tabs" role="tablist">
      <button type="button" :class="{ active: tab === 'update' }" @click="tab = 'update'">版本更新</button>
      <button type="button" :class="{ active: tab === 'log' }" @click="tab = 'log'">完整更新日志</button>
    </div>

    <div v-if="tab === 'update'" class="update-panel">
      <div class="update-version-card" :class="{ available: hasUpdate, failed: Boolean(state?.error) }">
        <div class="update-version-main">
          <div>
            <span class="update-kicker">当前版本</span>
            <strong>{{ state?.currentVersion || '—' }}</strong>
          </div>
          <AppIcon name="chevron-right" :size="18" class="update-version-arrow" />
          <div>
            <span class="update-kicker">GitHub 最新</span>
            <strong>{{ state?.latestVersion || '—' }}</strong>
          </div>
        </div>
        <p v-if="state?.error" class="update-status is-error">{{ state.error }}</p>
        <p v-else-if="hasUpdate" class="update-status is-available">
          当前版本落后于 GitHub 正式发布版，建议下载安装包更新。
        </p>
        <p v-else class="update-status">已是最新正式版本；本地版本号高于 GitHub 时也不会误报更新。</p>
      </div>

      <div v-if="release" class="update-section">
        <div class="update-section-head">
          <strong>更新内容</strong>
          <span>{{ release.name }}{{ publishedLabel ? ` · ${publishedLabel}` : '' }}</span>
        </div>
        <div class="update-markdown" v-html="releaseHtml" @click="onBodyClick"></div>
      </div>
      <div v-else class="update-empty">
        <strong>没有可展示的 Release</strong>
        <p>仓库还没有正式发布版本，或 GitHub API 暂时不可达。可打开 GitHub 发布页查看标签与构建产物。</p>
      </div>
    </div>

    <div v-else class="update-panel update-log-panel">
      <div class="update-section-head">
        <strong>完整更新日志</strong>
        <span>随安装包附带的 CHANGELOG.md</span>
      </div>
      <div class="update-markdown update-log" v-html="changelogHtml" @click="onBodyClick"></div>
    </div>

    <template #footer>
      <div class="update-footer">
        <button type="button" class="update-link" @click="openExternal('https://github.com/123twtd/mdpad/releases')">
          <AppIcon name="external" :size="13" /> GitHub 发布页
        </button>
        <div class="update-footer-actions">
          <el-button size="small" :loading="loading" @click="emit('check')">检查更新</el-button>
          <el-button v-if="hasUpdate" size="small" text @click="skipVersion">跳过此版本</el-button>
          <el-button v-if="hasUpdate" size="small" type="primary" @click="openExternal(release?.downloadUrl || release?.releaseUrl)">
            {{ release?.downloadUrl ? '下载安装包' : '打开发布页' }}
          </el-button>
          <el-button v-else size="small" type="primary" @click="openExternal(release?.releaseUrl)">
            打开发布页
          </el-button>
          <el-button v-if="tab === 'update'" size="small" text @click="tab = 'log'">查看完整更新日志</el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
:global(.update-dialog) {
  border-radius: 16px;
  overflow: hidden;
}

.update-dialog-head {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.update-dialog-mark {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border: 1px solid var(--md-border);
  border-radius: 12px;
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  flex: 0 0 auto;
}

.update-dialog-mark.available {
  border-color: color-mix(in srgb, var(--el-color-primary) 24%, var(--md-border));
  background: color-mix(in srgb, var(--el-color-primary) 12%, var(--md-surface));
  color: var(--el-color-primary);
}

.update-dialog-heading {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.update-dialog-heading strong {
  font-size: 17px;
  line-height: 1.3;
  color: var(--el-text-color-primary);
}

.update-dialog-heading span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--el-text-color-secondary);
}

.update-tabs {
  display: flex;
  gap: 4px;
  margin: 4px 0 14px;
  border-bottom: 1px solid var(--md-border);
}

.update-tabs button {
  padding: 7px 11px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.update-tabs button.active {
  border-bottom-color: var(--el-color-primary);
  color: var(--el-color-primary);
  font-weight: 600;
}

.update-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 260px;
}

.update-version-card {
  padding: 16px 18px;
  border: 1px solid var(--md-border);
  border-radius: 13px;
  background: var(--md-soft-bg);
}

.update-version-card.available {
  border-color: color-mix(in srgb, var(--el-color-primary) 28%, var(--md-border));
  background: color-mix(in srgb, var(--el-color-primary) 7%, var(--md-surface));
}

.update-version-card.failed {
  border-color: color-mix(in srgb, var(--el-color-danger) 32%, var(--md-border));
  background: color-mix(in srgb, var(--el-color-danger) 6%, var(--md-surface));
}

.update-version-main {
  display: flex;
  align-items: center;
  gap: 18px;
}

.update-version-main > div {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.update-kicker {
  font-size: 10.5px;
  letter-spacing: .03em;
  color: var(--el-text-color-secondary);
}

.update-version-main strong {
  font-size: 22px;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  color: var(--el-text-color-primary);
}

.update-version-arrow {
  color: var(--el-text-color-placeholder);
}

.update-status {
  margin: 12px 0 0;
  padding-top: 11px;
  border-top: 1px solid color-mix(in srgb, var(--md-border) 66%, transparent);
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--el-text-color-secondary);
}

.update-status.is-available {
  color: var(--el-color-primary);
}

.update-status.is-error {
  color: var(--el-color-danger);
}

.update-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.update-section-head strong {
  font-size: 12.5px;
  color: var(--el-text-color-primary);
}

.update-section-head span {
  font-size: 10.5px;
  color: var(--el-text-color-secondary);
}

.update-markdown {
  max-height: 300px;
  overflow: auto;
  padding: 2px 4px 2px 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-regular);
}

.update-log {
  max-height: 430px;
  padding-right: 8px;
}

.update-markdown :deep(h1),
.update-markdown :deep(h2),
.update-markdown :deep(h3) {
  margin: 15px 0 7px;
  color: var(--el-text-color-primary);
  line-height: 1.4;
}

.update-markdown :deep(h1) { font-size: 16px; }
.update-markdown :deep(h2) { font-size: 14px; }
.update-markdown :deep(h3) { font-size: 12.5px; }
.update-markdown :deep(h1:first-child),
.update-markdown :deep(h2:first-child),
.update-markdown :deep(h3:first-child) { margin-top: 0; }

.update-markdown :deep(p) { margin: 7px 0; }
.update-markdown :deep(ul),
.update-markdown :deep(ol) { margin: 6px 0; padding-left: 19px; }
.update-markdown :deep(li) { margin: 3px 0; }
.update-markdown :deep(strong) { color: var(--el-text-color-primary); }
.update-markdown :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--md-soft-bg);
  font-family: ui-monospace, Consolas, monospace;
  font-size: 10.5px;
}
.update-markdown :deep(pre) {
  margin: 8px 0;
  padding: 10px;
  border-radius: 8px;
  background: var(--md-soft-bg);
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
.update-markdown :deep(pre code) { padding: 0; background: transparent; }
.update-markdown :deep(a) { color: var(--el-color-primary); cursor: pointer; }
.update-markdown :deep(hr) { margin: 12px 0; border: 0; border-top: 1px solid var(--md-border); }
.update-markdown :deep(table) { width: 100%; border-collapse: collapse; font-size: 11px; }
.update-markdown :deep(th),
.update-markdown :deep(td) { padding: 5px 6px; border: 1px solid var(--md-border); text-align: left; }

.update-empty {
  padding: 18px;
  border: 1px dashed var(--md-border);
  border-radius: 12px;
  background: var(--md-soft-bg);
}

.update-empty strong { display: block; font-size: 12px; color: var(--el-text-color-primary); }
.update-empty p { margin: 5px 0 0; font-size: 11.5px; line-height: 1.65; color: var(--el-text-color-secondary); }

.update-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.update-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--el-color-primary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.update-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.update-footer-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

@media (max-width: 720px) {
  .update-version-main { gap: 10px; }
  .update-version-main strong { font-size: 19px; }
}
</style>
