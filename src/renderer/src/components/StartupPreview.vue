<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import StartupSplash from './StartupSplash.vue'
import AppIcon from './AppIcon.vue'
import { STARTUP_TIMELINE } from '../lib/startupTimeline'
import type { StartupAnimationVariant } from '../../../shared/types'

/**
 * 设置页的启动动画预览层。
 * 预览完整播放一次三幕动画，到点后自动执行上掀退场；右上角控制条可随时重播或关闭。
 */
const props = defineProps<{
  variant: StartupAnimationVariant
}>()

const emit = defineEmits<{
  close: []
}>()

const variantName = computed(() => (props.variant === 'focus' ? '深色专注' : '品牌仪式'))
const visible = ref(true)
const run = ref(0)
let closeTimer: number | null = null

function clearCloseTimer(): void {
  if (closeTimer !== null) {
    window.clearTimeout(closeTimer)
    closeTimer = null
  }
}

function scheduleClose(): void {
  clearCloseTimer()
  closeTimer = window.setTimeout(() => {
    visible.value = false
    closeTimer = null
  }, STARTUP_TIMELINE.holdUntil)
}

function close(): void {
  if (!visible.value) return
  clearCloseTimer()
  visible.value = false
}

function replay(): void {
  clearCloseTimer()
  visible.value = true
  run.value += 1
  scheduleClose()
}

function onAfterLeave(): void {
  emit('close')
}

onMounted(scheduleClose)
onUnmounted(clearCloseTimer)
</script>

<template>
  <div class="startup-preview-layer" role="dialog" aria-modal="true" :aria-label="`${variantName}启动动画预览`">
    <Transition name="startup-fade" @after-leave="onAfterLeave">
      <StartupSplash
        v-if="visible"
        :key="run"
        preview
        :stage="'ready'"
        :variant="variant"
        @preview-close="close"
      />
    </Transition>

    <div v-if="visible" class="preview-controls">
      <span class="preview-status"><i></i>预览 · {{ variantName }}</span>
      <span class="preview-divider"></span>
      <button class="preview-action" type="button" title="从头重播" @click="replay">
        <AppIcon name="refresh" :size="13" />
        <span>重播</span>
      </button>
      <button class="preview-action close" type="button" title="关闭预览 (Esc)" @click="close">
        <AppIcon name="close" :size="13" />
        <span>关闭</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.startup-preview-layer {
  position: fixed;
  inset: 0;
  z-index: 3000;
}

.preview-controls {
  position: fixed;
  z-index: 4000;
  top: 20px;
  left: 50%;
  display: flex;
  align-items: center;
  height: 34px;
  padding: 0 5px 0 12px;
  transform: translateX(-50%);
  border: 1px solid rgba(114, 194, 170, 0.28);
  border-radius: 9px;
  background: rgba(13, 23, 25, 0.9);
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.28);
  backdrop-filter: blur(12px);
  color: #d9e5df;
  font-size: 10px;
  letter-spacing: 0.04em;
  white-space: nowrap;
}

.preview-status {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding-right: 10px;
  color: #e9eee9;
}

.preview-status i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #72c2aa;
  box-shadow: 0 0 0 3px rgba(114, 194, 170, 0.12);
}

.preview-divider {
  width: 1px;
  height: 16px;
  margin-right: 4px;
  background: rgba(233, 238, 233, 0.14);
}

.preview-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: rgba(233, 238, 233, 0.66);
  font: inherit;
  cursor: pointer;
  transition: background 0.14s, color 0.14s;
}

.preview-action:hover {
  background: rgba(114, 194, 170, 0.12);
  color: #ffffff;
}

.preview-action.close:hover {
  background: rgba(255, 255, 255, 0.09);
}
</style>
