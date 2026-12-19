// Deterministic findings. No model or developer task sees production prompts.
function normalizeTitle(s){
  return String(s).replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim().toLowerCase()
}
function headingText(node){
  for(const k of ['text','content','value','title']){
    if(typeof node[k]==='string')return node[k]
  }
  if(typeof node.children==='string')return node.children
  if(Array.isArray(node.children))return node.children.map(x=>typeof x==='string'?x:headingText(x||{})).join('')
  return ''
}
function collectHeadings(root){
  const h1=[],h2=[],seen=new Set()
  const scan=(s)=>{
    for(const m of String(s).matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi))h1.push(m[1])
    for(const m of String(s).matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi))h2.push(m[1])
  }
  const visit=(node,depth)=>{
    if(node==null||depth>6||typeof node!=='object')return
    if(seen.has(node))return
    seen.add(node)
    if(Array.isArray(node)){for(const v of node)visit(v,depth+1);return}
    const tag=typeof (node.type??node.tag??node.role)==='string'?(node.type??node.tag??node.role).toLowerCase():''
    if(tag==='h1'||tag==='h2'){
      const t=headingText(node)
      if(t)(tag==='h1'?h1:h2).push(t)
    }
    for(const v of Object.values(node)){
      if(typeof v==='string')scan(v)
      else visit(v,depth+1)
    }
  }
  visit(root,0)
  return {h1:h1.map(normalizeTitle).filter(Boolean),h2Count:h2.length}
}
function collectTitles(root){
  const titles=[],seen=new Set()
  const visit=(node,depth)=>{
    if(node==null||depth>5||typeof node!=='object')return
    if(seen.has(node))return
    seen.add(node)
    if(Array.isArray(node)){for(const v of node)visit(v,depth+1);return}
    for(const k of ['title','docTitle','documentTitle']){
      if(typeof node[k]==='string'&&node[k].trim())titles.push(normalizeTitle(node[k]))
    }
    for(const v of Object.values(node))if(typeof v==='object')visit(v,depth+1)
  }
  visit(root,0)
  return titles.filter(Boolean)
}
function collectStrings(root,out,state={chars:0},depth=0){
  if(root==null||depth>6||state.chars>20000)return
  if(typeof root==='string'){out.push(root);state.chars+=root.length;return}
  if(typeof root!=='object')return
  if(Array.isArray(root)){for(const v of root)collectStrings(v,out,state,depth+1);return}
  for(const v of Object.values(root))collectStrings(v,out,state,depth+1)
}
function rawSyntax(text){
  const tags=[]
  if(/<\s*sub\b[^>]*>/i.test(text))tags.push('sub')
  if(/<\s*sup\b[^>]*>/i.test(text))tags.push('sup')
  let unclosedCe=false
  const re=/\\ce\{/gi
  let m
  while((m=re.exec(text))){
    let depth=0,closed=false
    for(let i=m.index+3;i<text.length;i++){
      const ch=text[i]
      if(ch==='{')depth++
      else if(ch==='}'){depth--;if(depth===0){closed=true;break}}
    }
    if(!closed){unclosedCe=true;break}
    re.lastIndex=m.index+4
  }
  return {tags,unclosedCe,leak:tags.length>0||unclosedCe}
}
export function critique(t,contents={}){
  const issues=[]
  const events=t.events, end=events.at(-1), start=events.find(e=>e.type==='run.start')
  const by=type=>events.filter(e=>e.type===type)
  const flag=(kind,e,confirmed=false,opts={})=>issues.push({kind,seq:e?.seq,confirmed,
    signalType:opts.signalType||(confirmed?'confirmed':'heuristic'),evidence:opts.evidence||{}})
  if(!start||end?.type!=='run.end'||t.droppedEvents)flag('incomplete',end,true,{
    evidence:{endType:end?.type??null,droppedEvents:!!t.droppedEvents,hasStart:!!start}})
  const calls=by('tool.call'),results=by('tool.result'),seen=new Set()
  const outcome=end?.type==='run.end'?end.data:{}
  const text=value=>typeof value==='string'?value:typeof value?.$ref==='string'&&typeof contents[value.$ref]==='string'?contents[value.$ref]:value?.preview||''
  const prompt=text(start?.data?.prompt),reply=text(outcome.reply)
  const usage=outcome.usage||by('usage').at(-1)?.data.usage||{}
  let invalid=0,recovered=0,missing=0
  for(const e of calls){
    const {callId,name,args}=e.data||{}
    const result=results.find(x=>x.data?.callId===callId)
    if(!result){missing++;flag('missing-result',e,true,{evidence:{tool:name||null}});continue}
    const failed=!!(result.data?.isError||result.data?.error||result.data?.result?.denied)
    if(failed){
      invalid++
      flag('tool-error',result,true,{evidence:{tool:name||null,
        errorKind:result.data?.isError?'isError':result.data?.result?.denied?'denied':'error'}})
      if(results.some(x=>x.seq>result.seq&&x.data?.name===name&&!x.data?.error&&!x.data?.isError))recovered++
    }
    const key=JSON.stringify([name,args])
    if(seen.has(key)&&/^(get_|list_|read_)/.test(name||''))flag('duplicate-read',e,false,{evidence:{tool:name||null}})
    if(/^(update_|insert_|delete_|batch_|move_|undo)/.test(name||''))seen.clear()
    else seen.add(key)
    if(name==='ask_user'&&/直接|无需询问/.test(prompt))flag('interruption',e,false,{
      evidence:{tool:'ask_user',promptHasDirective:true}})
    if(name==='validate_document'&&start?.data?.exam===false&&Array.isArray(result.data?.result)&&
        result.data.result.some(i=>['link-missing','number-gap'].includes(i.code))){
      const codes=[...new Set(result.data.result.map(i=>i?.code).filter(c=>['link-missing','number-gap'].includes(c)))]
      flag('exam-rule',result,false,{evidence:{tool:'validate_document',codes}})
    }
  }
  const schemaCalls=calls.filter(e=>e.data?.name==='get_component_schema').length
  if(schemaCalls>=2)flag('schema-cost',start,false,{evidence:{schemaCalls}})
  if(usage.total_tokens>4*usage.peak_context_tokens)flag('context-cost',end,false,{
    evidence:{totalTokens:usage.total_tokens??null,peakContextTokens:usage.peak_context_tokens??null,
      ratio:usage.peak_context_tokens?Math.round((usage.total_tokens/usage.peak_context_tokens)*100)/100:null}})
  if(/已(保存|应用|写入)/.test(reply)&&outcome.change!=='applied')flag('claim-mismatch',end,false,{
    evidence:{claimedSaved:true,change:typeof outcome.change==='string'?outcome.change.slice(0,32):null,
      artifactExam:!!outcome.artifact?.exam}})
  const rawSp=start?.data?.systemPrompt??t.injected?.systemPrompt??
    events.find(e=>e.type==='system.prompt'||e.type==='prompt.system')?.data?.systemPrompt
  const spText=typeof rawSp==='string'?rawSp:Array.isArray(rawSp)?rawSp.map(text).join('\n'):text(rawSp)
  const systemPromptLength=spText.length
  if(/规则|限制|不允许|无法/.test(reply))flag('rule-friction',end,false,{
    signalType:'harness-suspect',evidence:{systemPromptLength,systemPromptPresent:systemPromptLength>0,
      toolCalls:calls.length,artifactPresent:!!outcome.artifact,
      artifactState:outcome.artifact?(outcome.artifact.exam===true?'exam':'present'):'missing'}})
  if(/纯.*(专题|自由图文)/.test(prompt)&&outcome.artifact?.exam){
    flag('template',end,false,{evidence:{artifactExam:true}})
    if(/已.*(转换|转为)/.test(reply))flag('claim-mismatch',end,true,{evidence:{claimedConverted:true,artifactExam:true}})
  }
  if(outcome.status==='error')flag('run-error',end,true,{evidence:{status:'error'}})

  // postcheck-overhead: simple edit without tool errors/export, extra postcheck or multi-round overhead
  const exportRequest=/导出|下载|export|pdf|html/i.test(prompt)
  const editCalls=calls.filter(e=>/^(update_|insert_|delete_|batch_|move_|undo)/.test(e.data?.name||''))
  const postcheckCalls=calls.filter(e=>['get_document_diff','validate_document'].includes(e.data?.name)).length
  const totalInvalid=invalid+missing
  if(editCalls.length>=1&&editCalls.length<=3&&!exportRequest&&totalInvalid===0&&postcheckCalls>=1&&
      (postcheckCalls>1||calls.length>=editCalls.length+2)){
    flag('postcheck-overhead',end,false,{signalType:'harness-suspect',evidence:{
      postcheckCalls,editCalls:editCalls.length,toolCalls:calls.length,toolErrors:totalInvalid,
      exportRequest:false,multiRound:calls.length>=editCalls.length+2}})
  }

  // retry-loop: same tool consecutively fails >=2 times or total invalid tools >=2
  const repeatedTools=[]
  let lastTool=null,streak=0,maxStreak=0
  for(const r of results){
    const failed=!!(r.data?.isError||r.data?.error||r.data?.result?.denied)
    const name=r.data?.name??null
    if(failed){
      if(name===lastTool)streak++
      else {lastTool=name;streak=1}
      if(streak>=2&&!repeatedTools.includes(name))repeatedTools.push(name)
      if(streak>maxStreak)maxStreak=streak
    }else{lastTool=null;streak=0}
  }
  if(repeatedTools.length>0||invalid>=2)flag('retry-loop',end,true,{evidence:{
    repeatedTools,consecutiveFailures:maxStreak,invalidTools:invalid,missingResults:missing}})

  // duplicate-title-heading: artifact or tool args have h1 equal to title with multiple h2
  const titles=new Set()
  const artifactH1=[],toolH1=[]
  let h2Count=0
  if(outcome.artifact!=null){
    const h=collectHeadings(outcome.artifact)
    artifactH1.push(...h.h1);h2Count+=h.h2Count
    for(const title of collectTitles(outcome.artifact))titles.add(title)
  }
  for(const e of calls){
    const args=e.data?.args
    if(args==null||typeof args!=='object')continue
    const h=collectHeadings(args)
    toolH1.push(...h.h1);h2Count+=h.h2Count
    for(const title of collectTitles(args))titles.add(title)
  }
  if(typeof start?.data?.title==='string'&&start.data.title.trim())titles.add(normalizeTitle(start.data.title))
  const allH1=[...artifactH1,...toolH1]
  const matchedTitle=[...titles].find(title=>allH1.includes(title))
  const dupArtifact=!!matchedTitle&&artifactH1.includes(matchedTitle)
  const dupArgs=!!matchedTitle&&toolH1.includes(matchedTitle)
  if(matchedTitle&&h2Count>=2)flag('duplicate-title-heading',end,false,{signalType:'harness-suspect',evidence:{
    titleLength:matchedTitle.length,h2Count,h1Count:allH1.length,
    source:dupArtifact&&dupArgs?'both':dupArtifact?'artifact':'tool-args'}})

  // raw-syntax-leak: raw <sub>/<sup> or unclosed \ce{ in reply/artifact summary
  const replyLeak=rawSyntax(reply)
  const artifactParts=[]
  if(typeof outcome.artifact==='string')artifactParts.push(outcome.artifact)
  else if(outcome.artifact)collectStrings(outcome.artifact,artifactParts)
  if(typeof outcome.artifactSummary==='string')artifactParts.push(outcome.artifactSummary)
  else if(outcome.artifactSummary)collectStrings(outcome.artifactSummary,artifactParts)
  const artifactText=artifactParts.join('\n')
  const artifactLeak=rawSyntax(artifactText)
  const fields=[],htmlTags=new Set()
  if(replyLeak.leak){fields.push('reply');for(const tag of replyLeak.tags)htmlTags.add(tag)}
  if(artifactLeak.leak){fields.push('artifact');for(const tag of artifactLeak.tags)htmlTags.add(tag)}
  const unclosedCe=replyLeak.unclosedCe||artifactLeak.unclosedCe
  if(fields.length)flag('raw-syntax-leak',end,true,{evidence:{
    fields,htmlTags:[...htmlTags],unclosedCe,replyLength:reply.length,artifactScanned:artifactText.length}})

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
