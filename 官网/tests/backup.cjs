require('./harness.cjs')(async({p,temp,pdf,assert,fs})=>{
 await p.setInputFiles('#files',pdf)
 const dl=p.waitForEvent('download',{timeout:25000})
 await p.evaluate(async()=>{
   const {ingest}=await import('/admin/import.js'),{fresh,role}=await import('/admin/model.js'),{backup}=await import('/admin/delivery.js')
   const doc=await ingest(fresh(),[...document.querySelector('#files').files],'',()=>{},new AbortController().signal)
   role(doc,'choice').text='1 物质转化';role(doc,'intro').hidden=true
   doc.link='https://example.org/test';doc.code='abc'
   await backup(doc)
 })
 const fn=temp+'/test-backup.json'
 await (await dl).saveAs(fn)
 assert(fs.statSync(fn).size>4000000)
 await p.setInputFiles('#files',fn)
 const r=await p.evaluate(async()=>{
   const {ingest}=await import('/admin/import.js'),{fresh,role,request}=await import('/admin/model.js')
   const doc=await ingest(fresh(),[...document.querySelector('#files').files],'',()=>{},new AbortController().signal)
   const imgs=role(doc,'questions').items
   return [imgs.length,role(doc,'choice').text,role(doc,'intro').hidden,doc.link,doc.code,imgs[0].text.length,JSON.stringify(doc).length]
 })
 console.log('JSON bytes',fs.statSync(fn).size,'restore:',r)
 assert.deepEqual(r.slice(0,5),[9,'1 物质转化',true,'https://example.org/test','abc'])
 assert(r[5]>100&&r[6]<4000000)
},true)
