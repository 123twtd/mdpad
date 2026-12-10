<script setup lang="ts">
import { computed } from 'vue'
import { activeTab, settings } from '../store'
import AppIcon from './AppIcon.vue'
import { getFileCategoryLabel } from '../utils/fileCategory'
import { countEmbeddedImages, formatBytes } from '../lib/imageEmbed'
import { analyzeTextStats } from '../utils/textStats'

/** 底部状态栏：只保留对当前编辑有反馈价值的信息，完整路径放在标签 tooltip 与右键菜单。 */
const props = defineProps<{
  saveHint?: string
  flashHint?: string
}>()

const tab = activeTab

const isOffice = computed(() => tab.value?.kind === 'office')
const isPdf = computed(() => {
  if (!isOffice.value || !tab.value) return false
  const name = tab.value.filePath || tab.value.fileName
  return name.toLowerCase().endsWith('.pdf')
})

const fileTypeInfo = computed(() => {
  if (!tab.value || isOffice.value) return null
  const stats = analyzeTextStats(tab.value.content)
  return {
    label: getFileCategoryLabel(tab.value.fileCategory),
    encoding: tab.value.encoding.toUpperCase(),
    lineEnding: tab.value.lineEnding,
    size: new TextEncoder().encode(tab.value.content).length,
    words: stats.words,
    chars: stats.chars,
    charsNoSpace: stats.charsNoSpace,
    lines: stats.lines
  }
})

const modifiedText = computed(() => {
  if (!tab.value) return ''
  if (isOffice.value) return '只读预览'
  if (tab.value.isModified) return '未保存'
  if (!tab.value.filePath) return tab.value.content.length > 0 ? '未保存' : '新文件'
  return props.saveHint ?? '已保存'
})

const embeddedStats = computed(() => {
  if (!tab.value || tab.value.fileCategory !== 'markdown') return null
  const stats = countEmbeddedImages(tab.value.content)
  return stats.count > 0 ? stats : null
})

const statusLabel = computed(() => {
  if (!tab.value) return ''
  if (isPdf.value) return 'PDF 文档'
  if (isOffice.value) return 'Office 文档'
  return getFileCategoryLabel(tab.value.fileCategory)
})
</script>

<template>
  <footer class="status-bar">
    <div class="status-left">
      <span
        v-if="tab && (fileTypeInfo || isOffice)"
        class="status-item status-file-type"
        :title="tab.filePath || '未保存的新文件'"
      >
        {{ statusLabel }}
      </span>
      <span v-else class="status-item">MdPad · Markdown 工作区</span>
    </div>
    <div class="status-right">
      <template v-if="flashHint">
        <span class="status-item flash">{{ flashHint }}</span>
        <span class="status-divider">|</span>
      </template>
      <span v-if="tab" class="status-item" :class="{ modified: tab.isModified }">
        <AppIcon :name="tab.isModified ? 'dot' : 'check'" :size="11" :filled="tab.isModified" />
        <span>{{ modifiedText }}</span>
      </span>
      <template v-if="tab && isOffice">
        <span class="status-divider">|</span>
        <span class="status-item" title="文件字节大小">{{ formatBytes(tab.fileSize ?? 0) }}</span>
        <span class="status-divider">|</span>
        <span class="status-item">{{ isPdf ? '在系统 PDF 应用中打开' : '在 WPS / Office 中编辑' }}</span>
      </template>
      <template v-if="tab && fileTypeInfo">
        <span class="status-divider">|</span>
        <span class="status-item" title="文件编码">{{ fileTypeInfo.encoding }}</span>
        <span class="status-divider">|</span>
        <span class="status-item" title="行尾符">{{ fileTypeInfo.lineEnding }}</span>
        <span class="status-divider">|</span>
        <span class="status-item" title="文件字节大小（UTF-8 编码，含内嵌图片）">{{ formatBytes(fileTypeInfo.size) }}</span>
        <span class="status-divider">|</span>
        <span
          class="status-item"
          :title="`字数（汉字 + 英文词）：${fileTypeInfo.words}\n字符数（不含空白、不含内嵌图）：${fileTypeInfo.charsNoSpace}\n总字符数（含空白、不含内嵌图）：${fileTypeInfo.chars}\n总行数：${fileTypeInfo.lines}`"
        >{{ fileTypeInfo.words }} 字 · {{ fileTypeInfo.charsNoSpace }} 字符</span>
        <template v-if="embeddedStats">
          <span class="status-divider">|</span>
          <span class="status-item embedded" title="Base64 图片已写入文档，复制单文件即可携带">
            <AppIcon name="image" :size="11" />
            <span>{{ embeddedStats.count }} 张 · {{ formatBytes(embeddedStats.bytes) }}</span>
          </span>
        </template>
        <span class="status-divider">|</span>
        <span class="status-item" title="光标位置">行 {{ tab.cursorLine }}, 列 {{ tab.cursorCol }}</span>
      </template>
      <template v-if="settings.autoSave">
        <span class="status-divider">|</span>
        <span class="status-item auto-save" title="自动保存已开启">自动保存</span>
      </template>
    </div>
  </footer>
</template>

<style scoped>
.status-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 26px;
  padding: 0 12px;
  background: transparent;
  border-top: 1px solid var(--md-line);
  color: var(--el-text-color-secondary);
  font-size: var(--md-font-caption);
  user-select: none;
  flex-shrink: 0;
}

.status-left,
.status-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.status-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.status-file-type { color: var(--el-text-color-regular); font-weight: 500; }
.status-item.modified { color: var(--el-color-warning); }
.status-item.auto-save,
.status-item.embedded { color: var(--el-color-primary); }
.status-item.flash { color: var(--el-color-primary); font-weight: 500; }

.status-divider {
  display: inline-block;
  width: 1px;
  height: 10px;
  background: var(--md-line);
  font-size: 0;
  flex-shrink: 0;
}

@media (max-width: 900px) {
  .status-bar { padding: 0 10px; }
  .status-right { gap: 5px; }
}
</style>
