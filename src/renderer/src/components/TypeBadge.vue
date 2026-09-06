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
    :style="{ backgroundColor: color, width: `${size || 14}px`, height: `${size || 14}px` }"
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
  border-radius: 3px;
  flex-shrink: 0;
}

.badge-icon {
  color: white;
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
}
</style>
