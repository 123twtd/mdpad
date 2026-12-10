// 1.8 记忆目录只读层专项探针：设置页能看到 legacy 条目，并能迁移成 entries/*.md
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'tests', '.artifacts', '1.8-memory-catalog')
const kernelRoot = process.env.MDPAD_KERNEL_ROOT || path.resolve(root, '..', 'agent-kernel')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1.8-memory-'))
const dataDir = path.join(tmp, 'data')
const workspace = path.join(dataDir, 'agent-workspace', 'workspace')
const globalMemory = path.join(dataDir, 'agent-kernel', 'memory', 'global')
fs.mkdirSync(workspace, { recursive: true })
fs.mkdirSync(globalMemory, { recursive: true })
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    onboardingSeenVersion: '1.8.0-alpha.1',
    startupAnimationEnabled: false,
    restoreLastSession: false,
    confirmOnClose: false,
    defaultViewMode: 'edit',
    theme: 'light',
    tabLayout: 'classic',
    workspaceSurface: 'flat',
    sidebarWidth: 320,
    sidebarModuleOrder: 'category-ai-history',
    sidebarModuleWeights: { category: 260, ai: 460, history: 300 },
    sidebarCategoryOpen: true,
    sidebarAiOpen: true,
    sidebarHistoryOpen: true,
    aiActivityDefaultExpanded: false
  })
)
fs.writeFileSync(
  path.join(globalMemory, 'profile.md'),
  '# 全局用户画像\n\n## 用户偏好与风格\n- 回复保持简短中文\n- 喜欢直接给结论\n\n## 技术栈与工具\n- Python 与 TypeScript\n',
  'utf8'
)

let app
try {
  app = await electron.launch({
    args: [path.join(root, 'out', 'main', 'index.js')],
    env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1180, height: 960 })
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

  await page.evaluate(
    async ({ kernelRoot, workspace }) => {
      const config = await window.mdpad.agent.getConfig()
      await window.mdpad.agent.setConfig({ ...config, kernelRoot, workspaceRoot: workspace })
    },
    { kernelRoot, workspace }
  )

  if (!(await page.locator('.ai-chat').isVisible().catch(() => false))) {
    await page.locator('.component-toggle').first().click()
    await page.locator('.ai-chat').waitFor({ state: 'visible', timeout: 8000 })
    await sleep(500)
  }
  await page.locator('.ai-tool-btn[aria-label="AI 工作台"]').click()
  await page.waitForSelector('.ags', { timeout: 10000 })
  await page.locator('.ags-tabs button', { hasText: '规则与记忆' }).click()
  await page.locator('.context-subnav button', { hasText: '用户记忆' }).click()
  await page.waitForSelector('.memory-catalog-card', { timeout: 15000 })
  await page.waitForFunction(
    () => document.querySelector('.memory-catalog-card')?.textContent?.includes('G-PREF-001'),
    null,
    { timeout: 20000 }
  )
  const beforeText = String(await page.locator('.memory-catalog-card').textContent())
  for (const needle of ['记忆条目', 'G-PREF-001', '回复保持简短中文', '迁移为条目']) {
    if (!beforeText.includes(needle)) throw new Error(`记忆目录缺少：${needle}`)
  }
  await page.locator('.memory-catalog-card').screenshot({ path: path.join(outDir, '01-legacy.png') })

  await page.locator('.memory-catalog-card button', { hasText: '迁移为条目' }).click()
  await page.waitForFunction(
    () => document.querySelector('.memory-catalog-card')?.textContent?.includes('稳定条目'),
    null,
    { timeout: 30000 }
  )
  const beforeEntries = await page.locator('.memory-entry').count()
  if (beforeEntries < 3) throw new Error(`迁移后条目行不足：${beforeEntries}`)
  const entryFiles = fs.readdirSync(path.join(globalMemory, 'entries')).filter((name) => name.endsWith('.md'))
  if (entryFiles.length !== 3) throw new Error(`entries 落盘数量不对：${entryFiles.length}`)
  if (!fs.existsSync(path.join(globalMemory, 'catalog.json'))) throw new Error('缺少 catalog.json')
  if (!fs.existsSync(path.join(globalMemory, 'profile.legacy.md'))) throw new Error('缺少 profile.legacy.md 备份')
  await page.locator('.memory-catalog-card').screenshot({ path: path.join(outDir, '02-migrated.png') })

  // P2.1：条目编辑、View Source、归档/恢复、注入预览、删除
  page.on('dialog', (dialog) => void dialog.accept())
  const firstEntry = page.locator('.memory-entry').first()
  await firstEntry.locator('summary').click()
  await firstEntry.locator('.memory-entry-actions button', { hasText: '编辑' }).click()
  await firstEntry.locator('.memory-entry-editor').waitFor({ state: 'visible', timeout: 10000 })
  await page.locator('.memory-catalog-card').screenshot({ path: path.join(outDir, '05-editor.png') })
  await firstEntry.locator('.memory-entry-editor input').first().fill('G-PREF-001 改')
  await firstEntry.locator('.memory-editor-actions button', { hasText: '保存' }).click()
  await page.waitForFunction(
    () => document.querySelector('.memory-entry')?.textContent?.includes('G-PREF-001 改'),
    null,
    { timeout: 20000 }
  )
  if (!(await firstEntry.locator('.memory-entry-actions').isVisible().catch(() => false))) {
    await firstEntry.locator('summary').click()
  }

  await firstEntry.locator('.memory-entry-actions button', { hasText: 'View Source' }).click()
  await firstEntry.locator('.memory-source').waitFor({ state: 'visible', timeout: 10000 })
  const sourceText = await firstEntry.locator('.memory-source').textContent()
  if (!sourceText.includes('G-PREF-001')) throw new Error('View Source 未显示条目源码')

  await firstEntry.locator('.memory-entry-actions button', { hasText: '归档' }).click()
  await firstEntry.locator('.memory-archived-chip').waitFor({ state: 'visible', timeout: 10000 })
  const archivedCatalog = JSON.parse(fs.readFileSync(path.join(globalMemory, 'catalog.json'), 'utf8'))
  if (archivedCatalog.entries.find((entry) => entry.id === 'G-PREF-001')?.status !== 'archived') {
    throw new Error('归档状态没有写入 catalog.json')
  }
  if (!(await firstEntry.locator('.memory-entry-actions').isVisible().catch(() => false))) {
    await firstEntry.locator('summary').click()
  }
  await firstEntry.locator('.memory-entry-actions button', { hasText: '恢复' }).click()
  await page.waitForFunction(
    () => !document.querySelector('.memory-entry')?.textContent?.includes('已归档'),
    null,
    { timeout: 10000 }
  )

  await page.locator('.memory-catalog-head-actions button', { hasText: '查看注入' }).click()
  await page.locator('.memory-injection-card').waitFor({ state: 'visible', timeout: 10000 })
  await page.waitForFunction(
    () => {
      const el = document.querySelector('.memory-injection-card')
      return Boolean(el) && !String(el.textContent).includes('读取中')
    },
    null,
    { timeout: 20000 }
  )
  const injectionText = await page.locator('.memory-injection-card').textContent()
  if (!injectionText.includes('本轮注入预览') || !injectionText.includes('全局')) {
    throw new Error(`注入预览没有显示全局记忆：${injectionText.slice(0, 300)}`)
  }
  await page.locator('.memory-catalog-card').screenshot({ path: path.join(outDir, '03-edited.png') })
  await page.locator('.memory-injection-card').screenshot({ path: path.join(outDir, '04-injection.png') })

  const beforeDelete = await page.locator('.memory-entry').count()
  await page.locator('.memory-entry').last().locator('summary').click()
  await page.locator('.memory-entry').last().locator('.memory-entry-actions button', { hasText: '删除' }).click()
  await page.waitForFunction(
    (expected) => document.querySelectorAll('.memory-entry').length === expected,
    beforeDelete - 1,
    { timeout: 20000 }
  )
  const afterDeleteFiles = fs.readdirSync(path.join(globalMemory, 'entries')).filter((name) => name.endsWith('.md'))
  if (afterDeleteFiles.length !== beforeDelete - 1) throw new Error(`删除后 entries 数量不对：${afterDeleteFiles.length}`)

  console.log(`PASS | 记忆目录 legacy 可见，迁移 ${entryFiles.length} 条，编辑/源码/归档/注入/删除通过，截图 ${outDir}`)
} finally {
  await app?.close().catch(() => undefined)
}
