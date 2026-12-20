import {zipSync,strToU8} from '/vendor/zip.js'
import {request,assemble,media} from './model.js'
async function inline(src){
  if(isDataImg(src))return src
  if(!src.startsWith(location.origin+'/media/'))throw Error('存在外部图片，请先改用本地图片')
  const r=await fetch(src)
  if(!r.ok)throw Error('原图无法读取，请重新登录或检查素材')
  return new Promise((ok,fail)=>{
    const fr=new FileReader()
    fr.onload=()=>ok(fr.result)
    fr.onerror=()=>fail(Error('无法读取图片'))
    r.blob().then(b=>fr.readAsDataURL(b)).catch(fail)
  })
}
function isPublicHttps(u){
  if(typeof u!=='string')return false
  const s=u.trim()
  if(!/^https:\/\//i.test(s))return false
  try{
    const h=new URL(s).hostname.toLowerCase()
    if(h==='localhost'||h==='127.0.0.1'||h==='0.0.0.0'||h==='::1'||h==='[::1]'||h.endsWith('.local'))return false
    if(/^10\./.test(h)||/^192\.168\./.test(h)||/^172\.(1[6-9]|2\d|3[01])\./.test(h)||/^169\.254\./.test(h))return false
    return true
  }catch(e){return false}
}
function publicBaseOf(doc){
  const s=(doc&&doc.settings)||{}
  const base=typeof s.publicAssetBase==='string'?s.publicAssetBase.trim().replace(/\/+$/,''):''
  if(isPublicHttps(base))return base
  if(typeof location!=='undefined'&&isPublicHttps(location.origin))return location.origin
  return ''
}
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
        try{const im=await loadImage(pub);w=im.naturalWidth;h=im.naturalHeight}catch(e){}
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
  if(doc.link&&article.blocks.some(b=>b.role==='download')&&!refs.some(r=>r.kind==='qr'))throw Error('二维码生成失败，请使用更短的分享链接')
  return {...result,article,map,options,hasLocalBase64Images}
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
    const blob=dataURLToBlob(im.src)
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
