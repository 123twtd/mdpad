// 把纯逻辑模块打包成 CJS，供 node:test 单元测试直接 import（不引入测试框架依赖）
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const entries = {
  searchMatch: 'src/shared/searchMatch.ts',
  pathUtils: 'src/shared/pathUtils.ts',
  markdownCompat: 'src/shared/markdownCompat.ts',
  markdownRenderer: 'src/main/markdownRenderer.ts',
  defaults: 'src/shared/defaults.ts',
  fileCategory: 'src/renderer/src/utils/fileCategory.ts',
  textStats: 'src/renderer/src/utils/textStats.ts',
  contextMenuPosition: 'src/renderer/src/utils/contextMenuPosition.ts',
  contextUsage: 'src/renderer/src/lib/contextUsage.ts',
  imagePath: 'src/renderer/src/lib/imagePath.ts',
  imageRef: 'src/renderer/src/lib/imageRef.ts',
  agentProtocol: 'src/main/agentProtocol.ts',
  agentBridge: 'src/main/agentBridge.ts',
  cliMain: 'src/main/cliMain.ts',
  piHostBridge: 'src/main/piHostBridge.ts',
  diff: 'src/main/diff.ts',
  diffHunks: 'src/shared/diffHunks.ts',
  ecosystemImport: 'src/main/ecosystemImport.ts',
  agentProjects: 'src/main/agentProjects.ts',
  agentManager: 'src/main/agentManager.ts',
  memoryDistill: 'src/main/memoryDistill.ts',
  officePdf: 'src/main/officePdf.ts',
  officeExtensions: 'src/shared/officeExtensions.ts',
  historyStore: 'src/main/historyStore.ts',
  settingsStore: 'src/main/settingsStore.ts',
  modelCatalog: 'src/main/modelCatalog.ts',
  versionCompare: 'src/shared/versionCompare.ts',
  skinManifest: 'src/shared/skinManifest.mjs',
  skinStore: 'src/main/skinStore.ts',
  // 依赖 electron，只能在 electron 进程里跑（tests/image-copy-probe.cjs）
  imageTools: 'src/main/imageTools.ts'
}

await build({
  entryPoints: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, path.join(root, v)])),
  outdir: path.join(root, 'tests', '.build'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outExtension: { '.js': '.cjs' },
  target: 'node18',
  external: ['electron'],
  logLevel: 'silent'
})
console.log('unit bundles ready')
