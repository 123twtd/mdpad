// 为随包分发的图案皮肤生成素材采样（供运行时按真实画面算图案浓度上限）
// 用法：node scripts/generate-skin-samples.mjs
// 产物：src/renderer/src/assets/skins/<id>/samples.json，素材改动后需要重跑。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skinsDir = path.join(root, 'src/renderer/src/assets/skins')

const hostPath = path.join(root, 'tests/.artifacts/veil-main.cjs')
fs.mkdirSync(path.dirname(hostPath), { recursive: true })
fs.writeFileSync(
  hostPath,
  [
    "const { app, BrowserWindow } = require('electron')",
    'app.disableHardwareAcceleration()',
    'app.whenReady().then(() => {',
    "  const win = new BrowserWindow({ show: false, width: 400, height: 300 })",
    "  win.loadURL('data:text/html,<meta charset=\"utf-8\"><title>samples</title>')",
    '})',
    "app.on('window-all-closed', () => app.quit())",
    ''
  ].join('\n')
)

const app = await electron.launch({ executablePath: electronPath, args: [hostPath] })
const page = await app.firstWindow()

try {
  for (const id of fs.readdirSync(skinsDir)) {
    const dir = path.join(skinsDir, id)
    const assetsDir = path.join(dir, 'assets')
    if (!fs.existsSync(assetsDir)) continue

    const samples = {}
    for (const name of fs.readdirSync(assetsDir)) {
      const file = path.join(assetsDir, name)
      const ext = path.extname(name).toLowerCase()
      const mime =
        ext === '.svg'
          ? 'image/svg+xml'
          : ext === '.png'
            ? 'image/png'
            : ext === '.webp'
              ? 'image/webp'
              : 'image/jpeg'
      const cols = ext === '.svg' ? 24 : 48
      const base64 = fs.readFileSync(file).toString('base64')
      const picked = await page.evaluate(
        async ({ b64, mime, cols }) => {
          const img = new Image()
          img.src = `data:${mime};base64,${b64}`
          await img.decode()
          const rows = Math.max(1, Math.round((img.height / img.width) * cols))
          const canvas = document.createElement('canvas')
          canvas.width = cols
          canvas.height = rows
          const ctx = canvas.getContext('2d')
          ctx.drawImage(img, 0, 0, cols, rows)
          const { data } = ctx.getImageData(0, 0, cols, rows)
          const out = []
          for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 8) continue
            out.push([data[i], data[i + 1], data[i + 2]])
          }
          return out
        },
        { b64: base64, mime, cols }
      )
      samples[`assets/${name}`] = picked
      console.log(`${id}/${name}: ${picked.length} 个采样`)
    }

    const target = path.join(dir, 'samples.json')
    fs.writeFileSync(target, JSON.stringify(samples) + '\n', 'utf-8')
    console.log(`→ ${path.relative(root, target)}`)
  }
} finally {
  await app.close()
}
