<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { deleteAiProject } from '../aiWorkspace'
import type { AgentProject, AgentProjectDeleteMode, AgentProjectDeleteResult } from '../../../shared/types'

const props = defineProps<{
  modelValue: boolean
  project: AgentProject | null
  /** 可迁入的其他项目；不含正在删除的项目 */
  projects: AgentProject[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  deleted: [result: AgentProjectDeleteResult]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const mode = ref<AgentProjectDeleteMode>('delete')
const targetProjectId = ref('')
const busy = ref(false)

const targetOptions = computed(() => props.projects.filter((item) => item.id !== props.project?.id))
const canMove = computed(() => targetOptions.value.length > 0)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    mode.value = 'delete'
    targetProjectId.value = targetOptions.value[0]?.id || ''
    busy.value = false
  }
)

async function confirmDelete(): Promise<void> {
  const project = props.project
  if (!project || busy.value) return
  if (mode.value === 'move' && !targetProjectId.value) {
    ElMessage.warning('先选择要迁入的项目')
    return
  }
  busy.value = true
  try {
    const result = await deleteAiProject(project.id, {
      mode: mode.value,
      targetProjectId: mode.value === 'move' ? targetProjectId.value : null
    })
    // 导出模式取消保存对话框时主进程返回 null：不删项目，留在本对话框让用户重选。
    if (!result) return
    emit('deleted', result)
    visible.value = false
  } catch (error) {
    ElMessage.error(`删除项目失败：${(error as Error).message}`)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="删除项目" width="520px" append-to-body>
    <div class="project-delete-body">
      <p class="project-delete-lead">
        删除项目「<b>{{ project?.name }}</b>」前，先决定这个项目里的对话怎么处理。
      </p>

      <label class="project-delete-option" :class="{ 'is-active': mode === 'delete' }">
        <input v-model="mode" type="radio" value="delete" />
        <span>
          <strong>删除所有对话</strong>
          <small>项目里的对话正文和记录一并删除，不可恢复。</small>
        </span>
      </label>

      <label
        class="project-delete-option"
        :class="{ 'is-active': mode === 'move', 'is-disabled': !canMove }"
      >
        <input v-model="mode" type="radio" value="move" :disabled="!canMove" />
        <span>
          <strong>迁移到其他项目</strong>
          <small v-if="canMove">对话会归入另一个项目，不会变成和项目并列的普通对话。</small>
          <small v-else>当前没有其他项目可选；先新建一个项目再迁移。</small>
          <select v-if="canMove" v-model="targetProjectId" class="project-delete-target" @click.stop>
            <option v-for="item in targetOptions" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select>
        </span>
      </label>

      <label class="project-delete-option" :class="{ 'is-active': mode === 'export' }">
        <input v-model="mode" type="radio" value="export" />
        <span>
          <strong>导出 ZIP 后删除</strong>
          <small>确认后选择保存位置；ZIP 写成功才删除项目和对话，导出失败会原样保留。</small>
        </span>
      </label>
    </div>

    <template #footer>
      <div class="project-delete-foot">
        <el-button size="small" @click="visible = false">取消</el-button>
        <el-button size="small" type="danger" :loading="busy" @click="confirmDelete">
          {{ mode === 'export' ? '导出并删除' : mode === 'move' ? '迁移并删除项目' : '删除项目' }}
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.project-delete-body { display: flex; flex-direction: column; gap: 9px; font-size: 12px; }
.project-delete-lead { margin: 0 0 3px; color: var(--el-text-color-regular); line-height: 1.6; }
.project-delete-option {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 11px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-lighter);
  cursor: pointer;
  transition: border-color .15s, background .15s;
}
.project-delete-option.is-active { border-color: color-mix(in srgb, var(--el-color-danger) 40%, var(--el-border-color)); background: color-mix(in srgb, var(--el-color-danger) 4%, var(--el-bg-color)); }
.project-delete-option.is-disabled { opacity: .55; cursor: not-allowed; }
.project-delete-option input { margin: 2px 0 0; accent-color: var(--el-color-danger); }
.project-delete-option > span { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 3px; }
.project-delete-option strong { font-size: 12px; font-weight: 600; color: var(--el-text-color-primary); }
.project-delete-option small { color: var(--el-text-color-secondary); font-size: 11px; line-height: 1.5; }
.project-delete-target { height: 28px; margin-top: 4px; padding: 0 7px; border: 1px solid var(--el-border-color); border-radius: 6px; background: var(--el-bg-color); color: inherit; font: inherit; }
.project-delete-foot { display: flex; justify-content: flex-end; gap: 8px; }
</style>
