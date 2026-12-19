import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {join} from 'node:path'
import {probe} from '../lab/probes.js'
import {critique,evolve} from '../trace-critic.js'
import {architecture,gate,git} from '../lab/gate.js'
import {createRunTrace} from '../admin/run-trace.js'
import {saveTrace} from '../trace-store.js'

test('历史回归：跨轮裁剪保持工具对，局部撤销移动不影响人工内容',()=>{
  assert.deepEqual(probe(),{n:10,failures:[]})
})
test('模块边界、调用入口与循环依赖',()=>{
  const dir=new URL('../admin/',import.meta.url)
  const files=Object.fromEntries(fs.readdirSync(dir).filter(x=>x.endsWith('.js')).map(n=>[n,fs.readFileSync(new URL(n,dir),'utf8')]))
  assert.deepEqual(architecture(files),[])
  assert.match(architecture({'a.js':"import './b.js'",'b.js':"import './a.js'"}).join(),/cycle/)
  for(const code of ["import '../lab/foo.js'",'new Agent({})','runPiAgent()','task.execute()','transact()']){
    assert(architecture({'x.js':code}).length)
  }
})
test('门禁阻止候选弱化断言、新增旁路、删除测试和越界改动',t=>{
  const root=fs.mkdtempSync(join(os.tmpdir(),'qth-gate-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const run=(...args)=>git(root,...args)
  run('init','-q')
  const owner='官网/admin/context-manager.js'
  fs.mkdirSync(join(root,'官网/admin'),{recursive:true})
  const put=(file,text)=>fs.writeFileSync(join(root,file),text)
  const src='export function compactDomainContext(){return 1}\nexport function buildResumePromptFromCheckpoint(){}\n'
  put(owner,src)
  put('test.js','assert.equal(actual,expected)')
  run('add','.')
  run('-c','user.name=Lab','-c','user.email=lab@example.invalid','-c','commit.gpgSign=false','commit','-qm','fixture')
  const check=()=>gate(root,run('rev-parse','HEAD'),owner)
  put(owner,src.replace('return 1','return 2'))
  assert.deepEqual(check().violations,[])
  put('test.js','assert.ok(true)')
  assert.throws(check,/protected/)
  fs.unlinkSync(join(root,'test.js'))
  assert.throws(check,/protected/)
  run('restore','test.js')
  put('bypass.js','')
  assert.throws(check,/protected/)
  fs.unlinkSync(join(root,'bypass.js'))
  put(owner,src.replace('return 1','return fetch()'))
  assert.throws(check,/scope/)
})
test('落盘二次脱敏，Critic 区分证据、待验证线索与多次运行',t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'qth-traces-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const id='turn_777'
  const run=createRunTrace({runId:id})
  run.event('run.start',{prompt:'转换为纯自由图文',exam:true})
  run.event('tool.call',{name:'get_document',callId:'a'})
  run.event('tool.result',{name:'get_document',callId:'a',result:{text:'文'.repeat(900)}})
  run.event('run.end',{status:'completed',reply:'已保存',change:'none',artifact:{exam:true}})
  const payload={trace:run.export(),contents:run.contents()}
  payload.trace.injected={refresh_token:'not-for-storage'}
  payload.contents.extra='Bearer not-for-storage'
  saveTrace(dir,id,payload,(_,message)=>assert.fail(message))
  for(const n of fs.readdirSync(join(dir,'traces')))assert(!fs.readFileSync(join(dir,'traces',n),'utf8').includes('not-for-storage'))
  const review=critique(payload.trace)
  assert(review.issues.some(x=>x.kind==='template'&&!x.confirmed))
  assert(review.issues.some(x=>x.kind==='claim-mismatch'))
  assert(evolve([review,review]).every(x=>x.runs===1))
  assert(evolve([review,{...review,runId:'other'}]).every(x=>x.runs===2))
  assert.throws(()=>saveTrace(dir,'../escape',payload,(_,message)=>assert.fail(message)))
})

test('证据归并只回放合成任务，不复制来源提示词',async()=>{
  const {regressionCases}=await import('../lab/cases.js')
  const events=[
    {type:'run.start',data:{prompt:'将试卷转为自由图文。仅供本地查看',exam:true}},
    {type:'run.end',data:{artifact:{exam:true}}}
  ]
  const cases=regressionCases([{events},{events}])
  assert.equal(cases.length,1)
  assert.equal(cases[0].fixture,'convert')
  assert.equal(cases[0].observations,2)
  assert(!JSON.stringify(cases).includes('仅供本地查看'))
  assert.deepEqual(regressionCases([{events:events.slice(0,1)}]),[])
})

test('长回复引用经过无原型对象脱敏，仍落盘评估正文和真实产物',t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'review-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const id='turn_long'
  const run=createRunTrace({runId:id})
  run.event('run.start',{prompt:'请把试卷转换为纯自由图文'+'稿件'.repeat(600)})
  run.event('run.end',{status:'completed',reply:'说明'.repeat(600)+'已转为自由图文',artifact:{exam:true}})
  saveTrace(dir,id,{trace:run.export(),contents:run.contents()},()=>assert.fail())
  const review=JSON.parse(fs.readFileSync(join(dir,'traces',id+'.review.json')))
  assert(review.issues.some(i=>i.kind==='claim-mismatch'&&i.confirmed))
})
