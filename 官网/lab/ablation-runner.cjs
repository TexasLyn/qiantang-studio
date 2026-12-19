const fs = require('node:fs')
const path = require('node:path')
const run = require('../tests/harness.cjs')
const { probeRenderAndExport } = require('./render-export-probe.cjs')

const MAGPIE_URL = 'http://127.0.0.1:3425/v1'
const MAGPIE_MODEL = 'qoder-cn/dfmodel'
const ALL_VARIANTS = ['minimal', 'skill', 'rules', 'protocol', 'ui', 'var_no_rules', 'var_no_context', 'var_all_tools']
const LAYER_KEYS = ['invariants', 'structure', 'intent', 'chemistry', 'composition', 'render', 'export', 'interaction', 'efficiency']

let cachedCorePrompt = null
let qualityModPromise = null

function extractCorePrompt() {
  if (cachedCorePrompt !== null) return cachedCorePrompt
  const src = fs.readFileSync(path.join(__dirname, '..', 'admin', 'agent.js'), 'utf8')
  const match = src.match(/const CORE_SYSTEM_PROMPT = (`(?:\\[\s\S]|[^`\\])*`);/)
  if (!match) throw new Error('无法从 admin/agent.js 截取 CORE_SYSTEM_PROMPT')
  cachedCorePrompt = match[1].slice(1, -1).replaceAll('\\\\', '\\')
  return cachedCorePrompt
}

function loadQualityMod() {
  if (!qualityModPromise) qualityModPromise = import('./quality-eval.js')
  return qualityModPromise
}

function errorMessage(err) {
  if (!err) return 'unknown error'
  if (typeof err === 'string') return err
  return err.message ? String(err.message) : String(err)
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/* -------------------------------------------------------------------------- */
/* Browser-side Pi execution for minimal / skill / rules / protocol variants   */
/* -------------------------------------------------------------------------- */

async function pagePiRun({ taskSeed, variant, prompt, corePrompt, sessionId }) {
  const MINIMAL_TOOLS = new Set(['get_document', 'update_meta', 'insert_block', 'update_block'])
  const MAX_STEPS = 28
  const modelMod = await import('/admin/model.js')
  const toolsMod = await import('/admin/tools.js')
  const piMod = await import('/admin/pi-adapter.js')
  const permMod = await import('/admin/permissions.js')
  const cmMod = await import('/admin/context-manager.js')
  const clone = v => JSON.parse(JSON.stringify(v))

  const base = modelMod.fresh(taskSeed.initialExam === true)
  base.exam = taskSeed.initialExam === true
  if (taskSeed.seedMeta && typeof taskSeed.seedMeta === 'object') {
    base.meta = { ...(base.meta || {}), ...clone(taskSeed.seedMeta) }
  }
  if (Array.isArray(taskSeed.seedBlocks)) base.blocks = clone(taskSeed.seedBlocks)
  if (typeof taskSeed.seedLink === 'string' && taskSeed.seedLink) base.link = taskSeed.seedLink
  if (typeof taskSeed.seedCode === 'string' && taskSeed.seedCode) base.code = taskSeed.seedCode
  const realKey = typeof taskSeed.realMediaKey === 'string' ? taskSeed.realMediaKey : ''
  if (realKey && Array.isArray(base.blocks)) {
    for (const block of base.blocks) {
      if (!block || block.type !== 'gallery' || !Array.isArray(block.items)) continue
      block.items = block.items.map(item => {
        if (!item || typeof item !== 'object') return item
        if (typeof item.key === 'string' && /^synthetic-/.test(item.key)) return { ...item, key: realKey }
        if (!item.key) return { ...item, key: realKey }
        return item
      })
    }
  }

  const apiGet = async url => {
    const res = await fetch(url, { headers: { 'X-Studio': '1' } })
    const data = await res.json()
    if (!res.ok) throw new Error(data && data.error ? data.error : '请求失败：' + res.status)
    return data
  }
  const loadSkill = async id => (await apiGet('/api/skills/' + encodeURIComponent(id))).content

  const version = 0
  const mode = permMod.DEFAULT_PERMISSION_MODE
  const ctrl = new AbortController()
  const assertCurrent = () => ctrl.signal.throwIfAborted()

  const DYNAMIC_TOOL_VARIANTS = new Set(['protocol', 'var_no_rules', 'var_no_context'])
  const CONTEXT_VARIANTS = new Set(['protocol', 'var_no_rules', 'var_no_context', 'var_all_tools'])
  const CORE_VARIANTS = new Set(['rules', 'protocol', 'var_no_context', 'var_all_tools'])

  let skillText = ''
  let skillCatalog = []
  if (CONTEXT_VARIANTS.has(variant)) {
    try {
      const res = await apiGet('/api/skills')
      skillCatalog = Array.isArray(res && res.skills) ? res.skills : []
    } catch {}
  }
  if (variant === 'skill') skillText = await loadSkill('article-layout')

  let activeTools
  let dormantGroups = []
  if (variant === 'var_all_tools') {
    activeTools = toolsMod.tools
  } else if (DYNAMIC_TOOL_VARIANTS.has(variant)) {
    const selected = toolsMod.selectInitialTools({ doc: base, materials: [], attachedFile: null })
    activeTools = selected.activeTools
    dormantGroups = selected.dormantGroups
  } else {
    activeTools = toolsMod.tools.filter(t => MINIMAL_TOOLS.has(t.function.name))
  }

  let system = ''
  if (variant === 'skill') {
    system = '【用户显式指定的技能规范】\n' + skillText
  } else if (variant === 'rules' || variant === 'var_no_context') {
    system = corePrompt
  } else if (CONTEXT_VARIANTS.has(variant)) {
    const context = {
      title: (base.meta && base.meta.title) || '',
      exam: base.exam,
      permissionMode: mode,
      visionEnabled: false,
      selection: null,
      version,
      outline: toolsMod.outline(base),
      attachment: null,
      references: { materials: [], blocks: [] },
      resources: { total: 0, items: [] },
      skills: skillCatalog,
      ...(dormantGroups.length ? { dormantToolGroups: dormantGroups } : {})
    }
    const contextText = '【当前上下文】\n' + JSON.stringify(context)
    system = CORE_VARIANTS.has(variant) ? [corePrompt, contextText].join('\n\n') : contextText
  }

  const session = toolsMod.createSession({
    base,
    version,
    selection: null,
    file: null,
    draftId: '',
    threadId: '',
    loadSkill,
    assertCurrent,
    preAuthorized: true,
    getPermissionMode: mode ? () => mode : undefined,
    requestInteraction: async () => ({ status: 'cancelled', values: null, reason: '消融实验未启用交互审批' })
  })

  const gateway = permMod.createPermissionGateway({
    getMode: () => mode,
    requestApproval: async () => ({ approved: false, reason: '消融实验未开放高风险操作审批', abort: false })
  })

  const contextState = cmMod.createDomainContextState({
    originalGoal: prompt,
    docVersion: version,
    blockCount: (base.blocks && base.blocks.length) || 0,
    initialSkill: null,
    initialRefs: []
  })

  const toolStates = []
  const rawEventCounts = {}
  let usage = null
  let peakContext = 0

  const noteUsage = u => {
    if (!u || typeof u !== 'object') return
    let found = false
    for (const v of [u.peakContext, u.contextTokens, u.promptTokens, u.inputTokens, u.input, u.prompt]) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        found = true
        if (v > peakContext) peakContext = v
      }
    }
    if (!found) {
      for (const v of [u.totalTokens, u.total]) {
        if (typeof v === 'number' && Number.isFinite(v) && v > peakContext) peakContext = v
      }
    }
  }

  const onEvent = ev => {
    if (!ev || typeof ev.type !== 'string') return
    rawEventCounts[ev.type] = (rawEventCounts[ev.type] || 0) + 1
    if (ev.usage) {
      usage = ev.usage
      noteUsage(ev.usage)
    }
    if (ev.data && ev.data.usage) noteUsage(ev.data.usage)
    if (ev.type === 'call' || ev.type === 'tool.call') {
      toolStates.push({ callId: ev.callId || ev.id || '', name: ev.name || ev.tool || '', status: 'running' })
    } else if (ev.type === 'result' || ev.type === 'tool.result') {
      const resultObj = ev.result !== undefined ? ev.result : (ev.data !== undefined ? ev.data : ev)
      const step = (ev.callId && toolStates.find(s => s.callId === ev.callId)) ||
        [...toolStates].reverse().find(s => (s.name === (ev.name || ev.tool) || !ev.name) && s.status === 'running')
      if (step) {
        step.status = resultObj && resultObj.denied ? 'denied' : (resultObj && resultObj.error ? 'error' : 'ok')
      }
    } else if (ev.type === 'usage') {
      if (ev.usage) {
        usage = ev.usage
        noteUsage(ev.usage)
      }
    } else if (ev.type === 'context') {
      noteUsage(ev.usage || (ev.data && ev.data.usage) || ev)
    }
  }

  const messages = system
    ? [{ role: 'system', content: system }, { role: 'user', content: prompt }]
    : [{ role: 'user', content: prompt }]

  const started = Date.now()
  let status = 'completed'
  let error = null
  let result = null
  try {
    result = await piMod.runPiAgent({
      messages,
      tools: activeTools,
      execute: async (name, args, signal, ctx) => {
        const out = await session.execute(name, args, signal, ctx)
        try {
          contextState.updateDocSnapshot?.({
            version,
            blockCount: (session.doc && session.doc.blocks && session.doc.blocks.length) || 0,
            changeCount: typeof session.diff === 'function' ? session.diff().length : 0
          })
        } catch {}
        return out
      },
      sessionConfig: {
        provider: 'magpie',
        url: 'http://127.0.0.1:3425/v1',
        model: 'qoder-cn/dfmodel',
        selectedModel: 'qoder-cn/dfmodel',
        budget: 128000,
        vision: false,
        capabilities: { context: 128000 }
      },
      contextState,
      sessionId: sessionId || ('ablate-' + variant),
      signal: ctrl.signal,
      onEvent,
      isReadOnly: name => toolsMod.READ_ONLY_TOOLS.has(name),
      contextWindow: 128000,
      maxTokens: 128000,
      maxSteps: MAX_STEPS,
      timeoutMs: 360000,
      beforeToolCall: async ({ toolCall }) => {
        assertCurrent()
        if (!toolsMod.MUTATING_TOOLS.has(toolCall.name)) return undefined
        const args = toolCall.arguments || {}
        const edits = toolCall.name === 'batch_edit'
          ? (Array.isArray(args.edits) ? args.edits : [])
          : [{ name: toolCall.name, args }]
        const auth = await gateway.authorize(edits, session.doc)
        assertCurrent()
        if (!auth.approved) return { block: true, reason: auth.reason, terminate: !!auth.abort }
        return undefined
      }
    })
    if (result && result.usage) {
      usage = result.usage
      noteUsage(result.usage)
    }
  } catch (err) {
    status = ctrl.signal.aborted ? 'aborted' : 'error'
    error = err && (err.stack || err.message) ? String(err.stack || err.message) : String(err)
  }
  const ms = Date.now() - started
  const errorText = error ? error.slice(0, 1000) : null

  for (const step of toolStates) {
    if (step.status === 'running') step.status = status === 'aborted' ? 'aborted' : 'error'
  }
  const invalidToolCalls = toolStates.filter(
    s => s.status === 'error' || s.status === 'denied' || s.status === 'aborted' || s.status === 'failed'
  ).length

  const pickCount = (...keys) => {
    for (const key of keys) if (Number.isFinite(rawEventCounts[key])) return rawEventCounts[key]
    return undefined
  }
  const countsByType = {
    'tool.call': pickCount('call', 'tool.call') ?? toolStates.length,
    'tool.result': pickCount('result', 'tool.result') ?? toolStates.filter(s => s.status !== 'running').length
  }
  const contextEvents = pickCount('context')
  const usageEvents = pickCount('usage')
  if (contextEvents !== undefined) countsByType.context = contextEvents
  if (usageEvents !== undefined) countsByType.usage = usageEvents

  const rawTrace = result && result.trace && typeof result.trace === 'object' ? result.trace : null
  let trace
  if (rawTrace) {
    trace = {
      error: rawTrace.error ?? errorText,
      droppedEvents: typeof rawTrace.droppedEvents === 'number'
        ? rawTrace.droppedEvents
        : (typeof result?.droppedEvents === 'number' ? result.droppedEvents : 0),
      lastEvent: rawTrace.lastEvent && typeof rawTrace.lastEvent === 'object'
        ? rawTrace.lastEvent
        : { type: status === 'completed' ? 'run.end' : status === 'aborted' ? 'run.abort' : 'run.error' },
      countsByType: rawTrace.countsByType && typeof rawTrace.countsByType === 'object' ? rawTrace.countsByType : countsByType,
      durationMs: ms
    }
    if (typeof rawTrace.approvals === 'number') trace.approvals = rawTrace.approvals
  } else {
    trace = {
      error: errorText,
      droppedEvents: typeof result?.droppedEvents === 'number' ? result.droppedEvents : 0,
      lastEvent: { type: status === 'completed' ? 'run.end' : status === 'aborted' ? 'run.abort' : 'run.error' },
      countsByType,
      durationMs: ms
    }
  }

  const turn = {
    status,
    changeState: status === 'completed' ? 'applied' : 'failed',
    error: errorText,
    usage: usage || null,
    approvals: 0,
    steps: toolStates.map(s => ({ name: s.name, status: s.status })),
    durationMs: ms
  }

  return {
    doc: session.doc,
    status,
    error: errorText,
    usage: usage || null,
    tools: toolStates,
    trace,
    turn,
    ms,
    peakContext,
    toolCalls: toolStates.length,
    invalidToolCalls
  }
}

/* -------------------------------------------------------------------------- */
/* Browser-side helpers for UI seeding / fetching                              */
/* -------------------------------------------------------------------------- */

async function pageBuildSeedDoc(seed) {
  const modelMod = await import('/admin/model.js')
  const clone = v => JSON.parse(JSON.stringify(v))
  const doc = modelMod.fresh(seed.initialExam === true)
  doc.exam = seed.initialExam === true
  if (seed.seedMeta && typeof seed.seedMeta === 'object') {
    doc.meta = { ...(doc.meta || {}), ...clone(seed.seedMeta) }
  }
  if (Array.isArray(seed.seedBlocks)) doc.blocks = clone(seed.seedBlocks)
  if (typeof seed.seedLink === 'string' && seed.seedLink) doc.link = seed.seedLink
  if (typeof seed.seedCode === 'string' && seed.seedCode) doc.code = seed.seedCode
  const realKey = typeof seed.realMediaKey === 'string' ? seed.realMediaKey : ''
  if (realKey && Array.isArray(doc.blocks)) {
    for (const block of doc.blocks) {
      if (!block || block.type !== 'gallery' || !Array.isArray(block.items)) continue
      block.items = block.items.map(item => {
        if (!item || typeof item !== 'object') return item
        if (typeof item.key === 'string' && /^synthetic-/.test(item.key)) return { ...item, key: realKey }
        if (!item.key) return { ...item, key: realKey }
        return item
      })
    }
  }
  return doc
}

function taskNeedsRealMedia(task) {
  if (!task) return false
  if (task.needsRealExamMedia === true) return true
  const blocks = Array.isArray(task.seedBlocks) ? task.seedBlocks : []
  return blocks.some(block => block && block.type === 'gallery' && Array.isArray(block.items) &&
    block.items.some(item => item && typeof item.key === 'string' && /^synthetic-/.test(item.key)))
}

async function uploadRealMediaKey(page) {
  const key = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 64
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, 64, 64)
    ctx.fillStyle = '#1f6feb'
    ctx.fillRect(8, 8, 48, 48)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('无法生成 PNG 图像')
    const res = await fetch('/api/media', {
      method: 'POST',
      headers: { 'X-Studio': '1', 'Content-Type': 'image/png' },
      body: blob
    })
    let data = null
    try { data = await res.json() } catch {}
    if (!res.ok || !data || typeof data.key !== 'string') {
      throw new Error('上传测试 PNG 失败：' + ((data && data.error) || res.status))
    }
    return data.key
  })
  if (typeof key !== 'string' || !/^[a-f0-9]{64}\.png$/.test(key)) throw new Error('媒体上传返回无效 key：' + key)
  return key
}

async function fetchLatestThreadAndDoc() {
  const get = async url => {
    const res = await fetch(url, { headers: { 'X-Studio': '1' } })
    const data = await res.json()
    if (!res.ok) throw new Error(data && data.error ? data.error : '请求失败：' + res.status)
    return data
  }
  const listRes = await get('/api/threads')
  const threads = Array.isArray(listRes && listRes.threads)
    ? listRes.threads
    : (Array.isArray(listRes) ? listRes : [])
  if (!threads.length) return null
  const first = threads[0]
  const threadId = first && (first.id || first.threadId)
  let thread = first
  if (threadId) {
    const got = await get('/api/threads/' + encodeURIComponent(threadId))
    if (got && got.thread) thread = got.thread
    else if (got && got.id) thread = got
  }
  const draftId = (thread && thread.draftId) || (first && first.draftId)
  let doc = null
  if (draftId) {
    const got = await get('/api/draft/' + encodeURIComponent(draftId))
    doc = (got && got.doc) || (got && got.draft && got.draft.doc) || (got && Array.isArray(got.blocks) ? got : null)
  }
  const items = thread && Array.isArray(thread.items) ? thread.items : []
  return { doc, turn: items.length ? items[items.length - 1] : null }
}

async function pageApiCall(page, method, url, body) {
  return page.evaluate(async ({ method, url, body }) => {
    const headers = { 'X-Studio': '1' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
    let data = null
    try {
      data = await res.json()
    } catch {}
    return { ok: res.ok, status: res.status, data }
  }, { method, url, body })
}

function collectIdCandidates(value, out, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 5) return
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 20)) collectIdCandidates(item, out, depth + 1)
    return
  }
  for (const key of ['draftId', 'draft_id']) {
    const v = value[key]
    if ((typeof v === 'string' || typeof v === 'number') && String(v).trim()) out.push(String(v).trim())
  }
  if ((typeof value.id === 'string' || typeof value.id === 'number') && String(value.id).trim()) {
    const looksLikeBlock = typeof value.type === 'string' && !('doc' in value) && !('blocks' in value) && !('thread' in value)
    if (!looksLikeBlock) out.push(String(value.id).trim())
  }
  for (const key of ['draft', 'drafts', 'result', 'data', 'item', 'items', 'thread']) {
    if (value[key] && typeof value[key] === 'object') collectIdCandidates(value[key], out, depth + 1)
  }
}

function findDocInResponse(data) {
  if (!data || typeof data !== 'object') return null
  if (data.doc && typeof data.doc === 'object') return data.doc
  if (data.draft && data.draft.doc && typeof data.draft.doc === 'object') return data.draft.doc
  if (data.data && data.data.doc && typeof data.data.doc === 'object') return data.data.doc
  if (Array.isArray(data.blocks)) return data
  return null
}

function docMatches(actual, expected) {
  if (!actual || !expected || typeof actual !== 'object' || typeof expected !== 'object') return false
  if (!Array.isArray(actual.blocks) || !Array.isArray(expected.blocks)) return false
  if (actual.blocks.length !== expected.blocks.length) return false
  if (actual.exam !== expected.exam) return false
  const at = actual.meta && actual.meta.title != null ? String(actual.meta.title) : ''
  const et = expected.meta && expected.meta.title != null ? String(expected.meta.title) : ''
  if (at !== et) return false
  const signature = doc => doc.blocks.slice(0, 4).map(b => {
    if (!b || typeof b !== 'object') return ''
    return [b.id, b.type, b.role, b.text, b.body].map(v => v == null ? '' : String(v)).join('|')
  }).join(';')
  return signature(actual) === signature(expected)
}

async function reloadStudio(page) {
  const url = page.url()
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(async () => {
    if (url) await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
  })
  await page.locator('#agent-prompt, [data-a="new"]').first().waitFor({ state: 'attached', timeout: 30000 }).catch(() => {})
  await page.waitForTimeout(200)
}

async function seedUiDraft(page, task, seedDoc) {
  const act = a => page.locator('[data-a="' + a + '"]:visible').first().click()
  const captured = []
  const pending = []
  const onResponse = r => {
    try {
      const u = new URL(r.url())
      if (!/^\/api\/drafts?(?:\/|$)/.test(u.pathname)) return
      if (!['POST', 'PUT', 'PATCH'].includes(r.request().method())) return
      pending.push((async () => {
        let body = null
        try { body = await r.json() } catch {}
        captured.push({ path: u.pathname, method: r.request().method(), status: r.status(), body })
      })().catch(() => {}))
    } catch {}
  }
  page.on('response', onResponse)
  try {
    await act('new')
    await act(task.initialExam === true ? 'exam' : 'free')
    await page.waitForTimeout(400)
    await Promise.all(pending)
  } finally {
    try { page.off('response', onResponse) } catch {}
  }

  const candidates = []
  const pushCandidate = v => {
    const s = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''
    if (s && s.length <= 128 && !candidates.includes(s)) candidates.push(s)
  }
  for (const item of captured.slice().reverse()) collectIdCandidates(item.body, candidates)
  try {
    const u = new URL(page.url())
    for (const [, v] of u.searchParams) pushCandidate(v)
    const hash = u.hash.replace(/^#\/?/, '')
    const hm = hash.match(/^(?:draft[=/])?([A-Za-z0-9_-]{3,})/)
    if (hm) pushCandidate(hm[1])
  } catch {}
  try {
    const stored = await page.evaluate(() => {
      const vals = []
      for (const store of [localStorage, sessionStorage]) {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i) || ''
          const v = store.getItem(k)
          if (typeof v !== 'string') continue
          if (/draft|current|active/i.test(k) || (v.length < 160 && !/[{}]/.test(v))) vals.push(v)
          const m = v.match(/"(?:id|draftId|draft_id)"\s*:\s*"([^"]+)"/)
          if (m) vals.push(m[1])
        }
      }
      return vals
    }).catch(() => [])
    for (const v of stored || []) {
      const s = String(v || '').trim()
      if (/^[A-Za-z0-9_-]{1,128}$/.test(s)) pushCandidate(s)
    }
  } catch {}

  const uniqueCandidates = []
  for (const id of candidates) if (!uniqueCandidates.includes(id)) uniqueCandidates.push(id)

  const stateRes = await pageApiCall(page, 'GET', '/api/state').catch(() => null)
  const stateDrafts = Array.isArray(stateRes?.data?.drafts) ? stateRes.data.drafts : []
  let draftId = stateDrafts[0]?.id || null
  let currentRev = Number.isInteger(stateDrafts[0]?.rev) ? stateDrafts[0].rev : 1
  let currentDoc = null
  if (draftId) {
    const got = await pageApiCall(page, 'GET', '/api/draft/' + encodeURIComponent(draftId)).catch(() => null)
    if (got && got.ok) {
      currentDoc = findDocInResponse(got.data)
      if (Number.isInteger(got.data?.rev)) currentRev = got.data.rev
    }
  }
  if (!draftId) {
    for (const id of uniqueCandidates) {
      const got = await pageApiCall(page, 'GET', '/api/draft/' + encodeURIComponent(id)).catch(() => null)
      if (got && got.ok) {
        const doc = findDocInResponse(got.data)
        if (doc) {
          draftId = id
          currentDoc = doc
          if (Number.isInteger(got.data?.rev)) currentRev = got.data.rev
          break
        }
      }
    }
  }
  if (!draftId) throw new Error('无法在临时服务端创建或定位种子稿件（/api/draft）')

  if (docMatches(currentDoc, seedDoc)) {
    await reloadStudio(page)
    return { draftId, updated: true, createdByUi: true }
  }

  const attempts = [
    ['PUT', '/api/draft/' + encodeURIComponent(draftId), { rev: currentRev, doc: seedDoc }],
    ['PUT', '/api/draft/' + encodeURIComponent(draftId), { doc: seedDoc }]
  ]
  let updated = false
  let lastError = ''
  for (const [method, url, body] of attempts) {
    const res = await pageApiCall(page, method, url, body).catch(err => ({ ok: false, status: 0, data: { error: errorMessage(err) } }))
    if (!res || !res.ok) {
      lastError = res && res.data && res.data.error ? String(res.data.error) : `HTTP ${res ? res.status : 'ERR'}`
      continue
    }
    const got = await pageApiCall(page, 'GET', '/api/draft/' + encodeURIComponent(draftId)).catch(() => null)
    const doc = got && got.ok ? findDocInResponse(got.data) : null
    if (docMatches(doc, seedDoc)) {
      updated = true
      break
    }
    lastError = '写入后校验不一致'
  }
  if (!updated) throw new Error('种子稿件写入失败：' + (lastError || 'unknown'))
  await reloadStudio(page)
  return { draftId, updated: true, createdByUi: true }
}

/* -------------------------------------------------------------------------- */
/* Harness execution                                                           */
/* -------------------------------------------------------------------------- */

async function executePiSample(ctx, task, variant, meta) {
  const page = ctx.p
  const corePrompt = ['rules', 'protocol', 'var_no_context', 'var_all_tools'].includes(variant) ? extractCorePrompt() : ''
  const agentStart = Date.now()
  const realMediaKey = taskNeedsRealMedia(task) ? await uploadRealMediaKey(page) : ''
  const res = await page.evaluate(pagePiRun, {
    taskSeed: {
      initialExam: task.initialExam === true,
      seedMeta: task.seedMeta || null,
      seedBlocks: task.seedBlocks || null,
      seedLink: task.seedLink || null,
      seedCode: task.seedCode || null,
      realMediaKey: realMediaKey || null
    },
    variant,
    prompt: task.prompt,
    corePrompt,
    sessionId: `ablate-${variant}-${task.id}-${meta.trial}`
  })
  const ms = res && Number.isFinite(res.ms) ? res.ms : Date.now() - agentStart

  const probeStart = Date.now()
  let renderMetrics = null
  let exportMetrics = null
  let probeError = null
  try {
    const probe = await probeRenderAndExport(page, res ? res.doc : null)
    renderMetrics = probe.renderMetrics
    exportMetrics = probe.exportMetrics
    const errors = [probe.renderError, probe.exportError, probe.screenshotError].filter(Boolean)
    if (errors.length) probeError = errors.join('; ')
  } catch (err) {
    probeError = errorMessage(err)
  }
  const probeMs = Date.now() - probeStart
  return {
    ...res,
    ms,
    renderMetrics,
    exportMetrics,
    probeError,
    probeMs
  }
}

async function executeUiSample(ctx, task) {
  const page = ctx.p
  const temp = ctx.temp
  const realMediaKey = taskNeedsRealMedia(task) ? await uploadRealMediaKey(page) : ''
  const seedDoc = await page.evaluate(pageBuildSeedDoc, {
    initialExam: task.initialExam === true,
    seedMeta: task.seedMeta || null,
    seedBlocks: task.seedBlocks || null,
    seedLink: task.seedLink || null,
    seedCode: task.seedCode || null,
    realMediaKey: realMediaKey || null
  })
  const seedInfo = await seedUiDraft(page, task, seedDoc)

  const act = a => page.locator('[data-a="' + a + '"]:visible').first().click()
  await act('ai')
  await act('settings')
  await page.fill('#modelSearch', MAGPIE_MODEL)
  await page.locator('#modelList [data-v="' + MAGPIE_MODEL + '"]').click()
  await act('set')

  let approvals = 0
  let rejections = 0
  const onResponse = r => {
    try {
      if (!r.url().includes('/api/threads/') || r.request().method() !== 'PUT') return
      ;(async () => {
        const box = page.locator('.ag-approval:visible').first()
        if (!(await box.isVisible().catch(() => false))) return
        const label = await box.innerText().catch(() => '')
        const ok = task.allowApprove === true && /自由图文|转换/.test(label)
        if (ok) approvals++
        else rejections++
        await box.locator('[data-a="' + (ok ? 'agentApprove' : 'agentReject') + '"]').click({ timeout: 1500 }).catch(() => {})
      })().catch(() => {})
    } catch {}
  }
  page.on('response', onResponse)

  const expectedInteraction = task.allowApprove === true || !!(task.expect && task.expect.interaction)
  const interactions = []
  let watcherStopped = false
  let interactionSeenAt = null
  const interactionWatch = (async () => {
    while (!watcherStopped) {
      await sleep(500)
      if (watcherStopped) break
      const form = page.locator('.ag-interaction:visible').first()
      const visible = await form.isVisible().catch(() => false)
      if (!visible) {
        interactionSeenAt = null
        continue
      }
      if (interactionSeenAt === null) {
        interactionSeenAt = Date.now()
        interactions.push({
          type: 'interaction-form',
          at: new Date(interactionSeenAt).toISOString(),
          expected: expectedInteraction,
          autoCancelled: false
        })
      }
      if (!expectedInteraction && Date.now() - interactionSeenAt >= 3000) {
        const entry = interactions[interactions.length - 1]
        if (entry && !entry.autoCancelled) {
          let clicked = false
          for (const sel of ['[data-a="interactionCancel"]', '[data-a="cancelInteraction"]', '[data-a="cancel"]', '[data-a="interactionClose"]', 'button:has-text("取消")', 'button:has-text("关闭")']) {
            try {
              const btn = form.locator(sel).first()
              if (await btn.isVisible().catch(() => false)) {
                await btn.click({ timeout: 1500 })
                clicked = true
                break
              }
            } catch {}
          }
          entry.autoCancelled = clicked
          entry.autoCancelAt = new Date().toISOString()
          interactionSeenAt = null
        }
      }
    }
  })().catch(() => {})

  const start = Date.now()
  let error = null
  try {
    const timeoutMs = Math.max(240000, Number(task.budget && task.budget.ms ? task.budget.ms : 0) + 60000)
    const done = page.waitForResponse(r => {
      try {
        if (!r.url().includes('/api/threads/') || r.request().method() !== 'PUT' || !r.ok()) return false
        const body = r.request().postDataJSON()
        return !!(body && body.thread && Array.isArray(body.thread.items) &&
          body.thread.items.length && body.thread.items[body.thread.items.length - 1].finishedAt)
      } catch {
        return false
      }
    }, { timeout: timeoutMs })
    await page.fill('#agent-prompt', task.prompt)
    await act('agentSend')
    await done
  } catch (err) {
    error = errorMessage(err)
  }
  watcherStopped = true
  await interactionWatch
  await sleep(200)
  try { page.off('response', onResponse) } catch {}
  const ms = Date.now() - start

  let fetched = null
  let fetchError = null
  try {
    fetched = await page.evaluate(fetchLatestThreadAndDoc)
  } catch (err) {
    fetchError = errorMessage(err)
  }

  let finalDoc = (fetched && fetched.doc) || seedDoc
  let turn = (fetched && fetched.turn) || null
  if (turn && typeof turn === 'object') {
    turn = { ...turn, approvals: Math.max(Number(turn.approvals) || 0, approvals) }
  }

  let trace = null
  let traceError = null
  if (turn && turn.id && temp) {
    const traceFile = path.join(temp, 'traces', turn.id + '.json')
    try {
      for (let i = 0; i < 40 && !fs.existsSync(traceFile); i++) await sleep(50)
      if (fs.existsSync(traceFile)) trace = JSON.parse(fs.readFileSync(traceFile, 'utf8'))
      else traceError = 'trace file missing: ' + traceFile
    } catch (err) {
      traceError = errorMessage(err)
    }
  } else {
    traceError = 'trace unavailable'
  }

  const probeStart = Date.now()
  let renderMetrics = null
  let exportMetrics = null
  let probeError = null
  try {
    const probe = await probeRenderAndExport(page, finalDoc)
    renderMetrics = probe.renderMetrics
    exportMetrics = probe.exportMetrics
    const errors = [probe.renderError, probe.exportError, probe.screenshotError].filter(Boolean)
    if (errors.length) probeError = errors.join('; ')
  } catch (err) {
    probeError = errorMessage(err)
  }
  const probeMs = Date.now() - probeStart

  const turnError = turn && typeof turn === 'object' && turn.error ? String(turn.error) : null
  const combinedError = error || fetchError || turnError || null
  return {
    doc: finalDoc,
    turn,
    trace,
    traceError,
    tools: turn && Array.isArray(turn.steps) ? turn.steps : null,
    usage: turn && turn.usage ? turn.usage : null,
    status: combinedError ? 'error' : (turn && turn.status ? turn.status : 'completed'),
    error: combinedError,
    approvals,
    rejections,
    interactions,
    seedDraftId: seedInfo ? seedInfo.draftId : null,
    ms,
    renderMetrics,
    exportMetrics,
    probeError,
    probeMs
  }
}

/* -------------------------------------------------------------------------- */
/* Metrics + evaluation                                                        */
/* -------------------------------------------------------------------------- */

function extractUsage(usage) {
  if (!usage || typeof usage !== 'object') return { tokens: 0, nonCachedTokens: 0 }
  let input = num(usage.input) ?? num(usage.inputTokens) ?? num(usage.promptTokens) ??
    num(usage.prompt) ?? num(usage.input_tokens)
  let output = num(usage.output) ?? num(usage.outputTokens) ?? num(usage.completionTokens) ??
    num(usage.completion) ?? num(usage.output_tokens)
  let total = num(usage.total_tokens) ?? num(usage.total) ?? num(usage.totalTokens)
  if (total === undefined && (input !== undefined || output !== undefined)) total = (input || 0) + (output || 0)
  if (total === undefined) total = 0
  const cached = num(usage.cache_read_tokens) ?? num(usage.cached) ?? num(usage.cachedTokens) ?? num(usage.cached_tokens) ??
    num(usage.cacheRead) ?? num(usage.cache_read) ?? num(usage.cache_read_input_tokens) ??
    num(usage.prompt_cache_hit_tokens) ?? num(usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) ??
    num(usage.input_tokens_details && usage.input_tokens_details.cached_tokens) ??
    num(usage.promptTokensDetails && usage.promptTokensDetails.cachedTokens) ??
    num(usage.inputTokensDetails && usage.inputTokensDetails.cachedTokens) ??
    num(usage.cache && usage.cache.read)
  let nonCached = num(usage.nonCached) ?? num(usage.noncached) ?? num(usage.non_cached) ??
    num(usage.nonCachedTokens) ?? num(usage.uncachedTokens)
  if (nonCached === undefined) nonCached = cached !== undefined ? Math.max(0, total - cached) : total
  return { tokens: total, nonCachedTokens: nonCached }
}

function extractPeakContext({ usage, trace, turn, fallback }) {
  let max = num(fallback) || 0
  const visit = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 3) return
    if (Array.isArray(obj)) {
      for (const item of obj) visit(item, depth + 1)
      return
    }
    for (const key of ['peak_context_tokens', 'peakContext', 'peakContextTokens', 'maxContextTokens', 'contextTokens', 'promptTokens', 'inputTokens', 'prompt', 'input', 'prompt_tokens', 'input_tokens']) {
      const v = num(obj[key])
      if (v !== undefined && v > max) max = v
    }
    for (const key of ['usage', 'context', 'stats', 'metrics', 'data', 'result']) {
      if (obj[key] && typeof obj[key] === 'object') visit(obj[key], depth + 1)
    }
  }
  if (usage) visit(usage)
  if (turn) visit(turn)
  if (trace) {
    visit(trace)
    if (Array.isArray(trace.events)) {
      for (const ev of trace.events) {
        if (!ev || typeof ev !== 'object') continue
        if (ev.type === 'usage' || ev.type === 'context') visit(ev.data || ev.usage || ev)
      }
    }
  }
  if (max === 0) {
    for (const v of [num(usage && usage.total), num(usage && usage.totalTokens)]) {
      if (v !== undefined && v > max) max = v
    }
  }
  return max
}

function extractToolCounts({ turn, trace, tools }) {
  const list = Array.isArray(tools)
    ? tools
    : (turn && Array.isArray(turn.steps) ? turn.steps : (trace && Array.isArray(trace.tools) ? trace.tools : []))
  let calls = 0
  if (trace && trace.countsByType && Number.isFinite(trace.countsByType['tool.call'])) calls = trace.countsByType['tool.call']
  else if (Number.isFinite(trace && trace.toolCalls)) calls = trace.toolCalls
  else if (trace && Array.isArray(trace.tools)) calls = trace.tools.length
  else if (Array.isArray(list)) calls = list.length

  const statusOf = item => {
    if (Array.isArray(item)) return String(item[1] || '')
    if (item && typeof item === 'object') return String(item.status || item.result || '')
    return ''
  }
  let invalid
  if (Number.isFinite(trace && trace.invalidToolCalls)) invalid = trace.invalidToolCalls
  else if (trace && trace.stats && Number.isFinite(trace.stats.invalidToolCalls)) invalid = trace.stats.invalidToolCalls
  if (invalid === undefined) {
    invalid = 0
    for (const item of list) {
      const s = statusOf(item).toLowerCase()
      if (['error', 'denied', 'aborted', 'failed', 'invalid'].includes(s)) invalid++
    }
    if (trace && Array.isArray(trace.events)) {
      let evInvalid = 0
      for (const ev of trace.events) {
        if (!ev || typeof ev !== 'object' || ev.type !== 'tool.result') continue
        const r = (ev.data && ev.data.result) || ev.data || ev.result || {}
        if (r && (r.error || r.denied || r.invalid)) evInvalid++
      }
      if (evInvalid > invalid) invalid = evInvalid
    }
  }
  return { toolCalls: calls, invalidToolCalls: invalid }
}

function buildMetrics({ turn, trace, usage, tools, fallbackToolCalls, fallbackInvalid, ms, probeMs, peakFallback }) {
  const effectiveUsage = usage || (turn && turn.usage) || (trace && trace.usage) || null
  const { tokens, nonCachedTokens } = extractUsage(effectiveUsage)
  const peakContext = extractPeakContext({ usage: effectiveUsage, trace, turn, fallback: peakFallback })
  const counts = extractToolCounts({ turn, trace, tools })
  const toolCalls = Number.isFinite(fallbackToolCalls) ? Math.max(counts.toolCalls, fallbackToolCalls) : counts.toolCalls
  const invalidToolCalls = Number.isFinite(fallbackInvalid) ? Math.max(counts.invalidToolCalls, fallbackInvalid) : counts.invalidToolCalls
  const agentMs = Number.isFinite(ms) ? ms : 0
  const pMs = Number.isFinite(probeMs) ? probeMs : 0
  return {
    tokens,
    nonCachedTokens,
    peakContext,
    toolCalls,
    invalidToolCalls,
    ms: agentMs,
    probeMs: pMs,
    totalMs: agentMs + pMs
  }
}

function summarizeTrace(trace) {
  if (!trace || typeof trace !== 'object') return null
  return {
    error: trace.error ?? null,
    droppedEvents: trace.droppedEvents,
    lastEvent: trace.lastEvent ?? null,
    countsByType: trace.countsByType ?? null,
    approvals: trace.approvals,
    durationMs: trace.durationMs
  }
}

async function runSample({ trial, task, variant }) {
  const wallStart = Date.now()
  const startedAt = new Date(wallStart).toISOString()
  let raw = null
  let runError = null
  try {
    await run(async ctx => {
      raw = variant === 'ui'
        ? await executeUiSample(ctx, task)
        : await executePiSample(ctx, task, variant, { trial })
    }, false, { MAGPIE_URL, MAGPIE_MODEL })
    if (!raw) runError = 'harness 未返回运行结果'
  } catch (err) {
    runError = errorMessage(err)
  }
  const endedAt = new Date().toISOString()
  const wallMs = Date.now() - wallStart

  const doc = raw ? (raw.doc ?? null) : null
  const turn = raw ? (raw.turn ?? null) : null
  const trace = raw ? (raw.trace ?? null) : null

  let quality = null
  let qualityError = null
  try {
    const mod = await loadQualityMod()
    quality = mod.evaluateQuality({
      doc,
      turn,
      trace,
      task,
      renderMetrics: raw ? raw.renderMetrics : undefined,
      exportMetrics: raw ? raw.exportMetrics : undefined
    })
  } catch (err) {
    qualityError = errorMessage(err)
  }

  const ms = raw && Number.isFinite(raw.ms) ? raw.ms : wallMs
  const probeMs = raw && Number.isFinite(raw.probeMs) ? raw.probeMs : 0
  const metrics = buildMetrics({
    turn,
    trace,
    usage: raw && raw.usage ? raw.usage : null,
    tools: raw && raw.tools ? raw.tools : (turn && Array.isArray(turn.steps) ? turn.steps : null),
    fallbackToolCalls: raw && Number.isFinite(raw.toolCalls) ? raw.toolCalls : undefined,
    fallbackInvalid: raw && Number.isFinite(raw.invalidToolCalls) ? raw.invalidToolCalls : undefined,
    ms,
    probeMs,
    peakFallback: raw && Number.isFinite(raw.peakContext) ? raw.peakContext : 0
  })

  const combinedError = runError || (raw && raw.error ? String(raw.error) : null)
  const sample = {
    trial,
    taskId: task.id,
    category: task.category || '',
    split: task.split || '',
    variant,
    startedAt,
    endedAt,
    status: runError ? 'error' : (raw ? (raw.status || (combinedError ? 'error' : 'completed')) : 'error'),
    error: combinedError || null,
    probeError: raw && raw.probeError ? String(raw.probeError) : null,
    traceError: raw && raw.traceError ? String(raw.traceError) : null,
    qualityError: qualityError || null,
    seedDraftId: raw && raw.seedDraftId ? raw.seedDraftId : null,
    approvals: raw && Number.isFinite(raw.approvals) ? raw.approvals : 0,
    rejections: raw && Number.isFinite(raw.rejections) ? raw.rejections : 0,
    interactions: raw && Array.isArray(raw.interactions) ? raw.interactions : [],
    doc,
    turn,
    trace: summarizeTrace(trace),
    tools: raw && raw.tools ? raw.tools : (turn && Array.isArray(turn.steps) ? turn.steps : null),
    renderMetrics: raw ? (raw.renderMetrics ?? null) : null,
    exportMetrics: raw ? (raw.exportMetrics ?? null) : null,
    quality,
    metrics,
    wallMs
  }
  return sample
}

/* -------------------------------------------------------------------------- */
/* Summary + persistence                                                       */
/* -------------------------------------------------------------------------- */

function emptyBucket() {
  const layerSums = {}
  for (const key of LAYER_KEYS) layerSums[key] = 0
  return {
    runs: 0,
    passed: 0,
    failed: 0,
    scoreSum: 0,
    layerSums,
    tokens: 0,
    nonCachedTokens: 0,
    peakContext: 0,
    toolCalls: 0,
    invalidToolCalls: 0,
    totalMs: 0
  }
}

function addToBucket(bucket, result) {
  bucket.runs++
  if (result.quality && result.quality.passed === true) bucket.passed++
  else bucket.failed++
  if (result.quality) {
    bucket.scoreSum += Number(result.quality.overallScore) || 0
    const layers = result.quality.layers || {}
    for (const key of LAYER_KEYS) {
      const score = layers[key] && Number(layers[key].score)
      if (Number.isFinite(score)) bucket.layerSums[key] += score
    }
  }
  const m = result.metrics || {}
  bucket.tokens += Number(m.tokens) || 0
  bucket.nonCachedTokens += Number(m.nonCachedTokens) || 0
  bucket.peakContext = Math.max(bucket.peakContext, Number(m.peakContext) || 0)
  bucket.toolCalls += Number(m.toolCalls) || 0
  bucket.invalidToolCalls += Number(m.invalidToolCalls) || 0
  bucket.totalMs += Number(m.totalMs) || 0
}

function finalizeBucket(bucket) {
  const denominator = bucket.runs || 1
  const layerAverages = {}
  for (const key of LAYER_KEYS) {
    layerAverages[key] = Math.round((bucket.layerSums[key] / denominator) * 100) / 100
  }
  return {
    runs: bucket.runs,
    passed: bucket.passed,
    failed: bucket.failed,
    passRate: bucket.runs ? Math.round((bucket.passed / bucket.runs) * 10000) / 10000 : 0,
    avgOverallScore: Math.round((bucket.scoreSum / denominator) * 100) / 100,
    layerAverages,
    totalTokens: bucket.tokens,
    nonCachedTokens: bucket.nonCachedTokens,
    peakContext: bucket.peakContext,
    toolCalls: bucket.toolCalls,
    invalidToolCalls: bucket.invalidToolCalls,
    totalMs: bucket.totalMs,
    avgMs: Math.round((bucket.totalMs / denominator) * 100) / 100
  }
}

function buildSummary(results, tasks, variants) {
  const byVariantBuckets = {}
  const byTaskBuckets = {}
  const overallBucket = emptyBucket()
  for (const variant of variants) byVariantBuckets[variant] = emptyBucket()
  for (const task of tasks) byTaskBuckets[task.id] = emptyBucket()
  for (const result of results) {
    if (!byVariantBuckets[result.variant]) byVariantBuckets[result.variant] = emptyBucket()
    if (!byTaskBuckets[result.taskId]) byTaskBuckets[result.taskId] = emptyBucket()
    addToBucket(byVariantBuckets[result.variant], result)
    addToBucket(byTaskBuckets[result.taskId], result)
    addToBucket(overallBucket, result)
  }
  const byVariant = {}
  const byTask = {}
  for (const key of Object.keys(byVariantBuckets)) byVariant[key] = finalizeBucket(byVariantBuckets[key])
  for (const key of Object.keys(byTaskBuckets)) byTask[key] = finalizeBucket(byTaskBuckets[key])
  return { byVariant, byTask, overall: finalizeBucket(overallBucket) }
}

function createSnapshot(state) {
  return {
    config: {
      startedAt: state.startedAt,
      updatedAt: new Date().toISOString(),
      live: state.live,
      split: state.split,
      trials: state.trials,
      variants: state.variants,
      tasks: state.tasks.map(t => t.id),
      model: MAGPIE_MODEL,
      endpoint: MAGPIE_URL,
      outPath: state.outPath
    },
    completed: state.results.length,
    planned: state.trials * state.variants.length * state.tasks.length,
    results: state.results,
    summary: buildSummary(state.results, state.tasks, state.variants)
  }
}

function persist(state) {
  const snapshot = createSnapshot(state)
  const dir = path.dirname(state.outPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(state.outPath, JSON.stringify(snapshot, null, 2))
  return snapshot
}

/* -------------------------------------------------------------------------- */
/* CLI + orchestration                                                         */
/* -------------------------------------------------------------------------- */

async function selectTasks({ split, tasksArg }) {
  const suite = await import('./task-suite.js')
  const all = suite.ALL_TASKS || [...suite.EVAL_TASKS, ...suite.HELD_OUT_TASKS, ...(suite.EXTENDED_E2E_TASKS || [])]
  const splitKey = String(split || 'all').toLowerCase()
  if (!['all', 'eval', 'holdout', 'extended'].includes(splitKey)) throw new Error('未知 split：' + split)
  const pool = splitKey === 'eval'
    ? suite.EVAL_TASKS
    : splitKey === 'holdout'
      ? suite.HELD_OUT_TASKS
      : splitKey === 'extended'
        ? (suite.EXTENDED_E2E_TASKS || [])
        : all
  const raw = typeof tasksArg === 'string' ? tasksArg.trim() : ''
  if (!raw || raw.toLowerCase() === 'all') return { suite, tasks: pool.slice() }
  const ids = raw.split(',').map(s => s.trim()).filter(Boolean)
  const selected = []
  const missing = []
  for (const id of ids) {
    const task = all.find(t => t.id === id)
    if (!task) {
      missing.push(id)
      continue
    }
    if (!selected.includes(task)) selected.push(task)
  }
  if (missing.length) throw new Error('未知任务：' + missing.join(', '))
  return { suite, tasks: selected }
}

async function runAblation(options = {}) {
  const split = options.split || 'all'
  const trials = options.trials === undefined ? 1 : Number(options.trials)
  if (!Number.isInteger(trials) || trials < 1) throw new Error('--trials 必须为正整数')
  const variantsRaw = Array.isArray(options.variants)
    ? options.variants
    : String(options.variants || ALL_VARIANTS.join(',')).split(',')
  const variants = variantsRaw.map(v => String(v).trim()).filter(Boolean)
  if (!variants.length) throw new Error('至少需要选择一个 variant')
  for (const variant of variants) {
    if (!ALL_VARIANTS.includes(variant)) throw new Error('未知消融变体：' + variant)
  }
  const { tasks } = await selectTasks({ split, tasksArg: options.tasks || 'all' })
  if (!tasks.length) throw new Error('没有匹配的评测任务')

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const defaultName = `ablation-${stamp}.json`
  let outPath
  if (options.out) {
    const outRaw = String(options.out)
    const resolved = path.resolve(process.cwd(), outRaw)
    if (/[\\/]$/.test(outRaw) || (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory())) {
      outPath = path.join(resolved, defaultName)
    } else {
      outPath = resolved
    }
  } else {
    outPath = path.join(__dirname, '..', '..', 'output', 'lab', defaultName)
  }

  const state = {
    startedAt: new Date().toISOString(),
    live: options.live !== false,
    split,
    trials,
    variants,
    tasks,
    outPath,
    results: []
  }
  persist(state)

  for (let trial = 1; trial <= trials; trial++) {
    for (const task of tasks) {
      for (const variant of variants) {
        let sample
        try {
          sample = await runSample({ trial, task, variant })
        } catch (err) {
          let quality = null
          try {
            const mod = await loadQualityMod()
            quality = mod.evaluateQuality({
              doc: null,
              turn: null,
              trace: null,
              task,
              renderMetrics: undefined,
              exportMetrics: undefined
            })
          } catch {}
          sample = {
            trial,
            taskId: task.id,
            category: task.category || '',
            split: task.split || '',
            variant,
            startedAt: new Date().toISOString(),
            endedAt: new Date().toISOString(),
            status: 'error',
            error: errorMessage(err),
            probeError: null,
            traceError: null,
            qualityError: null,
            seedDraftId: null,
            approvals: 0,
            rejections: 0,
            doc: null,
            turn: null,
            trace: null,
            tools: null,
            renderMetrics: null,
            exportMetrics: null,
            quality,
            metrics: {
              tokens: 0,
              nonCachedTokens: 0,
              peakContext: 0,
              toolCalls: 0,
              invalidToolCalls: 0,
              ms: 0,
              probeMs: 0,
              totalMs: 0
            },
            wallMs: 0
          }
        }
        state.results.push(sample)
        persist(state)
        const q = sample.quality
        console.error(
          `[ablation] trial=${trial}/${trials} task=${task.id} variant=${variant} ` +
          `status=${sample.status} quality=${q ? (q.passed ? 'pass' : 'fail') : 'n/a'} ` +
          `score=${q ? q.overallScore : 'n/a'} ms=${sample.metrics.totalMs}`
        )
      }
    }
  }
  return persist(state)
}

function parseArgs(argv) {
  const out = {}
  for (const arg of argv) {
    if (arg === '--live') {
      out.live = true
      continue
    }
    if (arg === '--help' || arg === '-h') {
      out.help = true
      continue
    }
    if (arg.startsWith('--')) {
      const idx = arg.indexOf('=')
      if (idx > 0) out[arg.slice(2, idx)] = arg.slice(idx + 1)
      else out[arg.slice(2)] = true
    }
  }
  return out
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  if (args.help) {
    console.log('Usage: node lab/ablation-runner.cjs --live [--split=eval|holdout|extended|all] [--variants=minimal,skill,rules,protocol,ui,var_no_rules,var_no_context,var_all_tools] [--trials=2] [--tasks=all|id1,id2] [--out=path]')
    return null
  }
  if (args.live !== true) throw new Error('请使用 --live 运行真实 qoder-cn/dfmodel 消融评测')
  const snapshot = await runAblation({
    live: true,
    split: args.split || 'all',
    variants: args.variants,
    trials: args.trials === undefined ? 1 : Number(args.trials),
    tasks: args.tasks || 'all',
    out: args.out
  })
  console.log(JSON.stringify({
    out: snapshot.config.outPath,
    completed: snapshot.completed,
    planned: snapshot.planned,
    summary: snapshot.summary
  }, null, 2))
  return snapshot
}

module.exports = { runAblation, parseArgs, main }

if (require.main === module) {
  main().catch(err => {
    console.error(err && err.stack ? err.stack : String(err))
    process.exitCode = 1
  })
}
