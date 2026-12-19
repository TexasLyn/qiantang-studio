import {compactDomainContext} from '../admin/context-manager.js'
import {revertSelectedChanges} from '../admin/commands.js'

// Contracts intentionally independent of production code. Keep minimal failing inputs in reports.
export function probe(){
  const failures=[]
  let n=0
  for(const window of [1024,4096,8192])for(const count of [1,3]){
    const calls=Array.from({length:count},(_,i)=>({type:'toolCall',id:'call'+i,name:'get_document',arguments:{}}))
    const messages=[{role:'user',content:'第一轮'},{role:'assistant',content:[{type:'text',text:'文'.repeat(window)},...calls]},
      ...calls.map(c=>({role:'toolResult',toolCallId:c.id,content:[{type:'text',text:'ok'}]})),{role:'user',content:'继续'}]
    const kept=compactDomainContext(messages,null,{contextWindow:window})
    const results=kept.filter(m=>m.role==='toolResult')
    n++
    if(kept.at(-1)?.content!=='继续'||results.length!==(kept.some(m=>m.role==='assistant')?count:0))
      failures.push({kind:'pair',window,count,roles:kept.map(m=>m.role)})
  }
  for(const order of ['acbd','cabd','abdc','acdb']){
    const make=ids=>({meta:{},blocks:[...ids].map(id=>({id,type:'p',text:id}))})
    const base=make('abcd'),current=make(order)
    current.blocks.find(b=>b.id==='b').text='人工保留'
    const ids=order==='abdc'?['d']:order==='acdb'?['c','d']:['c']
    const out=revertSelectedChanges(current,base,ids)
    const actual=out.blocks.map(b=>b.id).join('')
    n++
    if(actual!=='abcd'||out.blocks.find(b=>b.id==='b')?.text!=='人工保留')
      failures.push({kind:'undo',order,ids,actual,expected:'abcd'})
  }
  return {n,failures}
}
if(process.argv[1]?.endsWith('/probes.js'))console.log(JSON.stringify(probe()))
