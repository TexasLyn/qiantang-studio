import {saveTrace} from './trace-store.js'
import http from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes, timingSafeEqual,createHash} from 'node:crypto'
import fs from 'node:fs'
import {join,extname} from 'node:path'
import {homedir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {createAuth} from './auth.js'
import {BridgeHub} from './bridge-hub.js'
import {gateway,handleAgent,SKILL_SLUGS,resolveProvider,providerLabel,discoverModels,uploadBatch} from './services.js'
import {handlePiStream} from './pi-gateway.js'
import {initMaterialsTable,handleMaterialsRoute} from './materials-service.js'
import {parseMultipartAll} from './multipart.js'
import {createWechatDraftJobs} from './wechat-draft-jobs.js'
import {createLanzouJobs} from './lanzou-jobs.js'
import {validateLanzouResult} from './admin/lanzou-verification.js'
import {createJobRoutes} from './job-routes.js'

const root=fileURLToPath(new URL('.',import.meta.url)), env=process.env
const data=env.QTH_DATA||join(root,'.data'), port=Number(env.PORT||8260)
process.umask(0o077)
fs.mkdirSync(join(data,'files'),{recursive:true})
const pwFile=join(data,'管理员口令.txt')
const token=()=>randomBytes(24).toString('base64url')
if(!env.ADMIN_PASSWORD&&!fs.existsSync(pwFile)) fs.writeFileSync(pwFile,token(),{flag:'wx'})
const password=env.ADMIN_PASSWORD||fs.readFileSync(pwFile,'utf8').trim()
if(password.length<12) throw Error('管理员口令至少 12 位')
const hash=b=>createHash('sha256').update(b).digest()
const db=new DatabaseSync(join(data,'studio.sqlite'))
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, rev INTEGER, updated INTEGER, title TEXT, body TEXT);
CREATE TABLE IF NOT EXISTS papers(id TEXT PRIMARY KEY, rev INTEGER, updated INTEGER, snapshot TEXT);
CREATE TABLE IF NOT EXISTS audit(id TEXT, rev INTEGER, time INTEGER, action TEXT);
CREATE TABLE IF NOT EXISTS agent_threads(id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, title TEXT, updated INTEGER NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_agent_threads_draft ON agent_threads(draft_id, updated DESC);`)
initMaterialsTable(db)
const auth=createAuth({
  databasePath:join(data,'auth.sqlite'),
  agentKeysPath:env.QTH_AGENT_KEYS_FILE||join(env.HOME||homedir(),'.config','qiantangchem','agent-keys.json'),
  secureCookie:env.COOKIE_SECURE==='1'
})
const attempts=new Map()
// 外部代理桥：工作台页内「化韵助手」工具（admin/tools.js）靠 SSE 转给已登录的 admin 页面执行，
// 外部已登录脚本 POST /api/bridge/call 即可调到全部工具；见 docs/AGENT-BRIDGE.md。
const bridge=new BridgeHub({db}), bridgeConnections=new Map()
const wechatDraftJobs=createWechatDraftJobs(db)
const lanzouJobs=createLanzouJobs(db)
lanzouJobs.recover()
const jobRoutes=createJobRoutes({db,wechatDraftJobs,lanzouJobs,uploadBatch,validateLanzouResult,env,fail})
const bridgeReadTools=new Set([
  'get_document','get_outline','get_selection','list_components','get_component_schema',
  'list_assets','read_exam_pages','read_page','validate_document','get_document_diff','load_skill',
  'list_materials','search_materials','get_material_info','read_material','inspect_material_visual','cite_material',
  'discover_tools','render_preview','export_wechat_html'
])
function bridgeSse(res,event,data){res.write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n')}
const mime={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html','.woff2':'font/woff2','.png':'image/png','.svg':'image/svg+xml','.wasm':'application/wasm','.pdf':'application/pdf','.jpg':'image/jpeg','.webp':'image/webp'}
function fail(status,message){throw Object.assign(Error(message),{status})}
async function read(req,max=4e6){
  const chunks=[]
  let n=0
  for await(const chunk of req){n+=chunk.length;if(n>max) fail(413,'文件过大，请拆分导入');chunks.push(chunk)}
  return Buffer.concat(chunks)
}
async function json(req,max=4e6){
  const b=await read(req,max)
  try{return JSON.parse(b)}catch{fail(400,'无法读取请求')}
}
const asset=/^[a-f0-9]{64}\.(jpg|png|webp|pdf)$/
const filePath=key=>join(data,'files',key)
function snapshot(doc){
  const title=String(doc.meta.title).trim()
  if(!title||title.length>150)fail(400,'请填写 150 字以内的标题')
  const links=[]
  for(const raw of Array.isArray(doc.links)?doc.links:[]){
    if(!raw||typeof raw!=='object')continue
    const url=String(raw.url||'').trim()
    if(!url)continue
    if(!validLink(url))fail(400,'请检查下载链接，需为 HTTPS')
    links.push({name:String(raw.name||'').slice(0,150),url,code:String(raw.code||'').slice(0,40)})
  }
  const primary=links[0]||null
  let url=String(doc.link||'').trim()||(primary?primary.url:'')
  if(url&&!validLink(url))fail(400,'请检查下载链接，需为 HTTPS')
  let code=''
  if(url){code=String(doc.code||'').trim().slice(0,40);if(!code&&primary&&primary.url===url)code=primary.code}
  const files=(doc.pdfs||[]).map(({key,name})=>{
    if(!asset.test(key)||!key.endsWith('.pdf')||!fs.existsSync(filePath(key)))fail(400,'PDF 原件缺失')
    return {key,name:String(name).slice(0,150)}
  })
  if(!files.length&&!url)fail(400,'请先添加 PDF 或分享链接')
  return {title,url,code,digest:String(doc.meta.digest||'').slice(0,300),files,...(links.length?{links}:{})}
}
function validLink(s){try{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password}catch{return false}}
const legacy='00-util 05-icons 10-brand 12-assets 15-markdown 20-model 30-render 65-docx'.split(' ').map(x=>x+'.js')
const vendors={'/vendor/qr.js':'qrcode-generator/dist/qrcode.mjs','/vendor/zip.js':'fflate/esm/browser.js'}
const server=http.createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname, method=req.method
  function send(value,status=200){
    res.writeHead(status,{'Content-Type':'application/json;charset=utf-8'})
    res.end(JSON.stringify(value))
  }
  function file(name){
    if(!fs.existsSync(name)||!fs.statSync(name).isFile())fail(404,'文件不存在')
    res.writeHead(200,{'Content-Type':mime[extname(name)]||'application/octet-stream','Content-Length':fs.statSync(name).size})
    fs.createReadStream(name).on('error',()=>res.destroy()).pipe(res)
  }
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https:; worker-src 'self' blob:; connect-src 'self' https: http://localhost:* http://127.0.0.1:* data: blob:")
  try{
    const origin=env.PUBLIC_ORIGIN||'http://'+req.headers.host
    if(!env.PUBLIC_ORIGIN&&!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host))fail(403,'未知站点')
    const validCsrf=req.headers['x-studio']==='1'||(path==='/api/stream'&&req.headers.authorization==='Bearer qth-studio')
    if(method!=='GET'&&method!=='HEAD'&&(req.headers.origin!==origin||!validCsrf))fail(403,'请从本站操作')
    const identity=auth.authenticate({cookie:req.headers.cookie,authorization:req.headers.authorization==='Bearer qth-studio'?undefined:req.headers.authorization})
    const admin=identity?.type==='human'
    if(path==='/api/login'&&method==='POST'){
      const addr=req.socket.remoteAddress
      const list=(attempts.get(addr)||[]).filter(x=>x>Date.now()-60000)
      if(list.length>=8)fail(429,'尝试过多，请一分钟后重试')
      attempts.set(addr,[...list,Date.now()])
      if(!timingSafeEqual(hash(String((await json(req)).password)),hash(password)))fail(401,'口令有误')
      attempts.delete(addr)
      auth.logoutHumanSession(req.headers.cookie)
      const session=auth.createHumanSession({subject:'admin'})
      res.setHeader('Set-Cookie',session.cookie)
      return send({ok:true})
    }
    if(method==='GET'){
      const site={'/':'index.html','/index.html':'index.html','/papers':'papers.html','/papers.html':'papers.html','/paper.html':'paper.html','/originals.html':'originals.html','/original.html':'original.html','/library.html':'library.html','/checkout.html':'checkout.html','/order-result.html':'order-result.html','/redeem.html':'redeem.html','/about.html':'about.html','/overview.html':'overview.html','/states.html':'states.html'}
      if(Object.hasOwn(site,path))return file(join(root,'website',site[path]))
      if(/^\/_site\/(styles\.css|app\.js|assets\/(brand|fonts|preview)\/[\w@.-]+\.(png|svg|woff2|jpg|css))$/.test(path))return file(join(root,'website',path.slice(7)))
      const pub={'/login':'login.html','/site.js':'site.js','/site.css':'site.css','/login.js':'login.js'}
      if(Object.hasOwn(pub,path))return file(join(root,'public',pub[path]))
      if(/^\/assets\/(brand|fonts)\/[\w@.-]+\.(png|svg|woff2)$/.test(path)||path==='/css/fonts.css')return file(join(root,'../公众号编辑器',path))
      if(path==='/api/papers')return send(db.prepare('SELECT * FROM papers ORDER BY updated DESC').all().map(({snapshot,...p})=>{
        const {files,...body}=JSON.parse(snapshot)
        return {...p,...body,files:files.map((f,i)=>({name:f.name,href:'/download/'+p.id+'/'+p.rev+'/'+i}))}
      }))
      const dl=path.match(/^\/download\/([\w-]+)\/(\d+)\/(\d+)$/)
      if(dl){
        const row=db.prepare('SELECT snapshot FROM papers WHERE id=? AND rev=?').get(dl[1],dl[2])
        const f=row&&JSON.parse(row.snapshot).files[Number(dl[3])]
        if(!f)fail(404,'资源已下架或已更新，请回试卷库查看')
        res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(f.name))
        return file(filePath(f.key))
      }
      if(path==='/admin'||path==='/admin/'){
        if(!admin){res.writeHead(302,{Location:'/login'});return res.end()}
        return file(join(root,'admin/index.html'))
      }
    }
    if(!identity)fail(401,'登录已失效，请在新标签页登录后重试')
    const draftRead=(method==='GET'||method==='HEAD')&&(
      path==='/api/state'||path.startsWith('/api/draft/')||path.startsWith('/media/')||
      path==='/api/skills'||path.startsWith('/api/skills/')||path.startsWith('/api/materials')||
      path==='/api/threads'||path.startsWith('/api/threads/')
    )
    if(identity.type==='agent'&&draftRead&&!auth.hasScope(identity,'draft:read'))fail(403,'缺少 draft:read 权限')
    if(identity.type==='agent'&&path.startsWith('/api/publish/'))fail(403,'发布接口仅限人类管理员')
    const draftWrite=(method==='PUT'&&(path.startsWith('/api/draft/')||path.startsWith('/api/threads/')||path.startsWith('/api/materials')))||
      (method==='DELETE'&&(path.startsWith('/api/threads/')||path.startsWith('/api/materials')))||
      (method==='PATCH'&&path.startsWith('/api/materials'))||
      (method==='POST'&&(path==='/api/media'||path.startsWith('/api/materials')))
    if(identity.type==='agent'&&draftWrite&&!auth.hasScope(identity,'draft:write'))fail(403,'缺少 draft:write 权限')
    if(identity.type==='agent'&&path.startsWith('/api/lanzou')&&!auth.hasScope(identity,'lanzou:write'))fail(403,'缺少 lanzou:write 权限')
    if(identity.type==='agent'&&path.startsWith('/api/wechat')&&!auth.hasScope(identity,'wechat:draft'))fail(403,'缺少 wechat:draft 权限')
    if(identity.type==='agent'&&(path==='/api/wechat/draft-jobs'||path.startsWith('/api/wechat/draft-jobs/'))&&!auth.hasScope(identity,'draft:read'))fail(403,'缺少 draft:read 权限')
    if(['/api/bridge/events','/api/bridge/stream','/api/bridge/announce','/api/bridge/result'].includes(path)&&identity.type!=='human')fail(403,'桥接工作端仅限人类管理员')
    if(identity.type==='agent'&&path.startsWith('/api/bridge/receipt/')&&(!auth.hasScope(identity,'bridge:call')||!auth.hasScope(identity,'draft:read')))fail(403,'缺少 bridge:call 或 draft:read 权限')
    if(method==='HEAD'&&path.startsWith('/media/')&&asset.test(path.slice(7))){
      const name=filePath(path.slice(7))
      if(!fs.existsSync(name))fail(404,'文件不存在')
      res.writeHead(200,{'Content-Type':mime[extname(name)]||'application/octet-stream','Content-Length':fs.statSync(name).size})
      return res.end()
    }
    if(method==='PUT'&&path.startsWith('/api/traces/')){
      saveTrace(data,path.slice('/api/traces/'.length),await json(req,8*1024*1024),fail)
      return send({ok:true})
    }
    if(path.startsWith('/api/materials')){
      const handled=await handleMaterialsRoute(req,res,{db,dataDir:data,read,send,fail,hash})
      if(handled!==false)return
    }
    if(method==='GET'){
      const lanzouJobMatch=path.match(/^\/api\/lanzou\/jobs\/([^/]+)$/)
      if(lanzouJobMatch)return send(jobRoutes.getLanzou(decodeURIComponent(lanzouJobMatch[1])))
      const wechatJobMatch=path.match(/^\/api\/wechat\/draft-jobs\/([^/]+)$/)
      if(wechatJobMatch)return send(jobRoutes.getWechat(decodeURIComponent(wechatJobMatch[1])))
      if(/^\/admin\/[\w-]+\.(css|js)$/.test(path))return file(join(root,path))
      if(path==='/api/bridge/events'||path==='/api/bridge/stream'){
        const url=new URL(req.url,'http://localhost')
        const workerId=url.searchParams.get('workerId')||'', connectionId=url.searchParams.get('connectionId')||''
        if(!workerId||!connectionId)fail(400,'请提供 workerId 和 connectionId')
        res.writeHead(200,{'Content-Type':'text/event-stream;charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'})
        res.write('retry: 1500\n\n')
        const previous=bridgeConnections.get(workerId)
        bridge.connect({workerId,connectionId,send:(event,data)=>bridgeSse(res,event,data)})
        bridgeConnections.set(workerId,{connectionId,res})
        if(previous)try{previous.res.end()}catch{}
        const ping=setInterval(()=>{try{res.write(': ping\n\n')}catch{}},20000)
        res.on('close',()=>{
          clearInterval(ping)
          const current=bridgeConnections.get(workerId)
          if(current?.connectionId===connectionId)bridgeConnections.delete(workerId)
          bridge.disconnect({workerId,connectionId})
        })
        return
      }
      if(path==='/api/bridge/status'){
        const status=bridge.status(), worker=status.workers.length===1?status.workers[0]:null
        return send({...status,connectedAt:worker?worker.connectedAt:null,draftId:worker?worker.draftId:'',title:worker?worker.title:'',tools:worker?worker.tools:[]})
      }
      const receiptMatch=path.match(/^\/api\/bridge\/receipt\/([^/]+)$/)
      if(receiptMatch){
        const receipt=bridge.receipt(decodeURIComponent(receiptMatch[1]))
        if(!receipt)fail(404,'桥接回执不存在')
        return send(receipt)
      }
      if(legacy.includes(path.slice(8))&&path.startsWith('/legacy/'))return file(join(root,'../公众号编辑器/js',path.slice(8)))
      if(path==='/vendor/pi-agent-core.js')return file(join(root,'vendor/pi-agent-core.js'))
      if(Object.hasOwn(vendors,path))return file(join(root,'node_modules',vendors[path]))
      if(/^\/pdf\/(build|cmaps|standard_fonts|wasm)\/[\w.-]+$/.test(path))return file(join(root,'node_modules/pdfjs-dist',path.slice(5)))
      if(path.startsWith('/media/')&&asset.test(path.slice(7)))return file(filePath(path.slice(7)))
      if(path==='/api/skills'){
        const list=SKILL_SLUGS.map(slug=>{
          const f=join(root,'skills',slug,'SKILL.md')
          if(!fs.existsSync(f))return null
          const raw=fs.readFileSync(f,'utf8')
          const desc=raw.match(/^description:\s*(.+)$/m)?.[1]?.trim()||''
          const heading=raw.match(/^#\s+(.+)$/m)?.[1]?.trim()||slug
          return {id:slug,label:heading,description:desc}
        }).filter(Boolean)
        return send({skills:list})
      }
      if(path.startsWith('/api/skills/')){
        const slug=path.slice('/api/skills/'.length)
        if(!SKILL_SLUGS.includes(slug))fail(404,'技能不存在')
        const file=join(root,'skills',slug,'SKILL.md')
        if(!fs.existsSync(file))fail(404,'技能不存在')
        return send({content:fs.readFileSync(file,'utf8')})
      }
      if(path==='/api/threads'){
        const draftId=new URL(req.url,'http://localhost').searchParams.get('draftId')||''
        if(draftId&&!/^[\w-]{6,80}$/.test(draftId))fail(400,'草稿标识无效')
        const rows=draftId
          ?db.prepare('SELECT id,draft_id,title,updated,body FROM agent_threads WHERE draft_id=? ORDER BY updated DESC LIMIT 40').all(draftId)
          :db.prepare('SELECT id,draft_id,title,updated,body FROM agent_threads ORDER BY updated DESC LIMIT 40').all()
        return send({threads:rows.map(r=>{
          let turnCount=0,preview=''
          try{
            const parsed=JSON.parse(r.body)
            const items=Array.isArray(parsed?.items)?parsed.items:[]
            turnCount=items.filter(x=>x?.type==='user_message').length
            const lastUser=[...items].reverse().find(x=>x?.type==='user_message')
            preview=String(lastUser?.text||'').slice(0,80)
          }catch{}
          return {id:r.id,draftId:r.draft_id,title:r.title||'新对话',updated:r.updated,turnCount,preview}
        })})
      }
      if(path==='/api/models'){
        const provider=new URL(req.url,'http://localhost').searchParams.get('provider')||''
        if(provider!=='magpie'&&provider!=='newapi')fail(400,'不支持的模型服务')
        const cfg=resolveProvider(provider,env)
        if(!cfg)fail(502,'尚未配置 '+providerLabel(provider))
        const catalog=await discoverModels(cfg,new URL(req.url,'http://localhost').searchParams.get('refresh')==='1')
        return send({...catalog,defaultModel:cfg.model||''})
      }
      if(path==='/api/state'){
        const autoModel='自动选择', newapiUrl=(env.NEW_API_URL||'').trim(), magpieUrl=(env.MAGPIE_URL||'').trim()
        return send({
          drafts:db.prepare('SELECT d.id,d.rev,d.updated,d.title,p.rev AS live FROM drafts d LEFT JOIN papers p ON p.id=d.id ORDER BY d.updated DESC').all(),
          ...(newapiUrl?{newapi:(env.NEW_API_MODEL||'').trim()||autoModel}:{}),
          magpie:magpieUrl?((env.MAGPIE_MODEL||'').trim()||autoModel):'',lanzou:!!env.LANZOU_UPLOAD_URL,wechat:!!env.WECHAT_ACCESS_TOKEN
        })
      }
    }
    if(method==='POST'){
      const lanzouAction=path.match(/^\/api\/lanzou\/jobs\/([^/]+)\/(fallback|browser-result)$/)
      if(lanzouAction){
        const operationId=decodeURIComponent(lanzouAction[1]),body=await json(req)
        return send(lanzouAction[2]==='fallback'?jobRoutes.fallbackLanzou(operationId,body):jobRoutes.browserLanzouResult(operationId,body))
      }
      if(path==='/api/wechat/draft-jobs')return send(jobRoutes.createWechat(await json(req)))
      const wechatAction=path.match(/^\/api\/wechat\/draft-jobs\/([^/]+)\/(state|receipt|verify)$/)
      if(wechatAction){
        const jobId=decodeURIComponent(wechatAction[1]),action=wechatAction[2],body=await json(req)
        if(action==='state')return send(jobRoutes.markWechatState(jobId,body))
        if(action==='receipt')return send(jobRoutes.recordWechatReceipt(jobId,body))
        return send(jobRoutes.verifyWechat(jobId,body))
      }
      if(path==='/api/bridge/announce'){
        const body=await json(req,4*1024*1024)
        bridge.announce({
          workerId:String(body?.workerId||''),connectionId:String(body?.connectionId||''),
          draftId:String(body?.draftId||''),title:String(body?.title||''),
          tools:Array.isArray(body?.tools)?body.tools:[]
        })
        return send({ok:true})
      }
      if(path==='/api/bridge/result'){
        const body=await json(req,32*1024*1024)
        bridge.result({
          id:String(body?.id||''),workerId:String(body?.workerId||''),connectionId:String(body?.connectionId||''),
          ok:body?.ok!==false,result:body?.result??null,error:String(body?.error||'')
        })
        return send({ok:true})
      }
      if(path==='/api/bridge/call'){
        const body=await json(req,1024*1024)
        const tool=String(body?.tool||'').trim()
        if(!tool)fail(400,'请提供 tool')
        if(identity.type==='agent'){
          if(!auth.hasScope(identity,'bridge:call'))fail(403,'缺少 bridge:call 权限')
          const scope=bridgeReadTools.has(tool)?'draft:read':'draft:write'
          if(!auth.hasScope(identity,scope))fail(403,'缺少 '+scope+' 权限')
        }
        const requestId=String(body?.requestId||'').trim()||token()
        const payload=await bridge.call({
          requestId,tool,args:body?.args&&typeof body.args==='object'?body.args:{},
          draftId:String(body?.draftId||''),workerId:String(body?.workerId||''),timeoutMs:body?.timeoutMs
        })
        return send(payload)
      }
      if(path==='/api/agent')return await handleAgent(res,await json(req),send)
      if(path==='/api/stream')return await handlePiStream(res,await json(req,18*1024*1024),send)
      if(path==='/api/logout'){auth.logoutHumanSession(req.headers.cookie);res.setHeader('Set-Cookie','qts_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict'+(env.COOKIE_SECURE==='1'?'; Secure':''));return send({ok:true})}
      if(path==='/api/media'){
        const b=await read(req,80*1024*1024)
        const sig=b.subarray(0,12).toString('hex')
        const ext=sig.startsWith('255044462d')?'pdf':sig.startsWith('89504e470d0a1a0a')?'png':sig.startsWith('ffd8ff')?'jpg':sig.startsWith('52494646')&&sig.endsWith('57454250')?'webp':''
        if(!ext)fail(400,'仅支持 PDF、PNG、JPEG、WebP')
        const key=hash(b).toString('hex')+'.'+ext
        if(!fs.existsSync(filePath(key)))fs.writeFileSync(filePath(key),b)
        return send({key})
      }
      if(['/api/ai','/api/lanzou','/api/wechat'].includes(path)){
        const body=await read(req,32e6)
        return send(await gateway(path,body,key=>{
          if(!asset.test(key)||!key.endsWith('.pdf'))fail(400,'请指定有效 PDF')
          return fs.readFileSync(filePath(key))
        }))
      }
      if(path==='/api/lanzou/batch'){
        if(!env.LANZOU_UPLOAD_URL)fail(502,'尚未配置蓝奏云上传服务')
        const raw=await read(req,110*1024*1024)
        const ct=String(req.headers['content-type']||'')
        const boundary=/boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(ct)
        if(!/^multipart\/form-data/i.test(ct)||!boundary)fail(400,'请求需为 multipart/form-data')
        const parts=parseMultipartAll(raw,boundary[1]||boundary[2])
        const payloadPart=parts.find(p=>p.name==='payload'&&!p.filename)
        let payload
        try{payload=JSON.parse(payloadPart?payloadPart.data.toString('utf8'):'')}catch{fail(400,'请求格式不正确')}
        if(!payload||typeof payload!=='object'||!Array.isArray(payload.items)||!payload.items.length)fail(400,'请选择要上传的文件')
        if(payload.items.length>20)fail(400,'单次最多上传 20 个文件')
        if(!['combine','separate'].includes(payload.mode))fail(400,'请选择打包方式')
        if(payload.mode==='combine'&&payload.items.length>5)fail(400,'合并分享最多放 5 个文件，请少选一些或改为每个文件单独分享')
        const options={
          mode:payload.mode,
          term:payload.term,
          code:typeof payload.code==='string'?payload.code:'auto',
          name:typeof payload.name==='string'?payload.name.slice(0,120):undefined,
        }
        const fileParts=parts.filter(p=>p.name==='file'&&p.filename)
        const files=[];let idx=0
        for(const item of payload.items){
          if(!item||typeof item.name!=='string'||!item.name.trim())fail(400,'文件名称不正确')
          const name=item.name.trim().slice(0,150)
          if(item.key){
            if(!asset.test(item.key)||!fs.existsSync(filePath(item.key)))fail(400,'原件不存在：'+name)
            files.push({name,bytes:fs.readFileSync(filePath(item.key))})
          }else{
            const part=fileParts[idx++]
            if(!part)fail(400,'缺少文件内容：'+name)
            files.push({name,bytes:part.data})
          }
        }
        if(idx!==fileParts.length)fail(400,'文件数量与清单不一致')
        if(payload.operationId!==undefined){
          const controller=new AbortController()
          const onClose=()=>{if(!res.writableEnded)controller.abort()}
          res.on('close',onClose)
          try{return send(await jobRoutes.uploadLanzou({payload,files,options,signal:controller.signal}))}
          finally{res.off('close',onClose)}
        }
        return send(await uploadBatch(files,options,env))
      }
    }
    const threadMatch=path.match(/^\/api\/threads\/([\w-]{6,80})$/)
    if(threadMatch){
      const tid=threadMatch[1]
      if(method==='GET'){
        const row=db.prepare('SELECT id,draft_id,title,updated,body FROM agent_threads WHERE id=?').get(tid)
        if(!row)fail(404,'会话不存在')
        return send({id:row.id,draftId:row.draft_id,title:row.title,updated:row.updated,thread:JSON.parse(row.body)})
      }
      if(method==='PUT'){
        const raw=await read(req,2*1024*1024)
        let input
        try{input=JSON.parse(raw)}catch{fail(400,'无法读取会话数据')}
        const draftId=String(input?.draftId||'')
        if(!/^[\w-]{6,80}$/.test(draftId))fail(400,'草稿标识无效')
        if(!input?.thread||typeof input.thread!=='object'||Array.isArray(input.thread))fail(400,'会话数据格式无效')
        const title=String(input.title||input.thread.title||'新对话').slice(0,120)
        const now=Date.now()
        db.prepare('INSERT OR REPLACE INTO agent_threads VALUES(?,?,?,?,?)').run(tid,draftId,title,now,JSON.stringify(input.thread))
        return send({ok:true,updated:now})
      }
      if(method==='DELETE'){
        db.prepare('DELETE FROM agent_threads WHERE id=?').run(tid)
        return send({ok:true})
      }
    }
    const match=path.match(/^\/api\/(draft|publish)\/([\w-]{6,80})$/)
    if(match){
      const [,kind,id]=match
      const input=method==='GET'?null:await json(req)
      const row=db.prepare('SELECT * FROM drafts WHERE id=?').get(id)
      if(method==='GET'&&kind==='draft'&&row)return send({rev:row.rev,doc:JSON.parse(row.body)})
      if(input?.rev!==(row?.rev||0))fail(409,'其他窗口已保存新版，请另存副本以免覆盖')
      const now=Date.now()
      if(method==='PUT'&&kind==='draft'){
        const {doc,rev}=input
        if(!Array.isArray(doc?.blocks)||typeof doc.meta?.title!=='string')fail(400,'稿件格式不正确')
        db.prepare('INSERT OR REPLACE INTO drafts VALUES(?,?,?,?,?)').run(id,rev+1,now,doc.meta.title,JSON.stringify(doc))
        return send({rev:rev+1})
      }
      if(kind==='publish'&&row&&['DELETE','POST'].includes(method)){
        if(method==='POST'){
          if(input.confirm!==true)fail(400,'需确认分发授权')
          const body=snapshot(JSON.parse(row.body))
          db.prepare('INSERT OR REPLACE INTO papers VALUES(?,?,?,?)').run(id,row.rev,now,JSON.stringify(body))
        }else db.prepare('DELETE FROM papers WHERE id=?').run(id)
        db.prepare('INSERT INTO audit VALUES(?,?,?,?)').run(id,row.rev,now,method)
        return send({ok:true})
      }
    }
    fail(404,'未找到资源')
  }catch(e){send({error:e.status?e.message:'处理失败，请检查文件或服务配置'},e.status||500)}
})
setInterval(()=>auth.cleanupExpiredSessions(),3600000).unref()
server.listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/admin',env.ADMIN_PASSWORD?'':'管理员口令见 '+pwFile))
