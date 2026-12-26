import {fresh, parseLink, request} from './model.js';
import {uploadBatch, makeLinkRecord, syncPrimary} from './netdisk.js';
import {config, analyze, currentModel} from './ai.js';
import {ingest} from './import.js';

export function wizard(api, {modal, on, closeDialog, busy, settings, review}, previous) {
  const aiStatus = () => {
    const provider = config && config.provider;
    const model=currentModel(api.state)
    if(provider==='magpie'||provider==='newapi'){
      const source=provider==='magpie'?'Magpie':'New API'
      return model?{ok:true,text:'当前模型 · '+source+'（'+model+'）'}:{ok:false,text:'请在 AI 设置中选择模型'}
    }
    if (provider === 'direct') {
      return config.url && config.model
        ? {ok: true, text: `当前模型 · 直连（${config.model}）`}
        : {ok: false, text: '可先成稿，再配置模型生成简析'};
    }
    return {ok: false, text: 'AI 未配置：请打开 AI 设置选择提供方'};
  };

  const formHtml = () => {
    const ai = aiStatus();
    const lz = !!(api && api.state && api.state.lanzou);
    return `<div class="stack">
      <label>试题和答案 · PDF 或图片，可多选
        <input id="wz-files" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" multiple>
      </label>
      <label>蓝奏云分享文本（可选）
        <input id="wz-link" type="text" placeholder="粘贴链接或分享文本" autocomplete="off">
      </label>
      <div class="row"><small>${esc(ai.text)}</small><button type="button" data-a="wizard-settings">AI 设置</button></div>
      ${ai.ok?'<label><input id="wz-ai" type="checkbox"> 发送试题'+(config.vision?'文字与图片':'文字')+'，生成简析供审阅</label>':''}
      ${lz?'<label><input id="wz-lz" type="checkbox"> 将生成的 PDF 原件发往蓝奏云，自动获取链接</label>'+
        '<div id="wz-lz-opts" hidden><label>打包方式<select id="wz-lz-mode"><option value="combine">合并成一个分享（最多 5 个文件）</option><option value="separate">每个文件单独一个分享</option></select></label>'+
        '<label>附加文件（任意类型，可选，随网盘一起上传）<input id="wz-extra" type="file" multiple></label></div>':'<p>未配置蓝奏云自动上传，可先粘贴已有链接。</p>'}
      <p>生成独立草稿。不会自动上架或发送到微信。</p>
      <div class="actions">
        <button type="button" class="primary" data-a="wizard-go">开始成稿</button>
        <button type="button" data-a="wizard-cancel">取消</button>
      </div>
    </div>`;
  };

  modal('试卷一键成稿', formHtml());
  if(previous){
    $('#wz-files').files=previous.files
    $('#wz-link').value=previous.link
  }
  on('wizard-settings', () => {
    const snapshot={files:$('#wz-files').files,link:$('#wz-link').value}
    settings(api,()=>wizard(api,{modal,on,closeDialog,busy,settings,review},snapshot))
  });

  on('wizard-cancel', async () => {
    closeDialog();
  });

  const lzBox = document.querySelector('#wz-lz');
  const lzOpts = document.querySelector('#wz-lz-opts');
  if (lzBox && lzOpts) lzBox.onchange = () => { lzOpts.hidden = !lzBox.checked; };

  on('wizard-go', async () => {
    const files = Array.from(($('#wz-files') && $('#wz-files').files) || []);
    const linkText = (($('#wz-link') && $('#wz-link').value) || '').trim();
    const useAi = !!($('#wz-ai') && $('#wz-ai').checked);
    const useLz = !!($('#wz-lz') && $('#wz-lz').checked);
    const lzMode = ($('#wz-lz-mode') && $('#wz-lz-mode').value) === 'separate' ? 'separate' : 'combine';
    const extras = Array.from(($('#wz-extra') && $('#wz-extra').files) || []);


    if (!files.length) throw new Error('请先选择文件');
    if (useAi && !aiStatus().ok) throw new Error('AI 配置不完整，请先点击「AI 设置」');
    if (useLz && !(api && api.state && api.state.lanzou)) throw new Error('蓝奏上传服务未配置');
    if (files.some(f=>!/[.](png|jpe?g|webp|pdf)$/i.test(f.name)))throw Error('仅支持试卷 PDF 和图片');
    if(useLz){
      if(linkText)throw Error('请在粘贴已有链接和自动上传之间选一项');
      const pdfs=files.filter(f=>/[.]pdf$/i.test(f.name));
      if(!pdfs.length)throw Error('未找到可上传的 PDF 原件');
      const planned=pdfs.length+extras.length;
      if(!planned)throw Error('没有可上传的文件');
      if(planned>20)throw Error('单次最多上传 20 个文件，请减少附加文件');
      if(lzMode==='combine'&&planned>5)throw Error('合并分享最多放 5 个文件，请少选一些或改为每个文件单独分享');
      const tooBig=extras.find(f=>f.size>20*1024*1024);
      if(tooBig)throw Error('附加文件超出蓝奏云单文件上限 20MB：'+tooBig.name);
      if(!confirm('确认将 '+planned+' 个文件发给已配置的网盘服务？'))return;
    }
    const parsed = linkText ? parseLink(linkText) : null;

    await busy('正在一键成稿', async (progress, signal) => {
      const say = (msg) => { if (typeof progress === 'function') progress(msg); };
      const aborted = () => !!(signal && signal.aborted);
      const cancelErr = () => { const e = new Error('已取消'); e.name = 'AbortError'; return e; };
      let doc = null;
      let stage = 'ingest';
      try {
        say('正在转图成稿…');
        const issues = [];
        doc = await ingest(fresh(), files, '', progress, signal, issues);
        if (aborted()) throw cancelErr();
        if (parsed) {
          if (parsed.link) doc.link = parsed.link;
          if (parsed.code) doc.code = parsed.code;
        }
        if (issues.length) {
          const skipped = issues.map(it=>it.name+'（'+it.reason+'）').join('、');
          return {doc,warning:'已跳过 '+skipped+'。请先核对素材，本次未上传网盘或调用 AI。'};
        }
        if (useLz) {
          stage = 'upload';
          if (aborted()) throw cancelErr();
          if (!doc.pdfs || !doc.pdfs.length) throw new Error('未生成可上传的 PDF');
          say('正在上传蓝奏网盘…');
          const items = doc.pdfs.map(p => ({ name: p.name, key: p.key }))
            .concat(extras.map(file => ({ name: file.name, file })));
          const created = (await uploadBatch({ mode: lzMode, code: 'auto', term: 0, items }, signal))
            .map(l => makeLinkRecord(l, doc.meta && doc.meta.title));
          doc.links = created;
          syncPrimary(doc);
        }
        let result = null;
        if (useAi) {
          stage = 'analyze';
          if (aborted()) throw cancelErr();
          say('AI 正在简析…');
          result = await analyze(doc, signal);
          if (!result) throw new Error('未返回简析结果');
        }
        return {doc, result};
      } catch (err) {
        if (aborted() || (err && err.name === 'AbortError')) throw err;
        const why = (err && err.message) ? err.message : String(err || '未知错误');
        const label = stage === 'upload' ? '蓝奏上传失败' : stage === 'analyze' ? 'AI 简析失败' : '转图成稿失败';
        if(!doc)throw err;
        return {doc,warning:label+' · '+why};
      }
    }, async (out) => {
      await api.adoptNew(out.doc);
      if (out.result) review(api, out.result);
      if (out.warning) {
        modal('已保存草稿','<p>'+esc(out.warning)+'</p><p>已完成的步骤会保留。可以在发布流程中单独重试。</p><button data-a="close">返回编辑</button>');
      }
    });
  });
}
