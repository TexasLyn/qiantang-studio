// 蓝奏云上传与下载项管理面板（前端）。后端契约见 docs/LANZOU-UPLOAD-API.md。
// 不 import model.js，避免与 model.js 形成循环依赖；本模块不依赖全局 $ / esc / uid / makeQRDataURL。
import {validateLanzouResult} from './lanzou-verification.js'

const MAX_FILE=20*1024*1024
const MAX_TOTAL=110*1024*1024
const MAX_ITEMS=20
const MAX_COMBINE=5
const PREF_KEY='qt-lanzou-prefs'
const ALNUM=/^[A-Za-z0-9]{4}$/
const STATUS_TEXT={idle:'未上传',up:'上传中…',done:'已上传',error:'上传失败'}

const uidOf=p=>(typeof uid==='function'?uid(p):p+Date.now().toString(36)+Math.random().toString(36).slice(2,8))
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const roleOf=(doc,key)=>(Array.isArray(doc?.blocks)?doc.blocks:[]).find(b=>b&&b.role===key)
const ensureDownloadBlock=d=>{
  const old=roleOf(d,'download')
  if(old){old.hidden=false;return}
  const blocks=d.blocks||(d.blocks=[])
  const idx=blocks.findIndex(b=>b&&b.type==='footer')
  blocks.splice(idx<0?blocks.length:idx,0,{...newBlock('downloads'),role:'download'})
}

export const fmtSize=n=>{
  if(!Number.isFinite(n)||n<=0)return '—'
  if(n<1024)return n+' B'
  if(n<1024*1024)return (n/1024).toFixed(n<10240?1:0)+' KB'
  return (n/1024/1024).toFixed(n<10485760?1:0)+' MB'
}
const termText=t=>Number(t)===7?'7 天':Number(t)===30?'30 天':'永久'

// 解析粘贴的分享文本/链接（与 model.js 的 parseLink 规则一致，本地实现以避免循环依赖）。
export function parseShared(value){
  const raw=String(value||'').trim()
  if(!raw)return {link:'',code:''}
  const url=raw.match(/https:\/\/[^\s，。；、"<>]+/)?.[0]
  if(!url)throw Error('请粘贴 HTTPS 分享链接')
  let u
  try{u=new URL(url)}catch{throw Error('请粘贴 HTTPS 分享链接')}
  if(u.username||u.password)throw Error('链接中不能包含账号信息')
  const code=raw.match(/(?:提取码|密码|访问码)\s*[:：]?\s*([\w-]+)/)?.[1]||u.searchParams.get('code')||u.searchParams.get('pwd')||''
  return {link:u.href,code}
}

// 草稿里的下载项：优先 doc.links；旧稿只有 doc.link/doc.code 时视为一条。
export function normalizeLinks(doc){
  const title=doc?.meta?.title||'资料'
  const list=(Array.isArray(doc?.links)?doc.links:[]).filter(l=>l&&typeof l==='object'&&String(l.url||'').trim())
  const src=list.length?list:(String(doc?.link||'').trim()?[{name:title,url:doc.link,code:doc.code||''}]:[])
  return src.map(l=>({
    id:String(l.id||uidOf('lnk')),
    name:String(l.name||title).slice(0,150),
    url:String(l.url).trim(),
    code:String(l.code||'').slice(0,40),
    term:Number(l.term)||0,
    files:(Array.isArray(l.files)?l.files:[]).map(f=>({name:String(f?.name||''),size:Number(f?.size)||0,fileId:String(f?.fileId||'')})).filter(f=>f.name||f.fileId),
    createdAt:Number(l.createdAt)||Date.now()
  }))
}
export function makeLinkRecord(raw,fallbackName=''){
  return {
    id:String(raw?.id||uidOf('lnk')),
    name:String(raw?.name||fallbackName||'资料').slice(0,150),
    url:String(raw?.url||'').trim(),
    code:String(raw?.code||'').slice(0,40),
    term:Number(raw?.term)||0,
    files:(Array.isArray(raw?.files)?raw.files:[]).map(f=>({name:String(f?.name||''),size:Number(f?.size)||0,fileId:String(f?.fileId||'')})).filter(f=>f.name||f.fileId),
    createdAt:Number(raw?.createdAt)||Date.now()
  }
}
// doc.link / doc.code 始终镜像 doc.links[0]。
export function syncPrimary(doc){
  const first=(Array.isArray(doc.links)?doc.links:[]).find(l=>l&&String(l.url||'').trim())
  doc.link=first?String(first.url):''
  doc.code=first?String(first.code||''):''
  return doc
}

// 批量上传：multipart（payload JSON + 不带 key 的本机文件按顺序 append）。
export async function uploadBatch({mode,code='auto',term=0,name,items},signal){
  const payload={mode,code,term,items:items.map(it=>it.key?{name:it.name,key:it.key}:{name:it.name})}
  if(mode==='combine'&&name)payload.name=name
  const form=new FormData()
  form.append('payload',JSON.stringify(payload))
  for(const it of items)if(!it.key)form.append('file',it.file,it.name)
  let r
  try{
    r=await fetch('/api/lanzou/batch',{method:'POST',headers:{'X-Studio':'1'},body:form,signal})
  }catch(e){
    if(e&&e.name==='AbortError')throw e
    throw Error('连接失败，请检查网络或服务是否在运行。')
  }
  let data={}
  try{data=await r.json()}catch{}
  if(!r.ok)throw Error(String(data&&data.error||'上传失败（HTTP '+r.status+'）'))
  const expectedFiles=items.map(it=>({
    ...(it.name?{name:it.name}:{}),
    ...(Number.isFinite(it.size)?{size:it.size}:Number.isFinite(it.file?.size)?{size:it.file.size}:{}),
    ...(it.sha256?{sha256:it.sha256}:{}),
  }))
  const verification=validateLanzouResult(data,expectedFiles)
  if(!verification.ok)throw Error('上传结果校验失败：'+verification.issues.map(issue=>issue.message).join('；'))
  return data.links
}

async function copyText(text){
  if(!text)throw Error('没有可复制的内容')
  try{await navigator.clipboard.writeText(text);return}
  catch{
    const ta=document.createElement('textarea')
    ta.value=text;ta.style.position='fixed';ta.style.opacity='0'
    document.body.append(ta);ta.select()
    const ok=document.execCommand('copy')
    ta.remove()
    if(!ok)throw Error('复制失败，请手动选择复制')
  }
}
function loadPrefs(){
  const def={mode:'combine',codeMode:'auto',fixed:'',term:0,name:'',nameTouched:false}
  try{
    const raw=JSON.parse(localStorage.getItem(PREF_KEY)||'{}')
    const p={...def,...(raw&&typeof raw==='object'?raw:{})}
    if(!['combine','separate'].includes(p.mode))p.mode=def.mode
    if(!['auto','none','fixed'].includes(p.codeMode))p.codeMode=def.codeMode
    if(![0,7,30].includes(Number(p.term)))p.term=0
    p.term=Number(p.term)
    p.fixed=String(p.fixed||'').replace(/[^A-Za-z0-9]/g,'').slice(0,4)
    p.name=String(p.name||'').slice(0,120)
    return p
  }catch{return def}
}
function savePrefs(p){try{localStorage.setItem(PREF_KEY,JSON.stringify(p))}catch{}}
const qrOf=url=>{try{return typeof makeQRDataURL==='function'?(makeQRDataURL(url)||''):''}catch{return ''}}
const shareTextOf=l=>l.name+'\n'+l.url+(l.code?' 提取码：'+l.code:'')

export function openNetdisk(api,ctx){
  const {modal,area,error,closeDialog,dialog}=ctx
  modal('资料下载 · 网盘与下载卡','<div id="lz-root" class="lz"></div>',true)
  const root=area.querySelector('#lz-root')
  if(!root)return
  const alive=()=>root.isConnected
  const doc=api.doc // 仅用作打开时的初始快照；提交后 api.doc 会换成新对象
  const prefs=loadPrefs()
  const links=normalizeLinks(doc)
  const uploaded=new Set(links.flatMap(l=>l.files.map(f=>f.name)))
  const rows=(doc.pdfs||[]).map(p=>({id:'k:'+p.key,key:p.key,name:p.name,size:null,file:null,local:false,status:uploaded.has(p.name)?'done':'idle',note:''}))
  const sel=new Set(rows.filter(r=>r.status==='idle').map(r=>r.id))
  let uploading=false,startedAt=0,tick=null,showPaste=false,banner='',pendingAppend=[],uploadController=null,reconciliation=null

  const codeValue=()=>prefs.codeMode==='auto'?'auto':prefs.codeMode==='none'?'none':prefs.fixed
  const picked=()=>rows.filter(r=>sel.has(r.id))
  const autoName=list=>list.map(r=>r.name.replace(/\.[^.]+$/,'')).join(' + ').slice(0,120)
  function plan(){
    const list=picked()
    const items=list.map(r=>r.key?{name:r.name,key:r.key}:{name:r.name,file:r.file})
    let problem=''
    if(uploading)problem='正在上传，请稍候…'
    else if(!list.length)problem=rows.length?'请勾选要上传的文件':'请先添加要上传的文件'
    else if(list.length>MAX_ITEMS)problem='单次最多上传 20 个文件，请分批上传'
    else if(prefs.mode==='combine'&&list.length>MAX_COMBINE)problem='合并分享最多放 5 个文件，请少选一些或改为每个文件单独分享'
    else{
      const big=list.find(r=>Number.isFinite(r.size)&&r.size>MAX_FILE)
      const total=list.reduce((n,r)=>n+(Number.isFinite(r.size)?r.size:0),0)
      if(big)problem='文件超出蓝奏云单文件上限 20MB：'+big.name
      else if(total>MAX_TOTAL)problem='本次所选文件合计超过 110MB，请分批上传'
      else if(prefs.codeMode==='fixed'&&!ALNUM.test(prefs.fixed))problem='固定提取码需为 4 位字母数字'
    }
    return {list,items,problem}
  }
  const fail=e=>{banner=String(e&&e.message||e||'操作失败');try{error(e instanceof Error?e:Error(banner))}catch{}}

  function rowHtml(r){
    const badge=r.status==='error'?'失败 · '+(r.note||'未知原因'):STATUS_TEXT[r.status]
    return '<div class="lz-row is-'+r.status+'">'+
      '<input type="checkbox" data-pick="'+esc(r.id)+'"'+(sel.has(r.id)?' checked':'')+(r.status==='done'?' disabled':'')+' aria-label="选择 '+esc(r.name)+'">'+
      '<span class="lz-name" title="'+esc(r.name)+'">'+esc(r.name)+(r.local?'<i>本机</i>':'')+'</span>'+
      '<span class="lz-size" data-size="'+esc(r.id)+'">'+fmtSize(r.size)+'</span>'+
      '<span class="lz-badge is-'+r.status+'" title="'+esc(r.note||badge)+'">'+esc(badge)+'</span>'+
      (r.local?'<button type="button" class="lz-x" data-lz="drop" data-v="'+esc(r.id)+'" aria-label="移除 '+esc(r.name)+'">×</button>':'')+
      '</div>'
  }
  function uploadSection(){
    if(!api.state.lanzou)return '<section class="lz-card"><h3>上传到蓝奏云</h3><p class="lz-note">未配置蓝奏云自动上传服务。可自行上传后，在下方粘贴分享文本添加下载项。</p></section>'
    const p=plan()
    const empty='<div class="lz-empty"><b>还没有可上传的文件</b><span>导入 PDF 后会自动列出原件；也可以直接添加本机任意文件（docx / zip / 图片等）。</span></div>'
    return '<section class="lz-card">'+
      '<div class="lz-head"><h3>待上传文件</h3><span class="lz-chip" id="lz-count">已选 '+p.list.length+' / '+rows.length+'</span><span class="space"></span>'+
      '<button type="button" data-lz="all">全选</button><button type="button" data-lz="none">取消全选</button>'+
      '<button type="button" class="primary" data-lz="pick">＋ 添加本机文件…</button></div>'+
      '<input type="file" id="lz-picker" multiple hidden>'+
      (rows.length?'<div class="lz-list">'+rows.map(rowHtml).join('')+'</div>':empty)+
      '</section>'+
      '<section class="lz-card"><h3>上传设置</h3>'+
      '<div class="lz-field"><span class="lz-label">打包方式</span><div class="lz-modes">'+
      '<label class="lz-opt'+(prefs.mode==='combine'?' is-on':'')+'"><input type="radio" name="lz-mode" value="combine"'+(prefs.mode==='combine'?' checked':'')+'><b>合并成一个分享</b><small>最多 5 个文件，共用一个链接和提取码</small></label>'+
      '<label class="lz-opt'+(prefs.mode==='separate'?' is-on':'')+'"><input type="radio" name="lz-mode" value="separate"'+(prefs.mode==='separate'?' checked':'')+'><b>每个文件单独一个分享</b><small>每个文件一条链接，提取码各自生成</small></label>'+
      '</div></div>'+
      '<div class="lz-grid">'+
      '<div class="lz-field"><span class="lz-label">提取码</span><div class="lz-seg">'+
      ['auto','none','fixed'].map((v,t)=>'<label class="'+(prefs.codeMode===v?'is-on':'')+'"><input type="radio" name="lz-code" value="'+v+'"'+(prefs.codeMode===v?' checked':'')+'>'+['随机 4 位','不要提取码','固定 4 位'][t]+'</label>').join('')+
      '</div><input id="lz-fixed" maxlength="4" placeholder="4 位字母数字" value="'+esc(prefs.fixed)+'"'+(prefs.codeMode==='fixed'?'':' hidden')+'></div>'+
      '<div class="lz-field"><span class="lz-label">有效期</span><div class="lz-seg">'+
      [0,7,30].map(v=>'<label class="'+(prefs.term===v?'is-on':'')+'"><input type="radio" name="lz-term" value="'+v+'"'+(prefs.term===v?' checked':'')+'>'+termText(v)+'</label>').join('')+
      '</div></div></div>'+
      '<label class="lz-field"'+(prefs.mode==='combine'?'':' hidden')+'><span class="lz-label">合并链接名称</span><input id="lz-name" maxlength="120" value="'+esc(prefs.nameTouched?prefs.name:autoName(p.list))+'" placeholder="留空则由文件名自动拼接"></label>'+
      '</section>'+
      barHtml()
  }
  function barHtml(){
    const p=plan()
    return '<div class="lz-bar" id="lz-bar"><span class="lz-hint'+(p.problem&&!uploading?' is-warn':'')+'">'+
      esc(uploading?'正在上传并生成分享链接…（后端逐个上传，请稍候）':(p.problem||'将上传 '+p.list.length+' 个文件，生成 '+(prefs.mode==='combine'?1:p.list.length)+' 条分享链接'))+
      '</span><span class="space"></span><span class="lz-elapsed" id="lz-elapsed"></span>'+
      '<button type="button" class="primary" data-lz="go"'+(p.problem?' disabled':'')+'>'+(uploading?'上传中…':'上传所选（'+p.list.length+'）')+'</button></div>'
  }
  function linkHtml(l){
    const qr=qrOf(l.url)
    const files=l.files.length?'<div class="lz-meta">文件：'+esc(l.files.map(f=>f.name).join('、'))+'</div>':''
    return '<article class="lz-link" data-link="'+esc(l.id)+'"><div class="lz-link-main">'+
      '<input class="lz-link-name" data-rename="'+esc(l.id)+'" maxlength="150" value="'+esc(l.name)+'" aria-label="下载项名称">'+
      '<div class="lz-meta"><a href="'+esc(l.url)+'" target="_blank" rel="noreferrer">'+esc(l.url)+'</a></div>'+
      '<div class="lz-meta">提取码：<b>'+esc(l.code||'无')+'</b> · 有效期：'+termText(l.term)+'</div>'+files+
      '<div class="lz-btns">'+
      '<button type="button" data-lz="copyUrl" data-v="'+esc(l.id)+'">复制链接</button>'+
      '<button type="button" data-lz="copyCode" data-v="'+esc(l.id)+'"'+(l.code?'':' disabled')+'>复制提取码</button>'+
      '<button type="button" data-lz="copyText" data-v="'+esc(l.id)+'">复制分享文本</button>'+
      '<button type="button" class="lz-danger" data-lz="del" data-v="'+esc(l.id)+'">删除</button></div></div>'+
      (qr?'<div class="lz-qr"><img src="'+qr+'" width="96" height="96" alt="下载二维码"></div>':'')+'</article>'
  }
  function linksSection(){
    const empty='<div class="lz-empty"><b>还没有下载项</b><span>上传文件生成链接，或手动粘贴已有的蓝奏云分享文本。</span></div>'
    return '<section class="lz-card"><div class="lz-head"><h3>已生成的下载项</h3><span class="lz-chip">'+links.length+' 条</span><span class="space"></span>'+
      '<a href="https://www.ilanzou.com/" target="_blank" rel="noreferrer">打开蓝奏云 ↗</a>'+
      '<button type="button" data-lz="paste">'+(showPaste?'收起':'手动粘贴分享文本添加一条')+'</button></div>'+
      (links.length?'<div class="lz-links">'+links.map(linkHtml).join('')+'</div>':empty)+
      (showPaste?'<div class="lz-paste"><textarea id="lz-share" rows="3" placeholder="粘贴含 https:// 的分享文本或链接，可带“提取码：xxxx”"></textarea><button type="button" class="primary" data-lz="addPaste">添加这一条</button></div>':'')+
      '</section>'
  }
  function reconciliationHtml(){
    if(!reconciliation)return ''
    const items=reconciliation.links.map(l=>'<article class="lz-reconciliation-item">'+
      '<b>'+esc(l.name)+'</b><div>链接：<code>'+esc(l.url)+'</code></div>'+
      '<div>提取码：<code>'+esc(l.code||'无')+'</code></div>'+
      '<div>文件：<br>'+l.files.map(f=>esc(f.name)+' · '+esc(fmtSize(f.size))+' · fileId: <code>'+esc(f.fileId)+'</code>').join('<br>')+'</div>'+
      '</article>').join('')
    return '<section class="lz-card lz-reconciliation" data-status="needs_reconciliation" role="alert">'+
      '<h3>needs_reconciliation · 需要人工对账</h3>'+
      '<p>API 已返回上传结果，但未能确认原草稿 '+esc(reconciliation.draftId)+'（版本 '+esc(reconciliation.version)+'）已持久保存。以下不是恢复成功回执；请保留结果并人工核对，确认前不要重复上传。</p>'+
      '<p>'+esc(reconciliation.reason)+'</p>'+items+'</section>'
  }
  function render(){
    if(!alive())return
    root.innerHTML=(banner?'<div class="lz-banner" role="alert">'+esc(banner)+'</div>':'')+reconciliationHtml()+uploadSection()+linksSection()
  }
  function refreshBar(){
    const bar=root.querySelector('#lz-bar')
    if(bar)bar.outerHTML=barHtml()
    const chip=root.querySelector('#lz-count')
    if(chip)chip.textContent='已选 '+picked().length+' / '+rows.length
    const nameEl=root.querySelector('#lz-name')
    if(nameEl&&!prefs.nameTouched)nameEl.value=autoName(picked())
  }
  async function persist(){
    await api.save()
  }
  // op 在 mutate 内部对最新列表执行，id 与去重都以草稿为准。
  function commit(op,message,expected){
    api.mutate(d=>{
      const list=normalizeLinks(d)
      op(list)
      d.links=list.filter(l=>String(l.url||'').trim())
      syncPrimary(d)
      if(d.links.length)ensureDownloadBlock(d)
    },message,expected)
    links.splice(0,links.length,...normalizeLinks(api.doc))
    render()
    return persist()
  }
  const appendLinks=list=>{
    const seen=new Set(list.map(l=>l.url))
    for(const l of pendingAppend)if(!seen.has(l.url)){list.push(l);seen.add(l.url)}
  }
  async function go(){
    if(uploading)return
    const p=plan()
    if(p.problem)return fail(Error(p.problem))
    const name=prefs.mode==='combine'?String(root.querySelector('#lz-name')?.value||'').trim():''
    const draftId=api.id
    const version=api.version
    uploadController=new AbortController()
    uploading=true;startedAt=Date.now();banner=''
    for(const r of p.list){r.status='up';r.note=''}
    render()
    tick=setInterval(()=>{
      const el=root.querySelector('#lz-elapsed')
      if(el)el.textContent='已用 '+Math.round((Date.now()-startedAt)/1000)+' 秒'
    },1000)
    let created=[]
    try{
      const result=await uploadBatch({mode:prefs.mode,code:codeValue(),term:prefs.term,name,items:p.items},uploadController.signal)
      created=result.map(l=>makeLinkRecord(l,prefs.mode==='combine'?(name||autoName(p.list)):p.list[0]?.name||''))
      if(api.id!==draftId)throw Error('上传期间已切换草稿，本次结果未写入')
      if(api.version!==version)throw Error('上传期间草稿已有后续编辑，本次结果未写入')
      pendingAppend=created
      await commit(appendLinks,'已生成 '+created.length+' 条分享链接',version)
      for(const l of created)for(const f of l.files){
        const row=rows.find(r=>r.name===f.name)
        if(row&&f.size){row.size=f.size;const cell=root.querySelector('[data-size="'+CSS.escape(row.id)+'"]');if(cell)cell.textContent=fmtSize(f.size)}
      }
      for(const r of p.list){r.status='done';r.note='';sel.delete(r.id)}
      uploading=false;clearInterval(tick);tick=null
      banner=''
      render()
      api.toast('上传成功 · 已添加 '+created.length+' 条下载项')
    }catch(e){
      clearInterval(tick);tick=null;uploading=false
      const aborted=e&&e.name==='AbortError'
      for(const r of p.list){r.status='error';r.note=aborted?'已取消':String(e&&e.message||'上传失败')}
      if(!aborted&&(!created.length||alive()))fail(e)
      if(created.length){
        const reason=String(e&&e.message||e||'草稿保存失败')
        reconciliation={draftId,version,links:created,reason}
        banner='needs_reconciliation：远端上传结果已返回，但草稿未确认持久保存。'
        if(!alive()){
          const details=created.map(l=>l.name+'\n'+l.url+'\n提取码：'+(l.code||'无')+'\n'+l.files.map(f=>f.name+' · fileId: '+f.fileId).join('\n')).join('\n\n')
          try{error(Error(banner+'\n'+reason+'\n'+details))}catch{}
        }
      }
      render()
    }
  }
  async function handle(act,v,el){
    switch(act){
      case 'pick':root.querySelector('#lz-picker')?.click();return
      case 'all':for(const r of rows)if(r.status!=='done')sel.add(r.id);render();return
      case 'none':sel.clear();render();return
      case 'drop':{
        const i=rows.findIndex(r=>r.id===v)
        if(i>=0){rows.splice(i,1);sel.delete(v)}
        render();return
      }
      case 'go':return go()
      case 'paste':showPaste=!showPaste;render();return
      case 'addPaste':{
        const text=String(root.querySelector('#lz-share')?.value||'').trim()
        if(!text)throw Error('请先粘贴分享文本或链接')
        const parsed=parseShared(text)
        showPaste=false;banner=''
        pendingAppend=[makeLinkRecord({name:api.doc.meta?.title||'资料',url:parsed.link,code:parsed.code})]
        return commit(appendLinks,'已添加下载项')
      }
      case 'copyUrl':return copyText(links.find(l=>l.id===v)?.url).then(()=>api.toast('链接已复制'))
      case 'copyCode':return copyText(links.find(l=>l.id===v)?.code).then(()=>api.toast('提取码已复制'))
      case 'copyText':return copyText(shareTextOf(links.find(l=>l.id===v)||{})).then(()=>api.toast('分享文本已复制'))
      case 'del':{
        const l=links.find(x=>x.id===v)
        if(!l)return
        if(!confirm('删除下载项「'+l.name+'」？删除后下载卡不再显示该条。'))return
        return commit(list=>{const i=list.findIndex(x=>x.id===v||x.url===l.url);if(i>=0)list.splice(i,1)},'已删除下载项')
      }
    }
  }
  root.addEventListener('click',e=>{
    const el=e.target.closest('[data-lz]')
    if(!el||!root.contains(el))return
    Promise.resolve().then(()=>handle(el.dataset.lz,el.dataset.v,el)).catch(fail)
  })
  // 关闭弹窗时收掉计时器，避免悬空定时器
  if(dialog)dialog.addEventListener('close',()=>{uploadController?.abort();if(tick){clearInterval(tick);tick=null}},{once:true})
  root.addEventListener('change',e=>{
    const t=e.target
    try{
      if(t.id==='lz-picker'){
        for(const f of [...(t.files||[])]){
          const id='f:'+uidOf('up')
          rows.push({id,key:'',name:f.name,size:f.size,file:f,local:true,status:'idle',note:''})
          sel.add(id)
        }
        t.value=''
        return render()
      }
      if(t.dataset.pick){
        if(t.checked)sel.add(t.dataset.pick);else sel.delete(t.dataset.pick)
        return refreshBar()
      }
      if(t.name==='lz-mode'){prefs.mode=t.value;savePrefs(prefs);return render()}
      if(t.name==='lz-code'){prefs.codeMode=t.value;savePrefs(prefs);return render()}
      if(t.name==='lz-term'){prefs.term=Number(t.value);savePrefs(prefs);return render()}
      if(t.dataset.rename){
        const value=t.value.trim()
        if(!value)throw Error('名称不能为空')
        return commit(list=>{const hit=list.find(x=>x.id===t.dataset.rename||x.url===links.find(y=>y.id===t.dataset.rename)?.url);if(hit)hit.name=value.slice(0,150)},'已修改名称')
      }
    }catch(err){fail(err)}
  })
  root.addEventListener('input',e=>{
    const t=e.target
    if(t.id==='lz-fixed'){prefs.fixed=t.value.replace(/[^A-Za-z0-9]/g,'').slice(0,4);t.value=prefs.fixed;savePrefs(prefs);return refreshBar()}
    if(t.id==='lz-name'){prefs.name=t.value.slice(0,120);prefs.nameTouched=!!prefs.name.trim();savePrefs(prefs)}
  })
  root.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&showPaste){e.stopPropagation();showPaste=false;render()}
  })
  render()
  // 原件大小：HEAD /media/<key>，拿不到就留「—」，不阻塞界面。
  for(const r of rows.filter(x=>x.key&&x.size==null)){
    fetch('/media/'+r.key,{method:'HEAD',headers:{'X-Studio':'1'}}).then(res=>{
      const n=Number(res.headers.get('content-length'))
      if(!res.ok||!Number.isFinite(n)||n<=0)return
      r.size=n
      const cell=root.querySelector('[data-size="'+CSS.escape(r.id)+'"]')
      if(cell)cell.textContent=fmtSize(n)
    }).catch(()=>{})
  }
}
