import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {randomBytes} from 'node:crypto'
import {fileURLToPath} from 'node:url'
const serverFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.js')
async function startServer(extraEnv) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qth-models-test-'))
  const password = randomBytes(18).toString('base64url')
  const child = spawn(process.execPath, [serverFile], {
    cwd: path.dirname(serverFile),
    env: {PATH: process.env.PATH || '', HOME: process.env.HOME || '', TMPDIR: process.env.TMPDIR || '', QTH_DATA: dir, PORT: '0', ADMIN_PASSWORD: password, ...extraEnv},
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', d => { stderr += d })
  const base = await new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('服务启动超时: ' + stderr)) }, 10000)
    child.stdout.on('data', d => {
      out += d
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\/admin/)
      if (m) { clearTimeout(timer); resolve('http://127.0.0.1:' + m[1]) }
    })
    child.once('exit', code => { clearTimeout(timer); reject(new Error('服务提前退出(' + code + '): ' + stderr)) })
  })
  return {
    base, password,
    async stop() {
      if (child.exitCode === null) await new Promise(resolve => {
        const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 3000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
        try { child.kill('SIGTERM') } catch { clearTimeout(timer); resolve() }
      })
      fs.rmSync(dir, {recursive: true, force: true})
    },
  }
}
async function request(base, p, {method = 'GET', cookie, body} = {}) {
  const headers = cookie ? {cookie} : {}
  if (method !== 'GET') Object.assign(headers, {origin: base, 'x-studio': '1'})
  const res = await fetch(base + p, {method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000)})
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  return {status: res.status, headers: res.headers, text, data}
}
async function startMock(tables) {
  const seen = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const c of req) raw += c
    let body = null
    try { body = JSON.parse(raw) } catch {}
    seen.push({url: req.url, method: req.method, headers: req.headers, body})
    res.setHeader('content-type', 'application/json')
    if (req.method === 'GET' && req.url === '/models') {
      res.end(JSON.stringify({data: (tables[req.headers.authorization] || []).map(id => ({id}))}))
    } else if (req.method === 'POST' && req.url === '/chat/completions') {
      res.end(JSON.stringify({choices: [{message: {role: 'assistant', content: 'ok'}}]}))
    } else {
      res.statusCode = 404
      res.end(JSON.stringify({error: 'not found'}))
    }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return {url: 'http://127.0.0.1:' + server.address().port, seen, stop: () => new Promise(r => { server.close(r); server.closeAllConnections?.() })}
}
async function setup(extraEnv = {}) {
  const mk = 'magpie-' + randomBytes(8).toString('hex')
  const nk = 'newapi-' + randomBytes(8).toString('hex')
  const mock = await startMock({['Bearer ' + mk]: ['m1', 'm2', 'm1'], ['Bearer ' + nk]: ['n1', 'n2', 'n1']})
  const srv = await startServer({MAGPIE_URL: mock.url, MAGPIE_KEY: mk, NEW_API_URL: mock.url, NEW_API_KEY: nk, UPSTREAM_TIMEOUT_MS: '5000', ...extraEnv})
  const base = srv.base
  const lr = await request(base, '/api/login', {method: 'POST', body: {password: srv.password}})
  assert.equal(lr.status, 200)
  const cookie = lr.headers.getSetCookie()[0].split(';')[0]
  return {mk, nk, mock, base, cookie, async close() { await srv.stop(); await mock.stop() }}
}
test('模型发现：鉴权、去重、默认值且不泄露密钥', {timeout: 60000}, async () => {
  const ctx = await setup({MAGPIE_MODEL: 'fixed-m', NEW_API_MODEL: 'fixed-n'})
  try {
    const {base, cookie, mk, nk, mock} = ctx
    assert.equal((await request(base, '/api/models')).status, 401)
    assert.equal((await request(base, '/api/models?provider=other', {cookie})).status, 400)
    const m = await request(base, '/api/models?provider=magpie', {cookie})
    assert.equal(m.status, 200)
    assert.deepEqual(m.data, {models: ['m1', 'm2'], defaultModel: 'fixed-m'})
    assert.ok(!m.text.includes(mk) && !m.text.includes(nk))
    const n = await request(base, '/api/models?provider=newapi', {cookie})
    assert.equal(n.status, 200)
    assert.deepEqual(n.data, {models: ['n1', 'n2'], defaultModel: 'fixed-n'})
    assert.ok(!n.text.includes(mk) && !n.text.includes(nk))
    assert.deepEqual(mock.seen.map(s => [s.method, s.url, s.headers.authorization]), [['GET', '/models', 'Bearer ' + mk], ['GET', '/models', 'Bearer ' + nk]])
    const st = await request(base, '/api/state', {cookie})
    assert.equal(st.data.magpie, 'fixed-m')
    assert.equal(st.data.newapi, 'fixed-n')
  } finally { await ctx.close() }
})
test('自动选择：配置 URL 但省略 MODEL 时默认值', {timeout: 60000}, async () => {
  const ctx = await setup()
  try {
    const {base, cookie, mk, nk, mock} = ctx
    const st = await request(base, '/api/state', {cookie})
    assert.equal(st.data.magpie, '自动选择')
    assert.equal(st.data.newapi, '自动选择')
    for (const [p, key] of [['magpie', mk], ['newapi', nk]]) {
      const r = await request(base, '/api/models?provider=' + p, {cookie})
      assert.equal(r.status, 200)
      assert.equal(r.data.defaultModel, '')
      assert.ok(r.data.models.length > 0 && !r.text.includes(key))
    }
    assert.deepEqual(mock.seen.map(s => s.headers.authorization), ['Bearer ' + mk, 'Bearer ' + nk])
  } finally { await ctx.close() }
})
test('选模：selectedModel 透传、默认回退、忽略 model 与拒绝未知', {timeout: 60000}, async () => {
  const ctx = await setup({MAGPIE_MODEL: 'fixed-m', NEW_API_MODEL: 'fixed-n'})
  try {
    const {base, cookie, mk, nk, mock} = ctx
    const messages = [{role: 'user', content: '你好'}]
    await request(base, '/api/models?provider=magpie', {cookie})
    await request(base, '/api/models?provider=newapi', {cookie})
    mock.seen.length = 0
    const a = await request(base, '/api/agent', {method: 'POST', cookie, body: {provider: 'newapi', messages, selectedModel: 'n2', model: 'spoofed'}})
    assert.equal(a.status, 200)
    let sent = mock.seen.at(-1)
    assert.equal(sent.url, '/chat/completions')
    assert.equal(sent.headers.authorization, 'Bearer ' + nk)
    assert.equal(sent.body.model, 'n2')
    const b = await request(base, '/api/agent', {method: 'POST', cookie, body: {provider: 'newapi', messages, model: 'n1'}})
    assert.equal(b.status, 200)
    assert.equal(mock.seen.at(-1).body.model, 'fixed-n')
    const c = await request(base, '/api/ai', {method: 'POST', cookie, body: {provider: 'magpie', messages, selectedModel: 'm2', model: 'spoofed'}})
    assert.equal(c.status, 200)
    sent = mock.seen.at(-1)
    assert.equal(sent.headers.authorization, 'Bearer ' + mk)
    assert.equal(sent.body.model, 'm2')
    assert.ok(!c.text.includes(mk))
    const d = await request(base, '/api/ai', {method: 'POST', cookie, body: {messages, model: 'm1'}})
    assert.equal(d.status, 200)
    assert.equal(mock.seen.at(-1).body.model, 'fixed-m')
    const before = mock.seen.length
    const bad1 = await request(base, '/api/agent', {method: 'POST', cookie, body: {provider: 'newapi', messages, selectedModel: 'm1'}})
    assert.equal(bad1.status, 400)
    assert.match(bad1.data.error, /[\u4e00-\u9fff]/)
    const bad2 = await request(base, '/api/ai', {method: 'POST', cookie, body: {provider: 'magpie', messages, selectedModel: 'n2'}})
    assert.equal(bad2.status, 400)
    assert.equal(mock.seen.length, before)
  } finally { await ctx.close() }
})
