<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import {
  buildDiffDisplay,
  type DiffDisplayHunk,
  type DiffDisplayLine,
  type DiffHunk
} from '../../../shared/diffHunks'
import type { FileDiffReview } from '../lib/diffReview'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  visible: boolean
  review: FileDiffReview | null
}>()

const emit = defineEmits<{
  close: []
  jump: [hunk: DiffHunk]
}>()

const closeRef = ref<HTMLButtonElement | null>(null)
const viewMode = ref<'split' | 'unified'>('split')
const copyState = ref('')
let copyTimer: number | null = null
let previousBodyOverflow = ''

const displayHunks = computed<DiffDisplayHunk[]>(() => {
  const review = props.review
  if (!review) return []
  return buildDiffDisplay(review.before, review.after, 3)
})

const unifiedText = computed(() => {
  const review = props.review
  if (!review) return ''
  const lines = [`--- a/${review.path}`, `+++ b/${review.path}`]
  for (const hunk of displayHunks.value) {
    lines.push(hunk.header)
    for (const line of hunk.unifiedLines) {
      const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '
      lines.push(`${sign}${line.text}`)
    }
  }
  return lines.join('\n')
})

const totals = computed(() => {
  const review = props.review
  if (!review) return { added: 0, removed: 0 }
  let added = 0
  let removed = 0
  for (const hunk of review.hunks) {
    added += hunk.newCount
    removed += hunk.oldLines.length
  }
  return { added, removed }
})

function close(): void {
  emit('close')
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.visible) return
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  }
}

function hunkOf(id: string): DiffHunk | null {
  return props.review?.hunks.find((item) => item.id === id) ?? null
}

function jumpTo(id: string): void {
  const hunk = hunkOf(id)
  if (hunk) emit('jump', hunk)
}

function signOf(line: DiffDisplayLine | null): string {
  if (!line) return ''
  if (line.kind === 'del') return '-'
  if (line.kind === 'add') return '+'
  return ' '
}

async function copyUnified(): Promise<void> {
  try {
    await navigator.clipboard.writeText(unifiedText.value)
    copyState.value = '已复制'
  } catch {
    copyState.value = '复制失败'
  }
  if (copyTimer !== null) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    copyState.value = ''
    copyTimer = null
  }, 1600)
}

watch(
  () => props.visible,
  (visible) => {
    if (typeof document === 'undefined') return
    if (visible) {
      previousBodyOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      window.addEventListener('keydown', onKeydown)
      void nextTick(() => closeRef.value?.focus())
    } else {
      document.body.style.overflow = previousBodyOverflow
      window.removeEventListener('keydown', onKeydown)
    }
  },
  { immediate: true }
)

onUnmounted(() => {
  if (typeof document !== 'undefined') document.body.style.overflow = previousBodyOverflow
  window.removeEventListener('keydown', onKeydown)
  if (copyTimer !== null) window.clearTimeout(copyTimer)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible && review"
      class="diff-compare-overlay"
      role="presentation"
      @click.self="close"
    >
      <section class="diff-compare-dialog" role="dialog" aria-modal="true" aria-label="AI 修改前后对比">
        <header class="diff-compare-head">
          <div class="diff-compare-title">
            <b>修改前后对比</b>
            <span class="diff-compare-path" :title="review.path">{{ review.path }}</span>
          </div>
          <div class="diff-compare-totals">
            <em class="add">+{{ totals.added }}</em>
            <em class="del">-{{ totals.removed }}</em>
            <span>{{ displayHunks.length }} 处</span>
          </div>
          <div class="diff-view-switch" role="group" aria-label="Diff 视图">
            <button
              type="button"
              :class="{ active: viewMode === 'split' }"
              @click="viewMode = 'split'"
            >
              并排
            </button>
            <button
              type="button"
              :class="{ active: viewMode === 'unified' }"
              @click="viewMode = 'unified'"
            >
              统一
            </button>
          </div>
          <button type="button" class="diff-copy-btn" @click="copyUnified">
            {{ copyState || '复制 unified' }}
          </button>
          <button ref="closeRef" type="button" class="diff-compare-close" title="关闭 (Esc)" @click="close">
            <AppIcon name="close" :size="15" />
          </button>
        </header>

        <div class="diff-compare-body">
          <div v-if="!displayHunks.length" class="diff-compare-empty">这份文件的修改已经全部处理完。</div>

          <article v-for="(hunk, index) in displayHunks" :key="hunk.id" class="diff-compare-hunk">
            <header class="diff-hunk-title">
              <b>第 {{ index + 1 }} 处</b>
              <code class="diff-hunk-range">{{ hunk.header }}</code>
              <span class="diff-hunk-pos">原第 {{ hunk.oldStart }} 行 → 新第 {{ hunk.newStart }} 行</span>
              <button type="button" @click="jumpTo(hunk.id)">在编辑器中定位</button>
            </header>

            <div v-if="viewMode === 'split'" class="diff-split">
              <div class="diff-split-head" aria-hidden="true">
                <span>修改前</span>
                <span>修改后</span>
              </div>
              <div
                v-for="(row, rowIndex) in hunk.splitRows"
                :key="`${hunk.id}-row-${rowIndex}`"
                class="diff-split-row"
                :data-kind="row.kind"
              >
                <div
                  class="diff-cell before diff-hunk-side"
                  :class="[
                    row.left ? `is-${row.left.kind}` : 'is-empty',
                    row.left?.kind === 'del' ? 'diff-code-line del' : ''
                  ]"
                >
                  <span class="diff-line-no">{{ row.left?.oldNo ?? '' }}</span>
                  <span class="diff-line-sign">{{ signOf(row.left) }}</span>
                  <code>{{ row.left?.text || ' ' }}</code>
                </div>
                <div
                  class="diff-cell after diff-hunk-side"
                  :class="[
                    row.right ? `is-${row.right.kind}` : 'is-empty',
                    row.right?.kind === 'add' ? 'diff-code-line add' : ''
                  ]"
                >
                  <span class="diff-line-no">{{ row.right?.newNo ?? '' }}</span>
                  <span class="diff-line-sign">{{ signOf(row.right) }}</span>
                  <code>{{ row.right?.text || ' ' }}</code>
                </div>
              </div>
            </div>

            <div v-else class="diff-unified">
              <div
                v-for="(line, lineIndex) in hunk.unifiedLines"
                :key="`${hunk.id}-line-${lineIndex}`"
                class="diff-unified-line"
                :class="`is-${line.kind}`"
              >
                <span class="diff-line-no">{{ line.oldNo ?? '' }}</span>
                <span class="diff-line-no">{{ line.newNo ?? '' }}</span>
                <span class="diff-line-sign">{{ signOf(line) }}</span>
                <code>{{ line.text || ' ' }}</code>
              </div>
            </div>
          </article>
        </div>

        <footer class="diff-compare-foot">
          标准 unified diff：@@ 头 + 3 行上下文；红色为删除，绿色为新增。逐段接受 / 拒绝仍在编辑器顶部操作。
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.diff-compare-overlay {
  position: fixed;
  inset: 0;
  z-index: 2600;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(15, 23, 42, 0.48);
  backdrop-filter: blur(2px);
}

.diff-compare-dialog {
  display: flex;
  flex-direction: column;
  width: min(1180px, 100%);
  max-height: min(820px, 100%);
  overflow: hidden;
  border: 1px solid var(--md-border);
  border-radius: 14px;
  background: var(--md-surface);
  box-shadow: 0 24px 80px rgba(15, 23, 42, 0.28);
}

.diff-compare-head {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--md-border);
  background: var(--md-soft-bg);
}

.diff-compare-title {
  display: flex;
  min-width: 0;
  align-items: baseline;
  gap: 10px;
}

.diff-compare-title b {
  flex: 0 0 auto;
  font-size: 14px;
}

.diff-compare-path {
  overflow: hidden;
  color: var(--el-text-color-secondary);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.diff-compare-totals {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.diff-compare-totals em {
  font-style: normal;
  font-weight: 700;
}

.diff-compare-totals em.add {
  color: #1f883d;
}

.diff-compare-totals em.del {
  color: #cf222e;
}

.diff-view-switch {
  display: inline-flex;
  flex: 0 0 auto;
  padding: 2px;
  border: 1px solid var(--md-border);
  border-radius: 7px;
  background: var(--md-surface);
}

.diff-view-switch button,
.diff-copy-btn {
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.diff-view-switch button {
  padding: 4px 9px;
}

.diff-view-switch button.active {
  background: var(--md-soft-bg);
  color: var(--el-text-color-primary);
  font-weight: 600;
}

.diff-copy-btn {
  flex: 0 0 auto;
  padding: 5px 9px;
  border: 1px solid var(--md-border);
  background: var(--md-surface);
}

.diff-copy-btn:hover {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
}

.diff-compare-close {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
}

.diff-compare-close:hover {
  border-color: var(--md-border);
  background: var(--md-surface);
  color: var(--el-text-color-primary);
}

.diff-compare-body {
  flex: 1;
  min-height: 0;
  padding: 14px 16px 18px;
  overflow: auto;
  overscroll-behavior: contain;
}

.diff-compare-empty {
  padding: 48px 0;
  color: var(--el-text-color-secondary);
  text-align: center;
  font-size: 13px;
}

.diff-compare-hunk {
  overflow: hidden;
  margin-bottom: 14px;
  border: 1px solid var(--md-border);
  border-radius: 9px;
  background: var(--md-surface);
}

.diff-compare-hunk:last-child {
  margin-bottom: 0;
}

.diff-hunk-title {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 11px;
  border-bottom: 1px solid var(--md-border);
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: 11.5px;
}

.diff-hunk-title b {
  color: var(--el-text-color-primary);
  font-size: 12px;
}

.diff-hunk-range {
  color: var(--el-text-color-regular);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
}

.diff-hunk-pos {
  margin-left: 2px;
}

.diff-hunk-title button {
  margin-left: auto;
  padding: 2px 8px;
  border: 1px solid var(--md-border);
  border-radius: 5px;
  background: var(--md-surface);
  color: var(--el-text-color-regular);
  font-size: 11px;
  cursor: pointer;
}

.diff-hunk-title button:hover {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
}

.diff-split-head,
.diff-split-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
}

.diff-split-head {
  border-bottom: 1px solid var(--md-border);
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
}

.diff-split-head span {
  padding: 4px 10px;
}

.diff-split-head span + span {
  border-left: 1px solid var(--md-border);
}

.diff-split-row + .diff-split-row .diff-cell {
  border-top: 1px solid color-mix(in srgb, var(--md-border) 45%, transparent);
}

.diff-cell {
  display: grid;
  min-width: 0;
  grid-template-columns: 44px 16px minmax(0, 1fr);
  align-items: start;
  padding: 0 8px 0 0;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  line-height: 1.6;
}

.diff-cell.after {
  border-left: 1px solid var(--md-border);
}

.diff-cell.is-del {
  background: color-mix(in srgb, #f85149 12%, transparent);
}

.diff-cell.is-add {
  background: color-mix(in srgb, #2da44e 13%, transparent);
}

.diff-cell.is-empty {
  background: color-mix(in srgb, var(--md-soft-bg) 55%, transparent);
}

.diff-unified {
  padding: 4px 0;
  overflow: auto;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  line-height: 1.6;
}

.diff-unified-line {
  display: grid;
  min-width: 540px;
  grid-template-columns: 44px 44px 16px minmax(0, 1fr);
  padding: 0 10px 0 0;
}

.diff-unified-line.is-del {
  background: color-mix(in srgb, #f85149 12%, transparent);
}

.diff-unified-line.is-add {
  background: color-mix(in srgb, #2da44e 13%, transparent);
}

.diff-line-no {
  padding-right: 7px;
  color: color-mix(in srgb, var(--el-text-color-secondary) 78%, transparent);
  text-align: right;
  user-select: none;
}

.diff-line-sign {
  font-weight: 700;
  text-align: center;
  user-select: none;
}

.is-del .diff-line-sign {
  color: #cf222e;
}

.is-add .diff-line-sign {
  color: #1f883d;
}

.diff-cell code,
.diff-unified-line code {
  min-width: 0;
  color: var(--el-text-color-primary);
  font: inherit;
  white-space: pre-wrap;
  word-break: break-word;
}

.diff-compare-foot {
  flex: 0 0 auto;
  padding: 9px 16px;
  border-top: 1px solid var(--md-border);
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
  font-size: 11.5px;
}

@media (max-width: 760px) {
  .diff-compare-overlay {
    padding: 10px;
  }

  .diff-compare-title b,
  .diff-view-switch,
  .diff-copy-btn {
    display: none;
  }

  .diff-split-head,
  .diff-split-row {
    grid-template-columns: minmax(0, 1fr);
  }

  .diff-cell.after {
    border-top: 1px solid var(--md-border);
    border-left: 0;
  }

  .diff-split-head span + span {
    border-top: 1px solid var(--md-border);
    border-left: 0;
  }
}
</style>
