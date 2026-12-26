import {createHash} from 'node:crypto'

export function createJobRoutes({db,wechatDraftJobs,lanzouJobs,uploadBatch,validateLanzouResult,env,fail}){
  function createWechat(input){
    const row=db.prepare('SELECT rev,body FROM drafts WHERE id=?').get(String(input?.draftId||''))
    if(!row||row.rev!==input?.sourceRev)fail(409,'草稿不存在或版本已变化，请重新导出')
    let doc
    try{doc=JSON.parse(row.body)}catch{fail(409,'草稿内容无法核验，请重新保存')}
    if(/^[a-f0-9]{64}$/.test(input?.docHash||'')){
      const actual=createHash('sha256').update(JSON.stringify(doc)).digest('hex')
      if(actual!==input.docHash)fail(409,'docHash 与当前草稿不一致')
    }
    const expected=input?.expected
    if(expected&&typeof expected==='object'&&!Array.isArray(expected)){
      for(const key of ['title','author','digest']){
        const actual=String(doc?.meta?.[key]??'')
        if(typeof expected[key]==='string'&&expected[key]!==actual)fail(409,'expected.'+key+' 与当前草稿不一致')
      }
    }
    const existing=db.prepare('SELECT export_id FROM wechat_draft_jobs WHERE idempotency_key=?').get(String(input?.idempotencyKey||''))
    if(existing&&String(existing.export_id??'')!==String(input?.exportId??''))fail(409,'同一幂等键的 exportId 冲突')
    return wechatDraftJobs.create(input)
  }
  function getWechat(jobId){
    const job=wechatDraftJobs.get(jobId)
    if(!job)fail(404,'微信草稿任务不存在')
    return job
  }
  function markWechatState(jobId,input){
    if(input?.state==='verified')fail(400,'不能通过状态端点直接标记 verified')
    return wechatDraftJobs.markState(jobId,input?.state)
  }
  function recordWechatReceipt(jobId,input){
    if(input?.state==='verified')fail(400,'回执不能直接标记 verified')
    return wechatDraftJobs.recordReceipt({...input,jobId})
  }
  function verifyWechat(jobId,input){
    return wechatDraftJobs.verifyRemote(jobId,input)
  }
  const lanzouReceipt=job=>({links:job.links,failures:job.failures,unsharedFiles:job.unsharedFiles||[],
    operationId:job.operationId,state:job.state,verification:job.verification,...(job.error?{error:job.error}:{})})
  const lanzouInflight=new Map()
  async function uploadLanzou({payload,files,options,signal}){
    const draftId=String(payload?.draftId||'')
    if(!db.prepare('SELECT id FROM drafts WHERE id=?').get(draftId))fail(409,'operationId 任务必须绑定已存在的草稿')
    const items=files.map((file,index)=>{
      const declared=payload.items[index],size=file.bytes.length,sha256=createHash('sha256').update(file.bytes).digest('hex')
      if(declared.size!==undefined&&declared.size!==size)fail(409,'文件 size 与实际字节不符：'+file.name)
      if(declared.sha256!==undefined&&declared.sha256!==sha256)fail(409,'文件 sha256 与实际字节不符：'+file.name)
      return {name:file.name,size,sha256,...(declared.key?{key:String(declared.key)}:{})}
    })
    const job=lanzouJobs.create({operationId:payload.operationId,draftId,mode:payload.mode,items,options})
    const active=lanzouInflight.get(job.operationId)
    if(active)return active
    if(job.state!=='pending')return lanzouReceipt(job)
    const pending=(async()=>{
      lanzouJobs.begin(job.operationId)
      try{
        const data=await uploadBatch(files,options,env,signal)
        const verification=validateLanzouResult(data,items)
        const saved=lanzouJobs.recordApiResult(job.operationId,{links:data.links,
          failures:Array.isArray(data.failures)?data.failures:[],unsharedFiles:Array.isArray(data.unsharedFiles)?data.unsharedFiles:[],verification})
        return lanzouReceipt(saved)
      }catch(error){
        return lanzouReceipt(lanzouJobs.recordApiFailure(job.operationId,error?.message||'上传结果未知'))
      }
    })()
    lanzouInflight.set(job.operationId,pending)
    try{return await pending}finally{if(lanzouInflight.get(job.operationId)===pending)lanzouInflight.delete(job.operationId)}
  }
  function getLanzou(operationId){
    const job=lanzouJobs.get(operationId)
    if(!job)fail(404,'蓝奏操作不存在')
    return job
  }
  function fallbackLanzou(operationId,input){
    return lanzouJobs.requestBrowserFallback(operationId,input?.reason)
  }
  function browserLanzouResult(operationId,input){
    const job=getLanzou(operationId)
    if(job.state!=='browser_fallback_pending')fail(409,'浏览器备用任务当前不可写入结果')
    const verification=validateLanzouResult({links:input?.links},job.items)
    return lanzouJobs.recordBrowserResult(operationId,{links:input?.links,verification})
  }
  return {createWechat,getWechat,markWechatState,recordWechatReceipt,verifyWechat,uploadLanzou,getLanzou,fallbackLanzou,browserLanzouResult}
}
