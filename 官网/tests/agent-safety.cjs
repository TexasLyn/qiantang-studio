// Exercise the browser's actual editor, including cancellation after a successful tool.
require('./harness.cjs')(async({p,assert,shot})=>{
  const click=a=>p.locator('[data-a="'+a+'"]:visible').first().click()
  await p.locator('.meta .title').fill('并发验收')
  await click('save')
  await p.waitForFunction(()=>document.querySelector('#status').textContent==='已保存')
  const original=await p.evaluate(async()=>{
    const {drafts}=await(await fetch('/api/state')).json()
    return (await(await fetch('/api/draft/'+drafts[0].id)).json()).doc
  })
  const intro=original.blocks.find(b=>b.role==='intro')
  const target=p.locator('#paper [data-id="'+intro.id+'"] [data-field=body]')
  await target.click()
  await click('ai')
  await click('settings')
  await p.fill('#endpoint','https://model.invalid/v1')
  await p.fill('#model','mock-tool-model')
  await click('set')
  const prompt=p.locator('#agent-prompt')
  let turn,step,release,arrived,received,errors=[]
  const call=(name,args)=>({index:0,id:'tool_'+turn+'_'+step,type:'function',function:{name,arguments:JSON.stringify(args)}})
  await p.route('https://model.invalid/v1/chat/completions',async r=>{
    try{
      const data=r.request().postDataJSON()
      assert(data.stream&&data.tools.length>=19)
      const tail=data.messages.at(-1)
      step++
      let delta
      if(step===1){
        assert.equal(tail.role,'user')
        assert(data.messages[0].content.includes(intro.id))
        const args=turn==='risk'?{hidden:true}:turn==='reject'?{body:'<script>alert(1)</script>'}:{body:'Agent 建议'}
        delta={tool_calls:[call('update_block',{id:intro.id,props:args})]}
      }else{
        assert.equal(tail.role,'tool')
        if(turn==='reject')assert(JSON.parse(tail.content).error)
        else if(turn==='risk')assert(JSON.parse(tail.content).denied)
        else assert(JSON.parse(tail.content).ok)
        arrived()
        await received
        delta={content:turn==='risk'?'已尊重你的决定，未隐藏前言。':'已完成检查'}
      }
      const body='data: '+JSON.stringify({choices:[{delta}],usage:{prompt_tokens:120,completion_tokens:20,total_tokens:140}})+'\n\ndata: [DONE]\n\n'
      await r.fulfill({contentType:'text/event-stream',body}).catch(()=>{})
    }catch(e){errors.push(e);arrived();await r.abort().catch(()=>{})}
  })
  const start=async key=>{
    turn=key;step=0
    received=new Promise(r=>{release=r})
    const ready=new Promise(r=>{arrived=r})
    await prompt.fill(key+' 修改前言')
    await click('agentSend')
    if(key!=='risk'){
      let timer
      try{await Promise.race([ready,new Promise((_,fail)=>{timer=setTimeout(()=>fail(Error('工具没有回传')),5500)})])}
      finally{clearTimeout(timer)}
    }
    if(errors.length)throw errors[0]
  }
  const end=async text=>{
    await p.locator('#panel').getByText(text,{exact:false}).first().waitFor()
    await p.locator('[data-a=agentStop]:visible').waitFor({state:'hidden'})
    assert.deepEqual(errors,[])
    assert.equal(await p.locator('#paper script').count(),0)
  }
  await start('cancel')
  await click('agentStop')
  release()
  await end('已取消')
  assert.equal(await target.innerText(),'')
  await start('reject')
  release()
  await end('已完成检查')
  assert.equal(await target.innerText(),'')
  // 协作模式下高风险操作使用对话内审批卡（严禁浏览器原生 confirm 弹窗）
  let nativeDialogFired=false
  p.on('dialog',async d=>{nativeDialogFired=true;await d.dismiss()})
  await start('risk')
  await p.locator('.ag-approval').waitFor({timeout:6000})
  await p.locator('.ag-approval [data-a="agentReject"]').click()
  release()
  await end('已尊重你的决定')
  assert.equal(nativeDialogFired,false,'不应弹出浏览器原生 confirm 对话框')
  assert.equal((await p.evaluate(async()=>{const s=await(await fetch('/api/state')).json();return (await(await fetch('/api/draft/'+s.drafts[0].id)).json()).doc.blocks.find(b=>b.role==='intro').hidden})),false)
  await start('conflict')
  await target.fill('人工修改优先')
  release()
  await end('本轮未应用')
  assert.equal(await target.innerText(),'人工修改优先')
  await click('save')
  await p.waitForFunction(()=>document.querySelector('#status').textContent==='已保存')
  await start('remote')
  await p.evaluate(async()=>{
    const {drafts}=await(await fetch('/api/state')).json()
    const url='/api/draft/'+drafts[0].id
    const current=await(await fetch(url)).json()
    current.doc.meta.title='其他窗口已改'
    const r=await fetch(url,{method:'PUT',headers:{'X-Studio':'1','Content-Type':'application/json'},body:JSON.stringify(current)})
    if(!r.ok)throw Error('构造并发情形失败')
  })
  release()
  await end('其他窗口已保存此稿')
  assert.equal(await target.innerText(),'人工修改优先')
  await shot('agent-conflict')
  console.log('PASS SSE cancellation, rejected HTML, user veto, local and remote edits')
})
