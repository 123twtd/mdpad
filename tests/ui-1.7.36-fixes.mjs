// 8 项 AI 对话 / 项目交互修复探针：大纲固定窗口、排队模式入设置、长对话、缓存空值、侧栏折叠、项目删除三选项、分类重复建项目
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.MDPAD_DEBUG_PORT || 9247)
const outDir = path.join(root, 'tests', '.artifacts', '1.7.36-fixes')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-fixes-'))
const dataDir = path.join(tmp, 'data')
const conversationsDir = path.join(dataDir, 'agent-workspace', 'conversations')
fs.mkdirSync(conversationsDir, { recursive: true })
fs.mkdirSync(path.join(dataDir, 'agent-workspace', 'workspace'), { recursive: true })
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    onboardingSeenVersion: '1.7.36',
    startupAnimationEnabled: false,
    restoreLastSession: false,
    confirmOnClose: false,
    defaultViewMode: 'edit',
    theme: 'light',
    tabLayout: 'classic',
    workspaceSurface: 'flat',
    sidebarWidth: 320,
    sidebarModuleOrder: 'category-ai-history',
    sidebarModuleWeights: { category: 360, ai: 300, history: 240 },
    sidebarCategoryOpen: true,
    sidebarAiOpen: true,
    sidebarHistoryOpen: true
  })
)

const now = Date.now()
const turns = []
for (let round = 1; round <= 30; round++) {
  turns.push({
    id: `u-${round}`,
    role: 'user',
    text: `第 ${round} 轮问题：这是用于验证长对话不会被截断的内容。`,
    time: '20:00',
    status: 'done',
    activity: [],
    attachments: []
  })
  const running = false
  turns.push({
    id: `a-${round}`,
    role: 'assistant',
    text: running ? '正在处理最后一轮…' : `第 ${round} 轮回答：已收到。`,
    time: '20:00',
    status: running ? 'running' : 'done',
    activity: [],
    ...(running
      ? { cacheSteps: [{ step: 1, rate: 0 }] }
      : {
          usage: {
            promptTokens: 120000 + round * 100,
            completionTokens: 1200,
            cachedTokens: 118000,
            cacheHitRate: 0.983
          },
          contextTokens: 120000 + round * 100,
          contextLimit: 1000000,
          contextBreakdown: { system: 2300, tools: 5200, conversation: 112000 }
        })
  })
}
fs.writeFileSync(
  path.join(conversationsDir, 'main-long.json'),
  JSON.stringify({
    id: 'main-long',
    projectId: null,
    title: '主对话',
    createdAt: now - 86400000,
    updatedAt: now,
    order: -2,
    turns
  })
)

fs.writeFileSync(
  path.join(conversationsDir, 'old-no-usage.json'),
  JSON.stringify({
    id: 'old-no-usage',
    projectId: 'project-b',
    title: '无缓存旧对话',
    createdAt: now - 90000000,
    updatedAt: now - 80000000,
    order: -1,
    turns: [
      { id: 'ou-1', role: 'user', text: '旧对话问题', time: '19:00', status: 'done', activity: [], attachments: [] },
      { id: 'oa-1', role: 'assistant', text: '旧对话回答', time: '19:00', status: 'done', activity: [] }
    ]
  })
)

const projects = [  {
    id: 'project-a',
    name: '项目A',
    paths: [],
    archivedAt: null,
    categoryId: 'cat-a',
    fileIndex: [],
    createdAt: now - 1000,
    updatedAt: now
  },
  {
    id: 'project-b',
    name: '项目B',
    paths: [],
    archivedAt: null,
    categoryId: null,
    fileIndex: [],
    createdAt: now - 2000,
    updatedAt: now - 1000
  }
]
fs.writeFileSync(path.join(dataDir, 'agent-workspace', 'projects.json'), JSON.stringify({ version: 1, projects }))
fs.writeFileSync(
  path.join(dataDir, 'categories.json'),
  JSON.stringify({ roots: [{ id: 'cat-a', name: '已有分类', filePaths: [], children: [] }] })
)
fs.writeFileSync(
  path.join(dataDir, 'agent-workspace', 'conversations', 'project-a-chat.json'),
  JSON.stringify({
    id: 'project-a-chat',
    projectId: 'project-a',
    title: '项目A的对话',
    createdAt: now - 500,
    updatedAt: now - 500,
    order: -1,
    turns: []
  })
)

const child = spawn(
  electronPath,
  [path.join(root, 'out', 'main', 'index.js'), `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(tmp, 'profile')}`],
  {
    env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
    stdio: 'ignore'
  }
)

let browser
try {
  let up = false
  for (let i = 0; i < 80 && !up; i++) {
    await sleep(300)
    try {
      up = (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok
    } catch {}
  }
  if (!up) throw new Error('CDP 端口未就绪')
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
  const page = browser.contexts()[0].pages()[0]
  await page.setViewportSize({ width: 1500, height: 960 })
  await page.waitForSelector('.title-bar', { timeout: 20000 })
  await sleep(1200)

  if (!(await page.locator('.ai-chat').isVisible().catch(() => false))) {
    await page.locator('.component-toggle').click()
    await page.locator('.ai-chat').waitFor({ state: 'visible', timeout: 8000 })
    await sleep(700)
  }
  await page.screenshot({ path: path.join(outDir, '01-full-window.png') })

  // 7. 30 轮对话完整加载，右侧大纲只露出 12 个 tick
  const userBubbles = await page.locator('.ai-message.user[data-turn-id]').count()
  if (userBubbles !== 30) {
    console.log('user-bubbles', await page.locator('.ai-message.user[data-turn-id]').allTextContents())
    throw new Error(`长对话只加载了 ${userBubbles} 轮，应为 30 轮`)
  }
  const outlineCount = await page.locator('.ai-outline-tick').count()
  if (outlineCount !== 12) throw new Error(`大纲 tick=${outlineCount}，应固定为 12`)
  const outlineTitleBefore = await page.locator('.ai-outline').getAttribute('title')
  if (!outlineTitleBefore?.includes('19–30 / 30')) throw new Error(`大纲窗口标题=${outlineTitleBefore}`)
  const outlineBox = await page.locator('.ai-outline').boundingBox()
  if (!outlineBox || outlineBox.height < 150) throw new Error('大纲高度异常')
  const ticks = await page.locator('.ai-outline-tick').evaluateAll((els) =>
    els.map((el) => Math.round(el.getBoundingClientRect().height))
  )
  if (ticks.some((height) => height !== 12)) throw new Error(`tick 被压缩：${ticks.join(',')}`)
  await page.locator('.ai-outline').hover()
  await page.mouse.wheel(0, -120)
  await sleep(200)
  const outlineTitleAfter = await page.locator('.ai-outline').getAttribute('title')
  if (!outlineTitleAfter?.includes('18–29 / 30')) throw new Error(`滚轮没有滑动大纲窗口：${outlineTitleAfter}`)
  const outlineCountAfter = await page.locator('.ai-outline-tick').count()
  if (outlineCountAfter !== 12) throw new Error(`滑窗后 tick=${outlineCountAfter}`)
  await page.screenshot({ path: path.join(outDir, '02-outline-window.png') })
  console.log('outline', JSON.stringify({ userBubbles, outlineCount, outlineTitleBefore, outlineTitleAfter, height: outlineBox.height }))

  // 8. 有 provider 缓存时显示真实命中率；没有任何缓存数据时显示 —，不伪造 0%
  const metricsText = (await page.locator('.ai-head-metrics').innerText()).replace(/\s+/g, ' ').trim()
  if (!metricsText.includes('缓存命中率') || !metricsText.includes('98%') || metricsText.includes('缓存 0%')) {
    throw new Error(`真实缓存显示异常：${metricsText}`)
  }
  if (await page.locator('.ai-followup-mode').count()) throw new Error('输入区仍在渲染排队/引导按钮')
  await page.screenshot({ path: path.join(outDir, '03-cache-real-rate.png') })
  console.log('cache-metrics', metricsText)

  await page.locator('.ai-group-row', { hasText: '项目B' }).first().click()
  await sleep(400)
  await page.locator('.ai-conv-row', { hasText: '无缓存旧对话' }).first().click()
  await sleep(650)
  const emptyCacheText = (await page.locator('.ai-head-metrics').innerText()).replace(/\s+/g, ' ').trim()
  if (!emptyCacheText.includes('缓存命中率') || !emptyCacheText.includes('—') || emptyCacheText.includes('缓存命中率 0%')) {
    throw new Error(`无缓存数据没有显示 —：${emptyCacheText}`)
  }
  await page.screenshot({ path: path.join(outDir, '03b-cache-empty-old.png') })
  console.log('cache-empty', emptyCacheText)
  await page.locator('.ai-main-row', { hasText: '主对话' }).first().click()
  await sleep(650)

  // 2. 排队/引导模式在 AI 设置「运行与权限 → Agent 循环」
  await page.locator('.ai-tool-btn[aria-label="AI 工作台"]').first().click()
  await page.waitForSelector('.ags', { timeout: 10000 })
  await page.locator('.ags-tabs button', { hasText: '运行与权限' }).click()
  await sleep(250)
  await page.locator('.rt-subnav button', { hasText: '循环' }).click()
  await sleep(250)
  const followSelect = page.locator('.rt-section select').filter({ hasText: '排队：本轮结束后自动发送' })
  if (!(await followSelect.count())) throw new Error('Agent 循环里没有“运行中继续发消息”下拉')
  const followValue = await followSelect.inputValue()
  if (followValue !== 'queue') throw new Error(`排队模式默认值=${followValue}`)
  await page.locator('.rt-section').filter({ hasText: '运行中继续发消息' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(outDir, '04-followup-setting.png') })
  console.log('followup-setting', followValue)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.ags', { state: 'detached', timeout: 8000 }).catch(() => {})
  await sleep(400)

  // 4. 已有项目的分类再次创建项目，应提示已有项目而不是重复创建
  const catRow = page.locator('.cat-row').filter({ hasText: '已有分类' }).first()
  await catRow.click({ button: 'right' })
  await page.waitForSelector('.ctx-menu .ctx-item', { timeout: 5000 })
  await page.locator('.ctx-menu .ctx-item', { hasText: '从分类创建项目' }).click()
  await page.waitForSelector('.el-message', { timeout: 5000 })
  const warnText = (await page.locator('.el-message').last().innerText()).trim()
  if (!warnText.includes('已经创建过项目')) throw new Error(`重复建项目提示=${warnText}`)
  const projectCards = await page.locator('.ai-group-name', { hasText: '项目A' }).count()
  if (projectCards !== 1) throw new Error(`项目A数量=${projectCards}，重复创建了项目`)
  await page.screenshot({ path: path.join(outDir, '05-duplicate-project-warning.png') })
  console.log('duplicate-project', warnText)

  // 6. 项目删除对话框三条路径；“迁移”只列其他项目
  const projectRow = page.locator('.ai-group-row').filter({ hasText: '项目A' }).first()
  await projectRow.locator('.ai-group-more').click()
  await page.waitForSelector('.ai-project-menu', { timeout: 5000 })
  await page.locator('.ai-project-menu .ctx-item.danger', { hasText: '删除项目' }).click()
  await page.waitForSelector('.project-delete-option', { timeout: 5000 })
  const options = await page.locator('.project-delete-option strong').allTextContents()
  if (options.length !== 3 || !options.join('|').includes('删除所有对话') || !options.join('|').includes('迁移到其他项目') || !options.join('|').includes('导出 ZIP')) {
    throw new Error(`删除项目选项=${options.join('|')}`)
  }
  await page.locator('.project-delete-option', { hasText: '迁移到其他项目' }).click()
  const moveSelect = page.locator('.project-delete-target')
  if (!(await moveSelect.count())) throw new Error('迁移模式没有目标项目下拉')
  const targetOptions = await moveSelect.locator('option').allTextContents()
  if (targetOptions.length !== 1 || targetOptions[0] !== '项目B') throw new Error(`迁移目标=${targetOptions.join('|')}`)
  await page.screenshot({ path: path.join(outDir, '06-project-delete-triple.png') })
  await page.locator('.project-delete-foot button', { hasText: '取消' }).click()
  await page.locator('.project-delete-body').waitFor({ state: 'hidden', timeout: 5000 })
  console.log('project-delete', JSON.stringify({ options, targetOptions }))

  // 5. 分类与历史标题整行点击（点在右侧空白，不点文字）
  const catHead = page.locator('.categorized-head')
  const catHeadBox = await catHead.boundingBox()
  if (!catHeadBox) throw new Error('分类标题不可见')
  await page.mouse.click(catHeadBox.x + catHeadBox.width * 0.38, catHeadBox.y + catHeadBox.height / 2)
  await sleep(350)
  const catBodyVisible = await page.locator('.category-main').isVisible()
  if (catBodyVisible) throw new Error('点击分类标题空白处没有折叠')
  await page.mouse.click(catHeadBox.x + catHeadBox.width * 0.38, catHeadBox.y + catHeadBox.height / 2)
  await sleep(350)
  if (!(await page.locator('.category-main').isVisible())) throw new Error('再次点击分类标题没有展开')

  const historyHead = page.locator('.history-head')
  const historyHeadBox = await historyHead.boundingBox()
  if (!historyHeadBox) throw new Error('历史标题不可见')
  await page.mouse.click(historyHeadBox.x + historyHeadBox.width * 0.72, historyHeadBox.y + historyHeadBox.height / 2)
  await sleep(350)
  const historyBodyVisible = await page.locator('.history-body').isVisible()
  if (historyBodyVisible) throw new Error('点击历史标题空白处没有折叠')
  await page.screenshot({ path: path.join(outDir, '07-sidebar-whole-row-collapse.png') })
  await page.mouse.click(historyHeadBox.x + historyHeadBox.width * 0.72, historyHeadBox.y + historyHeadBox.height / 2)
  await sleep(300)
  console.log('sidebar-collapse', JSON.stringify({ catBodyVisible, historyBodyVisible }))

  // 7 续：回到主对话，确认切回后仍是 30 轮，大纲窗口仍固定 12
  await page.locator('.ai-main-row', { hasText: '主对话' }).first().click()
  await sleep(700)
  const userBubblesAgain = await page.locator('.ai-message.user[data-turn-id]').count()
  if (userBubblesAgain !== 30) throw new Error(`切回主对话后只剩 ${userBubblesAgain} 轮`)
  const outlineAgain = await page.locator('.ai-outline-tick').count()
  if (outlineAgain !== 12) throw new Error(`切回后大纲 tick=${outlineAgain}`)

  fs.writeFileSync(
    path.join(outDir, 'metrics.json'),
    JSON.stringify({ userBubbles, outlineCount, outlineTitleBefore, outlineTitleAfter, metricsText, options, targetOptions, userBubblesAgain }, null, 2)
  )
  console.log('probe ok', outDir)
} finally {
  try {
    await browser?.close()
  } catch {}
  child.kill()
}
