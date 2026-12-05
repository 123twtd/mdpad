// 1.7.30 模型发现多选与启用分层探针：/models 结果先进入发现面板，不自动写配置
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const PORT = Number(process.env.MDPAD_DEBUG_PORT || 9226)
const exe = process.env.MDPAD_EXE || ''
const outDir = process.env.MDPAD_ARTIFACT_DIR
  ? path.resolve(process.env.MDPAD_ARTIFACT_DIR)
  : path.join(root, 'tests', '.artifacts', '1.7.30')
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const modelServer = http.createServer((req, res) => {
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      data: [
        { id: 'model-alpha', input_modalities: ['text', 'image'] },
        { id: 'model-beta', input_modalities: ['text'] }
      ]
    }))
    return
  }
  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: 'not found' }))
})
await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve))
const modelPort = modelServer.address().port

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1730-model-'))
const dataDir = path.join(tmp, 'data')
fs.mkdirSync(dataDir, { recursive: true })
fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
  onboardingSeenVersion: version,
  startupAnimationEnabled: false,
  restoreLastSession: false,
  confirmOnClose: false,
  defaultViewMode: 'edit',
  theme: 'light'
}))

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
    try { up = (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok } catch {}
  }
  if (!up) throw new Error('CDP 端口未就绪')
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
  const page = browser.contexts()[0].pages()[0]
  await page.waitForSelector('.title-bar', { timeout: 20000 })
  await sleep(900)

  if (!(await page.locator('.ai-chat').count())) {
    await page.locator('.component-toggle').click()
    await page.waitForSelector('.ai-chat', { timeout: 8000 })
    await sleep(500)
  }
  await page.locator('.ai-tool-btn[aria-label="AI 工作台"]').click()
  await page.waitForSelector('.ags', { timeout: 10000 })
  await sleep(500)
  const ags = page.locator('.ags')

  await ags.locator('.provider-add').click()
  await ags.locator('.vendor-card', { hasText: '自定义' }).first().click()
  await sleep(300)
  await ags.locator('input[placeholder*="Base URL"]').fill(`http://127.0.0.1:${modelPort}/v1`)
  await ags.locator('input[type="password"]').fill('test-key')
  await ags.locator('button', { hasText: '获取模型列表' }).click()
  await ags.locator('.model-discovery').waitFor({ state: 'visible', timeout: 12000 })
  await sleep(250)

  const before = await ags.locator('.model-config-row').count()
  if (before !== 0) throw new Error(`拉取后自动写入配置 ${before} 条，应等待多选`)

  await ags.locator('.model-discovery-item', { hasText: 'model-alpha' }).click()
  await ags.locator('.model-discovery-item', { hasText: 'model-beta' }).click()
  const selectedText = await ags.locator('.model-discovery-foot > span').textContent()
  if (!String(selectedText).includes('已选 2 个')) throw new Error(`多选计数=${selectedText}`)
  await ags.screenshot({ path: path.join(outDir, '13-model-discovery.png') })
  await ags.locator('.model-discovery-foot button', { hasText: '加入配置' }).click()
  await sleep(350)

  const rows = await ags.locator('.model-config-row').allTextContents()
  if (rows.length !== 2 || !rows.join(' ').includes('model-alpha') || !rows.join(' ').includes('model-beta')) {
    throw new Error(`加入配置结果=${JSON.stringify(rows)}`)
  }
  await ags.screenshot({ path: path.join(outDir, '14-model-configured.png') })

  const text = await ags.evaluate((el) => el.textContent || '')
  if (text.includes('当前使用')) throw new Error('仍存在“当前使用”徽标')
  if (/\d+\s*个模型/.test(text)) throw new Error('仍存在模型数量提示')

  await ags.locator('.model-subnav button', { hasText: '模型启用' }).click()
  await sleep(300)
  const enableRows = await ags.locator('.model-matrix-row').count()
  if (enableRows !== 2) throw new Error(`启用页模型行=${enableRows}`)
  await ags.screenshot({ path: path.join(outDir, '15-model-enable.png') })

  await ags.locator('.model-matrix-row', { hasText: 'model-beta' }).locator('.model-matrix-switch').click()
  await sleep(200)
  const betaOn = await ags.locator('.model-matrix-row', { hasText: 'model-beta' }).locator('input[type="checkbox"]').isChecked()
  if (betaOn) throw new Error('model-beta 未关闭')
  console.log('PASS discovery=2 configured=2 enableRows=2 betaOff=true')
} finally {
  try { await browser?.close() } catch {}
  child.kill()
  modelServer.close()
}
