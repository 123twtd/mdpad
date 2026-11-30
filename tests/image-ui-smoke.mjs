// 图片链路实机冒烟：编辑模式内联 → 查看器切换/裁剪落盘 → 预览右键复制位图
// 用法：先 npm run build，再 node tests/image-ui-smoke.mjs
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const PORT = 9224
const results = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** 读 PNG 的 IHDR 宽高，用来核对缩放图确实按显示比例生成 */
function pngSize(filePath) {
  const buf = fs.readFileSync(filePath)
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}
async function check(name, fn) {
  try {
    results.push({ name, ok: true, detail: (await fn()) ?? '' })
  } catch (err) {
    results.push({ name, ok: false, detail: String(err.message ?? err).slice(0, 220) })
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-img-'))
const dataDir = path.join(tmp, 'data')
const docDir = path.join(tmp, 'docs')
const assetsDir = path.join(docDir, 'assets')
fs.mkdirSync(dataDir, { recursive: true })
fs.mkdirSync(assetsDir, { recursive: true })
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

const sourcePng = path.join(root, 'resources', 'icon-preview.png')
fs.copyFileSync(sourcePng, path.join(assetsDir, 'p1.png'))
fs.copyFileSync(sourcePng, path.join(assetsDir, 'p2.png'))
const docPath = path.join(docDir, 'doc.md')
fs.writeFileSync(docPath, ['# 图片测试', '', '![图一](assets/p1.png)', '', '![图二](assets/p2.png)', ''].join('\n'))

const child = spawn(
  electronPath,
  [path.join(root, 'out', 'main', 'index.js'), docPath, `--remote-debugging-port=${PORT}`],
  {
    env: {
      ...process.env,
      MDPAD_USER_DATA: dataDir,
      MDPAD_TEST_PYTHON: process.env.MDPAD_TEST_PYTHON ?? '',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
    },
    stdio: 'ignore'
  }
)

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
  await sleep(1200)

  await check('编辑模式：本地路径图片内联为缩略图（不再只剩源码）', async () => {
    const count = await page.locator('.md-embed-image').count()
    if (count !== 2) throw new Error(`缩略图=${count}`)
    const src = await page.locator('.md-embed-image img').first().getAttribute('src')
    if (!src?.startsWith('file://')) throw new Error(`src=${src}`)
    return `${count} 张 · ${src.slice(0, 34)}…`
  })

  await check('单击缩略图：打开查看器并显示 1/2，可切换到下一张', async () => {
    await page.locator('.md-embed-image').first().click()
    await sleep(400)
    await page.waitForSelector('.iv', { timeout: 5000 })
    const title = (await page.locator('.iv-title b').textContent())?.trim()
    if (title !== '1 / 2') throw new Error(`标题=${title}`)
    await page.locator('.iv-foot button', { hasText: '下一张' }).click()
    await sleep(300)
    const next = (await page.locator('.iv-title b').textContent())?.trim()
    if (next !== '2 / 2') throw new Error(`切换后=${next}`)
    await page.keyboard.press('ArrowLeft')
    await sleep(300)
    const back = (await page.locator('.iv-title b').textContent())?.trim()
    if (back !== '1 / 2') throw new Error(`← 后=${back}`)
    return `1/2 → 2/2 → 1/2`
  })

  await check('查看器：滚轮缩放改变比例，适应窗口可复位', async () => {
    const box = await page.locator('.iv-frame img').boundingBox()
    if (!box) throw new Error('没有图片区域')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, -240)
    await sleep(300)
    const zoom = (await page.locator('.iv-zoom span').textContent())?.trim()
    if (!zoom || zoom === '100%') throw new Error(`缩放=${zoom}`)
    await page.locator('.iv-bar button', { hasText: '适应' }).click()
    await sleep(300)
    const reset = (await page.locator('.iv-zoom span').textContent())?.trim()
    if (reset !== '100%') throw new Error(`复位后=${reset}`)
    return `滚轮后 ${zoom} → 复位 ${reset}`
  })

  await check('裁剪：拖出选区后写入 assets/ 并把新图插入文档', async () => {
    await page.locator('.iv-bar button', { hasText: '裁剪' }).click()
    await sleep(300)
    const button = page.locator('.iv-foot button', { hasText: '裁剪并插入文档' })
    if (!(await button.count())) throw new Error('未进入裁剪模式')
    const box = await page.locator('.iv-frame img').boundingBox()
    if (!box) throw new Error('没有图片区域')
    const from = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.2 }
    const to = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.7 }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 8 })
    await page.mouse.up()
    await sleep(300)
    const size = (await page.locator('.iv-hint').textContent())?.trim() ?? ''
    if (!/px/.test(size)) throw new Error(`选框尺寸=${size}`)
    await button.click()
    await sleep(900)
    const files = fs.readdirSync(assetsDir).filter((name) => name.startsWith('crop-'))
    if (files.length !== 1) throw new Error(`assets 里的裁剪图=${files.join(',')}`)
    const cropSize = pngSize(path.join(assetsDir, files[0]))
    const shown = size.match(/(\d+)×(\d+)/)
    // 裁剪输出按选框的屏幕尺寸 1:1 出图：插回文档后宽度就是裁出来的那块
    if (!shown || Math.abs(cropSize.width - Number(shown[1])) > 2) {
      throw new Error(`裁剪图 ${cropSize.width}×${cropSize.height}，选框显示 ${size}`)
    }
    const widgets = await page.locator('.md-embed-image').count()
    if (widgets !== 3) throw new Error(`插入后缩略图=${widgets}`)
    return `${size} · ${files[0]} = ${cropSize.width}×${cropSize.height} · 缩略图 ${widgets} 张`
  })

  await check('Esc 关闭查看器', async () => {
    await page.keyboard.press('Escape')
    await sleep(300)
    if (await page.locator('.iv').count()) throw new Error('查看器仍在')
    return '已关闭'
  })

  await check('写入缩放图：按当前比例生成新图并插入文档', async () => {
    await page.locator('.md-embed-image').first().click()
    await sleep(400)
    await page.waitForSelector('.iv', { timeout: 5000 })
    const box = await page.locator('.iv-frame img').boundingBox()
    if (!box) throw new Error('没有图片区域')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 5; i++) {
      await page.mouse.wheel(0, -120)
      await sleep(80)
    }
    const zoomText = (await page.locator('.iv-zoom span').textContent())?.trim() ?? ''
    const percent = Number(zoomText.replace('%', ''))
    if (!percent || percent <= 100) throw new Error(`缩放=${zoomText}`)
    const hint = (await page.locator('.iv-hint').textContent())?.trim() ?? ''
    const natural = Number(hint.split('×')[0])
    if (!natural) throw new Error(`自然尺寸=${hint}`)
    await page.locator('.iv-bar button', { hasText: '写入缩放图' }).click()
    await sleep(1000)
    const scaled = fs.readdirSync(assetsDir).filter((name) => name.startsWith('scaled-'))
    if (scaled.length !== 1) throw new Error(`assets 里的缩放图=${scaled.join(',')}`)
    const size = pngSize(path.join(assetsDir, scaled[0]))
    const expectWidth = Math.round(natural * percent / 100)
    if (Math.abs(size.width - expectWidth) > 2) throw new Error(`宽=${size.width}，期望=${expectWidth}`)
    const widgets = await page.locator('.md-embed-image').count()
    if (widgets !== 4) throw new Error(`插入后缩略图=${widgets}`)
    await page.keyboard.press('Escape')
    await sleep(300)
    return `${zoomText} → ${size.width}×${size.height} · 缩略图 ${widgets} 张`
  })

  await check('预览模式：右键图片菜单含「复制图片 / 打开图片查看器」', async () => {
    await page.keyboard.press('Control+2')
    await sleep(600)
    const img = page.locator('.preview-content img').first()
    await img.click({ button: 'right' })
    await sleep(300)
    const menu = page.locator('.ctx-menu:visible')
    const text = (await menu.textContent()) ?? ''
    if (!text.includes('复制图片') || !text.includes('打开图片查看器')) throw new Error(`菜单=${text}`)
    if (!text.includes('复制图片地址')) throw new Error('缺少复制图片地址')

    await menu.locator('.ctx-item', { hasText: '复制图片' }).first().click()
    await sleep(600)
    const notice = (await page.locator('.preview-copy-notice').textContent())?.trim()
    if (!notice?.includes('已复制图片')) throw new Error(`提示=${notice}`)
    return `菜单完整 · ${notice}`
  })

  await check('预览模式：图片按正文宽度自适应，不撑出分栏', async () => {
    const box = await page.locator('.preview-content').boundingBox()
    const img = await page.locator('.preview-content img').first().boundingBox()
    if (!box || !img) throw new Error('取不到布局')
    if (img.width > box.width + 2) throw new Error(`图片 ${img.width} > 正文 ${box.width}`)
    return `图片 ${Math.round(img.width)} / 正文 ${Math.round(box.width)}`
  })

  await check('预览模式：查看器可前后切换（同一份图片清单）', async () => {
    const img = page.locator('.preview-content img').first()
    await img.click({ button: 'right' })
    await sleep(300)
    await page.locator('.ctx-menu:visible .ctx-item', { hasText: '打开图片查看器' }).click()
    await sleep(400)
    const title = (await page.locator('.iv-title b').textContent())?.trim()
    if (!title?.endsWith('/ 4')) throw new Error(`图片总数=${title}`)
    await page.keyboard.press('ArrowRight')
    await sleep(300)
    const after = (await page.locator('.iv-title b').textContent())?.trim()
    if (after !== '2 / 4') throw new Error(`切换后=${after}`)
    await page.keyboard.press('Escape')
    await sleep(200)
    return `1/4 → 2/4`
  })
} catch (err) {
  results.push({ name: '测试执行', ok: false, detail: String(err.message ?? err).slice(0, 300) })
} finally {
  try { await browser?.close() } catch {}
  try { child.kill() } catch {}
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
console.log(`\n图片 UI 冒烟: ${results.length - fail}/${results.length} 通过`)
process.exit(fail ? 1 : 0)
