<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import AgentSettings from './AgentSettings.vue'
import AppIcon from './AppIcon.vue'
import { aiActiveProjectId } from '../aiWorkspace'
import { aiWorkbenchTab, aiWorkbenchVisible, bumpAiConfig } from '../store'
import type { AgentConfig } from '../../../shared/types'

const config = ref<AgentConfig | null>(null)
const loading = ref(false)
const error = ref('')

async function load(): Promise<void> {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    config.value = await window.mdpad.agent.getConfig()
  } catch (reason) {
    config.value = null
    error.value = String((reason as Error).message || reason)
    ElMessage.error(error.value)
  } finally {
    loading.value = false
  }
}

function onSaved(next: AgentConfig): void {
  config.value = { ...next }
  bumpAiConfig()
}

watch(aiWorkbenchVisible, (open) => {
  if (open) void load()
})
</script>

<template>
  <el-dialog
    v-model="aiWorkbenchVisible"
    width="min(1120px, 94vw)"
    top="3vh"
    :close-on-click-modal="false"
    destroy-on-close
    modal-class="ai-workbench-overlay"
    class="ai-workbench-dialog"
  >
    <template #header>
      <div class="ai-workbench-head">
        <span class="ai-workbench-mark"><AppIcon name="spark" :size="17" :stroke-width="1.6" /></span>
        <span class="ai-workbench-copy">
          <strong>AI 工作台</strong>
          <span>模型、提示词、权限、工具与团队；与通用设置分开</span>
        </span>
      </div>
    </template>
    <div class="ai-workbench-body">
      <div v-if="config" class="ai-workbench-embed">
        <AgentSettings :config="config" :project-id="aiActiveProjectId" :initial-tab="aiWorkbenchTab" @save="onSaved" />
      </div>
      <div v-else class="ai-workbench-state">
        {{ loading ? '正在读取 AI 配置…' : error ? `读取 AI 配置失败：${error}` : '暂无配置' }}
      </div>
    </div>
  </el-dialog>
</template>
