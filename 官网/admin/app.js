import {fresh,block,role,pages,request,label} from './model.js'
import {btn,toolbar,canvas,tree,workflow,assistant} from './view.js'
import {config} from './ai.js'
import {openDialog,closeDialog} from './dialogs.js'

const paper=$('#paper'),menu=$('#menu'),picker=$('#files')
let doc, id, rev, state, selected, side='outline', panel='flow'
let past=[],future=[],typing=null,edited=0,saved=0,pending,timer,msgTimer,group='',drag,range,openSeq=0
function toast(message){
  const e=$('#toast')
  e.hidden=false;e.textContent=message;clearTimeout(msgTimer)
  msgTimer=setTimeout(()=>e.hidden=true,4000)
}
function mark(){
  for(const el of $$('[data-id]'))el.classList.toggle('selected',el.dataset.id===selected)
}
function sidebar(){
  $('#tree').innerHTML=tree(doc,side)
  if(document.activeElement?.id!=='instruction'){
    const live=state.drafts.find(x=>x.id===id)?.live
    $('#panel').innerHTML=panel==='flow'?workflow(doc,{...state,live}):assistant(config,state)
  }
  for(const el of $$('.tabs button'))el.classList.toggle('active',[panel,side].includes(el.dataset.a))
  $('#stats').textContent=doc.blocks.length+' 个模块 · '+pages(doc).length+' 页图片 · '+doc.pdfs.length+' 份 PDF'
  mark()
}
function render(){
  typing=null;range=null
  paper.innerHTML=canvas(doc)
  sidebar()
}
function status(text){
  $('#status').textContent=text||(saved!==edited?'待保存':rev?'已保存':'新草稿')
}
function record(){
  past.push(deepClone(doc));if(past.length>60)past.shift()
  future=[]
}
function change(){
  edited++
  status()
  clearTimeout(timer)
  timer=setTimeout(()=>save().catch(e=>toast(e.message)),700)
}
function mutate(fn,message){
  record();fn(doc);change();render()
  if(message)toast(message)
}
function save(){
  if(pending)return pending
  if(saved===edited)return Promise.resolve()
  pending=write().finally(()=>pending=null)
  return pending
}
async function write(){
  while(edited!==saved){
    const version=edited,title=doc.meta.title
    status('保存中…')
    try{
      const result=await request('/api/draft/'+id,'PUT',{rev,doc})
      rev=result.rev;saved=version
      const live=state.drafts.find(d=>d.id===id)?.live
      state.drafts=[{id,rev,title,updated:Date.now(),live},...state.drafts.filter(d=>d.id!==id)]
    }catch(e){
      if(e.message.includes('其他窗口')&&rev){
        id=uid();rev=0;doc.meta.title+='（冲突副本）'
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
function reset(next,key,version){
  clearTimeout(timer);timer=null
  openSeq++
  doc=next;id=key;rev=version;past=[];future=[];saved=edited=0
  selected=doc.blocks.find(b=>b.role==='intro'||b.type==='p')?.id
  closeDialog();collapse();render();status()
  $('#scroll').scrollTop=0
}
async function openDraft(key,active=()=>true){
  const seq=++openSeq
  await save()
  if(seq!==openSeq||!active())return
  const result=await request('/api/draft/'+key)
  if(seq!==openSeq||!active())return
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
  selected=key;mark();collapse()
  const el=$('.block[data-id="'+CSS.escape(key)+'"]')
  el?.scrollIntoView({block:'center',behavior:'smooth'})
  el?.querySelector('[data-field]')?.focus({preventScroll:true})
}
function insertBlock(type,targetId){
  const b=block(type)
  mutate(d=>{
    const idx=d.blocks.findIndex(x=>x.id===targetId)
    const pos=idx<0?d.blocks.length:idx+(d.blocks[idx].type==='footer'?0:1)
    d.blocks.splice(pos,0,b)
  })
  jumpTo(b.id)
}
async function applyLayout(markdown,targetId){
  const blocks=parseMarkdown(markdown)
  if(!blocks.length||blocks.some(b=>b.type==='image'))throw Error('请使用不含外链图片的 Markdown')
  if(!targetId){
    const next=fresh(false)
    next.meta={...doc.meta,title:doc.meta.title+'（AI 排版）'}
    next.blocks.splice(1,1,...blocks)
    return adoptNew(next)
  }
  const target=doc.blocks.find(b=>b.id===targetId)
  mutate(d=>{
    if(target.role){
      target['body' in target?'body':'text']=blocks.map(b=>b.text||b.body||b.items?.join('<br>')||'').map(sanitizeRich).join('<br>')
    }else d.blocks.splice(d.blocks.indexOf(target),1,...blocks)
  })
  closeDialog()
}
const api={
  get state(){return state},get id(){return id},get rev(){return rev},get doc(){return doc},
  save,mutate,toast,render,jumpTo,selectedBlock,insertBlock,openDraft,adoptNew,applyLayout,
  newDraft:exam=>adoptNew(fresh(exam)),
  adoptImport(next){mutate(()=>doc=next,'已导入素材，可撤销');side=pages(next).length?'pages':'outline';sidebar()},
  pickFiles(key){group=key||'';picker.click()},
  setLive(live){state.drafts.find(x=>x.id===id).live=live;sidebar()}
}
function collapse(){document.body.classList.remove('left-open','right-open')}
function hide(){menu.hidden=true}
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
  if(!b.role)list.push(['duplicate','复制模块'],['delete','删除模块','','danger'])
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
  if(index<0)index=to.items.length
  mutate(()=>{
    const [item]=from.items.splice(i,1)
    if(action!=='removePage')to.items.splice(index,0,item)
  },action==='removePage'?'已移除图片，原件不变':'页序已更新')
}
function moveBlock(b,i){
  if(i<0||i>=doc.blocks.length)return toast('已在边界')
  mutate(d=>{d.blocks.splice(d.blocks.indexOf(b),1);d.blocks.splice(i,0,b)})
}
function format(command,value){
  if(!range||!paper.contains(range.commonAncestorContainer))return toast('请先在正文中选择文字')
  const selection=getSelection()
  selection.removeAllRanges();selection.addRange(range)
  if(command==='copyText')return navigator.clipboard.writeText(selection.toString()).then(()=>toast('文字已复制'))
  if(!document.execCommand(command,false,value))toast('请在可排版的正文中选择文字')
}
async function act(a,v,e){
  const b=selectedBlock()
  if(['undo','redo'].includes(a)){
    const [take,put]=a==='undo'?[past,future]:[future,past]
    if(!take.length)return toast('没有更多记录')
    put.push(deepClone(doc));doc=take.pop();change();render()
    return
  }
  if(['bold','italic','underline','superscript','subscript','removeFormat','copyText'].includes(a))return format(a)
  if(['pageLeft','pageRight','removePage','pageGroup'].includes(a)){
    const [key,dest]=v.split('|');return movePage(key,a,dest)
  }
  if(['flow','ai','outline','pages'].includes(a)){
    const left=['outline','pages'].includes(a)
    if(left)side=a;else panel=a
    collapse();document.body.classList.remove('focus')
    if(innerWidth<=1060)document.body.classList.add(left?'left-open':'right-open')
    sidebar();return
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
    case 'toggle':return mutate(()=>b.hidden=!b.hidden)
    case 'duplicate':return mutate(d=>{const copy=deepClone(b);copy.id=uid();if(copy.type==='gallery')copy.items.forEach(it=>it.id=uid());d.blocks.splice(d.blocks.indexOf(b)+1,0,copy)})
    case 'delete':return mutate(d=>d.blocks.splice(d.blocks.indexOf(b),1),'已删除，可撤销')
    case 'convert':
      if(!compatible(b))return toast('请选择自由段落、标题、引用或卡片。模板栏目可从菜单隐藏。')
      return popup(e,styles.map(k=>['style',BLOCK_DEFS[k].label,k]))
    case 'style':{
      const next=block(v,{id:b.id,hidden:b.hidden})
      const content=b.type==='code'?esc(b.text):[b.title,b.body||b.text].filter(Boolean).join('<br>')
      next['body' in next?'body':'text']=v==='code'?plainOf(content):content
      return mutate(d=>d.blocks.splice(d.blocks.indexOf(b),1,next))
    }
    case 'row':return mutate(()=>b.rows.push(b.rows[0].map(()=>'')))
    case 'col':return mutate(()=>b.rows.forEach(r=>r.push('')))
    case 'lessRow':if(b.rows.length>1)mutate(()=>b.rows.pop());return
    case 'lessCol':if(b.rows[0].length>1)mutate(()=>b.rows.forEach(r=>r.pop()));return
    case 'ordered':return mutate(()=>b.ordered=!b.ordered)
    case 'listAdd':return mutate(()=>b.items.push(''))
    case 'listRemove':if(b.items.length>1)mutate(()=>b.items.pop());return
    case 'removePdf':
      if(confirm('从下载原件中移除 PDF？已转图片会保留，可撤销。'))mutate(d=>d.pdfs=d.pdfs.filter(f=>f.key!==v))
      return
    case 'addPages':return openDialog('import',api,{group:v})
    case 'legacyLink':return openDialog('oldDownloads',api)
    case 'new':case 'drafts':
      await save();state=await request('/api/state')
      return openDialog('drafts',api)
    case 'layout':if(!b||!['preface','p','h1','h2','card','quote','callout','conclusion'].includes(b.type))return toast('请先选择一个正文段落')
      return openDialog('layout',api,{targetId:selected})
    case 'layoutAll':return openDialog('layout',api)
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
  if(key){selected=key;mark()}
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
    if(!e.target.closest('#menu'))hide()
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
    if(typing!==el)record()
    typing=el
    const b=el.closest('.block')
    const obj=b?doc.blocks.find(x=>x.id===b.dataset.id):doc.meta
    setByPath(obj,el.dataset.field,el.contentEditable==='true'?richText(el.innerHTML):el.innerText)
    change()
  })
  paper.addEventListener('focusout',()=>{typing=null})
  paper.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&e.target.closest('.meta')&&!e.isComposing){
      e.preventDefault()
      const fields=$$('#paper .field')
      fields[fields.indexOf(e.target)+1]?.focus()
    }
  })
  $('#panel').oninput=e=>{if(e.target.id==='instruction')config.instruction=e.target.value}
  $('#tools').onchange=e=>{if(e.target.id==='ink')format('foreColor',e.target.value)}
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
  document.addEventListener('dragover',e=>{
    if(e.dataTransfer.types.includes('Files')){e.preventDefault();$('#drop').hidden=false}
    if(!drag)return
    e.preventDefault()
    $$('.over').forEach(el=>el.classList.remove('over'))
    e.target.closest('.thumb,.jump,.block,.grid')?.classList.add('over')
  })
  document.addEventListener('dragleave',e=>{if(!e.relatedTarget)$('#drop').hidden=true})
  document.addEventListener('drop',e=>{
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
  if(state.drafts.length)await openDraft(state.drafts[0].id)
  else reset(fresh(),uid(),0)
  bind()
}catch(e){toast('工作台加载失败 · '+e.message);status('请刷新重试')}
