import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'
import {build} from 'esbuild'
import {createRequire} from 'node:module'

const require=createRequire(import.meta.url)
const modelSrc=readFileSync(new URL('../../公众号编辑器/js/20-model.js',import.meta.url),'utf8')
let seq=0
const sandbox={uid:(prefix='u')=>`${prefix}${++seq}`,deepClone:structuredClone}
vm.createContext(sandbox)
vm.runInContext(modelSrc+'\n;globalThis.__model={defs:BLOCK_DEFS,block:newBlock,newArticle,normalizeArticle};',sandbox)
globalThis.BLOCK_DEFS=sandbox.__model.defs
globalThis.newBlock=sandbox.__model.block
globalThis.normalizeArticle=sandbox.__model.normalizeArticle
globalThis.uid=sandbox.uid
globalThis.deepClone=structuredClone
globalThis.window=globalThis

const bundled=await build({
  entryPoints:[fileURLToPath(new URL('../admin/import.js',import.meta.url))],
  bundle:true,write:false,format:'esm',platform:'node',minify:true,
  plugins:[{name:'browser-imports',setup(api){
    api.onResolve({filter:/^\/vendor\/qr\.js$/},()=>({path:require.resolve('qrcode-generator')}))
    api.onResolve({filter:/^\/pdf\//},args=>({path:args.path,external:true}))
  }}]
})
const {ingest}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'))

const restore=async raw=>ingest(null,[{
  name:'backup.json',type:'application/json',webkitRelativePath:'',text:async()=>JSON.stringify(raw)
}],'',()=>{},new AbortController().signal)
const paragraph=()=>({id:'p1',type:'p',text:'正文'})

test('JSON 备份恢复保留全部下载链接安全字段并同步主链接',async()=>{
  const raw={exam:false,meta:{title:'多链接'},blocks:[paragraph()],
    link:'https://pan.example/s/stale',code:'stale',
    links:[
      {id:'l1',name:'试题',url:'https://pan.example/s/questions',code:'q123',term:7,
        files:[{name:'试题.pdf',size:12345,fileId:'f1',extra:'drop'}],createdAt:1700000000001,extra:'drop'},
      {id:'l2',name:'答案',url:'https://pan.example/s/answers',code:'a456',term:30,
        files:[{name:'答案.pdf',size:67890,fileId:'f2'}],createdAt:1700000000002}
    ]}
  const doc=await restore(raw)
  assert.deepEqual(doc.links,[
    {id:'l1',name:'试题',url:'https://pan.example/s/questions',code:'q123',term:7,
      files:[{name:'试题.pdf',size:12345,fileId:'f1'}],createdAt:1700000000001},
    {id:'l2',name:'答案',url:'https://pan.example/s/answers',code:'a456',term:30,
      files:[{name:'答案.pdf',size:67890,fileId:'f2'}],createdAt:1700000000002}
  ])
  assert.equal(doc.link,doc.links[0].url)
  assert.equal(doc.code,doc.links[0].code)
  assert.equal('extra' in doc.links[0],false)
})

test('旧版单链接 JSON 备份恢复为一条规范链接',async()=>{
  const doc=await restore({article:{exam:false,meta:{title:'旧备份'},blocks:[paragraph()],
    link:'https://pan.example/s/legacy?pwd=abcd',code:'abcd'}})
  assert.equal(doc.links.length,1)
  assert.equal(doc.links[0].name,'旧备份')
  assert.equal(doc.links[0].url,'https://pan.example/s/legacy?pwd=abcd')
  assert.equal(doc.links[0].code,'abcd')
  assert.equal(doc.links[0].term,0)
  assert.deepEqual(doc.links[0].files,[])
  assert.ok(Number.isFinite(doc.links[0].createdAt))
  assert.equal(doc.link,doc.links[0].url)
  assert.equal(doc.code,'abcd')
})
