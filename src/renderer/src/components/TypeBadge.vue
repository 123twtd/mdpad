<script setup lang="ts">
import type { FileCategory } from '../../../shared/types'
import { getFileCategoryLabel, getFileCategoryColor } from '../utils/fileCategory'

const props = defineProps<{
  category: FileCategory
  size?: number
  showLabel?: boolean
}>()

const label = getFileCategoryLabel(props.category)
const color = getFileCategoryColor(props.category)
</script>

<template>
  <span
    class="type-badge"
    :style="{
      backgroundColor: color + '14',
      borderColor: color + '3d',
      color,
      width: `${size || 14}px`,
      height: `${size || 14}px`
    }"
    :title="label"
  >
    <span class="badge-icon">{{ label.charAt(0) }}</span>
  </span>
</template>

<style scoped>
.type-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 4px;
  flex-shrink: 0;
  box-sizing: border-box;
}

.badge-icon {
  color: inherit;
  font-size: 8.5px;
  font-weight: 700;
  line-height: 1;
  opacity: 0.9;
}
</style>
