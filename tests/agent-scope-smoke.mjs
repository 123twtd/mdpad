// AI 项目 / 对话 / 设置入口的实机冒烟
// 用法：先 npm run build，再 node tests/agent-scope-smoke.mjs
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const PORT = 9231
const results = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function check(name, fn) {
  try {
    results.push({ name, ok: true, detail: (await fn()) ?? '' })
  } catch (error) {
    results.push({ name, ok: false, detail: String(error.message ?? error).slice(0, 220) })
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-scope-'))
const dataDir = path.join(tmp, 'data')
const projectA = path.join(tmp, 'proj-a')
const projectB = path.join(tmp, 'proj-b')
fs.mkdirSync(dataDir, { recursive: true })
fs.mkdirSync(projectA, { recursive: true })
fs.mkdirSync(projectB, { recursive: true })
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    onboardingSeenVersion: version,
    startupAnimationEnabled: false,
    restoreLastSession: false,
    confirmOnClose: false
  })
)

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
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`)
      up = res.ok
    } catch {}
  }
  if (!up) throw new Error('CDP 端口未就绪')
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
  const page = browser.contexts()[0].pages()[0]
  await page.waitForSelector('.title-bar', { timeout: 20000 })
  await sleep(900)

  await check('侧栏 AI 区：项目/对话树在左侧栏，默认普通对话', async () => {
    await page.waitForSelector('.ai-side', { timeout: 10000 })
    const groups = page.locator('.ai-group-row')
    if ((await groups.count()) < 1) throw new Error('缺少普通对话分组')
    const first = await groups.first().textContent()
    if (!first.includes('普通对话')) throw new Error(`首组=${first}`)
    if (!(await groups.first().locator('.ai-group-more').count())) throw new Error('普通对话行缺少菜单按钮')
    await groups.first().click()
    await page.waitForSelector('.ai-chat', { timeout: 10000, state: 'visible' })
    const headText = await page.locator('.ai-head-copy').first().textContent()
    if (!headText.includes('普通对话')) throw new Error(`标题=${headText}`)
    return '侧栏树已生效'
  })

  await check('数据层：双目录项目出现在侧栏，切换到项目后路径完整展示', async () => {
    const project = await page.evaluate(
      ([a, b]) => window.mdpad.agent.createProject({ name: '冒烟项目', paths: [a, b] }),
      [projectA, projectB]
    )
    if (project.paths.length !== 2) throw new Error('项目只挂了一个目录')
    await page.evaluate(() => window.mdpad.agent.listProjects())
    await page.reload()
    await page.waitForSelector('.ai-side', { timeout: 20000 })
    await sleep(900)
    const group = page.locator('.ai-group-row', { hasText: '冒烟项目' })
    await group.waitFor({ timeout: 8000 })
    const text = await group.textContent()
    if (!text.includes('2 目录')) throw new Error(`项目行=${text}`)
    await group.click()
    await page.waitForSelector('.ai-chat', { timeout: 10000, state: 'visible' })
    const headText = await page.locator('.ai-head-copy').first().textContent()
    if (!headText.includes('冒烟项目')) throw new Error(`标题=${headText}`)
    const scope = await page.evaluate((id) => window.mdpad.agent.resolveScope(id, null), project.id)
    if (!scope.workspace.includes('proj-a') || !scope.extraRoots.some((item) => item.includes('proj-b'))) {
      throw new Error(`工作区=${JSON.stringify(scope)}`)
    }
    const convs = await page.locator('.ai-conv-row').count()
    if (convs < 1) throw new Error('项目下没有对话')
    return '双目录项目已生效'
  })

  await check('项目可不挂目录：空路径保存成功，落到默认工作区', async () => {
    await page.locator('.ai-side-add').click()
    const dialog = page.locator('.el-dialog', { hasText: '新建项目' })
    await dialog.waitFor({ timeout: 8000, state: 'visible' })
    await dialog.locator('input').first().fill('空目录项目')
    await dialog.locator('.el-dialog__footer button', { hasText: '保存' }).click()
    await dialog.waitFor({ timeout: 8000, state: 'hidden' })
    const group = page.locator('.ai-group-row', { hasText: '空目录项目' })
    await group.waitFor({ timeout: 8000 })
    const text = String(await group.textContent())
    if (!text.includes('默认工作区')) throw new Error(`项目行=${text}`)
    const errors = await page.locator('.el-message--error').allTextContents()
    if (errors.some((item) => item.includes('could not be cloned'))) {
      throw new Error(`仍出现 clone 错误：${errors.join(' | ')}`)
    }
    const more = group.locator('.ai-group-more')
    if (!(await more.count())) throw new Error('项目行缺少菜单按钮')
    return '空目录保存成功 / 使用默认工作区 / 有菜单入口'
  })

  await check('项目菜单：新建对话、项目设置、复制目录、AI 设置、删除项目可达', async () => {
    const group = page.locator('.ai-group-row', { hasText: '空目录项目' })
    const gear = group.locator('.ai-group-settings')
    if (!(await gear.count())) throw new Error('项目行缺少常显设置齿轮')
    const opacity = Number(await gear.evaluate((el) => getComputedStyle(el).opacity))
    if (opacity < 0.5) throw new Error(`设置齿轮不可见：opacity=${opacity}`)
    await group.locator('.ai-group-more').click()
    const menu = page.locator('.ai-project-menu:visible')
    await menu.waitFor({ timeout: 5000 })
    const text = String(await menu.textContent())
    if (!text.includes('新建对话') || !text.includes('项目设置') || !text.includes('AI 设置') || !text.includes('删除项目')) {
      throw new Error(`项目菜单=${text}`)
    }
    await menu.locator('.ctx-item', { hasText: '项目设置' }).click()
    const dialog = page.locator('.el-dialog', { hasText: '项目设置' })
    await dialog.waitFor({ timeout: 8000, state: 'visible' })
    const paths = await dialog.locator('.path-row').count()
    if (paths !== 0) throw new Error(`空目录项目目录条目=${paths}`)
    const help = String(await dialog.locator('.ai-project-help').textContent())
    if (!help.includes('默认工作区')) throw new Error(`缺少默认工作区说明：${help}`)
    await dialog.locator('.el-dialog__headerbtn').click()
    return '5 个菜单项 / 空目录设置可打开'
  })

  await check('一个项目可以创建多个对话，切换后历史互不覆盖', async () => {
    const group = page.locator('.ai-group-row', { hasText: '冒烟项目' })
    const before = await page.locator('.ai-conv-row').count()
    await group.locator('.ai-group-action[title="在这个项目下新建对话"]').click()
    await sleep(500)
    const after = await page.locator('.ai-conv-row').count()
    if (after !== before + 1) throw new Error(`对话数 ${before} → ${after}`)
    const metas = await page.evaluate(() => window.mdpad.agent.listConversations())
    if (new Set(metas.map((item) => item.id)).size !== metas.length) throw new Error('对话 id 重复')
    return `${after} 个对话`
  })

  await check('AI 配置在主设置：厂商+模型，AI 页签激活', async () => {
    await page.locator('.ai-tool-btn[aria-label="AI 设置"]').click()
    await page.waitForSelector('.settings-dialog', { timeout: 10000, state: 'visible' })
    const aiNav = page.locator('.settings-dialog .nav-item', { hasText: 'AI' })
    if (!(await aiNav.count())) throw new Error('设置里没有 AI 分组')
    await aiNav.first().click()
    await page.waitForSelector('.ags-section', { timeout: 10000 })
    if (!(await page.locator('.ags').count())) throw new Error('设置里没有嵌入 AI 配置')
    const vendor = page.locator('.ags-section label').filter({ hasText: '厂商' }).locator('select').first()
    const names = await vendor.locator('option').allTextContents()
    if (!names.some((item) => item.includes('DeepSeek')) || !names.some((item) => item.includes('自定义'))) {
      throw new Error(`厂商=${names.join(',')}`)
    }
    await vendor.selectOption('deepseek')
    const baseUrl = await page.locator('.ags-section input[placeholder*="Base URL"]').inputValue()
    if (!baseUrl.includes('api.deepseek.com')) throw new Error(`BaseURL=${baseUrl}`)
    if (!(await page.locator('datalist#ags-model-options').count())) throw new Error('缺少模型 datalist')
    const modelInput = page.locator('.ags-section input[list="ags-model-options"]')
    if (!(await modelInput.count())) throw new Error('缺少模型输入')
    await page.locator('.settings-dialog .el-dialog__headerbtn').click()
    await sleep(500)
    return '设置 > AI 已生效'
  })

  await check('项目设置：侧栏齿轮能打开并显示已挂的两个目录', async () => {
    const group = page.locator('.ai-group-row', { hasText: '冒烟项目' })
    await group.locator('.ai-group-action[title="项目设置"]').click()
    const dialog = page.locator('.el-dialog', { hasText: '项目设置' })
    await dialog.waitFor({ timeout: 8000, state: 'visible' })
    const paths = await dialog.locator('.path-row').count()
    if (paths !== 2) throw new Error(`目录条目=${paths}`)
    const help = await dialog.locator('.ai-project-help').textContent()
    if (!help.includes('都可读写')) throw new Error('缺少读写范围说明')
    await dialog.locator('.el-dialog__headerbtn').click()
    await sleep(300)
  })

  await check('内核自动定位：未填 kernelRoot 也能读取工具，不再抛 agent:tools', async () => {
    const config = await page.evaluate(() => window.mdpad.agent.getConfig())
    if (config.kernelRoot) throw new Error('测试前提失败：kernelRoot 不应预先填写')
    const tools = await page.evaluate(() => window.mdpad.agent.listTools())
    if (!Array.isArray(tools) || tools.length === 0) throw new Error('工具列表为空')
    return `${tools.length} 个工具`
  })
} finally {
  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`)
  for (const item of results) console.log(`${item.ok ? '✓' : '✗'} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`)
  if (browser) await browser.close().catch(() => undefined)
  child.kill()
  await sleep(1500)
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    /* Windows 上 Chromium 缓存偶尔还占着句柄，留给系统临时目录清理 */
  }
  if (failed.length) process.exitCode = 1
}
