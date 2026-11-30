/**
 * 真实主进程图片能力冒烟：直接调用 src/main/imageTools.ts 编译后的实现，
 * 验证「复制图片」写进系统剪贴板的是 PNG 位图（而不是文本/乱码），
 * 以及裁剪结果能落到文档目录的 assets/ 下。
 *
 * 用法：node tests/build-for-tests.mjs && npx electron tests/image-copy-probe.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, clipboard, nativeImage } = require('electron')

const root = path.resolve(__dirname, '..')
const { copyImageToClipboard, saveImageData } = require(path.join(root, 'tests', '.build', 'imageTools.cjs'))

const PNG_PATH = path.join(root, 'resources', 'icon-preview.png')
const results = []
const record = (name, ok, detail) => results.push({ name, ok, detail })

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-image-'))
  const docPath = path.join(tmp, 'doc.md')
  fs.writeFileSync(docPath, '# t\n')

  // 1) 本地文件 → 位图剪贴板
  const copyPath = await copyImageToClipboard(PNG_PATH)
  record('复制：本地路径写入位图', copyPath.ok, copyPath.message)

  const items = await clipboard.read()
  const hasPng = items.some((it) => it.types.includes('image/png'))
  const textAfter = await clipboard.readText()
  record('剪贴板：只含 PNG、没有文本残留', hasPng && textAfter === '', `types=${items.map((i) => i.types.join('+')).join(',')} text=${JSON.stringify(textAfter)}`)

  const pngBlob = await items.find((it) => it.types.includes('image/png')).getType('image/png')
  const buffer = Buffer.from(await pngBlob.arrayBuffer())
  const back = nativeImage.createFromBuffer(buffer)
  const dims = back.getSize()
  record('回读：仍是可解码图片', !back.isEmpty() && dims.width > 0, `${dims.width}x${dims.height}`)

  // 2) file:// 形式的地址（查看器里拿到的就是这种）
  const fileUrl = `file:///${PNG_PATH.replace(/\\/g, '/')}`
  const copyUrl = await copyImageToClipboard(fileUrl)
  record('复制：file:// 地址可用', copyUrl.ok, copyUrl.message)

  // 3) data URL
  const dataUrl = `data:image/png;base64,${fs.readFileSync(PNG_PATH).toString('base64')}`
  const copyData = await copyImageToClipboard(dataUrl)
  record('复制：data URL 可用', copyData.ok, copyData.message)

  // 4) 裁剪 / 缩放结果落盘
  const saved = saveImageData(dataUrl, docPath, 'crop')
  const exists = Boolean(saved.ok && saved.path && fs.existsSync(path.join(tmp, saved.path)))
  record('保存：写入文档同目录 assets/', exists, `${saved.message} → ${saved.path}`)

  const bad = saveImageData('data:image/png;base64,@@bad@@', docPath, 'crop')
  record('保存：非法数据被拒绝', !bad.ok, bad.message)

  // 5) 读不到的地址
  const missing = await copyImageToClipboard(path.join(tmp, 'nope.png'))
  record('复制：缺失文件明确失败', !missing.ok, missing.message)

  fs.rmSync(tmp, { recursive: true, force: true })

  let fail = 0
  for (const r of results) {
    if (!r.ok) fail++
    console.log(`${r.ok ? 'PASS' : 'FAIL'} | ${r.name}${r.detail ? ' | ' + r.detail : ''}`)
  }
  console.log(`\n图片能力冒烟: ${results.length - fail}/${results.length} 通过`)
  app.exit(fail ? 1 : 0)
})
