import {fresh, parseLink, request} from './model.js';
import {config, analyze} from './ai.js';
import {ingest} from './import.js';

export function wizard(api, {modal, on, closeDialog, busy, settings, review}, previous) {
  const aiStatus = () => {
    const provider = config && config.provider;
    const model = api && api.state ? api.state.magpie : '';
    if (provider === 'magpie') {
      return model && String(model).trim()
        ? {ok: true, text: `当前模型 · Magpie（${model}）`}
        : {ok: false, text: 'AI 未配置：请打开 AI 设置填写 Magpie 模型'};
    }
    if(provider==='newapi'&&api.state.newapi)return {ok:true,text:'当前模型 · New API（'+api.state.newapi+'）'}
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
      ${lz?'<label><input id="wz-lz" type="checkbox"> 将选中的单份 PDF 发往蓝奏云，自动获取链接</label>':'<p>未配置蓝奏云自动上传，可先粘贴已有链接。</p>'}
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

  on('wizard-go', async () => {
    const files = Array.from(($('#wz-files') && $('#wz-files').files) || []);
    const linkText = (($('#wz-link') && $('#wz-link').value) || '').trim();
    const useAi = !!($('#wz-ai') && $('#wz-ai').checked);
    const useLz = !!($('#wz-lz') && $('#wz-lz').checked);


    if (!files.length) throw new Error('请先选择文件');
    if (useAi && !aiStatus().ok) throw new Error('AI 配置不完整，请先点击「AI 设置」');
    if (useLz && !(api && api.state && api.state.lanzou)) throw new Error('蓝奏上传服务未配置');
    if (files.some(f=>!/[.](png|jpe?g|webp|pdf)$/i.test(f.name)))throw Error('仅支持试卷 PDF 和图片');
    if(useLz){
      if(linkText)throw Error('请在粘贴已有链接和自动上传之间选一项');
      const pdfs=files.filter(f=>/[.]pdf$/i.test(f.name));
      if(pdfs.length!==1)throw Error('自动上传仅限一份 PDF，多份文件请手动创建合并分享链接');
      if(!confirm('确认将原件 '+pdfs[0].name+' 发给已配置的网盘服务？'))return;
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
          const up = await request('/api/lanzou', 'POST', doc.pdfs[0], signal);
          if (!up || !up.url) throw new Error('上传未返回链接');
          doc.link = parseLink(up.url).link;
          if (up.code) doc.code = up.code;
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
