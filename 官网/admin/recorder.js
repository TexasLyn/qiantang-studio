import {createRunTrace} from './run-trace.js'
import {hashDoc} from './agent-store.js'
import {request} from './model.js'

// No endpoint, provider configuration object, binary attachments or hidden reasoning.
export function recordRun(turn, thread, base, version, rev, config, model, parent) {
  const trace = createRunTrace({runId:turn.id, maxString:64000, maxDepth:14,
    meta:{format:1,draftId:thread.draftId,threadId:thread.id,model,provider:config.provider,
      budget:config.budget,vision:!!config.vision,permission:thread.permissionMode,parent}})
  const event=trace.event
  let writing=false, dirty=false
  async function flush(){
    dirty=true
    if(writing)return
    writing=true
    try {
      while(dirty){
        dirty=false
        await request('/api/traces/'+turn.id,'PUT',{trace:trace.export(),contents:trace.contents()})
      }
    }catch{
      // Never include request bodies or server diagnostics in console output.
      console.warn('本次运行轨迹未能完整写入')
      if(dirty)queueMicrotask(flush)
    }finally{writing=false}
  }
  event('run.start',{prompt:turn.promptText,version,rev,hash:hashDoc(base),exam:base.exam})
  void flush()
  function finish(doc,version,rev,output){
    event('run.end',{status:turn.status,change:turn.changeState,error:turn.error,usage:turn.usage,
      reply:turn.text,diff:turn.diff,version,rev,hash:hashDoc(doc),output:output?.kind,
      artifact:{title:doc.meta.title,exam:doc.exam,blocks:doc.blocks.map(({id,type,role,hidden,text,body,title})=>({id,type,role,hidden,text,body,title}))}})
    void flush()
  }
  function observe(ev){
    if(ev.type==='delta'||ev.type==='thinking')return
    if(ev.type==='call')event('tool.call',ev)
    else if(ev.type==='result'){
      const error=ev.result?.error
      event('tool.result',{...ev,error,errorType:ev.result?.denied?'permission':error||ev.isError?'execution':null})
    }else event(ev.type,ev)
  }
  return {event,observe,flush,finish}
}
