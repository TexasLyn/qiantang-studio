import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {BridgeHub} from '../bridge-hub.js'

function openHub(options = {}) {
  const db = new DatabaseSync(':memory:')
  const hub = new BridgeHub({db, now: () => 1000, ...options})
  return {db, hub}
}

test('同 worker 新连接替换旧连接时先对账旧任务，不把旧 job 重放到新连接', async () => {
  const {db, hub} = openHub()
  try {
    const events = []
    hub.connect({workerId: 'worker-a', connectionId: 'old', send: (event, data) => events.push({event, data})})
    const pending = hub.call({requestId: 'replace', tool: 'get_document', workerId: 'worker-a'})
    hub.connect({workerId: 'worker-a', connectionId: 'new', send: (event, data) => events.push({event, data})})
    assert.equal(hub.receipt('replace').state, 'needs_reconciliation')
    assert.equal((await pending).state, 'needs_reconciliation')
    assert.equal(hub.receipt('replace').connectionId, 'old')
    assert.equal(events.filter(event => event.event === 'job').length, 1)
    assert.equal(hub.status().workers[0].connectionId, 'new')
  } finally {
    db.close()
  }
})

test('disconnect 只关闭匹配连接，未完成任务转人工对账且不影响其他 worker', async () => {
  const {db, hub} = openHub()
  try {
    const aEvents = []
    hub.connect({workerId: 'worker-a', connectionId: 'old-a', send: (event, data) => aEvents.push({event, data})})
    hub.connect({workerId: 'worker-b', connectionId: 'b1', send: () => {}})
    const pending = hub.call({requestId: 'disconnect-me', tool: 'get_outline', workerId: 'worker-a'})
    const job = aEvents.find(event => event.event === 'job').data
    hub.disconnect({workerId: 'worker-a', connectionId: 'stale-connection'})
    assert.equal(hub.status().workers.length, 2)
    hub.disconnect({workerId: 'worker-a', connectionId: 'old-a'})
    assert.equal((await pending).state, 'needs_reconciliation')
    assert.deepEqual(hub.status().workers.map(worker => worker.workerId), ['worker-b'])
    assert.throws(() => hub.result({id: job.id, workerId: 'worker-a', connectionId: 'old-a', ok: true}), err => err.status === 409)
    hub.connect({workerId: 'worker-a', connectionId: 'new-a', send: (event, data) => aEvents.push({event, data})})
    assert.equal(aEvents.filter(event => event.event === 'job').length, 1)
  } finally {
    db.close()
  }
})

test('超时回执保持 unknown，发送 cancel，迟到结果只解除串行占用而不篡改回执', async () => {
  const {db, hub} = openHub()
  try {
    const events = []
    hub.connect({workerId: 'worker-a', connectionId: 'ca', send: (event, data) => events.push({event, data})})
    const timedOut = hub.call({requestId: 'slow', tool: 'get_document', workerId: 'worker-a', timeoutMs: 10})
    const next = hub.call({requestId: 'after-slow', tool: 'get_outline', workerId: 'worker-a', timeoutMs: 1000})
    const jobs = () => events.filter(event => event.event === 'job').map(event => event.data)
    const slowJob = jobs()[0]
    const outcome = await Promise.race([timedOut, new Promise(resolve => setTimeout(() => resolve('not-timed-out'), 100))])
    assert.notEqual(outcome, 'not-timed-out')
    assert.equal(outcome.state, 'unknown')
    assert.equal(outcome.ok, null)
    assert.match(outcome.error, /超时/)
    const cancel = events.find(event => event.event === 'cancel')
    assert.equal(cancel.data.id, slowJob.id)
    assert.equal(cancel.data.workerId, 'worker-a')
    assert.equal(cancel.data.connectionId, 'ca')
    assert.deepEqual(hub.receipt('slow'), outcome)
    assert.deepEqual(await hub.call({requestId: 'slow', tool: 'get_document', workerId: 'worker-a'}), outcome)
    assert.equal(jobs().length, 1)

    assert.deepEqual(hub.result({id: slowJob.id, workerId: 'worker-a', connectionId: 'ca', ok: true, result: {late: true}}), outcome)
    assert.deepEqual(hub.receipt('slow'), outcome)
    assert.equal(jobs().length, 2)
    hub.result({id: jobs()[1].id, workerId: 'worker-a', connectionId: 'ca', ok: true, result: null})
    await next
  } finally {
    db.close()
  }
})

test('SQLite 持久化回执，重启后未完成任务仅转 needs_reconciliation 且不重放', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    const firstEvents = []
    const firstHub = new BridgeHub({db, now: () => 1000})
    firstHub.connect({workerId: 'worker-a', connectionId: 'old-connection', send: (event, data) => firstEvents.push({event, data})})
    const donePromise = firstHub.call({requestId: 'done', tool: 'get_outline', workerId: 'worker-a'})
    const doneJob = firstEvents.find(event => event.event === 'job').data
    firstHub.result({id: doneJob.id, workerId: 'worker-a', connectionId: 'old-connection', ok: true, result: {saved: true}})
    const doneReceipt = await donePromise
    firstHub.call({requestId: 'unfinished-running', tool: 'get_document', workerId: 'worker-a', timeoutMs: 300000})
    firstHub.call({requestId: 'unfinished-queued', tool: 'get_outline', workerId: 'worker-a', timeoutMs: 300000})
    assert.equal(firstEvents.filter(event => event.event === 'job').length, 2)

    const restarted = new BridgeHub({db, now: () => 2000})
    assert.deepEqual(restarted.receipt('done'), doneReceipt)
    assert.equal(restarted.receipt('unfinished-running').state, 'needs_reconciliation')
    assert.equal(restarted.receipt('unfinished-queued').state, 'needs_reconciliation')
    assert.equal(restarted.receipt('unfinished-running').ok, null)
    assert.equal(restarted.receipt('missing'), null)

    const replayEvents = []
    restarted.connect({workerId: 'worker-a', connectionId: 'new-connection', send: (event, data) => replayEvents.push({event, data})})
    const duplicate = await restarted.call({requestId: 'unfinished-running', tool: 'get_document', workerId: 'worker-a'})
    assert.equal(duplicate.state, 'needs_reconciliation')
    assert.deepEqual(await restarted.call({requestId: 'done', tool: 'get_outline', workerId: 'worker-a'}), doneReceipt)
    assert.equal(replayEvents.filter(event => event.event === 'job').length, 0)
  } finally {
    db.close()
  }
})

test('全局 pending 达到上限时拒绝新任务，完成后恢复接收', async () => {
  const {db, hub} = openHub({maxPending: 1})
  try {
    const events = []
    hub.connect({workerId: 'worker-a', connectionId: 'ca', send: (event, data) => events.push({event, data})})
    const pending = hub.call({requestId: 'first', tool: 'get_outline', workerId: 'worker-a'})
    assert.throws(
      () => hub.call({requestId: 'overflow', tool: 'get_outline', workerId: 'worker-a'}),
      err => err.status === 429 && /pending/.test(err.message)
    )
    const job = events.find(event => event.event === 'job').data
    hub.result({id: job.id, workerId: 'worker-a', connectionId: 'ca', ok: true, result: null})
    await pending
    const next = hub.call({requestId: 'next', tool: 'get_outline', workerId: 'worker-a'})
    const nextJob = events.filter(event => event.event === 'job')[1].data
    hub.result({id: nextJob.id, workerId: 'worker-a', connectionId: 'ca', ok: true, result: null})
    await next
  } finally {
    db.close()
  }
})

test('call 按 draftId/workerId 路由，目标不存在为 503、不唯一为 409', async () => {
  const {db, hub} = openHub()
  try {
    assert.throws(() => hub.call({requestId: 'none', tool: 'get_outline'}), err => err.status === 503)
    const events = []
    for (const [workerId, draftId] of [['worker-a', 'draft-a'], ['worker-b', 'draft-b'], ['worker-c', 'draft-b']]) {
      const connectionId = 'c-' + workerId
      hub.connect({workerId, connectionId, send: (event, data) => events.push({event, data})})
      hub.announce({workerId, connectionId, draftId})
    }
    assert.throws(() => hub.call({requestId: 'ambiguous-draft', tool: 'get_outline', draftId: 'draft-b'}), err => err.status === 409)
    assert.throws(() => hub.call({requestId: 'ambiguous-any', tool: 'get_outline'}), err => err.status === 409)
    assert.throws(() => hub.call({requestId: 'missing', tool: 'get_outline', workerId: 'missing'}), err => err.status === 503)
    assert.throws(() => hub.call({requestId: 'wrong-draft', tool: 'get_outline', workerId: 'worker-b', draftId: 'draft-a'}), err => err.status === 503)

    const pending = hub.call({requestId: 'routed', tool: 'get_outline', draftId: 'draft-a'})
    const job = events.filter(event => event.event === 'job').at(-1).data
    assert.equal(job.workerId, 'worker-a')
    hub.result({id: job.id, workerId: 'worker-a', connectionId: 'c-worker-a', ok: true, result: {routed: true}})
    assert.equal((await pending).ok, true)
  } finally {
    db.close()
  }
})

test('requestId 按规范化指纹去重，指纹冲突返回 409', async () => {
  const {db, hub} = openHub()
  try {
    const events = []
    hub.connect({workerId: 'worker-a', connectionId: 'ca', send: (event, data) => events.push({event, data})})
    const first = hub.call({requestId: 'same-request', tool: 'get_document', args: {b: [2, 3], a: {x: 1, y: 2}}, workerId: 'worker-a'})
    const duplicate = hub.call({requestId: 'same-request', tool: 'get_document', args: {a: {y: 2, x: 1}, b: [2, 3]}, workerId: 'worker-a'})
    assert.equal(events.filter(event => event.event === 'job').length, 1)
    assert.throws(
      () => hub.call({requestId: 'same-request', tool: 'get_document', args: {a: {y: 2, x: 1}, b: [3, 2]}, workerId: 'worker-a'}),
      err => err.status === 409 && /requestId/.test(err.message)
    )
    const job = events.find(event => event.event === 'job').data
    hub.result({id: job.id, workerId: 'worker-a', connectionId: 'ca', ok: true, result: {text: 'ok'}})
    const receipt = await first
    assert.deepEqual(await duplicate, receipt)
    assert.deepEqual(await hub.call({requestId: 'same-request', tool: 'get_document', args: {b: [2, 3], a: {x: 1, y: 2}}, workerId: 'worker-a'}), receipt)
    assert.equal(events.filter(event => event.event === 'job').length, 1)
  } finally {
    db.close()
  }
})

test('同一 worker 严格串行、不同 worker 并行，重复 result 不会扰乱队列', async () => {
  const {db, hub} = openHub()
  try {
    const aEvents = [], bEvents = []
    hub.connect({workerId: 'worker-a', connectionId: 'ca', send: (event, data) => aEvents.push({event, data})})
    hub.connect({workerId: 'worker-b', connectionId: 'cb', send: (event, data) => bEvents.push({event, data})})
    const a1 = hub.call({requestId: 'a1', tool: 'get_outline', workerId: 'worker-a'})
    const a2 = hub.call({requestId: 'a2', tool: 'get_document', workerId: 'worker-a'})
    const b1 = hub.call({requestId: 'b1', tool: 'get_outline', workerId: 'worker-b'})
    const jobs = events => events.filter(event => event.event === 'job').map(event => event.data)
    assert.deepEqual(jobs(aEvents).map(job => job.requestId), ['a1'])
    assert.deepEqual(jobs(bEvents).map(job => job.requestId), ['b1'])

    const a1Job = jobs(aEvents)[0]
    const firstReceipt = hub.result({id: a1Job.id, workerId: 'worker-a', connectionId: 'ca', ok: true, result: {n: 1}})
    assert.deepEqual(await a1, firstReceipt)
    assert.deepEqual(jobs(aEvents).map(job => job.requestId), ['a1', 'a2'])
    assert.deepEqual(hub.result({id: a1Job.id, workerId: 'worker-a', connectionId: 'ca', ok: true, result: {n: 1}}), firstReceipt)
    assert.equal(hub.status().workers.find(worker => worker.workerId === 'worker-a').pending, 1)

    const a3 = hub.call({requestId: 'a3', tool: 'get_outline', workerId: 'worker-a'})
    assert.deepEqual(jobs(aEvents).map(job => job.requestId), ['a1', 'a2'])
    const a2Job = jobs(aEvents)[1]
    hub.result({id: a2Job.id, workerId: 'worker-a', connectionId: 'ca', ok: false, error: 'no'})
    assert.equal((await a2).state, 'failed')
    assert.deepEqual(jobs(aEvents).map(job => job.requestId), ['a1', 'a2', 'a3'])
    const a3Job = jobs(aEvents)[2]
    hub.result({id: a3Job.id, workerId: 'worker-a', connectionId: 'ca', ok: true, result: {n: 3}})
    await a3
    const b1Job = jobs(bEvents)[0]
    hub.result({id: b1Job.id, workerId: 'worker-b', connectionId: 'cb', ok: true, result: {n: 4}})
    await b1
  } finally {
    db.close()
  }
})

test('call 将 job 绑定到目标连接，result 身份不符不能完成任务', async () => {
  const {db, hub} = openHub()
  try {
    const events = []
    hub.connect({workerId: 'worker-a', connectionId: 'connection-a1', send: (event, data) => events.push({event, data})})
    hub.announce({workerId: 'worker-a', connectionId: 'connection-a1', draftId: 'draft-a'})
    const pending = hub.call({requestId: 'request-1', tool: 'get_outline', args: {offset: 0}, workerId: 'worker-a'})
    const jobEvent = events.find(event => event.event === 'job')
    assert.equal(jobEvent.data.requestId, 'request-1')
    assert.equal(jobEvent.data.workerId, 'worker-a')
    assert.equal(jobEvent.data.connectionId, 'connection-a1')
    assert.equal(jobEvent.data.tool, 'get_outline')
    assert.throws(
      () => hub.result({id: jobEvent.data.id, workerId: 'worker-a', connectionId: 'wrong-connection', ok: true, result: {bad: true}}),
      err => err.status === 409 && /身份/.test(err.message)
    )
    hub.result({id: jobEvent.data.id, workerId: 'worker-a', connectionId: 'connection-a1', ok: true, result: {outline: [1]}})
    assert.deepEqual(await pending, {
      id: jobEvent.data.id, requestId: 'request-1', state: 'succeeded', ok: true,
      result: {outline: [1]}, workerId: 'worker-a', connectionId: 'connection-a1'
    })
  } finally {
    db.close()
  }
})

test('多 worker 连接有独立身份，announce 必须匹配 workerId 和 connectionId', () => {
  const {db, hub} = openHub()
  try {
    const events = []
    hub.connect({workerId: 'worker-a', connectionId: 'connection-a1', send: (event, data) => events.push({event, data})})
    hub.connect({workerId: 'worker-b', connectionId: 'connection-b1', send: () => {}})
    hub.announce({workerId: 'worker-a', connectionId: 'connection-a1', draftId: 'draft-a', title: '甲稿', tools: ['get_outline']})
    hub.announce({workerId: 'worker-b', connectionId: 'connection-b1', draftId: 'draft-b', title: '乙稿', tools: ['get_document']})

    const status = hub.status()
    assert.equal(status.connected, true)
    assert.equal(status.workers.length, 2)
    assert.deepEqual(status.workers.find(w => w.workerId === 'worker-a'), {
      workerId: 'worker-a', connectionId: 'connection-a1', connectedAt: 1000,
      draftId: 'draft-a', title: '甲稿', tools: ['get_outline'], pending: 0
    })
    assert.deepEqual(events, [{event: 'hello', data: {workerId: 'worker-a', connectionId: 'connection-a1', at: 1000}}])
    assert.throws(
      () => hub.announce({workerId: 'worker-a', connectionId: 'connection-b1', draftId: 'draft-a'}),
      err => err.status === 409 && /身份/.test(err.message)
    )
  } finally {
    db.close()
  }
})
