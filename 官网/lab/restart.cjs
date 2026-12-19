// Interrupt an actual browser Agent at a user checkpoint, then boot a fresh server on its data.
const run=require('../tests/harness.cjs')
const {spawn}=require('node:child_process')
const fs=require('node:fs')
const {once}=require('node:events')
const assert=require('node:assert/strict')
const password=require('node:crypto').randomBytes(24).toString('hex')
let dir
const act=(p,a)=>p.locator('[data-a="'+a+'"]:visible').first().click()
async function setup(p){
  await act(p,'ai')
  await act(p,'settings')
  await p.fill('#endpoint','https://resume.invalid/v1')
  await p.fill('#model','scripted')
  await act(p,'set')
}
const reply=(r,name,args)=>r.fulfill({json:{choices:[{message:name?{role:'assistant',content:null,
  tool_calls:[{type:'function',id:'tc_'+name,function:{name,arguments:JSON.stringify(args)}}]}:{role:'assistant',content:'已重新核对'}}]}})
async function interrupt(){
  await run(async({p,temp})=>{
    dir=temp
    await p.locator('.meta .title').fill('检查点原稿')
    await act(p,'save')
    await setup(p)
    let i=0
    await p.route('https://resume.invalid/**',r=>++i===1?reply(r,'update_meta',{title:'未提交'}):
      reply(r,'ask_user',{title:'需要补充',kind:'form',fields:[{id:'note',type:'text',label:'要求'}]}))
    const saved=p.waitForResponse(r=>r.url().includes('/api/threads/')&&r.request().method()==='PUT'&&r.ok()&&
      r.request().postDataJSON().thread.items.at(-1).checkpoint?.stage==='waiting')
    await p.fill('#agent-prompt','请确认风格后编辑标题')
    await act(p,'agentSend')
    await p.locator('form.ag-ix-card').waitFor()
    await saved
    await p.reload()
    await p.waitForLoadState('networkidle')
    await act(p,'ai')
    await p.locator('[data-a=agentContinue]').waitFor()
    assert.equal(await p.locator('.meta .title').innerText(),'检查点原稿')
    assert.equal(await p.locator('[data-a=agentSubmitIx]:visible').count(),0)
  },false,{},true)
}
async function resume(){
  const server=spawn(process.execPath,['官网/server.js'],{env:{PORT:'0',QTH_DATA:dir,ADMIN_PASSWORD:password}})
  let browser
  try{
    const [buf]=await once(server.stdout,'data',{signal:AbortSignal.timeout(9000)})
    const addr=String(buf).match(/http:\/\/127.0.0.1:\d+/)[0]
    browser=await require('playwright').chromium.launch({channel:'chrome'})
    const p=await browser.newPage()
    p.setDefaultTimeout(12000)
    await p.route('**/*',r=>r.request().url().startsWith(addr)?r.continue():r.abort())
    await p.goto(addr+'/admin')
    await p.fill('[type=password]',password)
    await p.click('button')
    await p.waitForURL('**/admin')
    await p.waitForLoadState('networkidle')
    await setup(p)
    let prompt
    await p.route('https://resume.invalid/**',r=>{
      prompt=r.request().postDataJSON().messages.at(-1).content
      return reply(r)
    })
    await act(p,'agentContinue')
    await p.getByText('已重新核对',{exact:false}).first().waitFor()
    assert.match(prompt,/从中断检查点/)
    assert.match(prompt,/请确认风格后编辑标题/)
    assert.match(prompt,/update_meta/)
    assert.equal(await p.locator('.meta .title').innerText(),'检查点原稿')
    console.log('PASS refresh + process restart + checkpoint resume without committing staged changes')
  }finally{
    await browser?.close()
    if(server.exitCode===null){server.kill();await once(server,'exit')}
  }
}
interrupt().then(resume).finally(()=>{if(dir)fs.rmSync(dir,{recursive:true,force:true})})
