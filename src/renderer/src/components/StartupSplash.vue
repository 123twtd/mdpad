<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { StartupAnimationVariant } from '../../../shared/types'
import { STARTUP_TIMELINE } from '../lib/startupTimeline'

export type StartupStage = 'initialize' | 'restore' | 'ready'

const props = defineProps<{
  stage: StartupStage
  variant: StartupAnimationVariant
  /** 设置页预览：不进入真实工作区，Esc 与页脚按钮都改为关闭预览 */
  preview?: boolean
}>()

const emit = defineEmits<{
  skip: []
  'preview-close': []
}>()

const phase = ref<'brand' | 'system'>('brand')
const timelineRestoreReached = ref(false)
const timelineReadyReached = ref(false)
const phaseTimer = ref<number | null>(null)
const restoreTimer = ref<number | null>(null)
const readyTimer = ref<number | null>(null)

const stages: Array<{ key: StartupStage; title: string; subtitle: string }> = [
  { key: 'initialize', title: '正在准备工作区', subtitle: 'PREPARING YOUR WORKSPACE' },
  { key: 'restore', title: '正在恢复文档与会话', subtitle: 'RESTORING DOCUMENTS & SESSION' },
  { key: 'ready', title: '欢迎回到 MdPad', subtitle: 'YOUR WORKSPACE IS READY' }
]

const visualStage = computed<StartupStage>(() => {
  if (timelineReadyReached.value && props.stage === 'ready') return 'ready'
  if (timelineRestoreReached.value && props.stage !== 'initialize') return 'restore'
  return 'initialize'
})

const stageIndex = computed(() => Math.max(0, stages.findIndex((item) => item.key === visualStage.value)))
const currentStage = computed(() => stages[stageIndex.value] ?? stages[0])
const isReady = computed(() => visualStage.value === 'ready')
const currentStep = computed(() => (isReady.value ? stages.length : stageIndex.value))
const progress = computed(() => (isReady.value ? 100 : visualStage.value === 'restore' ? 72 : 36))

function stepState(index: number): string {
  if (index < currentStep.value) return 'DONE'
  if (index === currentStep.value) return 'NOW'
  return 'WAIT'
}

function skip(): void {
  if (props.preview) {
    emit('preview-close')
    return
  }
  emit('skip')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  // 预览层盖在设置对话框之上，Esc 只关闭预览，不能顺带关闭设置。
  // 捕获阶段拦截，避免 Element Plus 对话框先收到 Esc。
  event.preventDefault()
  event.stopImmediatePropagation()
  skip()
}

onMounted(() => {
  // 品牌场景先完整呈现，再做一次明确过场，最后分步确认系统状态。
  phaseTimer.value = window.setTimeout(() => {
    phase.value = 'system'
  }, STARTUP_TIMELINE.brand)
  restoreTimer.value = window.setTimeout(() => {
    timelineRestoreReached.value = true
  }, STARTUP_TIMELINE.restore)
  readyTimer.value = window.setTimeout(() => {
    timelineReadyReached.value = true
  }, STARTUP_TIMELINE.ready)
  window.addEventListener('keydown', onKeydown, true)
})

onUnmounted(() => {
  for (const timer of [phaseTimer.value, restoreTimer.value, readyTimer.value]) {
    if (timer !== null) window.clearTimeout(timer)
  }
  phaseTimer.value = null
  restoreTimer.value = null
  readyTimer.value = null
  window.removeEventListener('keydown', onKeydown, true)
})
</script>

<template>
  <div
    class="startup-splash"
    :class="[`phase-${phase}`, `variant-${variant}`, { 'is-ready': isReady, preview: props.preview }]"
    role="status"
    aria-live="polite"
  >
    <div class="startup-atmosphere" aria-hidden="true"></div>
    <div class="startup-grid" aria-hidden="true"></div>
    <div class="startup-scanline" aria-hidden="true"></div>
    <div class="system-surface" aria-hidden="true"></div>
    <div class="startup-flare" aria-hidden="true"></div>
    <div class="startup-wipe" aria-hidden="true"></div>

    <header class="startup-header">
      <div class="startup-signature">
        <span class="startup-mark">M<span>D</span></span>
        <span class="startup-signature-name">MdPad</span>
        <span class="startup-signature-divider"></span>
        <span class="startup-signature-caption">DOCUMENT WORKSPACE</span>
      </div>
      <span class="startup-build"><i></i>LOCAL WORKSPACE</span>
    </header>

    <main class="startup-main">
      <section class="brand-scene" :aria-hidden="phase === 'system'">
        <div class="brand-ghost" aria-hidden="true">MDPAD</div>
        <div class="brand-halo" aria-hidden="true"></div>
        <div class="brand-lockup">
          <div class="brand-eyebrow"><span></span>MDPAD / DOCUMENT WORKSPACE</div>
          <div class="brand-mark">M<span>D</span></div>
          <div class="brand-title">MdPad</div>
          <div class="brand-rule"></div>
          <div class="brand-caption">MARKDOWN · DOCUMENTS · FOCUS</div>
        </div>
        <div class="brand-meta">
          <span>LOCAL DOCUMENTS</span>
          <span>NO CLOUD</span>
          <span>QUIET BY DESIGN</span>
        </div>
      </section>

      <section class="system-scene" :aria-hidden="phase === 'brand'">
        <div class="startup-orbit" aria-hidden="true">
          <span class="orbit-aura"></span>
          <span class="orbit-ring orbit-ring-one"></span>
          <span class="orbit-ring orbit-ring-two"></span>
          <span class="orbit-core">M<span>D</span></span>
        </div>
        <div class="startup-kicker">MDPAD / SYSTEM CHECK</div>
        <h1>{{ currentStage.title }}</h1>
        <p class="startup-subtitle">{{ currentStage.subtitle }}</p>
        <div class="startup-progress">
          <div class="progress-meta"><span>WORKSPACE</span><span>{{ progress }}%</span></div>
          <div class="progress-track"><span :style="{ width: `${progress}%` }"></span></div>
        </div>
        <ol class="startup-steps">
          <li
            v-for="(item, index) in stages"
            :key="item.key"
            :class="{ active: index === currentStep, complete: index < currentStep }"
          >
            <span class="step-index">0{{ index + 1 }}</span>
            <span>{{ item.key === 'initialize' ? '初始化' : item.key === 'restore' ? '恢复会话' : '进入工作区' }}</span>
            <span class="step-state">{{ stepState(index) }}</span>
          </li>
        </ol>
      </section>
    </main>

    <footer class="startup-footer">
      <span>无声启动 · 本地文档优先</span>
      <span v-if="preview" class="startup-preview-note">预览模式 · Esc 关闭</span>
      <button v-else class="startup-skip" type="button" @click="skip">跳过 <kbd>Esc</kbd></button>
    </footer>
  </div>
</template>

<style scoped>
.startup-splash {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #0d1719;
  color: #e9eee9;
  transition: color 0.35s 0.4s ease;
}

.startup-splash.phase-system {
  color: #18272a;
}

.startup-splash.variant-focus,
.startup-splash.variant-focus.phase-system {
  background: #0d1719;
  color: #e9eee9;
}

.startup-splash.startup-fade-leave-active {
  transition:
    opacity 0.92s cubic-bezier(0.4, 0, 0.2, 1),
    transform 1s cubic-bezier(0.4, 0, 0.2, 1),
    filter 0.92s ease;
}

.startup-splash.startup-fade-leave-to {
  opacity: 0;
  transform: scale(1.025);
  filter: blur(6px);
}

.startup-fade-leave-active .startup-main {
  transform: translateY(-10px) scale(0.985);
}

.startup-atmosphere {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(circle at 50% 42%, rgba(71, 158, 137, 0.16), transparent 36%),
    radial-gradient(ellipse at 86% 4%, rgba(227, 203, 157, 0.06), transparent 30%);
  animation: atmosphere-drift 9s ease-in-out infinite alternate;
}

.phase-system .startup-atmosphere {
  background: radial-gradient(circle at 50% 40%, rgba(61, 156, 131, 0.08), transparent 40%);
}

.startup-grid {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0.16;
  background-image:
    linear-gradient(rgba(160, 190, 178, 0.1) 1px, transparent 1px),
    linear-gradient(90deg, rgba(160, 190, 178, 0.1) 1px, transparent 1px);
  background-size: 56px 56px;
  mask-image: radial-gradient(ellipse at center, black 10%, transparent 76%);
  animation: grid-drift 22s linear infinite;
}

.phase-system .startup-grid {
  opacity: 0.34;
  mask-image: linear-gradient(to bottom, rgba(0, 0, 0, 0.8), transparent 84%);
}

.variant-focus .startup-grid { opacity: 0.17; }
.variant-focus.phase-system .startup-grid { opacity: 0.2; }

.startup-scanline {
  position: absolute;
  z-index: 2;
  top: 14%;
  left: 0;
  right: 0;
  height: 1px;
  pointer-events: none;
  opacity: 0.34;
  background: linear-gradient(90deg, transparent 8%, rgba(114, 194, 170, 0.34) 48%, transparent 88%);
  animation: scanline-travel 4.8s cubic-bezier(0.45, 0, 0.55, 1) infinite;
}

.system-surface {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  opacity: 0;
  background:
    radial-gradient(circle at 74% 18%, rgba(61, 156, 131, 0.1), transparent 32%),
    radial-gradient(circle at 18% 82%, rgba(184, 148, 88, 0.06), transparent 28%),
    #f2f4ef;
}

.phase-system .system-surface {
  animation: surface-fade 0.95s 0.02s cubic-bezier(0.4, 0, 0.2, 1) both;
}

.variant-focus .system-surface {
  background:
    radial-gradient(circle at 50% 52%, rgba(35, 65, 58, 0.68), transparent 42%),
    #0d1719;
}

/* 品牌页到系统页之间用一次全屏柔光过渡，遮住两套版式的边界 */
.startup-flare {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(circle at 50% 50%, #ffffff 0%, #f2f4ef 62%, #eef2ed 100%);
}

.phase-system .startup-flare {
  animation: flare-bloom 1.2s 0.02s cubic-bezier(0.4, 0, 0.2, 1) both;
}

.variant-focus .startup-flare {
  background: radial-gradient(circle at 50% 50%, rgba(84, 148, 130, 0.42) 0%, rgba(13, 23, 25, 0.94) 62%, #0d1719 100%);
}

.startup-wipe {
  position: absolute;
  z-index: 4;
  top: -20%;
  bottom: -20%;
  left: 0;
  width: 3px;
  pointer-events: none;
  opacity: 0;
  transform: translateX(-140vw) skewX(-10deg);
  background: linear-gradient(180deg, transparent, rgba(114, 194, 170, 0.55) 22%, rgba(226, 244, 236, 0.5) 52%, rgba(114, 194, 170, 0.45) 78%, transparent);
  box-shadow: 0 0 18px rgba(114, 194, 170, 0.28);
  filter: blur(1px);
}

.phase-system .startup-wipe {
  animation: wipe-sweep 1.25s 0.18s cubic-bezier(0.7, 0, 0.2, 1) both;
}

.variant-focus .startup-wipe {
  background: linear-gradient(
    90deg,
    transparent 0,
    rgba(114, 194, 170, 0.04) 34%,
    rgba(114, 194, 170, 0.18) 46%,
    rgba(114, 194, 170, 0.36) 50%,
    rgba(114, 194, 170, 0.14) 54%,
    transparent 70%
  );
  filter: blur(14px);
}

.startup-header,
.startup-footer {
  position: relative;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 28px 38px;
  font-size: 10px;
  letter-spacing: 0.12em;
  color: #ffffff;
  mix-blend-mode: difference;
  transition: none;
}

.startup-signature { display: flex; align-items: center; gap: 10px; }
.startup-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 25px;
  height: 25px;
  border: 1px solid currentColor;
  border-radius: 6px;
  font-weight: 700;
  letter-spacing: -0.08em;
}
.startup-mark span { color: #72c2aa; }
.startup-signature-name { font-size: 13px; font-weight: 650; letter-spacing: 0.02em; }
.startup-signature-divider { width: 1px; height: 14px; background: currentColor; opacity: 0.25; }
.startup-signature-caption { opacity: 0.55; font-size: 9px; }
.startup-build { display: inline-flex; align-items: center; gap: 8px; opacity: 0.45; font-variant-numeric: tabular-nums; }
.startup-build i { width: 5px; height: 5px; border-radius: 50%; background: #72c2aa; box-shadow: 0 0 0 3px rgba(114, 194, 170, 0.12); }

.startup-main {
  position: relative;
  z-index: 2;
  flex: 1;
  min-height: 0;
  transition: transform 0.6s cubic-bezier(0.76, 0, 0.24, 1);
}

.phase-system .startup-main {
  animation: scene-iris 1.45s 0.02s cubic-bezier(0.42, 0, 0.58, 1) both;
}

.variant-focus.phase-system .startup-main {
  animation: none;
  clip-path: none;
}

.brand-scene,
.system-scene {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px 24px 76px;
}

.brand-scene {
  transition:
    opacity 0.32s ease,
    transform 0.95s cubic-bezier(0.16, 1, 0.3, 1),
    filter 0.32s ease;
}

.phase-system .brand-scene {
  opacity: 0;
  transform: scale(1.18) translateY(-1%);
  filter: blur(8px);
  pointer-events: none;
}

.brand-halo {
  position: absolute;
  top: 42%;
  left: 50%;
  width: min(72vw, 760px);
  height: min(72vw, 760px);
  transform: translate(-50%, -50%) scale(0.72);
  border-radius: 50%;
  pointer-events: none;
  background:
    radial-gradient(circle, rgba(71, 158, 137, 0.19), transparent 56%),
    radial-gradient(circle at 66% 32%, rgba(184, 148, 88, 0.08), transparent 38%);
  filter: blur(2px);
  animation: halo-breathe 4.2s cubic-bezier(0.45, 0, 0.55, 1) infinite;
}

.brand-ghost {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -54%);
  color: rgba(232, 238, 233, 0.032);
  font-size: clamp(120px, 21vw, 292px);
  font-weight: 700;
  letter-spacing: 0.1em;
  line-height: 1;
  white-space: nowrap;
  pointer-events: none;
  user-select: none;
  animation: ghost-in 1.5s cubic-bezier(0.2, 0.75, 0.25, 1) both;
}

.brand-lockup {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  animation: brand-lockup-in 1.15s cubic-bezier(0.2, 0.75, 0.25, 1) both;
}

.brand-eyebrow {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 34px;
  color: rgba(232, 238, 233, 0.48);
  font-size: 9px;
  letter-spacing: 0.24em;
  animation: fade-rise 0.75s 0.14s both;
}
.brand-eyebrow span { width: 26px; height: 1px; background: #72c2aa; }

.brand-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 78px;
  height: 78px;
  margin-bottom: 26px;
  border: 1px solid rgba(233, 238, 233, 0.34);
  border-radius: 19px;
  background: linear-gradient(150deg, rgba(255, 255, 255, 0.075), rgba(255, 255, 255, 0.015));
  box-shadow:
    0 24px 64px rgba(0, 0, 0, 0.34),
    inset 0 1px 0 rgba(255, 255, 255, 0.12);
  color: #f0f4ef;
  font-size: 31px;
  font-weight: 680;
  letter-spacing: -0.08em;
  animation: mark-emerge 0.9s 0.08s cubic-bezier(0.2, 0.75, 0.25, 1) both;
}
.brand-mark span { color: #b7bdc6; }

.brand-title {
  font-size: clamp(42px, 6vw, 68px);
  font-weight: 620;
  letter-spacing: -0.06em;
  line-height: 1;
  animation: title-reveal 1.1s 0.16s cubic-bezier(0.2, 0.75, 0.25, 1) both;
}

.brand-rule {
  width: 208px;
  height: 1px;
  margin-top: 26px;
  transform: scaleX(0);
  transform-origin: center;
  background: linear-gradient(90deg, transparent, rgba(114, 194, 170, 0.9), rgba(184, 148, 88, 0.7), transparent);
  animation: rule-grow 1s 0.55s cubic-bezier(0.76, 0, 0.24, 1) both;
}

.brand-caption {
  margin-top: 16px;
  color: #72c2aa;
  font-size: 9px;
  letter-spacing: 0.28em;
  animation: fade-rise 0.9s 0.72s both;
}

.brand-meta {
  position: absolute;
  left: 50%;
  bottom: 7%;
  display: flex;
  gap: 28px;
  transform: translateX(-50%);
  color: rgba(232, 238, 233, 0.32);
  font-size: 8px;
  letter-spacing: 0.2em;
  white-space: nowrap;
  animation: fade-rise 1.1s 0.95s both;
}

.system-scene {
  width: min(520px, calc(100vw - 48px));
  margin: 0 auto;
  color: #18272a;
  opacity: 0;
  transform: translateY(22px);
  filter: blur(5px);
  pointer-events: none;
}

.phase-system .system-scene {
  opacity: 1;
  transform: translateY(0);
  filter: blur(0);
  pointer-events: auto;
  animation: system-enter 0.82s 0.86s cubic-bezier(0.16, 1, 0.3, 1) both;
}

.phase-system .startup-orbit { animation: orbit-enter 0.9s 0.92s cubic-bezier(0.16, 1, 0.3, 1) both; }
.phase-system .startup-kicker { animation: stage-rise 0.6s 1.02s cubic-bezier(0.16, 1, 0.3, 1) both; }
.phase-system .system-scene h1 { animation: stage-rise 0.7s 1.06s cubic-bezier(0.16, 1, 0.3, 1) both; }
.phase-system .startup-subtitle { animation: stage-rise 0.62s 1.14s both; }
.phase-system .startup-progress { animation: stage-rise 0.7s 1.2s cubic-bezier(0.16, 1, 0.3, 1) both; }
.phase-system .startup-steps { animation: stage-rise 0.74s 1.28s cubic-bezier(0.16, 1, 0.3, 1) both; }

.variant-focus .system-scene { color: #e9eee9; }

.startup-orbit { position: relative; width: 128px; height: 128px; margin-bottom: 36px; }
.orbit-aura {
  position: absolute;
  inset: -34px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(61, 156, 131, 0.16), transparent 64%);
  animation: aura-breathe 3.6s ease-in-out infinite;
}
.orbit-ring { position: absolute; inset: 0; border: 1px solid rgba(49, 117, 104, 0.22); border-radius: 50%; }
.orbit-ring::after { content: ''; position: absolute; width: 5px; height: 5px; border-radius: 50%; background: #72c2aa; box-shadow: 0 0 10px rgba(114, 194, 170, 0.6); }
.orbit-ring-one { border-top-color: #3d9c83; animation: orbit-spin 2.1s linear infinite; }
.orbit-ring-one::after { top: -3px; left: 50%; }
.orbit-ring-two { inset: 12px; border-right-color: #b89458; animation: orbit-spin-reverse 2.9s linear infinite; }
.orbit-ring-two::after { right: -3px; top: 50%; width: 4px; height: 4px; background: #b89458; }
.startup-orbit::before {
  content: '';
  position: absolute;
  inset: -16px;
  border: 1px dashed rgba(61, 156, 131, 0.17);
  border-radius: 50%;
  animation: orbit-spin 14s linear infinite reverse;
}
.orbit-core {
  position: absolute;
  inset: 37px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid currentColor;
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.48);
  color: #1d2b2d;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.1em;
  box-shadow: 0 8px 28px rgba(18, 42, 38, 0.1);
  animation: core-pulse 2.2s ease-in-out infinite;
}

.variant-focus .orbit-core { background: rgba(13, 23, 25, 0.82); color: #e9eee9; box-shadow: 0 8px 30px rgba(0, 0, 0, 0.36); }
.orbit-core span { color: #3d9c83; }
.variant-focus .orbit-core span { color: #72c2aa; }
.variant-focus .orbit-ring { border-color: rgba(114, 194, 170, 0.1); }
.variant-focus .orbit-ring-one { border-top-color: #72c2aa; }
.variant-focus .startup-orbit::before { border-color: rgba(114, 194, 170, 0.1); }

.startup-kicker { color: #3d9c83; font-size: 10px; letter-spacing: 0.24em; animation: fade-rise 0.7s 0.28s both; }
.system-scene h1 { margin-top: 15px; font-size: 30px; font-weight: 500; letter-spacing: 0.02em; animation: fade-rise 0.8s 0.34s both; }
.startup-subtitle { margin-top: 10px; color: #5d6f69; font-size: 10px; letter-spacing: 0.17em; animation: fade-rise 0.75s 0.42s both; }

.startup-progress { width: 100%; margin-top: 34px; animation: fade-rise 0.75s 0.5s both; }
.progress-meta { display: flex; justify-content: space-between; margin-bottom: 8px; color: #5d6f69; font-size: 9px; letter-spacing: 0.17em; font-variant-numeric: tabular-nums; }
.progress-track { width: 100%; height: 2px; overflow: hidden; background: rgba(61, 156, 131, 0.12); }
.progress-track span { display: block; height: 100%; background: linear-gradient(90deg, #3d9c83, #72c2aa, #b89458); transition: width 0.8s cubic-bezier(0.76, 0, 0.24, 1); }

.startup-steps { width: 100%; margin-top: 24px; list-style: none; }
.startup-steps li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid rgba(61, 156, 131, 0.11);
  color: #6d7f78;
  font-size: 11px;
  opacity: 0;
  transform: translateY(6px);
  transition: color 0.25s ease;
}
.phase-system .startup-steps li { animation: step-enter 0.55s cubic-bezier(0.2, 0.75, 0.25, 1) both; }
.phase-system .startup-steps li:nth-child(1) { animation-delay: 0.62s; }
.phase-system .startup-steps li:nth-child(2) { animation-delay: 0.78s; }
.phase-system .startup-steps li:nth-child(3) { animation-delay: 0.94s; }
.startup-steps li.active { color: #1d2b2d; }
.startup-steps li.complete { color: #3d9c83; }
.step-index { width: 22px; color: #7a8b84; font-size: 8px; letter-spacing: 0.08em; font-variant-numeric: tabular-nums; }
.step-state { margin-left: auto; font-size: 8px; letter-spacing: 0.15em; opacity: 0.7; font-variant-numeric: tabular-nums; }
li.complete .step-state { color: #3d9c83; }
li.active .step-state { color: #b89458; }

.variant-focus .startup-subtitle { color: #8ea49c; }
.variant-focus .startup-kicker { color: #72c2aa; }
.variant-focus .startup-steps li { border-top-color: rgba(114, 194, 170, 0.1); color: #74847f; }
.variant-focus .startup-steps li.active { color: #e9eee9; }
.variant-focus .startup-steps li.complete { color: #72c2aa; }
.variant-focus .step-index { color: #82958e; }
.variant-focus .progress-meta { color: #7e918a; }
.variant-focus .progress-track { background: rgba(114, 194, 170, 0.12); }
.variant-focus .progress-track span { background: linear-gradient(90deg, #2f7a68, #72c2aa, #c7a46a); }
.variant-focus .startup-steps li.active .step-state { color: #c7a46a; }
.variant-focus .startup-skip:hover { color: #72c2aa; }
.variant-focus .brand-eyebrow,
.variant-focus .brand-meta { color: rgba(232, 238, 233, 0.38); }

.startup-footer { color: #ffffff; opacity: 0.82; }
.startup-skip { padding: 5px 0 5px 10px; border: 0; background: transparent; color: inherit; font-size: 10px; letter-spacing: 0.08em; cursor: pointer; transition: color 0.2s; }
.startup-skip:hover { color: #3d9c83; }
.startup-skip kbd { margin-left: 5px; padding: 2px 4px; border: 1px solid currentColor; border-radius: 3px; font-family: inherit; font-size: 8px; opacity: 0.65; }
.startup-preview-note { font-size: 9px; letter-spacing: 0.12em; opacity: 0.58; }

@keyframes brand-lockup-in {
  from { opacity: 0; transform: translateY(18px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes mark-emerge {
  from { opacity: 0; transform: translateY(14px) rotate(-4deg) scale(0.9); }
  to { opacity: 1; transform: translateY(0) rotate(0) scale(1); }
}
@keyframes title-reveal {
  from { opacity: 0; filter: blur(8px); transform: translateY(10px) scale(0.985); letter-spacing: 0.02em; }
  to { opacity: 1; filter: blur(0); transform: translateY(0) scale(1); letter-spacing: -0.06em; }
}
@keyframes rule-grow { to { transform: scaleX(1); } }
@keyframes ghost-in { from { opacity: 0; transform: translate(-50%, -50%) scale(0.94); } to { opacity: 1; transform: translate(-50%, -54%) scale(1); } }
@keyframes fade-rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
@keyframes halo-breathe { 0%, 100% { opacity: 0.7; transform: translate(-50%, -50%) scale(0.9); } 50% { opacity: 1; transform: translate(-50%, -50%) scale(1.05); } }
@keyframes aura-breathe { 0%, 100% { opacity: 0.62; } 50% { opacity: 1; } }
@keyframes atmosphere-drift { from { transform: translate3d(-1.5%, -1%, 0) scale(1); } to { transform: translate3d(1.5%, 1%, 0) scale(1.02); } }
@keyframes scanline-travel { 0% { transform: translateY(-2vh); opacity: 0; } 15% { opacity: 0.34; } 82% { opacity: 0.24; } 100% { transform: translateY(106vh); opacity: 0; } }
@keyframes wipe-sweep { 0% { opacity: 0; transform: translateX(-140vw) skewX(-10deg); } 12% { opacity: 1; } 78% { opacity: 0.85; } 100% { opacity: 0; transform: translateX(140vw) skewX(-10deg); } }
@keyframes surface-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes flare-bloom {
  0% { opacity: 0; }
  28% { opacity: 0.92; }
  58% { opacity: 0.52; }
  100% { opacity: 0; }
}
@keyframes scene-iris { 0% { clip-path: circle(8% at 50% 55%); } 100% { clip-path: circle(76% at 50% 55%); } }
@keyframes system-enter { from { opacity: 0; transform: translateY(26px) scale(0.975); filter: blur(6px); } to { opacity: 1; transform: translateY(0) scale(1); filter: blur(0); } }
@keyframes orbit-enter {
  from { opacity: 0; transform: scale(0.82); filter: blur(6px); }
  to { opacity: 1; transform: scale(1); filter: blur(0); }
}
@keyframes stage-rise {
  from { opacity: 0; transform: translateY(10px); filter: blur(4px); }
  to { opacity: 1; transform: translateY(0); filter: blur(0); }
}
@keyframes step-enter { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
@keyframes orbit-spin { to { transform: rotate(360deg); } }
@keyframes orbit-spin-reverse { to { transform: rotate(-360deg); } }
@keyframes core-pulse { 0%, 100% { box-shadow: 0 8px 28px rgba(18, 42, 38, 0.1); } 50% { box-shadow: 0 8px 36px rgba(61, 156, 131, 0.22); } }
@keyframes grid-drift { to { background-position: 56px 56px; } }

@media (max-width: 600px) {
  .startup-header, .startup-footer { padding: 22px; }
  .startup-signature-caption, .startup-build { display: none; }
  .system-scene h1 { font-size: 22px; }
  .brand-meta { display: none; }
  .brand-title { font-size: 42px; }
}

@media (prefers-reduced-motion: reduce) {
  .startup-splash,
  .startup-splash.startup-fade-leave-active,
  .brand-scene,
  .system-scene,
  .startup-main,
  .progress-track span { transition: none; }
  .phase-system .startup-main { animation: none; clip-path: none; }
  .phase-system .system-scene { opacity: 1; transform: none; filter: none; }
  .phase-system .system-surface { opacity: 1; clip-path: none; animation: none; }
  .startup-atmosphere,
  .startup-grid,
  .startup-scanline,
  .startup-wipe,
  .startup-flare,
  .brand-halo,
  .brand-ghost,
  .brand-lockup,
  .startup-orbit,
  .startup-kicker,
  .system-scene h1,
  .startup-subtitle,
  .startup-progress,
  .startup-steps,
  .startup-orbit::before,
  .orbit-ring,
  .orbit-aura,
  .orbit-core,
  .startup-steps li { animation: none; }
  .phase-system .startup-steps li { opacity: 1; transform: none; }
}
</style>
