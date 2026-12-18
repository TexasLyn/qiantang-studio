/* ==========================================================================
   00-util.js —— 通用小工具
   ========================================================================== */
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC_MAP[c]);

let _uidSeq = 0;
const uid = (prefix) => (prefix || 'b') + Date.now().toString(36) + (_uidSeq++).toString(36) + Math.random().toString(36).slice(2, 6);

const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const debounce = (fn, ms) => {
  let t = 0;
  return function () {
    const args = arguments;
    clearTimeout(t);
    t = setTimeout(() => fn.apply(null, args), ms);
  };
};
const deepClone = (o) => JSON.parse(JSON.stringify(o));

function getByPath(obj, path) {
  const keys = String(path).split('.');
  let cur = obj;
  for (const k of keys) {
    if (cur == null) return undefined;
    cur = cur[k];
  }
  return cur;
}
function setByPath(obj, path, value) {
  const keys = String(path).split('.');
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    cur = cur[k];
  }
  cur[keys[keys.length - 1]] = value;
  return obj;
}

function pad2(n) { return n < 10 ? '0' + n : String(n); }
function stamp(d) {
  d = d || new Date();
  return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes());
}
function clockText(d) {
  d = d || new Date();
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function humanSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
}
function downloadText(filename, text, mime) {
  downloadBlob(filename, new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' }));
}
function dataURLToBlob(dataURL) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataURL || '');
  if (!m) throw new Error('无效的 data URI');
  const mime = m[1] || 'application/octet-stream';
  const body = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  const arr = new Uint8Array(body.length);
  for (let i = 0; i < body.length; i++) arr[i] = body.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

function toast(msg, opts) {
  opts = opts || {};
  const host = $('#toasts');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'toast';
  const span = document.createElement('span');
  span.textContent = msg;
  el.appendChild(span);
  if (opts.action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = opts.action.label;
    b.addEventListener('click', () => { el.remove(); opts.action.fn(); });
    el.appendChild(b);
  }
  host.appendChild(el);
  while (host.children.length > 3) host.firstElementChild.remove();
  setTimeout(() => { if (el.isConnected) el.remove(); }, opts.ms || 3200);
}

/* 简易弹窗：openModal({title, body(HTMLElement|string), actions:[{label, kind, fn, keep}]}) */
let _modalPrevFocus = null;
function openModal(cfg) {
  const modal = $('#modal');
  const body = $('#modalBody');
  const foot = $('#modalFoot');
  $('#modalTitle').textContent = cfg.title || '提示';
  body.innerHTML = '';
  if (typeof cfg.body === 'string') body.innerHTML = cfg.body;
  else if (cfg.body) body.appendChild(cfg.body);
  foot.innerHTML = '';
  (cfg.actions || [{ label: '知道了' }]).forEach((a) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn' + (a.kind === 'primary' ? ' btn--primary' : a.kind === 'danger' ? ' btn--danger' : '');
    b.textContent = a.label;
    b.addEventListener('click', () => {
      const keep = a.fn && a.fn();
      if (!keep) closeModal();
    });
    foot.appendChild(b);
  });
  _modalPrevFocus = document.activeElement;
  modal.hidden = false;
  const first = foot.querySelector('.btn--primary') || foot.querySelector('.btn') || $('#modalClose');
  if (first) first.focus();
}
function closeModal() {
  const modal = $('#modal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  $('#modalBody').innerHTML = '';
  $('#modalFoot').innerHTML = '';
  if (_modalPrevFocus && _modalPrevFocus.focus) { try { _modalPrevFocus.focus(); } catch (e) {} }
}
