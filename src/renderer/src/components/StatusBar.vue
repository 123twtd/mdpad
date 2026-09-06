<script setup lang="ts">
import { computed } from 'vue'
import { activeTab, settings } from '../store'
import TypeBadge from './TypeBadge.vue'
import AppIcon from './AppIcon.vue'
import { getFileCategoryLabel } from '../utils/fileCategory'
import { countEmbeddedImages } from '../lib/imageEmbed'

/** 底部状态栏：文件类型 / 路径 / 编码 / 行尾符 / 大小 / 行列 / 视图模式 / 保存状态 */

const props = defineProps<{
  /** 保存提示文本（手动保存 / 自动保存） */
  saveHint?: string
}>()

const tab = activeTab

const fileTypeInfo = computed(() => {
  if (!tab.value) return null
  return {
    label: getFileCategoryLabel(tab.value.fileCategory),
    encoding: tab.value.encoding.toUpperCase(),
    lineEnding: tab.value.lineEnding,
    size: new TextEncoder().encode(tab.value.content).length
  }
})

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const viewModeLabel = computed(() => {
  if (!tab.value) return ''
  const modes: Record<string, string> = { edit: '编辑', preview: '预览', split: '分栏' }
  return modes[tab.value.viewMode] || ''
})

async function copyPath(): Promise<void> {
  if (tab.value?.filePath) {
    await navigator.clipboard.writeText(tab.value.filePath)
  }
}

/** 当前标签的修改状态文本 */
const modifiedText = computed(() => {
  if (!tab.value) return ''
  return tab.value.isModified ? '未保存' : (props.saveHint ?? '已保存')
})

/** 内嵌图片统计（Base64 Data URI）：让用户对文件体积来源有感知 */
const embeddedStats = computed(() => {
  if (!tab.value || tab.value.fileCategory !== 'markdown') return null
  const stats = countEmbeddedImages(tab.value.content)
  return stats.count > 0 ? stats : null
})
</script>

<template>
  <div class="status-bar">
    <div class="status-left">
      <template v-if="tab">
        <TypeBadge :category="tab.fileCategory" :size="12" />
        <span class="status-item">{{ fileTypeInfo?.label }}</span>
        <span class="status-divider">|</span>
        <span
          class="status-item status-path"
          :title="tab.filePath ? `${tab.filePath}\n点击复制路径` : '未保存的新文件'"
          @click="copyPath"
        >
          {{ tab.filePath || '未保存' }}
        </span>
      </template>
      <span v-else class="status-item">MdPad</span>
    </div>
    <div class="status-right">
      <span v-if="tab" class="status-item" :class="{ modified: tab.isModified }">
        <AppIcon :name="tab.isModified ? 'dot' : 'check'" :size="11" :filled="tab.isModified" />
        <span>{{ modifiedText }}</span>
      </span>
      <template v-if="tab && fileTypeInfo">
        <span class="status-divider">|</span>
        <span class="status-item" title="文件编码">{{ fileTypeInfo.encoding }}</span>
        <span class="status-divider">|</span>
        <span class="status-item" title="行尾符">{{ fileTypeInfo.lineEnding }}</span>
        <span class="status-divider">|</span>
        <span class="status-item" title="文件大小">{{ formatSize(fileTypeInfo.size) }}</span>
        <template v-if="embeddedStats">
          <span class="status-divider">|</span>
          <span
            class="status-item embedded"
            title="内嵌图片：Base64 已写入文档本身，复制单文件即可携带"
          >
            <AppIcon name="image" :size="11" />
            <span>{{ embeddedStats.count }} 张 · {{ formatSize(embeddedStats.bytes) }}</span>
          </span>
        </template>
        <span class="status-divider">|</span>
        <span class="status-item" title="光标位置">行 {{ tab.cursorLine }}, 列 {{ tab.cursorCol }}</span>
        <span class="status-divider">|</span>
        <span class="status-item" title="当前视图模式（Ctrl+1/2/3 切换）">{{ viewModeLabel }}</span>
      </template>
      <template v-if="settings.autoSave">
        <span class="status-divider">|</span>
        <span class="status-item auto-save" title="自动保存已开启">自动保存</span>
      </template>
    </div>
  </div>
</template>

<style scoped>
.status-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 24px;
  padding: 0 12px;
  background: var(--el-color-primary-light-9);
  border-top: 1px solid var(--el-border-color-lighter);
  font-size: 11px;
  color: var(--el-text-color-secondary);
  user-select: none;
  flex-shrink: 0;
}

.status-left,
.status-right {
  display: flex;
  align-items: center;
  gap: 6px;
}

.status-item {
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.status-item.modified {
  color: var(--el-color-warning);
}

.status-item.auto-save {
  color: var(--el-color-primary);
}

.status-item.embedded {
  color: var(--el-color-primary);
}

.status-path {
  max-width: 400px;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.status-path:hover {
  color: var(--el-color-primary);
}

.status-divider {
  color: var(--el-border-color);
  font-size: 10px;
}
</style>
