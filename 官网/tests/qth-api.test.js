import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdtempSync,writeFileSync,chmodSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'

const script=join(process.cwd(),'scripts','qth_api.py')
function run(base,keyFile,args){
  return new Promise((resolve,reject)=>{
    const child=spawn('python3',[script,...args],{env:{...process.env,QTH_BASE:base,QTH_AGENT_KEY_FILE:keyFile,QTH_PASSWORD_FILE:'/does/not/exist'}})
    let stdout='',stderr=''
    child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk)
    child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}))
  })
}
async function fixture(handler){
  const requests=[]
  const server=createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{requests.push({method:req.method,url:req.url,headers:req.headers,body});handler(req,res,body)})})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  return {server,requests,base:`http://127.0.0.1:${server.address().port}`}
}
function key(){const dir=mkdtempSync(join(tmpdir(),'qth-api-')),file=join(dir,'agent.key');writeFileSync(file,'qta_fake.secret\n');chmodSync(file,0o600);return {dir,file}}

test('Agent 密钥文件直接读取状态，不登录管理员账号且不回显密钥',async t=>{
  const {dir,file}=key();t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const f=await fixture((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({drafts:[{id:'d1',rev:2}]}))})
  t.after(()=>{f.server.closeAllConnections();return new Promise(resolve=>f.server.close(resolve))})
  const result=await run(f.base,file,['state'])
  assert.equal(result.status,0,result.stderr)
  assert.equal(JSON.parse(result.stdout).drafts[0].id,'d1')
  assert.equal(f.requests[0].url,'/api/state')
  assert.equal(f.requests[0].headers.authorization,'Bearer qta_fake.secret')
  assert(!result.stdout.includes('qta_fake.secret'))
})

test('桥调用传递固定 requestId，并可按回执查询而不重新执行',async t=>{
  const {dir,file}=key();t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const f=await fixture((req,res,requestBody)=>{
    res.setHeader('content-type','application/json')
    if(req.url==='/api/bridge/call'){
      const body=JSON.parse(requestBody||'{}')
      return res.end(JSON.stringify({id:'job1',requestId:body.requestId,state:'succeeded',ok:true,
        result:{tool:body.tool,result:{ok:true},draftId:'d1',rev:3}}))
    }
    if(req.url==='/api/bridge/receipt/req-fixed')return res.end(JSON.stringify({requestId:'req-fixed',state:'succeeded',ok:true}))
    res.statusCode=404;res.end(JSON.stringify({error:'not found'}))
  })
  t.after(()=>{f.server.closeAllConnections();return new Promise(resolve=>f.server.close(resolve))})
  const called=await run(f.base,file,['call','validate_document','{}','--request-id','req-fixed'])
  assert.equal(called.status,0,called.stderr)
  const callRequest=f.requests.find(x=>x.url==='/api/bridge/call')
  assert.equal(JSON.parse(callRequest.body).requestId,'req-fixed')
  assert.equal(JSON.parse(called.stdout).requestId,'req-fixed')
  const receipt=await run(f.base,file,['receipt','req-fixed'])
  assert.equal(receipt.status,0,receipt.stderr)
  assert.equal(JSON.parse(receipt.stdout).state,'succeeded')
  assert.equal(f.requests.filter(x=>x.url==='/api/bridge/call').length,1)
})

test('export 同时保存 HTML 与不包含正文的 manifest',async t=>{
  const {dir,file}=key();t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const manifest={version:1,artifactId:'art_test',docHash:'a'.repeat(64),htmlHash:'b'.repeat(64),images:[],downloads:[]}
  const f=await fixture((req,res,requestBody)=>{
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({id:'job1',requestId:JSON.parse(requestBody).requestId,ok:true,state:'succeeded',result:{
      tool:'export_wechat_html',draftId:'d1',rev:7,output:{html:'<!DOCTYPE html><meta charset="utf-8"><p>正文</p>'},
      result:{ready:true,images:2,issues:[],manifest},
    }}))
  })
  t.after(()=>{f.server.closeAllConnections();return new Promise(resolve=>f.server.close(resolve))})
  const output=join(dir,'article.html')
  const result=await run(f.base,file,['export',output])
  assert.equal(result.status,0,result.stderr)
  const summary=JSON.parse(result.stdout)
  assert.equal(summary.manifest,output+'.manifest.json')
  const saved=JSON.parse(readFileSync(output+'.manifest.json','utf8'))
  assert.equal(saved.docHash,manifest.docHash)
  assert.equal(saved.draftId,'d1')
  assert.equal(saved.rev,7)
  assert(!JSON.stringify(saved).includes('正文'))
})

test('mp-create 从导出 manifest 创建绑定 rev/docHash 的幂等微信任务',async t=>{
  const {dir,file}=key();t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const manifest={artifactId:'art_test',draftId:'draft_abc',rev:7,docHash:'a'.repeat(64),
    meta:{title:'标题',author:'钱塘化韵',digest:'摘要'},images:[{},{}]}
  const manifestPath=join(dir,'article.manifest.json');writeFileSync(manifestPath,JSON.stringify(manifest))
  const f=await fixture((req,res)=>{
    res.setHeader('content-type','application/json')
    if(req.url==='/api/wechat/draft-jobs')return res.end(JSON.stringify({jobId:'mpj_test',state:'created',draftId:'draft_abc'}))
    res.statusCode=404;res.end(JSON.stringify({error:'not found'}))
  })
  t.after(()=>{f.server.closeAllConnections();return new Promise(resolve=>f.server.close(resolve))})
  const result=await run(f.base,file,['mp-create',manifestPath,'--ownership','agent-test'])
  assert.equal(result.status,0,result.stderr)
  assert.equal(JSON.parse(result.stdout).jobId,'mpj_test')
  const request=f.requests.find(x=>x.url==='/api/wechat/draft-jobs')
  const body=JSON.parse(request.body)
  assert.equal(body.draftId,'draft_abc')
  assert.equal(body.sourceRev,7)
  assert.equal(body.docHash,manifest.docHash)
  assert.equal(body.exportId,'art_test')
  assert.deepEqual(body.expected,{title:'标题',author:'钱塘化韵',digest:'摘要',imageCount:2,attributionRequired:false})
  assert.equal(body.idempotencyKey,`mp_draft_abc_7_${'a'.repeat(12)}`)
})

test('微信任务 CLI 可查询、推进状态、写保存回执并提交重载核验',async t=>{
  const {dir,file}=key();t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const f=await fixture((req,res)=>{
    res.setHeader('content-type','application/json')
    if(req.method==='GET')return res.end(JSON.stringify({jobId:'mpj_test',state:'created'}))
    return res.end(JSON.stringify({jobId:'mpj_test',ok:true,state:req.url.endsWith('/verify')?'verified':'saved_unverified'}))
  })
  t.after(()=>{f.server.closeAllConnections();return new Promise(resolve=>f.server.close(resolve))})
  for(const args of [
    ['mp-state','mpj_test'],
    ['mp-progress','mpj_test','editor_ready'],
    ['mp-receipt','mpj_test',JSON.stringify({commandId:'cmd-save',step:'save_draft',ok:true,state:'saved_unverified',remoteAppmsgId:'12345'})],
    ['mp-verify','mpj_test',JSON.stringify({commandId:'cmd-verify',observed:{reloaded:true,title:'标题',author:'钱塘化韵',digest:'摘要',imageCount:2,dataImageCount:0,coverPresent:true}})],
  ]){
    const result=await run(f.base,file,args)
    assert.equal(result.status,0,args[0]+': '+result.stderr)
  }
  assert(f.requests.some(x=>x.method==='GET'&&x.url==='/api/wechat/draft-jobs/mpj_test'))
  assert(f.requests.some(x=>x.url==='/api/wechat/draft-jobs/mpj_test/state'&&JSON.parse(x.body).state==='editor_ready'))
  assert(f.requests.some(x=>x.url==='/api/wechat/draft-jobs/mpj_test/receipt'&&JSON.parse(x.body).commandId==='cmd-save'))
  assert(f.requests.some(x=>x.url==='/api/wechat/draft-jobs/mpj_test/verify'&&JSON.parse(x.body).commandId==='cmd-verify'))
})

test('蓝奏 CLI 上传带真实文件指纹，并可显式切换和提交浏览器备用结果',async t=>{
  const {dir,file}=key();t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const upload=join(dir,'试题.pdf');writeFileSync(upload,Buffer.from('abc'))
  const f=await fixture((req,res)=>{
    res.setHeader('content-type','application/json')
    if(req.url==='/api/lanzou/batch')return res.end(JSON.stringify({operationId:'op_test',state:'verification_failed',links:[],failures:[]}))
    return res.end(JSON.stringify({operationId:'op_test',state:req.url.endsWith('/browser-result')?'succeeded':'browser_fallback_pending'}))
  })
  t.after(()=>{f.server.closeAllConnections();return new Promise(resolve=>f.server.close(resolve))})
  const commands=[
    ['lanzou','draft_abc','op_test',upload,'--mode','separate','--code','auto'],
    ['lanzou-job','op_test'],
    ['lanzou-fallback','op_test','--reason','清单不符'],
    ['lanzou-browser-result','op_test',JSON.stringify({links:[{url:'https://example.org/s/a',files:[{name:'试题.pdf',size:3,fileId:'f1'}]}]})],
  ]
  for(const args of commands){const result=await run(f.base,file,args);assert.equal(result.status,0,args[0]+': '+result.stderr)}
  const sent=f.requests.find(x=>x.url==='/api/lanzou/batch')
  assert.match(sent.headers['content-type'],/^multipart\/form-data; boundary=/)
  const match=sent.body.match(/name="payload"\r\n\r\n(\{.*?\})\r\n/)
  assert(match,'multipart 缺少 payload')
  const payload=JSON.parse(match[1])
  assert.equal(payload.operationId,'op_test')
  assert.equal(payload.draftId,'draft_abc')
  assert.equal(payload.mode,'separate')
  assert.equal(payload.items[0].size,3)
  assert.match(payload.items[0].sha256,/^[a-f0-9]{64}$/)
  assert(sent.body.includes('abc'))
  const fallback=f.requests.find(x=>x.url==='/api/lanzou/jobs/op_test/fallback')
  assert.equal(JSON.parse(fallback.body).reason,'清单不符')
  const browser=f.requests.find(x=>x.url==='/api/lanzou/jobs/op_test/browser-result')
  assert.equal(JSON.parse(browser.body).links[0].files[0].fileId,'f1')
})

test('lanzou-save 只把完全核验的任务链接写回原草稿',async t=>{
  const {dir,file}=key();t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let state='succeeded'
  const links=[{name:'试题',url:'https://example.org/s/a',code:'ab12',term:0,files:[{name:'a.pdf',size:3,fileId:'f1'}]}]
  const f=await fixture((req,res,requestBody)=>{
    res.setHeader('content-type','application/json')
    if(req.url==='/api/lanzou/jobs/op_test')return res.end(JSON.stringify({operationId:'op_test',draftId:'draft_abc',state,verification:{ok:state==='succeeded'},links}))
    if(req.url==='/api/bridge/call')return res.end(JSON.stringify({id:'job-save',requestId:JSON.parse(requestBody).requestId,ok:true,result:{tool:'set_download_links',draftId:'draft_abc',rev:8,result:{links}}}))
    res.statusCode=404;res.end(JSON.stringify({error:'not found'}))
  })
  t.after(()=>{f.server.closeAllConnections();return new Promise(resolve=>f.server.close(resolve))})
  const saved=await run(f.base,file,['lanzou-save','op_test','--worker-id','worker1'])
  assert.equal(saved.status,0,saved.stderr)
  const call=f.requests.find(x=>x.url==='/api/bridge/call')
  const body=JSON.parse(call.body)
  assert.equal(body.tool,'set_download_links')
  assert.equal(body.draftId,'draft_abc')
  assert.equal(body.workerId,'worker1')
  assert.equal(body.requestId,'lanzou-save:op_test')
  assert.deepEqual(body.args.links,links)
  state='verification_failed'
  const rejected=await run(f.base,file,['lanzou-save','op_test'])
  assert.notEqual(rejected.status,0)
  assert.equal(f.requests.filter(x=>x.url==='/api/bridge/call').length,1)
})
