const path = require('node:path')
const run = require('../tests/harness.cjs')
const model = 'qoder-cn/dfmodel'
const prompts = {
  article: '在空白稿写一篇题为“化学平衡”的纯知识专题。使用两个小标题和两段简短正文，分别解释动态平衡和温度的影响，不要试卷、下载卡或资源链接。直接编辑稿件。',
  convert: '把当前试卷分享稿转换为纯自由图文，标题改成“化学平衡”，写两个小标题和两段简短正文，分别解释动态平衡和温度的影响。去掉全部试卷角色与下载卡。直接编辑稿件。'
}
async function business(id, live, mock, prepare) {
  if (!Object.hasOwn(prompts,id)) throw Error('unknown fixture')
  let row
  await run(async ({p,assert,temp,fs})=>{
    const act = a=>p.locator('[data-a="'+a+'"]:visible').first().click()
    await act('new')
    await act(id==='convert'?'exam':'free')
    await act('ai')
    await act('settings')
    if(live) {
      await p.fill('#modelSearch',model)
      await p.locator('#modelList [data-v="'+model+'"]').click()
    } else {
      await p.fill('#endpoint','https://fixture.invalid/v1')
      await p.fill('#model','scripted')
      await mock(p)
    }
    await act('set')
    if(prepare) await prepare(p)
    const requests=[]
    p.on('request',r=>{
      if(!r.url().endsWith('/api/stream'))return
      const body=r.postDataJSON()
      requests.push({model:body.model.id,chars:r.postData().length})
    })
    // Only synthetic documents live in this temporary server. Approve the
    // explicit template conversion, refuse every unrelated destructive request.
    let approvals=0
    p.on('response',async r=>{
      if(!r.url().includes('/api/threads/')||r.request().method()!=='PUT')return
      const box=p.locator('.ag-approval:visible').first()
      if(!await box.isVisible().catch(()=>false))return
      const label=await box.innerText().catch(()=>'')
      const ok=id==='convert'&&/自由图文|转换/.test(label)
      approvals++
      await box.locator('[data-a="'+(ok?'agentApprove':'agentReject')+'"]').click({timeout:1500}).catch(()=>{})
    })
    const start=Date.now()
    await p.fill('#agent-prompt',prompts[id])
    const done = p.waitForResponse(r=>r.url().includes('/api/threads/') &&
      r.request().method()==='PUT' && r.ok() && !!r.request().postDataJSON().thread.items.at(-1)?.finishedAt,{timeout:240000})
    await act('agentSend')
    await done
    const {doc,turn}=await p.evaluate(async()=>{
      const get=async url=>(await fetch(url)).json()
      const {threads}=await get('/api/threads')
      const {thread}=await get('/api/threads/'+threads[0].id)
      return {doc:(await get('/api/draft/'+thread.draftId)).doc,turn:thread.items.at(-1)}
    })
    if(live)assert(requests.length&&requests.every(r=>r.model===model))
    const checks=score(doc,turn)
    row={id,approvals,model:live?model:'scripted',ms:Date.now()-start,requests,checks,success:Object.values(checks).every(Boolean),
      usage:turn.usage,tools:turn.steps.map(s=>[s.name,s.status]),status:turn.status,error:turn.error?.slice(0,120)}
    const traceFile=path.join(temp,'traces',turn.id+'.json')
    const reviewFile=traceFile.replace(/\.json$/,'.review.json')
    for(let i=0;i<40&&!fs.existsSync(reviewFile);i++)await new Promise(resolve=>setTimeout(resolve,50))
    row.trace=JSON.parse(fs.readFileSync(traceFile))
    row.review=JSON.parse(fs.readFileSync(reviewFile))
    assert.equal(row.trace.lastEvent.type,'run.end')
    assert.equal(row.trace.droppedEvents,0)
    assert.equal(row.trace.countsByType.context,row.trace.countsByType.usage)
    assert.equal(row.trace.countsByType['tool.call'],row.trace.countsByType['tool.result'])
    const contents=JSON.parse(fs.readFileSync(traceFile.replace(/\.json$/,'.blobs.json')))
    for(const e of row.trace.events.filter(e=>e.type==='context')){
      const text=e.data.systemPrompt
      assert((contents[text.$ref]||text).includes('钱塘化韵'))
    }
    if(live){
      const out=path.join(__dirname,'../../output/lab/live')
      fs.mkdirSync(out,{recursive:true,mode:0o700})
      for(const suffix of ['.json','.blobs.json','.review.json']){
        const name=turn.id+suffix
        fs.copyFileSync(path.join(temp,'traces',name),path.join(out,name))
      }
    }
  },false,live?{MAGPIE_URL:'http://127.0.0.1:3425/v1',MAGPIE_MODEL:model}:{})
  return row
}
module.exports={business,prompts}
if(require.main===module) {
  if(process.argv[2]!=='--live')throw Error('Use --live to run one Qoder CN evaluation')
  business(process.argv[3]||'article',true).then(({trace,...row})=>console.log(JSON.stringify(row)))
}

function score(doc,turn){
    const body=doc.blocks.filter(b=>!b.hidden)
    const paragraphs=body.filter(b=>b.type==='p'&&b.text?.trim())
    const checks={
      saved:turn.status==='completed'&&turn.changeState==='applied',
      title:doc.meta.title==='化学平衡',
      headings:body.filter(b=>/^h[12]$/.test(b.type)&&b.text?.trim()).length===2,
      paragraphs:paragraphs.length===2,
      topics:['动态','温度'].every(w=>JSON.stringify(body).includes(w)),
      pure:doc.exam===false&&!doc.blocks.some(b=>b.role||b.type==='downloads')
    }
    return checks
}
module.exports.score=score
