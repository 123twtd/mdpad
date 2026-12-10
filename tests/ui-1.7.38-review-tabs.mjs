// 1.7.38 专项探针：AI 修改审查前后对比、选项卡全部/可见/滚动口径
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'tests', '.artifacts', '1.7.38-review-tabs')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1.7.38-'))
const dataDir = path.join(tmp, 'data')
const workspaceDir = path.join(dataDir, 'agent-workspace', 'workspace')
fs.mkdirSync(workspaceDir, { recursive: true })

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
    sidebarModuleWeights: { category: 300, ai: 380, history: 320 },
    sidebarCategoryOpen: true,
    sidebarAiOpen: true,
    sidebarHistoryOpen: true
  })
)

/* ---------- 修改审查样例：两个以上 hunk，同时包含修改、删除、新增 ---------- */
const beforeLines = Array.from({ length: 36 }, (_, index) => `const line${index + 1} = ${index + 1};`)
beforeLines[9] = "const removedLine = '旧值';"
beforeLines[10] = "const modifiedLine = '旧内容';"
beforeLines[24] = "const onlyOldLine = '只应出现在修改前';"
const afterLines = beforeLines.slice()
afterLines.splice(9, 2, "const modifiedLine = '新内容';")
afterLines.splice(24, 1)
afterLines.splice(28, 0, "const addedLine = '只应出现在修改后';")
const beforeText = `${beforeLines.join('\n')}\n`
const afterText = `${afterLines.join('\n')}\n`
const diffPath = path.join(workspaceDir, 'diff-review-demo.ts')
fs.writeFileSync(diffPath, afterText)

/* ---------- 选项卡样例：长文件名，确保横向溢出 ---------- */
const tabNames = Array.from({ length: 12 }, (_, index) => `第${index + 1}个用于滚动测试的超长选项卡文件.md`)
for (const name of tabNames) {
  fs.writeFileSync(path.join(workspaceDir, name), `# ${name}\n\n用于选项卡滚动测试。\n`)
}

let app
try {
  app = await electron.launch({
    args: [path.join(root, 'out', 'main', 'index.js')],
    env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1000, height: 960 })
  await page.waitForSelector('.title-bar', { timeout: 20000 })
  await sleep(1200)

  const dismissDialogs = async () => {
    for (let round = 0; round < 6; round += 1) {
      const dialogs = page.locator('.el-overlay-dialog')
      const count = await dialogs.count()
      let visible = null
      for (let index = 0; index < count; index += 1) {
        if (await dialogs.nth(index).isVisible().catch(() => false)) {
          visible = dialogs.nth(index)
          break
        }
      }
      if (!visible) return
      const startButton = visible.locator('button', { hasText: '开始使用' }).first()
      if (await startButton.count()) {
        await startButton.click({ force: true })
      } else {
        const close = visible.locator('.el-dialog__headerbtn').first()
        if (await close.count()) await close.click({ force: true })
        else await page.keyboard.press('Escape')
      }
      await sleep(600)
    }
  }
  await dismissDialogs()

  const sendEvent = async (payload) => {
    await app.evaluate(
      ({ BrowserWindow }, data) => {
        BrowserWindow.getAllWindows()[0].webContents.send('agent:event', data)
      },
      payload
    )
  }
  const sendUiAction = async (id, action, args) => {
    await sendEvent({ event: 'ui_action_request', id, conversationId: 'last-chat', action, arguments: args })
  }

  await app.evaluate(({ ipcMain }) => {
    globalThis.__mdpadUiResults = []
    ipcMain.removeHandler('agent:ui-action-result')
    ipcMain.handle('agent:ui-action-result', (_event, conversationId, id, result) => {
      globalThis.__mdpadUiResults.push({ conversationId, id, result })
      return true
    })
  })
  const uiResult = async (id) => {
    const results = await app.evaluate(() => globalThis.__mdpadUiResults || [])
    return results.find((entry) => entry.id === id)?.result
  }
  const parseResult = (result, label) => {
    if (!result || !result.ok) throw new Error(`${label} 失败：${JSON.stringify(result)}`)
    const text = String(result.content || '')
    const start = text.indexOf('{')
    if (start < 0) throw new Error(`${label} 没有 JSON：${text.slice(0, 300)}`)
    return JSON.parse(text.slice(start))
  }

  /* ---------- 1. 修改审查：打开文件 + 注入 diff 事件 ---------- */
  await sendUiAction('open-diff', 'ui_open_file', { path: diffPath })
  await sleep(700)
  if ((await page.locator('.tab-item').count()) < 1) throw new Error('修改审查样例没有打开成选项卡')

  await sendEvent({
    event: 'diff',
    reviewEnabled: true,
    conversationId: 'last-chat',
    files: [
      {
        path: 'diff-review-demo.ts',
        absPath: diffPath,
        before: beforeText,
        after: afterText,
        existedBefore: true,
        existsAfter: true
      }
    ]
  })
  await page.waitForSelector('.diff-review-bar', { timeout: 8000 })
  await sleep(400)
  const barText = (await page.locator('.diff-review-bar').innerText()).replace(/\s+/g, ' ')
  if (!barText.includes('AI 修改审查') || !barText.includes('+')) {
    throw new Error(`修改审查栏异常：${barText}`)
  }
  const inlineOldLines = await page.locator('.cm-ai-diff-del-line').count()
  if (inlineOldLines < 1) throw new Error('编辑器内没有渲染红色旧行块')

  await dismissDialogs()
  await page.locator('.diff-review-actions button.compare').click()
  await page.waitForSelector('.diff-compare-dialog', { timeout: 5000 })
  await sleep(300)
  const beforeTextInDialog = (await page.locator('.diff-hunk-side.before.diff-code-line.del').first().innerText()).replace(/\s+/g, ' ')
  const afterTextInDialog = (await page.locator('.diff-hunk-side.after.diff-code-line.add').first().innerText()).replace(/\s+/g, ' ')
  const oldLineCount = await page.locator('.diff-hunk-side.before.diff-code-line.del').count()
  const newLineCount = await page.locator('.diff-hunk-side.after.diff-code-line.add').count()
  const hunkCount = await page.locator('.diff-compare-hunk').count()
  if (oldLineCount < 2 || newLineCount < 2) {
    throw new Error(`前后对比行列不足：old=${oldLineCount}, new=${newLineCount}`)
  }
  if (hunkCount < 2) throw new Error(`前后对比没有按 hunk 分组：${hunkCount}`)
  if (!beforeTextInDialog.includes('旧值') || !afterTextInDialog.includes('新内容')) {
    throw new Error(`前后对比内容不对：${JSON.stringify({ beforeTextInDialog, afterTextInDialog })}`)
  }
  await page.screenshot({ path: path.join(outDir, '10-diff-compare.png') })
  await page.locator('.diff-view-switch button', { hasText: '统一' }).click()
  await sleep(250)
  const unifiedLines = await page.locator('.diff-unified-line').count()
  const unifiedDel = await page.locator('.diff-unified-line.is-del').count()
  const unifiedAdd = await page.locator('.diff-unified-line.is-add').count()
  if (unifiedLines < 6 || unifiedDel < 2 || unifiedAdd < 1) {
    throw new Error(`统一 diff 行不足：lines=${unifiedLines}, del=${unifiedDel}, add=${unifiedAdd}`)
  }
  await page.screenshot({ path: path.join(outDir, '10b-diff-unified.png') })
  await page.locator('.diff-view-switch button', { hasText: '并排' }).click()
  await sleep(200)

  await page.locator('.diff-hunk-title button').first().click()
  await sleep(300)
  if (await page.locator('.diff-compare-dialog').count()) throw new Error('点击定位后对比弹层没有关闭')

  await page.locator('.diff-review-actions button.compare').click()
  await page.waitForSelector('.diff-compare-dialog', { timeout: 5000 })
  await page.keyboard.press('Escape')
  await sleep(250)
  if (await page.locator('.diff-compare-dialog').count()) throw new Error('Escape 没有关闭对比弹层')

  await sendUiAction('close-diff', 'ui_close_tab', { file_path: diffPath, force: true })
  await sleep(500)

  /* ---------- 2. 选项卡：打开 12 个长文件名 ---------- */
  for (const name of tabNames) {
    await sendUiAction(`open-${name}`, 'ui_open_file', { path: path.join(workspaceDir, name) })
    await sleep(140)
  }
  const totalTabs = await page.locator('.tab-item').count()
  if (totalTabs !== tabNames.length) throw new Error(`选项卡总数=${totalTabs}，应=${tabNames.length}`)

  await sendUiAction('list-before', 'ui_list_tabs', {})
  await sleep(650)
  const first = parseResult(await uiResult('list-before'), 'ui_list_tabs(first)')
  if (first.count !== tabNames.length || first.openCount !== tabNames.length) {
    throw new Error(`全部选项卡口径错误：${JSON.stringify(first)}`)
  }
  if (!first.visibleKnown) throw new Error('visibleKnown 应为 true')
  if (first.visibleCount !== first.fullyVisibleCount + first.partiallyVisibleCount) {
    throw new Error(`visibleCount 不等于完全+部分：${JSON.stringify(first)}`)
  }
  if (first.fullyVisibleCount + first.partiallyVisibleCount + first.hiddenCount !== first.count) {
    throw new Error(`可见分类没有覆盖全部选项卡：${JSON.stringify(first)}`)
  }
  if (first.visibleCount >= first.count) throw new Error(`12 个长标签没有横向裁剪：${JSON.stringify(first)}`)

  await sendUiAction('scroll-start', 'ui_scroll_tabs', { to: 'start', behavior: 'instant' })
  await sleep(500)
  const scrollStart = parseResult(await uiResult('scroll-start'), 'ui_scroll_tabs(start)')
  if (scrollStart.scrollLeft !== 0 || scrollStart.canScrollLeft !== false) {
    throw new Error(`滚动到最左失败：${JSON.stringify(scrollStart)}`)
  }

  await sendUiAction('list-at-start', 'ui_list_tabs', {})
  await sleep(650)
  const atStart = parseResult(await uiResult('list-at-start'), 'ui_list_tabs(at start)')
  if (atStart.scrollLeft !== 0 || atStart.canScrollLeft !== false || atStart.canScrollRight !== true) {
    throw new Error(`最左端滚动状态错误：${JSON.stringify(atStart)}`)
  }
  if (!atStart.visibleIds.includes(atStart.tabs[0].id)) throw new Error('最左端第一个标签不可见')

  await sendUiAction('scroll-right', 'ui_scroll_tabs', { direction: 'right', amount: 72, behavior: 'instant' })
  await sleep(500)
  const scrollRight = parseResult(await uiResult('scroll-right'), 'ui_scroll_tabs(right)')
  if (scrollRight.scrollLeft <= 0 || scrollRight.canScrollLeft !== true) {
    throw new Error(`向右滚动无效：${JSON.stringify(scrollRight)}`)
  }

  await sendUiAction('list-after-right', 'ui_list_tabs', {})
  await sleep(650)
  const second = parseResult(await uiResult('list-after-right'), 'ui_list_tabs(after right)')
  if (second.scrollLeft === atStart.scrollLeft) throw new Error('滚动后 scrollLeft 没有变化')
  if (JSON.stringify(second.visibleIds) === JSON.stringify(atStart.visibleIds)) {
    throw new Error(`滚动后可见集合没有变化：atStart=${atStart.visibleIds} second=${second.visibleIds}`)
  }
  if (second.visibleCount !== second.fullyVisibleCount + second.partiallyVisibleCount) {
    throw new Error(`滚动后可见计数不一致：${JSON.stringify(second)}`)
  }
  const lastTabId = second.tabs[second.tabs.length - 1].id

  await sendUiAction('scroll-last', 'ui_scroll_tabs', { tab_id: lastTabId, behavior: 'instant' })
  await sleep(500)
  const scrollLast = parseResult(await uiResult('scroll-last'), 'ui_scroll_tabs(last)')
  if (scrollLast.scrollLeft <= second.scrollLeft) throw new Error(`滚动到最后一个标签失败：${JSON.stringify(scrollLast)}`)

  await sendUiAction('list-after-last', 'ui_list_tabs', {})
  await sleep(650)
  const third = parseResult(await uiResult('list-after-last'), 'ui_list_tabs(after last)')
  const lastTab = third.tabs.find((item) => item.id === lastTabId)
  if (!lastTab || lastTab.visibility === 'hidden') {
    throw new Error(`滚动到最后一个标签后它仍不可见：${JSON.stringify({ lastTab, third })}`)
  }
  if (third.canScrollRight !== false) throw new Error(`已到最右但 canScrollRight 仍为 true`)
  await page.screenshot({ path: path.join(outDir, '11-tabs-visible-scroll.png') })

  console.log(
    'review-tabs',
    JSON.stringify({
      barText,
      inlineOldLines,
      hunkCount,
      oldLineCount,
      newLineCount,
      first: {
        count: first.count,
        visibleCount: first.visibleCount,
        fullyVisibleCount: first.fullyVisibleCount,
        partiallyVisibleCount: first.partiallyVisibleCount,
        hiddenCount: first.hiddenCount,
        scrollLeft: first.scrollLeft
      },
      second: {
        visibleCount: second.visibleCount,
        fullyVisibleCount: second.fullyVisibleCount,
        partiallyVisibleCount: second.partiallyVisibleCount,
        hiddenCount: second.hiddenCount,
        scrollLeft: second.scrollLeft,
        visibleIds: second.visibleIds
      },
      third: {
        visibleCount: third.visibleCount,
        scrollLeft: third.scrollLeft,
        canScrollRight: third.canScrollRight,
        lastTabVisibility: lastTab.visibility
      }
    })
  )
} finally {
  await app?.close().catch(() => undefined)
  fs.rmSync(tmp, { recursive: true, force: true })
}
