/* 钱塘化韵 · 资料库侧栏视图与按需预览面板 —— admin/materials-ui.js
   挂载于左栏「资料库」标签页，不侵占右栏 AI 对话空间。
   支持搜索、作用域切换（全部/本稿/公共/临时）、拖拽与多文件上传、预览、重命名、移动/复制作用域、删除与一键 @ 引用。 */

import {
  SCOPE_LABELS, ACCEPTED_MATERIAL_EXTS, formatBytes,
  readMaterialContent, renderMaterialPdfPage,
  renameMaterial, moveMaterialScope, copyMaterialScope, deleteMaterial
} from './materials.js';
import { media } from './model.js';

const tx = s => esc(s == null ? '' : String(s));
const at = s => tx(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const ic = (name, size = 14) => { try { return icon(name, size) || ''; } catch { return ''; } };

const EXT_BADGE = {
  pdf: 'PDF',
  png: '图',
  jpg: '图',
  webp: '图',
  docx: 'DOC',
  md: 'MD',
  txt: 'TXT'
};

export function renderMaterialsTree({ materials = [], scope = 'all', query = '', uploads = [] }) {
  const scopes = [
    ['all', '全部'],
    ['draft', '本稿'],
    ['public', '公共'],
    ['temp', '临时']
  ];
  const filtered = materials.filter(m => {
    if (scope !== 'all' && m.scope !== scope) return false;
    if (query) {
      const q = query.toLowerCase();
      if (!m.name.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const progressHtml = uploads.length
    ? `<div class="mat-progress">${uploads.map(u =>
        `<div class="mat-prog-row"><span>${tx(u.name)}</span><em>${tx(u.status)}</em></div>`
      ).join('')}</div>`
    : '';

  const rows = filtered.map(m => {
    const ext = EXT_BADGE[m.ext] || String(m.ext || '').toUpperCase();
    const meta = [
      SCOPE_LABELS[m.scope] || m.scope,
      m.pageCount ? m.pageCount + ' 页' : formatBytes(m.size)
    ].join(' · ');
    return `<div class="mat-row" data-mat-id="${at(m.id)}">` +
      `<button type="button" class="mat-main" data-a="matPreview" data-v="${at(m.id)}" title="${at(m.name)}">` +
        `<span class="mat-ext is-${at(m.ext)}">${tx(ext)}</span>` +
        `<span class="mat-info"><b>${tx(m.name)}</b><small>${tx(meta)}</small></span>` +
      `</button>` +
      `<button type="button" class="mat-act" data-a="matCite" data-v="${at(m.id)}" title="引用到 AI 对话">@</button>` +
      `<button type="button" class="mat-act" data-a="matMenu" data-v="${at(m.id)}" title="更多操作" aria-label="资料菜单">${ic('more', 14)}</button>` +
    `</div>`;
  }).join('');

  return `<div class="mat-panel">` +
    `<div class="mat-search">` +
      `<input type="search" id="mat-search" placeholder="搜索资料…" value="${at(query)}" aria-label="搜索资料">` +
      `<label class="mat-up-btn" title="上传资料（支持多选，不插入画布）">${ic('upload', 14)}<input type="file" id="mat-upload-input" multiple accept="${ACCEPTED_MATERIAL_EXTS}"></label>` +
    `</div>` +
    `<div class="mat-scopes">${scopes.map(([id, label]) =>
      `<button type="button" class="mat-scope${scope === id ? ' is-on' : ''}" data-a="matScope" data-v="${id}">${label}</button>`
    ).join('')}</div>` +
    progressHtml +
    `<div class="mat-list">${rows || `<p class="mat-empty">拖入或上传 PDF、图片、Word、Markdown 作为参考资料，不会自动插入画布。</p>`}</div>` +
  `</div>`;
}

/* 在统一 <dialog> 中渲染资料预览与轻量管理（无原生 alert/confirm/prompt） */
export function openMaterialPreview(material, { modal, on, closeDialog, draftId, threadId, initialPage = 1, onCite, onChanged, toast }) {
  let cur = { ...material };
  let curPage = Math.max(1, Number(initialPage) || 1);
  let pdfViewMode = 'visual'; // 'visual' | 'text'
  let renameOpen = false;

  const isImg = ['png', 'jpg', 'webp'].includes(cur.ext);
  const isPdf = cur.ext === 'pdf';
  const scopeOpts = [
    ['temp', '临时（当前会话）'],
    ['draft', '本稿（当前草稿）'],
    ['public', '公共（跨文章复用）']
  ];

  async function draw() {
    const scopeSelect = scopeOpts.map(([k, lbl]) =>
      `<option value="${k}"${cur.scope === k ? ' selected' : ''}>${lbl}</option>`
    ).join('');

    const headerMeta = `${SCOPE_LABELS[cur.scope] || cur.scope} · ${cur.ext.toUpperCase()} · ${formatBytes(cur.size)}` +
      (cur.pageCount ? ` · ${cur.pageCount} 页` : '');

    const renameRow = renameOpen
      ? `<div class="mat-rename-row"><input id="mat-rename-input" value="${at(cur.name)}"><button type="button" class="primary" data-a="matRenameSave">保存</button><button type="button" data-a="matRenameCancel">取消</button></div>`
      : '';

    const pdfBar = isPdf
      ? `<div class="mat-pdf-bar">` +
          `<button type="button" data-a="matPrevPage"${curPage <= 1 ? ' disabled' : ''}>上一页</button>` +
          `<span>第 ${curPage} / ${cur.pageCount || 1} 页</span>` +
          `<button type="button" data-a="matNextPage"${curPage >= (cur.pageCount || 1) ? ' disabled' : ''}>下一页</button>` +
          `<span class="space"></span>` +
          `<button type="button" class="${pdfViewMode === 'visual' ? 'tint' : ''}" data-a="matModeVisual">页面图像</button>` +
          `<button type="button" class="${pdfViewMode === 'text' ? 'tint' : ''}" data-a="matModeText">提取文本</button>` +
        `</div>`
      : '';

    const bodyPlaceholder = isImg
      ? `<div class="mat-img-wrap"><img src="${at(media(cur.fileKey))}" alt="${at(cur.name)}"></div>`
      : `<div id="mat-preview-stage" class="mat-stage">正在加载预览…</div>`;

    modal(cur.name,
      `<div class="mat-preview">` +
        `<div class="mat-preview-meta"><span>${tx(headerMeta)}</span>` +
          `<label class="mat-scope-inline">作用域<select id="mat-scope-select">${scopeSelect}</select></label>` +
        `</div>` +
        renameRow +
        `<div class="mat-preview-acts">` +
          `<button type="button" class="primary" data-a="matCiteNow">@ 引用到 AI 对话</button>` +
          `<button type="button" data-a="matRenameOpen">重命名</button>` +
          `<button type="button" data-a="matCopyPublic"${cur.scope === 'public' ? ' hidden' : ''}>复制到公共资料</button>` +
          `<button type="button" data-a="matCopyDraft"${cur.scope === 'draft' || !draftId ? ' hidden' : ''}>复制到本稿</button>` +
          `<button type="button" class="danger" data-a="matDeleteConfirm">删除资料</button>` +
        `</div>` +
        `<div id="mat-del-confirm" class="mat-del-bar" hidden>` +
          `<span>确认删除资料「${tx(cur.name)}」？（不影响已有文章内容）</span>` +
          `<button type="button" class="danger" data-a="matDeleteDo">确认删除</button>` +
          `<button type="button" data-a="matDeleteCancel">取消</button>` +
        `</div>` +
        pdfBar +
        bodyPlaceholder +
      `</div>`,
      true
    );

    const scopeSel = $('#mat-scope-select');
    if (scopeSel) {
      scopeSel.onchange = async () => {
        const nextScope = scopeSel.value;
        const res = await moveMaterialScope(cur.id, nextScope, {
          sourceDraftId: draftId,
          sourceThreadId: threadId,
          draftId,
          threadId
        });
        cur = res.material;
        await onChanged?.();
        toast?.('已移至' + SCOPE_LABELS[cur.scope] + '资料');
        draw();
      };
    }

    on('matCiteNow', () => {
      onCite?.(cur, isPdf ? curPage : null);
      closeDialog();
    });
    on('matRenameOpen', () => { renameOpen = true; draw(); $('#mat-rename-input')?.focus(); });
    on('matRenameCancel', () => { renameOpen = false; draw(); });
    on('matRenameSave', async () => {
      const val = ($('#mat-rename-input')?.value || '').trim();
      if (!val) throw Error('名称不能为空');
      const res = await renameMaterial(cur.id, val, { draftId, threadId });
      cur = res.material;
      renameOpen = false;
      await onChanged?.();
      toast?.('资料已重命名');
      draw();
    });
    on('matCopyPublic', async () => {
      const res = await copyMaterialScope(cur.id, 'public', { sourceDraftId: draftId, sourceThreadId: threadId });
      await onChanged?.();
      toast?.(res.duplicate ? '公共资料库已存在相同文件' : '已复制到公共资料库');
    });
    on('matCopyDraft', async () => {
      const res = await copyMaterialScope(cur.id, 'draft', { sourceDraftId: draftId, sourceThreadId: threadId, draftId });
      await onChanged?.();
      toast?.(res.duplicate ? '本稿资料已存在相同文件' : '已复制到本稿资料');
    });
    on('matDeleteConfirm', () => { const el = $('#mat-del-confirm'); if (el) el.hidden = false; });
    on('matDeleteCancel', () => { const el = $('#mat-del-confirm'); if (el) el.hidden = true; });
    on('matDeleteDo', async () => {
      await deleteMaterial(cur.id, { draftId, threadId });
      await onChanged?.();
      closeDialog();
      toast?.('已删除资料');
    });
    on('matPrevPage', () => { if (curPage > 1) { curPage--; draw(); } });
    on('matNextPage', () => { if (curPage < (cur.pageCount || 1)) { curPage++; draw(); } });
    on('matModeVisual', () => { pdfViewMode = 'visual'; draw(); });
    on('matModeText', () => { pdfViewMode = 'text'; draw(); });

    const stage = $('#mat-preview-stage');
    if (!stage) return;
    try {
      if (isPdf && pdfViewMode === 'visual') {
        const rendered = await renderMaterialPdfPage(cur.fileKey, curPage, 1100);
        if (!$('#mat-preview-stage')) return;
        stage.innerHTML = `<img class="mat-pdf-img" src="${rendered.dataUrl}" alt="${at(cur.name)} 第 ${curPage} 页">`;
      } else if (isPdf) {
        const res = await readMaterialContent(cur.id, { draftId, threadId, page: curPage, limit: 12000 });
        if (!$('#mat-preview-stage')) return;
        const p = res.pages?.[0];
        stage.innerHTML = p?.text?.trim()
          ? `<pre class="mat-text-pre">${tx(p.text)}</pre>`
          : `<p class="mat-empty">本页无可读文本层（可能为扫描件或示意图），请切换至「页面图像」查看。</p>`;
      } else {
        const res = await readMaterialContent(cur.id, { draftId, threadId, offset: 0, limit: 16000 });
        if (!$('#mat-preview-stage')) return;
        stage.innerHTML = `<pre class="mat-text-pre">${tx(res.text || '（内容为空）')}</pre>` +
          (res.nextOffset ? `<p class="mat-more-note">仅展示前 16,000 字（共 ${res.totalChars} 字），Agent 将按需分段读取。</p>` : '');
      }
    } catch (e) {
      if ($('#mat-preview-stage')) {
        $('#mat-preview-stage').innerHTML = `<p class="mat-empty">预览加载失败：${tx(e.message || e)}</p>`;
      }
    }
  }

  draw();
}
