<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  modelValue: boolean
  version?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const sections = [
  {
    icon: 'folder',
    title: '分类与未分类',
    body: '分类树和未分类在同一个滚动面里。分类头部固定在顶部；未分类标题可以单独收起，不会影响分类。',
    hint: '分类标题右侧的「收起分类」收起的才是整个分类模块。'
  },
  {
    icon: 'tag',
    title: '把文档加入分类',
    body: '工具栏的「加入分类」会打开一个可搜索的分类选择器，多级分类先显示名称，再显示上级路径。分类行右侧的 + 表示“把当前打开的文件直接加入这一行分类”。',
    hint: '分类只保存路径引用，不会移动或修改原文件。'
  },
  {
    icon: 'markdown',
    title: '编辑、预览与导出',
    body: '工具栏可以切换编辑、预览、分栏。更多菜单提供导出 Markdown 单文件、带图片和资源的 ZIP 资料包，以及独立 HTML。',
    hint: '相对路径图片会随资料包一起导出，不依赖原目录。'
  },
  {
    icon: 'keyboard',
    title: '随时查看帮助',
    body: 'F1 查看快捷键，F2 查看 Markdown 语法。功能导引可以从「更多 → 功能导引」重新打开，设置里的关于页也能进入。',
    hint: '版本更新后，功能导引会再出现一次。'
  }
] as const
</script>

<template>
  <el-dialog
    v-model="visible"
    class="onboarding-dialog"
    width="580px"
    :close-on-click-modal="false"
    destroy-on-close
  >
    <template #header>
      <div class="onboarding-head">
        <span class="onboarding-logo">
          <AppIcon name="markdown" :size="20" :stroke-width="1.6" />
        </span>
        <div class="onboarding-head-copy">
          <strong>开始使用 MdPad</strong>
          <span>分类、加入文档和导出的基本路径</span>
        </div>
        <span v-if="version" class="onboarding-version">v{{ version }}</span>
      </div>
    </template>

    <div class="onboarding-grid">
      <section v-for="(item, index) in sections" :key="item.title" class="onboarding-card">
        <div class="onboarding-card-head">
          <span class="onboarding-icon">
            <AppIcon :name="item.icon" :size="15" />
          </span>
          <span class="onboarding-index">{{ index + 1 }}</span>
          <strong>{{ item.title }}</strong>
        </div>
        <p>{{ item.body }}</p>
        <span class="onboarding-hint">{{ item.hint }}</span>
      </section>
    </div>

    <template #footer>
      <span class="onboarding-footer-hint">首次打开和版本更新后自动显示；关闭后仍可从「更多 → 功能导引」打开。</span>
      <el-button type="primary" @click="visible = false">开始使用</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.onboarding-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-right: 20px;
}

.onboarding-logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  flex-shrink: 0;
}

.onboarding-head-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.onboarding-head-copy strong {
  font-size: 15px;
  color: var(--el-text-color-primary);
}

.onboarding-head-copy span {
  font-size: 11.5px;
  color: var(--el-text-color-secondary);
}

.onboarding-version {
  margin-left: auto;
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
  white-space: nowrap;
}

.onboarding-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.onboarding-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 11px 12px;
  border: 1px solid var(--el-border-color-extra-light);
  border-radius: 8px;
  background: var(--el-fill-color-blank);
}

.onboarding-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--el-text-color-primary);
}

.onboarding-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 23px;
  height: 23px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  flex-shrink: 0;
}

.onboarding-index {
  color: var(--el-text-color-placeholder);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.onboarding-card-head strong {
  font-size: 12.5px;
  font-weight: 600;
}

.onboarding-card p {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--el-text-color-regular);
}

.onboarding-hint {
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--el-text-color-placeholder);
}

.onboarding-footer-hint {
  margin-right: auto;
  font-size: 10.5px;
  color: var(--el-text-color-placeholder);
  line-height: 1.5;
  text-align: left;
}

@media (max-width: 560px) {
  .onboarding-grid {
    grid-template-columns: 1fr;
  }
}
</style>
