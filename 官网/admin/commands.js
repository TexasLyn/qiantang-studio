import {getComponentSchema, validateProps, roles as ROLES} from './registry.js';
import {markupToRich, richToMarkup, richToPlain, patchRichHtml, validateRichRuns, serializeRichRuns} from './richtext.js';
const TEMPLATE_ROLES=new Set(Object.keys(ROLES));
const DANGEROUS=new Set(['__proto__','constructor','prototype']);
const COMMANDS=new Set(['insert_block','update_block','move_block','delete_block','duplicate_block','convert_block','convert_to_article','update_download_card','set_download_links','move_page','insert_image','update_meta','edit_text_range','set_rich_runs','batch_edit','local_edit']);
const CONVERTIBLE_TYPES=new Set(['p','h1','h2','callout','quote','preface','caption']);
const META_KEYS=['title','author','digest'];
const CONTENT_KEYS=new Set(['text','body','title','intro']);
const RICH_KEYS=new Set(['text','body','title','intro','note','tip','cta','copyright']);
const DOWNLOAD_ITEM_CONFIG=new Set(['id','qrMode','show','hidden']);
const DEFAULT_RICH_FIELDS={p:'text',h1:'text',h2:'text',h3:'text',quote:'body',callout:'body',preface:'body',list:'items'};

function isPlainObject(v){
  if(v===null||typeof v!=='object'||Array.isArray(v))return false;
  const p=Object.getPrototypeOf(v);
  return p===Object.prototype||p===null;
}
function hasOwn(o,k){return Object.prototype.hasOwnProperty.call(o,k);}

function assertSafe(value,allowApply=false,depth=0){
  if(depth>60)throw new Error('参数嵌套过深');
  if(typeof value==='function')throw new Error('参数不能包含函数');
  if(Array.isArray(value)){
    for(const x of value)assertSafe(x,false,depth+1);
    return;
  }
  if(value===null||typeof value!=='object'){
    if(typeof value==='symbol'||typeof value==='bigint')throw new Error('非法参数');
    return;
  }
  if(!isPlainObject(value))throw new Error('参数必须是普通对象');
  if(Object.getOwnPropertySymbols(value).length)throw new Error('非法参数键');
  for(const k of Object.keys(value)){
    if(DANGEROUS.has(k))throw new Error('非法参数键: '+k);
    const d=Object.getOwnPropertyDescriptor(value,k);
    if(!d||typeof d.get==='function'||typeof d.set==='function')throw new Error('非法参数');
    if(allowApply&&depth===0&&k==='apply'&&typeof value[k]==='function')continue;
    assertSafe(value[k],false,depth+1);
  }
}

function checkKeys(obj,allowed,required,label){
  if(!isPlainObject(obj))throw new Error(label+' 参数必须为对象');
  const set=allowed instanceof Set?allowed:new Set(allowed);
  for(const k of Object.keys(obj)){
    if(DANGEROUS.has(k))throw new Error('非法参数键: '+k);
    if(!set.has(k))throw new Error(label+' 含未知字段: '+k);
  }
  for(const k of required||[]){
    if(!hasOwn(obj,k)||obj[k]===undefined)throw new Error(label+' 缺少字段: '+k);
  }
}

function safeInt(v,label){
  if(!Number.isSafeInteger(v))throw new Error(label+' 必须为安全整数');
  return v;
}

function componentInfo(type){
  if(typeof type!=='string'||!type)throw new Error('组件类型无效');
  let info;
  try{info=getComponentSchema(type);}catch(e){throw new Error('未知组件类型: '+type);}
  if(!info||typeof info!=='object')throw new Error('未知组件类型: '+type);
  const position=['first','body','last'].includes(info.position)?info.position:'body';
  return {info,position};
}
function blockPosition(b){
  try{return componentInfo(b&&b.type).position;}catch(e){return 'body';}
}
function regionCounts(blocks){
  let first=0;
  while(first<blocks.length&&blockPosition(blocks[first])==='first')first++;
  let last=0;
  while(last<blocks.length-first&&blockPosition(blocks[blocks.length-1-last])==='last')last++;
  return {first,last};
}

function escText(s){
  if(typeof esc==='function')return esc(s);
  if(globalThis.esc)return globalThis.esc(s);
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function richify(v){
  if(typeof v==='string')return markupToRich(v);
  if(Array.isArray(v))return v.map(richify);
  return v;
}

// 与原渲染器的 ctx.rich 字段保持一致。代码及图片说明由渲染器作纯文本转义。
function validateBlockProps(type,props={}){
  const out=structuredClone(validateProps(type,props));
  if(type!=='code'){
    for(const k of RICH_KEYS){
      if(hasOwn(out,k))out[k]=richify(out[k]);
    }
    if(type==='list'&&out.items)out.items=richify(out.items);
    if(type==='table'&&Array.isArray(out.rows))out.rows=richify(out.rows);
  }
  return out;
}

function makeUid(){
  if(typeof uid==='function')return uid();
  if(typeof globalThis.uid==='function')return globalThis.uid();
  throw new Error('uid 不可用');
}
function nextId(used){
  for(let i=0;i<1000;i++){
    const id=makeUid();
    if(typeof id==='string'&&id&&(!used||!used.has(id)))return id;
  }
  throw new Error('无法生成唯一 ID');
}
function makeBlock(type,props,usedIds){
  componentInfo(type);
  const base=structuredClone(newBlock(type));
  const clean=validateBlockProps(type,props);
  const block={...base,...clean,type};
  if(typeof block.id!=='string'||!block.id||(usedIds&&usedIds.has(block.id)))block.id=nextId(usedIds);
  return block;
}

function describeValidIds(blocks,limit=12){
  const list=(Array.isArray(blocks)?blocks:[]).filter(b=>b&&typeof b==='object'&&typeof b.id==='string'&&b.id);
  if(!list.length)return '无';
  const shown=list.slice(0,limit).map(b=>`${b.id}(${b.type||'模块'})`);
  return shown.join(', ')+(list.length>limit?' …':'');
}

function findBlockIndex(blocks,id,label){
  if(typeof id!=='string'||!id)throw new Error('ID 无效');
  let found=-1;
  for(let i=0;i<blocks.length;i++){
    if(blocks[i]&&blocks[i].id===id){
      if(found>=0)throw new Error('模块 ID 重复: '+id);
      found=i;
    }
  }
  if(found<0)throw new Error(`未找到模块: ${id}（当前有效 ID：${describeValidIds(blocks)}）`);
  return found;
}

function insertionIndex(blocks,position,index){
  const {first,last}=regionCounts(blocks);
  const bodyEnd=blocks.length-last;
  if(index===undefined){
    if(position==='first')return 0;
    if(position==='last')return blocks.length;
    return bodyEnd;
  }
  const idx=safeInt(index,'index');
  if(position==='first'){
    if(idx<0||idx>first)throw new Error('索引超出页首区域');
  }else if(position==='last'){
    if(idx<blocks.length-last||idx>blocks.length)throw new Error('索引超出页尾区域');
  }else if(idx<first||idx>bodyEnd){
    throw new Error(`索引超出正文区域：${idx} 不在合法范围 [${first}..${bodyEnd}]（省略 index 默认插在页脚前）`);
  }
  return idx;
}

function insertBlock(working,args){
  checkKeys(args,['type','props','index'],['type'],'insert_block');
  const {position}=componentInfo(args.type);
  const blocks=working.blocks;
  if(args.type==='image')throw new Error('请使用 insert_image 引用素材');
  if(position!=='body'&&blocks.some(b=>blockPosition(b)===position))throw new Error('已有首尾品牌组件，请按 ID 修改');
  const idx=insertionIndex(blocks,position,args.index);
  const used=new Set(blocks.map(b=>b.id));
  const block=makeBlock(args.type,args.props,used);
  blocks.splice(idx,0,block);
  return {id:block.id};
}

function updateBlock(working,args){
  checkKeys(args,['id','props'],['id','props'],'update_block');
  const i=findBlockIndex(working.blocks,args.id,'update_block');
  const b=working.blocks[i];
  const clean=validateBlockProps(b.type,args.props);
  Object.assign(b,clean);
  return {id:b.id};
}

function moveBlock(working,args){
  checkKeys(args,['id','index'],['id','index'],'move_block');
  const blocks=working.blocks;
  const i=findBlockIndex(blocks,args.id,'move_block');
  const b=blocks[i];
  const position=blockPosition(b);
  if(position==='first'||position==='last')throw new Error('首尾模块不可移动');
  const target=safeInt(args.index,'index');
  const {first,last}=regionCounts(blocks);
  const lo=first,hi=blocks.length-last-1;
  if(target<lo||target>hi)throw new Error('目标位置超出正文区域');
  blocks.splice(i,1);
  blocks.splice(target,0,b);
  return {id:b.id};
}

function deleteBlock(working,args){
  checkKeys(args,['id'],['id'],'delete_block');
  const blocks=working.blocks;
  const i=findBlockIndex(blocks,args.id,'delete_block');
  const b=blocks[i];
  const position=blockPosition(b);
  if(position==='first'||position==='last')throw new Error('首尾模板模块不可删除');
  if(typeof b.role==='string'&&TEMPLATE_ROLES.has(b.role))throw new Error('模板 role 模块不可删除（可用 update_block 设 hidden:true 隐藏，或用 convert_to_article 将空试卷转为自由图文）');
  blocks.splice(i,1);
  return {id:b.id};
}

function movePage(working,args){
  checkKeys(args,['id','groupId','index'],['id','groupId','index'],'move_page');
  const blocks=working.blocks;
  const idx=safeInt(args.index,'index');
  let src=null,from=-1;
  for(const b of blocks){
    if(b&&b.type==='gallery'&&Array.isArray(b.items)){
      for(let j=0;j<b.items.length;j++){
        const it=b.items[j];
        if(it&&it.id===args.id){
          if(src)throw new Error('页面 ID 重复: '+args.id);
          src=b;from=j;
        }
      }
    }
  }
  if(!src)throw new Error('未找到页面: '+args.id);
  const di=findBlockIndex(blocks,args.groupId,'move_page');
  const dest=blocks[di];
  if(dest.type!=='gallery'||!Array.isArray(dest.items))throw new Error('目标不是图集');
  const same=src===dest;
  const maxLen=same?src.items.length-1:dest.items.length;
  if(idx<0||idx>maxLen)throw new Error('索引超出图集范围');
  const [item]=src.items.splice(from,1);
  dest.items.splice(idx,0,item);
  return {id:item.id};
}

function isExternalRef(s){
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(s)||s.includes('://')||s.includes('\\');
}

function insertImage(working,args){
  checkKeys(args,['assetId','index','groupId','props'],['assetId'],'insert_image');
  const assetId=args.assetId;
  if(typeof assetId!=='string'||!assetId.trim())throw new Error('assetId 无效');
  if(isExternalRef(assetId))throw new Error('不允许外链资源');
  if(args.props!==undefined&&!isPlainObject(args.props))throw new Error('props 必须为对象');
  if(args.props&&hasOwn(args.props,'src'))throw new Error('不允许传入 src');
  const blocks=working.blocks;
  let asset=null;
  const consider=(obj)=>{
    if(!obj||typeof obj!=='object')return;
    const key=typeof obj.key==='string'?obj.key:'';
    const src=typeof obj.src==='string'?obj.src:'';
    if(obj.id===assetId||(key&&key===assetId)){
      if(asset){
        if(asset.key!==key||asset.src!==src)throw new Error('资源 ID 不唯一: '+assetId);
        return;
      }
      asset={key,src,original:obj};
    }
  };
  for(const b of blocks){
    if(!b)continue;
    if(b.type==='image')consider(b);
    if(b.type==='gallery'&&Array.isArray(b.items))for(const it of b.items)consider(it);
  }
  if(!asset)throw new Error('未找到引用资源: '+assetId);
  let key='';
  let src='';
  if(asset.key){
    if(isExternalRef(asset.key))throw new Error('不允许外链资源');
    key=asset.key;
  }else if(asset.src){
    if(isExternalRef(asset.src))throw new Error('不允许外链资源');
    src=asset.src;
  }else throw new Error('资源缺少有效引用');
  const applied=(target)=>{
    for(const k of ['name','natW','natH','page','pdf','text','hash']){
      if(hasOwn(asset.original,k)&&!hasOwn(args.props||{},k))target[k]=asset.original[k];
    }
    if(key){target.key=key;delete target.src;}
    else {target.src=src;delete target.key;}
    return target;
  };
  if(args.groupId!==undefined){
    const di=findBlockIndex(blocks,args.groupId,'insert_image');
    const g=blocks[di];
    if(g.type!=='gallery'||!Array.isArray(g.items))throw new Error('目标不是图集');
    const idx=args.index===undefined?g.items.length:safeInt(args.index,'index');
    if(idx<0||idx>g.items.length)throw new Error('索引超出图集范围');
    const used=new Set(blocks.map(b=>b.id));
    for(const b of blocks)if(b&&b.type==='gallery'&&Array.isArray(b.items))for(const it of b.items)if(it&&it.id)used.add(it.id);
    const clean=args.props===undefined?{}:validateBlockProps('image',args.props);
    const item=applied({...clean,id:nextId(used)});
    g.items.splice(idx,0,item);
    return {id:item.id};
  }
  const {position}=componentInfo('image');
  const idx=insertionIndex(blocks,position,args.index);
  const used=new Set(blocks.map(b=>b.id));
  const block=applied(makeBlock('image',args.props,used));
  blocks.splice(idx,0,block);
  return {id:block.id};
}

function resolveRichTarget(working,args,label,allowDefaultField=false){
  const i=findBlockIndex(working.blocks,args.id,label);
  const b=working.blocks[i];
  if(b.type==='code')throw new Error('代码块不支持富文本样式编辑');
  let field=args.field;
  if((field===undefined||field===null)&&allowDefaultField&&hasOwn(DEFAULT_RICH_FIELDS,b.type))field=DEFAULT_RICH_FIELDS[b.type];
  if(typeof field!=='string'||!field)throw new Error('field 无效');
  if(b.type==='list'&&field==='items'){
    if(!Array.isArray(b.items))throw new Error('列表项无效');
    const idx=safeInt(args.itemIndex,'itemIndex');
    if(idx<0||idx>=b.items.length)throw new Error('itemIndex 超出列表范围');
    return {
      block:b,field,itemIndex:idx,
      get:()=>String(b.items[idx]??''),
      set:html=>{b.items[idx]=html;}
    };
  }
  if(args.itemIndex!==undefined)throw new Error('仅 list.items 支持 itemIndex');
  const props=getComponentSchema(b.type).schema.properties;
  if(!RICH_KEYS.has(field)||!hasOwn(props,field)||!hasOwn(b,field)){
    throw new Error(`组件 ${b.type} 的字段 ${field} 不支持富文本编辑`);
  }
  return {
    block:b,field,
    get:()=>String(b[field]??''),
    set:html=>{b[field]=html;}
  };
}

function editTextRange(working,args){
  checkKeys(args,['id','field','itemIndex','find','occurrence','start','end','replace','style','preserveStyle'],['id'],'edit_text_range');
  const target=resolveRichTarget(working,args,'edit_text_range',true);
  const miss=msg=>{
    const plain=richToPlain(target.get()).replace(/\s+/g,' ').trim();
    const preview=plain?(plain.length>80?plain.slice(0,80)+'…':plain):'（空）';
    const head=/未找到/.test(msg)?msg:`未找到匹配片段：${msg}`;
    return new Error(`${head}。当前字段纯文本前 80 字预览：“${preview}”。提示：find 按纯文本匹配，不含富文本标记；整段改写可用 update_block`);
  };
  let patched;
  try{
    patched=patchRichHtml(target.get(),args);
  }catch(err){
    const msg=err&&err.message?String(err.message):String(err||'');
    if(typeof args.find==='string'&&/(未找到|未匹配|找不到|无匹配|不存在|未在.*找到)/.test(msg))throw miss(msg);
    throw err;
  }
  if(typeof args.find==='string'&&patched&&patched.matchedCount===0)throw miss('未找到匹配片段');
  target.set(patched.html);
  return {
    id:target.block.id,
    field:target.field,
    ...(target.itemIndex!==undefined?{itemIndex:target.itemIndex}:{}),
    matchedCount:patched.matchedCount
  };
}

function setRichRuns(working,args){
  checkKeys(args,['id','field','itemIndex','runs'],['id','field','runs'],'set_rich_runs');
  const target=resolveRichTarget(working,args,'set_rich_runs');
  const clean=validateRichRuns(args.runs);
  const markup=richToMarkup(serializeRichRuns(clean));
  const props=target.field==='items'?{items:[markup]}:{[target.field]:markup};
  const valid=validateBlockProps(target.block.type,props);
  target.set(target.field==='items'?valid.items[0]:valid[target.field]);
  return {
    id:target.block.id,
    field:target.field,
    ...(target.itemIndex!==undefined?{itemIndex:target.itemIndex}:{}),
    runCount:clean.length
  };
}

function updateMeta(working,args){
  checkKeys(args,META_KEYS,[],'update_meta');
  const keys=Object.keys(args);
  if(!keys.length)throw new Error('update_meta 至少需要一个字段');
  for(const k of keys){
    const v=args[k];
    if(typeof v!=='string'||v.length>4000)throw new Error(k+' 必须为不超过 4000 字的字符串');
    if(/<\/?[a-z!/][^>]*>/i.test(v))throw new Error('meta 不允许 HTML');
  }
  if(!isPlainObject(working.meta))working.meta={};
  for(const k of keys)working.meta[k]=args[k];
  return {fields:keys.slice()};
}

function duplicateBlock(working,args){
  checkKeys(args,['id','index'],['id'],'duplicate_block');
  if(typeof args.id!=='string'||!args.id)throw new Error('duplicate_block 缺少有效 id');
  const srcIdx=working.blocks.findIndex(b=>b&&b.id===args.id);
  if(srcIdx<0)throw new Error('未找到组件: '+args.id);
  const src=working.blocks[srcIdx];
  const info=componentInfo(src.type);
  if(info.position==='first'||info.position==='last')throw new Error('品牌页眉或页脚组件不可复制');
  const used=new Set();
  for(const b of working.blocks){
    if(b?.id)used.add(b.id);
    if(Array.isArray(b?.items))for(const it of b.items)if(it?.id)used.add(it.id);
  }
  const copy=structuredClone(src);
  copy.id=nextId(used);
  used.add(copy.id);
  delete copy.role; // 避免与模板唯一角色（如 intro/questions）冲突
  if(Array.isArray(copy.items)){
    for(const it of copy.items){
      if(it&&typeof it==='object'){
        it.id=nextId(used);
        used.add(it.id);
      }
    }
  }
  const hasHeader=working.blocks[0]?.type==='header';
  const hasFooter=working.blocks.at(-1)?.type==='footer';
  const minIdx=hasHeader?1:0;
  const maxIdx=hasFooter?working.blocks.length-1:working.blocks.length;
  let targetIdx=args.index===undefined?srcIdx+1:safeInt(args.index,'index');
  targetIdx=Math.max(minIdx,Math.min(maxIdx,targetIdx));
  working.blocks.splice(targetIdx,0,copy);
  return {id:copy.id,sourceId:src.id,type:copy.type,index:targetIdx};
}

function extractBlockRichField(b){
  if(b.type==='preface'||b.type==='callout')return 'body';
  if(hasOwn(b,'text'))return 'text';
  if(hasOwn(b,'body'))return 'body';
  return 'text';
}

function convertBlock(working,args){
  checkKeys(args,['id','targetType'],['id','targetType'],'convert_block');
  if(typeof args.id!=='string'||!args.id)throw new Error('convert_block 缺少有效 id');
  if(typeof args.targetType!=='string'||!CONVERTIBLE_TYPES.has(args.targetType)){
    throw new Error('仅支持在文本类组件间转换（p/h1/h2/callout/quote/preface/caption）');
  }
  const idx=working.blocks.findIndex(b=>b&&b.id===args.id);
  if(idx<0)throw new Error('未找到组件: '+args.id);
  const old=working.blocks[idx];
  if(!CONVERTIBLE_TYPES.has(old.type)){
    throw new Error(`组件 ${old.type} 不是文本类组件，不可直接转换`);
  }
  if(old.type===args.targetType)return {id:old.id,fromType:old.type,targetType:args.targetType,unchanged:true};
  const fresh=structuredClone(newBlock(args.targetType));
  fresh.id=old.id;
  if(old.role)fresh.role=old.role;
  if(old.hidden)fresh.hidden=true;
  const srcKey=extractBlockRichField(old);
  const dstKey=extractBlockRichField(fresh);
  if(typeof old[srcKey]==='string')fresh[dstKey]=old[srcKey];
  if(old.title&&hasOwn(fresh,'title'))fresh.title=old.title;
  working.blocks[idx]=fresh;
  return {id:fresh.id,fromType:old.type,targetType:args.targetType,index:idx};
}

function hasPlainText(v){
  return typeof v==='string'&&richToPlain(v).trim()!=='';
}

function downloadValueHasContent(v){
  if(v===null||v===undefined)return false;
  if(typeof v==='string')return v.trim()!=='';
  if(typeof v!=='object')return false;
  if(Array.isArray(v))return v.some(downloadValueHasContent);
  if(!isPlainObject(v))return false;
  for(const k of Object.keys(v)){
    if(DOWNLOAD_ITEM_CONFIG.has(k))continue;
    if(downloadValueHasContent(v[k]))return true;
  }
  return false;
}

function downloadsHaveContent(b){
  if(!b||b.type!=='downloads'||!Array.isArray(b.items))return false;
  return b.items.some(it=>typeof it==='string'?it.trim()!=='':isPlainObject(it)&&downloadValueHasContent(it));
}

function buildArticleFromExam(examDoc){
  const blocks=[];
  for(const source of examDoc.blocks){
    const {role,...b}=source;
    if(b.type==='downloads')continue;
    if(b.type==='header'&&b.column==='试卷分享')b.column='';
    if(role==='analysis'&&richToPlain(b.text||'').trim()===ROLES.analysis)continue;
    if(TEMPLATE_ROLES.has(role)&&!['text','body','title','intro','note','caption'].some(k=>hasPlainText(b[k])))continue;
    blocks.push(b);
  }
  return {...examDoc,exam:false,blocks};
}

function convertToArticle(working,args){
  checkKeys(args,[],[],'convert_to_article');
  if(working.exam!==true)throw new Error('仅支持将试卷模板转为自由图文');
  if(Array.isArray(working.pdfs)&&working.pdfs.length)throw new Error('试卷仍含 PDF 附件，无法转为自由图文');
  const link=typeof working.link==='string'?working.link.trim():'';
  const code=typeof working.code==='string'?working.code.trim():'';
  if(link||code)throw new Error('请先移除下载链接和提取码，再转为自由图文');
  for(const b of working.blocks){
    if(!b||typeof b!=='object')continue;
    if(b.type==='image'||(b.type==='gallery'&&Array.isArray(b.items)&&b.items.length)){
      throw new Error('文章仍含图片或试卷图页，无法转为自由图文');
    }
    if(b.type==='downloads'){
      const defaultCard=newBlock('downloads');
      if(['title','intro','tip'].some(k=>hasPlainText(b[k])&&b[k]!==defaultCard[k]))throw new Error('请先保留下载卡自定义内容');
    }
    if(downloadsHaveContent(b))throw new Error('下载卡仍含资料内容，无法转为自由图文');
  }
  const next=buildArticleFromExam(working);
  const removed=working.blocks.length-next.blocks.length;
  working.exam=false;
  working.blocks=next.blocks;
  return {doc:working,result:{exam:false,kept:working.blocks.length,removed}};
}

function updateDownloadCard(working,args){
  checkKeys(args,['link','code','clear'],[],'update_download_card');
  if(args.clear===true){
    working.link='';
    working.code='';
    working.links=[];
    const card=working.blocks.find(b=>b&&b.role==='download');if(card)card.hidden=true;
    return {cleared:true,link:'',code:''};
  }
  if(args.link===undefined&&args.code===undefined){
    throw new Error('update_download_card 需提供 link、code 或 clear');
  }
  if(args.link!==undefined){
    if(typeof args.link!=='string')throw new Error('link 必须是字符串');
    const trimmed=args.link.trim();
    if(trimmed){
      let u;
      try{u=new URL(trimmed);}catch{throw new Error('下载链接格式无效，须为完整 HTTPS 地址');}
      if(u.protocol!=='https:'||u.username||u.password)throw new Error('下载链接必须为不含凭据的 HTTPS 地址');
      working.link=u.href;
    }else{
      working.link='';
    }
  }
  if(args.code!==undefined){
    if(typeof args.code!=='string'||args.code.length>40)throw new Error('提取码必须为不超过 40 字的字符串');
    if(/<\/?[a-z!/][^>]*>/i.test(args.code))throw new Error('提取码不允许包含 HTML');
    working.code=args.code.trim();
  }
  let card=working.blocks.find(b=>b&&b.role==='download');
  if(Array.isArray(working.links)&&working.links.length){
    if(!working.link)working.links=[]
    else working.links=[{...working.links[0],url:working.link,code:working.code},...working.links.slice(1)]
  }
  if(working.link){
    if(card){
      card.hidden=false;
    }else{
      card=structuredClone(newBlock('downloads'));
      card.role='download';
      const footerIdx=working.blocks.findIndex(b=>b&&b.type==='footer');
      working.blocks.splice(footerIdx<0?working.blocks.length:footerIdx,0,card);
    }
  }else if(card)card.hidden=true;
  return {link:working.link||'',code:working.code||'',cardId:card?.id||''};
}

function setDownloadLinks(working,args){
  checkKeys(args,['links'],['links'],'set_download_links')
  if(!Array.isArray(args.links)||args.links.length>20)throw new Error('links 必须是最多 20 项的数组')
  const links=args.links.map((raw,index)=>{
    checkKeys(raw,['id','name','url','code','term','files','createdAt'],['name','url','files'],'下载项')
    if(typeof raw.name!=='string'||raw.name.length>150)throw new Error('下载项名称无效')
    if(typeof raw.url!=='string'||raw.url.length>2048)throw new Error('下载链接格式无效')
    let url
    try{url=new URL(raw.url)}catch{throw new Error('下载链接必须为完整 HTTPS 地址')}
    if(url.protocol!=='https:'||url.username||url.password)throw new Error('下载链接必须为不含凭据的 HTTPS 地址')
    const code=raw.code===undefined?'':raw.code
    if(typeof code!=='string'||code.length>40||/<\/?[a-z!/][^>]*>/i.test(code))throw new Error('提取码无效')
    const term=raw.term===undefined?0:raw.term
    safeInt(term,'有效期');if(term<0||term>3650)throw new Error('有效期无效')
    if(!Array.isArray(raw.files)||!raw.files.length||raw.files.length>20)throw new Error('下载项文件清单无效')
    const files=raw.files.map(file=>{
      checkKeys(file,['name','size','fileId'],['fileId'],'下载文件')
      if(typeof file.fileId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(file.fileId))throw new Error('下载文件 fileId 无效')
      if(file.name!==undefined&&(typeof file.name!=='string'||file.name.length>150))throw new Error('下载文件名无效')
      if(file.size!==undefined){safeInt(file.size,'文件大小');if(file.size<0)throw new Error('文件大小无效')}
      return {...(file.name!==undefined?{name:file.name}:{}),...(file.size!==undefined?{size:file.size}:{}),fileId:file.fileId}
    })
    if(raw.id!==undefined&&(typeof raw.id!=='string'||!/^[\w:-]{1,80}$/.test(raw.id)))throw new Error('下载项 id 无效')
    if(raw.createdAt!==undefined)safeInt(raw.createdAt,'createdAt')
    return {id:raw.id||'dl'+(index+1),name:raw.name,url:url.href,code:code.trim(),term,files,
      ...(raw.createdAt!==undefined?{createdAt:raw.createdAt}:{})}
  })
  working.links=links
  if(!links.length){
    working.link='';working.code=''
    const card=working.blocks.find(b=>b&&b.role==='download');if(card)card.hidden=true
    return {links:[],link:'',code:'',cardId:card?.id||''}
  }
  const result=updateDownloadCard(working,{link:links[0].url,code:links[0].code})
  return {...result,links}
}

function validateDoc(doc){
  if(!isPlainObject(doc))throw new Error('文档结构无效');
  if(!isPlainObject(doc.meta))throw new Error('文档 meta 无效');
  if(!Array.isArray(doc.blocks))throw new Error('文档 blocks 无效');
  if(!Array.isArray(doc.pdfs))throw new Error('文档 pdfs 无效');
  if(doc.link!==undefined&&typeof doc.link!=='string')throw new Error('文档 link 无效');
  if(doc.code!==undefined&&typeof doc.code!=='string')throw new Error('文档 code 无效');
  if(doc.exam!==undefined&&typeof doc.exam!=='boolean')throw new Error('文档 exam 无效');
  if(doc.settings!==undefined&&!isPlainObject(doc.settings))throw new Error('文档 settings 无效');
  const ids=new Set();
  for(const b of doc.blocks){
    if(!isPlainObject(b))throw new Error('模块结构无效');
    if(typeof b.id!=='string'||!b.id)throw new Error('模块 ID 无效');
    if(ids.has(b.id))throw new Error('模块 ID 重复: '+b.id);
    ids.add(b.id);
    if(!Object.hasOwn(BLOCK_DEFS,b.type))throw new Error('未知组件类型');
  }
  assertSafe(doc,false);
  return doc;
}

function localEdit(working,args,source){
  if(source!=='manual')throw new Error('local_edit 仅限 manual 来源');
  checkKeys(args,['apply'],['apply'],'local_edit');
  if(typeof args.apply!=='function')throw new Error('apply 必须为函数');
  const returned=args.apply(working);
  const out=returned===undefined?working:returned;
  validateDoc(out);
  let cloned;
  try{cloned=out===working?working:structuredClone(out);}catch(e){throw new Error('文档结构无效');}
  return {doc:cloned,result:{}};
}

function runCommand(working,name,args,source){
  if(!isPlainObject(args))throw new Error('参数必须为对象');
  assertSafe(args,name==='local_edit');
  switch(name){
    case 'insert_block':return {doc:working,result:insertBlock(working,args)};
    case 'update_block':return {doc:working,result:updateBlock(working,args)};
    case 'move_block':return {doc:working,result:moveBlock(working,args)};
    case 'delete_block':return {doc:working,result:deleteBlock(working,args)};
    case 'duplicate_block':return {doc:working,result:duplicateBlock(working,args)};
    case 'convert_block':return {doc:working,result:convertBlock(working,args)};
    case 'convert_to_article':return convertToArticle(working,args);
    case 'update_download_card':return {doc:working,result:updateDownloadCard(working,args)};
    case 'set_download_links':return {doc:working,result:setDownloadLinks(working,args)};
    case 'move_page':return {doc:working,result:movePage(working,args)};
    case 'insert_image':return {doc:working,result:insertImage(working,args)};
    case 'update_meta':return {doc:working,result:updateMeta(working,args)};
    case 'edit_text_range':return {doc:working,result:editTextRange(working,args)};
    case 'set_rich_runs':return {doc:working,result:setRichRuns(working,args)};
    case 'batch_edit':{
      checkKeys(args,['edits'],['edits'],'batch_edit');
      if(!Array.isArray(args.edits))throw new Error('edits 必须为数组');
      if(args.edits.length<1)throw new Error('edits 不能为空');
      if(args.edits.length>80)throw new Error('批量编辑最多 80 条');
      const results=[];
      for(const edit of args.edits){
        if(!isPlainObject(edit))throw new Error('批量编辑项必须为对象');
        checkKeys(edit,['name','args'],['name','args'],'batch_edit edit');
        const n=edit.name;
        if(typeof n!=='string'||!COMMANDS.has(n))throw new Error('未知命令: '+String(n));
        if(n==='batch_edit')throw new Error('禁止嵌套 batch_edit');
        if(n==='local_edit')throw new Error('batch 中禁止 local_edit');
        if(!isPlainObject(edit.args))throw new Error('批量编辑 args 必须为对象');
        const out=runCommand(working,n,edit.args,source);
        results.push(out.result);
      }
      return {doc:working,result:{results}};
    }
    case 'local_edit':return localEdit(working,args,source);
    default:throw new Error('未知命令: '+String(name));
  }
}

export function transact(doc,name,args,{version,expectedVersion,canWrite,source='agent'}={}){
  if(version<0||!Number.isSafeInteger(version)||!Number.isSafeInteger(expectedVersion)||version!==expectedVersion){
    throw new Error('版本不一致');
  }
  let allowed=false;
  try{
    allowed=typeof canWrite==='function'?canWrite(name,args,source)===true:canWrite===true;
  }catch(e){allowed=false;}
  if(!allowed)throw new Error('没有写入权限');
  if(source!=='agent'&&source!=='manual')throw new Error('非法来源');
  if(typeof name!=='string'||!COMMANDS.has(name))throw new Error('未知命令: '+String(name));
  if(name==='local_edit'&&source!=='manual')throw new Error('local_edit 仅限 manual 来源');
  if(!doc||typeof doc!=='object'||Array.isArray(doc)||!Array.isArray(doc.blocks))throw new Error('文档无效');
  if(args!==undefined&&!isPlainObject(args))throw new Error('参数必须为对象');
  const working=structuredClone(doc);
  const out=runCommand(working,name,args===undefined?{}:args,source);
  return {doc:out.doc,result:out.result};
}

function stripBase64(s){
  return String(s)
    .replace(/data:[^;,\s"']*;base64,[A-Za-z0-9+/=\s]+/gi,'[base64]')
    .replace(/[A-Za-z0-9+/]{80,}={0,2}/g,'[base64]');
}
function compact(v,max=60){
  let s;
  if(typeof v==='string')s=v;
  else {
    try{s=JSON.stringify(v);}catch(e){s=String(v);}
  }
  s=stripBase64(s==null?'':s).replace(/\s+/g,' ').trim();
  return s.length>max?s.slice(0,max-1)+'…':s;
}
function plainText(v){
  return stripBase64(String(v==null?'':v))
    .replace(/<br\s*\/?>/gi,' ')
    .replace(/<[^>]*>/g,'')
    .replace(/&nbsp;/g,' ').replace(/&gt;/g,'>').replace(/&lt;/g,'<').replace(/&amp;/g,'&')
    .replace(/\s+/g,' ')
    .trim();
}
function fmtField(k,v){
  if(v===undefined||v===null||v==='')return '';
  if(CONTENT_KEYS.has(k))return plainText(v);
  return stripBase64(typeof v==='object'?JSON.stringify(v):String(v));
}
function snapBlock(b,useMarkup=false){
  const parts=b.hidden?['已隐藏']:[];
  if(b.type==='gallery'){
    const pages=b.items.map(it=>it.page??it.id);
    parts.push(pages.length+' 张',b.cols+' 列','宽 '+b.w+'%','间距 '+b.gap,pages.join('、'));
  }
  // 仅展示组件可编辑字段。附件键、下载口令和 PDF 识别文字不能随 Diff 发给模型。
  const fields=getComponentSchema(b.type).schema.properties;
  for(const k of Object.keys(fields)){
    if(k==='hidden'||(b.type==='gallery'&&['cols','w','gap'].includes(k)))continue;
    let f;
    if(useMarkup&&b.type!=='code'&&RICH_KEYS.has(k)&&typeof b[k]==='string'){
      f=stripBase64(richToMarkup(b[k])).trim();
    }else if(useMarkup&&b.type==='list'&&k==='items'&&Array.isArray(b[k])){
      f=stripBase64(JSON.stringify(b[k].map(it=>richToMarkup(it))));
    }else{
      f=fmtField(k,b[k]);
    }
    if(f!=='')parts.push(CONTENT_KEYS.has(k)?f:k+'='+f);
  }
  return parts.join(' · ')||labelOf(b);
}
function labelOf(b){
  if(b&&b.role&&ROLES[b.role])return ROLES[b.role];
  if(b&&['p','h1','h2'].includes(b.type)){
    const t=compact(plainText(b.text),20);
    if(t)return t;
  }
  return (b&&(getComponentSchema(b.type).label))||'模块';
}
function docTextLines(doc){
  const out=[doc.meta?.title,doc.meta?.digest].filter(Boolean);
  for(const b of Array.isArray(doc?.blocks)?doc.blocks:[]){
    if(!b||typeof b!=='object')continue;
    for(const k of CONTENT_KEYS){
      if(typeof b[k]!=='string')continue;
      const t=plainText(richToPlain(b[k]));
      if(t)out.push(t);
    }
  }
  return out;
}
export function diffDocuments(before,after){
  const out=[];
  const bDoc=before&&typeof before==='object'?before:{};
  const aDoc=after&&typeof after==='object'?after:{};
  if(Boolean(bDoc.exam)!==Boolean(aDoc.exam)){
    const bLines=docTextLines(bDoc),aLines=docTextLines(aDoc);
    const bSet=new Set(bLines),aSet=new Set(aLines);
    const removed=[...bSet].filter(t=>!aSet.has(t));
    const added=[...aSet].filter(t=>!bSet.has(t));
    const kept=[...aSet].filter(t=>bSet.has(t));
    const summary=arr=>arr.length?compact(arr.join(' / '),160):'无';
    const kind=d=>d.exam?'试卷分享':'自由图文';
    return [{
      id:'doc:kind',kind:'meta',label:'图文类型',
      before:`${kind(bDoc)} · 保留文本：${summary(kept)}${removed.length?` · 清理/移除：${summary(removed)}`:''}`,
      after:`${kind(aDoc)} · 保留文本：${summary(kept)}${added.length?` · 新增文本：${summary(added)}`:''}`
    }];
  }
  const bm=isPlainObject(bDoc.meta)?bDoc.meta:{};
  const am=isPlainObject(aDoc.meta)?aDoc.meta:{};
  const metaLabels={title:'标题',author:'作者',digest:'摘要'};
  for(const k of META_KEYS){
    if(bm[k]!==am[k]){
      out.push({id:`meta:${k}`,kind:'meta',label:metaLabels[k]||k,before:fmtField(k,bm[k]),after:fmtField(k,am[k])});
    }
  }
  const bLinks=Array.isArray(bDoc.links)?bDoc.links:[],aLinks=Array.isArray(aDoc.links)?aDoc.links:[];
  const linksChanged=JSON.stringify(bLinks)!==JSON.stringify(aLinks);
  if(linksChanged){
    out.push({id:'doc:links',kind:'meta',label:'下载项列表',before:JSON.stringify(bLinks),after:JSON.stringify(aLinks)});
  }else{
    if((bDoc.link||'')!==(aDoc.link||'')){
      out.push({id:'doc:link',kind:'meta',label:'下载链接',before:bDoc.link||'',after:aDoc.link||''});
    }
    if((bDoc.code||'')!==(aDoc.code||'')){
      out.push({id:'doc:code',kind:'meta',label:'提取码',before:bDoc.code||'',after:aDoc.code||''});
    }
  }
  const bList=Array.isArray(bDoc.blocks)?bDoc.blocks:[];
  const aList=Array.isArray(aDoc.blocks)?aDoc.blocks:[];
  const bMap=new Map(),aMap=new Map();
  for(const b of bList){
    if(b&&typeof b.id==='string'&&!bMap.has(b.id))bMap.set(b.id,b);
  }
  for(const b of aList){
    if(b&&typeof b.id==='string'&&!aMap.has(b.id))aMap.set(b.id,b);
  }
  for(const b of aList){
    if(!b||typeof b.id!=='string')continue;
    if(!bMap.has(b.id))out.push({id:b.id,kind:'added',label:labelOf(b),before:'',after:snapBlock(b)});
  }
  for(const b of bList){
    if(!b||typeof b.id!=='string')continue;
    if(!aMap.has(b.id))out.push({id:b.id,kind:'removed',label:labelOf(b),before:snapBlock(b),after:''});
  }
  const commonBefore=bList.filter(b=>b&&typeof b.id==='string'&&aMap.has(b.id)).map(b=>b.id);
  const commonAfter=aList.filter(b=>b&&typeof b.id==='string'&&bMap.has(b.id)).map(b=>b.id);
  const posBefore=new Map(commonBefore.map((id,i)=>[id,i]));
  const posAfter=new Map(commonAfter.map((id,i)=>[id,i]));
  for(const b of aList){
    if(!b||typeof b.id!=='string'||!bMap.has(b.id))continue;
    const old=bMap.get(b.id);
    const changed=JSON.stringify(old)!==JSON.stringify(b);
    const pb=posBefore.get(b.id),pa=posAfter.get(b.id);
    const moved=pb!==pa;
    if(!changed&&!moved)continue;
    const label=labelOf(b);
    if(changed&&moved){
      let sb=snapBlock(old),sa=snapBlock(b);
      if(sb===sa){sb=snapBlock(old,true);sa=snapBlock(b,true);}
      out.push({id:b.id,kind:'updated',label,before:`第${pb+1}位 ${sb}`,after:`第${pa+1}位 ${sa}`});
    }else if(moved){
      out.push({id:b.id,kind:'moved',label,before:`第${pb+1}位`,after:`第${pa+1}位`});
    }else{
      let sb=snapBlock(old),sa=snapBlock(b);
      if(sb===sa){sb=snapBlock(old,true);sa=snapBlock(b,true);}
      out.push({id:b.id,kind:'updated',label,before:sb,after:sa});
    }
  }
  return out;
}

/* 从提案 (base -> staged) 中按选中的 diff ID 集合局部合入，同时保留其他未选改动的原貌 */
export function mergeSelectedChanges(base,staged,selectedIds){
  const pick=selectedIds instanceof Set?selectedIds:new Set(selectedIds||[]);
  if(base&&staged&&Boolean(base.exam)!==Boolean(staged.exam)){
    return pick.has('doc:kind')?structuredClone(staged):structuredClone(base);
  }
  const allDiffs=diffDocuments(base,staged);
  if(allDiffs.length&&allDiffs.every(d=>pick.has(d.id)))return structuredClone(staged);
  const out=structuredClone(base);
  for(const k of META_KEYS){
    if(pick.has('meta:'+k))out.meta[k]=staged.meta[k];
  }
  if(pick.has('doc:link'))out.link=staged.link;
  if(pick.has('doc:code'))out.code=staged.code;
  if(pick.has('doc:links')){
    out.links=structuredClone(Array.isArray(staged.links)?staged.links:[]);
    out.link=staged.link;out.code=staged.code;
  }
  const baseMap=new Map(base.blocks.map(b=>[b.id,b]));
  const stagedMap=new Map(staged.blocks.map(b=>[b.id,b]));
  const baseIdx=new Map(base.blocks.map((b,i)=>[b.id,i]));
  const stagedIdx=new Map(staged.blocks.map((b,i)=>[b.id,i]));
  const movedIds=new Set(allDiffs.filter(d=>pick.has(d.id)&&baseIdx.has(d.id)&&stagedIdx.has(d.id)&&baseIdx.get(d.id)!==stagedIdx.get(d.id)).map(d=>d.id));
  const nextBlocks=[];
  for(const bb of base.blocks){
    if(!stagedMap.has(bb.id)){
      if(!pick.has(bb.id))nextBlocks.push(structuredClone(bb));
    }else{
      nextBlocks.push(structuredClone(pick.has(bb.id)?stagedMap.get(bb.id):bb));
    }
  }
  for(const sb of staged.blocks){
    if(!baseMap.has(sb.id)&&pick.has(sb.id)){
      const footerIdx=nextBlocks.findIndex(x=>x.type==='footer');
      nextBlocks.splice(footerIdx<0?nextBlocks.length:footerIdx,0,structuredClone(sb));
    }
  }
  if(movedIds.size){
    for(const sb of staged.blocks){
      if(!movedIds.has(sb.id))continue;
      const from=nextBlocks.findIndex(b=>b.id===sb.id);
      if(from<0)continue;
      const [block]=nextBlocks.splice(from,1);
      const target=Math.min(stagedIdx.get(sb.id),nextBlocks.length);
      nextBlocks.splice(target,0,block);
    }
  }
  out.blocks=nextBlocks;
  if(Array.isArray(staged.pdfs)&&staged.pdfs.length>(base.pdfs||[]).length){
    const usedPdfs=new Set(out.blocks.flatMap(b=>b.type==='gallery'?b.items.map(it=>it.pdf).filter(Boolean):[]));
    const existingKeys=new Set((out.pdfs||[]).map(p=>p.key));
    for(const p of staged.pdfs){
      if(!existingKeys.has(p.key)&&usedPdfs.has(p.key))out.pdfs.push(structuredClone(p));
    }
  }
  return out;
}

/* 局部撤销：在 currentDoc 上仅将指定 ID 集合恢复为 base 中的状态，不影响用户对其他块的后续修改 */
export function revertSelectedChanges(current,base,revertIds){
  const ids=revertIds instanceof Set?new Set(revertIds):new Set(revertIds||[]);
  if(ids.has('doc:kind')){
    if(Boolean(base?.exam)!==Boolean(current?.exam)){
      if(base?.exam!==true||current?.exam!==false)throw new Error('不能跨版本局部撤回图文类型变更');
      const expected=buildArticleFromExam(base);
      if(JSON.stringify(current)!==JSON.stringify(expected)){
        throw new Error('文档在转换后已发生变化，拒绝跨版本局部撤回图文类型变更');
      }
      return structuredClone(base);
    }
    ids.delete('doc:kind');
  }
  const out=structuredClone(current);
  for(const k of META_KEYS){
    if(ids.has('meta:'+k))out.meta[k]=base.meta[k];
  }
  if(ids.has('doc:link'))out.link=base.link;
  if(ids.has('doc:code'))out.code=base.code;
  if(ids.has('doc:links')){
    out.links=structuredClone(Array.isArray(base.links)?base.links:[]);
    out.link=base.link;out.code=base.code;
  }
  const baseIdx=new Map(base.blocks.map((b,i)=>[b.id,i]));
  const curBlocks=out.blocks;
  const nextBlocks=curBlocks.filter(cb=>!ids.has(cb.id));
  for(let i=0;i<base.blocks.length;i++){
    const bb=base.blocks[i];
    if(!ids.has(bb.id))continue;
    const region=blockPosition(bb);
    if(region==='first'){nextBlocks.unshift(structuredClone(bb));continue;}
    if(region==='last'){nextBlocks.push(structuredClone(bb));continue;}
    let prevIdx=-1,nextIdx=-1;
    for(let k=0;k<nextBlocks.length;k++){
      const bi=baseIdx.get(nextBlocks[k].id);
      if(bi===undefined)continue;
      if(bi<i){if(k>prevIdx)prevIdx=k;}
      else if(bi>i&&(nextIdx<0||k<nextIdx))nextIdx=k;
    }
    const low=prevIdx+1;
    const high=nextIdx<0?nextBlocks.length:nextIdx;
    let pref=low;
    const ci=curBlocks.findIndex(cb=>cb.id===bb.id);
    if(ci>=0){
      const prevU=curBlocks.slice(0,ci).reverse().find(cb=>!ids.has(cb.id));
      const nextU=curBlocks.slice(ci+1).find(cb=>!ids.has(cb.id));
      if(nextU){
        const k=nextBlocks.findIndex(x=>x.id===nextU.id);
        if(k>=0)pref=k;
      }else if(prevU){
        const k=nextBlocks.findIndex(x=>x.id===prevU.id);
        if(k>=0)pref=k+1;
      }else pref=nextBlocks.length;
    }
    const at=low<=high?Math.min(Math.max(pref,low),high):low;
    nextBlocks.splice(at,0,structuredClone(bb));
  }
  out.blocks=nextBlocks;
  return out;
}
