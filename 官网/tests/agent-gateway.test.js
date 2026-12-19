import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {randomBytes} from 'node:crypto'
import {fileURLToPath} from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverFile = path.resolve(here, '..', 'server.js')

function secret(n = 18) {
  return randomBytes(n).toString('base64url')
}

async function startServer(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qth-agent-test-'))
  const password = secret()
  const child = spawn(process.execPath, [serverFile], {
    cwd: path.dirname(serverFile),
    env: {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      TMPDIR: process.env.TMPDIR || '',
      QTH_DATA: dir,
      PORT: '0',
      ADMIN_PASSWORD: password,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', d => { stderr += d })
  const base = await new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('服务启动超时: ' + stderr))
    }, 10000)
    child.stdout.on('data', d => {
      out += d
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\/admin/)
      if (m) {
        clearTimeout(timer)
        resolve('http://127.0.0.1:' + m[1])
      }
    })
    child.once('exit', code => {
      clearTimeout(timer)
      reject(new Error('服务提前退出(' + code + '): ' + stderr))
    })
  })
  return {
    base,
    password,
    async stop() {
      if (child.exitCode === null) {
        await new Promise(resolve => {
          const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 3000)
          child.once('exit', () => { clearTimeout(timer); resolve() })
          try { child.kill('SIGTERM') } catch { clearTimeout(timer); resolve() }
        })
      }
      fs.rmSync(dir, {recursive: true, force: true})
    },
  }
}

async function request(base, p, {method = 'GET', cookie, body, origin, studio = true, headers = {}} = {}) {
  const h = {...headers}
  if (cookie) h.cookie = cookie
  if (method !== 'GET') {
    if (origin !== false) h.origin = origin || base
    if (studio) h['x-studio'] = '1'
  }
  const res = await fetch(base + p, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  return {status: res.status, headers: res.headers, text, data}
}

async function login(base, password) {
  const res = await request(base, '/api/login', {method: 'POST', body: {password}})
  assert.equal(res.status, 200)
  return res.headers.getSetCookie()[0].split(';')[0]
}

async function startMock() {
  const state = {
    seen: [],
    mode: 'json',
    json: {choices: [{message: {role: 'assistant', content: '模拟回答'}}]},
    chunks: [],
    status: 200,
  }
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks)
    let body = null
    try { body = JSON.parse(raw.toString('utf8')) } catch {}
    state.seen.push({url: req.url, method: req.method, headers: req.headers, body, raw})
    if (req.url === '/redirected') {
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({ok: 'should-not-follow'}))
      return
    }
    if (req.url !== '/chat/completions') {
      res.writeHead(404, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({error: 'not found'}))
      return
    }
    if (state.mode === 'redirect') {
      res.writeHead(302, {Location: state.redirectTo || '/redirected'})
      res.end()
      return
    }
    if (state.mode === 'error') {
      res.writeHead(state.status || 500, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({error: 'upstream boom ' + (req.headers.authorization || '')}))
      return
    }
    if (state.mode === 'sse') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      })
      for (const chunk of state.chunks) {
        res.write(chunk)
        await new Promise(r => setTimeout(r, 20))
      }
      res.end()
      return
    }
    res.writeHead(200, {'Content-Type': 'application/json;charset=utf-8'})
    res.end(JSON.stringify(state.json))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const {port} = server.address()
  return {
    url: 'http://127.0.0.1:' + port,
    state,
    stop() {
      return new Promise(resolve => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    },
  }
}

test('Agent 网关鉴权、模型覆盖、白名单与上游错误隔离', {timeout: 60000}, async () => {
  const mock = await startMock()
  const magpieKey = 'magpie-' + secret()
  const newapiKey = 'newapi-' + secret()
  let srv
  try {
    srv = await startServer({
      MAGPIE_URL: mock.url + '/',
      MAGPIE_MODEL: 'fixed-magpie-model',
      MAGPIE_KEY: magpieKey,
      NEW_API_URL: mock.url + '/',
      NEW_API_MODEL: 'fixed-newapi-model',
      NEW_API_KEY: newapiKey,
      UPSTREAM_TIMEOUT_MS: '5000',
    })
    const base = srv.base
    const cookie = await login(base, srv.password)

    const state = await request(base, '/api/state', {cookie})
    assert.equal(state.status, 200)
    assert.equal(state.data.magpie, 'fixed-magpie-model')
    assert.equal(state.data.newapi, 'fixed-newapi-model')

    const messages = [{role: 'user', content: '你好'}]

    const unauth = await request(base, '/api/agent', {method: 'POST', body: {messages}})
    assert.equal(unauth.status, 401)
    assert.equal(unauth.data.error, '登录已失效，请在新标签页登录后重试')
    const badOrigin = await request(base, '/api/agent', {method: 'POST', cookie, origin: 'http://evil.example', body: {messages}})
    assert.equal(badOrigin.status, 403)
    assert.equal(badOrigin.data.error, '请从本站操作')
    const noStudio = await request(base, '/api/agent', {method: 'POST', cookie, studio: false, body: {messages}})
    assert.equal(noStudio.status, 403)
    assert.equal(mock.state.seen.length, 0)

    const tools = [{
      type: 'function',
      function: {name: 'lookup', description: '查询', parameters: {type: 'object', properties: {q: {type: 'string'}}}},
    }]
    const toolMessages = [
      {role: 'user', content: '帮我查一下'},
      {role: 'assistant', content: null, tool_calls: [{id: 'call_1', type: 'function', function: {name: 'lookup', arguments: '{"q":"化学"}'}}]},
      {role: 'tool', tool_call_id: 'call_1', content: '{"result":"ok"}'},
    ]
    const ok = await request(base, '/api/agent', {
      method: 'POST',
      cookie,
      body: {
        provider: 'newapi',
        model: 'client-spoofed-model',
        messages: toolMessages,
        tools,
        tool_choice: 'auto',
        stream: false,
        stream_options: {include_usage: true},
        temperature: 0.3,
        max_tokens: 512,
        unknown_field: 'must-drop',
        api_key: 'must-drop',
      },
    })
    assert.equal(ok.status, 200)
    assert.deepEqual(ok.data, mock.state.json)
    assert.equal(mock.state.seen.length, 1)
    const sent = mock.state.seen[0]
    assert.equal(sent.url, '/chat/completions')
    assert.equal(sent.headers.authorization, 'Bearer ' + newapiKey)
    assert.equal(sent.body.model, 'fixed-newapi-model')
    assert.equal(sent.body.temperature, 0.3)
    assert.equal(sent.body.max_tokens, 512)
    assert.equal(sent.body.stream, false)
    assert.deepEqual(sent.body.stream_options, {include_usage: true})
    assert.deepEqual(sent.body.tools, tools)
    assert.equal(sent.body.tool_choice, 'auto')
    assert.deepEqual(sent.body.messages, toolMessages)
    assert.equal(sent.body.unknown_field, undefined)
    assert.equal(sent.body.api_key, undefined)
    assert.ok(!JSON.stringify(sent.body).includes(newapiKey))

    const magpie = await request(base, '/api/agent', {method: 'POST', cookie, body: {messages}})
    assert.equal(magpie.status, 200)
    const sentMagpie = mock.state.seen[1]
    assert.equal(sentMagpie.headers.authorization, 'Bearer ' + magpieKey)
    assert.equal(sentMagpie.body.model, 'fixed-magpie-model')
    assert.deepEqual(sentMagpie.body, {model: 'fixed-magpie-model', messages})

    const badType = await request(base, '/api/agent', {
      method: 'POST', cookie, body: {messages, max_tokens: '999', temperature: 99},
    })
    assert.equal(badType.status, 400)
    assert.match(badType.data.error, /[\u4e00-\u9fff]/)
    const badProvider = await request(base, '/api/agent', {method: 'POST', cookie, body: {provider: 'other', messages}})
    assert.equal(badProvider.status, 400)
    const tooMany = await request(base, '/api/agent', {
      method: 'POST', cookie, body: {messages: Array.from({length: 201}, () => ({role: 'user', content: 'x'}))},
    })
    assert.equal(tooMany.status, 400)

    mock.state.mode = 'error'
    mock.state.status = 500
    const upstreamErr = await request(base, '/api/agent', {method: 'POST', cookie, body: {messages}})
    assert.equal(upstreamErr.status, 502)
    assert.match(upstreamErr.data.error, /[\u4e00-\u9fff]/)
    assert.ok(!upstreamErr.text.includes(newapiKey))
    assert.ok(!upstreamErr.text.includes(magpieKey))

    mock.state.mode = 'redirect'
    const redirectErr = await request(base, '/api/agent', {method: 'POST', cookie, body: {messages}})
    assert.equal(redirectErr.status, 502)
    assert.match(redirectErr.data.error, /重定向/)
    assert.ok(!mock.state.seen.some(s => s.url === '/redirected'))
  } finally {
    if (srv) await srv.stop()
    await mock.stop()
  }
})

test('Agent 流式 SSE 分片透传与 JSON 回退', {timeout: 60000}, async () => {
  const mock = await startMock()
  const magpieKey = 'sse-secret-' + secret()
  let srv
  try {
    srv = await startServer({
      MAGPIE_URL: mock.url,
      MAGPIE_MODEL: 'stream-model',
      MAGPIE_KEY: magpieKey,
    })
    const base = srv.base
    const cookie = await login(base, srv.password)
    const messages = [{role: 'user', content: '流式测试'}]

    mock.state.mode = 'sse'
    mock.state.chunks = [
      'data: {"choices":[{"delta":{"content":"甲"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"乙"}}]}\n\n',
      'data: [DONE]\n\n',
    ]
    const res = await fetch(base + '/api/agent', {
      method: 'POST',
      headers: {cookie, origin: base, 'x-studio': '1', 'content-type': 'application/json'},
      body: JSON.stringify({messages, stream: true, model: 'spoofed'}),
      signal: AbortSignal.timeout(10000),
    })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /^text\/event-stream/)
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    let reads = 0
    while (true) {
      const {done, value} = await reader.read()
      if (done) break
      reads++
      text += decoder.decode(value, {stream: true})
    }
    text += decoder.decode()
    assert.equal(text, mock.state.chunks.join(''))
    assert.ok(reads >= 2, '应按分片而非一次性缓冲转发')
    assert.equal(mock.state.seen[0].body.model, 'stream-model')
    assert.equal(mock.state.seen[0].body.stream, true)

    mock.state.mode = 'json'
    mock.state.json = {choices: [{message: {role: 'assistant', content: '回退 JSON'}}]}
    const fallback = await fetch(base + '/api/agent', {
      method: 'POST',
      headers: {cookie, origin: base, 'x-studio': '1', 'content-type': 'application/json'},
      body: JSON.stringify({messages, stream: true}),
      signal: AbortSignal.timeout(10000),
    })
    assert.equal(fallback.status, 200)
    assert.match(fallback.headers.get('content-type'), /^application\/json/)
    const fbData = await fallback.json()
    assert.deepEqual(fbData, mock.state.json)
    assert.equal(mock.state.seen[1].body.model, 'stream-model')
  } finally {
    if (srv) await srv.stop()
    await mock.stop()
  }
})

test('技能按需读取白名单路由', {timeout: 60000}, async () => {
  let srv
  try {
    srv = await startServer()
    const base = srv.base
    const unauth = await request(base, '/api/skills/wechat-export')
    assert.equal(unauth.status, 401)
    const cookie = await login(base, srv.password)

    for (const slug of ['exam-article', 'exam-analysis', 'article-layout', 'brand-review', 'chemistry-proofreading', 'wechat-export']) {
      const r = await request(base, '/api/skills/' + slug, {cookie})
      assert.equal(r.status,200,slug)
      assert.ok(r.data.content.startsWith('---\nname: '+slug+'\n'))
      assert.ok(r.data.content.includes('validate_document'))
    }
    for (const bad of ['unknown-skill', '..%2F..%2Fserver.js', 'wechat-export%2F..%2Fexam-article']) {
      const r = await request(base, '/api/skills/' + bad, {cookie})
      assert.equal(r.status, 404)
      assert.equal(r.data.error, '技能不存在')
    }
    assert.equal((await request(base, '/api/skills/', {cookie})).status, 404)
    const missing = await request(base, '/api/state', {cookie})
    assert.equal(missing.status, 200)
    assert.equal(missing.data.newapi, undefined)
  } finally {
    if (srv) await srv.stop()
  }
})
