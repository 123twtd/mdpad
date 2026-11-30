import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

/**
 * 应用版本。
 *
 * 未打包直接运行 `electron out/main/index.js` 时，Electron 会把入口脚本当作 app，
 * `app.getVersion()` 返回的是 **Electron 自身的版本**（例如 44.2.0），不是 package.json 里的
 * 应用版本。这会让设置面板显示错误版本、并把更新导引的「已看过版本」记成 Electron 版本，
 * 因此开发态优先读项目 package.json，打包后仍用 app.getVersion()。
 */
function resolveAppVersion(): string {
  if (!app.isPackaged) {
    try {
      const pkgPath = path.join(__dirname, '..', '..', 'package.json')
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown }
      if (typeof pkg.version === 'string' && /^\d/.test(pkg.version)) return pkg.version
    } catch {
      // 读不到就退回 Electron 版本，至少不会抛错
    }
  }
  return app.getVersion()
}

export const APP_VERSION = resolveAppVersion()