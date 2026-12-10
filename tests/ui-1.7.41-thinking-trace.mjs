// 1.7.41 专项探针：完成态思考不再显示“正在思考…”，内层思考默认折叠
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'tests', '.artifacts', '1.7.41-thinking-trace')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1.7.41-'))
const dataDir = path.join(tmp, 'data')
const conversationsDir = path.join(dataDir, 'agent-workspace', 'conversations')
fs.mkdirSync(conversationsDir, { recursive: true })
fs.mkdirSync(path.join(dataDir, 'agent-workspace', 'workspace'), { recursive: true })

fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    onboardingSeenVersion: '1.7.41',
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

const conversationId = 'thinking-trace-probe'
const projectId = 'thinking-project'
const now = Date.now()
fs.writeFileSync(
  path.join(dataDir, 'agent-workspace', 'projects.json'),
  JSON.stringify({
    version: 1,
    projects: [
      {
        id: projectId,
        name: '思考测试项目',
        paths: [path.join(dataDir, 'agent-workspace', 'workspace')],
        archivedAt: null,
        categoryId: null,
        fileIndex: [],
        createdAt: now - 1000,
        updatedAt: now
      }
    ]
  })
)
fs.writeFileSync(
  path.join(conversationsDir, `${conversationId}.json`),
  JSON.stringify({
    id: conversationId,
    projectId,
    title: '思考状态测试',
    createdAt: now,
    updatedAt: now,
    order: 0,
    session: null,
    skills: [],
    tools: [],
    turns: [
      {
        id: 'u1',
        role: 'user',
        text: '跑一次多步任务',
        time: '12:00',
        status: 'done',
        activity: []
      },
      {
        id: 'a1',
        role: 'assistant',
        text: '任务已经完成。',
        time: '12:01',
        status: 'done',
        meta: '7 步 · 思考 3 · 工具 2 · 54s',
        steps: 7,
        durationS: 54,
        activity: [
          { kind: 'reasoning', text: '第一步思考', status: 'running' },
          {
            kind: 'tool',
            text: '工具',
            toolName: 'fs_read',
            toolSummary: '读取文件',
            status: 'ok',
            durationMs: 125
          },
          { kind: 'reasoning', text: '第二步思考', status: 'running' },
          {
            kind: 'tool',
            text: '工具',
            toolName: 'fs_search',
            toolSummary: '搜索文件',
            status: 'ok',
            durationMs: 31
          },
          { kind: 'reasoning', text: '第三步思考', status: 'running' }
        ]
      }
    ]
  })
)

let app
try {
  const installedExe = process.env.MDPAD_TEST_EXE
  app = await electron.launch({
    ...(installedExe ? { executablePath: installedExe, args: [] } : { args: [path.join(root, 'out', 'main', 'index.js')] }),
    env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 900 })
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
    await sleep(500)
  }

  if (!(await page.locator('.ai-chat').isVisible().catch(() => false))) {
    await page.locator('.component-toggle').first().click()
    await page.locator('.ai-chat').waitFor({ state: 'visible', timeout: 8000 })
    await sleep(700)
  }

  const row = page.locator('.ai-conv-row', { hasText: '思考状态测试' }).first()
  await row.waitFor({ state: 'visible', timeout: 8000 })
  await row.click()
  await page.waitForSelector('.ai-trace-group', { timeout: 8000 })
  await sleep(500)

  const outerOpenBefore = await page.locator('.ai-trace-group').evaluate((el) => el.open)
  if (outerOpenBefore) throw new Error('完成态执行轨迹不应默认展开（设置已关闭）')

  await page.locator('.ai-trace-group > summary').click()
  await sleep(300)

  const labels = await page.locator('.ai-fold-think > summary span').allInnerTexts()
  const liveCount = await page.locator('.ai-fold-think > summary', { hasText: '正在思考' }).count()
  const thinkCount = await page.locator('.ai-fold-think').count()
  const innerOpen = await page.locator('.ai-fold-think').evaluateAll((nodes) => nodes.map((el) => el.open))
  if (thinkCount !== 3) throw new Error(`思考项数量=${thinkCount}`)
  if (liveCount !== 0) throw new Error(`完成态仍有 ${liveCount} 个“正在思考…”：${labels.join(' / ')}`)
  if (innerOpen.some(Boolean)) throw new Error(`完成态思考仍然展开：${JSON.stringify(innerOpen)}`)
  if (!labels.every((label) => label.includes('思考过程'))) {
    throw new Error(`思考标签异常：${labels.join(' / ')}`)
  }

  await page.screenshot({ path: path.join(outDir, '01-thinking-collapsed.png') })
  console.log('thinking-trace', JSON.stringify({ outerOpenBefore, thinkCount, liveCount, labels, innerOpen }))
  console.log('probe ok', outDir)
} finally {
  if (app) await app.close()
}
