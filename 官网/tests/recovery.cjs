const assert=require('node:assert/strict')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
require('./harness.cjs')(async({p,fs})=>{
 const logo=fs.readFileSync('公众号编辑器/assets/brand/logo-mark@2x.png')
 const png={name:'1.png',mimeType:'image/png',buffer:logo}
 const bad={name:'2.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4 broken')}
 const q=s=>p.locator(s).first()
 const act=n=>p.locator('[data-a='+n+']:visible').first().click()
 const dlg=()=>p.locator('dialog')
 const esc=async()=>{if(await dlg().isVisible().catch(()=>false)){await p.keyboard.press('Escape');await dlg().waitFor({state:'hidden',timeout:3000}).catch(()=>{})}}
 const docOf=title=>p.evaluate(async t=>{const s=await(await fetch('/api/state')).json();const d=s.drafts.find(x=>x.title===t);return d?(await(await fetch('/api/draft/'+d.id)).json()).doc:null},title)
 const pics=d=>(d?.blocks||[]).reduce((n,b)=>n+(b.type==='image'?1:b.type==='gallery'?b.items.length:0),0)
 const has=(d,s)=>JSON.stringify(d).includes(s)
 const newFree=async(t,b)=>{await esc();await act('drafts');await q('dialog [data-a=free]').click();if(t)await q('.meta .title').fill(t);if(b)await q('.field.p').fill(b);await act('save');await p.waitForFunction(()=>document.querySelector('#status').textContent==='已保存')}
 const failed=[]
 const run=async(name,fn)=>{try{await fn();console.log('PASS',name)}catch(e){failed.push(name);console.log('FAIL',name,e.message)}}
 await run('切换稿件竞态',async()=>{
  const ta='稿件甲',tb='稿件乙'
  await newFree(ta,'稿件甲正文');await newFree(tb,'稿件乙正文')
  const s=await p.evaluate(()=>fetch('/api/state').then(r=>r.json()))
  const ia=s.drafts.find(d=>d.title===ta)?.id,ib=s.drafts.find(d=>d.title===tb)?.id
  assert(ia&&ib,'未找到草稿A/B')
  await act('drafts')
  const pat='**/api/draft/'+ia
  await p.route(pat,async r=>{if(r.request().method()==='GET')await wait(1200);await r.continue()})
  try{
   await p.locator("dialog button[data-a=openDraft][data-v="+ia+"]").click()
   const bb=p.locator("dialog button[data-a=openDraft][data-v="+ib+"]")
   const quick=await bb.click({timeout:600}).then(()=>true).catch(()=>false)
   if(!quick){await wait(1600);if(!(await dlg().isVisible().catch(()=>false)))await act('drafts');await p.locator("dialog button[data-a=openDraft][data-v="+ib+"]").click()}
   await wait(1700)
  }finally{await p.unroute(pat)}
  const title=(await q('.meta .title').innerText()).trim(),body=await q('.field.p').innerText()
  console.log('final title:',title)
  assert.equal(title,tb,'最终稿件应为B，实际 '+title)
  assert(body.includes('稿件乙正文'),'正文被覆盖: '+body)
  assert(has(await docOf(ta),'稿件甲正文'),'稿A被破坏')
 })
 await run('批量导入保留有效图片并提示失败',async()=>{
  const t='混合导入甲'
  await newFree(t,'保留正文')
  await p.setInputFiles('#files',[png,bad])
  await p.waitForFunction(()=>{const d=document.querySelector('dialog');if(!d||!d.open)return true;const h=d.querySelector('h2')?.innerText||'';return /未完成|完成|失败/.test(h)},null,{timeout:8000}).catch(()=>{})
  await wait(300)
  const info=await p.evaluate(()=>{const d=document.querySelector('dialog');return {open:!!d?.open,text:d?.innerText||''}})
  console.log('dialog:',info.open,info.text.replace(/\s+/g,' ').slice(0,100))
  assert(info.text.includes('2.pdf'),'未提示具体失败 2.pdf')
  await esc();await act('save');await wait(200)
  const d=await docOf(t)
  console.log('images:',pics(d))
  assert.equal(pics(d),1,'应保留1.png，实际 '+pics(d))
  assert(has(d,'保留正文'),'正文丢失')
 })
 await run('取消导入稿不变',async()=>{
  const t='取消导入乙'
  await newFree(t,'取消前正文')
  const before=await docOf(t)
  const slow='**/api/media'
  await p.route(slow,async r=>{await wait(500);await r.continue().catch(()=>{})})
  await p.setInputFiles('#files',png)
  await dlg().waitFor({state:'visible'})
  await esc()
  await wait(650)
  await p.unroute(slow)
  await esc();await act('save');await wait(200)
  const after=await docOf(t)
  console.log('cancel pics:',pics(after))
  assert.equal(JSON.stringify(after),JSON.stringify(before),'取消后稿件发生变化')
 })
 await run('重复导入不重复',async()=>{
  const t='去重丙'
  await newFree(t,'去重正文')
  await p.setInputFiles('#files',png)
  await dlg().waitFor({state:'hidden',timeout:8000}).catch(()=>{})
  await wait(500);await esc();await act('save');await wait(200)
  const d1=await docOf(t)
  assert.equal(pics(d1),1,'首次导入应有1张，实际 '+pics(d1))
  await p.setInputFiles('#files',png)
  await wait(1500);await esc();await act('save');await wait(200)
  const d2=await docOf(t)
  console.log('dedupe pics:',pics(d2))
  assert.equal(pics(d2),1,'重复导入后应仍为1张，实际 '+pics(d2))
 })
 if(failed.length)throw Error('失败场景: '+failed.join('、'))
 console.log('PASS recovery')
})
