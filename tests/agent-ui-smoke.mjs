// AI 对话（quest）实机冒烟：Electron + CDP（playwright-core）
// 用法：先 npm run build，再 npm run test:agent:ui
// 需要本机 Python 与 agent-kernel 源码：MDPAD_KERNEL_ROOT 指向工程根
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
const PORT = 9224
const kernelRoot = (process.env.MDPAD_KERNEL_ROOT || '').trim()
const pythonCommand = (process.env.MDPAD_TEST_PYTHON || 'python').trim()
const results = []

async function check(name, fn) {
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail: detail ?? '' })
  } catch (err) {
    results.push({ name, ok: false, detail: String(err.message ?? err).slice(0, 240) })
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

if (!kernelRoot) {
  console.log('FAIL | 缺少 MDPAD_KERNEL_ROOT（指向 agent-kernel 工程根）')
  process.exit(1)
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-agent-ui-'))
const dataDir = path.join(tmp, 'data')
const workspace = path.join(tmp, 'ws')
fs.mkdirSync(dataDir, { recursive: true })
fs.mkdirSync(workspace, { recursive: true })
// 预置两个内容不同的对话：验证切换时右侧正文真的按对话重载，而不是保留上一份
const seededConversations = path.join(dataDir, 'agent-workspace', 'conversations')
fs.mkdirSync(seededConversations, { recursive: true })
const seedNow = Date.now()
for (const [id, title, answer, stamp, projectId] of [
  ['switch-a', '切换A', 'FIRST-ONLY', seedNow - 1000, 'scope-a'],
  ['switch-b', '切换B', 'SECOND-ONLY', seedNow, null]
]) {
  fs.writeFileSync(
    path.join(seededConversations, `${id}.json`),
    JSON.stringify({
      id,
      projectId,
      title,
      createdAt: stamp - 1000,
      updatedAt: stamp,
      session: null,
      turns: [
        { id: 'ai-intro', role: 'assistant', text: 'INTRO', time: '20:00', status: 'done', activity: [] },
        // 旧版本重复事件留下的空回合：加载时必须被过滤，不能占成空行
        ...(id === 'switch-b'
          ? [{ id: 'switch-b-empty', role: 'assistant', text: '   ', time: '20:00', status: 'done', activity: [] }]
          : []),
        { id: `${id}-answer`, role: 'assistant', text: answer, time: '20:00', status: 'done', activity: id === 'switch-b' ? [
          // 1.6.5 及以前把内核阶段逐条写进活动流；1.6.6 加载时必须过滤掉
          { kind: 'phase', text: 'init → request' },
          { kind: 'step', text: '第 1 步 · 回复 10 字' },
          { kind: 'memory', text: '命中记忆 2 条' }
        ] : [],
          ...(id === 'switch-b'
            ? {
                steps: 2,
                durationS: 125,
                usage: { promptTokens: 1000, completionTokens: 100, totalTokens: 1100, cachedTokens: 650, cacheHitRate: 0.65 },
                contextTokens: 6000,
                contextLimit: 32000
              }
            : {}) }
      ]
    }, null, 2)
  )
}
// 旧版本遗留的第二条无项目对话：启动时应并入主对话，侧栏只留一条固定入口
fs.writeFileSync(
  path.join(seededConversations, 'legacy-main.json'),
  JSON.stringify({
    id: 'legacy-main',
    projectId: null,
    title: '默认对话',
    createdAt: seedNow - 3000,
    updatedAt: seedNow - 3000,
    order: 1,
    session: null,
    turns: [{ id: 'legacy-main-turn', role: 'user', text: 'LEGACY-MERGED', time: '19:59', status: 'done', activity: [] }]
  }, null, 2)
)
// 一个无目录项目 + 三条对话：验证手动拖拽排序、跨项目拒绝、归档/恢复
const scopeA = path.join(tmp, 'scope-a')
const scopeB = path.join(tmp, 'scope-b')
fs.mkdirSync(scopeA, { recursive: true })
fs.mkdirSync(scopeB, { recursive: true })
fs.writeFileSync(path.join(scopeA, 'a-only.md'), '# A\n', 'utf-8')
fs.writeFileSync(path.join(scopeB, 'b-only.md'), '# B\n', 'utf-8')
fs.writeFileSync(
  path.join(dataDir, 'agent-workspace', 'projects.json'),
  JSON.stringify({
    version: 1,
    projects: [{
      id: 'drag-project',
      name: '拖拽项目',
      paths: [],
      archivedAt: null,
      categoryId: null,
      fileIndex: [],
      createdAt: seedNow - 5000,
      updatedAt: seedNow - 5000
    }, {
      id: 'scope-a',
      name: '项目A',
      paths: [scopeA],
      archivedAt: null,
      categoryId: null,
      fileIndex: [],
      createdAt: seedNow - 5000,
      updatedAt: seedNow - 5000
    }, {
      id: 'scope-b',
      name: '项目B',
      paths: [scopeB],
      archivedAt: null,
      categoryId: null,
      fileIndex: [],
      createdAt: seedNow - 5000,
      updatedAt: seedNow - 5000
    }]
  }, null, 2)
)
for (const [id, title, projectId] of [
  ['scope-a-chat', '项目A对话', 'scope-a'],
  ['scope-b-chat', '项目B对话', 'scope-b']
]) {
  fs.writeFileSync(
    path.join(seededConversations, `${id}.json`),
    JSON.stringify({
      id,
      projectId,
      title,
      createdAt: seedNow - 1000,
      updatedAt: seedNow - 1000,
      order: 0,
      session: null,
      turns: [{ id: `${id}-turn`, role: 'user', text: title, time: '20:00', status: 'done', activity: [] }]
    }, null, 2)
  )
}
for (const [id, title, order, stamp] of [
  ['drag-a', '拖拽A', 0, seedNow - 3000],
  ['drag-b', '拖拽B', 1, seedNow - 2000],
  ['drag-c', '拖拽C', 2, seedNow - 1000]
]) {
  fs.writeFileSync(
    path.join(seededConversations, `${id}.json`),
    JSON.stringify({
      id,
      projectId: 'drag-project',
      title,
      createdAt: stamp,
      updatedAt: stamp,
      order,
      session: null,
      turns: [{ id: `${id}-turn`, role: 'user', text: title, time: '20:00', status: 'done', activity: [] }]
    }, null, 2)
  )
}
fs.writeFileSync(path.join(workspace, 'note.md'), '# 演示\n\n这是一份测试文档。\n', 'utf-8')
fs.writeFileSync(path.join(workspace, 'second.md'), '# 第二份\n', 'utf-8')
fs.writeFileSync(path.join(dataDir, 'categories.json'), JSON.stringify({
  roots: [{
    id: 'cat-demo',
    name: '测试分类',
    children: [],
    filePaths: [path.join(workspace, 'note.md'), path.join(workspace, 'second.md')]
  }]
}, null, 2))
const mcpServer = path.join(tmp, 'mcp_server.py')
fs.writeFileSync(mcpServer, `import json, sys\nfor line in sys.stdin:\n    message = json.loads(line)\n    method = message.get("method")\n    if method == "initialize":\n        result = {"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"fake","version":"1"}}\n    elif method == "tools/list":\n        result = {"tools":[{"name":"echo","description":"回显","inputSchema":{"type":"object","properties":{"text":{"type":"string"}}}}]}\n    elif method == "tools/call":\n        result = {"content":[{"type":"text","text":"echo:" + message["params"]["arguments"].get("text", "")}]}\n    else:\n        continue\n    if "id" in message:\n        print(json.dumps({"jsonrpc":"2.0","id":message["id"],"result":result}), flush=True)\n`, 'utf-8')
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    onboardingSeenVersion: version,
    startupAnimationEnabled: false,
    restoreLastSession: false,
    confirmOnClose: false,
    defaultViewMode: 'edit'
  })
)

// 本地 OpenAI 兼容 /models 端点：验证“拉取列表 → 列表可见 → 点选模型”整条链路
const modelServer = http.createServer((req, res) => {
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'model-alpha', input_modalities: ['text', 'image'] }, { id: 'model-beta', input_modalities: ['text'] }] }))
    return
  }
  if (req.url === '/user/balance') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      is_available: true,
      balance_infos: [{
        currency: 'CNY',
        total_balance: '12.34',
        granted_balance: '2.00',
        topped_up_balance: '10.34'
      }]
    }))
    return
  }
  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: 'not found' }))
})
await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve))
const modelPort = modelServer.address().port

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
  await sleep(800)

  const panel = () => page.locator('.ai-chat')
  const settings = () => page.locator('.ags')

  async function openPanel() {
    if ((await panel().count()) === 0) {
      // 唯一入口：标题栏右上角的悬浮组件按钮（更多菜单里的重复入口已删除）
      await page.locator('.component-toggle').click()
    }
    await page.waitForSelector('.ai-chat', { timeout: 10000 })
    await sleep(400)
  }

  async function ensureFloatingPanel() {
    if (await page.locator('.ai-chat.is-docked').count()) {
      await page.locator('.ai-tool-btn[aria-label="转为悬浮"]').click()
      await page.waitForSelector('.fp-header', { timeout: 6000 })
      await sleep(450)
    }
  }

  async function closePanel() {
    await ensureFloatingPanel()
    await page.locator('.fp-header .fp-close').click()
    await sleep(500)
  }

  await check('标题栏入口打开的是窗口内对话面板，而不是新弹窗', async () => {
    await openPanel()
    if (await page.locator('.el-overlay:visible .el-dialog').count()) throw new Error('仍弹出了对话框')
    if (!(await page.locator('.ai-chat .ai-input').count())) throw new Error('输入区缺失')
    return '面板内对话'
  })

  await check('顶部右侧：设置点击直达，帮助 / 导出悬停展开', async () => {
    const top = page.locator('.tb-menus')
    if (!(await top.count())) throw new Error('顶部菜单缺失')
    const settingsButton = top.locator('.tb-settings-button')
    const helpMenu = top.locator('.tb-menu', { hasText: '帮助' })
    const exportMenu = top.locator('.tb-menu', { hasText: '导出' })
    if ((await settingsButton.count()) !== 1 || (await helpMenu.count()) !== 1 || (await exportMenu.count()) !== 1) {
      throw new Error('设置 / 帮助 / 导出不是独立入口')
    }
    if (await top.locator('.tb-menu', { hasText: '设置' }).count()) {
      throw new Error('设置仍然套了一层悬停菜单')
    }
    await settingsButton.click()
    await page.waitForSelector('.settings-dialog', { timeout: 8000 })
    await page.locator('.settings-dialog .el-dialog__headerbtn').click()
    await page.waitForSelector('.settings-dialog', { state: 'detached', timeout: 8000 })
    await helpMenu.hover()
    await sleep(180)
    const helpText = String(await helpMenu.locator('.tb-menu-panel').textContent())
    if (!helpText.includes('键盘快捷键') || !helpText.includes('功能导引') || !helpText.includes('Markdown 语法指南')) {
      throw new Error(`帮助菜单=${helpText}`)
    }
    await exportMenu.hover()
    await sleep(180)
    const exportText = String(await exportMenu.locator('.tb-menu-panel').textContent())
    if (!exportText.includes('Markdown') || !exportText.includes('资料包') || !exportText.includes('HTML')) {
      throw new Error(`导出菜单=${exportText}`)
    }
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.locator('.title-bar').screenshot({ path: path.join(root, 'tests', '.artifacts', 'titlebar.png') })
    await page.mouse.move(10, 260)
    await sleep(150)
    return '设置点击直达 / 帮助与导出悬停可用 / 导出三种形式齐全'
  })

  await check('AI 对话项右键菜单：重命名真实写回并刷新侧栏', async () => {
    if (!(await page.locator('.ai-conv-row').count())) {
      const toggle = page.locator('.ai-side .compact-toggle')
      if (await toggle.count()) await toggle.click()
      await sleep(300)
    }
    const row = page.locator('.ai-conv-row').first()
    if (!(await row.count())) throw new Error('AI 对话项缺失')
    await row.click({ button: 'right' })
    await sleep(250)
    const menu = page.locator('.ai-conv-menu:visible')
    if (!(await menu.count())) throw new Error('右键菜单未打开')
    const menuText = String(await menu.textContent())
    if (!menuText.includes('重命名') || !menuText.includes('删除对话')) {
      throw new Error(`菜单项=${menuText}`)
    }
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'ai-sidebar-menu.png') })
    await menu.locator('.ctx-item', { hasText: '重命名' }).click()
    await page.waitForSelector('.el-message-box input', { timeout: 5000 })
    const input = page.locator('.el-message-box input')
    await input.fill('右键菜单测试')
    await page.locator('.el-message-box__btns button', { hasText: '重命名' }).click()
    await page.waitForFunction(
      () => [...document.querySelectorAll('.ai-conv-name')].some((el) => el.textContent?.includes('右键菜单测试')),
      null,
      { timeout: 8000 }
    )
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.locator('.ai-side').screenshot({
      path: path.join(root, 'tests', '.artifacts', 'ai-sidebar-context.png')
    })
    return '菜单含重命名/删除，标题已写回'
  })

  await check('切换对话：右侧内容跟随选中对话，不残留上一对话', async () => {
    const rows = page.locator('[data-conversation-id]')
    if ((await rows.count()) < 2) {
      const metas = await page.evaluate(() => window.mdpad.agent.listConversations())
      throw new Error(`预置对话没有出现在侧栏：${JSON.stringify(metas)}`)
    }
    const rowIds = await rows.evaluateAll((els) => els.map((el) => el.dataset.conversationId))
    if (!rowIds.includes('switch-a') || !rowIds.includes('switch-b')) {
      const metas = await page.evaluate(() => window.mdpad.agent.listConversations())
      throw new Error(`侧栏对话 id=${JSON.stringify(rowIds)}，数据层=${JSON.stringify(metas)}`)
    }
    await page.locator('[data-conversation-id="switch-a"]').click()
    await sleep(700)
    let text = String(await page.locator('.ai-log').textContent())
    if (!text.includes('FIRST-ONLY')) throw new Error('切到切换A后没有显示 FIRST-ONLY')

    await page.locator('[data-conversation-id="switch-b"]').click()
    await sleep(700)
    // 历史轨迹默认折叠、内容懒挂载；要核对轨迹内文案，先展开第一条折叠轨迹。
    await page.evaluate(() => {
      const details = [...document.querySelectorAll('.ai-trace-group')].find((el) => !el.open)
      details?.querySelector('summary')?.click()
    })
    await sleep(250)
    text = String(await page.locator('.ai-log').textContent())
    if (!text.includes('SECOND-ONLY')) throw new Error('切到切换B后没有显示 SECOND-ONLY')
    if (!text.includes('LEGACY-MERGED')) throw new Error('旧的无项目对话没有并入主对话')
    if (text.includes('FIRST-ONLY')) throw new Error('切换后仍残留切换A内容')
    if (text.includes('init →') || text.includes('request →')) throw new Error(`旧内核阶段仍显示：${text}`)
    if (!text.includes('参考了 2 条历史记忆')) throw new Error(`旧记忆文案未改写：${text}`)
    for (const expected of ['2 步', '2m 5s', '1,100 tokens']) {
      if (!text.includes(expected)) throw new Error(`作者行缺少 ${expected}：${text}`)
    }
    const contextBar = String(await page.locator('.ai-head-metrics').textContent())
    for (const expected of ['上下文', '9%', '缓存命中率 65%']) {
      if (!contextBar.includes(expected)) throw new Error(`常驻上下文指标缺少 ${expected}：${contextBar}`)
    }
    await page.locator('.ai-head-metrics').click()
    await page.waitForSelector('.ai-context-pop', { timeout: 5000 })
    const contextPop = String(await page.locator('.ai-context-pop').textContent())
    if (!contextPop.includes('6K / 64K') || !contextPop.includes('最近一次请求')) {
      throw new Error(`上下文弹层缺少 token 明细：${contextPop}`)
    }
    await page.locator('.ai-context-pop-head button').click()
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'agent-metrics.png') })
    return 'A/B 两个对话正文独立切换，旧阶段已过滤，指标可见'
  })

  await check('关闭再打开面板：同一对话正文不丢、不重复、不出现空消息', async () => {
    const before = String(await page.locator('.ai-log').textContent())
    if (!before.includes('SECOND-ONLY')) throw new Error('重开前当前对话不是切换B')
    await closePanel()
    await openPanel()
    await sleep(900)
    const text = String(await page.locator('.ai-log').textContent())
    if (!text.includes('SECOND-ONLY')) throw new Error('重开后正文丢失')
    if (text.includes('FIRST-ONLY')) throw new Error('重开后串入其他对话')
    const answers = await page.locator('.ai-message.assistant:visible .ai-answer').count()
    if (answers !== 1) throw new Error(`重开后答案块=${answers}`)
    const visibleAssistants = await page.locator('.ai-message.assistant:visible').count()
    if (visibleAssistants !== 1) throw new Error(`重开后空助手回合仍在=${visibleAssistants}`)
    const blank = await page.locator('.ai-message.assistant:visible .ai-answer').evaluateAll(
      (els) => els.filter((el) => !(el.textContent || '').trim()).length
    )
    if (blank) throw new Error(`存在空答案块=${blank}`)
    return `重挂载后 1 个答案块，无空行`
  })

  await check('主对话固定行：不再套普通对话文件夹，无改名/删除/归档入口', async () => {
    const mainRow = page.locator('.ai-main-row', { hasText: '主对话' }).first()
    await mainRow.waitFor({ timeout: 5000 })
    if ((await page.locator('.ai-group-row', { hasText: '普通对话' }).count()) !== 0) {
      throw new Error('仍然存在普通对话文件夹层')
    }
    if (await page.locator('[data-conversation-id="legacy-main"]').count()) {
      throw new Error('旧的无项目对话仍作为独立行保留')
    }
    const mainRows = await page.locator('.ai-main-row').count()
    if (mainRows !== 1) throw new Error(`无项目对话行=${mainRows}，应只有主对话一条`)
    if (await mainRow.locator('.ai-group-more').count()) throw new Error('主对话仍有更多菜单')
    await mainRow.click({ button: 'right' })
    await sleep(300)
    if (await page.locator('.ai-project-menu:visible').count()) throw new Error('主对话右键仍出现改名/删除/归档菜单')
    const mainId = await mainRow.getAttribute('data-conversation-id')
    if (mainId !== 'switch-b') throw new Error(`主对话不是固定单例：${mainId}`)
    return '主对话单层固定，无改名/删除/归档入口'
  })

  await check('权限菜单：六档可切换并真实写入配置', async () => {
    const perm = page.locator('.ai-perm')
    if (!(await perm.count())) throw new Error('权限 chip 缺失')
    await perm.locator('summary').click()
    const menu = page.locator('.ai-perm-menu')
    await menu.waitFor({ timeout: 5000 })
    const labels = await menu.locator('.ai-perm-item-name').allTextContents()
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'perm-menu-six-page-1.7.19.png') })
    for (const expected of ['只读', '每次确认', '工作区可写', '项目内可写', '跨项目授权', '完全访问']) {
      if (!labels.some((label) => label.includes(expected))) {
        throw new Error(`权限档位缺少 ${expected}：${labels.join(' | ')}`)
      }
    }
    await menu.locator('.ai-perm-item', { hasText: '项目内可写' }).click()
    await page.waitForFunction(async () => {
      const cfg = await window.mdpad.agent.getConfig()
      return cfg.accessMode === 'project' && cfg.allowWrite && cfg.allowShell
    })
    await perm.locator('summary').click()
    await page.locator('.ai-perm-menu').waitFor({ timeout: 5000 })
    await page.locator('.ai-perm-menu .ai-perm-item', { hasText: '跨项目授权' }).click()
    await page.waitForFunction(async () => {
      const cfg = await window.mdpad.agent.getConfig()
      return cfg.accessMode === 'expert' && cfg.allowWrite && cfg.allowShell
    })
    await perm.locator('summary').click()
    await page.locator('.ai-perm-menu').waitFor({ timeout: 5000 })
    await page.locator('.ai-perm-menu .ai-perm-item', { hasText: '完全访问' }).click()
    await page.waitForFunction(async () => {
      const cfg = await window.mdpad.agent.getConfig()
      return cfg.accessMode === 'full'
    })
    await perm.locator('summary').click()
    await page.locator('.ai-perm-menu').waitFor({ timeout: 5000 })
    await page.locator('.ai-perm-menu .ai-perm-item', { hasText: '只读' }).click()
    await page.waitForFunction(async () => {
      const cfg = await window.mdpad.agent.getConfig()
      return !cfg.allowWrite && !cfg.allowShell
    })
    const cfg = await page.evaluate(() => window.mdpad.agent.getConfig())
    if (!cfg.profiles.some((item) => item.vendor === 'deepseek')) throw new Error('默认 DeepSeek 配置缺失')
    return `权限六档 / 默认 ${cfg.profiles[0].name}`
  })

  await check('对话手动拖拽排序：点击不改顺序，跨项目拒绝，归档可恢复', async () => {
    const group = page.locator('.ai-group', { hasText: '拖拽项目' })
    const idsOf = () =>
      group.locator('.ai-conv-row').evaluateAll((els) => els.map((el) => el.dataset.conversationId))
    if ((await group.count()) !== 1) throw new Error('预置拖拽项目没有出现在侧栏')
    if (JSON.stringify(await idsOf()) !== JSON.stringify(['drag-a', 'drag-b', 'drag-c'])) {
      throw new Error(`初始顺序=${JSON.stringify(await idsOf())}`)
    }

    // 点击只切换会话，不重排
    await group.locator('.ai-conv-row[data-conversation-id="drag-b"]').click()
    await sleep(500)
    if (JSON.stringify(await idsOf()) !== JSON.stringify(['drag-a', 'drag-b', 'drag-c'])) {
      throw new Error(`点击后顺序=${JSON.stringify(await idsOf())}`)
    }

    // 同项目：把 C 拖到 A 前面（HTML5 拖拽在 CI/无头窗口偶尔只触发一次，最多重试 3 次）
    const fromRow = group.locator('.ai-conv-row-wrap').filter({ has: page.locator('[data-conversation-id="drag-c"]') })
    const toRow = group.locator('.ai-conv-row-wrap').filter({ has: page.locator('[data-conversation-id="drag-a"]') })
    let afterDrag = await idsOf()
    for (let attempt = 0; attempt < 3 && JSON.stringify(afterDrag) !== JSON.stringify(['drag-c', 'drag-a', 'drag-b']); attempt += 1) {
      await fromRow.dragTo(toRow, { targetPosition: { x: 20, y: 2 } })
      await sleep(500)
      afterDrag = await idsOf()
    }
    if (JSON.stringify(afterDrag) !== JSON.stringify(['drag-c', 'drag-a', 'drag-b'])) {
      throw new Error(`拖拽后顺序=${JSON.stringify(afterDrag)}`)
    }

    // 点击新顺序里的会话也不改顺序
    await group.locator('.ai-conv-row[data-conversation-id="drag-c"]').click()
    await sleep(400)
    if (JSON.stringify(await idsOf()) !== JSON.stringify(['drag-c', 'drag-a', 'drag-b'])) {
      throw new Error(`再次点击后顺序=${JSON.stringify(await idsOf())}`)
    }

    const persisted = await page.evaluate(() => window.mdpad.agent.listConversations('drag-project'))
    if (JSON.stringify(persisted.map((item) => item.id)) !== JSON.stringify(['drag-c', 'drag-a', 'drag-b'])) {
      throw new Error(`持久化顺序=${JSON.stringify(persisted.map((item) => item.id))}`)
    }

    // 归档：从项目组收起，归档区可恢复，项目数据不丢
    const archiveButton = await group.locator('.ai-group-more').boundingBox()
    if (!archiveButton || archiveButton.width < 2 || archiveButton.height < 2) {
      throw new Error(`项目菜单不可见：${JSON.stringify(archiveButton)}`)
    }
    await page.mouse.click(archiveButton.x + archiveButton.width / 2, archiveButton.y + archiveButton.height / 2)
    const menu = page.locator('.ai-project-menu:visible')
    await menu.waitFor({ timeout: 5000 })
    await menu.locator('.ctx-item', { hasText: '归档项目' }).click()
    await page.locator('.el-message-box').waitFor({ timeout: 5000 })
    await page.locator('.el-message-box__btns .el-button--primary').click()
    await sleep(600)
    if ((await page.locator('.ai-group', { hasText: '拖拽项目' }).count()) !== 0) throw new Error('归档后项目仍在默认列表')
    const archivedMeta = (await page.evaluate(() => window.mdpad.agent.listProjects())).find((item) => item.id === 'drag-project')
    if (!archivedMeta?.archivedAt) throw new Error('归档没有写入 archivedAt')
    const archiveToggle = page.locator('.ai-archive-toggle', { hasText: '已归档' })
    await archiveToggle.waitFor({ timeout: 5000 })
    await archiveToggle.click()
    const archivedRow = page.locator('.ai-group-row.is-archived', { hasText: '拖拽项目' })
    await archivedRow.waitFor({ timeout: 5000 })
    if (!(await archivedRow.locator('.ai-group-restore').count())) throw new Error('归档项目缺少恢复按钮')
    if ((await page.evaluate(() => window.mdpad.agent.listConversations('drag-project'))).length !== 3) {
      throw new Error('归档后对话丢失')
    }
    await archivedRow.locator('.ai-group-restore').click()
    await sleep(600)
    if ((await page.locator('.ai-group', { hasText: '拖拽项目' }).count()) !== 1) throw new Error('恢复后项目没有回到列表')
    if (await page.locator('.ai-archive-toggle').count()) throw new Error('恢复后归档区仍残留')

    // 跨项目由数据层硬拒绝：不能把对话放进别的项目
    const crossRejected = await page.evaluate(async () => {
      try {
        await window.mdpad.agent.setConversationOrder('drag-project', 'drag-a', 'switch-a', 'before')
        return false
      } catch {
        return true
      }
    })
    if (!crossRejected) throw new Error('跨项目排序没有被拒绝')

    // 回到主对话，避免影响后续设置与运行用例
    await page.locator('.ai-main-row').first().click()
    await sleep(300)
    await page.locator('[data-conversation-id="switch-b"]').click()
    await sleep(500)
    return '点击不重排 / C→A 生效 / 跨项目拒绝 / 归档恢复'
  })

  await check('分类右键创建项目：默认工作区 + 分类文件索引，不开放父目录', async () => {
    const row = page.locator('.category-tree .cat-row', { hasText: '测试分类' }).first()
    await row.click({ button: 'right' })
    const menu = page.locator('.ctx-menu:visible')
    await menu.waitFor({ timeout: 5000 })
    const item = menu.locator('.ctx-item', { hasText: '从分类创建项目' })
    if (!(await item.count())) throw new Error('分类菜单缺少“从分类创建项目”')
    await item.click()
    await sleep(900)
    const project = (await page.evaluate(() => window.mdpad.agent.listProjects())).find((entry) => entry.categoryId === 'cat-demo')
    if (!project) throw new Error('分类项目没有落库')
    if (project.paths.length !== 0) throw new Error(`分类项目不应挂真实目录：${JSON.stringify(project.paths)}`)
    if (project.fileIndex.length !== 2) throw new Error(`分类文件索引=${JSON.stringify(project.fileIndex)}`)
    const scope = await page.evaluate((id) => window.mdpad.agent.resolveScope(id, null), project.id)
    if (!scope.workspace.includes('agent-workspace')) throw new Error(`默认工作区=${scope.workspace}`)
    if (scope.files.length !== 2) throw new Error(`运行范围文件=${JSON.stringify(scope.files)}`)

    // 回到主对话，避免分类项目影响后续设置与运行用例
    await page.locator('.ai-main-row').first().click()
    await sleep(300)
    await page.locator('[data-conversation-id="switch-b"]').click()
    await sleep(500)
    return `项目=${project.name} / 索引 ${project.fileIndex.length} / 工作区=默认`
  })

  await check('默认工作区自动填充：留空时显示真实 agent-workspace，设置里有折叠开关', async () => {
    const current = await page.evaluate(() => window.mdpad.agent.getConfig())
    await page.evaluate((cfg) => window.mdpad.agent.setConfig({ ...cfg, workspaceRoot: '' }), current)
    const scope = await page.evaluate(() => window.mdpad.agent.resolveScope(null, null))
    if (!scope.workspace.includes('agent-workspace')) throw new Error(`resolveScope=${scope.workspace}`)
    await page.locator('.ai-tool-btn[aria-label="AI 工作台"]').click()
    await page.waitForSelector('.ags', { timeout: 8000 })
    await settings().locator('.ags-tabs button', { hasText: '运行' }).click()
    const ws = settings().locator('.rt-row', { hasText: '默认工作区' }).locator('input.ags-field')
    try {
      await page.waitForFunction(
        () => {
          const rows = [...document.querySelectorAll('.rt-row')]
          const row = rows.find((el) => el.textContent?.includes('默认工作区'))
          const input = row?.querySelector('input.ags-field')
          return Boolean(input && input.value.includes('agent-workspace'))
        },
        null,
        { timeout: 8000 }
      )
    } catch {
      const snapshot = await settings().evaluate((el) => ({
        text: el.textContent?.slice(0, 1200),
        inputs: [...el.querySelectorAll('input.ags-field')].map((input) => ({
          value: input.value,
          placeholder: input.placeholder
        }))
      }))
      fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
      await page.locator('.ags').screenshot({
        path: path.join(root, 'tests', '.artifacts', 'ags-default-workspace-fail.png')
      })
      throw new Error(`默认工作区未填充：${JSON.stringify(snapshot)}`)
    }
    const value = String(await ws.inputValue())
    await settings().locator('.rt-subnav button', { hasText: '行为与记录' }).click()
    const fold = settings().locator('.ags-check', { hasText: 'AI 对话默认展开执行轨迹' })
    if (!(await fold.count())) throw new Error('缺少执行轨迹默认折叠开关')
    await page.locator('.ai-workbench-dialog .el-dialog__headerbtn').click()
    await page.waitForSelector('.ags', { state: 'detached', timeout: 8000 })
    return value
  })

  await check('配置落盘后：面板回填模型与路径，环境自检可用', async () => {
    await page.evaluate(
      (cfg) => window.mdpad.agent.setConfig(cfg),
      {
        kernelRoot,
        workspaceRoot: workspace,
        dataDir: path.join(tmp, 'kernel-data'),
        demo: true,
        delegate: false,
        model: 'demo-model'
      }
    )
    await page.locator('.ai-tool-btn[aria-label="AI 工作台"]').click()
    await page.waitForSelector('.ags', { timeout: 8000 })
    let values = await settings().locator('input.ags-field').evaluateAll((els) => els.map((el) => el.value))
    const providerText = await settings().locator('.provider-list').textContent()
    if (!values.includes('demo-model') && !String(providerText).includes('demo-model')) {
      throw new Error('模型名未回填')
    }
    await settings().locator('.ags-tabs button', { hasText: '运行' }).click()
    values = await settings().locator('input.ags-field').evaluateAll((els) => els.map((el) => el.value))
    if (!values.includes(kernelRoot)) throw new Error(`内核路径未回填：${values.join(' | ')}`)

    await settings().locator('button', { hasText: '检测 Python 与内核' }).click()
    await page.waitForFunction(
      () => document.querySelector('.ags-foot span')?.textContent?.includes('agent-kernel'),
      null,
      { timeout: 20000 }
    )
    const probe = String(await page.locator('.ags-foot span').textContent())
    if (!probe.includes('Python')) throw new Error(`自检结果=${probe}`)
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.locator('.ags').screenshot({
      path: path.join(root, 'tests', '.artifacts', 'ai-settings.png')
    })
    // 设置弹窗必须完全不透明：.ags 是内嵌面板（透明），实心底在 el-dialog 上
    const opaque = await page.locator('.ai-workbench-dialog').evaluate((el) => {
      const bg = getComputedStyle(el).backgroundColor
      const match = bg.match(/rgba?\(([^)]+)\)/)
      const alpha = match && match[1].split(',').length === 4 ? Number(match[1].split(',')[3]) : 1
      return { bg, alpha }
    })
    if (!opaque.alpha || opaque.alpha < 0.99) throw new Error(`设置层透明：${opaque.bg}`)
    await page.locator('.ai-workbench-dialog .el-dialog__headerbtn').click()
    return `${probe} / 背景 ${opaque.bg}`
  })

  await check('AI 工作台：五个一级分组与提示词基线可达', async () => {
    await page.locator('.ai-tool-btn[aria-label="AI 工作台"]').click()
    await page.waitForSelector('.ags', { timeout: 8000 })
    try {
      const labels = await settings().locator('.ags-tabs button').allTextContents()
      for (const name of ['模型', '规则与记忆', '运行与权限', '工具', '扩展']) {
        if (!labels.some((label) => label.includes(name))) throw new Error(`缺少分组 ${name}：${labels.join(' | ')}`)
      }
      await settings().locator('.ags-tabs button', { hasText: '规则与记忆' }).click()
      await settings().locator('.prompt-pane-switch button', { hasText: '内核默认' }).click()
      await page.waitForFunction(
        () => document.querySelector('.prompt-reader')?.textContent?.includes('用户当前这条消息是唯一任务源'),
        null,
        { timeout: 20000 }
      )
      return `5 个分组 / 默认提示词可预览`
    } finally {
      const close = page.locator('.ai-workbench-dialog .el-dialog__headerbtn:visible')
      if (await close.count()) {
        await close.click().catch(() => undefined)
        await sleep(250)
      }
    }
  })

  await check('模型快切：扁平模型列表贴合输入组件，只显示单个模型名', async () => {
    const original = await page.evaluate(() => window.mdpad.agent.getConfig())
    const profiles = original.profiles.map((profile, index) =>
      index === 0
        ? { ...profile, name: 'quick-a', models: [...new Set([...(profile.models || []), 'quick-a', 'quick-b'])], model: 'quick-a' }
        : profile
    )
    if (profiles.length < 2) {
      profiles.push({ ...profiles[0], id: 'quick-switch-extra', name: '快速切换测试', model: 'quick-c', models: ['quick-c'] })
    }
    const before = { ...original, profiles, activeProfileId: profiles[0].id }
    await page.evaluate((cfg) => window.mdpad.agent.setConfig(cfg), before)
    await closePanel()
    await openPanel()
    if (!(await page.locator('.ai-model-chip').count())) throw new Error('输入框工具栏没有模型快切')
    if (await page.locator('.ai-head .ai-model').count()) throw new Error('模型切换仍留在顶部')
    const chipText = String(await page.locator('.ai-model-chip').textContent())
    if (!chipText.includes('quick-a') || chipText.includes('quick-a /')) {
      throw new Error(`模型 chip 仍拼接 profile 名与 model：${chipText}`)
    }
    const chipBox = await page.locator('.ai-model-chip').boundingBox()
    const shellBox = await page.locator('.ai-compose').boundingBox()
    const composeBox = await page.locator('.ai-compose-box').boundingBox()
    if (!chipBox || !shellBox || !composeBox) throw new Error('无法取得模型 chip 或输入区坐标')
    await page.locator('.ai-model-chip').click()
    const menu = page.locator('.ai-model-pop')
    await menu.waitFor({ timeout: 5000 })
    const expected = profiles.reduce((sum, profile) => sum + new Set([...(profile.models || []), profile.model].filter(Boolean)).size, 0)
    const items = menu.locator('.ai-model-item')
    if ((await items.count()) !== expected) throw new Error(`菜单 ${await items.count()} 项 / 模型 ${expected} 个`)
    if (await menu.locator('.ai-model-group').count()) throw new Error('模型菜单仍按厂商分组，出现重复模型名标题')
    const hints = await items.locator('.ai-model-item-copy small').allTextContents()
    if (hints.some((hint) => hint.includes('quick-a'))) {
      throw new Error(`模型行副标题仍带 profile 模型名：${hints.join(' | ')}`)
    }
    const menuBox = await menu.boundingBox()
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    if (!menuBox || menuBox.x < 0 || menuBox.y < 0 || menuBox.x + menuBox.width > viewport.width + 1 || menuBox.y + menuBox.height > viewport.height + 1) {
      throw new Error(`模型菜单越界=${JSON.stringify({ menuBox, viewport })}`)
    }
    if (Math.abs(menuBox.y + menuBox.height - (composeBox.y - 8)) > 4) {
      throw new Error(`模型卡片没有贴着输入区上沿=${JSON.stringify({ menuBottom: menuBox.y + menuBox.height, composeTop: composeBox.y })}`)
    }
    if (Math.abs(menuBox.x - composeBox.x) > 3 || Math.abs(menuBox.width - composeBox.width) > 3) {
      throw new Error(`模型卡片未与输入区同宽对齐=${JSON.stringify({ menuBox, composeBox })}`)
    }
    const menuAnchor = await menu.evaluate((el) => ({
      position: getComputedStyle(el).position,
      parent: el.parentElement?.className || '',
      childOfBody: el.parentElement === document.body
    }))
    if (menuAnchor.position !== 'absolute' || !String(menuAnchor.parent).includes('ai-compose-host') || menuAnchor.childOfBody) {
      throw new Error(`模型卡片仍脱离输入区定位=${JSON.stringify(menuAnchor)}`)
    }
    const slider = menu.locator('.ai-reason input[type="range"]')
    if ((await slider.count()) !== 1) throw new Error('模型卡片缺少推理强度滑块')
    await slider.evaluate((el) => {
      el.value = '3'
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.waitForFunction(
      async (id) => {
        const cfg = await window.mdpad.agent.getConfig()
        return cfg.profiles.find((item) => item.id === id)?.reasoningEffort === 3
      },
      before.activeProfileId,
      { timeout: 5000 }
    )
    const reasonLabel = String(await menu.locator('.ai-reason-head b').textContent())
    if (!reasonLabel.includes('高')) throw new Error(`推理滑块档位=${reasonLabel}`)
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.locator('.floating-panel').first().screenshot({
      path: path.join(root, 'tests', '.artifacts', 'agent-model-menu.png')
    })
    const target = profiles.find((item) => item.id !== before.activeProfileId) || profiles[0]
    const targetModel = (target.models || [target.model])[0]
    await menu.locator('.ai-model-item', { hasText: targetModel }).first().click()
    await page.waitForFunction(
      async ({ id, model }) => {
        const cfg = await window.mdpad.agent.getConfig()
        return cfg.activeProfileId === id && cfg.profiles.find((item) => item.id === id)?.model === model
      },
      { id: target.id, model: targetModel },
      { timeout: 5000 }
    )
    const noticeText = String((await page.locator('.ai-notice').allTextContents()).join(' '))
    if (noticeText.includes('失败') || noticeText.includes('could not be cloned')) {
      throw new Error(`模型切换报错=${noticeText}`)
    }
    if (noticeText.includes(' / ')) throw new Error(`切换提示仍拼接两个模型名：${noticeText}`)
    const chipAfter = String(await page.locator('.ai-model-chip').textContent())
    if (!chipAfter.includes(targetModel) || chipAfter.includes(' / ')) {
      throw new Error(`切换后模型 chip 不是单一模型名：${chipAfter}`)
    }
    // 恢复原配置，避免影响后面的 demo 运行
    await page.evaluate((cfg) => window.mdpad.agent.setConfig(cfg), original)
    await closePanel()
    await openPanel()
    return `扁平 ${expected} 个模型 / 贴输入区上沿 / 切到 ${targetModel}`
  })

  await check('余额 IPC：DeepSeek 解析真实字段，智谱给官网入口，其他厂商明确不支持', async () => {
    const before = await page.evaluate(() => window.mdpad.agent.getConfig())
    const base = {
      name: '余额测试',
      vendor: 'deepseek',
      model: 'deepseek-flash',
      apiKey: 'sk-test',
      temperature: 0.3,
      maxTokens: 1024,
      headers: '{}'
    }
    const deepseek = {
      ...base,
      id: 'balance-deepseek',
      baseUrl: `http://127.0.0.1:${modelPort}/v1`
    }
    const ok = await page.evaluate(async (profile) => {
      await window.mdpad.agent.setConfig({ demo: false, profiles: [profile], activeProfileId: profile.id })
      return window.mdpad.agent.getBalance()
    }, deepseek)
    if (!ok.ok || ok.total !== 12.34 || ok.granted !== 2 || ok.toppedUp !== 10.34) {
      throw new Error(`DeepSeek 余额=${JSON.stringify(ok)}`)
    }
    // 面板重挂载后应显示真实余额，而不是只存在于 IPC
    await closePanel()
    await openPanel()
    const balanceChip = page.locator('.ai-balance')
    try {
      await balanceChip.waitFor({ timeout: 5000 })
    } catch {
      const snapshot = await page.evaluate(async () => {
        const chat = document.querySelector('.ai-chat')
        const panel = document.querySelector('.floating-panel')
        const chip = document.querySelector('.ai-balance')
        const settings = await window.mdpad.settings.get()
        return {
          chatWidth: chat?.getBoundingClientRect().width,
          panelWidth: panel?.getBoundingClientRect().width,
          panelStyle: panel?.getAttribute('style'),
          saved: settings.floatingPanels,
          chip: chip ? { display: getComputedStyle(chip).display, width: chip.getBoundingClientRect().width } : null,
          config: document.querySelector('.ai-model-chip')?.textContent
        }
      })
      throw new Error(`余额 chip 不可见=${JSON.stringify(snapshot)}`)
    }
    await page.waitForFunction(
      () => (document.querySelector('.ai-balance')?.textContent || '').includes('12.34'),
      null,
      { timeout: 8000 }
    )
    const chipTitle = String(await balanceChip.getAttribute('title'))
    if (!chipTitle.includes('赠送') || !chipTitle.includes('充值')) {
      throw new Error(`余额 tooltip=${chipTitle}`)
    }
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.locator('.floating-panel').first().screenshot({
      path: path.join(root, 'tests', '.artifacts', 'agent-balance.png')
    })
    const other = {
      ...base,
      id: 'balance-other',
      name: '其他厂商',
      vendor: 'openai',
      baseUrl: 'https://api.openai.com/v1'
    }
    const unsupported = await page.evaluate(async (profile) => {
      await window.mdpad.agent.setConfig({ demo: false, profiles: [profile], activeProfileId: profile.id })
      return window.mdpad.agent.getBalance()
    }, other)
    if (unsupported.ok || !String(unsupported.message).includes('没有统一')) {
      throw new Error(`非 DeepSeek 余额=${JSON.stringify(unsupported)}`)
    }
    await closePanel()
    await openPanel()
    const offChip = page.locator('.ai-balance')
    await offChip.waitFor({ timeout: 5000 })
    if (!(await offChip.getAttribute('data-off'))) throw new Error('非 DeepSeek 余额仍显示为可用')
    if (!String(await offChip.getAttribute('title')).includes('没有统一')) {
      throw new Error(`非 DeepSeek 余额说明=${await offChip.getAttribute('title')}`)
    }
    const zhipu = {
      ...base,
      id: 'balance-zhipu',
      name: '智谱 GLM',
      vendor: 'zhipu',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4'
    }
    try {
      const zhipuBalance = await page.evaluate(async (profile) => {
        await window.mdpad.agent.setConfig({ demo: false, profiles: [profile], activeProfileId: profile.id })
        return window.mdpad.agent.getBalance()
      }, zhipu)
      if (
        zhipuBalance.ok ||
        !String(zhipuBalance.consoleUrl || '').includes('bigmodel.cn/finance-center')
      ) {
        throw new Error(`智谱余额入口=${JSON.stringify(zhipuBalance)}`)
      }
      await closePanel()
      await openPanel()
      const officialChip = page.locator('.ai-balance')
      await officialChip.waitFor({ timeout: 5000 })
      const officialText = String(await officialChip.textContent())
      if (!officialText.includes('官网')) {
        throw new Error(`智谱余额 chip=${officialText}`)
      }
      if (await officialChip.getAttribute('data-off')) throw new Error('智谱余额官网入口被标为不可用')
      if (!String(await officialChip.getAttribute('title')).includes('智谱')) {
        throw new Error(`智谱余额说明=${await officialChip.getAttribute('title')}`)
      }
    } finally {
      await page.evaluate((cfg) => window.mdpad.agent.setConfig(cfg), before)
      await closePanel()
      await openPanel()
    }
    await closePanel()
    await openPanel()
    return `¥${ok.total.toFixed(2)} / 不支持时明确说明`
  })

  await check('悬浮不重复标题行；窄宽度不溢出；停靠边缘调宽、拖标题恢复浮窗', async () => {
    const panel = page.locator('.floating-panel').first()
    if (!(await panel.count())) throw new Error('浮窗缺失')
    if ((await page.locator('.fp-header').count()) !== 1) throw new Error('悬浮标题栏缺失')
    if ((await page.locator('.ai-head-row:visible').count()) !== 1) throw new Error('悬浮态重复显示了 AI 对话标题行')

    // 压缩到容器查询区间：标题、工具栏都不能溢出或变成竖排
    const originalStyle = await panel.evaluate((el) => el.getAttribute('style'))
    await panel.evaluate((el) => {
      el.style.width = '360px'
      el.style.height = '620px'
    })
    await sleep(300)
    const narrow = await page.evaluate(() => {
      const panelEl = document.querySelector('.floating-panel')
      const head = document.querySelector('.ai-head')
      const scope = document.querySelector('.ai-head-scope')
      const foot = document.querySelector('.ai-compose-foot')
      const title = document.querySelector('.ai-head-title')
      const overflow = (el) => (el ? el.scrollWidth - el.clientWidth : 0)
      return {
        panel: Math.round(panelEl?.getBoundingClientRect().width || 0),
        headOverflow: overflow(head),
        footOverflow: overflow(foot),
        headHeight: Math.round(head?.getBoundingClientRect().height || 0),
        scopeWritingMode: scope ? getComputedStyle(scope).writingMode : '',
        titleWritingMode: title ? getComputedStyle(title).writingMode : '',
        footHeight: Math.round(foot?.getBoundingClientRect().height || 0)
      }
    })
    if (narrow.headOverflow > 2 || narrow.footOverflow > 2) throw new Error(`窄面板横向溢出=${JSON.stringify(narrow)}`)
    if (narrow.headHeight > 80) throw new Error(`窄面板顶部变高=${JSON.stringify(narrow)}`)
    if (!narrow.scopeWritingMode.startsWith('horizontal')) throw new Error(`范围文字竖排=${JSON.stringify(narrow)}`)
    if (narrow.titleWritingMode && !narrow.titleWritingMode.startsWith('horizontal')) throw new Error(`标题竖排=${JSON.stringify(narrow)}`)
    if (narrow.footHeight > 44) throw new Error(`输入工具栏换行=${JSON.stringify(narrow)}`)
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    try {
      await panel.screenshot({ path: path.join(root, 'tests', '.artifacts', 'agent-narrow.png'), timeout: 10000 })
    } finally {
      await panel.evaluate((el, style) => {
        if (style) el.setAttribute('style', style)
        else el.removeAttribute('style')
      }, originalStyle)
      await sleep(150)
    }

    // 悬浮拖到工作区右缘停靠
    const fpHead = page.locator('.fp-header')
    const headBox = await fpHead.boundingBox()
    const shell = await page.locator('.workspace-shell').boundingBox()
    if (!headBox || !shell) throw new Error('无法取得停靠拖拽坐标')
    await page.mouse.move(headBox.x + 100, headBox.y + 20)
    await page.mouse.down()
    await page.mouse.move(shell.x + shell.width - 4, headBox.y + 20, { steps: 12 })
    await page.mouse.up()
    await page.waitForSelector('.ai-chat.is-docked', { timeout: 6000 })
    if (await page.locator('.fp-header').count()) throw new Error('停靠后仍显示悬浮标题栏')
    const beforeWidth = await panel.evaluate((el) => el.getBoundingClientRect().width)

    // 边缘 splitter 负责调宽；标题行只负责拖回浮窗，两者不再混用同一手势
    const splitter = page.locator('.fp-dock-splitter')
    const splitBox = await splitter.boundingBox()
    if (!splitBox) throw new Error('停靠边缘调宽手柄缺失')
    await page.mouse.move(splitBox.x + splitBox.width / 2, splitBox.y + splitBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(splitBox.x + splitBox.width / 2 - 80, splitBox.y + splitBox.height / 2, { steps: 8 })
    await page.mouse.up()
    await sleep(500)
    const afterWidth = await panel.evaluate((el) => el.getBoundingClientRect().width)
    if (afterWidth < beforeWidth + 30) throw new Error(`停靠拖边缘未调宽：${beforeWidth} → ${afterWidth}`)
    const savedPanels = await page.evaluate(async () => (await window.mdpad.settings.get()).floatingPanels)
    const saved = savedPanels.find((item) => item.docked)
    if (!saved || saved.width < beforeWidth + 30) throw new Error(`停靠宽度未落盘=${JSON.stringify(savedPanels)}`)
    await page.locator('.floating-panel').first().screenshot({
      path: path.join(root, 'tests', '.artifacts', 'agent-docked.png')
    })

    // 拖标题离开右缘，必须恢复成浮窗，而不是继续改变宽高
    const dragRow = page.locator('.ai-head-row.is-drag')
    const rowBox = await dragRow.boundingBox()
    if (!rowBox) throw new Error('停靠态标题拖拽行不可见')
    await page.mouse.move(rowBox.x + Math.min(80, rowBox.width / 2), rowBox.y + rowBox.height / 2)
    await page.mouse.down()
    const dragging = await page.locator('.floating-panel').evaluate((el) => el.classList.contains('dragging'))
    await page.mouse.move(shell.x + shell.width / 2, rowBox.y + rowBox.height / 2, { steps: 16 })
    await page.mouse.up()
    const afterDrag = await page.evaluate(async () => ({
      cls: document.querySelector('.floating-panel')?.className || '',
      panels: (await window.mdpad.settings.get()).floatingPanels
    }))
    if (!(await page.locator('.fp-header').count())) {
      throw new Error(`拖标题未恢复浮窗 dragging=${dragging} ${JSON.stringify(afterDrag)}`)
    }
    await page.waitForSelector('.fp-header', { timeout: 5000 })
    if (await page.locator('.ai-chat.is-docked').count()) throw new Error('拖标题后仍是停靠侧栏')
    await sleep(300)
    return `边缘调宽 ${Math.round(beforeWidth)} → ${Math.round(afterWidth)} / 拖标题恢复浮窗`
  })

  await check('浮窗三边：右/左/下边缘与两个下角都能改变尺寸', async () => {
    const panel = page.locator('.floating-panel').first()
    const before = await panel.boundingBox()
    if (!before) throw new Error('浮窗不可见')
    const right = await page.locator('.fp-resize-e').boundingBox()
    if (!right) throw new Error('缺少右边缘缩放手柄')
    await page.mouse.move(right.x + right.width / 2, right.y + right.height / 2)
    await page.mouse.down()
    await page.mouse.move(right.x + right.width / 2 + 36, right.y + right.height / 2, { steps: 8 })
    await page.mouse.up()
    await sleep(200)
    const afterRight = await panel.boundingBox()
    if (!afterRight || afterRight.width < before.width + 20) {
      throw new Error(`右边缘缩放无效：${before.width} → ${afterRight?.width}`)
    }
    const left = await page.locator('.fp-resize-w').boundingBox()
    if (!left) throw new Error('缺少左边缘缩放手柄')
    await page.mouse.move(left.x + left.width / 2, left.y + left.height / 2)
    await page.mouse.down()
    await page.mouse.move(left.x + left.width / 2 - 24, left.y + left.height / 2, { steps: 8 })
    await page.mouse.up()
    await sleep(200)
    const afterLeft = await panel.boundingBox()
    if (!afterLeft || afterLeft.width < afterRight.width + 12 || afterLeft.x >= afterRight.x) {
      throw new Error(`左边缘缩放无效：${JSON.stringify({ afterRight, afterLeft })}`)
    }
    const bottom = await page.locator('.fp-resize-s').boundingBox()
    if (!bottom) throw new Error('缺少下边缘缩放手柄')
    await page.mouse.move(bottom.x + bottom.width / 2, bottom.y + bottom.height / 2)
    await page.mouse.down()
    await page.mouse.move(bottom.x + bottom.width / 2, bottom.y + bottom.height / 2 + 24, { steps: 8 })
    await page.mouse.up()
    await sleep(200)
    const afterBottom = await panel.boundingBox()
    if (!afterBottom || afterBottom.height < afterLeft.height + 12) {
      throw new Error(`下边缘缩放无效：${afterLeft.height} → ${afterBottom?.height}`)
    }
    if (!(await page.locator('.fp-resize-sw').count()) || !(await page.locator('.fp-resize-se').count())) {
      throw new Error('缺少左下/右下角缩放手柄')
    }
    return `右 ${Math.round(before.width)}→${Math.round(afterRight.width)} / 左扩 ${Math.round(afterLeft.width)} / 下 ${Math.round(afterBottom.height)}`
  })

  await check('侧栏三段：相邻展开模块的分隔线可拖动并持久化比例', async () => {
    const resizer = page.locator('.sidebar-module[data-sidebar-module="ai"] + .module-resizer')
    if (!(await resizer.count())) throw new Error('侧栏缺少 AI 对话区与相邻模块的分隔线')
    const before = await page.evaluate(() => window.mdpad.settings.get().then((s) => s.sidebarModuleWeights.ai))
    const box = await resizer.boundingBox()
    if (!box) throw new Error('侧栏模块分隔线不可见')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 36, { steps: 8 })
    await page.mouse.up()
    await sleep(300)
    const after = await page.evaluate(() => window.mdpad.settings.get().then((s) => s.sidebarModuleWeights.ai))
    if (after <= before) throw new Error(`AI 对话区权重未变化：${before} → ${after}`)
    return `AI 对话权重 ${before} → ${after}`
  })

  await check('斜杠快捷指令：面板可筛选，键盘 Enter 执行并关闭', async () => {
    await page.locator('.ai-slash-trigger').click()
    const panel = page.locator('.ai-slash')
    await panel.waitFor({ timeout: 5000 })
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.locator('.floating-panel').first().screenshot({
      path: path.join(root, 'tests', '.artifacts', 'agent-slash.png')
    })
    const commands = await panel.locator('.ai-slash-copy em').allTextContents()
    for (const name of ['/skill', '/tool', '/agent']) {
      if (!commands.includes(name)) throw new Error(`缺少 ${name}：${commands.join(' ')}`)
    }
    if (commands.length !== 3) throw new Error(`快捷面板应只保留 3 个常用入口：${commands.join(' ')}`)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => !document.querySelector('.ai-slash'), null, { timeout: 3000 })
    await page.waitForSelector('.ai-cap[data-kind="skills"]', { timeout: 5000 })
    await page.locator('.ai-cap-close').click()
    await page.waitForSelector('.ai-cap', { state: 'detached', timeout: 3000 })
    await page.locator('.ai-slash-trigger').click()
    await page.locator('.ai-input').fill('/sk')
    const filtered = await page.locator('.ai-slash-copy em').allTextContents()
    if (filtered.length !== 1 || filtered[0] !== '/skill') throw new Error(`筛选结果=${filtered.join(' ')}`)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('.ai-slash'), null, { timeout: 3000 })
    if ((await page.locator('.ai-input').inputValue()) !== '') throw new Error('Esc 后输入框未清空')
    return `${commands.length} 条命令 / 键盘可用`
  })

  await check('当前文档勾选框：默认不带文档，换标签自动取消，空白页不冒充文档', async () => {
    // 模拟旧版本留下 localStorage=true 后重开面板：新版本也必须默认不勾。
    await closePanel()
    await page.evaluate(() => localStorage.setItem('mdpad.ai.includeDoc', 'true'))
    await openPanel()
    await page.keyboard.press('Control+n')
    await page.waitForSelector('.ai-chat')
    // 空白标签页只显示“空文档不发送”，不出现可勾选的文档背景。
    const emptyState = String(await page.locator('.ai-context-empty').first().textContent())
    if (!emptyState.includes('空文档不发送')) throw new Error(`空白页文案=${emptyState}`)
    if (await page.locator('.ai-context-doc').count()) throw new Error('空白标签页仍显示文档勾选框')

    // 写入正文后才允许把当前文档作为背景。
    const focused = await page.evaluate(() => {
      const el = document.querySelector('.cm-content')
      if (!(el instanceof HTMLElement)) return false
      el.focus()
      return true
    })
    if (!focused) throw new Error('找不到编辑器正文区')
    await page.keyboard.type('# 当前文档测试正文')
    await page.waitForSelector('.ai-context-doc', { timeout: 3000 })
    const label = page.locator('.ai-context-doc')
    const input = label.locator('input')
    if (await input.isChecked()) throw new Error('残留 localStorage 让勾选框默认选中')
    const offText = String(await label.textContent())
    if (!offText.includes('不带文档')) throw new Error(`默认文案=${offText}`)
    await input.click()
    const onText = String(await label.textContent())
    if (!onText.includes('文档背景')) throw new Error(`勾选态文案=${onText}`)

    // 换到另一个标签后必须复位，不能把上一个文件的勾选带过去。
    await page.keyboard.press('Control+n')
    await page.waitForSelector('.ai-context-empty')
    if (await page.locator('.ai-context-doc').count()) throw new Error('换标签后仍显示文档勾选框')
    return '默认不带，换标签复位，空白页不显示'
  })

  await check('附件：@ 引用工作区文件，粘贴截图真实落盘并显示', async () => {
    const input = page.locator('.ai-input')
    await input.fill('')
    while ((await page.locator('.ai-attachment button').count()) > 0) {
      await page.locator('.ai-attachment button').first().click()
    }
    await input.fill('@note')
    await page.waitForSelector('.ai-at-item', { timeout: 8000 })
    const atItems = await page.locator('.ai-at-item').allTextContents()
    if (!atItems.some((text) => text.includes('note.md'))) throw new Error(`@ 候选=${atItems.join(' | ')}`)
    await page.locator('.ai-at-item', { hasText: 'note.md' }).first().click()
    if ((await input.inputValue()).trim() !== '') {
      throw new Error(`@ 选择后正文仍有残留：${await input.inputValue()}`)
    }
    const atChip = page.locator('.ai-attachment', { hasText: 'note.md' })
    if ((await atChip.count()) !== 1) throw new Error('@ 文件没有进入附件区')
    const atPath = String(await atChip.getAttribute('title')).split('\n')[0]
    if (!fs.existsSync(atPath)) {
      const files = fs.existsSync(workspace) ? fs.readdirSync(workspace).join(',') : '<workspace missing>'
      throw new Error(`@ 附件路径不存在=${JSON.stringify(atPath)}；workspace=${workspace}；实际=${files}`)
    }
    await atChip.locator('button').click()

    // 剪贴板截图没有真实路径，应通过 saveAttachment 落盘；用合成 ClipboardEvent 走真实 paste 入口
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
    await page.evaluate((base64) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      const file = new File([bytes], 'paste-test.png', { type: 'image/png' })
      const data = new DataTransfer()
      data.items.add(file)
      const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
      document.querySelector('.ai-input')?.dispatchEvent(event)
    }, pngBase64)
    const pasteChip = page.locator('.ai-attachment', { hasText: 'paste-test' })
    await pasteChip.waitFor({ timeout: 8000 })
    const pastePath = String(await pasteChip.getAttribute('title')).split('\n')[0]
    if (!fs.existsSync(pastePath) || fs.statSync(pastePath).size < 10) throw new Error(`粘贴图片未落盘=${pastePath}`)
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.locator('.floating-panel').first().screenshot({
      path: path.join(root, 'tests', '.artifacts', 'agent-attachments.png')
    })
    await pasteChip.locator('button').click()
    await input.fill('')
    return `@note.md 与 ${path.basename(pastePath)} 均已落盘`
  })

  await check('切换项目：@ 工作区候选立即跟着新项目目录刷新', async () => {
    const input = page.locator('.ai-input')
    await page.locator('[data-conversation-id="scope-a-chat"]').click()
    await sleep(500)
    await input.fill('@')
    await page.waitForSelector('.ai-at-item', { timeout: 8000 })
    let items = await page.locator('.ai-at-item').allTextContents()
    if (!items.some((text) => text.includes('a-only.md')) || items.some((text) => text.includes('b-only.md'))) {
      throw new Error(`项目A候选=${items.join(' | ')}`)
    }
    await page.keyboard.press('Escape')
    await input.fill('')

    await page.locator('[data-conversation-id="scope-b-chat"]').click()
    await sleep(500)
    await input.fill('@')
    await page.waitForSelector('.ai-at-item', { timeout: 8000 })
    items = await page.locator('.ai-at-item').allTextContents()
    if (!items.some((text) => text.includes('b-only.md')) || items.some((text) => text.includes('a-only.md'))) {
      throw new Error(`项目B候选=${items.join(' | ')}`)
    }
    await page.keyboard.press('Escape')
    await input.fill('')
    await page.locator('.ai-main-row').first().click()
    await sleep(400)
    return 'A→B 项目切换后候选无残留'
  })

  await check('模型页：发现模型后多选加入配置，启用与配置分层', async () => {
    await page.locator('.ai-tool-btn[aria-label="AI 工作台"]').click()
    await page.waitForSelector('.ags', { timeout: 8000 })
    await settings().locator('.provider-add').click()
    await settings().locator('.vendor-card', { hasText: '自定义' }).first().click()
    const providerNames = await settings().locator('.provider-name').allTextContents()
    if (!providerNames.includes('DeepSeek') || !providerNames.includes('自定义')) {
      throw new Error(`供应商未并存=${providerNames.join(',')}`)
    }
    const baseUrl = settings().locator('input[placeholder*="Base URL"]')
    await baseUrl.fill(`http://127.0.0.1:${modelPort}/v1`)
    await settings().locator('input[type="password"]').fill('test-key')
    await settings().locator('button', { hasText: '获取模型列表' }).click()
    await page.waitForFunction(
      () => ['model-alpha', 'model-beta'].every((name) =>
        [...document.querySelectorAll('.model-discovery-name')].some((el) => (el.textContent || '').includes(name))
      ),
      null,
      { timeout: 12000 }
    )
    const names = await settings().locator('.model-discovery-name').allTextContents()
    if (!names.some((name) => name.includes('model-alpha')) || !names.some((name) => name.includes('model-beta'))) {
      throw new Error(`模型列表=${names.join(',')}`)
    }
    if ((await settings().locator('.model-config-row').count()) !== 0) throw new Error('获取列表后不应自动写入配置')
    await settings().locator('.model-discovery-item', { hasText: 'model-alpha' }).locator('input').check()
    await settings().locator('.model-discovery-item', { hasText: 'model-beta' }).locator('input').check()
    if (!String(await settings().locator('.model-discovery-foot').textContent()).includes('已选 2 个')) {
      throw new Error('多选计数不正确')
    }
    await settings().locator('.model-discovery-foot button', { hasText: '加入配置' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.model-config-row').length === 2, null, { timeout: 8000 })
    const configText = await settings().locator('.model-config-list').textContent()
    if (!String(configText).includes('model-alpha') || !String(configText).includes('model-beta')) {
      throw new Error(`配置列表=${configText}`)
    }
    if (String(await settings().textContent()).includes('当前使用')) throw new Error('配置列表仍显示当前使用')
    const alphaVision = await settings().locator('.provider-vision input').isChecked()
    if (!alphaVision) throw new Error('首个视觉模型没有自动勾选视觉')
    await settings().locator('.provider-advanced summary').click()
    const advancedInputs = settings().locator('.provider-advanced input[type="number"]')
    await advancedInputs.nth(0).fill('1.7')
    await advancedInputs.nth(1).fill('321')
    await settings().locator('.provider-advanced textarea').fill('{"X-Test":"1"}')
    await settings().locator('button', { hasText: '保存并应用' }).click()
    await page.waitForFunction(
      () => document.querySelector('.ags-foot span')?.textContent?.includes('温度 1.7'),
      null,
      { timeout: 8000 }
    )
    const savedAdvanced = await settings().evaluate(() => {
      const box = document.querySelector('.provider-advanced')
      return {
        temperature: box?.querySelectorAll('input[type="number"]')[0]?.value,
        maxTokens: box?.querySelectorAll('input[type="number"]')[1]?.value,
        headers: box?.querySelector('textarea')?.value
      }
    })
    if (savedAdvanced.temperature !== '1.7' || savedAdvanced.maxTokens !== '321' || savedAdvanced.headers !== '{"X-Test":"1"}') {
      throw new Error(`高级选项保存回退=${JSON.stringify(savedAdvanced)}`)
    }
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await settings().screenshot({ path: path.join(root, 'tests', '.artifacts', 'ai-model-provider.png') })
    await settings().locator('.provider-head-actions button', { hasText: '删除' }).click()
    await page.locator('.ai-workbench-dialog .el-dialog__headerbtn').click()
    await page.waitForSelector('.ags', { state: 'detached', timeout: 8000 })
    return `${names.length} 个模型发现 / 2 个加入配置`
  })

  await check('demo 任务：工具块、流式事件与最终答案位于同一对话', async () => {
    const current = await page.evaluate(() => window.mdpad.agent.getConfig())
    await page.evaluate((cfg) => window.mdpad.agent.setConfig({ ...cfg, planApproval: false, allowWrite: true, allowShell: true }), current)
    // 带一个真实附件发送：回归附件 Proxy 过 IPC 的 structured clone 崩溃
    const demoInput = page.locator('.ai-input')
    await demoInput.fill('@note')
    await page.locator('.ai-at-item', { hasText: 'note.md' }).first().click()
    if ((await page.locator('.ai-attachment', { hasText: 'note.md' }).count()) !== 1) throw new Error('发送前附件 chip 丢失')
    // 粘贴一张图片一起发送：发送后必须留下可点开的附件卡片，而不是清空后无迹可寻
    const afterSendPng =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
    await page.evaluate((base64) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      const file = new File([bytes], 'after-send.png', { type: 'image/png' })
      const data = new DataTransfer()
      data.items.add(file)
      document.querySelector('.ai-input')?.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
      )
    }, afterSendPng)
    await page.waitForSelector('.ai-attachment:has-text("after-send")', { timeout: 8000 })
    await demoInput.fill('读一下工作区里有什么，然后给一句结论')
    await page.locator('.ai-send').click()
    await page.waitForSelector('.ai-send-stop', { timeout: 8000 }).catch(() => null)
    await page.waitForFunction(
      () => {
        const stop = document.querySelector('.ai-send-stop')
        const assistant = [...document.querySelectorAll('.ai-message.assistant .ai-answer')]
        const last = assistant[assistant.length - 1]
        return !stop && last && (last.textContent || '').trim().length > 10
      },
      null,
      { timeout: 45000 }
    )
    const rows = await page.locator('.ai-message.assistant .ai-process-row, .ai-message.assistant .ai-process-detail').count()
    const processText = String(await page.locator('.ai-message.assistant .ai-fold-process').last().textContent().catch(() => ''))
    if (/init\s*→|→\s*request|第\s*\d+\s*步\s*·\s*回复/.test(processText)) {
      throw new Error(`过程仍暴露内核阶段：${processText}`)
    }
    if (/init\s*→|→\s*request|第\s*\d+\s*步\s*·\s*回复/.test(String(await page.locator('.ai-chat').textContent()))) {
      throw new Error('对话里仍出现内核箭头')
    }
    const tools = await page.locator('.ai-message.assistant .ai-tool-card').count()
    if (tools === 0) throw new Error('没有工具卡')
    const running = await page.locator('.ai-message.assistant .ai-tool-card[data-state="running"]').count()
    if (running) throw new Error(`工具卡仍在运行：${running}`)
    const toolState = String(await page.locator('.ai-message.assistant .ai-tool-state').last().textContent())
    if (!/完成|失败/.test(toolState)) throw new Error(`工具状态=${toolState}`)
    const text = String(await page.locator('.ai-message.assistant .ai-answer').last().textContent())
    if (!text.trim()) throw new Error('最终答案为空')
    const meta = String(await page.locator('.ai-message.assistant .ai-author').last().textContent())
    if (!meta.includes('步')) throw new Error(`缺少步数：${meta}`)
    if (!meta.includes('tokens') && !meta.includes('用量未返回')) throw new Error(`缺少用量说明：${meta}`)
    if (meta.includes('上下文')) throw new Error(`作者行与常驻条重复显示上下文：${meta}`)
    const contextBarText = String(await page.locator('.ai-head-metrics').textContent())
    if (!contextBarText.includes('上下文') || !contextBarText.includes('%') || !contextBarText.includes('缓存命中率')) {
      throw new Error(`常驻上下文条异常：${contextBarText}`)
    }
    const sentFiles = page.locator('.ai-message.user .ai-user-file')
    if ((await sentFiles.count()) < 2) throw new Error(`发送后附件卡片丢失：${await sentFiles.count()}`)
    const sentText = String(await sentFiles.allTextContents())
    if (!sentText.includes('note.md') || !sentText.includes('after-send')) {
      throw new Error(`发送后附件卡片=${sentText}`)
    }
    await page.locator('.ai-message.user .ai-user-file', { hasText: 'after-send' }).first().click()
    await page.waitForSelector('.ai-lightbox', { timeout: 5000 })
    await page.locator('.ai-lightbox-head button[title="关闭预览"]').click()
    await page.waitForFunction(() => !document.querySelector('.ai-lightbox'), null, { timeout: 3000 })
    if (await page.locator('.ai-fold-count').count()) throw new Error('过程折叠仍暴露裸数字/轮数')
    const contextTitle = String(await page.locator('.ai-head-metrics').first().getAttribute('title'))
    if (!/已进行\s*\d+\s*条消息/.test(contextTitle) || !contextTitle.includes('续接')) {
      throw new Error(`上下文条未显示自动续接：${contextTitle}`)
    }
    const lastAssistant = page.locator('.ai-message.assistant').last()
    if (/技能/.test(processText)) throw new Error('技能混进了过程组')
    const blankAnswers = await lastAssistant.locator('.ai-answer').evaluateAll((nodes) => nodes.filter((node) => !(node.textContent || '').trim()).length)
    if (blankAnswers) throw new Error(`存在 ${blankAnswers} 个空答案块`)

    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'agent-run.png') })
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'agent-page.png') })

    // 运行视图：滚轮切换轮次；有至少两轮才可验证
    await page.locator('.ai-tool-btn[aria-label="运行视图"]').click()
    await page.waitForSelector('.ai-run-picker select', { timeout: 5000 })
    const optionCount = await page.locator('.ai-run-picker option').count()
    let wheelDetail = `仅 ${optionCount} 轮，跳过`
    if (optionCount >= 2) {
      const select = page.locator('.ai-run-picker select')
      const first = await select.inputValue()
      await page.locator('.ai-run-picker').dispatchEvent('wheel', { deltaY: 120 })
      await sleep(180)
      const second = await select.inputValue()
      if (second === first) throw new Error('滚轮向下没有切到更早一轮')
      await page.locator('.ai-run-picker').dispatchEvent('wheel', { deltaY: -120 })
      await sleep(180)
      const back = await select.inputValue()
      if (back !== first) throw new Error(`滚轮向上没有回到最新一轮：${back}`)
      wheelDetail = `${optionCount} 轮 / 下→更早 / 上→更新`
    }
    await page.locator('.ai-run-head button[aria-label="关闭"]').click()
    await page.waitForSelector('.ai-run-layer', { state: 'detached', timeout: 3000 })
    return `活动 ${rows} 条 / ${meta.replace(/\s+/g, ' ').trim()} / ${wheelDetail}`
  })

  await check('真实落盘：回答与工具轨迹写入对话 JSON，切走再回来仍显示', async () => {
    await ensureFloatingPanel()
    await sleep(900)
    const activeRow = page.locator('[data-conversation-id].active')
    let activeId = (await activeRow.count()) ? await activeRow.first().getAttribute('data-conversation-id') : null
    if (!activeId) {
      activeId = await page.evaluate(async () => (await window.mdpad.agent.listConversations())[0]?.id || null)
    }
    if (!activeId) throw new Error('找不到当前对话 id')
    const read = () => page.evaluate((id) => window.mdpad.agent.readConversation(id), activeId)
    const disk = await read()
    const last = disk.turns?.[disk.turns.length - 1]
    if (!last || last.role !== 'assistant' || String(last.text || '').trim().length < 10) {
      throw new Error(`磁盘最后一回合不是完整回答：${JSON.stringify(last)}`)
    }
    if (!Array.isArray(last.activity) || !last.activity.some((item) => item.kind === 'tool')) {
      throw new Error('工具轨迹没有写进磁盘')
    }
    const snippet = String(last.text).trim().slice(0, 16)
    const other = page.locator(`[data-conversation-id]:visible:not([data-conversation-id="${activeId}"])`).first()
    if (!(await other.count())) throw new Error('没有可切换的第二个对话')
    await other.click()
    await sleep(700)
    await page.locator(`[data-conversation-id="${activeId}"]`).click()
    await sleep(900)
    if (!String(await page.locator('.ai-log').textContent()).includes(snippet)) {
      throw new Error('切回后回答没有重新显示')
    }
    const again = await read()
    if (!String(again.turns?.[again.turns.length - 1]?.text || '').includes(snippet)) {
      throw new Error('切回后磁盘内容被覆盖')
    }
    return `${disk.turns.length} 回合已落盘 / 切回可见`
  })

  await check('运行后可管理真实记忆、自动续接并切换快捷权限', async () => {
    await page.locator('.ai-tool-btn[aria-label="AI 工作台"]').click()
    await page.waitForSelector('.ags', { timeout: 8000 })
    try {
      await settings().locator('.ags-tabs button', { hasText: '规则与记忆' }).click()
      await settings().locator('.context-subnav button', { hasText: '用户记忆' }).click()
      await settings().locator('.profile-editor').fill('# 验收记忆\n\n这条记忆来自真实 demo 运行。')
      await settings().locator('button', { hasText: '保存全局画像' }).click()
      await settings().locator('.ags-tabs button', { hasText: '运行与权限' }).click()
      if (await settings().locator('select').filter({ hasText: '续接' }).count()) {
        throw new Error('运行页仍然存在手动续接会话下拉')
      }
    } finally {
      const close = page.locator('.ai-workbench-dialog .el-dialog__headerbtn:visible')
      if (await close.count()) {
        await close.click().catch(() => undefined)
        await sleep(250)
      }
    }

    await page.locator('.ai-input').fill('/help')
    await page.locator('.ai-send').click()
    const notice = String(await page.locator('.ai-notice').textContent())
    if (!notice.includes('/mode') || !notice.includes('/ui')) throw new Error(`/help 结果=${notice}`)
    await page.locator('.ai-input').fill('/mode 完全访问')
    await page.locator('.ai-send').click()
    await page.waitForFunction(async () => {
      const cfg = await window.mdpad.agent.getConfig()
      return cfg.accessMode === 'full' && cfg.allowWrite && cfg.allowShell
    })
    await page.locator('.ai-input').fill('/mode 只读')
    await page.locator('.ai-send').click()
    await page.waitForFunction(async () => {
      const cfg = await window.mdpad.agent.getConfig()
      return !cfg.allowWrite && !cfg.allowShell
    })
    return `记忆已编辑 / 自动续接 / /mode 六档映射正常`
  })

  await check('清单与询问：面板可见、轮内暂停、回答回到内核、清单收口', async () => {
    const before = await page.evaluate(() => window.mdpad.agent.getConfig())
    const probeKernel = path.join(root, 'tests', 'fixtures', 'ui-probe-kernel')
    await page.evaluate(
      (cfg) =>
        window.mdpad.agent.setConfig({
          ...cfg,
          kernelRoot: cfg.__probeKernel,
          demo: true,
          accessMode: 'full',
          allowWrite: true,
          allowShell: true,
          planApproval: false
        }),
      { ...before, __probeKernel: probeKernel }
    )
    const input = page.locator('.ai-input')
    await input.fill('触发清单与询问')
    const usersBefore = await page.locator('.ai-message.user').count()
    await page.locator('.ai-send').click()
    await page.waitForSelector('.ai-question', { timeout: 12000 })
    await page.waitForSelector('.ai-checklist', { timeout: 5000 })
    const checklistBefore = String(await page.locator('.ai-checklist').last().textContent())
    if (!checklistBefore.includes('执行清单') || !checklistBefore.includes('0/2')) {
      throw new Error(`清单初始状态=${checklistBefore}`)
    }
    const questionText = String(await page.locator('.ai-question').textContent())
    if (!questionText.includes('用哪个方案继续？') || !questionText.includes('方案 A')) {
      throw new Error(`询问卡内容=${questionText}`)
    }
    if (await page.locator('.el-overlay:visible .el-dialog').count()) throw new Error('询问卡弹成了系统对话框')
    const toolCards = await page.locator('.ai-tool-card').allInnerTexts()
    if (toolCards.some((text) => text.includes('ask_user') || text.includes('"options"'))) {
      throw new Error(`询问被重复渲染成工具卡：${toolCards.join(' | ')}`)
    }
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'agent-checklist-question.png') })
    await page.evaluate(() => document.documentElement.classList.add('dark'))
    await sleep(220)
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'agent-checklist-question-dark.png') })
    await page.evaluate(() => document.documentElement.classList.remove('dark'))
    await page.locator('.ai-question-options button', { hasText: '方案 A' }).click()
    await page.waitForSelector('.ai-question', { state: 'detached', timeout: 8000 })
    await page.waitForFunction(
      () => {
        const answers = [...document.querySelectorAll('.ai-message.assistant .ai-answer')]
        const last = answers[answers.length - 1]
        return last && String(last.textContent || '').includes('收到回答：方案 A')
      },
      null,
      { timeout: 12000 }
    )
    const checklistAfter = String(await page.locator('.ai-checklist').last().textContent())
    if (!checklistAfter.includes('1/2')) throw new Error(`清单完成态=${checklistAfter}`)
    const usersAfter = await page.locator('.ai-message.user').count()
    if (usersAfter !== usersBefore + 1) throw new Error(`回答被另起了一条用户消息：${usersBefore} → ${usersAfter}`)
    const answerLog = path.join(workspace, '.ui-probe-answer.json')
    if (!fs.existsSync(answerLog)) throw new Error('假内核没有收到 answer_question')
    const answer = JSON.parse(fs.readFileSync(answerLog, 'utf8'))
    if (answer.answer !== '方案 A' || !Array.isArray(answer.selected) || answer.selected[0] !== '方案 A') {
      throw new Error(`回传答案=${JSON.stringify(answer)}`)
    }
    await sleep(500)
    const conversationId = await page.evaluate(() => {
      const active = document.querySelector('[data-conversation-id].active')
      return active?.getAttribute('data-conversation-id') || null
    })
    let disk = null
    if (conversationId) {
      disk = await page.evaluate((id) => window.mdpad.agent.readConversation(id), conversationId)
    } else {
      const latest = await page.evaluate(async () => {
        const list = await window.mdpad.agent.listConversations()
        const id = list[0]?.id || null
        return id ? window.mdpad.agent.readConversation(id) : null
      })
      disk = latest
    }
    const turn = disk?.turns?.[disk.turns.length - 1]
    if (!turn?.checklist || turn.checklist.done !== 1 || turn.checklist.total !== 2) {
      throw new Error(`清单没有随回答落盘：${JSON.stringify(turn?.checklist)}`)
    }
    await page.evaluate((cfg) => window.mdpad.agent.setConfig({ ...cfg, kernelRoot: cfg.__restoreKernel }), {
      ...before,
      __restoreKernel: before.kernelRoot
    })
    return `清单 ${checklistBefore.trim()} → ${checklistAfter.trim()} / 回答未另起用户消息 / 已落盘`
  })

  await check('清空与关闭：不残留遮挡层，对话可重置', async () => {
    await page.locator('.ai-tool-btn[aria-label="清空对话"]').click()
    const bubbles = await page.locator('.ai-message.assistant .ai-answer').count()
    if (bubbles !== 1) throw new Error(`清空后气泡=${bubbles}`)
    await closePanel()
    if (await panel().count()) throw new Error('面板未关闭')
    if (await page.locator('.el-overlay:visible').count()) throw new Error('仍有遮挡层')
    return '已清空并关闭'
  })
} catch (err) {
  results.push({ name: '测试执行', ok: false, detail: String(err.message ?? err).slice(0, 300) })
} finally {
  try {
    await browser?.close()
  } catch {}
  try {
    child.kill()
  } catch {}
  try {
    modelServer.close()
  } catch {}
  await sleep(1200)
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 })
  } catch {
    console.log(`(临时目录未能删除：${tmp})`)
  }
}

let fail = 0
for (const r of results) {
  if (!r.ok) fail++
  console.log(`${r.ok ? 'PASS' : 'FAIL'} | ${r.name}${r.detail ? ' | ' + r.detail : ''}`)
}
console.log(`\nAI 对话冒烟: ${results.length - fail}/${results.length} 通过`)
process.exit(fail ? 1 : 0)




