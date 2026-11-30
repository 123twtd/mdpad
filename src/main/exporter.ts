import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { app, dialog } from 'electron'
import AdmZip from 'adm-zip'
import type { ExportRequest, ExportResult } from '../shared/types'
import { normalizeLeadingTabs, normalizeTabSize } from '../shared/markdownCompat'
import { createMarkdown } from './markdownRenderer'

/**
 * 文档导出：
 * - markdown：单文件 .md，本地图片转 Base64 内嵌
 * - bundle：.zip，Markdown + assets/ + attachments/，链接改为相对路径
 * - html：单文件 .html，内嵌 CSS / 公式字体 / 图片
 *
 * 三个导出都从同一份 Markdown 原文出发，区别只在“资源怎么带走”。
 */

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.avif'])
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf'
}

function hashOf(buffer: Buffer): string {
  return crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 8)
}

function safeBaseName(name: string, fallback = 'file'): string {
  const base = path.basename(name).replace(/\.[^.]+$/, '')
  const cleaned = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\-]+|[.\-]+$/g, '')
    .slice(0, 60)
  return cleaned || fallback
}

function uniqueName(used: Set<string>, desired: string, ext: string): string {
  let name = `${desired}${ext}`
  let n = 2
  while (used.has(name.toLowerCase())) {
    name = `${desired}-${n}${ext}`
    n += 1
  }
  used.add(name.toLowerCase())
  return name
}

function mimeOfExt(ext: string): string {
  return MIME_BY_EXT[ext.toLowerCase()] ?? 'application/octet-stream'
}

function dataUriToBuffer(dataUri: string): { buffer: Buffer; ext: string } | null {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/i.exec(dataUri.trim())
  if (!match) return null
  const mime = (match[1] || 'application/octet-stream').toLowerCase()
  const payload = match[3]
  if (!match[2]) return null
  try {
    const buffer = Buffer.from(payload, 'base64')
    const ext =
      Object.entries(MIME_BY_EXT).find(([, value]) => value === mime)?.[0] ??
      (mime === 'image/svg+xml' ? '.svg' : '.bin')
    return { buffer, ext }
  } catch {
    return null
  }
}

function decodeLinkPath(raw: string): string {
  let value = raw.trim().replace(/^<|>$/g, '')
  if (/^file:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(value.replace(/^file:\/\//i, ''))
      if (/^\/[A-Za-z]:/.test(value)) value = value.slice(1)
    } catch {
      /* 保持原值 */
    }
  }
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function resolveLocalPath(raw: string, baseDir: string): string | null {
  const value = decodeLinkPath(raw)
  if (!value || value.startsWith('#') || /^(https?:|mailto:|data:|tel:)/i.test(value)) return null
  const resolved = path.isAbsolute(value) ? value : path.resolve(baseDir, value)
  try {
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) return null
    return resolved
  } catch {
    return null
  }
}

function isRemoteOrEmbedded(raw: string): boolean {
  return /^(https?:|data:|mailto:|tel:|#)/i.test(raw.trim())
}

/** 逐段扫描，避免把围栏代码块里的示例图片误收进导出包 */
function transformOutsideFences(source: string, transform: (chunk: string) => string): string {
  const lines = source.split('\n')
  let fence: string | null = null
  let chunk: string[] = []
  const output: string[] = []

  const flush = (): void => {
    if (chunk.length > 0) {
      output.push(transform(chunk.join('\n')))
      chunk = []
    }
  }

  for (const line of lines) {
    const marker = /^( {0,3})(`{3,}|~{3,})/.exec(line)
    if (marker) {
      const token = marker[2]
      if (!fence) {
        flush()
        fence = token
        output.push(line)
        continue
      }
      if (token[0] === fence[0] && token.length >= fence.length && line.trim() === token) {
        fence = null
        output.push(line)
        continue
      }
      output.push(line)
      continue
    }
    if (fence) {
      output.push(line)
      continue
    }
    chunk.push(line)
  }
  flush()
  return output.join('\n')
}

const IMAGE_RE = /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*\)/g

/** 单文件 Markdown / HTML：把本地图片转成 data URI */
function inlineLocalImages(
  source: string,
  baseDir: string,
  warnings: string[]
): { content: string; count: number } {
  let count = 0
  const content = transformOutsideFences(source, (chunk) =>
    chunk.replace(IMAGE_RE, (whole, alt: string, angleSrc?: string, plainSrc?: string, titleA?: string, titleB?: string) => {
      const raw = angleSrc ?? plainSrc ?? ''
      if (!raw || isRemoteOrEmbedded(raw) || raw.startsWith('data:')) return whole
      const resolved = resolveLocalPath(raw, baseDir)
      if (!resolved) {
        warnings.push(`图片未找到：${raw}`)
        return whole
      }
      const ext = path.extname(resolved).toLowerCase()
      if (!IMAGE_EXTENSIONS.has(ext)) return whole
      try {
        const buffer = fs.readFileSync(resolved)
        const dataUri = `data:${mimeOfExt(ext)};base64,${buffer.toString('base64')}`
        count += 1
        if (buffer.length > 4 * 1024 * 1024) {
          warnings.push(`图片较大，已内嵌：${path.basename(resolved)}（${(buffer.length / 1024 / 1024).toFixed(1)} MB）`)
        }
        const title = titleA ?? titleB
        const suffix = title ? ` "${title}"` : ''
        return `![${alt}](${dataUri}${suffix})`
      } catch {
        warnings.push(`图片无法读取：${raw}`)
        return whole
      }
    })
  )
  return { content, count }
}

const LINK_RE = /(?<!!)\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*\)/g

/** ZIP 资料包：图片 / 附件改名收进包内，Markdown 链接改成相对路径 */
function buildBundleContent(
  source: string,
  baseDir: string,
  warnings: string[]
): { markdown: string; files: Array<{ name: string; data: Buffer }>; assetCount: number } {
  const files: Array<{ name: string; data: Buffer }> = []
  const used = new Set<string>()
  const sourceToName = new Map<string, string>()
  let assetCount = 0

  const addBuffer = (folder: string, originalName: string, buffer: Buffer): string => {
    const ext = path.extname(originalName).toLowerCase() || '.bin'
    const name = uniqueName(used, `${safeBaseName(originalName)}-${hashOf(buffer)}`, ext)
    files.push({ name: `${folder}/${name}`, data: buffer })
    assetCount += 1
    return `./${folder}/${name}`
  }

  const addLocal = (raw: string, folder: string): string | null => {
    const resolved = resolveLocalPath(raw, baseDir)
    if (!resolved) {
      warnings.push(`资源未找到：${raw}`)
      return null
    }
    if (sourceToName.has(resolved)) return sourceToName.get(resolved) as string
    try {
      const buffer = fs.readFileSync(resolved)
      const target = addBuffer(folder, path.basename(resolved), buffer)
      sourceToName.set(resolved, target)
      return target
    } catch {
      warnings.push(`资源无法读取：${raw}`)
      return null
    }
  }

  // 先处理图片（含 Base64 抽取）
  let markdown = transformOutsideFences(source, (chunk) =>
    chunk.replace(IMAGE_RE, (whole, alt: string, angleSrc?: string, plainSrc?: string, titleA?: string, titleB?: string) => {
      const raw = angleSrc ?? plainSrc ?? ''
      if (!raw) return whole
      const title = titleA ?? titleB
      const suffix = title ? ` "${title}"` : ''
      if (raw.startsWith('data:')) {
        const decoded = dataUriToBuffer(raw)
        if (!decoded) return whole
        const target = addBuffer('assets', `image${decoded.ext}`, decoded.buffer)
        return `![${alt}](${target}${suffix})`
      }
      if (isRemoteOrEmbedded(raw)) {
        warnings.push(`网络图片未下载，仍保留链接：${raw}`)
        return whole
      }
      const target = addLocal(raw, 'assets')
      return target ? `![${alt}](${target}${suffix})` : whole
    })
  )

  // 再处理普通附件链接（图片已在上面处理过）
  markdown = transformOutsideFences(markdown, (chunk) =>
    chunk.replace(LINK_RE, (whole, label: string, angleSrc?: string, plainSrc?: string, titleA?: string, titleB?: string) => {
      const raw = angleSrc ?? plainSrc ?? ''
      if (!raw || isRemoteOrEmbedded(raw)) return whole
      const resolved = resolveLocalPath(raw, baseDir)
      if (!resolved) return whole
      // Markdown 自己的 .md 也收进包内，保证相对链接可继续用
      const target = addLocal(raw, 'attachments')
      if (!target) return whole
      const title = titleA ?? titleB
      const suffix = title ? ` "${title}"` : ''
      return `[${label}](${target}${suffix})`
    })
  )

  return { markdown, files, assetCount }
}

function defaultBaseName(request: ExportRequest): string {
  const raw = request.defaultName || (request.sourcePath ? path.basename(request.sourcePath) : '未命名.md')
  const base = raw.replace(/\.[^.]*$/, '') || '未命名'
  return safeBaseName(base, '未命名')
}

async function askSavePath(
  title: string,
  defaultPath: string,
  filters: Electron.FileFilter[]
): Promise<string | null> {
  const result = await dialog.showSaveDialog({
    title,
    defaultPath,
    filters,
    properties: ['createDirectory', 'showOverwriteConfirmation']
  })
  return result.canceled || !result.filePath ? null : result.filePath
}

function baseDirOf(request: ExportRequest): string {
  if (request.sourcePath) return path.dirname(request.sourcePath)
  return app.getPath('documents')
}

function writeText(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content.replace(/\r\n/g, '\n'), 'utf8')
}

function uniqueWarnings(warnings: string[]): string[] {
  return [...new Set(warnings)]
}

/** 1. 单文件 Markdown：本地图片转 Base64，复制一个文件即可分享 */
export async function exportMarkdown(request: ExportRequest): Promise<ExportResult | null> {
  const baseDir = baseDirOf(request)
  const warnings: string[] = []
  const inlined = inlineLocalImages(request.content, baseDir, warnings)
  if (!request.sourcePath) {
    warnings.push('当前文档尚未保存，相对路径图片按“文档”目录解析。')
  }
  if (!inlined.content.trim()) warnings.push('文档内容为空。')
  // 单文件 Markdown 只能内嵌图片；本地附件链接无法跟着 md 一起复制
  const localAttachment = /(?<!!)\[[^\]]*\]\(\s*(?:<)?(?!https?:|mailto:|data:|#)([^)>\s]+)/i.exec(request.content)
  if (localAttachment) {
    warnings.push('文档含本地附件链接，单文件 Markdown 不会包含这些附件；需要附件请改用“导出资料包”。')
  }

  const defaultName = `${defaultBaseName(request)}-导出.md`
  const target = await askSavePath('导出 Markdown', defaultName, [{ name: 'Markdown 文件', extensions: ['md'] }])
  if (!target) return null
  writeText(target, inlined.content)
  return { filePath: target, warnings: uniqueWarnings(warnings), assetCount: inlined.count }
}

/** 2. 资料包 ZIP：Markdown + assets/ + attachments/，链接统一为相对路径 */
export async function exportBundle(request: ExportRequest): Promise<ExportResult | null> {
  const baseDir = baseDirOf(request)
  const warnings: string[] = []
  if (!request.sourcePath) {
    warnings.push('当前文档尚未保存，相对路径资源按“文档”目录解析。')
  }
  const bundle = buildBundleContent(request.content, baseDir, warnings)
  const docName = `${defaultBaseName(request)}.md`
  const target = await askSavePath(
    '导出资料包',
    `${defaultBaseName(request)}-资料包.zip`,
    [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
  )
  if (!target) return null

  const zip = new AdmZip()
  zip.addFile(docName, Buffer.from(bundle.markdown.replace(/\r\n/g, '\n'), 'utf8'))
  for (const file of bundle.files) {
    zip.addFile(file.name, file.data)
  }
  zip.writeZip(target)
  return { filePath: target, warnings: uniqueWarnings(warnings), assetCount: bundle.assetCount }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function readFileSafe(filePath: string): Buffer | null {
  try {
    return fs.readFileSync(filePath)
  } catch {
    return null
  }
}

/** 读取 KaTeX 样式并把字体转成 data URI，保证 HTML 离线可看公式 */
function readKatexCss(): string {
  const cssPath = path.join(app.getAppPath(), 'node_modules', 'katex', 'dist', 'katex.min.css')
  const css = readFileSafe(cssPath)
  if (!css) return ''
  const baseDir = path.dirname(cssPath)
  return css
    .toString('utf8')
    .replace(/url\((fonts\/[^)]+)\)/g, (whole, fontPath: string) => {
      const font = readFileSafe(path.join(baseDir, fontPath))
      if (!font) return whole
      const ext = path.extname(fontPath).toLowerCase()
      return `url(data:${mimeOfExt(ext)};base64,${font.toString('base64')})`
    })
}

const HTML_CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body {
  margin: 0;
  background: #ffffff;
  color: #1f2328;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
  font-size: 16px;
  line-height: 1.78;
}
.mdpad-export { max-width: 860px; margin: 0 auto; padding: 48px 28px 88px; }
h1, h2, h3, h4 { color: #111827; font-weight: 650; letter-spacing: -0.02em; }
h1 { font-size: 2em; margin: 0 0 .7em; padding-bottom: .35em; border-bottom: 1px solid #e5e7eb; }
h2 { font-size: 1.5em; margin: 1.6em 0 .65em; padding-bottom: .28em; border-bottom: 1px solid #e5e7eb; }
h3 { font-size: 1.2em; margin: 1.4em 0 .55em; }
h4 { font-size: 1.02em; margin: 1.2em 0 .5em; }
p { margin: .85em 0; }
.md-indented { padding-left: 2em; }
a { color: #0969da; text-decoration: none; }
a:hover { text-decoration: underline; }
blockquote {
  margin: 1.1em 0; padding: .55em 1em;
  border-left: 4px solid #d0d7de; background: #f6f8fa; color: #57606a;
}
ul, ol { padding-left: 1.65em; }
li { margin: .35em 0; }
table { border-collapse: collapse; width: 100%; margin: 1.2em 0; font-size: .95em; }
th, td { border: 1px solid #d0d7de; padding: 8px 12px; text-align: left; }
th { background: #f6f8fa; font-weight: 600; }
img { max-width: 100%; height: auto; border-radius: 6px; }
code {
  background: #f6f8fa; padding: 2px 6px; border-radius: 4px;
  font-family: "Cascadia Code", Consolas, "SFMono-Regular", monospace;
  font-size: .9em;
}
pre {
  margin: 1.2em 0; padding: 18px 20px; border: 1px solid #e5e7eb;
  border-radius: 10px; background: #f6f8fa; overflow-x: auto;
}
pre code { background: transparent; padding: 0; font-size: .86em; line-height: 1.65; }
.hljs { color: #24292f; }
.hljs-comment, .hljs-quote { color: #6a737d; font-style: italic; }
.hljs-keyword, .hljs-selector-tag, .hljs-deletion { color: #cf222e; }
.hljs-string, .hljs-doctag, .hljs-regexp { color: #0a3069; }
.hljs-title, .hljs-section, .hljs-function .hljs-title { color: #8250df; }
.hljs-number, .hljs-literal { color: #0550ae; }
.hljs-built_in, .hljs-type { color: #953800; }
.hljs-attr, .hljs-attribute { color: #0550ae; }
.hljs-variable, .hljs-template-variable { color: #953800; }
.hljs-meta { color: #57606a; }
hr { border: 0; border-top: 1px solid #e5e7eb; margin: 2em 0; }
.task-list-item { list-style: none; }
.task-checkbox { margin-right: .4em; vertical-align: middle; cursor: pointer; accent-color: #3e63dd; }
.mdpad-progress {
  position: relative; display: flex; align-items: center; gap: 10px;
  margin: 14px 0; padding: 8px 14px; min-height: 34px; overflow: hidden;
  white-space: nowrap; border: 1px solid #e5e7eb; border-left: 3px solid #3e63dd;
  border-radius: 8px; background: #f7f8fa; color: #1f2328;
}
.mdpad-progress::before {
  content: ""; position: absolute; inset: 0 auto 0 0; width: var(--progress, 0%);
  background: #eef2ff; opacity: .9; pointer-events: none;
}
.mdpad-progress-mark { position: relative; flex: 0 0 auto; width: 6px; height: 6px; border-radius: 50%; background: #3e63dd; }
.mdpad-progress-text { position: relative; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 13px; line-height: 1.5; }
.mdpad-progress-check { position: relative; display: inline-flex; align-items: center; flex: 0 0 auto; cursor: pointer; }
.progress-period-check { width: 15px; height: 15px; margin: 0; cursor: pointer; accent-color: #3e63dd; }
.mdpad-progress-action {
  position: relative; flex: 0 0 auto; min-height: 23px; padding: 2px 9px;
  border: 1px solid #d0d7de; border-radius: 999px; background: #eef2ff; color: #3e63dd;
  font: inherit; font-size: 11px; line-height: 1.4; cursor: pointer; white-space: nowrap;
}
.mdpad-progress-action:hover { border-color: #3e63dd; background: #e0e7ff; }
.mdpad-progress-percent { border-left-color: #16a34a; }
.mdpad-progress-percent .mdpad-progress-mark { background: #16a34a; }
.mdpad-progress-stage-table { margin: -6px 0 14px; overflow-x: auto; border: 1px solid #e5e7eb; border-radius: 8px; background: #fff; }
.mdpad-progress-stage-table table { width: 100%; margin: 0; border-collapse: collapse; font-size: 12px; }
.mdpad-progress-stage-table th, .mdpad-progress-stage-table td { padding: 7px 10px; border: 0; border-bottom: 1px solid #e5e7eb; text-align: left; vertical-align: top; white-space: nowrap; }
.mdpad-progress-stage-table th { color: #57606a; font-weight: 500; background: #f7f8fa; }
.mdpad-progress-stage-table tr:last-child td { border-bottom: 0; }
.mdpad-progress-stage-current td { color: #1f2328; background: #eef2ff; font-weight: 600; }
.mdpad-progress-stage-done td { color: #57606a; }
.mdpad-progress-stage-note { max-width: 260px; white-space: normal; color: #374151; }
.mdpad-progress-stage-notes { margin: -8px 0 14px; padding: 0 2px; color: #57606a; font-size: 12px; line-height: 1.5; }
.mdpad-export-note { margin: 48px 0 0; padding-top: 14px; border-top: 1px solid #e5e7eb; color: #8b949e; font-size: 12px; }
@media print {
  .mdpad-export { max-width: none; padding: 0; }
  pre, table, img { break-inside: avoid; }
}
`

/** 导出页的本地交互：任务勾选、周期打卡、+1、阶段切换在静态 HTML 中也能用。 */
const HTML_INTERACTION_SCRIPT = `
<script>
(function () {
  var prefix = 'mdpad-export:' + location.pathname + ':';
  function read(key, fallback) {
    try { var raw = localStorage.getItem(prefix + key); return raw === null ? fallback : JSON.parse(raw); }
    catch (_) { return fallback; }
  }
  function write(key, value) {
    try { localStorage.setItem(prefix + key, JSON.stringify(value)); } catch (_) {}
  }
  function patch(key, value) {
    write(key, Object.assign({}, read(key, {}), value));
  }
  function clamp(value) { return Math.max(0, Math.min(100, Math.round(value))); }
  function stageName(spec) { return spec.currentStage || spec.stage || ''; }
  function periodKey(period, now) {
    if (period === 'month') return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    if (period === 'week') {
      var monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
      return monday.getFullYear() + '-' + String(monday.getMonth() + 1).padStart(2, '0') + '-' + String(monday.getDate()).padStart(2, '0');
    }
    return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  }
  function level(spec) {
    if (spec.total > 0 && typeof spec.done === 'number') return clamp(spec.done / spec.total * 100);
    if (spec.stages && spec.stages.length > 1) {
      var index = Math.max(0, spec.stages.findIndex(function (s) { return s.name === stageName(spec); }));
      return clamp(index / (spec.stages.length - 1) * 100);
    }
    return 0;
  }
  function refresh(card, spec) {
    var percent = level(spec);
    card.style.setProperty('--progress', percent + '%');
    var text = card.querySelector('.mdpad-progress-text');
    if (text) {
      if (spec.mode === 'stages') {
        var index = Math.max(0, spec.stages.findIndex(function (s) { return s.name === stageName(spec); }));
        text.textContent = '到达「' + (spec.stages[index] ? spec.stages[index].name : '当前阶段') + '」，完成 ' + percent + '%';
      } else if (spec.mode === 'streak' && typeof spec.done === 'number') {
        text.textContent = text.textContent.replace(/已经坚持\\s*\\d+/, '已经坚持 ' + spec.done);
      }
      card.setAttribute('aria-label', text.textContent || '');
    }
    var table = card.nextElementSibling;
    if (table && table.classList.contains('mdpad-progress-stage-table')) {
      var rows = table.querySelectorAll('tbody tr');
      var current = Math.max(0, spec.stages.findIndex(function (s) { return s.name === stageName(spec); }));
      for (var i = 0; i < rows.length; i++) {
        rows[i].className = 'mdpad-progress-stage-row mdpad-progress-stage-' + (i < current ? 'done' : i === current ? 'current' : 'next');
        var status = rows[i].querySelector('.mdpad-progress-stage-status');
        if (status) status.textContent = i < current ? '已完成' : i === current ? '进行中' : '待开始';
      }
    }
  }
  document.querySelectorAll('.task-checkbox').forEach(function (box) {
    var key = 'task:' + box.dataset.taskLine;
    var saved = read(key, undefined);
    if (saved !== undefined) box.checked = !!saved;
    box.addEventListener('change', function () { write(key, box.checked); });
  });
  document.querySelectorAll('.mdpad-progress').forEach(function (card, index) {
    var line = card.dataset.progressLine || String(index);
    var spec;
    try { spec = JSON.parse(card.dataset.progressSpec || '{}'); } catch (_) { spec = {}; }
    var saved = read('progress:' + line, {});
    if (saved.done !== undefined) spec.done = saved.done;
    if (saved.last !== undefined) spec.last = saved.last;
    if (saved.currentStage !== undefined) spec.currentStage = saved.currentStage;
    refresh(card, spec);

    var period = card.querySelector('[data-progress-action="period"]');
    if (period) {
      var expected = periodKey(spec.period, new Date());
      period.checked = spec.last === expected;
      period.addEventListener('change', function () {
        spec.last = period.checked ? expected : '';
        patch('progress:' + line, { last: spec.last });
      });
    }
    var increment = card.querySelector('[data-progress-action="increment"]');
    if (increment) increment.addEventListener('click', function () {
      spec.done = (typeof spec.done === 'number' ? spec.done : 0) + 1;
      patch('progress:' + line, { done: spec.done });
      refresh(card, spec);
    });
    var next = card.querySelector('[data-progress-action="next-stage"]');
    if (next) next.addEventListener('click', function () {
      if (!spec.stages || !spec.stages.length) return;
      var current = Math.max(0, spec.stages.findIndex(function (s) { return s.name === stageName(spec); }));
      var target = Math.min(spec.stages.length - 1, current + 1);
      spec.currentStage = spec.stages[target].name;
      patch('progress:' + line, { currentStage: spec.currentStage });
      refresh(card, spec);
    });
  });
})();
</script>
`


/** 3. 单文件 HTML：Markdown → HTML，CSS / 公式字体 / 图片全部内嵌 */
export async function exportHtml(request: ExportRequest): Promise<ExportResult | null> {
  const baseDir = baseDirOf(request)
  const warnings: string[] = []
  if (!request.sourcePath) {
    warnings.push('当前文档尚未保存，相对路径图片按“文档”目录解析。')
  }
  const inlined = inlineLocalImages(request.content, baseDir, warnings)
  const remote = /!\[[^\]]*\]\(\s*(?:<)?(https?:)/i.test(inlined.content)
  if (remote) warnings.push('文档含网络图片，离线打开时可能无法显示；可在资料包导出中下载为本地文件。')
  const localAttachment = /(?<!!)\[[^\]]*\]\(\s*(?:<)?(?!https?:|mailto:|data:|#)([^)>\s]+)/i.exec(inlined.content)
  if (localAttachment) {
    warnings.push('文档含本地附件链接，单文件 HTML 不会内嵌这些附件；需要附件请改用“导出资料包”。')
  }

  const md = createMarkdown()
  const title = defaultBaseName(request)
  const tabSize = normalizeTabSize(request.tabSize)
  const normalized = normalizeLeadingTabs(inlined.content, tabSize)
  const htmlBody = md.render(normalized, { sourceLines: normalized.split('\n'), tabSize })
  const katexCss = readKatexCss()
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${HTML_CSS}</style>
${katexCss ? `<style>${katexCss}</style>` : ''}
</head>
<body>
<main class="mdpad-export">
${htmlBody}
<p class="mdpad-export-note">本页的勾选、打卡和进度按钮只保存在当前浏览器，不会回写源 Markdown。</p>
</main>
${HTML_INTERACTION_SCRIPT}
</body>
</html>
`

  const target = await askSavePath(
    '导出单文件 HTML',
    `${defaultBaseName(request)}.html`,
    [{ name: 'HTML 文件', extensions: ['html'] }]
  )
  if (!target) return null
  writeText(target, html)
  return { filePath: target, warnings: uniqueWarnings(warnings), assetCount: inlined.count }
}
