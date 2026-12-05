// 真实子进程 E2E：直接驱动主进程的 agentBridge（不依赖 Electron）。
// 需要本机 Python 与 agent-kernel 源码：
//   MDPAD_KERNEL_ROOT=F:\WorkSpace\03_vibe_apptools\agent-kernel npm run test:agent
// 显式 MDPAD_AGENT_E2E=0 可临时跳过；未给 kernelRoot 时不应假装全绿。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '.build')
const bridge = require(path.join(dir, 'agentBridge.cjs'))

const enabled = process.env.MDPAD_AGENT_E2E !== '0' && Boolean((process.env.MDPAD_KERNEL_ROOT || '').trim())
const kernelRoot = (process.env.MDPAD_KERNEL_ROOT || '').trim()

/** 每个用例一个干净数据目录：会话 id 不会跨用例串 */
function freshHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-agent-'))
}

function startRun(task, attachments = [], doc = undefined) {
  return new Promise((resolve, reject) => {
    const events = []
    const logs = []
    let timer = null
    const onMessage = (channel, payload) => {
      if (channel === 'agent:event') events.push(payload)
      else if (channel === 'agent:log') logs.push(payload.text)
      else if (channel === 'agent:exit') {
        if (timer) clearTimeout(timer)
        resolve({ exit: payload, events, logs })
      }
    }
    try {
      bridge.startAgentRun(task, doc, null, onMessage, '', attachments)
    } catch (error) {
      // 启动前被拒（配置不合格）也走同一个入口：超时计时器不能留在 event loop 里
      reject(error)
      return
    }
    timer = setTimeout(() => reject(new Error('子进程 20 秒内没有退出')), 20_000)
  })
}

test('E2E：demo 任务跑完，事件流首行是 run_start、末行是 result', { skip: !enabled }, async () => {
  assert.ok(kernelRoot, '设置 MDPAD_KERNEL_ROOT 指向 agent-kernel 工程根')
  const home = freshHome()
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-ws-'))
  fs.writeFileSync(path.join(workspace, 'note.md'), '# 演示\n\n这是一份测试文档。\n', 'utf-8')

  bridge.initAgentBridge(home)
  bridge.setAgentConfig({
    kernelRoot,
    workspaceRoot: workspace,
    dataDir: path.join(home, 'data'),
    demo: true,
    delegate: false
  })

  const { exit, events, logs } = await startRun('读一下这个目录里有什么，然后给一句结论')
  assert.equal(exit.reason, 'exit')
  assert.equal(exit.code, 0)
  assert.ok(logs.every((line) => typeof line === 'string'))

  assert.equal(events[0].event, 'run_start')
  const result = events.find((event) => event.event === 'result')
  assert.ok(result, '结果行必须存在')
  assert.equal(result.ok, true)
  assert.ok(result.steps >= 1)
  assert.ok(Array.isArray(result.phases))
  assert.ok(result.session, '默认应该落一个会话')
  assert.equal(events.at(-1).event, 'result')
})

test('E2E：stdin 写 cancel，内核在阶段边界停下并返回 130', { skip: !enabled }, async () => {
  const home = freshHome()
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-ws-'))
  bridge.initAgentBridge(home)
  bridge.setAgentConfig({
    kernelRoot,
    workspaceRoot: workspace,
    dataDir: path.join(home, 'data'),
    demo: true,
    delegate: false
  })

  const pending = startRun('这个任务会被立刻取消')
  assert.equal(bridge.cancelAgentRun(), true)
  const { exit, events } = await pending

  assert.equal(exit.code, 130)
  const result = events.find((event) => event.event === 'result')
  assert.ok(result, '取消也要给出结果行，宿主才知道停在哪')
  assert.equal(result.ok, false)
  assert.equal(result.stopped_reason, 'host')
})

test('E2E：Python 不存在时是 spawn_failed，而不是一个假的退出码', { skip: !enabled }, async () => {
  const home = freshHome()
  bridge.initAgentBridge(home)
  bridge.setAgentConfig({
    // 用裸命令名才能走到 spawn 失败；绝对路径在启动前就会被存在性检查拦住
    pythonPath: 'mdpad-no-such-python-xyz',
    kernelRoot,
    workspaceRoot: home,
    dataDir: path.join(home, 'data'),
    demo: true
  })

  const { exit } = await startRun('不会真的跑起来')
  assert.equal(exit.reason, 'spawn_failed')
  assert.equal(exit.code, null)
  assert.match(String(exit.message), /ENOENT|not found|spawn/i)
})

test('E2E：内核不完整时 stderr 会透传，退出码是 1 而不是静默失败', { skip: !enabled }, async () => {
  const home = freshHome()
  const stub = path.join(home, 'stub-kernel')
  fs.mkdirSync(path.join(stub, 'agent_kernel'), { recursive: true })
  fs.writeFileSync(path.join(stub, 'agent_kernel', '__init__.py'), '', 'utf-8')
  bridge.initAgentBridge(home)
  bridge.setAgentConfig({ kernelRoot: stub, workspaceRoot: home, dataDir: path.join(home, 'data'), demo: true })

  const { exit, logs } = await startRun('随便一句')
  assert.equal(exit.reason, 'exit')
  assert.notEqual(exit.code, 0)
  assert.ok(
    logs.some((line) => /agent_kernel|No module|Error/i.test(line)),
    `stderr 必须透传到宿主，实际：${logs.join(' | ')}`
  )
})

test('E2E：真实图片作为多模态输入送达模型，并带上推理档位', { skip: !enabled }, async () => {
  const home = freshHome()
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-ws-'))
  const png = path.join(workspace, 'shot.png')
  fs.writeFileSync(
    png,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
      'base64'
    )
  )
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString('utf-8')))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"图里写着 OK"},"finish_reason":null}]}\n\n')
      res.write(
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{' +
          '"prompt_tokens":12,"completion_tokens":5,"total_tokens":17,' +
          '"prompt_tokens_details":{"cached_tokens":4}}}\n\n'
      )
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  try {
    bridge.initAgentBridge(home)
    bridge.setAgentConfig({
      kernelRoot,
      workspaceRoot: workspace,
      dataDir: path.join(home, 'data'),
      demo: false,
      delegate: false,
      profiles: [
        {
          id: 'vision-1',
          name: '视觉模型',
          vendor: 'zhipu',
          baseUrl: `http://127.0.0.1:${port}/v1`,
          model: 'glm-5.3-flash',
          apiKey: 'test-key',
          reasoningEffort: 2,
          vision: true
        }
      ],
      activeProfileId: 'vision-1'
    })

    const attachment = { name: 'shot.png', path: png, size: fs.statSync(png).size, kind: 'image' }
    const { exit, events } = await startRun('这张图里写了什么？', [attachment])
    assert.equal(exit.code, 0)
    assert.equal(events.find((event) => event.event === 'result')?.ok, true)
    assert.ok(requests.length >= 1, '模型接口必须被调用')
    const body = requests[0]
    assert.deepEqual(body.thinking, { type: 'enabled' })
    assert.equal(body.reasoning_effort, 'medium')
    const user = [...body.messages].reverse().find((message) => message.role === 'user')
    assert.ok(Array.isArray(user.content), '带图消息必须是多模态 content 数组')
    const image = user.content.find((part) => part.type === 'image_url')
    assert.ok(image, '请求体缺少 image_url')
    assert.ok(String(image.image_url.url).startsWith('data:image/png;base64,'))
    assert.ok(JSON.stringify(body.messages).includes('shot.png'), '附件说明没有进入请求')

    // 文档里的内嵌图片同样要先落盘再作为视觉输入，不能只剩“已省略”占位
    const docBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
    const doc = `# 图文\n\n前文\n\n![截图](data:image/png;base64,${docBase64})\n\n图后面的正文必须送达`
    requests.length = 0
    const docRun = await startRun('文档里的图片是什么？', [], doc)
    assert.equal(docRun.exit.code, 0)
    assert.equal(docRun.events.find((event) => event.event === 'result')?.ok, true)
    const docBody = requests[0]
    const docUser = [...docBody.messages].reverse().find((message) => message.role === 'user')
    assert.ok(Array.isArray(docUser.content), '文档图片没有变成多模态 content')
    assert.ok(docUser.content.some((part) => part.type === 'image_url'), '文档图片未随请求发送')
    const docText = docBody.messages
      .flatMap((message) =>
        Array.isArray(message.content)
          ? message.content.filter((part) => part.type === 'text').map((part) => String(part.text || ''))
          : [String(message.content || '')]
      )
      .join('\n')
    assert.ok(docText.includes('图后面的正文必须送达'), '内嵌图片把后文吃掉了')
    assert.ok(!docText.includes(docBase64), 'Base64 不应塞进文本上下文')

    // DeepSeek Flash 本身支持视觉：只配置它时也必须原生发图，不能再找第二个模型代读
    bridge.setAgentConfig({
      profiles: [
        {
          id: 'deepseek-flash-1',
          name: 'deepseek-flash',
          vendor: 'deepseek',
          baseUrl: `http://127.0.0.1:${port}/v1`,
          model: 'deepseek-flash',
          apiKey: 'test-key',
          vision: true
        }
      ],
      activeProfileId: 'deepseek-flash-1'
    })
    requests.length = 0
    const nativeRun = await startRun('这张图里写了什么？', [attachment])
    assert.equal(nativeRun.exit.code, 0)
    assert.equal(nativeRun.events.some((event) => event.event === 'vision_start'), false, 'DeepSeek Flash 不应触发代读')
    assert.equal(nativeRun.events.some((event) => event.event === 'vision_done'), false, 'DeepSeek Flash 不应触发代读')
    const nativeBody = requests[0]
    assert.equal(nativeBody.model, 'deepseek-flash')
    const nativeUser = [...nativeBody.messages].reverse().find((message) => message.role === 'user')
    assert.ok(Array.isArray(nativeUser.content), 'DeepSeek Flash 的图片没有进入多模态 content')
    assert.ok(nativeUser.content.some((part) => part.type === 'image_url'), 'DeepSeek Flash 请求缺少 image_url')
    assert.ok(!JSON.stringify(nativeBody.messages).includes('<vision_caption'), 'DeepSeek Flash 不应收到代读文本')
  } finally {
    server.close()
  }
})

test('E2E：文本模型不读图时，视觉模型代读后把文字交给主模型', { skip: !enabled }, async () => {
  const home = freshHome()
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpad-ws-vision-'))
  const png = path.join(workspace, 'vision-probe.png')
  fs.writeFileSync(
    png,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
      'base64'
    )
  )
  const captionRequests = []
  const captionServer = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      captionRequests.push(JSON.parse(Buffer.concat(chunks).toString('utf-8')))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: '图片里写着 CAPTION-OK' } }] }))
    })
  })
  await new Promise((resolve) => captionServer.listen(0, '127.0.0.1', resolve))
  const captionPort = captionServer.address().port

  const modelRequests = []
  const modelServer = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      modelRequests.push(JSON.parse(Buffer.concat(chunks).toString('utf-8')))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"CAPTION-OK"},"finish_reason":null}]}\n\n')
      res.write(
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{' +
          '"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}\n\n'
      )
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve))
  const modelPort = modelServer.address().port

  try {
    bridge.initAgentBridge(home)
    bridge.setAgentConfig({
      kernelRoot,
      workspaceRoot: workspace,
      dataDir: path.join(home, 'data'),
      demo: false,
      delegate: false,
      maxSteps: 1,
      profiles: [
        {
          id: 'text-1',
          name: '文本模型',
          vendor: 'deepseek',
          baseUrl: `http://127.0.0.1:${modelPort}/v1`,
          model: 'deepseek-flash',
          apiKey: 'test-key',
          vision: false
        },
        {
          id: 'vision-1',
          name: '智谱 GLM',
          vendor: 'zhipu',
          baseUrl: `http://127.0.0.1:${captionPort}/api/paas/v4`,
          model: 'glm-5.3-flash',
          apiKey: 'test-key',
          vision: true
        }
      ],
      activeProfileId: 'text-1'
    })

    const attachment = { name: 'vision-probe.png', path: png, size: fs.statSync(png).size, kind: 'image' }
    const { exit, events } = await startRun('图片里写了什么？', [attachment])
    assert.equal(exit.code, 0)
    assert.equal(events.find((event) => event.event === 'result')?.ok, true)
    assert.ok(events.some((event) => event.event === 'vision_start'), '缺少 vision_start')
    assert.ok(events.some((event) => event.event === 'vision_done'), '缺少 vision_done')
    assert.equal(events.some((event) => event.event === 'vision_error'), false)

    assert.equal(captionRequests.length, 1, '视觉代读接口应被调用一次')
    assert.equal(captionRequests[0].reasoning_effort, 'low')
    assert.equal(captionRequests[0].max_tokens, 4_000)
    const captionParts = captionRequests[0].messages[0].content
    assert.ok(captionParts.some((part) => part.type === 'image_url'), '代读请求没有带图片')

    assert.equal(modelRequests.length, 1, '主模型接口应被调用一次')
    const modelText = modelRequests[0].messages
      .flatMap((message) =>
        Array.isArray(message.content)
          ? message.content.filter((part) => part.type === 'text').map((part) => String(part.text || ''))
          : [String(message.content || '')]
      )
      .join('\n')
    assert.ok(modelText.includes('<vision_caption'), '主模型请求缺少视觉代读块')
    assert.ok(modelText.includes('CAPTION-OK'), '主模型没有收到代读文字')
  } finally {
    captionServer.close()
    modelServer.close()
  }
})

test('E2E：内核根目录写错时在启动前就被拒绝，不产生子进程', { skip: !enabled }, async () => {
  const home = freshHome()
  bridge.initAgentBridge(home)
  bridge.setAgentConfig({ kernelRoot: path.join(home, 'no-kernel'), workspaceRoot: home, demo: true })
  await assert.rejects(
    () => bridge.startAgentRun('x', undefined, null, () => undefined),
    /agent_kernel/
  )
})
