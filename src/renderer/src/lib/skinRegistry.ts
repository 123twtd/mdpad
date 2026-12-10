import { computed, ref } from 'vue'
import { skinCss } from '../../../shared/skinManifest.mjs'
import type { InstalledSkin, SkinImportResult, SkinVariant } from '../../../shared/types'
import { bundledSkins } from './bundledSkins'

/**
 * 皮肤注册表：随包 17 套（15 套纯色 + 2 套图案）+ 用户导入的皮肤包，全部走同一份清单格式。
 *
 * 明暗模式不再决定「有哪些皮肤」，只决定「当前皮肤用哪套配色」：
 *  - 随包皮肤带 light / dark 两个变体，模式分段器在两套之间切换；
 *  - 导入包只有一个变体，模式对不上时由 store 回落到默认皮肤。
 */

const STYLE_ID = 'md-skin-tokens'

export const customSkins = ref<InstalledSkin[]>([])

/** 画廊里的全部皮肤：随包 + 导入 */
export const allSkins = computed<InstalledSkin[]>(() => [...bundledSkins, ...customSkins.value])

export function skinById(id: string): InstalledSkin | null {
  return allSkins.value.find((skin) => skin.id === id) ?? null
}

/** 指定模式下这套皮肤有没有对应配色；没有就返回 null（由调用方回落） */
export function skinVariant(id: string, mode: 'light' | 'dark'): SkinVariant | null {
  return skinById(id)?.variants[mode] ?? null
}

/** 这套皮肤支持的模式；导入包只有一个 */
export function skinModes(id: string): Array<'light' | 'dark'> {
  const skin = skinById(id)
  if (!skin) return []
  return (['light', 'dark'] as const).filter((mode) => !!skin.variants[mode])
}

export function isBundledSkin(id: string): boolean {
  return bundledSkins.some((skin) => skin.id === id)
}

/** 注入 / 刷新全部皮肤的令牌 CSS（每个皮肤一次，明暗各一条规则） */
export function syncSkinTokenStyles(): void {
  if (typeof document === 'undefined') return
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (!style) {
    style = document.createElement('style')
    style.id = STYLE_ID
    document.head.appendChild(style)
  }
  style.textContent = allSkins.value
    .map((skin) => skinCss(skin.id, skin.variants))
    .join('\n')
}

/** 把当前皮肤写到 html 上：令牌靠 data-skin-id 命中，材质靠 data-skin-fx 命中 */
export function applyActiveSkin(id: string, mode: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return
  const html = document.documentElement
  html.dataset.skinId = id
  const fx = skinVariant(id, mode)?.fx ?? 'none'
  if (fx === 'none') delete html.dataset.skinFx
  else html.dataset.skinFx = fx
}

// 随包皮肤在模块加载时就注入，避免首屏先按默认块渲染再跳色
syncSkinTokenStyles()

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
