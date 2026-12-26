require('./harness.cjs')(async({p,temp,pdf,assert,fs,shot})=>{
 const a=n=>p.locator('[data-a="'+n+'"]:visible').first(),d=n=>p.locator('dialog [data-a="'+n+'"]')
 const act=n=>a(n).click(),da=n=>d(n).click(),done=()=>p.locator('dialog').waitFor({state:'hidden',timeout:20000})
 const saved=async()=>p.evaluate(async()=>{const s=await(await fetch('/api/state')).json();if(!s.drafts?.length)return null;return await(await fetch('/api/draft/'+encodeURIComponent(s.drafts[0].id))).json()})
 const save=async()=>{await act('save');await p.waitForFunction(()=>document.querySelector('#status').textContent==='已保存')}
 const tr=x=>{try{return JSON.parse(x.content)}catch{return x.content}}
 const canon=o=>JSON.stringify(o,(k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(x=>[x,v[x]])):v)
 const turnTools=ctx=>{let i=-1;for(let j=ctx.m.length-1;j>=0;j--)if(ctx.m[j].role==='user'){i=j;break}return ctx.m.slice(i+1).filter(x=>x.role==='tool').map(tr)}
 const findObj=(o,id)=>{if(!o||typeof o!=='object')return null;if(o.id===id)return o;for(const v of Object.values(o)){const r=findObj(v,id);if(r)return r}return null}
 // 手工 mock：只解析 OpenAI tools 消息里的 tool 返回，不读取应用内部对象。
 const reqs=[],queues=[],prompts=[],toolLog=[];let cur=null,seq=0,routeErr=null
 await p.route('https://example.invalid/v1/chat/completions',async r=>{try{
  const req=r.request(),body=req.postDataJSON(),raw=req.postData()||'',msgs=body.messages
  assert.equal(req.method(),'POST');assert.equal(req.headers()['authorization'],'Bearer fake-local-key')
  assert(!/base64,[A-Za-z0-9+/=]{100,}/.test(raw)&&!raw.includes('JVBERi0'),'模型请求不得上传 base64/PDF')
  assert(Array.isArray(body.tools)&&['import_pdf','read_page','batch_edit','validate_document','export_wechat_html'].every(n=>body.tools.some(t=>t.type==='function'&&t.function?.name===n)),'tools 定义不完整')
  for(let i=0;i<msgs.length;i++){const m=msgs[i]
   if(m.role==='assistant'&&m.tool_calls?.length)for(let k=0;k<m.tool_calls.length;k++){const c=m.tool_calls[k],t=msgs[i+1+k];assert(c.type==='function'&&c.id&&c.function?.name,'tool_call 格式错误');assert.equal(t?.role,'tool','assistant tool_call 缺少 Tool 回复');assert.equal(t.tool_call_id,c.id,'Tool Message 配对错误');assert.equal(typeof t.content,'string','Tool 返回非文本')}
   else if(m.role==='tool')assert(msgs.some((x,j)=>j<i&&x.role==='assistant'&&x.tool_calls?.some(c=>c.id===m.tool_call_id)),'存在孤立 Tool 消息')}
  if(msgs[msgs.length-1].role==='user'){const q=queues.shift();assert(q,'未预期的模型请求');assert.equal(msgs[msgs.length-1].content,q.prompt,'最后 user 不是本轮完整自然语言');cur={q}}
  const prev=reqs[reqs.length-1]
  if(prev&&msgs.at(-1).role==='tool'){
    const seen=canon(msgs)
    for(const m of prev.messages)if(m.role!=='system')assert(seen.includes(canon(m)),'当前轮次丢失消息')
  }
  for(const m of msgs.filter(m=>m.role==='tool'))assert(!tr(m).error,m.content.slice(0,160))
  reqs.push(body)
  const step=cur.q.script({m:msgs,last:msgs[msgs.length-1]})
  if(step.say!=null){assert.equal(step.say,cur.q.done);await r.fulfill({json:{choices:[{message:{role:'assistant',content:step.say}}]}})}
  else{
    const tool_calls=(step.calls||[step.tool]).map(([name,args])=>{
      toolLog.push({name,args,turn:prompts.length})
      return {id:'call_'+(++seq),type:'function',function:{name,arguments:JSON.stringify(args||{})}}
    })
    await r.fulfill({json:{choices:[{message:{role:'assistant',content:null,tool_calls}}]}})
  }
 }catch(e){routeErr=e;try{await r.fulfill({json:{error:{message:String(e?.message||e)}}})}catch{}}})
 const say=async(prompt,script,doneText,attach)=>{routeErr=null;prompts.push(prompt);queues.push({prompt,script,done:doneText})
  if(attach){await p.setInputFiles('#agent-pdf',attach);await p.waitForFunction(()=>document.querySelector('.ag-file'));await p.waitForLoadState('networkidle')}
  await p.fill('#agent-prompt',prompt);await act('agentSend')
  await p.waitForFunction(t=>document.querySelector('#agent-log')?.innerText.includes(t)||document.querySelector('.ag-err-card'),doneText,{timeout:30000})
  if(routeErr)throw routeErr
  await a('agentStop').waitFor({state:'hidden',timeout:8000})
  assert((await p.innerText('#agent-log')).includes(doneText),await p.innerText('#agent-log'))}
 await act('new');await da('exam');await done()
 await act('ai');await act('settings')
 await p.fill('#endpoint','https://example.invalid/v1');await p.fill('#model','mock');await p.fill('#key','fake-local-key')

 await da('set');await done()
 // 场景一：九页 PDF、逐页读取、大纲、按 id 写前言与两行考点。
 const S1={},s1=ctx=>{const r=turnTools(ctx),n=r.length,out=r[n-1]
  if(n===0)return{tool:['list_assets',{}]}
  if(n===1){const assets=Array.isArray(out)?out:(out.assets||[]);assert(assets.length,'list_assets 无资源');const att=assets.find(x=>x.assetId==='attachment')||assets[0];assert(att?.assetId,'无 assetId');S1.assetId=att.assetId;return{tool:['import_pdf',{assetId:att.assetId}]}}
  if(n===2){assert(out&&out.outline&&out.pages!=null,'import_pdf 返回异常 '+JSON.stringify(out));S1.imported=out;return{tool:['list_assets',{}]}}
  if(n===3){assert.equal(out.assets.length,9);return{calls:out.assets.map(a=>['read_page',{assetId:a.assetId}])}}
  if(n===12){
    r.slice(3).forEach((v,i)=>{assert.equal(v.page,i+1);assert(v.text.length>0)})
    S1.read=9
    return {tool:['get_outline',{}]}
  }
  if(n===13){const outline=Array.isArray(out)?out:out.outline;assert(Array.isArray(outline)&&outline.length,'get_outline 异常');S1.outline=outline;S1.intro=outline.find(x=>x.role==='intro'||x.type==='intro');S1.choice=outline.find(x=>x.role==='choice'||x.type==='choice');assert(S1.intro?.id&&S1.choice?.id,'大纲缺 intro/choice');return{tool:['get_document',{id:S1.intro.id}]}}
  if(n===14){assert(out?.blocks?.some(b=>b.id===S1.intro.id&&b.fields),'get_document 未返回前言 fields '+JSON.stringify(out).slice(0,160));return{tool:['update_block',{id:S1.intro.id,props:{body:'浙江化学样卷'}}]}}
  if(n===15){assert(out!=null,'前言写入无返回');return{tool:['update_block',{id:S1.choice.id,props:{text:'1  物质分类\n3  离子反应'}}]}}
  assert(out!=null,'考点写入无返回');return{say:'已完成：九页 PDF 已导入，前言与两行考点已写入稿件。'}}
 await say('请把附加的九页 PDF 导入，逐页读取并查看大纲，按 id 写入前言和考点，最后保存九页且保留品牌页眉页脚的稿件。',s1,'已完成：九页 PDF 已导入，前言与两行考点已写入稿件。',pdf)
 await save();let {doc}=await saved()
 assert.equal(doc.blocks.find(b=>b.role==='questions').items.length,9,'导入后不是九页')
 assert.equal(doc.blocks.find(b=>b.role==='intro').body,'浙江化学样卷')
 const ct=doc.blocks.find(b=>b.role==='choice').text;assert(ct.includes('物质分类')&&ct.includes('离子反应')&&(ct.match(/<br\s*\/?>|\n/gi)||[]).length===1,'choice 应为两行: '+ct)
 assert.equal(doc.blocks[0].type,'header');assert.equal(doc.blocks.at(-1).type,'footer')
 assert.equal(S1.read,9,'应读取全部页');await shot('agent-1')
 // 场景二：自然语言交换答案与试题位置。
 const before2=(await saved()).doc,r2=before2.blocks.map(b=>b.role),S2={}
 const s2=ctx=>{const r=turnTools(ctx),n=r.length,out=r[n-1]
  if(n===0)return{tool:['get_outline',{}]}
  if(n===1){const o=Array.isArray(out)?out:out.outline;const q=o.find(x=>x.role==='questions'),an=o.find(x=>x.role==='answers');assert(q&&an,'大纲缺答案/试题');const hi=q.index>an.index?q:an,lo=hi===q?an:q;S2.hi=hi;S2.lo=lo;return{tool:['move_block',{id:hi.id,index:lo.index}]}}
  if(n===2){assert(out!=null,'首次移动无返回');return{tool:['get_outline',{}]}}
  if(n===3){const o=Array.isArray(out)?out:out.outline;const lo=o.find(x=>x.id===S2.lo.id);assert(lo,'移动后大纲缺块');return{tool:['move_block',{id:lo.id,index:S2.hi.index}]}}
  assert(out!=null,'二次移动无返回');return{say:'已完成：答案与试题的位置已互换。'}}
 await say('请交换答案分组和试题分组的位置。',s2,'已完成：答案与试题的位置已互换。')
 await save();doc=(await saved()).doc;const r2a=doc.blocks.map(b=>b.role)
 assert.equal(r2a.indexOf('answers'),r2.indexOf('questions'),'答案未到原试题位置')
 assert.equal(r2a.indexOf('questions'),r2.indexOf('answers'),'试题未到原答案位置')
 assert.equal(doc.blocks.find(b=>b.role==='questions').items.length,9);await shot('agent-2')
 // 场景三：只改前言，其余组件完整不变。
 const before3=(await saved()).doc,S3={}
 const s3=ctx=>{const r=turnTools(ctx),n=r.length,out=r[n-1]
  if(n===0)return{tool:['get_outline',{}]}
  if(n===1){const o=Array.isArray(out)?out:out.outline;S3.intro=o.find(x=>x.role==='intro'||x.type==='intro');assert(S3.intro?.id,'大纲缺前言');return{tool:['get_document',{id:S3.intro.id}]}}
  if(n===2){assert(out?.blocks?.some(b=>b.id===S3.intro.id&&b.fields),'get_document 异常');return{tool:['update_block',{id:S3.intro.id,props:{body:'本卷用于校内化学调研。'}}]}}
  assert(out!=null,'前言更新无返回');return{say:'已完成：仅更新了前言。'}}
 await say('只把前言改成本卷用于校内化学调研，其他组件不要改动。',s3,'已完成：仅更新了前言。')
 await save();const after3=(await saved()).doc;assert.equal(after3.blocks.find(b=>b.role==='intro').body,'本卷用于校内化学调研。')
 const strip=d=>{const c=JSON.parse(JSON.stringify(d.blocks));for(const b of c)if(b.id===S3.intro.id||b.role==='intro'){delete b.body;if(b.fields)delete b.fields.body}return JSON.stringify(c)}
 assert.equal(strip(after3),strip(before3),'前言之外的组件发生了变化');await shot('agent-3')
 // 场景四：单轮两次工具改图片组 cols/gap/w，再整轮撤销。
 const before4=(await saved()).doc,S4={}
 const s4=ctx=>{const r=turnTools(ctx),n=r.length,out=r[n-1]
  if(n===0)return{tool:['get_outline',{}]}
  if(n===1){const o=Array.isArray(out)?out:out.outline;const b=o.find(x=>x.role==='questions'||/image|page|group/i.test((x.role||'')+' '+(x.type||'')));assert(b?.id,'大纲缺图片组');S4.id=b.id;return{tool:['get_document',{id:b.id}]}}
  if(n===2){const blk=(out?.blocks||[]).find(b=>b.id===S4.id)||out?.blocks?.[0],f=blk?.fields||blk||{};assert('cols' in f&&'gap' in f&&'w' in f,'图片组缺 cols/gap/w: '+JSON.stringify(f).slice(0,140));S4.before={cols:f.cols,gap:f.gap,w:f.w};return{tool:['batch_edit',{edits:before4.blocks.filter(b=>b.type==='gallery').map(b=>({name:'update_block',args:{id:b.id,props:{cols:2,gap:12,w:80}}}))}]}}
  if(n===3){assert(out!=null,'第一次格式修改无返回');return{tool:['update_block',{id:S4.id,props:{cols:1,gap:6,w:95}}]}}
  assert(out!=null,'第二次格式修改无返回');return{say:'已完成：本轮对图片组格式做了两次修改。'}}
 await say('请把图片组格式改成两列、间距12、宽80%，再改成一列、间距6、宽95%。',s4,'已完成：本轮对图片组格式做了两次修改。')
 await save();const fmt=(d,id)=>{const b=findObj(d,id);assert(b,'未找到块 '+id);const f=b.fields||b;return{cols:f.cols,gap:f.gap,w:f.w}}
 const f0=fmt(before4,S4.id);assert.deepEqual(fmt((await saved()).doc,S4.id),{cols:1,gap:6,w:95},'两次修改未全部生效')
 assert.notDeepEqual(f0,{cols:1,gap:6,w:95});const n0=toolLog.length;assert.equal((await saved()).doc.blocks.find(b=>b.role==='answers').cols,2);await p.locator('[data-a="agentUndo"]:visible').last().click()
 await save();assert.deepEqual((await saved()).doc,before4);assert.deepEqual(fmt((await saved()).doc,S4.id),f0,'agentUndo 未撤销整轮两次修改');assert.equal(toolLog.slice(0,n0).filter(x=>['batch_edit','update_block'].includes(x.name)&&x.turn===prompts.length).length,2);await shot('agent-4')
 // 场景五：UI 删图片，模型预检断言错误码，再导出下载校验 HTML。
 await p.locator('#paper .thumb').first().click({button:'right'});await act('removePage')
 await p.waitForFunction(()=>document.querySelectorAll('#paper .thumb').length===8,null,{timeout:10000});await save()
 const S5={},s5=ctx=>{const r=turnTools(ctx),n=r.length,out=r[n-1]
  if(n===0)return{tool:['validate_document',{}]}
  if(n===1){const codes=(Array.isArray(out)?out:(out?.issues||out?.codes||[])).map(x=>x?.code??x);assert(codes.includes('number-gap'),'未检出 number-gap: '+JSON.stringify(out));assert(codes.includes('page-missing'),'未检出 page-missing: '+JSON.stringify(out));S5.codes=codes;return{tool:['export_wechat_html',{}]}}
  assert(out?.ready===true&&Number.isInteger(out.images),'export_wechat_html 返回异常: '+JSON.stringify(out));S5.exp=out;return{say:'已完成：预检发现题号间断和缺页，并已导出微信 HTML。'}}
 await say('请预检当前稿件并导出微信 HTML。',s5,'已完成：预检发现题号间断和缺页，并已导出微信 HTML。')
 assert(S5.exp.images>=8,'导出结果无图片');assert.match(S5.exp.manifest?.htmlHash||'',/^[a-f0-9]{64}$/,'导出缺少交付 manifest');await a('agentDownload').waitFor()
 const [dl]=await Promise.all([p.waitForEvent('download',{timeout:12000}),a('agentDownload').click()])
 await dl.saveAs(temp+'/agent-export.html');const html=fs.readFileSync(temp+'/agent-export.html','utf8')
 assert.match(html,/^<!DOCTYPE html>[\s\S]*?<meta charset="utf-8">/i)
 assert(html.length>200,'导出 HTML 为空');const imgTags=html.match(/<img\b[^>]*>/gi)||[];assert(imgTags.length>0,'导出 HTML 无图片')
 assert.equal(imgTags.length,S5.exp.images)
 assert(imgTags.every(tag=>tag.includes('data:image/')))
 for(const tag of imgTags){const src=(tag.match(/src=["']([^"']+)/i)||[])[1]||'';assert(!/127\.0\.0\.1|localhost|\/api\/|file:|blob:|fake-local-key/i.test(src),'图片 src 含私有 URL: '+src.slice(0,80))}
 assert(!/127\.0\.0\.1|localhost|fake-local-key|\/api\//i.test(html),'导出 HTML 含私有 URL');await shot('agent-5')
 assert.equal(routeErr,null,'模型请求断言失败: '+routeErr)
 const last=reqs[reqs.length-1].messages,seen=JSON.stringify(last)
 for(const name of ['list_assets','import_pdf','read_page','get_outline','get_document','update_block','move_block','validate_document','export_wechat_html'])assert(toolLog.some(x=>x.name===name),'未调用工具 '+name)
 assert(reqs.some(r=>r.messages.filter(m=>m.role==='user').length>=4),'未保留多轮会话')
 assert(!last.some(m=>m.role==='user'&&m.content===prompts[3]),'撤销后仍有过期历史')
 assert(last.some(m=>m.role==='tool'&&m.name==='validate_document')||seen.includes('number-gap'),'history 缺少 Tool 往返')
 // 通过 / 菜单显式选择技能，发现组件并执行两次内部事务，验证工具 undo 和预览不污染草稿。
 const prePreview=(await saved()).doc
 await act('agentSkillMenu')
 await p.locator('[data-a="agentPickSkill"][data-v="chemistry-proofreading"]').click()
 const check=({m})=>{
   const r=turnTools({m})
   assert.match(m[0].content,/name: chemistry-proofreading/)
   if(!r.length)return {calls:[['get_selection',{}],['list_components',{}],['get_component_schema',{type:'preface'}],['load_skill',{id:'brand-review'}]]}
   if(r.length===4){
     assert(r[0].id)
     assert.equal(r[1].length,18)
     assert.equal(r[2].schema.properties.body.type,'string')
     assert.match(r[3],/name: brand-review/)
     return {calls:[['update_block',{id:S3.intro.id,props:{body:'未采纳的校对'}}],['get_document_diff',{}],['undo',{}],['get_document_diff',{}]]}
   }
   if(r.length===8){
     assert.match(r[5][0].after,/未采纳的校对/)
     assert.deepEqual(r[7],[])
     return {tool:['render_preview',{}]}
   }
   assert(r[8].ready)
   return {say:'校对预览已生成'}
 }
 await say('检查选中组件，撤销本轮试改并预览',check,'校对预览已生成')
 await p.locator('dialog .phone').waitFor()
 assert.equal(await p.locator('dialog .phone img').count(),S5.exp.images)
 await p.getByRole('button',{name:'返回编辑',exact:true}).click()
 await done()
 assert.deepEqual((await saved()).doc,prePreview)
 console.log('PASS agent',reqs.length,'requests',toolLog.length,'tool calls')
})
