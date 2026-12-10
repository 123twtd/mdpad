<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import AppIcon from './AppIcon.vue'
import AiProjectDialog from './AiProjectDialog.vue'
import ProjectDeleteDialog from './ProjectDeleteDialog.vue'
import { openAiWorkbench, sidebarAiOpen, updateSettings, updateFloatingPanel } from '../store'
import { fitContextMenuPosition } from '../utils/contextMenuPosition'
import { bindContextMenuDismiss } from '../utils/contextMenuDismiss'
import {
  aiActiveConversationId,
  aiActiveProjectId,
  aiArchivedProjects,
  aiProjects,
  aiScopeNotice,
  aiVisibleProjects,
  archiveAiProject,
  bootstrapAiScope,
  conversationsOf,
  createAiConversation,
  deleteAiConversation,
  isConversationRunning,
  refreshAiWorkspace,
  renameAiConversation,
  reorderAiConversations,
  selectAiConversation,
  selectAiProject
} from '../aiWorkspace'
import type { AgentConversationMeta, AgentProject } from '../../../shared/types'

interface ProjectGroup {
  id: string | null
  name: string
  paths: string[]
  count: number
  fileCount: number
  archived: boolean
}

const dialogOpen = ref(false)
const editingProject = ref<AgentProject | null>(null)
const deleteOpen = ref(false)
const deleteTarget = ref<AgentProject | null>(null)
const showArchived = ref(false)

const contextMenuVisible = ref(false)
const contextMenuX = ref(0)
const contextMenuY = ref(0)
const contextMenuRef = ref<HTMLElement | null>(null)
const contextMenuConversation = ref<AgentConversationMeta | null>(null)
let unbindCtxDismiss: (() => void) | null = null

const projectMenuVisible = ref(false)
const projectMenuX = ref(0)
const projectMenuY = ref(0)
const projectMenuRef = ref<HTMLElement | null>(null)
const projectMenuGroup = ref<ProjectGroup | null>(null)
let unbindProjectMenuDismiss: (() => void) | null = null


const projectGroups = computed<ProjectGroup[]>(() =>
  aiVisibleProjects.value.map((project) => ({
    id: project.id,
    name: project.name,
    paths: project.paths,
    count: visibleConversations(project.id).length,
    fileCount: project.fileIndex?.length ?? 0,
    archived: false
  }))
)

/**
 * 无项目对话固定为一条“主对话”：不再有“普通对话”文件夹，也不允许
 * 在它下面继续新建第二层对话。数据仍是 projectId=null 的普通对话。
 */
const mainConversation = computed<AgentConversationMeta | null>(() => conversationsOf(null)[0] || null)
// 老数据或删除项目后可能留下多条无项目对话；它们平铺成顶层行，不再套“普通对话”文件夹。
const extraMainConversations = computed<AgentConversationMeta[]>(() => {
  const main = mainConversation.value
  return conversationsOf(null).filter((item) => item.id !== main?.id)
})

const archivedGroups = computed<ProjectGroup[]>(() =>
  aiArchivedProjects.value.map((project) => ({
    id: project.id,
    name: project.name,
    paths: project.paths,
    count: visibleConversations(project.id).length,
    fileCount: project.fileIndex?.length ?? 0,
    archived: true
  }))
)

const totalConversations = computed(
  () =>
    (mainConversation.value ? 1 : 0) +
    extraMainConversations.value.length +
    projectGroups.value.reduce((sum, group) => sum + group.count, 0)
)

/* ---------- 对话拖拽：只允许同项目内换位 ---------- */
const draggingConversationId = ref('')
const draggingProjectId = ref<string | null>(null)
const dragOverConversationId = ref('')
const dragOverPosition = ref<'before' | 'after'>('before')

function canDragConversation(): boolean {
  return true
}

function onConversationDragStart(event: DragEvent, conversation: AgentConversationMeta): void {
  if (!canDragConversation()) {
    event.preventDefault()
    return
  }
  draggingConversationId.value = conversation.id
  draggingProjectId.value = conversation.projectId
  dragOverConversationId.value = ''
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(
      'application/x-mdpad-ai-conversation',
      JSON.stringify({ id: conversation.id, projectId: conversation.projectId })
    )
  }
}

function onConversationDragOver(event: DragEvent, conversation: AgentConversationMeta): void {
  const sameProject =
    draggingConversationId.value &&
    conversation.projectId === draggingProjectId.value &&
    conversation.id !== draggingConversationId.value
  // 不 preventDefault，浏览器就不会把这个项目当作可投放目标；跨项目拖拽到这里自然失效。
  if (!sameProject) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  dragOverConversationId.value = conversation.id
  dragOverPosition.value = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

async function onConversationDrop(event: DragEvent, conversation: AgentConversationMeta): Promise<void> {
  if (!draggingConversationId.value || conversation.projectId !== draggingProjectId.value) return
  event.preventDefault()
  const draggedId = draggingConversationId.value
  const projectId = draggingProjectId.value
  const position = dragOverPosition.value
  clearConversationDrag()
  await reorderAiConversations(projectId, draggedId, conversation.id, position)
}

function clearConversationDrag(): void {
  draggingConversationId.value = ''
  draggingProjectId.value = null
  dragOverConversationId.value = ''
}

function onConversationDragLeave(event: DragEvent, conversation: AgentConversationMeta): void {
  if (dragOverConversationId.value !== conversation.id) return
  const related = event.relatedTarget as Node | null
  if (related && (event.currentTarget as HTMLElement).contains(related)) return
  dragOverConversationId.value = ''
}

function conversationDragClass(conversation: AgentConversationMeta): Record<string, boolean> {
  return {
    dragging: draggingConversationId.value === conversation.id,
    'drop-before': dragOverConversationId.value === conversation.id && dragOverPosition.value === 'before',
    'drop-after': dragOverConversationId.value === conversation.id && dragOverPosition.value === 'after'
  }
}

function visibleConversations(projectId: string | null): ReturnType<typeof conversationsOf> {
  return conversationsOf(projectId).filter(
    (item) => item.turns > 0 || item.id === aiActiveConversationId.value || item.title !== '新对话'
  )
}

onMounted(async () => {
  try {
    await bootstrapAiScope()
    await refreshAiWorkspace()
  } catch (error) {
    aiScopeNotice.value = (error as Error).message
  }
})

async function toggleAi(): Promise<void> {
  sidebarAiOpen.value = !sidebarAiOpen.value
  await updateSettings({ sidebarAiOpen: sidebarAiOpen.value })
}

async function openPanel(): Promise<void> {
  await updateFloatingPanel('component-1', { open: true, collapsed: false })
}

async function chooseProject(projectId: string | null): Promise<void> {
  await selectAiProject(projectId)
  await openPanel()
}

async function chooseConversation(id: string): Promise<void> {
  await selectAiConversation(id)
  await openPanel()
}

async function chooseMainConversation(): Promise<void> {
  const conversation = mainConversation.value
  if (conversation) await selectAiConversation(conversation.id)
  else await selectAiProject(null)
  await openPanel()
}

async function newConversation(projectId: string | null): Promise<void> {
  await createAiConversation(projectId)
  await openPanel()
}

function newProject(): void {
  editingProject.value = null
  dialogOpen.value = true
}

function editProject(project: AgentProject): void {
  editingProject.value = project
  dialogOpen.value = true
}

async function onProjectSaved(): Promise<void> {
  await refreshAiWorkspace()
}

function closeContextMenu(): void {
  contextMenuVisible.value = false
  unbindCtxDismiss?.()
  unbindCtxDismiss = null
}

function closeProjectMenu(): void {
  projectMenuVisible.value = false
  unbindProjectMenuDismiss?.()
  unbindProjectMenuDismiss = null
}

onBeforeUnmount(() => {
  unbindCtxDismiss?.()
  unbindCtxDismiss = null
  unbindProjectMenuDismiss?.()
  unbindProjectMenuDismiss = null
})

function openConversationContextMenu(e: MouseEvent, conversation: AgentConversationMeta): void {
  e.preventDefault()
  closeProjectMenu()
  unbindCtxDismiss?.()
  contextMenuConversation.value = conversation
  contextMenuX.value = e.clientX
  contextMenuY.value = e.clientY
  contextMenuVisible.value = true
  void nextTick(() => {
    const pos = fitContextMenuPosition(contextMenuRef.value, e.clientX, e.clientY)
    if (!pos) return
    contextMenuX.value = pos.left
    contextMenuY.value = pos.top
  })
  unbindCtxDismiss = bindContextMenuDismiss(closeContextMenu)
}

/* ---------- 项目菜单：项目行不再只靠 hover 齿轮 ---------- */

function openProjectMenu(e: MouseEvent, group: ProjectGroup): void {
  e.preventDefault()
  e.stopPropagation()
  closeContextMenu()
  unbindProjectMenuDismiss?.()
  projectMenuGroup.value = group
  projectMenuX.value = e.clientX
  projectMenuY.value = e.clientY
  projectMenuVisible.value = true
  void nextTick(() => {
    const pos = fitContextMenuPosition(projectMenuRef.value, e.clientX, e.clientY)
    if (!pos) return
    projectMenuX.value = pos.left
    projectMenuY.value = pos.top
  })
  unbindProjectMenuDismiss = bindContextMenuDismiss(closeProjectMenu)
}

function newConversationFromProjectMenu(): void {
  const group = projectMenuGroup.value
  closeProjectMenu()
  if (!group) return
  void newConversation(group.id)
}

function openPanelFromMenu(): void {
  closeProjectMenu()
  void openPanel()
}

function openAiSettingsFromMenu(): void {
  closeProjectMenu()
  openAiWorkbench()
}

function editProjectFromMenu(): void {
  const group = projectMenuGroup.value
  closeProjectMenu()
  if (!group?.id) return
  const project = aiProjects.value.find((item) => item.id === group.id)
  if (project) editProject(project)
}

async function copyProjectPaths(): Promise<void> {
  const group = projectMenuGroup.value
  closeProjectMenu()
  if (!group?.id) return
  const text = group.paths.length ? group.paths.join('\n') : '默认工作区（应用数据目录）'
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(group.paths.length ? '项目目录已复制' : '已复制默认工作区说明')
  } catch {
    ElMessage.error('复制失败，剪贴板不可用')
  }
}

function deleteProjectFromMenu(): void {
  const group = projectMenuGroup.value
  closeProjectMenu()
  if (!group?.id) return
  const project = aiProjects.value.find((item) => item.id === group.id)
  if (!project) return
  deleteTarget.value = project
  deleteOpen.value = true
}

function onProjectDeleted(result: { mode: string; conversations: number; exportPath: string | null }): void {
  if (result.mode === 'move') ElMessage.success(`已迁移 ${result.conversations} 个对话并删除项目`)
  else if (result.mode === 'export') ElMessage.success(`已导出 ${result.conversations} 个对话到 ${result.exportPath || 'ZIP'}，项目已删除`)
  else ElMessage.success(`项目及 ${result.conversations} 个对话已删除`)
}

async function archiveProjectFromMenu(): Promise<void> {
  const group = projectMenuGroup.value
  closeProjectMenu()
  if (!group?.id) return
  if (group.archived) {
    await archiveAiProject(group.id, false)
    ElMessage.success(`已恢复项目「${group.name}」`)
    return
  }
  try {
    await ElMessageBox.confirm(
      `归档「${group.name}」后，它会从默认项目列表收起；名称、目录、全部对话和继续运行的能力都保留，可随时恢复。`,
      '归档项目',
      { type: 'info', confirmButtonText: '归档', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  await archiveAiProject(group.id, true)
  ElMessage.success(`已归档「${group.name}」`)
}

async function restoreArchived(group: ProjectGroup): Promise<void> {
  if (!group.id) return
  await archiveAiProject(group.id, false)
  ElMessage.success(`已恢复项目「${group.name}」`)
}

function openConversationFromMenu(): void {
  const id = contextMenuConversation.value?.id
  closeContextMenu()
  if (id) void chooseConversation(id)
}

async function copyConversationTitle(): Promise<void> {
  const title = contextMenuConversation.value?.title
  closeContextMenu()
  if (!title) return
  try {
    await navigator.clipboard.writeText(title)
    ElMessage.success('对话标题已复制')
  } catch {
    ElMessage.error('复制失败，剪贴板不可用')
  }
}

async function renameConversationFromMenu(): Promise<void> {
  const conversation = contextMenuConversation.value
  closeContextMenu()
  if (!conversation) return
  try {
    const { value } = await ElMessageBox.prompt('输入新的对话标题', '重命名对话', {
      confirmButtonText: '重命名',
      cancelButtonText: '取消',
      inputValue: conversation.title,
      inputPlaceholder: '对话标题',
      inputValidator: (input) => (String(input ?? '').trim() ? true : '标题不能为空')
    })
    if (await renameAiConversation(conversation.id, value)) {
      ElMessage.success('对话已重命名')
    }
  } catch (error) {
    if (error instanceof Error) ElMessage.error(`重命名失败：${error.message}`)
  }
}

async function deleteConversationFromMenu(): Promise<void> {
  const conversation = contextMenuConversation.value
  closeContextMenu()
  if (!conversation || isConversationRunning(conversation.id)) return
  try {
    await ElMessageBox.confirm(
      `删除「${conversation.title}」？对话记录会从本机移除，无法恢复。`,
      '删除对话',
      {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        type: 'warning',
        confirmButtonClass: 'el-button--danger'
      }
    )
  } catch {
    return
  }
  try {
    if (await deleteAiConversation(conversation.id)) {
      ElMessage.success('对话已删除')
    }
  } catch (error) {
    if (error instanceof Error) ElMessage.error(`删除失败：${error.message}`)
  }
}
</script>

<template>
  <section class="ai-side" aria-label="AI 项目与对话">
    <div class="compact-head ai-side-head">
      <button
        class="compact-toggle"
        type="button"
        title="AI 项目与对话"
        :aria-expanded="sidebarAiOpen"
        @click="toggleAi"
      >
        <span class="compact-icon"><AppIcon name="message" :size="14" /></span>
        <span class="compact-title">AI 对话</span>
        <span class="compact-count">{{ totalConversations }}</span>
        <span class="compact-spacer"></span>
        <span class="compact-action">{{ sidebarAiOpen ? '收起' : '展开' }}</span>
        <AppIcon :name="sidebarAiOpen ? 'chevron-up' : 'chevron-down'" :size="13" :stroke-width="2" class="compact-chevron" />
      </button>
      <button class="ai-side-add" type="button" title="新建项目" aria-label="新建项目" @click.stop="newProject">
        <AppIcon name="folder-plus" :size="14" />
      </button>
    </div>

    <div v-show="sidebarAiOpen" class="ai-side-body">
      <div
        v-if="mainConversation"
        class="ai-main-row"
        :class="{
          active: !aiActiveProjectId && aiActiveConversationId === mainConversation.id,
          running: isConversationRunning(mainConversation.id)
        }"
        :data-conversation-id="mainConversation.id"
        role="button"
        tabindex="0"
        title="主对话：无项目对话，固定保留，不可改名、删除或归档"
        @click="chooseMainConversation"
        @keydown.enter.prevent="chooseMainConversation"
        @keydown.space.prevent="chooseMainConversation"
      >
        <span class="ai-main-icon"><AppIcon name="message" :size="12" /></span>
        <span class="ai-main-name">主对话</span>
        <span class="ai-main-turns">{{ isConversationRunning(mainConversation.id) ? '运行中' : mainConversation.turns }}</span>
      </div>
      <div
        v-for="conversation in extraMainConversations"
        :key="conversation.id"
        class="ai-main-row is-extra"
        :class="{
          active: !aiActiveProjectId && aiActiveConversationId === conversation.id,
          running: isConversationRunning(conversation.id)
        }"
        :data-conversation-id="conversation.id"
        role="button"
        tabindex="0"
        :title="`${conversation.title}${isConversationRunning(conversation.id) ? '（运行中）' : ''}：无项目对话，右键管理`"
        @click="chooseConversation(conversation.id)"
        @contextmenu="openConversationContextMenu($event, conversation)"
        @keydown.enter.prevent="chooseConversation(conversation.id)"
        @keydown.space.prevent="chooseConversation(conversation.id)"
      >
        <span class="ai-main-icon"><AppIcon name="message" :size="12" /></span>
        <span class="ai-main-name">{{ conversation.title }}</span>
        <span class="ai-main-turns">{{ isConversationRunning(conversation.id) ? '运行中' : conversation.turns }}</span>
      </div>

      <div v-for="group in projectGroups" :key="group.id ?? 'none'" class="ai-group">
        <div
          class="ai-group-row"
          :class="{ active: aiActiveProjectId === group.id }"
          @click="chooseProject(group.id)"
          @contextmenu="openProjectMenu($event, group)"
        >
          <span class="ai-group-icon">
            <AppIcon :name="group.id ? 'folder' : 'message'" :size="12" />
          </span>
          <span class="ai-group-name" :title="group.paths.length ? group.paths.join(' · ') : `${group.name} · 使用默认工作区`">{{ group.name }}</span>
          <span v-if="group.id && !group.paths.length" class="ai-group-paths">默认工作区</span>
          <span v-if="group.fileCount" class="ai-group-paths" :title="`分类文件索引 ${group.fileCount} 个`">索引 {{ group.fileCount }}</span>
          <span v-else-if="group.paths.length > 1" class="ai-group-paths">{{ group.paths.length }} 目录</span>
          <button
            class="ai-group-action"
            type="button"
            title="在这个项目下新建对话"
            aria-label="新建对话"
            @click.stop="newConversation(group.id)"
          >
            <AppIcon name="plus" :size="12" />
          </button>
          <button
            v-if="group.id"
            class="ai-group-action ai-group-settings"
            type="button"
            title="项目设置"
            aria-label="项目设置（名称与目录）"
            @click.stop="editProject(aiProjects.find((item) => item.id === group.id)!)"
          >
            <AppIcon name="settings" :size="12" />
          </button>
          <button
            class="ai-group-action ai-group-more"
            type="button"
            title="项目菜单"
            aria-label="项目菜单"
            @click.stop="openProjectMenu($event, group)"
          >
            <AppIcon name="more" :size="13" />
          </button>
        </div>

        <div
          v-for="conversation in visibleConversations(group.id)"
          :key="conversation.id"
          class="ai-conv-row-wrap"
          :class="conversationDragClass(conversation)"
          draggable="true"
          @dragstart="onConversationDragStart($event, conversation)"
          @dragover="onConversationDragOver($event, conversation)"
          @dragleave="onConversationDragLeave($event, conversation)"
          @drop="onConversationDrop($event, conversation)"
          @dragend="clearConversationDrag"
        >
          <button
            class="ai-conv-row"
            :class="{ active: aiActiveConversationId === conversation.id, running: isConversationRunning(conversation.id) }"
            type="button"
            :data-conversation-id="conversation.id"
            :title="`${conversation.title}${isConversationRunning(conversation.id) ? '（运行中）' : ''}；拖动可同项目排序，右键管理对话`"
            @click="chooseConversation(conversation.id)"
            @contextmenu="openConversationContextMenu($event, conversation)"
          >
            <span class="ai-conv-dot"></span>
            <span class="ai-conv-name">{{ conversation.title }}</span>
            <span class="ai-conv-turns">{{ isConversationRunning(conversation.id) ? '运行中' : conversation.turns }}</span>
          </button>
        </div>
        <div v-if="!group.count" class="ai-group-empty">还没有对话</div>
      </div>

      <div v-if="archivedGroups.length" class="ai-archive">
        <button class="ai-archive-toggle" type="button" @click="showArchived = !showArchived">
          <AppIcon name="archive" :size="12" />
          <span>已归档 {{ archivedGroups.length }}</span>
          <AppIcon :name="showArchived ? 'chevron-up' : 'chevron-down'" :size="12" />
        </button>
        <div v-if="showArchived" class="ai-archive-list">
          <div
            v-for="group in archivedGroups"
            :key="group.id ?? 'archived'"
            class="ai-group-row is-archived"
            :class="{ active: aiActiveProjectId === group.id }"
            @click="group.id && chooseProject(group.id)"
            @contextmenu="openProjectMenu($event, group)"
          >
            <span class="ai-group-icon"><AppIcon name="archive" :size="12" /></span>
            <span class="ai-group-name">{{ group.name }}</span>
            <span v-if="group.fileCount" class="ai-group-paths">索引 {{ group.fileCount }}</span>
            <span v-else class="ai-group-paths">{{ group.count }} 对话</span>
            <button
              class="ai-group-action ai-group-restore"
              type="button"
              title="取消归档"
              aria-label="取消归档"
              @click.stop="restoreArchived(group)"
            >
              <AppIcon name="refresh" :size="12" />
            </button>
            <button
              class="ai-group-action ai-group-more"
              type="button"
              title="已归档项目菜单"
              aria-label="已归档项目菜单"
              @click.stop="openProjectMenu($event, group)"
            >
              <AppIcon name="more" :size="13" />
            </button>
          </div>
        </div>
      </div>

      <p v-if="aiScopeNotice" class="ai-side-notice">{{ aiScopeNotice }}</p>
    </div>

    <AiProjectDialog v-model="dialogOpen" :project="editingProject" @saved="onProjectSaved" />
    <ProjectDeleteDialog
      v-model="deleteOpen"
      :project="deleteTarget"
      :projects="aiVisibleProjects"
      @deleted="onProjectDeleted"
    />

    <Teleport to="body">
      <div
        v-if="projectMenuVisible"
        ref="projectMenuRef"
        class="ctx-menu ai-project-menu"
        role="menu"
        :style="{ left: projectMenuX + 'px', top: projectMenuY + 'px', minWidth: '188px' }"
      >
        <div
          class="ctx-item"
          role="menuitem"
          @click="newConversationFromProjectMenu"
        >
          <AppIcon name="folder-plus" :size="13" /><span>新建对话</span>
        </div>
        <template v-if="projectMenuGroup?.id">
          <div
            class="ctx-item"
            role="menuitem"
            @click="editProjectFromMenu"
          >
            <AppIcon name="settings" :size="13" /><span>项目设置…</span>
          </div>
          <div class="ctx-item" role="menuitem" @click="openAiSettingsFromMenu">
            <AppIcon name="settings" :size="13" /><span>AI 工作台…</span>
          </div>
          <div class="ctx-item" role="menuitem" @click="copyProjectPaths">
            <AppIcon name="copy" :size="13" />
            <span>{{ projectMenuGroup.paths.length ? '复制项目目录' : '复制默认工作区说明' }}</span>
          </div>
          <div
            class="ctx-item"
            role="menuitem"
            @click="archiveProjectFromMenu"
          >
            <AppIcon :name="projectMenuGroup.archived ? 'refresh' : 'archive'" :size="13" />
            <span>{{ projectMenuGroup.archived ? '取消归档，移回项目列表' : '归档项目' }}</span>
          </div>
          <div class="ctx-divider"></div>
          <div
            class="ctx-item danger"
            role="menuitem"
            @click="deleteProjectFromMenu"
          >
            <AppIcon name="trash" :size="13" /><span>删除项目</span>
          </div>
        </template>
        <div v-else class="ctx-item" role="menuitem" @click="openPanelFromMenu">
          <AppIcon name="message" :size="13" /><span>打开 AI 面板</span>
        </div>
        <div v-if="!projectMenuGroup?.id" class="ctx-item" role="menuitem" @click="openAiSettingsFromMenu">
          <AppIcon name="settings" :size="13" /><span>AI 设置…</span>
        </div>
      </div>
    </Teleport>

    <Teleport to="body">
      <div
        v-if="contextMenuVisible"
        ref="contextMenuRef"
        class="ctx-menu ai-conv-menu"
        role="menu"
        :style="{ left: contextMenuX + 'px', top: contextMenuY + 'px', minWidth: '196px' }"
      >
        <div class="ctx-item" role="menuitem" @click="openConversationFromMenu">
          <AppIcon name="message" :size="13" /><span>打开对话</span>
        </div>
        <div
          class="ctx-item"
          role="menuitem"
          @click="renameConversationFromMenu"
        >
          <AppIcon name="pencil" :size="13" /><span>重命名…</span>
        </div>
        <div class="ctx-item" role="menuitem" @click="copyConversationTitle">
          <AppIcon name="copy" :size="13" /><span>复制标题</span>
        </div>
        <div class="ctx-divider"></div>
        <div
          class="ctx-item danger"
          :class="{ disabled: isConversationRunning(contextMenuConversation?.id) }"
          role="menuitem"
          @click="deleteConversationFromMenu"
        >
          <AppIcon name="trash" :size="13" /><span>删除对话</span>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.ai-side {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  border-bottom: 1px solid var(--md-line);
  background: var(--md-sidebar-bg);
}
.compact-head {
  display: flex;
  align-items: center;
  height: 34px;
  border-bottom: 1px solid var(--md-line);
  background: transparent;
}
.compact-toggle {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 8px 0 6px;
  border: 0;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: var(--md-font-body);
  text-align: left;
  cursor: pointer;
  transition: background 0.14s, color 0.14s;
}
.compact-toggle:hover { color: var(--el-text-color-primary); }
.compact-icon { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; flex-shrink: 0; }
.compact-title { flex-shrink: 0; color: var(--el-text-color-regular); font-weight: 600; letter-spacing: 0; }
.compact-count { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 5px; border: 1px solid transparent; border-radius: 6px; background: var(--md-soft-bg); color: var(--el-text-color-secondary); font-size: var(--md-font-caption); font-variant-numeric: tabular-nums; }
.compact-spacer { flex: 1; }
.compact-action { flex-shrink: 0; color: var(--el-text-color-secondary); font-size: var(--md-font-caption); }
.compact-chevron { flex-shrink: 0; color: var(--el-text-color-placeholder); }
.ai-side-head { padding-right: 4px; }
.ai-side-head .compact-toggle { flex: 1; }

/*
 * AI 区标题与分类 / 历史共用同一套平面分区带：透明底、一条极浅底线，
 * 不再标题左缘加主题强调线或灰底贴纸。
 */
.ai-side .compact-head.ai-side-head {
  flex-basis: 34px;
  height: 34px;
  border: 0;
  border-bottom: 1px solid var(--md-line);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}

.ai-side .compact-toggle { padding: 0 10px; }

.ai-side-add {
  flex: 0 0 var(--md-control-h-sm);
  display: grid;
  place-items: center;
  height: var(--md-control-h-sm);
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
}
.ai-side-add:hover { background: var(--md-hover); color: var(--el-text-color-primary); }
.ai-side-body {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
  overflow: auto;
  padding: 2px 6px 6px;
}
.ai-group { display: flex; flex-direction: column; }
.ai-main-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 28px;
  margin-bottom: 1px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-regular);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ai-main-row:hover { background: var(--md-hover); }
.ai-main-row.active { background: color-mix(in srgb, var(--el-color-primary) 9%, transparent); }
.ai-main-row.running .ai-main-icon { color: var(--el-color-success); animation: ai-side-pulse 1.4s ease-in-out infinite; }
.ai-main-row.running .ai-main-turns,
.ai-conv-row.running .ai-conv-turns { color: var(--el-color-success); opacity: 1; }
.ai-conv-row.running .ai-conv-dot { background: var(--el-color-success); opacity: 1; animation: ai-side-pulse 1.4s ease-in-out infinite; }
@keyframes ai-side-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .45; }
}
.ai-main-row:focus-visible { outline: 1px solid var(--el-color-primary); outline-offset: -1px; }
.ai-main-icon { display: grid; place-items: center; color: var(--el-text-color-secondary); }
.ai-main-name { flex: 1; min-width: 0; overflow: hidden; font-size: var(--md-font-meta); text-overflow: ellipsis; white-space: nowrap; }
.ai-main-turns { flex: 0 0 auto; font-size: var(--md-font-caption); opacity: 0.65; }
.ai-group-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  height: 28px;
  padding: 0 5px 0 7px;
  border-radius: 6px;
  color: var(--el-text-color-regular);
  cursor: pointer;
}
.ai-group-row:hover { background: var(--md-hover); }
.ai-group-row.active { background: color-mix(in srgb, var(--el-color-primary) 9%, transparent); }
.ai-group-icon { display: grid; place-items: center; color: var(--el-text-color-secondary); }
.ai-group-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--md-font-meta); }
.ai-group-paths { flex: 0 0 auto; color: var(--el-text-color-secondary); font-size: var(--md-font-caption); }
.ai-group-action {
  flex: 0 0 18px;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  opacity: 0;
}
.ai-group-row:hover .ai-group-action { opacity: 1; }
.ai-group-settings { opacity: 0.55; }
.ai-group-more { opacity: 0.55; }
.ai-group-row:hover .ai-group-more,
.ai-group-row.active .ai-group-more { opacity: 1; }
.ai-group-action:hover { background: var(--md-surface); color: var(--el-text-color-primary); }
.ai-group-action:disabled { cursor: default; opacity: 0.35; }
.ai-conv-row-wrap { position: relative; padding-left: 19px; }
.ai-conv-row-wrap[draggable='true'] { cursor: grab; }
.ai-conv-row-wrap[draggable='true']:active { cursor: grabbing; }
.ai-conv-row-wrap.dragging { opacity: 0.32; }
.ai-conv-row-wrap.drop-before::before,
.ai-conv-row-wrap.drop-after::after {
  position: absolute;
  right: 4px;
  left: 19px;
  height: 2px;
  border-radius: 2px;
  background: var(--el-color-primary);
  content: '';
  pointer-events: none;
}
.ai-conv-row-wrap.drop-before::before { top: -1px; }
.ai-conv-row-wrap.drop-after::after { bottom: -1px; }
.ai-conv-row-wrap.drop-before .ai-conv-row,
.ai-conv-row-wrap.drop-after .ai-conv-row { background: color-mix(in srgb, var(--el-color-primary) 7%, transparent); }
.ai-conv-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 24px;
  padding: 0 5px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--el-text-color-secondary);
  text-align: left;
  cursor: pointer;
}
.ai-conv-row:hover { background: var(--md-soft-bg); color: var(--el-text-color-regular); }
.ai-conv-row.active { background: color-mix(in srgb, var(--el-color-primary) 12%, transparent); color: var(--el-text-color-primary); }
.ai-conv-dot { flex: 0 0 4px; width: 4px; height: 4px; border-radius: 50%; background: currentColor; opacity: 0.5; }
.ai-conv-row.active .ai-conv-dot { opacity: 1; background: var(--el-color-primary); }
.ai-conv-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
.ai-conv-turns { flex: 0 0 auto; font-size: 9px; opacity: 0.65; }
.ai-group-empty { margin-left: 25px; padding: 2px 0 4px; color: var(--el-text-color-secondary); font-size: 10px; opacity: 0.7; }
.ai-archive { margin-top: 3px; border-top: 1px dashed color-mix(in srgb, var(--md-border) 60%, transparent); }
.ai-archive-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 25px;
  padding: 0 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--el-text-color-placeholder);
  font: inherit;
  font-size: 10px;
  text-align: left;
  cursor: pointer;
}
.ai-archive-toggle:hover { background: var(--md-soft-bg); color: var(--el-text-color-secondary); }
.ai-archive-toggle span { flex: 1; }
.ai-archive-list { padding-bottom: 2px; }
.ai-group-row.is-archived { opacity: 0.82; }
.ai-group-row.is-archived .ai-group-name { font-style: italic; }
.ai-group-restore { opacity: 0.45; }
.ai-group-row:hover .ai-group-restore { opacity: 1; }
.ai-side-notice { margin: 4px 6px 2px; color: var(--el-color-warning, #b7791f); font-size: 10px; line-height: 1.4; }
</style>
