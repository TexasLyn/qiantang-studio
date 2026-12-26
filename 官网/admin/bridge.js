import {createSession, tools} from './tools.js'

// 外部代理桥（见 server.js 的 /api/bridge/*，说明在 docs/AGENT-BRIDGE.md）。
// 工作台页面开着时保持一条 SSE 连接，把外部 POST /api/bridge/call 送来的工具调用
// 交给页内同一套 createSession/tools.js 执行；改稿走 api.commit + api.save()，
// 结果经 POST /api/bridge/result 回传。每个调用都是独立会话（一次只调一个工具）。
export function startBridge(api){
  // 桥默认关闭：URL 带 ?bridge=1（会自动记住）或 localStorage['qth-bridge']='1' 才连 SSE。
  // 默认关闭是为了不改变页面的网络行为（验收脚本里的 waitForLoadState('networkidle') 会被长连接卡住）。
  let enabled = false
  try {
    if (new URLSearchParams(location.search).get('bridge') === '1') localStorage.setItem('qth-bridge', '1')
    enabled = localStorage.getItem('qth-bridge') === '1'
  } catch {}
  if (!enabled) return
  return createBridgeWorker(api)
}

export function createBridgeWorker(api, {
  EventSourceImpl = globalThis.EventSource,
  fetchImpl = globalThis.fetch,
  createId = () => globalThis.crypto.randomUUID(),
  executeJob = (job, signal) => runJob(api, job, signal),
  announceIntervalMs = 4000,
  retryDelays = [100, 300],
  reconnectDelayMs = 1500
} = {}) {
  const workerId = createId()
  const seenJobs = new Set()
  let source = null
  let connectionId = ''
  let closed = false
  let executionQueue = Promise.resolve()
  let reconnectTimer = null
  let active = null
  const cancelledJobs = new Set()

  const announce = async () => {
    if (!source || closed) return
    try {
      await fetchImpl('/api/bridge/announce', {
        method: 'POST', headers: {'Content-Type': 'application/json', 'x-studio': '1'},
        body: JSON.stringify({workerId, connectionId, draftId: api.id || '', title: api.doc?.meta?.title || '', tools: tools.map(t => t.function?.name).filter(Boolean)})
      })
    } catch {}
  }
  const sendResult = async payload => {
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        const response = await fetchImpl('/api/bridge/result', {
          method: 'POST', headers: {'Content-Type': 'application/json', 'x-studio': '1'}, body: JSON.stringify(payload)
        })
        if (!response?.ok) throw Error('result HTTP ' + (response?.status || 0))
        return true
      } catch {
        if (attempt === retryDelays.length) return false
        await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]))
      }
    }
    return false
  }
  const connect = () => {
    try { source?.close() } catch {}
    connectionId = createId()
    const currentConnectionId = connectionId
    source = new EventSourceImpl('/api/bridge/stream?workerId=' + encodeURIComponent(workerId) + '&connectionId=' + encodeURIComponent(currentConnectionId))
    const currentSource = source
    currentSource.addEventListener('error', () => {
      if (closed || source !== currentSource || reconnectTimer) return
      source = null
      try { currentSource.close() } catch {}
      if (active?.connectionId === currentConnectionId) active.controller.abort()
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        if (!closed) connect()
      }, reconnectDelayMs)
    })
    currentSource.addEventListener('hello', () => announce())
    currentSource.addEventListener('cancel', event => {
      let cancel
      try { cancel = JSON.parse(event.data) } catch { return }
      if (!cancel?.id || cancel.workerId !== workerId || cancel.connectionId !== currentConnectionId || source !== currentSource) return
      cancelledJobs.add(cancel.id)
      if (active?.id === cancel.id && active.connectionId === currentConnectionId) active.controller.abort()
    })
    currentSource.addEventListener('job', event => {
      let job
      try { job = JSON.parse(event.data) } catch { return }
      if (!job?.id || job.workerId !== workerId || job.connectionId !== currentConnectionId || source !== currentSource || seenJobs.has(job.id)) return
      seenJobs.add(job.id)
      executionQueue = executionQueue.then(async () => {
        if (closed || source !== currentSource) return
        if (cancelledJobs.has(job.id)) {
          await sendResult({id: job.id, requestId: job.requestId, workerId, connectionId: currentConnectionId, ok: false, error: '任务已取消'})
          return
        }
        const controller = new AbortController()
        active = {id: job.id, connectionId: currentConnectionId, controller}
        try {
          const result = await executeJob(job, controller.signal)
          await sendResult({id: job.id, requestId: job.requestId, workerId, connectionId: currentConnectionId, ok: true, result})
        } catch (err) {
          await sendResult({id: job.id, requestId: job.requestId, workerId, connectionId: currentConnectionId, ok: false, error: String(err?.message || err)})
        } finally {
          if (active?.id === job.id) active = null
        }
      })
    })
  }
  connect()
  const timer = announceIntervalMs > 0 ? setInterval(announce, announceIntervalMs) : null
  return {
    workerId,
    close() {
      closed = true
      if (timer) clearInterval(timer)
      if (reconnectTimer) clearTimeout(reconnectTimer)
      active?.controller.abort()
      try { source?.close() } catch {}
    }
  }
}

function safeJson(value){
  try { return JSON.parse(JSON.stringify(value)) } catch { return String(value) }
}

async function runJob(api, job, signal = new AbortController().signal){
  const base = api.doc
  if (!base || !api.id) throw Error('工作台还没有打开草稿')
  if (job.draftId && job.draftId !== api.id) throw Error('当前打开的草稿是 ' + api.id + '，不是 ' + job.draftId + '；请先在工作台切到那篇草稿')
  const version = api.version
  const session = createSession({
    base,
    version,
    selection: api.selection,
    file: null,
    draftId: api.id,
    threadId: '',
    loadSkill: async id => {
      const r = await fetch('/api/skills/' + encodeURIComponent(id))
      if (!r.ok) throw Error('技能不存在：' + id)
      return (await r.json()).content
    },
    progress: () => {},
    assertCurrent: () => { if (api.version !== version) throw Error('文档在工具执行期间被修改，已放弃本次结果') },
    preAuthorized: true
  })
  const result = await session.execute(job.tool, job.args || {}, signal, {})
  const mutated = session.doc !== base
  if (mutated) {
    api.commit(session.doc, version, '已应用外部代理修改（' + job.tool + '）')
    await api.save()
  }
  const out = session.output
  const output = out?.kind === 'export_wechat_html'
    ? {kind: 'export_wechat_html', html: out.html}
    : out?.kind === 'render_preview' ? {kind: 'render_preview'} : null
  return {
    tool: job.tool,
    result: safeJson(result),
    mutated,
    draftId: api.id,
    rev: api.rev,
    ...(output ? {output} : {})
  }
}
