import {randomUUID} from 'node:crypto'

const fail=(status,message)=>{throw Object.assign(new Error(message),{status})}
const cleanId=(value,label)=>{const s=String(value||'');if(!/^[\w:-]{6,160}$/.test(s))fail(400,label+'无效');return s}
function init(db){
  db.exec(`CREATE TABLE IF NOT EXISTS wechat_draft_jobs(
    job_id TEXT PRIMARY KEY,idempotency_key TEXT UNIQUE NOT NULL,draft_id TEXT NOT NULL,
    source_rev INTEGER NOT NULL,doc_hash TEXT NOT NULL,expected_json TEXT NOT NULL,export_id TEXT,mode TEXT NOT NULL,
    state TEXT NOT NULL,remote_appmsg_id TEXT,ownership TEXT NOT NULL,
    created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS wechat_draft_receipts(
    command_id TEXT PRIMARY KEY,job_id TEXT NOT NULL,step TEXT NOT NULL,ok INTEGER NOT NULL,
    remote_appmsg_id TEXT,observed_json TEXT NOT NULL,state TEXT,created_at INTEGER NOT NULL);`)
  if(!db.prepare('PRAGMA table_info(wechat_draft_jobs)').all().some(column=>column.name==='expected_json'))
    db.exec("ALTER TABLE wechat_draft_jobs ADD COLUMN expected_json TEXT NOT NULL DEFAULT '{}'")
}
const rowToJob=row=>row?({jobId:row.job_id,idempotencyKey:row.idempotency_key,draftId:row.draft_id,
  sourceRev:row.source_rev,docHash:row.doc_hash,expected:JSON.parse(row.expected_json),exportId:row.export_id||null,mode:row.mode,state:row.state,
  remoteAppmsgId:row.remote_appmsg_id||null,ownership:row.ownership,createdAt:row.created_at,updatedAt:row.updated_at}):null

export function createWechatDraftJobs(db){
  init(db)
  const get=jobId=>rowToJob(db.prepare('SELECT * FROM wechat_draft_jobs WHERE job_id=?').get(jobId))
  function expectedOf(input){
    const expected=input?.expected
    if(!expected||['title','author','digest'].some(key=>typeof expected[key]!=='string')||
      !Number.isSafeInteger(expected.imageCount)||expected.imageCount<0)fail(400,'导出核验清单不完整')
    return {title:expected.title.slice(0,1000),author:expected.author.slice(0,1000),digest:expected.digest.slice(0,1000),
      imageCount:expected.imageCount,attributionRequired:expected.attributionRequired===true}
  }
  function create(input){
    const idempotencyKey=cleanId(input?.idempotencyKey,'幂等键')
    const draftId=cleanId(input?.draftId,'草稿 ID')
    if(!Number.isSafeInteger(input?.sourceRev)||input.sourceRev<0)fail(400,'草稿版本无效')
    if(!/^[a-f0-9]{64}$/.test(input?.docHash||''))fail(400,'文档哈希无效')
    if(!['user','agent-test'].includes(input?.ownership))fail(400,'任务所有权无效')
    const expected=expectedOf(input),expectedRaw=JSON.stringify(expected)
    const existing=db.prepare('SELECT * FROM wechat_draft_jobs WHERE idempotency_key=?').get(idempotencyKey)
    if(existing){
      if(existing.draft_id!==draftId||existing.source_rev!==input.sourceRev||existing.doc_hash!==input.docHash||
        existing.expected_json!==expectedRaw||existing.ownership!==input.ownership)fail(409,'同一幂等键的任务内容冲突')
      return rowToJob(existing)
    }
    const jobId='mpj_'+randomUUID().replaceAll('-',''),now=Date.now()
    db.prepare(`INSERT INTO wechat_draft_jobs(job_id,idempotency_key,draft_id,source_rev,doc_hash,expected_json,export_id,mode,state,ownership,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(jobId,idempotencyKey,draftId,input.sourceRev,input.docHash,expectedRaw,
      input.exportId||null,'draft-only','created',input.ownership,now,now)
    return get(jobId)
  }
  const STATES=new Set(['created','preflighted','exported','editor_ready','metadata_filled','content_pasted','images_settled',
    'cover_attached','save_requested','saved_unverified','verified','needs_reconciliation','awaiting_user','failed','cancelled','stale'])
  function requireJob(jobId){const job=get(jobId);if(!job)fail(404,'微信草稿任务不存在');return job}
  function markState(jobId,state,allowVerified=false){
    const current=requireJob(jobId)
    if(current.state==='verified'&&state!=='verified')fail(409,'verified 是终态，不能回退')
    if(!STATES.has(state)||(state==='verified'&&!allowVerified))fail(400,'任务状态无效')
    db.prepare('UPDATE wechat_draft_jobs SET state=?,updated_at=? WHERE job_id=?').run(state,Date.now(),jobId)
    return get(jobId)
  }
  function attachRemote(jobId,appmsgid){
    requireJob(jobId)
    const remote=String(appmsgid||'')
    if(!/^\d{5,20}$/.test(remote))fail(400,'公众号 appmsgid 无效')
    const current=requireJob(jobId).remoteAppmsgId
    if(current&&current!==remote)fail(409,'任务已绑定的 appmsgid 不一致')
    db.prepare('UPDATE wechat_draft_jobs SET remote_appmsg_id=?,updated_at=? WHERE job_id=?').run(remote,Date.now(),jobId)
    return get(jobId)
  }
  function observedOf(input){
    const out={}
    for(const key of ['reloaded','coverPresent','attributionPresent'])if(typeof input?.[key]==='boolean')out[key]=input[key]
    for(const key of ['title','author','digest'])if(typeof input?.[key]==='string')out[key]=input[key].slice(0,1000)
    for(const key of ['imageCount','dataImageCount'])if(Number.isSafeInteger(input?.[key])&&input[key]>=0)out[key]=input[key]
    if(Array.isArray(input?.issues))out.issues=input.issues.slice(0,30).map(issue=>String(issue).slice(0,300))
    return out
  }
  function recordReceipt(input,allowVerified=false){
    const job=requireJob(input?.jobId),commandId=cleanId(input?.commandId,'命令 ID')
    if(job.state==='verified'&&input.state!=='verified')fail(409,'verified 是终态，不能写入回退回执')
    const step=String(input?.step||'')
    if(!/^[a-z_]{3,40}$/.test(step)||typeof input?.ok!=='boolean')fail(400,'回执内容无效')
    if(input.state&&!STATES.has(input.state))fail(400,'回执状态无效')
    const remote=input.remoteAppmsgId?String(input.remoteAppmsgId):job.remoteAppmsgId
    if(remote&&job.remoteAppmsgId&&remote!==job.remoteAppmsgId)fail(409,'回执 appmsgid 与任务不一致')
    if(remote)attachRemote(job.jobId,remote)
    const observed=observedOf(input.observed),raw=JSON.stringify(observed)
    const existing=db.prepare('SELECT * FROM wechat_draft_receipts WHERE command_id=?').get(commandId)
    if(existing){
      if(existing.job_id!==job.jobId||existing.step!==step||existing.ok!==Number(input.ok)||
        existing.observed_json!==raw||existing.state!==(input.state||null))fail(409,'同一命令 ID 的回执内容冲突')
      return {commandId,jobId:job.jobId,step,ok:input.ok,remoteAppmsgId:remote||null,observed,state:input.state||null}
    }
    db.prepare('INSERT INTO wechat_draft_receipts VALUES(?,?,?,?,?,?,?,?)').run(commandId,job.jobId,step,
      Number(input.ok),remote||null,raw,input.state||null,Date.now())
    if(input.state)markState(job.jobId,input.state,allowVerified)
    return {commandId,jobId:job.jobId,step,ok:input.ok,remoteAppmsgId:remote||null,observed,state:input.state||null}
  }
  function verifyRemote(jobId,input){
    const job=requireJob(jobId)
    if(!job.remoteAppmsgId)fail(409,'缺少远端 appmsgid，不能核验')
    const o=input?.observed||{}
    if(o.reloaded!==true||!Number.isSafeInteger(o.imageCount)||o.imageCount<0||o.dataImageCount!==0||
      o.coverPresent!==true||typeof o.title!=='string'||typeof o.author!=='string'||typeof o.digest!=='string')
      fail(400,'重载核验信息不完整')
    const issues=[]
    for(const key of ['title','author','digest'])if(o[key]!==job.expected[key])issues.push(`${key} 与导出清单不一致`)
    if(o.imageCount!==job.expected.imageCount)issues.push('imageCount 与导出清单不一致')
    if(job.expected.attributionRequired&&o.attributionPresent!==true)issues.push('缺少要求的封面署名')
    if(issues.length){
      const receipt=recordReceipt({commandId:input.commandId,jobId,step:'reload_verify',ok:false,
        remoteAppmsgId:job.remoteAppmsgId,state:'needs_reconciliation',observed:{...o,issues}})
      return {...receipt,issues}
    }
    return recordReceipt({commandId:input.commandId,jobId,step:'reload_verify',ok:true,
      remoteAppmsgId:job.remoteAppmsgId,state:'verified',observed:o},true)
  }
  const receipt=commandId=>{
    const row=db.prepare('SELECT * FROM wechat_draft_receipts WHERE command_id=?').get(commandId)
    return row?{commandId:row.command_id,jobId:row.job_id,step:row.step,ok:!!row.ok,
      remoteAppmsgId:row.remote_appmsg_id||null,observed:JSON.parse(row.observed_json),state:row.state||null}:null
  }
  return {create,get,markState,attachRemote,recordReceipt,verifyRemote,receipt}
}
