import qrcode from '/vendor/qr.js'
window.QRGen=qrcode
export const block=(type,fields={})=>Object.assign(newBlock(type),fields)
export const roles={intro:'前言',analysis:'试题简析',choice:'一、选择题',written:'二、非选择题',answers:'答案',questions:'试题',download:'资料下载'}
export const role=(doc,key)=>doc.blocks.find(b=>b.role===key)
export const pages=doc=>doc.blocks.flatMap(b=>b.type==='gallery'?b.items:[])
export const label=b=>roles[b.role]||(['p','h1','h2'].includes(b.type)&&plainOf(b.text).slice(0,20))||BLOCK_DEFS[b.type].label
export function fresh(exam=true){
  const doc=newArticle()
  doc.settings.fontFidelity=true
  const middle=exam?[
    block('preface',{role:'intro',title:''}),
    block('h1',{role:'analysis',text:'试题简析'}),
    block('p',{role:'choice'}),block('p',{role:'written'}),
    block('gallery',{role:'answers',sortByName:false}),
    block('gallery',{role:'questions',sortByName:false}),
    block('downloads',{role:'download'})
  ]:[block('p')]
  return {...doc,exam,pdfs:[],link:'',code:'',blocks:[
    block('header',{column:exam?'试卷分享':'',tide:false}),...middle,
    block('footer',{intro:'钱塘化韵（Qiantang Chem）是一个浙江省高中选考化学教学与备考资料项目。',showQr:false})]}
}
export const media=key=>location.origin+'/media/'+key
export const srcOf=item=>item.key?media(item.key):item.src
export function assemble(doc){
  const out={...doc,blocks:[]}
  const hasTopics=doc.blocks.some(b=>!b.hidden&&['choice','written'].includes(b.role)&&plainOf(b.text))
  for(const b of doc.blocks){
    if(b.hidden)continue
    if(b.role==='intro'&&!plainOf(b.body)||b.role==='analysis'&&!hasTopics)continue
    if(b.role==='choice'||b.role==='written'){
      if(plainOf(b.text))out.blocks.push({...b,text:'<strong>'+roles[b.role]+'</strong><br>'+sanitizeRich(b.text)})
    }else if(b.type==='gallery'){
      if(!b.items.length)continue
      if(b.role)out.blocks.push(block('h2',{text:roles[b.role],id:b.id+'head'}))
      out.blocks.push({...b,items:b.items.map(it=>({...it,src:srcOf(it)}))})
    }else if(b.role==='download'){
      if(!doc.link)continue
      const item={...newDownloadItem(),name:doc.meta.title,url:doc.link,code:doc.code,format:doc.pdfs.length?'PDF':''}
      out.blocks.push({...b,title:'',items:[item]})
    }else if(b.type==='image')out.blocks.push({...b,src:srcOf(b)})
    else out.blocks.push(b)
  }
  return out
}
export async function request(path,method='GET',payload,signal){
  const binary=payload instanceof Blob
  const r=await fetch(path,{method,headers:{'X-Studio':'1',...(!binary&&payload?{'Content-Type':'application/json'}:{})},body:binary?payload:JSON.stringify(payload),signal})
  const result=await r.json()
  if(!r.ok)throw Error(result.error||'请求失败')
  return result
}
export function parseLink(value){
  if(!value.trim())return {link:'',code:''}
  const url=value.match(/https:\/\/[^\s，。；、"<>]+/)?.[0]
  if(!url)throw Error('请粘贴 HTTPS 分享链接')
  const u=new URL(url)
  if(u.username||u.password)throw Error('链接中不能包含账号信息')
  return {link:u.href,code:value.match(/(?:提取码|密码|访问码)\s*[:：]?\s*([\w-]+)/)?.[1]||u.searchParams.get('code')||u.searchParams.get('pwd')||''}
}
