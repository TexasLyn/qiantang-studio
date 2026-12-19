// Opt-in. Sends extracted text from the specified paper to an actual model.
const assert=require('node:assert/strict')
const {QTH_PDF,MAGPIE_MODEL,MAGPIE_URL}=process.env
assert(QTH_PDF&&MAGPIE_MODEL&&MAGPIE_URL,'请指定获准发送的 QTH_PDF 和 MAGPIE_URL、MAGPIE_MODEL')
require('./harness.cjs')(async({p,pdf,shot,fs,temp})=>{
  const act=a=>p.locator('[data-a="'+a+'"]:visible').first().click()
  const saved=()=>p.evaluate(async()=>{
    const {drafts}=await (await fetch('/api/state')).json()
    return (await (await fetch('/api/draft/'+drafts[0].id)).json()).doc
  })
  const calls=[],issues=new Set()
  p.on('request',r=>{
    const isPi=r.url().endsWith('/api/stream')
    if(!isPi&&!r.url().endsWith('/api/agent'))return
    const body=r.postDataJSON()
    if(isPi){
      assert.equal(body.model?.id,MAGPIE_MODEL)
      const msgs=body.context?.messages||[]
      for(const m of msgs)if(m.role==='toolResult'){
        const txt=(m.content||[]).filter(c=>c.type==='text').map(c=>c.text).join('')
        let result
        try{result=JSON.parse(txt)}catch{continue}
        if(Array.isArray(result))for(const item of result)if(item?.code)issues.add(item.code)
      }
      const tools=msgs.filter(m=>m.role==='assistant').flatMap(m=>(m.content||[]).filter(c=>c.type==='toolCall')).map(c=>c.name)
      console.log('request',calls.length+1,'context',JSON.stringify(body).length,tools.slice(-5).join(','))
      calls.push(tools)
    }else{
      assert.equal(body.selectedModel,MAGPIE_MODEL)
      for(const m of body.messages)if(m.role==='tool'){
        let result
        try{result=JSON.parse(m.content)}catch{continue}
        if(Array.isArray(result))for(const item of result)if(item?.code)issues.add(item.code)
      }
      const tools=body.messages.filter(m=>m.role==='assistant').flatMap(m=>m.tool_calls||[]).map(c=>c.function.name)
      console.log('request',calls.length+1,'context',JSON.stringify(body).length,tools.slice(-5).join(','))
      calls.push(tools)
    }
    assert(!/base64,|JVBERi0/.test(r.postData()))
  })
  const say=async text=>{
    await p.fill('#agent-prompt',text)
    await act('agentSend')
    await p.waitForFunction(()=>document.querySelector('.ag-status.is-run'))
    await p.waitForFunction(()=>!document.querySelector('.ag-status.is-run'),null,{timeout:320000})
    const status=await p.innerText('.ag-status')
    console.log(status)
    assert.match(status,/已应用|已完成/)
    if(await p.locator('dialog .phone').isVisible())await p.getByRole('button',{name:'返回编辑'}).click()
    return saved()
  }
  await act('ai')
  await act('settings')
  await p.locator('#modelList .ai-model').first().waitFor()
  console.log('discovered',await p.locator('#modelList .ai-model').count())
  await p.fill('#modelSearch',process.env.QTH_MODEL_SEARCH||MAGPIE_MODEL)
  const rows=p.locator('#modelList .ai-model')
  const idx=await rows.evaluateAll((buttons,id)=>buttons.findIndex(el=>el.dataset.v===id),MAGPIE_MODEL)
  assert(idx>=0,'未找到目标模型')
  const row=rows.nth(idx)
  assert.equal(await row.getAttribute('data-v'),MAGPIE_MODEL)
  await row.click()
  await act('test')
  await p.locator('#testResult').filter({hasText:'连接成功'}).waitFor({timeout:35000})
  await act('probe')
  await p.waitForFunction(()=>/就绪|失败/.test(document.querySelector('#probeResult').textContent),null,{timeout:50000})
  console.log(await p.innerText('#probeResult'))
  assert.match(await p.innerText('#probeResult'),/就绪/)
  await shot('magpie-models')
  await act('set')
  await p.reload()
  await p.waitForLoadState('networkidle')
  await act('ai')
  assert((await p.innerText('.ag-model')).includes(MAGPIE_MODEL))
  calls.length=0
  await p.setInputFiles('#agent-pdf',pdf)
  const first=await say('请把附件按试卷分享模板制作成稿，导入整份 PDF，读取全部试题页。设置正式标题、摘要和简短前言，按原题号逐题写出精炼考点，选择题和非选择题各放入相应栏目。检查缺页和题号。没有的答案和网盘链接请留空。')
  await shot('magpie-composed')
  const role=(d,key)=>d.blocks.find(b=>b.role===key)
  const pages=role(first,'questions').items
  console.log(first.meta.title,'pages',pages.length,'text lengths',pages.map(i=>i.text.length))
  assert.equal(first.pdfs.length,1)
  assert.equal(pages.length,first.pdfs[0].count)
  for(const [name,key] of [['intro','body'],['choice','text'],['written','text']]){
    const field=role(first,name)[key]
    console.log(name,field.length)
    assert(field.trim())
  }
  assert(first.meta.title&&first.meta.digest)
  const nums=key=>role(first,key).text.split(/<br\s*\/?>|\n/).map(t=>Number(t.trim().match(/^(?:第)?(\d+)/)?.[1])).filter(Boolean)
  console.log('question numbers',nums('choice'),nums('written'))
  if(process.env.QTH_EXPECT_ZJ==='1'){
    assert.deepEqual(nums('choice'),Array.from({length:16},(_,i)=>i+1))
    assert.deepEqual(nums('written'),[17,18,19,20])
    assert.equal(pages.length,9)
  }
  const second=await say('只把前言替换为“本卷供浙江选考化学复习使用。”，不要改变其他任何内容。')
  const expected=structuredClone(first)
  role(expected,'intro').body='本卷供浙江选考化学复习使用。'
  assert(JSON.stringify(second)===JSON.stringify(expected),'前言或其他组件与预期不符')
  const third=await say('请将试题分组移到答案分组之前，同时将这两个图片组都设置成单列、宽度 95%、间距 6。')
  assert(third.blocks.indexOf(role(third,'questions'))<third.blocks.indexOf(role(third,'answers')))
  for(const name of ['answers','questions']){
    const {w,gap,cols}=role(third,name)
    assert.deepEqual([w,gap,cols],[95,6,1])
  }
  await act('agentUndo')
  await act('save')
  assert(JSON.stringify(await saved())===JSON.stringify(second),'撤销未还原文档')
  // 在隔离稿中主动制造一次缺页和题号断档。随后通过工具栏还原。
  if(process.env.QTH_EXPECT_ZJ==='1'){
    await p.locator('#paper .thumb').nth(2).click({button:'right'})
    await act('removePage')
    const field=p.locator('#paper [data-id="'+role(second,'choice').id+'"] [data-field=text]')
    await field.fill('1. 物质分类\n3. 化学用语')
    issues.clear()
    await say('仅执行发布检查，查找缺少的页码和漏掉的选择题号。不要编辑或导出。')
    assert(issues.has('page-missing')&&issues.has('number-gap'))
    await act('undo');await act('undo');await act('save')
    assert(JSON.stringify(await saved())===JSON.stringify(second),'检查后还原失败')
    console.log('PASS missing page and question number')
  }
  await say('检查缺页和遗漏题号，保留当前稿件不改。即使缺网盘信息，也请直接生成可下载的微信 HTML 以便线下核对，不要发布。')
  const [dl]=await Promise.all([p.waitForEvent('download'),act('agentDownload')])
  await dl.saveAs(temp+'/export.html')
  const html=fs.readFileSync(temp+'/export.html','utf8')
  const images=html.match(/<img\b[^>]*>/gi)||[]
  assert(JSON.stringify(await saved())===JSON.stringify(second),'检查或导出改变了稿件')
  assert(images.length>=pages.length&&images.every(t=>t.includes('data:image/')))
  await shot('magpie-export')
  console.log('PASS Magpie',MAGPIE_MODEL,calls.length,'requests',images.length,'images')
},false,{MAGPIE_URL,MAGPIE_KEY:process.env.MAGPIE_KEY||''},process.env.QTH_KEEP_TEST_DATA==='1')
