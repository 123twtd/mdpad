// 1.7.40 专项探针：HTML 预览默认执行脚本、手动关闭静态页、单次重建与加载反馈
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'tests', '.artifacts', '1.7.40-html-scripts')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1.7.40-'))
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
    defaultViewMode: 'preview',
    theme: 'dark',
    tabLayout: 'classic',
    workspaceSurface: 'flat',
    sidebarWidth: 300,
    sidebarModuleOrder: 'category-ai-history',
    sidebarModuleWeights: { category: 300, ai: 380, history: 320 },
    sidebarCategoryOpen: false,
    sidebarAiOpen: false,
    sidebarHistoryOpen: false
  })
)

const htmlPath = path.join(workspaceDir, 'canvas-script.html')
fs.writeFileSync(
  htmlPath,
  `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:#111;color:#eee;font:14px system-ui}
  canvas{display:block;width:100%;height:100%}
  #status{position:fixed;left:12px;top:12px;padding:6px 10px;background:#000b;border-radius:6px}
  </style></head><body>
  <canvas id="c"></canvas><div id="status">脚本未执行</div>
  <script>
  function draw(){
    const c=document.getElementById('c');
    const r=c.getBoundingClientRect();
    const dpr=window.devicePixelRatio||1;
    c.width=Math.max(1,Math.round(r.width*dpr));
    c.height=Math.max(1,Math.round(r.height*dpr));
    const ctx=c.getContext('2d');
    ctx.fillStyle='#123456';ctx.fillRect(0,0,c.width,c.height);
    ctx.fillStyle='#ffcc00';ctx.fillRect(12,12,Math.max(20,c.width/8),Math.max(20,c.height/8));
    document.getElementById('status').textContent=c.width+'x'+c.height+'|painted';
  }
  window.addEventListener('resize',draw);
  draw();setTimeout(draw,80);
  </script></body></html>`
)

let app
try {
  const installedExe = process.env.MDPAD_TEST_EXE
  app = await electron.launch({
    ...(installedExe ? { executablePath: installedExe, args: [] } : { args: [path.join(root, 'out', 'main', 'index.js')] }),
    env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1200, height: 820 })
  await page.waitForSelector('.title-bar', { timeout: 20000 })
  await sleep(1000)
  const overlayClose = page.locator('.el-overlay-dialog .el-dialog__headerbtn').first()
  if (await overlayClose.count()) await overlayClose.click({ force: true }).catch(() => {})
  await page.keyboard.press('Escape')
  await sleep(250)

  await app.evaluate(
    ({ BrowserWindow }, payload) => {
      BrowserWindow.getAllWindows()[0].webContents.send('agent:event', payload)
    },
    { event: 'ui_action_request', id: 'open-canvas', conversationId: 'probe', action: 'ui_open_file', arguments: { path: htmlPath } }
  )
  await sleep(900)
  await page.keyboard.press('Control+2')
  await page.waitForSelector('.preview-html-frame iframe', { timeout: 8000 })
  await sleep(500)

  const frame = () => page.frames().find((item) => item !== page.mainFrame() && item.url().startsWith('about:srcdoc'))
  const readFrame = async () => {
    const target = frame()
    if (!target) return null
    return target.evaluate(() => ({
      status: document.querySelector('#status')?.textContent ?? '',
      width: document.querySelector('canvas')?.width ?? 0,
      height: document.querySelector('canvas')?.height ?? 0
    })).catch(() => null)
  }
  const waitFrame = async (predicate, label) => {
    for (let i = 0; i < 50; i++) {
      const state = await readFrame()
      if (state && predicate(state)) return state
      await sleep(100)
    }
    throw new Error(`等待 ${label} 超时`)
  }

  // 默认必须是脚本开启，打开即绘制，不需要用户先找勾选框。
  const initialCheckbox = await page.locator('.preview-script-toggle input').isChecked()
  if (!initialCheckbox) throw new Error('默认没有勾选执行脚本')
  const initial = await waitFrame((state) => state.status.includes('|painted'), '默认脚本绘制')
  if (initial.width < 100 || initial.height < 100) throw new Error(`默认画布=${JSON.stringify(initial)}`)
  await page.screenshot({ path: path.join(outDir, '01-default-scripts.png') })

  // 开始观察加载提示与 iframe 重建次数（从初始 iframe 之后算起）。
  await page.evaluate(() => {
    const host = document.querySelector('.preview-html-frame')
    if (!host) throw new Error('没有预览容器')
    window.__mdpadLoadingSeen = false
    window.__mdpadIframeAdds = 0
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLIFrameElement) window.__mdpadIframeAdds += 1
        }
      }
      if (host.querySelector('.preview-html-loading')) window.__mdpadLoadingSeen = true
    }).observe(host, { childList: true, subtree: true })
  })

  // 取消勾选：应回到静态页，且过程中有加载提示。
  await page.locator('.preview-script-toggle input').uncheck()
  await page.waitForFunction(() => window.__mdpadLoadingSeen === true, { timeout: 2000 })
  const offAgain = await waitFrame((state) => state.status === '脚本未执行', '关闭脚本后的静态页')
  const offLoadingSeen = await page.evaluate(() => window.__mdpadLoadingSeen === true)
  const offAdds = await page.evaluate(() => window.__mdpadIframeAdds)
  await page.screenshot({ path: path.join(outDir, '02-scripts-off.png') })
  await page.evaluate(() => {
    window.__mdpadLoadingSeen = false
    window.__mdpadIframeAdds = 0
  })

  // 再勾选：应从静态页恢复绘制，而且只重建一个 iframe。
  await page.locator('.preview-script-toggle input').check()
  await page.waitForFunction(() => window.__mdpadLoadingSeen === true, { timeout: 2000 })
  const after = await waitFrame((state) => state.status.includes('|painted'), '重新开启脚本后的绘制')
  if (after.width < 100 || after.height < 100) throw new Error(`重新开启画布=${JSON.stringify(after)}`)
  const onLoadingSeen = await page.evaluate(() => window.__mdpadLoadingSeen === true)
  const onAdds = await page.evaluate(() => window.__mdpadIframeAdds)
  if (onAdds !== 1) throw new Error(`重新开启脚本重建了 ${onAdds} 个 iframe`)
  await page.waitForSelector('.preview-html-loading', { state: 'hidden', timeout: 5000 }).catch(() => {})
  await page.screenshot({ path: path.join(outDir, '03-scripts-on-again.png') })

  console.log(
    'html-scripts',
    JSON.stringify({ initialCheckbox, initial, offAgain, after, offLoadingSeen, offAdds, onLoadingSeen, onAdds })
  )
  fs.writeFileSync(
    path.join(outDir, 'metrics.json'),
    JSON.stringify({ initialCheckbox, initial, offAgain, after, offLoadingSeen, offAdds, onLoadingSeen, onAdds }, null, 2)
  )
  console.log('probe ok', outDir)
} finally {
  try {
    await app?.close()
  } catch {}
}
