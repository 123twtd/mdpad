<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import {
  categoryData,
  saveCategories,
  openFileInTab,
  activeTab,
  removeFileFromCategoryById,
  isFileInAnyCategory,
  flattenCategories
} from '../store'
import TypeBadge from './TypeBadge.vue'
import AppIcon from './AppIcon.vue'
import { detectFileCategory } from '../utils/fileCategory'
import type { CategoryNode } from '../../../shared/types'

/** 虚拟分类面板：
 * - 分类树支持嵌套，文件以路径引用（不移动文件）
 * - "添加当前文件"一键把正在编辑的文件归入分类
 * - 点击文件直接打开为标签页
 * - 右键菜单：打开 / 在资源管理器中显示 / 从分类移除
 * - 搜索时自动展开命中节点
 */

function generateId(): string {
  return `cat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/* ---------- 展开与搜索 ---------- */

const expandedNodes = ref<Set<string>>(new Set())
const searchText = ref('')

const filteredRoots = computed(() => {
  const kw = searchText.value.trim().toLowerCase()
  if (!kw) return categoryData.value.roots

  // 命中分类名或其下任一文件路径时保留该节点（含父链）
  const filterTree = (nodes: CategoryNode[]): CategoryNode[] => {
    const out: CategoryNode[] = []
    for (const n of nodes) {
      const children = filterTree(n.children)
      const selfNameHit = n.name.toLowerCase().includes(kw)
      const fileHit = n.filePaths.some((p) => p.toLowerCase().includes(kw))
      if (selfNameHit || fileHit || children.length > 0) {
        out.push({ ...n, children })
      }
    }
    return out
  }
  return filterTree(categoryData.value.roots)
})

function toggleExpand(nodeId: string): void {
  if (expandedNodes.value.has(nodeId)) expandedNodes.value.delete(nodeId)
  else expandedNodes.value.add(nodeId)
}

function isExpanded(nodeId: string): boolean {
  // 搜索时默认全部展开
  return searchText.value.trim() ? true : expandedNodes.value.has(nodeId)
}

/* ---------- 分类操作 ---------- */

async function addRootCategory(): Promise<void> {
  categoryData.value.roots.push({
    id: generateId(),
    name: '新分类',
    children: [],
    filePaths: []
  })
  await saveCategories()
}

async function addChildNode(parent: CategoryNode): Promise<void> {
  parent.children.push({
    id: generateId(),
    name: '子分类',
    children: [],
    filePaths: []
  })
  expandedNodes.value.add(parent.id)
  await saveCategories()
}

async function renameNode(node: CategoryNode): Promise<void> {
  const { value } = await ElMessageBox.prompt('输入新的分类名称', '重命名分类', {
    inputValue: node.name,
    confirmButtonText: '确定',
    cancelButtonText: '取消'
  })
  const name = value?.trim()
  if (name) {
    node.name = name
    await saveCategories()
  }
}

async function removeNode(nodeId: string): Promise<void> {
  function removeFrom(nodes: CategoryNode[]): boolean {
    const idx = nodes.findIndex((n) => n.id === nodeId)
    if (idx !== -1) {
      nodes.splice(idx, 1)
      return true
    }
    return nodes.some((n) => removeFrom(n.children))
  }
  removeFrom(categoryData.value.roots)
  await saveCategories()
}

/** 删除前确认：分类内含子分类或文件引用时提醒影响范围 */
async function confirmRemoveNode(node: CategoryNode): Promise<void> {
  const countTree = (n: CategoryNode): { cats: number; files: number } => {
    let cats = 1
    let files = n.filePaths.length
    for (const c of n.children) {
      const sub = countTree(c)
      cats += sub.cats
      files += sub.files
    }
    return { cats, files }
  }
  const { cats, files } = countTree(node)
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

/** 工具栏按钮：为当前文件选择目标分类 */
async function addCurrentFileInteractive(): Promise<void> {
  const tab = activeTab.value
  if (!tab?.filePath) {
    await ElMessageBox.alert('当前没有已保存的文件，请先保存后再添加到分类。', '提示')
    return
  }
  const roots = categoryData.value.roots
  if (roots.length === 0) {
    await addRootCategory()
  }
  // 只有一个分类时直接归入，多个则让用户选择
  const flat = flattenCategories(roots)
  if (flat.length === 1) {
    await addCurrentFileTo(flat[0].node)
    return
  }
  try {
    const { value } = await ElMessageBox.prompt(
      '输入目标分类序号（见下方列表）',
      `将“${tab.fileName}”添加到分类`,
      {
        confirmButtonText: '添加',
        cancelButtonText: '取消',
        inputValue: '1',
        message: `${flat.map((f, i) => `${i + 1}. ${f.label}`).join('\n')}`,
        inputPattern: /^\d+$/,
        inputErrorMessage: '请输入序号'
      }
    )
    const idx = Number(value) - 1
    if (idx >= 0 && idx < flat.length) {
      await addCurrentFileTo(flat[idx].node)
    }
  } catch {
    /* 用户取消 */
  }
}

/** 将当前编辑的文件加入指定分类 */
async function addCurrentFileTo(node: CategoryNode): Promise<void> {
  const tab = activeTab.value
  if (!tab?.filePath) {
    await ElMessageBox.alert('当前没有已保存的文件，请先保存后再添加到分类。', '提示')
    return
  }
  if (node.filePaths.includes(tab.filePath)) {
    await ElMessageBox.alert(`"${tab.fileName}" 已在分类"${node.name}"中。`, '提示')
    return
  }
  node.filePaths.push(tab.filePath)
  expandedNodes.value.add(node.id)
  await saveCategories()
}

/* ---------- 文件操作 ---------- */

function getFileName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath
}

async function openFile(filePath: string): Promise<void> {
  await openFileInTab(filePath)
}

async function removeFile(node: CategoryNode, filePath: string): Promise<void> {
  await removeFileFromCategoryById(node.id, filePath)
}

async function showInFolder(filePath: string): Promise<void> {
  await window.mdpad.shell.showInFolder(filePath)
}

async function copyPath(filePath: string): Promise<void> {
  await navigator.clipboard.writeText(filePath)
}

/** 当前文件所属分类名（用于底部提示） */
const currentFileCategoryName = computed(() => {
  const tab = activeTab.value
  return tab?.filePath ? isFileInAnyCategory(tab.filePath) : null
})

/* ---------- 文件右键菜单 ---------- */

const ctxVisible = ref(false)
const ctxX = ref(0)
const ctxY = ref(0)
const ctxNode = ref<CategoryNode | null>(null)
const ctxFile = ref<string | null>(null)

function openFileContextMenu(e: MouseEvent, node: CategoryNode, filePath: string): void {
  e.preventDefault()
  e.stopPropagation()
  ctxNode.value = node
  ctxFile.value = filePath
  ctxX.value = e.clientX
  ctxY.value = e.clientY
  ctxVisible.value = true
  const close = (): void => {
    ctxVisible.value = false
    document.removeEventListener('click', close)
  }
  setTimeout(() => document.addEventListener('click', close), 0)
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
      <button class="toolbar-btn" title="新建顶级分类" @click="addRootCategory">
        <AppIcon name="folder-plus" :size="14" />
      </button>
      <button
        class="toolbar-btn"
        :class="{ disabled: !activeTab?.filePath }"
        title="将当前编辑的文件添加到分类"
        @click="addCurrentFileInteractive"
      >
        <AppIcon name="tag" :size="14" />
      </button>
    </div>

    <div class="category-scroll">
      <template v-for="node in filteredRoots" :key="node.id">
        <div class="cat-node">
          <div class="cat-row" :title="`${node.name}（${node.filePaths.length} 个文件）`">
            <span
              class="expand-icon"
              :class="{ leaf: node.children.length === 0 && node.filePaths.length === 0 }"
              @click="toggleExpand(node.id)"
            >
              <AppIcon
                v-if="node.children.length || node.filePaths.length"
                :name="isExpanded(node.id) ? 'chevron-down' : 'chevron-right'"
                :size="12"
                :stroke-width="2.2"
              />
            </span>
            <span class="folder-icon">
              <AppIcon :name="isExpanded(node.id) ? 'folder-open' : 'folder'" :size="14" />
            </span>
            <span class="cat-name" @dblclick="renameNode(node)">{{ node.name }}</span>
            <span class="cat-count">{{ node.filePaths.length }}</span>
            <div class="row-actions">
              <button class="icon-btn" title="添加当前文件到此分类" @click="addCurrentFileTo(node)">
                <AppIcon name="plus" :size="13" />
              </button>
              <button class="icon-btn" title="新建子分类" @click="addChildNode(node)">
                <AppIcon name="folder-plus" :size="13" />
              </button>
              <button class="icon-btn" title="重命名（也可双击名称）" @click="renameNode(node)">
                <AppIcon name="pencil" :size="13" />
              </button>
              <button class="icon-btn danger" title="删除分类" @click="confirmRemoveNode(node)">
                <AppIcon name="trash" :size="13" />
              </button>
            </div>
          </div>

          <div v-if="isExpanded(node.id)" class="cat-children">
            <!-- 子分类 -->
            <template v-for="child in node.children" :key="child.id">
              <div class="cat-row child">
                <span class="expand-icon leaf"></span>
                <span class="folder-icon">
                  <AppIcon name="folder" :size="13" />
                </span>
                <span class="cat-name" @dblclick="renameNode(child)">{{ child.name }}</span>
                <span class="cat-count">{{ child.filePaths.length }}</span>
                <div class="row-actions">
                  <button class="icon-btn" title="添加当前文件到此分类" @click="addCurrentFileTo(child)">
                    <AppIcon name="plus" :size="13" />
                  </button>
                  <button class="icon-btn" title="重命名（也可双击名称）" @click="renameNode(child)">
                    <AppIcon name="pencil" :size="13" />
                  </button>
                  <button class="icon-btn danger" title="删除分类" @click="confirmRemoveNode(child)">
                    <AppIcon name="trash" :size="13" />
                  </button>
                </div>
              </div>
              <!-- 子分类下的文件 -->
              <div
                v-for="fp in child.filePaths"
                :key="child.id + fp"
                class="cat-file child"
                :title="fp"
                @click="openFile(fp)"
                @contextmenu="openFileContextMenu($event, child, fp)"
              >
                <span class="file-check"></span>
                <TypeBadge :category="detectFileCategory(fp)" :size="12" />
                <span class="file-name">{{ getFileName(fp) }}</span>
              </div>
            </template>
            <!-- 当前分类下的文件 -->
            <div
              v-for="fp in node.filePaths"
              :key="fp"
              class="cat-file"
              :title="fp"
              @click="openFile(fp)"
              @contextmenu="openFileContextMenu($event, node, fp)"
            >
              <span class="file-check"></span>
              <TypeBadge :category="detectFileCategory(fp)" :size="12" />
              <span class="file-name">{{ getFileName(fp) }}</span>
            </div>
          </div>
        </div>
      </template>
    </div>

    <div v-if="filteredRoots.length === 0" class="category-empty">
      <AppIcon :name="searchText ? 'search' : 'tag'" :size="28" :stroke-width="1.3" />
      <p>{{ searchText ? '没有匹配的分类' : '暂无分类' }}</p>
      <p class="empty-hint">分类只保存文件路径引用，不会移动或修改您的文件</p>
      <button v-if="!searchText" class="empty-btn" @click="addRootCategory">
        <AppIcon name="folder-plus" :size="13" />
        <span>创建第一个分类</span>
      </button>
    </div>

    <!-- 当前文件归属提示 -->
    <div v-if="currentFileCategoryName" class="current-file-hint">
      当前文件属于分类「{{ currentFileCategoryName }}」
    </div>

    <!-- 文件右键菜单 -->
    <Teleport to="body">
      <div
        v-if="ctxVisible && ctxNode && ctxFile"
        class="ctx-menu"
        :style="{ left: ctxX + 'px', top: ctxY + 'px' }"
      >
        <div class="ctx-item" @click="openFile(ctxFile); ctxVisible = false">
          <AppIcon name="file" :size="13" /><span>打开</span>
        </div>
        <div class="ctx-item" @click="showInFolder(ctxFile); ctxVisible = false">
          <AppIcon name="external" :size="13" /><span>在资源管理器中显示</span>
        </div>
        <div class="ctx-item" @click="copyPath(ctxFile); ctxVisible = false">
          <AppIcon name="copy" :size="13" /><span>复制文件路径</span>
        </div>
        <div class="ctx-divider"></div>
        <div class="ctx-item danger" @click="removeFile(ctxNode, ctxFile); ctxVisible = false">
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

.category-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}

.cat-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  cursor: default;
  transition: background 0.1s;
}

.cat-row:hover {
  background: var(--el-fill-color-light);
}

.cat-row.child {
  padding-left: 26px;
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
  font-size: 12px;
  color: var(--el-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: text;
}

.cat-count {
  font-size: 10px;
  color: var(--el-text-color-placeholder);
  background: var(--el-fill-color);
  border-radius: 8px;
  padding: 0 6px;
  line-height: 16px;
  flex-shrink: 0;
}

.row-actions {
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s;
  flex-shrink: 0;
}

.cat-row:hover .row-actions {
  opacity: 1;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  border-radius: 3px;
  cursor: pointer;
  color: var(--el-text-color-secondary);
  padding: 0;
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
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px 3px 32px;
  cursor: pointer;
  font-size: 11px;
  color: var(--el-text-color-regular);
  transition: background 0.1s;
}

.cat-file:hover {
  background: var(--el-fill-color-light);
}

.cat-file.child {
  padding-left: 48px;
}

.file-check {
  width: 12px;
  flex-shrink: 0;
}

.file-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.category-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 36px 16px;
  color: var(--el-text-color-placeholder);
  font-size: 13px;
  gap: 6px;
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
  border: 1px solid var(--el-color-primary);
  border-radius: 4px;
  background: transparent;
  color: var(--el-color-primary);
  cursor: pointer;
}

.empty-btn:hover {
  background: var(--el-color-primary-light-9);
}

.current-file-hint {
  flex-shrink: 0;
  padding: 6px 12px;
  font-size: 11px;
  color: var(--el-text-color-secondary);
  background: var(--el-color-primary-light-9);
  border-top: 1px solid var(--el-border-color-extra-light);
}
</style>
