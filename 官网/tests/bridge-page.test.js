import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const browserSource = readFileSync(new URL('../admin/bridge.js', import.meta.url), 'utf8')
  .replace("import {createSession, tools} from './tools.js'", "const createSession = () => { throw Error('测试未调用真实编辑会话') }; const tools = []")
const {createBridgeWorker} = await import('data:text/javascript;base64,' + Buffer.from(browserSource).toString('base64'))

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate, message = 'condition') {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return
    await wait(2)
  }
  assert.fail('等待超时：' + message)
}

function harness({executeJob, fetchImpl, retryDelays = [1, 2], reconnectDelayMs = 1} = {}) {
  const sources = []
  class FakeEventSource {
    constructor(url) {
      this.url = url
      this.listeners = new Map()
      this.closed = false
      sources.push(this)
    }
    addEventListener(event, listener) {
      const listeners = this.listeners.get(event) || []
      listeners.push(listener)
      this.listeners.set(event, listeners)
    }
    emit(event, data = {}) {
      for (const listener of this.listeners.get(event) || []) listener({data: JSON.stringify(data)})
    }
    close() { this.closed = true }
  }
  const requests = []
  const ids = ['worker-page-1', 'connection-page-1', 'connection-page-2']
  const worker = createBridgeWorker({id: 'draft-a', doc: {meta: {title: '甲稿'}}}, {
    EventSourceImpl: FakeEventSource,
    fetchImpl: fetchImpl || (async (url, options) => {
      requests.push({url, options, body: options?.body ? JSON.parse(options.body) : null})
      return {ok: true, status: 200}
    }),
    createId: () => ids.shift(),
    executeJob: executeJob || (async job => ({tool: job.tool, echoed: job.args})),
    announceIntervalMs: 0,
    retryDelays,
    reconnectDelayMs
  })
  return {worker, sources, requests}
}

test('断线重连保留 workerId 但更换 connectionId，并中止旧连接活动任务', async () => {
  let aborted = false
  let finish = null
  const starts = []
  const {worker, sources, requests} = harness({
    executeJob: async (job, signal) => {
      starts.push(job.id)
      if (job.id !== 'old-job') return {unexpected: true}
      return new Promise(resolve => {
        finish = resolve
        signal.addEventListener('abort', () => { aborted = true; resolve({aborted: true}) }, {once: true})
      })
    }
  })
  try {
    sources[0].emit('job', {id: 'old-job', requestId: 'old-request', workerId: 'worker-page-1', connectionId: 'connection-page-1', tool: 'get_document', args: {}})
    await until(() => !!finish, 'old job starts')
    sources[0].emit('job', {id: 'old-queued-job', requestId: 'old-queued-request', workerId: 'worker-page-1', connectionId: 'connection-page-1', tool: 'get_outline', args: {}})
    sources[0].emit('error')
    await until(() => aborted, 'old job aborted')
    await until(() => sources.length === 2, 'new connection')
    assert.equal(sources[0].closed, true)
    const url = new URL(sources[1].url, 'http://local')
    assert.equal(url.searchParams.get('workerId'), 'worker-page-1')
    assert.equal(url.searchParams.get('connectionId'), 'connection-page-2')
    sources[1].emit('hello', {})
    await until(() => requests.some(request => request.url === '/api/bridge/announce' && request.body.connectionId === 'connection-page-2'), 'new announce')
    await wait(10)
    assert.deepEqual(starts, ['old-job'])
    finish = null
    worker.close()
  } finally {
    finish?.()
    worker.close()
  }
})

test('result 网络错误和非 2xx 有限重试，成功或耗尽都不重复执行 job', async () => {
  const resultRequests = []
  const executions = new Map()
  const {worker, sources} = harness({
    retryDelays: [1, 1],
    executeJob: async job => {
      executions.set(job.id, (executions.get(job.id) || 0) + 1)
      return {id: job.id}
    },
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body)
      if (url !== '/api/bridge/result') return {ok: true, status: 200}
      resultRequests.push(body)
      if (body.requestId === 'retry-success' && resultRequests.filter(item => item.requestId === body.requestId).length < 3) throw Error('offline')
      if (body.requestId === 'retry-fail') return {ok: false, status: 503}
      return {ok: true, status: 200}
    }
  })
  try {
    const first = {id: 'job-retry', requestId: 'retry-success', workerId: 'worker-page-1', connectionId: 'connection-page-1', tool: 'get_outline', args: {}}
    sources[0].emit('job', first)
    await until(() => resultRequests.filter(item => item.requestId === 'retry-success').length === 3, 'bounded retry success')
    assert.equal(executions.get(first.id), 1)
    sources[0].emit('job', first)
    await wait(5)
    assert.equal(resultRequests.filter(item => item.requestId === 'retry-success').length, 3)
    assert.equal(executions.get(first.id), 1)

    const second = {...first, id: 'job-fail', requestId: 'retry-fail'}
    sources[0].emit('job', second)
    await until(() => resultRequests.filter(item => item.requestId === 'retry-fail').length === 3, 'retry exhaustion')
    await wait(10)
    assert.equal(resultRequests.filter(item => item.requestId === 'retry-fail').length, 3)
    assert.equal(executions.get(second.id), 1)
  } finally {
    worker.close()
  }
})

test('cancel 只中止匹配连接的活动 job，通过 AbortController 传播且不重复执行', async () => {
  let observedSignal = null
  let aborted = false
  let executions = 0
  let finish = null
  const {worker, sources, requests} = harness({
    executeJob: async (job, signal) => {
      executions++
      observedSignal = signal
      return new Promise((resolve, reject) => {
        finish = resolve
        signal?.addEventListener('abort', () => { aborted = true; reject(Error('任务已取消')) }, {once: true})
      })
    }
  })
  try {
    const job = {id: 'job-cancel', requestId: 'request-cancel', workerId: 'worker-page-1', connectionId: 'connection-page-1', tool: 'get_document', args: {}}
    sources[0].emit('job', job)
    await until(() => !!finish, 'job starts')
    sources[0].emit('cancel', {id: job.id, workerId: job.workerId, connectionId: 'wrong-connection'})
    await wait(5)
    assert.equal(aborted, false)
    sources[0].emit('cancel', {id: job.id, workerId: job.workerId, connectionId: job.connectionId})
    await until(() => aborted, 'abort signal')
    assert.equal(observedSignal instanceof AbortSignal, true)
    await until(() => requests.some(request => request.url === '/api/bridge/result'), 'cancel result')
    assert.equal(requests.find(request => request.url === '/api/bridge/result').body.ok, false)
    sources[0].emit('job', job)
    await wait(5)
    assert.equal(executions, 1)
  } finally {
    finish?.()
    worker.close()
  }
})

test('页面 worker 对 SSE 突发 job 也严格串行执行', async () => {
  const gates = new Map()
  let active = 0, maxActive = 0
  const starts = []
  const {worker, sources, requests} = harness({
    executeJob: async job => {
      active++
      maxActive = Math.max(maxActive, active)
      starts.push(job.id)
      await new Promise(resolve => gates.set(job.id, resolve))
      active--
      return {id: job.id}
    }
  })
  try {
    for (const id of ['job-1', 'job-2']) sources[0].emit('job', {id, requestId: 'request-' + id, workerId: 'worker-page-1', connectionId: 'connection-page-1', tool: 'get_outline', args: {}})
    await until(() => starts.length >= 1, 'first job starts')
    await wait(5)
    assert.deepEqual(starts, ['job-1'])
    gates.get('job-1')()
    await until(() => starts.length === 2, 'second job starts after first')
    assert.deepEqual(starts, ['job-1', 'job-2'])
    gates.get('job-2')()
    await until(() => requests.filter(request => request.url === '/api/bridge/result').length === 2, 'both results')
    assert.equal(maxActive, 1)
  } finally {
    for (const resolve of gates.values()) resolve()
    worker.close()
  }
})

test('页面 worker 每次连接使用 connectionId，announce/result 绑定身份且重复 job 不重执行', async () => {
  let executions = 0
  const requests = []
  const {worker, sources} = harness({
    executeJob: async job => { executions++; return {tool: job.tool} },
    fetchImpl: async (url, options) => {
      requests.push({url, body: JSON.parse(options.body)})
      return {ok: true, status: 200}
    }
  })
  try {
    assert.equal(sources.length, 1)
    const url = new URL(sources[0].url, 'http://local')
    assert.equal(url.searchParams.get('workerId'), 'worker-page-1')
    assert.equal(url.searchParams.get('connectionId'), 'connection-page-1')
    sources[0].emit('hello', {workerId: 'worker-page-1', connectionId: 'connection-page-1'})
    await until(() => requests.some(request => request.url === '/api/bridge/announce'), 'announce')
    const announce = requests.find(request => request.url === '/api/bridge/announce').body
    assert.equal(announce.workerId, 'worker-page-1')
    assert.equal(announce.connectionId, 'connection-page-1')

    const job = {id: 'job-1', requestId: 'request-1', workerId: 'worker-page-1', connectionId: 'connection-page-1', tool: 'get_outline', args: {}}
    sources[0].emit('job', job)
    sources[0].emit('job', job)
    await until(() => requests.some(request => request.url === '/api/bridge/result'), 'result')
    await wait(5)
    assert.equal(executions, 1)
    assert.equal(requests.filter(request => request.url === '/api/bridge/result').length, 1)
    const result = requests.find(request => request.url === '/api/bridge/result').body
    assert.deepEqual({id: result.id, requestId: result.requestId, workerId: result.workerId, connectionId: result.connectionId, ok: result.ok, result: result.result}, {
      id: 'job-1', requestId: 'request-1', workerId: 'worker-page-1', connectionId: 'connection-page-1', ok: true, result: {tool: 'get_outline'}
    })
  } finally {
    worker.close()
  }
})
