require('./harness.cjs')(async({p,assert,ctx,temp,pdf,fs})=>{
  const result=await p.evaluate(async()=>{
    const {fresh}=await import('/admin/model.js')
    const {build}=await import('/admin/delivery.js')
    const {createDeliveryManifest}=await import('/admin/delivery-artifact.js')
    const {tools,MUTATING_TOOLS,TOOL_GROUPS}=await import('/admin/tools.js')
    const downloadTool=tools.find(item=>item.function.name==='set_download_links')
    const toolRegistration={registered:!!downloadTool,required:downloadTool?.function.parameters.required||[],
      mutating:MUTATING_TOOLS.has('set_download_links'),grouped:TOOL_GROUPS.advanced_editor.tools.includes('set_download_links')}
    const doc=fresh(),out=await build(doc,()=>{},new AbortController().signal)
    const manifest=await createDeliveryManifest(doc,out)
    const tpl=document.createElement('template');tpl.innerHTML=out.html
    const logos=[...tpl.content.querySelectorAll('img')].filter(img=>img.alt==='钱塘化韵')
    const sizes=[]
    for(const img of logos){const loaded=await loadImage(img.src);sizes.push([loaded.naturalWidth,loaded.naturalHeight])}
    return {count:logos.length,sources:logos.map(img=>img.src),sizes,manifest,toolRegistration}
  })
  assert.equal(result.count,2)
  assert(result.sources[0]!==result.sources[1],'相同 Logo 的多次出现必须使用不同 data 字节')
  assert(result.sizes.every(([w,h])=>w>0&&h>0),'重编码后图片必须仍可解码')
  assert.match(result.manifest.docHash,/^[a-f0-9]{64}$/)
  assert.match(result.manifest.htmlHash,/^[a-f0-9]{64}$/)
  assert.equal(result.manifest.images.length,2)
  assert(!JSON.stringify(result.manifest).includes('data:image'))
  assert(result.toolRegistration.registered&&result.toolRegistration.mutating&&result.toolRegistration.grouped)
  assert.deepEqual(result.toolRegistration.required,['links'])

  await p.setInputFiles('#files',pdf)
  await p.locator('dialog').waitFor({state:'hidden',timeout:20000})
  await p.waitForFunction(()=>document.querySelectorAll('#paper .thumb').length===9)
  await p.locator('#status').click()
  await p.waitForFunction(()=>document.querySelector('#status').textContent==='已保存')
  await ctx.route('https://cdn.example.invalid/media/*',async route=>{
    const key=new URL(route.request().url()).pathname.split('/').pop()
    if(!/^[a-f0-9]{64}\.(jpg|png|webp)$/.test(key))return route.abort()
    return route.fulfill({status:200,contentType:'image/jpeg',body:fs.readFileSync(temp+'/files/'+key)})
  })
  const publicResult=await p.evaluate(async()=>{
    const {fresh}=await import('/admin/model.js')
    const {build,bundle}=await import('/admin/delivery.js')
    const state=await (await fetch('/api/state')).json()
    const current=await (await fetch('/api/draft/'+state.drafts[0].id)).json()
    const doc=current.doc
    doc.settings.publicAssetBase='https://cdn.example.invalid'
    const out=await build(doc,()=>{},new AbortController().signal)
    const tpl=document.createElement('template');tpl.innerHTML=out.html
    const remote=[...tpl.content.querySelectorAll('img')].filter(img=>img.src.startsWith('https://cdn.example.invalid/media/'))
    const blob=await bundle(doc,out,()=>{},new AbortController().signal)
    const bytes=new Uint8Array(await blob.arrayBuffer())
    return {remoteCount:remote.length,zipSize:bytes.length,signature:String.fromCharCode(...bytes.slice(0,2))}
  })
  assert(publicResult.remoteCount>0)
  assert(publicResult.zipSize>1000)
  assert.equal(publicResult.signature,'PK')

  await ctx.route('https://broken.example.invalid/media/*',route=>route.fulfill({status:200,contentType:'text/plain',body:'not an image'}))
  const brokenMessage=await p.evaluate(async()=>{
    const {build}=await import('/admin/delivery.js')
    const state=await (await fetch('/api/state')).json()
    const current=await (await fetch('/api/draft/'+state.drafts[0].id)).json()
    const doc=current.doc
    doc.settings.publicAssetBase='https://broken.example.invalid'
    try{await build(doc,()=>{},new AbortController().signal);return ''}catch(error){return String(error?.message||error)}
  })
  assert.match(brokenMessage,/公网图片/)
})
