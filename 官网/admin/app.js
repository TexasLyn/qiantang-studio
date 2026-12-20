import {fresh,block,role,pages,request,label} from './model.js'
import {transact} from './commands.js'
import {createAgent} from './agent.js'
import {renderMaterialsTree} from './materials-ui.js'
import {uploadMaterial,moveMaterialScope,copyMaterialScope,deleteMaterial,SCOPE_LABELS,isSupportedMaterialFile} from './materials.js'
import {btn,toolbar,canvas,tree,workflow} from './view.js'
import {config,restoreChoice} from './ai.js'
import {openDialog,closeDialog,preview} from './dialogs.js'

const paper=$('#paper'),menu=$('#menu'),picker=$('#files')
let version=0, agent, doc, id, rev, state, selected, side='outline', panel='ai'
let materials=[], matScope='all', matQuery='', matUploads=[]
let past=[],future=[],typing=null,edited=0,saved=0,pending,timer,msgTimer,group='',drag,range,openSeq=0
function toast(message){
  const e=$('#toast')
  e.hidden=false;e.textContent=message;clearTimeout(msgTimer)
  msgTimer=setTimeout(()=>e.hidden=true,4000)
}
function mark(){
  for(const el of $$('[data-id]'))el.classList.toggle('selected',el.dataset.id===selected)
}
function renderTree(){
  if(side==='materials'){
    const search=$('#mat-search')
    const focused=search&&document.activeElement===search
    const pos=focused?[search.selectionStart,search.selectionEnd]:null
    $('#tree').innerHTML=renderMaterialsTree({materials,scope:matScope,query:matQuery,uploads:matUploads})
    if(pos&&$('#mat-search')){$('#mat-search').focus({preventScroll:true});$('#mat-search').setSelectionRange(...pos)}
    return
  }
  $('#tree').innerHTML=tree(doc,side)
}
const LEFT_TABS={outline:'0',pages:'1',materials:'2'}
function syncLeftTabs(){
  const tabs=$('#left .tabs')
  if(tabs)tabs.dataset.activeIdx=LEFT_TABS[side]||'0'
}
function sidebar(){
  renderTree()
  syncLeftTabs()
  if(panel==='ai')agent.paint()
  else $('#panel').innerHTML=workflow(doc,{...state,live:state.drafts.find(x=>x.id===id)?.live})
  for(const el of $$('.tabs button'))el.classList.toggle('active',[panel,side].includes(el.dataset.a))
  $('#stats').textContent=doc.blocks.length+' 个模块 · '+pages(doc).length+' 页图片 · '+doc.pdfs.length+' 份 PDF'
  mark()
}
async function uploadMaterialsToLibrary(fileList){
  const list=Array.from(fileList||[])
  if(!list.length)return
  await save().catch(()=>{})
  const scope=matScope==='public'?'public':matScope==='temp'?'temp':'draft'
  for(const f of list){
    if(!isSupportedMaterialFile(f)){toast('不支持的文件格式：'+f.name);continue}
    const upId=uid('up')
    const rec={id:upId,name:f.name,status:'上传中…'}
    matUploads.push(rec);if(side==='materials')renderTree()
    try{
      const res=await uploadMaterial(f,{
        scope,draftId:id,threadId:agent.threadId,
        onProgress:m=>{rec.status=m;if(side==='materials')renderTree()}
      })
      toast(res.duplicate?`「${res.material.name}」已存在`:`已添加到${SCOPE_LABELS[res.material.scope]}资料`)
      await agent.syncMaterials()
    }catch(err){toast(f.name+' 上传失败：'+(err.message||err))}
    finally{matUploads=matUploads.filter(x=>x.id!==upId);if(side==='materials')renderTree()}
  }
}
function render(){
  typing=null;range=null
  paper.innerHTML=canvas(doc)
  paintTypography()
  sidebar()
}
function status(text){
  $('#status').textContent=text||(saved!==edited?'待保存':rev?'已保存':'新草稿')
}
function record(){
  past.push({doc,selected});if(past.length>60)past.shift()
  future=[]
}
function change(){
  version++
  edited++
  status()
  clearTimeout(timer)
  timer=setTimeout(()=>save().catch(e=>toast(e.message)),700)
}
// 唯一提交点。输入按连续编辑合并，Agent 按任务合并；服务器另用 rev 做乐观锁。
function dispatch(name,args,{expected=version,message,field,history}={}){
  const tx=transact(doc,name,args,{source:'manual',version,expectedVersion:expected,canWrite:!!state})
  if(history){
    const [from,to]=history
    to.push({doc,selected})
    selected=from.pop().selected
  }else if(!field||typing!==field)record()
  doc=tx.doc
  change()
  if(field){typing=field;if(panel==='ai')agent.refresh()}
  else render()
  if(message)toast(message)
  return tx.result
}
function mutate(fn,message,expected=version){
  dispatch('local_edit',{apply:d=>{fn(d)}},{message,expected})
}
function replace(next,expected,message){
  return dispatch('local_edit',{apply:()=>next},{expected,message})
}
function travel(back=true){
  const from=back?past:future,to=back?future:past
  if(!from.length)return toast('没有更多记录')
  dispatch('local_edit',{apply:()=>from.at(-1).doc},{history:[from,to]})
}
function save(){
  if(pending)return pending
  if(saved===edited)return Promise.resolve()
  pending=write().finally(()=>pending=null)
  return pending
}
async function write(){
  while(edited!==saved){
    const writing=edited,title=doc.meta.title,key=id
    status('保存中…')
    try{
      const result=await request('/api/draft/'+key,'PUT',{rev,doc})
      if(key!==id)return
      rev=result.rev;saved=writing
      const live=state.drafts.find(d=>d.id===id)?.live
      state.drafts=[{id,rev,title,updated:Date.now(),live},...state.drafts.filter(d=>d.id!==id)]
    }catch(e){
      if(e.message.includes('其他窗口')&&rev){
        agent.reset();version++;id=uid();rev=0;doc=deepClone(doc);doc.meta.title+='（冲突副本）'
        $('.meta .title').textContent=doc.meta.title
        toast('其他窗口已修改，正在另存副本')
        continue
      }
      status('保存失败 · 重试')
      throw e
    }
  }
  status()
  if(side==='outline'&&document.activeElement?.closest('#tree')==null){
    $('#tree').innerHTML=tree(doc,side);mark()
  }
  if(panel==='flow'&&!document.activeElement?.closest('#panel')){
    $('#panel').innerHTML=workflow(doc,{...state,live:state.drafts.find(d=>d.id===id)?.live})
  }
}
function reset(next,key,serverRev){
  version++
  clearTimeout(timer);timer=null
  openSeq++
  doc=next;id=key;rev=serverRev;past=[];future=[];saved=edited=0
  selected=doc.blocks.find(b=>b.role==='intro'||b.type==='p')?.id
  agent.onDraftChange(key)
  closeDialog();collapse();render();status()
  $('#scroll').scrollTop=0
}
async function openDraft(key,active=()=>true){
  const seq=++openSeq
  await save()
  if(seq!==openSeq||!active())return
  const from=id, expected=version
  const result=await request('/api/draft/'+key)
  if(seq!==openSeq||!active())return
  if(id!==from||version!==expected)throw Error('当前稿件已有新修改，请保存后再切换')
  reset(result.doc,key,result.rev)
}
async function adoptNew(next,message){
  openSeq++
  await save()
  reset(next,uid(),0);change();await save()
  toast(message||'新稿已保存')
}
const selectedBlock=()=>doc.blocks.find(b=>b.id===selected)
function jumpTo(key){
  selected=key;range=null;mark();collapse();if(panel==='ai')agent.refresh()
  const el=$('.block[data-id="'+CSS.escape(key)+'"]')
  el?.scrollIntoView({block:'center',behavior:'smooth'})
  el?.querySelector('[data-field]')?.focus({preventScroll:true})
}
function insertBlock(type,targetId){
  const at=doc.blocks.findIndex(b=>b.id===targetId)
  const index=at<0?undefined:at+(doc.blocks[at].type==='footer'?0:1)
  const inserted=dispatch('insert_block',{type,...(index==null?{}:{index})})
  jumpTo(inserted.id)
}
async function applyLayout(markdown,targetId){
  const blocks=parseMarkdown(markdown)
  if(!blocks.length||blocks.some(b=>b.type==='image'))throw Error('请使用不含外链图片的 Markdown')
  if(!targetId)throw Error('请先选中正文段落')
  mutate(d=>{
    const target=d.blocks.find(b=>b.id===targetId)
    if(target.role){
      target['body' in target?'body':'text']=blocks.map(b=>b.text||b.body||b.items?.join('<br>')||'').map(sanitizeRich).join('<br>')
    }else d.blocks.splice(d.blocks.indexOf(target),1,...blocks)
  })
  closeDialog()
}
const api={
  get state(){return state},get id(){return id},get rev(){return rev},get doc(){return doc},
  get version(){return version},get visible(){return panel==='ai'},
  get selection(){const b=selectedBlock();return b?{id:b.id,role:b.role,type:b.type,label:label(b),text:range&&paper.contains(range.commonAncestorContainer)?range.toString().slice(0,800):''}:null},
  showPreview:out=>preview(api,out),
  commit(next,expected,message='已应用本轮修改，可撤销'){replace(next,expected,message)},
  onMaterialsUpdated(list){materials=Array.isArray(list)?list:[];if(side==='materials')renderTree()},
  refreshMaterials:()=>agent.syncMaterials(),
  openMaterialPreview(material,page=1){openDialog('materialPreview',api,{material,page,threadId:agent.threadId})},
  citeMaterial(mat,page){panel='ai';agent.addMaterialRef(mat,page);sidebar();$('#agent-prompt')?.focus()},
  dispatch,undo:()=>travel(),save,mutate,toast,render,jumpTo,selectedBlock,insertBlock,openDraft,adoptNew,applyLayout,
  newDraft:exam=>adoptNew(fresh(exam)),
  adoptImport(next,expected=version){replace(next,expected,'已导入素材，可撤销');side=pages(next).length?'pages':'outline';sidebar()},
  pickFiles(key){group=key||'';picker.click()},
  setLive(live){state.drafts.find(x=>x.id===id).live=live;sidebar()}
}
function collapse(){document.body.classList.remove('left-open','right-open')}
function hide(){menu.hidden=true;if(inkPop)inkPop.hidden=true}
function popup(e,options){
  e.preventDefault()
  menu.innerHTML=options.map(([a,t,v='',c=''])=>btn(a,t,'',c,v)).join('')
  menu.hidden=false
  const rect=e.target.getBoundingClientRect()
  menu.style.left=Math.max(6,Math.min(e.clientX||rect.left,innerWidth-menu.offsetWidth-8))+'px'
  menu.style.top=Math.max(6,Math.min(e.clientY||rect.bottom,innerHeight-menu.offsetHeight-8))+'px'
}
function context(e){
  if($('dialog').open||e.target.closest('input,textarea')||e.shiftKey)return
  const page=e.target.closest('[data-page]')?.dataset.page
  if(page)return popup(e,[['zoom','查看原图',page],['pageLeft','向前移一页',page],['pageRight','向后移一页',page],
    ...doc.blocks.filter(b=>b.type==='gallery'&&!b.items.some(it=>it.id===page)).map(b=>['pageGroup','移到'+label(b),page+'|'+b.id]),
    ['removePage','移除图片',page,'danger']])
  const key=e.target.closest('[data-id]')?.dataset.id
  if(!key)return popup(e,[['insert','插入模块'],['import','导入素材'],['ai','AI 助手'],['undo','撤销'],['redo','重做'],['preview','手机预览'],['publish','发布与导出']])
  selected=key;mark()
  const b=selectedBlock()
  const list=[['insert','在后面插入',key],['moveUp','上移'],['moveDown','下移'],['toggle',b.hidden?'显示模块':'隐藏模块']]
  if(!b.role&&!['header','footer'].includes(b.type))list.push(['duplicate','复制模块'],['delete','删除模块','','danger'])
  if(compatible(b))list.unshift(['convert','转换样式'])
  if(b.type==='table')list.push(['row','加一行'],['col','加一列'],['lessRow','删末行'],['lessCol','删末列'])
  if(b.type==='list')list.push(['listAdd','增加一项'],['listRemove','删除末项'],['ordered','切换编号'])
  if(e.target.closest('[data-field]')&&!getSelection().isCollapsed)list.unshift(['copyText','复制选中文字'],['bold','文字加粗'])
  popup(e,list)
}
const styles=['p','h1','h2','quote','callout','card','code']
const compatible=b=>b&&!b.role&&styles.includes(b.type)
function movePage(key,action,destination){
  const from=doc.blocks.find(b=>b.type==='gallery'&&b.items.some(i=>i.id===key))
  if(!from)return
  const i=from.items.findIndex(it=>it.id===key)
  const to=destination?doc.blocks.find(b=>b.id===destination&&b.type==='gallery'):from
  if(!to)return
  let index=action==='pageLeft'?i-1:action==='pageRight'?i+1:to.items.findIndex(it=>it.id===action)
  if(['pageLeft','pageRight'].includes(action)&&(index<0||index>=to.items.length))return toast('已经到达边界')
  if(action==='removePage')return mutate(d=>{
    d.blocks.find(b=>b.id===from.id).items.splice(i,1)
  },'已移除图片，原件不变')
  if(index<0)index=to.items.length-(from===to?1:0)
  dispatch('move_page',{id:key,groupId:to.id,index},{message:'页序已更新'})
}
function moveBlock(b,index){
  if(index<0||index>=doc.blocks.length)return toast('已在边界')
  dispatch('move_block',{id:b.id,index})
}
function format(command,value){
  if(!range||!paper.contains(range.commonAncestorContainer))return toast('请先在正文中选择文字')
  const selection=getSelection()
  selection.removeAllRanges();selection.addRange(range)
  if(command==='copyText')return navigator.clipboard.writeText(selection.toString()).then(()=>toast('文字已复制'))
  if(!document.execCommand(command,false,value))toast('请在可排版的正文中选择文字')
}
const BRAND_COLORS=['#007E6C','#005A4D','#2C3533','#5A6B68','#1D5FA7','#B3261E','#B7791F','#6B3FA0']
const bodySettings=()=>{
  const s=doc?.settings||{}
  return {bodySize:Number(s.bodySize)||15,bodyLineHeight:Number(s.bodyLineHeight)||1.85,bodyBold:!!s.bodyBold}
}
function paintTypography(){
  const {bodySize,bodyLineHeight,bodyBold}=bodySettings()
  paper.style.setProperty('--paper-body-size',bodySize+'px')
  paper.style.setProperty('--paper-body-lh',String(bodyLineHeight))
  paper.style.setProperty('--paper-body-weight',bodyBold?'700':'400')
  const sizeSel=$('#bodySizeSel'),lhSel=$('#bodyLhSel'),boldBtn=$('#bodyBoldBtn')
  const syncSel=(sel,val,unit)=>{
    if(!sel||document.activeElement===sel)return
    const key=String(val)
    if(![...sel.options].some(o=>o.value===key)){const o=document.createElement('option');o.value=key;o.textContent=key+unit;sel.appendChild(o)}
    sel.value=key
  }
  syncSel(sizeSel,bodySize,'px')
  syncSel(lhSel,bodyLineHeight,'倍')
  if(boldBtn){boldBtn.classList.toggle('active',bodyBold);boldBtn.setAttribute('aria-pressed',String(bodyBold))}
}
function setBodySetting(key,value){
  mutate(d=>{d.settings={...(d.settings||{}),[key]:value}})
  paintTypography()
}
const hex6=c=>{let s=String(c||'').trim();if(!s.startsWith('#'))s='#'+s;if(/^#[0-9a-f]{3}$/i.test(s))s='#'+s.slice(1).split('').map(x=>x+x).join('');return /^#[0-9a-f]{6}$/i.test(s)?s.toUpperCase():''}
const hexToRgb=h=>{const n=parseInt(h.slice(1),16);return[(n>>16)&255,(n>>8)&255,n&255]}
const rgbToHex=(r,g,b)=>'#'+[r,g,b].map(v=>Math.max(0,Math.min(255,Math.round(Number(v)||0))).toString(16).padStart(2,'0')).join('').toUpperCase()
const rgbValid=(r,g,b)=>[r,g,b].every(v=>v!==''&&Number.isFinite(Number(v))&&Number(v)>=0&&Number(v)<=255)
let inkPop=null
function recentColors(){
  try{const a=JSON.parse(localStorage.getItem('qth_recent_colors')||'[]');return Array.isArray(a)?a.map(hex6).filter(Boolean).slice(0,8):[]}catch{return[]}
}
function rememberColor(hex){
  const list=[hex,...recentColors().filter(c=>c!==hex)].slice(0,8)
  try{localStorage.setItem('qth_recent_colors',JSON.stringify(list))}catch{}
}
const currentInk=()=>hex6($('#ink')?.value)||'#007E6C'
const hasInkRange=()=>!!(range&&paper.contains(range.commonAncestorContainer))
function saveInkRange(){
  const s=getSelection()
  if(s.rangeCount&&paper.contains(s.anchorNode)&&paper.contains(s.focusNode))range=s.getRangeAt(0).cloneRange()
}
function paintInk(hex){
  const ink=$('#ink')
  if(ink)ink.value=hex
  const sw=$('#inkBtn .ink-swatch')
  if(sw)sw.style.background=hex
}
function syncInkFields(hex){
  if(!inkPop)return
  const [r,g,b]=hexToRgb(hex)
  const set=(sel,val)=>{const el=inkPop.querySelector(sel);if(el&&document.activeElement!==el)el.value=val}
  set('.ink-native',hex.toLowerCase())
  set('.ink-hex-in',hex)
  set('.ink-r',String(r));set('.ink-g',String(g));set('.ink-b',String(b))
  for(const el of inkPop.querySelectorAll('[data-ink]'))el.classList.toggle('active',el.dataset.ink===hex)
}
function previewInk(hex,{apply=true,silent=true}={}){
  const v=hex6(hex);if(!v)return ''
  paintInk(v);syncInkFields(v)
  if(apply){
    if(hasInkRange())format('foreColor',v)
    else if(!silent)toast('请先在正文中选择文字')
  }
  return v
}
function commitInk(hex,{close=false,silent=false}={}){
  const v=previewInk(hex,{apply:true,silent:true})
  if(!v)return
  if(!hasInkRange()&&!silent)toast('请先在正文中选择文字')
  rememberColor(v)
  if(close)hide()
}
async function pickScreenColor(){
  try{
    const res=await new window.EyeDropper().open()
    if(res?.sRGBHex)commitInk(res.sRGBHex)
  }catch{}
}
function inkChip(c,cur){
  return `<button type="button" class="ink-chip${c===cur?' active':''}" data-ink="${c}" style="background:${c}" title="${c}" aria-label="${c}"></button>`
}
function inkPopup(){
  if(!inkPop){
    inkPop=document.createElement('div')
    inkPop.className='ink-pop';inkPop.hidden=true
    inkPop.setAttribute('role','dialog');inkPop.setAttribute('aria-label','文字颜色')
    document.body.appendChild(inkPop)
    inkPop.addEventListener('click',e=>{
      const chip=e.target.closest('[data-ink]')
      if(chip)return commitInk(chip.dataset.ink,{close:true})
      if(e.target.closest('[data-ink-pick]'))return pickScreenColor()
    })
    const readRgb=()=>['ink-r','ink-g','ink-b'].map(c=>inkPop.querySelector('.'+c)?.value??'')
    const previewOnly=hex=>previewInk(hex,{apply:false})
    inkPop.addEventListener('input',e=>{
      const t=e.target
      if(t.classList.contains('ink-hex-in')){const v=hex6(t.value);if(v)previewOnly(v)}
      else if(t.classList.contains('ink-native'))previewOnly(t.value)
      else if(t.classList.contains('ink-r')||t.classList.contains('ink-g')||t.classList.contains('ink-b')){
        const [r,g,b]=readRgb()
        if(rgbValid(r,g,b))previewOnly(rgbToHex(r,g,b))
      }
    })
    inkPop.addEventListener('change',e=>{
      const t=e.target
      if(t.classList.contains('ink-hex-in'))commitInk(t.value,{silent:false})
      else if(t.classList.contains('ink-native'))commitInk(t.value,{silent:false})
      else if(t.classList.contains('ink-r')||t.classList.contains('ink-g')||t.classList.contains('ink-b')){
        const [r,g,b]=readRgb()
        if(rgbValid(r,g,b))commitInk(rgbToHex(r,g,b),{silent:false})
      }
    })
    inkPop.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT'){e.preventDefault();e.target.blur()}})
  }
  return inkPop
}
function openInkMenu(e){
  const pop=inkPopup()
  if(!pop.hidden){pop.hidden=true;return}
  menu.hidden=true
  saveInkRange()
  const cur=currentInk(),recent=recentColors(),[r,g,b]=hexToRgb(cur)
  pop.innerHTML=
    `<div class="ink-sec"><h5>品牌主题色</h5><div class="ink-row">${BRAND_COLORS.map(c=>inkChip(c,cur)).join('')}</div></div>`+
    `<div class="ink-sec"><h5>最近使用</h5><div class="ink-row">${recent.length?recent.map(c=>inkChip(c,cur)).join(''):'<small class="ink-empty">暂无最近使用</small>'}</div></div>`+
    `<div class="ink-sec"><h5>自由选色</h5><div class="ink-row">`+
      `<input type="color" class="ink-native" value="${cur.toLowerCase()}" title="自由选色" aria-label="自由选色">`+
      ('EyeDropper' in window?`<button type="button" class="ink-pick" data-ink-pick title="屏幕取色" aria-label="屏幕取色">取色</button>`:'')+
      `<label class="ink-f"><span>HEX</span><input type="text" class="ink-hex-in" maxlength="7" value="${cur}" spellcheck="false" autocomplete="off"></label>`+
    `</div><div class="ink-row ink-rgb">`+
      [['r',r],['g',g],['b',b]].map(([k,v])=>`<label class="ink-f"><span>${k.toUpperCase()}</span><input type="number" class="ink-${k}" min="0" max="255" step="1" value="${v}"></label>`).join('')+
    `</div></div>`
  pop.hidden=false
  const anchor=e?.target?.closest?.('#inkBtn')||$('#inkBtn')
  const rect=anchor?.getBoundingClientRect()
  if(rect){
    pop.style.left=Math.max(6,Math.min(rect.left,innerWidth-pop.offsetWidth-8))+'px'
    pop.style.top=Math.max(6,Math.min(rect.bottom+6,innerHeight-pop.offsetHeight-8))+'px'
  }
}
async function act(a,v,e){
  const b=selectedBlock()
  const editSelected=fn=>mutate(d=>fn(d.blocks.find(x=>x.id===b.id)))
  if(a==='inkMenu')return openInkMenu(e)
  if(a==='toggleBodyBold'){const next=!bodySettings().bodyBold;setBodySetting('bodyBold',next);return}
  if(a.startsWith('agent'))return agent.action(a,v,e)
  if(a==='undo'||a==='redo')return travel(a==='undo')
  if(['bold','italic','underline','superscript','subscript','removeFormat','copyText'].includes(a))return format(a)
  if(['pageLeft','pageRight','removePage','pageGroup'].includes(a)){
    const [key,dest]=v.split('|');return movePage(key,a,dest)
  }
  if(['flow','ai','outline','pages','materials'].includes(a)){
    const left=['outline','pages','materials'].includes(a)
    if(left){side=a;syncLeftTabs()}else panel=a
    collapse();document.body.classList.remove('focus')
    if(innerWidth<=1060)document.body.classList.add(left?'left-open':'right-open')
    if(a==='materials')agent.syncMaterials()
    sidebar();return
  }
  if(a==='matScope'){matScope=v||'all';renderTree();return}
  if(a==='matPreview'){
    const m=materials.find(x=>x.id===v)
    if(m)api.openMaterialPreview(m,1)
    return
  }
  if(a==='matCite'){
    const m=materials.find(x=>x.id===v)
    if(m)api.citeMaterial(m)
    return
  }
  if(a==='matMenu'){
    const m=materials.find(x=>x.id===v)
    if(!m)return
    const opts=[
      ['matPreview','预览与重命名',m.id],
      ['matCite','@ 引用到 AI 对话',m.id]
    ]
    if(m.scope!=='draft')opts.push(['matMove','移至本稿资料',m.id+'|draft'])
    if(m.scope!=='public')opts.push(['matMove','移至公共资料',m.id+'|public'])
    if(m.scope!=='public')opts.push(['matCopy','复制到公共资料',m.id+'|public'])
    if(m.scope!=='draft')opts.push(['matCopy','复制到本稿资料',m.id+'|draft'])
    opts.push(['matDelete','删除资料',m.id,'danger'])
    return popup(e,opts)
  }
  if(a==='matMove'||a==='matCopy'){
    const [mid,target]=String(v||'').split('|')
    const fn=a==='matMove'?moveMaterialScope:copyMaterialScope
    const res=await fn(mid,target,{sourceDraftId:id,sourceThreadId:agent.threadId,draftId:id,threadId:agent.threadId})
    await agent.syncMaterials()
    return toast(res.duplicate?'目标作用域已存在相同文件':`${a==='matMove'?'已移至':'已复制到'}${SCOPE_LABELS[target]}资料`)
  }
  if(a==='matDelete'){
    await deleteMaterial(v,{draftId:id,threadId:agent.threadId})
    await agent.syncMaterials()
    return toast('已删除资料')
  }
  switch(a){
    case 'save':await save();return toast(rev?'已保存':'暂无改动')
    case 'account':return popup(e,[['drafts','草稿箱'],['settings','AI 设置'],['logout','退出登录']])
    case 'focus':collapse();return document.body.classList.toggle('focus')
    case 'edit':return collapse()
    case 'toggleLeft':case 'toggleRight':{
      const name=a==='toggleLeft'?'left-open':'right-open',open=document.body.classList.contains(name)
      collapse();document.body.classList.remove('focus')
      if(!open)document.body.classList.add(name)
      return
    }
    case 'jump':return jumpTo(v)
    case 'blockMenu':return context(e)
    case 'moveUp':return moveBlock(b,doc.blocks.indexOf(b)-1)
    case 'moveDown':return moveBlock(b,doc.blocks.indexOf(b)+1)
    case 'toggle':return dispatch('update_block',{id:b.id,props:{hidden:!b.hidden}})
    case 'duplicate':return mutate(d=>{const copy=deepClone(b);copy.id=uid();if(copy.type==='gallery')copy.items.forEach(it=>it.id=uid());d.blocks.splice(d.blocks.findIndex(x=>x.id===b.id)+1,0,copy)})
    case 'delete':return dispatch('delete_block',{id:b.id},{message:'已删除，可撤销'})
    case 'convert':
      if(!compatible(b))return toast('请选择自由段落、标题、引用或卡片。模板栏目可从菜单隐藏。')
      return popup(e,styles.map(k=>['style',BLOCK_DEFS[k].label,k]))
    case 'style':{
      const next=block(v,{id:b.id,hidden:b.hidden})
      const content=b.type==='code'?esc(b.text):[b.title,b.body||b.text].filter(Boolean).join('<br>')
      next['body' in next?'body':'text']=v==='code'?plainOf(content):content
      return mutate(d=>d.blocks.splice(d.blocks.findIndex(x=>x.id===b.id),1,next))
    }
    case 'row':return editSelected(b=>b.rows.push(b.rows[0].map(()=>'')))
    case 'col':return editSelected(b=>b.rows.forEach(r=>r.push('')))
    case 'lessRow':if(b.rows.length>1)editSelected(b=>b.rows.pop());return
    case 'lessCol':if(b.rows[0].length>1)editSelected(b=>b.rows.forEach(r=>r.pop()));return
    case 'ordered':return editSelected(b=>b.ordered=!b.ordered)
    case 'listAdd':return editSelected(b=>b.items.push(''))
    case 'listRemove':if(b.items.length>1)editSelected(b=>b.items.pop());return
    case 'removePdf':
      if(confirm('从下载原件中移除 PDF？已转图片会保留，可撤销。'))mutate(d=>d.pdfs=d.pdfs.filter(f=>f.key!==v))
      return
    case 'pictureStyle':return openDialog(a,api,{targetId:v})
    case 'addPages':return openDialog('import',api,{group:v})
    case 'legacyLink':return openDialog('oldDownloads',api)
    case 'new':case 'drafts':
      await save();state=await request('/api/state')
      return openDialog('drafts',api)
    case 'layout':if(!b||!['preface','p','h1','h2','card','quote','callout','conclusion'].includes(b.type))return toast('请先选择一个正文段落')
      return openDialog('layout',api,{targetId:selected})
    case 'insert':return openDialog(a,api,{targetId:v||selected})
    case 'zoom':return openDialog(a,api,{pageId:v})
    default:return openDialog(a,api)
  }
}

function richText(html){
  html=String(html||'')
  if(!/<(?:div|p)(?=[\s/>])/i.test(html))return sanitizeRich(html)
  const tpl=document.createElement('template')
  tpl.innerHTML=html
  // Chrome 的首行经常是裸文本，后续行才有 div，旧清洗器只给块尾换行。
  for(const el of tpl.content.querySelectorAll('div,p')){
    const prev=el.previousSibling
    if(prev&&!['DIV','P','BR'].includes(prev.nodeName))el.before(document.createElement('br'))
    if(el.lastChild?.nodeName!=='BR')el.append(document.createElement('br'))
    el.replaceWith(...el.childNodes)
  }
  return sanitizeRich(tpl.innerHTML)
}
function select(el){
  const key=el.closest('[data-id]')?.dataset.id
  if(key&&key!==selected){selected=key;mark();if(panel==='ai')agent.onSelectionChange()}
}
function ingestFiles(files,key=''){
  if(files.length&&!$('dialog').open)openDialog('importProgress',api,{files,group:key})
}
function bind(){
  $('#tools').innerHTML=toolbar()
  for(const el of $$('[data-icon]'))el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon,17))
  for(const el of $$('header [data-icon]')){
    const name=el.textContent||el.getAttribute('aria-label')
    el.title=name;el.setAttribute('aria-label',name)
  }
  picker.onchange=()=>{ingestFiles([...picker.files],group);picker.value='';group=''}
  document.addEventListener('contextmenu',context)
  document.addEventListener('pointerdown',e=>{
    if(!e.target.closest('#menu,.ink-pop,#inkBtn'))hide()
    if(e.target.closest('#paper'))select(e.target)
    if(innerWidth<=1060&&e.target.closest('#center')&&document.body.matches('.left-open,.right-open')){
      e.preventDefault();collapse()
    }
  })
  document.addEventListener('mousedown',e=>{
    if(e.target.closest('#tools button,#menu'))e.preventDefault()
  })
  document.addEventListener('click',e=>{
    const el=e.target.closest('[data-a]')
    if(!el||el.closest('dialog'))return
    if(el.dataset.a==='inkMenu'){act('inkMenu','',e).catch(err=>toast(err.message));return}
    hide()
    act(el.dataset.a,el.dataset.v||'',e).catch(err=>toast(err.message))
  })
  document.addEventListener('selectionchange',()=>{
    const s=getSelection()
    if(s.rangeCount&&paper.contains(s.anchorNode)&&paper.contains(s.focusNode))range=s.getRangeAt(0).cloneRange()
  })
  paper.addEventListener('focusin',e=>select(e.target))
  paper.addEventListener('input',e=>{
    const el=e.target.closest('[data-field]')
    if(!el)return
    el.classList.toggle('is-empty',!el.textContent&&el.innerHTML==='<br>')
    const blockId=el.closest('.block')?.dataset.id
    const value=el.contentEditable==='true'?richText(el.innerHTML):el.innerText
    try{
      dispatch('local_edit',{apply:d=>{
        const target=blockId?d.blocks.find(x=>x.id===blockId):d.meta
        const path=el.dataset.field
        if(!target||!/^[a-zA-Z]+(?:\.\d+){0,2}$/.test(path)||!Object.hasOwn(target,path.split('.')[0]))throw Error('编辑字段无效')
        setByPath(target,path,value)
      }},{field:el})
    }catch(err){render();toast(err.message)}
  })
  paper.addEventListener('focusout',()=>{typing=null})
  paper.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&e.target.closest('.meta')&&!e.isComposing){
      e.preventDefault()
      const fields=$$('#paper .field')
      fields[fields.indexOf(e.target)+1]?.focus()
    }
  })
  agent.bind()
  // 右栏拖拽调宽（330px–560px，记忆在 localStorage）
  const resizer=$('#right-resize')
  if(resizer){
    try{
      const savedW=Number(localStorage.getItem('qt-right-w'))
      if(savedW>=330&&savedW<=560)document.documentElement.style.setProperty('--right-w',savedW+'px')
    }catch{}
    resizer.addEventListener('pointerdown',e=>{
      if(innerWidth<=1060)return
      e.preventDefault()
      resizer.setPointerCapture(e.pointerId)
      document.body.classList.add('is-resizing')
      const onMove=ev=>{
        const w=Math.max(330,Math.min(560,Math.round(innerWidth-ev.clientX)))
        document.documentElement.style.setProperty('--right-w',w+'px')
      }
      const onUp=()=>{
        document.body.classList.remove('is-resizing')
        resizer.removeEventListener('pointermove',onMove)
        resizer.removeEventListener('pointerup',onUp)
        resizer.removeEventListener('pointercancel',onUp)
        const cur=parseInt(getComputedStyle(document.documentElement).getPropertyValue('--right-w'),10)
        if(cur>=330&&cur<=560)try{localStorage.setItem('qt-right-w',String(cur))}catch{}
      }
      resizer.addEventListener('pointermove',onMove)
      resizer.addEventListener('pointerup',onUp)
      resizer.addEventListener('pointercancel',onUp)
    })
  }
  $('#tools').addEventListener('change',e=>{
    const t=e.target
    if(t.id==='ink')return format('foreColor',t.value)
    if(t.id==='bodySizeSel')return setBodySetting('bodySize',Number(t.value)||15)
    if(t.id==='bodyLhSel')return setBodySetting('bodyLineHeight',Number(t.value)||1.85)
  })
  paintTypography()
  document.addEventListener('keydown',e=>{
    if(e.isComposing||$('dialog').open)return
    if(e.key==='Escape'){collapse();hide()}
    if(!e.metaKey&&!e.ctrlKey)return
    const k=e.key.toLowerCase()
    if(k==='s'||(!e.target.closest('textarea,input')&&['z','y'].includes(k))){
      e.preventDefault()
      act(k==='s'?'save':e.shiftKey||k==='y'?'redo':'undo').catch(err=>toast(err.message))
    }
  })
  document.addEventListener('paste',e=>{
    if($('dialog').open||e.target.closest('input,textarea'))return
    const files=[...e.clipboardData.files]
    if(files.length){e.preventDefault();ingestFiles(files);return}
    if(e.target.closest('#paper [contenteditable="true"]')){
      e.preventDefault()
      const html=e.clipboardData.getData('text/html')
      document.execCommand('insertHTML',false,html?richText(html):esc(e.clipboardData.getData('text/plain')).replace(/\n/g,'<br>'))
    }
  })
  document.addEventListener('dragstart',e=>{
    const el=e.target.closest('.thumb,.grip,.jump')
    if(!el)return
    drag={page:el.dataset.page,key:el.closest('[data-id]')?.dataset.id}
    e.dataTransfer.setData('text/plain',drag.page||drag.key)
    e.dataTransfer.effectAllowed='move'
    el.classList.add('dragging')
  })
  function clearDrop(){
    drag=null;$('#drop').hidden=true
    $$('.dragging,.over').forEach(el=>el.classList.remove('dragging','over'))
  }
  document.addEventListener('dragend',clearDrop)
  $('#tree').addEventListener('input',e=>{
    if(e.target.id==='mat-search'){matQuery=e.target.value;renderTree()}
  })
  $('#tree').addEventListener('change',e=>{
    if(e.target.id==='mat-upload-input'){
      const files=[...e.target.files];e.target.value=''
      if(files.length)uploadMaterialsToLibrary(files)
    }
  })
  document.addEventListener('dragover',e=>{
    if(e.dataTransfer.types.includes('Files')){
      if(e.target.closest('#right')&&panel==='ai'){e.preventDefault();$('#drop').hidden=true;return}
      if(e.target.closest('#left')&&side==='materials'){e.preventDefault();$('#drop').hidden=true;return}
      e.preventDefault();$('#drop').hidden=false
    }
    if(!drag)return
    e.preventDefault()
    $$('.over').forEach(el=>el.classList.remove('over'))
    e.target.closest('.thumb,.jump,.block,.grid')?.classList.add('over')
  })
  document.addEventListener('dragleave',e=>{if(!e.relatedTarget)$('#drop').hidden=true})
  document.addEventListener('drop',e=>{
    if(e.dataTransfer.files.length){
      if(e.target.closest('#right')&&panel==='ai'){e.preventDefault();clearDrop();return}
      if(e.target.closest('#left')&&side==='materials'){
        e.preventDefault();clearDrop()
        uploadMaterialsToLibrary(e.dataTransfer.files)
        return
      }
    }
    const dest=e.target.closest('[data-group],[data-id]')
    const key=dest?.dataset.group||dest?.dataset.id
    const source=drag
    clearDrop()
    if(e.dataTransfer.files.length){
      e.preventDefault()
      ingestFiles([...e.dataTransfer.files],doc.blocks.find(b=>b.id===key&&b.type==='gallery')?.id)
    }else if(source){
      e.preventDefault()
      if(!key)return
      const b=doc.blocks.find(b=>b.id===key)
      if(source.page){
        const other=e.target.closest('[data-page]')?.dataset.page
        if(source.page!==other&&b?.type==='gallery')movePage(source.page,other,key)
      }else if(b&&source.key!==key)moveBlock(doc.blocks.find(x=>x.id===source.key),doc.blocks.indexOf(b))
    }else if(e.target.closest('#paper'))e.preventDefault()
  })
  window.addEventListener('resize',hide)
  $('#scroll').addEventListener('wheel',hide,{passive:true})
  window.addEventListener('beforeunload',e=>{if(saved!==edited){e.preventDefault();e.returnValue=''}})
}
try{
  state=await request('/api/state')
  if(state.magpie||state.newapi)config.provider=state.magpie?'magpie':'newapi'
  restoreChoice(state)
  agent=createAgent(api)
  if(state.drafts.length)await openDraft(state.drafts[0].id)
  else reset(fresh(),uid(),0)
  bind()
}catch(e){toast('工作台加载失败 · '+e.message);status('请刷新重试')}
