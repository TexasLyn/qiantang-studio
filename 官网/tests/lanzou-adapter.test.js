import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash, createDecipheriv, randomBytes} from 'node:crypto'
import {tsEncrypt, parseMultipart, configFromEnv, readCredFile} from '../lanzou-adapter.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const adapterFile = path.resolve(here, '..', 'lanzou-adapter.js')
const secret = () => randomBytes(18).toString('base64url')

function startMock() {
  const state = {
    tokens: [], qiniu: [], shares: [], files: [], logins: [], results: [], listCalls: 0, invalid: false, duplicate: false, nextId: 5001,
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const send = v => { res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify(v)) }
    if (req.method === 'POST' && url.pathname === '/') {
      let n = 0
      for await (const c of req) n += c.length
      state.qiniu.push(n)
      const last = state.tokens.at(-1)
      const fileId = state.nextId++
      const fileName = last ? last.body.fileName : ''
      state.files.unshift({fileId, fileName})
      state.results = [{status: 1, fileId, fileName, token: 'qiniu-token'}]
      return send({code: 200, msg: '成功', token: 'qiniu-token'})
    }
    let raw = ''
    for await (const c of req) raw += c
    if (req.method === 'POST' && url.pathname === '/unproved/login') {
      const body = JSON.parse(raw)
      state.logins.push(body)
      if (body.loginName === '13800001111' && body.loginPwd === 'right-password') {
        return send({code: 200, msg: '成功', data: {appToken: 'fresh-token'}})
      }
      return send({code: -1, msg: '密码错误'})
    }
    if (state.invalid && url.searchParams.get('appToken') !== 'fresh-token') {
      return send({msg: 'token无效或异地登录', code: -2})
    }
    if (req.method === 'GET' && url.pathname === '/proved/user/info/map') {
      return send({code: 200, msg: '成功', accountMap: {account: '183680195'}})
    }
    if (req.method === 'GET' && url.pathname === '/proved/record/file/list') {
      state.listCalls++
      return send({code: 200, msg: '成功', list: state.files.slice(0, 60)})
    }
    if (req.method === 'GET' && url.pathname === '/unproved/7n/results') {
      return send({code: 200, msg: '成功', list: state.results})
    }
    if (req.method === 'GET' && url.pathname === '/proved/record/share/list') {
      return send({code: 200, msg: '成功', total: 0, list: []})
    }
    if (req.method === 'POST' && url.pathname === '/proved/7n/getUpToken') {
      const body = JSON.parse(raw)
      state.tokens.push({body, query: Object.fromEntries(url.searchParams)})
      if (state.duplicate) return send({code: 200, msg: '成功', upToken: '-1', map: {fileId: 4242, fileName: body.fileName}})
      return send({code: 200, msg: '成功', upToken: 'qtoken-abc'})
    }
    if (req.method === 'POST' && url.pathname === '/proved/share/url') {
      const body = JSON.parse(raw)
      state.shares.push(body)
      return send({code: 200, msg: '成功', shareUrl: 'https://www.ilanzou.com/s/Mock' + state.shares.length})
    }
    send({code: 404, msg: 'not found'})
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: 'http://127.0.0.1:' + server.address().port,
        state,
        stop: () => new Promise(r => server.close(r)),
      })
    })
  })
}

async function startAdapter(env) {
  const child = spawn(process.execPath, [adapterFile], {
    cwd: path.dirname(adapterFile),
    env: {PATH: process.env.PATH || '', HOME: process.env.HOME || '', ...env},
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  child.stdout.on('data', d => { log += d })
  child.stderr.on('data', d => { log += d })
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('适配服务启动超时: ' + log)) }, 10000)
    child.stdout.on('data', () => {
      const m = log.match(/http:\/\/127\.0\.0\.1:(\d+)/)
      if (m) { clearTimeout(timer); resolve('http://127.0.0.1:' + m[1]) }
    })
    child.once('exit', code => { clearTimeout(timer); reject(new Error('适配服务提前退出(' + code + '): ' + log)) })
  })
  return {
    base,
    getLog: () => log,
    stop: () => new Promise(resolve => {
      if (child.exitCode !== null) return resolve()
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 3000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
      child.kill('SIGTERM')
    }),
  }
}

async function upload(base, key, bytes, filename) {
  const form = new FormData()
  form.append('file', new Blob([bytes], {type: 'application/pdf'}), filename)
  const headers = key ? {authorization: 'Bearer ' + key} : {}
  const res = await fetch(base + '/upload', {method: 'POST', headers, body: form, signal: AbortSignal.timeout(15000)})
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  return {status: res.status, data}
}

test('时间戳签名与配置校验', () => {
  const hex = tsEncrypt(1700000000000)
  assert.match(hex, /^[0-9a-f]{32}$/)
  const decipher = createDecipheriv('aes-128-ecb', Buffer.from('lanZouY-disk-app', 'utf8'), null)
  const plain = Buffer.concat([decipher.update(Buffer.from(hex, 'hex')), decipher.final()]).toString('utf8')
  assert.equal(plain, '1700000000000')
  assert.throws(() => configFromEnv({}), /LANZOU_ADAPTER_KEY/)
  assert.throws(() => configFromEnv({LANZOU_ADAPTER_KEY: 'k'}), /LANZOU_APP_TOKEN/)
  assert.throws(() => configFromEnv({LANZOU_ADAPTER_KEY: 'k', LANZOU_APP_TOKEN: 't', LANZOU_SHARE_CODE: 'ab'}), /4 位/)
  const cfg = configFromEnv({LANZOU_ADAPTER_KEY: 'k', LANZOU_APP_TOKEN: 't'})
  assert.equal(cfg.shareTerm, 0)
  assert.equal(cfg.shareCodeMode, 'auto')
  assert.equal(cfg.port, 8266)
  // 只有登录手机号和密码也可以启动
  const byLogin = configFromEnv({LANZOU_ADAPTER_KEY: 'k', LANZOU_LOGIN_NAME: '13800001111', LANZOU_LOGIN_PWD: 'p'})
  assert.equal(byLogin.creds.appToken, '')
  assert.equal(byLogin.creds.loginName, '13800001111')
})

test('凭据文件优先于环境变量', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lz-cred-'))
  try {
    const file = path.join(dir, 'cred.json')
    fs.writeFileSync(file, JSON.stringify({appToken: 'file-token', loginName: '13800001111', loginPwd: 'pw', uuid: 'u-1'}))
    const cfg = configFromEnv({LANZOU_ADAPTER_KEY: 'k', LANZOU_APP_TOKEN: 'env-token', LANZOU_CRED_FILE: file})
    assert.equal(cfg.creds.appToken, 'file-token')
    assert.equal(cfg.creds.loginName, '13800001111')
    assert.equal(cfg.deviceId, 'u-1')
    assert.deepEqual(readCredFile(path.join(dir, 'missing.json')), {})
    fs.writeFileSync(file, 'not json')
    assert.throws(() => readCredFile(file), /JSON/)
  } finally {
    fs.rmSync(dir, {recursive: true, force: true})
  }
})

test('解析 multipart 文件字段', () => {
  const body = Buffer.from(
    '--b1\r\nContent-Disposition: form-data; name="note"\r\n\r\nhi\r\n' +
    '--b1\r\nContent-Disposition: form-data; name="file"; filename="测试 卷.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\r\nbytes\r\n' +
    '--b1--\r\n', 'utf8')
  const part = parseMultipart(body, 'b1', 'file')
  assert.equal(part.filename, '测试 卷.pdf')
  assert.equal(part.data.toString(), '%PDF-1.4\r\nbytes')
  assert.equal(parseMultipart(body, 'b1', 'missing'), null)
})

test('适配服务：鉴权、上传、去重、失效与大小限制', async () => {
  const mock = await startMock()
  const key = secret()
  const appToken = '8669297:test-token-1'
  const adapter = await startAdapter({
    LANZOU_ADAPTER_PORT: '0',
    LANZOU_ADAPTER_KEY: key,
    LANZOU_APP_TOKEN: appToken,
    LANZOU_API_BASE: mock.url,
    LANZOU_QINIU_HOSTS: mock.url,
    LANZOU_SHARE_TERM: '0',
    LANZOU_SHARE_CODE: 'auto',
  })
  try {
    const health = await fetch(adapter.base + '/healthz')
    assert.equal(health.status, 200)
    const status = await fetch(adapter.base + '/status').then(r => r.json())
    assert.equal(status.ok, true)
    assert.equal(status.hasPassword, false)

    const pdf = Buffer.from('%PDF-1.4\nlanzou adapter test\n%%EOF\n')
    const filename = '镇海最后一卷 化学（答案）.pdf'
    const denied = await upload(adapter.base, 'wrong-key', pdf, filename)
    assert.equal(denied.status, 401)
    const noAuth = await upload(adapter.base, '', pdf, filename)
    assert.equal(noAuth.status, 401)

    const ok = await upload(adapter.base, key, pdf, filename)
    assert.equal(ok.status, 200, JSON.stringify(ok.data))
    assert.deepEqual(Object.keys(ok.data).sort(), ['code', 'url'])
    assert.equal(ok.data.url, 'https://www.ilanzou.com/s/Mock1')
    assert.match(ok.data.code, /^[a-z2-9]{4}$/)
    assert.equal(adapter.getLog().includes(ok.data.code),false,'常规日志不得记录提取码')
    assert.equal(adapter.getLog().includes('提取码'),false)

    // 蓝奏接口请求参数
    assert.equal(mock.state.tokens.length, 1)
    const token = mock.state.tokens[0]
    assert.equal(token.query.appToken, appToken)
    assert.equal(token.query.devType, '6')
    assert.match(token.query.timestamp, /^[0-9a-f]{32}$/)
    assert.equal(token.query.uuid.length, 22)
    assert.equal(token.body.fileName, filename)
    assert.equal(token.body.md5, createHash('md5').update(pdf).digest('hex'))
    assert.equal(token.body.fileSize, String(pdf.length))
    assert.equal(token.body.type, 1)
    assert.equal(mock.state.qiniu.length, 1)
    assert.equal(mock.state.files[0].fileName, filename)

    // 分享参数：永久有效、提取码与返回值一致
    assert.equal(mock.state.shares.length, 1)
    const share = mock.state.shares[0]
    assert.equal(share.fileIds, '5001')
    assert.equal(share.term, 0)
    assert.equal(share.code, ok.data.code)
    assert.equal(share.folderIds, '')

    // 同内容已存在：走 map.fileId，不再上传七牛
    mock.state.duplicate = true
    const dup = await upload(adapter.base, key, pdf, filename)
    assert.equal(dup.status, 200)
    assert.equal(mock.state.qiniu.length, 1)
    assert.equal(mock.state.shares[1].fileIds, '4242')
    mock.state.duplicate = false
    // 上传后不调用文件列表接口（数据中心 IP 调它只会拿到空列表）
    assert.equal(mock.state.listCalls, 0)

    // 文件过大（默认上限 20MB）
    const big = Buffer.alloc(20 * 1024 * 1024 + 1, 0x41)
    const tooBig = await upload(adapter.base, key, big, '大文件.pdf')
    assert.equal(tooBig.status, 413)
    assert.match(tooBig.data.error, /20MB/)

    // 登录失效且没有登录凭据
    mock.state.invalid = true
    const expired = await upload(adapter.base, key, pdf, filename)
    assert.equal(expired.status, 502)
    assert.match(expired.data.error, /登录已失效/)
    assert.equal(mock.state.logins.length, 0)
  } finally {
    await adapter.stop()
    await mock.stop()
  }
})

test('登录失效时用凭据文件里的手机号和密码自动重新登录并写回', async () => {
  const mock = await startMock()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lz-relogin-'))
  const credFile = path.join(dir, 'cred.json')
  fs.writeFileSync(credFile, JSON.stringify({appToken: 'stale-token', loginName: '13800001111', loginPwd: 'right-password', uuid: 'u-creds'}))
  const key = secret()
  const adapter = await startAdapter({
    LANZOU_ADAPTER_PORT: '0',
    LANZOU_ADAPTER_KEY: key,
    LANZOU_CRED_FILE: credFile,
    LANZOU_API_BASE: mock.url,
    LANZOU_QINIU_HOSTS: mock.url,
  })
  try {
    mock.state.invalid = true
    const pdf = Buffer.from('%PDF-1.4\nrelogin test\n%%EOF\n')
    const ok = await upload(adapter.base, key, pdf, '自动登录测试.pdf')
    assert.equal(ok.status, 200, JSON.stringify(ok.data))
    assert.equal(mock.state.logins.length, 1)
    assert.deepEqual(mock.state.logins[0], {loginName: '13800001111', loginPwd: 'right-password'})
    assert.equal(mock.state.tokens[0].query.appToken, 'fresh-token')
    const saved = JSON.parse(fs.readFileSync(credFile, 'utf8'))
    assert.equal(saved.appToken, 'fresh-token')
    assert.equal(saved.loginName, '13800001111')
    assert.equal(saved.loginPwd, 'right-password')
    assert.equal(saved.uuid, 'u-creds')
    const status = await fetch(adapter.base + '/status').then(r => r.json())
    assert.equal(status.ok, true)
    assert.equal(status.hasPassword, true)
    assert.equal(status.loginName, '138****1111')

    // 密码不对：报错并提示自动登录失败
    mock.state.invalid = true
    fs.writeFileSync(credFile, JSON.stringify({appToken: 'stale-again', loginName: '13800001111', loginPwd: 'wrong-password'}))
    const bad = await startAdapter({
      LANZOU_ADAPTER_PORT: '0',
      LANZOU_ADAPTER_KEY: key,
      LANZOU_CRED_FILE: credFile,
      LANZOU_API_BASE: mock.url,
      LANZOU_QINIU_HOSTS: mock.url,
    })
    try {
      const failed = await upload(bad.base, key, pdf, '自动登录失败测试.pdf')
      assert.equal(failed.status, 502)
      assert.match(failed.data.error, /自动登录失败/)
    } finally {
      await bad.stop()
    }
  } finally {
    await adapter.stop()
    await mock.stop()
    fs.rmSync(dir, {recursive: true, force: true})
  }
})

test('适配服务：单文件上限、固定提取码与无提取码', async () => {
  const mock = await startMock()
  const key = secret()
  const adapter = await startAdapter({
    LANZOU_ADAPTER_PORT: '0',
    LANZOU_ADAPTER_KEY: key,
    LANZOU_APP_TOKEN: '8669297:test-token-2',
    LANZOU_API_BASE: mock.url,
    LANZOU_QINIU_HOSTS: mock.url,
    LANZOU_MAX_BYTES: String(2097152),
    LANZOU_SHARE_CODE: 'none',
    LANZOU_SHARE_TERM: '30',
  })
  try {
    const ok = await upload(adapter.base, key, Buffer.from('%PDF-1.4\nx\n'), '无提取码.pdf')
    assert.equal(ok.status, 200)
    assert.equal(ok.data.code, '')
    assert.equal(mock.state.shares[0].code, '')
    assert.equal(mock.state.shares[0].term, 30)
    const tooBig = await upload(adapter.base, key, Buffer.alloc(2097153, 1), '超限.pdf')
    assert.equal(tooBig.status, 413)
  } finally {
    await adapter.stop()
    await mock.stop()
  }
})

async function uploadBatch(base, key, files, options) {
  const form = new FormData()
  form.append('options', JSON.stringify(options))
  for (const f of files) form.append('file', new Blob([f.data], {type: 'application/octet-stream'}), f.name)
  const res = await fetch(base + '/upload', {
    method: 'POST', headers: {authorization: 'Bearer ' + key}, body: form, signal: AbortSignal.timeout(20000),
  })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  return {status: res.status, data}
}

test('批量上传：合并分享、分开分享、任意文件类型与参数校验', async () => {
  const mock = await startMock()
  const key = secret()
  const adapter = await startAdapter({
    LANZOU_ADAPTER_PORT: '0',
    LANZOU_ADAPTER_KEY: key,
    LANZOU_APP_TOKEN: '8669297:test-token-3',
    LANZOU_API_BASE: mock.url,
    LANZOU_QINIU_HOSTS: mock.url,
  })
  try {
    const pdf = Buffer.from('%PDF-1.4\nbatch one\n%%EOF\n')
    const docx = Buffer.from('PK\u0003\u0004 fake docx payload')
    // 合并分享：两个文件进同一个链接
    const combine = await uploadBatch(adapter.base, key, [
      {name: '2612-镇海最后一卷-化学试题.pdf', data: pdf},
      {name: '2612-镇海最后一卷-化学试题.docx', data: docx},
    ], {mode: 'combine', code: 'auto', term: 0, name: '2612 镇海最后一卷 试题'})
    assert.equal(combine.status, 200, JSON.stringify(combine.data))
    assert.equal(combine.data.links.length, 1)
    const link = combine.data.links[0]
    assert.equal(link.name, '2612 镇海最后一卷 试题')
    assert.equal(link.url, 'https://www.ilanzou.com/s/Mock1')
    assert.match(link.code, /^[a-z2-9]{4}$/)
    assert.equal(link.term, 0)
    assert.deepEqual(link.files.map(f => f.name), ['2612-镇海最后一卷-化学试题.pdf', '2612-镇海最后一卷-化学试题.docx'])
    assert.deepEqual(link.files.map(f => f.fileId), ['5001', '5002'])
    assert.equal(link.files[1].size, docx.length)
    assert.equal(mock.state.qiniu.length, 2)
    assert.equal(mock.state.shares.length, 1)
    assert.equal(mock.state.shares[0].fileIds, '5001,5002')
    assert.equal(mock.state.shares[0].code, link.code)
    assert.equal(mock.state.shares[0].term, 0)
    // 非 PDF 也走了同样的 getUpToken + 七牛流程
    assert.equal(mock.state.tokens[1].body.fileName, '2612-镇海最后一卷-化学试题.docx')

    // 分开分享：每个文件各自链接，固定提取码与有效期
    const separate = await uploadBatch(adapter.base, key, [
      {name: '答案.pdf', data: pdf},
      {name: '附录.zip', data: Buffer.from('PK\u0003\u0004 zip payload')},
    ], {mode: 'separate', code: 'qthy', term: 30})
    assert.equal(separate.status, 200, JSON.stringify(separate.data))
    assert.equal(separate.data.links.length, 2)
    assert.deepEqual(separate.data.links.map(l => l.name), ['答案.pdf', '附录.zip'])
    assert.deepEqual(separate.data.links.map(l => l.code), ['qthy', 'qthy'])
    assert.deepEqual(separate.data.links.map(l => l.term), [30, 30])
    assert.equal(separate.data.links[0].url, 'https://www.ilanzou.com/s/Mock2')
    assert.equal(separate.data.links[1].url, 'https://www.ilanzou.com/s/Mock3')
    assert.deepEqual(mock.state.shares.slice(1).map(s => s.fileIds), ['5003', '5004'])
    assert.deepEqual(separate.data.links.map(l => l.files[0].fileId), ['5003', '5004'])

    // 无提取码
    const none = await uploadBatch(adapter.base, key, [{name: '无码.pdf', data: Buffer.from('%PDF-1.4\nnone\n')}], {mode: 'combine', code: 'none'})
    assert.equal(none.status, 200)
    assert.equal(none.data.links[0].code, '')
    assert.equal(mock.state.shares[3].code, '')

    // 随机提取码互不相同（分开分享）
    const random = await uploadBatch(adapter.base, key, [
      {name: 'r1.pdf', data: Buffer.from('%PDF-1.4\nr1\n')},
      {name: 'r2.pdf', data: Buffer.from('%PDF-1.4\nr2\n')},
      {name: 'r3.pdf', data: Buffer.from('%PDF-1.4\nr3\n')},
    ], {mode: 'separate', code: 'auto'})
    assert.equal(random.status, 200)
    assert.ok(random.data.links.every(l => /^[a-z2-9]{4}$/.test(l.code)))
    assert.ok(new Set(random.data.links.map(l => l.code)).size >= 2)

    // 合并超过 5 个文件
    const six = Array.from({length: 6}, (_, i) => ({name: `f${i}.pdf`, data: Buffer.from('%PDF-1.4\n' + i + '\n')}))
    const tooMany = await uploadBatch(adapter.base, key, six, {mode: 'combine', code: 'auto'})
    assert.equal(tooMany.status, 400)
    assert.match(tooMany.data.error, /5 个文件/)

    // 非法提取码 / 打包方式 / 有效期
    const badCode = await uploadBatch(adapter.base, key, [{name: 'a.pdf', data: pdf}], {mode: 'combine', code: 'ab'})
    assert.equal(badCode.status, 400)
    assert.match(badCode.data.error, /4 位/)
    const badMode = await uploadBatch(adapter.base, key, [{name: 'a.pdf', data: pdf}], {mode: 'zip'})
    assert.equal(badMode.status, 400)
    assert.match(badMode.data.error, /打包方式/)
    const badTerm = await uploadBatch(adapter.base, key, [{name: 'a.pdf', data: pdf}], {mode: 'combine', term: -1})
    assert.equal(badTerm.status, 400)
    assert.match(badTerm.data.error, /有效期/)

    // 单文件超限（批量里也拦截）
    const big = Buffer.alloc(20 * 1024 * 1024 + 1, 1)
    const tooBig = await uploadBatch(adapter.base, key, [{name: '超大.pdf', data: big}], {mode: 'combine'})
    assert.equal(tooBig.status, 413)
    assert.match(tooBig.data.error, /20MB/)
  } finally {
    await adapter.stop()
    await mock.stop()
  }
})
