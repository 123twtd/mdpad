// MdPad 1.7.30 视觉与结构探针：外观 2×2、经典标签栏、圆角工作区、规则与记忆、模型配置
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const PORT = Number(process.env.MDPAD_DEBUG_PORT || 9224)
const exe = process.env.MDPAD_EXE || ''
const outDir = process.env.MDPAD_ARTIFACT_DIR
  ? path.resolve(process.env.MDPAD_ARTIFACT_DIR)
  : path.join(root, 'tests', '.artifacts', '1.7.30')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1730-'))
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
    sidebarModuleOrder: 'ai-category-history',
    floatingPanels: [
      { id: 'component-1', open: true, x: 0, y: 98, width: 440, height: 560, dock: 'right', docked: true, collapsed: false }
    ]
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
  for (let i = 0; i < 7; i++) {
    await page.locator('.file-actions .file-action', { hasText: '新建' }).click()
    await sleep(160)
  }
  await sleep(700)

  const shot = async (name, locator = page) => {
    await locator.screenshot({ path: path.join(outDir, `${name}.png`) })
    console.log('shot', name)
  }
  const closeSettings = async () => {
    const close = page.locator('.settings-dialog .el-dialog__headerbtn:visible')
    if (await close.count()) await close.click()
    await page.waitForSelector('.settings-dialog', { state: 'detached', timeout: 8000 })
  }
  const openSettings = async (group = 'appearance') => {
    await page.locator('.tb-menus .tb-settings-button').click()
    await page.waitForSelector('.settings-dialog', { timeout: 8000 })
    await sleep(350)
    await page.locator('.settings-nav .nav-item', { hasText: group === 'layout' ? '布局' : '外观' }).click()
    await sleep(250)
  }

  await shot('01-main-default-classic')
  console.log('tabs', await page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), w: Math.round(r.width) }
    }
    const scroller = document.querySelector('.tab-scroll')
    return {
      count: document.querySelectorAll('.tab-item').length,
      scrollLeft: scroller?.scrollLeft,
      clientWidth: scroller?.clientWidth,
      scrollWidth: scroller?.scrollWidth,
      arrows: document.querySelectorAll('.tab-scroll-btn').length,
      bar: rect('.tab-bar'),
      scroll: rect('.tab-scroll'),
      list: rect('.tab-list'),
      first: rect('.tab-item'),
      firstStyle: (() => {
        const el = document.querySelector('.tab-item')
        if (!el) return null
        const s = getComputedStyle(el)
        return { flex: s.flex, minWidth: s.minWidth, maxWidth: s.maxWidth, width: s.width }
      })(),
      listStyle: (() => {
        const el = document.querySelector('.tab-list')
        if (!el) return null
        const s = getComputedStyle(el)
        return { justify: s.justifyContent, minWidth: s.minWidth, width: s.width, padding: s.padding }
      })()
    }
  }))

  await openSettings()
  await shot('02-settings-appearance')
  const layoutCards = await page.locator('.workspace-layout-card').count()
  if (layoutCards !== 4) throw new Error(`工作区形态卡数量=${layoutCards}`)
  await page.locator('.settings-nav .nav-item', { hasText: '布局' }).click()
  await sleep(250)
  await shot('03-settings-layout')
  const orderCount = await page.locator('.module-order-editor .module-order-item').count()
  if (orderCount !== 3) throw new Error(`侧栏顺序编辑器行数=${orderCount}`)
  console.log('order rows', orderCount, 'layout cards', layoutCards)

  await page.locator('.module-order-item').first().locator('.module-order-actions button').nth(1).click()
  await sleep(250)
  const rowNames = await page.locator('.module-order-item .module-order-name').allTextContents()
  if (rowNames.join('|') !== '分类|AI 对话|历史记录') throw new Error(`三模块下移后顺序=${rowNames.join('|')}`)
  await shot('03b-settings-order-category-first')
  await closeSettings()
  await sleep(400)
  const sidebarOrder = await page.evaluate(() =>
    [...document.querySelectorAll('.sidebar-main > *')]
      .map((el) => el.className)
      .filter((name) => /ai-side|category-main|history-panel/.test(name))
  )
  if (!/category-main/.test(sidebarOrder[0] || '') || !/ai-side/.test(sidebarOrder[1] || '')) {
    throw new Error(`侧栏实际顺序=${JSON.stringify(sidebarOrder)}`)
  }
  await shot('03c-main-category-first')
  await openSettings('layout')
  await page.locator('.module-order-item', { hasText: 'AI 对话' }).locator('.module-order-actions button').first().click()
  await sleep(250)
  await closeSettings()
  await sleep(300)

  const ensureAiOpen = async () => {
    const chat = page.locator('.ai-chat')
    if (await chat.isVisible().catch(() => false)) return
    await page.locator('.component-toggle').click()
    await chat.waitFor({ state: 'visible', timeout: 8000 })
    await sleep(600)
  }
  await ensureAiOpen()

  const apply = async (label) => {
    if (!(await page.locator('.settings-dialog').count())) await openSettings()
    else {
      await page.locator('.settings-nav .nav-item', { hasText: '外观' }).click()
      await sleep(200)
    }
    await page.locator('.workspace-layout-card', { hasText: label }).click()
    await sleep(350)
    await closeSettings()
    await sleep(500)
  }

  const layoutFacts = async () => page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
    }
    const radius = (sel) => {
      const el = document.querySelector(sel)
      return el ? parseFloat(getComputedStyle(el).borderRadius) : null
    }
    const chat = document.querySelector('.ai-chat')
    let chatPanel = chat
    while (chatPanel && !chatPanel.classList?.contains('floating-panel')) chatPanel = chatPanel.parentElement
    const tab = document.querySelector('.tab-bar')
    return {
      tabParent: tab?.parentElement?.className || '',
      viewport: window.innerWidth,
      tab: rect('.tab-bar'),
      sidebar: rect('.sidebar'),
      editor: rect('.editor-area'),
      sidebarRadius: radius('.sidebar'),
      editorRadius: radius('.editor-area'),
      aiRadius: chatPanel ? parseFloat(getComputedStyle(chatPanel).borderRadius) : null,
      aiVisible: !!chat && getComputedStyle(chat).display !== 'none'
    }
  })

  await apply('经典 · 卡片')
  const classicFact = await layoutFacts()
  console.log('classic-fact', JSON.stringify(classicFact))
  if (!/app-container/.test(classicFact.tabParent)) throw new Error(`经典标签栏不在全局层：${classicFact.tabParent}`)
  if (classicFact.tab.x > 2 || classicFact.viewport - classicFact.tab.w > 4) throw new Error(`经典标签栏未横贯窗口：${JSON.stringify(classicFact.tab)}`)
  if (!(classicFact.sidebarRadius > 0 && classicFact.editorRadius > 0 && classicFact.aiRadius > 0)) {
    throw new Error(`经典卡片模式三块未全部圆角：${JSON.stringify(classicFact)}`)
  }
  await shot('04-main-classic-rounded')

  await apply('紧凑 · 卡片')
  const compactFact = await layoutFacts()
  console.log('compact-fact', JSON.stringify(compactFact))
  if (!/editor-area/.test(compactFact.tabParent)) throw new Error(`紧凑标签栏不在编辑区：${compactFact.tabParent}`)
  if (!(compactFact.tab.x > compactFact.sidebar.x + compactFact.sidebar.w - 4)) throw new Error(`紧凑标签栏未收进编辑区：${JSON.stringify(compactFact)}`)
  if (!(compactFact.sidebarRadius > 0 && compactFact.editorRadius > 0 && compactFact.aiRadius > 0)) {
    throw new Error(`紧凑卡片模式三块未全部圆角：${JSON.stringify(compactFact)}`)
  }
  await shot('05-main-compact-rounded')

  await apply('经典 · 贴边')
  const classicFlat = await layoutFacts()
  console.log('classic-flat', JSON.stringify(classicFlat))
  if (classicFlat.sidebarRadius > 0) throw new Error(`经典贴边模式侧栏不应是圆角卡片：${classicFlat.sidebarRadius}`)
  await shot('06-main-classic-flat')
  await apply('紧凑 · 贴边')

  await ensureAiOpen()

  await page.locator('.ai-tool-btn[aria-label="AI 工作台"]').click()
  await page.waitForSelector('.ags', { timeout: 10000 })
  await sleep(600)

  const ags = page.locator('.ags')
  await ags.locator('.ags-tabs button', { hasText: '规则与记忆' }).click()
  await sleep(400)
  await shot('07-ai-rules-custom', ags)
  await ags.locator('.prompt-pane-switch button', { hasText: '内核默认' }).click()
  await page.waitForFunction(() => {
    const pre = document.querySelector('.prompt-reader')
    return pre && (pre.textContent || '').length > 100
  }, null, { timeout: 12000 })
  await sleep(250)
  await shot('08-ai-rules-default', ags)
  await ags.locator('.prompt-pane-switch button', { hasText: '工作区规则' }).click()
  await sleep(300)
  await shot('09-ai-rules-workspace', ags)
  await ags.locator('.context-subnav button', { hasText: '用户记忆' }).click()
  await sleep(350)
  await shot('10-ai-memory', ags)
  console.log('memoryInput', await page.evaluate(() => {
    const el = document.querySelector('.memory-inline-input input')
    const wrap = document.querySelector('.memory-inline-input')
    const label = document.querySelector('.memory-auto-card > label')
    const pick = (node) => {
      if (!node) return null
      const s = getComputedStyle(node)
      const r = node.getBoundingClientRect()
      return { w: Math.round(r.width), x: Math.round(r.x), flex: s.flex, width: s.width, justify: s.justifyContent }
    }
    return { input: pick(el), wrap: pick(wrap), label: pick(label) }
  }))
  await ags.locator('.context-subnav button', { hasText: '知识库' }).click()
  await sleep(250)
  await shot('11-ai-knowledge', ags)
  await ags.locator('.context-subnav button', { hasText: '运行规则' }).click()
  await ags.locator('.ags-tabs button', { hasText: '模型' }).click()
  await sleep(400)
  await shot('12-ai-model', ags)

  await ags.locator('.ags-tabs button', { hasText: '运行与权限' }).click()
  await ags.locator('.rt-subnav button', { hasText: '权限' }).click()
  await sleep(350)
  await shot('13-ai-permissions', ags)
  await ags.locator('.rt-subnav button', { hasText: '循环' }).click()
  await sleep(300)
  await shot('14-ai-loop', ags)
  await ags.locator('.rt-subnav button', { hasText: '子智能体' }).click()
  await sleep(300)
  await shot('15-ai-team', ags)

  await ags.locator('.ags-tabs button', { hasText: '模型' }).click()
  await ags.locator('.model-subnav button', { hasText: '供应商配置' }).click()
  await ags.locator('.provider-add').click()
  await sleep(400)
  await shot('16-ai-vendor-picker', ags)

  const metrics = await page.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) }
    }
    const app = document.querySelector('.app-container')
    return {
      appClass: app?.className,
      tabBar: pick('.tab-bar'),
      sidebar: pick('.sidebar'),
      shell: pick('.workspace-shell'),
      ai: pick('.ai-chat'),
      body: pick('.app-body'),
      promptCard: pick('.prompt-editor-card'),
      memoryLedger: pick('.memory-ledger-card')
    }
  })
  console.log('metrics', JSON.stringify(metrics, null, 2))
  fs.writeFileSync(path.join(outDir, 'metrics.json'), JSON.stringify(metrics, null, 2))
} finally {
  try {
    await browser?.close()
  } catch {}
  child.kill()
}
