require('./harness.cjs')(async({p,assert,pdf,shot,addr,fs})=>{
  const click=a=>p.click('[data-a="'+a+'"]:visible')
  await click('wizard')
  await p.setInputFiles('#wz-files',pdf)
  await click('wizard-settings')
  await p.fill('#endpoint','https://example.invalid/v1')
  await p.fill('#model','mock')
  await click('set')
  assert.equal(await p.locator('#wz-files').evaluate(el=>el.files.length),1)
  await click('wizard-cancel')
  let fail=false
  await p.route('https://example.invalid/v1/chat/completions',r=>r.fulfill({
    json:{choices:[{message:{content:fail?'broken':JSON.stringify({intro:'导入试卷',choice:['1 分析'],written:[]})}}]}
  }))
  for(const mode of ['ok','fail']){
    fail=mode==='fail'
    await click('wizard')
    await p.setInputFiles('#wz-files',pdf)
    await p.fill('#wz-link','分享 https://example.org/p/1 提取码 ABC')
    await p.check('#wz-ai')
    await shot('wizard')
    await click('wizard-go')
    if(fail){
      await p.getByText('已保存草稿',{exact:true}).waitFor()
      await click('close')
    }else{
      await p.fill('dialog #intro','已核对')
      await click('apply')
      await click('save')
      await p.waitForFunction(()=>document.querySelector('#status').textContent==='已保存')
    }
    const [state,doc]=await p.evaluate(async()=>{
      const state=await(await fetch('/api/state')).json()
      return [state,(await(await fetch('/api/draft/'+state.drafts[0].id)).json()).doc]
    })
    assert.equal(doc.code,'ABC')
    assert.equal(doc.blocks.find(b=>b.role==='questions').items.length,9)
    assert.equal(doc.blocks.find(b=>b.role==='intro').body,fail?'':'已核对')
    assert.equal(state.drafts.length,fail?2:1)
    assert.equal((await(await fetch(addr+'/api/papers')).json()).length,0)
  }
  await click('insert');await click('picture')
  await p.setInputFiles('#inlinePics','公众号编辑器/assets/brand/logo-mark@2x.png')
  await click('addPics')
  await p.locator('.inlinePic').waitFor()
  await click('save')
  console.log('PASS wizard / AI failure recovery / inline photo')
})
