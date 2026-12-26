import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createLanzouJobs} from '../lanzou-jobs.js'

const input=()=>({operationId:'lzop_test_1',draftId:'draft_abc',mode:'combine',
  items:[{name:'试题.pdf',size:123,sha256:'a'.repeat(64)}],options:{code:'auto',term:0}})

test('蓝奏操作按 operationId 幂等创建并保存期望文件清单',()=>{
  const db=new DatabaseSync(':memory:'),store=createLanzouJobs(db)
  const first=store.create(input()),second=store.create(input())
  assert.equal(first.operationId,second.operationId)
  assert.equal(first.state,'pending')
  assert.equal(first.method,'api')
  assert.throws(()=>store.create({...input(),items:[{...input().items[0],size:124}]}),/冲突/)
  assert.deepEqual(createLanzouJobs(db).get(first.operationId),first)
  db.close()
})

test('API 校验失败后可显式进入浏览器备用链路并保存独立结果',()=>{
  const db=new DatabaseSync(':memory:'),store=createLanzouJobs(db),job=store.create(input())
  store.begin(job.operationId)
  const badVerification={ok:false,issues:[{code:'file-size-mismatch',name:'试题.pdf'}]}
  store.recordApiResult(job.operationId,{links:[{url:'https://example.org/s/abc',code:'ab12',files:[]}],failures:[],verification:badVerification})
  assert.equal(store.get(job.operationId).state,'verification_failed')
  store.requestBrowserFallback(job.operationId,'API 返回文件大小不符')
  assert.equal(store.get(job.operationId).method,'browser')
  const good={ok:true,issues:[]}
  store.recordBrowserResult(job.operationId,{links:[{url:'https://example.org/s/def',code:'cd34',files:[{name:'试题.pdf',size:123,fileId:'f1'}]}],verification:good})
  const done=store.get(job.operationId)
  assert.equal(done.state,'succeeded')
  assert.equal(done.method,'browser')
  assert.equal(done.links[0].url,'https://example.org/s/def')
  db.close()
})

test('重启恢复把未完成上传标为需对账而不是自动重放',()=>{
  const db=new DatabaseSync(':memory:'),store=createLanzouJobs(db),job=store.create(input())
  store.begin(job.operationId)
  const reopened=createLanzouJobs(db)
  assert.equal(reopened.recover(),1)
  const current=reopened.get(job.operationId)
  assert.equal(current.state,'needs_reconciliation')
  assert.throws(()=>reopened.recordApiResult(job.operationId,{links:[],failures:[],verification:{ok:true,issues:[]}}),/不可写入/)
  assert.equal(reopened.requestBrowserFallback(job.operationId,'重启后选择人工浏览器对账').state,'browser_fallback_pending')
  db.close()
})
