import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes, randomUUID} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createAgentKeyStore} from '../auth.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverFile = path.resolve(here, '..', 'server.js')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qth-server-auth-'))
  const dataDir = path.join(root, 'data')
  const homeDir = path.join(root, 'home')
  fs.mkdirSync(homeDir, {recursive: true})
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  return {root, dataDir, homeDir, agentKeysPath: path.join(homeDir, '.config', 'qiantangchem', 'agent-keys.json')}
}

async function startServer({dataDir, homeDir, agentKeysPath, extraEnv = {}}) {
  const password = randomBytes(18).toString('base64url')
  const child = spawn(process.execPath, [serverFile], {
    cwd: path.dirname(serverFile),
    env: {
      PATH: process.env.PATH || '',
      HOME: homeDir,
      TMPDIR: process.env.TMPDIR || os.tmpdir(),
      QTH_DATA: dataDir,
      ...(agentKeysPath ? {QTH_AGENT_KEYS_FILE: agentKeysPath} : {}),
      PORT: '0',
      ADMIN_PASSWORD: password,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const base = await new Promise((resolve, reject) => {
    let stdout = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('服务启动超时: ' + stderr))
    }, 10000)
    child.stdout.on('data', chunk => {
      stdout += chunk
      const match = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)\/admin/)
      if (match) {
        clearTimeout(timer)
        resolve('http://127.0.0.1:' + match[1])
      }
    })
    child.once('exit', code => {
      clearTimeout(timer)
      reject(new Error('服务提前退出(' + code + '): ' + stderr))
    })
  })
  let stopped = false
  return {
    base,
    password,
    async stop() {
      if (stopped) return
      stopped = true
      if (child.exitCode === null) {
        await new Promise(resolve => {
          const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 3000)
          child.once('exit', () => { clearTimeout(timer); resolve() })
          try { child.kill('SIGTERM') } catch { clearTimeout(timer); resolve() }
        })
      }
    },
  }
}

async function api(base, route, {method = 'GET', cookie, token, body, origin, studio = true, headers = {}} = {}) {
  const h = {...headers}
  if (cookie) h.cookie = cookie
  if (token) h.authorization = 'Bearer ' + token
  if (method !== 'GET' && method !== 'HEAD') {
    if (origin !== false) h.origin = origin || base
    if (studio) h['x-studio'] = '1'
  }
  let payload
  if (body !== undefined) payload = typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array ? body : JSON.stringify(body)
  const response = await fetch(base + route, {
    method,
    headers: h,
    body: payload,
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  })
  const text = await response.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  return {status: response.status, headers: response.headers, text, data}
}

async function login(base, password, options = {}) {
  const response = await api(base, '/api/login', {method: 'POST', body: {password}, ...options})
  assert.equal(response.status, 200)
  return response
}

async function until(predicate, message = 'condition') {
  for (let i = 0; i < 200; i++) {
    if (await predicate()) return
    await wait(10)
  }
  assert.fail('等待超时：' + message)
}

async function openWorker(base, cookie, workerId, connectionId) {
  const controller = new AbortController()
  const response = await fetch(base + '/api/bridge/events?workerId=' + encodeURIComponent(workerId) + '&connectionId=' + encodeURIComponent(connectionId), {
    headers: {cookie},
    signal: controller.signal,
  })
  if (response.status !== 200) {
    await response.body?.cancel()
    assert.equal(response.status, 200)
  }
  assert.match(response.headers.get('content-type'), /text\/event-stream/)
  const events = []
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const pump = (async () => {
    try {
      for (;;) {
        const {value, done} = await reader.read()
        if (done) break
        buffer += decoder.decode(value, {stream: true})
        let index
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const chunk = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          const event = chunk.match(/^event: (.+)$/m)?.[1]
          const raw = chunk.match(/^data: (.+)$/m)?.[1]
          if (event && raw) events.push({event, data: JSON.parse(raw)})
        }
      }
    } catch {}
  })()
  return {
    events,
    async next(event, count = 1) {
      await until(() => events.filter(item => item.event === event).length >= count, event + ' event')
      return events.filter(item => item.event === event)[count - 1].data
    },
    async close() {
      controller.abort()
      await pump
    },
  }
}

async function connectedBridge(t) {
  const env = fixture(t)
  const store = createAgentKeyStore({filePath: env.agentKeysPath})
  const agent = store.issueAgentKey({name: 'request-agent', scopes: ['bridge:call', 'draft:read']})
  const srv = await startServer(env)
  let worker
  t.after(async () => {
    await worker?.close()
    await srv.stop()
  })
  const cookie = (await login(srv.base, srv.password)).headers.getSetCookie()[0].split(';')[0]
  const workerId = 'worker-' + randomUUID()
  const connectionId = randomUUID()
  worker = await openWorker(srv.base, cookie, workerId, connectionId)
  await worker.next('hello')
  assert.equal((await api(srv.base, '/api/bridge/announce', {
    method: 'POST', cookie,
    body: {workerId, connectionId, draftId: 'draft-request', tools: ['get_outline', 'get_document']},
  })).status, 200)
  return {srv, agent, cookie, worker, workerId, connectionId}
}

test('human 登录会话跨服务重启有效，Secure 仅由 COOKIE_SECURE=1 开启', async t => {
  const env = fixture(t)
  let srv = await startServer(env)
  t.after(() => srv.stop())
  try {
    const first = await login(srv.base, srv.password)
    const cookieHeader = first.headers.getSetCookie()[0]
    assert.match(cookieHeader, /^qts_session=qts_[A-Za-z0-9_-]{43}(?:;|$)/)
    assert.ok(!/; Secure(?:;|$)/.test(cookieHeader))
    const cookie = cookieHeader.split(';')[0]
    assert.equal((await api(srv.base, '/api/state', {cookie})).status, 200)

    await srv.stop()
    srv = await startServer({...env, extraEnv: {COOKIE_SECURE: '1'}})
    t.after(() => srv.stop())
    const persisted = await api(srv.base, '/api/state', {cookie})
    assert.equal(persisted.status, 200)
    assert.deepEqual(persisted.data.drafts, [])

    const secure = await login(srv.base, srv.password)
    assert.match(secure.headers.getSetCookie()[0], /; Secure(?:;|$)/)
  } finally {
    await srv.stop()
  }
})

test('无 scope 的 Agent 不能读取草稿、媒体、技能或资料', async t => {
  const env = fixture(t)
  const store = createAgentKeyStore({filePath: env.agentKeysPath})
  const agent = store.issueAgentKey({name: 'no-scope'})
  const srv = await startServer({...env, agentKeysPath: null})
  t.after(() => srv.stop())
  try {
    for (const route of [
      '/api/state',
      '/api/draft/draft-no-scope',
      '/media/' + '0'.repeat(64) + '.png',
      '/api/skills',
      '/api/materials',
      '/api/threads',
    ]) {
      const response = await api(srv.base, route, {token: agent.token})
      assert.equal(response.status, 403, route)
    }
    assert.equal((await api(srv.base,'/api/materials/public-no-scope',{method:'PATCH',token:agent.token,body:{name:'tamper'}})).status,403)
    assert.ok(fs.existsSync(env.agentKeysPath))
    assert.ok(!fs.existsSync(path.join(env.dataDir, 'agent-keys.json')))
  } finally {
    await srv.stop()
  }
})

test('只读 Agent 可读不可写，publish 对全部 Agent 永远 403', async t => {
  const env = fixture(t)
  const store = createAgentKeyStore({filePath: env.agentKeysPath})
  const reader = store.issueAgentKey({name: 'reader', scopes: ['draft:read']})
  const writer = store.issueAgentKey({name: 'writer', scopes: ['draft:read', 'draft:write', 'bridge:call', 'lanzou:write', 'wechat:draft']})
  const srv = await startServer(env)
  t.after(() => srv.stop())
  try {
    const doc = {blocks: [{id: 'b1', type: 'p', html: '<p>integration</p>'}], meta: {title: 'integration'}, link: 'https://example.invalid/paper'}
    const draftId = 'draft-agent-scope'
    assert.equal((await api(srv.base, '/api/state', {token: reader.token})).status, 200)
    assert.equal((await api(srv.base, '/api/draft/' + draftId, {method: 'PUT', token: reader.token, body: {rev: 0, doc}})).status, 403)
    const pdf = Buffer.from('%PDF-1.4\nagent integration\n%%EOF\n')
    assert.equal((await api(srv.base, '/api/media', {method: 'POST', token: reader.token, body: pdf})).status, 403)
    assert.equal((await api(srv.base,'/api/materials/public-read-only',{method:'PATCH',token:reader.token,body:{name:'tamper'}})).status,403)

    const saved = await api(srv.base, '/api/draft/' + draftId, {method: 'PUT', token: writer.token, body: {rev: 0, doc}})
    assert.equal(saved.status, 200)
    assert.equal((await api(srv.base, '/api/draft/' + draftId, {token: reader.token})).status, 200)
    const uploaded = await api(srv.base, '/api/media', {method: 'POST', token: writer.token, body: pdf})
    assert.equal(uploaded.status, 200)
    assert.equal((await api(srv.base, '/media/' + uploaded.data.key, {token: reader.token})).status, 200)

    const published = await api(srv.base, '/api/publish/' + draftId, {method: 'POST', token: writer.token, body: {rev: 1, confirm: true}})
    assert.equal(published.status, 403)
    const crossOrigin = await api(srv.base, '/api/draft/' + draftId, {method: 'PUT', token: writer.token, origin: 'http://evil.example', body: {rev: 1, doc}})
    assert.equal(crossOrigin.status, 403)
  } finally {
    await srv.stop()
  }
})

test('蓝奏与微信接口分别校验 lanzou:write 和 wechat:draft', async t => {
  const env = fixture(t)
  const store = createAgentKeyStore({filePath: env.agentKeysPath})
  const plain = store.issueAgentKey({name: 'plain'})
  const lanzou = store.issueAgentKey({name: 'lanzou', scopes: ['lanzou:write', 'draft:write']})
  const wechat = store.issueAgentKey({name: 'wechat', scopes: ['wechat:draft']})
  const srv = await startServer(env)
  t.after(() => srv.stop())
  try {
    assert.equal((await api(srv.base, '/api/lanzou/batch', {method: 'POST', token: plain.token, body: {}})).status, 403)
    assert.equal((await api(srv.base, '/api/wechat', {method: 'POST', token: plain.token, body: Buffer.from([137, 80, 78, 71])})).status, 403)

    const pdf = Buffer.from('%PDF-1.4\nlocal only\n%%EOF\n')
    const uploaded = await api(srv.base, '/api/media', {method: 'POST', token: lanzou.token, body: pdf})
    assert.equal(uploaded.status, 200)
    assert.equal((await api(srv.base, '/api/lanzou', {method: 'POST', token: lanzou.token, body: {key: uploaded.data.key, name: 'local.pdf'}})).status, 502)
    assert.equal((await api(srv.base, '/api/lanzou/batch', {method: 'POST', token: lanzou.token, body: {}})).status, 502)
    assert.equal((await api(srv.base, '/api/wechat', {method: 'POST', token: wechat.token, body: Buffer.from([137, 80, 78, 71])})).status, 502)
  } finally {
    await srv.stop()
  }
})

test('bridge:call 与工具对应的 draft scope 缺一不可', async t => {
  const env = fixture(t)
  const store = createAgentKeyStore({filePath: env.agentKeysPath})
  const reader = store.issueAgentKey({name: 'reader-no-bridge', scopes: ['draft:read']})
  const bridgeOnly = store.issueAgentKey({name: 'bridge-only', scopes: ['bridge:call']})
  const readBridge = store.issueAgentKey({name: 'read-bridge', scopes: ['bridge:call', 'draft:read']})
  const writeBridge = store.issueAgentKey({name: 'write-bridge', scopes: ['bridge:call', 'draft:write']})
  const srv = await startServer(env)
  t.after(() => srv.stop())
  try {
    const call = (token, tool) => api(srv.base, '/api/bridge/call', {method: 'POST', token, body: {tool, timeoutMs: 1000}})
    assert.equal((await call(reader.token, 'get_outline')).status, 403)
    assert.equal((await call(bridgeOnly.token, 'get_outline')).status, 403)
    assert.equal((await call(readBridge.token, 'batch_edit')).status, 403)
    assert.equal((await call(readBridge.token, 'get_outline')).status, 503)
    assert.equal((await call(writeBridge.token, 'batch_edit')).status, 503)
    assert.equal((await call(writeBridge.token, 'export_wechat_html')).status, 403)
    assert.equal((await call(writeBridge.token, 'render_preview')).status, 403)
    assert.equal((await call(readBridge.token, 'export_wechat_html')).status, 503)
    assert.equal((await call(readBridge.token, 'render_preview')).status, 503)
  } finally {
    await srv.stop()
  }
})

test('human SSE worker 接收 job 并回 result，授权 Agent 获得兼容回执', async t => {
  const env = fixture(t)
  const store = createAgentKeyStore({filePath: env.agentKeysPath})
  const agent = store.issueAgentKey({name: 'bridge-reader', scopes: ['bridge:call', 'draft:read']})
  const srv = await startServer(env)
  t.after(() => srv.stop())
  let worker
  try {
    const cookieHeader = (await login(srv.base, srv.password)).headers.getSetCookie()[0]
    const cookie = cookieHeader.split(';')[0]
    const workerId = 'worker-' + randomUUID()
    const connectionId = randomUUID()
    const agentSse = await fetch(srv.base + '/api/bridge/events?workerId=agent-denied&connectionId=agent-denied', {headers: {authorization: 'Bearer ' + agent.token}})
    assert.equal(agentSse.status, 403)
    await agentSse.body?.cancel()

    worker = await openWorker(srv.base, cookie, workerId, connectionId)
    const hello = await worker.next('hello')
    assert.equal(hello.workerId, workerId)
    assert.equal(hello.connectionId, connectionId)
    const announced = await api(srv.base, '/api/bridge/announce', {
      method: 'POST', cookie,
      body: {workerId, connectionId, draftId: 'draft-bridge', title: '桥接测试', tools: ['get_outline']},
    })
    assert.equal(announced.status, 200)
    const status = await api(srv.base, '/api/bridge/status', {token: agent.token})
    assert.equal(status.status, 200)
    assert.equal(status.data.connected, true)
    assert.equal(status.data.workers[0].workerId, workerId)

    const pending = api(srv.base, '/api/bridge/call', {
      method: 'POST', token: agent.token,
      body: {tool: 'get_outline', args: {}, draftId: 'draft-bridge', timeoutMs: 5000},
    })
    const job = await worker.next('job')
    assert.equal(job.workerId, workerId)
    assert.equal(job.connectionId, connectionId)
    assert.equal(job.tool, 'get_outline')
    assert.ok(job.requestId)
    const result = {tool: 'get_outline', result: [{id: 'b1'}], mutated: false, rev: 1}
    const returned = await api(srv.base, '/api/bridge/result', {
      method: 'POST', cookie,
      body: {id: job.id, requestId: job.requestId, workerId, connectionId, ok: true, result},
    })
    assert.equal(returned.status, 200)
    const response = await pending
    assert.equal(response.status, 200)
    assert.equal(response.data.id, job.id)
    assert.equal(response.data.requestId, job.requestId)
    assert.equal(response.data.state, 'succeeded')
    assert.equal(response.data.ok, true)
    assert.deepEqual(response.data.result, result)
  } finally {
    await worker?.close()
    await srv.stop()
  }
})

test('相同 requestId 重放返回同回执且只派发一次', async t => {
  const {srv, agent, cookie, worker, workerId, connectionId} = await connectedBridge(t)
  const requestId = 'replay-' + randomUUID()
  const body = {requestId, tool: 'get_outline', args: {offset: 0}, draftId: 'draft-request', timeoutMs: 1000}
  const pending = api(srv.base, '/api/bridge/call', {method: 'POST', token: agent.token, body})
  const job = await worker.next('job')
  assert.equal((await api(srv.base, '/api/bridge/result', {
    method: 'POST', cookie,
    body: {id: job.id, requestId: job.requestId, workerId, connectionId, ok: true, result: {once: true}},
  })).status, 200)
  const first = await pending
  assert.equal(first.status, 200)
  const replay = await api(srv.base, '/api/bridge/call', {method: 'POST', token: agent.token, body: {...body, timeoutMs: 50}})
  assert.equal(replay.status, 200)
  assert.deepEqual(replay.data, first.data)
  assert.equal(worker.events.filter(event => event.event === 'job').length, 1)
})

test('相同 requestId 的请求指纹冲突返回 409', async t => {
  const {srv, agent, cookie, worker, workerId, connectionId} = await connectedBridge(t)
  const requestId = 'conflict-' + randomUUID()
  const pending = api(srv.base, '/api/bridge/call', {
    method: 'POST', token: agent.token,
    body: {requestId, tool: 'get_outline', args: {}, draftId: 'draft-request', timeoutMs: 1000},
  })
  const job = await worker.next('job')
  await api(srv.base, '/api/bridge/result', {
    method: 'POST', cookie,
    body: {id: job.id, requestId: job.requestId, workerId, connectionId, ok: true, result: null},
  })
  assert.equal((await pending).status, 200)
  const conflict = await api(srv.base, '/api/bridge/call', {
    method: 'POST', token: agent.token,
    body: {requestId, tool: 'get_outline', args: {changed: true}, draftId: 'draft-request', timeoutMs: 50},
  })
  assert.equal(conflict.status, 409)
  assert.equal(worker.events.filter(event => event.event === 'job').length, 1)
})

test('bridge receipt 在服务重启后仍可查询', async t => {
  const env = fixture(t)
  const store = createAgentKeyStore({filePath: env.agentKeysPath})
  const agent = store.issueAgentKey({name: 'receipt-agent', scopes: ['bridge:call', 'draft:read']})
  const noScope = store.issueAgentKey({name: 'receipt-no-scope'})
  let srv = await startServer(env)
  let worker
  t.after(async () => {
    await worker?.close()
    await srv.stop()
  })
  const requestId = 'persist-' + randomUUID()
  const cookie = (await login(srv.base, srv.password)).headers.getSetCookie()[0].split(';')[0]
  const workerId = 'worker-' + randomUUID()
  const connectionId = randomUUID()
  worker = await openWorker(srv.base, cookie, workerId, connectionId)
  await worker.next('hello')
  await api(srv.base, '/api/bridge/announce', {
    method: 'POST', cookie,
    body: {workerId, connectionId, draftId: 'draft-persist', tools: ['get_outline']},
  })
  const pending = api(srv.base, '/api/bridge/call', {
    method: 'POST', token: agent.token,
    body: {requestId, tool: 'get_outline', draftId: 'draft-persist', timeoutMs: 1000},
  })
  const job = await worker.next('job')
  await api(srv.base, '/api/bridge/result', {
    method: 'POST', cookie,
    body: {id: job.id, requestId, workerId, connectionId, ok: true, result: {persisted: true}},
  })
  const called = await pending
  assert.equal(called.data.state, 'succeeded')
  const before = await api(srv.base, '/api/bridge/receipt/' + encodeURIComponent(requestId), {token: agent.token})
  assert.equal(before.status, 200)
  assert.deepEqual(before.data, called.data)

  await worker.close()
  worker = null
  await srv.stop()
  srv = await startServer(env)
  const after = await api(srv.base, '/api/bridge/receipt/' + encodeURIComponent(requestId), {cookie})
  assert.equal(after.status, 200)
  assert.deepEqual(after.data, called.data)
  assert.equal((await api(srv.base, '/api/bridge/receipt/' + encodeURIComponent(requestId), {token: noScope.token})).status, 403)
})
