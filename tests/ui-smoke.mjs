// MdPad 实机 UI 冒烟测试：Electron + CDP（playwright-core）
// 用法：先 npm run build，再 node tests/ui-smoke.mjs
// 隔离：子进程 APPDATA 指向临时目录，不污染真实用户数据与单实例锁
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 更新导引按“已看过的版本”判断：种子必须跟 package.json 同步，否则首启弹窗会挡住标题栏
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const PORT = 9223
const results = []
async function check(name, fn) {
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail: detail ?? '' })
  } catch (err) {
    results.push({ name, ok: false, detail: String(err.message ?? err).slice(0, 200) })
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-ui-'))
// Electron 的 appData 走系统 Known Folder，不认 APPDATA 环境变量；
// 用应用自身支持的 MDPAD_USER_DATA 才能真正隔离配置与单实例锁。
const dataDir = path.join(tmp, 'data')
fs.mkdirSync(dataDir, { recursive: true })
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

  async function openSettingsFromMenu() {
    await page.locator('.tb-menus .tb-settings-button').click()
    await page.waitForSelector('.settings-dialog', { timeout: 10000 })
    await sleep(400)
  }

  await check('启动：主界面渲染且无首启导引遮挡', async () => {
    const overlays = await page.locator('.el-overlay:visible').count()
    if (overlays > 0) throw new Error(`存在 ${overlays} 个遮挡弹窗`)
    if (!(await page.locator('.tab-bar').count())) throw new Error('缺少标签栏')
    return 'title-bar / tab-bar 就绪'
  })

  await check('默认图标为 E（米白衬线），标题栏品牌底随之渲染', async () => {
    const look = await page.locator('.app-logo').evaluate((el) => ({
      bg: getComputedStyle(el).backgroundImage,
      text: el.textContent?.trim() ?? '',
      weight: getComputedStyle(el).fontWeight
    }))
    if (!look.bg.includes('linear-gradient')) throw new Error(`logo 底色=${look.bg}`)
    if (!/247, 244, 237/.test(look.bg)) throw new Error(`默认应为米白底：${look.bg}`)
    if (look.text !== 'M') throw new Error(`字形=${look.text}`)
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.locator('.title-bar').screenshot({ path: path.join(root, 'tests', '.artifacts', 'titlebar.png') })
    return `${look.text} / 米白底 / ${look.weight}`
  })

  await check('侧栏模块标题：同一平面分区带，折叠后由相邻模块补满且展开可复位', async () => {
    const categoryHead = page.locator('.category-tree > .categorized-head')
    await categoryHead.waitFor({ state: 'visible', timeout: 8000 })
    const before = await categoryHead.boundingBox()
    if (!before) throw new Error('分类标题不可见')
    const toolbar = await page.locator('.category-toolbar').boundingBox()
    if (!toolbar || toolbar.y < before.y + before.height - 1) throw new Error('搜索/操作区跑到分类标题上方')
    await page.locator('.category-collapse-btn').click()
    await page.locator('.category-compact').waitFor({ state: 'visible', timeout: 5000 })
    const collapsed = await page.locator('.category-compact').boundingBox()
    if (!collapsed) throw new Error('分类收起标题不可见')
    const sidebar = await page.locator('.sidebar').boundingBox()
    const lastModule = await page.locator('.sidebar-module').last().boundingBox()
    if (!sidebar || !lastModule || Math.abs(lastModule.y + lastModule.height - (sidebar.y + sidebar.height)) > 2) {
      throw new Error(`折叠后底部留白 ${JSON.stringify({ sidebar, lastModule })}`)
    }
    await page.locator('.category-compact .compact-toggle').click()
    await categoryHead.waitFor({ state: 'visible', timeout: 5000 })
    const after = await categoryHead.boundingBox()
    if (!after || Math.abs(after.y - before.y) > 1) throw new Error(`展开后标题未复位 ${after?.y} → ${before.y}`)
    const looks = await page
      .locator('.ai-side .compact-head, .category-tree > .categorized-head, .history-head')
      .evaluateAll((els) =>
        els.map((el) => {
          const style = getComputedStyle(el)
          return { radius: style.borderTopLeftRadius, height: Math.round(el.getBoundingClientRect().height), edge: style.borderLeftWidth }
        })
      )
    if (looks.some((item) => item.radius !== '0px' || item.height !== 34)) {
      throw new Error(`模块标题样式不一致：${JSON.stringify(looks)}`)
    }
    if (looks.some((item) => parseFloat(item.edge) > 0.01)) {
      throw new Error(`模块标题仍带左侧强调线：${JSON.stringify(looks)}`)
    }
    return `标题 y=${Math.round(before.y)} / 工具栏在下方 / 3 个模块纯平面标题`
  })

  await check('设置 → 外观：6 枚图标可选，点击立即改变标题栏品牌标识', async () => {
    await openSettingsFromMenu()
    await sleep(500)
    const opts = page.locator('.icon-option')
    const count = await opts.count()
    if (count !== 6) throw new Error(`图标卡片数=${count}`)
    await opts.nth(0).click()
    await sleep(300)
    const dark = await page.locator('.app-logo').evaluate((el) => getComputedStyle(el).backgroundImage)
    if (!/60, 71, 99/.test(dark)) throw new Error(`切到 A 后底色=${dark}`)
    await opts.nth(4).click()
    await sleep(300)
    const back = await page.locator('.app-logo').evaluate((el) => getComputedStyle(el).backgroundImage)
    if (!/247, 244, 237/.test(back)) throw new Error(`切回 E 后底色=${back}`)
    const saved = await page.evaluate(() => window.mdpad.settings.get())
    if (saved.appIcon !== 'e') throw new Error(`持久化值=${saved.appIcon}`)
    await page.keyboard.press('Escape')
    await sleep(400)
    return '6 枚可选 / A ↔ E 生效 / 已持久化'
  })

  await check('奶油主题：设置层用细分隔线区分导航与内容', async () => {
    await openSettingsFromMenu()
    await sleep(400)
    let detail = ''
    try {
      // 皮肤画廊是统一的一批（随包 18 套 + 导入包）；测试先固定浅色，避免跟随系统时落到深色
      await page.locator('.appearance-segment button', { hasText: '浅色' }).click()
      await sleep(350)
      await page.locator('.skin-card-main', { hasText: '奶油柔光' }).click()
      await sleep(500)
      const layers = await page.locator('.settings-nav').evaluate((nav) => {
        const navStyle = getComputedStyle(nav)
        return {
          navBorder: navStyle.borderRightColor,
          navBorderWidth: navStyle.borderRightWidth
        }
      })
      if (parseFloat(layers.navBorderWidth) < 0.5) throw new Error(`导航分隔线=${layers.navBorderWidth}`)
      if (!layers.navBorder || layers.navBorder.includes('rgba(0, 0, 0, 0)')) throw new Error(`导航分隔线颜色=${layers.navBorder}`)
      fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
      await page.locator('.settings-dialog').screenshot({
        path: path.join(root, 'tests', '.artifacts', 'settings-cream.png')
      })
      detail = `分隔线 ${layers.navBorderWidth} / ${layers.navBorder}`
      return detail
    } finally {
      const plain = page.locator('.skin-card-main', { hasText: '极简留白' })
      if (await plain.count()) await plain.click().catch(() => {})
      await sleep(300)
      await page.keyboard.press('Escape')
      await sleep(400)
    }
  })

  await check('设置窗固定外壳：切换分组不位移，外观是一个统一皮肤画廊', async () => {
    await openSettingsFromMenu()
    await sleep(400)
    const readFrame = () =>
      page.locator('.settings-dialog').evaluate((el) => {
        const box = el.getBoundingClientRect()
        return { top: box.top, height: box.height, bottom: box.bottom }
      })
    try {
      const before = await readFrame()
      const cards = await page.locator('.skin-card').count()
      if (cards !== 18) throw new Error(`外观皮肤卡=${cards}，应是统一画廊里的 18 套随包皮肤`)
      const scroll = await page.locator('.settings-panel').evaluate((el) => ({
        client: el.clientHeight,
        scroll: el.scrollHeight,
        overflow: getComputedStyle(el).overflowY
      }))
      if (scroll.overflow !== 'auto') throw new Error(`内容区 overflow=${scroll.overflow}`)
      // 固定外壳约束的是窗口，不是内容高度：外观页新增图标/主题/AI 面板样式后允许在面板内滚动。
      await page.locator('.nav-item', { hasText: '启动' }).click()
      await sleep(250)
      const middle = await readFrame()
      await page.locator('.nav-item', { hasText: '历史记录' }).click()
      await sleep(600)
      const history = await readFrame()
      await page.locator('.nav-item', { hasText: '外观' }).click()
      await sleep(300)
      const after = await readFrame()
      for (const [label, box] of [['启动', middle], ['历史记录', history], ['返回外观', after]]) {
        if (Math.abs(box.top - before.top) > 1 || Math.abs(box.height - before.height) > 1) {
          throw new Error(`${label}后窗口位移/变高：${JSON.stringify({ before, box })}`)
        }
      }
      fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
      await page.locator('.settings-dialog').screenshot({
        path: path.join(root, 'tests', '.artifacts', 'settings-fixed.png')
      })
      return `固定 ${Math.round(before.height)}px / 主题 ${cards} 套 / 内容 ${scroll.scroll}→${scroll.client}`
    } finally {
      // 单项失败也必须关掉弹窗，否则后续检查全部被遮罩挡住，形成假性连锁失败。
      await page.keyboard.press('Escape')
      await sleep(300)
    }
  })

  await check('设置 → 布局：侧栏选项独立分组，窗口保持同一高度', async () => {
    await openSettingsFromMenu()
    await sleep(400)
    const before = await page.locator('.settings-dialog').evaluate((el) => el.getBoundingClientRect().height)
    await page.locator('.nav-item', { hasText: '布局' }).click()
    await sleep(250)
    const rows = await page.locator('.settings-panel .row').count()
    const orderBlocks = await page.locator('.settings-panel .module-order-block').count()
    if (rows + orderBlocks !== 5) throw new Error(`布局选项=${rows}+${orderBlocks}`)
    const after = await page.locator('.settings-dialog').evaluate((el) => el.getBoundingClientRect().height)
    if (Math.abs(after - before) > 1) throw new Error(`布局页窗口高度 ${before}→${after}`)
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.locator('.settings-dialog').screenshot({
      path: path.join(root, 'tests', '.artifacts', 'settings-layout.png')
    })
    await page.keyboard.press('Escape')
    await sleep(300)
    return `5 项侧栏设置 / 窗口 ${Math.round(after)}px`
  })

  await check('Ctrl+N 新建标签并更新窗口标题', async () => {
    await page.keyboard.press('Control+n')
    await sleep(400)
    const n = await page.locator('.tab-item').count()
    if (n !== 1) throw new Error(`标签数=${n}`)
    const title = await page.title()
    if (!title.includes('无标题')) throw new Error(`title=${title}`)
    return title
  })

  await check('输入内容后标题出现未保存标记 ●', async () => {
    const diag = await page.evaluate(() => ({
      tabs: document.querySelectorAll('.tab-item').length,
      cmContent: document.querySelectorAll('.cm-content').length,
      cmEditor: document.querySelectorAll('.cm-editor').length,
      active: document.querySelector('.tab-item.active')?.textContent?.trim() ?? 'none'
    }))
    if (!diag.cmContent) throw new Error(`诊断=${JSON.stringify(diag)}`)
    await page.locator('.cm-content').click()
    await page.keyboard.type('# 标题测试\n正文内容', { delay: 10 })
    await sleep(400)
    const title = await page.title()
    if (!title.startsWith('●')) throw new Error(`title=${title} 诊断=${JSON.stringify(diag)}`)
    return title
  })

  await check('Ctrl+= / Ctrl+0 字号缩放与重置', async () => {
    await page.keyboard.press('Control+=')
    await sleep(200)
    let bar = await page.locator('.status-bar').textContent()
    if (!bar.includes('字号 15')) throw new Error(`放大后: ${bar}`)
    await page.keyboard.press('Control+0')
    await sleep(200)
    bar = await page.locator('.status-bar').textContent()
    if (!bar.includes('14')) throw new Error(`重置后: ${bar}`)
    return '15 → 14'
  })

  await check('更多菜单：打开 / 键盘导航 / Esc 关闭并回焦', async () => {
    await page.locator('.more-wrap .more-button').click()
    await sleep(200)
    if (!(await page.locator('.more-menu:visible').count())) throw new Error('菜单未打开')
    await page.keyboard.press('ArrowDown')
    const focused = await page.evaluate(() => document.activeElement?.className ?? '')
    if (!String(focused).includes('more-item')) throw new Error(`焦点=${focused}`)
    await page.keyboard.press('Escape')
    await sleep(200)
    if (await page.locator('.more-menu:visible').count()) throw new Error('Esc 未关闭')
    const back = await page.evaluate(() => document.activeElement?.className ?? '')
    if (!String(back).includes('more-button')) throw new Error(`回焦=${back}`)
    return '导航与回焦正常'
  })

  await check('标签右键菜单：含保存项，Esc 可关闭', async () => {
    await page.locator('.tab-item').first().click({ button: 'right' })
    await sleep(200)
    const menu = page.locator('.ctx-menu:visible')
    if (!(await menu.count())) throw new Error('菜单未打开')
    const text = await menu.textContent()
    if (!text.includes('保存')) throw new Error('缺少保存项')
    await page.keyboard.press('Escape')
    await sleep(200)
    if (await page.locator('.ctx-menu:visible').count()) throw new Error('Esc 未关闭')
    return '保存项存在'
  })

  await check('纯预览 Ctrl+F 查找条：计数与 Esc 关闭', async () => {
    await page.keyboard.press('Control+2')
    await sleep(600)
    await page.keyboard.press('Control+f')
    await sleep(300)
    if (!(await page.locator('.preview-find:visible').count())) throw new Error('查找条未打开')
    await page.locator('.preview-find-input').fill('标题')
    await sleep(500)
    const count = await page.locator('.preview-find-count').textContent()
    if (!count.includes('1 / 1')) throw new Error(`计数=${count}`)
    await page.keyboard.press('Escape')
    await sleep(200)
    if (await page.locator('.preview-find:visible').count()) throw new Error('Esc 未关闭')
    return count.trim()
  })

  await check('分栏：编辑与预览页眉同高，分隔条不压内容', async () => {
    await page.keyboard.press('Control+3')
    await sleep(600)
    const editorHead = page.locator('.split-editor-head')
    const previewHead = page.locator('.preview-toolbar')
    if (!(await editorHead.count()) || !(await previewHead.count())) {
      throw new Error('分栏页眉缺失')
    }
    const [editorBox, previewBox, dividerBox] = await Promise.all([
      editorHead.boundingBox(),
      previewHead.boundingBox(),
      page.locator('.split-divider').boundingBox()
    ])
    if (!editorBox || !previewBox || !dividerBox) throw new Error('分栏布局未生成')
    if (Math.abs(editorBox.height - previewBox.height) > 1) {
      throw new Error(`页眉高度不一致：${editorBox.height} / ${previewBox.height}`)
    }
    if (Math.abs(editorBox.y - previewBox.y) > 1) {
      throw new Error(`页眉未对齐：${editorBox.y} / ${previewBox.y}`)
    }
    if (Math.abs(dividerBox.width - 7) > 1) throw new Error(`分隔条宽度=${dividerBox.width}`)
    fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
    await page.screenshot({ path: path.join(root, 'tests', '.artifacts', 'split-page.png') })
    return `页眉 ${editorBox.height}px / 分隔条 ${dividerBox.width}px`
  })

  await check('编辑区右键菜单：含粘贴/查找替换，Esc 可关闭', async () => {
    await page.keyboard.press('Control+1')
    await sleep(400)
    await page.locator('.cm-content').click({ button: 'right' })
    await sleep(200)
    const menu = page.locator('.ctx-menu:visible')
    if (!(await menu.count())) throw new Error('菜单未打开')
    const text = await menu.textContent()
    if (!text.includes('粘贴') || !text.includes('查找替换')) throw new Error(`菜单项缺失: ${text}`)
    await page.keyboard.press('Escape')
    await sleep(200)
    if (await page.locator('.ctx-menu:visible').count()) throw new Error('Esc 未关闭')
    return '粘贴/查找替换存在'
  })

  await check('Alt+→ 移动标签顺序', async () => {
    await page.keyboard.press('Control+n')
    await sleep(400)
    const before = await page.locator('.tab-item.active').getAttribute('data-tab-id')
    await page.keyboard.press('Alt+ArrowRight')
    await sleep(300)
    const ids = await page.locator('.tab-item').evaluateAll((els) => els.map((e) => e.getAttribute('data-tab-id')))
    if (ids[1] !== before) throw new Error(`顺序=${ids.join(',')}`)
    return '活动标签移到第 2 位'
  })

  await check('弹窗隔离全局快捷键：设置打开时 Ctrl+N 无效', async () => {
    await openSettingsFromMenu()
    await sleep(400)
    try {
      // AI 已迁到独立工作台，设置页只保留工作台 / 编辑器 / 历史。
      const settingsHead = String(await page.locator('.settings-head-copy').textContent())
      if (!settingsHead.includes('设置') || !settingsHead.includes('工作台')) {
        throw new Error(`设置页眉=${settingsHead}`)
      }
      const navWidth = await page.locator('.settings-nav').evaluate((el) => el.getBoundingClientRect().width)
      if (navWidth < 140) throw new Error(`设置导航宽度=${navWidth}`)
      fs.mkdirSync(path.join(root, 'tests', '.artifacts'), { recursive: true })
      await page.locator('.settings-dialog').screenshot({
        path: path.join(root, 'tests', '.artifacts', 'settings-page.png')
      })
      const before = await page.locator('.tab-item').count()
      await page.keyboard.press('Control+n')
      await sleep(300)
      const after = await page.locator('.tab-item').count()
      if (after !== before) throw new Error(`标签数 ${before}→${after}`)
      return `页眉存在 / 导航 ${Math.round(navWidth)}px / 快捷键被隔离`
    } finally {
      await page.keyboard.press('Escape')
      await sleep(300)
    }
  })

  await check('Ctrl+W 关闭标签', async () => {
    const before = await page.locator('.tab-item').count()
    await page.keyboard.press('Control+w')
    await sleep(400)
    const after = await page.locator('.tab-item').count()
    if (after !== before - 1) throw new Error(`${before}→${after}`)
    return `${before}→${after}`
  })
} catch (err) {
  results.push({ name: '测试执行', ok: false, detail: String(err.message ?? err).slice(0, 300) })
} finally {
  try { await browser?.close() } catch {}
  try { child.kill() } catch {}
  // Chromium 缓存文件在进程退出后仍有短暂占用，删不掉就留给系统临时目录清理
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
console.log(`\nUI 冒烟: ${results.length - fail}/${results.length} 通过`)
process.exit(fail ? 1 : 0)