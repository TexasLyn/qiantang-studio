// Reduce a verified event shape to a local synthetic fixture. Neither model
// instructions, free text, document identifiers nor attachments enter a worker.
export function regressionCases(traces){
  const cases=new Map()
  for(const trace of traces){
    const events=trace.events
    if(!Array.isArray(events))continue
    const start=events.find(e=>e?.type==='run.start')?.data
    const end=events.at(-1)?.data
    if(!start||events.at(-1)?.type!=='run.end'||typeof start.prompt!=='string')continue
    const isArticle=/专题|自由图文/.test(start.prompt)
    if(!isArticle)continue
    const schemas=events.filter(e=>e.type==='tool.call'&&e.data?.name==='get_component_schema')
    const types=new Set(schemas.map(e=>e.data.args?.type))
    const mismatch=start.exam===true&&end?.artifact?.exam===true&&/转换|改为|转为/.test(start.prompt)
    const extra=start.exam===false&&types.has('p')&&[...types].some(x=>x==='h1'||x==='h2')
    const key=mismatch?'convert':extra?'article':null
    if(!key)continue
    const item=cases.get(key)||{fixture:key,observations:0,expected:{exam:false,templateRoles:0},
      budget:{tools:18,total:80000,ms:180000},signal:mismatch?'template-retained':'basic-schema-lookup'}
    item.observations++
    cases.set(key,item)
  }
  return [...cases.values()]
}
