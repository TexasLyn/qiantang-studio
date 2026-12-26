import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

for(const file of ['admin/import.js','admin/materials.js']){
  test(file+' 所有 PDF 打开点显式禁用 enableScripting',()=>{
    const source=readFileSync(new URL('../'+file,import.meta.url),'utf8')
    const calls=source.split('pdfjs.getDocument({').slice(1)
    assert(calls.length>0)
    for(const call of calls)assert(/enableScripting\s*:\s*false/.test(call.slice(0,800)),'PDF 打开配置缺少 enableScripting:false')
  })
}
