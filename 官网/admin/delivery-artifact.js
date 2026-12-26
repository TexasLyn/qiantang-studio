const encoder=new TextEncoder()
async function sha256(value){
  const bytes=typeof value==='string'?encoder.encode(value):value
  const digest=await crypto.subtle.digest('SHA-256',bytes)
  return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('')
}
function downloadsOf(doc){
  const list=Array.isArray(doc?.links)&&doc.links.length?doc.links:(doc?.link?[{name:doc?.meta?.title||'资料',url:doc.link,code:doc.code||''}]:[])
  return list.filter(x=>x&&typeof x==='object'&&String(x.url||'').trim()).map(x=>({
    name:String(x.name||'').slice(0,150),url:String(x.url).trim(),code:String(x.code||'').slice(0,40),
    files:Array.isArray(x.files)?x.files.map(f=>({name:String(f?.name||''),size:Number(f?.size)||0})).filter(f=>f.name):[],
  }))
}
export async function createDeliveryManifest(doc,out){
  if(!doc||typeof doc!=='object'||typeof out?.html!=='string')throw Error('交付产物无效')
  const template=document.createElement('template');template.innerHTML=out.html
  const images=[]
  for(const [ordinal,img] of [...template.content.querySelectorAll('img')].entries()){
    const src=img.getAttribute('src')||''
    images.push({ordinal,alt:String(img.getAttribute('alt')||'').slice(0,200),
      sourceKind:/^data:image\//i.test(src)?'inline':/^https:\/\//i.test(src)?'public':'other',
      srcHash:await sha256(src),...(src.match(/^data:(image\/[\w.+-]+);/i)?{mime:src.match(/^data:(image\/[\w.+-]+);/i)[1]}:{})})
  }
  const [docHash,htmlHash]=await Promise.all([sha256(JSON.stringify(doc)),sha256(out.html)])
  return {version:1,artifactId:'art_'+htmlHash.slice(0,24),docHash,htmlHash,
    meta:{title:String(doc.meta?.title||''),author:String(doc.meta?.author||''),digest:String(doc.meta?.digest||'')},
    exam:doc.exam!==false,images,downloads:downloadsOf(doc)}
}
