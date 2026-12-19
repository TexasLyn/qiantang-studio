import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DEFAULT_QODER_MODELS,createModelRouter} from '../lab/model-router.js'
import {createGovernanceStore,createBudgetManager,evaluateStopCondition} from '../lab/governance.js'
import {architecture} from '../lab/gate.js'

function makeTmp(t){
  const dir=mkdtempSync(join(tmpdir(),'governance-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

function fakeQoder(dir){
  const file=join(dir,'qoder.py')
  writeFileSync(file,'# mock qoder cli\n')
  return file
}

test('DEFAULT_QODER_MODELS matches the ratified routing table',()=>{
  assert.deepEqual(DEFAULT_QODER_MODELS,{
    implementation:'DeepSeek-Flash',
    tests:'DeepSeek-Flash',
    explore:'DeepSeek-Flash',
    ui:'MiniMax-M4',
    review:'Kimi-K3.1-Pro'
  })
})

test('routeTask maps regular task types to qoder-cn models',()=>{
  const router=createModelRouter({qoderPath:'/no/qoder.py',codexBin:'/no/codex'})
  for(const taskType of ['implementation','tests','explore','debug','refactor'])
    assert.deepEqual(router.routeTask(taskType),{provider:'qoder-cn',model:'DeepSeek-Flash'})
  assert.deepEqual(router.routeTask('ui'),{provider:'qoder-cn',model:'MiniMax-M4'})
  assert.deepEqual(router.routeTask('review'),{provider:'qoder-cn',model:'Kimi-K3.1-Pro'})
  assert.throws(()=>router.routeTask('unknown-task'),/unknown task type/)
})

test('checkAvailability reports real file and executable state',t=>{
  const dir=makeTmp(t)
  const missing=createModelRouter({qoderPath:join(dir,'missing.py'),codexBin:join(dir,'missing-codex'),maxAstraCalls:3})
  const unavailable=missing.checkAvailability()
  assert.equal(unavailable.qoderCn.available,false)
  assert.equal(unavailable.qoderCn.path,join(dir,'missing.py'))
  assert.equal(unavailable.astra.available,false)
  assert.equal(unavailable.astra.bin,join(dir,'missing-codex'))
  assert.equal(unavailable.astra.model,'gpt-6.3-astra')
  assert.equal(unavailable.astra.remainingCalls,3)

  const qoder=fakeQoder(dir)
  const available=createModelRouter({qoderPath:qoder,codexBin:process.execPath}).checkAvailability()
  assert.equal(available.qoderCn.available,true)
  assert.equal(available.qoderCn.path,qoder)
  assert.equal(available.astra.available,true)
  assert.equal(available.astra.bin,process.execPath)
  assert.equal(available.astra.remainingCalls,2)
})

test('routeTask sends review-class tasks to astra and degrades cleanly',t=>{
  const dir=makeTmp(t)
  const qoder=fakeQoder(dir)
  const available=createModelRouter({qoderPath:qoder,codexBin:process.execPath})
  for(const taskType of ['architecture-review','root-cause-dispute','candidate-audit'])
    assert.deepEqual(available.routeTask(taskType),{provider:'astra',model:'gpt-6.3-astra'})

  const unavailable=createModelRouter({qoderPath:qoder,codexBin:join(dir,'missing-codex')})
  assert.deepEqual(unavailable.routeTask('architecture-review'),{
    provider:'astra',
    model:'gpt-6.3-astra',
    fallback:{provider:'qoder-cn',model:'Kimi-K3.1-Pro',degraded:true,reason:'astra-unavailable'}
  })

  const limited=createModelRouter({qoderPath:qoder,codexBin:process.execPath,maxAstraCalls:1,execFn:()=> 'mock review'})
  assert.equal(limited.invokeAstraReview({prompt:'review this',cwd:dir}).ok,true)
  assert.deepEqual(limited.routeTask('candidate-audit').fallback,{
    provider:'qoder-cn',model:'Kimi-K3.1-Pro',degraded:true,reason:'astra-budget-exhausted'
  })
})

test('invokeAstraReview enforces availability, quota, dryRun and mock exec',t=>{
  const dir=makeTmp(t)
  const qoder=fakeQoder(dir)

  let spyCalls=0
  const unavailable=createModelRouter({
    qoderPath:qoder,codexBin:join(dir,'missing-codex'),execFn:()=>{spyCalls++}
  })
  assert.deepEqual(unavailable.invokeAstraReview({prompt:'audit'}),{ok:false,skipped:true,reason:'astra-unavailable'})
  assert.equal(spyCalls,0)

  const dry=createModelRouter({
    qoderPath:qoder,codexBin:process.execPath,dryRun:true,
    execFn:()=>{throw new Error('dryRun must not execute')}
  })
  const dryResult=dry.invokeAstraReview({prompt:'audit proposal',cwd:dir})
  assert.equal(dryResult.ok,true)
  assert.equal(dryResult.dryRun,true)
  assert.equal(dryResult.model,'gpt-6.3-astra')
  assert.equal(dry.checkAvailability().astra.remainingCalls,2)

  const calls=[]
  const mocked=createModelRouter({
    qoderPath:qoder,codexBin:process.execPath,maxAstraCalls:2,
    execFn:(bin,args,options)=>{calls.push({bin,args,options});return 'MOCK REVIEW\n'}
  })
  const first=mocked.invokeAstraReview({prompt:'P1',cwd:dir,timeoutMs:1234})
  assert.equal(first.ok,true)
  assert.equal(first.dryRun,false)
  assert.equal(first.output,'MOCK REVIEW')
  assert.equal(first.remainingCalls,1)
  assert.deepEqual(calls[0].args,['exec','-m','gpt-6.3-astra','--skip-git-repo-check','P1'])
  assert.equal(calls[0].bin,process.execPath)
  assert.equal(calls[0].options.cwd,dir)
  assert.equal(calls[0].options.timeout,1234)
  const second=mocked.invokeAstraReview({prompt:'P2',cwd:dir})
  assert.equal(second.ok,true)
  assert.equal(second.remainingCalls,0)
  const third=mocked.invokeAstraReview({prompt:'P3',cwd:dir})
  assert.deepEqual(third,{ok:false,skipped:true,reason:'astra-budget-exhausted'})
  assert.equal(calls.length,2)

  const failing=createModelRouter({
    qoderPath:qoder,codexBin:process.execPath,maxAstraCalls:1,
    execFn:()=>{throw new Error('boom')}
  })
  const failed=failing.invokeAstraReview({prompt:'P1',cwd:dir})
  assert.equal(failed.ok,false)
  assert.equal(failed.skipped,false)
  assert.match(failed.reason,/astra-exec-failed:boom/)
  assert.equal(failing.checkAvailability().astra.remainingCalls,0)
  assert.equal(failing.invokeAstraReview({prompt:'P2',cwd:dir}).reason,'astra-budget-exhausted')
  assert.deepEqual(mocked.invokeAstraReview({prompt:'  '}),{ok:false,skipped:true,reason:'invalid-prompt'})
})

test('governance store writes JSON atomically without leftover temp files',t=>{
  const dir=makeTmp(t)
  const store=createGovernanceStore(dir)
  const job=store.enqueue({taskType:'implementation',dedupeKey:'k1',payload:{a:1}})
  const queue=JSON.parse(readFileSync(join(dir,'queue.json'),'utf8'))
  assert.ok(Array.isArray(queue))
  assert.equal(queue.length,1)
  assert.equal(queue[0].id,job.id)
  assert.equal(queue[0].state,'queued')
  assert.equal(queue[0].attempts,0)
  assert.equal(queue[0].dedupeKey,'k1')
  assert.ok(JSON.parse(readFileSync(join(dir,'history.json'),'utf8')).some(e=>e.type==='job-enqueued'))
  assert.deepEqual(readdirSync(dir).filter(name=>name.endsWith('.tmp')),[])
})

test('queue lifecycle supports claim, complete, fail and escalate',t=>{
  const dir=makeTmp(t)
  const store=createGovernanceStore(dir,{maxAttempts:2})

  const j1=store.enqueue({taskType:'tests',dedupeKey:'t1'})
  const claimed=store.claim('worker-a')
  assert.equal(claimed.id,j1.id)
  assert.equal(claimed.state,'claimed')
  assert.equal(claimed.attempts,1)
  assert.equal(claimed.claimedBy,'worker-a')
  assert.equal(store.claim('worker-b'),null)
  const done=store.complete(j1.id,{ok:true})
  assert.equal(done.state,'done')
  assert.deepEqual(done.result,{ok:true})

  const j2=store.enqueue({taskType:'implementation',dedupeKey:'t2'})
  assert.equal(store.claim({worker:'worker-a',jobId:j2.id}).attempts,1)
  const retry=store.fail(j2.id,'timeout')
  assert.equal(retry.state,'queued')
  assert.equal(retry.error,'timeout')
  assert.equal(retry.claimedBy,null)
  assert.equal(store.claim('worker-a').attempts,2)
  const dead=store.fail(j2.id,new Error('still broken'))
  assert.equal(dead.state,'failed')
  assert.equal(dead.error,'still broken')

  const j3=store.enqueue({taskType:'explore',dedupeKey:'t3'})
  store.claim('worker-a')
  const escalated=store.escalate(j3.id,'needs human review')
  assert.equal(escalated.state,'escalated')
  assert.equal(escalated.reason,'needs human review')

  assert.equal(store.complete('missing'),null)
  assert.equal(store.fail('missing'),null)
  assert.equal(store.escalate('missing'),null)
})

test('enqueue deduplicates by dedupeKey',t=>{
  const dir=makeTmp(t)
  const store=createGovernanceStore(dir)
  const first=store.enqueue({taskType:'implementation',dedupeKey:'dup-key'})
  const second=store.enqueue({taskType:'implementation',dedupeKey:'dup-key'})
  assert.equal(second.id,first.id)
  assert.equal(second.deduplicated,true)
  assert.equal(store.listQueue().length,1)
  store.enqueue({taskType:'implementation',dedupeKey:'other-key'})
  assert.equal(store.listQueue().length,2)
  store.complete(first.id,{ok:true})
  const afterDone=store.enqueue({taskType:'implementation',dedupeKey:'dup-key'})
  assert.notEqual(afterDone.id,first.id)
  assert.equal(store.listQueue().length,3)
})

test('state survives restart and recover requeues claimed jobs',t=>{
  const dir=makeTmp(t)
  const store1=createGovernanceStore(dir,{maxAttempts:2})
  const j1=store1.enqueue({taskType:'implementation',dedupeKey:'r1'})
  const j2=store1.enqueue({taskType:'tests',dedupeKey:'r2'})
  assert.equal(store1.claim('worker-1').id,j1.id)

  const store2=createGovernanceStore(dir,{maxAttempts:2})
  const reloaded=store2.listQueue()
  assert.equal(reloaded.length,2)
  assert.equal(reloaded.find(j=>j.id===j1.id).state,'claimed')
  assert.equal(reloaded.find(j=>j.id===j1.id).attempts,1)
  assert.equal(reloaded.find(j=>j.id===j2.id).state,'queued')

  const recovery=store2.recover()
  assert.deepEqual(recovery,{recovered:[j1.id],failed:[]})
  assert.equal(store2.getJob(j1.id).state,'queued')
  assert.equal(store2.getJob(j1.id).claimedBy,null)
  const reclaimed=store2.claim('worker-2')
  assert.equal(reclaimed.id,j1.id)
  assert.equal(reclaimed.attempts,2)
  assert.equal(store2.fail(j1.id,'crash loop').state,'failed')

  const store3=createGovernanceStore(dir,{maxAttempts:2})
  assert.equal(store3.claim('worker-3').id,j2.id)
  assert.equal(store3.complete(j2.id,{passed:true}).state,'done')
  const history=store3.listHistory()
  const types=history.map(event=>event.type)
  for(const expected of ['job-enqueued','job-claimed','recovery','job-failed','job-completed'])
    assert.ok(types.includes(expected),`missing history event ${expected}`)
  history.forEach((event,index)=>assert.equal(event.seq,index+1))
  assert.equal(JSON.parse(readFileSync(join(dir,'history.json'),'utf8')).length,history.length)

  const strictDir=makeTmp(t)
  const strict=createGovernanceStore(strictDir,{maxAttempts:1})
  const j=strict.enqueue({taskType:'tests',dedupeKey:'s1'})
  strict.claim('worker')
  assert.deepEqual(strict.recover(),{recovered:[],failed:[j.id]})
  assert.equal(strict.getJob(j.id).state,'failed')
})

test('candidate registry tracks versions with persistence',t=>{
  const dir=makeTmp(t)
  const store=createGovernanceStore(dir)
  const registered=store.registerCandidate({
    id:'cand-1',
    clusterId:'cluster-a',
    baseCommit:'abc123',
    worktree:'/tmp/worktree-1',
    ownerFiles:['官网/admin/context-manager.js'],
    metricsBefore:{failures:2,ms:120},
    metricsAfter:null,
    state:'proposed'
  })
  assert.equal(registered.state,'proposed')
  assert.deepEqual(registered.ownerFiles,['官网/admin/context-manager.js'])
  assert.throws(()=>store.registerCandidate({id:'cand-1',clusterId:'cluster-a'}),/candidate exists/)
  assert.throws(()=>store.registerCandidate({id:'cand-x'}),/clusterId is required/)
  assert.equal(store.listCandidates().length,1)

  const updated=store.updateCandidate('cand-1',{metricsAfter:{failures:0,ms:95},state:'verified'})
  assert.equal(updated.state,'verified')
  assert.deepEqual(updated.metricsAfter,{failures:0,ms:95})
  assert.deepEqual(updated.ownerFiles,['官网/admin/context-manager.js'])
  assert.equal(updated.baseCommit,'abc123')
  assert.equal(store.setCandidateState('cand-1','accepted').state,'accepted')
  store.registerCandidate({id:'cand-2',clusterId:'cluster-b',baseCommit:'def456',worktree:'/tmp/worktree-2',ownerFiles:[],metricsBefore:{},metricsAfter:{},state:'proposed'})

  const restarted=createGovernanceStore(dir)
  assert.equal(restarted.listCandidates().length,2)
  const cand=restarted.getCandidate('cand-1')
  assert.equal(cand.state,'accepted')
  assert.equal(cand.metricsAfter.failures,0)
  assert.equal(restarted.getCandidate('cand-2').clusterId,'cluster-b')
  assert.deepEqual(restarted.listCandidates({clusterId:'cluster-b'}).map(c=>c.id),['cand-2'])
  assert.deepEqual(restarted.listCandidates({state:'accepted'}).map(c=>c.id),['cand-1'])
  assert.equal(restarted.getCandidate('missing'),null)
  assert.equal(restarted.updateCandidate('missing',{state:'rejected'}),null)
  assert.throws(()=>restarted.updateCandidate('cand-1',{id:'cand-9'}),/immutable/)
  const types=restarted.listHistory().map(event=>event.type)
  assert.ok(types.includes('candidate-registered'))
  assert.ok(types.includes('candidate-updated'))
})

test('budget manager enforces jobs, wall time, tokens and astra calls',()=>{
  const budget=createBudgetManager({maxJobs:2,maxAttemptsPerJob:2,maxWallMs:1000,maxTotalTokens:100,maxAstraCalls:1})
  const initial=budget.snapshot()
  assert.deepEqual(initial.limits,{maxJobs:2,maxAttemptsPerJob:2,maxWallMs:1000,maxTotalTokens:100,maxAstraCalls:1})
  assert.deepEqual(initial.used,{jobs:0,wallMs:0,tokens:0,astraCalls:0})
  assert.deepEqual(initial.remaining,{jobs:2,wallMs:1000,tokens:100,astraCalls:1})
  assert.equal(initial.exhausted,false)

  assert.equal(budget.canSpend('job',1),true)
  budget.record('job',1)
  assert.equal(budget.canSpend('jobs',2),false)
  budget.record('jobs',1)
  assert.equal(budget.canSpend('job',1),false)

  assert.equal(budget.canSpend('tokens',100),true)
  budget.record('tokens',60)
  assert.equal(budget.canSpend('tokens',41),false)
  assert.equal(budget.canSpend('token',40),true)
  budget.record('totalTokens',40)

  budget.record('wallMs',999)
  assert.equal(budget.canSpend('time',2),false)
  assert.equal(budget.canSpend('wallMs',1),true)
  budget.record('ms',1)

  assert.equal(budget.canSpend('astra',1),true)
  budget.record('astraCalls',1)
  assert.equal(budget.canSpend('astra',1),false)

  const final=budget.snapshot()
  assert.deepEqual(final.used,{jobs:2,wallMs:1000,tokens:100,astraCalls:1})
  assert.deepEqual(final.remaining,{jobs:0,wallMs:0,tokens:0,astraCalls:0})
  assert.equal(final.exhausted,true)

  const defaults=createBudgetManager()
  assert.deepEqual(defaults.snapshot().limits,{maxJobs:6,maxAttemptsPerJob:2,maxWallMs:1800000,maxTotalTokens:500000,maxAstraCalls:2})
  assert.throws(()=>budget.canSpend('unknown',1),/unknown budget kind/)
  assert.throws(()=>budget.record('unknown',1),/unknown budget kind/)
  assert.throws(()=>budget.canSpend('tokens',-1),/non-negative/)
})

test('evaluateStopCondition covers every stop reason',()=>{
  const fresh=createBudgetManager()
  const queued=[{id:'j1',state:'queued'}]
  assert.deepEqual(evaluateStopCondition({queue:queued,budget:fresh}),{shouldStop:false,reason:'continue',escalate:false})
  assert.deepEqual(evaluateStopCondition({queue:[],budget:fresh}),{shouldStop:true,reason:'queue-empty',escalate:false})
  assert.deepEqual(evaluateStopCondition({queue:[{id:'j1',state:'done'}],budget:fresh}),{shouldStop:true,reason:'queue-empty',escalate:false})

  assert.deepEqual(
    evaluateStopCondition({queue:queued,budget:fresh,consecutiveFailures:3,maxConsecutiveFailures:3}),
    {shouldStop:true,reason:'consecutive-failures',escalate:true}
  )
  assert.deepEqual(
    evaluateStopCondition({queue:queued,budget:fresh,consecutiveFailures:3,maxConsecutiveFailures:5}),
    {shouldStop:false,reason:'continue',escalate:false}
  )

  assert.deepEqual(
    evaluateStopCondition({queue:[{id:'j1',state:'escalated'}],budget:fresh}),
    {shouldStop:true,reason:'human-escalation-required',escalate:true}
  )

  const drained=createBudgetManager({maxJobs:1})
  drained.record('job',1)
  assert.deepEqual(evaluateStopCondition({queue:queued,budget:drained}),{shouldStop:true,reason:'budget-exhausted',escalate:false})
  const zeroTokens=createBudgetManager({maxTotalTokens:10})
  zeroTokens.record('tokens',10)
  assert.deepEqual(evaluateStopCondition({queue:queued,budget:zeroTokens}),{shouldStop:true,reason:'budget-exhausted',escalate:false})
  assert.deepEqual(
    evaluateStopCondition({queue:queued,budget:{remaining:{jobs:1,wallMs:100,tokens:0,astraCalls:1}}}),
    {shouldStop:true,reason:'budget-exhausted',escalate:false}
  )
  assert.deepEqual(
    evaluateStopCondition({queue:[{id:'j1',state:'escalated'}],budget:drained}),
    {shouldStop:true,reason:'human-escalation-required',escalate:true}
  )
})

test('lab architecture has no cycles, deployment calls or credential access',()=>{
  const labDir=join(import.meta.dirname,'..','lab')
  const files=Object.fromEntries(
    readdirSync(labDir).filter(name=>name.endsWith('.js')).map(name=>[name,readFileSync(join(labDir,name),'utf8')])
  )
  assert.ok(files['model-router.js'],'model-router.js must exist')
  assert.ok(files['governance.js'],'governance.js must exist')
  assert.deepEqual(architecture(files),[])

  assert.doesNotMatch(files['governance.js'],/child_process/)
  assert.doesNotMatch(files['governance.js'],/from\s+['"]\.\.?\//)
  assert.doesNotMatch(files['model-router.js'],/from\s+['"]\.\.?\//)
  assert.match(files['model-router.js'],/'--skip-git-repo-check'/)
  assert.match(files['model-router.js'],/DEFAULT_QODER_MODELS/)

  const forbidden=[
    {label:'deployment command',pattern:/\b(?:ssh|scp|rsync|kubectl|helm|terraform|wrangler|vercel|netlify|ansible|systemctl)\b/},
    {label:'publish or push command',pattern:/\b(?:git\s+push|npm\s+publish|docker\s+push|gh\s+release)\b/},
    {label:'credential environment access',pattern:/process\.env(?:\.|\[['"])\s*[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)/i},
    {label:'credential path access',pattern:/(?<![A-Za-z0-9_])(?:\.ssh\b|id_rsa|id_ed25519|\.aws\b|\.gnupg\b|\.netrc\b|\.env\b)/},
    {label:'network call',pattern:/\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket\s*\(|['"]node:https?['"]|https?:\/\/(?![\w.-]+\.test\/)/},
    {label:'outdated model',pattern:/DeepSeek-V4-Pro/}
  ]
  for(const [name,source] of Object.entries(files))
    for(const {label,pattern} of forbidden)
      assert.doesNotMatch(source,pattern,`${name} violates ${label}`)
})
