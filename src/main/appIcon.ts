import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { AppIconVariant } from '../shared/types'

/**
 * 程序图标解析：开发态读项目 resources/icons，安装态读 Electron 的额外资源目录。
 * 6 套 ico 由 scripts/generate-icon.ps1 生成，构建时以 extraResources 复制到安装包 resources/icons。
 */
export function resolveIconPath(variant: AppIconVariant): string | null {
  const candidates = [
    path.join(app.getAppPath(), 'resources', 'icons', `${variant}.ico`),
    path.join(process.resourcesPath ?? '', 'icons', `${variant}.ico`)
  ]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  return null
}

/** 把图标应用到窗口；任务栏与窗口标题图标会立即刷新 */
export function applyAppIcon(win: BrowserWindow | null, variant: AppIconVariant): void {
  if (!win || win.isDestroyed()) return
  const iconPath = resolveIconPath(variant)
  if (!iconPath) return
  win.setIcon(iconPath)
}
