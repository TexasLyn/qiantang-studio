#!/usr/bin/env node
const path=require('node:path')
const {spawn}=require('node:child_process')

const SCRIPTS=[
  ...['flow','interactions','backup','wizard','recovery','partial','checks','delivery-stability','netdisk-stability'].map(name=>({name,group:'base'})),
  ...['agent','agent-safety','model-picker','agent-p1','agent-p2','agent-p3-vision'].map(name=>({name,group:'agent'})),
]

function parseArgs(argv){
  const out={group:'all',only:[],timeoutMs:240000,list:false}
  for(const arg of argv){
    if(arg==='--list')out.list=true
    else if(arg.startsWith('--group=')){
      const group=arg.slice(8)
      if(!['all','base','agent'].includes(group))throw Error('未知分组 '+group)
      out.group=group
    }else if(arg.startsWith('--only='))out.only=arg.slice(7).split(',').map(x=>x.trim()).filter(Boolean)
    else if(arg.startsWith('--timeout-ms=')){
      const value=Number(arg.slice(13))
      if(!Number.isSafeInteger(value)||value<1000)throw Error('超时时间无效')
      out.timeoutMs=value
    }else throw Error('未知参数 '+arg)
  }
  return out
}

function selectScripts(options){
  let list=SCRIPTS.filter(x=>options.group==='all'||x.group===options.group)
  if(options.only.length){
    const unknown=options.only.filter(name=>!SCRIPTS.some(x=>x.name===name))
    if(unknown.length)throw Error('未知脚本 '+unknown.join(', '))
    const wanted=new Set(options.only)
    list=list.filter(x=>wanted.has(x.name))
  }
  return list
}

async function runAll({scripts,execute,onResult}){
  const results=[]
  for(const item of scripts){
    const started=Date.now()
    let result
    try{
      result=await execute(item)
    }catch(error){
      result={code:1,signal:null,error:String(error?.message||error)}
    }
    const row={name:item.name,group:item.group,code:result.code,signal:result.signal||null,
      ...(result.error?{error:result.error}:{}),durationMs:Date.now()-started}
    results.push(row)
    onResult?.(row)
  }
  const failed=results.filter(x=>x.code!==0).length
  return {ok:failed===0,total:results.length,passed:results.length-failed,failed,results}
}

function executeScript(item,{cwd,timeoutMs}){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[path.join('tests',item.name+'.cjs')],{cwd,stdio:'inherit',env:process.env})
    let timedOut=false
    const timer=setTimeout(()=>{timedOut=true;child.kill('SIGTERM')},timeoutMs)
    child.once('error',error=>{clearTimeout(timer);reject(error)})
    child.once('close',(code,signal)=>{
      clearTimeout(timer)
      resolve({code:timedOut?124:(code??1),signal,...(timedOut?{error:'脚本超时'}:{})})
    })
  })
}

async function main(argv){
  const options=parseArgs(argv)
  const scripts=selectScripts(options)
  if(options.list){
    process.stdout.write(JSON.stringify(scripts,null,2)+'\n')
    return {ok:true}
  }
  const root=path.resolve(__dirname,'..')
  const summary=await runAll({scripts,execute:item=>executeScript(item,{cwd:root,timeoutMs:options.timeoutMs}),
    onResult:row=>console.log(`\n[browser ${row.code===0?'PASS':'FAIL'}] ${row.name} (${row.durationMs}ms)`)})
  console.log('\nBROWSER_SUMMARY '+JSON.stringify(summary))
  process.exitCode=summary.ok?0:1
  return summary
}

if(require.main===module)main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=2})
module.exports={SCRIPTS,parseArgs,selectScripts,runAll,executeScript,main}
