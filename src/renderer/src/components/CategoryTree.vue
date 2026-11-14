<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  categoryData,
  saveCategories,
  openFileInTab,
  activeTab,
  historyList,
  removeFileFromCategoryById,
  addFileToCategoryById,
  settings,
  updateSettings,
  countCategoryFiles,
  countCategoryNodes,
  getFileCategoryLabels
} from '../store'
import TypeBadge from './TypeBadge.vue'
import AppIcon from './AppIcon.vue'
import { detectFileCategory } from '../utils/fileCategory'
import { fileNameOf, normalizePathKey } from '../../../shared/pathUtils'
import type { CategoryNode } from '../../../shared/types'

/**
 * 虚拟分类面板：
 * - 任意层级分类，逐级缩进渲染；展开状态跨页签 / 重启保留
 * - 分类计数包含所有子分类中的唯一文件，不再只统计直接引用
 * - 文件以路径引用（不移动文件），失效文件在列表内标记
 * - 新建 / 重命名分类都必须输入名称，且同级不允许重名
 * - “添加当前文件”统一交给 App 的选择对话框，不再使用序号 prompt
 */

const emit = defineEmits<{
  'add-to-category': [filePath: string, fileName?: string]
}>()

function generateId(): string {
  return `cat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/* ---------- 展开与搜索 ---------- */

const expandedIds = ref<Set<string>>(new Set(settings.value.categoryExpandedIds))
const searchText = ref('')

function collectIds(nodes: CategoryNode[], set = new Set<string>()): Set<string> {
  for (const node of nodes) {
    set.add(node.id)
    collectIds(node.children, set)
  }
  return set
}

function persistExpanded(markInitialized = false): void {
  const ids = [...expandedIds.value]
  const patch: Record<string, unknown> = { categoryExpandedIds: ids }
  if (markInitialized) patch.categoryExpandInitialized = true
  void updateSettings(patch as never)
}

function replaceExpanded(next: Iterable<string>, markInitialized = false): void {
  expandedIds.value = new Set(next)
  persistExpanded(markInitialized)
}

function toggleExpand(nodeId: string): void {
  if (expandedIds.value.has(nodeId)) {
    const next = new Set(expandedIds.value)
    next.delete(nodeId)
    replaceExpanded(next)
  } else {
    const next = new Set(expandedIds.value)
    next.add(nodeId)
    replaceExpanded(next)
  }
}

function isExpanded(nodeId: string): boolean {
  return searchText.value.trim() ? true : expandedIds.value.has(nodeId)
}

onMounted(() => {
  // 首次使用：默认展开顶级分类；用户主动全部收起不会在重开时被重置
  if (!settings.value.categoryExpandInitialized) {
    const roots = categoryData.value.roots
    const rootIds = roots.map((node) => node.id)
    const valid = collectIds(roots)
    replaceExpanded(rootIds.filter((id) => valid.has(id)), true)
  } else {
    const valid = collectIds(categoryData.value.roots)
    const filtered = [...expandedIds.value].filter((id) => valid.has(id))
    if (filtered.length !== expandedIds.value.size) expandedIds.value = new Set(filtered)
  }
  void refreshFileStatus()
})

const filteredRoots = computed(() => {
  const keyword = searchText.value.trim().toLowerCase()
  if (!keyword) return categoryData.value.roots

  // 命中分类名或其下任一文件路径时保留该节点（含父链）。
  // 仅因子分类命中而保留的父节点，不再显示自己的全部文件，避免搜索结果发散。
  const filterTree = (nodes: CategoryNode[]): CategoryNode[] => {
    const out: CategoryNode[] = []
    for (const node of nodes) {
      const children = filterTree(node.children)
      const nameHit = node.name.toLowerCase().includes(keyword)
      const fileHit = node.filePaths.some((path) => path.toLowerCase().includes(keyword))
      if (!nameHit && !fileHit && children.length === 0) continue
      out.push({
        ...node,
        children,
        filePaths: nameHit ? node.filePaths : node.filePaths.filter((path) => path.toLowerCase().includes(keyword))
      })
    }
    return out
  }
  return filterTree(categoryData.value.roots)
})

interface CategoryRow {
  kind: 'category' | 'file'
  key: string
  depth: number
  node: CategoryNode
  filePath?: string
}

const visibleRows = computed<CategoryRow[]>(() => {
  const rows: CategoryRow[] = []
  const forceExpand = searchText.value.trim().length > 0

  const walk = (nodes: CategoryNode[], depth: number): void => {
    for (const node of nodes) {
      rows.push({ kind: 'category', key: `c:${node.id}`, depth, node })
      if (!forceExpand && !expandedIds.value.has(node.id)) continue
      walk(node.children, depth + 1)
      for (const filePath of node.filePaths) {
        rows.push({
          kind: 'file',
          key: `f:${node.id}:${normalizePathKey(filePath)}`,
          depth: depth + 1,
          node,
          filePath
        })
      }
    }
  }

  walk(filteredRoots.value, 0)
  return rows
})

/* ---------- 未分类：历史里尚未归入任何分类的文件 ---------- */

const uncategorizedOpen = ref(true)

function collectCategoryPathKeys(nodes: CategoryNode[], keys = new Set<string>()): Set<string> {
  for (const node of nodes) {
    for (const filePath of node.filePaths) keys.add(normalizePathKey(filePath))
    collectCategoryPathKeys(node.children, keys)
  }
  return keys
}

const uncategorizedEntries = computed(() => {
  const categorized = collectCategoryPathKeys(categoryData.value.roots)
  const keyword = searchText.value.trim().toLowerCase()
  return historyList.value
    .filter((entry) => entry.exists && !categorized.has(normalizePathKey(entry.filePath)))
    .filter(
      (entry) =>
        !keyword ||
        entry.fileName.toLowerCase().includes(keyword) ||
        entry.filePath.toLowerCase().includes(keyword)
    )
})

const uncategorizedVisible = computed(
  () => searchText.value.trim().length > 0 || uncategorizedOpen.value
)

/* 分类与未分类是核心工作区的两个独立区域，可拖动分隔条分配空间。 */
const categoryWorkspace = ref<HTMLElement | null>(null)
const uncategorizedHeight = ref(settings.value.categoryUncategorizedHeight)
let stopSectionResize: (() => void) | null = null

function clampUncategorizedHeight(value: number): number {
  const available = categoryWorkspace.value?.clientHeight ?? 640
  const max = Math.max(120, Math.min(420, available - 160))
  return Math.min(max, Math.max(120, Math.round(value)))
}

watch(() => settings.value.categoryUncategorizedHeight, (value) => {
  uncategorizedHeight.value = clampUncategorizedHeight(value)
})

function persistUncategorizedHeight(): void {
  void updateSettings({ categoryUncategorizedHeight: uncategorizedHeight.value })
}

function adjustUncategorizedHeight(delta: number): void {
  uncategorizedHeight.value = clampUncategorizedHeight(uncategorizedHeight.value + delta)
  persistUncategorizedHeight()
}

function startSectionResize(event: MouseEvent): void {
  event.preventDefault()
  const startY = event.clientY
  const startHeight = uncategorizedHeight.value
  const onMove = (moveEvent: MouseEvent): void => {
    uncategorizedHeight.value = clampUncategorizedHeight(startHeight + startY - moveEvent.clientY)
  }
  const onUp = (): void => {
    document.removeEventListener('mousemove', onMove)
    document.removeEventListener('mouseup', onUp)
    stopSectionResize = null
    persistUncategorizedHeight()
  }
  stopSectionResize = onUp
  document.addEventListener('mousemove', onMove)
  document.addEventListener('mouseup', onUp)
}

onUnmounted(() => {
  stopSectionResize?.()
})

/* ---------- 文件存在状态 ---------- */

const fileExists = ref<Map<string, boolean>>(new Map())

function allFilePaths(nodes: CategoryNode[], out = new Set<string>()): Set<string> {
  for (const node of nodes) {
    for (const filePath of node.filePaths) out.add(filePath)
    allFilePaths(node.children, out)
  }
  return out
}

async function refreshFileStatus(): Promise<void> {
  const paths = [...allFilePaths(categoryData.value.roots)]
  if (paths.length === 0) {
    fileExists.value = new Map()
    return
  }
  const results = await Promise.all(
    paths.map(async (filePath) => {
      try {
        return [filePath, await window.mdpad.file.exists(filePath)] as const
      } catch {
        return [filePath, false] as const
      }
    })
  )
  fileExists.value = new Map(results)
}

function isMissing(filePath: string): boolean {
  return fileExists.value.get(filePath) === false
}

/* ---------- 分类操作 ---------- */

function findNodeById(id: string, nodes: CategoryNode[] = categoryData.value.roots): CategoryNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node
    const hit = findNodeById(id, node.children)
    if (hit) return hit
  }
  return undefined
}

function siblingsOf(node: CategoryNode): CategoryNode[] {
  const findParent = (nodes: CategoryNode[]): CategoryNode | undefined => {
    for (const parent of nodes) {
      if (parent.children.some((child) => child.id === node.id)) return parent
      const hit = findParent(parent.children)
      if (hit) return hit
    }
    return undefined
  }
  const parent = findParent(categoryData.value.roots)
  return parent ? parent.children : categoryData.value.roots
}

function validateCategoryName(value: string, siblings: CategoryNode[], currentId?: string): string | boolean {
  const name = value.trim()
  if (!name) return '分类名称不能为空'
  if (name.length > 40) return '分类名称不能超过 40 个字符'
  if (siblings.some((node) => node.id !== currentId && node.name.trim().toLowerCase() === name.toLowerCase())) {
    return '同级分类中已存在同名分类'
  }
  return true
}

async function promptCategoryName(
  title: string,
  initial: string,
  siblings: CategoryNode[],
  currentId?: string
): Promise<string | null> {
  try {
    const { value } = await ElMessageBox.prompt('输入分类名称', title, {
      inputValue: initial,
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      inputValidator: (input: string) => validateCategoryName(input, siblings, currentId)
    })
    return value?.trim() || null
  } catch {
    return null
  }
}

function categorySaveError(error: unknown): void {
  ElMessage.error(`保存分类失败：${error instanceof Error ? error.message : String(error)}`)
}

async function addRootCategory(): Promise<void> {
  const name = await promptCategoryName('新建顶级分类', '新分类', categoryData.value.roots)
  if (!name) return
  const node: CategoryNode = { id: generateId(), name, children: [], filePaths: [] }
  categoryData.value.roots.push(node)
  try {
    await saveCategories()
  } catch (error) {
    categoryData.value.roots = categoryData.value.roots.filter((item) => item.id !== node.id)
    categorySaveError(error)
    return
  }
  const next = new Set(expandedIds.value)
  next.add(node.id)
  replaceExpanded(next, true)
  await refreshFileStatus()
}

async function addChildNode(parent: CategoryNode): Promise<void> {
  const target = findNodeById(parent.id)
  if (!target) return
  const name = await promptCategoryName('新建子分类', '新建子分类', target.children)
  if (!name) return
  const node: CategoryNode = { id: generateId(), name, children: [], filePaths: [] }
  target.children.push(node)
  try {
    await saveCategories()
  } catch (error) {
    target.children = target.children.filter((item) => item.id !== node.id)
    categorySaveError(error)
    return
  }
  const next = new Set(expandedIds.value)
  next.add(target.id)
  replaceExpanded(next)
  await refreshFileStatus()
}

async function renameNode(node: CategoryNode): Promise<void> {
  const target = findNodeById(node.id)
  if (!target) return
  const name = await promptCategoryName('重命名分类', target.name, siblingsOf(target), target.id)
  if (!name) return
  const previous = target.name
  target.name = name
  try {
    await saveCategories()
  } catch (error) {
    target.name = previous
    categorySaveError(error)
  }
}

async function removeNode(nodeId: string): Promise<void> {
  const snapshot = JSON.parse(JSON.stringify(categoryData.value.roots)) as CategoryNode[]
  const removeFrom = (nodes: CategoryNode[]): boolean => {
    const index = nodes.findIndex((node) => node.id === nodeId)
    if (index !== -1) {
      nodes.splice(index, 1)
      return true
    }
    return nodes.some((node) => removeFrom(node.children))
  }
  removeFrom(categoryData.value.roots)
  try {
    await saveCategories()
  } catch (error) {
    categoryData.value.roots = snapshot
    categorySaveError(error)
    return
  }
  await refreshFileStatus()
}

async function confirmRemoveNode(node: CategoryNode): Promise<void> {
  const cats = countCategoryNodes(node)
  const files = countCategoryFiles(node)
  const detail = cats > 1 || files > 0
    ? `\n将一并删除 ${cats - 1} 个子分类和 ${files} 条文件引用（文件本身不会被删除）。`
    : ''
  try {
    await ElMessageBox.confirm(`确定删除分类“${node.name}”吗？${detail}`, '删除分类', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
  } catch {
    return
  }
  await removeNode(node.id)
}

/** 工具栏“添加当前文件”：交给 App 统一的选择对话框 */
function requestAddCurrent(): void {
  const tab = activeTab.value
  if (!tab?.filePath) {
    ElMessage.info('当前文件尚未保存，请先保存后再添加到分类')
    return
  }
  emit('add-to-category', tab.filePath, tab.fileName)
}

/** 分类行上的“+”按钮：直接加入该分类 */
async function addCurrentTo(node: CategoryNode): Promise<void> {
  const tab = activeTab.value
  if (!tab?.filePath) {
    ElMessage.info('当前文件尚未保存，请先保存后再添加到分类')
    return
  }
  const target = findNodeById(node.id)
  if (!target) return
  let added = false
  try {
    added = await addFileToCategoryById(node.id, tab.filePath)
  } catch (error) {
    categorySaveError(error)
    return
  }
  if (!added) {
    ElMessage.info(`“${tab.fileName}”已在分类「${target.name}」中`)
    return
  }
  const next = new Set(expandedIds.value)
  next.add(node.id)
  replaceExpanded(next)
  await refreshFileStatus()
  ElMessage.success(`已将“${tab.fileName}”添加到「${target.name}」`)
}

/* ---------- 文件操作 ---------- */

async function openFile(filePath: string): Promise<void> {
  if (isMissing(filePath)) {
    ElMessage.warning('文件已被删除或移动，无法打开')
    return
  }
  const tab = await openFileInTab(filePath)
  if (!tab) ElMessage.error('打开文件失败，文件可能已被移动或删除')
}

async function removeFile(node: CategoryNode, filePath: string): Promise<void> {
  try {
    await removeFileFromCategoryById(node.id, filePath)
    await refreshFileStatus()
  } catch (error) {
    categorySaveError(error)
  }
}

/* ---------- 拖拽归类：历史记录和分类内的文件都能拖到分类行 ---------- */

const dragOverCategoryId = ref<string | null>(null)

function onFileDragStart(event: DragEvent, filePath: string): void {
  if (!event.dataTransfer) return
  event.dataTransfer.effectAllowed = 'copy'
  event.dataTransfer.setData('text/mdpad-path', filePath)
  event.dataTransfer.setData('text/plain', filePath)
}

function onCategoryDragOver(event: DragEvent, node: CategoryNode): void {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  dragOverCategoryId.value = node.id
}

function onCategoryDragLeave(node: CategoryNode): void {
  if (dragOverCategoryId.value === node.id) dragOverCategoryId.value = null
}

async function onCategoryDrop(event: DragEvent, node: CategoryNode): Promise<void> {
  event.preventDefault()
  dragOverCategoryId.value = null
  const filePath =
    event.dataTransfer?.getData('text/mdpad-path') || event.dataTransfer?.getData('text/plain') || ''
  if (!filePath) return
  let added = false
  try {
    added = await addFileToCategoryById(node.id, filePath)
  } catch (error) {
    categorySaveError(error)
    return
  }
  const name = filePath.split(/[\\/]/).pop() || filePath
  if (!added) {
    ElMessage.info(`“${name}”已在分类「${node.name}」中`)
    return
  }
  const next = new Set(expandedIds.value)
  next.add(node.id)
  replaceExpanded(next)
  await refreshFileStatus()
  ElMessage.success(`已将“${name}”添加到「${node.name}」`)
}

async function showInFolder(filePath: string): Promise<void> {
  try {
    await window.mdpad.shell.showInFolder(filePath)
  } catch (e) {
    ElMessage.error(`无法在资源管理器中显示：${e instanceof Error ? e.message : String(e)}`)
  }
}

async function copyPath(filePath: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(filePath)
    ElMessage.success('路径已复制')
  } catch {
    ElMessage.error('复制失败')
  }
}

/** 当前文件所属分类（同一文件可能同时在多个分类） */
const currentFileCategoryNames = computed(() => {
  const tab = activeTab.value
  return tab?.filePath ? getFileCategoryLabels(tab.filePath) : []
})

const currentFilePath = computed(() => activeTab.value?.filePath ?? '')

/* ---------- 文件右键菜单 ---------- */

const ctxVisible = ref(false)
const ctxX = ref(0)
const ctxY = ref(0)
const ctxNode = ref<CategoryNode | null>(null)
const ctxFile = ref<string | null>(null)

function closeContextMenu(): void {
  ctxVisible.value = false
}

function openFileContextMenu(e: MouseEvent, node: CategoryNode, filePath: string): void {
  e.preventDefault()
  e.stopPropagation()
  ctxNode.value = node
  ctxFile.value = filePath
  ctxX.value = e.clientX
  ctxY.value = e.clientY
  ctxVisible.value = true
  const close = (): void => {
    closeContextMenu()
    document.removeEventListener('click', close)
  }
  setTimeout(() => document.addEventListener('click', close), 0)
}

/* ---------- 分类右键菜单：把重命名 / 新建子分类 / 删除收进一个入口 ---------- */

const catCtxVisible = ref(false)
const catCtxX = ref(0)
const catCtxY = ref(0)
const catCtxNode = ref<CategoryNode | null>(null)

function closeCatContextMenu(): void {
  catCtxVisible.value = false
}

function openCategoryContextMenu(e: MouseEvent, node: CategoryNode): void {
  e.preventDefault()
  e.stopPropagation()
  catCtxNode.value = node
  catCtxX.value = e.clientX
  catCtxY.value = e.clientY
  catCtxVisible.value = true
  const close = (): void => {
    closeCatContextMenu()
    document.removeEventListener('click', close)
  }
  setTimeout(() => document.addEventListener('click', close), 0)
}

function takeCatNode(): CategoryNode | null {
  const node = catCtxNode.value
  closeCatContextMenu()
  return node
}

function ctxAddCurrent(): void {
  const node = takeCatNode()
  if (node) void addCurrentTo(node)
}

function ctxAddChild(): void {
  const node = takeCatNode()
  if (node) void addChildNode(node)
}

function ctxRename(): void {
  const node = takeCatNode()
  if (node) void renameNode(node)
}

function ctxRemove(): void {
  const node = takeCatNode()
  if (node) void confirmRemoveNode(node)
}
</script>

<template>
  <div class="category-tree">
    <div class="category-toolbar">
      <div class="search-box">
        <AppIcon name="search" :size="13" class="search-icon" />
        <input v-model="searchText" class="cat-search" type="text" placeholder="搜索分类或文件…" />
        <button v-if="searchText" class="search-clear" title="清除" @click="searchText = ''">
          <AppIcon name="close" :size="12" />
        </button>
      </div>
      <button class="toolbar-btn new-category-btn" title="新建顶级分类" @click="addRootCategory">
        <AppIcon name="folder-plus" :size="14" />
        <span>新建</span>
      </button>
      <button
        class="toolbar-btn add-current-btn"
        :class="{ disabled: !activeTab?.filePath }"
        title="将当前编辑的文件添加到分类"
        @click="requestAddCurrent"
      >
        <AppIcon name="tag" :size="14" />
        <span>添加</span>
      </button>
    </div>

    <div
      v-if="visibleRows.length > 0 || uncategorizedEntries.length > 0"
      ref="categoryWorkspace"
      class="category-workspace"
    >
      <section class="category-panel categorized-panel">
        <div class="section-heading">
          <span class="section-title"><AppIcon name="folder" :size="13" />分类</span>
          <span class="section-count">{{ categoryData.roots.length }}</span>
        </div>
        <div class="category-scroll">
          <template v-for="row in visibleRows" :key="row.key">
            <!-- 分类行 -->
            <div
              v-if="row.kind === 'category'"
              class="cat-row"
              :class="{ 'drop-target': dragOverCategoryId === row.node.id }"
              :style="{ paddingLeft: 8 + row.depth * 16 + 'px' }"
              :title="`${row.node.name}：${countCategoryFiles(row.node)} 个文件，${countCategoryNodes(row.node) - 1} 个子分类`"
              @click="toggleExpand(row.node.id)"
              @contextmenu="openCategoryContextMenu($event, row.node)"
              @dragover="onCategoryDragOver($event, row.node)"
              @dragleave="onCategoryDragLeave(row.node)"
              @drop="onCategoryDrop($event, row.node)"
            >
              <span
                class="expand-icon"
                :class="{ leaf: !row.node.children.length && !row.node.filePaths.length }"
                @click="toggleExpand(row.node.id)"
              >
                <AppIcon
                  v-if="row.node.children.length || row.node.filePaths.length"
                  :name="isExpanded(row.node.id) ? 'chevron-down' : 'chevron-right'"
                  :size="12"
                  :stroke-width="2.2"
                />
              </span>
              <span class="folder-icon">
                <AppIcon :name="isExpanded(row.node.id) ? 'folder-open' : 'folder'" :size="14" />
              </span>
              <span class="cat-name" @click.stop @dblclick="renameNode(row.node)">{{ row.node.name }}</span>
              <span class="cat-count">{{ countCategoryFiles(row.node) }}</span>
              <div class="row-actions">
                <button class="icon-btn" title="添加当前文件到此分类" @click.stop="addCurrentTo(row.node)">
                  <AppIcon name="plus" :size="13" />
                </button>
                <button
                  class="icon-btn"
                  title="更多分类操作"
                  @click.stop="openCategoryContextMenu($event, row.node)"
                >
                  <AppIcon name="more" :size="13" />
                </button>
              </div>
            </div>

            <!-- 文件行 -->
            <div
              v-else
              class="cat-file"
              :class="{ missing: row.filePath && isMissing(row.filePath) }"
              :style="{ paddingLeft: 32 + row.depth * 16 + 'px' }"
              :title="row.filePath"
              draggable="true"
              @dragstart="row.filePath && onFileDragStart($event, row.filePath)"
              @click="row.filePath && openFile(row.filePath)"
              @contextmenu="row.filePath && openFileContextMenu($event, row.node, row.filePath)"
            >
              <span class="file-bullet">
                <AppIcon v-if="row.filePath && isMissing(row.filePath)" name="alert" :size="11" :stroke-width="2" />
              </span>
              <TypeBadge v-if="row.filePath" :category="detectFileCategory(row.filePath)" :size="12" />
              <span class="file-name">{{ row.filePath ? fileNameOf(row.filePath) : '' }}</span>
              <span v-if="row.filePath && isMissing(row.filePath)" class="missing-text">已失效</span>
            </div>
          </template>
          <div v-if="visibleRows.length === 0" class="section-empty">
            <span>{{ searchText ? '没有匹配的分类' : '还没有分类' }}</span>
            <button v-if="!searchText" class="section-empty-action" @click="addRootCategory">创建分类</button>
          </div>
        </div>
      </section>

      <template v-if="uncategorizedEntries.length > 0">
        <div
          v-if="uncategorizedVisible"
          class="category-resizer"
          role="separator"
          tabindex="0"
          aria-label="调整未分类区域高度"
          aria-orientation="horizontal"
          :aria-valuenow="uncategorizedHeight"
          aria-valuemin="120"
          aria-valuemax="420"
          title="拖动调整未分类区域高度，或用 ↑ ↓ 微调"
          @mousedown="startSectionResize"
          @keydown.up.prevent="adjustUncategorizedHeight(16)"
          @keydown.down.prevent="adjustUncategorizedHeight(-16)"
        >
          <span></span>
        </div>
        <section
          class="category-panel uncategorized-panel"
          :style="{ height: uncategorizedVisible ? uncategorizedHeight + 'px' : '42px' }"
        >
          <div class="section-heading uncategorized-head" @click="uncategorizedOpen = !uncategorizedOpen">
            <span class="section-title">
              <AppIcon :name="uncategorizedVisible ? 'chevron-down' : 'chevron-right'" :size="12" />
              未分类
            </span>
            <span class="section-count">{{ uncategorizedEntries.length }}</span>
          </div>
          <div v-if="uncategorizedVisible" class="uncategorized-scroll">
            <div
              v-for="entry in uncategorizedEntries"
              :key="entry.filePath"
              class="cat-file"
              :title="entry.filePath"
              draggable="true"
              @dragstart="onFileDragStart($event, entry.filePath)"
              @click="openFile(entry.filePath)"
            >
              <span class="file-bullet"></span>
              <TypeBadge :category="entry.fileCategory" :size="12" />
              <span class="file-name">{{ entry.fileName }}</span>
              <button
                class="icon-btn uncategorized-action"
                title="添加到分类"
                @click.stop="emit('add-to-category', entry.filePath, entry.fileName)"
              >
                <AppIcon name="tag" :size="12" />
              </button>
            </div>
          </div>
        </section>
      </template>
    </div>

    <div v-if="visibleRows.length === 0 && uncategorizedEntries.length === 0" class="category-empty">
      <AppIcon :name="searchText ? 'search' : 'tag'" :size="28" :stroke-width="1.3" />
      <p>{{ searchText ? '没有匹配的分类或文件' : '暂无分类' }}</p>
      <p class="empty-hint">分类只保存文件路径引用，不会移动或修改您的文件</p>
      <button v-if="!searchText" class="empty-btn" @click="addRootCategory">
        <AppIcon name="folder-plus" :size="13" />
        <span>创建第一个分类</span>
      </button>
    </div>

    <div v-if="currentFilePath" class="current-file-hint">
      <span v-if="currentFileCategoryNames.length">
        当前文件已在
        <template v-for="(name, index) in currentFileCategoryNames" :key="`${index}-${name}`">
          <template v-if="index === 0">分类「{{ name }}」</template>
          <template v-else>、分类「{{ name }}」</template>
        </template>
      </span>
      <span v-else>当前文件尚未归入分类</span>
      <button class="hint-action" @click="requestAddCurrent">添加到分类</button>
    </div>

    <!-- 分类右键菜单 -->
    <Teleport to="body">
      <div
        v-if="catCtxVisible && catCtxNode"
        class="ctx-menu"
        :style="{ left: catCtxX + 'px', top: catCtxY + 'px' }"
      >
        <div class="ctx-item" @click="ctxAddCurrent">
          <AppIcon name="plus" :size="13" /><span>添加当前文件</span>
        </div>
        <div class="ctx-item" @click="ctxAddChild">
          <AppIcon name="folder-plus" :size="13" /><span>新建子分类</span>
        </div>
        <div class="ctx-divider"></div>
        <div class="ctx-item" @click="ctxRename">
          <AppIcon name="pencil" :size="13" /><span>重命名</span>
        </div>
        <div class="ctx-item danger" @click="ctxRemove">
          <AppIcon name="trash" :size="13" /><span>删除分类</span>
        </div>
      </div>
    </Teleport>

    <!-- 文件右键菜单 -->
    <Teleport to="body">
      <div
        v-if="ctxVisible && ctxNode && ctxFile"
        class="ctx-menu"
        :style="{ left: ctxX + 'px', top: ctxY + 'px' }"
      >
        <div class="ctx-item" @click="openFile(ctxFile); closeContextMenu()">
          <AppIcon name="file" :size="13" /><span>打开</span>
        </div>
        <div class="ctx-item" @click="showInFolder(ctxFile); closeContextMenu()">
          <AppIcon name="external" :size="13" /><span>在资源管理器中显示</span>
        </div>
        <div class="ctx-item" @click="copyPath(ctxFile); closeContextMenu()">
          <AppIcon name="copy" :size="13" /><span>复制文件路径</span>
        </div>
        <div class="ctx-divider"></div>
        <div class="ctx-item danger" @click="removeFile(ctxNode, ctxFile); closeContextMenu()">
          <AppIcon name="trash" :size="13" /><span>从此分类移除</span>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.category-tree {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.category-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--el-border-color-extra-light);
}

.search-box {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  height: 26px;
  padding: 0 7px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 4px;
  background: var(--el-fill-color-blank);
  transition: border-color 0.15s;
}

.search-box:focus-within {
  border-color: var(--el-color-primary);
}

.search-icon {
  color: var(--el-text-color-placeholder);
}

.search-clear {
  display: inline-flex;
  align-items: center;
  border: none;
  background: transparent;
  color: var(--el-text-color-placeholder);
  cursor: pointer;
  padding: 0;
  border-radius: 3px;
}

.search-clear:hover {
  color: var(--el-text-color-primary);
}

.cat-search {
  flex: 1;
  min-width: 0;
  height: 100%;
  font-size: 12px;
  border: none;
  background: transparent;
  color: var(--el-text-color-primary);
  outline: none;
}

.cat-search::placeholder {
  color: var(--el-text-color-placeholder);
}

.toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  background: transparent;
  border-radius: 4px;
  cursor: pointer;
  color: var(--el-text-color-secondary);
  flex-shrink: 0;
  padding: 0;
}

.toolbar-btn:hover {
  background: var(--el-fill-color);
  color: var(--el-color-primary);
}

.toolbar-btn.disabled {
  opacity: 0.35;
  cursor: default;
}

.toolbar-btn.disabled:hover {
  background: transparent;
  color: var(--el-text-color-secondary);
}

.new-category-btn,
.add-current-btn {
  width: auto;
  gap: 4px;
  padding: 0 6px;
  font-size: 11px;
}

.category-workspace {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  padding: 8px;
  overflow: hidden;
}

.category-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--md-border);
  border-radius: 7px;
  background: var(--md-sidebar-bg);
}

.categorized-panel {
  flex: 1;
  min-height: 120px;
}

.uncategorized-panel {
  flex: 0 0 auto;
  max-height: 70%;
}

.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 36px;
  padding: 0 10px;
  border-bottom: 1px solid var(--md-border);
  background: var(--md-soft-bg);
  color: var(--el-text-color-secondary);
}

.section-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.section-count {
  min-width: 20px;
  padding: 1px 6px;
  border-radius: 10px;
  background: var(--md-hover);
  color: var(--el-text-color-secondary);
  font-size: 10px;
  line-height: 16px;
  text-align: center;
}

.category-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 5px 0 8px;
}

.category-resizer {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 16px;
  cursor: row-resize;
  outline: none;
}

.category-resizer::before {
  content: '';
  position: absolute;
  left: 10px;
  right: 10px;
  height: 1px;
  background: var(--md-border);
  opacity: 0.72;
}

.category-resizer span {
  position: relative;
  display: block;
  width: 44px;
  height: 3px;
  border-radius: 3px;
  background: var(--el-text-color-placeholder);
  opacity: 0.55;
  transition: background 0.14s, width 0.14s, opacity 0.14s;
}

.category-resizer:hover span,
.category-resizer:focus-visible span {
  width: 56px;
  background: var(--el-color-primary);
  opacity: 1;
}

.section-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
  padding: 26px 10px;
  color: var(--el-text-color-placeholder);
  font-size: 12px;
}

.section-empty-action {
  padding: 4px 10px;
  border: 1px solid var(--md-border);
  border-radius: 5px;
  background: var(--md-surface);
  color: var(--el-color-primary);
  font-size: 11px;
  cursor: pointer;
}

.section-empty-action:hover { border-color: var(--el-color-primary-light-5); }

.cat-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  padding-top: 7px;
  padding-right: 8px;
  padding-bottom: 7px;
  cursor: pointer;
  transition: background 0.1s;
}

.cat-row:hover,
.cat-row:focus-within {
  background: var(--md-hover);
}

.cat-row.drop-target {
  background: var(--el-color-primary-light-9);
  box-shadow: inset 0 0 0 1px var(--el-color-primary-light-5);
}

.expand-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  flex-shrink: 0;
}

.expand-icon.leaf {
  cursor: default;
}

.folder-icon {
  display: inline-flex;
  align-items: center;
  color: var(--el-color-warning);
  flex-shrink: 0;
}

.cat-name {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--el-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: text;
}

.cat-count {
  min-width: 18px;
  padding: 0 5px;
  font-size: 10px;
  line-height: 16px;
  color: var(--el-text-color-secondary);
  text-align: center;
  background: var(--md-soft-bg);
  border-radius: 8px;
  flex-shrink: 0;
}

.row-actions {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  gap: 1px;
  padding-left: 6px;
  background: var(--md-sidebar-bg);
  opacity: 0;
  pointer-events: none;
  flex-shrink: 0;
  transition: opacity 0.12s;
}

.cat-row:hover .row-actions,
.cat-row:focus-within .row-actions {
  opacity: 1;
  pointer-events: auto;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  background: transparent;
  border-radius: 3px;
  cursor: pointer;
  color: var(--el-text-color-secondary);
}

.icon-btn:hover {
  background: var(--el-fill-color-dark);
  color: var(--el-color-primary);
}

.icon-btn.danger:hover {
  color: var(--el-color-danger);
  background: var(--el-color-danger-light-9);
}

.cat-file {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  padding-top: 5px;
  padding-right: 8px;
  padding-bottom: 5px;
  cursor: pointer;
  font-size: 11.5px;
  color: var(--el-text-color-regular);
  transition: background 0.1s;
}

.cat-file:hover {
  background: var(--md-hover);
}

.cat-file.missing {
  opacity: 0.6;
}

.file-bullet {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  color: var(--el-color-danger);
}

.file-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.missing-text {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--el-color-danger);
}

.uncategorized-head {
  cursor: pointer;
  user-select: none;
}

.uncategorized-head:hover { color: var(--el-color-primary); }

.uncategorized-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 5px 0 8px;
}

.uncategorized-scroll .cat-file { padding-left: 14px; }

.uncategorized-action {
  position: absolute;
  right: 6px;
  opacity: 0;
  pointer-events: none;
  background: var(--el-bg-color);
}

.cat-file:hover .uncategorized-action {
  opacity: 1;
  pointer-events: auto;
}

.cat-file {
  position: relative;
}

.category-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 36px 16px;
  color: var(--el-text-color-placeholder);
  font-size: 13px;
  text-align: center;
}

.empty-hint {
  font-size: 11px;
  line-height: 1.5;
}

.empty-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-top: 6px;
  padding: 5px 12px;
  font-size: 12px;
  color: var(--el-color-primary);
  background: transparent;
  border: 1px solid var(--el-color-primary);
  border-radius: 4px;
  cursor: pointer;
}

.empty-btn:hover {
  background: var(--el-color-primary-light-9);
}

.current-file-hint {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
  background: var(--el-color-primary-light-9);
  border-top: 1px solid var(--md-border);
}

.current-file-hint > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hint-action {
  flex-shrink: 0;
  padding: 2px 6px;
  border: 1px solid var(--el-color-primary-light-5);
  border-radius: 4px;
  background: var(--el-bg-color);
  color: var(--el-color-primary);
  font-size: 11px;
  cursor: pointer;
}

.hint-action:hover {
  background: var(--el-color-primary-light-9);
}
</style>
