import {execFileSync} from 'node:child_process'
import {accessSync,constants,statSync} from 'node:fs'
import {homedir} from 'node:os'
import {delimiter,join,resolve} from 'node:path'

export const DEFAULT_QODER_MODELS = {
  implementation: 'DeepSeek-Flash',
  tests: 'DeepSeek-Flash',
  explore: 'DeepSeek-Flash',
  ui: 'MiniMax-M4',
  review: 'Kimi-K3.1-Pro'
}

const DEFAULT_QODER_PATH = join(homedir(), '.codex/skills/qoder-delegate/scripts/qoder.py')
const QODER_TASK_TYPES = new Set(['implementation','tests','explore','ui','debug','refactor','review'])
const ASTRA_TASK_TYPES = new Set(['architecture-review','root-cause-dispute','candidate-audit'])
const FALLBACK_MODEL = 'Kimi-K3.1-Pro'

function isFile(path){
  try{return statSync(path).isFile()}catch{return false}
}

function findExecutable(bin){
  if(typeof bin!=='string'||!bin)return null
  const candidates=bin.includes('/')||bin.includes('\\')
    ?[resolve(bin)]
    :(process.env.PATH||'').split(delimiter).filter(Boolean).map(dir=>join(dir,bin))
  for(const candidate of candidates){
    if(!isFile(candidate))continue
    try{accessSync(candidate,constants.X_OK);return candidate}catch{}
  }
  return null
}

export function createModelRouter({qoderPath=DEFAULT_QODER_PATH,codexBin='codex',astraModel='gpt-6.3-astra',maxAstraCalls=2,dryRun=false,execFn}={}){
  let astraUsed=0

  function checkAvailability(){
    return {
      qoderCn:{available:isFile(qoderPath),path:qoderPath},
      astra:{
        available:findExecutable(codexBin)!==null,
        bin:codexBin,
        model:astraModel,
        remainingCalls:Math.max(0,maxAstraCalls-astraUsed)
      }
    }
  }

  function routeTask(taskType){
    if(ASTRA_TASK_TYPES.has(taskType)){
      const availability=checkAvailability()
      const reason=!availability.astra.available?'astra-unavailable'
        :availability.astra.remainingCalls<=0?'astra-budget-exhausted':null
      if(reason)return {
        provider:'astra',
        model:astraModel,
        fallback:{provider:'qoder-cn',model:FALLBACK_MODEL,degraded:true,reason}
      }
      return {provider:'astra',model:astraModel}
    }
    if(QODER_TASK_TYPES.has(taskType)){
      const model=DEFAULT_QODER_MODELS[taskType]||DEFAULT_QODER_MODELS.implementation
      return {provider:'qoder-cn',model}
    }
    throw new Error(`unknown task type: ${taskType}`)
  }

  function invokeAstraReview({prompt,cwd,timeoutMs=180000}={}){
    if(typeof prompt!=='string'||!prompt.trim())return {ok:false,skipped:true,reason:'invalid-prompt'}
    const availability=checkAvailability()
    if(!availability.astra.available)return {ok:false,skipped:true,reason:'astra-unavailable'}
    if(astraUsed>=maxAstraCalls)return {ok:false,skipped:true,reason:'astra-budget-exhausted'}
    if(dryRun)return {
      ok:true,
      dryRun:true,
      provider:'astra',
      model:astraModel,
      output:`[dry-run] controlled astra review for ${prompt.length} char prompt`
    }
    const args=['exec','-m',astraModel,'--skip-git-repo-check',prompt]
    const options={cwd:cwd||process.cwd(),encoding:'utf8',timeout:timeoutMs,maxBuffer:4*1024*1024}
    astraUsed+=1
    try{
      const raw=execFn?execFn(codexBin,args,options):execFileSync(codexBin,args,options)
      const output=raw&&typeof raw==='object'&&'stdout' in raw?String(raw.stdout):String(raw??'')
      return {
        ok:true,
        dryRun:false,
        provider:'astra',
        model:astraModel,
        output:output.trim(),
        remainingCalls:Math.max(0,maxAstraCalls-astraUsed)
      }
    }catch(error){
      return {
        ok:false,
        skipped:false,
        provider:'astra',
        model:astraModel,
        reason:`astra-exec-failed:${String(error?.message??error).slice(0,160)}`
      }
    }
  }

  return {checkAvailability,routeTask,invokeAstraReview}
}
