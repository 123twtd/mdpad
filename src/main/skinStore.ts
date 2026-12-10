import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import AdmZip from 'adm-zip'
import {
  ASSET_EXTENSIONS,
  RESERVED_SKIN_IDS,
  LIMITS,
  SKIN_FORMAT,
  validateSkinManifest
} from '../shared/skinManifest.mjs'
import type { InstalledSkin, SkinImportResult, ValidatedSkin } from '../shared/types'
import { sampleSkinAssets } from './skinSampler'

/**
 * 自定义皮肤包存储。
 *
 * 目录结构：<userData>/skins/<id>/skin.json + assets/*
 * 导入时只接受清单驱动的包（skin.json + 图片素材），不执行包内任何脚本或样式，
 * 因此第三方皮肤无法破坏界面结构；文字对比度由共享求解器统一校验。
 */

let skinsDir = ''

export function initSkinStore(dataDir: string): void {
  skinsDir = path.join(dataDir, 'skins')
  if (!fs.existsSync(skinsDir)) fs.mkdirSync(skinsDir, { recursive: true })
}

function ensureDir(): string {
  if (!skinsDir) throw new Error('皮肤存储尚未初始化')
  if (!fs.existsSync(skinsDir)) fs.mkdirSync(skinsDir, { recursive: true })
  return skinsDir
}

const isImageExt = (name: string): boolean => {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return ASSET_EXTENSIONS.includes(ext)
}

/** SVG 只当图片用（background-image / <img>），但仍然拒绝带脚本的写法，避免被别处复用时执行 */
function svgLooksUnsafe(content: string): boolean {
  return /<script\b/i.test(content) || /javascript:/i.test(content) || /\son[a-z]+\s*=/i.test(content)
}

function listAssetPaths(dir: string): Set<string> {
  const result = new Set<string>()
  const walk = (current: string, prefix: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(current, entry.name), rel)
      else if (isImageExt(entry.name)) result.add(rel)
    }
  }
  const assetsRoot = path.join(dir, 'assets')
  if (fs.existsSync(assetsRoot)) walk(assetsRoot, 'assets')
  return result
}

function toInstalledSkin(dir: string, manifest: Record<string, unknown>): InstalledSkin | null {
  const assetPaths = listAssetPaths(dir)
  const patternSamples = sampleSkinAssets(dir, assetPaths)
  const wallpaperLayer = (manifest.layers as Array<Record<string, unknown>> | undefined)?.find(
    (layer) => layer?.plane === 'wallpaper' || layer?.plane === 'reading'
  )
  const wallpaperAsset = typeof wallpaperLayer?.asset === 'string' ? wallpaperLayer.asset : null
  const validated = validateSkinManifest(manifest, {
    builtinIds: RESERVED_SKIN_IDS,
    assetPaths,
    patternSamples,
    wallpaperSamples: wallpaperAsset ? (patternSamples[wallpaperAsset] ?? null) : null
  })
  if (!validated.ok || !validated.skin) return null
  const skin = validated.skin as unknown as ValidatedSkin
  const assets: Record<string, string> = {}
  for (const rel of assetPaths) assets[rel] = pathToFileURL(path.join(dir, rel)).href
  return {
    id: skin.id,
    name: skin.name,
    version: skin.version,
    author: skin.author,
    description: skin.description,
    // 导入包只有一套配色：variants 里只有一个键，模式分段器对它不生效
    variants: skin.variants,
    previewAsset: skin.preview,
    assets
  }
}

/** 列出已安装的自定义皮肤（校验失败的包直接跳过，不影响启动） */
export function listInstalledSkins(): InstalledSkin[] {
  if (!skinsDir || !fs.existsSync(skinsDir)) return []
  const result: InstalledSkin[] = []
  for (const entry of fs.readdirSync(skinsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = path.join(skinsDir, entry.name)
    const manifestPath = path.join(dir, 'skin.json')
    if (!fs.existsSync(manifestPath)) continue
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>
      const skin = toInstalledSkin(dir, manifest)
      if (skin && skin.id === entry.name) result.push(skin)
    } catch {
      /* 损坏的包直接忽略 */
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

export function installedSkinIds(): string[] {
  return listInstalledSkins().map((skin) => skin.id)
}

/**
 * 导入皮肤包（.zip）。
 * 校验顺序：体积 → 条目 → 路径安全 → 扩展名 → 清单 → 素材体积 → SVG 安全。
 */
export function importSkinZip(zipPath: string): SkinImportResult {
  const errors: string[] = []
  const warnings: string[] = []

  let stat: fs.Stats
  try {
    stat = fs.statSync(zipPath)
  } catch {
    return { ok: false, errors: ['无法读取皮肤包文件'], warnings }
  }
  if (stat.size > LIMITS.zipBytes) {
    return {
      ok: false,
      errors: [`皮肤包超过 ${Math.round(LIMITS.zipBytes / 1024 / 1024)} MB 上限`],
      warnings
    }
  }

  let zip: AdmZip
  try {
    zip = new AdmZip(zipPath)
  } catch {
    return { ok: false, errors: ['不是有效的 zip 文件'], warnings }
  }

  const entries = zip.getEntries().filter((entry) => !entry.isDirectory)
  if (entries.length === 0) return { ok: false, errors: ['皮肤包是空的'], warnings }
  if (entries.length > LIMITS.entries) {
    return { ok: false, errors: [`皮肤包条目超过 ${LIMITS.entries} 个`], warnings }
  }

  const names = entries.map((entry) => entry.entryName.replace(/\\/g, '/'))
  // 允许「外面套一层目录」的打包方式
  let prefix = ''
  if (!names.includes('skin.json')) {
    const tops = new Set(names.map((name) => name.split('/')[0]))
    if (tops.size === 1) {
      const candidate = `${[...tops][0]}/`
      if (names.includes(`${candidate}skin.json`)) prefix = candidate
    }
  }
  if (!names.includes(`${prefix}skin.json`)) {
    return { ok: false, errors: ['包内缺少 skin.json（应放在根目录）'], warnings }
  }

  interface PackedFile {
    rel: string
    data: Buffer
  }
  const files: PackedFile[] = []
  let totalAssets = 0
  for (const entry of entries) {
    const raw = entry.entryName.replace(/\\/g, '/')
    const rel = prefix && raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
    if (!rel || rel.startsWith('/') || rel.includes('..') || rel.includes(':')) {
      return { ok: false, errors: [`包内路径不安全：${raw}`], warnings }
    }
    if (rel === 'skin.json') {
      files.push({ rel, data: entry.getData() })
      continue
    }
    if (!isImageExt(rel)) {
      warnings.push(`已忽略不支持的文件：${rel}`)
      continue
    }
    const data = entry.getData()
    if (data.length > LIMITS.assetBytes) {
      return {
        ok: false,
        errors: [`${rel} 超过单文件 ${Math.round(LIMITS.assetBytes / 1024 / 1024)} MB 上限`],
        warnings
      }
    }
    totalAssets += data.length
    if (totalAssets > LIMITS.totalAssetBytes) {
      return {
        ok: false,
        errors: [`素材总体积超过 ${Math.round(LIMITS.totalAssetBytes / 1024 / 1024)} MB 上限`],
        warnings
      }
    }
    if (rel.toLowerCase().endsWith('.svg') && svgLooksUnsafe(data.toString('utf-8'))) {
      return { ok: false, errors: [`${rel} 含有脚本或内联事件，已拒绝`], warnings }
    }
    files.push({ rel, data })
  }

  const manifestFile = files.find((file) => file.rel === 'skin.json')
  let manifest: Record<string, unknown>
  try {
    manifest = JSON.parse(manifestFile!.data.toString('utf-8')) as Record<string, unknown>
  } catch {
    return { ok: false, errors: ['skin.json 不是合法 JSON'], warnings }
  }

  const assetPaths = new Set(files.filter((file) => file.rel !== 'skin.json').map((file) => file.rel))
  const declaredId = typeof manifest.id === 'string' ? manifest.id.trim() : ''
  const occupied = RESERVED_SKIN_IDS.concat(installedSkinIds().filter((id) => id !== declaredId))
  const validated = validateSkinManifest(manifest, { builtinIds: occupied, assetPaths })
  if (!validated.ok || !validated.skin) {
    return { ok: false, errors: validated.errors, warnings: warnings.concat(validated.warnings) }
  }
  warnings.push(...validated.warnings)

  const root = ensureDir()
  const target = path.join(root, (validated.skin as unknown as ValidatedSkin).id)
  const staging = path.join(root, `.import-${process.pid}-${Date.now()}`)
  try {
    fs.mkdirSync(staging, { recursive: true })
    for (const file of files) {
      const dest = path.join(staging, file.rel)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, file.data)
    }
    if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true })
    fs.renameSync(staging, target)
  } catch (error) {
    try {
      if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true })
    } catch {
      /* 清理失败不影响报错 */
    }
    return { ok: false, errors: [`写入皮肤目录失败：${String(error)}`], warnings }
  }

  const installed = toInstalledSkin(target, manifest)
  if (!installed) {
    return { ok: false, errors: ['皮肤包写入后校验失败'], warnings }
  }
  return { ok: true, skin: installed, errors, warnings }
}

/** 删除已安装皮肤 */
export function removeInstalledSkin(id: string): boolean {
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(id) || RESERVED_SKIN_IDS.includes(id)) return false
  const target = path.join(ensureDir(), id)
  if (!fs.existsSync(target)) return false
  fs.rmSync(target, { recursive: true, force: true })
  return true
}

/** 导出皮肤包（用于备份或二次分发） */
export function exportInstalledSkin(id: string, targetPath: string): boolean {
  const dir = path.join(ensureDir(), id)
  if (!fs.existsSync(dir) || RESERVED_SKIN_IDS.includes(id)) return false
  const zip = new AdmZip()
  zip.addLocalFolder(dir)
  zip.writeZip(targetPath)
  return true
}

/** 生成一份最小可用的皮肤包骨架，供「导出模板」使用 */
export function buildTemplateZip(targetPath: string): void {
  const zip = new AdmZip()
  const template = {
    format: SKIN_FORMAT,
    id: 'my-skin',
    name: '我的皮肤',
    version: '1.0.0',
    author: '',
    description: '把 assets/ 里的图片换成自己的图案即可',
    mode: 'dark',
    colors: {
      chrome: '#14161c',
      sidebar: '#101218',
      surface: '#1b1f29',
      editor: '#151821',
      accent: '#7aa2ff'
    },
    text: 'auto',
    code: 'auto',
    fx: 'none',
    layers: [
      {
        id: 'wallpaper',
        plane: 'wallpaper',
        asset: 'assets/wallpaper.svg',
        size: 'cover',
        position: 'center',
        repeat: 'no-repeat',
        opacity: 0.55,
        animate: 'drift',
        speed: 1,
        parallax: 0.15
      },
      {
        id: 'sidebar-pattern',
        plane: 'frame',
        target: 'sidebar',
        asset: 'assets/pattern.svg',
        size: 'auto',
        repeat: 'repeat',
        opacity: 0.2
      }
    ]
  }
  zip.addFile('skin.json', Buffer.from(JSON.stringify(template, null, 2) + '\n', 'utf-8'))
  zip.addFile(
    'assets/wallpaper.svg',
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice">' +
        '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0" stop-color="#1b2440"/><stop offset="1" stop-color="#0d1018"/></linearGradient></defs>' +
        '<rect width="1600" height="900" fill="url(#g)"/>' +
        '<circle cx="1280" cy="240" r="260" fill="#7aa2ff" opacity="0.18"/></svg>',
      'utf-8'
    )
  )
  zip.addFile(
    'assets/pattern.svg',
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">' +
        '<path d="M0 24h48M24 0v48" stroke="#7aa2ff" stroke-opacity="0.35" stroke-width="1"/></svg>',
      'utf-8'
    )
  )
  zip.addFile(
    'README.md',
    Buffer.from(
      [
        '# MdPad 皮肤包',
        '',
        '1. skin.json 是清单，字段说明见设置页「导入皮肤」旁的说明。',
        '2. assets/ 放图片：png / jpg / webp / svg。',
        '3. text 与 code 写 "auto" 时由 MdPad 按对比度契约自动反推文字色。',
        '4. fx 是材质纹路（none / soft / grid / clouds / hud 等），只画在标题栏、侧栏与空状态。',
        '5. 导入包只有一套配色（mode + colors）；明暗两套只有随包皮肤才有。',
        '6. 阅读区能透出多少底图由「外观」里的滑块决定，上限由 MdPad 按对比度自动夹住。',
        '7. 打包成 zip 后在 设置 → 外观 → 导入皮肤 里选择。',
        ''
      ].join('\n'),
      'utf-8'
    )
  )
  zip.writeZip(targetPath)
}
