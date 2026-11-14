<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch } from 'vue'
import { settings, updateSettings } from '../store'
import EditorPane from './EditorPane.vue'
import PreviewPane from './PreviewPane.vue'
import type { TabInfo } from '../../../shared/types'

const props = defineProps<{
  tab: TabInfo
}>()

const emit = defineEmits<{
  'update-content': [content: string]
}>()

const splitRatio = ref(settings.value.splitRatio)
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
  if (!isDragging.value) return
  isDragging.value = false
  void updateSettings({ splitRatio: Math.round(splitRatio.value) })
}

function nudge(delta: number): void {
  splitRatio.value = Math.max(20, Math.min(80, splitRatio.value + delta))
  void updateSettings({ splitRatio: Math.round(splitRatio.value) })
}

watch(
  () => settings.value.splitRatio,
  (value) => {
    if (!isDragging.value) splitRatio.value = value
  }
)

// 拖拽需要跟随鼠标移出组件，因此监听挂在 window 上；组件卸载时必须移除，
// 否则每次进入分栏视图都会累积一组永不释放的监听器
onMounted(() => {
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', stopDrag)
})

onUnmounted(() => {
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', stopDrag)
})
</script>

<template>
  <div class="split-view" ref="containerRef">
    <div class="split-editor" :style="{ width: splitRatio + '%' }">
      <EditorPane :tab="tab" @update-content="(c: string) => emit('update-content', c)" />
    </div>
    <div
      class="split-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整编辑与预览比例"
      tabindex="0"
      @mousedown="startDrag"
      @keydown.left.prevent="nudge(-2)"
      @keydown.right.prevent="nudge(2)"
    >
      <div class="divider-handle"></div>
    </div>
    <div class="split-preview" :style="{ width: (100 - splitRatio) + '%' }">
      <PreviewPane :content="tab.content" :file-category="tab.fileCategory" :file-path="tab.filePath" />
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
