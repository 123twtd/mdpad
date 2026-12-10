<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  categoryData,
  saveCategories,
  openFileInTab,
  activeTab,
  historyList,
  removeFileFromCategoryById,
  addFileToCategoryById,
  moveCategoryNode,
  reorderCategoryNode,
  reorderFileInCategory,
  settings,
  updateSettings,
  countCategoryFiles,
  countCategoryNodes,
  getFileCategoryLabels,
  type CategoryMoveResult
} from '../store'
import TypeBadge from './TypeBadge.vue'
import AppIcon from './AppIcon.vue'
import { detectFileCategory } from '../utils/fileCategory'
import { fileNameOf, normalizePathKey } from '../../../shared/pathUtils'
import { isOfficeFile } from '../lib/officePreview'
import { matchSearchText } from '../../../shared/searchMatch'
import { fitContextMenuPosition } from '../utils/contextMenuPosition'
import { bindContextMenuDismiss } from '../utils/contextMenuDismiss'
import type { CategoryNode, HistoryContentHit } from '../../../shared/types'

/**
 * 分类导航：
 * - 一个滚动面承载“分类树 + 未分类”两个 section，不再做两个固定高度卡片
 * - 任意层级分类，逐级缩进渲染；展开状态跨页签 / 重启保留
 * - 分类计数包含所有子分类中的唯一文件，不再只统计直接引用
 * - 文件以路径引用（不移动文件），失效文件在列表内标记
 * - 新建 / 重命名分类都必须输入名称，且同级不允许重名
 * - “添加当前文件”统一交给 App 的选择对话框，不再使用序号 prompt
 * - 分类 section 只是标题，不承担整块折叠；模块折叠只由工具栏右侧按钮触发
 */

const emit = defineEmits<{
  'add-to-category': [filePath: string, fileName?: string]
  'rename-file': [filePath: string]
  'toggle-collapse': []
  'create-project': [payload: { name: string; categoryId: string; files: string[] }]
}>()

/** 整行标题都能收起；按钮自己处理，拖拽分类到根目录时不误触折叠。 */
function onCategoryHeadClick(event: MouseEvent): void {
  if ((event.target as HTMLElement | null)?.closest('button')) return
  if (dragPayload.value?.kind === 'category') return
  emit('toggle-collapse')
}

function generateId(): string {
  return `cat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/* ---------- 展开与搜索 ---------- */

const expandedIds = ref<Set<string>>(new Set(settings.value.categoryExpandedIds))
const searchText = ref('')
const contentHits = ref<HistoryContentHit[]>([])
const contentSearching = ref(false)
const topLevelCount = computed(() => categoryData.value.roots.length)
const navScrollRef = ref<HTMLElement | null>(null)
const categorizedHeadRef = ref<HTMLElement | null>(null)
const stickyCategory = ref('')
let stickyRaf: number | undefined
let contentTimer: number | undefined
let contentSeq = 0

watch(searchText, (value) => {
  const keyword = value.trim()
  contentHits.value = []
  if (contentTimer) window.clearTimeout(contentTimer)
  contentSeq += 1
  if (!keyword) {
    contentSearching.value = false
    return
  }

  const paths = new Set<string>()
  allFilePaths(categoryData.value.roots, paths)
  for (const entry of historyList.value) {
    if (entry.exists) paths.add(entry.filePath)
  }
  if (paths.size === 0) {
    contentSearching.value = false
    return
  }

  const seq = contentSeq
  contentSearching.value = true
  contentTimer = window.setTimeout(async () => {
    try {
      const hits = await window.mdpad.history.searchContent(keyword, [...paths].slice(0, 100))
      if (seq !== contentSeq || searchText.value.trim() !== keyword) return
      contentHits.value = hits
    } catch {
      if (seq === contentSeq) contentHits.value = []
    } finally {
      if (seq === contentSeq) contentSearching.value = false
    }
  }, 300)
})

function onAgentOpenCategory(event: Event): void {
  const detail = (event as CustomEvent<{ id?: string; ancestorIds?: string[] }>).detail
  if (!detail?.id) return
  const next = new Set(expandedIds.value)
  for (const aid of detail.ancestorIds ?? []) next.add(aid)
  next.add(detail.id)
  replaceExpanded(next)
}

onMounted(() => {
  window.addEventListener('mdpad:open-category', onAgentOpenCategory)
})

onBeforeUnmount(() => {
  window.removeEventListener('mdpad:open-category', onAgentOpenCategory)
  contentSeq += 1
  if (contentTimer) window.clearTimeout(contentTimer)
  if (stickyRaf !== undefined) window.cancelAnimationFrame(stickyRaf)
  closeContextMenu()
  closeCatContextMenu()
})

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

/**
 * 吸顶标题是模块级标题，不是某个分类的父行。
 * 滚动到某个一级分类内部、父行已经离开视口时，标题右侧补上当前一级分类名，
 * 让用户在标题下面看到的文件仍能直接读出归属；搜索结果不显示该状态。
 */
function updateStickyCategory(): void {
  if (stickyRaf !== undefined) return
  stickyRaf = window.requestAnimationFrame(() => {
    stickyRaf = undefined
    const nav = navScrollRef.value
    const head = categorizedHeadRef.value
    if (!nav || !head || searchText.value.trim()) {
      stickyCategory.value = ''
      return
    }
    const headBottom = head.getBoundingClientRect().bottom
    let current = ''
    for (const row of nav.querySelectorAll<HTMLElement>('.cat-row[data-depth="0"]')) {
      if (row.getBoundingClientRect().top < headBottom) {
        current = row.dataset.catName || ''
      } else {
        break
      }
    }
    if (stickyCategory.value !== current) stickyCategory.value = current
  })
}

watch([expandedIds, searchText, () => categoryData.value.roots.length], () => {
  stickyCategory.value = ''
  void nextTick(updateStickyCategory)
})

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
  void nextTick(updateStickyCategory)
})

const contentByPath = computed(() => {
  const map = new Map<string, HistoryContentHit>()
  for (const hit of contentHits.value) map.set(normalizePathKey(hit.filePath), hit)
  return map
})

const filteredRoots = computed(() => {
  const keyword = searchText.value.trim()
  if (!keyword) return categoryData.value.roots

  // 分类搜索查分类名、文件名和正文；不把完整路径当成命中文本。
  // 文件所在分类通过第二行面包屑明确标出，避免搜索结果看起来像历史列表。
  const matches = (value: string): boolean => matchSearchText(value, keyword).hit
  const contentHit = (filePath: string): HistoryContentHit | undefined =>
    contentByPath.value.get(normalizePathKey(filePath))
  const filterTree = (nodes: CategoryNode[]): CategoryNode[] => {
    const out: CategoryNode[] = []
    for (const node of nodes) {
      const children = filterTree(node.children)
      const nameHit = matches(node.name)
      const fileHit = node.filePaths.some(
        (path) => matches(fileNameOf(path)) || !!contentHit(path)
      )
      if (!nameHit && !fileHit && children.length === 0) continue
      out.push({
        ...node,
        children,
        filePaths: nameHit
          ? node.filePaths
          : node.filePaths.filter(
              (path) => matches(fileNameOf(path)) || !!contentHit(path)
            )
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
  /** 父级分类名称链，用于搜索结果里标明文件属于哪个分类 */
  trail: string[]
  /** 名称 / 文件名本身是否命中关键词；仅作为父链保留的分类不算命中 */
  matched: boolean
  /** 正文命中时携带行号与摘录 */
  contentLine?: number
  contentExcerpt?: string
}

const visibleRows = computed<CategoryRow[]>(() => {
  const rows: CategoryRow[] = []
  const forceExpand = searchText.value.trim().length > 0
  const keyword = searchText.value.trim()
  const matches = (value: string): boolean => !!keyword && matchSearchText(value, keyword).hit

  const walk = (nodes: CategoryNode[], depth: number, trail: string[]): void => {
    for (const node of nodes) {
      const categoryMatched = matches(node.name)
      rows.push({
        kind: 'category',
        key: `c:${node.id}`,
        depth,
        node,
        trail,
        matched: categoryMatched
      })
      if (!forceExpand && !expandedIds.value.has(node.id)) continue
      // 先渲染本分类直接引用的文件，再渲染子分类：
      // 否则父分类自己的文件会排在子文件夹后面，看起来像子文件夹的内容。
      for (const filePath of node.filePaths) {
        const nameHit = matches(fileNameOf(filePath))
        const contentHit = contentByPath.value.get(normalizePathKey(filePath))
        rows.push({
          kind: 'file',
          key: `f:${node.id}:${normalizePathKey(filePath)}`,
          depth: depth + 1,
          node,
          filePath,
          trail: [...trail, node.name],
          matched: nameHit,
          contentLine: contentHit?.line,
          contentExcerpt: contentHit?.excerpt
        })
      }
      walk(node.children, depth + 1, [...trail, node.name])
    }
  }

  walk(filteredRoots.value, 0, [])
  return rows
})

const searchCounts = computed(() => {
  if (!searchText.value.trim()) return { categories: 0, files: 0, content: 0, uncategorized: 0 }
  let categories = 0
  let files = 0
  let content = 0
  for (const row of visibleRows.value) {
    if (row.kind === 'category') {
      if (row.matched) categories += 1
      continue
    }
    if (row.matched) files += 1
    if (row.contentLine) content += 1
  }
  return {
    categories,
    files,
    content,
    uncategorized: uncategorizedEntries.value.length
  }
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
  // 未分类区受设置开关控制：默认关闭。分类树是知识库，只收录手动归类的文件；
  // 历史里打开过的临时文件由历史记录模块负责，不该自动涌进这里。
  if (!settings.value.showUncategorizedFiles) return []
  const categorized = collectCategoryPathKeys(categoryData.value.roots)
  const keyword = searchText.value.trim()
  return historyList.value
    .filter((entry) => entry.exists && !categorized.has(normalizePathKey(entry.filePath)))
    .filter(
      (entry) =>
        !keyword ||
        matchSearchText(entry.fileName, keyword).hit ||
        contentByPath.value.has(normalizePathKey(entry.filePath))
    )
})

const uncategorizedVisible = computed(
  () => searchText.value.trim().length > 0 || uncategorizedOpen.value
)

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
    await ElMessageBox.confirm(
      `确定删除分类“${node.name}”吗？${detail}\n历史记录不受影响。`,
      '删除分类',
      { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' }
    )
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
  // 不在这里直接按旧路径判“已失效”：文件可能只是被外部移动，
  // 交给 openFileInTab 先按文件身份 / 历史大小尝试重定位，再打开新路径。
  const tab = await openFileInTab(filePath)
  if (!tab && !isOfficeFile(filePath)) ElMessage.error('打开文件失败，文件可能已被移动或删除')
}

async function removeFile(node: CategoryNode, filePath: string): Promise<void> {
  try {
    await removeFileFromCategoryById(node.id, filePath)
    await refreshFileStatus()
  } catch (error) {
    categorySaveError(error)
  }
}

/* ---------- 拖拽：文件归类、文件排序、分类排序 ---------- */

type CategoryDragPayload =
  | { kind: 'file'; filePath: string }
  | { kind: 'category'; nodeId: string }

interface DropTarget {
  key: string
  position: 'before' | 'after' | 'inside' | 'root'
}

const dragPayload = ref<CategoryDragPayload | null>(null)
const draggingRowKey = ref<string | null>(null)
const dropTarget = ref<DropTarget | null>(null)

function resetDrag(): void {
  dragPayload.value = null
  draggingRowKey.value = null
  dropTarget.value = null
}

function onFileDragStart(event: DragEvent, filePath: string, rowKey: string): void {
  if (searchText.value.trim()) {
    event.preventDefault()
    return
  }
  if (!event.dataTransfer) return
  dragPayload.value = { kind: 'file', filePath }
  draggingRowKey.value = rowKey
  dropTarget.value = null
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/mdpad-file', filePath)
  // 保留旧键名，兼容已经在用的拖拽入口
  event.dataTransfer.setData('text/mdpad-path', filePath)
  event.dataTransfer.setData('text/plain', filePath)
}

function onCategoryDragStart(event: DragEvent, node: CategoryNode, rowKey: string): void {
  if (searchText.value.trim()) {
    event.preventDefault()
    return
  }
  if (!event.dataTransfer) return
  dragPayload.value = { kind: 'category', nodeId: node.id }
  draggingRowKey.value = rowKey
  dropTarget.value = null
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/mdpad-category', node.id)
}

function verticalDropPosition(event: DragEvent): 'before' | 'after' {
  const element = event.currentTarget as HTMLElement | null
  if (!element) return 'before'
  const rect = element.getBoundingClientRect()
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

/** 分类行分三段：上缘插入前、中间移入该分类、下缘插入后 */
function categoryDropPosition(event: DragEvent): 'before' | 'after' | 'inside' {
  const element = event.currentTarget as HTMLElement | null
  if (!element) return 'inside'
  const rect = element.getBoundingClientRect()
  const ratio = (event.clientY - rect.top) / Math.max(1, rect.height)
  if (ratio < 0.3) return 'before'
  if (ratio > 0.7) return 'after'
  return 'inside'
}

function nodeContains(node: CategoryNode, id: string): boolean {
  if (node.id === id) return true
  return node.children.some((child) => nodeContains(child, id))
}

function hasTextPayload(event: DragEvent): boolean {
  const types = Array.from(event.dataTransfer?.types ?? [])
  return types.includes('text/plain') || types.includes('text/mdpad-file') || types.includes('text/mdpad-path')
}

function onRowDragOver(event: DragEvent, row: CategoryRow): void {
  if (!event.dataTransfer) return
  const payload = dragPayload.value

  if (payload?.kind === 'category') {
    if (row.kind !== 'category' || searchText.value.trim()) return
    if (row.node.id === payload.nodeId) return
    const source = findNodeById(payload.nodeId)
    // 拖进自己的子树没有意义，直接不给落点反馈
    if (source && nodeContains(source, row.node.id)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    dropTarget.value = { key: row.key, position: categoryDropPosition(event) }
    return
  }

  if (row.kind === 'category') {
    if (!payload && !hasTextPayload(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = payload ? 'move' : 'copy'
    dropTarget.value = { key: row.key, position: 'inside' }
    return
  }

  // 文件行只接受文件排序；搜索状态下的行是过滤视图，不参与顺序调整
  if (row.kind !== 'file' || searchText.value.trim() || !payload) return
  if (payload.filePath === row.filePath) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  dropTarget.value = { key: row.key, position: verticalDropPosition(event) }
}

function onRowDragLeave(event: DragEvent, row: CategoryRow): void {
  const element = event.currentTarget as HTMLElement | null
  const next = event.relatedTarget as Node | null
  if (element && next && element.contains(next)) return
  if (dropTarget.value?.key === row.key) dropTarget.value = null
}

function reportCategoryMove(result: CategoryMoveResult, name: string): boolean {
  if (result === 'ok') return true
  if (result === 'duplicate') ElMessage.warning(`目标层级已有同名分类「${name}」，未移动`)
  else if (result === 'cycle') ElMessage.warning(`不能把「${name}」移到它自己的子分类里`)
  else if (result === 'self') ElMessage.info(`「${name}」已经在这个位置`)
  else ElMessage.error(`分类「${name}」不存在，未移动`)
  return false
}

function expandCategory(nodeId: string): void {
  const next = new Set(expandedIds.value)
  next.add(nodeId)
  replaceExpanded(next)
}

async function onRowDrop(event: DragEvent, row: CategoryRow): Promise<void> {
  event.preventDefault()
  const target = dropTarget.value
  dropTarget.value = null
  if (!target || target.key !== row.key) return

  const payload = dragPayload.value
  const filePath =
    payload?.kind === 'file'
      ? payload.filePath
      : event.dataTransfer?.getData('text/mdpad-file') ||
        event.dataTransfer?.getData('text/mdpad-path') ||
        event.dataTransfer?.getData('text/plain') ||
        ''

  if (payload?.kind === 'category') {
    const position = target.position
    if (row.kind !== 'category' || position === 'root') return
    const sourceName = findNodeById(payload.nodeId)?.name ?? ''
    try {
      const result = await moveCategoryNode(payload.nodeId, row.node.id, position)
      if (!reportCategoryMove(result, sourceName)) return
      if (position === 'inside') expandCategory(row.node.id)
      void nextTick(updateStickyCategory)
    } catch (error) {
      categorySaveError(error)
    }
    return
  }

  if (!filePath) return

  if (row.kind === 'category') {
    let added = false
    try {
      added = await addFileToCategoryById(row.node.id, filePath)
    } catch (error) {
      categorySaveError(error)
      return
    }
    const name = fileNameOf(filePath)
    if (!added) {
      ElMessage.info(`“${name}”已在分类「${row.node.name}」中`)
      return
    }
    const next = new Set(expandedIds.value)
    next.add(row.node.id)
    replaceExpanded(next)
    await refreshFileStatus()
    ElMessage.success(`已将“${name}”添加到「${row.node.name}」`)
    return
  }

  if (!row.filePath || target.position === 'inside' || target.position === 'root') return
  try {
    await reorderFileInCategory(row.node.id, filePath, row.filePath, target.position)
  } catch (error) {
    categorySaveError(error)
  }
}

/* ---------- 分类标题作为“移到根目录”的投放区 ---------- */

function onRootDragOver(event: DragEvent): void {
  if (dragPayload.value?.kind !== 'category' || searchText.value.trim() || !event.dataTransfer) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  dropTarget.value = { key: 'root-drop', position: 'root' }
}

function onRootDragLeave(event: DragEvent): void {
  const element = event.currentTarget as HTMLElement | null
  const next = event.relatedTarget as Node | null
  if (element && next && element.contains(next)) return
  if (dropTarget.value?.key === 'root-drop') dropTarget.value = null
}

async function onRootDrop(event: DragEvent): Promise<void> {
  event.preventDefault()
  const target = dropTarget.value
  dropTarget.value = null
  if (target?.key !== 'root-drop') return
  const payload = dragPayload.value
  if (payload?.kind !== 'category') return

  const sourceName = findNodeById(payload.nodeId)?.name ?? ''
  try {
    const result = await moveCategoryNode(payload.nodeId, null, 'inside')
    if (reportCategoryMove(result, sourceName)) {
      ElMessage.success(`已将「${sourceName}」移到根目录`)
      void nextTick(updateStickyCategory)
    }
  } catch (error) {
    categorySaveError(error)
  }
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

/** 当前文件所属分类（同一文件只保留一个分类归属） */
const currentFileCategoryNames = computed(() => {
  const tab = activeTab.value
  return tab?.filePath ? getFileCategoryLabels(tab.filePath) : []
})

const currentFilePath = computed(() => activeTab.value?.filePath ?? '')

/* ---------- 文件右键菜单 ---------- */

const ctxVisible = ref(false)
const ctxX = ref(0)
const ctxY = ref(0)
const ctxMenuRef = ref<HTMLElement | null>(null)
const ctxNode = ref<CategoryNode | null>(null)
const ctxFile = ref<string | null>(null)
let unbindFileCtxDismiss: (() => void) | null = null

function closeContextMenu(): void {
  ctxVisible.value = false
  unbindFileCtxDismiss?.()
  unbindFileCtxDismiss = null
}

function ctxRenameFile(): void {
  const filePath = ctxFile.value
  closeContextMenu()
  if (filePath) emit('rename-file', filePath)
}

function ctxAddFileToCategory(): void {
  const filePath = ctxFile.value
  closeContextMenu()
  if (filePath) emit('add-to-category', filePath, fileNameOf(filePath))
}

/** 菜单靠近窗口边缘时向内/向上翻转，避免被窗口裁掉 */
function applyContextMenuPosition(el: HTMLElement | null, x: number, y: number): void {
  const pos = fitContextMenuPosition(el, x, y)
  if (!pos) return
  ctxX.value = pos.left
  ctxY.value = pos.top
}

function openFileContextMenu(e: MouseEvent, node: CategoryNode | null, filePath: string): void {
  e.preventDefault()
  e.stopPropagation()
  unbindFileCtxDismiss?.()
  closeCatContextMenu()
  ctxNode.value = node
  ctxFile.value = filePath
  ctxX.value = e.clientX
  ctxY.value = e.clientY
  ctxVisible.value = true
  void nextTick(() => applyContextMenuPosition(ctxMenuRef.value, e.clientX, e.clientY))
  unbindFileCtxDismiss = bindContextMenuDismiss(closeContextMenu)
}

/* ---------- 分类右键菜单：把重命名 / 新建子分类 / 删除收进一个入口 ---------- */

const catCtxVisible = ref(false)
const catCtxX = ref(0)
const catCtxY = ref(0)
const catCtxMenuRef = ref<HTMLElement | null>(null)
const catCtxNode = ref<CategoryNode | null>(null)
let unbindCatCtxDismiss: (() => void) | null = null

function closeCatContextMenu(): void {
  catCtxVisible.value = false
  unbindCatCtxDismiss?.()
  unbindCatCtxDismiss = null
}

function openCategoryContextMenu(e: MouseEvent, node: CategoryNode): void {
  e.preventDefault()
  e.stopPropagation()
  unbindCatCtxDismiss?.()
  closeContextMenu()
  catCtxNode.value = node
  catCtxX.value = e.clientX
  catCtxY.value = e.clientY
  catCtxVisible.value = true
  void nextTick(() => {
    const pos = fitContextMenuPosition(catCtxMenuRef.value, e.clientX, e.clientY)
    if (!pos) return
    catCtxX.value = pos.left
    catCtxY.value = pos.top
  })
  unbindCatCtxDismiss = bindContextMenuDismiss(closeCatContextMenu)
}

function takeCatNode(): CategoryNode | null {
  const node = catCtxNode.value
  closeCatContextMenu()
  return node
}

const catCtxSiblings = computed(() => {
  const node = catCtxNode.value
  return node ? siblingsOf(node) : []
})
const catCtxIndex = computed(() => {
  const node = catCtxNode.value
  return node ? catCtxSiblings.value.findIndex((item) => item.id === node.id) : -1
})
const catCtxCanMoveUp = computed(() => catCtxIndex.value > 0)
const catCtxCanMoveDown = computed(
  () => catCtxIndex.value >= 0 && catCtxIndex.value < catCtxSiblings.value.length - 1
)
const catCtxIsRoot = computed(() => {
  const node = catCtxNode.value
  return !!node && categoryData.value.roots.some((item) => item.id === node.id)
})

const ctxFileIndex = computed(() => {
  const node = ctxNode.value
  const filePath = ctxFile.value
  if (!node || !filePath) return -1
  const key = normalizePathKey(filePath)
  return node.filePaths.findIndex((path) => normalizePathKey(path) === key)
})
const ctxFileCanMoveUp = computed(() => ctxFileIndex.value > 0)
const ctxFileCanMoveDown = computed(
  () => ctxFileIndex.value >= 0 && ctxFileIndex.value < (ctxNode.value?.filePaths.length ?? 0) - 1
)

function ctxMoveCategory(offset: number): void {
  if (searchText.value.trim()) {
    closeCatContextMenu()
    ElMessage.info('搜索结果中不能调整顺序，请先清除搜索')
    return
  }
  const node = takeCatNode()
  if (!node) return
  const siblings = siblingsOf(node)
  const index = siblings.findIndex((item) => item.id === node.id)
  const neighbor = siblings[index + offset]
  if (!neighbor) return
  void reorderCategoryNode(node.id, neighbor.id, offset < 0 ? 'before' : 'after').catch(categorySaveError)
}

async function ctxMoveToRoot(): Promise<void> {
  if (searchText.value.trim()) {
    closeCatContextMenu()
    ElMessage.info('搜索结果中不能移动分类，请先清除搜索')
    return
  }
  const node = takeCatNode()
  if (!node) return
  try {
    const result = await moveCategoryNode(node.id, null, 'inside')
    if (reportCategoryMove(result, node.name)) {
      ElMessage.success(`已将「${node.name}」移到根目录`)
      void nextTick(updateStickyCategory)
    }
  } catch (error) {
    categorySaveError(error)
  }
}

function ctxMoveFile(offset: number): void {
  if (searchText.value.trim()) {
    closeContextMenu()
    ElMessage.info('搜索结果中不能调整顺序，请先清除搜索')
    return
  }
  const node = ctxNode.value
  const filePath = ctxFile.value
  closeContextMenu()
  if (!node || !filePath) return
  const index = node.filePaths.findIndex((path) => normalizePathKey(path) === normalizePathKey(filePath))
  const neighbor = node.filePaths[index + offset]
  if (!neighbor) return
  void reorderFileInCategory(node.id, filePath, neighbor, offset < 0 ? 'before' : 'after').catch(categorySaveError)
}

function ctxAddCurrent(): void {
  const node = takeCatNode()
  if (node) void addCurrentTo(node)
}

function ctxAddChild(): void {
  const node = takeCatNode()
  if (node) void addChildNode(node)
}

function ctxCreateProject(): void {
  const node = takeCatNode()
  if (!node) return
  const files = [...allFilePaths([node])]
  emit('create-project', { name: node.name, categoryId: node.id, files })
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
    <div
      ref="categorizedHeadRef"
      class="section-heading categorized-head"
      :class="{ 'root-drop-active': dropTarget?.key === 'root-drop' }"
      @click="onCategoryHeadClick"
      @dragover="onRootDragOver"
      @dragleave="onRootDragLeave"
      @drop="onRootDrop"
    >
      <span class="section-title">
        <span class="section-title-icon"><AppIcon name="folder" :size="14" /></span>
        分类
      </span>
      <span class="section-count">{{ topLevelCount }}</span>
      <span
        v-if="dragPayload?.kind === 'category' && !searchText"
        class="root-drop-hint"
      >
        拖到标题→根目录
      </span>
      <span
        v-else-if="stickyCategory && !searchText"
        class="section-current"
        :title="`当前分类：${stickyCategory}`"
      >
        <span class="section-current-divider" aria-hidden="true">›</span>
        <span class="section-current-name">{{ stickyCategory }}</span>
      </span>
      <span class="section-spacer"></span>
      <button
        class="category-collapse-btn section-collapse-btn"
        type="button"
        title="收起整个分类面板"
        aria-label="收起整个分类面板"
        @click="emit('toggle-collapse')"
      >
        <span>收起分类</span>
        <AppIcon name="chevron-up" :size="12" :stroke-width="2" />
      </button>
    </div>

    <div class="category-toolbar">
      <div class="search-box">
        <AppIcon name="search" :size="13" class="search-icon" />
        <input v-model="searchText" class="cat-search" type="text" placeholder="搜索分类、文件或正文…" title="支持中文、全拼、首字母、中英混输" />
        <button v-if="searchText" class="search-clear" title="清除" @click="searchText = ''">
          <AppIcon name="close" :size="12" />
        </button>
      </div>
      <div class="toolbar-actions" role="toolbar" aria-label="分类操作">
        <button class="toolbar-btn new-category-btn" title="新建顶级分类" @click="addRootCategory">
          <AppIcon name="folder-plus" :size="13" />
          <span>新建分类</span>
        </button>
        <button
          class="toolbar-btn add-current-btn"
          :class="{ disabled: !activeTab?.filePath }"
          title="打开选择器，把当前编辑的文件加入分类"
          @click="requestAddCurrent"
        >
          <AppIcon name="tag" :size="13" />
          <span>加入分类</span>
        </button>
      </div>
    </div>

    <div
      v-if="topLevelCount > 0 || uncategorizedEntries.length > 0"
      ref="navScrollRef"
      class="nav-scroll"
      @scroll.passive="updateStickyCategory"
    >
      <section v-if="topLevelCount > 0" class="nav-section categorized-section">
        <div class="section-list">
          <div v-if="searchText" class="search-summary">
            <span>搜索结果</span>
            <span class="search-summary-count">分类 {{ searchCounts.categories }}</span>
            <span class="search-summary-count">文件 {{ searchCounts.files }}</span>
            <span v-if="searchCounts.content" class="search-summary-count">正文 {{ searchCounts.content }}</span>
            <span v-if="searchCounts.uncategorized" class="search-summary-count">未分类 {{ searchCounts.uncategorized }}</span>
            <span v-if="contentSearching" class="search-summary-state">正文检索中…</span>
          </div>
          <template v-for="row in visibleRows" :key="row.key">
            <!-- 分类行 -->
            <div
              v-if="row.kind === 'category'"
              class="cat-row tree-node"
              :class="{
                'drop-target': dropTarget?.key === row.key && dropTarget.position === 'inside',
                'drop-before': dropTarget?.key === row.key && dropTarget.position === 'before',
                'drop-after': dropTarget?.key === row.key && dropTarget.position === 'after',
                dragging: draggingRowKey === row.key
              }"
              :style="{ paddingLeft: 8 + row.depth * 16 + 'px', '--tree-depth': row.depth }"
              :data-depth="row.depth"
              :data-cat-name="row.node.name"
              :title="`${row.node.name}：${countCategoryFiles(row.node)} 个文件，${countCategoryNodes(row.node) - 1} 个子分类；拖动可排序、放入其他分类，拖到标题栏可移到根目录`"
              :aria-expanded="isExpanded(row.node.id)"
              role="button"
              tabindex="0"
              :aria-label="`${row.node.name}，${countCategoryFiles(row.node)} 个文件，回车展开或收起`"
              :draggable="!searchText"
              @keydown.enter.prevent="toggleExpand(row.node.id)"
              @keydown.space.prevent="toggleExpand(row.node.id)"
              @contextmenu="openCategoryContextMenu($event, row.node)"
              @dragstart="onCategoryDragStart($event, row.node, row.key)"
              @dragend="resetDrag"
              @dragover="onRowDragOver($event, row)"
              @dragleave="onRowDragLeave($event, row)"
              @drop="onRowDrop($event, row)"
            >
              <span
                class="expand-icon"
                :class="{ leaf: !row.node.children.length && !row.node.filePaths.length }"
                @click.stop="toggleExpand(row.node.id)"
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
              <span class="cat-label">
                <span class="cat-name" @click.stop @dblclick="renameNode(row.node)">{{ row.node.name }}</span>
                <span v-if="searchText && row.trail.length" class="search-trail">{{ row.trail.join(' / ') }}</span>
              </span>
              <span
                v-if="dropTarget?.key === row.key && dropTarget.position === 'inside' && dragPayload"
                class="drop-mode"
              >
                {{ dragPayload.kind === 'category' ? '成为子分类' : '移入此分类' }}
              </span>
              <span v-if="searchText" class="search-kind" :class="{ context: !row.matched && row.depth > 0 }">{{ row.matched || row.depth === 0 ? '分类' : '上级' }}</span>
              <span class="cat-count">{{ countCategoryFiles(row.node) }}</span>
              <div class="row-actions">
                <button class="icon-btn" title="把当前打开的文件加入此分类" aria-label="把当前打开的文件加入此分类" @click.stop="addCurrentTo(row.node)">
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
              class="cat-file tree-node tree-file"
              :class="{
                missing: row.filePath && isMissing(row.filePath),
                'is-active': row.filePath === currentFilePath,
                'drop-before': dropTarget?.key === row.key && dropTarget.position === 'before',
                'drop-after': dropTarget?.key === row.key && dropTarget.position === 'after',
                dragging: draggingRowKey === row.key
              }"
              :style="{ paddingLeft: 8 + row.depth * 16 + 'px', '--tree-depth': row.depth }"
              :title="`${row.filePath}；拖动可调整文件顺序`"
              role="button"
              tabindex="0"
              :aria-label="`打开 ${row.filePath ? fileNameOf(row.filePath) : ''}`"
              :draggable="!searchText"
              @dragstart="row.filePath && onFileDragStart($event, row.filePath, row.key)"
              @dragend="resetDrag"
              @dragover="onRowDragOver($event, row)"
              @dragleave="onRowDragLeave($event, row)"
              @drop="onRowDrop($event, row)"
              @click="row.filePath && openFile(row.filePath)"
              @keydown.enter.prevent="row.filePath && openFile(row.filePath)"
              @keydown.space.prevent="row.filePath && openFile(row.filePath)"
              @contextmenu="row.filePath && openFileContextMenu($event, row.node, row.filePath)"
            >
              <span class="file-bullet">
                <AppIcon v-if="row.filePath && isMissing(row.filePath)" name="alert" :size="11" :stroke-width="2" />
              </span>
              <TypeBadge v-if="row.filePath" :category="detectFileCategory(row.filePath)" :size="12" />
              <span class="file-label">
                <span class="file-name">{{ row.filePath ? fileNameOf(row.filePath) : '' }}</span>
                <span v-if="row.contentExcerpt" class="search-excerpt">L{{ row.contentLine }} · {{ row.contentExcerpt }}</span>
                <span v-if="searchText" class="search-trail">{{ row.trail.join(' / ') }}</span>
              </span>
              <span v-if="searchText" class="search-kind file" :class="{ context: !row.matched && !row.contentLine }">{{ row.contentLine ? '正文' : row.matched ? '文件' : '同分类' }}</span>
              <span v-if="row.filePath && isMissing(row.filePath)" class="missing-text">已失效</span>
            </div>
          </template>
          <div v-if="visibleRows.length === 0" class="section-empty compact">
            <span>{{ searchText ? '没有匹配的分类' : '还没有分类' }}</span>
            <button v-if="!searchText" class="section-empty-action" @click="addRootCategory">创建分类</button>
          </div>
        </div>
      </section>

      <section
        v-if="uncategorizedEntries.length > 0"
        class="nav-section uncategorized-section"
      >
        <div
          class="section-heading uncategorized-head"
          :class="{ static: !!searchText }"
          @click="!searchText && (uncategorizedOpen = !uncategorizedOpen)"
        >
          <span class="section-title">
            <AppIcon name="inbox" :size="12" :stroke-width="1.7" />
            未分类
          </span>
          <span class="section-count">{{ uncategorizedEntries.length }}</span>
          <span class="section-spacer"></span>
          <span v-if="!searchText" class="section-state">
            {{ uncategorizedVisible ? '收起未分类' : '展开未分类' }}
          </span>
        </div>
        <div v-if="uncategorizedVisible" class="uncategorized-list">
          <div
            v-for="entry in uncategorizedEntries"
            :key="entry.filePath"
            class="cat-file"
            :class="{ 'is-active': entry.filePath === currentFilePath }"
            :title="entry.filePath"
            role="button"
            tabindex="0"
            :aria-label="`打开 ${entry.fileName}`"
            draggable="true"
            @dragstart="onFileDragStart($event, entry.filePath, `u:${normalizePathKey(entry.filePath)}`)"
            @dragend="resetDrag"
            @click="openFile(entry.filePath)"
            @keydown.enter.prevent="openFile(entry.filePath)"
            @keydown.space.prevent="openFile(entry.filePath)"
            @contextmenu="openFileContextMenu($event, null, entry.filePath)"
          >
            <span class="file-bullet"></span>
            <TypeBadge :category="entry.fileCategory" :size="12" />
            <span class="file-label">
              <span class="file-name">{{ entry.fileName }}</span>
              <span
                v-if="contentByPath.get(normalizePathKey(entry.filePath))"
                class="search-excerpt"
              >
                L{{ contentByPath.get(normalizePathKey(entry.filePath))?.line }} ·
                {{ contentByPath.get(normalizePathKey(entry.filePath))?.excerpt }}
              </span>
              <span v-if="searchText" class="search-trail">未分类</span>
            </span>
            <span v-if="searchText" class="search-kind file" :class="{ context: !contentByPath.get(normalizePathKey(entry.filePath)) && !matchSearchText(entry.fileName, searchText).hit }">
              {{ contentByPath.get(normalizePathKey(entry.filePath)) ? '正文' : matchSearchText(entry.fileName, searchText).hit ? '文件' : '未分类' }}
            </span>
            <button
              class="icon-btn uncategorized-action"
              title="把此文件加入分类"
              aria-label="把此文件加入分类"
              @click.stop="emit('add-to-category', entry.filePath, entry.fileName)"
            >
              <AppIcon name="tag" :size="12" />
            </button>
          </div>
        </div>
      </section>
    </div>

    <div v-if="visibleRows.length === 0 && uncategorizedEntries.length === 0" class="category-empty">
      <span class="category-empty-copy">
        <AppIcon :name="searchText ? 'search' : 'tag'" :size="15" :stroke-width="1.4" />
        <span>{{ searchText ? '没有匹配的分类或文件' : '暂无分类' }}</span>
      </span>
      <button v-if="!searchText" class="empty-btn" type="button" @click="addRootCategory">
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
      <button class="hint-action" title="打开可搜索的分类选择器" @click="requestAddCurrent">加入分类</button>
    </div>

    <!-- 分类右键菜单 -->
    <Teleport to="body">
      <div
        v-if="catCtxVisible && catCtxNode"
        ref="catCtxMenuRef"
        class="ctx-menu"
        :style="{ left: catCtxX + 'px', top: catCtxY + 'px' }"
      >
        <div class="ctx-item" @click="ctxAddCurrent">
          <AppIcon name="plus" :size="13" /><span>把当前文件加入此分类</span>
        </div>
        <div class="ctx-item" @click="ctxAddChild">
          <AppIcon name="folder-plus" :size="13" /><span>新建子分类</span>
        </div>
        <div class="ctx-item" @click="ctxCreateProject">
          <AppIcon name="spark" :size="13" /><span>从分类创建项目…</span>
        </div>
        <div class="ctx-divider"></div>
        <div
          class="ctx-item"
          :class="{ disabled: !!searchText || !catCtxCanMoveUp }"
          @click="ctxMoveCategory(-1)"
        >
          <AppIcon name="chevron-up" :size="13" /><span>上移一位</span>
        </div>
        <div
          class="ctx-item"
          :class="{ disabled: !!searchText || !catCtxCanMoveDown }"
          @click="ctxMoveCategory(1)"
        >
          <AppIcon name="chevron-down" :size="13" /><span>下移一位</span>
        </div>
        <div class="ctx-divider"></div>
        <div
          v-if="!catCtxIsRoot"
          class="ctx-item"
          :class="{ disabled: !!searchText }"
          @click="ctxMoveToRoot"
        >
          <AppIcon name="folder" :size="13" /><span>移到根目录</span>
        </div>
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
        v-if="ctxVisible && ctxFile"
        ref="ctxMenuRef"
        class="ctx-menu"
        :style="{ left: ctxX + 'px', top: ctxY + 'px' }"
      >
        <div class="ctx-item" @click="openFile(ctxFile); closeContextMenu()">
          <AppIcon name="file" :size="13" /><span>打开</span>
        </div>
        <div class="ctx-item" @click="showInFolder(ctxFile); closeContextMenu()">
          <AppIcon name="external" :size="13" /><span>在资源管理器中显示</span>
        </div>
        <div class="ctx-item" @click="ctxRenameFile()">
          <AppIcon name="pencil" :size="13" /><span>重命名文件…</span>
        </div>
        <div class="ctx-item" @click="copyPath(ctxFile); closeContextMenu()">
          <AppIcon name="copy" :size="13" /><span>复制文件路径</span>
        </div>
        <template v-if="ctxNode">
          <div class="ctx-divider"></div>
          <div
            class="ctx-item"
            :class="{ disabled: !!searchText || !ctxFileCanMoveUp }"
            @click="ctxMoveFile(-1)"
          >
            <AppIcon name="chevron-up" :size="13" /><span>上移一位</span>
          </div>
          <div
            class="ctx-item"
            :class="{ disabled: !!searchText || !ctxFileCanMoveDown }"
            @click="ctxMoveFile(1)"
          >
            <AppIcon name="chevron-down" :size="13" /><span>下移一位</span>
          </div>
          <div class="ctx-divider"></div>
          <div class="ctx-item danger" @click="removeFile(ctxNode, ctxFile); closeContextMenu()">
            <AppIcon name="trash" :size="13" /><span>从此分类移除</span>
          </div>
        </template>
        <template v-else>
          <div class="ctx-divider"></div>
          <div class="ctx-item" @click="ctxAddFileToCategory()">
            <AppIcon name="tag" :size="13" /><span>加入分类…</span>
          </div>
        </template>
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
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  background: var(--md-sidebar-bg);
  border-bottom: 0;
}

.search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: var(--md-control-h);
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  background: var(--md-soft-bg);
  transition: border-color 0.15s, box-shadow 0.15s, background 0.15s;
}

.search-box:focus-within {
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  background: var(--md-surface);
  box-shadow: var(--md-focus-ring);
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
  font-size: 12.5px;
  border: none;
  background: transparent;
  color: var(--el-text-color-primary);
  outline: none;
}

.cat-search::placeholder {
  color: var(--el-text-color-placeholder);
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 3px;
}

.toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: auto;
  height: 24px;
  padding: 0 6px;
  border: none;
  background: transparent;
  border-radius: 6px;
  cursor: pointer;
  color: var(--el-text-color-secondary);
  flex-shrink: 0;
  font-size: var(--md-font-meta);
  line-height: 1;
  white-space: nowrap;
  transition: background 0.14s, color 0.14s;
}

.toolbar-btn:hover {
  background: var(--md-hover);
  color: var(--el-text-color-primary);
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
  gap: 3px;
}

.category-collapse-btn {
  margin-left: auto;
  gap: 3px;
  color: var(--el-text-color-secondary);
}

.section-collapse-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  height: 24px;
  border: 0;
  background: transparent;
  padding: 0 6px;
  border-radius: 6px;
  font-size: var(--md-font-caption);
  cursor: pointer;
  transition: color 0.15s, background 0.15s;
}

.section-collapse-btn:hover {
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--md-hover) 76%, transparent);
}

.category-collapse-btn:hover {
  color: var(--el-text-color-secondary);
}

.nav-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 0 8px;
  scrollbar-gutter: stable;
}

.nav-section {
  padding-bottom: 4px;
}

.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 34px;
  padding: 0 10px;
  border-bottom: 1px solid var(--md-line);
  background: transparent;
  color: var(--el-text-color-secondary);
}

.uncategorized-section {
  margin-top: 0;
  padding-bottom: 4px;
}

.uncategorized-section .section-heading.uncategorized-head {
  min-height: 34px;
  padding: 0 10px;
  border: 0;
  border-top: 1px solid var(--md-line);
  border-bottom: 1px solid var(--md-line);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}

.uncategorized-section .section-heading.uncategorized-head:hover {
  background: var(--md-hover);
}

.categorized-section .section-heading {
  border-radius: 0;
}

/* 分类模块标题固定为 34px 分区带：与折叠态、历史记录共用同一套平面语言 */
.category-tree > .section-heading.categorized-head {
  position: relative;
  z-index: 2;
  flex: 0 0 34px;
  height: 34px;
  min-height: 34px;
  margin: 0;
  padding: 0 8px 0 10px;
  border: 0;
  border-bottom: 1px solid var(--md-line);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}

.category-tree > .section-heading.categorized-head.root-drop-active {
  background: color-mix(in srgb, var(--el-color-primary) 14%, var(--md-soft-bg));
  box-shadow:
    inset 0 0 0 1px var(--el-color-primary-light-5),
    inset 0 1px 0 color-mix(in srgb, #ffffff 34%, transparent);
}

.root-drop-hint {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--el-color-primary);
  font-size: 10px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.uncategorized-section .section-title {
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.025em;
  color: var(--el-text-color-regular);
}

.uncategorized-section .section-state {
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
}

.section-title {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.025em;
  color: var(--el-text-color-regular);
  white-space: nowrap;
}

.section-title-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}

.section-count {
  flex: none;
  min-width: 20px;
  padding: 0 5px;
  border: 1px solid color-mix(in srgb, var(--md-border) 70%, transparent);
  border-radius: 8px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 10px;
  line-height: 16px;
  text-align: center;
}

.section-current {
  display: flex;
  flex: 0 1 112px;
  align-items: baseline;
  gap: 4px;
  min-width: 44px;
  max-width: 112px;
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
  font-weight: 400;
  letter-spacing: 0;
  overflow: hidden;
  white-space: nowrap;
}

.section-current-divider {
  flex: none;
  opacity: 0.45;
}

.section-current-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.section-spacer {
  flex: 1;
}

.section-state {
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
}

.section-list,
.uncategorized-list {
  display: block;
}

/* 搜索结果的类型与出处：分类名 / 文件名只做文本匹配，路径另起一行作为面包屑 */
.search-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 4px 12px 6px;
  padding: 5px 8px;
  border: 1px solid var(--md-border);
  border-radius: 5px;
  font-size: 10.5px;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color-lighter);
}

.search-summary-count {
  padding: 0 5px;
  border-radius: 3px;
  background: var(--el-fill-color-blank);
  color: var(--el-text-color-regular);
  font-variant-numeric: tabular-nums;
}

.search-summary-state {
  margin-left: auto;
  color: var(--el-text-color-placeholder);
}

.search-kind {
  flex-shrink: 0;
  padding: 0 4px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 3px;
  font-size: 9px;
  line-height: 15px;
  color: var(--el-text-color-placeholder);
  background: var(--el-fill-color-blank);
}

.search-kind.file {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary-light-7);
  background: var(--el-color-primary-light-9);
}

.search-kind.context {
  color: var(--el-text-color-placeholder);
  border-style: dashed;
  background: transparent;
}

.search-trail {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 9.5px;
  line-height: 1.35;
  color: var(--el-text-color-placeholder);
}

.search-excerpt {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 9.5px;
  line-height: 1.35;
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
}

.section-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 18px 10px;
  color: var(--el-text-color-placeholder);
  font-size: 12px;
}

.section-empty.compact {
  flex-direction: row;
  justify-content: center;
  padding: 12px 10px;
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

/* 层级导轨：每一级在左侧画出竖线 + 短横线，让文件夹和它下面的文件成为一条可读的父子链 */
.tree-node::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: calc(6px + var(--tree-depth, 0) * 16px);
  width: 1px;
  background: var(--md-border);
  opacity: 0.55;
  pointer-events: none;
}

.tree-node::after {
  content: '';
  position: absolute;
  top: 50%;
  left: calc(6px + var(--tree-depth, 0) * 16px);
  width: 7px;
  height: 1px;
  background: var(--md-border);
  opacity: 0.55;
  pointer-events: none;
}

.tree-node:hover::before,
.tree-node.is-active::before {
  background: var(--el-color-primary-light-5);
  opacity: 0.8;
}

.cat-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  padding-top: 7px;
  padding-right: 8px;
  padding-bottom: 7px;
  cursor: default;
  transition: background 0.1s, opacity 0.12s, box-shadow 0.12s;
}

.cat-row[draggable='true'],
.cat-file[draggable='true'] {
  cursor: grab;
}

.cat-row[draggable='true']:active,
.cat-file[draggable='true']:active {
  cursor: grabbing;
}

.cat-row:hover,
.cat-row:focus-within {
  background: var(--md-hover);
}

.cat-row.drop-target {
  background: var(--el-color-primary-light-9);
  box-shadow: inset 0 0 0 1px var(--el-color-primary-light-5);
}

.drop-mode {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
  font-size: 9.5px;
  line-height: 16px;
  white-space: nowrap;
}

.cat-row.drop-target .row-actions {
  opacity: 0;
  pointer-events: none;
}

.cat-row.dragging,
.cat-file.dragging {
  opacity: 0.42;
}

.cat-row.drop-before,
.cat-file.drop-before {
  box-shadow: inset 0 2px 0 var(--el-color-primary);
}

.cat-row.drop-after,
.cat-file.drop-after {
  box-shadow: inset 0 -2px 0 var(--el-color-primary);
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

.cat-label {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.cat-name {
  min-width: 0;
  font-size: 12.5px;
  color: var(--el-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: default;
}

.cat-count {
  min-width: 18px;
  padding: 0 5px;
  font-size: 10px;
  line-height: 15px;
  color: var(--el-text-color-secondary);
  text-align: center;
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--md-border) 64%, transparent);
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
  font-size: 12px;
  color: var(--el-text-color-regular);
  transition: background 0.1s;
}

.cat-file:hover {
  background: var(--md-hover);
}

.cat-file.missing {
  opacity: 0.6;
}

/* 当前打开的文件：分类内与未分类内使用同一套选中态，避免只有一处有反馈 */
.cat-file.is-active {
  background: var(--md-hover);
  box-shadow: inset 2px 0 0 var(--el-color-primary);
  color: var(--el-text-color-primary);
}

.cat-file.is-active .file-name {
  font-weight: 600;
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

.file-label {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.file-name {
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

.uncategorized-head.static {
  cursor: default;
}


.uncategorized-list .cat-file { padding-left: 24px; }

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
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 6px 12px;
  color: var(--el-text-color-placeholder);
  font-size: 12.5px;
  text-align: center;
}

.category-empty-copy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 18px;
}

.empty-btn {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: var(--md-control-h);
  margin-top: 0;
  padding: 0 12px;
  font-size: var(--md-font-meta);
  color: var(--md-action-fg);
  background: var(--md-action-bg);
  border: 1px solid transparent;
  border-radius: var(--md-radius-sm);
  cursor: pointer;
}

.empty-btn:hover {
  background: var(--md-action-hover);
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
  height: 22px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: var(--md-soft-bg);
  color: var(--el-color-primary);
  font-size: var(--md-font-caption);
  cursor: pointer;
}

.hint-action:hover {
  background: var(--md-hover);
}
</style>
