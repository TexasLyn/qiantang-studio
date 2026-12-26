/* 钱塘化韵 · 前端统一资料客户端与离线解析器 —— admin/materials.js
   负责多格式文件上传（PDF/PNG/JPEG/WebP/DOCX/MD/TXT）、PDF 按页文本抽取、
   DOCX/MD/TXT 解析、作用域移动/复制、去重检测与按需单页视觉渲染。
   上传到资料库绝不自动修改文章画布。 */

import { request, media } from './model.js';

export const SCOPE_LABELS = Object.freeze({
  temp: '临时',
  draft: '本稿',
  public: '公共'
});

export const ACCEPTED_MATERIAL_EXTS = '.pdf,.png,.jpg,.jpeg,.webp,.docx,.md,.markdown,.txt';

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

export function isSupportedMaterialFile(file) {
  if (!file || typeof file.name !== 'string') return false;
  const n = file.name.toLowerCase();
  if (/\.(pdf|png|jpe?g|webp|docx|md|markdown|txt)$/i.test(n)) return true;
  return /^(application\/pdf|image\/(png|jpeg|webp)|text\/(plain|markdown))$/.test(file.type || '');
}

async function getPdfjs() {
  const pdfjs = await import('/pdf/build/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf/build/pdf.worker.min.mjs';
  return pdfjs;
}

async function extractPdfTextPages(file, onProgress, signal) {
  const pdfjs = await getPdfjs();
  const data = await file.arrayBuffer();
  signal?.throwIfAborted?.();
  const task = pdfjs.getDocument({
    data,
    cMapUrl: '/pdf/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdf/standard_fonts/',
    wasmUrl: '/pdf/wasm/',
    isEvalSupported: false,
    enableScripting: false
  });
  const onAbort = () => task.destroy();
  signal?.addEventListener?.('abort', onAbort, { once: true });
  try {
    const pdf = await task.promise;
    const total = Math.min(pdf.numPages, 200);
    const pages = [];
    for (let i = 1; i <= total; i++) {
      signal?.throwIfAborted?.();
      onProgress?.(`解析第 ${i}/${total} 页`);
      const page = await pdf.getPage(i);
      try {
        const content = await page.getTextContent();
        const text = content.items.map(t => t.str + (t.hasEOL ? '\n' : ' ')).join('').slice(0, 20000);
        pages.push({
          page: i,
          text,
          charCount: text.trim().length,
          needsVisual: text.trim().length < 30
        });
      } finally {
        page.cleanup();
      }
    }
    return { pageCount: pdf.numPages, pages };
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
    await task.destroy();
  }
}

async function extractImageMeta(file) {
  try {
    const bm = await createImageBitmap(file);
    const meta = { natW: bm.width, natH: bm.height };
    bm.close();
    return meta;
  } catch {
    return {};
  }
}

async function uploadRawFile(file, signal) {
  const r = await fetch('/api/materials/file', {
    method: 'POST',
    headers: {
      'X-Studio': '1',
      'X-File-Name': encodeURIComponent(file.name || 'upload')
    },
    body: file,
    signal
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error || '文件上传失败');
  return data;
}

export async function uploadMaterial(file, { scope = 'temp', draftId = '', threadId = '', onProgress, signal } = {}) {
  if (!isSupportedMaterialFile(file)) {
    throw Error(`不支持的文件格式：${file?.name || '未知文件'}`);
  }
  onProgress?.('上传中…');
  const uploaded = await uploadRawFile(file, signal);
  signal?.throwIfAborted?.();

  let pageCount = 0;
  let pages = [];
  let extractedText = '';
  let meta = {};

  if (uploaded.ext === 'pdf') {
    const res = await extractPdfTextPages(file, onProgress, signal);
    pageCount = res.pageCount;
    pages = res.pages;
    extractedText = pages.map(p => `[第 ${p.page} 页]\n${p.text}`).join('\n\n');
  } else if (uploaded.ext === 'docx') {
    onProgress?.('提取 Word 内容…');
    extractedText = typeof extractDocxMarkdown === 'function' ? await extractDocxMarkdown(file) : '';
  } else if (uploaded.ext === 'md' || uploaded.ext === 'txt') {
    onProgress?.('读取文本…');
    extractedText = (await file.text()).slice(0, 600000);
  } else if (['png', 'jpg', 'webp'].includes(uploaded.ext)) {
    meta = await extractImageMeta(file);
  }

  onProgress?.('登记资料…');
  const created = await request('/api/materials', 'POST', {
    scope,
    draftId,
    threadId,
    name: file.name,
    fileKey: uploaded.fileKey,
    size: uploaded.size,
    pageCount,
    extractedText,
    pages,
    meta
  }, signal);
  onProgress?.('已完成');
  return created;
}

export async function listMaterials({ draftId = '', threadId = '', scope = 'all', q = '' } = {}, signal) {
  const qs = new URLSearchParams();
  if (draftId) qs.set('draftId', draftId);
  if (threadId) qs.set('threadId', threadId);
  if (scope) qs.set('scope', scope);
  if (q) qs.set('q', q);
  const res = await request('/api/materials?' + qs.toString(), 'GET', undefined, signal);
  return Array.isArray(res?.materials) ? res.materials : [];
}

export async function searchMaterials({ draftId = '', threadId = '', q = '', scope = 'all', materialId = '' } = {}, signal) {
  const qs = new URLSearchParams({ q, scope });
  if (draftId) qs.set('draftId', draftId);
  if (threadId) qs.set('threadId', threadId);
  if (materialId) qs.set('materialId', materialId);
  const res = await request('/api/materials/search?' + qs.toString(), 'GET', undefined, signal);
  return Array.isArray(res?.hits) ? res.hits : [];
}

export async function getMaterialInfo(id, { draftId = '', threadId = '' } = {}, signal) {
  const qs = new URLSearchParams({ mode: 'meta' });
  if (draftId) qs.set('draftId', draftId);
  if (threadId) qs.set('threadId', threadId);
  return request('/api/materials/' + encodeURIComponent(id) + '?' + qs.toString(), 'GET', undefined, signal);
}

export async function readMaterialContent(id, { draftId = '', threadId = '', page, startPage, endPage, offset, limit } = {}, signal) {
  const qs = new URLSearchParams({ mode: 'read' });
  if (draftId) qs.set('draftId', draftId);
  if (threadId) qs.set('threadId', threadId);
  if (Number.isInteger(page) && page > 0) qs.set('page', String(page));
  if (Number.isInteger(startPage) && startPage > 0) qs.set('startPage', String(startPage));
  if (Number.isInteger(endPage) && endPage > 0) qs.set('endPage', String(endPage));
  if (Number.isInteger(offset) && offset >= 0) qs.set('offset', String(offset));
  if (Number.isInteger(limit) && limit > 0) qs.set('limit', String(limit));
  return request('/api/materials/' + encodeURIComponent(id) + '?' + qs.toString(), 'GET', undefined, signal);
}

export async function renameMaterial(id, name, { draftId = '', threadId = '' } = {}) {
  return request('/api/materials/' + encodeURIComponent(id), 'PATCH', {
    name,
    sourceDraftId: draftId,
    sourceThreadId: threadId
  });
}

export async function moveMaterialScope(id, scope, { sourceDraftId = '', sourceThreadId = '', draftId = '', threadId = '' } = {}) {
  return request('/api/materials/' + encodeURIComponent(id), 'PATCH', {
    scope,
    sourceDraftId,
    sourceThreadId,
    draftId,
    threadId
  });
}

export async function copyMaterialScope(id, scope, { sourceDraftId = '', sourceThreadId = '', draftId = '', threadId = '' } = {}) {
  return request('/api/materials/' + encodeURIComponent(id) + '/copy', 'POST', {
    scope,
    sourceDraftId,
    sourceThreadId,
    draftId,
    threadId
  });
}

export async function deleteMaterial(id, { draftId = '', threadId = '' } = {}) {
  const qs = new URLSearchParams();
  if (draftId) qs.set('draftId', draftId);
  if (threadId) qs.set('threadId', threadId);
  return request('/api/materials/' + encodeURIComponent(id) + '?' + qs.toString(), 'DELETE');
}

const MAX_VISION_IMAGE_BYTES = 420 * 1024;

function dataUrlToParts(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!m) throw Error('图像编码失败');
  const mimeType = m[1];
  const base64 = m[2];
  const bytes = Math.floor((base64.length * 3) / 4);
  return { dataUrl, mimeType, base64, bytes };
}

function encodeCanvasWithinBudget(canvas, maxBytes = MAX_VISION_IMAGE_BYTES) {
  const qualities = [0.85, 0.74, 0.62, 0.5];
  let best = null;
  for (const q of qualities) {
    best = dataUrlToParts(canvas.toDataURL('image/jpeg', q));
    if (best.bytes <= maxBytes) return { ...best, width: canvas.width, height: canvas.height };
  }
  // 若仍然偏大则等比降采样一次，保障视觉请求体可控
  const scale = Math.max(0.5, Math.sqrt(maxBytes / Math.max(best.bytes, 1)));
  const small = document.createElement('canvas');
  try {
    small.width = Math.max(320, Math.round(canvas.width * scale));
    small.height = Math.max(240, Math.round(canvas.height * scale));
    small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
    const out = dataUrlToParts(small.toDataURL('image/jpeg', 0.72));
    return { ...out, width: small.width, height: small.height };
  } finally {
    small.width = small.height = 0;
  }
}

/* 按需将 PDF 指定页渲染为视觉图像（供资料预览与多模态视觉模型输入，绝不改动文章画布） */
export async function renderMaterialPdfPage(fileKey, pageNum = 1, maxWidth = 1280, signal) {
  const res = await fetch(media(fileKey), { signal });
  if (!res.ok) throw Error('无法读取 PDF 原件');
  const data = await res.arrayBuffer();
  signal?.throwIfAborted?.();
  const pdfjs = await getPdfjs();
  const task = pdfjs.getDocument({
    data,
    cMapUrl: '/pdf/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdf/standard_fonts/',
    wasmUrl: '/pdf/wasm/',
    isEvalSupported: false,
    enableScripting: false
  });
  const onAbort = () => task.destroy();
  signal?.addEventListener?.('abort', onAbort, { once: true });
  try {
    const pdf = await task.promise;
    const target = Math.max(1, Math.min(pdf.numPages, Number(pageNum) || 1));
    const page = await pdf.getPage(target);
    const canvas = document.createElement('canvas');
    try {
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(maxWidth / base.width, 2.2);
      const viewport = page.getViewport({ scale });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      const encoded = encodeCanvasWithinBudget(canvas);
      return { page: target, totalPages: pdf.numPages, ...encoded };
    } finally {
      canvas.width = canvas.height = 0;
      page.cleanup();
    }
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
    await task.destroy();
  }
}

/* 将资料库图片或画布素材按分辨率与体积预算编码为视觉输入帧 */
export async function renderImageSourceForVision(src, maxWidth = 1280, signal) {
  signal?.throwIfAborted?.();
  const res = await fetch(src, { signal });
  if (!res.ok) throw Error('无法读取图片资源');
  const blob = await res.blob();
  signal?.throwIfAborted?.();
  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(Error('无法解码图片资源'));
      el.src = objUrl;
    });
    signal?.throwIfAborted?.();
    const natW = img.naturalWidth || 1;
    const natH = img.naturalHeight || 1;
    const scale = Math.min(1, maxWidth / Math.max(natW, natH));
    const canvas = document.createElement('canvas');
    try {
      canvas.width = Math.max(1, Math.round(natW * scale));
      canvas.height = Math.max(1, Math.round(natH * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return encodeCanvasWithinBudget(canvas);
    } finally {
      canvas.width = canvas.height = 0;
    }
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

export async function renderMaterialImageForVision(fileKey, maxWidth = 1280, signal) {
  return renderImageSourceForVision(media(fileKey), maxWidth, signal);
}

/* 取回资料库里的原始文件为 File 对象（供用户/Agent 明确导入画布时复用 ingest） */
export async function fetchMaterialAsFile(material, signal) {
  const res = await fetch(media(material.fileKey), { signal });
  if (!res.ok) throw Error('无法读取资料原件');
  const blob = await res.blob();
  return new File([blob], material.name, { type: material.mime || blob.type });
}
