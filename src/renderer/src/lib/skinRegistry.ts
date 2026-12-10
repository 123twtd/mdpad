import { computed, ref } from 'vue'
import { skinTokenCss } from '../../../shared/skinManifest.mjs'
import type { InstalledSkin, SkinImportResult } from '../../../shared/types'
import themePreview from '../assets/theme-preview.json'
import { buildBundledSkins } from './bundledSkins'

/**
 * 皮肤注册表：内置 16 套（themes.css）+ 随包分发的图案皮肤 + 用户导入的皮肤包。
 * 后两类共用同一份清单格式，令牌 CSS 在运行时注入。
 */

const STYLE_ID = 'md-skin-tokens'

export const bundledSkins: InstalledSkin[] = buildBundledSkins()
export const customSkins = ref<InstalledSkin[]>([])

/** 所有「带图层」的皮肤：随包分发的 + 用户导入的 */
export const extraSkins = computed<InstalledSkin[]>(() => [...bundledSkins, ...customSkins.value])

const builtinModes = themePreview as Record<string, { mode?: 'light' | 'dark' }>

/** 皮肤 id → 模式；未知 id 返回 null */
export function skinMode(id: string): 'light' | 'dark' | null {
  const extra = extraSkins.value.find((skin) => skin.id === id)
  if (extra) return extra.mode
  return builtinModes[id]?.mode ?? null
}

export function skinById(id: string): InstalledSkin | null {
  return extraSkins.value.find((skin) => skin.id === id) ?? null
}

function tokenCssFor(skin: InstalledSkin): string {
  return skinTokenCss(skin.id, {
    ...skin.tokens,
    '--md-skin-chrome': skin.colors.chrome,
    '--md-skin-sidebar': skin.colors.sidebar,
    '--md-skin-surface': skin.colors.surface,
    '--md-skin-frame-veil': `${Math.round(skin.frameVeil * 100)}%`,
    '--md-skin-reading-veil': `${Math.round(skin.readingVeil * 100)}%`
  })
}

/** 注入 / 刷新带图层皮肤的令牌 CSS */
export function syncSkinTokenStyles(): void {
  if (typeof document === 'undefined') return
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (!style) {
    style = document.createElement('style')
    style.id = STYLE_ID
    document.head.appendChild(style)
  }
  style.textContent = extraSkins.value.map(tokenCssFor).join('\n')
}

export async function loadCustomSkins(): Promise<void> {
  try {
    customSkins.value = await window.mdpad.skin.list()
  } catch (error) {
    console.warn('[MdPad] 读取自定义皮肤失败', error)
    customSkins.value = []
  }
  syncSkinTokenStyles()
}

function upsert(skin: InstalledSkin): void {
  const next = customSkins.value.filter((item) => item.id !== skin.id)
  next.push(skin)
  customSkins.value = next.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  syncSkinTokenStyles()
}

/** 打开文件选择框导入；用户取消返回 null */
export async function importSkinPackage(): Promise<SkinImportResult | null> {
  const result = await window.mdpad.skin.import()
  if (result?.ok && result.skin) upsert(result.skin)
  return result
}

/** 从指定路径导入（拖放 .zip 到窗口时使用） */
export async function importSkinFromPath(zipPath: string): Promise<SkinImportResult> {
  const result = await window.mdpad.skin.importFromPath(zipPath)
  if (result.ok && result.skin) upsert(result.skin)
  return result
}

export async function removeSkinPackage(id: string): Promise<boolean> {
  const ok = await window.mdpad.skin.remove(id)
  if (ok) {
    customSkins.value = customSkins.value.filter((skin) => skin.id !== id)
    syncSkinTokenStyles()
  }
  return ok
}

export function exportSkinPackage(id: string): Promise<string | null> {
  return window.mdpad.skin.export(id, `${id}.zip`)
}

export function exportSkinTemplate(): Promise<string | null> {
  return window.mdpad.skin.template()
}
