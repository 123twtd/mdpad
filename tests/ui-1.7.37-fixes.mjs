// 1.7.37 专项探针：HTML 预览刷新/点击护栏、选项卡总数口径、重启恢复最后对话
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'tests', '.artifacts', '1.7.37-fixes')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1.7.37-'))
const dataDir = path.join(tmp, 'data')
const workspaceDir = path.join(dataDir, 'agent-workspace', 'workspace')
const conversationsDir = path.join(dataDir, 'agent-workspace', 'conversations')
fs.mkdirSync(workspaceDir, { recursive: true })
fs.mkdirSync(conversationsDir, { recursive: true })

fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    onboardingSeenVersion: '1.7.41',
    startupAnimationEnabled: false,
    restoreLastSession: false,
    confirmOnClose: false,
    defaultViewMode: 'edit',
    theme: 'light',
    tabLayout: 'classic',
    workspaceSurface: 'flat',
    sidebarWidth: 340,
    sidebarModuleOrder: 'category-ai-history',
    sidebarModuleWeights: { category: 300, ai: 380, history: 320 },
    sidebarCategoryOpen: true,
    sidebarAiOpen: true,
    sidebarHistoryOpen: true
  })
)

const htmlPath = path.join(workspaceDir, 'preview-guard.html')
fs.writeFileSync(
  htmlPath,
  `<!doctype html><html><head><meta charset="utf-8"><style>
  body{font:14px/1.6 system-ui;padding:24px;background:#fafafa;color:#222}
  nav{display:flex;gap:10px;margin-bottom:18px} a{padding:6px 10px;border:1px solid #ddd;border-radius:8px;background:#fff;color:#2557a7}
  #target{padding:18px;border:1px solid #e5e5e5;border-radius:10px;background:#fff}
  </style></head><body>
  <nav><a id="bad" href="missing-page.html">点击会白屏的相对链接</a><a id="hash" href="#target">页内锚点</a></nav>
  <div id="target">预览仍然在这里</div>
  <script>document.getElementById('bad').addEventListener('click', function () { /* 故意不阻止默认导航 */ })</script>
  </body></html>`
)
const tabNames = [
  '第一个很长很长的选项卡文件.md',
  '第二个很长很长的选项卡文件.md',
  '第三个很长很长的选项卡文件.md',
  '第四个很长很长的选项卡文件.md',
  '第五个很长很长的选项卡文件.md',
  '第六个很长很长的选项卡文件.md',
  '第七个很长很长的选项卡文件.md',
  '第八个很长很长的选项卡文件.md',
  '第九个很长很长的选项卡文件.md',
  '第十个很长很长的选项卡文件.md'
]
for (const name of tabNames) {
  fs.writeFileSync(path.join(workspaceDir, name), `# ${name}\n\n用于选项卡计数。\n`)
}

const now = Date.now()
fs.writeFileSync(
  path.join(dataDir, 'agent-workspace', 'projects.json'),
  JSON.stringify({
    version: 1,
    projects: [
      {
        id: 'p-restore',
        name: '恢复测试项目',
        paths: [workspaceDir],
        archivedAt: null,
        categoryId: null,
        fileIndex: [],
        createdAt: now - 1000,
        updatedAt: now
      }
    ]
  })
)
const conversation = (id, title, text, promptTokens, updatedAt) => ({
  id,
  projectId: 'p-restore',
  title,
  createdAt: now - 10000,
  updatedAt,
  order: 0,
  turns: [
    { id: `${id}-u`, role: 'user', text: '问题', time: '20:00', status: 'done', activity: [], attachments: [] },
    {
      id: `${id}-a`,
      role: 'assistant',
      text,
      time: '20:01',
      status: 'done',
      activity: [],
      usage: { promptTokens, completionTokens: 100, cachedTokens: 0, cacheHitRate: 0 },
      contextTokens: promptTokens,
      contextLimit: 100000,
      contextBreakdown: { system: 1000, tools: 1000, conversation: promptTokens - 2000 }
    }
  ]
})
fs.writeFileSync(
  path.join(conversationsDir, 'old-chat.json'),
  JSON.stringify(conversation('old-chat', '旧对话', '这是旧对话的回答，不应在重启后自动恢复。', 10000, now - 5000))
)
fs.writeFileSync(
  path.join(conversationsDir, 'last-chat.json'),
  JSON.stringify(conversation('last-chat', '最后对话', '这是最后对话的回答，重启后应恢复 78% 上下文。', 50000, now))
)

let app
try {
  app = await electron.launch({
    args: [path.join(root, 'out', 'main', 'index.js')],
    env: { ...process.env, MDPAD_USER_DATA: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1000, height: 960 })
  await page.waitForSelector('.title-bar', { timeout: 20000 })
  await sleep(1200)
  await page.waitForSelector('.el-overlay-dialog', { timeout: 3000 }).catch(() => {})
  const startupDialog = (await page.locator('.el-overlay-dialog').first().isVisible().catch(() => false))
    ? await page.locator('.el-overlay-dialog').first().innerText().catch(() => '')
    : ''
  if (startupDialog || (await page.locator('.el-overlay-dialog').first().isVisible().catch(() => false))) {
    console.log('startup-dialog', startupDialog.replace(/\s+/g, ' ').slice(0, 300))
    await page.screenshot({ path: path.join(outDir, '00-startup-dialog.png') })
    const close = page.locator('.el-overlay-dialog .el-dialog__headerbtn').first()
    if (await close.count()) await close.click({ force: true })
    else await page.keyboard.press('Escape')
    await sleep(500)
  }

  // 打开 AI 面板与恢复测试项目，选中“最后对话”，确认上下文不是 0%
  await page.locator('.component-toggle').click()
  await page.locator('.ai-chat').waitFor({ state: 'visible', timeout: 8000 })
  await sleep(700)
  const projectRow = page.locator('.ai-group-row', { hasText: '恢复测试项目' }).first()
  if (await projectRow.count()) {
    await projectRow.click()
    await sleep(450)
  }
  const lastRow = page.locator('.ai-conv-row', { hasText: '最后对话' }).first()
  if (!(await lastRow.count())) throw new Error('没有找到最后对话')
  await lastRow.click()
  await sleep(700)
  const beforeMetrics = (await page.locator('.ai-head-metrics-context').innerText()).replace(/\s+/g, ' ').trim()
  const beforePercent = Number((beforeMetrics.match(/(\d+)%/) || [])[1] || 0)
  if (beforePercent <= 0) throw new Error(`选中最后对话后上下文=${beforeMetrics}`)
  await page.screenshot({ path: path.join(outDir, '01-context-before-reload.png') })

  // 重启（页面 reload）后应恢复最后对话，而不是回退到项目第一条
  await page.reload()
  await page.waitForSelector('.title-bar', { timeout: 20000 })
  await sleep(1500)
  if (!(await page.locator('.ai-chat').isVisible().catch(() => false))) {
    await page.locator('.component-toggle').click()
    await page.locator('.ai-chat').waitFor({ state: 'visible', timeout: 8000 })
    await sleep(700)
  }
  const activeRowText = await page.locator('.ai-conv-row.active').first().innerText().catch(() => '')
  if (!activeRowText.includes('最后对话')) throw new Error(`重启后活动对话=${activeRowText}`)
  const afterMetrics = (await page.locator('.ai-head-metrics-context').innerText()).replace(/\s+/g, ' ').trim()
  const afterPercent = Number((afterMetrics.match(/(\d+)%/) || [])[1] || 0)
  if (afterPercent <= 0 || afterPercent !== beforePercent) {
    throw new Error(`重启后上下文=${afterMetrics}（重启前 ${beforeMetrics}）`)
  }
  await page.screenshot({ path: path.join(outDir, '02-context-after-reload.png') })
  console.log('context-restore', JSON.stringify({ beforeMetrics, afterMetrics, activeRowText }))

  // 收起悬浮 AI 面板，避免它盖住右侧预览区；agent 事件订阅不依赖面板可见。
  const fpClose = page.locator('.floating-panel .fp-close').first()
  if (await fpClose.count()) await fpClose.click({ force: true })
  else if (await page.locator('.component-toggle').getAttribute('aria-pressed') === 'true') {
    await page.locator('.component-toggle').click({ force: true })
  }
  await sleep(500)

  // 通过 agent UI 动作打开 HTML，切到预览，验证刷新按钮与点击护栏
  const sendUiAction = async (id, action, args) => {
    await app.evaluate(
      ({ BrowserWindow }, payload) => {
        BrowserWindow.getAllWindows()[0].webContents.send('agent:event', payload)
      },
      { event: 'ui_action_request', id, conversationId: 'last-chat', action, arguments: args }
    )
  }
  await sendUiAction('open-html', 'ui_open_file', { path: htmlPath })
  await sleep(900)
  const tabCount = await page.locator('.tab-item').count()
  if (tabCount < 1) throw new Error('HTML 没有打开成选项卡')
  await page.keyboard.press('Control+2')
  await page.waitForSelector('.preview-html-frame iframe', { timeout: 8000 })
  await sleep(700)
  const refreshVisible = await page.locator('.preview-refresh').isVisible()
  if (!refreshVisible) throw new Error('HTML 预览没有刷新按钮')
  // 1.7.40 起默认执行脚本（allow-scripts 为跨源沙箱）；先关闭脚本，才能从宿主检查 iframe 内容。
  const scriptToggle = page.locator('.preview-script-toggle input')
  if (await scriptToggle.isChecked().catch(() => false)) {
    await scriptToggle.uncheck()
    await sleep(900)
  }
  await page.screenshot({ path: path.join(outDir, '03-html-preview-toolbar.png') })

  const frame = page.frameLocator('.preview-html-frame iframe')
  await frame.locator('#bad').click()
  await sleep(500)
  const guardState = await page.evaluate(() => {
    const f = document.querySelector('.preview-html-frame iframe')
    return {
      text: f?.contentDocument?.body?.innerText ?? '',
      href: f?.contentWindow?.location.href ?? '',
      notice: document.querySelector('.preview-copy-notice')?.textContent ?? ''
    }
  })
  if (!guardState.notice.includes('拦截') || !guardState.text.includes('预览仍然在这里')) {
    throw new Error(`点击相对链接后状态=${JSON.stringify(guardState)}`)
  }
  await page.screenshot({ path: path.join(outDir, '04-html-link-guard.png') })

  await page.locator('.preview-refresh').click()
  await sleep(600)
  const refreshNotice = (await page.locator('.preview-copy-notice').innerText()).trim()
  if (!refreshNotice.includes('已刷新')) throw new Error(`刷新提示=${refreshNotice}`)
  const afterRefreshText = await page.evaluate(() => document.querySelector('.preview-html-frame iframe')?.contentDocument?.body?.innerText ?? '')
  if (!afterRefreshText.includes('预览仍然在这里')) throw new Error('刷新后 iframe 内容丢失')

  // 脚本开启后仍不能把 iframe 导航走
  await page.locator('.preview-script-toggle input').check()
  await sleep(700)
  const frameScript = page.frameLocator('.preview-html-frame iframe')
  await frameScript.locator('#bad').click()
  await sleep(500)
  const scriptNotice = (await page.locator('.preview-copy-notice').innerText()).trim()
  const scriptText = await frameScript.locator('#target').innerText().catch(() => '')
  if (!scriptNotice.includes('拦截') || !scriptText.includes('预览仍然在这里')) {
    throw new Error(`脚本模式点击后状态=${JSON.stringify({ scriptNotice, scriptText })}`)
  }
  await page.screenshot({ path: path.join(outDir, '05-html-script-guard.png') })
  console.log('html-preview', JSON.stringify({ refreshVisible, guardState, scriptNotice, scriptText }))

  // 打开 10 个额外长文件名，ui_list_tabs 的 count 必须是 11，visibleCount 只表示横向可见
  for (const name of tabNames) {
    await sendUiAction(`open-${name}`, 'ui_open_file', { path: path.join(workspaceDir, name) })
    await sleep(180)
  }
  const totalTabs = await page.locator('.tab-item').count()
  const expectedTabs = tabNames.length + 1
  if (totalTabs !== expectedTabs) throw new Error(`打开后选项卡总数=${totalTabs}，应=${expectedTabs}`)

  await app.evaluate(({ ipcMain }) => {
    globalThis.__mdpadUiResults = []
    ipcMain.removeHandler('agent:ui-action-result')
    ipcMain.handle('agent:ui-action-result', (_event, conversationId, id, result) => {
      globalThis.__mdpadUiResults.push({ conversationId, id, result })
      return true
    })
  })
  await sendUiAction('list-tabs', 'ui_list_tabs', {})
  await sleep(700)
  const results = await app.evaluate(() => globalThis.__mdpadUiResults || [])
  const tabResult = results.map((entry) => entry.result).find((item) => item && String(item.content || '').includes('visibleCount'))
  if (!tabResult) throw new Error(`没有收到 ui_list_tabs 结果：${JSON.stringify(results).slice(0, 500)}`)
  const payload = JSON.parse(String(tabResult.content).slice(String(tabResult.content).indexOf('{')))
  if (payload.count !== expectedTabs || payload.openCount !== expectedTabs) {
    throw new Error(`选项卡总数口径错误=${JSON.stringify(payload)}`)
  }
  if (payload.visibleCount >= payload.count) {
    throw new Error(`visibleCount 没有体现横向裁剪=${JSON.stringify(payload)}`)
  }
  if (payload.inScopeCount !== expectedTabs) throw new Error(`inScopeCount 错误=${JSON.stringify(payload)}`)
  if (payload.returnedCount !== expectedTabs || payload.tabs.length !== expectedTabs) {
    throw new Error(`默认没有返回全部选项卡=${JSON.stringify(payload)}`)
  }
  if (!String(payload.note).includes('不能当总数')) throw new Error(`note 未纠正=${payload.note}`)
  await page.screenshot({ path: path.join(outDir, '06-tabs-count.png') })
  console.log('tabs', JSON.stringify({ totalTabs, count: payload.count, visibleCount: payload.visibleCount, inScopeCount: payload.inScopeCount, returnedCount: payload.returnedCount }))
  fs.writeFileSync(
    path.join(outDir, 'metrics.json'),
    JSON.stringify({ beforeMetrics, afterMetrics, activeRowText, totalTabs, payload }, null, 2)
  )
  console.log('probe ok', outDir)
} finally {
  try {
    await app?.close()
  } catch {}
}
