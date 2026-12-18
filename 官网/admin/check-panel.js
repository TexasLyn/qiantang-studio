import { inspectDraft } from './preflight.js';

const bySeverity = (a, b) => (a.severity === 'warn' ? 0 : 1) - (b.severity === 'warn' ? 0 : 1);

const itemsOf = (doc) => (inspectDraft(doc || {}) || []).slice().sort(bySeverity);
const tag = (text, warn) => `<span class="qc-tag${warn ? ' qc-tag--warn' : ''}">${esc(text)}</span>`;

const itemHtml = (it) => {
  const warn = it.severity === 'warn';
  const target = it.target == null ? '' : String(it.target);
  return '<li class="qc-item' + (warn ? ' qc-item--warn' : '') + '">'
    + tag(warn ? '待核对' : '提示', warn)
    + `<span class="qc-item__msg">${esc(it.message || '')}</span>`
    + (it.code==='page-missing' ? `<button type="button" class="qc-btn qc-repair" data-a="repairPage" data-v="${esc(it.pdf)}|${it.page}">补回此页</button>` : '')
    + (target ? `<button type="button" class="qc-btn qc-item__btn" data-a="locate" data-v="${esc(target)}">定位${icon('chevronRight', 16)}</button>` : '')
    + '</li>';
};

const pdfHtml = (p) => {
  const n = Number(p.count);
  return '<li class="qc-pdf">'
    + `<span class="qc-pdf__name">${esc(p.name||'未命名原件')}</span>`
    + `<span class="qc-pdf__meta">${n ? n + ' 页' : '页数未知'}</span>`
    + '</li>';
};

const secHtml = (title, rows) => (rows.length
  ? `<section class="qc-sec"><h4 class="qc-sec__t">${esc(title)}</h4><ul class="qc-list">${rows.join('')}</ul></section>`
  : '');

const panelHtml = (doc) => {
  const d = doc || {};
  const items = itemsOf(d);
  const pdfs = Array.isArray(d.pdfs) ? d.pdfs : [];
  const warn = items.filter((it) => it.severity === 'warn').length;
  return '<div class="qc-panel"><div class="stack qc-stack">'
    + '<p class="qc-lead">'+(items.length ? warn+' 项待核对，'+(items.length-warn)+' 项提示。点击定位可直接修改。' : '未发现结构性问题。')+'</p>'
    + secHtml('文章与素材',items.map(itemHtml))
    + secHtml('上架官网将公开以下全部原件',pdfs.map(pdfHtml))
    + (pdfs.length ? '<p class="qc-note">隐藏或移除文中图片不会修改 PDF 原件。</p>' : '<p class="qc-empty">未附 PDF 原件。</p>')
    + '<p class="qc-note">仅检查当前草稿，不验证链接和下载权限。可继续导出。</p>'
    + '</div></div>';
};

export function checkSummary(doc) {
  const items = itemsOf(doc);
  const n = items.length;
  const warn = items.filter((it) => it.severity === 'warn').length;
  const label = n ? `发布检查 · ${n} 项` : '发布检查 · 未发现异常';
  const state = n ? `待核对 ${warn} 项 · 提示 ${n - warn} 项，点开可定位` : '仅本机结构检查，链接与权限未核验';
  return '<div class="qc-sum">'
    + `<span class="qc-sum__ic">${icon(n ? 'chevronRight' : 'check', 16)}</span>`
    + `<button type="button" class="qc-btn qc-sum__btn" data-a="checks">${esc(label)}</button>`
    + `<span class="qc-sum__state">${esc(state)}</span>`
    + '</div>';
}

export function showChecks(api, { modal, on, closeDialog, go, back, repair }) {
  modal('发布检查', panelHtml(api.doc)+(back?'<button data-a="back">返回发布与导出</button>':''));
  if(back)on('back',back);
  on('repairPage', value=>{
    const [key,page]=value.split('|')
    return repair(key,Number(page))
  });
  on('locate', (v) => {
    closeDialog();
    go(v);
  });
}
