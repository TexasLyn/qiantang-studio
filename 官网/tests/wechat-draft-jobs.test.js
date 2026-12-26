import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createWechatDraftJobs} from '../wechat-draft-jobs.js'

const input=()=>({idempotencyKey:'draft_abc:publish:test',draftId:'draft_abc',sourceRev:7,docHash:'a'.repeat(64),ownership:'agent-test',
  expected:{title:'标题',author:'钱塘化韵',digest:'摘要',imageCount:16,attributionRequired:true}})

test('微信草稿任务按幂等键创建并可跨实例恢复',()=>{
  const db=new DatabaseSync(':memory:')
  const store=createWechatDraftJobs(db)
  const first=store.create(input())
  const second=store.create(input())
  assert.equal(first.jobId,second.jobId)
  assert.equal(first.state,'created')
  assert.equal(first.mode,'draft-only')
  assert.throws(()=>store.create({...input(),sourceRev:8}),/冲突/)
  const reopened=createWechatDraftJobs(db)
  assert.deepEqual(reopened.get(first.jobId),first)
  db.close()
})

test('微信保存回执绑定 appmsgid，重载核验后才进入 verified',()=>{
  const db=new DatabaseSync(':memory:')
  const store=createWechatDraftJobs(db),job=store.create(input())
  store.markState(job.jobId,'exported')
  store.attachRemote(job.jobId,'100004973')
  assert.throws(()=>store.attachRemote(job.jobId,'100004974'),/不一致/)
  store.recordReceipt({commandId:'cmd-save-1',jobId:job.jobId,step:'save_draft',ok:true,
    remoteAppmsgId:'100004973',state:'saved_unverified',observed:{imageCount:16,dataImageCount:0}})
  assert.equal(store.get(job.jobId).state,'saved_unverified')
  store.verifyRemote(job.jobId,{commandId:'cmd-verify-1',observed:{reloaded:true,title:'标题',author:'钱塘化韵',digest:'摘要',
    imageCount:16,dataImageCount:0,coverPresent:true,attributionPresent:true}})
  const done=store.get(job.jobId)
  assert.equal(done.state,'verified')
  assert.equal(done.remoteAppmsgId,'100004973')
  db.close()
})

test('重载内容与导出清单不一致时记录失败核验并进入需对账',()=>{
  const db=new DatabaseSync(':memory:'),store=createWechatDraftJobs(db),job=store.create(input())
  store.attachRemote(job.jobId,'100004973')
  const result=store.verifyRemote(job.jobId,{commandId:'cmd-mismatch',observed:{reloaded:true,title:'别的标题',author:'钱塘化韵',digest:'摘要',
    imageCount:15,dataImageCount:0,coverPresent:true,attributionPresent:true}})
  assert.equal(result.ok,false)
  assert(result.issues.some(x=>x.includes('title')))
  assert(result.issues.some(x=>x.includes('imageCount')))
  assert.equal(store.get(job.jobId).state,'needs_reconciliation')
  assert.equal(store.receipt('cmd-mismatch').ok,false)
  db.close()
})

test('verified 是终态，迟到回执不能造成状态回退',()=>{
  const db=new DatabaseSync(':memory:')
  const store=createWechatDraftJobs(db),job=store.create(input())
  store.attachRemote(job.jobId,'100004973')
  store.verifyRemote(job.jobId,{commandId:'cmd-verify-2',observed:{reloaded:true,title:'标题',author:'钱塘化韵',digest:'摘要',
    imageCount:16,dataImageCount:0,coverPresent:true,attributionPresent:true}})
  assert.throws(()=>store.recordReceipt({commandId:'cmd-late-save',jobId:job.jobId,step:'save_draft',ok:true,
    remoteAppmsgId:'100004973',state:'saved_unverified',observed:{}}),/终态/)
  assert.equal(store.get(job.jobId).state,'verified')
  db.close()
})
