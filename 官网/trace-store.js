import {critique} from './trace-critic.js'
import fs from 'node:fs'
import {join} from 'node:path'
import {createRunTrace} from './admin/run-trace.js'

// Authenticated local writes only. No read endpoint or model tool.
export function saveTrace(data,id,input,fail){
  const {trace,contents}=input||{}
  if(!/^[\w-]{6,96}$/.test(id)||trace?.runId!==id||!Array.isArray(trace.events)||
      trace.events.length>2000||!trace.events.every(e=>/^[a-z.]+$/i.test(e?.type)))fail(400,'运行轨迹格式无效')
  const dir=join(data,'traces')
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const store=(suffix,obj)=>{
    const path=join(dir,id+suffix)
    fs.writeFileSync(path+'.tmp',JSON.stringify(obj),{mode:0o600})
    fs.renameSync(path+'.tmp',path)
  }
  const scrub=createRunTrace({maxDepth:20,maxString:64000,maxInline:64000,maxArray:2000})
  const blobs=scrub.event('contents',contents).data
  store('.blobs.json',blobs)
  const clean=scrub.event('trace',trace).data
  store('.json',clean)
  if(clean.events.at(-1)?.type==='run.end')store('.review.json',critique(clean,blobs))
}
