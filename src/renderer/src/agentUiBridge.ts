import {
  activeTab,
  activeTabId,
  categoryData,
  closeTab,
  findTabByPath,
  flattenCategories,
  openFileInTab,
  setSidebarVisible,
  setTabViewMode,
  sidebarCategoryOpen,
  sidebarTab,
  sidebarVisible,
  tabs,
  toggleSidebar,
  updateSettings,
  updateTabCursor
} from './store'
import { aiActiveProject } from './aiWorkspace'
import type { AgentUiActionResult, CategoryNode, ViewMode } from '../../shared/types'

function findCategoryNode(
  nodes: CategoryNode[],
  predicate: (node: CategoryNode) => boolean
): { node: CategoryNode; ancestors: CategoryNode[] } | null {
  for (const node of nodes) {
    if (predicate(node)) return { node, ancestors: [] }
    const child = findCategoryNode(node.children, predicate)
    if (child) return { node: child.node, ancestors: [node, ...child.ancestors] }
  }
  return null
}

function resolveFilePath(rawPath: string): string {
  const clean = rawPath.trim()
  if (!clean) return ''
  // 绝对路径（Windows 盘符或 UNC 或 POSIX 根）直接用
  if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(clean)) return clean
  const root = aiActiveProject.value?.paths?.[0]
  if (!root) return clean
  const sep = root.includes('\\') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${sep}${clean.replace(/^[\\/]+/, '')}`
}

/**
 * 执行来自 agent-kernel 的 MdPad UI 操控动作，返回结构化结果回传给内核。
 */
export async function executeAgentUiAction(
  action: string,
  args: Record<string, unknown>
): Promise<AgentUiActionResult> {
  try {
    switch (action) {
      case 'ui_list_tabs': {
        const list = tabs.value.map((t, index) => ({
          index,
          id: t.id,
          fileName: t.fileName,
          filePath: t.filePath,
          active: t.id === activeTabId.value,
          isModified: t.isModified,
          viewMode: t.viewMode,
          cursorLine: t.cursorLine
        }))
        return {
          ok: true,
          content: list.length ? JSON.stringify(list, null, 2) : '当前没有打开的选项卡。'
        }
      }

      case 'ui_open_file': {
        const rawPath = typeof args.path === 'string' ? args.path : ''
        if (!rawPath.trim()) return { ok: false, error: 'path 不能为空' }
        const targetPath = resolveFilePath(rawPath)
        const tab = await openFileInTab(targetPath)
        if (!tab) return { ok: false, error: `无法打开文件：${targetPath}` }
        const line = typeof args.line === 'number' && args.line >= 1 ? Math.trunc(args.line) : null
        if (line) updateTabCursor(tab.id, line, 1)
        return {
          ok: true,
          content: `已打开选项卡：${tab.fileName}（id=${tab.id}${tab.filePath ? `, path=${tab.filePath}` : ''}${line ? `, line=${line}` : ''}）`
        }
      }

      case 'ui_switch_tab': {
        const tabId = typeof args.tab_id === 'string' ? args.tab_id.trim() : ''
        const filePath = typeof args.file_path === 'string' ? args.file_path.trim() : ''
        const fileName = typeof args.file_name === 'string' ? args.file_name.trim().toLowerCase() : ''
        let target = tabId ? tabs.value.find((t) => t.id === tabId) : undefined
        if (!target && filePath) target = findTabByPath(resolveFilePath(filePath)) ?? findTabByPath(filePath)
        if (!target && fileName) {
          target = tabs.value.find((t) => t.fileName.toLowerCase().includes(fileName))
        }
        if (!target) return { ok: false, error: '未找到匹配的已打开选项卡' }
        activeTabId.value = target.id
        return { ok: true, content: `已切换到选项卡：${target.fileName}（id=${target.id}）` }
      }

      case 'ui_close_tab': {
        const tabId = typeof args.tab_id === 'string' ? args.tab_id.trim() : ''
        const filePath = typeof args.file_path === 'string' ? args.file_path.trim() : ''
        const force = args.force === true
        let target = tabId ? tabs.value.find((t) => t.id === tabId) : undefined
        if (!target && filePath) target = findTabByPath(resolveFilePath(filePath)) ?? findTabByPath(filePath)
        if (!target && !tabId && !filePath) target = activeTab.value ?? undefined
        if (!target) return { ok: false, error: '未找到要关闭的选项卡' }
        if (target.isModified && !force) {
          return { ok: false, error: `选项卡「${target.fileName}」有未保存修改；如需强制关闭请传 force=true` }
        }
        closeTab(target.id)
        return { ok: true, content: `已关闭选项卡：${target.fileName}` }
      }

      case 'ui_list_categories': {
        const flat = flattenCategories(categoryData.value.roots)
        if (!flat.length) return { ok: true, content: '当前没有配置任何文件分类。' }
        const summary = flat.map((item) => ({
          id: item.id,
          label: item.label,
          fileCount: item.node.filePaths.length,
          files: item.node.filePaths.slice(0, 30)
        }))
        return { ok: true, content: JSON.stringify(summary, null, 2) }
      }

      case 'ui_open_category': {
        const categoryId = typeof args.category_id === 'string' ? args.category_id.trim() : ''
        const name = typeof args.name === 'string' ? args.name.trim().toLowerCase() : ''
        const match = findCategoryNode(categoryData.value.roots, (node) => {
          if (categoryId && node.id === categoryId) return true
          if (name && node.name.toLowerCase().includes(name)) return true
          return false
        })
        if (!match) return { ok: false, error: '未找到匹配的文件分类' }
        if (!sidebarVisible.value) await setSidebarVisible(true)
        sidebarTab.value = 'category'
        sidebarCategoryOpen.value = true
        await updateSettings({ sidebarTab: 'category', sidebarCategoryOpen: true })
        window.dispatchEvent(
          new CustomEvent('mdpad:open-category', {
            detail: { id: match.node.id, ancestorIds: match.ancestors.map((a) => a.id) }
          })
        )
        return {
          ok: true,
          content: `已在侧栏打开分类「${match.node.name}」（含 ${match.node.filePaths.length} 个文件）`
        }
      }

      case 'ui_set_view_mode': {
        const mode = typeof args.mode === 'string' ? args.mode.trim() : ''
        if (!['edit', 'split', 'preview'].includes(mode)) {
          return { ok: false, error: 'mode 必须是 edit、split 或 preview 之一' }
        }
        if (!activeTab.value) return { ok: false, error: '当前没有打开的文档选项卡' }
        setTabViewMode(activeTab.value.id, mode as ViewMode)
        return { ok: true, content: `已将「${activeTab.value.fileName}」切换为 ${mode} 视图` }
      }

      case 'ui_toggle_sidebar': {
        if (typeof args.visible === 'boolean') {
          await setSidebarVisible(args.visible)
        } else {
          await toggleSidebar()
        }
        return { ok: true, content: sidebarVisible.value ? '侧边栏已展开' : '侧边栏已收起' }
      }

      default:
        return { ok: false, error: `未知 UI 操作：${action}` }
    }
  } catch (error) {
    return { ok: false, error: (error as Error).message || 'UI 操作执行失败' }
  }
}
