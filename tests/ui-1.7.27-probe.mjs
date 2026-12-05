// MdPad 1.7.27 定向探针：模型页分页、运行设置吸顶、对话大纲与窄面板。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const PORT = 9230
const results = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const artifacts = path.join(root, 'tests', '.artifacts')
fs.mkdirSync(artifacts, { recursive: true })

async function check(name, fn) {
  try {
    results.push({ name, ok: true, detail: (await fn()) ?? '' })
  } catch (error) {
    results.push({ name, ok: false, detail: String(error?.message ?? error).slice(0, 300) })
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-1727-'))
const dataDir = path.join(tmp, 'data')
fs.mkdirSync(dataDir, { recursive: true })
const sampleFile = path.join(tmp, 'sample.md')
fs.writeFileSync(sampleFile, '# 示例文档\n\n用于检查标签栏与编辑区层级。\n')
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    onboardingSeenVersion: version,
    startupAnimationEnabled: false,
    restoreLastSession: true,
    confirmOnClose: false,
    defaultViewMode: 'edit',
    sidebarVisible: true,
    lastSessionTabs: [
      {
        filePath: sampleFile,
        fileName: 'sample.md',
        kind: 'text',
        encoding: 'utf-8',
        lineEnding: 'CRLF',
        fileCategory: 'markdown',
        isModified: false,
        viewMode: 'edit',
        cursorLine: 1,
        cursorCol: 1,
        scrollTop: 0
      }
    ],
    lastActiveTabIndex: 0,
    lastSessionFiles: [sampleFile]
  })
)
fs.writeFileSync(path.join(dataDir, 'categories.json'), JSON.stringify({ roots: [] }))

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
  await sleep(1400)
  await page.screenshot({ path: path.join(artifacts, 'shell-1.7.27.png') })

  await check('壳体：标题、标签、视图与工具条使用同一套控件几何', async () => {
    const groups = await page.evaluate(() => {
      const visible = (el) => {
        const r = el.getBoundingClientRect()
        const s = getComputedStyle(el)
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
      }
      const read = (selector) =>
        [...document.querySelectorAll(selector)].filter(visible).map((el) => {
          const r = el.getBoundingClientRect()
          const s = getComputedStyle(el)
          return { h: Math.round(r.height), r: s.borderTopLeftRadius, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 18) }
        })
      return {
        title: read('.tb-menu-trigger'),
        save: read('.save-action'),
        view: read('.view-button'),
        tab: read('.tab-item.active'),
        toolbar: read('.toolbar-btn'),
        section: read('.section-collapse-btn')
      }
    })
    const assertGroup = (label, rows, height, radius) => {
      if (!rows.length) throw new Error(`${label} 未渲染`)
      const bad = rows.filter((row) => row.h !== height || row.r !== radius)
      if (bad.length) throw new Error(`${label} 应为 ${height}/${radius}，实际 ${JSON.stringify(bad)}`)
    }
    assertGroup('标题栏按钮', groups.title, 30, '8px')
    assertGroup('保存按钮', groups.save, 30, '8px')
    assertGroup('视图分段器', groups.view, 26, '6px')
    assertGroup('活动标签', groups.tab, 30, '8px')
    assertGroup('分类工具条', groups.toolbar, 24, '6px')
    assertGroup('分区收起按钮', groups.section, 24, '6px')
    return `标题 ${groups.title.length} / 视图 ${groups.view.length} / 标签 ${groups.tab.length} / 工具 ${groups.toolbar.length}`
  })

  await check('模型页：供应商配置 / 模型启用分页，矩阵一行一个启用开关', async () => {
    await page.locator('.tb-ai-button').click()
    await page.waitForSelector('.ags', { timeout: 10000 })
    await page.locator('.ags-tabs button', { hasText: '模型' }).click()
    await page.waitForSelector('.model-subnav', { timeout: 8000 })
    if (!(await page.locator('.model-option').count())) {
      await page.locator('.model-add input').fill('deepseek-chat')
      await page.locator('.model-add button').click()
    }
    await page.locator('.model-option-main').first().click()
    const providerOverflow = await page.locator('.ags-body').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
    if (providerOverflow.scroll > providerOverflow.client + 1) throw new Error(`供应商配置横向溢出 ${JSON.stringify(providerOverflow)}`)
    const detailOverflow = await page.locator('.provider-detail-scroll').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth, y: el.scrollHeight, yc: el.clientHeight }))
    await page.screenshot({ path: path.join(artifacts, 'model-providers-1.7.27.png') })
    const geom = await page.evaluate(() => {
      const read = (selector) =>
        [...document.querySelectorAll(selector)].map((el) => {
          const r = el.getBoundingClientRect()
          const s = getComputedStyle(el)
          return { h: Math.round(r.height), r: s.borderTopLeftRadius, text: (el.textContent || el.value || '').trim().slice(0, 18) }
        }).filter((row) => row.h > 20)
      return {
        tabs: read('.ags-tabs button'),
        subnav: read('.model-subnav button'),
        add: read('.provider-add'),
        fields: read('.ags-field'),
        footer: read('.ags-foot .primary'),
        badge: read('.provider-current')
      }
    })
    const assertGeom = (label, rows, height, radius) => {
      if (!rows.length) throw new Error(`${label} 未渲染`)
      const bad = rows.filter((row) => row.h !== height || row.r !== radius)
      if (bad.length) throw new Error(`${label} 应为 ${height}/${radius}，实际 ${JSON.stringify(bad)}`)
    }
    assertGeom('工作台一级导航', geom.tabs, 34, '8px')
    assertGeom('模型分段器', geom.subnav, 26, '6px')
    assertGeom('供应商添加', geom.add, 26, '6px')
    assertGeom('模型表单', geom.fields, 30, '8px')
    assertGeom('保存并应用', geom.footer, 30, '8px')
    assertGeom('当前使用徽标', geom.badge, 22, '6px')
    await page.locator('.model-subnav button', { hasText: '模型启用' }).click()
    await page.waitForSelector('.model-matrix', { timeout: 8000 })
    const rows = await page.locator('.model-matrix-row').count()
    const switches = await page.locator('.model-matrix-switch input[type="checkbox"]').count()
    if (!rows) throw new Error('模型矩阵没有行')
    if (switches !== rows) throw new Error(`每行应有 1 个启用开关，实际 ${switches}/${rows}`)
    if (await page.locator('.model-matrix-check').count()) throw new Error('旧的对话/子代理双勾选仍在')
    const switchBox = await page.locator('.model-matrix-switch > span').first().boundingBox()
    if (!switchBox || Math.round(switchBox.width) !== 24 || Math.round(switchBox.height) !== 14) {
      throw new Error(`启用开关应为 24×14，实际 ${JSON.stringify(switchBox)}`)
    }
    const firstSwitch = page.locator('.model-matrix-switch input[type="checkbox"]').first()
    const beforeLabel = await firstSwitch.getAttribute('aria-label')
    await page.locator('.model-matrix-switch').first().click()
    const afterLabel = await firstSwitch.getAttribute('aria-label')
    if (!beforeLabel?.includes('已启用') || !afterLabel?.includes('已关闭')) {
      throw new Error(`启用开关未切换状态：${beforeLabel} → ${afterLabel}`)
    }
    await page.locator('.model-matrix-switch').first().click()
    const overflow = await page.locator('.ags-body').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
    if (overflow.scroll > overflow.client + 1) throw new Error(`模型启用横向溢出 ${JSON.stringify(overflow)}`)
    await page.screenshot({ path: path.join(artifacts, 'model-enable-1.7.27.png') })
    return `${rows} 个模型，${switches} 个开关；详情横向 ${detailOverflow.scroll}/${detailOverflow.client}`
  })

  await check('运行与权限：滚动到顶部时 sticky 子导航不穿模', async () => {
    await page.locator('.ags-tabs button', { hasText: '运行' }).click()
    await page.waitForSelector('.rt-subnav', { timeout: 8000 })
    await page.locator('.ags-body').evaluate((el) => { el.scrollTop = 0 })
    await sleep(250)
    const subnav = await page.locator('.rt-subnav').boundingBox()
    const body = await page.locator('.ags-body').boundingBox()
    if (!subnav || !body) throw new Error('子导航或内容区不可见')
    if (subnav.y < body.y - 1) throw new Error(`子导航超出内容区 ${subnav.y} < ${body.y}`)
    await page.screenshot({ path: path.join(artifacts, 'runtime-sticky-1.7.27.png') })
    return `subnav y=${Math.round(subnav.y)}，body y=${Math.round(body.y)}`
  })

  await check('通用设置：导航、完成按钮与 Element 控件同一圆角档', async () => {
    await page.keyboard.press('Escape')
    await sleep(300)
    await page.locator('.tb-settings-button').click()
    await page.waitForSelector('.settings-dialog', { timeout: 8000 })
    await page.locator('.nav-item', { hasText: '历史记录' }).click()
    await sleep(400)
    const geom = await page.evaluate(() => {
      const read = (selector) =>
        [...document.querySelectorAll(selector)].map((el) => {
          const r = el.getBoundingClientRect()
          const s = getComputedStyle(el)
          return { h: Math.round(r.height), r: s.borderTopLeftRadius, w: Math.round(r.width), text: (el.textContent || '').trim().slice(0, 16) }
        }).filter((row) => row.h > 15)
      return {
        nav: read('.settings-nav .nav-item'),
        footer: read('.settings-dialog .el-dialog__footer .el-button'),
        small: read('.settings-panel .el-button')
      }
    })
    const assertGeom = (label, rows, height, radius) => {
      if (!rows.length) throw new Error(`${label} 未渲染`)
      const bad = rows.filter((row) => row.h !== height || row.r !== radius)
      if (bad.length) throw new Error(`${label} 应为 ${height}/${radius}，实际 ${JSON.stringify(bad)}`)
    }
    assertGeom('设置导航', geom.nav, 34, '8px')
    assertGeom('底部完成', geom.footer, 30, '8px')
    assertGeom('历史页按钮', geom.small, 30, '8px')
    await page.screenshot({ path: path.join(artifacts, 'settings-1.7.27.png') })
    await page.keyboard.press('Escape')
    await sleep(300)
    return `导航 ${geom.nav.length} / 完成 ${geom.footer[0]?.w ?? 0}px / 小按钮 ${geom.small.length}`
  })

  await check('对话：长会话出现右侧大纲，滚轮切换轮次', async () => {
    await page.keyboard.press('Escape')
    await sleep(200)
    const convId = await page.evaluate(async () => {
      const meta = await window.mdpad.agent.createConversation({ title: '大纲探针' })
      const turns = [
        { id: 'ai-intro', role: 'assistant', text: '介绍', time: '00:00', status: 'done', activity: [] }
      ]
      for (let i = 1; i <= 4; i += 1) {
        turns.push({ id: `u-${i}`, role: 'user', text: `第 ${i} 个问题：请检查选项卡数量`, time: '00:01', status: 'done', activity: [], attachments: [] })
        turns.push({
          id: `a-${i}`,
          role: 'assistant',
          text: Array.from({ length: 18 }, (_, n) => `第 ${i} 轮第 ${n + 1} 段回答：只报告真实可见的数量，并说明文件是新建还是复用。`).join('\n\n'),
          time: '00:02',
          status: 'done',
          activity: []
        })
      }
      await window.mdpad.agent.saveConversation(meta.id, { turns })
      localStorage.setItem('mdpad.aiConv.v1.none', meta.id)
      return meta.id
    })
    await page.reload()
    await page.waitForSelector('.title-bar', { timeout: 20000 })
    if (!(await page.locator('.ai-chat').count())) {
      await page.locator('.component-toggle').click()
    }
    await page.waitForSelector('.ai-chat', { timeout: 15000 })
    const chatWidth = await page.locator('.ai-chat').evaluate((el) => Math.round(el.getBoundingClientRect().width))
    const chatGeom = await page.evaluate(() => {
      const read = (selector) =>
        [...document.querySelectorAll(selector)].map((el) => {
          const r = el.getBoundingClientRect()
          const s = getComputedStyle(el)
          return { h: Math.round(r.height), r: s.borderTopLeftRadius, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 16) }
        }).filter((row) => row.h > 15)
      return {
        tools: read('.ai-tool-btn'),
        send: read('.ai-send'),
        chip: read('.ai-model-chip'),
        compose: read('.ai-compose-box')
      }
    })
    const assertGeom = (label, rows, height, radius) => {
      if (!rows.length) throw new Error(`${label} 未渲染`)
      const bad = rows.filter((row) => row.h !== height || row.r !== radius)
      if (bad.length) throw new Error(`${label} 应为 ${height}/${radius}，实际 ${JSON.stringify(bad)}`)
    }
    assertGeom('对话工具按钮', chatGeom.tools, 28, '6px')
    assertGeom('发送按钮', chatGeom.send, 30, '8px')
    assertGeom('模型 chip', chatGeom.chip, 24, '6px')
    if (!chatGeom.compose.length || chatGeom.compose.some((row) => row.r !== '12px')) {
      throw new Error(`输入卡圆角应为 12px，实际 ${JSON.stringify(chatGeom.compose)}`)
    }
    try {
      await page.waitForSelector('.ai-outline', { timeout: 3000, state: 'visible' })
    } catch {
      throw new Error(`大纲不可见，面板宽度 ${chatWidth}px`)
    }
    const ticks = await page.locator('.ai-outline-tick').count()
    if (ticks !== 4) throw new Error(`大纲刻度应为 4，实际 ${ticks}`)
    const outlineBox = await page.locator('.ai-outline').boundingBox()
    await page.screenshot({ path: path.join(artifacts, 'outline-1.7.27.png') })
    await page.locator('.ai-outline-tick').nth(1).hover()
    await sleep(250)
    if (!(await page.locator('.ai-outline-tip').isVisible())) throw new Error('悬停没有显示轮次卡片')
    await page.screenshot({ path: path.join(artifacts, 'outline-hover-1.7.27.png') })
    const before = await page.locator('.ai-log').evaluate((el) => el.scrollTop)
    await page.locator('.ai-outline').hover()
    await page.mouse.wheel(0, 260)
    await sleep(700)
    const after = await page.locator('.ai-log').evaluate((el) => el.scrollTop)
    if (after === before) throw new Error('滚轮没有切换轮次')
    await page.screenshot({ path: path.join(artifacts, 'outline-wheel-1.7.27.png') })
    return `${convId.slice(0, 8)}…，${ticks} 轮，轨道 ${Math.round(outlineBox?.width ?? 0)}×${Math.round(outlineBox?.height ?? 0)}，scrollTop ${Math.round(before)}→${Math.round(after)}`
  })

  await check('模型启用：单开关保存后对话可见与子代理授权同步', async () => {
    const openModelEnable = async () => {
      await page.locator('.tb-ai-button').click()
      await page.waitForSelector('.ags', { timeout: 10000 })
      await page.locator('.ags-tabs button', { hasText: '模型' }).click()
      await page.waitForSelector('.model-subnav', { timeout: 8000 })
      if (!(await page.locator('.model-option').count())) {
        await page.locator('.model-add input').fill('deepseek-chat')
        await page.locator('.model-add button').click()
      }
      await page.locator('.model-option-main').first().click()
      await page.locator('.model-subnav button', { hasText: '模型启用' }).click()
      await page.waitForSelector('.model-matrix-switch', { timeout: 8000 })
    }
    const readConfig = () => page.evaluate(() => window.mdpad.agent.getConfig())
    await openModelEnable()
    const key = await page.evaluate(async () => {
      const cfg = await window.mdpad.agent.getConfig()
      const label = document.querySelector('.model-matrix-switch input')?.getAttribute('aria-label') || ''
      const model = label.replace(/\s*(已启用|已关闭)$/, '')
      return `${cfg.activeProfileId}::${model}`
    })
    await page.locator('.model-matrix-switch').first().click()
    await page.locator('.ags-foot .primary').click()
    await sleep(900)
    let cfg = await readConfig()
    if (!(cfg.hiddenModels || []).includes(key)) throw new Error(`关闭后 hiddenModels 未包含 ${key}`)
    if ((cfg.subagentAllowedModels || []).includes(key)) throw new Error(`关闭后 subagentAllowedModels 仍包含 ${key}`)
    await page.locator('.model-matrix-switch').first().click()
    await page.locator('.ags-foot .primary').click()
    await sleep(900)
    cfg = await readConfig()
    if ((cfg.hiddenModels || []).includes(key)) throw new Error(`启用后 hiddenModels 仍包含 ${key}`)
    if (!(cfg.subagentAllowedModels || []).includes(key)) throw new Error(`启用后 subagentAllowedModels 未包含 ${key}`)
    return key
  })
} catch (error) {
  results.push({ name: '探针执行', ok: false, detail: String(error?.message ?? error).slice(0, 300) })
} finally {
  try { await browser?.close() } catch {}
  try { child.kill() } catch {}
  await sleep(900)
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }) } catch {}
}

let fail = 0
for (const result of results) {
  if (!result.ok) fail++
  console.log(`${result.ok ? 'PASS' : 'FAIL'} | ${result.name}${result.detail ? ' | ' + result.detail : ''}`)
}
console.log(`\n${version} 定向探针: ${results.length - fail}/${results.length} 通过`)
process.exit(fail ? 1 : 0)
