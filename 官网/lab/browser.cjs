const assert=require('node:assert/strict')
const {business}=require('./business.cjs')
const run=require('../tests/harness.cjs')
function respond(r,name,args,id){
  const message=name?{role:'assistant',content:null,tool_calls:[{type:'function',id:'call_'+id,
    function:{name,arguments:JSON.stringify(args)}}]}:{role:'assistant',content:'核对结束'}
  return r.fulfill({json:{choices:[{message}]}})
}
async function article(){
  const row=await business('article',false,async p=>{
    let i=0
    await p.route('https://fixture.invalid/**',async r=>{
      const {messages}=r.request().postDataJSON()
      const {outline}=JSON.parse(messages[0].content.split('【当前上下文】').at(-1))
      const id=outline.find(b=>b.type==='p').id
      const insert=(type,text)=>({name:'insert_block',args:{type,props:{text}}})
      const calls=[
        ['update_block',{id:'missing',props:{text:'失败不落盘'}}],
        ['batch_edit',{edits:[{name:'update_meta',args:{title:'化学平衡'}},
          {name:'insert_block',args:{index:1,type:'h2',props:{text:'平衡的本质'}}},
          {name:'update_block',args:{id,props:{text:'动态平衡时正逆反应速率相同。'}}},
          insert('h2','温度变化'),insert('p','升高温度有利于吸热方向。')]}],
        ['validate_document',{}],['get_document_diff',{}]]
      const [name,args]=calls[i++]||[]
      return respond(r,name,args,i)
    })
  })
  const t=row.trace
  assert(row.success,JSON.stringify(row.checks))
  assert.equal(t.countsByType.context,5)
  assert.equal(t.countsByType.usage,5)
  assert.equal(t.countsByType['tool.result'],4)
  const results=t.events.filter(e=>e.type==='tool.result')
  assert(results[0].data.isError||results[0].data.error)
  assert(results[1].data.result.ok)
  assert(!JSON.stringify(results[2].data.result).match(/下载|试题|题号/))
  assert.equal(t.lastEvent.data.change,'applied')
  assert(t.lastEvent.data.diff.length>=5)
  assert.notEqual(t.lastEvent.data.hash,t.events[0].data.hash)
  assert.equal(t.lastEvent.data.reply,'核对结束')
  console.log('PASS scripted article, failed tool recovery, atomic batch, validation and trace',row.ms)
}
async function conflict(){
  await run(async({p,temp,fs})=>{
    const act=a=>p.locator('[data-a="'+a+'"]:visible').first().click()
    await act('ai')
    await act('settings')
    await p.fill('#endpoint','https://stale.invalid/v1')
    await p.fill('#model','scripted')
    await act('set')
    let step=0,answer,read,write
    await p.route('https://stale.invalid/**',async r=>{
      const last=r.request().postDataJSON().messages.at(-1)
      if(++step===1)return respond(r,'ask_user',{title:'确认要求',kind:'form',fields:[{id:'note',label:'要求',type:'text'}]},step)
      if(step===2){answer=JSON.parse(last.content);return respond(r,'get_document',{},step)}
      if(step===3){read=JSON.parse(last.content);return respond(r,'update_meta',{title:'不可写入'},step)}
      write=last.content
      return respond(r)
    })
    await p.fill('#agent-prompt','先确认，再查看原稿')
    await act('agentSend')
    await p.locator('form.ag-ix-card input[type=text]').fill('保留标题')
    await p.locator('.meta .title').fill('人工标题')
    await act('agentSubmitIx')
    await p.locator('#agent-log').getByText('核对结束',{exact:false}).first().waitFor()
    assert.equal(answer.values?.note,'保留标题')
    assert(read.staleSnapshot?.currentVersion>read.staleSnapshot?.snapshotVersion)
    assert.match(write,/拒绝|denied|旧快照/)
    assert.equal(await p.locator('.meta .title').innerText(),'人工标题')
    await p.waitForFunction(()=>document.querySelector('#status').textContent==='已保存')
    const folder=temp+'/traces/'
    const t=JSON.parse(fs.readFileSync(folder+fs.readdirSync(folder).find(n=>/^[\w-]+\.json$/.test(n))))
    assert.equal(t.countsByType.resume,1)
    assert.equal(t.countsByType['stale.snapshot'],1)
    assert.equal(t.lastEvent.data.change,'none')
    console.log('PASS interaction version drift, old snapshot reads, blocked writes')
  })
}
async function convert(){
  const requests=[]
  const row=await business('convert',false,async p=>{
    let i=0
    const inserts=['动态平衡','动态平衡时反应仍在进行。','温度','温度升高有利于吸热方向。'].map((text,j)=>({
      name:'insert_block',args:{type:j%2?'p':'h2',props:{text}}
    }))
    const plan=[['convert_to_article',{}],['batch_edit',{edits:[{name:'update_meta',args:{title:'化学平衡'}},...inserts]}],['validate_document',{}]]
    await p.route('https://fixture.invalid/**',r=>{
      requests.push(r.request().postDataJSON())
      const [name,args]=plan[i++]||[]
      return respond(r,name,args,i)
    })
  })
  assert(row.success,JSON.stringify(row.checks))
  assert.equal(row.approvals,1)
  assert(requests[0].tools.some(t=>t.function.name==='convert_to_article'))
  assert(requests[1].tools.some(t=>t.function.name==='discover_tools'))
  assert(!requests[1].tools.some(t=>t.function.name==='read_exam_pages'))
  assert.equal(JSON.parse(requests[1].messages[0].content.split('【当前上下文】').at(-1)).exam,false)
  assert(requests[1].messages.some(m=>m.role==='tool'))
  const t=row.trace
  assert.equal(t.events.find(e=>e.type==='resume').data.approved,true)
  assert.equal(t.lastEvent.data.artifact.exam,false)
  assert.deepEqual(t.lastEvent.data.diff.map(d=>d.id),['doc:kind'])
  assert(!JSON.stringify(t.events.filter(e=>e.type==='tool.result'&&e.data.name==='validate_document')).includes('link-missing'))
  console.log('PASS template conversion, confirmation, persisted artifact and validator')
}
article().then(convert).then(conflict)
