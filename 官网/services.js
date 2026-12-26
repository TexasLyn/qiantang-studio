import {pipeline} from 'node:stream/promises'
// 所有服务端目标均由站点维护者配置，浏览器不能指定代理地址。
const env=process.env
function refuse(message,status=502){throw Object.assign(Error(message),{status})}
async function post(url,body,key,json=false){
  if(!url)refuse('服务器未配置此服务')
  const headers=key?{Authorization:'Bearer '+key}:{}
  if(json)headers['Content-Type']='application/json'
  try{
    const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(150000),headers,body})
    if(!response.ok)refuse('上游返回 HTTP '+response.status)
    return await response.json()
  }catch(e){if(e.status)throw e;refuse('上游超时或响应不可读，请检查接口')}
}
export async function uploadBatch(files, options, env = process.env, callerSignal) {
  if (!env.LANZOU_UPLOAD_URL) refuse('服务器未配置蓝奏云上传服务')
  const form = new FormData()
  form.append('options', JSON.stringify(options || {}))
  for (const f of files) form.append('file', new Blob([f.bytes]), f.name)
  let response
  const timeoutSignal=AbortSignal.timeout(150000)
  const signal=callerSignal?AbortSignal.any([callerSignal,timeoutSignal]):timeoutSignal
  try {
    response = await fetch(env.LANZOU_UPLOAD_URL, {
      method: 'POST', redirect: 'error', signal,
      headers: env.LANZOU_KEY ? {Authorization: 'Bearer ' + env.LANZOU_KEY} : {},
      body: form,
    })
  } catch {
    refuse('蓝奏云上传超时或服务不可用')
  }
  let data = null
  try { data = await response.json() } catch {}
  if (!response.ok) {
    const message = data && data.error ? String(data.error) : '蓝奏云上传服务返回 HTTP ' + response.status
    refuse(message, [400, 413].includes(response.status) ? response.status : 502)
  }
  if (!Array.isArray(data?.links)) refuse('蓝奏云上传服务返回异常')
  const failures=Array.isArray(data.failures)?data.failures:[]
  const unsharedFiles=Array.isArray(data.unsharedFiles)?data.unsharedFiles:[]
  if (!data.links.length && !failures.length && !unsharedFiles.length) refuse('蓝奏云上传服务返回异常')
  for (const link of data.links) {
    if (!/^https:\/\/[^\s]+$/.test(link?.url || '')) refuse('蓝奏云没有返回分享链接')
    if (!Array.isArray(link.files)) refuse('蓝奏云上传服务返回异常')
  }
  return data
}

export async function gateway(path,body,readFile){
  if(path==='/api/ai'){
    const {messages,provider='magpie',selectedModel}=JSON.parse(body)
    const cfg=resolveProvider(provider)
    if(!cfg)refuse('尚未配置 '+providerLabel(provider))
    const model=await selectModel(cfg,selectedModel)
    const result=await post(buildChatUrl(cfg.baseUrl),
      JSON.stringify({model,messages,temperature:0.15}),cfg.key,true)
    const content=result.choices?.[0]?.message?.content
    if(!content)refuse('模型未返回正文')
    return {content}
  }
  const form=new FormData()
  if(path==='/api/lanzou'){
    const {key,name}=JSON.parse(body)
    form.append('file',new Blob([readFile(key)],{type:'application/pdf'}),name)
    const result=await post(env.LANZOU_UPLOAD_URL,form,env.LANZOU_KEY)
    if(!/^https:\/\/[^\s]+$/.test(result.url))refuse('上传服务没有返回分享链接')
    return {url:result.url,code:String(result.code||'')}
  }
  if(!env.WECHAT_ACCESS_TOKEN)refuse('尚未配置微信图片上传')
  const png=body[0]===137
  form.append('media',new Blob([body],{type:png?'image/png':'image/jpeg'}),png?'image.png':'image.jpg')
  const result=await post('https://api.weixin.qq.com/cgi-bin/media/uploadimg?access_token='+encodeURIComponent(env.WECHAT_ACCESS_TOKEN),form)
  if(!/^https?:\/\//.test(result.url))refuse('微信图片上传失败，错误码 '+(Number(result.errcode)||'未知'))
  return {url:result.url}
}

export const SKILL_SLUGS = [
  'exam-article',
  'exam-analysis',
  'article-layout',
  'brand-review',
  'chemistry-proofreading',
  'wechat-export',
]

const MAX_MESSAGES = 200
const MAX_MESSAGE_BYTES = 300000
const MAX_TOTAL_MESSAGE_BYTES = 1000000
const MAX_TOOL_BYTES = 300000
const MAX_CONTENT_CHARS = 200000

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) &&
    Object.getPrototypeOf(v) === Object.prototype
}

export function resolveProvider(provider, env = process.env) {
  let prefix
  let label
  if (provider === 'newapi') {
    prefix = 'NEW_API'
    label = 'New API'
  } else if (provider === 'magpie') {
    prefix = 'MAGPIE'
    label = 'Magpie'
  } else {
    return null
  }
  const baseUrl = (env[prefix + '_URL'] || '').trim()
  const model = (env[prefix + '_MODEL'] || '').trim()
  const key = (env[prefix + '_KEY'] || '').trim()
  if (!baseUrl) return null
  return {provider, label, baseUrl, model, key}
}

export function providerLabel(provider) {
  return provider === 'newapi' ? 'New API' : 'Magpie'
}

export function isAllowedUpstreamUrl(raw) {
  let u
  try { u = new URL(raw) } catch { return false }
  if (u.username || u.password) return false
  if (u.protocol === 'https:') return true
  if (u.protocol !== 'http:') return false
  const h = u.hostname.toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]'
}

export function buildChatUrl(raw) {
  if (!isAllowedUpstreamUrl(raw)) return null
  let u
  try { u = new URL(raw) } catch { return null }
  u.hash = ''
  u.search = ''
  let p = u.pathname.replace(/\/+$/, '')
  if (!p.endsWith('/chat/completions')) p += '/chat/completions'
  u.pathname = p
  const out = u.toString()
  return isAllowedUpstreamUrl(out) ? out : null
}

export function buildModelsUrl(raw) {
  if (!isAllowedUpstreamUrl(raw)) return null
  let u
  try { u = new URL(raw) } catch { return null }
  u.hash = ''
  u.search = ''
  let p = u.pathname.replace(/\/+$/, '')
  if (p.endsWith('/chat/completions')) p = p.slice(0, -'/chat/completions'.length)
  p = p.replace(/\/+$/, '')
  if (!p.endsWith('/models')) p += '/models'
  u.pathname = p
  const out = u.toString()
  return isAllowedUpstreamUrl(out) ? out : null
}

function byteLen(v) {
  try { return Buffer.byteLength(JSON.stringify(v)) } catch { return Infinity }
}

function validMessageContent(content) {
  if (content === undefined || content === null) return true
  if (typeof content === 'string') return content.length <= MAX_CONTENT_CHARS
  if (Array.isArray(content)) {
    if (content.length > 100) return false
    for (const part of content) {
      if (!isPlainObject(part)) return false
      if (byteLen(part) > MAX_CONTENT_CHARS * 4) return false
    }
    return true
  }
  return false
}

function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) {
    return '消息列表不正确'
  }
  let total = 0
  for (const m of messages) {
    if (!isPlainObject(m)) return '消息格式不正确'
    if (!['user','system','assistant','tool'].includes(m.role)) return '消息角色不正确'
    if (!validMessageContent(m.content)) return '消息内容过长或格式不正确'
    const size = byteLen(m)
    if (!Number.isFinite(size) || size > MAX_MESSAGE_BYTES) return '单条消息过大'
    total += size
    if (total > MAX_TOTAL_MESSAGE_BYTES) return '消息总量过大'
  }
  return null
}

export function validateAgentRequest(body, model) {
  if (!isPlainObject(body)) return {error: '请求格式不正确'}
  const err = validateMessages(body.messages)
  if (err) return {error: err}
  const payload = {model, messages: body.messages}

  if (body.tools !== undefined) {
    if (!Array.isArray(body.tools) || body.tools.length > 128) return {error: '工具定义不正确'}
    for (const t of body.tools) {
      if (!isPlainObject(t)) return {error: '工具定义不正确'}
    }
    if (byteLen(body.tools) > MAX_TOOL_BYTES) return {error: '工具定义过大'}
    payload.tools = body.tools
  }
  if (body.tool_choice !== undefined) {
    if (typeof body.tool_choice === 'string') {
      if (body.tool_choice.length === 0 || body.tool_choice.length > 64) return {error: '工具选择不正确'}
    } else if (isPlainObject(body.tool_choice)) {
      if (byteLen(body.tool_choice) > 16384) return {error: '工具选择过大'}
    } else {
      return {error: '工具选择不正确'}
    }
    payload.tool_choice = body.tool_choice
  }
  if (body.stream !== undefined) {
    if (typeof body.stream !== 'boolean') return {error: 'stream 必须是布尔值'}
    payload.stream = body.stream
  }
  if (body.stream_options !== undefined) {
    if (!isPlainObject(body.stream_options) || byteLen(body.stream_options) > 4096) {
      return {error: 'stream_options 不正确'}
    }
    payload.stream_options = body.stream_options
  }
  if (body.temperature !== undefined) {
    if (typeof body.temperature !== 'number' || !Number.isFinite(body.temperature) ||
        body.temperature < 0 || body.temperature > 2) {
      return {error: 'temperature 必须在 0 到 2 之间'}
    }
    payload.temperature = body.temperature
  }
  if (body.max_tokens !== undefined) {
    if (typeof body.max_tokens !== 'number' || !Number.isInteger(body.max_tokens) ||
        body.max_tokens < 1 || body.max_tokens > 200000) {
      return {error: 'max_tokens 不正确'}
    }
    payload.max_tokens = body.max_tokens
  }
  return {payload}
}

const DISCOVERY_TIMEOUT_MS = 10000
const DISCOVERY_MAX_BYTES = 1024 * 1024
const MODEL_CACHE_TTL_MS = 60000
const MODEL_CACHE_MAX = 8
const MAX_MODEL_OPTIONS = 500
const modelCache = new Map()

function normalizeModelId(item) {
  let id = null
  if (typeof item === 'string') id = item
  else if (isPlainObject(item)) {
    if (typeof item.id === 'string') id = item.id
    else if (typeof item.name === 'string') id = item.name
  }
  if (typeof id !== 'string') return null
  id = id.trim()
  if (!id || id.length > 200 || /[\x00-\x1f\x7f]/.test(id)) return null
  return id
}

function extractModels(parsed) {
  const details=[]
  let list
  if (Array.isArray(parsed)) list = parsed
  else if (isPlainObject(parsed) && Array.isArray(parsed.data)) list = parsed.data
  else if (isPlainObject(parsed) && Array.isArray(parsed.models)) list = parsed.models
  else return null
  const models = []
  const seen = new Set()
  for (const item of list) {
    const id = normalizeModelId(item)
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push(id)
    if(item?.display_name||typeof item?.tool_call==='boolean'){
      details.push({id,name:normalizeModelId(item.display_name)||id,
        tools:typeof item.tool_call==='boolean'?item.tool_call:undefined,
        vision:Array.isArray(item.modalities?.input)?item.modalities.input.includes('image'):undefined,
        reasoning:typeof item.reasoning==='boolean'?item.reasoning:undefined,
        context:Number.isSafeInteger(item.context_window)?item.context_window:undefined,
        maxOutputTokens:Number.isSafeInteger(item.max_output_tokens)?item.max_output_tokens:undefined})
    }
    if (models.length >= MAX_MODEL_OPTIONS) break
  }
  return details.length?{models,details}:{models}
}

async function readLimitedText(response, limit) {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  while (true) {
    const {done, value} = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      try { await reader.cancel() } catch {}
      throw new Error('too large')
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function discoverModels(cfg,refresh=false) {
  const url = buildModelsUrl(cfg.baseUrl)
  if (!url) refuse('上游服务地址不安全')
  const cacheKey = cfg.provider + '\n' + cfg.baseUrl
  const cached = modelCache.get(cacheKey)
  if (!refresh && cached && cached.expires > Date.now()) return cached.catalog
  if (cached) modelCache.delete(cacheKey)

  const headers = {Accept: 'application/json'}
  if (cfg.key) headers.Authorization = 'Bearer ' + cfg.key
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, DISCOVERY_TIMEOUT_MS)
  let models
  try {
    let response
    try {
      response = await fetch(url, {method: 'GET', headers, redirect: 'manual', signal: controller.signal})
    } catch {
      if (timedOut) refuse('上游模型列表请求超时', 504)
      refuse('上游服务暂时不可用')
    }
    if (response.status >= 300 && response.status < 400) {
      try { await response.body?.cancel() } catch {}
      refuse('上游服务返回了不允许的重定向')
    }
    if (response.status < 200 || response.status >= 300) {
      try { await response.body?.cancel() } catch {}
      refuse(`上游模型列表返回错误（${response.status}）`)
    }
    let text
    try {
      text = await readLimitedText(response, DISCOVERY_MAX_BYTES)
    } catch {
      if (timedOut) refuse('上游模型列表请求超时', 504)
      refuse('上游服务返回数据异常')
    }
    let parsed
    try { parsed = JSON.parse(text) } catch { refuse('上游服务返回数据异常') }
    models = extractModels(parsed)
    if (!models) refuse('上游模型列表格式不正确')
  } finally {
    clearTimeout(timer)
  }

  if (modelCache.has(cacheKey)) modelCache.delete(cacheKey)
  else if (modelCache.size >= MODEL_CACHE_MAX) {
    const oldest = modelCache.keys().next().value
    if (oldest !== undefined) modelCache.delete(oldest)
  }
  modelCache.set(cacheKey, {expires: Date.now() + MODEL_CACHE_TTL_MS, catalog: models})
  return models
}

export async function selectModel(cfg, selectedModel) {
  let chosen = ''
  if (selectedModel !== undefined) {
    if (typeof selectedModel !== 'string') refuse('所选模型不正确', 400)
    chosen = selectedModel.trim()
    if (!chosen || chosen.length > 200 || /[\x00-\x1f\x7f]/.test(chosen)) refuse('所选模型不正确', 400)
  }
  if (!chosen) {
    if (cfg.model) return cfg.model
    refuse('请在 AI 设置中选择模型',400)
  }
  if (cfg.model && chosen === cfg.model) return chosen
  const {models} = await discoverModels(cfg)
  if (!models.includes(chosen)) refuse('所选模型不在可用列表中', 400)
  return chosen
}

const UPSTREAM_TIMEOUT_MS=120000, UPSTREAM_TEXT_LIMIT=5*1024*1024
export async function handleAgent(res, body, send) {
  const sendError=(_,status,error)=>send({error},status)
  if(!isPlainObject(body))return sendError(res,400,'请求格式不正确')
  const provider = body.provider === undefined ? 'magpie' : body.provider
  if (provider !== 'magpie' && provider !== 'newapi') {
    return sendError(res, 400, '不支持的模型服务')
  }
  const cfg = resolveProvider(provider, process.env)
  if (!cfg) return sendError(res, 502, '尚未配置 ' + providerLabel(provider))
  const checked = validateAgentRequest(body, cfg.model)
  if (checked.error) return sendError(res, 400, checked.error)
  const payload = checked.payload
  const upstreamUrl = buildChatUrl(cfg.baseUrl)
  if (!upstreamUrl) return sendError(res, 502, '上游服务地址不安全')
  try {
    payload.model = await selectModel(cfg, body.selectedModel)
  } catch (e) {
    return sendError(res, e.status || 502, e.message || '模型选择失败')
  }

  const controller = new AbortController()
  let timedOut = false
  let clientClosed = false
  let finished = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, UPSTREAM_TIMEOUT_MS)

  const cleanup = () => {
    clearTimeout(timer)
    finished = true
  }
  res.on('close', () => {
    if (!finished && !res.writableEnded) {
      clientClosed = true
      controller.abort()
    }
  })

  let upstream
  try {
    upstream = await fetch(upstreamUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.key?{Authorization:'Bearer '+cfg.key}:{}),
        'Accept': payload.stream ? 'text/event-stream, application/json' : 'application/json',
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: controller.signal,
    })
  } catch {
    cleanup()
    if (clientClosed) return
    if (timedOut) return sendError(res, 504, '上游服务响应超时')
    return sendError(res, 502, '上游服务暂时不可用')
  }

  const status = upstream.status
  if (status >= 300 && status < 400) {
    try { await upstream.body?.cancel() } catch {}
    cleanup()
    if (clientClosed) return
    return sendError(res, 502, '上游服务返回了不允许的重定向')
  }
  if (status < 200 || status >= 300) {
    try { await upstream.body?.cancel() } catch {}
    cleanup()
    if (clientClosed) return
    return sendError(res, 502, `上游服务返回错误（${status}）`)
  }

  const ct = String(upstream.headers.get('content-type') || '').toLowerCase()
  if (payload.stream === true && ct.includes('text/event-stream')) {
    if (clientClosed) {
      cleanup()
      try { await upstream.body?.cancel() } catch {}
      return
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    if (typeof res.flushHeaders === 'function') res.flushHeaders()
    if (!upstream.body) {
      cleanup()
      if (!res.writableEnded) res.end()
      return
    }
    try {
      await pipeline(upstream.body,res,{signal:controller.signal})
    } catch {
      if(!res.writableEnded)res.destroy()
    } finally {cleanup()}
    return
  }
  let text = ''
  try {
    if (upstream.body) {
      const reader = upstream.body.getReader()
      const chunks = []
      let total = 0
      while (true) {
        const {done, value} = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > UPSTREAM_TEXT_LIMIT) throw new Error('too large')
        chunks.push(Buffer.from(value))
      }
      text = Buffer.concat(chunks).toString('utf8')
    }
  } catch {
    cleanup()
    if (clientClosed) return
    if (timedOut) return sendError(res, 504, '上游服务响应超时')
    return sendError(res, 502, '上游服务返回数据异常')
  }
  cleanup()
  if (clientClosed) return
  let parsed
  try { parsed = JSON.parse(text) } catch {
    return sendError(res, 502, '上游服务返回数据异常')
  }
  if(parsed?.error)return sendError(res,502,'模型服务返回错误')
  return send(parsed)
}
