import {request,block,role,pages,fresh,parseLink,media} from './model.js'
import {makeLinkRecord,syncPrimary} from './netdisk.js'
const answer=name=>/答案|参考解答|评分标准|答案解析|answer/i.test(name)
const put=async(blob,signal)=>(await request('/api/media','POST',blob,signal)).key
export async function imageItem(file,signal){
  const bitmap=await createImageBitmap(file)
  const item={id:uid(),name:file.name,natW:bitmap.width,natH:bitmap.height}
  bitmap.close()
  return {...item,key:await put(file,signal)}
}
function appendGroup(doc,group,items){
  let b=role(doc,group)
  if(!b){
    b=block('gallery',{role:group,sortByName:false})
    const before=doc.blocks.findIndex(x=>x.type==='footer'||x.role==='download'||(group==='answers'&&x.role==='questions'))
    doc.blocks.splice(before<0?doc.blocks.length:before,0,b)
  }
  b.items.push(...items)
}
const answerStart=text=>/参考答案|评分参考|^答案/.test(text.replace(/\s/g,'').slice(0,65))
async function getPdfjs(){const pdfjs=await import('/pdf/build/pdf.min.mjs');pdfjs.GlobalWorkerOptions.workerSrc='/pdf/build/pdf.worker.min.mjs';return pdfjs}
async function withPdf(pdfjs,data,signal,work){
  signal.throwIfAborted()
  const task=pdfjs.getDocument({data,cMapUrl:'/pdf/cmaps/',cMapPacked:true,standardFontDataUrl:'/pdf/standard_fonts/',wasmUrl:'/pdf/wasm/',isEvalSupported:false,enableScripting:false})
  const cancel=()=>task.destroy()
  signal.addEventListener('abort',cancel,{once:true})
  try{return await work(await task.promise)}finally{signal.removeEventListener('abort',cancel);await task.destroy()}
}
async function renderPdfPage(pdf,i,signal){
  signal.throwIfAborted()
  const page=await pdf.getPage(i),canvas=document.createElement('canvas')
  try{
    const text=(await page.getTextContent()).items.map(t=>t.str+(t.hasEOL?'\n':' ')).join('').slice(0,18000)
    const base=page.getViewport({scale:1}),viewport=page.getViewport({scale:Math.min(1800/base.width,3200/base.height)})
    canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height)
    await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.94))
    if(!blob)throw Error('第 '+i+' 页转图失败')
    return {text,blob,natW:canvas.width,natH:canvas.height}
  }finally{canvas.width=canvas.height=0;page.cleanup()}
}
async function pdfPages(file,doc,group,progress,signal){
  const chosen=group==='questions'||group==='answers'?group:''
  const pdfjs=await getPdfjs()
  const key=await put(file,signal)
  if(doc.pdfs.some(p=>p.key===key))throw Error(file.name+' 已导入，请勿重复添加')
  signal.throwIfAborted()
  const data=await file.arrayBuffer()
  signal.throwIfAborted()
  await withPdf(pdfjs,data,signal,async pdf=>{
    // 重新附上曾移除的原件，保留已经排好的图文与手动删页。
    if(pages(doc).some(p=>p.pdf===key)){doc.pdfs.push({key,name:file.name,count:pdf.numPages});return}
    let kind=chosen||(answer(file.name)&&!/试[题卷].*答案/.test(file.name)?'answers':'questions')
    const staged=[]
    for(let i=1;i<=pdf.numPages;i++){
      signal.throwIfAborted()
      progress(file.name+' · 第 '+i+' / '+pdf.numPages+' 页')
      const page=await renderPdfPage(pdf,i,signal)
      if(!chosen&&answerStart(page.text))kind='answers'
      staged.push([kind,{id:uid(),name:file.name.replace(/\.pdf$/i,'')+' · '+i,key:await put(page.blob,signal),pdf:key,page:i,text:page.text,natW:page.natW,natH:page.natH}])
    }
    for(const [k,item] of staged)appendGroup(doc,k,[item])
    doc.pdfs.push({key,name:file.name,count:pdf.numPages,...(chosen?{group:chosen}:{})})
  })
}
function galleryOf(doc,key,pageNo){
  for(const b of doc.blocks)if(b.type==='gallery'&&b.role&&Array.isArray(b.items)&&b.items.some(it=>it.pdf===key&&it.page===pageNo))return b.role
  return ''
}
function chooseGroup(doc,key,pageNo,text,fileName,chosen){
  if(chosen==='questions'||chosen==='answers')return chosen
  const own=pages(doc).filter(it=>it.pdf===key&&Number.isInteger(it.page))
  const prev=own.filter(it=>it.page<pageNo).sort((a,b)=>b.page-a.page).map(it=>galleryOf(doc,key,it.page)).find(Boolean)||''
  const next=own.filter(it=>it.page>pageNo).sort((a,b)=>a.page-b.page).map(it=>galleryOf(doc,key,it.page)).find(Boolean)||''
  const inferred=(answerStart(text)||answer(fileName)&&!/试[题卷].*答案/.test(fileName))?'answers':'questions'
  if(prev&&next)return prev===next?prev:inferred
  if(prev)return prev
  if(next)return next
  return inferred
}
function insertPage(doc,group,item,key,pageNo){
  const b=doc.blocks.find(x=>x.type==='gallery'&&x.role===group)
  if(!b){appendGroup(doc,group,[item]);return}
  const next=b.items.findIndex(it=>it.pdf===key&&it.page===pageNo+1),prev=b.items.findIndex(it=>it.pdf===key&&it.page===pageNo-1)
  if(next>=0)b.items.splice(next,0,item)
  else if(prev>=0)b.items.splice(prev+1,0,item)
  else {
    const later=b.items.findIndex(it=>it.pdf===key&&it.page>pageNo)
    b.items.splice(later<0?b.items.length:later,0,item)
  }
}
export async function restorePage(previous,key,pageNo,progress,signal){
  if(!previous||!Array.isArray(previous.pdfs))throw Error('当前草稿无效')
  const entry=typeof key==='string'&&previous.pdfs.find(p=>p&&p.key===key)
  if(!entry||!/^[a-f0-9]{64}\.pdf$/.test(key))throw Error('原件不在当前草稿中')
  if(!Number.isInteger(entry.count)||!Number.isInteger(pageNo)||pageNo<1||pageNo>entry.count)throw Error('页码无效')
  if(pages(previous).some(p=>p.pdf===key&&p.page===pageNo))throw Error('第 '+pageNo+' 页已存在')
  signal.throwIfAborted()
  const doc=deepClone(previous)
  const res=await fetch(media(key),{signal})
  if(res.ok===false)throw Error('原件获取失败')
  const data=await res.arrayBuffer()
  signal.throwIfAborted()
  const pdfjs=await getPdfjs()
  await withPdf(pdfjs,data,signal,async pdf=>{
    if(pageNo>pdf.numPages)throw Error('页码超出原件范围')
    progress?.(String(entry.name||'')+' · 第 '+pageNo+' / '+pdf.numPages+' 页')
    const page=await renderPdfPage(pdf,pageNo,signal)
    const group=chooseGroup(doc,key,pageNo,page.text,entry.name||'',entry.group)
    signal.throwIfAborted()
    const uploaded=await put(page.blob,signal)
    signal.throwIfAborted()
    const item={id:uid(),name:String(entry.name||'').replace(/\.pdf$/i,'')+' · '+pageNo,key:uploaded,pdf:key,page:pageNo,text:page.text,natW:page.natW,natH:page.natH}
    insertPage(doc,group,item,key,pageNo)
  })
  return doc
}
// 用惰性模板提取本地保存的微信正文，不将原 HTML 插入活动页面。
async function series(files,html,progress,signal){
  const t=document.createElement('template')
  t.innerHTML=await html.text()
  const content=t.content.querySelector('#js_content')
  if(!content)throw Error('找不到微信正文 #js_content')
  const lines=Array.from(content.querySelectorAll('span[leaf]')).map(n=>n.textContent.trim()).filter(Boolean)
  const range=(a,b)=>{
    const start=lines.indexOf(a),end=lines.indexOf(b,start+1)
    if(start<0||end<0)throw Error('未识别系列分段 '+a)
    return lines.slice(start+1,end).map(esc).join('<br>')
  }
  const doc=fresh()
  doc.meta.title=html.name.replace(/\.html?$/i,'')
  role(doc,'intro').body=range('前言','01')
  role(doc,'choice').text=range('一、选择题','二、非选择题')
  role(doc,'written').text=range('二、非选择题','答案')
  for(const img of content.querySelectorAll('img')){
    if(!/试卷|试题|答案/.test(img.alt))continue
    const name=decodeURIComponent(img.getAttribute('src').split('/').pop())
    const file=files.find(f=>f.name===name)
    if(!file)throw Error('缺少 '+name+'，请同时选择 HTML 和同名 _files 文件夹中的图片')
    progress(img.alt)
    const item=await imageItem(file,signal)
    appendGroup(doc,answer(img.alt)?'answers':'questions',[{...item,name:img.alt}])
  }
  if(!pages(doc).length)throw Error('未找到带试卷名称的图片')
  return doc
}
export async function ingest(previous,files,group,progress,signal,issues=[]){
  const html=files.find(f=>/\.html?$/i.test(f.name)&&!f.webkitRelativePath.includes('_files/'))
  // 微信网页的配套目录也会包含无后缀图片、脚本和样式。
  if(html&&files.every(f=>f===html||f.webkitRelativePath))return series(files,html,progress,signal)
  const json=files.find(f=>/\.json$/i.test(f.name))
  const isImage=f=>/^image\/(jpeg|webp|png)$/.test(f.type)||/\.(jpe?g|png|webp)$/i.test(f.name)
  if(json&&(files.length>1||html))throw Error('JSON 备份需单独导入，不能与其他文件混选')
  if(html){
    const other=files.find(f=>f!==html&&!isImage(f))
    if(other)throw Error('HTML 导入不能与 PDF 或其他文档混选：'+other.name)
    return series(files,html,progress,signal)
  }
  if(json){
    const raw=JSON.parse(await json.text())
    return restore(raw,progress,signal)
  }
  const doc=deepClone(previous)
  const seen=new Set(pages(doc).map(i=>i.key))
  for(const b of doc.blocks)if(b.type==='image'&&b.key)seen.add(b.key)
  let added=0
  const errors=[]
  const issue=(file,reason)=>issues.push({name:file.name,reason:reason.startsWith(file.name+' ')?reason.slice(file.name.length+1):reason})
  for(const file of [...files].sort((a,b)=>a.name.localeCompare(b.name,'zh',{numeric:true}))){
    signal.throwIfAborted()
    progress(file.name)
    try{
      if(/\.(docx|md|txt)$/i.test(file.name)){
        const blocks=parseMarkdown(/\.docx$/i.test(file.name)?await extractDocxMarkdown(file):await file.text())
        if(blocks.some(b=>b.type==='image'))throw Error('文档含外链图片，请改为插入本地图片后再导出')
        const i=doc.blocks.findIndex(b=>b.role==='answers'||b.type==='footer')
        doc.blocks.splice(i<0?doc.blocks.length:i,0,...blocks)
        added+=blocks.length
      }else if(/\.pdf$/i.test(file.name)||file.type==='application/pdf'){
        await pdfPages(file,doc,group,progress,signal)
        for(const it of pages(doc))seen.add(it.key)
        added++
      }else if(/^image\/(jpeg|webp|png)$/.test(file.type)){
        const item=await imageItem(file,signal)
        if(seen.has(item.key)){issue(file,'与已导入图片重复');continue}
        seen.add(item.key)
        if(doc.exam||group)appendGroup(doc,group||(answer(file.name)?'answers':'questions'),[item])
        else{
          const idx=doc.blocks.findIndex(b=>b.type==='footer')
          doc.blocks.splice(idx<0?doc.blocks.length:idx,0,block('image',item))
        }
        added++
      }else throw Error('不支持的文件 '+file.name)
      if(!doc.meta.title&&!/^image\//.test(file.type))doc.meta.title=(doc.exam?'试卷｜':'')+file.name.replace(/\.[^.]+$/,'')
    }catch(e){
      if(signal.aborted||e?.name==='AbortError')throw e
      errors.push(e)
      issue(file,e?.name==='InvalidPDFException'?'PDF 文件损坏或格式不正确':e?.message||String(e))
    }
  }
  if(!added){
    if(files.length===1&&errors.length===1)throw errors[0]
    if(!errors.length)throw Error('没有新内容，可能已导入相同图片')
    throw Error('全部文件导入失败：'+issues.map(i=>i.name+' '+i.reason).join('；'))
  }
  if(!doc.meta.title&&files.length)doc.meta.title=(doc.exam?'试卷｜':'')+files[0].name.replace(/[_-]?\d*\.[^.]+$/,'')
  return doc
}

async function restore(raw,progress,signal){
  const SAFE=/^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/i
  const report=typeof progress==='function'?progress:()=>{}
  const safeQr=v=>typeof v==='string'&&SAFE.test(v.trim())?v.trim():''
  const checkSrc=value=>{
    if(value==null)return ''
    if(typeof value!=='string')throw Error('图片数据无效')
    const s=value.trim()
    if(!s||/^blob:/i.test(s))return ''
    if(!/^data:/i.test(s))throw Error('禁止使用远程或外部图片地址')
    if(!SAFE.test(s))throw Error('图片数据格式无效')
    return s
  }
  const input=raw?.article||raw
  if(!Array.isArray(input?.blocks)||!input.blocks.length)throw Error('备份文件格式无效')
  if(input.blocks.some(b=>!b||!Object.hasOwn(BLOCK_DEFS,b.type)||Object.hasOwn(b,'__proto__')))throw Error('图文备份包含未知模块')
  const {article,warnings}=normalizeArticle(input)
  if(warnings.length)throw Error(warnings[0])
  const doc={...article,exam:!!input.exam,pdfs:[],link:'',code:'',links:[]}
  const savedLinks=(Array.isArray(input.links)?input.links:[]).filter(l=>l&&typeof l==='object'&&String(l.url||'').trim())
  if(savedLinks.length){
    doc.links=savedLinks.map(l=>{
      const parsed=parseLink(String(l.url))
      return makeLinkRecord({...l,url:parsed.link,code:l.code!=null?l.code:parsed.code},doc.meta.title)
    })
  }else if(input.link){
    const parsed=parseLink(String(input.link))
    doc.links=[makeLinkRecord({name:doc.meta.title,url:parsed.link,code:input.code!=null?input.code:parsed.code},doc.meta.title)]
  }
  syncPrimary(doc)
  const total=doc.blocks.reduce((n,b)=>n+(b.type==='image'?1:b.type==='gallery'?b.items.length:0),0)
  let done=0
  const upload=async(src,label)=>{
    const s=checkSrc(src)
    if(!s)return ''
    if(signal&&typeof signal.throwIfAborted==='function')signal.throwIfAborted()
    done++
    report('恢复图片 '+done+' / '+total+(label?' · '+label:''))
    let blob
    try{blob=dataURLToBlob(s)}catch{throw Error('图片数据无效')}
    if(!blob)throw Error('图片数据无效')
    const key=await put(blob,signal)
    if(typeof key!=='string'||!key)throw Error('图片上传失败')
    return key
  }
  const roles={intro:'preface',analysis:'h1',choice:'p',written:'p',answers:'gallery',questions:'gallery',download:'downloads'}
  const used=new Set()
  for(const [i,b] of doc.blocks.entries()){
    b.id=uid()
    if(b.role){
      if(roles[b.role]!==b.type||used.has(b.role))delete b.role
      else used.add(b.role)
    }
    if('qrSrc' in b)b.qrSrc=safeQr(b.qrSrc)
    if(b.type==='downloads')for(const it of b.items){it.id=uid();it.qrSrc=safeQr(it.qrSrc)}
    const images=b.type==='gallery'?b.items:b.type==='image'?[b]:[]
    for(const [j,it] of images.entries()){
      const key=await upload(it.src,it.name)
      if(!key||key.endsWith('.pdf'))throw Error('备份中缺少图片')
      it.id=uid()
      it.key=key
      delete it.src
      if(b.type==='gallery'){
        const original=input.blocks[i].items[j]
        it.text=String(original.text||'').slice(0,18000)
        if(Number.isInteger(original.page))it.page=original.page
      }
    }
  }
  return doc
}
