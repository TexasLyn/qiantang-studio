const fail=(status,message)=>{throw Object.assign(new Error(message),{status})}
const parse=(raw,fallback)=>{try{return JSON.parse(raw)}catch{return fallback}}
const rowToJob=row=>row?({operationId:row.operation_id,draftId:row.draft_id,mode:row.mode,items:parse(row.items_json,[]),
  options:parse(row.options_json,{}),method:row.method,state:row.state,links:parse(row.links_json,[]),
  failures:parse(row.failures_json,[]),unsharedFiles:parse(row.unshared_files_json,[]),verification:parse(row.verification_json,null),error:row.error||'',createdAt:row.created_at,updatedAt:row.updated_at}):null

export function createLanzouJobs(db){
  db.exec(`CREATE TABLE IF NOT EXISTS lanzou_jobs(
    operation_id TEXT PRIMARY KEY,draft_id TEXT NOT NULL,mode TEXT NOT NULL,items_json TEXT NOT NULL,
    options_json TEXT NOT NULL,method TEXT NOT NULL,state TEXT NOT NULL,links_json TEXT NOT NULL DEFAULT '[]',
    failures_json TEXT NOT NULL DEFAULT '[]',unshared_files_json TEXT NOT NULL DEFAULT '[]',verification_json TEXT,error TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)`)
  if(!db.prepare('PRAGMA table_info(lanzou_jobs)').all().some(column=>column.name==='unshared_files_json'))
    db.exec("ALTER TABLE lanzou_jobs ADD COLUMN unshared_files_json TEXT NOT NULL DEFAULT '[]'")
  const get=id=>rowToJob(db.prepare('SELECT * FROM lanzou_jobs WHERE operation_id=?').get(id))
  function create(input){
    const operationId=String(input?.operationId||''),draftId=String(input?.draftId||'')
    if(!/^[\w:-]{6,160}$/.test(operationId)||!/^[\w-]{6,80}$/.test(draftId))fail(400,'操作或草稿 ID 无效')
    if(!['combine','separate'].includes(input?.mode))fail(400,'分享方式无效')
    if(!Array.isArray(input?.items)||!input.items.length||input.items.length>20)fail(400,'文件清单无效')
    const items=input.items.map(item=>{
      if(!item||typeof item.name!=='string'||!item.name.trim()||item.name.length>150||
        !Number.isSafeInteger(item.size)||item.size<0||item.size>80*1024*1024||
        (item.sha256!==undefined&&!/^[a-f0-9]{64}$/.test(item.sha256)))fail(400,'文件清单内容无效')
      return {name:item.name,size:item.size,...(item.sha256?{sha256:item.sha256}:{}),...(item.key?{key:String(item.key)}:{})}
    })
    const options=input.options&&typeof input.options==='object'&&!Array.isArray(input.options)?input.options:{}
    const rawOptions=JSON.stringify(options)
    if(rawOptions.length>10000)fail(400,'上传选项过大')
    const existing=db.prepare('SELECT * FROM lanzou_jobs WHERE operation_id=?').get(operationId)
    const rawItems=JSON.stringify(items)
    if(existing){
      if(existing.draft_id!==draftId||existing.mode!==input.mode||existing.items_json!==rawItems||existing.options_json!==rawOptions)
        fail(409,'同一 operationId 的请求内容冲突')
      return rowToJob(existing)
    }
    const now=Date.now()
    db.prepare(`INSERT INTO lanzou_jobs(operation_id,draft_id,mode,items_json,options_json,method,state,created_at,updated_at)
      VALUES(?,?,?,?,?,'api','pending',?,?)`).run(operationId,draftId,input.mode,rawItems,rawOptions,now,now)
    return get(operationId)
  }
  function requireJob(id){const job=get(id);if(!job)fail(404,'蓝奏操作不存在');return job}
  function begin(id){
    const job=requireJob(id)
    if(job.state!=='pending')return job
    db.prepare("UPDATE lanzou_jobs SET state='running',updated_at=? WHERE operation_id=?").run(Date.now(),id)
    return get(id)
  }
  function saveResult(id,input,method){
    if(!Array.isArray(input?.links)||!Array.isArray(input?.failures)&&method==='api')fail(400,'上传结果无效')
    if(!input?.verification||typeof input.verification.ok!=='boolean'||!Array.isArray(input.verification.issues))fail(400,'缺少文件清单校验结果')
    const failures=input.failures||[],links=input.links,unsharedFiles=Array.isArray(input.unsharedFiles)?input.unsharedFiles:[]
    if(JSON.stringify({links,failures,unsharedFiles,verification:input.verification}).length>2000000)fail(400,'上传回执过大')
    const state=!input.verification.ok?'verification_failed':failures.length?'partial':'succeeded'
    db.prepare(`UPDATE lanzou_jobs SET method=?,state=?,links_json=?,failures_json=?,unshared_files_json=?,verification_json=?,error=?,updated_at=? WHERE operation_id=?`)
      .run(method,state,JSON.stringify(links),JSON.stringify(failures),JSON.stringify(unsharedFiles),JSON.stringify(input.verification),String(input.error||'').slice(0,500),Date.now(),id)
    return get(id)
  }
  function recordApiResult(id,input){
    if(requireJob(id).state!=='running')fail(409,'API 操作当前不可写入结果')
    return saveResult(id,input,'api')
  }
  function requestBrowserFallback(id,reason){
    const job=requireJob(id)
    if(!['failed','verification_failed','needs_reconciliation','partial'].includes(job.state))fail(409,'当前状态不允许启用浏览器备用链路')
    db.prepare("UPDATE lanzou_jobs SET method='browser',state='browser_fallback_pending',error=?,updated_at=? WHERE operation_id=?")
      .run(String(reason||'').slice(0,500),Date.now(),id)
    return get(id)
  }
  function recordBrowserResult(id,input){
    if(requireJob(id).state!=='browser_fallback_pending')fail(409,'浏览器备用任务当前不可写入结果')
    return saveResult(id,{...input,failures:[]},'browser')
  }
  function recordApiFailure(id,error){
    if(requireJob(id).state!=='running')fail(409,'API 操作当前不可记录异常')
    db.prepare("UPDATE lanzou_jobs SET state='needs_reconciliation',error=?,updated_at=? WHERE operation_id=?")
      .run(String(error||'上传结果未知，需对账').slice(0,500),Date.now(),id)
    return get(id)
  }
  function recover(){
    const result=db.prepare("UPDATE lanzou_jobs SET state='needs_reconciliation',error=?,updated_at=? WHERE state IN ('running','browser_fallback_pending')")
      .run('服务重启，远端结果需对账',Date.now())
    return Number(result.changes)
  }
  return {create,get,begin,recordApiResult,recordApiFailure,requestBrowserFallback,recordBrowserResult,recover}
}
