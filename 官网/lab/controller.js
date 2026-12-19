import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync,existsSync,mkdirSync,readdirSync,symlinkSync,unlinkSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,resolve} from 'node:path'
import {git,gate} from './gate.js'
import {critique,evolve} from '../trace-critic.js'
import {regressionCases} from './cases.js'
import {probe} from './probes.js'
import {discoverIssues,canDispatchForCodeChange} from './discovery.js'
import {createGovernanceStore,createBudgetManager,evaluateStopCondition} from './governance.js'
import {createModelRouter} from './model-router.js'

const root=resolve(import.meta.dirname,'../..')
const args=process.argv.slice(2)
const develop=args.includes('--develop')
const live=args.includes('--live')
const auditOnly=args.includes('--audit-only')||!develop
const resume=args.find(a=>a.startsWith('--resume='))?.slice(9)
if(resume&&!/^\d+$/.test(resume))throw Error('invalid run id')
const previous=resume?JSON.parse(readFileSync(join(root,'output/lab',resume,'report.json'),'utf8')):null
let base=null
try{base=git(root,'rev-parse','HEAD')}catch{base='no-git'}
const router=createModelRouter()
const implementationRoute=router.routeTask('implementation')
const budget={jobs:2,attempts:2,turns:12,seconds:1200,model:implementationRoute.model}
const q=join(homedir(),'.codex/skills/qoder-delegate/scripts/qoder.py')
const stateDir=resolve(args.find(a=>a.startsWith('--state-dir='))?.slice(12)||join(root,'output/lab/state'))
const store=createGovernanceStore(stateDir)
const budgetManager=createBudgetManager({maxJobs:budget.jobs,maxAttemptsPerJob:budget.attempts,maxWallMs:budget.seconds*1000})
const start=Date.now()
const folder=join(root,'output','lab',String(start))
mkdirSync(folder,{recursive:true,mode:0o700})
const write=(name,x)=>writeFileSync(join(folder,name+'.json'),JSON.stringify(x,null,2),{mode:0o600})
const contracts={
  pair:['admin/context-manager.js','compactDomainContext 在较早历史分支逐条裁剪造成孤立 toolResult。仅在此函数内按完整交互组裁剪，复用已有逻辑，保持窗口、最近组及用户目标。'],
  undo:['admin/commands.js','仅修改 revertSelectedChanges，局部撤销移动时恢复所选块相对基线顺序，保留无关人工内容与顺序，兼容新增删除和首尾。']
}
const before=probe()
const dir=resolve(args.find(a=>a.startsWith('--traces='))?.slice(9)||join(process.env.QTH_DATA||join(root,'官网/.data'),'traces'))
const traces=existsSync(dir)?readdirSync(dir).filter(n=>/^[\w-]+\.json$/.test(n)).slice(-200):[]
const reviews=[],inputs=[],contentsByRun={}
for(const f of traces){
  try{
    const x=JSON.parse(readFileSync(join(dir,f),'utf8'))
    const trace=x.trace||x
    if(!Array.isArray(trace.events))continue
    if(x.contents&&typeof x.contents==='object'&&trace.runId)contentsByRun[trace.runId]=x.contents
    reviews.push(critique(trace))
    inputs.push(trace)
  }catch{reviews.push({runId:f,issues:[{kind:'unreadable'}]})}
}
const queue=Object.keys(contracts).filter(k=>before.failures.some(f=>f.kind===k)).slice(0,budget.jobs)
const evolution=evolve(reviews)
// New diagnoses require an independently executable contract before they can enter a write queue.
const triage=evolution.map(item=>({...item,state:'needs-reproduction'}))
const discovery=discoverIssues(inputs,contentsByRun)
let discoveredEnqueued=0,discoveredDeduped=0
for(const cluster of discovery){
  const writable=canDispatchForCodeChange(cluster)===true
  const entry=store.enqueue({
    dedupeKey:`cluster:${cluster.id}`,
    taskType:writable?'implementation':'research',
    clusterId:cluster.id,
    kind:cluster.kind,
    signature:cluster.signature,
    hypothesis:cluster.hypothesis,
    discoveryState:cluster.state,
    writable
  })
  if(entry.deduplicated)discoveredDeduped++
  else discoveredEnqueued++
}
for(const kind of queue){
  const entry=store.enqueue({
    dedupeKey:`contract:${kind}`,
    taskType:'implementation',
    kind,
    owner:contracts[kind][0],
    writable:true
  })
  if(entry.deduplicated)discoveredDeduped++
  else discoveredEnqueued++
}
const cases=regressionCases(inputs)
write('cases',cases)
const report={base,budget,before,reviews,evolution,triage,cases,queue,jobs:[],discovery}
const save=()=>write('report',report)
save()
console.log(folder,queue)
if(previous&&previous.base!==base)throw Error('resume requires original commit')
if(develop&&!previous&&git(root,'status','--porcelain'))throw Error('Require a clean committed baseline')
function exec(bin,params,cwd,seconds,input){
  const remaining=1000*budget.seconds-(Date.now()-start)
  if(remaining<1000)throw Error('deadline')
  return execFileSync(bin,params,{cwd,input,encoding:'utf8',maxBuffer:4e6,timeout:Math.min(remaining,seconds*1000),
    stdio:['pipe','pipe','pipe']})
}
function evaluate(tree,fixture='article'){
  const web=join(tree,'官网')
  const raw=exec(process.execPath,['lab/business.cjs','--live',fixture],web,270)
  const {success,checks,tools,usage,ms,model}=JSON.parse(raw.trim().split('\n').at(-1))
  return {success,checks,tools,usage,ms,model}
}
if(live){
  try{
    for(const item of cases){
      const run=evaluate(root,item.fixture)
      item.replay=run
      const exceeded=run.tools.length>item.budget.tools||run.ms>item.budget.ms||!(run.usage?.total_tokens<=item.budget.total)
      const duplicate=run.tools.filter(([n])=>n==='get_component_schema').length>=2
      item.state=!run.success||exceeded||(item.fixture==='article'&&duplicate)?'escalate':'passed'
      save()
    }
    if(queue.length)report.reference=previous?.reference||cases.find(c=>c.fixture==='article')?.replay||evaluate(root)
    save()
  }catch(e){
    const diagnostic=String(e.stderr||'')
    report.failure={fixture:cases.find(c=>!c.replay)?.fixture||'reference',status:e.status??null,
      category:e.code==='ETIMEDOUT'||/TimeoutError/.test(diagnostic)?'timeout':
        /AssertionError/.test(diagnostic)?'contract':/ENOENT/.test(diagnostic)?'missing-file':'execution'}
    report.stop='evaluation-failed';save();process.exit(1)
  }
}
if(develop)for(const kind of queue){
  const [file,task]=contracts[kind]
  const evidence=before.failures.filter(f=>f.kind===kind)
  write(kind,evidence)
  for(let attempt=1;attempt<=budget.attempts;attempt++){
    if(Date.now()-start>=budget.seconds*1000||git(root,'rev-parse','HEAD')!==base)break
    const job={kind,attempt,owner:file,state:'assigned'}
    report.jobs.push(job);save()
    try{
      const request={task,context:'独立程序复现，输入与实际输出 '+JSON.stringify(evidence),
        constraints:'仅写指定函数。禁止递归委派、外部操作、凭据、导入、新增依赖、修改测试和门禁、案例特判。改动小于90行。',
        deliverables:'完成实现并简述删除的重复逻辑和风险',acceptance:'历史用例和上述不变量全部通过。'}
      const reuse=previous?.jobs.find(j=>j.kind===kind&&j.id)?.id
      if(previous&&!reuse)throw Error('no candidate')
      const route=router.routeTask('implementation')
      if(auditOnly||!budgetManager.canSpend('job',1))throw Error('budget')
      budgetManager.record('job',1)
      const lines=reuse?'':exec(q,['run','--kind','implementation','--model',route.model,'--timeout','360','--turns',String(budget.turns),
        '--tokens','6500','--write','官网/'+file],root,390,JSON.stringify(request))
      const id=reuse||lines.match(/"id":\s*"([a-f0-9]+)"/)?.[1]
      if(!id)throw Error('worker unavailable')
      job.id=id
      const result=JSON.parse(exec(q,['result',id],root,15))
      if(result.status!=='done')throw Error('worker '+result.status)
      job.tree=result.worktree
      job.gate=gate(job.tree,base,'官网/'+file)
      job.state='testing';save()
      const web=join(job.tree,'官网')
      const deps=join(web,'node_modules')
      symlinkSync(join(root,'官网/node_modules'),deps)
      try{
        const after=JSON.parse(exec(process.execPath,['lab/probes.js'],web,20))
        job.after=after
        const allowed=new Set(before.failures.filter(f=>f.kind!==kind).map(f=>JSON.stringify(f)))
        if(after.n!==before.n||after.failures.some(f=>!allowed.has(JSON.stringify(f))))throw Error('regression')
        const tests=exec('npm',['test'],web,100)
        job.testSummary=tests.slice(-180)
        exec(process.execPath,['lab/browser.cjs'],web,100)
        job.browser='passed'
        if(live){
          job.live=evaluate(job.tree)
          if(!job.live.success||job.live.model!==report.reference.model||!job.live.usage?.total_tokens||
             job.live.usage.total_tokens>80000)throw Error('business budget or quality')
          job.tokenDelta=job.live.usage.total_tokens-report.reference.usage.total_tokens
        }
      }finally{unlinkSync(deps)}
      gate(job.tree,base,'官网/'+file)
      job.state='candidate'
    }catch(e){
      job.state='escalate'
      job.reason=e.status!=null?'command failed '+e.status:String(e.message).slice(0,160)
    }
    save();console.log(kind,job.id,job.state,job.reason||'')
    if(previous||job.state==='candidate'||job.reason==='protected surface'||job.reason==='deadline')break
  }
}
report.elapsedMs=Date.now()-start
budgetManager.record('wallMs',report.elapsedMs)
const governanceQueue=store.listQueue()
const candidates=store.listCandidates()
const countBy=(list,key)=>list.reduce((acc,item)=>{const v=String(item[key]??'unknown');acc[v]=(acc[v]||0)+1;return acc},{})
report.router={
  availability:router.checkAvailability(),
  defaultModel:implementationRoute.model,
  routes:{implementation:implementationRoute,review:router.routeTask('review'),architectureReview:router.routeTask('architecture-review')}
}
report.governance={
  stateDir,
  queue:{
    total:governanceQueue.length,
    writable:governanceQueue.filter(j=>j.writable===true).length,
    research:governanceQueue.filter(j=>j.writable!==true).length,
    byState:countBy(governanceQueue,'state'),
    enqueued:discoveredEnqueued,
    deduped:discoveredDeduped,
    jobs:governanceQueue.map(j=>({id:j.id,dedupeKey:j.dedupeKey,kind:j.kind,state:j.state,writable:j.writable===true}))
  },
  candidates:{total:candidates.length,byState:countBy(candidates,'state')},
  budget:budgetManager.snapshot(),
  stop:evaluateStopCondition({queue:governanceQueue,budget:budgetManager})
}
report.stop=report.elapsedMs>=budget.seconds*1000?'deadline':cases.some(c=>c.state==='escalate')?'escalate':!develop?'audit':!queue.length?'idle':queue.every(k=>report.jobs.some(j=>j.kind===k&&j.state==='candidate'))?'review':'escalate'
save()
if(report.stop==='escalate'||report.stop==='deadline')process.exitCode=1
