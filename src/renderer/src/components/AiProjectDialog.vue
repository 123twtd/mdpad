<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { deleteAiProject, saveAiProject } from '../aiWorkspace'
import type { AgentProject } from '../../../shared/types'

const props = defineProps<{
  modelValue: boolean
  project?: AgentProject | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [project: AgentProject]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const draft = reactive({ name: '', paths: [] as string[], profile: '' })
const busy = ref(false)
const distilling = ref(false)

watch(
  () => props.modelValue,
  async (open) => {
    if (!open) return
    draft.name = props.project?.name || ''
    draft.paths = props.project ? [...props.project.paths] : []
    draft.profile = ''
    if (props.project?.id) {
      try {
        draft.profile = await window.mdpad.agent.readMemoryProfile('project', props.project.id)
      } catch {
        draft.profile = ''
      }
    }
  },
  { immediate: true }
)

async function distillProjectMemory(): Promise<void> {
  if (!props.project?.id || distilling.value) return
  distilling.value = true
  try {
    const res = await window.mdpad.agent.distillMemories('project', props.project.id)
    if (res.ok && typeof res.content === 'string') {
      draft.profile = res.content
      ElMessage.success(res.message)
    } else {
      ElMessage.warning(res.message)
    }
  } catch (error) {
    ElMessage.error(String((error as Error).message || error))
  } finally {
    distilling.value = false
  }
}

async function pickPath(): Promise<void> {
  const picked = await window.mdpad.agent.pickDirectory()
  if (!picked) return
  if (!draft.paths.includes(picked)) draft.paths.push(picked)
}

function removePath(index: number): void {
  draft.paths.splice(index, 1)
}

async function save(): Promise<void> {
  try {
    busy.value = true
    // 展开成普通数组，避免把 Vue reactive Proxy 通过 IPC 传给主进程。
    const project = await saveAiProject({
      id: props.project?.id,
      name: draft.name,
      paths: [...draft.paths]
    })
    if (project.id && (draft.profile.trim() || props.project?.id)) {
      await window.mdpad.agent.saveMemoryProfile('project', draft.profile, project.id).catch(() => undefined)
    }
    emit('saved', project)
    visible.value = false
  } catch (error) {
    ElMessage.error(String((error as Error).message || error))
  } finally {
    busy.value = false
  }
}

async function remove(): Promise<void> {
  const project = props.project
  if (!project) return
  try {
    await ElMessageBox.confirm(
      `删除项目「${project.name}」后，里面的对话会转为无项目对话，历史不会丢。`,
      '删除项目',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
    )
    await deleteAiProject(project.id)
    visible.value = false
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(String((error as Error).message || error))
  }
}
</script>

<template>
  <el-dialog v-model="visible" :title="props.project ? '项目设置' : '新建项目'" width="460px" append-to-body>
    <div class="ai-project-form">
      <label>
        <span>项目名称</span>
        <el-input v-model="draft.name" placeholder="例如 MdPad 本体" size="small" />
      </label>
      <div class="ai-project-paths">
        <div class="ai-project-paths-head">
          <span>挂载目录（可选）</span>
          <span class="hint">添加后 AI 可读写这些目录；第一个是主工作区</span>
        </div>
        <p v-if="!draft.paths.length" class="empty">不添加目录也可以。项目会使用「设置 → AI → 默认工作区」里的路径，对话历史仍保存在 MdPad 数据目录。</p>
        <div v-for="(item, index) in draft.paths" :key="item" class="path-row">
          <span :title="item">{{ item }}</span>
          <button type="button" @click="removePath(index)">移除</button>
        </div>
        <el-button size="small" plain @click="pickPath">添加目录</el-button>
      </div>
      <div v-if="props.project?.fileIndex?.length" class="ai-project-index">
        <strong>分类文件索引 · {{ props.project.fileIndex.length }} 个</strong>
        <span>这些文件在项目目录之外，只按精确路径额外放行读写；不会把它们的父目录整体开放。</span>
      </div>
      <div v-if="props.project?.id" class="ai-project-memory">
        <div class="ai-project-memory-head">
          <span>项目知识画像（仅本项目生效）</span>
          <el-button size="small" plain :loading="distilling" @click="distillProjectMemory">
            ✨ 从本项目对话提炼
          </el-button>
        </div>
        <textarea
          v-model="draft.profile"
          class="ai-project-profile-area"
          placeholder="## 项目概况&#10;- ...&#10;&#10;## 关键文档与结构&#10;- ...&#10;&#10;## 已定决策&#10;- ..."
        ></textarea>
      </div>
      <p class="ai-project-help">项目里的挂载目录对 AI 都可读写；也可以不挂目录，此时使用「设置 → AI」里的默认工作区。项目可以建多个对话，删除项目只把对话转为无项目对话，历史不会丢。</p>
    </div>
    <template #footer>
      <div class="ai-project-foot">
        <el-button v-if="props.project" type="danger" text @click="remove">删除项目</el-button>
        <span class="grow"></span>
        <el-button size="small" @click="visible = false">取消</el-button>
        <el-button size="small" type="primary" :loading="busy" @click="save">保存</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.ai-project-form { display: flex; flex-direction: column; gap: 14px; font-size: 12px; }
.ai-project-form label { display: flex; flex-direction: column; gap: 6px; }
.ai-project-paths { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--el-border-color-lighter); border-radius: 8px; background: var(--el-fill-color-lighter); }
.ai-project-paths-head { display: flex; flex-direction: column; gap: 3px; }
.ai-project-paths-head .hint { color: var(--el-text-color-secondary); font-size: 11px; }
.ai-project-paths .empty { margin: 0; color: var(--el-text-color-secondary); font-size: 11px; }
.path-row { display: flex; align-items: center; gap: 8px; padding: 5px 7px; border-radius: 5px; background: var(--el-bg-color); }
.path-row span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
.path-row button { border: 0; background: transparent; color: var(--el-color-danger); font-size: 11px; cursor: pointer; }
.ai-project-help { margin: 0; color: var(--el-text-color-secondary); font-size: 11px; line-height: 1.5; }
.ai-project-index { display: flex; flex-direction: column; gap: 4px; padding: 9px 10px; border: 1px solid color-mix(in srgb, var(--el-color-primary) 22%, transparent); border-radius: 7px; background: color-mix(in srgb, var(--el-color-primary) 5%, transparent); font-size: 11px; line-height: 1.5; }
.ai-project-index strong { color: var(--el-color-primary); font-size: 11.5px; font-weight: 600; }
.ai-project-index span { color: var(--el-text-color-secondary); }
.ai-project-memory { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 1px solid var(--el-border-color-lighter); border-radius: 8px; background: var(--el-fill-color-lighter); }
.ai-project-memory-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-weight: 500; }
.ai-project-profile-area { box-sizing: border-box; width: 100%; min-height: 110px; resize: vertical; padding: 8px; border: 1px solid var(--el-border-color); border-radius: 6px; background: var(--el-bg-color); color: inherit; font: 11.5px/1.5 ui-monospace, Consolas, monospace; }
.ai-project-foot { display: flex; align-items: center; width: 100%; gap: 8px; }
.ai-project-foot .grow { flex: 1; }
</style>
