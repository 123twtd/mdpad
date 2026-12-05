// MdPad 1.7.25 定向探针：分类外部写入刷新、权限浮层边界、窄面板无横向溢出。
// 用法：npm run build 后 node tests/ui-1.7.25-probe.mjs
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const PORT = 9228
const results = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function check(name, fn) {
  try {
    results.push({ name, ok: true, detail: (await fn()) ?? '' })
  } catch (error) {
    results.push({ name, ok: false, detail: String(error?.message ?? error).slice(0, 240) })
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1725-'))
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
    sidebarVisible: true
  })
)
fs.writeFileSync(path.join(dataDir, 'categories.json'), JSON.stringify({ roots: [{ id: 'seed', name: '初始分类', children: [], filePaths: [] }] }))

const child = spawn(electronPath, [path.join(root, 'out', 'main', 'index.js'), `--remote-debugging-port=${PORT}`], {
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
  await sleep(1200)

  await check('分类：外部进程改写 categories.json 后侧栏自动刷新', async () => {
    await page.waitForSelector('.category-tree', { timeout: 10000 })
    if (!(await page.locator('.cat-name', { hasText: '初始分类' }).count())) throw new Error('初始分类未渲染')
    fs.writeFileSync(
      path.join(dataDir, 'categories.json'),
      JSON.stringify({
        roots: [
          { id: 'seed', name: '初始分类', children: [], filePaths: [] },
          { id: 'external', name: 'AI 新建分类', children: [], filePaths: [] }
        ]
      })
    )
    await page.waitForSelector('.cat-name:has-text("AI 新建分类")', { timeout: 8000 })
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'category-auto-refresh-1.7.25.png') })

    // 本进程刚保存后立刻外部写入：不能落进旧的 900ms 静默窗被吞掉。
    await page.evaluate(async () => {
      const data = await window.mdpad.category.load()
      await window.mdpad.category.save({
        roots: [...data.roots, { id: 'self-save', name: '本进程保存', children: [], filePaths: [] }]
      })
    })
    fs.writeFileSync(
      path.join(dataDir, 'categories.json'),
      JSON.stringify({
        roots: [
          { id: 'seed', name: '初始分类', children: [], filePaths: [] },
          { id: 'external', name: 'AI 新建分类', children: [], filePaths: [] },
          { id: 'self-save', name: '本进程保存', children: [], filePaths: [] },
          { id: 'after-save', name: '紧随外部写入', children: [], filePaths: [] }
        ]
      })
    )
    await page.waitForSelector('.cat-name:has-text("紧随外部写入")', { timeout: 8000 })
    return '外部写入后 8s 内出现新分类；本进程保存后的外部写入未被静默窗吞掉'
  })

  await check('权限入口：窄面板仍存在，浮层四边不越界且无横向滚动条', async () => {
    await page.locator('.component-toggle').click()
    await page.waitForSelector('.ai-chat', { timeout: 10000 })
    await sleep(400)
    const summary = page.locator('.ai-perm > summary')
    if (!(await summary.count())) throw new Error('权限入口缺失')
    await page.locator('.floating-panel').first().screenshot({
      path: path.join(root, 'tests', '.artifacts', 'floating-panel-1.7.25.png'),
      timeout: 5000
    })

    // 把窗口压到 900px 宽，同时把悬浮面板拖到 380px，模拟用户截图中的窄面板。
    await page.evaluate(() => window.resizeTo(900, 760))
    await sleep(600)
    const panel = page.locator('.floating-panel').first()
    const box = await panel.boundingBox()
    if (!box) throw new Error('AI 面板不可见')
    const handle = page.locator('.fp-resize-w')
    const hb = await handle.boundingBox()
    if (!hb) throw new Error('左边缘拖拽柄缺失')
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
    await page.mouse.down()
    await page.mouse.move(hb.x + hb.width / 2 + 260, hb.y + hb.height / 2, { steps: 8 })
    await page.mouse.up()
    await sleep(350)

    await summary.click()
    const menu = page.locator('.ai-perm-menu.is-floating')
    await menu.waitFor({ timeout: 5000 })
    const rect = await menu.boundingBox()
    const viewport = page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })))
    if (!rect) throw new Error('权限浮层不可见')
    if (rect.x < 8 || rect.y < 8 || rect.x + rect.width > viewport.width - 8 || rect.y + rect.height > viewport.height - 8) {
      throw new Error(`浮层越界 ${JSON.stringify({ rect, viewport })}`)
    }
    const overflow = await page.locator('.ai-log').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
    if (overflow.scroll > overflow.client + 1) throw new Error(`消息区横向溢出 ${JSON.stringify(overflow)}`)
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'perm-floating-narrow-1.7.25.png') })
    await menu.screenshot({
      path: path.join(root, 'tests', '.artifacts', 'perm-floating-menu-1.7.25.png'),
      timeout: 5000
    })

    await page.mouse.click(20, 300)
    await page.waitForFunction(() => !document.querySelector('.ai-perm-menu.is-floating'), null, { timeout: 3000 })
    return `浮层 ${Math.round(rect.width)}×${Math.round(rect.height)} @ ${Math.round(rect.x)},${Math.round(rect.y)}；消息区无横向溢出`
  })

  await check('三栏宽度：停靠后关侧栏，AI 按可用宽度放大；再开侧栏回落', async () => {
    const panel = page.locator('.floating-panel').first()
    const head = page.locator('.fp-header')
    const shell = await page.locator('.workspace-shell').boundingBox()
    const hb = await head.boundingBox()
    if (!shell || !hb) throw new Error('无法取得停靠坐标')
    await page.mouse.move(hb.x + 100, hb.y + 20)
    await page.mouse.down()
    await page.mouse.move(shell.x + shell.width - 4, hb.y + 20, { steps: 12 })
    await page.mouse.up()
    await page.waitForSelector('.ai-chat.is-docked', { timeout: 6000 })
    await sleep(500)
    const threeCol = await panel.evaluate((el) => el.getBoundingClientRect().width)

    await page.locator('.sidebar-toggle').click()
    await page.waitForFunction(() => !document.querySelector('.sidebar'), null, { timeout: 5000 }).catch(() => {})
    await sleep(900)
    const twoCol = await panel.evaluate((el) => el.getBoundingClientRect().width)
    if (twoCol <= threeCol + 20) throw new Error(`关侧栏后 AI 未放大：${threeCol} → ${twoCol}`)
    const saved = await page.evaluate(async () => {
      const panels = (await window.mdpad.settings.get()).floatingPanels
      return panels.find((item) => item.docked)?.width || 0
    })
    if (Math.abs(saved - twoCol) > 4) {
      throw new Error(`放大后未落盘：${twoCol} / ${saved}`)
    }
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'dock-two-column-1.7.25.png') })

    await page.locator('.sidebar-toggle').click()
    await sleep(900)
    const restored = await panel.evaluate((el) => el.getBoundingClientRect().width)
    if (restored > twoCol - 20) throw new Error(`重新开侧栏后 AI 未回落：${twoCol} → ${restored}`)
    return `三栏 ${Math.round(threeCol)} → 双栏 ${Math.round(twoCol)} → 三栏 ${Math.round(restored)}`
  })
} catch (error) {
  results.push({ name: '探针执行', ok: false, detail: String(error?.message ?? error).slice(0, 300) })
} finally {
  try {
    await browser?.close()
  } catch {}
  try {
    child.kill()
  } catch {}
  await sleep(1000)
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 })
  } catch {}
}

let fail = 0
for (const result of results) {
  if (!result.ok) fail++
  console.log(`${result.ok ? 'PASS' : 'FAIL'} | ${result.name}${result.detail ? ' | ' + result.detail : ''}`)
}
console.log(`\n1.7.25 定向探针: ${results.length - fail}/${results.length} 通过`)
process.exit(fail ? 1 : 0)
