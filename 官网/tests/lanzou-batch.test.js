import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {randomBytes} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {parseMultipartAll} from '../multipart.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverFile = path.resolve(here, '..', 'server.js')
const secret = () => randomBytes(16).toString('base64url')

function startMockAdapter() {
  const seen = []
  let seq = 0
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks)
    const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(req.headers['content-type'] || ''))?.[1] ||
      /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(req.headers['content-type'] || ''))?.[2]
    const parts = parseMultipartAll(raw, boundary)
    const options = JSON.parse(parts.find(p => p.name === 'options' && !p.filename).data.toString('utf8'))
    const files = parts.filter(p => p.name === 'file' && p.filename).map(p => ({name: p.filename, bytes: p.data}))
    seen.push({authorization: req.headers.authorization, options, files})
    const send = (v, status = 200) => { res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(v)) }
    if (files.some(f => f.name === '超大.pdf')) {
      return send({error: '文件超出蓝奏云单文件上限 20MB：超大.pdf'}, 413)
    }
    if (files.some(f => f.name === '部分失败.pdf')) {
      return send({links: [], failures: [{stage: 'share', name: '部分失败.pdf', error: '模拟分享失败'}],
        unsharedFiles: [{name: '部分失败.pdf', size: files[0].bytes.length, fileId: '7777'}]})
    }
    const links = options.mode === 'combine'
      ? [{name: options.name || files.map(f => f.name).join(' + '), url: 'https://www.ilanzou.com/s/Combine' + (++seq), code: 'ab12', term: options.term ?? 0, files: files.map((f, i) => ({name: f.name, size: f.bytes.length, fileId: String(9000 + i)}))}]
      : files.map((f, i) => ({name: f.name, url: 'https://www.ilanzou.com/s/Sep' + (++seq), code: 'cd34', term: options.term ?? 0, files: [{name: f.name, size: f.bytes.length, fileId: String(8000 + i)}]}))
    send({links})
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    url: 'http://127.0.0.1:' + server.address().port + '/upload',
    seen,
    stop: () => new Promise(r => server.close(r)),
  })))
}

async function startServer(extraEnv) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qth-lz-batch-'))
  const password = secret()
  const child = spawn(process.execPath, [serverFile], {
    cwd: path.dirname(serverFile),
    env: {PATH: process.env.PATH || '', HOME: process.env.HOME || '', TMPDIR: process.env.TMPDIR || '', QTH_DATA: dir, PORT: '0', ADMIN_PASSWORD: password, ...extraEnv},
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  child.stderr.on('data', d => { log += d })
  const base = await new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('服务启动超时: ' + log)) }, 10000)
    child.stdout.on('data', d => {
      out += d
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\/admin/)
      if (m) { clearTimeout(timer); resolve('http://127.0.0.1:' + m[1]) }
    })
    child.once('exit', c => { clearTimeout(timer); reject(new Error('服务提前退出(' + c + '): ' + log)) })
  })
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: {origin: base, 'x-studio': '1', 'content-type': 'application/json'},
    body: JSON.stringify({password}),
  })
  const cookie = login.headers.getSetCookie()[0].split(';')[0]
  const api = async (p, {method = 'GET', body, headers = {}} = {}) => {
    const h = {cookie, ...headers}
    if (method !== 'GET') { h.origin = base; h['x-studio'] = '1' }
    let payload = body
    if (body !== undefined && !(body instanceof Uint8Array) && !(body instanceof FormData) && typeof body !== 'string') payload = JSON.stringify(body)
    if (typeof body === 'object' && body !== null && !(body instanceof FormData) && !(body instanceof Uint8Array) && typeof body !== 'string') h['content-type'] = 'application/json'
    const res = await fetch(base + p, {method, headers: h, body: payload, redirect: 'manual', signal: AbortSignal.timeout(15000)})
    const text = await res.text()
    let data = null
    try { data = JSON.parse(text) } catch {}
    return {status: res.status, data}
  }
  return {
    base, api, cookie,
    stop: () => new Promise(resolve => {
      if (child.exitCode !== null) return resolve()
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 3000)
      child.once('exit', () => { clearTimeout(timer); resolve(); fs.rmSync(dir, {recursive: true, force: true}) })
      child.kill('SIGTERM')
    }),
  }
}

function batchForm(payload, files = []) {
  const form = new FormData()
  form.append('payload', JSON.stringify(payload))
  for (const f of files) form.append('file', new Blob([f.bytes], {type: 'application/octet-stream'}), f.name)
  return form
}

test('工作台 /api/lanzou/batch：原件 PDF + 本机任意文件、合并与分开、错误透传', async () => {
  const mock = await startMockAdapter()
  const key = secret()
  const srv = await startServer({LANZOU_UPLOAD_URL: mock.url, LANZOU_KEY: key})
  try {
    const pdf = Buffer.from('%PDF-1.4\nworkbench batch test\n%%EOF\n')
    const up = await srv.api('/api/media', {method: 'POST', body: pdf, headers: {'content-type': 'application/pdf'}})
    assert.equal(up.status, 200)
    const pdfKey = up.data.key

    // 合并：草稿原件 PDF + 本机新选的 docx
    const docx = Buffer.from('PK\u0003\u0004 fake docx bytes')
    const combine = await srv.api('/api/lanzou/batch', {
      method: 'POST',
      body: batchForm({mode: 'combine', code: 'auto', term: 0, name: '镇海最后一卷 试题', items: [{name: '镇海最后一卷.pdf', key: pdfKey}, {name: '镇海最后一卷.docx'}]}, [{name: '镇海最后一卷.docx', bytes: docx}]),
    })
    assert.equal(combine.status, 200, JSON.stringify(combine.data))
    assert.equal(combine.data.links.length, 1)
    assert.equal(combine.data.links[0].name, '镇海最后一卷 试题')
    assert.match(combine.data.links[0].url, /^https:\/\/www\.ilanzou\.com\/s\//)
    assert.equal(combine.data.links[0].code, 'ab12')
    assert.equal(mock.seen.length, 1)
    const req1 = mock.seen[0]
    assert.equal(req1.authorization, 'Bearer ' + key)
    assert.deepEqual(req1.options, {mode: 'combine', term: 0, code: 'auto', name: '镇海最后一卷 试题'})
    assert.deepEqual(req1.files.map(f => f.name), ['镇海最后一卷.pdf', '镇海最后一卷.docx'])
    assert.ok(req1.files[0].bytes.equals(pdf), '原件字节应原样转发')
    assert.ok(req1.files[1].bytes.equals(docx), '本机文件字节应原样转发')

    // 分开：两个草稿原件，无本机文件
    const separate = await srv.api('/api/lanzou/batch', {
      method: 'POST',
      body: batchForm({mode: 'separate', code: 'auto', term: 7, items: [{name: '试题.pdf', key: pdfKey}, {name: '答案.pdf', key: pdfKey}]}),
    })
    assert.equal(separate.status, 200, JSON.stringify(separate.data))
    assert.equal(separate.data.links.length, 2)
    assert.deepEqual(separate.data.links.map(l => l.name), ['试题.pdf', '答案.pdf'])
    assert.equal(mock.seen[1].options.term, 7)
    assert.equal(mock.seen[1].files.length, 2)

    // 部分失败是可对账回执，不应被折成“无链接”的 502。
    const partial = await srv.api('/api/lanzou/batch', {
      method: 'POST', body: batchForm({mode: 'combine', items: [{name: '部分失败.pdf', key: pdfKey}]}),
    })
    assert.equal(partial.status, 200, JSON.stringify(partial.data))
    assert.equal(partial.data.failures[0].stage, 'share')
    assert.equal(partial.data.unsharedFiles[0].fileId, '7777')

    // 参数校验
    const noMode = await srv.api('/api/lanzou/batch', {method: 'POST', body: batchForm({items: [{name: 'a.pdf', key: pdfKey}]})})
    assert.equal(noMode.status, 400)
    assert.match(noMode.data.error, /打包方式/)
    const noItems = await srv.api('/api/lanzou/batch', {method: 'POST', body: batchForm({mode: 'combine', items: []})})
    assert.equal(noItems.status, 400)
    const six = Array.from({length: 6}, (_, i) => ({name: `f${i}.pdf`, key: pdfKey}))
    const tooMany = await srv.api('/api/lanzou/batch', {method: 'POST', body: batchForm({mode: 'combine', items: six})})
    assert.equal(tooMany.status, 400)
    assert.match(tooMany.data.error, /5 个文件/)
    const missingKey = await srv.api('/api/lanzou/batch', {method: 'POST', body: batchForm({mode: 'combine', items: [{name: 'x.pdf', key: 'f'.repeat(64) + '.pdf'}]})})
    assert.equal(missingKey.status, 400)
    assert.match(missingKey.data.error, /原件不存在/)
    const missingFile = await srv.api('/api/lanzou/batch', {method: 'POST', body: batchForm({mode: 'combine', items: [{name: 'x.docx'}]})})
    assert.equal(missingFile.status, 400)
    assert.match(missingFile.data.error, /缺少文件内容/)
    const extraFile = await srv.api('/api/lanzou/batch', {method: 'POST', body: batchForm({mode: 'combine', items: [{name: 'a.pdf', key: pdfKey}]}, [{name: 'unused.bin', bytes: Buffer.from('x')}])})
    assert.equal(extraFile.status, 400)
    assert.match(extraFile.data.error, /文件数量/)

    // 适配服务 413 透传为 413 与原文提示
    const tooBig = await srv.api('/api/lanzou/batch', {method: 'POST', body: batchForm({mode: 'combine', items: [{name: '超大.pdf', key: pdfKey}]})})
    assert.equal(tooBig.status, 413)
    assert.match(tooBig.data.error, /20MB/)

    // 未带 CSRF 头被拒
    const noCsrfRes = await fetch(srv.base + '/api/lanzou/batch', {
      method: 'POST', headers: {cookie: srv.cookie, origin: srv.base, 'content-type': 'multipart/form-data; boundary=x'},
      body: '--x--\r\n',
    })
    assert.equal(noCsrfRes.status, 403)
  } finally {
    await srv.stop()
    await mock.stop()
  }
})

test('上架快照带 links 下载项列表，url/code 兼容第一条', async () => {
  const mock = await startMockAdapter()
  const srv = await startServer({LANZOU_UPLOAD_URL: mock.url, LANZOU_KEY: secret()})
  try {
    const id = 'draft-links-' + secret().slice(0, 8).toLowerCase()
    const doc = {
      meta: {title: '多下载项上架测试', author: '钱塘化韵', digest: '摘要'},
      exam: false,
      blocks: [{id: 'p1', type: 'p', text: '正文', hidden: false}],
      pdfs: [],
      link: 'https://www.ilanzou.com/s/First1',
      code: 'aa11',
      links: [
        {id: 'l1', name: '试题', url: 'https://www.ilanzou.com/s/First1', code: 'aa11', term: 0, files: [{name: '试题.pdf'}]},
        {id: 'l2', name: '答案', url: 'https://www.ilanzou.com/s/Second2', code: 'bb22', term: 0, files: [{name: '答案.pdf'}]},
      ],
    }
    const save = await srv.api('/api/draft/' + id, {method: 'PUT', body: {rev: 0, doc}})
    assert.equal(save.status, 200, JSON.stringify(save.data))
    const pub = await srv.api('/api/publish/' + id, {method: 'POST', body: {rev: save.data.rev, confirm: true}})
    assert.equal(pub.status, 200, JSON.stringify(pub.data))
    const list = await srv.api('/api/papers')
    assert.ok(Array.isArray(list.data), JSON.stringify(list.data).slice(0, 200))
    const item = list.data.find(x => x.id === id)
    assert.ok(item, '应能查到上架记录')
    assert.equal(item.url, 'https://www.ilanzou.com/s/First1')
    assert.equal(item.code, 'aa11')
    assert.deepEqual(item.links, [
      {name: '试题', url: 'https://www.ilanzou.com/s/First1', code: 'aa11'},
      {name: '答案', url: 'https://www.ilanzou.com/s/Second2', code: 'bb22'},
    ])

    // links 里的非 HTTPS 链接被拒绝
    const bad = structuredClone(doc)
    bad.meta.title = '非法链接'
    bad.links.push({id: 'l3', name: '坏链接', url: 'http://insecure.example/s/x', code: ''})
    const badSave = await srv.api('/api/draft/' + id, {method: 'PUT', body: {rev: save.data.rev, doc: bad}})
    assert.equal(badSave.status, 200)
    const badPub = await srv.api('/api/publish/' + id, {method: 'POST', body: {rev: badSave.data.rev, confirm: true}})
    assert.equal(badPub.status, 400)
    assert.match(badPub.data.error, /HTTPS/)
  } finally {
    await srv.stop()
    await mock.stop()
  }
})
