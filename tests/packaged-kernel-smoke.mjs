// 安装包内核冒烟：直接用 release/win-unpacked 启动，确认 resources/agent-kernel 能被自动定位
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const exe = process.env.MDPAD_SMOKE_EXE || path.join(root, 'release', 'win-unpacked', 'MdPad.exe')
const PORT = 9233
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-pack-'))
const dataDir = path.join(tmp, 'data')
fs.mkdirSync(dataDir, { recursive: true })
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    onboardingSeenVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
    startupAnimationEnabled: false,
    restoreLastSession: false,
    confirmOnClose: false
  })
)

const child = spawn(exe, [`--remote-debugging-port=${PORT}`], {
  env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
  stdio: 'ignore'
})

let browser
try {
  let up = false
  for (let i = 0; i < 60 && !up; i += 1) {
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
  const result = await page.evaluate(async () => {
    const config = await window.mdpad.agent.getConfig()
    const appVersion = await window.mdpad.app.getVersion()
    const tools = await window.mdpad.agent.listTools()
    const toolNames = tools.map((tool) => tool.name).filter(Boolean)
    const probe = await window.mdpad.agent.probe()
    const run = await new Promise((resolve) => {
      let settled = false
      const done = (payload) => {
        if (settled) return
        settled = true
        resolve(payload)
      }
      const off = window.mdpad.agent.onExit((payload) => {
        off()
        done(payload)
      })
      window.mdpad.agent
        .start('用一句话确认当前工作区', undefined, null, null)
        .catch((error) => done({ reason: 'start_failed', message: String(error?.message || error) }))
      setTimeout(() => done({ reason: 'timeout' }), 45000)
    })
    return { kernelRoot: config.kernelRoot, appVersion, tools: toolNames, probe, run }
  })
  console.log(JSON.stringify(result, null, 2))
  if (result.appVersion !== JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version) {
    throw new Error(`安装包版本=${result.appVersion}`)
  }
  if (result.kernelRoot) throw new Error(`打包配置不应要求手工内核：${result.kernelRoot}`)
  if (result.tools.length < 5) throw new Error(`工具数量=${result.tools.length}`)
  for (const name of ['fs_read', 'fs_write', 'checklist_create', 'memory_search', 'ui_list_tabs']) {
    if (!result.tools.includes(name)) throw new Error(`缺少工具：${name}`)
  }
  if (!result.probe?.ok) throw new Error(`内核探测失败：${result.probe?.message}`)
  if (!String(result.probe.pythonVersion || '').startsWith('3.11.')) {
    throw new Error(`没有走内置 Python：${result.probe.pythonVersion}`)
  }
  if (result.run?.reason !== 'exit' || result.run?.code !== 0) {
    throw new Error(`演示运行失败：${JSON.stringify(result.run)}`)
  }
  console.log('PASS | 安装包内置内核与 Python：未配置路径仍能读工具、探测并完成一次发送')
} finally {
  try { browser?.close() } catch {}
  try { child.kill() } catch {}
  if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  await sleep(800)
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* Chromium 缓存句柄可能稍后才释放 */ }
}
