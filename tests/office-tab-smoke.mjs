// Office 选项卡实机冒烟：Electron + CDP。
// 用法：先 npm run build，再 node tests/office-tab-smoke.mjs
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sample = process.env.MDPAD_OFFICE_SAMPLE ||
  'C:/Users/Lenovo/OneDrive/Desktop/嵌入式系统设计理论学校/锂电池状态监测与管理系统_方案设计报告.docx'
const port = 9227
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-office-tab-'))
const dataDir = path.join(tmp, 'data')
fs.mkdirSync(dataDir, { recursive: true })

if (!fs.existsSync(sample)) {
  console.log(`SKIP | 样本不存在：${sample}`)
  process.exit(0)
}

const child = spawn(process.env.MDPAD_APP_EXE || electronPath, process.env.MDPAD_APP_EXE ? [
  sample,
  `--remote-debugging-port=${port}`
] : [
  path.join(root, 'out', 'main', 'index.js'),
  sample,
  `--remote-debugging-port=${port}`
], {
  env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
  stdio: 'ignore'
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const checks = []
let browser

try {
  let up = false
  for (let i = 0; i < 80 && !up; i++) {
    await sleep(500)
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`)
      up = res.ok
    } catch {
      /* wait */
    }
  }
  if (!up) throw new Error('CDP 端口未就绪')

  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  const page = browser.contexts()[0].pages()[0]
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log(`CONSOLE_ERROR | ${msg.text()}`)
  })
  page.on('pageerror', (error) => console.log(`PAGE_ERROR | ${error.message}`))
  await page.waitForSelector('.title-bar', { timeout: 20_000 })
  await page.waitForTimeout(500)
  // 跳过启动品牌页，等真实工作区露出来
  await page.keyboard.press('Escape')
  await page.waitForSelector('.startup-splash', { state: 'detached', timeout: 10_000 }).catch(() => {})
  await page.waitForTimeout(300)
  // 首次启动的引导层会挡住界面；测试里直接点“开始使用”，失败则移除遮罩
  await page.evaluate(() => {
    const dialogs = [...document.querySelectorAll('.el-dialog')]
    const guide = dialogs.find((d) => d.textContent?.includes('开始使用 MdPad'))
    const button = [...(guide?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes('开始使用'))
    button?.click()
  })
  await page.waitForTimeout(500)
  await page.evaluate(() => {
    document.querySelectorAll('.el-overlay').forEach((el) => el.remove())
  })
  await page.waitForSelector('.office-pane', { timeout: 30_000 })

  const tabName = await page.locator('.tab-item.active .tab-name').innerText().catch(() => '')
  checks.push(['Office 文件进入选项卡', Boolean(tabName), tabName])

  const paneText = await page.locator('.office-pane').innerText()
  checks.push(['标签内显示版式或兼容预览', /版式预览|正在套用版式|兼容预览/.test(paneText), paneText.slice(0, 80)])

  await page.waitForSelector('.office-stage canvas', { timeout: 45_000 }).catch(async (error) => {
    const shot = path.join(root, 'tests', '.artifacts', 'office-tab-failure.png')
    fs.mkdirSync(path.dirname(shot), { recursive: true })
    await page.screenshot({ path: shot, fullPage: false }).catch(() => {})
    const text = await page.locator('.office-pane').innerText().catch(() => '')
    throw new Error(`${error.message}\nPANE: ${text.replace(/\n/g, ' / ')}`)
  })
  await page.waitForFunction(() => {
    const pane = document.querySelector('.office-pane')
    return Boolean(pane) && !pane.textContent?.includes('正在生成版式')
  }, null, { timeout: 45_000 }).catch(() => {})
  await page.waitForTimeout(1200)
  const canvasCount = await page.locator('.office-stage canvas').count()
  checks.push(['PDF 版式页已渲染', canvasCount > 0, `${canvasCount} 页`])

  const shot = path.join(root, 'tests', '.artifacts', 'office-tab-1.7.20.png')
  fs.mkdirSync(path.dirname(shot), { recursive: true })
  await page.screenshot({ path: shot, fullPage: false })

  // Office 组合键缩放：Ctrl / Shift + 滚轮，以指针为锚点，70–180 边界
  const zoomBefore = String(await page.locator('.office-zoom span').innerText())
  await page.locator('.office-stage').dispatchEvent('wheel', { deltaY: -120, ctrlKey: true, clientX: 400, clientY: 360 })
  await page.waitForTimeout(180)
  const zoomAfter = String(await page.locator('.office-zoom span').innerText())
  if (!/100%/.test(zoomBefore) || !/110%/.test(zoomAfter)) {
    throw new Error(`Ctrl+滚轮缩放=${zoomBefore} → ${zoomAfter}`)
  }
  await page.locator('.office-stage').dispatchEvent('wheel', { deltaY: 120, shiftKey: true, clientX: 400, clientY: 360 })
  await page.waitForTimeout(180)
  const zoomBack = String(await page.locator('.office-zoom span').innerText())
  checks.push(['Office 预览支持 Ctrl / Shift + 滚轮缩放', /100%/.test(zoomBack), `${zoomBefore} → ${zoomAfter} → ${zoomBack}`])

  // 权限菜单：打开 AI 面板，点权限 chip，检查命名与说明是否收敛
  if ((await page.locator('.ai-chat').count()) === 0) {
    await page.locator('.component-toggle').click()
    await page.waitForSelector('.ai-chat', { timeout: 10_000 })
  }
  await page.locator('.ai-perm > summary').click()
  await page.waitForSelector('.ai-perm-menu', { timeout: 5000 })
  const menuText = await page.locator('.ai-perm-menu').innerText()
  checks.push(['权限菜单不再出现“项目外专家审批”', !menuText.includes('项目外专家审批'), menuText.replace(/\n/g, ' / ').slice(0, 160)])
  checks.push(['权限菜单不再出现四作用域长解释', !menuText.includes('提示条上的四个作用域'), ''])
  const menuShot = path.join(root, 'tests', '.artifacts', 'perm-menu-compact-1.7.20.png')
  await page.screenshot({ path: menuShot, fullPage: false })

  for (const [name, ok, detail] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail ? ` | ${detail}` : ''}`)
  }
  process.exitCode = checks.every(([, ok]) => ok) ? 0 : 1
} catch (error) {
  console.log(`FAIL | 运行失败 | ${error.message}`)
  process.exitCode = 1
} finally {
  try { await browser?.close() } catch { /* noop */ }
  try { child.kill() } catch { /* noop */ }
}
