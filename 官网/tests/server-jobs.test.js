import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash, randomBytes} from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {createAgentKeyStore} from '../auth.js'
import {createLanzouJobs} from '../lanzou-jobs.js'
import {parseMultipartAll} from '../multipart.js'

const here=path.dirname(fileURLToPath(import.meta.url))
const serverFile=path.resolve(here,'..','server.js')
const secret=()=>randomBytes(18).toString('base64url')
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex')

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qth-server-jobs-'))
  const env={root,dataDir:path.join(root,'data'),homeDir:path.join(root,'home')}
  env.agentKeysPath=path.join(env.homeDir,'.config','qiantangchem','agent-keys.json')
  fs.mkdirSync(env.homeDir,{recursive:true})
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return env
}

async function startServer(env,extraEnv={}){
  const password=secret()
  const child=spawn(process.execPath,[serverFile],{
    cwd:path.dirname(serverFile),
    env:{PATH:process.env.PATH||'',HOME:env.homeDir,TMPDIR:process.env.TMPDIR||os.tmpdir(),
      QTH_DATA:env.dataDir,QTH_AGENT_KEYS_FILE:env.agentKeysPath,PORT:'0',ADMIN_PASSWORD:password,...extraEnv},
    stdio:['ignore','pipe','pipe'],
  })
  let stderr=''
  child.stderr.on('data',chunk=>{stderr+=chunk})
  const base=await new Promise((resolve,reject)=>{
    let stdout=''
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('服务启动超时: '+stderr))},10000)
    child.stdout.on('data',chunk=>{
      stdout+=chunk
      const match=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)\/admin/)
      if(match){clearTimeout(timer);resolve('http://127.0.0.1:'+match[1])}
    })
    child.once('exit',code=>{clearTimeout(timer);reject(new Error('服务提前退出('+code+'): '+stderr))})
  })
  let stopped=false
  return {base,password,async stop(){
    if(stopped)return
    stopped=true
    if(child.exitCode!==null)return
    await new Promise(resolve=>{
      const timer=setTimeout(()=>{try{child.kill('SIGKILL')}catch{}},3000)
      child.once('exit',()=>{clearTimeout(timer);resolve()})
      try{child.kill('SIGTERM')}catch{clearTimeout(timer);resolve()}
    })
  }}
}

async function api(base,route,{method='GET',cookie,token,body,headers={}}={}){
  const h={...headers}
  if(cookie)h.cookie=cookie
  if(token)h.authorization='Bearer '+token
  if(method!=='GET'&&method!=='HEAD'){h.origin=base;h['x-studio']='1'}
  let payload=body
  if(body!==undefined&&!(body instanceof FormData)&&!(body instanceof Uint8Array)&&typeof body!=='string'){
    payload=JSON.stringify(body);h['content-type']='application/json'
  }
  const response=await fetch(base+route,{method,headers:h,body:payload,redirect:'manual',signal:AbortSignal.timeout(15000)})
  const text=await response.text()
  let data=null
  try{data=JSON.parse(text)}catch{}
  return {status:response.status,headers:response.headers,data,text}
}

async function login(base,password){
  const response=await api(base,'/api/login',{method:'POST',body:{password}})
  assert.equal(response.status,200,response.text)
  return response.headers.getSetCookie()[0].split(';')[0]
}

async function saveDraft(base,cookie,draftId,doc,rev=0){
  const response=await api(base,'/api/draft/'+draftId,{method:'PUT',cookie,body:{rev,doc}})
  assert.equal(response.status,200,response.text)
  return response.data.rev
}

function batchForm(payload,files=[]){
  const form=new FormData()
  form.append('payload',JSON.stringify(payload))
  for(const file of files)form.append('file',new Blob([file.bytes]),file.name)
  return form
}

async function startLanzouMock(t){
  const seen=[]
  let respond=async({files,options})=>({body:{links:[{name:options.name||files.map(file=>file.name).join(' + '),
    url:'https://www.ilanzou.com/s/mock'+(seen.length+1),code:'ab12',files:files.map((file,index)=>({
      name:file.name,size:file.bytes.length,sha256:sha256(file.bytes),fileId:'file-'+(index+1),
    }))}]}})
  const server=http.createServer(async(req,res)=>{
    try{
      const chunks=[]
      for await(const chunk of req)chunks.push(chunk)
      const raw=Buffer.concat(chunks),ct=String(req.headers['content-type']||'')
      const match=/boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(ct)
      const parts=parseMultipartAll(raw,match?.[1]||match?.[2])
      const options=JSON.parse(parts.find(part=>part.name==='options'&&!part.filename).data.toString('utf8'))
      const files=parts.filter(part=>part.name==='file'&&part.filename).map(part=>({name:part.filename,bytes:part.data}))
      seen.push({raw,options,files,headers:req.headers})
      const output=await respond({files,options,raw})
      res.writeHead(output.status||200,{'Content-Type':'application/json'})
      res.end(JSON.stringify(output.body))
    }catch(error){
      res.writeHead(500,{'Content-Type':'application/json'})
      res.end(JSON.stringify({error:String(error)}))
    }
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  const mock={url:'http://127.0.0.1:'+server.address().port+'/upload',seen,
    setResponse(fn){respond=fn},
    stop:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections?.()}),
  }
  t.after(()=>mock.stop())
  return mock
}

test('微信任务 Agent 必须同时具有 wechat:draft 与 draft:read，蓝奏任务仍校验 lanzou:write',async t=>{
  const env=fixture(t),keys=createAgentKeyStore({filePath:env.agentKeysPath})
  const plain=keys.issueAgentKey({name:'plain'})
  const wechatOnly=keys.issueAgentKey({name:'wechat-only',scopes:['wechat:draft']})
  const srv=await startServer(env)
  t.after(()=>srv.stop())
  assert.equal((await api(srv.base,'/api/lanzou/jobs/lzop_missing',{token:plain.token})).status,403)
  assert.equal((await api(srv.base,'/api/wechat/draft-jobs',{method:'POST',token:plain.token,body:{}})).status,403)
  assert.equal((await api(srv.base,'/api/wechat/draft-jobs',{method:'POST',token:wechatOnly.token,body:{}})).status,403)
})

test('微信任务绑定当前草稿并支持幂等创建、指纹冲突与查询',async t=>{
  const env=fixture(t),keys=createAgentKeyStore({filePath:env.agentKeysPath})
  const agent=keys.issueAgentKey({name:'wechat-jobs',scopes:['wechat:draft','draft:read']})
  const srv=await startServer(env)
  t.after(()=>srv.stop())
  const cookie=await login(srv.base,srv.password),draftId='draft_wechat_jobs'
  const doc={blocks:[{id:'p1',type:'p',html:'<p>正文</p>'}],meta:{title:'微信标题',author:'钱塘化韵',digest:'微信摘要'}}
  assert.equal(await saveDraft(srv.base,cookie,draftId,doc),1)
  const input={idempotencyKey:'mp_draft_wechat_jobs_1',draftId,sourceRev:1,
    docHash:createHash('sha256').update(JSON.stringify(doc)).digest('hex'),exportId:'export_wechat_1',ownership:'agent-test',
    expected:{title:'微信标题',author:'钱塘化韵',digest:'微信摘要',imageCount:2,attributionRequired:true}}
  const first=await api(srv.base,'/api/wechat/draft-jobs',{method:'POST',token:agent.token,body:input})
  assert.equal(first.status,200,first.text)
  assert.equal(first.data.state,'created')
  assert.equal(first.data.draftId,draftId)
  assert.equal(first.data.exportId,'export_wechat_1')
  const replay=await api(srv.base,'/api/wechat/draft-jobs',{method:'POST',token:agent.token,body:input})
  assert.equal(replay.status,200,replay.text)
  assert.deepEqual(replay.data,first.data)
  const conflict=await api(srv.base,'/api/wechat/draft-jobs',{method:'POST',token:agent.token,body:{...input,ownership:'user'}})
  assert.equal(conflict.status,409,conflict.text)
  const exportConflict=await api(srv.base,'/api/wechat/draft-jobs',{method:'POST',token:agent.token,body:{...input,exportId:'export_wechat_other'}})
  assert.equal(exportConflict.status,409,exportConflict.text)
  const got=await api(srv.base,'/api/wechat/draft-jobs/'+encodeURIComponent(first.data.jobId),{token:agent.token})
  assert.equal(got.status,200,got.text)
  assert.deepEqual(got.data,first.data)
})

test('微信任务拒绝旧 rev、错误 docHash 和与文档 meta 不符的 expected',async t=>{
  const env=fixture(t),keys=createAgentKeyStore({filePath:env.agentKeysPath})
  const agent=keys.issueAgentKey({name:'wechat-binding',scopes:['wechat:draft','draft:read']})
  const srv=await startServer(env)
  t.after(()=>srv.stop())
  const cookie=await login(srv.base,srv.password),draftId='draft_wechat_binding'
  const doc={blocks:[],meta:{title:'当前标题'}}
  await saveDraft(srv.base,cookie,draftId,doc)
  const input={idempotencyKey:'mp_draft_wechat_binding_1',draftId,sourceRev:1,
    docHash:createHash('sha256').update(JSON.stringify(doc)).digest('hex'),ownership:'agent-test',
    expected:{title:'当前标题',author:'',digest:'',imageCount:0}}
  for(const [label,body] of [
    ['旧 rev',{...input,sourceRev:2}],
    ['错误哈希',{...input,docHash:'b'.repeat(64)}],
    ['错误标题',{...input,expected:{...input.expected,title:'别的标题'}}],
    ['缺省 author 不一致',{...input,expected:{...input.expected,author:'别人'}}],
  ]){
    const response=await api(srv.base,'/api/wechat/draft-jobs',{method:'POST',token:agent.token,body})
    assert.equal(response.status,409,label+': '+response.text)
  }
  const created=await api(srv.base,'/api/wechat/draft-jobs',{method:'POST',token:agent.token,body:input})
  assert.equal(created.status,200,created.text)
  const revised={...doc,meta:{title:'新版本'}}
  await saveDraft(srv.base,cookie,draftId,revised,1)
  const staleReplay=await api(srv.base,'/api/wechat/draft-jobs',{method:'POST',token:agent.token,body:input})
  assert.equal(staleReplay.status,409,staleReplay.text)
})

test('微信状态与回执禁止直接 verified，严格重载核验决定 verified 或需对账且终态不回退',async t=>{
  const env=fixture(t),keys=createAgentKeyStore({filePath:env.agentKeysPath})
  const agent=keys.issueAgentKey({name:'wechat-verify',scopes:['wechat:draft','draft:read']})
  const srv=await startServer(env)
  t.after(()=>srv.stop())
  const cookie=await login(srv.base,srv.password),draftId='draft_wechat_verify'
  const doc={blocks:[],meta:{title:'核验标题',author:'核验作者',digest:'核验摘要'}}
  await saveDraft(srv.base,cookie,draftId,doc)
  const created=await api(srv.base,'/api/wechat/draft-jobs',{method:'POST',token:agent.token,body:{
    idempotencyKey:'mp_draft_wechat_verify_1',draftId,sourceRev:1,
    docHash:createHash('sha256').update(JSON.stringify(doc)).digest('hex'),ownership:'agent-test',
    expected:{title:'核验标题',author:'核验作者',digest:'核验摘要',imageCount:1,attributionRequired:true},
  }})
  assert.equal(created.status,200,created.text)
  const jobId=created.data.jobId,base='/api/wechat/draft-jobs/'+jobId
  const direct=await api(srv.base,base+'/state',{method:'POST',token:agent.token,body:{state:'verified'}})
  assert.equal(direct.status,400,direct.text)
  const exported=await api(srv.base,base+'/state',{method:'POST',token:agent.token,body:{state:'exported'}})
  assert.equal(exported.status,200,exported.text)
  assert.equal(exported.data.state,'exported')
  const observed={reloaded:true,title:'核验标题',author:'核验作者',digest:'核验摘要',imageCount:1,dataImageCount:0,coverPresent:true,attributionPresent:true}
  const noRemote=await api(srv.base,base+'/verify',{method:'POST',token:agent.token,body:{commandId:'cmd_verify_no_remote',observed}})
  assert.equal(noRemote.status,409,noRemote.text)
  const receipt=await api(srv.base,base+'/receipt',{method:'POST',token:agent.token,body:{
    commandId:'cmd_save_wechat_1',step:'save_draft',ok:true,remoteAppmsgId:'100004973',state:'saved_unverified',observed:{imageCount:1},
  }})
  assert.equal(receipt.status,200,receipt.text)
  assert.equal(receipt.data.jobId,jobId)
  assert.equal(receipt.data.remoteAppmsgId,'100004973')
  const remoteConflict=await api(srv.base,base+'/receipt',{method:'POST',token:agent.token,body:{
    commandId:'cmd_save_wechat_2',step:'save_draft',ok:true,remoteAppmsgId:'100004974',observed:{},
  }})
  assert.equal(remoteConflict.status,409,remoteConflict.text)
  const receiptVerified=await api(srv.base,base+'/receipt',{method:'POST',token:agent.token,body:{
    commandId:'cmd_receipt_verified',step:'save_draft',ok:true,state:'verified',observed:{},
  }})
  assert.equal(receiptVerified.status,400,receiptVerified.text)
  const mismatch=await api(srv.base,base+'/verify',{method:'POST',token:agent.token,body:{
    commandId:'cmd_verify_mismatch',observed:{...observed,title:'被篡改',imageCount:2},
  }})
  assert.equal(mismatch.status,200,mismatch.text)
  assert.equal(mismatch.data.ok,false)
  assert.equal(mismatch.data.state,'needs_reconciliation')
  assert.ok(mismatch.data.issues.some(issue=>issue.includes('title')))
  assert.ok(mismatch.data.issues.some(issue=>issue.includes('imageCount')))
  assert.equal((await api(srv.base,base,{token:agent.token})).data.state,'needs_reconciliation')
  const verified=await api(srv.base,base+'/verify',{method:'POST',token:agent.token,body:{commandId:'cmd_verify_success',observed}})
  assert.equal(verified.status,200,verified.text)
  assert.equal(verified.data.ok,true)
  assert.equal(verified.data.state,'verified')
  const rollback=await api(srv.base,base+'/state',{method:'POST',token:agent.token,body:{state:'exported'}})
  assert.equal(rollback.status,409,rollback.text)
  const late=await api(srv.base,base+'/receipt',{method:'POST',token:agent.token,body:{
    commandId:'cmd_save_late',step:'save_draft',ok:true,state:'saved_unverified',observed:{},
  }})
  assert.equal(late.status,409,late.text)
  assert.equal((await api(srv.base,base,{token:agent.token})).data.state,'verified')
})

test('蓝奏上传异常从 running 记录 needs_reconciliation，不能补写成功结果',()=>{
  const db=new DatabaseSync(':memory:'),store=createLanzouJobs(db)
  const job=store.create({operationId:'lzop_api_failure',draftId:'draft_api_failure',mode:'combine',
    items:[{name:'试题.pdf',size:3,sha256:'a'.repeat(64)}],options:{mode:'combine'}})
  store.begin(job.operationId)
  const failed=store.recordApiFailure(job.operationId,'模拟上游中断')
  assert.equal(failed.state,'needs_reconciliation')
  assert.equal(failed.error,'模拟上游中断')
  assert.throws(()=>store.recordApiResult(job.operationId,{links:[],failures:[],verification:{ok:true,issues:[]}}),/不可写入/)
  db.close()
})

test('蓝奏 operationId 按真实字节建任务，校验成功后重放只上传一次且清单冲突 409',async t=>{
  const env=fixture(t),keys=createAgentKeyStore({filePath:env.agentKeysPath})
  const agent=keys.issueAgentKey({name:'lanzou-job',scopes:['lanzou:write']})
  const mock=await startLanzouMock(t),srv=await startServer(env,{LANZOU_UPLOAD_URL:mock.url,LANZOU_KEY:secret()})
  t.after(()=>srv.stop())
  const cookie=await login(srv.base,srv.password),draftId='draft_lanzou_success'
  await saveDraft(srv.base,cookie,draftId,{blocks:[],meta:{title:'蓝奏任务'}})
  const bytes=Buffer.from('real file bytes'),name='真实文件.pdf'
  const payload={operationId:'lzop_job_success',draftId,mode:'combine',code:'auto',term:0,
    items:[{name,size:bytes.length,sha256:sha256(bytes)}]}
  const first=await api(srv.base,'/api/lanzou/batch',{method:'POST',token:agent.token,body:batchForm(payload,[{name,bytes}])})
  assert.equal(first.status,200,first.text)
  assert.equal(first.data.operationId,payload.operationId)
  assert.equal(first.data.state,'succeeded')
  assert.equal(first.data.verification.ok,true)
  assert.deepEqual(first.data.unsharedFiles,[])
  assert.equal(first.data.links.length,1)
  assert.equal(mock.seen.length,1)
  assert.ok(mock.seen[0].files[0].bytes.equals(bytes))
  const replay=await api(srv.base,'/api/lanzou/batch',{method:'POST',token:agent.token,body:batchForm(payload,[{name,bytes}])})
  assert.equal(replay.status,200,replay.text)
  assert.deepEqual(replay.data,first.data)
  assert.equal(mock.seen.length,1,'幂等重放不得再次上传')
  const conflictPayload={...payload,items:[{name:'别的文件.pdf',size:bytes.length,sha256:sha256(bytes)}]}
  const conflict=await api(srv.base,'/api/lanzou/batch',{method:'POST',token:agent.token,
    body:batchForm(conflictPayload,[{name:'别的文件.pdf',bytes}])})
  assert.equal(conflict.status,409,conflict.text)
  assert.equal(mock.seen.length,1)
  const wrongManifest=await api(srv.base,'/api/lanzou/batch',{method:'POST',token:agent.token,body:batchForm({
    ...payload,operationId:'lzop_wrong_manifest',items:[{name,size:bytes.length+1,sha256:sha256(bytes)}],
  },[{name,bytes}])})
  assert.equal(wrongManifest.status,409,wrongManifest.text)
  assert.equal(mock.seen.length,1)
})

test('蓝奏同 operationId 同进程并发请求共享上传 Promise',async t=>{
  const env=fixture(t),keys=createAgentKeyStore({filePath:env.agentKeysPath})
  const agent=keys.issueAgentKey({name:'lanzou-concurrent',scopes:['lanzou:write']})
  const mock=await startLanzouMock(t)
  let release
  const gate=new Promise(resolve=>{release=resolve})
  mock.setResponse(async({files})=>{
    await gate
    return {body:{links:[{url:'https://www.ilanzou.com/s/concurrent',code:'ab12',files:files.map((file,index)=>({
      name:file.name,size:file.bytes.length,sha256:sha256(file.bytes),fileId:'concurrent-'+index,
    }))}]}}
  })
  const srv=await startServer(env,{LANZOU_UPLOAD_URL:mock.url})
  t.after(()=>srv.stop())
  const cookie=await login(srv.base,srv.password),draftId='draft_lanzou_concurrent'
  await saveDraft(srv.base,cookie,draftId,{blocks:[],meta:{title:'并发任务'}})
  const bytes=Buffer.from('concurrent bytes'),name='并发.pdf'
  const payload={operationId:'lzop_concurrent',draftId,mode:'combine',items:[{name}]}
  const request=()=>api(srv.base,'/api/lanzou/batch',{method:'POST',token:agent.token,body:batchForm(payload,[{name,bytes}])})
  const first=request(),second=request()
  for(let i=0;i<200&&mock.seen.length<1;i++)await new Promise(resolve=>setTimeout(resolve,10))
  assert.equal(mock.seen.length,1)
  await new Promise(resolve=>setTimeout(resolve,30))
  release()
  const [a,b]=await Promise.all([first,second])
  assert.equal(a.status,200,a.text)
  assert.equal(b.status,200,b.text)
  assert.equal(a.data.state,'succeeded')
  assert.equal(b.data.state,'succeeded')
  assert.deepEqual(b.data,a.data)
  assert.equal(mock.seen.length,1,'并发重复请求不得产生第二份上传')
})

test('蓝奏上游异常固定返回 200 对账回执，可按 operationId 查询且重放不重传',async t=>{
  const env=fixture(t),keys=createAgentKeyStore({filePath:env.agentKeysPath})
  const agent=keys.issueAgentKey({name:'lanzou-failure',scopes:['lanzou:write']})
  const mock=await startLanzouMock(t)
  mock.setResponse(async()=>({status:502,body:{error:'模拟上游不可用'}}))
  const srv=await startServer(env,{LANZOU_UPLOAD_URL:mock.url})
  t.after(()=>srv.stop())
  const cookie=await login(srv.base,srv.password),draftId='draft_lanzou_failure'
  await saveDraft(srv.base,cookie,draftId,{blocks:[],meta:{title:'异常任务'}})
  const bytes=Buffer.from('uncertain bytes'),name='未知结果.pdf'
  const payload={operationId:'lzop_upstream_failure',draftId,mode:'combine',items:[{name}]}
  const request=()=>api(srv.base,'/api/lanzou/batch',{method:'POST',token:agent.token,body:batchForm(payload,[{name,bytes}])})
  const failed=await request()
  assert.equal(failed.status,200,failed.text)
  assert.equal(failed.data.operationId,payload.operationId)
  assert.equal(failed.data.state,'needs_reconciliation')
  assert.equal(failed.data.verification,null)
  assert.ok(failed.data.error)
  const got=await api(srv.base,'/api/lanzou/jobs/'+payload.operationId,{token:agent.token})
  assert.equal(got.status,200,got.text)
  assert.equal(got.data.state,'needs_reconciliation')
  assert.equal(got.data.operationId,payload.operationId)
  const replay=await request()
  assert.equal(replay.status,200,replay.text)
  assert.equal(replay.data.state,'needs_reconciliation')
  assert.equal(mock.seen.length,1,'需对账任务不得自动重传')
})

test('蓝奏任务回执持久化 unsharedFiles，partial 重放不丢失对账信息',async t=>{
  const env=fixture(t),keys=createAgentKeyStore({filePath:env.agentKeysPath})
  const agent=keys.issueAgentKey({name:'lanzou-partial',scopes:['lanzou:write']})
  const mock=await startLanzouMock(t)
  mock.setResponse(async({files})=>({body:{
    links:[{url:'https://www.ilanzou.com/s/partial',code:'ab12',files:files.map((file,index)=>({
      name:file.name,size:file.bytes.length,sha256:sha256(file.bytes),fileId:'shared-'+index,
    }))}],
    failures:[{stage:'share',name:'未分享.pdf',error:'模拟失败'}],
    unsharedFiles:[{name:'未分享.pdf',size:9,fileId:'unshared-1'}],
  }}))
  const srv=await startServer(env,{LANZOU_UPLOAD_URL:mock.url})
  t.after(()=>srv.stop())
  const cookie=await login(srv.base,srv.password),draftId='draft_lanzou_partial'
  await saveDraft(srv.base,cookie,draftId,{blocks:[],meta:{title:'部分成功'}})
  const bytes=Buffer.from('shared bytes'),name='已分享.pdf'
  const payload={operationId:'lzop_partial_receipt',draftId,mode:'combine',items:[{name}]}
  const request=()=>api(srv.base,'/api/lanzou/batch',{method:'POST',token:agent.token,body:batchForm(payload,[{name,bytes}])})
  const first=await request()
  assert.equal(first.status,200,first.text)
  assert.equal(first.data.state,'partial')
  assert.equal(first.data.unsharedFiles[0].fileId,'unshared-1')
  const replay=await request()
  assert.deepEqual(replay.data,first.data)
  const got=await api(srv.base,'/api/lanzou/jobs/'+payload.operationId,{token:agent.token})
  assert.equal(got.data.unsharedFiles[0].fileId,'unshared-1')
  assert.equal(mock.seen.length,1)
})

test('蓝奏校验失败经 fallback 后由服务端重算 browser links，伪造校验与缺 fileId 均不能通过',async t=>{
  const env=fixture(t),keys=createAgentKeyStore({filePath:env.agentKeysPath})
  const agent=keys.issueAgentKey({name:'lanzou-browser',scopes:['lanzou:write']})
  const mock=await startLanzouMock(t)
  mock.setResponse(async({files})=>({body:{links:[{url:'https://www.ilanzou.com/s/api-bad',code:'ab12',files:files.map(file=>({
    name:file.name,size:file.bytes.length+1,sha256:sha256(file.bytes),fileId:'api-bad-file',
  }))}]}}))
  const srv=await startServer(env,{LANZOU_UPLOAD_URL:mock.url})
  t.after(()=>srv.stop())
  const cookie=await login(srv.base,srv.password),draftId='draft_lanzou_browser'
  await saveDraft(srv.base,cookie,draftId,{blocks:[],meta:{title:'浏览器对账'}})
  const bytes=Buffer.from('browser bytes'),name='浏览器.pdf',operationId='lzop_browser_verify'
  const payload={operationId,draftId,mode:'combine',items:[{name}]}
  const apiResult=await api(srv.base,'/api/lanzou/batch',{method:'POST',token:agent.token,body:batchForm(payload,[{name,bytes}])})
  assert.equal(apiResult.status,200,apiResult.text)
  assert.equal(apiResult.data.state,'verification_failed')
  assert.equal(apiResult.data.verification.ok,false)
  const goodFile={name,size:bytes.length,sha256:sha256(bytes),fileId:'browser-file-1'}
  const base='/api/lanzou/jobs/'+operationId
  const tooEarly=await api(srv.base,base+'/browser-result',{method:'POST',token:agent.token,body:{links:[{url:'https://www.ilanzou.com/s/browser-good',files:[goodFile]}]}})
  assert.equal(tooEarly.status,409,tooEarly.text)
  const fallback=await api(srv.base,base+'/fallback',{method:'POST',token:agent.token,body:{reason:'API 大小不符'}})
  assert.equal(fallback.status,200,fallback.text)
  assert.equal(fallback.data.state,'browser_fallback_pending')
  assert.equal(fallback.data.method,'browser')
  const replay=await api(srv.base,'/api/lanzou/batch',{method:'POST',token:agent.token,body:batchForm(payload,[{name,bytes}])})
  assert.equal(replay.data.state,'browser_fallback_pending')
  assert.equal(mock.seen.length,1)
  const {fileId,...withoutFileId}=goodFile
  const forged=await api(srv.base,base+'/browser-result',{method:'POST',token:agent.token,body:{
    links:[{url:'https://www.ilanzou.com/s/browser-forged',code:'cd34',files:[withoutFileId]}],verification:{ok:true,issues:[]},
  }})
  assert.equal(forged.status,200,forged.text)
  assert.equal(forged.data.state,'verification_failed')
  assert.equal(forged.data.verification.ok,false)
  assert.ok(forged.data.verification.issues.some(issue=>issue.code==='missing_file_id'))
  const secondFallback=await api(srv.base,base+'/fallback',{method:'POST',token:agent.token,body:{reason:'补齐 fileId'}})
  assert.equal(secondFallback.status,200,secondFallback.text)
  const succeeded=await api(srv.base,base+'/browser-result',{method:'POST',token:agent.token,body:{
    links:[{url:'https://www.ilanzou.com/s/browser-good',code:'cd34',files:[goodFile]}],verification:{ok:false,issues:[{code:'forged'}]},
  }})
  assert.equal(succeeded.status,200,succeeded.text)
  assert.equal(succeeded.data.state,'succeeded')
  assert.equal(succeeded.data.method,'browser')
  assert.equal(succeeded.data.verification.ok,true)
  assert.deepEqual(succeeded.data.verification.issues,[])
  const invalidFallback=await api(srv.base,base+'/fallback',{method:'POST',token:agent.token,body:{reason:'已成功不应回退'}})
  assert.equal(invalidFallback.status,409,invalidFallback.text)
  assert.equal(mock.seen.length,1,'浏览器对账不得自动重传 API')
})

test('服务重启把 running 标为需对账，查询与重放均不自动重传',async t=>{
  const env=fixture(t),keys=createAgentKeyStore({filePath:env.agentKeysPath})
  const agent=keys.issueAgentKey({name:'lanzou-recovery',scopes:['lanzou:write']})
  const mock=await startLanzouMock(t)
  let srv=await startServer(env,{LANZOU_UPLOAD_URL:mock.url})
  t.after(()=>srv.stop())
  const cookie=await login(srv.base,srv.password),draftId='draft_lanzou_recovery'
  await saveDraft(srv.base,cookie,draftId,{blocks:[],meta:{title:'重启对账'}})
  await srv.stop()
  const bytes=Buffer.from('recovery bytes'),name='重启.pdf',operationId='lzop_restart_recovery'
  const items=[{name,size:bytes.length,sha256:sha256(bytes)}]
  const db=new DatabaseSync(path.join(env.dataDir,'studio.sqlite'))
  const store=createLanzouJobs(db)
  store.create({operationId,draftId,mode:'combine',items,options:{mode:'combine',code:'auto'}})
  store.begin(operationId)
  assert.equal(store.get(operationId).state,'running')
  db.close()
  srv=await startServer(env,{LANZOU_UPLOAD_URL:mock.url})
  const got=await api(srv.base,'/api/lanzou/jobs/'+operationId,{token:agent.token})
  assert.equal(got.status,200,got.text)
  assert.equal(got.data.state,'needs_reconciliation')
  const replay=await api(srv.base,'/api/lanzou/batch',{method:'POST',token:agent.token,body:batchForm({
    operationId,draftId,mode:'combine',code:'auto',items,
  },[{name,bytes}])})
  assert.equal(replay.status,200,replay.text)
  assert.equal(replay.data.state,'needs_reconciliation')
  assert.equal(mock.seen.length,0,'重启恢复不得自动重放 running 上传')
})
