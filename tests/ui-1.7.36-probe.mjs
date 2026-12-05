// MdPad 1.7.36 视觉与结构探针：上下文短进度条/超预算标记，并回归侧栏跨折叠、分段器、紧凑纯图标、记忆语义
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const PORT = Number(process.env.MDPAD_DEBUG_PORT || 9232)
const exe = process.env.MDPAD_EXE || ''
const outDir = process.env.MDPAD_ARTIFACT_DIR
  ? path.resolve(process.env.MDPAD_ARTIFACT_DIR)
  : path.join(root, 'tests', '.artifacts', '1.7.36')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1736-'))
const dataDir = path.join(tmp, 'data')
fs.mkdirSync(dataDir, { recursive: true })
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    onboardingSeenVersion: version,
    startupAnimationEnabled: false,
    restoreLastSession: false,
    confirmOnClose: false,
    defaultViewMode: 'edit',
    theme: 'light',
    tabLayout: 'classic',
    workspaceSurface: 'flat',
    sidebarWidth: 330,
    sidebarModuleOrder: 'category-ai-history',
    sidebarModuleWeights: { category: 430, ai: 260, history: 220 },
    sidebarCategoryOpen: true,
    sidebarAiOpen: true,
    sidebarHistoryOpen: true
  })
)

const child = exe
  ? spawn(exe, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(tmp, 'profile')}`], {
      env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
      stdio: 'ignore'
    })
  : spawn(electronPath, [path.join(root, 'out', 'main', 'index.js'), `--remote-debugging-port=${PORT}`], {
      env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
      stdio: 'ignore'
    })

let browser
try {
  let up = false
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(500)
    try {
      up = (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok
    } catch {}
  }
  if (!up) throw new Error('CDP 端口未就绪')
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
  const page = browser.contexts()[0].pages()[0]
  await page.waitForSelector('.title-bar', { timeout: 20000 })
  await sleep(1000)
  for (let i = 0; i < 6; i++) {
    await page.locator('.file-actions .file-action', { hasText: '新建' }).click()
    await sleep(140)
  }
  await sleep(500)

  const shot = async (name, locator = page) => {
    await locator.screenshot({ path: path.join(outDir, `${name}.png`) })
    console.log('shot', name)
  }
  const closeSettings = async () => {
    const close = page.locator('.settings-dialog .el-dialog__headerbtn:visible')
    if (await close.count()) await close.click()
    await page.waitForSelector('.settings-dialog', { state: 'detached', timeout: 8000 })
  }
  const openSettings = async (navText = '外观') => {
    await page.locator('.tb-menus .tb-settings-button').click()
    await page.waitForSelector('.settings-dialog', { timeout: 8000 })
    await sleep(250)
    await page.locator('.settings-nav .nav-item', { hasText: navText }).click()
    await sleep(250)
  }
  const setSettings = async (patch) => {
    await page.evaluate((data) => window.mdpad.settings.set(data), patch)
    await page.reload()
    await page.waitForSelector('.title-bar', { timeout: 20000 })
    await sleep(800)
  }
  const moduleBox = async (key) => page.locator(`[data-sidebar-module="${key}"]`).boundingBox()
  const assertBottomFlush = async (label) => {
    const sidebar = await page.locator('.sidebar-main').boundingBox()
    const modules = page.locator('.sidebar-module')
    const last = await modules.last().boundingBox()
    if (!sidebar || !last) throw new Error(`${label}: 侧栏模块不可见`)
    const gap = Math.round(sidebar.y + sidebar.height - (last.y + last.height))
    if (Math.abs(gap) > 2) throw new Error(`${label}: 最后一段未吸底，底部空隙 ${gap}px`)
    return gap
  }

  await shot('01-sidebar-category-ai-history')
  const order1 = await page.locator('.sidebar-module').evaluateAll((els) => els.map((el) => el.dataset.sidebarModule))
  if (order1.join('-') !== 'category-ai-history') throw new Error(`初始顺序=${order1.join('-')}`)
  console.log('bottom-gap', await assertBottomFlush('初始'))

  // 六种顺序：任意相邻展开模块都要有分隔条，最后一段必须吸底
  const orders = [
    'ai-category-history',
    'ai-history-category',
    'category-ai-history',
    'category-history-ai',
    'history-ai-category',
    'history-category-ai'
  ]
  for (const order of orders) {
    await setSettings({
      sidebarModuleOrder: order,
      sidebarCategoryOpen: true,
      sidebarAiOpen: true,
      sidebarHistoryOpen: true
    })
    const actual = await page.locator('.sidebar-module').evaluateAll((els) => els.map((el) => el.dataset.sidebarModule))
    if (actual.join('-') !== order) throw new Error(`顺序 ${order} 实际=${actual.join('-')}`)
    const resizers = await page.locator('.module-resizer').count()
    if (resizers !== 2) throw new Error(`顺序 ${order} 分隔条=${resizers}，应为 2`)
    await assertBottomFlush(`顺序 ${order}`)
  }

  // 每种顺序折叠最后一段：折叠标题仍必须贴底，不能把空白留在下方
  for (const order of orders) {
    const last = order.split('-')[2]
    await setSettings({
      sidebarModuleOrder: order,
      sidebarCategoryOpen: last !== 'category',
      sidebarAiOpen: last !== 'ai',
      sidebarHistoryOpen: last !== 'history'
    })
    await assertBottomFlush(`顺序 ${order} · 末段折叠`)
  }

  // 恢复图 5 的比例场景
  await setSettings({
    sidebarModuleOrder: 'category-ai-history',
    sidebarCategoryOpen: true,
    sidebarAiOpen: true,
    sidebarHistoryOpen: true,
    sidebarModuleWeights: { category: 560, ai: 135, history: 115 }
  })

  // 图 5：分类吃掉大半高度、AI 被压缩的场景
  await setSettings({ sidebarModuleWeights: { category: 560, ai: 135, history: 115 } })
  await shot('02-sidebar-category-dominant')
  console.log('bottom-gap', await assertBottomFlush('分类占大半'))

  // 图 6：分类收起、AI 展开、历史收起，历史标题必须贴底
  await setSettings({ sidebarCategoryOpen: false, sidebarAiOpen: true, sidebarHistoryOpen: false })
  await shot('03-sidebar-collapsed-history-at-bottom')
  const historyHead = await page.locator('.history-head').boundingBox()
  const sidebarMain = await page.locator('.sidebar-main').boundingBox()
  if (!historyHead || !sidebarMain) throw new Error('历史标题不可见')
  const historyGap = Math.round(sidebarMain.y + sidebarMain.height - (historyHead.y + historyHead.height))
  if (Math.abs(historyGap) > 2) throw new Error(`历史标题未贴底：${historyGap}px`)
  console.log('history-bottom-gap', historyGap)

  // 恢复三段展开，拖动 AI 与历史之间的分隔条，第三段不应被挤走
  await setSettings({ sidebarCategoryOpen: true, sidebarAiOpen: true, sidebarHistoryOpen: true })
  const resizer = page.locator('[data-sidebar-module="ai"] + .module-resizer')
  if (!(await resizer.count())) throw new Error('AI 与历史之间缺少通用分隔条')
  const beforeWeights = await page.evaluate(() => window.mdpad.settings.get().then((s) => s.sidebarModuleWeights))
  const box = await resizer.boundingBox()
  if (!box) throw new Error('AI/历史分隔条不可见')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 46, { steps: 10 })
  await page.mouse.up()
  await sleep(400)
  const afterWeights = await page.evaluate(() => window.mdpad.settings.get().then((s) => s.sidebarModuleWeights))
  if (!(afterWeights.ai < beforeWeights.ai && afterWeights.history > beforeWeights.history)) {
    throw new Error(`拖动比例未落位：${JSON.stringify({ beforeWeights, afterWeights })}`)
  }
  console.log('weights', JSON.stringify({ beforeWeights, afterWeights }))
  await shot('04-sidebar-dragged-ai-history')
  console.log('bottom-gap', await assertBottomFlush('拖动后'))

  // 图 2：AI 折叠在中间时，分类与历史仍必须能互相调整比例
  await setSettings({
    sidebarModuleOrder: 'category-ai-history',
    sidebarCategoryOpen: true,
    sidebarAiOpen: false,
    sidebarHistoryOpen: true,
    sidebarModuleWeights: { category: 430, ai: 260, history: 220 }
  })
  await sleep(350)
  const crossResizers = await page.locator('.module-resizer').count()
  if (crossResizers !== 1) throw new Error(`跨折叠分隔条=${crossResizers}，应为 1`)
  const crossResizer = page.locator('[data-sidebar-module="category"] + .module-resizer')
  if (!(await crossResizer.count())) throw new Error('分类与历史跨折叠拖拽缺少分隔条')
  const crossBefore = await page.evaluate(() => {
    const pick = (key) => document.querySelector(`[data-sidebar-module="${key}"]`)?.getBoundingClientRect().height ?? 0
    return { category: pick('category'), ai: pick('ai'), history: pick('history') }
  })
  const crossBox = await crossResizer.boundingBox()
  if (!crossBox) throw new Error('跨折叠分隔条不可见')
  await page.mouse.move(crossBox.x + crossBox.width / 2, crossBox.y + crossBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(crossBox.x + crossBox.width / 2, crossBox.y + crossBox.height / 2 + 52, { steps: 10 })
  await page.mouse.up()
  await sleep(450)
  const crossAfter = await page.evaluate(() => {
    const pick = (key) => document.querySelector(`[data-sidebar-module="${key}"]`)?.getBoundingClientRect().height ?? 0
    return { category: pick('category'), ai: pick('ai'), history: pick('history') }
  })
  if (!(crossAfter.category > crossBefore.category + 20 && crossAfter.history < crossBefore.history - 20)) {
    throw new Error(`跨折叠拖动未改变分类/历史：${JSON.stringify({ crossBefore, crossAfter })}`)
  }
  if (Math.abs(crossAfter.ai - 34) > 2) throw new Error(`折叠 AI 被挤动：${JSON.stringify(crossAfter)}`)
  console.log('cross-collapse', JSON.stringify({ crossBefore, crossAfter }))
  await shot('04b-sidebar-cross-collapsed-resize')
  await setSettings({
    sidebarCategoryOpen: true,
    sidebarAiOpen: true,
    sidebarHistoryOpen: true
  })

  // 外观：外观模式并入主题卡，主题网格紧跟，工作区形态在后
  await openSettings('外观')
  await shot('05-settings-appearance')
  const appearanceFacts = await page.evaluate(() => {
    const sections = [...document.querySelectorAll('.theme-section')]
    const first = sections[0]
    const head = first?.querySelector('.theme-section-head')
    const segment = first?.querySelector('.appearance-segment')
    const buttons = segment ? [...segment.querySelectorAll('button')] : []
    const widths = buttons.map((button) => button.getBoundingClientRect().width)
    return {
      sections: sections.length,
      firstHasMode: !!first?.querySelector('.appearance-segment'),
      firstHasGallery: !!first?.querySelector('.theme-gallery'),
      workspaceIndex: sections.findIndex((el) => el.textContent?.includes('工作区形态')),
      segment: segment
        ? {
            gap: getComputedStyle(segment).gap,
            borderWidth: getComputedStyle(segment).borderTopWidth,
            buttons: buttons.length,
            borders: buttons.map((button) => getComputedStyle(button).borderTopWidth),
            widthSpread: widths.length ? Math.round(Math.max(...widths) - Math.min(...widths)) : 0,
            activeShadow: getComputedStyle(buttons.find((button) => button.classList.contains('active')) || buttons[0]).boxShadow
          }
        : null
    }
  })
  if (!appearanceFacts.firstHasMode || !appearanceFacts.firstHasGallery || appearanceFacts.workspaceIndex < 1) {
    throw new Error(`外观块未合并：${JSON.stringify(appearanceFacts)}`)
  }
  if (
    !appearanceFacts.segment ||
    appearanceFacts.segment.gap !== '0px' ||
    Number.parseFloat(appearanceFacts.segment.borderWidth) < 0.5 ||
    appearanceFacts.segment.buttons !== 3 ||
    appearanceFacts.segment.borders.some((width) => width !== '0px') ||
    appearanceFacts.segment.widthSpread > 2 ||
    appearanceFacts.segment.activeShadow === 'none'
  ) {
    throw new Error(`外观分段器不是一体式开关：${JSON.stringify(appearanceFacts.segment)}`)
  }

  // 编辑器：5 组统一分段器，全部单行、等宽、无溢出
  await page.locator('.settings-nav .nav-item', { hasText: '编辑器' }).click()
  await sleep(300)
  await page.locator('.settings-body').evaluate((el) => { el.scrollTop = 0 })
  await shot('06-settings-editor')
  const segmentedFacts = await page.locator('.settings-segmented').evaluateAll((groups) =>
    groups.map((group) => {
      const buttons = [...group.querySelectorAll('.el-radio-button')]
      const tops = new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top)))
      return {
        width: Math.round(group.getBoundingClientRect().width),
        buttons: buttons.length,
        rows: tops.size,
        overflow: group.scrollWidth > group.clientWidth + 1,
        gap: getComputedStyle(group).gap,
        borderWidth: getComputedStyle(group).borderTopWidth,
        innerBorders: [...group.querySelectorAll('.el-radio-button__inner')].map((b) => getComputedStyle(b).borderTopWidth),
        innerOutlines: [...group.querySelectorAll('.el-radio-button__inner')].map((b) => getComputedStyle(b).outlineStyle)
      }
    })
  )
  if (segmentedFacts.length !== 4) throw new Error(`编辑器分段器数量=${segmentedFacts.length}`)
  if (
    segmentedFacts.some(
      (item) =>
        item.rows !== 1 ||
        item.overflow ||
        item.gap !== '0px' ||
        Number.parseFloat(item.borderWidth) < 0.5 ||
        item.innerBorders.some((width) => width !== '0px') ||
        item.innerOutlines.some((style) => style !== 'none')
    )
  ) {
    throw new Error(`编辑器分段器换行/溢出/分体：${JSON.stringify(segmentedFacts)}`)
  }
  console.log('editor-segmented', JSON.stringify(segmentedFacts))

  // 历史：检索结果展示同款分段器
  await page.locator('.settings-nav .nav-item', { hasText: '历史' }).click()
  await sleep(300)
  await shot('07-settings-history')
  const historySegmented = await page.locator('.settings-segmented').evaluateAll((groups) =>
    groups.map((group) => ({
      buttons: group.querySelectorAll('.el-radio-button').length,
      rows: new Set([...group.querySelectorAll('.el-radio-button')].map((b) => Math.round(b.getBoundingClientRect().top))).size,
      overflow: group.scrollWidth > group.clientWidth + 1,
      gap: getComputedStyle(group).gap,
      borderWidth: getComputedStyle(group).borderTopWidth,
      innerBorders: [...group.querySelectorAll('.el-radio-button__inner')].map((b) => getComputedStyle(b).borderTopWidth),
      innerOutlines: [...group.querySelectorAll('.el-radio-button__inner')].map((b) => getComputedStyle(b).outlineStyle),
      activeShadow: getComputedStyle(group.querySelector('.el-radio-button.is-active .el-radio-button__inner')).boxShadow
    }))
  )
  if (
    !historySegmented.length ||
    historySegmented.some(
      (item) =>
        item.rows !== 1 ||
        item.overflow ||
        item.gap !== '0px' ||
        Number.parseFloat(item.borderWidth) < 0.5 ||
        item.innerBorders.some((width) => width !== '0px') ||
        item.innerOutlines.some((style) => style !== 'none') ||
        item.activeShadow === 'none'
    )
  ) {
    throw new Error(`历史分段器异常：${JSON.stringify(historySegmented)}`)
  }
  await closeSettings()
  await sleep(300)

  // 紧凑标签栏：只留图标
  await setSettings({ tabLayout: 'compact', sidebarModuleOrder: 'category-ai-history' })
  await page.locator('.file-actions .file-action', { hasText: '新建' }).click()
  await sleep(300)
  await shot('08-compact-toolbar-icons-only')
  const compactLabels = await page.locator('.tab-bar:not(.is-global) .workspace-actions span').evaluateAll((els) =>
    els.map((el) => ({ text: el.textContent?.trim(), display: getComputedStyle(el).display, visible: !!(el.offsetWidth || el.offsetHeight) }))
  )
  if (compactLabels.some((item) => item.visible)) throw new Error(`紧凑工具栏仍有文字：${JSON.stringify(compactLabels)}`)
  if (await page.locator('.tab-bar:not(.is-global) .workspace-actions svg').count() < 4) {
    throw new Error('紧凑工具栏图标缺失')
  }

  // 记忆页：项目画像说明与“全部 / 项目内 / 全局”筛选、空状态
  await setSettings({ tabLayout: 'classic' })
  if (await page.locator('.settings-dialog').count()) await closeSettings()
  if (!(await page.locator('.ai-chat').isVisible().catch(() => false))) {
    await page.locator('.component-toggle').click()
    await page.locator('.ai-chat').waitFor({ state: 'visible', timeout: 8000 })
    await sleep(500)
  }
  if (await page.locator('.settings-dialog').count()) await closeSettings()
  await page.locator('.ai-tool-btn[aria-label="AI 工作台"]').first().click()
  await page.waitForSelector('.ags', { timeout: 10000 })
  await sleep(400)
  await page.locator('.ags-tabs button', { hasText: '规则与记忆' }).click()
  await sleep(300)
  await page.locator('.context-subnav button', { hasText: '用户记忆' }).click()
  await sleep(400)
  await page.locator('.memory-ledger-card').scrollIntoViewIfNeeded()
  await sleep(250)
  await shot('09-memory-scope-naming')
  const scopeLabels = await page.locator('.memory-scope-tabs button').allTextContents()
  if (!scopeLabels.some((t) => /^项目内\s*\d+$/.test(t.trim())) || scopeLabels.some((t) => t.includes('当前项目'))) {
    throw new Error(`溯源筛选命名未收敛：${scopeLabels.join('|')}`)
  }
  console.log('scope-labels', scopeLabels.join(' | '))

  await page.locator('.memory-scope-tabs button', { hasText: '项目内' }).click()
  await sleep(250)
  await shot('10-memory-project-empty-state')
  const emptyText = await page.locator('.memory-ledger-empty').textContent()
  if (!emptyText?.includes('当前工作区还没有项目内')) throw new Error(`项目空状态文案=${emptyText}`)

  // 上下文条：窄面板不横向溢出，弹层必须在 AI 面板内
  if (await page.locator('.ai-workbench-overlay').count()) {
    await page.keyboard.press('Escape')
    await page.waitForSelector('.ai-workbench-overlay', { state: 'detached', timeout: 8000 }).catch(() => {})
    await sleep(300)
  }
  if (await page.locator('.settings-dialog').count()) await closeSettings()
  if (!(await page.locator('.ai-chat').isVisible().catch(() => false))) {
    await page.locator('.component-toggle').click()
    await page.locator('.ai-chat').waitFor({ state: 'visible', timeout: 8000 })
    await sleep(400)
  }
  const headLayout = await page.evaluate(() => {
    const chat = document.querySelector('.ai-chat')
    const row = document.querySelector('.ai-head-row.is-sub')
    const metrics = document.querySelector('.ai-head-metrics')
    const actions = row.querySelector('.ai-head-actions')
    if (!chat || !row || !metrics || !actions) return null
    const chatBox = chat.getBoundingClientRect()
    const rowBox = row.getBoundingClientRect()
    const actionButtons = [...actions.querySelectorAll('button, summary')]
    const last = actionButtons.at(-1)?.getBoundingClientRect()
    const track = metrics.querySelector('.ai-context-strip-track')
    const trackBox = track?.getBoundingClientRect()
    return {
      chat: { left: chatBox.left, right: chatBox.right, width: chatBox.width },
      row: { client: row.clientWidth, scroll: row.scrollWidth, left: rowBox.left, right: rowBox.right },
      metrics: {
        width: metrics.getBoundingClientRect().width,
        height: metrics.getBoundingClientRect().height,
        top: metrics.getBoundingClientRect().top,
        bottom: metrics.getBoundingClientRect().bottom,
        client: metrics.clientWidth,
        scroll: metrics.scrollWidth,
        text: metrics.textContent?.trim(),
        caret: !!metrics.querySelector('.ai-context-strip-caret'),
        track: trackBox
          ? {
              width: trackBox.width,
              maxWidth: getComputedStyle(track).maxWidth,
              flexGrow: getComputedStyle(track).flexGrow,
              badge: !!metrics.querySelector('.ai-context-over-badge')
            }
          : null
      },
      lastActionRight: last?.right ?? 0
    }
  })
  if (!headLayout) throw new Error('AI 头部上下文条不可见')
  if (headLayout.row.scroll > headLayout.row.client + 1) {
    throw new Error(`上下文头部横向溢出：${JSON.stringify(headLayout)}`)
  }
  if (headLayout.lastActionRight > headLayout.chat.right + 1) {
    throw new Error(`AI 头部操作按钮出界：${JSON.stringify(headLayout)}`)
  }
  if (!headLayout.metrics.text?.includes('缓存命中率') || !headLayout.metrics.caret) {
    throw new Error(`上下文组件缺少缓存命中率/展开指示：${JSON.stringify(headLayout.metrics)}`)
  }
  if (
    !headLayout.metrics.track ||
    headLayout.metrics.track.width > 100 ||
    headLayout.metrics.track.maxWidth !== '96px' ||
    headLayout.metrics.track.flexGrow !== '0' ||
    headLayout.metrics.track.badge
  ) {
    throw new Error(`上下文进度条不是短条/正常态误带溢出标记：${JSON.stringify(headLayout.metrics)}`)
  }
  if (headLayout.metrics.scroll > headLayout.metrics.client + 1) {
    throw new Error(`上下文组件横向溢出：${JSON.stringify(headLayout.metrics)}`)
  }
  await page.locator('.ai-head-metrics').click()
  await page.waitForSelector('.ai-context-pop', { timeout: 5000 })
  await sleep(200)
  await shot('11-context-popover-fit')
  const popoverFacts = await page.evaluate(() => {
    const chat = document.querySelector('.ai-chat')
    const pop = document.querySelector('.ai-context-pop')
    if (!chat || !pop) return null
    const c = chat.getBoundingClientRect()
    const p = pop.getBoundingClientRect()
    return {
      chat: { left: c.left, right: c.right, top: c.top, bottom: c.bottom },
      pop: { left: p.left, right: p.right, top: p.top, bottom: p.bottom },
      overflowX: pop.scrollWidth > pop.clientWidth + 1,
      text: pop.textContent?.replace(/\s+/g, ' ').trim()
    }
  })
  if (!popoverFacts) throw new Error('上下文弹层未渲染')
  if (popoverFacts.overflowX || popoverFacts.pop.right > popoverFacts.chat.right + 1 || popoverFacts.pop.left < popoverFacts.chat.left - 1) {
    throw new Error(`上下文弹层出界：${JSON.stringify(popoverFacts)}`)
  }
  if (popoverFacts.pop.top < headLayout.metrics.bottom - 1) {
    throw new Error(`上下文弹层盖住上下文组件：${JSON.stringify({ pop: popoverFacts.pop, metrics: headLayout.metrics })}`)
  }
  if (!popoverFacts.text?.includes('其他')) throw new Error('上下文弹层缺少“其他”差额说明')
  console.log('context-layout', JSON.stringify(headLayout))
  console.log('context-popover', JSON.stringify(popoverFacts.pop))

  // 超预算视觉：短条 + 红色斜纹 + ! 标记；页面状态是注入的，仅验证样式与占位
  await page.locator('.ai-context-pop-head button').click()
  await page.waitForSelector('.ai-context-pop', { state: 'detached', timeout: 5000 })
  const overFacts = await page.evaluate(() => {
    const metrics = document.querySelector('.ai-head-metrics')
    const track = metrics?.querySelector('.ai-context-strip-track')
    const fill = track?.querySelector('i')
    if (!metrics || !track || !fill) return null
    metrics.setAttribute('data-over', 'true')
    const context = metrics.querySelector('.ai-head-metrics-context')
    if (context) context.innerHTML = '上下文 <b>151%</b>'
    track.classList.add('is-over')
    fill.style.width = '100%'
    let badge = metrics.querySelector('.ai-context-over-badge')
    if (!badge) {
      badge = document.createElement('span')
      badge.className = 'ai-context-over-badge'
      badge.title = '已超出单轮预算'
      badge.textContent = '!'
      const scopeAttr = [...metrics.attributes].find((a) => a.name.startsWith('data-v-'))
      if (scopeAttr) badge.setAttribute(scopeAttr.name, '')
      track.after(badge)
    }
    const box = track.getBoundingClientRect()
    return {
      width: box.width,
      maxWidth: getComputedStyle(track).maxWidth,
      stripe: getComputedStyle(fill).backgroundImage,
      badge: !!badge,
      badgeWidth: badge.getBoundingClientRect().width,
      badgeBg: getComputedStyle(badge).backgroundColor,
      text: metrics.textContent?.trim()
    }
  })
  if (
    !overFacts ||
    overFacts.width > 100 ||
    !overFacts.badge ||
    overFacts.badgeWidth > 16 ||
    overFacts.badgeBg === 'rgba(0, 0, 0, 0)' ||
    !overFacts.stripe.includes('repeating-linear-gradient') ||
    !overFacts.text?.includes('151%')
  ) {
    throw new Error(`超预算进度条未呈现短条/斜纹/溢出标记：${JSON.stringify(overFacts)}`)
  }
  await shot('11b-context-over-budget')
  console.log('context-over-budget', JSON.stringify(overFacts))

  const metrics = await page.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) }
    }
    return {
      version: document.title,
      tabBar: pick('.tab-bar'),
      sidebar: pick('.sidebar'),
      editor: pick('.editor-area'),
      modules: [...document.querySelectorAll('.sidebar-module')].map((el) => ({ key: el.dataset.sidebarModule, ...pick(`[data-sidebar-module="${el.dataset.sidebarModule}"]`) })),
      settings: pick('.settings-dialog'),
      ags: pick('.ags')
    }
  })
  fs.writeFileSync(path.join(outDir, 'metrics.json'), JSON.stringify(metrics, null, 2))
  console.log('probe ok', outDir)
} finally {
  try {
    await browser?.close()
  } catch {}
  child.kill()
}
