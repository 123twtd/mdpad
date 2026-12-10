import crypto from 'node:crypto'
import http from 'node:http'

/** 只给 Pi/CLI MCP 用的本机桥：审批、UI 动作、清单与轮内询问。token 每次 run 随机，绑定 127.0.0.1。 */
export interface PiHostBridgeOptions {
  conversationId: string
  approval: (request: Record<string, unknown>) => Promise<boolean>
  ui: (action: string, args: Record<string, unknown>) => Promise<{ ok: boolean; content?: string; error?: string }>
  /** CLI 主代理的清单快照；宿主只转发给界面并保留本轮快照。 */
  checklist?: (snapshot: Record<string, unknown>) => void
  /** CLI 主代理的轮内询问；返回 answer/selected/cancelled/timed_out。 */
  question?: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>
}

export interface PiHostBridge {
  url: string
  token: string
  close: () => void
}

export async function startPiHostBridge(options: PiHostBridgeOptions): Promise<PiHostBridge> {
  const token = crypto.randomBytes(24).toString('hex')
  const server = http.createServer((request, response) => {
    const send = (status: number, payload: unknown): void => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(payload))
    }
    if (request.method !== 'POST') {
      send(405, { ok: false, error: 'POST only' })
      return
    }
    if (request.headers['x-mdpad-token'] !== token) {
      send(403, { ok: false, error: 'bad token' })
      return
    }
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
      if (body.length > 1_000_000) request.destroy()
    })
    request.on('end', () => {
      let payload: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(body || '{}')
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>
      } catch {
        send(400, { ok: false, error: 'invalid json' })
        return
      }
      if (request.url === '/approval') {
        void options.approval(payload).then(
          (allow) => send(200, { allow: allow === true }),
          (error) => send(500, { allow: false, error: (error as Error).message })
        )
        return
      }
      if (request.url === '/ui') {
        const action = String(payload.action || '')
        const args = payload.arguments && typeof payload.arguments === 'object' && !Array.isArray(payload.arguments)
          ? (payload.arguments as Record<string, unknown>)
          : {}
        void options.ui(action, args).then(
          (result) => send(200, result),
          (error) => send(500, { ok: false, error: (error as Error).message })
        )
        return
      }
      if (request.url === '/checklist') {
        const snapshot = payload.checklist && typeof payload.checklist === 'object' && !Array.isArray(payload.checklist)
          ? (payload.checklist as Record<string, unknown>)
          : {}
        try {
          options.checklist?.(snapshot)
          send(200, { ok: true })
        } catch (error) {
          send(500, { ok: false, error: (error as Error).message })
        }
        return
      }
      if (request.url === '/question') {
        if (!options.question) {
          send(501, { ok: false, error: '当前运行不支持轮内询问' })
          return
        }
        void options.question(payload).then(
          (result) => send(200, result),
          (error) => send(500, { ok: false, error: (error as Error).message })
        )
        return
      }
      send(404, { ok: false, error: 'not found' })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    url: `http://127.0.0.1:${port}`,
    token,
    close: () => {
      try {
        server.close()
      } catch {
        /* already closed */
      }
    }
  }
}
