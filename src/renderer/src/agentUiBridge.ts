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

type TabVisibility = 'full' | 'partial' | 'hidden'

interface TabScrollSnapshot {
  scrollLeft: number
  scrollWidth: number
  clientWidth: number
  maxScrollLeft: number
  canScrollLeft: boolean
  canScrollRight: boolean
  items: Array<{ id: string; visibility: TabVisibility }>
}

function tabScrollContainer(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const container = document.querySelector<HTMLElement>('.tab-scroll')
  if (!container || container.clientWidth <= 0) return null
  return container
}

function readTabScrollSnapshot(): TabScrollSnapshot | null {
  const container = tabScrollContainer()
  if (!container) return null
  const bounds = container.getBoundingClientRect()
  const items: Array<{ id: string; visibility: TabVisibility }> = []
  for (const node of container.querySelectorAll<HTMLElement>('.tab-item[data-tab-id]')) {
    const id = node.dataset.tabId
    if (!id) continue
    const rect = node.getBoundingClientRect()
    const overlaps = rect.width > 0 && rect.height > 0 && rect.right > bounds.left + 1 && rect.left < bounds.right - 1
    const fullyInside = overlaps && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1
    items.push({ id, visibility: fullyInside ? 'full' : overlaps ? 'partial' : 'hidden' })
  }
  const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth)
  return {
    scrollLeft: Math.round(container.scrollLeft),
    scrollWidth: container.scrollWidth,
    clientWidth: container.clientWidth,
    maxScrollLeft,
    canScrollLeft: container.scrollLeft > 1,
    canScrollRight: container.scrollLeft < maxScrollLeft - 1,
    items
  }
}

function waitForTabScroll(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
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
        // 选项卡栏是应用级的；默认返回全部打开项，inScope 只作为标记。
        // 只有调用方明确传 include_other=false 时才收窄到当前项目/授权范围。
        const includeOther = args.include_other !== false
        const snapshot = readTabScrollSnapshot()
        const visibilityById = new Map(snapshot?.items.map((item) => [item.id, item.visibility]) ?? [])
        const all = tabs.value.map((t, index) => {
          const visibility = visibilityById.get(t.id)
          return {
            index,
            id: t.id,
            fileName: t.fileName,
            filePath: t.filePath,
            inScope: t.filePath ? isInsideRoot(t.filePath, roots) || isAllowedFile(t.filePath, allowed) : true,
            visibility: visibility ?? null,
            visible: visibility ? visibility !== 'hidden' : undefined,
            fullyVisible: visibility ? visibility === 'full' : undefined,
            active: t.id === activeTabId.value,
            isModified: t.isModified,
            viewMode: t.viewMode,
            cursorLine: t.cursorLine
          }
        })
        const list = includeOther ? all : all.filter((item) => item.inScope)
        const inScopeCount = all.filter((item) => item.inScope).length
        // 可见性只描述横向滚动视口，绝不能拿来回答“一共开了几个”。
        const visibleItems = snapshot ? all.filter((item) => item.visibility === 'full' || item.visibility === 'partial') : []
        const fullyVisibleItems = all.filter((item) => item.visibility === 'full')
        const partiallyVisibleItems = all.filter((item) => item.visibility === 'partial')
        const hiddenItems = all.filter((item) => item.visibility === 'hidden')
        const payload = {
          count: all.length,
          openCount: all.length,
          inScopeCount,
          returnedCount: list.length,
          visibleKnown: snapshot !== null,
          visibleCount: snapshot ? visibleItems.length : null,
          fullyVisibleCount: snapshot ? fullyVisibleItems.length : null,
          partiallyVisibleCount: snapshot ? partiallyVisibleItems.length : null,
          hiddenCount: snapshot ? hiddenItems.length : null,
          visibleIds: snapshot ? visibleItems.map((item) => item.id) : [],
          fullyVisibleIds: snapshot ? fullyVisibleItems.map((item) => item.id) : [],
          partiallyVisibleIds: snapshot ? partiallyVisibleItems.map((item) => item.id) : [],
          hiddenIds: snapshot ? hiddenItems.map((item) => item.id) : [],
          scrollLeft: snapshot?.scrollLeft ?? null,
          scrollWidth: snapshot?.scrollWidth ?? null,
          clientWidth: snapshot?.clientWidth ?? null,
          maxScrollLeft: snapshot?.maxScrollLeft ?? null,
          canScrollLeft: snapshot?.canScrollLeft ?? null,
          canScrollRight: snapshot?.canScrollRight ?? null,
          total: all.length,
          includeOther,
          note: '回答“打开了几个选项卡/总共几个”用 count 或 openCount（应用内全部打开的选项卡总数）。visibleCount = fullyVisibleCount + partiallyVisibleCount，只表示当前横向滚动视口里露出像素的标签数，不能当总数；fullyVisible 表示完整落在视口内，partial 表示只露出一部分，hidden 表示完全在视口外。visibleKnown=false 时这些可见数字不可用。滚动选项卡栏用 ui_scroll_tabs，滚动后重新调用 ui_list_tabs 获取新的可见集合。',
          tabs: list
        }
        const scopeHint =
          list.length === 0 && all.length > 0
            ? `当前项目范围内没有选项卡；应用内共打开 ${all.length} 个（count=${all.length}，inScopeCount=0，tabs 为空）。\n`
            : ''
        return {
          ok: true,
          content: all.length ? `${scopeHint}${JSON.stringify(payload, null, 2)}` : '当前没有打开任何选项卡。'
        }
      }

      case 'ui_scroll_tabs': {
        const container = tabScrollContainer()
        if (!container) return { ok: false, error: '当前没有可滚动的选项卡栏' }
        const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth)
        if (maxScrollLeft <= 0) return { ok: true, content: '选项卡栏没有溢出，全部选项卡已经在视口内。' }

        const tabId = typeof args.tab_id === 'string' ? args.tab_id.trim() : ''
        const rawIndex = typeof args.index === 'number' ? args.index : Number.NaN
        const direction = args.direction === 'left' || args.direction === 'right' ? args.direction : ''
        const to = args.to === 'start' || args.to === 'end' ? args.to : ''
        let targetLeft = container.scrollLeft
        let targetTabId = ''

        if (tabId || Number.isFinite(rawIndex)) {
          const items = Array.from(container.querySelectorAll<HTMLElement>('.tab-item[data-tab-id]'))
          const target =
            (tabId && items.find((item) => item.dataset.tabId === tabId)) ||
            (Number.isFinite(rawIndex) ? items[Math.trunc(rawIndex)] : undefined)
          if (!target) return { ok: false, error: '未找到要滚动到的选项卡' }
          targetTabId = target.dataset.tabId || ''
          const containerRect = container.getBoundingClientRect()
          const targetRect = target.getBoundingClientRect()
          const targetOffset = targetRect.left - containerRect.left + container.scrollLeft
          targetLeft = targetOffset - (container.clientWidth - targetRect.width) / 2
        } else if (to) {
          targetLeft = to === 'start' ? 0 : maxScrollLeft
        } else if (direction) {
          const rawAmount = Number(args.amount)
          const amount = Number.isFinite(rawAmount) && rawAmount > 0
            ? rawAmount
            : Math.max(160, Math.round(container.clientWidth * 0.6))
          targetLeft = container.scrollLeft + (direction === 'left' ? -amount : amount)
        } else {
          return { ok: false, error: '请传 tab_id、index、to 或 direction 之一来指定滚动目标' }
        }

        targetLeft = Math.max(0, Math.min(maxScrollLeft, targetLeft))
        const behavior = args.behavior === 'instant' ? 'auto' : 'smooth'
        const before = Math.round(container.scrollLeft)
        container.scrollTo({ left: targetLeft, behavior })
        await waitForTabScroll(behavior === 'smooth' ? 420 : 30)
        const snapshot = readTabScrollSnapshot()
        const visibleItems = snapshot
          ? snapshot.items.filter((item) => item.visibility === 'full' || item.visibility === 'partial')
          : []
        const payload = {
          scrolled: true,
          targetTabId: targetTabId || null,
          beforeScrollLeft: before,
          scrollLeft: snapshot?.scrollLeft ?? Math.round(container.scrollLeft),
          scrollWidth: snapshot?.scrollWidth ?? container.scrollWidth,
          clientWidth: snapshot?.clientWidth ?? container.clientWidth,
          maxScrollLeft: snapshot?.maxScrollLeft ?? maxScrollLeft,
          canScrollLeft: snapshot?.canScrollLeft ?? null,
          canScrollRight: snapshot?.canScrollRight ?? null,
          visibleCount: snapshot ? visibleItems.length : null,
          visibleIds: snapshot ? visibleItems.map((item) => item.id) : [],
          note: '滚动已经执行。逐项完全/部分可见状态请随后调用 ui_list_tabs 获取。'
        }
        return {
          ok: true,
          content: `${JSON.stringify(payload, null, 2)}`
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
