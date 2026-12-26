import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
const require=createRequire(import.meta.url)
const here=path.dirname(fileURLToPath(import.meta.url))
const runner=require('../scripts/browser-runner.cjs')

test('浏览器清单包含全部现有验收脚本且不重复',()=>{
  const names=runner.SCRIPTS.map(x=>x.name)
  assert.equal(names.length,15)
  assert.equal(new Set(names).size,names.length)
  for(const name of names)assert(fs.existsSync(path.join(here,name+'.cjs')),name)
})

test('单项失败后仍执行后续脚本并汇总非零结果',async()=>{
  const seen=[]
  const summary=await runner.runAll({
    scripts:runner.SCRIPTS.slice(0,3),
    execute:async item=>{
      seen.push(item.name)
      if(item.name===runner.SCRIPTS[1].name)return {code:1,signal:null}
      return {code:0,signal:null}
    },
  })
  assert.deepEqual(seen,runner.SCRIPTS.slice(0,3).map(x=>x.name))
  assert.equal(summary.passed,2)
  assert.equal(summary.failed,1)
  assert.equal(summary.results.length,3)
  assert.equal(summary.results[1].code,1)
})

test('运行器支持分组与指定脚本，并拒绝未知名称',()=>{
  assert.deepEqual(runner.parseArgs(['--group=agent']).group,'agent')
  assert.deepEqual(runner.parseArgs(['--only=flow,checks']).only,['flow','checks'])
  assert.throws(()=>runner.selectScripts(runner.parseArgs(['--only=not-a-script'])),/未知脚本/)
})
