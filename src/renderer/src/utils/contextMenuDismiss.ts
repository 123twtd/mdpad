/**
 * 右键菜单的统一关闭行为：
 * - 点击菜单以外区域关闭
 * - Esc 关闭（捕获阶段拦截，避免连带关掉背后的弹窗）
 * - 窗口失焦 / 尺寸变化时关闭，避免菜单悬在错误位置
 *
 * 返回解绑函数。重复打开菜单前必须先调用上一次的解绑，
 * 否则 document 上的监听器会越叠越多。
 */
export function bindContextMenuDismiss(close: () => void): () => void {
  let unbind: (() => void) | null = null

  const dismiss = (): void => {
    unbind?.()
    close()
  }

  const onClick = (): void => dismiss()
  const onKeydown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    e.preventDefault()
    dismiss()
  }
  const onBlur = (): void => dismiss()
  const onResize = (): void => dismiss()

  unbind = () => {
    document.removeEventListener('click', onClick)
    document.removeEventListener('keydown', onKeydown, true)
    window.removeEventListener('blur', onBlur)
    window.removeEventListener('resize', onResize)
    unbind = null
  }

  // 延迟一帧再挂监听，避免触发菜单的那次右键/点击立刻把菜单关掉
  const timer = window.setTimeout(() => {
    document.addEventListener('click', onClick)
    document.addEventListener('keydown', onKeydown, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', onResize)
  }, 0)

  return () => {
    window.clearTimeout(timer)
    unbind?.()
  }
}