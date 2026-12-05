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
import { isOfficeFile } from './lib/officePreview'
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

function rootsFromArgs(args: Record<string, unknown>): string[] {
  const raw = Array.isArray(args.__roots) ? args.__roots : []
  const roots = raw
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
  if (roots.length) return roots
  const workspace = typeof args.__workspace === 'string' ? args.__workspace.trim() : ''
  if (workspace) return [workspace]
  return (aiActiveProject.value?.paths ?? []).filter(Boolean)
}

function resolveFilePath(rawPath: string, roots: string[] = []): string {
  const clean = rawPath.trim()
  if (!clean) return ''
  // 绝对路径（Windows 盘符或 UNC 或 POSIX 根）直接用
  if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(clean)) return clean
  const root = roots[0]
  if (!root) return clean
  const sep = root.includes('\\') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${sep}${clean.replace(/^[\\/]+/, '')}`
}

function allowedFilesFromArgs(args: Record<string, unknown>): string[] {
  return (Array.isArray(args.__allowed_files) ? args.__allowed_files : [])
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
}

function isAllowedFile(filePath: string, allowed: string[]): boolean {
  if (!filePath || !allowed.length) return false
  const target = filePath.replace(/\\/g, '/').toLowerCase()
  return allowed.some((item) => item.replace(/\\/g, '/').toLowerCase() === target)
}

function isInsideRoot(filePath: string, roots: string[]): boolean {
  if (!filePath || !roots.length) return true
  const target = filePath.replace(/\\/g, '/').toLowerCase()
  return roots.some((root) => {
    const base = root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    return target === base || target.startsWith(base + '/')
  })
}

function visibleTabIds(): Set<string> {
  const visible = new Set<string>()
  if (typeof document === 'undefined') return visible
  const container = document.querySelector('.tab-scroll')
  if (!container) return visible
  const bounds = container.getBoundingClientRect()
  for (const node of document.querySelectorAll<HTMLElement>('.tab-item[data-tab-id]')) {
    const rect = node.getBoundingClientRect()
    if (rect.right > bounds.left + 1 && rect.left < bounds.right - 1) {
      const id = node.dataset.tabId
      if (id) visible.add(id)
    }
  }
  return visible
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
        const roots = rootsFromArgs(args)
        const allowed = allowedFilesFromArgs(args)
        const includeOther = args.include_other === true
        const visible = visibleTabIds()
        const all = tabs.value.map((t, index) => ({
          index,
          id: t.id,
          fileName: t.fileName,
          filePath: t.filePath,
          inScope: t.filePath ? isInsideRoot(t.filePath, roots) || isAllowedFile(t.filePath, allowed) : true,
          visible: visible.size ? visible.has(t.id) : undefined,
          active: t.id === activeTabId.value,
          isModified: t.isModified,
          viewMode: t.viewMode,
          cursorLine: t.cursorLine
        }))
        const list = includeOther ? all : all.filter((item) => item.inScope)
        const visibleCount = visible.size
          ? list.filter((item) => item.visible !== false).length
          : list.length
        const payload = {
          count: visibleCount,
          openCount: list.length,
          visibleCount,
          total: all.length,
          hidden: all.filter((item) => item.visible === false).length,
          includeOther,
          note: '回答用户“打开了几个选项卡”时以 count/visibleCount 为准；openCount 是含横向滚动未显示项的总数。',
          tabs: list
        }
        return {
          ok: true,
          content: list.length ? JSON.stringify(payload, null, 2) : '当前项目没有打开的选项卡。'
        }
      }

      case 'ui_open_file': {
        const rawPath = typeof args.path === 'string' ? args.path : ''
        if (!rawPath.trim()) return { ok: false, error: 'path 不能为空' }
        const targetPath = resolveFilePath(rawPath, rootsFromArgs(args))
        const before = new Set(tabs.value.map((item) => item.id))
        const tab = await openFileInTab(targetPath)
        if (!tab && isOfficeFile(targetPath)) {
          return { ok: true, content: `已在应用内预览 Office 文档：${targetPath}` }
        }
        if (!tab) return { ok: false, error: `无法打开文件：${targetPath}` }
        const line = typeof args.line === 'number' && args.line >= 1 ? Math.trunc(args.line) : null
        if (line) updateTabCursor(tab.id, line, 1)
        const created = !before.has(tab.id)
        return {
          ok: true,
          content: `${created ? '已新建并打开' : '文件已在选项卡中，已切换过去'}：${tab.fileName}（id=${tab.id}${tab.filePath ? `, path=${tab.filePath}` : ''}${line ? `, line=${line}` : ''}）`
        }
      }

      case 'ui_switch_tab': {
        const tabId = typeof args.tab_id === 'string' ? args.tab_id.trim() : ''
        const filePath = typeof args.file_path === 'string' ? args.file_path.trim() : ''
        const fileName = typeof args.file_name === 'string' ? args.file_name.trim().toLowerCase() : ''
        let target = tabId ? tabs.value.find((t) => t.id === tabId) : undefined
        if (!target && filePath) target = findTabByPath(resolveFilePath(filePath, rootsFromArgs(args))) ?? findTabByPath(filePath)
        if (!target && fileName) {
          const roots = rootsFromArgs(args)
          const allowed = allowedFilesFromArgs(args)
          target = tabs.value.find(
            (t) =>
              t.fileName.toLowerCase().includes(fileName) &&
              (isInsideRoot(t.filePath || '', roots) || isAllowedFile(t.filePath || '', allowed))
          )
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
        if (!target && filePath) target = findTabByPath(resolveFilePath(filePath, rootsFromArgs(args))) ?? findTabByPath(filePath)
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
