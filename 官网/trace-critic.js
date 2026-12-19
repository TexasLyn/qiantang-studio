// Deterministic findings. No model or developer task sees production prompts.
export function critique(t,contents={}){
  const issues=[]
  const events=t.events, end=events.at(-1), start=events.find(e=>e.type==='run.start')
  const by=type=>events.filter(e=>e.type===type)
  const flag=(kind,e,confirmed=false)=>issues.push({kind,seq:e?.seq,confirmed})
  if(!start||end?.type!=='run.end'||t.droppedEvents)flag('incomplete',end,true)
  const calls=by('tool.call'),results=by('tool.result'),seen=new Set()
  const outcome=end?.type==='run.end'?end.data:{}
  const text=value=>typeof value==='string'?value:typeof value?.$ref==='string'&&typeof contents[value.$ref]==='string'?contents[value.$ref]:value?.preview||''
  const prompt=text(start?.data?.prompt),reply=text(outcome.reply)
  const usage=outcome.usage||by('usage').at(-1)?.data.usage||{}
  let invalid=0,recovered=0
  for(const e of calls){
    const {callId,name,args}=e.data
    const result=results.find(x=>x.data.callId===callId)
    if(!result){flag('missing-result',e,true);continue}
    if(result.data.isError||result.data.error||result.data.result?.denied){
      invalid++
      flag('tool-error',result,true)
      if(results.some(x=>x.seq>result.seq&&x.data.name===name&&!x.data.error&&!x.data.isError))recovered++
    }
    const key=JSON.stringify([name,args])
    if(seen.has(key)&&/^(get_|list_|read_)/.test(name))flag('duplicate-read',e)
    if(/^(update_|insert_|delete_|batch_|move_|undo)/.test(name))seen.clear()
    else seen.add(key)
    if(name==='ask_user'&&/直接|无需询问/.test(prompt))flag('interruption',e)
    if(name==='validate_document'&&start?.data.exam===false&&Array.isArray(result.data.result)&&
        result.data.result.some(i=>['link-missing','number-gap'].includes(i.code)))flag('exam-rule',result)
  }
  if(calls.filter(e=>e.data.name==='get_component_schema').length>=2)flag('schema-cost',start)
  if(usage.total_tokens>4*usage.peak_context_tokens)flag('context-cost',end)
  if(/已(保存|应用|写入)/.test(reply)&&outcome.change!=='applied')flag('claim-mismatch',end)
  if(/规则|限制|不允许|无法/.test(reply))flag('rule-friction',end)
  if(/纯.*(专题|自由图文)/.test(prompt)&&outcome.artifact?.exam){
    flag('template',end)
    if(/已.*(转换|转为)/.test(reply))flag('claim-mismatch',end,true)
  }
  if(outcome.status==='error')flag('run-error',end,true)
  return {runId:t.runId,issues,metrics:{total:usage.total_tokens??null,uncached:usage.total_tokens==null?null:usage.total_tokens-(usage.cache_read_tokens||0),
    estimated:!!usage.estimated,peak:usage.peak_context_tokens??null,tools:calls.length,invalid,interactions:by('resume').length,
    retryRecovery:invalid?recovered/invalid:null,ms:t.elapsedMs,status:outcome.status}}
}
export function evolve(reviews){
  const groups=new Map()
  for(const r of reviews)for(const i of r.issues){
    if(!groups.has(i.kind))groups.set(i.kind,new Set())
    groups.get(i.kind).add(r.runId)
  }
  return [...groups].map(([kind,ids])=>({kind,runs:ids.size,action:ids.size<2?'collect':
    ({'schema-cost':'对照精简组件协议','context-cost':'消融常驻上下文与重复工具','duplicate-read':'核对快照版本后合并重复读',
      template:'核对转换能力和模板边界','rule-friction':'逐条审查规则必要性'})[kind]||'建立最小复现后复核'}))
}
