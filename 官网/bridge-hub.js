import {createHash, randomUUID} from 'node:crypto'

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  return JSON.stringify(value)
}

function fingerprintOf({tool, args, draftId, workerId}) {
  return createHash('sha256').update(canonical({tool, args, draftId, workerId})).digest('hex')
}

export class BridgeHub {
  constructor({db, now = Date.now, maxPending = 100} = {}) {
    this.db = db
    this.now = now
    this.maxPending = Math.max(1, Number(maxPending) || 100)
    this.workers = new Map()
    this.jobs = new Map()
    this.requests = new Map()
    this.waiters = new Map()
    this.idFactory = randomUUID
    if (!db) throw Error('BridgeHub 需要 SQLite db')
    this.db.exec(`CREATE TABLE IF NOT EXISTS bridge_jobs(
      id TEXT PRIMARY KEY,
      request_id TEXT UNIQUE NOT NULL,
      fingerprint TEXT NOT NULL,
      tool TEXT NOT NULL,
      args_json TEXT NOT NULL,
      draft_id TEXT NOT NULL,
      target_worker_id TEXT NOT NULL,
      worker_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      state TEXT NOT NULL,
      result_json TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`)
    this.db.prepare("UPDATE bridge_jobs SET state='needs_reconciliation', error=?, updated_at=? WHERE state IN ('queued','dispatched')")
      .run('服务重启前任务未完成，需人工核对', this.now())
    for (const row of this.db.prepare('SELECT * FROM bridge_jobs').all()) {
      const job = {
        id: row.id, requestId: row.request_id, fingerprint: row.fingerprint,
        tool: row.tool, args: JSON.parse(row.args_json), draftId: row.draft_id,
        targetWorkerId: row.target_worker_id, workerId: row.worker_id,
        connectionId: row.connection_id, state: row.state,
        result: row.result_json === null ? null : JSON.parse(row.result_json),
        error: row.error, createdAt: row.created_at, updatedAt: row.updated_at,
        promise: null
      }
      this.jobs.set(job.id, job)
      this.requests.set(job.requestId, job)
    }
  }

  receipt(requestId) {
    const job = this.requests.get(String(requestId || '')) || this.jobs.get(String(requestId || ''))
    return job ? this.#receipt(job) : null
  }

  call({requestId, tool, args = {}, draftId = '', workerId = '', timeoutMs = 120000}) {
    requestId = String(requestId || '').trim()
    tool = String(tool || '').trim()
    if (!requestId || !tool) throw Object.assign(Error('请提供 requestId 和 tool'), {status: 400})
    const fingerprint = fingerprintOf({tool, args, draftId, workerId})
    const existing = this.requests.get(requestId)
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw Object.assign(Error('requestId 已用于不同请求'), {status: 409})
      return existing.promise || Promise.resolve(this.#receipt(existing))
    }
    if (this.status().pending >= this.maxPending) throw Object.assign(Error('桥接 pending 任务已达上限'), {status: 429})
    const worker = this.#route({draftId, workerId})
    if (!worker) throw Object.assign(Error('目标工作台未连接或草稿不匹配'), {status: 503})
    const job = {
      id: this.idFactory(), requestId, fingerprint, tool, args,
      draftId, targetWorkerId: workerId, workerId: worker.workerId, connectionId: worker.connectionId,
      state: 'queued', result: null, error: null,
      timeoutMs: Math.max(1, Math.min(300000, Number(timeoutMs) || 120000)),
      createdAt: this.now(), updatedAt: this.now()
    }
    this.#save(job)
    this.jobs.set(job.id, job)
    this.requests.set(requestId, job)
    worker.queue.push(job.id)
    job.promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#timeout(job.id), job.timeoutMs)
      timer.unref?.()
      this.waiters.set(job.id, {resolve, reject, timer})
    })
    this.#dispatch(worker)
    return job.promise
  }

  result({id, workerId, connectionId, ok, result = null, error = ''}) {
    const job = this.jobs.get(id)
    const worker = this.workers.get(workerId)
    if (!job || !worker || job.workerId !== workerId || job.connectionId !== connectionId || worker.connectionId !== connectionId) {
      throw Object.assign(Error('任务或桥接连接身份无效'), {status: 409})
    }
    if (job.state === 'succeeded' || job.state === 'failed') return this.#receipt(job)
    if (job.state === 'unknown') {
      if (worker.activeJobId === id) worker.activeJobId = null
      const receipt = this.#receipt(job)
      this.#dispatch(worker)
      return receipt
    }
    job.state = ok === false ? 'failed' : 'succeeded'
    job.result = ok === false ? null : result
    job.error = ok === false ? String(error || '工具执行失败') : null
    job.updatedAt = this.now()
    this.#save(job)
    worker.activeJobId = null
    const receipt = this.#receipt(job)
    const waiter = this.waiters.get(id)
    if (waiter) clearTimeout(waiter.timer)
    waiter?.resolve(receipt)
    this.waiters.delete(id)
    this.#dispatch(worker)
    return receipt
  }

  #timeout(id) {
    const job = this.jobs.get(id)
    if (!job || (job.state !== 'queued' && job.state !== 'dispatched')) return
    const wasDispatched = job.state === 'dispatched'
    const worker = this.workers.get(job.workerId)
    if (worker && !wasDispatched) worker.queue = worker.queue.filter(jobId => jobId !== id)
    job.state = 'unknown'
    job.error = '工作台页面超时未返回，执行结果未知'
    job.updatedAt = this.now()
    this.#save(job)
    if (wasDispatched && worker?.connectionId === job.connectionId) {
      try { worker.send('cancel', {id: job.id, requestId: job.requestId, workerId: job.workerId, connectionId: job.connectionId}) } catch {}
    }
    const waiter = this.waiters.get(id)
    waiter?.resolve(this.#receipt(job))
    this.waiters.delete(id)
    if (!wasDispatched && worker) this.#dispatch(worker)
  }

  #save(job) {
    this.db.prepare(`INSERT INTO bridge_jobs(
      id,request_id,fingerprint,tool,args_json,draft_id,target_worker_id,worker_id,connection_id,
      state,result_json,error,created_at,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      connection_id=excluded.connection_id,state=excluded.state,
      result_json=excluded.result_json,error=excluded.error,updated_at=excluded.updated_at`)
      .run(job.id, job.requestId, job.fingerprint, job.tool, JSON.stringify(job.args ?? {}),
        job.draftId, job.targetWorkerId, job.workerId, job.connectionId, job.state,
        JSON.stringify(job.result ?? null), job.error, job.createdAt, job.updatedAt)
  }

  #route({draftId, workerId}) {
    let candidates = [...this.workers.values()]
    if (workerId) candidates = candidates.filter(worker => worker.workerId === workerId)
    if (draftId) candidates = candidates.filter(worker => worker.draftId === draftId)
    if (candidates.length > 1) throw Object.assign(Error('桥接目标不唯一，请指定 workerId 或更精确的 draftId'), {status: 409})
    return candidates[0] || null
  }

  #dispatch(worker) {
    if (worker.activeJobId || !worker.queue.length) return
    const id = worker.queue.shift()
    const job = this.jobs.get(id)
    worker.activeJobId = id
    job.state = 'dispatched'
    job.connectionId = worker.connectionId
    job.updatedAt = this.now()
    this.#save(job)
    worker.send('job', {
      id: job.id, requestId: job.requestId, tool: job.tool, args: job.args,
      draftId: job.draftId, workerId: worker.workerId, connectionId: worker.connectionId
    })
  }

  #receipt(job) {
    return {
      id: job.id, requestId: job.requestId, state: job.state,
      ok: job.state === 'succeeded' ? true : job.state === 'failed' ? false : null,
      ...(job.state === 'succeeded' ? {result: job.result} : {}),
      ...(job.error ? {error: job.error} : {}),
      workerId: job.workerId, connectionId: job.connectionId
    }
  }

  connect({workerId, connectionId, send}) {
    if (!workerId || !connectionId || typeof send !== 'function') throw Object.assign(Error('连接身份无效'), {status: 400})
    if (this.workers.has(workerId)) this.disconnect({workerId, connectionId: this.workers.get(workerId).connectionId})
    const worker = {
      workerId, connectionId, send, connectedAt: this.now(),
      draftId: '', title: '', tools: [], queue: [], activeJobId: null
    }
    this.workers.set(workerId, worker)
    send('hello', {workerId, connectionId, at: worker.connectedAt})
    return {workerId, connectionId}
  }

  disconnect({workerId, connectionId}) {
    const worker = this.workers.get(workerId)
    if (!worker || worker.connectionId !== connectionId) return false
    this.workers.delete(workerId)
    for (const job of this.jobs.values()) {
      if (job.workerId !== workerId || (job.state !== 'queued' && job.state !== 'dispatched')) continue
      job.state = 'needs_reconciliation'
      job.error = '桥接连接中断，任务结果需人工核对'
      job.updatedAt = this.now()
      this.#save(job)
      const waiter = this.waiters.get(job.id)
      if (waiter) clearTimeout(waiter.timer)
      waiter?.resolve(this.#receipt(job))
      this.waiters.delete(job.id)
    }
    return true
  }

  announce({workerId, connectionId, draftId = '', title = '', tools = []}) {
    const worker = this.#authenticatedWorker(workerId, connectionId)
    worker.draftId = String(draftId || '').slice(0, 80)
    worker.title = String(title || '').slice(0, 150)
    worker.tools = Array.isArray(tools) ? tools.slice(0, 120).map(tool => String(tool).slice(0, 60)) : []
    return {ok: true}
  }

  status() {
    return {
      connected: this.workers.size > 0,
      workers: [...this.workers.values()].map(worker => ({
        workerId: worker.workerId,
        connectionId: worker.connectionId,
        connectedAt: worker.connectedAt,
        draftId: worker.draftId,
        title: worker.title,
        tools: [...worker.tools],
        pending: worker.queue.length + (worker.activeJobId ? 1 : 0)
      })),
      pending: [...this.workers.values()].reduce((sum, worker) => sum + worker.queue.length + (worker.activeJobId ? 1 : 0), 0)
    }
  }

  #authenticatedWorker(workerId, connectionId) {
    const worker = this.workers.get(workerId)
    if (!worker || worker.connectionId !== connectionId) throw Object.assign(Error('桥接连接身份无效或已更换'), {status: 409})
    return worker
  }
}
