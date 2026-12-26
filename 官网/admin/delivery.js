import {zipSync,strToU8} from '/vendor/zip.js'
import {request,assemble,media} from './model.js'
import {isPublicHttps,resolvePublicBase} from './delivery-policy.js'
async function inline(src,signal){
  if(isDataImg(src))return src
  if(!src.startsWith(location.origin+'/media/'))throw Error('存在外部图片，请先改用本地图片')
  const r=await fetch(src,{signal})
  if(!r.ok)throw Error('原图无法读取，请重新登录或检查素材')
  return readBlobAsDataUrl(await r.blob())
}
function readBlobAsDataUrl(blob){
  return new Promise((ok,fail)=>{
    const fr=new FileReader()
    fr.onload=()=>ok(fr.result)
    fr.onerror=()=>fail(Error('无法读取图片'))
    fr.readAsDataURL(blob)
  })
}
async function inlineDelivery(src,signal){
  if(isDataImg(src))return src
  if(isPublicHttps(src)){
    const r=await fetch(src,{signal,credentials:'omit'})
    if(!r.ok)throw Error('公网图片无法匿名读取（HTTP '+r.status+'）')
    return readBlobAsDataUrl(await r.blob())
  }
  return inline(src,signal)
}
const publicBaseOf=doc=>resolvePublicBase(doc?.settings||{})
function publicMediaUrl(src,base){
  if(!base||typeof src!=='string')return ''
  const origin=typeof location!=='undefined'&&location.origin?location.origin:''
  if(origin&&src.startsWith(origin+'/media/'))return base+src.slice(origin.length)
  if(/^\/media\//.test(src))return base+src
  return ''
}
export async function build(doc,progress,signal){
  const article=assemble(doc)
  const s=doc.settings||{}
  const options={mode:'export',fontFidelity:s.fontFidelity,brandFonts:true,pangu:s.pangu,headFont:s.headFont,bodySize:s.bodySize,bodyLineHeight:s.bodyLineHeight,bodyBold:s.bodyBold,unicodeChem:s.unicodeChem}
  const refs=renderArticle(article,{...options,imageMode:'collect'}).images
  await ensureBrandFonts()
  const base=publicBaseOf(doc)
  const map=new Map()
  let hasLocalBase64Images=false
  for(const [i,rec] of refs.entries()){
    signal.throwIfAborted()
    progress('准备图片 '+(i+1)+' / '+refs.length)
    if(rec.broken&&rec.kind!=='heading')throw Error('图片缺失：'+rec.name)
    if(rec.kind==='heading')map.set(rec.key,await renderTextImage(rec.text,rec.style))
    else{
      const pub=publicMediaUrl(rec.src,base)||(isPublicHttps(rec.src)&&base&&(rec.src===base||rec.src.startsWith(base+'/'))?rec.src:'')
      if(pub){
        let w=0,h=0
        try{const im=await loadImage(pub);w=im.naturalWidth;h=im.naturalHeight}
        catch{throw Error('公网图片无法读取，请检查匿名访问、跨域和资源地址')}
        map.set(rec.key,{src:pub,ok:true,w,h})
      }else{
        const src=await inline(rec.src)
        if(/^data:image\//i.test(src))hasLocalBase64Images=true
        const image=await loadImage(src)
        map.set(rec.key,{src,ok:true,w:image.naturalWidth,h:image.naturalHeight})
      }
    }
  }
  const result=renderArticle(article,options,map)
  result.html=await ensureUniqueInlineImages(result.html)
  if(doc.link&&article.blocks.some(b=>b.role==='download')&&!refs.some(r=>r.kind==='qr'))throw Error('二维码生成失败，请使用更短的分享链接')
  return {...result,article,map,options,hasLocalBase64Images}
}
let crcTable=null
function crc32(bytes){
  if(!crcTable){
    crcTable=new Uint32Array(256)
    for(let n=0;n<256;n++){
      let c=n
      for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1
      crcTable[n]=c>>>0
    }
  }
  let crc=0xffffffff
  for(const byte of bytes)crc=crcTable[(crc^byte)&255]^(crc>>>8)
  return (crc^0xffffffff)>>>0
}
function bytesFromDataUrl(dataUrl){
  const match=/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/i.exec(dataUrl||'')
  if(!match)throw Error('重复图片需要 PNG 数据')
  const raw=atob(match[1]),bytes=new Uint8Array(raw.length)
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
  if(bytes.length<40||bytes[0]!==137||String.fromCharCode(...bytes.subarray(1,4))!=='PNG')throw Error('PNG 数据无效')
  return bytes
}
function base64FromBytes(bytes){
  let binary=''
  for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768))
  return btoa(binary)
}
export function pngWithOccurrence(dataUrl,occurrence){
  const bytes=bytesFromDataUrl(dataUrl),encoder=new TextEncoder()
  const text=encoder.encode('qth-occurrence\0'+String(occurrence)),type=encoder.encode('tEXt')
  const chunk=new Uint8Array(12+text.length),view=new DataView(chunk.buffer)
  view.setUint32(0,text.length)
  chunk.set(type,4);chunk.set(text,8)
  view.setUint32(8+text.length,crc32(chunk.subarray(4,8+text.length)))
  const output=new Uint8Array(bytes.length+chunk.length)
  output.set(bytes.subarray(0,bytes.length-12))
  output.set(chunk,bytes.length-12)
  output.set(bytes.subarray(bytes.length-12),bytes.length+chunk.length-12)
  return 'data:image/png;base64,'+base64FromBytes(output)
}
async function duplicateAsPng(src){
  if(/^data:image\/png;base64,/i.test(src))return src
  const image=await loadImage(src),canvas=document.createElement('canvas')
  canvas.width=image.naturalWidth;canvas.height=image.naturalHeight
  canvas.getContext('2d').drawImage(image,0,0)
  return canvas.toDataURL('image/png')
}
export async function ensureUniqueInlineImages(html){
  const template=document.createElement('template')
  template.innerHTML=html
  const seen=new Set();let occurrence=0
  for(const img of template.content.querySelectorAll('img')){
    const src=img.getAttribute('src')||''
    if(!/^data:image\//i.test(src))continue
    if(!seen.has(src)){seen.add(src);continue}
    const png=await duplicateAsPng(src)
    let candidate
    do{candidate=pngWithOccurrence(png,++occurrence)}while(seen.has(candidate))
    img.setAttribute('src',candidate);seen.add(candidate)
  }
  return template.innerHTML
}

export function copyRich(html){
  return navigator.clipboard.write([new ClipboardItem({
    'text/html':new Blob([html],{type:'text/html'}),
    'text/plain':new Blob([toPlainText(html)],{type:'text/plain'})
  })])
}
export async function bundle(doc,output,progress,signal){
  const files={},names=[]
  const node=document.createElement('template')
  node.innerHTML=output.html
  let index=0
  for(const im of node.content.querySelectorAll('img')){
    signal.throwIfAborted()
    const src=await inlineDelivery(im.src,signal)
    const blob=dataURLToBlob(src)
    const file='images/'+String(++index).padStart(3,'0')+'.'+blob.type.split('/')[1].replace('jpeg','jpg')
    names.push(file+'　'+im.alt)
    files[file]=new Uint8Array(await blob.arrayBuffer())
    im.src=file
  }
  for(const [i,pdf] of doc.pdfs.entries()){
    signal.throwIfAborted()
    progress('打包原件 '+(i+1)+' / '+doc.pdfs.length)
    const r=await fetch(media(pdf.key),{signal})
    if(!r.ok)throw Error('原件缺失')
    files['pdf/'+(i+1)+'-'+pdf.name.replace(/[^\w\u3400-\u9fff. +（）()-]/g,'_')]=new Uint8Array(await r.arrayBuffer())
  }
  files['article.html']=strToU8(wrapStandaloneHTML(doc,node.innerHTML))
  files['图文清单.txt']=strToU8([doc.meta.title,doc.meta.author,doc.meta.digest,'',...names].join('\n'))
  return new Blob([zipSync(files,{level:0})],{type:'application/zip'})
}
export async function uploadImages(output,progress,signal){
  const hosted=new Map()
  for(const [key,value] of output.map){
    progress('上传至微信 '+(hosted.size+1)+' / '+output.map.size)
    let src=value.src
    if(!/^data:image\//i.test(src))src=await inlineDelivery(src,signal)
    if(!/^data:image\/(png|jpeg);/.test(src))src=(await rasterize(src,0)).src
    const {url}=await request('/api/wechat','POST',dataURLToBlob(src),signal)
    hosted.set(key,{src:url,ok:true})
  }
  return renderArticle(output.article,output.options,hosted).html
}
export async function backup(doc){
  const SAFE=/^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/i
  const safeQr=v=>typeof v==='string'&&SAFE.test(v.trim())?v.trim():''
  if(!doc||typeof doc!=='object'||Array.isArray(doc))throw Error('文档无效')
  const art=deepClone(doc)
  delete art.pdfs
  const embed=async(value,label)=>{
    const s=typeof value==='string'?value.trim():''
    if(!s)throw Error((label||'图片')+'缺少地址')
    const out=await inline(s)
    if(typeof out!=='string'||!SAFE.test(out))throw Error('图片数据格式无效')
    return out
  }
  for(const b of Array.isArray(art.blocks)?art.blocks:[]){
    if(!b||typeof b!=='object'||Array.isArray(b))continue
    if('qrSrc' in b){
      const q=safeQr(b.qrSrc)
      if(q)b.qrSrc=q;else delete b.qrSrc
    }
    if(b.type==='gallery'&&Array.isArray(b.items)){
      for(const it of b.items){
        if(!it||typeof it!=='object'||Array.isArray(it))continue
        const src=it.key?media(it.key):it.src
        it.src=await embed(src,it.name)
        delete it.key
        delete it.pdf
      }
    }else if(b.type==='image'){
      const src=b.key?media(b.key):b.src
      b.src=await embed(src,b.name)
      delete b.key
    }
  }
  if('qrSrc' in art){
    const q=safeQr(art.qrSrc)
    if(q)art.qrSrc=q;else delete art.qrSrc
  }
  downloadText('图文-'+stamp()+'.json',JSON.stringify(art),'application/json')
}
