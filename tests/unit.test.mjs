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
const { matchSearchText, isAsciiPinyinQuery } = require(path.join(dir, 'searchMatch.cjs'))
const { normalizePathKey, fileNameOf } = require(path.join(dir, 'pathUtils.cjs'))
const { normalizeTabSize, normalizeLeadingTabs } = require(path.join(dir, 'markdownCompat.cjs'))
const { clampSidebarWidth, DEFAULT_SETTINGS } = require(path.join(dir, 'defaults.cjs'))
const { detectFileCategory, getFileCategoryLabel } = require(path.join(dir, 'fileCategory.cjs'))
const { countChars } = require(path.join(dir, 'textStats.cjs'))
const { fitContextMenuPosition } = require(path.join(dir, 'contextMenuPosition.cjs'))
const { normalizeAgentConfig,
  buildKernelArgs,
  compactInlineImages,
  parseEventLine,
  DEFAULT_AGENT_CONFIG
} = require(path.join(dir, 'agentProtocol.cjs'))
const { diffWorkspace, lineDiff } = require(path.join(dir, 'diff.cjs'))
const { resolveImageSrc, toDisplaySrc, dirOf, normalizePath } = require(path.join(dir, 'imagePath.cjs'))
const { scanImageRefs, looksLikeImage, unwrapImageSrc, imageExtLabel } = require(path.join(dir, 'imageRef.cjs'))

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
  assert.equal(args[args.indexOf('--max-context-tokens') + 1], '32000')
  assert.equal(args[args.indexOf('--delegate-width') + 1], '3')
  assert.ok(args.includes('--demo'))
  assert.equal(args.at(-1), '看一眼目录')

  const strict = buildKernelArgs(
    normalizeAgentConfig({ ...base, demo: false, delegate: false, maxSeconds: 90, allowWrite: true }),
    't'
  )
  assert.equal(strict.includes('--demo'), false)
  assert.equal(strict.includes('--delegate'), false)
  // 权限改为三档工作模式（STANDARD A1），不再散落布尔开关
  assert.equal(strict[strict.indexOf('--work-mode') + 1], 'auto-edit')
  const withModel = buildKernelArgs(normalizeAgentConfig({ ...base, model: 'gpt-4o-mini', baseUrl: 'https://api.x/v1' }), 't')
  assert.equal(withModel[withModel.indexOf('--model') + 1], 'gpt-4o-mini')
  assert.equal(withModel[withModel.indexOf('--base-url') + 1], 'https://api.x/v1')
  assert.equal(withModel[withModel.indexOf('--work-mode') + 1], 'suggest')
  assert.equal(strict[strict.indexOf('--max-seconds') + 1], '90')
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

    // 删除项目不能带走历史：对话降级为普通对话
    deleteProject(project.id)
    assert.equal(listConversations(null).length, 2)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(a, { recursive: true, force: true })
    fs.rmSync(b, { recursive: true, force: true })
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
  const { computeDiffHunks, applyRejectHunk, applyAcceptHunk } = require(path.join(dir, 'diffHunks.cjs'))
  const before = ['line1', 'old2', 'line3', 'line4', 'old5', 'old6', 'line7'].join('\n')
  const after = ['line1', 'new2', 'new2b', 'line3', 'line4', 'new5', 'line7'].join('\n')
  const hunks = computeDiffHunks(before, after)
  assert.equal(hunks.length, 2)
  assert.deepEqual(hunks[0].oldLines, ['old2'])
  assert.deepEqual(hunks[0].newLines, ['new2', 'new2b'])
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
        cliTimeoutS: 999
      }
    ]
  })
  assert.equal(cfg.teamMembers[0].runner, 'cli')
  assert.equal(cfg.teamMembers[0].cliCommand, 'codex')
  assert.equal(cfg.teamMembers[0].cliArgs, 'exec {task}')
  assert.equal(cfg.teamMembers[0].cliTimeoutS, 600)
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
