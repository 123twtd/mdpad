import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const PORT = 9225
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-title-'))
const dataDir = path.join(tmp, 'data')
fs.mkdirSync(dataDir, { recursive: true })
fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ onboardingSeenVersion: version, startupAnimationEnabled: false }))
const child = spawn(electronPath, [path.join(root, 'out', 'main', 'index.js'), `--remote-debugging-port=${PORT}`], {
  env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
  stdio: 'ignore'
})
let browser
try {
  for (let i = 0; i < 60; i++) {
    await sleep(400)
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break
    } catch {}
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
  const page = browser.contexts()[0].pages()[0]
  await page.waitForSelector('.title-bar')
  await sleep(800)
  console.log(await page.evaluate(() => ({
    brand: document.querySelector('.brand-copy')?.outerHTML,
    title: document.querySelector('.title-bar')?.innerText,
    scripts: [...document.scripts].map((s) => s.src)
  })))
} finally {
  try { await browser?.close() } catch {}
  child.kill()
}
