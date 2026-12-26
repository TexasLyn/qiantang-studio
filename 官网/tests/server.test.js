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

function randomSecret(n = 18) {
  return randomBytes(n).toString('base64url')
}

async function startServer(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qth-test-'))
  const password = randomSecret()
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
    dir,
    password,
    async stop() {
      if (child.exitCode === null) {
        await new Promise(resolve => {
          const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 3000)
          child.once('exit', () => { clearTimeout(timer); resolve() })
          try { child.kill('SIGTERM') } catch { clearTimeout(timer); resolve() }
        })
      }
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function api(base, p, { method = 'GET', cookie, body, origin, studio = true, headers = {} } = {}) {
  const h = { ...headers }
  if (cookie) h.cookie = cookie
  if (method !== 'GET') {
    if (origin !== false) h.origin = origin || base
    if (studio) h['x-studio'] = '1'
  }
  let payload
  if (body !== undefined) {
    payload = typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array
      ? body
      : JSON.stringify(body)
  }
  const res = await fetch(base + p, {
    method,
    headers: h,
    body: payload,
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  return { status: res.status, headers: res.headers, text, data }
}

async function fetchRaw(url, headers = {}) {
  const res = await fetch(url, {
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  })
  const buf = Buffer.from(await res.arrayBuffer())
  return { status: res.status, headers: res.headers, buf, text: buf.toString('utf8') }
}

function rawStatus(port, p, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: p,
      method: 'GET',
      headers: { Connection: 'close', ...headers },
      timeout: 5000,
    }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('timeout', () => req.destroy(new Error('原始请求超时')))
    req.on('error', reject)
    req.end()
  })
}

async function startMock() {
  const seen = { chats: [], uploads: [] }
  let uploadResponse = { url: 'https://lanzou.example.invalid/share/abc123', code: 'x7K9' }
  const srv = http.createServer(async (req, res) => {
    try {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const raw = Buffer.concat(chunks)
      if (req.method === 'POST' && req.url === '/chat/completions') {
        seen.chats.push({ url: req.url, headers: req.headers, raw, body: JSON.parse(raw.toString('utf8')) })
        res.writeHead(200, { 'Content-Type': 'application/json;charset=utf-8' })
        res.end(JSON.stringify({ choices: [{ message: { content: '这是模拟摘要' } }] }))
        return
      }
      if (req.method === 'POST' && req.url === '/upload') {
        seen.uploads.push({ url: req.url, headers: req.headers, raw })
        res.writeHead(200, { 'Content-Type': 'application/json;charset=utf-8' })
        res.end(JSON.stringify(uploadResponse))
        return
      }
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'not found' }))
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: String(e) }))
    }
  })
  await new Promise((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', resolve)
  })
  const { port } = srv.address()
  return {
    url: 'http://127.0.0.1:' + port,
    seen,
    setUploadResponse(r) { uploadResponse = r },
    stop() {
      return new Promise(resolve => {
        srv.close(() => resolve())
        srv.closeAllConnections?.()
      })
    },
  }
}

test('官网服务端全流程', { timeout: 60000 }, async t => {
  const srv = await startServer()
  try {
    const base = srv.base
    const host = base.slice('http://'.length)
    const port = Number(new URL(base).port)
    const draftId = 'draft-flow-001'
    let cookie = ''
    let pdfKey1 = ''
    let pdfKey2 = ''
    let pngKey = ''
    let pdfBytes1 = null
    let pdfBytes2 = null
    const mkDoc = (title, extra = {}) => ({
      blocks: [{ id: 'b1', type: 'p', html: '<p>' + title + '</p>' }],
      meta: { title },
      ...extra,
    })

    await t.test('未授权访问、未知站点与错误来源被拒绝', { timeout: 15000 }, async () => {
      const unauth = await api(base, '/api/state')
      assert.equal(unauth.status, 401)
      assert.equal(unauth.data.error, '登录已失效，请在新标签页登录后重试')
      assert.equal((await api(base, '/api/draft/' + draftId)).status, 401)
      assert.equal((await api(base, '/media/' + '0'.repeat(64) + '.png')).status, 401)
      assert.equal((await api(base, '/api/media', { method: 'POST', body: Buffer.from('%PDF-1.4\n') })).status, 401)
      const admin = await api(base, '/admin')
      assert.equal(admin.status, 302)
      assert.equal(admin.headers.get('location'), '/login')
      const papers = await api(base, '/api/papers')
      assert.equal(papers.status, 200)
      assert.deepEqual(papers.data, [])
      const evilHost = await rawStatus(port, '/api/papers', { Host: 'evil.example' })
      assert.equal(evilHost.status, 403)
      assert.equal(JSON.parse(evilHost.text).error, '未知站点')
      const goodHost = await rawStatus(port, '/api/papers', { Host: host })
      assert.equal(goodHost.status, 200)
      const pwd = { password: srv.password }
      const evilOrigin = await api(base, '/api/login', { method: 'POST', origin: 'http://evil.example', body: pwd })
      assert.equal(evilOrigin.status, 403)
      assert.equal(evilOrigin.data.error, '请从本站操作')
      assert.equal((await api(base, '/api/login', { method: 'POST', origin: false, body: pwd })).status, 403)
      assert.equal((await api(base, '/api/login', { method: 'POST', studio: false, body: pwd })).status, 403)
    })

    await t.test('登录：错误口令失败，正确口令建立会话', { timeout: 15000 }, async () => {
      const bad = await api(base, '/api/login', { method: 'POST', body: { password: 'wrong-' + randomSecret(9) } })
      assert.equal(bad.status, 401)
      assert.equal(bad.data.error, '口令有误')
      const ok = await api(base, '/api/login', { method: 'POST', body: { password: srv.password } })
      assert.equal(ok.status, 200)
      assert.deepEqual(ok.data, { ok: true })
      const list = ok.headers.getSetCookie()
      assert.equal(list.length, 1)
      assert.match(list[0], /^qts_session=qts_[A-Za-z0-9_-]{43}; Max-Age=43200; HttpOnly; Path=\/; SameSite=Strict$/)
      assert.ok(!/Secure/i.test(list[0]))
      cookie = list[0].split(';')[0]
      assert.equal((await api(base, '/api/state', { cookie: 'qth=not-a-real-session' })).status, 401)
      const state = await api(base, '/api/state', { cookie })
      assert.equal(state.status, 200)
      assert.deepEqual(state.data, { drafts: [], magpie: '', lanzou: false, wechat: false })
    })

    await t.test('草稿保存与并发冲突', { timeout: 15000 }, async () => {
      let r = await api(base, '/api/draft/' + draftId, { method: 'PUT', cookie, body: { rev: 0, doc: mkDoc('初稿') } })
      assert.equal(r.status, 200)
      assert.deepEqual(r.data, { rev: 1 })
      r = await api(base, '/api/draft/' + draftId, { method: 'PUT', cookie, body: { rev: 0, doc: mkDoc('旧版本覆盖') } })
      assert.equal(r.status, 409)
      assert.equal(r.data.error, '其他窗口已保存新版，请另存副本以免覆盖')
      const [a, b] = await Promise.all([
        api(base, '/api/draft/' + draftId, { method: 'PUT', cookie, body: { rev: 1, doc: mkDoc('并发甲') } }),
        api(base, '/api/draft/' + draftId, { method: 'PUT', cookie, body: { rev: 1, doc: mkDoc('并发乙') } }),
      ])
      assert.deepEqual([a.status, b.status].sort((x, y) => x - y), [200, 409])
      const winner = a.status === 200 ? '并发甲' : '并发乙'
      const w = a.status === 200 ? a : b
      assert.deepEqual(w.data, { rev: 2 })
      const got = await api(base, '/api/draft/' + draftId, { cookie })
      assert.equal(got.status, 200)
      assert.equal(got.data.rev, 2)
      assert.equal(got.data.doc.meta.title, winner)
      const invalid = await api(base, '/api/draft/' + draftId, { method: 'PUT', cookie, body: { rev: 2, doc: { meta: { title: '缺少块' } } } })
      assert.equal(invalid.status, 400)
      assert.equal(invalid.data.error, '稿件格式不正确')
      const state = await api(base, '/api/state', { cookie })
      assert.equal(state.data.drafts.length, 1)
      assert.equal(state.data.drafts[0].id, draftId)
      assert.equal(state.data.drafts[0].rev, 2)
      assert.equal(state.data.drafts[0].title, winner)
      assert.equal(state.data.drafts[0].live, null)
    })

    await t.test('媒体鉴权与类型校验', { timeout: 15000 }, async () => {
      const bad = await api(base, '/api/media', { method: 'POST', cookie, body: Buffer.from('not-an-allowed-file') })
      assert.equal(bad.status, 400)
      assert.equal(bad.data.error, '仅支持 PDF、PNG、JPEG、WebP')
      pdfBytes1 = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n')
      pdfBytes2 = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Second true >>\nendobj\n%%EOF\n')
      const r1 = await api(base, '/api/media', { method: 'POST', cookie, body: pdfBytes1 })
      assert.equal(r1.status, 200)
      assert.match(r1.data.key, /^[a-f0-9]{64}\.pdf$/)
      pdfKey1 = r1.data.key
      const r2 = await api(base, '/api/media', { method: 'POST', cookie, body: pdfBytes2 })
      assert.equal(r2.status, 200)
      pdfKey2 = r2.data.key
      assert.notEqual(pdfKey2, pdfKey1)
      const dup = await api(base, '/api/media', { method: 'POST', cookie, body: pdfBytes1 })
      assert.equal(dup.status, 200)
      assert.equal(dup.data.key, pdfKey1)
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png-body')])
      const rp = await api(base, '/api/media', { method: 'POST', cookie, body: png })
      assert.equal(rp.status, 200)
      assert.match(rp.data.key, /^[a-f0-9]{64}\.png$/)
      pngKey = rp.data.key
      assert.equal((await fetchRaw(base + '/media/' + pdfKey1)).status, 401)
      assert.equal((await fetchRaw(base + '/media/' + pngKey)).status, 401)
      assert.equal((await fetchRaw(base + '/media/' + 'f'.repeat(64) + '.png')).status, 401)
      const authPdf = await fetchRaw(base + '/media/' + pdfKey1, { cookie })
      assert.equal(authPdf.status, 200)
      assert.equal(authPdf.headers.get('content-type'), 'application/pdf')
      assert.ok(authPdf.buf.equals(pdfBytes1))
      const authPng = await fetchRaw(base + '/media/' + pngKey, { cookie })
      assert.equal(authPng.status, 200)
      assert.equal(authPng.headers.get('content-type'), 'image/png')
      assert.ok(authPng.buf.equals(png))
      assert.equal((await fetchRaw(base + '/media/' + 'f'.repeat(64) + '.png', { cookie })).status, 404)
    })

    await t.test('上架授权检查', { timeout: 15000 }, async () => {
      const publishDoc = mkDoc('发布测试稿', {
        meta: { title: '发布测试稿', digest: '测试摘要' },
        link: 'https://example.invalid/share/paper',
        code: 'ab12',
        pdfs: [{ key: pdfKey1, name: '论文.pdf' }],
      })
      const save = await api(base, '/api/draft/' + draftId, { method: 'PUT', cookie, body: { rev: 2, doc: publishDoc } })
      assert.equal(save.status, 200)
      assert.deepEqual(save.data, { rev: 3 })
      const pubPath = '/api/publish/' + draftId
      assert.equal((await api(base, pubPath, { method: 'POST', body: { rev: 3, confirm: true } })).status, 401)
      assert.equal((await api(base, pubPath, { method: 'POST', cookie, origin: 'http://evil.example', body: { rev: 3, confirm: true } })).status, 403)
      assert.equal((await api(base, pubPath, { method: 'POST', cookie, studio: false, body: { rev: 3, confirm: true } })).status, 403)
      const noConfirm = await api(base, pubPath, { method: 'POST', cookie, body: { rev: 3 } })
      assert.equal(noConfirm.status, 400)
      assert.equal(noConfirm.data.error, '需确认分发授权')
      assert.equal((await api(base, pubPath, { method: 'POST', cookie, body: { rev: 3, confirm: false } })).status, 400)
      assert.equal((await api(base, pubPath, { method: 'POST', cookie, body: { rev: 2, confirm: true } })).status, 409)
      const ok = await api(base, pubPath, { method: 'POST', cookie, body: { rev: 3, confirm: true } })
      assert.equal(ok.status, 200)
      assert.deepEqual(ok.data, { ok: true })
      const papers = await api(base, '/api/papers')
      assert.equal(papers.status, 200)
      assert.equal(papers.data.length, 1)
      const item = papers.data[0]
      assert.equal(item.id, draftId)
      assert.equal(item.rev, 3)
      assert.equal(item.title, '发布测试稿')
      assert.equal(item.url, 'https://example.invalid/share/paper')
      assert.equal(item.code, 'ab12')
      assert.equal(item.digest, '测试摘要')
      assert.equal(item.snapshot, undefined)
      assert.deepEqual(item.files, [{ name: '论文.pdf', href: '/download/' + draftId + '/3/0' }])
      const state = await api(base, '/api/state', { cookie })
      const row = state.data.drafts.find(d => d.id === draftId)
      assert.equal(row.rev, 3)
      assert.equal(row.live, 3)
    })

    await t.test('版本隔离、旧版本失效与下架', { timeout: 15000 }, async () => {
      const download = p => fetchRaw(base + p)
      let r = await download('/download/' + draftId + '/3/0')
      assert.equal(r.status, 200)
      assert.equal(r.headers.get('content-type'), 'application/pdf')
      assert.equal(r.headers.get('content-disposition'), "attachment; filename*=UTF-8''" + encodeURIComponent('论文.pdf'))
      assert.ok(r.buf.equals(pdfBytes1))
      assert.equal((await download('/download/' + draftId + '/4/0')).status, 404)
      const doc2 = mkDoc('发布测试稿二', {
        meta: { title: '发布测试稿二', digest: '第二版摘要' },
        pdfs: [{ key: pdfKey2, name: '论文二.pdf' }],
      })
      const save = await api(base, '/api/draft/' + draftId, { method: 'PUT', cookie, body: { rev: 3, doc: doc2 } })
      assert.equal(save.status, 200)
      assert.deepEqual(save.data, { rev: 4 })
      assert.equal((await download('/download/' + draftId + '/3/0')).status, 200)
      assert.equal((await api(base, '/api/publish/' + draftId, { method: 'POST', cookie, body: { rev: 4, confirm: true } })).status, 200)
      const fresh = await download('/download/' + draftId + '/4/0')
      assert.equal(fresh.status, 200)
      assert.equal(fresh.headers.get('content-disposition'), "attachment; filename*=UTF-8''" + encodeURIComponent('论文二.pdf'))
      assert.ok(fresh.buf.equals(pdfBytes2))
      const old = await download('/download/' + draftId + '/3/0')
      assert.equal(old.status, 404)
      assert.equal(JSON.parse(old.buf.toString('utf8')).error, '资源已下架或已更新，请回试卷库查看')
      const papers = await api(base, '/api/papers')
      assert.equal(papers.data.length, 1)
      assert.equal(papers.data[0].rev, 4)
      assert.equal(papers.data[0].title, '发布测试稿二')
      assert.equal(papers.data[0].url, '')
      assert.equal(papers.data[0].code, '')
      assert.deepEqual(papers.data[0].files, [{ name: '论文二.pdf', href: '/download/' + draftId + '/4/0' }])
      assert.equal((await api(base, '/api/publish/' + draftId, { method: 'DELETE', cookie, body: { rev: 3 } })).status, 409)
      const del = await api(base, '/api/publish/' + draftId, { method: 'DELETE', cookie, body: { rev: 4 } })
      assert.equal(del.status, 200)
      assert.deepEqual(del.data, { ok: true })
      assert.deepEqual((await api(base, '/api/papers')).data, [])
      assert.equal((await download('/download/' + draftId + '/4/0')).status, 404)
      assert.equal((await download('/download/' + draftId + '/3/0')).status, 404)
      const state = await api(base, '/api/state', { cookie })
      assert.equal(state.data.drafts.find(d => d.id === draftId).live, null)
    })

    await t.test('禁用 Magpie 与蓝奏', { timeout: 15000 }, async () => {
      const ai = await api(base, '/api/ai', { method: 'POST', cookie, body: { messages: [{ role: 'user', content: '你好' }] } })
      assert.equal(ai.status, 502)
      assert.equal(ai.data.error, '尚未配置 Magpie')
      const lz = await api(base, '/api/lanzou', { method: 'POST', cookie, body: { key: pdfKey1, name: '论文.pdf' } })
      assert.equal(lz.status, 502)
      assert.equal(lz.data.error, '服务器未配置此服务')
      const badKey = await api(base, '/api/lanzou', { method: 'POST', cookie, body: { key: 'bad.pdf', name: 'x.pdf' } })
      assert.equal(badKey.status, 400)
      assert.equal(badKey.data.error, '请指定有效 PDF')
      const wx = await api(base, '/api/wechat', { method: 'POST', cookie, body: Buffer.from([137, 80, 78, 71]) })
      assert.equal(wx.status, 502)
      assert.equal(wx.data.error, '尚未配置微信图片上传')
    })

    await t.test('注销后会话失效', { timeout: 15000 }, async () => {
      assert.equal((await api(base, '/api/logout', { method: 'POST' })).status, 401)
      const out = await api(base, '/api/logout', { method: 'POST', cookie })
      assert.equal(out.status, 200)
      assert.deepEqual(out.data, { ok: true })
      const list = out.headers.getSetCookie()
      assert.equal(list.length, 1)
      assert.match(list[0], /^qts_session=; Path=\/; Max-Age=0; HttpOnly; SameSite=Strict$/)
      assert.equal((await api(base, '/api/state', { cookie })).status, 401)
      assert.equal((await fetchRaw(base + '/media/' + pngKey, { cookie })).status, 401)
    })
  } finally {
    await srv.stop()
  }
})

test('配置 Magpie 与蓝奏时调用本地模拟服务', { timeout: 45000 }, async () => {
  const mock = await startMock()
  let srv
  try {
    const magpieKey = randomSecret()
    const lanzouKey = randomSecret()
    srv = await startServer({
      MAGPIE_URL: mock.url + '/',
      MAGPIE_MODEL: 'mock-model',
      MAGPIE_KEY: magpieKey,
      LANZOU_UPLOAD_URL: mock.url + '/upload',
      LANZOU_KEY: lanzouKey,
    })
    const base = srv.base
    const login = await api(base, '/api/login', { method: 'POST', body: { password: srv.password } })
    assert.equal(login.status, 200)
    const cookie = login.headers.getSetCookie()[0].split(';')[0]
    const state = await api(base, '/api/state', { cookie })
    assert.equal(state.status, 200)
    assert.equal(state.data.magpie, 'mock-model')
    assert.equal(state.data.lanzou, true)
    assert.equal(state.data.wechat, false)
    const pdfBytes = Buffer.from('%PDF-1.7\nmock lanzou payload\n%%EOF\n')
    const up = await api(base, '/api/media', { method: 'POST', cookie, body: pdfBytes })
    assert.equal(up.status, 200)
    assert.match(up.data.key, /^[a-f0-9]{64}\.pdf$/)

    const ai = await api(base, '/api/ai', { method: 'POST', cookie, body: { messages: [{ role: 'user', content: '请总结' }] } })
    assert.equal(ai.status, 200)
    assert.deepEqual(ai.data, { content: '这是模拟摘要' })
    assert.equal(mock.seen.chats.length, 1)
    const chat = mock.seen.chats[0]
    assert.equal(chat.url, '/chat/completions')
    assert.equal(chat.headers.authorization, 'Bearer ' + magpieKey)
    assert.match(chat.headers['content-type'], /^application\/json/)
    assert.deepEqual(chat.body, {
      model: 'mock-model',
      messages: [{ role: 'user', content: '请总结' }],
      temperature: 0.15,
    })

    const lz = await api(base, '/api/lanzou', { method: 'POST', cookie, body: { key: up.data.key, name: '测试论文.pdf' } })
    assert.equal(lz.status, 200)
    assert.deepEqual(lz.data, { url: 'https://lanzou.example.invalid/share/abc123', code: 'x7K9' })
    assert.equal(mock.seen.uploads.length, 1)
    const upload = mock.seen.uploads[0]
    assert.equal(upload.url, '/upload')
    assert.equal(upload.headers.authorization, 'Bearer ' + lanzouKey)
    const ct = upload.headers['content-type']
    const bm = /^multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(ct)
    assert.ok(bm, '未检测到 multipart boundary')
    const boundary = bm[1] || bm[2]
    const rawText = upload.raw.toString('utf8')
    assert.ok(rawText.includes('--' + boundary))
    assert.ok(rawText.trimEnd().endsWith('--' + boundary + '--'))
    assert.match(rawText, /name="file"/)
    assert.match(rawText, /filename="[^"]*\.pdf"/)
    assert.match(rawText, /(Content-Type|content-type): application\/pdf/)
    assert.ok(upload.raw.includes(pdfBytes), '上传体应包含 PDF 原始字节')

    mock.setUploadResponse({ url: 'http://insecure.invalid/share/bad', code: 'nope' })
    const lzBad = await api(base, '/api/lanzou', { method: 'POST', cookie, body: { key: up.data.key, name: '测试论文.pdf' } })
    assert.equal(lzBad.status, 502)
    assert.equal(lzBad.data.error, '上传服务没有返回分享链接')
    assert.equal(mock.seen.uploads.length, 2)
  } finally {
    if (srv) await srv.stop()
    await mock.stop()
  }
})
