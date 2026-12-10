// 1.8 PDF 预览与安全退出探针：真实 PDF 必须走 Office 标签的 PDF.js 画布，不能进文本编辑器。
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'tests', '.artifacts', '1.8-pdf')
const pdfPath =
  process.env.MDPAD_TEST_PDF || 'C:\\Users\\Lenovo\\Downloads\\夜记 2026-09-17 04.45.pdf'
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
if (!fs.existsSync(pdfPath)) throw new Error(`测试 PDF 不存在：${pdfPath}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1.8-pdf-'))
const dataDir = path.join(tmp, 'data')
fs.mkdirSync(dataDir, { recursive: true })
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    onboardingSeenVersion: '1.8.0-alpha.1',
    startupAnimationEnabled: false,
    restoreLastSession: false,
    confirmOnClose: true,
    defaultViewMode: 'preview',
    theme: 'light',
    tabLayout: 'classic',
    workspaceSurface: 'flat',
    sidebarWidth: 300,
    sidebarModuleOrder: 'category-ai-history',
    sidebarModuleWeights: { category: 280, ai: 380, history: 260 },
    sidebarCategoryOpen: true,
    sidebarAiOpen: false,
    sidebarHistoryOpen: false,
    aiActivityDefaultExpanded: false
  })
)

let app
try {
  app = await electron.launch({
    args: [path.join(root, 'out', 'main', 'index.js'), pdfPath],
    env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.waitForSelector('.title-bar', { timeout: 20000 })
  await sleep(1200)

  for (let round = 0; round < 4; round += 1) {
    const dialogs = page.locator('.el-overlay-dialog')
    const count = await dialogs.count()
    let visible = null
    for (let index = 0; index < count; index += 1) {
      if (await dialogs.nth(index).isVisible().catch(() => false)) {
        visible = dialogs.nth(index)
        break
      }
    }
    if (!visible) break
    const startButton = visible.locator('button', { hasText: '开始使用' }).first()
    if (await startButton.count()) await startButton.click({ force: true })
    else await page.keyboard.press('Escape')
    await sleep(400)
  }

  await page.locator('.office-pane').waitFor({ state: 'visible', timeout: 30000 })
  const kind = (await page.locator('.office-kind').textContent())?.trim()
  if (kind !== 'PDF') throw new Error(`PDF 没有进入 PDF 预览，当前类型：${kind}`)
  await page.waitForFunction(
    () => document.querySelectorAll('.office-pdf-pages canvas').length > 0,
    null,
    { timeout: 60000 }
  )
  const canvasCount = await page.locator('.office-pdf-pages canvas').count()
  if (canvasCount < 1) throw new Error('PDF 画布没有生成')
  const firstCanvas = await page.locator('.office-pdf-pages canvas').first().boundingBox()
  if (!firstCanvas || firstCanvas.width < 200 || firstCanvas.height < 200) {
    throw new Error(`PDF 画布尺寸异常：${JSON.stringify(firstCanvas)}`)
  }
  const bodyText = await page.locator('.office-pane').textContent()
  if (bodyText.includes('%PDF-')) throw new Error('PDF 仍然被当成文本打开')
  await page.screenshot({ path: path.join(outDir, '01-pdf-preview.png'), fullPage: false })

  // 安全退出：无脏标签时关闭请求应在 2 秒持久化兜底 + IPC 时间内结束，不能卡住。
  const exited = new Promise((resolve) => app.process().once('exit', resolve))
  await page.evaluate(() => window.mdpad.window.close())
  await Promise.race([
    exited,
    sleep(8000).then(() => {
      throw new Error('关闭窗口 8 秒内没有退出，安全退出失败')
    })
  ])
  console.log(`PASS | PDF 预览 ${canvasCount} 页，关闭退出正常，截图 ${outDir}`)
} finally {
  if (app) await app.close().catch(() => {})
  fs.rmSync(tmp, { recursive: true, force: true })
}
