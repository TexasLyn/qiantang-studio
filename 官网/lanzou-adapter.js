// 蓝奏云优享版（www.ilanzou.com）上传适配服务
// 工作台 server.js 的 /api/lanzou 会把原件 PDF 以 multipart（字段 file）POST 到 LANZOU_UPLOAD_URL，
// 并带上 Authorization: Bearer LANZOU_KEY。本服务收到文件后调用蓝奏云优享版网页端接口完成
// 上传（七牛临时凭证）并创建分享，返回 {"url":"https://www.ilanzou.com/s/…","code":"提取码"}。
//
// 环境变量：
//   LANZOU_ADAPTER_KEY   必填，与工作台 LANZOU_KEY 相同的 Bearer 密钥
//   LANZOU_APP_TOKEN     网页登录后的 appToken（或写进凭据文件）
//   LANZOU_CRED_FILE     可选，凭据 JSON 文件路径（建议 600 权限）。字段：appToken、loginName、loginPwd、uuid。
//                        登录失效时若填了 loginName + loginPwd 会自动重新登录，并把新 appToken 写回该文件。
//   LANZOU_LOGIN_NAME    可选，登录手机号（也可写在凭据文件）
//   LANZOU_LOGIN_PWD     可选，登录密码（也可写在凭据文件）
//   LANZOU_ADAPTER_PORT  可选，监听端口，默认 8266（仅监听 127.0.0.1）
//   LANZOU_SHARE_TERM    可选，分享有效期天数，0 = 永久有效（默认 0）
//   LANZOU_SHARE_CODE    可选，提取码：auto（默认，随机 4 位）| none（不需要）| 固定 4 位字母数字
//   LANZOU_MAX_BYTES     可选，单文件大小上限，默认 20971520（免费账号 20MB）
//   LANZOU_API_BASE      可选，默认 https://apiw.ilanzou.com（测试时指向本地模拟服务）
//   LANZOU_QINIU_HOSTS   可选，七牛上传域名（逗号分隔），默认 up-z0 / upload-z0
//   LANZOU_DEVICE_ID     可选，设备标识，默认由 appToken / 登录名派生并保持稳定
//   LANZOU_ACCOUNT       可选，蓝奏云账号（上传路径用），默认自动读取
import http from 'node:http'
import fs from 'node:fs'
import {createHash, createCipheriv, randomBytes, timingSafeEqual} from 'node:crypto'
import {parseMultipartAll} from './multipart.js'

const AES_KEY = Buffer.from('lanZouY-disk-app', 'utf8')

export function tsEncrypt(ms) {
  const cipher = createCipheriv('aes-128-ecb', AES_KEY, null)
  cipher.setAutoPadding(true)
  return Buffer.concat([cipher.update(String(ms), 'utf8'), cipher.final()]).toString('hex')
}

function fail(status, message) { throw Object.assign(Error(message), {status}) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const md5 = buf => createHash('md5').update(buf).digest('hex')

export function readCredFile(file) {
  if (!file) return {}
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) {
    if (e.code === 'ENOENT') return {}
    throw Error('无法读取凭据文件：' + e.code)
  }
  let data
  try { data = JSON.parse(text) } catch { throw Error('凭据文件不是有效 JSON') }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('凭据文件格式不正确')
  return data
}

export function configFromEnv(env = process.env) {
  const adapterKey = (env.LANZOU_ADAPTER_KEY || '').trim()
  const shareCodeMode = (env.LANZOU_SHARE_CODE || 'auto').trim()
  const credFile = (env.LANZOU_CRED_FILE || '').trim()
  const fileCreds = readCredFile(credFile)
  const pick = (key, envKey) => String((fileCreds[key] ?? env[envKey] ?? '')).trim()
  const appToken = pick('appToken', 'LANZOU_APP_TOKEN')
  const loginName = pick('loginName', 'LANZOU_LOGIN_NAME')
  const loginPwd = pick('loginPwd', 'LANZOU_LOGIN_PWD')
  const uuid = pick('uuid', 'LANZOU_DEVICE_ID')
  if (!adapterKey) throw Error('缺少 LANZOU_ADAPTER_KEY')
  if (!appToken && !(loginName && loginPwd)) {
    throw Error('缺少 LANZOU_APP_TOKEN，或在凭据文件里填写登录手机号 loginName 和密码 loginPwd')
  }
  if (shareCodeMode !== 'auto' && shareCodeMode !== 'none' && !/^[a-zA-Z0-9]{4}$/.test(shareCodeMode)) {
    throw Error('LANZOU_SHARE_CODE 只能是 auto、none 或 4 位字母数字')
  }
  return {
    port: Number(env.LANZOU_ADAPTER_PORT || 8266),
    apiBase: (env.LANZOU_API_BASE || 'https://apiw.ilanzou.com').replace(/\/+$/, ''),
    qiniuHosts: (env.LANZOU_QINIU_HOSTS || 'https://up-z0.qiniup.com,https://upload-z0.qiniup.com')
      .split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean),
    adapterKey,
    credFile,
    creds: {appToken, loginName, loginPwd},
    shareTerm: /^\d+$/.test(env.LANZOU_SHARE_TERM || '') ? Number(env.LANZOU_SHARE_TERM) : 0,
    shareCodeMode,
    maxBytes: Number(env.LANZOU_MAX_BYTES || 20971520),
    batchMaxBytes: Number(env.LANZOU_BATCH_MAX_BYTES || 110 * 1024 * 1024),
    deviceId: uuid || createHash('sha256')
      .update('qth-lanzou-adapter:' + (appToken || loginName)).digest('hex').slice(0, 22),
    account: String((env.LANZOU_ACCOUNT || '')).trim(),
  }
}

function saveCredFile(cfg, patch) {
  if (!cfg.credFile) return
  try {
    const next = {...readCredFile(cfg.credFile), ...patch}
    const tmp = cfg.credFile + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', {mode: 0o600})
    fs.renameSync(tmp, cfg.credFile)
  } catch (e) {
    console.error(new Date().toISOString(), '凭据写回失败', e.message)
  }
}

function createClient(cfg) {
  async function request(method, path, {query = {}, body} = {}) {
    const params = {
      uuid: cfg.deviceId, devType: '6', devCode: cfg.deviceId, devModel: 'chrome', devVersion: '158',
      appVersion: '', timestamp: tsEncrypt(Date.now()), appToken: cfg.creds.appToken || '', extra: 2, ...query,
    }
    let response
    try {
      response = await fetch(cfg.apiBase + path + '?' + new URLSearchParams(params), {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
        headers: {
          'Content-Type': 'application/json; application/octet-stream',
          Origin: 'https://www.ilanzou.com',
          Referer: 'https://www.ilanzou.com/',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch (e) {
      if (e.status) throw e
      fail(502, '蓝奏云接口暂时不可用')
    }
    if (!response.ok) fail(502, '蓝奏云接口返回 HTTP ' + response.status)
    try { return await response.json() } catch { fail(502, '蓝奏云接口返回异常') }
  }

  async function login() {
    const {loginName, loginPwd} = cfg.creds
    if (!loginName || !loginPwd) {
      fail(502, '蓝奏云登录已失效：请在凭据文件更新 appToken，或填写登录手机号 loginName 和密码 loginPwd')
    }
    const data = await request('POST', '/unproved/login', {body: {loginName, loginPwd}})
    const fresh = data?.data?.appToken || data?.appToken || ''
    if (data?.code !== 200 || !fresh) {
      fail(502, '蓝奏云自动登录失败：' + String(data?.msg || '请检查登录手机号和密码').slice(0, 80))
    }
    cfg.creds.appToken = fresh
    saveCredFile(cfg, {appToken: fresh})
    console.log(new Date().toISOString(), '蓝奏云登录态已自动刷新')
    return fresh
  }

  async function api(method, path, opts = {}, retried = false) {
    if (!cfg.creds.appToken && !retried) await login()
    const data = await request(method, path, opts)
    if (data?.code === -2) {
      if (retried) fail(502, '蓝奏云登录已失效，请更新凭据文件中的 appToken')
      await login()
      return api(method, path, opts, true)
    }
    if (data?.code !== 200) fail(502, '蓝奏云提示：' + String(data?.msg || '未知错误').slice(0, 80))
    return data
  }

  let account = cfg.account
  async function accountNo() {
    if (account) return account
    const data = await api('GET', '/proved/user/info/map')
    account = String(data?.accountMap?.account || '')
    if (!account) fail(502, '无法读取蓝奏云账号信息')
    return account
  }
  async function uploadToQiniu(bytes, key, upToken) {
    let detail = ''
    for (const host of cfg.qiniuHosts) {
      const form = new FormData()
      form.append('token', upToken)
      form.append('key', key)
      form.append('file', new Blob([bytes], {type: 'application/octet-stream'}), key.slice(key.lastIndexOf('/') + 1))
      try {
        const response = await fetch(host + '/', {method: 'POST', body: form, signal: AbortSignal.timeout(120000)})
        const text = await response.text().catch(() => '')
        if (response.ok) {
          // 七牛返回的回执 token，用它向蓝奏查询入库结果（拿 fileId）
          let uploadToken = ''
          try { uploadToken = String(JSON.parse(text)?.token || '') } catch {}
          if (uploadToken) return uploadToken
          detail = '回执缺少 token'
          continue
        }
        detail = 'HTTP ' + response.status
        if (response.status >= 400 && response.status < 500) break
      } catch {
        detail = '连接失败'
      }
    }
    fail(502, '蓝奏云文件存储上传失败' + (detail ? '（' + detail + '）' : ''))
  }
  function randomCode() {
    const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
    return Array.from(randomBytes(4), b => alphabet[b % alphabet.length]).join('')
  }
  function legacyCode() {
    if (cfg.shareCodeMode === 'none') return ''
    if (cfg.shareCodeMode !== 'auto') return cfg.shareCodeMode
    return randomCode()
  }
  function normalizeCode(raw) {
    if (raw === undefined || raw === null || raw === '' || raw === 'auto' || raw === 'random') return 'random'
    const code = String(raw).trim()
    if (code === 'none') return ''
    if (/^[a-zA-Z0-9]{4}$/.test(code)) return code
    fail(400, '提取码需为 4 位字母或数字')
  }
  function normalizeTerm(raw) {
    if (raw === undefined || raw === null || raw === '') return cfg.shareTerm
    const term = Number(raw)
    if (!Number.isInteger(term) || term < 0 || term > 365) fail(400, '分享有效期不正确')
    return term
  }
  async function uploadOne(fileName, bytes) {
    if (!bytes?.length) fail(400, '文件为空：' + (fileName || ''))
    if (bytes.length > cfg.maxBytes) fail(413, '文件超出蓝奏云单文件上限 ' + Math.round(cfg.maxBytes / 1048576) + 'MB：' + (fileName || ''))
    const name = safeName(fileName)
    const tokenData = await api('POST', '/proved/7n/getUpToken', {
      body: {fileName: name, type: 1, md5: md5(bytes), fileSize: String(bytes.length), folderId: '0', fileId: ''},
    })
    let fileId
    if (String(tokenData.upToken) === '-1') {
      // 同内容文件已在网盘：蓝奏直接返回新记录，无需再传七牛
      fileId = tokenData.map?.fileId
      if (!fileId) fail(502, '蓝奏云未返回已存在文件的信息')
    } else {
      const upToken = String(tokenData.upToken || '')
      if (!upToken) fail(502, '蓝奏云未返回上传凭证')
      const now = new Date()
      const pad = n => String(n).padStart(2, '0')
      const key = `disk/${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())}/${await accountNo()}/${Date.now()}-${randomBytes(4).toString('hex')}.rar`
      const uploadToken = await uploadToQiniu(bytes, key, upToken)
      // 用七牛回执向蓝奏查询入库结果拿 fileId（数据中心 IP 调文件列表接口会返回空列表，故不用它）
      let item = null
      for (let i = 0; i < 20 && !item; i++) {
        await sleep(i ? 1000 : 400)
        const result = await api('GET', '/unproved/7n/results', {query: {tokenList: uploadToken, tokenTime: Date.now()}})
        const list = Array.isArray(result.list) ? result.list : []
        const hit = list.find(x => x.token === uploadToken) || list[0]
        if (hit?.status === 1 && hit.fileId) item = hit
        else if (hit?.status === -1) fail(502, '蓝奏云文件入库失败：' + name)
      }
      if (!item) fail(502, '蓝奏云上传后未确认入库：' + name)
      fileId = item.fileId
    }
    return {name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), fileId: String(fileId)}
  }
  async function createShare(fileIds, code, term) {
    const shared = await api('POST', '/proved/share/url', {
      body: {
        shareId: '', fileIds: fileIds.join(','), folderIds: '', code, amt: '', term,
        showRecommend: 0, showUpTime: 1, showDownloads: 1, showComments: 1, showStars: 1, showLikes: 1,
      },
    })
    if (!/^https:\/\/[^\s]+$/.test(shared.shareUrl || '')) fail(502, '蓝奏云没有返回分享链接')
    return shared.shareUrl
  }
  // 兼容旧接口：单个文件上传并生成一个分享，返回 {url, code}
  async function processUpload(fileName, bytes) {
    const file = await uploadOne(fileName, bytes)
    const code = legacyCode()
    const url = await createShare([file.fileId], code, cfg.shareTerm)
    return {url, code}
  }
  // 批量上传：mode=combine 全部文件进同一个分享；mode=separate 每个文件各自一个分享
  async function processBatch(items, options) {
    if (!Array.isArray(items) || !items.length) fail(400, '没有可上传的文件')
    if (items.length > 20) fail(400, '单次最多上传 20 个文件')
    const mode = options?.mode
    if (mode !== 'combine' && mode !== 'separate') fail(400, '打包方式不正确')
    if (mode === 'combine' && items.length > 5) fail(400, '合并分享最多放 5 个文件，请少选一些或改为每个文件单独分享')
    const codeOpt = normalizeCode(options.code)
    const term = normalizeTerm(options.term)
    return runBatchSteps(items,{mode,code:codeOpt,term,combineName:options.name||'',
      randomCode,uploadOne:item=>uploadOne(item.name,item.bytes),createShare})
  }
  async function checkLogin() {
    await api('GET', '/proved/record/share/list', {query: {offset: 1, limit: 1}})
    return {
      ok: true,
      hasPassword: !!(cfg.creds.loginName && cfg.creds.loginPwd),
      loginName: cfg.creds.loginName ? cfg.creds.loginName.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '',
    }
  }
  return {processUpload, processBatch, checkLogin}
}

export async function runBatchSteps(items,{mode,code,term,combineName='',randomCode,uploadOne,createShare}){
  const links=[],failures=[],unsharedFiles=[]
  const failure=(stage,name,error)=>failures.push({stage,name,error:String(error?.message||error).slice(0,200)})
  const nextCode=()=>code==='random'?randomCode():code
  if(mode==='combine'){
    const uploaded=[]
    for(const item of items){
      try{uploaded.push(await uploadOne(item))}catch(error){if(error.status>=400&&error.status<500)throw error;failure('upload',item.name,error)}
    }
    unsharedFiles.push(...uploaded)
    if(!failures.length){
      const shareCode=nextCode()
      try{
        const url=await createShare(uploaded.map(f=>f.fileId),shareCode,term)
        const name=safeName(combineName||uploaded.map(f=>f.name.replace(/\.[^.]+$/,'')).join(' + '))
        links.push({name,url,code:shareCode,term,files:uploaded})
        unsharedFiles.length=0
      }catch(error){failure('share',nameForFailure(combineName,uploaded),error)}
    }
  }else{
    for(const item of items){
      let file
      try{file=await uploadOne(item)}catch(error){if(error.status>=400&&error.status<500)throw error;failure('upload',item.name,error);continue}
      const shareCode=nextCode()
      try{
        const url=await createShare([file.fileId],shareCode,term)
        links.push({name:file.name,url,code:shareCode,term,files:[file]})
      }catch(error){unsharedFiles.push(file);failure('share',file.name,error)}
    }
  }
  return {links,failures,unsharedFiles}
}
function nameForFailure(combineName,uploaded){return String(combineName||uploaded.map(f=>f.name).join(' + ')).slice(0,150)}

function safeName(raw) {
  let name = String(raw || '').replace(/[\r\n\t\0]/g, ' ').replace(/[\\/]/g, '-').trim()
  if (!name) name = '资料.pdf'
  if (name.length > 120) {
    const ext = name.toLowerCase().endsWith('.pdf') ? '.pdf' : ''
    name = name.slice(0, 120 - ext.length) + ext
  }
  return name
}

export function parseMultipart(body, boundary, field) {
  const part = parseMultipartAll(body, boundary).find(p => p.name === field)
  if (!part) return null
  return {filename: part.filename, data: part.data}
}

async function readBody(req, max) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > max) fail(413, '文件过大')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export function createServer(cfg, handler) {
  const client = createClient(cfg)
  const upload = handler || client.processUpload
  return http.createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname
    function send(value, status = 200) {
      res.writeHead(status, {'Content-Type': 'application/json;charset=utf-8'})
      res.end(JSON.stringify(value))
    }
    try {
      if (req.method === 'GET' && path === '/healthz') return send({ok: true})
      if (req.method === 'GET' && path === '/status') {
        try { return send(await client.checkLogin()) } catch (e) { return send({ok: false, error: e.message}) }
      }
      if (req.method !== 'POST' || path !== '/upload') fail(404, '未找到资源')
      const auth = String(req.headers.authorization || '')
      const expected = 'Bearer ' + cfg.adapterKey
      if (auth.length !== expected.length || !timingSafeEqual(Buffer.from(auth), Buffer.from(expected))) {
        fail(401, '未授权')
      }
      const contentType = String(req.headers['content-type'] || '')
      const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)
      if (!/^multipart\/form-data/i.test(contentType) || !boundary) fail(400, '请求需为 multipart/form-data')
      const body = await readBody(req, cfg.batchMaxBytes + 2 * 1024 * 1024)
      const parts = parseMultipartAll(body, boundary[1] || boundary[2])
      const optionsPart = parts.find(p => p.name === 'options' && !p.filename)
      if (optionsPart) {
        let options
        try { options = JSON.parse(optionsPart.data.toString('utf8')) } catch { fail(400, '上传参数不正确') }
        const files = parts.filter(p => p.name === 'file' && p.filename).map(p => ({name: p.filename, bytes: p.data}))
        if (!files.length) fail(400, '缺少文件字段 file')
        const result = await client.processBatch(files, options)
        for (const link of result.links) {
          console.log(new Date().toISOString(), '批量上传成功', link.files.map(f => f.name).join(' + '), '文件数 '+link.files.length)
        }
        return send(result)
      }
      const part = parts.find(p => p.name === 'file')
      if (!part) fail(400, '缺少文件字段 file')
      const result = await upload(part.filename, part.data)
      console.log(new Date().toISOString(), '上传成功', part.filename)
      return send(result)
    } catch (e) {
      const status = e.status || 500
      if (status >= 500) console.error(new Date().toISOString(), '上传失败', e.message)
      send({error: e.message || '请求不正确'}, status)
    }
  })
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  const cfg = configFromEnv(process.env)
  const server = createServer(cfg)
  server.listen(cfg.port, '127.0.0.1', () => console.log('蓝奏适配服务 http://127.0.0.1:' + server.address().port))
}
