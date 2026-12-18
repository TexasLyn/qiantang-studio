const list=document.querySelector('#list'),q=document.querySelector('input')
q.value=new URLSearchParams(location.search).get('q')||''
function add(parent,tag,text,href){
  const el=document.createElement(tag)
  el.textContent=text
  if(href){el.href=href;el.rel='noreferrer';el.className='btn'}
  parent.append(el)
  return el
}
fetch('/api/papers').then(r=>r.json()).then(papers=>{
  function draw(){
    const shown=papers.filter(p=>(p.title+p.digest).toLowerCase().includes(q.value.trim().toLowerCase()))
    list.replaceChildren()
    document.querySelector('#count').textContent=shown.length+' 份资料'
    for(const p of shown){
      const row=add(list,'article','')
      const info=add(row,'div','')
      add(info,'small',new Date(p.updated).toLocaleDateString('zh-CN')+' 上架')
      add(info,'h3',p.title)
      if(p.digest)add(info,'p',p.digest)
      for(const f of p.files)add(row,'a',p.files.length===1?'下载 PDF ↓':f.name+' ↓',f.href)
      if(p.url)add(row,'a','网盘下载 ↗'+(p.code?'　提取码 '+p.code:''),p.url)
    }
    if(!shown.length)add(list,'p',papers.length?'没有匹配的试卷，请换个关键词。':'暂无公开试卷。')
  }
  q.oninput=draw
  draw()
}).catch(()=>list.textContent='试卷库暂时无法加载，请刷新重试。')
