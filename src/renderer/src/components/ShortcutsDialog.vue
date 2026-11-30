<script setup lang="ts">
import { computed } from 'vue'

/**
 * 快捷键一览：分组展示，随时可查（F1）
 */

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: '文件',
    items: [
      ['Ctrl + N', '新建文件'],
      ['Ctrl + O', '打开文件'],
      ['Ctrl + S', '保存'],
      ['Ctrl + Shift + S', '另存为'],
      ['拖放文件到窗口', '打开文件；拖放图片则内嵌到当前 Markdown'],
      ['Ctrl + V（剪贴板含图片）', '在 Markdown 中内嵌粘贴截图']
    ]
  },
  {
    title: '标签页',
    items: [
      ['Ctrl + W', '关闭当前标签'],
      ['Ctrl + Shift + W', '关闭所有标签'],
      ['Ctrl + Tab', '切换到下一个标签'],
      ['Ctrl + Shift + Tab', '切换到上一个标签'],
      ['Alt + 1 ~ 8', '跳转到第 N 个标签'],
      ['拖动标签', '调整标签顺序'],
      ['Alt + ← / Alt + →', '当前标签左移 / 右移'],
      ['鼠标中键点击标签', '关闭该标签'],
      ['右键标签', '保存 / 关闭 / 左移右移 / 添加到分类 / 重命名 / 复制路径']
    ]
  },
  {
    title: '分类与排序',
    items: [
      ['拖动分类行上下缘', '调整分类顺序；跨父级时移动到目标分类所在层级'],
      ['拖动分类行中间', '把整个分类放进目标分类，成为它的子分类'],
      ['拖动分类到“分类”标题栏', '移到根目录末尾（右键菜单也有“移到根目录”）'],
      ['拖动分类内文件', '调整文件先后顺序'],
      ['拖文件到分类行', '把文件移入该分类；从旧分类移除']
    ]
  },
  {
    title: '视图',
    items: [
      ['Ctrl + 1', '编辑模式'],
      ['Ctrl + 2', '预览模式'],
      ['Ctrl + 3', '分栏模式'],
      ['Ctrl + \\', '显示 / 隐藏侧边栏'],
      ['Ctrl + = / Ctrl + -', '放大 / 缩小编辑器字号'],
      ['Ctrl + 0', '重置字号']
    ]
  },
  {
    title: '编辑 / 格式化 / 查找',
    items: [
      ['Ctrl + B', '加粗（选区包裹 **，再按取消）'],
      ['Ctrl + I', '斜体（选区包裹 *，再按取消）'],
      ['Ctrl + K', '插入链接并选中网址'],
      ['Ctrl + F', '查找（预览模式下在预览内查找）'],
      ['F3 / Shift + F3', '查找下一个 / 上一个'],
      ['Ctrl + D', '选中下一个相同词'],
      ['Ctrl + /', '切换行注释'],
      ['Ctrl + Z / Ctrl + Y', '撤销 / 重做']
    ]
  },
  {
    title: '其他',
    items: [
      ['Ctrl + ,', '打开设置'],
      ['F1', '打开本快捷键列表'],
      ['F2', 'Markdown 语法指南'],
      ['Esc', '关闭右键菜单 / 弹窗'],
      ['右键编辑区 / 预览区', '剪切复制粘贴 / 复制、查找、打开链接'],
      ['双击标题栏', '最大化 / 还原窗口']
    ]
  }
]
</script>

<template>
  <el-dialog v-model="visible" title="快捷键" width="560px">
    <div class="shortcuts-body">
      <div v-for="g in GROUPS" :key="g.title" class="sc-group">
        <div class="sc-title">{{ g.title }}</div>
        <div v-for="[key, desc] in g.items" :key="key" class="sc-row">
          <span class="sc-desc">{{ desc }}</span>
          <span class="sc-keys">
            <kbd v-for="k in key.split(' + ')" :key="k">{{ k }}</kbd>
          </span>
        </div>
      </div>
    </div>
    <template #footer>
      <el-button type="primary" @click="visible = false">知道了</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.shortcuts-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 60vh;
  overflow-y: auto;
}

.sc-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.sc-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
  letter-spacing: 0.5px;
  padding-bottom: 3px;
  border-bottom: 1px solid var(--el-border-color-extra-light);
}

.sc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 0;
}

.sc-desc {
  font-size: 12.5px;
  color: var(--el-text-color-primary);
}

.sc-keys {
  display: flex;
  gap: 3px;
  flex-shrink: 0;
}

kbd {
  display: inline-block;
  min-width: 20px;
  padding: 1px 6px;
  font-family: 'Segoe UI', 'Microsoft YaHei', sans-serif;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
  color: var(--el-text-color-regular);
  background: var(--el-fill-color-light);
  border: 1px solid var(--el-border-color);
  border-bottom-width: 2px;
  border-radius: 4px;
}
</style>
