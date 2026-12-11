// MdPad 纯逻辑单元测试：node --test tests/unit.test.mjs（先运行 tests/build-for-tests.mjs）
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '.build')
const bridge = require(path.join(dir, 'agentBridge.cjs'))
const cliMain = require(path.join(dir, 'cliMain.cjs'))
const piHostBridge = require(path.join(dir, 'piHostBridge.cjs'))
const { matchSearchText, isAsciiPinyinQuery } = require(path.join(dir, 'searchMatch.cjs'))
const { normalizePathKey, fileNameOf } = require(path.join(dir, 'pathUtils.cjs'))
const { normalizeTabSize, normalizeLeadingTabs } = require(path.join(dir, 'markdownCompat.cjs'))
const { clampSidebarWidth, DEFAULT_SETTINGS } = require(path.join(dir, 'defaults.cjs'))
const { detectFileCategory, getFileCategoryLabel } = require(path.join(dir, 'fileCategory.cjs'))
const { countChars } = require(path.join(dir, 'textStats.cjs'))
const { fitContextMenuPosition } = require(path.join(dir, 'contextMenuPosition.cjs'))
const { buildContextUsage } = require(path.join(dir, 'contextUsage.cjs'))
const { normalizeAgentConfig,
  buildKernelArgs,
  compactInlineImages,
  parseEventLine,
  detectTaskMode,
  detectAllowOverwrite,
  DEFAULT_AGENT_CONFIG
} = require(path.join(dir, 'agentProtocol.cjs'))
const { diffWorkspace, lineDiff, snapshotWorkspace } = require(path.join(dir, 'diff.cjs'))
const { buildMemoryDistillMessages, parseMemoryBatch } = require(path.join(dir, 'memoryDistill.cjs'))
const { exportOfficePdf } = require(path.join(dir, 'officePdf.cjs'))
const { OFFICE_EXTENSION_SET } = require(path.join(dir, 'officeExtensions.cjs'))
const { resolveImageSrc, toDisplaySrc, dirOf, normalizePath } = require(path.join(dir, 'imagePath.cjs'))
const { scanImageRefs, looksLikeImage, unwrapImageSrc, imageExtLabel } = require(path.join(dir, 'imageRef.cjs'))
const { compareVersions, isVersionNewer } = require(path.join(dir, 'versionCompare.cjs'))

test('versionCompare：GitHub 版本比较与预发布顺序', () => {
  assert.equal(compareVersions('v1.7.1', '1.7.0'), 1)
  assert.equal(compareVersions('1.7.0', 'v1.7.1'), -1)
  assert.equal(compareVersions('1.7.0', '1.7.0'), 0)
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1)
  assert.equal(compareVersions('2.0.0-beta.1', '2.0.0'), -1)
  assert.ok(compareVersions('2.0.0-beta.2', '2.0.0-beta.10') < 0)
  assert.equal(isVersionNewer('v1.8.0', '1.7.1'), true)
  assert.equal(isVersionNewer('1.7.0', '1.7.1'), false)
})

test('imagePath：编辑与预览共用同一套图片地址解析', () => {
  assert.equal(dirOf('F:/docs/a.md'), 'F:/docs')
  assert.equal(dirOf('F:\\docs\\a.md'), 'F:\\docs')
  assert.equal(normalizePath('F:/docs/./x/../assets/a.png'), 'F:/docs/assets/a.png')
  assert.equal(resolveImageSrc('assets/a.png', 'F:/docs/a.md'), 'file:///F:/docs/assets/a.png')
  assert.equal(resolveImageSrc('F:/docs/assets/a.png', 'F:/docs/a.md'), 'file:///F:/docs/assets/a.png')
  // 已有协议保持原样（返回 null 表示"不改写"）
  assert.equal(resolveImageSrc('https://x/a.png', 'F:/docs/a.md'), null)
  assert.equal(resolveImageSrc('data:image/png;base64,AAA', 'F:/docs/a.md'), null)
  // 没有文档路径时不能瞎猜，退回原样
  assert.equal(toDisplaySrc('assets/a.png', null), 'assets/a.png')
  assert.equal(toDisplaySrc('data:image/png;base64,AAA', 'F:/docs/a.md'), 'data:image/png;base64,AAA')
})

test('imageRef：只把真正的图片引用交给内联渲染', () => {
  assert.equal(looksLikeImage('assets/a.png'), true)
  assert.equal(looksLikeImage('assets/a.PNG?raw=1'), true)
  assert.equal(looksLikeImage('https://cdn.x/a'), true)
  assert.equal(looksLikeImage('data:image/webp;base64,AAA'), true)
  assert.equal(looksLikeImage('notes.md'), false)
  assert.equal(unwrapImageSrc('<assets/a b.png>'), 'assets/a b.png')
  assert.equal(imageExtLabel('assets/a.png'), 'PNG')
  assert.equal(imageExtLabel('https://cdn.x/a'), 'LINK')

  const refs = scanImageRefs('前 ![](assets/a.png) 中 ![图二](<assets/b 2.jpg>) 后 ![文档](notes.md)')
  assert.equal(refs.length, 2)
  assert.equal(refs[0].src, 'assets/a.png')
  assert.equal(refs[0].alt, 'image')
  assert.equal(refs[1].src, 'assets/b 2.jpg')
  assert.equal(refs[1].alt, '图二')
  assert.equal(refs[1].index, '前 ![](assets/a.png) 中 '.length)
})

test('searchMatch：中文子串 / 全拼 / 首字母 / 混输 / 不命中', () => {
  assert.equal(matchSearchText('谓我何求', '谓我').hit, true)
  assert.equal(matchSearchText('谓我何求', 'weiwoheqiu').hit, true)
  assert.equal(matchSearchText('谓我何求', 'wwhq').hit, true)
  assert.equal(matchSearchText('谓我何求', '谓wo').hit, true)
  assert.equal(matchSearchText('谓我何求', 'xyz').hit, false)
  assert.equal(matchSearchText('MdPad 工作台', 'mdpad').hit, true)
  assert.equal(isAsciiPinyinQuery('wqhq'), true)
  assert.equal(isAsciiPinyinQuery('谓wo'), false)
})

test('pathUtils：大小写与斜杠归一后视为同一文件', () => {
  assert.equal(normalizePathKey('F:\\Docs\\A.md'), normalizePathKey('f:/docs/a.md'))
  assert.equal(normalizePathKey('F:\\\\Docs//A.md'), normalizePathKey('f:/docs/a.md'))
  assert.equal(fileNameOf('F:\\Docs\\A.md'), 'A.md')
  assert.equal(fileNameOf('/tmp/docs/a.md'), 'a.md')
  assert.equal(fileNameOf('a.md'), 'a.md')
})

test('markdownCompat：tabSize 归一与行首 Tab 展开、代码块保持原样', () => {
  assert.equal(normalizeTabSize(0), 4)
  assert.equal(normalizeTabSize(99), 8)
  assert.equal(normalizeTabSize(NaN), 4)
  assert.equal(normalizeTabSize(2), 2)
  assert.equal(normalizeLeadingTabs('\tx', 2), '  x')
  assert.equal(normalizeLeadingTabs('```\n\tx\n```', 2), '```\n\tx\n```')
  assert.equal(normalizeLeadingTabs('a\r\nb'), 'a\nb')
})

test('defaults：侧栏宽度夹取与默认值一致', () => {
  assert.equal(clampSidebarWidth(100), 240)
  assert.equal(clampSidebarWidth(999), 420)
  assert.equal(clampSidebarWidth(Number.NaN), DEFAULT_SETTINGS.sidebarWidth)
  assert.equal(clampSidebarWidth(300.4), 300)
})

test('fileCategory：扩展名分类与标签', () => {
  assert.equal(detectFileCategory('a.MD'), 'markdown')
  assert.equal(detectFileCategory('a.json'), 'json')
  assert.equal(detectFileCategory('run.ps1'), 'text')
  assert.equal(detectFileCategory('a.bin'), 'other')
  assert.equal(getFileCategoryLabel('markdown'), 'Markdown')
})

test('textStats：字符按码点计数，空白是否计入由调用方明确选择', () => {
  assert.equal(countChars('a b\n中'), 5)
  assert.equal(countChars('a b\n中', true), 3)
  assert.equal(countChars('😀'), 1)
  assert.equal(countChars(' \n\t', true), 0)
})

test('contextMenuPosition：边缘翻转与夹取', () => {
  globalThis.window = { innerWidth: 1000, innerHeight: 800 }
  const el = { getBoundingClientRect: () => ({ width: 200, height: 300 }) }
  assert.deepEqual(fitContextMenuPosition(el, 950, 750), { left: 750, top: 442 })
  assert.deepEqual(fitContextMenuPosition(el, 10, 10), { left: 10, top: 10 })
  assert.equal(fitContextMenuPosition(null, 10, 10), null)
  delete globalThis.window
})

test('agentProtocol：配置只认已知字段并夹取越界值', () => {
  const normalized = normalizeAgentConfig({
    kernelRoot: '  F:/kernel  ',
    workspaceRoot: 'F:/docs',
    maxSteps: 999,
    maxSeconds: -5,
    demo: false,
    allowWrite: 'yes',
    extra: 'drop-me'
  })
  assert.equal(normalized.kernelRoot, 'F:/kernel')
  assert.equal(normalized.maxSteps, 60)
  assert.equal(normalized.maxSeconds, 0)
  assert.equal(normalized.demo, false)
  assert.equal(normalized.allowWrite, false)
  assert.equal(normalized.delegate, DEFAULT_AGENT_CONFIG.delegate)
  assert.equal('extra' in normalized, false)

  const fromGarbage = normalizeAgentConfig(null, { ...DEFAULT_AGENT_CONFIG, workspaceRoot: 'F:/keep' })
  assert.equal(fromGarbage.workspaceRoot, 'F:/keep')
  assert.equal(fromGarbage.maxSteps, 20)
  assert.equal(fromGarbage.baseUrl, '')
  assert.equal(fromGarbage.model, '')
  assert.equal(fromGarbage.apiKey, '')

  const model = normalizeAgentConfig({ baseUrl: ' https://x.dev/v1 ', model: 'm1', apiKey: 'sk-1' })
  assert.equal(model.baseUrl, 'https://x.dev/v1')
  assert.equal(model.model, 'm1')
  assert.equal(model.apiKey, 'sk-1')

  assert.equal(normalizeAgentConfig({ maxSteps: '0' }).maxSteps, 1)
  assert.equal(normalizeAgentConfig({ maxSteps: 'abc' }).maxSteps, 20)
  const advanced = normalizeAgentConfig({
    profiles: [{ id: 'p1', temperature: 2, maxTokens: 0, headers: '{"X-Test":"1"}' }]
  }).profiles[0]
  assert.equal(advanced.temperature, 2)
  assert.equal(advanced.maxTokens, 0)
  assert.equal(advanced.headers, '{"X-Test":"1"}')

  const defaults = normalizeAgentConfig({})
  assert.equal(defaults.profiles.length, 1)
  assert.equal(defaults.profiles[0].vendor, 'deepseek')
  assert.equal(defaults.profiles[0].baseUrl, 'https://api.deepseek.com')
  assert.equal(defaults.profiles[0].model, '')
  assert.deepEqual(defaults.profiles[0].models, [])
  assert.equal(defaults.activeProfileId, defaults.profiles[0].id)
  const emptied = normalizeAgentConfig({ profiles: [], activeProfileId: '' })
  assert.equal(emptied.profiles.length, 1)
  assert.equal(emptied.activeProfileId, emptied.profiles[0].id)
})

test('agentProtocol：任务模式与 allowOverwrite 只按明确意图放行', () => {
  assert.equal(detectTaskMode('打开 a.md 标签页'), 'ui')
  assert.equal(detectTaskMode('修这个仓库的登录 bug'), 'code')
  assert.equal(detectTaskMode('基于文档做一份 PPT'), 'office')
  assert.equal(detectTaskMode('帮我写一个html页面'), 'code')
  assert.equal(detectTaskMode('写一个网页小游戏'), 'code')
  assert.equal(detectTaskMode('润色这段文档'), 'doc')
  assert.equal(detectAllowOverwrite('覆盖原来的 PPT'), true)
  assert.equal(detectAllowOverwrite('另外生成一份 PPT'), false)

  const base = normalizeAgentConfig({ taskMode: 'auto' })
  const args = buildKernelArgs(base, '另外生成一份 PPT', undefined, [], [], '', '', [], [], '', true, {
    taskMode: 'office',
    hostState: '<host_state>标签</host_state>'
  })
  assert.equal(args[args.indexOf('--task-mode') + 1], 'office')
  assert.equal(args[args.indexOf('--host-state') + 1], '<host_state>标签</host_state>')
})

test('agentProtocol：启动参数顺序固定，开关按配置映射', () => {
  const base = normalizeAgentConfig({
    kernelRoot: 'F:/kernel',
    workspaceRoot: 'F:/docs',
    dataDir: 'F:/data',
    demo: true,
    delegate: true
  })
  const args = buildKernelArgs(base, '看一眼目录')
  assert.deepEqual(args.slice(0, 3), ['-m', 'agent_kernel', '--events'])
  assert.ok(args.includes('--control'))
  assert.ok(args.includes('--no-trace'))
  assert.equal(args[args.indexOf('--workspace') + 1], 'F:/docs')
  assert.equal(args[args.indexOf('--data-dir') + 1], 'F:/data')
  assert.equal(args[args.indexOf('--max-context-tokens') + 1], '64000')
  assert.equal(args[args.indexOf('--delegate-width') + 1], '3')
  assert.ok(args.includes('--demo'))
  assert.equal(args.at(-1), '看一眼目录')

  const strict = buildKernelArgs(
    normalizeAgentConfig({ ...base, demo: false, delegate: false, maxSeconds: 90, allowWrite: true }),
    't'
  )
  assert.equal(strict.includes('--demo'), false)
  assert.equal(strict.includes('--delegate'), false)
  // 权限走 work-mode 六档映射，不再散落布尔开关
  assert.equal(strict[strict.indexOf('--work-mode') + 1], 'auto-edit')
  const withModel = buildKernelArgs(normalizeAgentConfig({ ...base, model: 'gpt-4o-mini', baseUrl: 'https://api.x/v1' }), 't')
  assert.equal(withModel[withModel.indexOf('--model') + 1], 'gpt-4o-mini')
  assert.equal(withModel[withModel.indexOf('--base-url') + 1], 'https://api.x/v1')
  assert.equal(withModel[withModel.indexOf('--work-mode') + 1], 'suggest')
  assert.equal(strict[strict.indexOf('--max-seconds') + 1], '90')

  const granted = normalizeAgentConfig({ ...base, capabilityGrants: { fsRead: [' F:/shared ', 'F:/shared'], fsWrite: ['F:/out'] } })
  assert.deepEqual(granted.capabilityGrants, { fsRead: ['F:/shared'], fsWrite: ['F:/out'] })
  const grantArgs = buildKernelArgs(granted, 't')
  const grantPairs = grantArgs.flatMap((value, index, all) => (value === '--grant' ? [all[index + 1]] : []))
  assert.deepEqual(grantPairs, ['fs.read=F:/shared', 'fs.write=F:/out'])

  // L5：跨项目授权；参数必须是 expert，不能误开 full-access
  const expert = normalizeAgentConfig({ ...base, accessMode: 'expert', allowWrite: true, allowShell: true })
  const expertArgs = buildKernelArgs(expert, 't')
  assert.equal(expertArgs[expertArgs.indexOf('--work-mode') + 1], 'expert')
  assert.equal(expertArgs.includes('--full-access'), false)

  // L6：完全访问；work-mode 是唯一权限来源，不再重复下发 --full-access
  const full = normalizeAgentConfig({ ...base, accessMode: 'full', allowWrite: true, allowShell: true })
  const fullArgs = buildKernelArgs(full, 't')
  assert.equal(fullArgs[fullArgs.indexOf('--work-mode') + 1], 'full-access')
  assert.equal(fullArgs.includes('--full-access'), false)
  assert.equal(normalizeAgentConfig({ ...base, accessMode: '乱写' }).accessMode, 'project')
})

test('agentProtocol：视觉默认值按模型能力迁移，图片与推理参数进入启动命令', () => {
  const normalized = normalizeAgentConfig({
    kernelRoot: 'F:/kernel',
    workspaceRoot: 'F:/docs',
    dataDir: 'F:/data',
    demo: false,
    profiles: [
      { id: 'z', name: 'GLM', vendor: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.3-flash', reasoningEffort: 3 },
      { id: 'p', name: 'DeepSeek V4 Pro', vendor: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro' },
      { id: 'f', name: 'DeepSeek Flash', vendor: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
      { id: 'l', name: '列表视觉模型', vendor: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-future-vision', visionModels: ['deepseek-future-vision'] }
    ],
    activeProfileId: 'z'
  })
  assert.equal(normalized.profiles[0].vision, true)
  assert.equal(normalized.profiles[1].vision, false)
  assert.equal(normalized.profiles[2].vision, true)
  assert.equal(normalized.profiles[3].vision, true, '模型列表的 input_modalities 应优先于名称猜测')
  assert.equal(normalized.profiles[0].reasoningEffort, 3)

  // 新 schema 下用户显式关掉视觉，不能被默认值重新打开
  const explicitOff = normalizeAgentConfig({
    visionSchema: 2,
    profiles: [{ id: 'f', vendor: 'deepseek', model: 'deepseek-flash', vision: false }]
  })
  assert.equal(explicitOff.profiles[0].vision, false)

  const args = buildKernelArgs(normalized, '看这两张图', undefined, [], [], '', '', [], ['C:/tmp/a.png', 'C:/tmp/b.png'])
  const images = args.reduce((out, arg, index) => (arg === '--image' ? [...out, args[index + 1]] : out), [])
  assert.deepEqual(images, ['C:/tmp/a.png', 'C:/tmp/b.png'])
  assert.equal(args[args.indexOf('--reasoning-effort') + 1], '3')
  assert.equal(args[args.indexOf('--reasoning-vendor') + 1], 'zhipu')
  assert.equal(args.at(-1), '看这两张图')
  // 自动档不向接口塞任何推理参数
  const auto = normalizeAgentConfig({ ...normalized, profiles: [{ ...normalized.profiles[0], reasoningEffort: 0 }] })
  assert.equal(buildKernelArgs(auto, 't').includes('--reasoning-effort'), false)
})

test('agentProtocol：文档作为独立可变段传入，不拼进任务文本', () => {
  const base = normalizeAgentConfig({ kernelRoot: 'F:/kernel', workspaceRoot: 'F:/docs', demo: true })
  const withDoc = buildKernelArgs(base, '改标题', '# 正文'.repeat(20))
  assert.equal(withDoc.at(-1), '改标题')
  assert.ok(withDoc[withDoc.indexOf('--doc-text') + 1].startsWith('# 正文'))
  const noDoc = buildKernelArgs(base, '改标题')
  assert.equal(noDoc.includes('--doc-text'), false)
})

test('agentProtocol：内嵌 Base64 图片先压缩成占位，不再挤掉后文', () => {
  const base64 = 'A'.repeat(120_000)
  const source = [
    '# 正文里有内嵌图片',
    '',
    `![截图](data:image/png;base64,${base64})`,
    '',
    '## 图片后面的小节',
    '',
    '这段必须完整送达，不能被 Base64 挤掉。'
  ].join('\n')
  const compacted = compactInlineImages(source)
  assert.equal(compacted.includes('base64,'), false)
  assert.ok(compacted.includes('内嵌图片已省略'))
  assert.ok(compacted.includes('## 图片后面的小节'))
  assert.ok(compacted.includes('这段必须完整送达'))
  assert.ok(compacted.length < 500)

  const base = normalizeAgentConfig({ kernelRoot: 'F:/kernel', workspaceRoot: 'F:/docs', demo: true })
  const args = buildKernelArgs(base, '读一遍', source)
  const docArg = args[args.indexOf('--doc-text') + 1]
  assert.ok(docArg.includes('图片后面的小节'))
  assert.ok(docArg.includes('这段必须完整送达'))
  assert.equal(docArg.includes('base64,'), false)

  // Base64 没闭合时也不能把后面的整段正文一起吞掉。
  const broken = `![坏图](data:image/png;base64,${'C'.repeat(5000)}\n\n## 坏图后面的正文`
  const repaired = compactInlineImages(broken)
  assert.ok(repaired.includes('## 坏图后面的正文'))
  assert.equal(repaired.includes('base64,'), false)
})

test('agentBridge：附件正文里的 Base64 图片同样被压缩，后文保留', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-b64-'))
  const file = path.join(root, 'doc.md')
  fs.writeFileSync(
    file,
    `# 附件\n\n![图](data:image/png;base64,${'B'.repeat(80_000)})\n\n尾部正文仍然要读得到。\n`,
    'utf-8'
  )
  const text = bridge.attachmentContext([{ path: file, name: 'doc.md', kind: 'text', size: fs.statSync(file).size }])
  assert.ok(text.includes('内嵌图片已省略'))
  assert.ok(text.includes('尾部正文仍然要读得到'))
  assert.equal(text.includes('base64,'), false)
  assert.ok(text.length < 2_000)
})

test('agentBridge：视觉代读请求带图片、低推理和足够 token，并返回文字', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-caption-http-'))
  const file = path.join(root, 'shot.png')
  fs.writeFileSync(
    file,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lP3G0wAAAABJRU5ErkJggg==',
      'base64'
    )
  )
  let received = null
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      received = JSON.parse(body)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: '图片里写着：测试通过' } }] }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    const result = await bridge.captionImages([file], {
      id: 'zhipu-test',
      name: '智谱 GLM',
      vendor: 'zhipu',
      baseUrl: `http://127.0.0.1:${port}/api/paas/v4`,
      model: 'glm-5.3-flash',
      apiKey: 'test-key',
      headers: '',
      vision: true
    })
    assert.equal(result.text, '图片里写着：测试通过')
    assert.equal(result.images, 1)
    assert.equal(received.reasoning_effort, 'low')
    assert.equal(received.max_tokens, 4_000)
    const parts = received.messages[0].content
    assert.equal(parts[0].type, 'text')
    assert.ok(parts.some((part) => part.type === 'image_url' && part.image_url.url.startsWith('data:image/png;base64,')))
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('agentBridge：老配置里的 DeepSeek Flash 自动纠正为原生读图', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-vision-schema-'))
  fs.writeFileSync(
    path.join(home, 'agent.json'),
    JSON.stringify({
      profiles: [
        {
          id: 'deepseek-flash',
          name: 'deepseek-flash',
          vendor: 'deepseek',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-flash',
          apiKey: 'test-key',
          vision: false
        }
      ],
      activeProfileId: 'deepseek-flash'
    }),
    'utf-8'
  )
  bridge.initAgentBridge(home)
  const config = bridge.getAgentConfig()
  assert.equal(config.profiles[0].vision, true)
  assert.equal(config.visionSchema, 2)
})

test('AiChatPane：无附件的用户消息不会落入助手模板（重复气泡回归）', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AiChatPane.vue'),
    'utf-8'
  )
  assert.ok(source.includes('<template v-if="turn.role !== \'user\'">'))
  const userBlock = source.slice(source.indexOf('class="ai-user-bubble"'))
  const nextTemplate = userBlock.slice(0, userBlock.indexOf('<template'))
  assert.ok(nextTemplate.includes('ai-user-files'))
  assert.equal(nextTemplate.includes('v-else'), false)
})

test('AiChatPane：末条回答只复制本轮问答，顶部保留整段对话复制', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AiChatPane.vue'),
    'utf-8'
  )
  const foot = source.slice(source.indexOf('class="ai-turn-foot"'))
  assert.ok(foot.includes('copyTurnPair(turn)'))
  assert.ok(foot.includes('复制本轮问答'))
  assert.equal(foot.includes('copyConversation'), false)
  assert.ok(source.includes('copyConversation()'))
  assert.ok(source.includes('conversationTranscript()'))
})

test('AiChatPane：大纲窗口化、悬停峰、滚轮不滚对话、排队模式进设置、运行态等进程退出再解锁', () => {
  const pane = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AiChatPane.vue'),
    'utf-8'
  )
  // 右侧定位条超过阈值后固定显示一段刻度；悬停只出峰，点击才跳转，滚轮不碰对话
  assert.ok(pane.includes('const OUTLINE_MAX_TICKS = 14'))
  assert.ok(pane.includes('function outlineTickTop'))
  assert.ok(pane.includes('function outlinePeak'))
  assert.ok(pane.includes('function outlineTickStyle'))
  assert.equal(pane.includes('function centerOutlineWindow'), false)
  assert.ok(pane.includes('function revealOutlineWindow'))
  assert.ok(pane.includes('function onOutlineTickEnter'))
  assert.ok(pane.includes('v-for="(round, index) in outlineVisibleRounds"'))
  assert.ok(pane.includes('outlineWindowStart.value = Number.MAX_SAFE_INTEGER'))
  assert.ok(pane.includes(':style="outlineTickStyle(index, round.index - 1)"'))
  assert.ok(pane.includes('outlineActiveEdge'))
  assert.ok(pane.includes('onOutlineWheel'))
  assert.ok(pane.includes('@mousemove="onOutlineTickEnter'))
  assert.ok(pane.includes('outlineWindowStart.value = next'))
  assert.equal(pane.includes('outlineHover.value = next'), false)
  assert.equal(pane.includes('outlineWheelLockUntil'), false)
  assert.ok(pane.includes('function scheduleOutlineActive'))
  assert.ok(pane.includes('contain-intrinsic-size: auto 520px'))
  assert.equal(pane.includes('scrollOutlineWindow($event.deltaY)'), false)
  assert.equal(pane.includes('scrollBy({ top: event.deltaY'), false)
  assert.ok(pane.includes('ai-back-bottom'))
  assert.ok(pane.includes('function pinConversationBottom'))
  assert.ok(pane.includes('@click="jumpToBottom"'))
  // 排队/引导开关挪到设置，输入区不再出现会闪烁的模式按钮
  assert.equal(pane.includes('ai-followup-mode'), false)
  assert.ok(pane.includes("form.followUpMode === 'steer'"))
  // 旧进程仍在收尾时，启动失败的消息要回队，而不是留下“已有一个任务在运行”的错误气泡
  assert.ok(pane.includes("message.includes('已有一个任务在运行')"))
  assert.ok(pane.includes('queuedMessages.value = ['))

  const session = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/aiChatSession.ts'), 'utf-8')
  // 运行态只能由 agent:exit 解锁；run_end/result 提前解锁会让排队消息撞主进程的运行锁
  const runEnd = session.slice(session.indexOf("case 'run_end'"), session.indexOf('default:', session.indexOf("case 'run_end'")))
  assert.equal(runEnd.includes('setConversationRunning'), false)
  const result = session.slice(session.indexOf("case 'result'"), session.indexOf("case 'run_end'"))
  assert.equal(result.includes('setConversationRunning'), false)
  // 30 turns 等于 15 轮；上限提高到 200，避免正常长对话被腰斩
  assert.ok(session.includes('export const MAX_TURNS = 200'))
})

test('1.8.0-alpha.5：流式输出不再深遍历整段会话，Markdown 历史走缓存', () => {
  const pane = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AiChatPane.vue'),
    'utf-8'
  )
  const session = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/aiChatSession.ts'), 'utf-8')

  // 每个 token 都深度遍历 1MB 会话，是侧栏/切换/滚动一起卡死的根因。
  assert.equal(/watch\(\s*messages,[\s\S]{0,320}?deep:\s*true/.test(pane), false)
  assert.equal(/watch\(\s*messages,[\s\S]{0,320}?deep:\s*true/.test(session), false)

  // 历史回答与过程文本必须走缓存；流式当前回合只渲染末尾窗口。
  assert.ok(pane.includes('const markdownCache = new Map'))
  assert.ok(pane.includes('function answerMarkdown'))
  assert.ok(pane.includes('function activityMarkdown'))
  assert.ok(pane.includes('LIVE_ANSWER_RENDER_LIMIT'))

  // 流式正文先合并再刷 UI；缓存里保留“活”的回合，不能复制成 stopped。
  assert.ok(session.includes('function flushStreamDeltas'))
  assert.ok(session.includes('function queueStreamDelta'))
  assert.ok(session.includes('conversationCache.set(id, turns)'))
  assert.equal(session.includes('conversationCache.set(id, validTurns(plain))'), false)
  assert.ok(session.includes('const liveRun = conversationId ? isConversationRunning(conversationId) : false'))
})

test('1.7.37：HTML 预览刷新/跳转护栏、选项卡总数口径、文件卡只认写入', () => {
  const preview = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/PreviewPane.vue'),
    'utf-8'
  )
  // HTML 预览必须有真正重建 iframe 的刷新入口，并拦住 iframe 内整页导航
  assert.ok(preview.includes('function refreshHtmlPreview()'))
  assert.ok(preview.includes('const htmlFrameKey = ref(0)'))
  assert.ok(preview.includes('@load="onHtmlFrameLoad"'))
  assert.ok(preview.includes('__mdpadHtmlNav'))
  assert.ok(preview.includes('已拦截预览内跳转'))
  assert.ok(preview.includes('onHtmlFrameMessage'))

  const bridge = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/agentUiBridge.ts'), 'utf-8')
  // count 是打开总数，visibleCount 只能是横向可见数
  assert.ok(bridge.includes('count: all.length'))
  assert.ok(bridge.includes('inScopeCount'))
  assert.ok(bridge.includes('args.include_other !== false'))
  // 1.7.38：可见性拆成 full/partial/hidden，并新增滚动动作
  assert.ok(bridge.includes('visibleCount = fullyVisibleCount + partiallyVisibleCount'))
  assert.ok(bridge.includes('不能当总数'))
  assert.ok(bridge.includes('fullyVisibleCount'))
  assert.ok(bridge.includes("case 'ui_scroll_tabs'"))
  assert.ok(fs.existsSync(path.join(process.cwd(), 'src/renderer/src/components/DiffCompareDialog.vue')))

  const session = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/aiChatSession.ts'), 'utf-8')
  // 文件卡只收工具写入/生成；不再把正文提到的文件一律附卡
  assert.ok(session.includes('FILE_CARD_WRITE_TOOLS'))
  assert.ok(session.includes('已生成|已写入|已保存|已修改|已更新|已创建|已导出'))
  assert.equal(session.includes('for (const file of files) if (text.includes(file.name)) add(file)'), false)

  const workspace = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/aiWorkspace.ts'), 'utf-8')
  // 重启/重装后先恢复最后一次打开的对话，而不是回退到项目第一条
  assert.ok(workspace.includes('LAST_CONVERSATION_KEY'))
  assert.ok(workspace.includes('lastConversation()'))

  const pane = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AiChatPane.vue'),
    'utf-8'
  )
  // 没有 usage 时显示“—”，不再把空数据伪装成 0%
  assert.ok(pane.includes('percentLabel: hasUsage'))
  assert.ok(pane.includes('contextState.percentLabel'))
  assert.ok(pane.includes('本轮写入 / 生成'))
})

test('1.7.38：修改审查前后对比、选项卡滚动与记忆沉淀过滤', () => {
  const editor = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/EditorPane.vue'),
    'utf-8'
  )
  assert.ok(editor.includes('DiffCompareDialog'))
  assert.ok(editor.includes('前后对比'))
  assert.ok(editor.includes('jumpToDiffHunk'))
  const dialog = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/DiffCompareDialog.vue'),
    'utf-8'
  )
  assert.ok(dialog.includes('修改前'))
  assert.ok(dialog.includes('修改后'))
  assert.ok(dialog.includes('buildDiffDisplay'))
  assert.ok(dialog.includes('diff-hunk-range'))
  assert.ok(dialog.includes('diff-split'))
  assert.ok(dialog.includes('diff-unified'))
  assert.ok(dialog.includes('标准 unified diff'))

  const bridge = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/agentUiBridge.ts'), 'utf-8')
  assert.ok(bridge.includes('visibility: fullyInside ? \'full\' : overlaps ? \'partial\' : \'hidden\''))
  assert.ok(bridge.includes('fullyVisibleIds'))
  assert.ok(bridge.includes('canScrollLeft'))
  assert.ok(bridge.includes('targetOffset - (container.clientWidth - targetRect.width) / 2'))

  const kernelUiPath = path.join(process.cwd(), '..', 'agent-kernel', 'agent_kernel', 'tools', 'ui.py')
  if (fs.existsSync(kernelUiPath)) {
    const kernelUi = fs.readFileSync(kernelUiPath, 'utf-8')
    assert.ok(kernelUi.includes('"ui_scroll_tabs"'))
    assert.ok(kernelUi.includes('visibility=full/partial/hidden'))
  }

  const mainBridge = fs.readFileSync(path.join(process.cwd(), 'src/main/agentBridge.ts'), 'utf-8')
  assert.ok(mainBridge.includes('const pendingFiles = files.filter'))
  assert.ok(mainBridge.includes('maybeAutoDistillMemory'))
  const memoryDistill = fs.readFileSync(path.join(process.cwd(), 'src/main/memoryDistill.ts'), 'utf-8')
  assert.ok(memoryDistill.includes('丢弃寒暄、一次性任务、报错流水账和重复内容'))
  assert.ok(memoryDistill.includes('{"operations":[...]}'))
})

test('1.7.40：HTML 脚本默认执行、单次重载、加载反馈与宿主提示', () => {
  const preview = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/PreviewPane.vue'),
    'utf-8'
  )
  // 默认执行脚本：由 JS 生成主体的页面打开即可显示，不再要求用户先找勾选框
  assert.ok(preview.includes('const allowHtmlScripts = ref(true)'))
  assert.ok(preview.includes("const htmlFrameSandbox = ref('allow-scripts')"))
  assert.equal(preview.includes('const allowHtmlScripts = ref(false)'), false)
  // sandbox 与 key 必须同一次刷新切换，避免勾选执行脚本时二次重载导致黑屏
  assert.ok(preview.includes('const htmlFrameSandbox = ref'))
  assert.ok(preview.includes('function setHtmlScripts'))
  assert.ok(preview.includes('htmlFrameSandbox.value = enabled ?'))
  assert.ok(preview.includes(':sandbox="htmlFrameSandbox"'))
  assert.ok(preview.includes('@change="onHtmlScriptToggle"'))
  // 重载期间要有明确反馈，并给 Canvas 页面补发 resize
  assert.ok(preview.includes('preview-html-loading'))
  assert.ok(preview.includes('正在运行页面脚本…'))
  assert.ok(preview.includes('function htmlResizeKick'))
  assert.ok(preview.includes("dispatchEvent(new Event('resize'))"))
  // 打包态 CSP 仍保持 script-src 'self'，只给预览里的 script 补启动 nonce
  assert.ok(preview.includes('function applyHtmlScriptNonce'))
  assert.ok(preview.includes('window.mdpad?.cspNonce'))
  const main = fs.readFileSync(path.join(process.cwd(), 'src/main/index.ts'), 'utf-8')
  assert.ok(main.includes('randomBytes(16).toString'))
  assert.ok(main.includes("script-src 'self' 'nonce-${cspNonce}'"))
  assert.ok(main.includes('additionalArguments: [`--mdpad-csp-nonce=${cspNonce}`]'))
  const preload = fs.readFileSync(path.join(process.cwd(), 'src/preload/index.ts'), 'utf-8')
  assert.ok(preload.includes('cspNonce,'))
  const types = fs.readFileSync(path.join(process.cwd(), 'src/shared/types.ts'), 'utf-8')
  assert.ok(types.includes('cspNonce: string'))

  const guide = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/FeatureGuideDialog.vue'),
    'utf-8'
  )
  assert.ok(guide.includes('Markdown + HTML 预览'))
  assert.ok(guide.includes('默认执行页面脚本'))
  assert.ok(guide.includes('取消「执行脚本」'))
  assert.equal(guide.includes('默认只显示静态内容'), false)
  assert.equal(guide.includes('不把 HTML 文件当作网页渲染'), false)

  const bridge = fs.readFileSync(path.join(process.cwd(), 'src/main/agentBridge.ts'), 'utf-8')
  assert.ok(bridge.includes('HTML 预览：工具栏「执行脚本」开关'))
  assert.ok(bridge.includes('默认开启'))
  assert.ok(bridge.includes('不要直接改用系统浏览器'))
})

test('1.7.41：完成态思考折叠与标准 unified diff', () => {
  const pane = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AiChatPane.vue'),
    'utf-8'
  )
  assert.ok(pane.includes('function isLiveReasoning'))
  assert.ok(pane.includes('function traceReasoningLabel'))
  assert.ok(pane.includes("turn.status === 'running' &&"))
  assert.ok(pane.includes('item.status === \'running\''))
  assert.ok(pane.includes('`trace-${turn.id}-${turn.status}`'))

  const session = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/aiChatSession.ts'),
    'utf-8'
  )
  assert.ok(session.includes('function closeRunningReasoning'))
  assert.ok(session.includes("closeRunningReasoning(turn, ok ? 'ok' : 'error')"))
  assert.ok(session.includes("kind: 'reasoning', text, status: 'ok'"))

  const dialog = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/DiffCompareDialog.vue'),
    'utf-8'
  )
  assert.ok(dialog.includes('buildDiffDisplay'))
  assert.ok(dialog.includes('diff-view-switch'))
  assert.ok(dialog.includes('diff-unified'))
  assert.ok(dialog.includes('hunk.header'))
  assert.ok(dialog.includes('复制 unified'))

  const hunks = fs.readFileSync(
    path.join(process.cwd(), 'src/shared/diffHunks.ts'),
    'utf-8'
  )
  assert.ok(hunks.includes('oldStart: number'))
  assert.ok(hunks.includes('export function buildDiffDisplay'))
  assert.ok(hunks.includes('header: `@@ -'))

  const compactionLoop = fs.readFileSync(
    path.join(process.cwd(), '..', 'agent-kernel/agent_kernel/core/loop.py'),
    'utf-8'
  )
  assert.ok(compactionLoop.includes('summary=outcome.summary[:1200]'))
  assert.ok(session.includes('const summary = textOf(event.summary)'))
  assert.ok(session.includes('entry.detail = summary'))
})

test('Sidebar / CategoryTree：分类与历史标题整行可折叠，操作按钮不误触', () => {
  const sidebar = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/Sidebar.vue'),
    'utf-8'
  )
  assert.ok(sidebar.includes('class="compact-head history-head" @click="toggleHistory"'))
  assert.ok(sidebar.includes('@click.stop="toggleHistory"'))

  const category = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/CategoryTree.vue'),
    'utf-8'
  )
  assert.ok(category.includes('@click="onCategoryHeadClick"'))
  assert.ok(category.includes('function onCategoryHeadClick'))
})

test('项目删除对话框提供删除 / 迁移 / 导出 ZIP 三条明确路径', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/ProjectDeleteDialog.vue'),
    'utf-8'
  )
  assert.ok(source.includes('删除所有对话'))
  assert.ok(source.includes('迁移到其他项目'))
  assert.ok(source.includes('导出 ZIP 后删除'))
  assert.ok(source.includes("mode === 'move'"))
  assert.ok(source.includes("mode === 'export'"))
})

test('AgentSettings：团队编辑抽屉化，授权工具/技能/模型都走独立选择页', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AgentSettings.vue'),
    'utf-8'
  )
  assert.ok(source.includes('team-editor-drawer'))
  // 编辑页不再平铺工具卡片，只渲染已授权芯片 + 入口
  assert.equal(source.includes('member-tool-grid'), false)
  assert.ok(source.includes('class="tse-tool-chip"'))
  assert.ok(source.includes('openMemberPicker(\'tools\')'))
  // 同一个选择页组件承载工具 / 技能 / 模型三种清单
  assert.ok(source.includes('member-picker-drawer'))
  assert.ok(source.includes('class="tpk-card"'))
  assert.ok(source.includes('@click="toggleMemberPickerItem(item.id)"'))
  assert.ok(source.includes('@click="commitMemberPicker"'))
  assert.ok(source.includes('openMemberPicker(\'skills\')'))
  assert.ok(source.includes('openMemberPicker(\'models\')'))
  // 技能不再用折叠面板 + 手填输入
  assert.equal(source.includes('class="tse-fold"'), false)
  assert.equal(source.includes('setMemberList'), false)
  assert.ok(source.includes('toggleMemberTool(selectedCustomMemberIndex, item.name)'))
  assert.equal(source.includes('setMemberTools'), false)
})

test('AgentSettings：模型支持固定 / 主代理指定两档，范围可勾选', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AgentSettings.vue'),
    'utf-8'
  )
  assert.ok(source.includes("function memberModelMode"))
  assert.ok(source.includes("function setMemberModelMode"))
  assert.ok(source.includes('>主代理指定</button>'))
  assert.ok(source.includes("member.modelMode = 'auto'"))
  assert.ok(source.includes('member.modelPool'))
  assert.ok(source.includes('toggleMemberModel(item.key)'))
  // 主进程要把成员范围写进子智能体模型池与开关
  const bridge = fs.readFileSync(path.join(process.cwd(), 'src/main/agentBridge.ts'), 'utf-8')
  assert.ok(bridge.includes("m.modelMode === 'auto'"))
  assert.ok(bridge.includes('memberScopedKeys'))
  const protocol = fs.readFileSync(path.join(process.cwd(), 'src/main/agentProtocol.ts'), 'utf-8')
  assert.ok(protocol.includes('modelPool'))
})

test('AgentSettings：工具搜索行内对齐，技能/工具图标统一圆形头像', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AgentSettings.vue'),
    'utf-8'
  )
  assert.ok(source.includes('label.tool-search'))
  assert.ok(source.includes('flex-direction:row'))
  assert.ok(source.includes('.skill-card-icon{display:flex;align-items:center;justify-content:center;width:38px;height:38px'))
  assert.ok(source.includes('border-radius:50%'))
  assert.ok(source.includes('.tool-market-icon{display:grid;place-items:center'))
})

test('AgentSettings：团队抽屉打开前先拉工具清单，选择页不会整片空白', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AgentSettings.vue'),
    'utf-8'
  )
  const edit = source.slice(source.indexOf('async function editTeamMember'))
  assert.ok(edit.slice(0, 500).includes('if (!displayTools.value.length) await loadTools()'))
  assert.ok(source.includes('function openTeamTab'))
  assert.ok(source.includes('extTab.value = \'team\''))
  assert.ok(source.includes('class="tpk-empty"'))
  assert.ok(source.includes('@click="loadTools(true)"'))
})

test('agentBridge：图片被视觉模型代读后，附件说明不再声称读不到像素', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-caption-'))
  const file = path.join(root, 'shot.png')
  fs.writeFileSync(
    file,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lP3G0wAAAABJRU5ErkJggg==',
      'base64'
    )
  )
  const attachment = { path: file, name: 'shot.png', kind: 'image', size: fs.statSync(file).size }
  const plain = bridge.attachmentContext([attachment], false, false)
  assert.ok(plain.includes('只能登记路径'))
  const captioned = bridge.attachmentContext([attachment], false, true)
  assert.ok(captioned.includes('视觉模型代读'))
  assert.ok(captioned.includes('<vision_caption>'))
  assert.equal(captioned.includes('不能读取像素'), false)
})

test('agentBridge：数据目录技能进入本轮精确放行清单，禁用技能不放行', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-skill-'))
  const workspace = path.join(home, 'workspace')
  const dataDir = path.join(home, 'data')
  const skillDir = path.join(dataDir, 'skills', 'new-skill-1')
  fs.mkdirSync(workspace, { recursive: true })
  fs.mkdirSync(skillDir, { recursive: true })
  const skillFile = path.join(skillDir, 'SKILL.md')
  fs.writeFileSync(skillFile, '# 新技能\n\n只在测试里读取。\n', 'utf-8')

  bridge.initAgentBridge(home)
  bridge.setAgentConfig({ workspaceRoot: workspace, dataDir, enabledSkills: [] })
  assert.deepEqual(bridge.enabledSkillFiles(workspace, dataDir), [skillFile])
  assert.deepEqual(bridge.enabledSkillReadRoots(workspace, dataDir), [skillDir])
  assert.deepEqual(bridge.enabledSkillFlatFiles(workspace, dataDir), [])

  bridge.setAgentConfig({ enabledSkills: ['other-skill'] })
  assert.deepEqual(bridge.enabledSkillFiles(workspace, dataDir), [])
  assert.deepEqual(bridge.enabledSkillReadRoots(workspace, dataDir), [])
  // 技能包目录整体额外可写：不受启用勾选影响，但目录不存在时不授权
  assert.deepEqual(bridge.skillWriteRoots(dataDir), [path.join(dataDir, 'skills')])
  assert.deepEqual(bridge.skillWriteRoots(path.join(home, 'missing')), [])
})

test('agentBridge：技能元数据解析出可读标题与描述，剔除 frontmatter 分隔线噪声', () => {
  const withFm = [
    '---',
    'name: baoyu-format-markdown',
    'description: Formats plain text or markdown files.',
    '---',
    '',
    '# Markdown Formatter',
    '',
    'Transforms plain text into structured markdown.'
  ].join('\n')
  const metaFm = bridge.parseSkillMeta(withFm)
  assert.equal(metaFm.title, 'Markdown Formatter')
  assert.ok(metaFm.description.startsWith('Formats plain text'))

  const plain = '# 新技能\n\ndescription: 描述这个技能何时使用。\n\n## 操作说明\n'
  const metaPlain = bridge.parseSkillMeta(plain)
  assert.equal(metaPlain.title, '新技能')
  assert.equal(metaPlain.description, '描述这个技能何时使用。')

  const noHeading = '这是一段没有标题的纯说明。\n'
  const metaBare = bridge.parseSkillMeta(noHeading)
  assert.equal(metaBare.title, '')
  assert.equal(metaBare.description, '这是一段没有标题的纯说明。')

  const truncated = [
    '---',
    'name: coze-agent-collaboration',
    'description: 协作协议长描述',
    'metadata:',
    '  requires:',
    '    bins: ["coze"]',
    '',
    '# Coze Agent Collaboration'
  ].join('\n')
  const metaTrunc = bridge.parseSkillMeta(truncated)
  assert.equal(metaTrunc.title, 'Coze Agent Collaboration')
  assert.equal(metaTrunc.description, '协作协议长描述')

  const blockScalar = [
    '---',
    'name: agent-sdk-create-agent',
    'description: >-',
    '  Scaffold a new Agent SDK agent: short interview,',
    '  then verify a turn and hand off.',
    '---',
    '# Create an Agent SDK agent'
  ].join('\n')
  const metaBlock = bridge.parseSkillMeta(blockScalar)
  assert.equal(metaBlock.title, 'Create an Agent SDK agent')
  assert.ok(metaBlock.description.startsWith('Scaffold a new Agent SDK agent'))
  assert.ok(!metaBlock.description.includes('>-'))
})

test('agentProtocol：扩展配置全部进入真实启动参数', () => {
  const config = normalizeAgentConfig({
    kernelRoot: 'F:/kernel', workspaceRoot: 'F:/docs', dataDir: 'F:/data', demo: true,
    systemPrompt: '用中文', promptTemplate: 'detailed', memoryRead: false, memoryWrite: false,
    compaction: false, compactKeepRatio: 0.4, compactReserveRatio: 0.25,
    maxContextTokens: 64000,
    enabledSkills: ['review'], allowedTools: ['fs_list'], disabledTools: ['fs_write'], approvalTools: ['fs_write'],
    shellAllowlist: ['ruff'], traceEnabled: true, resumeSession: 'F:/data/sessions/a.jsonl', planApproval: true,
    mcpServers: [{ id: 'm1', name: 'fs', command: 'node', args: 'server.js', env: '', enabled: true }],
    profiles: [{ id: 'p1', name: 'ds', baseUrl: 'https://x/v1', model: 'm', apiKey: 'k', temperature: 0.7, maxTokens: 2048, headers: '{"X-A":"b"}' }],
    activeProfileId: 'p1'
  })
  const args = buildKernelArgs(config, '任务')
  for (const flag of ['--system-prompt', '--prompt-template', '--no-memory-read', '--no-memory-write', '--no-compaction', '--skills', '--allow-tools', '--exclude-tools', '--approval-tools', '--shell-allow', '--mcp-config', '--trace-dir', '--resume', '--plan-approval', '--temperature', '--max-tokens', '--headers-json', '--stream']) {
    assert.ok(args.includes(flag), `缺少 ${flag}`)
  }
  assert.equal(args[args.indexOf('--skills') + 1], 'review')
  assert.equal(args[args.indexOf('--max-context-tokens') + 1], '64000')
  assert.equal(args[args.indexOf('--temperature') + 1], '0.7')
  assert.equal(args.at(-1), '任务')

  const withFiles = buildKernelArgs(config, '任务', undefined, ['F:/分类根'], ['F:/分类根/a.md', 'F:/分类根/b.md'])
  const fileFlags = withFiles.reduce((out, arg, index) => (arg === '--allow-file' ? [...out, withFiles[index + 1]] : out), [])
  assert.deepEqual(fileFlags, ['F:/分类根/a.md', 'F:/分类根/b.md'])
  const withReadRoots = buildKernelArgs(config, '任务', undefined, [], [], '', '', ['F:/skills/new-skill-1'])
  assert.equal(withReadRoots[withReadRoots.indexOf('--allow-read-dir') + 1], 'F:/skills/new-skill-1')
  const withWriteRoots = buildKernelArgs(config, '任务', undefined, [], [], '', '', [], [], '', true, {
    writeRoots: ['F:/data/agent-kernel/skills']
  })
  assert.equal(withWriteRoots[withWriteRoots.indexOf('--allow-write-dir') + 1], 'F:/data/agent-kernel/skills')
})

test('diff：新增、修改、删除均进入审查，未变文件不产生噪音', () => {
  const before = new Map([
    ['F:/ws/a.md', 'one\ntwo\n'],
    ['F:/ws/gone.md', 'remove\n'],
    ['F:/ws/same.md', 'same\n']
  ])
  const after = new Map([
    ['F:/ws/a.md', 'one\nchanged\n'],
    ['F:/ws/new.md', 'created\n'],
    ['F:/ws/same.md', 'same\n']
  ])
  const rows = diffWorkspace('F:/ws', before, after)
  assert.equal(rows.length, 3)
  const changed = rows.find((row) => row.path === 'a.md')
  assert.ok(changed.diff.includes('-two'))
  assert.ok(changed.diff.includes('+changed'))
  assert.ok(lineDiff('', 'x\n').includes('+x'))
})

test('diff：工作区快照受总字节预算约束，不会把主进程读穿', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-snapshot-budget-'))
  try {
    const chunk = 'x'.repeat(512 * 1024)
    for (let i = 0; i < 26; i += 1) {
      fs.writeFileSync(path.join(root, `f${i}.txt`), chunk)
    }
    const snapshot = snapshotWorkspace(root)
    const total = [...snapshot.values()].reduce((sum, text) => sum + text.length, 0)
    assert.ok(total <= 12 * 1024 * 1024, `快照总字节超预算：${total}`)
    assert.ok(snapshot.size < 26, `预算没有生效，仍读了 ${snapshot.size} 个文件`)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('长对话窗口化：只挂最近回合，轨迹展开才渲染；旧对话落盘合并', async () => {
  const fs = await import('node:fs')
  const pane = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/components/AiChatPane.vue'),
    'utf-8'
  )
  assert.ok(pane.includes('const INITIAL_VISIBLE_TURNS = 12'))
  assert.ok(pane.includes('const visibleMessages = computed'))
  assert.ok(pane.includes('v-for="turn in visibleMessages"'))
  assert.ok(pane.includes('v-if="isTraceExpanded(turn)"'))
  assert.ok(pane.includes('ai-load-earlier'))
  const session = fs.readFileSync(
    path.join(process.cwd(), 'src/renderer/src/aiChatSession.ts'),
    'utf-8'
  )
  assert.ok(session.includes('scheduleConversationPersist'))
  assert.ok(session.includes('flushAllScheduledPersist'))
  assert.ok(session.includes('if (cached) scheduleConversationPersist(convId, cached, 1200)'))
  const css = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/assets/main.css'), 'utf-8')
  assert.equal(css.includes('width 0.24s cubic-bezier'), false, '侧栏仍在逐帧过渡宽度')
  const main = fs.readFileSync(path.join(process.cwd(), 'src/main/index.ts'), 'utf-8')
  assert.ok(main.includes('renderer-auto-reload'), '渲染进程崩溃后没有自动恢复')
  assert.ok(main.includes('mainWindow.reload()'), '崩溃恢复没有重新加载界面')
  assert.ok(main.includes("details.reason === 'clean-exit'"), '正常关闭也会被当成崩溃重载')
})

test('切走对话不断流：缓存先画、运行态按对话隔离、只有换对话才重读', async () => {
  const fs = await import('node:fs')
  const session = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/aiChatSession.ts'), 'utf-8')
  assert.ok(session.includes('function cachedTurnsFor'), '没有先读窗口缓存')
  assert.ok(session.includes('function restoreLiveTurn'), '切回运行中对话没有恢复 running')
  assert.ok(session.includes('const scopedTurnId = convId'), '后台事件仍可能借用全局 activeTurnId')
  assert.ok(session.includes("if (name === 'run_start')"), 'run_start 没有恢复运行态')
  assert.ok(session.includes('setConversationRunning(convId, true)'), 'run_start 没有标记运行中')
  assert.ok(session.includes('if (!force || live)'), '强制读盘没有给运行中对话让路')

  const workspace = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/aiWorkspace.ts'), 'utf-8')
  assert.ok(workspace.includes('const changed = aiActiveConversationId.value !== meta.id'))
  assert.ok(workspace.includes('if (changed) aiConversationRevision.value += 1'), '点当前对话仍会强制重读')

  const pane = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/components/AiChatPane.vue'), 'utf-8')
  assert.ok(pane.includes('ai-conversation-skeleton'), '切换对话没有骨架屏')
  assert.ok(pane.includes('font-size: 12.5px'), '对话正文没有收紧')
  assert.ok(pane.includes('font-size: 12.5px; line-height: 1.72'), '对话行高没有收紧')
  assert.ok(/\.ai-user-bubble\s*\{[^}]*font-size: 12px;[^}]*line-height: 1\.64/s.test(pane), '用户气泡没有收紧')
  assert.ok(pane.includes('contain-intrinsic-size: auto 520px'), '消息高度估值回退了')

  const panel = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/components/FloatingPanel.vue'), 'utf-8')
  assert.ok(panel.includes('height 0.3s cubic-bezier(0.33, 0, 0.2, 1)'), '浮窗高度切换仍然生硬')
  assert.ok(!panel.includes('height: 44px !important'), '折叠时高度被 !important 钉死，无法过渡')
  assert.ok(!panel.includes('v-if="!panel.collapsed || isDocked" class="fp-body"'), '折叠会卸载对话正文，展开重新挂载')
})

test('agentProtocol：坏行一律返回 null，好行原样通过', () => {
  assert.equal(parseEventLine(''), null)
  assert.equal(parseEventLine('   '), null)
  assert.equal(parseEventLine('not json'), null)
  assert.equal(parseEventLine('[]'), null)
  assert.equal(parseEventLine('{"text":"no event"}'), null)
  assert.equal(parseEventLine('{"event":123}'), null)
  const parsed = parseEventLine('{"event":"tool_call","step":2}')
  assert.equal(parsed.event, 'tool_call')
  assert.equal(parsed.step, 2)
})

test('agentProtocol：项目多路径逐个传给内核，主路径不重复', () => {
  const config = { ...DEFAULT_AGENT_CONFIG, workspaceRoot: 'F:/ws', dataDir: 'F:/data' }
  const args = buildKernelArgs(config, '任务', undefined, ['F:/ws', 'F:/second', 'F:/third'])
  const extra = args.filter((item, index) => index > 0 && args[index - 1] === '--workspace-extra')
  assert.deepEqual(extra, ['F:/second', 'F:/third'])
})

test('agentProjects：项目多目录解析成主工作区 + 附加根，普通对话落在应用数据目录', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const { initAgentStore, createProject, updateProject, resolveRunScope, createConversation, saveConversation,
    readConversation, listConversations, deleteProject } = require(path.join(dir, 'agentProjects.cjs'))

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-agent-store-'))
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-proj-a-'))
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-proj-b-'))
  try {
    initAgentStore(root)
    assert.ok(fs.existsSync(path.join(root, 'workspace')))

    const plain = resolveRunScope(null, null)
    assert.equal(plain.projectId, null)
    assert.equal(plain.extraRoots.length, 0)
    assert.ok(plain.workspace.startsWith(root))

    const project = createProject({ name: '双目录项目', paths: [a, b] })
    const scope = resolveRunScope(project.id, null)
    assert.equal(scope.projectName, '双目录项目')
    assert.equal(scope.workspace, path.resolve(a))
    assert.deepEqual(scope.extraRoots.map((item) => path.resolve(item)), [path.resolve(b)])

    // 目录不是必填：无目录项目仍保留项目身份，运行时落到默认 workspace
    const emptyProject = createProject({ name: '无目录项目', paths: [] })
    assert.equal(emptyProject.paths.length, 0)
    const emptyScope = resolveRunScope(emptyProject.id, null)
    assert.equal(emptyScope.projectName, '无目录项目')
    assert.ok(emptyScope.workspace.startsWith(root))
    assert.equal(emptyScope.extraRoots.length, 0)

    // 已有项目也可以清空目录，之后同样使用默认 workspace
    updateProject(project.id, { paths: [] })
    const clearedScope = resolveRunScope(project.id, null)
    assert.equal(clearedScope.projectName, '双目录项目')
    assert.ok(clearedScope.workspace.startsWith(root))
    assert.equal(clearedScope.extraRoots.length, 0)
    updateProject(project.id, { paths: [a, b] })

    const conv = createConversation({ projectId: project.id })
    assert.equal(listConversations(project.id).length, 1)
    saveConversation(conv.id, { turns: [{ id: 't1', role: 'user', text: '你好' }] })
    const loaded = readConversation(conv.id)
    assert.equal(loaded.turns.length, 1)
    assert.equal(loaded.turns[0].text, '你好')

    // 同一项目下的对话正文彼此独立，切换不能串读
    const conv2 = createConversation({ projectId: project.id })
    saveConversation(conv2.id, { turns: [{ id: 't2', role: 'user', text: '另一条' }] })
    assert.equal(readConversation(conv.id).turns[0].text, '你好')
    assert.equal(readConversation(conv2.id).turns[0].text, '另一条')

    // 删除项目时必须显式选择对话去向：迁到另一个真实项目，不能降级成与项目并列的普通对话
    const target = createProject({ name: '迁移目标', paths: [] })
    const moved = deleteProject(project.id, { mode: 'move', targetProjectId: target.id })
    assert.equal(moved.mode, 'move')
    assert.equal(moved.conversations, 2)
    assert.equal(listConversations(null).length, 0)
    assert.equal(listConversations(target.id).length, 2)
    assert.equal(readConversation(conv.id).turns[0].text, '你好')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(a, { recursive: true, force: true })
    fs.rmSync(b, { recursive: true, force: true })
  }
})

test('agentProjects：导出 ZIP 成功后才删除项目与对话，直接删除模式也不留下孤儿对话', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const AdmZip = (await import('adm-zip')).default
  const { initAgentStore, createProject, createConversation, saveConversation, listProjects, listConversations, deleteProject } =
    require(path.join(dir, 'agentProjects.cjs'))

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-agent-export-'))
  const zipPath = path.join(root, '项目对话.zip')
  try {
    initAgentStore(root)
    const project = createProject({ name: '导出项目', paths: [] })
    const conv = createConversation({ projectId: project.id, title: '要导出的对话' })
    saveConversation(conv.id, { turns: [{ id: 't1', role: 'user', text: '保留这段' }] })

    const result = deleteProject(project.id, { mode: 'export', exportPath: zipPath })
    assert.equal(result.mode, 'export')
    assert.equal(result.conversations, 1)
    assert.ok(fs.existsSync(zipPath))
    assert.equal(listProjects().length, 0)
    assert.equal(listConversations().length, 0)

    const names = new AdmZip(zipPath).getEntries().map((entry) => entry.entryName)
    assert.ok(names.includes('project.json'))
    assert.ok(names.includes('manifest.json'))
    assert.ok(names.includes(`conversations/${conv.id}.json`))
    assert.ok(names.includes(`conversations/${conv.id}.md`))

    const again = createProject({ name: '直接删除项目', paths: [] })
    const doomed = createConversation({ projectId: again.id })
    deleteProject(again.id, { mode: 'delete' })
    assert.equal(listProjects().length, 0)
    assert.equal(listConversations().length, 0)
    assert.ok(!fs.existsSync(path.join(root, 'conversations', `${doomed.id}.json`)), '对话文件应随项目删除')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('agentProjects：手动排序只改同项目顺序，归档不删数据，分类文件索引只收真实文件', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const {
    initAgentStore,
    createProject,
    archiveProject,
    resolveRunScope,
    createConversation,
    saveConversation,
    listConversations,
    reorderConversations
  } = require(path.join(dir, 'agentProjects.cjs'))

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-agent-order-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-category-'))
  const indexed = path.join(outside, 'note.md')
  fs.writeFileSync(indexed, '# 分类索引\n', 'utf8')
  try {
    initAgentStore(root)
    const p1 = createProject({ name: '排序项目', paths: [] })
    const p2 = createProject({ name: '另一个项目', paths: [] })

    const c1 = createConversation({ projectId: p1.id, title: '一' })
    const c2 = createConversation({ projectId: p1.id, title: '二' })
    const c3 = createConversation({ projectId: p1.id, title: '三' })
    const other = createConversation({ projectId: p2.id, title: '别的项目' })

    // 新对话排在最上面：order 为负
    assert.deepEqual(listConversations(p1.id).map((item) => item.id), [c3.id, c2.id, c1.id])

    // 把“三”拖到“一”前面：顺序固定写回 0..n
    reorderConversations(p1.id, c3.id, c1.id, 'before')
    assert.deepEqual(listConversations(p1.id).map((item) => item.id), [c2.id, c3.id, c1.id])
    assert.deepEqual(listConversations(p1.id).map((item) => item.order), [0, 1, 2])

    // 点击/保存对话只改 updatedAt，不改顺序
    saveConversation(c3.id, { turns: [{ id: 'x', role: 'user', text: '更新' }] })
    assert.deepEqual(listConversations(p1.id).map((item) => item.id), [c2.id, c3.id, c1.id])

    // 跨项目必须拒绝，且不能写坏任何一边
    assert.throws(() => reorderConversations(p1.id, c2.id, other.id, 'after'))
    assert.deepEqual(listConversations(p1.id).map((item) => item.id), [c2.id, c3.id, c1.id])

    // 归档只收起项目，不删除对话
    archiveProject(p1.id, true)
    const archived = listConversations(p1.id)
    assert.equal(archived.length, 3)
    assert.ok(archiveProject(p1.id, false).archivedAt === null)

    // 分类项目：目录留空，但精确文件白名单真实进入运行范围
    const categoryProject = createProject({
      name: '分类项目',
      paths: [],
      categoryId: 'cat-1',
      fileIndex: [indexed, path.join(outside, 'missing.md')]
    })
    const categoryScope = resolveRunScope(categoryProject.id, null)
    assert.equal(categoryScope.workspace.startsWith(root), true)
    assert.deepEqual(categoryScope.files, [path.resolve(indexed)])

    // 同一分类只允许一个项目：重复从分类创建时必须被主进程拦住
    assert.throws(
      () => createProject({ name: '重复分类项目', paths: [], categoryId: 'cat-1', fileIndex: [indexed] }),
      /已经创建过项目/
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('historyStore：删除历史只移除打开记录，不删除磁盘文件', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const { initSettingsStore } = require(path.join(dir, 'settingsStore.cjs'))
  const { initHistoryStore, addHistory, listHistory, removeHistory } = require(path.join(dir, 'historyStore.cjs'))

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-history-store-'))
  const file = path.join(root, 'note.md')
  fs.writeFileSync(file, '# 保留\n', 'utf8')
  try {
    initSettingsStore(root)
    initHistoryStore(root)
    addHistory({ filePath: file, fileName: 'note.md', fileSize: 7, fileCategory: 'markdown' })
    assert.equal((await listHistory()).length, 1)
    assert.ok(fs.existsSync(file))

    removeHistory(file)
    assert.equal((await listHistory()).length, 0)
    assert.ok(fs.existsSync(file), '删除历史记录不应删除磁盘文件')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('historyStore：正文搜索异步读取，跳过缺失与超大文件', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const { initSettingsStore } = require(path.join(dir, 'settingsStore.cjs'))
  const { initHistoryStore, addHistory, searchHistoryContent } = require(path.join(dir, 'historyStore.cjs'))

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-history-search-'))
  const plain = path.join(root, 'plain.md')
  const utf16 = path.join(root, 'utf16.md')
  const large = path.join(root, 'large.md')
  const missing = path.join(root, 'missing.md')
  fs.writeFileSync(plain, '# 普通\n这里有 needle 关键词\n', 'utf8')
  fs.writeFileSync(utf16, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('UTF16 needle 内容', 'utf16le')]))
  fs.writeFileSync(large, `needle\n${'x'.repeat(2 * 1024 * 1024 + 1)}`, 'utf8')
  try {
    initSettingsStore(root)
    initHistoryStore(root)
    addHistory({ filePath: plain, fileName: 'plain.md', fileSize: 30, fileCategory: 'markdown' })
    addHistory({ filePath: utf16, fileName: 'utf16.md', fileSize: 30, fileCategory: 'markdown' })
    addHistory({ filePath: large, fileName: 'large.md', fileSize: 2 * 1024 * 1024 + 6, fileCategory: 'markdown' })
    addHistory({ filePath: missing, fileName: 'missing.md', fileSize: 1, fileCategory: 'markdown' })

    const hits = await searchHistoryContent('needle')
    assert.deepEqual(hits.map((item) => item.fileName).sort(), ['plain.md', 'utf16.md'])
    assert.ok(hits.every((item) => item.excerpt.includes('needle')))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('modelCatalog：内置厂商可选，/models 列表能解析也能报错', async () => {
  const http = await import('node:http')
  const { AGENT_VENDORS, listVendorModels } = require(path.join(dir, 'modelCatalog.cjs'))
  const ids = AGENT_VENDORS.map((item) => item.id)
  assert.ok(ids.includes('deepseek'))
  assert.ok(ids.includes('custom'))
  assert.ok(AGENT_VENDORS.find((item) => item.id === 'openai').baseUrl.endsWith('/v1'))

  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          data: [
            { id: 'model-b', input_modalities: ['text', 'image'] },
            { id: 'model-a', input_modalities: ['text'] },
            { id: 'model-a', input_modalities: ['text'] }
          ]
        })
      )
      return
    }
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'bad key' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    const ok = await listVendorModels({
      id: 'p', name: 'p', vendor: 'custom', baseUrl: `http://127.0.0.1:${port}/v1`,
      model: '', apiKey: 'k', temperature: 0, maxTokens: 0, headers: ''
    })
    assert.equal(ok.ok, true)
    assert.deepEqual(ok.models, ['model-a', 'model-b'])
    assert.deepEqual(ok.visionModels, ['model-b'])

    const bad = await listVendorModels({
      id: 'p', name: 'p', vendor: 'custom', baseUrl: `http://127.0.0.1:${port}/bad`,
      model: '', apiKey: '', temperature: 0, maxTokens: 0, headers: ''
    })
    assert.equal(bad.ok, false)
    assert.ok(bad.message.includes('401'))
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('sessionTask：内核会话标题取真实用户任务，不展示历史包装和时间戳', () => {
  const { sessionTask } = require(path.join(dir, 'agentManager.cjs'))
  const lines = [
    JSON.stringify({ type: 'session', data: { title: null } }),
    JSON.stringify({
      type: 'message',
      data: { message: { role: 'user', content: '<environment_context>cwd</environment_context>' } }
    }),
    JSON.stringify({
      type: 'message',
      data: { message: { role: 'user', content: '这是同一对话里较早的回合，只用于理解指代。 用户：修一下续接会话列表 助手：好的' } }
    }),
    JSON.stringify({ type: 'run_end', ok: true })
  ]
  assert.equal(sessionTask(lines), '修一下续接会话列表')
  assert.equal(sessionTask([JSON.stringify({ type: 'message', data: { message: { role: 'user', content: '这些是用户随当前消息附加的资料，只作背景' } } })]), '')
})

test('markdownRenderer：HTML 导出保留进度卡与任务勾选', () => {
  const { createMarkdown } = require(path.join(dir, 'markdownRenderer.cjs'))
  const html = createMarkdown().render(
    [':::progress', 'title: 2027 考研', 'target: 2026-12-20', 'total: 354', ':::', '', '- [ ] 政治肖八', '- [x] 英语真题'].join('\n')
  )
  assert.match(html, /class="mdpad-progress /)
  assert.match(html, /data-progress-spec="/)
  assert.match(html, /class="task-checkbox"/)
  assert.doesNotMatch(html, /\[ \]/)
  assert.doesNotMatch(html, /:::progress/)
})

test('diffHunks：逐段计算与拒绝/接受偏移准确', () => {
  const { computeDiffHunks, applyRejectHunk, applyAcceptHunk, buildDiffDisplay } = require(path.join(dir, 'diffHunks.cjs'))
  const before = ['line1', 'old2', 'line3', 'line4', 'old5', 'old6', 'line7'].join('\n')
  const after = ['line1', 'new2', 'new2b', 'line3', 'line4', 'new5', 'line7'].join('\n')
  const hunks = computeDiffHunks(before, after)
  assert.equal(hunks.length, 2)
  assert.equal(hunks[0].oldStart, 2)
  assert.equal(hunks[0].newStart, 2)
  assert.equal(hunks[1].oldStart, 5)
  assert.equal(hunks[1].newStart, 6)
  assert.deepEqual(hunks[0].oldLines, ['old2'])
  assert.deepEqual(hunks[0].newLines, ['new2', 'new2b'])
  const display = buildDiffDisplay(before, after)
  assert.equal(display.length, 2)
  assert.match(display[0].header, /^@@ -\d+,\d+ \+\d+,\d+ @@$/)
  assert.ok(display[0].unifiedLines.some((line) => line.kind === 'context'))
  assert.ok(display[0].unifiedLines.some((line) => line.kind === 'del'))
  assert.ok(display[0].unifiedLines.some((line) => line.kind === 'add'))
  assert.ok(display[0].splitRows.some((row) => row.left && row.right))
  // 拒绝第一段后，第二段行号应自动偏移并能正确拒绝/接受
  const rejected = applyRejectHunk(after, hunks, hunks[0].id)
  assert.equal(rejected.hunks.length, 1)
  assert.ok(rejected.content.includes('line1\nold2\nline3'))
  const rejectedAll = applyRejectHunk(rejected.content, rejected.hunks, rejected.hunks[0].id)
  assert.equal(rejectedAll.content, before)
  assert.equal(rejectedAll.hunks.length, 0)
  // 接受测试
  const left = applyAcceptHunk(hunks, hunks[0].id)
  assert.equal(left.length, 1)
})

test('ecosystemImport：支持 Codex TOML、Claude/Cursor/豆包/DeepSeek JSON 与 MD 导入', () => {
  const {
    parseMcpConfigText,
    parseTeamConfigText,
    importEcosystemSkillsFromPath
  } = require(path.join(dir, 'ecosystemImport.cjs'))

  const codexToml = `
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
env = { API_KEY = "abc" }

[agents.reviewer]
name = "审校专员"
description = "核查文档"
developer_instructions = "只做检查不改文件"
max_steps = 6
`
  const mcpFromToml = parseMcpConfigText(codexToml)
  assert.equal(mcpFromToml.length, 1)
  assert.equal(mcpFromToml[0].name, 'context7')
  assert.equal(mcpFromToml[0].command, 'npx')
  assert.equal(mcpFromToml[0].args, '-y @upstash/context7-mcp')
  assert.equal(mcpFromToml[0].env, 'API_KEY=abc')

  const teamFromToml = parseTeamConfigText(codexToml)
  assert.equal(teamFromToml.length, 1)
  assert.equal(teamFromToml[0].id, 'reviewer')
  assert.equal(teamFromToml[0].maxSteps, 6)

  const jsonMcp = parseMcpConfigText(JSON.stringify({
    mcpServers: {
      fetch: { command: 'uvx', args: ['mcp-server-fetch'], env: { FOO: 'bar' } }
    }
  }))
  assert.equal(jsonMcp.length, 1)
  assert.equal(jsonMcp[0].command, 'uvx')

  const mdAgent = parseTeamConfigText(
    '---\nname: writer\ndescription: 文档撰写\ntools: [read, write, web_search]\n---\n请帮我写结构清晰的 Markdown。',
    'writer.md'
  )
  assert.equal(mdAgent.length, 1)
  assert.equal(mdAgent[0].id, 'writer')
  assert.deepEqual(mdAgent[0].tools, ['fs_read', 'fs_write', 'web_search'])
  assert.ok(mdAgent[0].systemPrompt.includes('Markdown'))

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-eco-'))
  try {
    const srcDir = path.join(tmp, 'src-skills', 'doubao-helper')
    const dstDir = path.join(tmp, 'dst-skills')
    fs.mkdirSync(srcDir, { recursive: true })
    fs.writeFileSync(
      path.join(srcDir, 'skill.json'),
      JSON.stringify({ name: 'doubao-helper', description: '豆包技能导入', prompt: '执行规范' }),
      'utf8'
    )
    const imported = importEcosystemSkillsFromPath(path.join(tmp, 'src-skills'), dstDir)
    assert.equal(imported.count, 1)
    assert.ok(fs.existsSync(path.join(dstDir, 'doubao-helper', 'SKILL.md')))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('ecosystemDiscover：识别 Cursor skills-cursor 候选目录，空目录不计入', () => {
  const { discoverEcosystemSources } = require(path.join(dir, 'ecosystemImport.cjs'))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-discover-'))
  try {
    fs.mkdirSync(path.join(home, '.cursor', 'skills-cursor', 'review'), { recursive: true })
    fs.writeFileSync(path.join(home, '.cursor', 'skills-cursor', 'review', 'SKILL.md'), '# Review', 'utf8')
    fs.mkdirSync(path.join(home, '.claude', 'skills', 'writer'), { recursive: true })
    fs.writeFileSync(path.join(home, '.claude', 'skills', 'writer', 'SKILL.md'), '# Writer', 'utf8')
    fs.mkdirSync(path.join(home, '.deepseek', 'skills'), { recursive: true })

    const sources = discoverEcosystemSources(home)
    const cursor = sources.filter((s) => s.kind === 'skills' && s.ecosystem === 'cursor')
    assert.equal(cursor.length, 1)
    assert.ok(cursor[0].path.endsWith(path.join('.cursor', 'skills-cursor')))
    const claude = sources.filter((s) => s.kind === 'skills' && s.ecosystem === 'claude')
    assert.equal(claude.length, 1)
    const deepseek = sources.filter((s) => s.kind === 'skills' && s.ecosystem === 'deepseek')
    assert.equal(deepseek.length, 0)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('ecosystemDiscover：技能数只统计可导入条目，不把 README/缓存算进去', () => {
  const { discoverEcosystemSources } = require(path.join(dir, 'ecosystemImport.cjs'))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-discover-count-'))
  try {
    const skillsDir = path.join(home, '.codex', 'skills')
    for (const name of ['alpha', 'beta', 'gamma']) {
      fs.mkdirSync(path.join(skillsDir, name), { recursive: true })
      fs.writeFileSync(path.join(skillsDir, name, 'SKILL.md'), `# ${name}`, 'utf8')
    }
    fs.writeFileSync(path.join(skillsDir, 'README.md'), '# 说明，不是技能', 'utf8')
    fs.mkdirSync(path.join(skillsDir, 'cache'), { recursive: true })
    fs.writeFileSync(path.join(skillsDir, 'cache', 'tmp.txt'), 'cache', 'utf8')
    fs.writeFileSync(path.join(skillsDir, '.DS_Store'), 'junk', 'utf8')
    const codex = discoverEcosystemSources(home).filter(
      (s) => s.kind === 'skills' && s.ecosystem === 'codex'
    )
    assert.equal(codex.length, 1)
    assert.equal(codex[0].countHint, 3)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('agentProtocol：网络、子智能体、并行工具数参数正确透传', () => {
  const cfg = normalizeAgentConfig({
    workspaceRoot: 'F:/docs',
    dataDir: 'F:/data',
    demo: true,
    delegate: true,
    allowWeb: true,
    subagentMaxDepth: 2,
    subagentMaxWidth: 6,
    maxParallelTools: 12,
    teamMembers: [
      {
        id: 'codex-worker',
        name: 'Codex CLI',
        runner: 'cli',
        cliCommand: 'codex',
        cliArgs: 'exec {task}',
        cliTimeoutS: 999,
        role: ' 代码重构 ',
        skills: ['slides', 'slides', 'pdf'],
        knowledge: [' D:/规范.md '],
        acceptance: ['给出改动行号'],
        handoff: '交回主代理复核',
        modes: ['parallel', 'relay', 'parallel'],
        maxSteps: 99
      }
    ]
  })
  assert.equal(cfg.teamMembers[0].runner, 'cli')
  assert.equal(cfg.teamMembers[0].cliCommand, 'codex')
  assert.equal(cfg.teamMembers[0].cliArgs, 'exec {task}')
  assert.equal(cfg.teamMembers[0].cliTimeoutS, 600)
  assert.equal(cfg.teamMembers[0].role, '代码重构')
  assert.deepEqual(cfg.teamMembers[0].skills, ['slides', 'pdf'])
  assert.deepEqual(cfg.teamMembers[0].knowledge, ['D:/规范.md'])
  assert.deepEqual(cfg.teamMembers[0].modes, ['parallel', 'relay'])
  assert.equal(cfg.teamMembers[0].maxSteps, 16)
  const args = buildKernelArgs(cfg, '搜索并分析', undefined, [], [], '', '', [], [], 'F:/data/memory/p1', true, {
    globalMemoryDir: 'F:/data/memory/global',
    webConfigPath: 'F:/data/web.json',
    subagentModelsPath: 'F:/data/subagent-models.json'
  })
  assert.ok(args.includes('--allow-web'))
  assert.equal(args[args.indexOf('--web-config') + 1], 'F:/data/web.json')
  assert.equal(args[args.indexOf('--delegate-depth') + 1], '2')
  assert.equal(args[args.indexOf('--delegate-width') + 1], '6')
  assert.equal(args[args.indexOf('--max-parallel-tools') + 1], '12')
  assert.equal(args[args.indexOf('--subagent-models-json') + 1], 'F:/data/subagent-models.json')
  assert.equal(args[args.indexOf('--global-memory-dir') + 1], 'F:/data/memory/global')
})

test('agentProtocol：专家是基础工具 + 特殊工具，CLI 默认可当主代理', () => {
  const cfg = normalizeAgentConfig({
    workspaceRoot: 'F:/docs',
    dataDir: 'F:/data',
    demo: true,
    teamMembers: [
      { id: 'doc-expert', name: '文档专家', runner: 'builtin', tools: ['doc_create'], maxSteps: 8 },
      { id: 'pi-worker', name: 'Pi', runner: 'cli', cliCommand: 'pi.cmd', cliArgs: '--print {task}' }
    ]
  })
  assert.equal(cfg.teamMembers[0].mainAgentEligible, true)
  assert.deepEqual(cfg.teamMembers[0].baseTools, ['*'])
  assert.deepEqual(cfg.teamMembers[0].specialTools, ['doc_create'])
  assert.equal(cfg.teamMembers[1].mainAgentEligible, true)
  assert.equal(cliMain.cliMainEligibilityError(cfg.teamMembers[1]), null)
  assert.match(cliMain.cliMainEligibilityError({ ...cfg.teamMembers[1], mainAgentEligible: false }), /没有启用主代理资格/)
  assert.equal(cliMain.cliMainEligibilityError({ runner: 'builtin', mainAgentEligible: false }), null)

  const limited = buildKernelArgs(
    normalizeAgentConfig({ ...cfg, allowedTools: ['fs_read'] }),
    '做文档',
    undefined,
    [],
    [],
    '',
    '',
    [],
    [],
    'F:/data/memory/p1',
    true,
    { memberTools: ['doc_create'] }
  )
  assert.equal(limited[limited.indexOf('--allow-tools') + 1], 'fs_read,doc_create')

  const allBase = buildKernelArgs(
    normalizeAgentConfig({ ...cfg, allowedTools: [] }),
    '做文档',
    undefined,
    [],
    [],
    '',
    '',
    [],
    [],
    'F:/data/memory/p1',
    true,
    { memberTools: ['doc_create'] }
  )
  assert.equal(allBase.includes('--allow-tools'), false)
})

test('agentProtocol：对话级命令与一次性授权都进内核参数，且不重复', () => {
  const cfg = normalizeAgentConfig({ workspaceRoot: 'F:/docs', dataDir: 'F:/data', demo: true, shellAllowlist: ['pytest'] })
  const args = buildKernelArgs(cfg, '继续', undefined, [], [], '', '', [], [], 'F:/data/memory/p1', true, {
    shellGrants: ['whoami', 'pytest', 'WhoAmI'],
    writeGrants: ['D:/outside']
  })
  const allow = args[args.indexOf('--shell-allow') + 1]
  const names = allow.split(',')
  assert.ok(names.includes('whoami'), '一次性命令应进 --shell-allow')
  assert.equal(names.filter((item) => item === 'pytest').length, 1, '对话级命令与全局白名单必须去重')
  assert.equal(names.filter((item) => item === 'whoami').length, 1, '大小写不同的同名命令必须归一')
  const grants = args.filter((item, index) => index > 0 && args[index - 1] === '--grant' && item === 'fs.write=D:/outside')
  assert.equal(grants.length, 1, '一次性写入目录应进 --grant 且只出现一次')
})

test('agentBridge：宿主运行时事实写清档位、可写目录与余额，不知道就说未查询', () => {
  const base = bridge.getAgentConfig()
  const readonly = bridge.hostRuntimeBlock(
    { ...base, allowWrite: false, allowShell: false, capabilityGrants: { fsRead: [], fsWrite: [] } },
    'D:/workspace',
    { model: 'DeepSeek / deepseek-chat', balance: { ok: true, total: 1.2, currency: 'CNY' } }
  )
  assert.ok(readonly.includes('当前模型：DeepSeek / deepseek-chat'))
  assert.ok(readonly.includes('权限档位：L0 只读'))
  assert.ok(readonly.includes('可写目录：（无'))
  assert.ok(readonly.includes('账户余额：¥1.20'))
  assert.ok(readonly.includes('<host_runtime>'))

  const writable = bridge.hostRuntimeBlock(
    {
      ...base,
      allowWrite: true,
      allowShell: true,
      askBeforeWrite: false,
      capabilityGrants: { fsRead: [], fsWrite: ['E:/outside'] }
    },
    'D:/workspace',
    { model: '', balance: null }
  )
  assert.ok(writable.includes('权限档位：L4 项目内可写'))
  assert.ok(writable.includes('D:/workspace、E:/outside'))
  assert.ok(writable.includes('本轮未查询'))

  const failed = bridge.hostRuntimeBlock(base, 'D:/workspace', {
    balance: { ok: false, message: '没有配置 Key' }
  })
  assert.ok(failed.includes('查询失败：没有配置 Key'))
})

test('contextUsage：分类合计与顶部实际占比对齐，差额进入其他', () => {
  const model = buildContextUsage(129_800, 1_000_000, {
    system: 3_000,
    tools: 4_000,
    conversation: 88_000,
    mcp: 0,
    skills: 1_000
  })
  assert.equal(model.accountedTokens, 96_000)
  assert.equal(model.unaccountedTokens, 33_800)
  assert.equal(model.totalPercent, 13)
  assert.equal(model.segments.at(-1).key, 'other')
  assert.equal(model.segments.at(-1).label, '其他 / 计数差异')
  assert.equal(model.segments.reduce((sum, item) => sum + item.value, 0), 129_800)

  const estimatedHigher = buildContextUsage(80_000, 1_000_000, {
    system: 20_000,
    tools: 20_000,
    conversation: 60_000,
    mcp: 10_000,
    skills: 10_000
  })
  assert.equal(estimatedHigher.accountedTokens, 80_000)
  assert.equal(estimatedHigher.unaccountedTokens, 0)
  assert.equal(estimatedHigher.totalPercent, 8)
  assert.ok(estimatedHigher.segments.every((item) => item.key !== 'other'))
  assert.equal(Math.round(estimatedHigher.segments.reduce((sum, item) => sum + item.value, 0)), 80_000)
})

test('memoryDistill：批次提示词带来源约束，解析兼容代码围栏', () => {
  const messages = buildMemoryDistillMessages({
    scope: 'global',
    profile: '# 画像\n- 旧事实',
    entries: [{ id: 'G-1', title: '标题', body: '正文', source: ['inbox/a.md'] }],
    samples: '### inbox/a.md\n新事实'
  })
  assert.ok(messages.system.includes('严格 JSON'))
  assert.ok(messages.user.includes('偏好与表达风格'))
  assert.ok(messages.user.includes('inbox/'))
  assert.ok(messages.user.includes('[G-1] 标题'))
  assert.ok(messages.user.includes('新事实'))

  const operations = parseMemoryBatch('```json\n{"operations":[{"op":"create","title":"x"}]}\n```')
  assert.equal(operations.length, 1)
  assert.equal(operations[0].op, 'create')
  assert.deepEqual(parseMemoryBatch('不是 JSON'), [])
  assert.deepEqual(parseMemoryBatch('{"operations":[]}'), [])
})

test('PDF 纳入 Office 标签并直接返回原文件字节', async () => {
  assert.ok(OFFICE_EXTENSION_SET.has('pdf'))
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-pdf-test-'))
  try {
    const file = path.join(tmpDir, 'sample.pdf')
    fs.writeFileSync(file, Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'latin1'))
    const result = await exportOfficePdf(file)
    assert.equal(result.ok, true)
    assert.equal(result.via, 'direct')
    assert.equal(Buffer.from(result.data || []).subarray(0, 4).toString('latin1'), '%PDF')

    const bad = path.join(tmpDir, 'bad.pdf')
    fs.writeFileSync(bad, 'not a pdf', 'utf8')
    const badResult = await exportOfficePdf(bad)
    assert.equal(badResult.ok, false)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('host bridge：清单事件与轮内询问走同一 token 通道', async () => {
  let checklistEvent = null
  const bridgeHost = await piHostBridge.startPiHostBridge({
    conversationId: 'bridge-test',
    approval: async () => true,
    ui: async () => ({ ok: true, content: 'ok' }),
    checklist: (snapshot) => { checklistEvent = snapshot },
    question: async (payload) => ({ answer: `回答：${payload.question}`, selected: ['A'], cancelled: false, timed_out: false })
  })
  try {
    const headers = { 'Content-Type': 'application/json', 'x-mdpad-token': bridgeHost.token }
    const snapshot = { goal: '验证桥', items: [{ id: 'C1', title: '第一步', status: 'pending' }] }
    const listResponse = await fetch(`${bridgeHost.url}/checklist`, { method: 'POST', headers, body: JSON.stringify({ checklist: snapshot }) })
    assert.equal(listResponse.status, 200)
    assert.deepEqual(checklistEvent, snapshot)

    const bad = await fetch(`${bridgeHost.url}/checklist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(bad.status, 403)

    const questionResponse = await fetch(`${bridgeHost.url}/question`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ question: '选哪个？', options: [{ label: 'A' }] })
    })
    const answer = await questionResponse.json()
    assert.equal(answer.answer, '回答：选哪个？')
    assert.deepEqual(answer.selected, ['A'])
  } finally {
    bridgeHost.close()
  }
})

test('cli-main：无 {task} 只走 stdin；取消会杀掉进程并标记 cancelled', async () => {
  const stdinInvocation = cliMain.buildCliInvocation({
    template: '-e "process.stdin.pipe(process.stdout)"',
    task: 'stdin 里的一份任务',
    workspace: process.cwd(),
    sessionId: 'conv-stdin',
    executable: process.execPath
  })
  assert.deepEqual(stdinInvocation.args, ['-e', 'process.stdin.pipe(process.stdout)'])
  assert.equal(stdinInvocation.stdin, 'stdin 里的一份任务')

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-cli-cancel-'))
  try {
    const stdinEvents = []
    const stdinChild = cliMain.startCliMainRun({
      invocation: stdinInvocation,
      workspace: tmpDir,
      conversationId: 'cli-stdin',
      timeoutMs: 10_000,
      send: (channel, payload) => stdinEvents.push({ channel, payload })
    })
    await new Promise((resolve) => stdinChild.on('close', () => setTimeout(resolve, 60)))
    const stdinResult = stdinEvents.find((item) => item.channel === 'agent:event' && item.payload.event === 'result')
    assert.equal(stdinResult.payload.final_text, 'stdin 里的一份任务')

    const cancelEvents = []
    const cancelChild = cliMain.startCliMainRun({
      invocation: { executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], stdin: '', usedTaskPlaceholder: true },
      workspace: tmpDir,
      conversationId: 'cli-cancel',
      timeoutMs: 10_000,
      send: (channel, payload) => cancelEvents.push({ channel, payload })
    })
    await new Promise((resolve) => setTimeout(resolve, 200))
    cliMain.killCliProcess(cancelChild)
    await new Promise((resolve) => cancelChild.on('close', () => setTimeout(resolve, 80)))
    const cancelResult = cancelEvents.find((item) => item.channel === 'agent:event' && item.payload.event === 'result')
    assert.equal(cancelResult.payload.ok, false)
    assert.equal(cancelResult.payload.cancelled, true)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('cli-main：参数拆分、占位符与一次性进程事件', async () => {
  assert.deepEqual(cliMain.splitCliArgs('exec -p "hello world" --flag'), ['exec', '-p', 'hello world', '--flag'])
  assert.deepEqual(cliMain.splitCliArgs("--x 'a b'"), ['--x', 'a b'])
  assert.equal(cliMain.isPiCommand('C:/tools/pi.cmd'), true)
  assert.equal(cliMain.isPiCommand('codex'), false)

  const invocation = cliMain.buildCliInvocation({
    template: 'exec {task} --workspace {workspace}',
    task: '做一件事',
    workspace: 'D:/work',
    sessionId: 'conv-1',
    executable: 'codex'
  })
  assert.deepEqual(invocation.args, ['exec', '做一件事', '--workspace', 'D:/work'])
  assert.equal(invocation.usedTaskPlaceholder, true)
  assert.equal(invocation.stdin, '')

  const noPlaceholder = cliMain.buildCliInvocation({
    template: '--stdin',
    task: '完整任务',
    workspace: 'D:/work',
    sessionId: 'conv-1',
    executable: 'llm'
  })
  assert.deepEqual(noPlaceholder.args, ['--stdin'])
  assert.equal(noPlaceholder.usedTaskPlaceholder, false)
  assert.equal(noPlaceholder.stdin, '完整任务')

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-cli-main-'))
  try {
    const events = []
    const child = cliMain.startCliMainRun({
      invocation: { executable: process.execPath, args: ['-e', "process.stdout.write('hello cli')"], stdin: '', usedTaskPlaceholder: true },
      workspace: tmpDir,
      conversationId: 'cli-test',
      timeoutMs: 10_000,
      send: (channel, payload) => events.push({ channel, payload })
    })
    await new Promise((resolve) => child.on('close', () => setTimeout(resolve, 60)))
    const result = events.find((item) => item.channel === 'agent:event' && item.payload.event === 'result')
    assert.ok(result)
    assert.equal(result.payload.ok, true)
    assert.equal(result.payload.final_text, 'hello cli')
    assert.ok(events.some((item) => item.channel === 'agent:exit'))
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('cli-main：退出前先回调 onFinalize，diff 能看到 CLI 刚写的文件', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-cli-finalize-'))
  try {
    const order = []
    const child = cliMain.startCliMainRun({
      invocation: {
        executable: process.execPath,
        args: ['-e', "require('fs').writeFileSync('result.txt','written by cli')"],
        stdin: '',
        usedTaskPlaceholder: true
      },
      workspace: tmpDir,
      conversationId: 'cli-finalize',
      timeoutMs: 10_000,
      send: (channel, payload) => {
        if (channel === 'agent:event' && payload.event === 'result') order.push('result')
        if (channel === 'agent:exit') order.push('exit')
      },
      onFinalize: () => {
        assert.equal(fs.readFileSync(path.join(tmpDir, 'result.txt'), 'utf8'), 'written by cli')
        order.push('finalize')
      }
    })
    await new Promise((resolve) => child.on('close', () => setTimeout(resolve, 60)))
    assert.deepEqual(order, ['finalize', 'result', 'exit'])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

if (process.platform === 'win32') {
  test('cli-main：Windows .cmd 只传任务书指针，stdin 关掉也不丢任务文件', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-cli-cmd-'))
    const taskFile = path.join(tmpDir, 'task.md')
    const mcpFile = path.join(tmpDir, 'mcp.json')
    fs.writeFileSync(taskFile, '完整任务书正文')
    fs.writeFileSync(mcpFile, '{"mcpServers":{}}')
    const pointer = `完整任务书已写入 ${taskFile}\n请先读取这个文件，再执行任务。`
    try {
      const invocation = cliMain.buildCliInvocation({
        template: 'tests/.artifacts/cli-main/fake-cli.cmd {task}',
        task: pointer,
        workspace: process.cwd(),
        sessionId: 'cmd-e2e',
        mcpConfigPath: mcpFile,
        taskFile,
        executable: path.join(process.cwd(), 'tests', '.artifacts', 'cli-main', 'fake-cli.cmd')
      })
      const events = []
      const child = cliMain.startCliMainRun({
        invocation,
        workspace: process.cwd(),
        conversationId: 'cmd-e2e',
        timeoutMs: 15_000,
        send: (channel, payload) => events.push({ channel, payload }),
        env: { MDPAD_MCP_CONFIG: mcpFile, MDPAD_BRIDGE_URL: 'http://127.0.0.1:9', MDPAD_TASK_FILE: taskFile }
      })
      await new Promise((resolve) => child.on('close', () => setTimeout(resolve, 80)))
      const result = events.find((item) => item.channel === 'agent:event' && item.payload.event === 'result')
      assert.ok(result, `没有 result：${JSON.stringify(events)}`)
      assert.equal(result.payload.ok, true, `CLI .cmd 失败：${JSON.stringify(result.payload)}`)
      const body = JSON.parse(result.payload.final_text.trim())
      assert.ok(body.task_chars > 0)
      assert.equal(body.has_task_file, true)
      assert.equal(body.has_mcp_config, true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
}


/* ---------- 皮肤：对比度契约与阅读区铁律 ---------- */

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const themesCss = fs.readFileSync(path.join(repoRoot, 'src/renderer/src/assets/themes.css'), 'utf8')
const mainCss = fs.readFileSync(path.join(repoRoot, 'src/renderer/src/assets/main.css'), 'utf8')
const atmosphereCss = fs.readFileSync(path.join(repoRoot, 'src/renderer/src/assets/theme-atmosphere.css'), 'utf8')

const hexToRgbOf = (hex) => {
  const raw = hex.trim().replace('#', '')
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16))
}
const luminanceOf = ([r, g, b]) => {
  const channel = (c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}
const contrastOf = (fg, bg) => {
  const a = luminanceOf(hexToRgbOf(fg))
  const b = luminanceOf(hexToRgbOf(bg))
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
const cssBlocks = (css) => {
  const blocks = []
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    blocks.push({ selector: m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim(), body: m[2] })
  }
  return blocks
}
const cssTokens = (body) => {
  const map = {}
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) map[m[1]] = m[2].trim()
  return map
}

/* ---------- 皮肤包：清单校验与导入 ---------- */

const {
  validateSkinManifest,
  checkSkinTokens,
  skinCss,
  BUILTIN_SKIN_IDS,
  BUNDLED_SKIN_IDS,
  DEFAULT_LIGHT_SKIN,
  DEFAULT_DARK_SKIN,
  SKIN_FORMAT,
  FX,
  MAX_READING_TRANSLUCENCY,
  OPACITY_CAPS
} = require(path.join(dir, 'skinManifest.cjs'))
const skinStore = require(path.join(dir, 'skinStore.cjs'))

test('皮肤：themes.css 只留默认块，且默认块落在对比度契约内', () => {
  const blocks = cssBlocks(themesCss)
  const selectors = blocks.map((b) => b.selector)
  assert.deepEqual(selectors, [':root', 'html.dark'], 'themes.css 只应保留浅色 / 深色两个默认块')

  for (const block of blocks) {
    const id = block.selector === 'html.dark' ? DEFAULT_DARK_SKIN : DEFAULT_LIGHT_SKIN
    const t = cssTokens(block.body)
    const editor = t['--md-editor-bg']
    assert.ok(editor, `${id} 缺少 --md-editor-bg`)
    assert.ok(contrastOf(t['--md-text-strong'], editor) >= 7, `${id} 正文对比度不足`)
    assert.ok(contrastOf(t['--md-text-regular'], editor) >= 7, `${id} 常规文字对比度不足`)
    assert.ok(contrastOf(t['--md-text-secondary'], editor) >= 4.5, `${id} 次要文字对比度不足`)
    assert.ok(contrastOf(t['--md-text-placeholder'], editor) >= 3, `${id} 占位文字对比度不足`)
    assert.ok(contrastOf(t['--md-code-text'], t['--md-code-bg']) >= 4.5, `${id} 代码文字对比度不足`)
    assert.ok(contrastOf(t['--md-action-fg'], t['--md-action-bg']) >= 4.5, `${id} 主按钮对比度不足`)
    for (const surface of ['--md-sidebar-bg', '--md-surface', '--md-chrome-bg']) {
      const ratio = contrastOf(t['--md-text-secondary'], t[surface])
      assert.ok(ratio >= 4.5, `${id} 次要文字在 ${surface} 上对比度 ${ratio.toFixed(2)} < 4.5`)
    }
  }
})

/** 读随包皮肤：清单 + 素材 + 采样，现场校验一次，并与预构建产物对账 */
function loadBundledSkin(id) {
  const dirPath = path.join(repoRoot, 'src/renderer/src/assets/skins', id)
  const manifest = JSON.parse(fs.readFileSync(path.join(dirPath, 'skin.json'), 'utf-8'))
  const assetsDir = path.join(dirPath, 'assets')
  const assetPaths = fs.existsSync(assetsDir)
    ? new Set(fs.readdirSync(assetsDir).map((name) => `assets/${name}`))
    : new Set()
  const samplesPath = path.join(dirPath, 'samples.json')
  const samples = fs.existsSync(samplesPath) ? JSON.parse(fs.readFileSync(samplesPath, 'utf-8')) : null
  const wallpaper = (manifest.layers ?? []).find((l) => l.plane === 'wallpaper' || l.plane === 'reading')
  const result = validateSkinManifest(manifest, {
    builtinIds: [],
    allowVariants: true,
    assetPaths,
    patternSamples: samples ?? {},
    wallpaperSamples: samples && wallpaper ? samples[wallpaper.asset] : null
  })
  const prebuiltPath = path.join(dirPath, 'skin.prebuilt.json')
  const prebuilt = fs.existsSync(prebuiltPath) ? JSON.parse(fs.readFileSync(prebuiltPath, 'utf-8')) : null
  return { manifest, result, prebuilt }
}

test('皮肤：随包 17 套都有预构建产物，且与现场校验逐字段一致', () => {
  for (const id of BUNDLED_SKIN_IDS) {
    const { result, prebuilt } = loadBundledSkin(id)
    assert.equal(result.ok, true, `${id}：${result.errors.join('；')}`)
    assert.ok(prebuilt, `${id} 缺少 skin.prebuilt.json，请重跑 node scripts/generate-skins.mjs`)
    assert.deepEqual(
      prebuilt,
      result.skin,
      `${id} 的 skin.prebuilt.json 与清单不一致，请重跑 node scripts/generate-skins.mjs`
    )
  }
})

test('皮肤：随包皮肤都带明暗两套配色，且每个变体都满足对比度契约', () => {
  for (const id of BUNDLED_SKIN_IDS) {
    const { prebuilt } = loadBundledSkin(id)
    assert.ok(prebuilt.variants.light && prebuilt.variants.dark, `${id} 缺少明暗变体`)
    for (const [mode, variant] of Object.entries(prebuilt.variants)) {
      const isDefault =
        (mode === 'light' && id === DEFAULT_LIGHT_SKIN) || (mode === 'dark' && id === DEFAULT_DARK_SKIN)
      const problems = checkSkinTokens(variant.tokens, { isDefault })
      assert.deepEqual(problems, [], `${id}/${mode} 违反对比度契约：${problems.join('；')}`)
      assert.equal(variant.mode, mode, `${id}/${mode} 变体模式不一致`)
      assert.ok(FX.includes(variant.fx), `${id}/${mode} 的 fx 非法：${variant.fx}`)
      assert.ok(
        variant.limits.maxReadingTranslucency >= 0 && variant.limits.maxReadingTranslucency <= MAX_READING_TRANSLUCENCY,
        `${id}/${mode} 透底上限越界：${variant.limits.maxReadingTranslucency}`
      )
    }
  }
})

test('皮肤：15 套随包皮肤都带壁纸层，透底行程由契约给出', () => {
  for (const id of BUILTIN_SKIN_IDS) {
    const { result, prebuilt } = loadBundledSkin(id)
    assert.equal(result.ok, true, `${id}：${result.errors.join('；')}`)
    assert.ok(
      !result.warnings.some((w) => /超过对比度上限|低于对比度下限/.test(w)),
      `${id} 不应触发对比度收口：${result.warnings.join('；')}`
    )
    for (const [mode, variant] of Object.entries(prebuilt.variants)) {
      const wallpaper = variant.layers.find((l) => l.plane === 'wallpaper')
      assert.ok(wallpaper, `${id}/${mode} 缺少壁纸层`)
      assert.ok(wallpaper.opacity > 0.05, `${id}/${mode} 壁纸浓度被压到 ${wallpaper.opacity}，图案会看不见`)
      assert.ok(
        variant.frameVeil >= 0.7 && variant.frameVeil <= 1,
        `${id}/${mode} frameVeil 越界：${variant.frameVeil}`
      )
      assert.ok(
        variant.limits.maxReadingTranslucency >= 0.05,
        `${id}/${mode} 透底行程被压到 ${variant.limits.maxReadingTranslucency}`
      )
    }
  }
})

test('皮肤：随包图案皮肤的纹样保持可见，透底行程由契约给出', () => {
  for (const id of ['emperor', 'jiangnan']) {
    const { result, prebuilt } = loadBundledSkin(id)
    assert.equal(result.ok, true, `${id}：${result.errors.join('；')}`)
    assert.ok(
      !result.warnings.some((w) => /超过对比度上限/.test(w)),
      `${id} 不应触发对比度收口：${result.warnings.join('；')}`
    )
    for (const [mode, variant] of Object.entries(prebuilt.variants)) {
      assert.ok(variant.layers.some((l) => l.plane === 'wallpaper'), `${id}/${mode} 缺少壁纸层`)
      const frame = variant.layers.filter((l) => l.plane === 'frame')
      assert.ok(frame.length >= 1, `${id}/${mode} 缺少框架纹样`)
      for (const layer of frame) {
        assert.ok(layer.opacity > 0.05, `${id}/${mode}/${layer.id} 透明度被压到 ${layer.opacity}，图案会看不见`)
      }
      assert.ok(
        variant.limits.maxReadingTranslucency >= 0.05,
        `${id}/${mode} 透底行程被压到 ${variant.limits.maxReadingTranslucency}`
      )
      assert.ok(variant.limits.frameCaps, `${id}/${mode} limits 应给出各框架图层的上限`)
    }
  }
})

test('皮肤材质：每个 fx 覆盖四个非阅读表面，且至少一个表面带动效', () => {
  const css = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/assets/theme-atmosphere.css'), 'utf-8')
  const surfaces = ['.title-bar::after', '.sidebar::after', '.status-bar::after', '.empty-state::before']

  for (const fx of FX) {
    if (fx === 'none') continue
    const blocks = [...css.matchAll(new RegExp(`html\\[data-skin-fx='${fx}'\\][^{}]*\\{[^}]*\\}`, 'g'))].map((m) => m[0])
    for (const surface of surfaces) {
      assert.ok(
        blocks.some((block) => block.includes(surface)),
        `${fx} 缺少 ${surface} 的材质：四个非阅读表面必须全部覆盖`
      )
    }
    assert.ok(
      blocks.some((block) => /animation:/.test(block)),
      `${fx} 没有任何表面带动效：打开文档后必须还看得到动效`
    )
  }

  // 阅读区铁律不能被材质层破坏
  assert.ok(
    /\.editor-area[\s\S]{0,200}?background-image:\s*none\s*!important/.test(css),
    '阅读区必须保持纯色，材质层不得铺进编辑/预览区'
  )

  // 材质层必须服从「皮肤动效策略」，不能只管图层不管材质
  const offBlock = css.match(/^html\.md-skin-motion-off[^{]*\{[^}]*\}/m)
  assert.ok(offBlock && /animation:\s*none\s*!important/.test(offBlock[0]), '动效策略为 off 时材质必须全停')
  const alwaysBlock = css.match(/^html\.md-skin-motion-always[^{]*\{[^}]*\}/m)
  assert.ok(alwaysBlock && /animation-play-state:\s*running/.test(alwaysBlock[0]), '动效策略为 always 时材质应常开')
})

test('皮肤：令牌按 data-skin-id 注入，双变体各写各的、单变体两种模式同套', () => {
  const { prebuilt } = loadBundledSkin('ink-wash')
  const dual = skinCss('ink-wash', prebuilt.variants)
  assert.ok(/html:not\(\.dark\)\[data-skin-id='ink-wash'\]/.test(dual), '浅色变体应只在浅色模式生效')
  assert.ok(/html\.dark\[data-skin-id='ink-wash'\]/.test(dual), '深色变体应只在深色模式生效')
  assert.ok(!/data-dark-palette/.test(dual), '不应再使用 data-dark-palette 选择器')

  const single = skinCss('unit-skin', { dark: prebuilt.variants.dark })
  assert.ok(/html\.dark\[data-skin-id='unit-skin'\],\s*\nhtml:not\(\.dark\)\[data-skin-id='unit-skin'\]/.test(single), '单套配色应同时对两种模式生效')
  assert.ok(/--md-skin-frame-veil:/.test(single), '规则体应带框架遮罩变量')
})

test('皮肤：阅读区不铺纹路、不跑动效', () => {
  const guard = /\.editor-area[\s\S]{0,400}?background-image:\s*none\s*!important/
  assert.ok(guard.test(mainCss), 'main.css 缺少阅读区 background-image: none 铁律')
  assert.ok(/animation:\s*none\s*!important/.test(mainCss), 'main.css 缺少阅读区 animation: none 铁律')

  const readingSelector = /editor-area|split-editor|split-preview|cm-editor|markdown-body|preview-pane/
  for (const block of cssBlocks(atmosphereCss)) {
    if (!readingSelector.test(block.selector)) continue
    // 允许出现「关掉」的铁律（none），不允许真的铺纹路或加动效
    const normalized = (value) => value.replace(/!important/g, '').trim()
    for (const m of block.body.matchAll(/background-image\s*:\s*([^;]+)/g)) {
      assert.equal(normalized(m[1]), 'none', `材质层不允许给阅读区铺纹路：${block.selector}`)
    }
    for (const m of block.body.matchAll(/animation\s*:\s*([^;]+)/g)) {
      assert.equal(normalized(m[1]), 'none', `材质层不允许给阅读区加动效：${block.selector}`)
    }
  }
})

test('皮肤：材质按 data-skin-fx 取纹路，动效默认暂停，只在 busy / idle 时运行', () => {
  assert.ok(/html\[data-skin-fx='[a-z]+'\]/.test(atmosphereCss), '材质层应按 data-skin-fx 取纹路')
  assert.ok(!/data-dark-palette/.test(atmosphereCss), '材质层不应再按皮肤 id 写死')
  assert.ok(/animation-play-state:\s*paused/.test(atmosphereCss), '材质层默认应为 paused')
  assert.ok(/html\.md-fx-busy/.test(atmosphereCss), '缺少 md-fx-busy 开关')
  assert.ok(/html\.md-fx-idle/.test(atmosphereCss), '缺少 md-fx-idle 开关')
  assert.ok(/prefers-reduced-motion/.test(atmosphereCss), '缺少 reduced-motion 兜底')
})

/* ---------- 皮肤包：导入清单 ---------- */

const baseManifest = (overrides = {}) => ({
  format: SKIN_FORMAT,
  id: 'unit-skin',
  name: '单测皮肤',
  version: '1.0.0',
  mode: 'dark',
  colors: {
    chrome: '#14161c',
    sidebar: '#101218',
    surface: '#1b1f29',
    editor: '#151821',
    accent: '#7aa2ff'
  },
  text: 'auto',
  code: 'auto',
  layers: [
    {
      id: 'wallpaper',
      plane: 'wallpaper',
      asset: 'assets/wallpaper.svg',
      size: 'cover',
      position: 'center',
      repeat: 'no-repeat',
      opacity: 0.5
    }
  ],
  ...overrides
})
const ASSETS = new Set(['assets/wallpaper.svg', 'assets/pattern.svg'])
const check = (manifest, assetPaths = ASSETS) =>
  validateSkinManifest(manifest, { builtinIds: BUILTIN_SKIN_IDS, assetPaths })

test('皮肤包：合法清单通过校验并求出文字色（单套配色）', () => {
  const result = check(baseManifest())
  assert.equal(result.ok, true, result.errors.join('；'))
  assert.equal(result.skin.id, 'unit-skin')
  assert.deepEqual(Object.keys(result.skin.variants), ['dark'], '导入包只应有一套配色')
  const variant = result.skin.variants.dark
  assert.equal(variant.mode, 'dark')
  assert.equal(variant.layers.length, 1)
  // text 写 auto 时由求解器反推，必须真的给出令牌
  assert.ok(variant.tokens['--md-text-strong'])
  assert.ok(variant.tokens['--md-editor-bg'])
  assert.equal(variant.swatch.mode, 'dark')
})

test('皮肤包：导入包写 variants 一律拒绝', () => {
  const result = check(
    baseManifest({
      variants: { dark: { colors: baseManifest().colors } }
    })
  )
  assert.equal(result.ok, false)
  assert.ok(
    result.errors.some((e) => /不支持 variants/.test(e)),
    `应命中 variants 拒绝，实际：${result.errors.join('；')}`
  )
})

test('皮肤包：清单里的危险与越界写法一律拒绝', () => {
  const cases = [
    [baseManifest({ format: 'mdpad-skin/2' }), /format/],
    [baseManifest({ id: 'minimal-void' }), /已被占用/],
    [baseManifest({ id: 'Bad Id' }), /id 只能是/],
    [baseManifest({ mode: 'sepia' }), /mode/],
    [baseManifest({ fx: 'sparkle' }), /fx/],
    [baseManifest({ colors: { chrome: 'red', sidebar: '#101218', surface: '#1b1f29', editor: '#151821', accent: '#7aa2ff' } }), /colors\.chrome/],
    [baseManifest({ layers: [{ id: 'a', plane: 'ceiling', asset: 'assets/wallpaper.svg' }] }), /plane/],
    [baseManifest({ layers: [{ id: 'a', plane: 'wallpaper', asset: 'assets/missing.png' }] }), /不在包内/],
    [baseManifest({ layers: [{ id: 'a', plane: 'wallpaper', asset: '../outside.png' }] }), /asset/],
    [baseManifest({ layers: [{ id: 'a', plane: 'wallpaper', asset: 'assets/wallpaper.svg', size: 'url(x)' }] }), /size/],
    [baseManifest({ layers: [{ id: 'a', plane: 'wallpaper', asset: 'assets/wallpaper.svg', size: 'cover; position: fixed' }] }), /size/],
    [baseManifest({ layers: [{ id: 'a', plane: 'reading', asset: 'assets/wallpaper.svg', animate: 'drift' }] }), /阅读区图层不允许动效/],
    [baseManifest({ layers: [{ id: 'a', plane: 'frame', asset: 'assets/wallpaper.svg', target: 'body' }] }), /target/],
    [baseManifest({ readingVeil: 0.2 }), /readingVeil/],
    [baseManifest({ frameVeil: 0.3 }), /frameVeil/],
    [baseManifest({ preview: 'assets/nope.png' }), /preview/]
  ]
  for (const [manifest, pattern] of cases) {
    const result = check(manifest)
    assert.equal(result.ok, false, `应当拒绝：${JSON.stringify(manifest).slice(0, 80)}`)
    assert.ok(result.errors.some((e) => pattern.test(e)), `错误文案应命中 ${pattern}，实际：${result.errors.join('；')}`)
  }
})

test('皮肤包：readingVeil 不再参与渲染，只给提示', () => {
  const result = check(baseManifest({ readingVeil: 0.86 }))
  assert.equal(result.ok, true, result.errors.join('；'))
  assert.ok(result.warnings.some((w) => /已不再生效/.test(w)))
})

test('皮肤包：前景层透明度超上限按上限收口并给出提示', () => {
  const result = check(
    baseManifest({
      layers: [
        { id: 'front', plane: 'foreground', asset: 'assets/pattern.svg', opacity: 0.95 }
      ]
    })
  )
  assert.equal(result.ok, true, result.errors.join('；'))
  assert.equal(result.skin.variants.dark.layers[0].opacity, OPACITY_CAPS.foreground)
  assert.ok(result.warnings.some((w) => /上限/.test(w)))
})

test('皮肤包：导入 / 列出 / 导出 / 删除闭环', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-skin-'))
  try {
    skinStore.initSkinStore(tmp)
    const zipPath = path.join(tmp, 'template.zip')
    skinStore.buildTemplateZip(zipPath)

    const imported = skinStore.importSkinZip(zipPath)
    assert.equal(imported.ok, true, imported.errors.join('；'))
    assert.equal(imported.skin.id, 'my-skin')
    assert.ok(imported.skin.assets['assets/wallpaper.svg'].startsWith('file://'))
    assert.deepEqual(Object.keys(imported.skin.variants), [imported.skin.variants.light ? 'light' : 'dark'])

    const listed = skinStore.listInstalledSkins()
    assert.equal(listed.length, 1)
    assert.equal(listed[0].id, 'my-skin')
    assert.ok(listed[0].variants)

    // 同一 id 重复导入覆盖，不产生第二份
    assert.equal(skinStore.importSkinZip(zipPath).ok, true)
    assert.equal(skinStore.listInstalledSkins().length, 1)

    const exported = path.join(tmp, 'out.zip')
    assert.equal(skinStore.exportInstalledSkin('my-skin', exported), true)
    assert.ok(fs.statSync(exported).size > 0)

    assert.equal(skinStore.removeInstalledSkin('my-skin'), true)
    assert.equal(skinStore.listInstalledSkins().length, 0)
    // 内置 id 不允许被删
    assert.equal(skinStore.removeInstalledSkin('graphite'), false)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('皮肤包：非 zip、路径穿越、带脚本的 SVG 一律拒绝', () => {
  const AdmZip = require('adm-zip')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-skin-bad-'))
  try {
    skinStore.initSkinStore(tmp)

    const notZip = path.join(tmp, 'fake.zip')
    fs.writeFileSync(notZip, 'not a zip at all')
    assert.equal(skinStore.importSkinZip(notZip).ok, false)

    const traversal = new AdmZip()
    traversal.addFile('skin.json', Buffer.from(JSON.stringify(baseManifest()), 'utf-8'))
    traversal.addFile('AA/evil.png', Buffer.from([1, 2, 3]))
    const traversalPath = path.join(tmp, 'traversal.zip')
    traversal.writeZip(traversalPath)
    // adm-zip 写入时会把 ../ 规整掉，所以这里在字节层面换成等长的真穿越路径
    const raw = fs.readFileSync(traversalPath).toString('latin1')
    fs.writeFileSync(traversalPath, Buffer.from(raw.split('AA/evil.png').join('../evil.png'), 'latin1'))
    const traversalResult = skinStore.importSkinZip(traversalPath)
    assert.equal(traversalResult.ok, false)
    assert.ok(
      traversalResult.errors.some((e) => /路径不安全/.test(e)),
      `应命中路径穿越防护，实际：${traversalResult.errors.join('；')}`
    )

    const scripted = new AdmZip()
    scripted.addFile('skin.json', Buffer.from(JSON.stringify(baseManifest()), 'utf-8'))
    scripted.addFile(
      'assets/wallpaper.svg',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf-8')
    )
    const scriptedPath = path.join(tmp, 'scripted.zip')
    scripted.writeZip(scriptedPath)
    const scriptedResult = skinStore.importSkinZip(scriptedPath)
    assert.equal(scriptedResult.ok, false)
    assert.ok(scriptedResult.errors.some((e) => /脚本/.test(e)))

    // 目录里什么都没写进去
    assert.equal(skinStore.listInstalledSkins().length, 0)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('皮肤包：没有素材采样时按最坏情况收口，图案不会把文字拉出契约', () => {
  const manifest = baseManifest({
    layers: [
      { id: 'wallpaper', plane: 'wallpaper', asset: 'assets/wallpaper.svg', opacity: 0.9 },
      { id: 'side', plane: 'frame', target: 'sidebar', asset: 'assets/pattern.svg', opacity: 0.4 }
    ]
  })
  const result = check(manifest)
  assert.equal(result.ok, true, result.errors.join('；'))
  const variant = result.skin.variants.dark
  const side = variant.layers.find((l) => l.id === 'side')
  assert.ok(side.opacity <= 0.05, `无采样时框架纹样应被压到接近 0，实际 ${side.opacity}`)
  assert.ok(result.warnings.some((w) => /超过对比度上限/.test(w)))
  // 没有采样就按纯白 / 纯黑兜底：透底行程必须保守（求解器会先抬高文字余量，再放开一点行程）
  assert.ok(variant.limits.minReadingVeil >= 0.8, `阅读区遮罩应保持较高，实际 ${variant.limits.minReadingVeil}`)
  assert.ok(
    variant.limits.maxReadingTranslucency <= 0.2,
    `无采样时透底行程应保守，实际 ${variant.limits.maxReadingTranslucency}`
  )
})

test('皮肤包：素材采样越亮，图案允许的浓度越低', () => {
  const manifest = baseManifest({
    layers: [
      { id: 'side', plane: 'frame', target: 'sidebar', asset: 'assets/pattern.svg', opacity: 0.4 }
    ]
  })
  const dark = check(manifest, ASSETS)
  const darkSamples = { 'assets/pattern.svg': [[20, 20, 24]] }
  const brightSamples = { 'assets/pattern.svg': [[255, 255, 255]] }
  const withDark = validateSkinManifest(manifest, {
    builtinIds: BUILTIN_SKIN_IDS,
    assetPaths: ASSETS,
    patternSamples: darkSamples
  })
  const withBright = validateSkinManifest(manifest, {
    builtinIds: BUILTIN_SKIN_IDS,
    assetPaths: ASSETS,
    patternSamples: brightSamples
  })
  assert.equal(withDark.ok && withBright.ok, true)
  const capDark = withDark.skin.variants.dark.limits.frameCaps.side
  const capBright = withBright.skin.variants.dark.limits.frameCaps.side
  assert.ok(capDark > capBright, `深色纹样上限 ${capDark} 应高于亮色纹样上限 ${capBright}`)
  assert.ok(dark.ok, '无采样也应能通过校验（只是被收口）')
})
