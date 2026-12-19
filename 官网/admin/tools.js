import {examSections,regroupTopics} from './exam-sections.js'
import {listComponents,getComponentSchema} from './registry.js'
import {transact,diffDocuments} from './commands.js'
import {inspectDraft} from './preflight.js'
import {ingest} from './import.js'
import {build} from './delivery.js'

const str={type:'string'}, index={type:'integer',minimum:0}
const object=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false})
const editNames=['insert_block','update_block','move_block','delete_block','insert_image','move_page','update_meta']
const props={type:'object',description:'仅使用组件 schema 中的可写参数。文字为纯文本，换行用换行符。'}
const edit=object({name:{type:'string',enum:editNames},args:{type:'object'}},['name','args'])
const specs={
  get_document:['按组件 ID 读取正文和样式，省略 id 返回文章元数据与分页组件。不会返回图片或下载口令。',{id:str,offset:index}],
  get_outline:['当前组件顺序、类型、ID、角色和页数'],
  get_selection:['当前所选组件及选中文字'],
  list_components:['发现可用品牌组件'],
  get_component_schema:['查询参数约束、场景、默认值、示例',{type:str},['type']],
  insert_block:['插入组件，零基 index，缺省插到页脚之前。图片使用 insert_image。',{type:str,props,index},['type']],
  update_block:['按 ID 只更新指定属性，gallery 支持 w、cols、gap 等',{id:str,props},['id','props']],
  update_meta:['只改标题、作者或摘要',{title:str,author:str,digest:str}],
  delete_block:['删除普通组件，需人工确认。模板可设置 hidden。',{id:str},['id']],
  move_block:['移动组件，index 是移动后的零基位置',{id:str,index},['id','index']],
  batch_edit:['原子批量编辑。每项包含 name 和 args，最多 80 项',{edits:{type:'array',items:edit,maxItems:80,minItems:1}},['edits']],
  list_assets:['列出本稿图片与本轮 PDF 附件的 assetId、分组与源页。',{offset:index}],
  read_exam_pages:['一次读取整组试题的分页文字，考点分析首选。默认 questions。仅当 nextOffset 非空时继续传 offset，单页截断再用 read_page。',{group:{type:'string',enum:['questions','answers']},offset:index}],
  read_page:['按 assetId 读取一页试卷已提取的文字，不推测扫描件',{assetId:str,offset:index},['assetId']],
  insert_image:['复用当前素材，省略 groupId 则插入独立图片',{assetId:str,index,groupId:str,props},['assetId']],
  move_page:['按图片 ID 移入指定图片组的零基位置',{id:str,groupId:str,index},['id','groupId','index']],
  import_pdf:['将本轮附件 import 到试卷稿，保留已有内容。只传附件 ID。',{assetId:str,group:{type:'string',enum:['questions','answers']}},['assetId']],
  validate_document:['检查缺页、题号、下载信息和品牌结构'],
  get_document_diff:['对比本轮修改前后的组件'],
  render_preview:['用现有微信引擎生成本地预览，只返回摘要'],
  export_wechat_html:['生成可下载的本地微信兼容 HTML，绝不自动发布'],
  undo:['撤销本轮最近一个工具操作，不影响以前的人工操作'],
  load_skill:['按名称加载业务规范',{id:str},['id']]
}
export const tools=Object.entries(specs).map(([name,[description,properties={},required]])=>({
  type:'function',function:{name,description,parameters:object(properties,required)}
}))
const limit=(s,n=2500)=>String(s??'').replace(/data:[^\s]*base64,[\w+/=]+/gi,'[图片]').slice(0,n)
const items=d=>d.blocks.flatMap(b=>b.type==='gallery'?b.items.map(it=>({it,groupId:b.id})):b.type==='image'?[{it:b}]:[])
export const outline=d=>d.blocks.map(({id,type,role,hidden,items},index)=>({id,type,index,role,hidden,count:items?.length}))
function readBlock(b){
  const {schema}=getComponentSchema(b.type)
  const fields={}
  for(const k of Object.keys(schema.properties)){
    if(!Object.hasOwn(b,k))continue
    const v=b[k]
    if(typeof v==='string')fields[k]=limit(v.replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,'').replace(/&gt;/g,'>').replace(/&lt;/g,'<').replace(/&amp;/g,'&'))
    else if(Array.isArray(v))fields[k]=v.slice(0,60)
    else if(typeof v==='boolean'||typeof v==='number')fields[k]=v
  }
  return {id:b.id,type:b.type,role:b.role,fields}
}
function checkArgs(name,args){
  const schema=tools.find(t=>t.function.name===name)?.function.parameters
  if(!schema||!args||Array.isArray(args)||typeof args!=='object')throw Error('工具或参数无效')
  const raw=JSON.stringify(args)
  if(raw.length>64000||/data:[^,]*;base64,|"(?:__proto__|constructor|prototype)"\s*:/i.test(raw))throw Error('禁止大体积数据或非法字段')
  for(const k of schema.required)if(!Object.hasOwn(args,k))throw Error('缺少参数 '+k)
  for(const [k,v] of Object.entries(args)){
    const p=schema.properties[k]
    if(!Object.hasOwn(schema.properties,k)||v==null||(p.enum&&!p.enum.includes(v))||
      !(p.type==='integer'?Number.isSafeInteger(v)&&v>=0:p.type==='array'?Array.isArray(v):typeof v===p.type&&!Array.isArray(v)))throw Error('参数错误 '+k)
  }
}
function checkBrand(d){
  const issues=inspectDraft(d)
  if(d.blocks[0]?.type!=='header'||d.blocks.at(-1)?.type!=='footer')issues.push({code:'brand',message:'请核对品牌页眉和页脚位置'})
  return issues.map(({code,message,target,severity,page})=>({
    code,target,severity,page,message:code==='code-conflict'?'下载提取码不一致，请在发布检查中核对':message
  }))
}

// 每一轮只编辑独立副本。运行时无法从工具参数指定文件路径、网络目标或编辑权限。
export function createSession({base,version,selection,file,confirmRisk,loadSkill,progress,assertCurrent}){
  let doc=base, output=null, imported=false, diffFor=base, changes=[]
  const history=[]
  function stage(next){
    if(history.length>=32)throw Error('本轮修改次数已达上限')
    history.push({doc,imported})
    doc=next
    output=null
  }
  function sections(){
    const counts=examSections(doc)
    return counts?{choice:'1–'+counts.choice,written:(counts.choice+1)+'–'+(counts.choice+counts.written),format:'每题一行，行首写原题号'}:undefined
  }
  async function execute(name,args,signal){
    const guard=()=>{signal.throwIfAborted();assertCurrent()}
    guard()
    checkArgs(name,args)
    const {id,offset=0,assetId}=args
    switch(name){
      case 'get_outline':return outline(doc)
      case 'get_selection':return selection
      case 'list_components':return listComponents()
      case 'get_component_schema':return getComponentSchema(args.type)
      case 'load_skill':return loadSkill(id,signal)
      case 'get_document':{
        const blocks=id?doc.blocks.filter(b=>b.id===id):doc.blocks.slice(offset,offset+6)
        if(id&&!blocks.length)throw Error('组件不存在')
        return {version,meta:doc.meta,exam:doc.exam,hasLink:!!doc.link,total:doc.blocks.length,blocks:blocks.map(readBlock)}
      }
      case 'list_assets':{
        const assets=items(doc).map(({it,groupId})=>({assetId:it.id,groupId,name:it.name,page:it.page,hasText:!!it.text}))
        if(file&&!imported)assets.unshift({assetId:'attachment',name:file.name,type:'pdf'})
        return {total:assets.length,assets:assets.slice(offset,offset+50)}
      }
      case 'read_exam_pages':{
        const group=doc.blocks.find(b=>b.role===(args.group||'questions')&&b.type==='gallery')
        const all=group?.items||[],pages=[]
        let chars=0
        for(const it of all.slice(offset,offset+24)){
          const text=limit(it.text,11000)
          if(chars+text.length>11000)break
          pages.push({assetId:it.id,page:it.page,text,truncated:(it.text||'').length>11000})
          chars+=text.length
        }
        const end=offset+pages.length
        return {sections:sections(),total:all.length,pages,nextOffset:end<all.length?end:null}
      }
      case 'read_page':{
        const it=items(doc).find(x=>x.it.id===assetId)?.it
        if(!it)throw Error('图片不存在')
        const text=it.text||''
        return {page:it.page,text:limit(text.slice(offset),4000),total:text.length}
      }
      case 'validate_document':return checkBrand(doc)
      case 'get_document_diff':return diffDocuments(base,doc).map(d=>({...d,before:limit(d.before,1000),after:limit(d.after,1000)}))
      case 'undo':{
        if(!history.length)throw Error('当前轮次尚无修改')
        ;({doc,imported}=history.pop());output=null
        return {ok:true,outline:outline(doc)}
      }
      case 'import_pdf':{
        if(!file||assetId!=='attachment'||imported)throw Error('没有可用的 PDF 附件')
        if(!doc.exam)throw Error('请先新建试卷分享稿，再附加原件')
        const next=await ingest(doc,[file],args.group||'',progress,signal)
        guard();stage(next);imported=true
        return {outline:outline(doc),pages:items(doc).length,sections:sections()}
      }
      case 'render_preview':case 'export_wechat_html':{
        const out=await build(doc,progress,signal)
        guard()
        output=name==='render_preview'?{preview:out,kind:name}:{html:out.html,kind:name}
        return {ready:true,images:out.images.length,issues:checkBrand(doc)}
      }
      default:{
        const edits=name==='batch_edit'?args.edits:[{name,args}]
        if(!edits.length||edits.length>80)throw Error('批处理数量无效')
        for(const e of edits){
          if(!e||!editNames.includes(e.name))throw Error('不允许这个编辑命令')
          checkArgs(e.name,e.args)
        }
        const risks=edits.filter(e=>e.name==='delete_block'||e.args.props?.hidden===true)
        if(risks.length&&!await confirmRisk(risks,doc))throw new DOMException('用户拒绝修改','AbortError')
        guard()
        const result=transact(doc,name,args,{version,expectedVersion:version,source:'agent',canWrite:true})
        // 只有两个栏目在本轮均被改写才可重新分栏。保留原文和页序，与本步共享撤销点。
        const topic=key=>result.doc.blocks.find(b=>b.role===key)
        const bothChanged=['choice','written'].every(key=>{
          const b=topic(key)
          return b&&!b.hidden&&b.text!==base.blocks.find(x=>x.id===b.id)?.text
        })
        const grouped=bothChanged&&regroupTopics(result.doc)
        if(grouped)for(const key of ['choice','written'])topic(key).text=grouped[key]
        stage(result.doc)
        return {ok:true,result:result.result,...(grouped?{regrouped:sections()}:{})}
      }
    }
  }
  return {execute,get doc(){return doc},get output(){return output},get imported(){return imported},diff:()=>{
    if(diffFor!==doc){changes=diffDocuments(base,doc);diffFor=doc}
    return changes
  }}
}
