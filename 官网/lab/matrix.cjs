const {prompts,score,business}=require('./business.cjs')
const {ablate}=require('./ablation.cjs')
async function matrix(variants){
  for(const variant of variants){
    if(variant==='ui'){
      const {trace,...row}=await business('article',true)
      console.log(JSON.stringify({...row,variant}))
    }else{
      const {doc,...row}=await ablate(variant,prompts.article)
      const checks=score(doc,{status:row.status,changeState:'applied'})
      console.log(JSON.stringify({...row,variant,checks,success:Object.values(checks).every(Boolean)}))
    }
  }
}
if(process.argv[2]!=='--live')throw Error('Pass --live to evaluate isolated documents via Qoder CN')
matrix(process.argv.slice(3,11))
