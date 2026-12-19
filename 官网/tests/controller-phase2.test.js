import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=resolve(fileURLToPath(new URL('../..',import.meta.url)))
const controller=join(root,'官网/lab/controller.js')

function makeTrace(runId,prompt='转换为纯自由图文'){
  return {trace:{
    runId,
    events:[
      {type:'run.start',data:{prompt,exam:true}},
      {type:'tool.call',data:{name:'get_document',callId:'a'}},
      {type:'tool.result',data:{name:'get_document',callId:'a',result:{text:'合成正文内容'}}},
      {type:'run.end',data:{status:'completed',reply:'已保存',change:'none',artifact:{exam:true}}}
    ]
  }}
}

function writeTraces(dir,runIds){
  fs.mkdirSync(dir,{recursive:true})
  runIds.forEach((id,index)=>fs.writeFileSync(join(dir,`${id}.json`),JSON.stringify(makeTrace(id,index?'转换为纯自由图文 再次':'转换为纯自由图文'))))
}

function runController(tracesDir,stateDir){
  const stdout=execFileSync(process.execPath,[controller,`--traces=${tracesDir}`,`--state-dir=${stateDir}`],{
    cwd:root,encoding:'utf8',maxBuffer:4e6
  })
  const folder=stdout.trim().split('\n')[0].trim().split(/\s+/)[0]
  return JSON.parse(fs.readFileSync(join(folder,'report.json'),'utf8'))
}

test('离线发现：未知合成 Trace 聚类、落盘治理状态并输出路由与治理报告',t=>{
  const base=fs.mkdtempSync(join(os.tmpdir(),'qth-phase2-'))
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  const tracesDir=join(base,'traces')
  const stateDir=join(base,'state')
  writeTraces(tracesDir,['synthetic-a','synthetic-b'])
  const report=runController(tracesDir,stateDir)
  assert.ok(Array.isArray(report.discovery))
  assert.ok(report.discovery.length>0)
  assert.ok(report.discovery.every(c=>typeof c.id==='string'&&Array.isArray(c.runIds)))
  assert.equal(report.router.defaultModel,'DeepSeek-Flash')
  assert.equal(typeof report.router.availability.qoderCn.available,'boolean')
  assert.equal(typeof report.router.availability.astra.available,'boolean')
  assert.ok(report.governance&&report.governance.stateDir===stateDir)
  assert.equal(typeof report.governance.budget.used.jobs,'number')
  assert.equal(typeof report.governance.stop.shouldStop,'boolean')
  const queue=JSON.parse(fs.readFileSync(join(stateDir,'queue.json'),'utf8'))
  assert.ok(queue.length>=report.discovery.length)
  assert.ok(fs.existsSync(join(stateDir,'history.json')))
  assert.equal(report.governance.queue.total,queue.length)
  assert.equal(report.jobs.length,0)
})

test('门控：未复现的未知问题只作为研究态入队，不触发代码派单',t=>{
  const base=fs.mkdtempSync(join(os.tmpdir(),'qth-phase2-'))
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  const tracesDir=join(base,'traces')
  const stateDir=join(base,'state')
  writeTraces(tracesDir,['unreproduced-a'])
  const report=runController(tracesDir,stateDir)
  assert.ok(report.discovery.length>0)
  assert.ok(report.discovery.every(c=>c.state!=='reproduced'))
  const queue=JSON.parse(fs.readFileSync(join(stateDir,'queue.json'),'utf8'))
  const clusterJobs=queue.filter(j=>j.dedupeKey?.startsWith('cluster:'))
  assert.ok(clusterJobs.length>0)
  assert.ok(clusterJobs.every(j=>j.writable===false&&j.taskType==='research'))
  assert.equal(report.jobs.length,0)
  assert.equal(report.governance.queue.writable,queue.filter(j=>j.writable===true).length)
})

test('去重：重复执行按 dedupeKey 复用队列不新增任务',t=>{
  const base=fs.mkdtempSync(join(os.tmpdir(),'qth-phase2-'))
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  const tracesDir=join(base,'traces')
  const stateDir=join(base,'state')
  writeTraces(tracesDir,['dup-a','dup-b'])
  const first=runController(tracesDir,stateDir)
  const firstQueue=JSON.parse(fs.readFileSync(join(stateDir,'queue.json'),'utf8'))
  assert.ok(firstQueue.length>0)
  assert.equal(first.governance.queue.deduped,0)
  const second=runController(tracesDir,stateDir)
  const secondQueue=JSON.parse(fs.readFileSync(join(stateDir,'queue.json'),'utf8'))
  assert.equal(secondQueue.length,firstQueue.length)
  assert.equal(second.governance.queue.deduped,firstQueue.length)
  assert.ok(second.governance.queue.jobs.every(j=>typeof j.dedupeKey==='string'))
  const keys=secondQueue.map(j=>j.dedupeKey)
  assert.equal(new Set(keys).size,keys.length)
})
