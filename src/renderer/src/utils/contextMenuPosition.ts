export interface ContextMenuPosition {
  left: number
  top: number
}

/**
 * 把右键菜单夹进窗口可视区域。
 * 靠近右/下边缘时优先向上、向左翻转，保证菜单完整可见。
 */
export function fitContextMenuPosition(
  el: HTMLElement | null,
  x: number,
  y: number,
  margin = 8
): ContextMenuPosition | null {
  if (!el) return null
  const rect = el.getBoundingClientRect()
  let left = x
  let top = y

  if (left + rect.width + margin > window.innerWidth) left = x - rect.width
  if (top + rect.height + margin > window.innerHeight) top = y - rect.height - margin

  const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin)
  const maxTop = Math.max(margin, window.innerHeight - rect.height - margin)

  return {
    left: Math.min(Math.max(left, margin), maxLeft),
    top: Math.min(Math.max(top, margin), maxTop)
  }
}
