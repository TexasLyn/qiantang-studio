import {existsSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'

const TERMINAL_STATES = new Set(['done','failed','escalated','cancelled'])
const ACTIVE_STATES = new Set(['queued','claimed','pending','running'])

export function createGovernanceStore(stateDir,{maxAttempts=2}={}){
  if(typeof stateDir!=='string'||!stateDir.trim())throw new TypeError('stateDir is required')
  mkdirSync(stateDir,{recursive:true,mode:0o700})
  const paths={
    queue:join(stateDir,'queue.json'),
    candidates:join(stateDir,'candidates.json'),
    history:join(stateDir,'history.json')
  }
  let tmpSeq=0
  const now=()=>new Date().toISOString()
  const newId=prefix=>`${prefix}-${randomBytes(6).toString('hex')}`
  const copy=value=>JSON.parse(JSON.stringify(value))

  function readState(key){
    const file=paths[key]
    if(!existsSync(file))return []
    const parsed=JSON.parse(readFileSync(file,'utf8'))
    if(!Array.isArray(parsed))throw new Error(`corrupt state file: ${key}`)
    return parsed
  }

  function writeState(key,data){
    const tmp=join(stateDir,`.${key}.${process.pid}.${tmpSeq++}.tmp`)
    try{
      writeFileSync(tmp,JSON.stringify(data,null,2),{mode:0o600})
      renameSync(tmp,paths[key])
    }catch(error){
      try{unlinkSync(tmp)}catch{}
      throw error
    }
  }

  function appendEvent(type,detail={}){
    const history=readState('history')
    const event={seq:history.length+1,at:now(),type,...detail}
    history.push(event)
    writeState('history',history)
    return event
  }

  function listQueue(){return readState('queue')}
  function getJob(id){return readState('queue').find(j=>j.id===id)||null}

  function enqueue(job={}){
    if(!job||typeof job!=='object'||Array.isArray(job))throw new TypeError('job must be an object')
    const jobs=readState('queue')
    const dedupeKey=job.dedupeKey??null
    if(dedupeKey!==null){
      const existing=jobs.find(j=>j.dedupeKey===dedupeKey&&!TERMINAL_STATES.has(j.state))
      if(existing){
        appendEvent('job-deduped',{jobId:existing.id,dedupeKey})
        return {...copy(existing),deduplicated:true}
      }
    }
    const id=job.id??newId('job')
    if(jobs.some(j=>j.id===id))throw new Error(`duplicate job id: ${id}`)
    const stamp=now()
    const entry={
      ...job,
      id,
      dedupeKey,
      state:'queued',
      attempts:0,
      maxAttempts:job.maxAttempts??maxAttempts,
      claimedBy:null,
      result:null,
      error:null,
      createdAt:job.createdAt??stamp,
      updatedAt:stamp
    }
    jobs.push(entry)
    writeState('queue',jobs)
    appendEvent('job-enqueued',{jobId:id,dedupeKey,taskType:entry.taskType??null})
    return copy(entry)
  }

  function claim(worker='worker',jobId=null){
    if(worker&&typeof worker==='object'){jobId=worker.jobId??null;worker=worker.worker??'worker'}
    const jobs=readState('queue')
    const job=jobId
      ?jobs.find(j=>j.id===jobId)
      :jobs.find(j=>j.state==='queued'&&(j.attempts??0)<(j.maxAttempts??maxAttempts))
    if(!job||job.state!=='queued')return null
    if((job.attempts??0)>=(job.maxAttempts??maxAttempts)){
      job.state='failed'
      job.updatedAt=now()
      writeState('queue',jobs)
      appendEvent('job-failed',{jobId:job.id,attempts:job.attempts??0,error:job.error})
      return null
    }
    job.state='claimed'
    job.attempts=(job.attempts??0)+1
    job.claimedBy=worker
    job.updatedAt=now()
    writeState('queue',jobs)
    appendEvent('job-claimed',{jobId:job.id,attempt:job.attempts,worker})
    return copy(job)
  }

  function complete(jobId,result=null){
    const jobs=readState('queue')
    const job=jobs.find(j=>j.id===jobId)
    if(!job)return null
    job.state='done'
    job.result=result
    job.error=null
    job.updatedAt=now()
    writeState('queue',jobs)
    appendEvent('job-completed',{jobId:job.id,attempts:job.attempts??0})
    return copy(job)
  }

  function fail(jobId,error='failed'){
    const jobs=readState('queue')
    const job=jobs.find(j=>j.id===jobId)
    if(!job)return null
    const message=typeof error==='string'?error:String(error?.message??error)
    job.error=message
    job.updatedAt=now()
    if((job.attempts??0)>=(job.maxAttempts??maxAttempts))job.state='failed'
    else{
      job.state='queued'
      job.claimedBy=null
    }
    writeState('queue',jobs)
    appendEvent(job.state==='failed'?'job-failed':'job-retry-scheduled',{
      jobId:job.id,attempts:job.attempts??0,error:message
    })
    return copy(job)
  }

  function escalate(jobId,reason='escalated'){
    const jobs=readState('queue')
    const job=jobs.find(j=>j.id===jobId)
    if(!job)return null
    job.state='escalated'
    job.reason=reason
    job.updatedAt=now()
    writeState('queue',jobs)
    appendEvent('job-escalated',{jobId:job.id,reason})
    return copy(job)
  }

  function recover(){
    const jobs=readState('queue')
    const recovered=[],failed=[]
    const stamp=now()
    for(const job of jobs){
      if(job.state!=='claimed')continue
      if((job.attempts??0)>=(job.maxAttempts??maxAttempts)){
        job.state='failed'
        failed.push(job.id)
      }else{
        job.state='queued'
        recovered.push(job.id)
      }
      job.claimedBy=null
      job.updatedAt=stamp
    }
    if(recovered.length||failed.length){
      writeState('queue',jobs)
      appendEvent('recovery',{recovered,failed})
    }
    return {recovered,failed}
  }

  function listHistory(){return readState('history')}

  function listCandidates(filter={}){
    const candidates=readState('candidates')
    return candidates.filter(candidate=>
      (filter.clusterId===undefined||candidate.clusterId===filter.clusterId)&&
      (filter.state===undefined||candidate.state===filter.state)
    )
  }

  function getCandidate(id){return readState('candidates').find(c=>c.id===id)||null}

  function registerCandidate(candidate={}){
    if(!candidate||typeof candidate!=='object'||Array.isArray(candidate))throw new TypeError('candidate must be an object')
    if(typeof candidate.id!=='string'||!candidate.id.trim())throw new TypeError('candidate id is required')
    if(typeof candidate.clusterId!=='string'||!candidate.clusterId.trim())throw new TypeError('clusterId is required')
    const candidates=readState('candidates')
    if(candidates.some(c=>c.id===candidate.id))throw new Error(`candidate exists: ${candidate.id}`)
    const stamp=now()
    const entry={
      ...candidate,
      id:candidate.id,
      clusterId:candidate.clusterId,
      baseCommit:candidate.baseCommit??null,
      worktree:candidate.worktree??null,
      ownerFiles:Array.isArray(candidate.ownerFiles)?[...candidate.ownerFiles]:[],
      metricsBefore:candidate.metricsBefore??null,
      metricsAfter:candidate.metricsAfter??null,
      state:candidate.state??'proposed',
      createdAt:candidate.createdAt??stamp,
      updatedAt:stamp
    }
    candidates.push(entry)
    writeState('candidates',candidates)
    appendEvent('candidate-registered',{candidateId:entry.id,clusterId:entry.clusterId,state:entry.state})
    return copy(entry)
  }

  function updateCandidate(id,patch={}){
    if(!patch||typeof patch!=='object'||Array.isArray(patch))throw new TypeError('patch must be an object')
    const candidates=readState('candidates')
    const candidate=candidates.find(c=>c.id===id)
    if(!candidate)return null
    if(patch.id!==undefined&&patch.id!==id)throw new Error('candidate id is immutable')
    Object.assign(candidate,{...patch,id,updatedAt:now()})
    writeState('candidates',candidates)
    appendEvent('candidate-updated',{candidateId:id,state:candidate.state,fields:Object.keys(patch).filter(key=>key!=='updatedAt')})
    return copy(candidate)
  }

  function setCandidateState(id,state,patch={}){
    return updateCandidate(id,{...patch,state})
  }

  return {
    stateDir,
    enqueue,
    claim,
    complete,
    fail,
    escalate,
    recover,
    getJob,
    listQueue,
    listHistory,
    registerCandidate,
    getCandidate,
    listCandidates,
    updateCandidate,
    setCandidateState
  }
}

export function createBudgetManager({maxJobs=6,maxAttemptsPerJob=2,maxWallMs=1800000,maxTotalTokens=500000,maxAstraCalls=2}={}){
  const limits={maxJobs,maxAttemptsPerJob,maxWallMs,maxTotalTokens,maxAstraCalls}
  const used={jobs:0,wallMs:0,tokens:0,astraCalls:0}
  const aliases={
    job:'jobs',jobs:'jobs',
    time:'wallMs',ms:'wallMs',wallMs:'wallMs',
    token:'tokens',tokens:'tokens',totalTokens:'tokens',
    astra:'astraCalls',astraCall:'astraCalls',astraCalls:'astraCalls'
  }
  const limitKey={jobs:'maxJobs',wallMs:'maxWallMs',tokens:'maxTotalTokens',astraCalls:'maxAstraCalls'}

  function fieldFor(kind){
    const field=aliases[kind]
    if(!field)throw new Error(`unknown budget kind: ${kind}`)
    return field
  }

  function checkAmount(amount){
    if(typeof amount!=='number'||!Number.isFinite(amount)||amount<0)throw new TypeError('amount must be a non-negative number')
    return amount
  }

  function snapshot(){
    const remaining={
      jobs:Math.max(0,limits.maxJobs-used.jobs),
      wallMs:Math.max(0,limits.maxWallMs-used.wallMs),
      tokens:Math.max(0,limits.maxTotalTokens-used.tokens),
      astraCalls:Math.max(0,limits.maxAstraCalls-used.astraCalls)
    }
    return {
      used:{...used},
      limits:{...limits},
      remaining,
      exhausted:Object.values(remaining).some(value=>value<=0)
    }
  }

  function canSpend(kind,amount=1){
    const field=fieldFor(kind)
    checkAmount(amount)
    return used[field]+amount<=limits[limitKey[field]]
  }

  function record(kind,amount=1){
    const field=fieldFor(kind)
    checkAmount(amount)
    used[field]+=amount
    return snapshot()
  }

  return {canSpend,record,snapshot}
}

function budgetExhausted(budget){
  if(!budget||typeof budget!=='object')return false
  const remaining=budget.remaining
  if(remaining&&typeof remaining==='object'){
    return Object.values(remaining).some(value=>typeof value==='number'&&value<=0)
  }
  if(budget.used&&budget.limits){
    const pairs=[['jobs','maxJobs'],['wallMs','maxWallMs'],['tokens','maxTotalTokens'],['astraCalls','maxAstraCalls']]
    return pairs.some(([usedKey,limitKey])=>
      typeof budget.used[usedKey]==='number'&&typeof budget.limits[limitKey]==='number'&&
      budget.used[usedKey]>=budget.limits[limitKey]
    )
  }
  return budget.exhausted===true
}

export function evaluateStopCondition({queue=[],budget,consecutiveFailures=0,maxConsecutiveFailures=3}={}){
  const snapshot=typeof budget?.snapshot==='function'?budget.snapshot():budget
  const jobs=Array.isArray(queue)?queue:[]
  if(jobs.some(job=>job?.state==='escalated'))return {shouldStop:true,reason:'human-escalation-required',escalate:true}
  if(budgetExhausted(snapshot))return {shouldStop:true,reason:'budget-exhausted',escalate:false}
  if(consecutiveFailures>=maxConsecutiveFailures)return {shouldStop:true,reason:'consecutive-failures',escalate:true}
  const hasActive=jobs.some(job=>{
    const state=job?.state??'queued'
    return ACTIVE_STATES.has(state)&&!TERMINAL_STATES.has(state)
  })
  if(!hasActive)return {shouldStop:true,reason:'queue-empty',escalate:false}
  return {shouldStop:false,reason:'continue',escalate:false}
}
