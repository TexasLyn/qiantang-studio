import {showChecks,checkSummary} from './check-panel.js'
import {openMaterialPreview} from './materials-ui.js'
import {wizard} from './wizard.js'
import {batch} from './batch.js'
import {request,parseLink,role,srcOf,block} from './model.js'
import {ingest,imageItem,restorePage} from './import.js'
import {testAI,analyze,layout,config,discoverModels,probeAgent,rememberChoice,currentModel} from './ai.js'
import {backup,build,bundle,copyRich,uploadImages} from './delivery.js'
import {btn} from './view.js'

const dialog=$('dialog'), area=$('#dialogBody')
let task=null, epoch=0
function modal(title,html,wide=false){
  epoch++
  dialog.classList.toggle('wide',wide)
  dialog.querySelector('h2').textContent=title
  area.innerHTML=`<div class="stack">${html}</div><div role="alert" class="error"></div>`
  if(!dialog.open)dialog.showModal()
  area.scrollTop=0
}
export function closeDialog(){
  epoch++
  task?.abort()
  task=null
  dialog.close()
  area.replaceChildren()
}
dialog.addEventListener('cancel',e=>{e.preventDefault();closeDialog()})
dialog.addEventListener('click',e=>{
  const el=e.target.closest('[data-a]')
  if(!el)return
  e.stopPropagation()
  if(el.dataset.a==='close')return closeDialog()
  const action=el.run
  if(!action)return
  el.disabled=true
  const generation=epoch
  if($('.error',area))$('.error',area).textContent=''
  Promise.resolve().then(action).catch(e=>{
    if(generation===epoch)error(e)
  }).finally(()=>el.disabled=false)
})
function error(e){
  const msg=e.message==='Failed to fetch'?'连接失败，请检查网络、接口地址及跨域权限。':e.message
  if(dialog.open&&$('.error',area)){
    const notice=$('.error',area)
    notice.textContent=msg
    notice.scrollIntoView({block:'nearest'})
  }
  else alert(msg)
}
const on=(name,fn)=>{for(const el of $$('[data-a="'+name+'"]',area))el.run=()=>fn(el.dataset.v)}
const main=(a,text)=>btn(a,text,'','primary')
async function busy(title,fn,next){
  modal(title,'<p id="progress">正在处理…</p>'+btn('close','取消'))
  const ctrl=task=new AbortController()
  const update=s=>{if(task===ctrl)$('#progress').textContent=s}
  try{
    const result=await fn(update,ctrl.signal)
    if(task!==ctrl)return
    task=null
    await next(result)
  }catch(e){
    if(ctrl.signal.aborted)return
    task=null
    modal(title+' · 未完成',`<p>${esc(e.message==='Failed to fetch'?'无法连接，请检查接口地址、网络或跨域权限。':e.message)}</p>`+btn('close','返回编辑'))
  }
}
const actions=html=>'<div class="actions">'+html+'</div>'
function draftBox(api){
  const rows=api.state.drafts.map(d=>btn('openDraft',(api.id===d.id?'当前 · ':'')+(d.title||'未命名文章')+(d.live?' · 已上架':'')+'　'+new Date(d.updated).toLocaleString('zh-CN'),'file','draftLine',d.id)).join('')
  modal('草稿箱',actions(main('exam','新建试卷分享')+btn('free','新建自由图文')+btn('copy','另存副本'))+'<h3>最近编辑</h3>'+(rows||'<p>编辑后自动保存到这里。</p>'))
  on('exam',()=>api.newDraft(true))
  on('free',()=>api.newDraft(false))
  on('copy',()=>{const copy=deepClone(api.doc);copy.meta.title+='（副本）';return api.adoptNew(copy)})
  const session=epoch
  on('openDraft',id=>api.openDraft(id,()=>epoch===session))
}
function chooser(api,opts){
  const group=api.doc.blocks.find(b=>b.id===opts.group)
  if(group){closeDialog();api.pickFiles(group.id);return}
  modal('导入素材',main('local','选择 PDF、图片或文档')+
    '<p>PDF 按页转图，图片按文件名排序。含“答案”的文件会单独分组。Word 仅提取文字和表格。图文 JSON 恢复为新稿。</p>'+
    '<hr><h3>从微信网页恢复试卷分享</h3><p>适用于 Z20+ 系列结构。选择保存的 HTML 和配套的 _files 文件夹，只读取正文和试卷图片，不继承下载链接。</p>'+
    '<label>微信文章<input type="file" id="web" accept=".html,.htm"></label><label>配套图片文件夹<input type="file" id="folder" webkitdirectory multiple></label>'+btn('restore','恢复为新草稿'))
  on('local',()=>{closeDialog();api.pickFiles()})
  on('restore',()=>{
    const html=$('#web').files[0], files=[...$('#folder').files]
    if(!html||!files.length)throw Error('请选择网页和配套文件夹')
    return importFiles(api,{files:[html,...files]})
  })
}
async function importFiles(api,{files,group}){
  const b=api.doc.blocks.find(b=>b.id===group)
  const independent=files.some(f=>/\.(html?|json)$/i.test(f.name))
  const expected=api.version
  const issues=[]
  return busy('导入素材',(progress,signal)=>ingest(api.doc,files,b?.role||'',progress,signal,issues),async next=>{
    if(independent)await api.adoptNew(next,'已恢复为独立草稿')
    else{closeDialog();api.adoptImport(next,expected)}
    if(issues.length)modal('导入完成 · 已跳过 '+issues.length+' 个文件',
      '<p>其余素材已添加，可在编辑器中撤销。</p><ul>'+issues.map(it=>'<li>'+esc(it.name)+' · '+esc(it.reason)+'</li>').join('')+'</ul>'+main('close','返回编辑'))
    document.body.classList.remove('right-open','left-open')
  })
}
function zoom(api,id){
  const items=api.doc.blocks.flatMap(b=>b.type==='gallery'?b.items:[])
  const i=items.findIndex(it=>it.id===id)
  if(i<0)return
  modal('查看原图 · '+(i+1)+' / '+items.length,
    actions((i?btn('prev','上一页'):'')+(i<items.length-1?btn('next','下一页'):'')+btn('group','调整分组'))+
    `<small>${esc(items[i].name)}</small><img class="bigpic" src="${esc(srcOf(items[i]))}" alt="试卷原图">`,true)
  on('prev',()=>zoom(api,items[i-1].id))
  on('next',()=>zoom(api,items[i+1].id))
  on('group',()=>{
    modal('调整分组',api.doc.blocks.filter(b=>b.type==='gallery').map(b=>btn('move',b.role==='answers'?'移到答案':'移到试题','gallery','',b.id)).join(''))
    on('move',v=>{
      const group=api.doc.blocks.find(b=>b.id===v)
      const index=group.items.filter(it=>it.id!==id).length
      api.dispatch('move_page',{id,groupId:v,index},{message:'分组已更新'})
      closeDialog()
    })
  })
}
function links(api,initial=api.doc){
  const {doc,state}=api
  modal('资料下载',`<label>蓝奏云分享链接或整段分享文本<textarea rows="3" id="share" placeholder="粘贴含 https:// 的分享文本">${esc(initial.link)}</textarea></label>
  <label>提取码（可选）<input id="code" value="${esc(initial.code)}"></label><div id="qr"></div>`+
    actions(main('setLink','保存下载卡')+btn('clearLink','移除链接'))+
    '<hr><a href="https://www.ilanzou.com/" target="_blank" rel="noreferrer">打开蓝奏云 ↗</a>'+
    (state.lanzou&&doc.pdfs.length?doc.pdfs.map(f=>btn('upload','上传并生成分享链接 · '+f.name,'upload','',f.key)).join(''):'<p>可手动上传后粘贴分享文本。自动上传需配置服务器适配接口并导入 PDF。</p>'))
  const check=()=>{
    const parsed=parseLink($('#share').value)
    const qr=makeQRDataURL(parsed.link)
    $('#qr').innerHTML=qr?`<img width="110" alt="下载二维码" src="${qr}"><a rel="noreferrer" target="_blank" href="${esc(parsed.link)}">打开核对 ↗</a>`:''
    return parsed
  }
  $('#share').oninput=()=>{
    try{$('#code').value=check().code;$('.error',area).textContent=''}catch(e){$('#qr').innerHTML='';error(e)}
  }
  check()
  function save(link,code){
    api.mutate(d=>{
      d.link=link;d.code=code
      const old=role(d,'download')
      if(old){
        old.hidden=false
      }else if(link){
        const idx=d.blocks.findIndex(b=>b.type==='footer')
        d.blocks.splice(idx<0?d.blocks.length:idx,0,block('downloads',{role:'download'}))
      }
    },link?'已更新下载卡':'已移除链接')
    closeDialog()
  }
  on('setLink',()=>save(check().link,$('#code').value.trim()))
  on('clearLink',()=>save('',''))
  on('upload',key=>{
    const f=doc.pdfs.find(x=>x.key===key)
    if(confirm('将原件 '+f.name+' 发给已配置的网盘服务并生成分享链接？'))
      return busy('上传原件',(_,signal)=>request('/api/lanzou','POST',{key,name:f.name},signal),r=>links(api,{link:r.url,code:r.code}))
  })
}
function oldDownloads(api){
  const b=api.selectedBlock()
  if(b?.type!=='downloads')return
  modal('编辑原稿下载项',b.items.map((item,i)=>
    '<label>资料名称<input class="old-name" value="'+esc(item.name)+'"></label>'+
    '<label>链接<input class="old-url" value="'+esc(item.url)+'"></label>'+
    '<label>提取码<input class="old-code" value="'+esc(item.code)+'"></label><hr>'
  ).join('')+main('updateItems','保存原稿下载项'))
  on('updateItems',()=>{
    const values=b.items.map((item,i)=>{
      const url=$$('.old-url',area)[i].value.trim()
      if(url&&url!==item.url)parseLink(url)
      return {...item,url,name:$$('.old-name',area)[i].value,code:$$('.old-code',area)[i].value,
        qrMode:url!==item.url?'auto':item.qrMode}
    })
    api.mutate(d=>{d.blocks.find(x=>x.id===b.id).items=values})
    closeDialog()
  })
}
function settings(api,after){
  const budgets=[128000,256000,512000,1000000],budgetLabels=['128K','256K','512K','1M']
  modal('Agent 模型与连接',`<label>算力来源<select id="provider"><option value="newapi" ${api.state.newapi?'':'disabled'}>New API · ${esc(api.state.newapi||'服务器未配置')}</option><option value="direct">自定义 OpenAI 兼容接口</option><option value="magpie" ${api.state.magpie?'':'disabled'}>Magpie · ${esc(api.state.magpie||'服务器未配置')}</option></select></label>
  <div id="server"><div class="ai-toolbar"><input id="modelSearch" type="search" placeholder="搜索模型名称或服务商" autocomplete="off" aria-label="搜索模型"><button type="button" data-a="refreshModels">刷新</button></div>
  <div id="modelList" class="ai-models" role="listbox" aria-label="可用模型"></div><p id="modelState" class="ai-state"></p></div>
  <div id="direct"><label>API 地址<input id="endpoint" placeholder="https://…/v1" value="${esc(config.url)}"></label>
  <label>模型名称<input id="model" value="${esc(config.model)}"></label><label>API Key<input autocomplete="off" type="password" id="key"></label>
  <p>浏览器直连，需接口允许跨域。密钥只在当前页面使用，刷新后清除。切换地址需重填密钥。</p></div>
  <label>单次上下文目标上限<span class="budget-row"><input type="range" id="agentBudget" min="0" max="3" step="1" list="agentBudgetTicks" aria-label="单次上下文目标上限"><output id="agentBudgetValue" class="budget-value" for="agentBudget">1M</output></span><span class="budget-ticks" aria-hidden="true"><span>128K</span><span>256K</span><span>512K</span><span>1M</span></span><datalist id="agentBudgetTicks"><option value="0" label="128K"></option><option value="1" label="256K"></option><option value="2" label="512K"></option><option value="3" label="1M"></option></datalist></label>
  <label><input id="vision" type="checkbox" ${config.vision?'checked':''}> 视觉模型 · 分析时一并发送试题图片</label>`+actions(main('set','保存设置')+btn('test','测试连接')+btn('probe','检测 Agent 工具调用'))+'<p id="testResult"></p><p id="testMeta" class="ai-state"></p><p id="probeResult" class="ai-state"></p>')
  $('#agentBudget').value=String(budgets.indexOf(config.budget)<0?(config.budget===64000?0:3):budgets.indexOf(config.budget))
  const showBudget=()=>{$('#agentBudgetValue').textContent=budgetLabels[Number($('#agentBudget').value)]||budgetLabels[3]}
  $('#agentBudget').oninput=showBudget
  showBudget()
  $('#provider').value=config.provider
  $('#key').value=config.key
  let details=new Map(),revision=0
  function invalidate(){
    revision++
    for(const key of ['testResult','testMeta','probeResult'])say(key,'')
  }
  function resetDirect(){
    token++;models=[];picked='';fallback='';details.clear()
    invalidate();render();say('modelState','')
  }
  $('#endpoint').oninput=()=>{$('#key').value='';resetDirect()}
  $('#key').oninput=resetDirect
  $('#model').oninput=()=>{picked=$('#model').value.trim();invalidate();render()}
  const gen=epoch
  let models=[],fallback='',picked=String(config.selectedModel||''),token=0
  // 服务端会话只带 selectedModel，不带浏览器密钥、地址和手输 model。
  const session=()=>{
    const s={provider:$('#provider').value,key:$('#key').value.trim(),model:$('#model').value.trim(),url:$('#endpoint').value.trim(),vision:$('#vision').checked}
    return s.provider==='direct'?{...s,selectedModel:''}:{provider:s.provider,vision:s.vision,selectedModel:picked}
  }
  const say=(id,text,cls)=>{const el=$('#'+id);if(el){el.textContent=text;el.className='ai-state'+(cls?' is-'+cls:'')}}
  const labelFor=id=>details.get(id)?.name||id
  function option(m){
    const meta=details.get(m),title=labelFor(m)
    const caps=[m===fallback?'默认':'',meta?.tools?'工具':'',meta?.vision?'视觉':'',meta?.context?Math.round(meta.context/1000)+'K':''].filter(Boolean)
    return `<button type="button" role="option" aria-selected="${m===picked}" class="ai-model${m===picked?' is-on':''}" data-a="pickModel" data-v="${esc(m)}"><span>${esc(title)}${title!==m?'<small>'+esc(m)+'</small>':''}</span><i>${caps.map(c=>`<em>${esc(c)}</em>`).join('')}</i></button>`
  }
  const render=()=>{
    const q=($('#modelSearch').value||'').trim().toLowerCase()
    const shown=models.filter(m=>!q||(labelFor(m)+' '+m).toLowerCase().includes(q))
    $('#modelList').innerHTML=shown.length
      ?shown.map(option).join('')
      :`<p class="ai-empty">${models.length?'没有匹配的模型':'点击刷新获取可用模型，直连也可以手动填写'}</p>`
    on('pickModel',v=>{
      invalidate()
      picked=v
      if($('#provider').value==='direct')$('#model').value=v
      const meta=details.get(v)
      if(typeof meta?.vision==='boolean')$('#vision').checked=meta.vision
      render();say('modelState','已选 '+labelFor(v)+(meta?.vision?' · 支持视觉':'')+' · 保存后生效','ok')
    })
  }
  const discover=async()=>{
    const provider=$('#provider').value
    if(provider==='direct'&&!$('#endpoint').value.trim())return say('modelState','请先填写 API 地址','warn')
    const mine=++token
    say('modelState','正在发现模型…')
    try{
      const res=await discoverModels(AbortSignal.timeout(30000),session())
      if(mine!==token||gen!==epoch||!dialog.open)return
      models=(Array.isArray(res?.models)?res.models:[]).filter(m=>typeof m==='string'&&m.trim())
      fallback=typeof res?.defaultModel==='string'?res.defaultModel:''
      details=new Map((res.details||[]).map(m=>[m.id,m]))
      if(fallback&&!models.includes(fallback))models.unshift(fallback)
      if(provider==='direct')picked=$('#model').value.trim()
      else if(!picked)picked=fallback
      if(picked&&models.includes(picked))models=[picked,...models.filter(m=>m!==picked)]
      const meta=details.get(picked)
      if(typeof meta?.vision==='boolean')$('#vision').checked=meta.vision
      render()
      say('modelState',models.length+' 个模型 · '+(picked?'已选 '+labelFor(picked):'请选择模型')+' · 能力由服务商标注，请实测工具调用',models.length?'ok':'warn')
    }catch(e){
      if(mine!==token||gen!==epoch||!dialog.open)return
      models=[];fallback='';render()
      say('modelState','模型发现失败：'+(e.message||e)+'。可点刷新重试，或改用自定义直连。','bad')
    }
  }
  const toggle=()=>{
    const provider=$('#provider').value
    $('#direct').hidden=provider!=='direct'
    $('#direct').after($('#server'))
  }
  $('#provider').onchange=()=>{
    token++;invalidate();details.clear()
    models=[];fallback=''
    picked=$('#provider').value===config.provider?String(config.selectedModel||''):''
    $('#modelSearch').value=''
    toggle();render();say('modelState','');say('probeResult','')
    if($('#provider').value!=='direct')discover()
  }
  $('#modelSearch').oninput=()=>{render();$('#modelList').scrollTop=0}
  toggle();render()
  if($('#provider').value!=='direct')discover()
  on('refreshModels',()=>discover())
  on('set',()=>{
    const s=session()
    if(s.provider!=='direct'&&!picked&&api.state[s.provider]==='自动选择')throw Error('请先选择模型')
    const selected=s.provider==='direct'?s.model:picked
    const meta=details.get(selected)||null
    Object.assign(config,{
      budget:budgets[Number($('#agentBudget').value)]??1000000,
      displayName:labelFor(selected),
      provider:s.provider,
      vision:s.vision,
      selectedModel:s.provider==='direct'?'':picked,
      capabilities:meta?{vision:meta.vision,tools:meta.tools,reasoning:meta.reasoning,context:meta.context}:null
    })
    if(s.provider==='direct')Object.assign(config,{key:s.key,model:s.model,url:s.url})
    rememberChoice()
    closeDialog();api.render();api.toast('AI 设置已更新');after?.()
  })
  on('test',async()=>{
    const stamp=revision,result=$('#testResult'),started=performance.now()
    result.textContent='正在连接…'
    say('testMeta','')
    try{await testAI(AbortSignal.timeout(30000),session());if(gen!==epoch||stamp!==revision)return;result.textContent='连接成功';say('testMeta','基础连接就绪 · '+Math.round(performance.now()-started)+' ms','ok')}
    catch(e){if(gen!==epoch||stamp!==revision)return;result.textContent='连接失败，请检查接口和模型。'+e.message;say('testMeta','基础连接未就绪','bad')}
  })
  on('probe',async()=>{
    const stamp=revision,out=$('#probeResult'),started=performance.now()
    out.textContent='正在检测 Agent 工具调用…'
    try{
      const r=await probeAgent(AbortSignal.timeout(45000),session())
      if(gen!==epoch||stamp!==revision)return
      out.className='ai-state is-ok'
      out.textContent='Agent 工具调用就绪 · '+(Number.isFinite(r?.ms)?Math.round(r.ms):Math.round(performance.now()-started))+' ms · '+(r?.stream?'流式':'非流式')
    }catch(e){if(gen!==epoch||stamp!==revision)return;out.className='ai-state is-bad';out.textContent='Agent 工具调用失败：'+(e.message||e)}
  })
}
function review(api,result){
  const fields={intro:'前言',choice:'选择题',written:'非选择题'}
  modal('核对考点与题号',Object.entries(fields).map(([k,t])=>`<label><input type="checkbox" data-part="${k}" ${result[k]?'checked':''}> 采用${t}<textarea id="${k}" rows="${k==='intro'?2:6}">${esc(result[k])}</textarea></label>`).join('')+main('apply','应用勾选内容'))
  on('apply',()=>{
    const keys=$$('[data-part]:checked',area).map(el=>el.dataset.part)
    if(!keys.length)throw Error('请勾选至少一个部分')
    api.mutate(d=>{
      for(const key of keys){
        let b=role(d,key)
        if(!b){
          b=block(key==='intro'?'preface':'p',{role:key,title:''})
          const at=d.blocks.findIndex(x=>x.type==='gallery'||x.type==='footer')
          d.blocks.splice(at<0?d.blocks.length:at,0,b)
        }
        b[key==='intro'?'body':'text']=esc($('#'+key).value).replace(/\n/g,'<br>')
        b.hidden=false
      }
    },'已采用简析，可撤销')
    closeDialog()
  })
}
async function generate(api,kind,targetId){
  if(!currentModel(api.state)||config.provider==='direct'&&!config.url)return settings(api)
  const analysis=kind==='analyze', target=api.doc.blocks.find(b=>b.id===targetId)
  if(!analysis&&(!target||!('body' in target||'text' in target)))throw Error('请先在画布选中一个文字段落')
  const ask=analysis?('发送试题区的文字'+(config.vision?'和图片':'')+'，生成分题考点。'):'发送选中段落文字，生成排版建议。'
  modal('确认 AI 处理','<p>'+ask+' 使用 '+esc(config.provider==='direct'?config.model:config.provider+' · '+(config.selectedModel||api.state[config.provider]))+'。</p>'+main('send','开始生成'))
  on('send',()=>busy('AI 正在生成',(_,signal)=>analysis?analyze(api.doc,signal):layout(target,signal),result=>{
    if(analysis){
      review(api,result)
    }else{
      modal('审阅 AI 排版','<textarea id="md" rows="15">'+esc(result)+'</textarea>'+main('apply','替换所选段落'))
      on('apply',()=>api.applyLayout($('#md').value,targetId))
    }
  }))
}

function checks(api,back){
  showChecks(api,{modal,on,closeDialog,back,
    repair:(key,page)=>busy('正在从原件补回第 '+page+' 页',
      (progress,signal)=>restorePage(api.doc,key,page,progress,signal),
      next=>{
        closeDialog()
        api.adoptImport(next)
        api.toast('已补回第 '+page+' 页，请核对分组和页序，可撤销')
        checks(api,back?()=>openDialog('publish',api):null)
      }),
    go:target=>{
    if(target==='title'){
      document.body.classList.remove('right-open','left-open')
      $('.meta .title').focus()
    }else if(target==='link')links(api)
    else if(target==='pages')$('#left [data-a=pages]').click()
    else api.jumpTo(target)
  }})
}
function publish(api,out,hosted=''){
  const {doc,state}=api
  const live=state.drafts.find(d=>d.id===api.id)?.live
  const local=out.images.length&&!hosted
  modal('发布与导出',`<div class="checks"><strong>${esc(doc.meta.title||'未命名文章')}</strong>
    <p>正文 ${out.images.length} 张图（含品牌与标题） · ${doc.pdfs.length} 份 PDF 原件</p>
    ${checkSummary(doc)}</div>
    <h3>微信公众号</h3>
    <p>${local?'本地图已嵌入，粘贴后请核对图片。若被过滤，请从 ZIP 按编号补传。':hosted?'微信图片已上传，复制正文后请在后台预览。':'复制正文后请在微信后台预览。'}</p>
    ${out.hasLocalBase64Images?'<p class="ai-state is-warn" role="note">提示：直接复制的本地 Base64 Logo/图片在微信后台发布后可能被官方清洗，建议优先使用“上传图片并复制（微信 API）”或配置公网 HTTPS 域名。</p>':''}`+
    actions(main('copyRich','复制完整图文')+btn('preview','手机预览')+(state.wechat&&local?btn('host','上传图片到微信'):'')+'<a href="https://mp.weixin.qq.com/" rel="noreferrer" target="_blank">微信后台 ↗</a>')+
    `<label><input type="checkbox" id="fidelity" ${doc.settings.fontFidelity?'checked':''}> 章节标题转为品牌字体图片</label>`+
    `<label><input type="checkbox" id="unicodeChem" ${doc.settings.unicodeChem?'checked':''}> 化学式上下标转为 Unicode（₀₁₂₃₄₅₆₇₈₉⁺⁻，防行高错乱与微信丢格式）</label>`+
    `<label>公网品牌资源域名（可选，用于防微信发布后清洗 Base64 Logo）<input id="publicAssetBase" type="url" placeholder="https://cdn.example.com" value="${esc(doc.settings.publicAssetBase||'')}"></label>`+
    actions(btn('zip','下载 ZIP','download')+btn('html','单文件 HTML')+btn('json','备份图文 JSON'))+
    '<p>ZIP 含原件、图片、文章和顺序清单。图文备份可重新导入，PDF 原件另存。</p><hr>'+
    `<h3>官网试卷库 · ${live?'已上架 v'+live:'未上架'}</h3>
    <p>上架后公开标题、摘要、下列全部 PDF 原件及网盘地址和提取码。调整图文页序不会更改 PDF。</p>
    <ul>${doc.pdfs.map(f=>'<li>'+esc(f.name)+'</li>').join('')}${doc.link?'<li>'+esc(doc.link)+'</li>':''}</ul>`+
    (doc.pdfs.length||doc.link?'<label><input id="consent" type="checkbox"> 已核实分发授权和原件，确认公开</label>':'<p>添加 PDF 或分享链接后可上架。</p>')+
    actions(((doc.pdfs.length||doc.link)?btn('listPaper',live?'更新官网版本':'上架至官网'):'')+(live?btn('unlist','撤回上架','','danger'):'')+'<a target="_blank" href="/papers">打开试卷库 ↗</a>'))
  on('checks',()=>checks(api,()=>publish(api,out,hosted)))
  const report=s=>{
    const notice=$('.error',area)
    notice.textContent=s
    notice.scrollIntoView({block:'nearest'})
  }
  const name=(doc.meta.title||'图文').replace(/[\\/:*?"<>|]/g,'-')
  $('#fidelity').onchange=e=>{
    api.mutate(d=>{d.settings.fontFidelity=e.target.checked})
    return openDialog('publish',api)
  }
  $('#unicodeChem').onchange=e=>{
    api.mutate(d=>{d.settings.unicodeChem=e.target.checked})
    return openDialog('publish',api)
  }
  $('#publicAssetBase').onchange=e=>{
    api.mutate(d=>{d.settings.publicAssetBase=e.target.value.trim()})
    return openDialog('publish',api)
  }
  on('preview',()=>preview(api,out,hosted))
  on('copyRich',async()=>{
    await copyRich(hosted||out.html)
    report('已复制，请到微信后台粘贴并核对 '+out.images.length+' 张图。')
  })
  on('html',()=>downloadText(name+'.html',wrapStandaloneHTML(doc,out.html),'text/html'))
  on('json',()=>backup(doc))
  on('zip',()=>busy('打包图文',(cb,s)=>bundle(doc,out,cb,s),blob=>{
    downloadBlob(name+'.zip',blob);publish(api,out,hosted)
  }))
  on('host',()=>{
    if(confirm('将本文中的全部图片发送至已配置的微信账号？'))return busy('上传图片',(cb,s)=>uploadImages(out,cb,s),html=>publish(api,out,html))
  })
  async function listing(action){
    await api.save()
    await request('/api/publish/'+api.id,action,{rev:api.rev,confirm:true})
    api.setLive(action==='POST'?api.rev:null)
    publish(api,out,hosted)
    $('.checks',area).prepend(action==='POST'?'已上架 · ':'已撤回 · ')
  }
  on('listPaper',()=>{
    if(!$('#consent').checked)throw Error('请先确认分发授权')
    return listing('POST')
  })
  on('unlist',()=>{if(confirm('从官网撤回并停用本站下载链接？草稿将保留。'))return listing('DELETE')})
}
export function preview(api,out,hosted=''){
  modal('手机预览',actions(main('publish','发布与导出')+btn('close','返回编辑'))+`<div class="phone"><h2>${esc(api.doc.meta.title||'未填写标题')}</h2><p>${esc(api.doc.meta.author)}</p>${out.html}</div>`)
  on('publish',()=>publish(api,out,hosted))
}
export async function openDialog(name,api,opts={}){
  try{
    switch(name){
      case 'pictureStyle':{
        const b=api.doc.blocks.find(x=>x.id===opts.targetId)
        if(!b||!['image','gallery'].includes(b.type))throw Error('请选择图片或图片组')
        const gallery=b.type==='gallery'
        modal('图片格式',`<label>宽度（%）<input id="picWidth" type="number" min="20" max="100" value="${Number(b.w)||100}"></label>`+
          (gallery?`<label>每行图片数<select id="picCols"><option>1</option><option ${b.cols===2?'selected':''}>2</option></select></label>
          <label>间隔（px）<input type="number" id="picGap" min="0" max="40" value="${Number(b.gap)||0}"></label>`:'')+
          '<label><input type="checkbox" id="picAll"> 应用到本文全部'+(gallery?'图片组':'独立插图')+'</label>'+main('picApply','应用格式'))
        on('picApply',()=>{
          const props={w:Number($('#picWidth').value)}
          if(gallery)Object.assign(props,{cols:Number($('#picCols').value),gap:Number($('#picGap').value)})
          const targets=$('#picAll').checked?api.doc.blocks.filter(t=>t.type===b.type):[b]
          api.dispatch('batch_edit',{edits:targets.map(t=>({name:'update_block',args:{id:t.id,props}}))},{message:'已应用图片格式'})
          closeDialog()
        })
        return
      }
      case 'materialPreview':return openMaterialPreview(opts.material,{
        modal,on,closeDialog,draftId:api.id,threadId:opts.threadId||'',initialPage:opts.page||1,
        onCite:(mat,page)=>api.citeMaterial?.(mat,page),
        onChanged:()=>api.refreshMaterials?.(),
        toast:api.toast
      })
      case 'checks':return checks(api)
      case 'drafts':return draftBox(api)
      case 'logout':
        modal('退出管理工作台','<p>保存当前草稿并退出，页面内的 API Key 将清除。</p>'+main('signout','保存并退出'))
        on('signout',async()=>{await api.save();await request('/api/logout','POST',{});location.replace('/')})
        return
      case 'import':return chooser(api,opts)
      case 'importProgress':return await importFiles(api,opts)
      case 'insert':
        modal('插入模块','<div class="insertGrid">'+['p','h1','h2','list','quote','callout','card','divider','table','code','caption','conclusion'].map(k=>btn('add',BLOCK_DEFS[k].label,TYPE_ICONS[k],'',k)).join('')+btn('picture','正文插图','image')+btn('material','试卷与图片','gallery')+btn('link','下载卡','qr')+'</div>')
        on('add',k=>{closeDialog();api.insertBlock(k,opts.targetId)})
        on('picture',()=>{
          modal('插入正文图片','<label>选择图片，可多选<input id="inlinePics" multiple type="file" accept="image/png,image/jpeg,image/webp"></label>'+main('addPics','插入选中位置'))
          on('addPics',()=>{
            const files=[...$('#inlinePics').files].sort((a,b)=>a.name.localeCompare(b.name,'zh',{numeric:true}))
            if(!files.length)throw Error('请先选择图片')
            return busy('插入图片',async(progress,signal)=>{
              const images=[]
              for(const file of files){
                progress(file.name)
                images.push(block('image',await imageItem(file,signal)))
              }
              return images
            },images=>{
              api.mutate(d=>{
                const at=d.blocks.findIndex(b=>b.id===opts.targetId)
                d.blocks.splice(at<0?d.blocks.length:at+(d.blocks[at].type==='footer'?0:1),0,...images)
              })
              closeDialog();api.jumpTo(images[0].id)
            })
          })
        })
        on('material',()=>chooser(api,{}))
        on('link',()=>links(api))
        return
      case 'wizard':return wizard(api,{modal,on,closeDialog,busy,settings,review})
      case 'batch':return batch(api,{modal,on,closeDialog})
      case 'zoom':return zoom(api,opts.pageId)
      case 'link':return links(api)
      case 'oldDownloads':return oldDownloads(api)
      case 'settings':return settings(api)
      case 'layout':case 'analyze':return await generate(api,name,opts.targetId)
      case 'preview':case 'publish':
        return await busy('准备图文',(cb,s)=>build(api.doc,cb,s),out=>name==='preview'?preview(api,out):publish(api,out))
    }
  }catch(e){error(e)}
}
