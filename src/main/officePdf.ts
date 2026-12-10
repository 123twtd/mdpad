import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OfficePdfResult } from '../shared/types'

/**
 * Office 预览：优先让本机 WPS / Office 只读导出 PDF，再在渲染层按页显示。
 *
 * 为什么不用纯前端 docx-preview 做首选：
 * 它按 Word 的显式分页符切页，遇到没有手动分页符的长文档只能拼成一张超长纸，
 * 表格、浮动图形和页眉页脚也与 WPS 的实际版式不一致。PDF 是本机排版引擎的
 * 最终结果，页数、分页、图片和字体都最接近用户看到的 WPS。
 *
 * 源文件始终以只读方式打开；导出目标放在系统临时目录，按 路径+大小+mtime 缓存。
 */

const CACHE_DIR = path.join(os.tmpdir(), 'mdpad-office-pdf')
const CACHE_VERSION = '1'
const CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000
const CACHE_MAX_BYTES = 512 * 1024 * 1024
let lastCachePrune = 0
const TIMEOUT_MS = 45_000
const marker = '__MDPAD_OFFICE_PDF__'

const WORD_EXTS = new Set(['.doc', '.docx', '.docm', '.rtf'])
const PPT_EXTS = new Set(['.ppt', '.pptx', '.pptm'])
const XLS_EXTS = new Set(['.xls', '.xlsx', '.xlsm'])
const PDF_EXTS = new Set(['.pdf'])

const WORD_SCRIPT = String.raw`
param([string]$Source, [string]$Target)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$beforeIds = @(Get-Process -Name WINWORD,wps -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
$app = $null
foreach ($progId in @('Word.Application', 'KWps.Application')) {
  try { $app = New-Object -ComObject $progId; break } catch { }
}
if (-not $app) { Write-Output 'NO_COM'; exit 2 }
$doc = $null
try {
  $app.Visible = $false
  $app.DisplayAlerts = 0
  # Open(FileName, ConfirmConversions, ReadOnly) —— 只读，绝不回写源文件
  $doc = $app.Documents.Open($Source, $false, $true)
  # 17 = wdExportFormatPDF
  $doc.ExportAsFixedFormat($Target, 17)
  Write-Output 'OK'
} catch {
  Write-Output ('ERR:' + $_.Exception.Message)
  exit 3
} finally {
  if ($doc) { try { $doc.Close(0) } catch { } }
  if ($app) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch { } }
  # 只清理本次新拉起、且带 -Embedding 的自动化宿主；用户已开的文档进程不在 before 之外
  Start-Sleep -Milliseconds 200
  Get-CimInstance Win32_Process -Filter "Name='WINWORD.EXE' OR Name='wps.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $beforeIds -notcontains $_.ProcessId -and $_.CommandLine -match '-Embedding' } |
    ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch { } }
}
`

const PPT_SCRIPT = String.raw`
param([string]$Source, [string]$Target)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$beforeIds = @(Get-Process -Name POWERPNT,wpp -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
$app = $null
foreach ($progId in @('PowerPoint.Application', 'KWpp.Application')) {
  try { $app = New-Object -ComObject $progId; break } catch { }
}
if (-not $app) { Write-Output 'NO_COM'; exit 2 }
$pres = $null
try {
  # Open(FileName, ReadOnly, Untitled, WithWindow) —— 无窗口、只读
  $pres = $app.Presentations.Open($Source, $true, $false, $false)
  try {
    # 2 = ppFixedFormatTypePDF
    $pres.ExportAsFixedFormat($Target, 2)
  } catch {
    # 少数 WPS 版本只认 SaveAs(..., 32)
    $pres.SaveAs($Target, 32)
  }
  Write-Output 'OK'
} catch {
  Write-Output ('ERR:' + $_.Exception.Message)
  exit 3
} finally {
  if ($pres) { try { $pres.Close() } catch { } }
  if ($app) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch { } }
  Start-Sleep -Milliseconds 200
  Get-CimInstance Win32_Process -Filter "Name='POWERPNT.EXE' OR Name='wpp.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $beforeIds -notcontains $_.ProcessId -and $_.CommandLine -match '-Embedding' } |
    ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch { } }
}
`

const XLS_SCRIPT = String.raw`
param([string]$Source, [string]$Target)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$beforeIds = @(Get-Process -Name EXCEL,et -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
$app = $null
foreach ($progId in @('Excel.Application', 'KET.Application')) {
  try { $app = New-Object -ComObject $progId; break } catch { }
}
if (-not $app) { Write-Output 'NO_COM'; exit 2 }
$book = $null
try {
  $app.Visible = $false
  $app.DisplayAlerts = $false
  # Open(FileName, UpdateLinks, ReadOnly)
  $book = $app.Workbooks.Open($Source, 0, $true)
  # 0 = xlTypePDF；导出整本工作簿的有效区域
  $book.ExportAsFixedFormat(0, $Target)
  Write-Output 'OK'
} catch {
  Write-Output ('ERR:' + $_.Exception.Message)
  exit 3
} finally {
  if ($book) { try { $book.Close($false) } catch { } }
  if ($app) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch { } }
  Start-Sleep -Milliseconds 200
  Get-CimInstance Win32_Process -Filter "Name='EXCEL.EXE' OR Name='et.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $beforeIds -notcontains $_.ProcessId -and $_.CommandLine -match '-Embedding' } |
    ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch { } }
}
`

const pending = new Map<string, Promise<OfficePdfResult>>()

function fail(error: string): OfficePdfResult {
  return { ok: false, error }
}

function scriptFor(ext: string): string | null {
  if (WORD_EXTS.has(ext)) return WORD_SCRIPT
  if (PPT_EXTS.has(ext)) return PPT_SCRIPT
  if (XLS_EXTS.has(ext)) return XLS_SCRIPT
  return null
}

function cacheKey(filePath: string): string {
  const stat = fs.statSync(filePath)
  return createHash('sha256')
    .update(`${CACHE_VERSION}\u0000${path.resolve(filePath).toLowerCase()}\u0000${stat.size}\u0000${stat.mtimeMs}`)
    .digest('hex')
}

function ensureCacheDir(): void {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  pruneCache()
}

/** 缓存只增不减会把旧版 PDF 永久留在 %TEMP%；按 14 天 / 512MB 双上限回收。 */
function pruneCache(): void {
  const now = Date.now()
  if (now - lastCachePrune < 60 * 60 * 1000) return
  lastCachePrune = now
  try {
    const files = fs
      .readdirSync(CACHE_DIR)
      .filter((name) => name.endsWith('.pdf'))
      .map((name) => {
        const file = path.join(CACHE_DIR, name)
        try {
          return { file, stat: fs.statSync(file) }
        } catch {
          return null
        }
      })
      .filter((item): item is { file: string; stat: fs.Stats } => Boolean(item))
    let total = 0
    for (const item of files) {
      if (now - item.stat.mtimeMs > CACHE_MAX_AGE_MS) {
        try { fs.rmSync(item.file, { force: true }) } catch { /* noop */ }
        continue
      }
      total += item.stat.size
    }
    if (total <= CACHE_MAX_BYTES) return
    const keep = files
      .filter((item) => fs.existsSync(item.file))
      .sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs)
    for (const item of keep) {
      if (total <= CACHE_MAX_BYTES) break
      try {
        fs.rmSync(item.file, { force: true })
        total -= item.stat.size
      } catch { /* noop */ }
    }
  } catch {
    // 缓存清理失败不影响预览
  }
}

function readCachedPdf(cachePath: string): Uint8Array | null {
  try {
    const stat = fs.statSync(cachePath)
    if (stat.isFile() && stat.size > 4) {
      const data = fs.readFileSync(cachePath)
      if (data.subarray(0, 4).toString() === '%PDF') return new Uint8Array(data)
    }
  } catch {
    // 缓存不存在或损坏，重新导出
  }
  return null
}

function runPowerShell(scriptText: string, source: string, target: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-office-pdf-'))
    const scriptPath = path.join(scriptDir, 'export.ps1')
    // Windows PowerShell 5.1 会把无 BOM 的 UTF-8 当成本地 ANSI 代码页读取，
    // 脚本里的中文注释会吞掉下一行代码（例如 Presentations.Open），必须带 BOM。
    fs.writeFileSync(scriptPath, `\uFEFF${scriptText}`, 'utf8')
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (code: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { fs.rmSync(scriptDir, { recursive: true, force: true }) } catch { /* noop */ }
      resolve({ code, stdout, stderr })
    }
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
      source,
      target
    ], { windowsHide: true })
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* noop */ }
      finish(-1)
    }, TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout += chunk })
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    child.on('error', (error) => {
      stderr += error.message
      finish(-2)
    })
    child.on('close', (code) => finish(code ?? -3))
  })
}

/** 清掉 WPS/Office 为 COM 预览拉起的隐藏宿主；不会碰用户正常打开的文档窗口。 */
export function cleanupWpsPreviewHosts(): void {
  if (process.platform !== 'win32') return
  const command = [
    "$targets = Get-CimInstance Win32_Process -Filter \"Name='wps.exe' OR Name='WINWORD.EXE' OR Name='EXCEL.EXE' OR Name='POWERPNT.EXE'\" -ErrorAction SilentlyContinue |",
    "  Where-Object { $_.CommandLine -match '-Embedding' };",
    'foreach ($p in $targets) {',
    '  $proc = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue;',
    '  if ($proc -and $proc.MainWindowHandle -eq 0) { try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop } catch { } }',
    '}'
  ].join(' ')
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
      stdio: 'ignore',
      detached: true
    })
    child.unref()
  } catch {
    // 清理失败不影响预览
  }
}

function labelFor(ext: string): string {
  if (WORD_EXTS.has(ext)) return 'Word'
  if (PPT_EXTS.has(ext)) return 'PowerPoint'
  if (XLS_EXTS.has(ext)) return 'Excel'
  if (PDF_EXTS.has(ext)) return 'PDF'
  return 'Office'
}

export async function exportOfficePdf(filePath: string): Promise<OfficePdfResult> {
  const ext = path.extname(filePath).toLowerCase()

  // PDF 本身就是最终版式，直接交给渲染层 PDF.js，不经过 WPS/Office COM 导出。
  if (PDF_EXTS.has(ext)) {
    try {
      const stat = fs.statSync(filePath)
      if (!stat.isFile()) return fail('目标不是普通文件')
      const data = fs.readFileSync(filePath)
      if (data.subarray(0, 4).toString() !== '%PDF') return fail('文件不是有效的 PDF')
      return { ok: true, data: new Uint8Array(data), pages: 0, via: 'direct' }
    } catch (error) {
      return fail(`PDF 读取失败：${(error as Error).message}`)
    }
  }

  const script = scriptFor(ext)
  if (!script) return fail(`不支持预览 ${ext || '未知'} 文件`)

  let stat: fs.Stats
  try {
    stat = fs.statSync(filePath)
  } catch (error) {
    return fail(`文件不存在或无法读取：${(error as Error).message}`)
  }
  if (!stat.isFile()) return fail('目标不是普通文件')

  let key: string
  try {
    key = cacheKey(filePath)
  } catch (error) {
    return fail(`无法读取文件信息：${(error as Error).message}`)
  }

  ensureCacheDir()
  const cachePath = path.join(CACHE_DIR, `${key}.pdf`)
  const cached = readCachedPdf(cachePath)
  if (cached) return { ok: true, data: cached, pages: 0, via: 'cache' }

  const active = pending.get(key)
  if (active) return active

  const task = (async (): Promise<OfficePdfResult> => {
    const target = path.join(CACHE_DIR, `${key}.part-${process.pid}.pdf`)
    try { fs.rmSync(target, { force: true }) } catch { /* noop */ }
    const result = await runPowerShell(script, filePath, target)
    // WPS 表格的 PDF 导出有时在 COM 返回后才落盘，给它一个短暂的收尾窗口
    for (let attempt = 0; attempt < 30 && !fs.existsSync(target); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const stdout = result.stdout.trim()
    if (stdout.includes('NO_COM')) {
      return fail(`未找到可用的 ${labelFor(ext)} 排版引擎（WPS 或 Office）`)
    }
    if (result.code !== 0 || !fs.existsSync(target)) {
      const detail = stdout.replace(/^ERR:/, '').trim() || result.stderr.trim().split(/\r?\n/).slice(-2).join(' ')
      return fail(detail || `${labelFor(ext)} 生成版式预览失败`)
    }
    const data = fs.readFileSync(target)
    if (data.subarray(0, 4).toString() !== '%PDF') {
      return fail('排版引擎没有返回有效 PDF')
    }
    try { fs.renameSync(target, cachePath) } catch {
      try { fs.copyFileSync(target, cachePath) } catch { /* 缓存失败仍可返回 */ }
    }
    try { fs.rmSync(target, { force: true }) } catch { /* noop */ }
    return { ok: true, data: new Uint8Array(data), pages: 0, via: 'com' }
  })().finally(() => {
    pending.delete(key)
    cleanupWpsPreviewHosts()
  })

  pending.set(key, task)
  return task
}

export function readOfficeBinary(filePath: string): { ok: boolean; data?: Uint8Array; error?: string } {
  try {
    const data = fs.readFileSync(filePath)
    return { ok: true, data: new Uint8Array(data) }
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }
}

export { marker as OFFICE_PDF_MARKER }


