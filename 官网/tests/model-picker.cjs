require('./harness.cjs')(async({p,assert})=>{
 const D=p.locator('dialog:visible').last()
 const modelsURL='https://model.invalid/v1/models',chatURL='https://model.invalid/v1/chat/completions'
 const chats=[];let toolMode=true,models=0
 await p.route(modelsURL,async r=>{
   assert.equal(r.request().method(),'GET')
   assert.equal(r.request().headers()['authorization'],'Bearer fake-local-key')
   models++
   await r.fulfill({json:{object:'list',data:[{id:'alpha',object:'model'},{id:'beta',object:'model'}]}})
 })
 await p.route(chatURL,async r=>{
   const body=r.request().postDataJSON();chats.push(body)
   assert.equal(r.request().headers()['authorization'],'Bearer fake-local-key')
   assert.equal(body.model,'beta','请求必须使用所选模型')
   if(!toolMode){
     await r.fulfill({json:{choices:[{message:{role:'assistant',content:'纯文本回复'},finish_reason:'stop'}]}});return
   }
   const tool=[...body.messages].reverse().find(m=>m.role==='tool')
   if(!tool){
     await r.fulfill({json:{choices:[{message:{role:'assistant',content:null,tool_calls:[{id:'call_probe_1',type:'function',function:{name:'studio_probe',arguments:'{}'}}]},finish_reason:'tool_calls'}]}})
   }else{
     assert.equal(typeof tool.content,'string','tool 消息应为 JSON 字符串')
     const {receipt}=JSON.parse(tool.content)
     assert(receipt!==undefined&&receipt!==null,'tool 消息须含 receipt')
     const echo=typeof receipt==='string'?receipt:JSON.stringify(receipt)
     await r.fulfill({json:{choices:[{message:{role:'assistant',content:echo},finish_reason:'stop'}]}})
   }
 })
 await p.locator('.meta .title').fill('私有试题标记-12345678')
 await p.locator('[data-a="ai"]:visible').first().click()
 await p.locator('[data-a="settings"]:visible').first().click()
 await D.locator('#endpoint').waitFor()
 await D.locator('#endpoint').fill('https://model.invalid/v1')
 await D.locator('#key').fill('fake-local-key')
 await D.locator('[data-a="refreshModels"]').click()
 await D.locator('#modelList [data-v="beta"]').waitFor()
 assert(models>=1,'刷新应触发 GET /v1/models')
 await D.locator('#modelSearch').fill('beta')
 await D.locator('#modelList [data-v="alpha"]').waitFor({state:'hidden'})
 await D.locator('#modelList [data-v="beta"]').click()
 assert.equal(await D.locator('#model').inputValue(),'beta')
 await D.locator('[data-a="probe"]').click()
 await D.locator('#probeResult').filter({hasText:'工具调用就绪'}).waitFor({timeout:15000})
 const toolChats=chats.length
 assert.equal(toolChats,2,'工具探测应发送两次请求')
 toolMode=false
 await D.locator('[data-a="probe"]').click()
 await D.locator('#probeResult').filter({hasText:/失败|未调用|没有调用|未发起|不支持|未通过/}).waitFor({timeout:15000})
 assert(!(await D.locator('#probeResult').innerText()).includes('工具调用就绪'))
 assert(chats.length>toolChats,'纯文本探测应发出请求')
 const draftTexts=['私有试题标记-12345678']
 for(const body of chats){
   const raw=JSON.stringify(body)
   for(const t of draftTexts) assert(!raw.includes(t),'探测请求不得携带试题/稿件内容')
   assert(!/"(blocks|questions|pages)"/.test(raw),'探测请求不得包含稿件事务字段')
 }
 await D.locator('#endpoint').fill('https://other.invalid/v1')
 await D.locator('#endpoint').blur()
 assert.equal(await D.locator('#key').inputValue(),'','更换 endpoint 后 key 应清空')
 console.log('PASS direct model list, search, selection, tool round trip, key reset')
})
