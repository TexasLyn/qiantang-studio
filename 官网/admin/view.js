import {checkSummary} from './check-panel.js'
import {roles,role,pages,label,srcOf,assemble,media} from './model.js'
import {normalizeLinks} from './netdisk.js'
export const btn=(a,text='',ic='',cls='',val='')=>`<button data-a="${a}" class="${cls}" data-v="${esc(val)}">${ic?icon(ic):''}${esc(text)}</button>`
const tool=(a,title,ic)=>`<button data-a="${a}" title="${title}" aria-label="${title}">${icon(ic,17)}</button>`
export function toolbar(){
  return tool('undo','撤销 ⌘Z','undo')+tool('redo','重做 ⌘⇧Z','redo')+'<i></i>'+btn('insert','插入','plus')+btn('convert','样式','heading')+'<i></i>'+
    [['bold','加粗','bold'],['italic','斜体','italic'],['underline','下划线','underline'],['subscript','下标','sub'],['superscript','上标','sup'],['removeFormat','清除格式','clear']].map(([a,t,i])=>tool(a,t,i)).join('')+
    `<button type="button" id="inkBtn" class="ink-btn" data-a="inkMenu" title="文字颜色" aria-label="文字颜色"><span class="ink-swatch" style="background:#007e6c"></span></button><input type="hidden" id="ink" value="#007e6c">`+
    `<select id="bodySizeSel" class="tb-sel" title="正文字号" aria-label="正文字号"><option value="14">14px</option><option value="15">15px</option><option value="16">16px</option><option value="17">17px</option><option value="18">18px</option></select>`+
    `<select id="bodyLhSel" class="tb-sel" title="正文行距" aria-label="正文行距"><option value="1.6">1.6倍</option><option value="1.75">1.75倍</option><option value="1.85">1.85倍</option><option value="2">2.0倍</option><option value="2.15">2.15倍</option></select>`+
    '<i></i>'+tool('import','导入文件','upload')+tool('focus','专注编辑','focus')
}
export const field=(obj,k,hint,cls='',plain=false)=>`<div class="field ${cls}" contenteditable="${plain?'plaintext-only':'true'}" data-field="${k}" role="textbox" aria-label="${hint}" data-empty="${hint}" spellcheck="false">${plain?esc(obj[k]):sanitizeRich(obj[k])}</div>`
export function body(b,doc){
  const rich=(k,t,cls='')=>field(b,k,t,cls),text=(k,t,cls='')=>field(b,k,t,cls,true)
  switch(b.type){
    case 'header':return `<div class="letter"><img src="/assets/brand/logo-lockup@2x.png" alt="钱塘化韵">${text('column','填写栏目','column')}</div>`
    case 'footer':return `<div class="note foot"><img src="/assets/brand/logo-lockup@2x.png" width="134" alt="">${rich('intro','项目介绍')}${rich('cta','关注引导')}${b.showGroups?text('teacherGroup','教师 QQ 群')+text('studentGroup','学生 QQ 群'):''}${rich('copyright','版权说明')}</div>`
    case 'preface':case 'conclusion':return `<div class="note">${text('label','栏目','kicker')}${b.title?rich('title','小标题','h2'):''}${rich('body','写一句考试背景，或让 AI 根据试卷生成…')}</div>`
    case 'callout':case 'card':return `<div class="note">${text('tag','标签','kicker')}${rich('title','卡片标题','h2')}${rich('body','填写说明')}</div>`
    case 'quote':return `<blockquote>${rich('body','引用内容')}${text('source','来源','small')}</blockquote>`
    case 'gallery':return `<div class="row"><b>${label(b)}</b><small>${b.items.length} 页</small><span class="space"></span>${btn('pictureStyle',(b.cols||1)+' 列 · '+(b.w||100)+'%','','quiet',b.id)}${btn('addPages','添加','plus','quiet',b.id)}</div>
      <div class="strip">${b.items.map((it,i)=>thumbnail(it,i)).join('')||btn('addPages','导入'+label(b)+' PDF 或图片','upload','empty',b.id)}</div>`
    case 'downloads':{
      if(!b.role)return btn('legacyLink','编辑下载信息','link')
      const dl=normalizeLinks(doc)
      return btn('link',dl.length?(dl.length>1?dl.length+' 条下载链接 · '+dl[0].url:'下载链接　'+dl[0].url):'添加下载链接与二维码','qr','empty')
    }
    case 'divider':return '<hr>'
    case 'image':return btn('pictureStyle','图片格式 · '+b.w+'%','','quiet',b.id)+`<img class="inlinePic" src="${esc(srcOf(b))}" alt="">${text('caption','图片说明','small')}`
    case 'list':return b.items.map((it,i)=>`<div class="row">${b.ordered?i+1+'.':'•'}${field({['items.'+i]:it},'items.'+i,'列表内容')}</div>`).join('')+btn('listAdd','新增一项','plus','quiet')
    case 'table':return '<div class="table"><table>'+b.rows.map((r,i)=>'<tr>'+r.map((c,j)=>`<td>${field({cell:c},'cell','…','',true).replace('data-field="cell"','data-field="rows.'+i+'.'+j+'"')}</td>`).join('')+'</tr>').join('')+'</table></div>'+btn('row','加行','plus','quiet')+btn('col','加列','plus','quiet')
    case 'code':return text('text','公式或代码','code')
    case 'caption':return text('prefix','图号','small')+rich('text','图片说明','small')
    default:return (['choice','written'].includes(b.role)?'<strong>'+roles[b.role]+'</strong>':'')+rich('text',b.role==='choice'?'逐题填写考点，每题一行':b.role==='written'?'按结构、无机、原理、实验、有机归类':b.type==='p'?'在此输入正文…':'输入标题',b.type)
  }
}
export function canvas(doc){
  let n=0
  return `<div class="meta">${field(doc.meta,'title','输入文章标题','title',true)}<div class="row">${field(doc.meta,'author','作者','author',true)}<i></i>${field(doc.meta,'digest','添加摘要（选填）','digest',true)}</div></div>`+
    doc.blocks.map(b=>`<section class="block ${b.hidden?'muted':''}" data-id="${b.id}"><button class="grip" draggable="true" title="拖动排序或点击打开菜单" data-a="blockMenu" aria-label="${esc(label(b))}菜单">${icon('drag',19)}</button>
    ${b.type==='h1'&&b.numbered?'<small class="num">'+pad2(++n)+'</small>':''}${body(b,doc)}</section>`).join('')+btn('insert','添加内容','plus','empty')
}
function thumbnail(it,i){
  return `<button draggable="true" class="thumb" data-page="${esc(it.id)}" data-a="zoom" data-v="${esc(it.id)}" title="${esc(it.name)}"><img loading="lazy" src="${esc(srcOf(it))}" alt="${i+1}"><span>${i+1}</span></button>`
}
export function tree(doc,left){
  if(left==='pages')return (role(doc,'questions')&&role(doc,'answers')&&pages(doc).length?btn('batch','批量编排','gallery','full tint'):'')+doc.blocks.filter(b=>b.type==='gallery').map(b=>`<h4 data-group="${b.id}">${label(b)} · ${b.items.length} ${btn('addPages','添加','plus','quiet',b.id)}</h4><div class="grid" data-group="${b.id}">${b.items.map(thumbnail).join('')||'拖入页面'}</div>`).join('')+'<p>拖动排序或跨组移动。点击看大图，右击调整页面。</p>'+btn('import','批量导入','upload','full')
  return `<div class="draftLabel">${doc.exam?'试卷分享':'自由图文'} ${btn('new','新建','plus','quiet')}</div>`+doc.blocks.map(b=>`<button class="jump ${b.role==='choice'||b.role==='written'?'child':''}" data-a="jump" draggable="true" data-id="${b.id}" data-v="${b.id}">${icon(b.hidden?'eyeOff':TYPE_ICONS[b.type])}<span>${esc(label(b))}</span>${b.type==='gallery'?'<small>'+b.items.length+'</small>':''}</button>`).join('')+btn('insert','插入模块','plus','outlineAdd')
}
export function workflow(doc,state){
  const items=pages(doc)
  const analyzed=role(doc,'choice')?.text||role(doc,'written')?.text
  const step=(i,name,done,html)=>`<section class="step ${done?'done':''}"><h3><span>${done?icon('check',14):pad2(i)}</span>${name}</h3>${html}</section>`
  const dl=normalizeLinks(doc)
  return step(1,'导入素材',items.length,`<button class="dropzone" data-a="import">${icon('upload',24)}<b>${items.length?'继续添加素材':'选择文件或拖到这里'}</b><small>PDF 自动转图 · 支持批量图片</small></button>
    ${doc.pdfs.map(f=>`<div class="source"><a href="${media(f.key)}" download="${esc(f.name)}">${esc(f.name)}</a>${btn('removePdf','移除','','quiet',f.key)}</div>`).join('')}
    ${items.length?btn('pages','管理 '+items.length+' 页图片','gallery','full'):'<p>也可粘贴图片，导入 Word、Markdown 或旧版 JSON。</p>'}`)+
  step(2,'AI 排版与简析',analyzed,`<p>${doc.exam?'按题号梳理选择题，分类整理非选择题。':'将正文整理为带标题、列表和引用的图文。'}</p>${btn('ai','打开 AI 助手','sparkle','tint full')}`)+
  step(3,'资料下载',dl.length,`<p>${dl.length?(dl.length>1?dl.length+' 条下载链接 · '+esc(dl[0].url):esc(dl[0].url)):'粘贴蓝奏云分享文本，自动识别提取码并生成二维码。'}</p>${btn('link',dl.length?'编辑下载卡':'添加分享链接','link','full')}`)+
  step(4,'预览与分发',state.live,`<p>官网试卷库 · ${state.live?'已上架 v'+state.live:'未上架'}</p>${checkSummary(doc)}${btn('publish','发布与导出','publish','full')}`)
}
