<script setup lang="ts">
import { ref, watch } from 'vue'
import EditorPane from './EditorPane.vue'
import PreviewPane from './PreviewPane.vue'
import type { TabInfo } from '../../../shared/types'

const props = defineProps<{
  tab: TabInfo
}>()

const emit = defineEmits<{
  'update-content': [content: string]
}>()

const splitRatio = ref(50) // 百分比
const isDragging = ref(false)
const containerRef = ref<HTMLElement | null>(null)

function startDrag(e: MouseEvent): void {
  isDragging.value = true
  e.preventDefault()
}

function onMouseMove(e: MouseEvent): void {
  if (!isDragging.value || !containerRef.value) return
  const rect = containerRef.value.getBoundingClientRect()
  const x = e.clientX - rect.left
  const ratio = (x / rect.width) * 100
  splitRatio.value = Math.max(20, Math.min(80, ratio))
}

function stopDrag(): void {
  isDragging.value = false
}

// 全局鼠标事件监听
if (typeof window !== 'undefined') {
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', stopDrag)
}
</script>

<template>
  <div class="split-view" ref="containerRef">
    <div class="split-editor" :style="{ width: splitRatio + '%' }">
      <EditorPane :tab="tab" @update-content="(c: string) => emit('update-content', c)" />
    </div>
    <div class="split-divider" @mousedown="startDrag">
      <div class="divider-handle"></div>
    </div>
    <div class="split-preview" :style="{ width: (100 - splitRatio) + '%' }">
      <PreviewPane :content="tab.content" :file-category="tab.fileCategory" />
    </div>
  </div>
</template>

<style scoped>
.split-view {
  display: flex;
  flex: 1;
  height: 100%;
  overflow: hidden;
}

.split-editor {
  overflow: auto;
  border-right: none;
}

.split-divider {
  width: 5px;
  cursor: col-resize;
  background: var(--el-border-color-lighter);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: background 0.15s;
}

.split-divider:hover,
.split-divider:active {
  background: var(--el-color-primary-light-5);
}

.divider-handle {
  width: 3px;
  height: 30px;
  border-radius: 2px;
  background: var(--el-border-color);
}

.split-divider:hover .divider-handle {
  background: var(--el-color-primary);
}

.split-preview {
  overflow: auto;
}
</style>
