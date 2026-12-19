// 只采信同一份原卷内明确列出题数、且首题号吻合的两个大题标题。
export function examSections(doc){
  const pages=(doc.blocks||[]).filter(b=>b?.role==='questions'&&!b.hidden&&Array.isArray(b.items)).flatMap(b=>b.items)
  if(!pages.length||!pages[0]?.pdf||pages.some(it=>it?.pdf!==pages[0].pdf))return null
  const text=pages.map(it=>it.text||'').join('\n').replace(/\s/g,'')
  const headings=[...text.matchAll(/([一二])[、.．](非?选择题)[(（]本大题共(\d{1,3})小题[^）)]{0,180}[）)][。；;]?(\d{1,3})[.．、]/g)]
  if(headings.length!==2)return null
  const [a,b]=headings
  const choice=Number(a[3]),written=Number(b[3])
  if(a[1]!=='一'||a[2]!=='选择题'||b[1]!=='二'||b[2]!=='非选择题'||!choice||!written||
    Number(a[4])!==1||Number(b[4])!==choice+1)return null
  return {choice,written}
}
function topics(doc){
  const counts=examSections(doc)
  if(!counts)return null
  const lines=role=>String(doc.blocks.find(b=>b?.role===role&&!b.hidden)?.text||'')
    .split(/<br\s*\/?>|\r?\n/i).filter(line=>line.trim())
  const choice=lines('choice'),written=lines('written'),all=[...choice,...written]
  if(!all.length)return null
  const numbers=all.map(line=>Number(line.replace(/<[^>]*>/g,'').trim().match(/^(?:第|[（(])?(\d{1,3})(?=$|[\s.．、:：;；题（()）])/u)?.[1]))
  const total=counts.choice+counts.written
  const complete=numbers.length===total&&numbers.every((n,i)=>n===i+1)
  return {counts,choice,written,all,numbers,total,complete}
}
export function sectionIssues(doc){
  const t=topics(doc)
  if(!t||t.complete&&t.choice.length===t.counts.choice)return []
  const missing=Array.from({length:t.total},(_,i)=>i+1).filter(n=>!t.numbers.includes(n))
  const detail=missing.length?'，请核对未识别的题号 '+missing.join('、'):'，请核对分组、顺序和重复项'
  return [{code:'exam-sections',message:'卷面要求选择题 1–'+t.counts.choice+'，非选择题 '+(t.counts.choice+1)+'–'+t.total+'，每题一行'+detail}]
}
export function regroupTopics(doc){
  const t=topics(doc)
  if(!t?.complete||t.choice.length===t.counts.choice)return null
  return {choice:t.all.slice(0,t.counts.choice).join('<br>'),written:t.all.slice(t.counts.choice).join('<br>')}
}
