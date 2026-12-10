// 1.8 P3 CLI 主代理探针：真实 Electron UI 选中 CLI 专家并发一轮任务，验证 MCP 环境与结果事件。
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const installedExe = process.env.MDPAD_UI_EXE || ''
const outDir = path.join(root, 'tests', '.artifacts', installedExe ? '1.8-cli-main-installed' : '1.8-cli-main')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1.8-cli-main-'))
const dataDir = path.join(tmp, 'data')
fs.mkdirSync(dataDir, { recursive: true })
fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
  onboardingSeenVersion: version,
  startupAnimationEnabled: false,
  restoreLastSession: false,
  confirmOnClose: false,
  defaultViewMode: 'preview',
  theme: 'light'
}))
fs.writeFileSync(path.join(dataDir, 'agent.json'), JSON.stringify({
  workspaceRoot: root,
  dataDir: path.join(dataDir, 'agent-kernel'),
  allowWrite: false,
  allowShell: false,
  allowUi: false,
  accessMode: 'project',
  teamMembers: [{
    id: 'fake-cli',
    name: 'Fake CLI',
    role: '外部测试 CLI',
    runner: 'cli',
    enabled: true,
    mainAgentEligible: true,
    cliCommand: 'node',
    cliArgs: 'tests/.artifacts/cli-main/fake-cli.cjs {task}',
    cliTimeoutS: 30
  }]
}, null, 2))

let app
try {
  app = await electron.launch({
    ...(installedExe ? { executablePath: installedExe, args: [] } : { args: [path.join(root, 'out', 'main', 'index.js')] }),
    env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.waitForSelector('.title-bar', { timeout: 20000 })
  await sleep(1000)
  await page.screenshot({ path: path.join(outDir, '01-shell.png') })

  await page.evaluate(() => {
    window.__mdpadCliMainEvents = []
    window.mdpad.agent.onEvent((event) => window.__mdpadCliMainEvents.push(event))
  })

  // 真实 UI：打开 AI 悬浮面板，用 `/agent` 进入主代理选择器，确认 CLI 专家可选。
  await page.locator('.title-bar button[title="打开悬浮组件"]').click()
  await page.waitForSelector('.fp-body .ai-input', { timeout: 10000 })
  await page.locator('.fp-body .ai-input').fill('/agent')
  await page.locator('.fp-body .ai-input').press('Enter')
  await page.waitForSelector('.ai-cap-experts', { timeout: 10000 })
  const expertCards = await page.locator('.ai-cap-experts .ai-cap-card').allInnerTexts()
  const fakeCard = expertCards.find((text) => text.includes('Fake CLI'))
  if (!fakeCard) throw new Error(`专家选择器没有 Fake CLI：${expertCards.join(' | ')}`)
  await page.screenshot({ path: path.join(outDir, '02-expert-picker.png') })
  console.log(`PASS | 专家选择器可见 CLI：${fakeCard.replace(/\s+/g, ' ').slice(0, 120)}`)

  // 选 Fake CLI 作为本对话主代理，再发一轮任务；本轮必须真的走外部 CLI。
  await page.locator('.ai-cap-experts .ai-cap-card', { hasText: 'Fake CLI' }).click()
  await page.locator('.ai-cap-foot-acts button.is-primary').click()
  await sleep(300)
  await page.locator('.fp-body .ai-input').fill('请只回复 ok')
  await page.locator('.fp-body .ai-input').press('Enter')

  await page.waitForFunction(
    () => window.__mdpadCliMainEvents?.some((event) => event.event === 'result'),
    { timeout: 30000 }
  )
  const result = await page.evaluate(() => window.__mdpadCliMainEvents.find((event) => event.event === 'result'))
  if (!result) throw new Error('CLI main 没有返回 result 事件')
  if (result.ok !== true) throw new Error(`CLI main 失败：${result.error || result.final_text}`)
  const parsed = JSON.parse(result.final_text)
  if (!parsed.ok || !parsed.has_mcp_config || !parsed.has_task_file) {
    throw new Error(`CLI main 环境不完整：${result.final_text}`)
  }
  await sleep(400)
  await page.screenshot({ path: path.join(outDir, '03-run-result.png') })
  console.log(`PASS | UI 一轮任务 | ${result.final_text}`)
  console.log(`截图 ${outDir}`)
} finally {
  if (app) await app.close().catch(() => {})
  fs.rmSync(tmp, { recursive: true, force: true })
}
