const fs = require('node:fs')
const path = require('node:path')
const run = require('../tests/harness.cjs')

const MAGPIE_URL = 'http://127.0.0.1:3425/v1'
const MAGPIE_MODEL = 'qoder-cn/dfmodel'
const VARIANTS = new Set(['minimal', 'skill', 'rules', 'protocol'])

function extractCorePrompt() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'admin', 'agent.js'), 'utf8')
  const match = src.match(/const CORE_SYSTEM_PROMPT = (`(?:\\[\s\S]|[^`\\])*`);/)
  if (!match) throw new Error('无法从 admin/agent.js 截取 CORE_SYSTEM_PROMPT')
  return match[1].slice(1,-1).replaceAll('\\\\','\\')
}

async function pageAblate({ variant, prompt, corePrompt }) {
  const MINIMAL_TOOLS = new Set(['get_document', 'update_meta', 'insert_block', 'update_block'])
  const MAX_STEPS = 28
  const modelMod = await import('/admin/model.js')
  const toolsMod = await import('/admin/tools.js')
  const piMod = await import('/admin/pi-adapter.js')
  const permMod = await import('/admin/permissions.js')
  const cmMod = await import('/admin/context-manager.js')

  const apiGet = async url => {
    const res = await fetch(url, { headers: { 'X-Studio': '1' } })
    const data = await res.json()
    if (!res.ok) throw new Error(data?.error || '请求失败：' + res.status)
    return data
  }
  const loadSkill = async id => (await apiGet('/api/skills/' + encodeURIComponent(id))).content

  const base = modelMod.fresh(false)
  const version = 0
  const mode = permMod.DEFAULT_PERMISSION_MODE
  const ctrl = new AbortController()
  const assertCurrent = () => ctrl.signal.throwIfAborted()

  let skillText = ''
  let skillCatalog = []
  if (variant === 'protocol') {
    try {
      const res = await apiGet('/api/skills')
      skillCatalog = Array.isArray(res?.skills) ? res.skills : []
    } catch {}
  }

  if (variant === 'skill') skillText = await loadSkill('article-layout')

  let activeTools
  let dormantGroups = []
  if (variant === 'protocol') {
    const selected = toolsMod.selectInitialTools({ doc: base, materials: [], attachedFile: null })
    activeTools = selected.activeTools
    dormantGroups = selected.dormantGroups
  } else {
    activeTools = toolsMod.tools.filter(t => MINIMAL_TOOLS.has(t.function.name))
  }

  let system = ''
  if (variant === 'skill') {
    system = '【用户显式指定的技能规范】\n' + skillText
  } else if (variant === 'rules') {
    system = corePrompt
  } else if (variant === 'protocol') {
    const context = {
      title: base.meta?.title || '',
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
    system = [corePrompt, '【当前上下文】\n' + JSON.stringify(context)].join('\n\n')
  }

  const task = toolsMod.createSession({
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
    blockCount: base.blocks?.length || 0,
    initialSkill: null,
    initialRefs: []
  })

  const toolStates = []
  let usage = null
  const onEvent = ev => {
    if (ev.type === 'call') {
      toolStates.push({ callId: ev.callId, name: ev.name, status: 'running' })
    } else if (ev.type === 'result') {
      const step = toolStates.find(s => s.callId === ev.callId) ||
        [...toolStates].reverse().find(s => s.name === ev.name && s.status === 'running')
      if (step) {
        step.status = ev.result?.denied ? 'denied' : ev.result?.error ? 'error' : 'ok'
      }
    } else if (ev.type === 'usage') {
      usage = ev.usage
    }
  }

  const messages = system
    ? [{ role: 'system', content: system }, { role: 'user', content: prompt }]
    : [{ role: 'user', content: prompt }]

  const started = Date.now()
  let status = 'completed'
  try {
    const result = await piMod.runPiAgent({
      messages,
      tools: activeTools,
      execute: async (name, args, signal, ctx) => {
        const out = await task.execute(name, args, signal, ctx)
        try {
          contextState.updateDocSnapshot?.({
            version,
            blockCount: task.doc?.blocks?.length || 0,
            changeCount: task.diff().length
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
      sessionId: 'ablate-' + variant,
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
        const auth = await gateway.authorize(edits, task.doc)
        assertCurrent()
        if (!auth.approved) return { block: true, reason: auth.reason, terminate: !!auth.abort }
        return undefined
      }
    })
    usage = result?.usage || usage
  } catch (err) {
    status = ctrl.signal.aborted ? 'aborted' : 'error'
  }

  const ms = Date.now() - started
  for (const step of toolStates) {
    if (step.status === 'running') step.status = status === 'aborted' ? 'aborted' : 'error'
  }
  return {
    doc: task.doc,
    status,
    usage: usage || null,
    tools: toolStates.map(s => [s.name, s.status]),
    ms
  }
}

async function ablate(variant, prompt) {
  if (!VARIANTS.has(variant)) throw new Error('未知消融变体：' + variant)
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt 必须是非空字符串')
  const corePrompt = variant === 'rules' || variant === 'protocol' ? extractCorePrompt() : ''
  let output
  await run(async ({ p }) => {
    output = await p.evaluate(pageAblate, { variant, prompt, corePrompt })
  }, false, { MAGPIE_URL, MAGPIE_MODEL })
  return output
}

module.exports = { ablate }
