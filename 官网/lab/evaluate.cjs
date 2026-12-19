// Bounded, serial end-to-end checks. Historical scenarios keep their own assertions.
const fs=require('node:fs')
const path=require('node:path')
const {spawnSync}=require('node:child_process')
const root=path.resolve(__dirname,'..')
const out=path.resolve(root,'../output/lab')
fs.mkdirSync(out,{recursive:true,mode:0o700})
const live=process.argv.includes('--live')
const plans=live?[
  ['article','article'],['convert','convert'],['article','article'],['convert','convert']
]:[
  ['contracts, context budget, atomic template migration, permission and architecture gates','npm','test'],
  ['free article, batch, tool error, template isolation, interaction drift','lab/browser.cjs'],
  ['in-flight reload, server restart, checkpoint continuation','lab/restart.cjs'],
  ['PDF extraction and chemistry composition','tests/agent.cjs'],
  ['cancel, local and remote conflicts, veto','tests/agent-safety.cjs'],
  ['review, selected changes, persistence','tests/agent-p1.cjs'],
  ['materials, ask_user, scope and proposal recovery','tests/agent-p2.cjs'],
  ['image frames, PDF pages, vision fallback','tests/agent-p3-vision.cjs']
]
const report={mode:live?'live':'deterministic+scripted',node:process.version,
  playwright:require('playwright/package.json').version,rows:[],revision:spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).stdout.trim()}
const target=path.join(out,report.mode+'-'+Date.now()+'.json')
console.log(target)
for(const [scenario,cmd,...args] of plans){
  const start=Date.now()
  const result=spawnSync(cmd==='npm'?'npm':process.execPath,live?['lab/business.cjs','--live',cmd]:cmd==='npm'?args:[cmd,...args],
    {cwd:root,timeout:(live?270:120)*1000,maxBuffer:4e6,encoding:'utf8',env:{...process.env,QTH_SAMPLE:'',QTH_PDF:''}})
  const row={scenario,passed:result.status===0,wallMs:Date.now()-start}
  if(row.passed&&live){
    const x=JSON.parse(result.stdout.trim().split('\n').at(-1))
    Object.assign(row,{success:x.success,checks:x.checks,metrics:x.review.metrics,runId:x.review.runId,model:x.model,tools:x.tools,issues:x.review.issues})
    row.withinBudget=x.usage?.total_tokens<=80000&&x.tools.length<=18&&x.ms<=180000
    row.passed=x.success&&row.withinBudget
  }
  if(result.status!==0){
    row.error=result.error?.code||'exit '+result.status
    console.error((result.stderr||result.stdout).slice(-1200))
  }
  report.rows.push(row)
  report.passRate=report.rows.filter(r=>r.passed).length/report.rows.length
  fs.writeFileSync(target,JSON.stringify(report,null,2),{mode:0o600})
  console.log(row.passed?'PASS':'FAIL',scenario,row.wallMs,row.metrics?.total||'')
  if(!row.passed)process.exitCode=1
}
