import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runBatchSteps} from '../lanzou-adapter.js'
import {uploadBatch} from '../services.js'

test('合并上传中途失败保留已上传文件和失败阶段，不创建不完整分享',async()=>{
  const shares=[]
  const result=await runBatchSteps([{name:'a.pdf'},{name:'b.pdf'}],{
    mode:'combine',code:'ab12',term:0,combineName:'资料',
    uploadOne:async item=>{if(item.name==='b.pdf')throw Error('模拟上传失败');return {name:item.name,size:10,fileId:'f1'}},
    createShare:async(...args)=>{shares.push(args);return 'https://example.org/s/abc'},
  })
  assert.equal(result.links.length,0)
  assert.equal(result.unsharedFiles[0].fileId,'f1')
  assert.equal(result.failures[0].stage,'upload')
  assert.equal(result.failures[0].name,'b.pdf')
  assert.equal(shares.length,0)
})

test('uploadBatch 把调用方取消信号传播到上游请求',async t=>{
  const controller=new AbortController()
  let upstreamSignal,release
  t.mock.method(globalThis,'fetch',(url,options)=>new Promise(resolve=>{
    upstreamSignal=options.signal
    release=()=>resolve(new Response(JSON.stringify({links:[{url:'https://example.org/s/a',files:[{name:'a.pdf',fileId:'f1'}]}]}),{status:200,headers:{'content-type':'application/json'}}))
  }))
  const pending=uploadBatch([{name:'a.pdf',bytes:Buffer.from('abc')}],{}, {LANZOU_UPLOAD_URL:'https://adapter.example/upload'},controller.signal)
  await new Promise(resolve=>setImmediate(resolve))
  controller.abort()
  const propagated=upstreamSignal?.aborted===true
  release()
  await pending
  assert.equal(propagated,true)
})
