/* 钱塘化韵 · 统一资料系统服务端模块 —— 官网/materials-service.js
   支持三种生命周期作用域：
   - temp（临时附件，绑定当前 draft_id + thread_id）
   - draft（草稿资料，绑定当前 draft_id）
   - public（公共参考资料，跨文章长期复用）
   内置文件类型魔数校验、路径安全、作用域访问隔离、去重检测与分页/检索读取。 */

import fs from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const SCOPES = new Set(['temp', 'draft', 'public']);
const ID_RE = /^[\w-]{4,80}$/;
const FILE_KEY_RE = /^[a-f0-9]{64}\.(pdf|png|jpg|webp|docx|md|txt)$/;

const EXT_LIMITS = {
  pdf: 80 * 1024 * 1024,
  docx: 80 * 1024 * 1024,
  png: 20 * 1024 * 1024,
  jpg: 20 * 1024 * 1024,
  webp: 20 * 1024 * 1024,
  md: 4 * 1024 * 1024,
  txt: 4 * 1024 * 1024
};

const EXT_MIME = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown',
  txt: 'text/plain'
};

export function initMaterialsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS materials(
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      draft_id TEXT NOT NULL DEFAULT '',
      thread_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      ext TEXT NOT NULL,
      file_key TEXT NOT NULL,
      size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 0,
      extracted_text TEXT NOT NULL DEFAULT '',
      pages_json TEXT NOT NULL DEFAULT '[]',
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_materials_scope ON materials(scope, draft_id, thread_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_materials_hash ON materials(sha256);
  `);
}

export function sanitizeFileName(raw) {
  let name = String(raw || '').trim();
  // 剥离路径分隔符与控制字符，防范路径遍历
  name = name.replace(/[/\\]/g, '_').replace(/\.\.+/g, '.').replace(/[\x00-\x1f\x7f]/g, '');
  name = name.slice(0, 150).trim();
  return name || '未命名资料';
}

export function detectMaterialFile(buffer, rawName = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { error: '文件内容为空' };
  }
  const sig = buffer.subarray(0, 12).toString('hex');
  const lower = String(rawName || '').toLowerCase();
  let ext = '';

  if (sig.startsWith('255044462d')) ext = 'pdf';
  else if (sig.startsWith('89504e470d0a1a0a')) ext = 'png';
  else if (sig.startsWith('ffd8ff')) ext = 'jpg';
  else if (sig.startsWith('52494646') && sig.endsWith('57454250')) ext = 'webp';
  else if (sig.startsWith('504b0304') && lower.endsWith('.docx')) ext = 'docx';
  else if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) {
    // 校验纯文本不含空字节或过多控制字符
    const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
    if (sample.includes(0)) return { error: '文本文件包含二进制空字节，已拒绝' };
    ext = lower.endsWith('.txt') ? 'txt' : 'md';
  }

  if (!ext) {
    return { error: '仅支持 PDF、PNG、JPEG、WebP、DOCX、Markdown、TXT 文件' };
  }
  const maxBytes = EXT_LIMITS[ext];
  if (buffer.length > maxBytes) {
    return { error: `${ext.toUpperCase()} 文件超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MiB）` };
  }
  return { ext, mime: EXT_MIME[ext] };
}

export function canAccessMaterial(row, { draftId = '', threadId = '' } = {}) {
  if (!row) return false;
  if (row.scope === 'public') return true;
  if (row.scope === 'draft') return !!draftId && row.draft_id === draftId;
  if (row.scope === 'temp') return !!draftId && !!threadId && row.draft_id === draftId && row.thread_id === threadId;
  return false;
}

function parseJsonSafe(raw, fallback) {
  try {
    const v = JSON.parse(raw);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

function toPublicSummary(row) {
  const meta = parseJsonSafe(row.meta_json, {});
  const pages = parseJsonSafe(row.pages_json, []);
  const isImage = ['png', 'jpg', 'webp'].includes(row.ext);
  const needsVisualPages = Array.isArray(pages)
    ? pages.filter(p => p && p.needsVisual).map(p => p.page)
    : [];
  return {
    id: row.id,
    scope: row.scope,
    draftId: row.draft_id,
    threadId: row.thread_id,
    name: row.name,
    mime: row.mime,
    ext: row.ext,
    fileKey: row.file_key,
    size: row.size,
    sha256: row.sha256,
    pageCount: row.page_count,
    textLength: (row.extracted_text || '').length,
    hasVisual: isImage || row.ext === 'pdf',
    needsVisualPages,
    meta,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function normalizePages(pages) {
  if (!Array.isArray(pages)) return [];
  const out = [];
  for (const p of pages.slice(0, 500)) {
    if (!p || typeof p !== 'object') continue;
    const page = Number(p.page);
    if (!Number.isInteger(page) || page < 1) continue;
    const text = String(p.text || '').slice(0, 24000);
    out.push({
      page,
      text,
      charCount: text.trim().length,
      needsVisual: typeof p.needsVisual === 'boolean' ? p.needsVisual : text.trim().length < 30
    });
  }
  return out;
}

function queryAuthorizedRows(db, { draftId = '', threadId = '', scope = 'all' }) {
  const rows = [];
  if (scope === 'all' || scope === 'temp') {
    if (draftId && threadId) {
      rows.push(...db.prepare(
        "SELECT * FROM materials WHERE scope='temp' AND draft_id=? AND thread_id=? ORDER BY updated_at DESC"
      ).all(draftId, threadId));
    }
  }
  if (scope === 'all' || scope === 'draft') {
    if (draftId) {
      rows.push(...db.prepare(
        "SELECT * FROM materials WHERE scope='draft' AND draft_id=? ORDER BY updated_at DESC"
      ).all(draftId));
    }
  }
  if (scope === 'all' || scope === 'public') {
    rows.push(...db.prepare(
      "SELECT * FROM materials WHERE scope='public' ORDER BY updated_at DESC"
    ).all());
  }
  return rows;
}

function makeSnippet(text, terms, radius = 90) {
  const src = String(text || '');
  if (!src) return '';
  const low = src.toLowerCase();
  let pos = -1;
  for (const t of terms) {
    const idx = low.indexOf(t);
    if (idx >= 0 && (pos < 0 || idx < pos)) pos = idx;
  }
  if (pos < 0) return src.slice(0, radius * 2).replace(/\s+/g, ' ').trim();
  const start = Math.max(0, pos - radius);
  const end = Math.min(src.length, pos + radius + 40);
  const body = src.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + body + (end < src.length ? '…' : '');
}

function searchMaterials(rows, rawQuery, limit = 20) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/).filter(Boolean).slice(0, 8);
  const hits = [];

  for (const row of rows) {
    const nameLow = row.name.toLowerCase();
    const nameScore = terms.reduce((n, t) => n + (nameLow.includes(t) ? 5 : 0), 0);
    const pages = parseJsonSafe(row.pages_json, []);

    if (Array.isArray(pages) && pages.length) {
      let pageHits = 0;
      for (const p of pages) {
        const low = String(p.text || '').toLowerCase();
        const score = terms.reduce((n, t) => n + (low.includes(t) ? 2 : 0), 0);
        if (score > 0) {
          pageHits++;
          hits.push({
            materialId: row.id,
            name: row.name,
            scope: row.scope,
            ext: row.ext,
            page: p.page,
            snippet: makeSnippet(p.text, terms),
            score: score + nameScore
          });
          if (pageHits >= 4) break;
        }
      }
      if (!pageHits && nameScore > 0) {
        hits.push({
          materialId: row.id,
          name: row.name,
          scope: row.scope,
          ext: row.ext,
          page: 1,
          snippet: makeSnippet(pages[0]?.text || row.name, terms),
          score: nameScore
        });
      }
    } else {
      const text = row.extracted_text || '';
      const low = text.toLowerCase();
      const textScore = terms.reduce((n, t) => n + (low.includes(t) ? 2 : 0), 0);
      if (nameScore + textScore > 0) {
        hits.push({
          materialId: row.id,
          name: row.name,
          scope: row.scope,
          ext: row.ext,
          page: null,
          snippet: makeSnippet(text || row.name, terms),
          score: nameScore + textScore
        });
      }
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

function validateScopeBinding(scope, draftId, threadId, fail) {
  if (!SCOPES.has(scope)) fail(400, '资料作用域必须是 temp、draft 或 public');
  if (scope === 'public') return { scope: 'public', draftId: '', threadId: '' };
  if (!ID_RE.test(draftId || '')) fail(400, '该作用域需要有效的 draftId');
  if (scope === 'draft') return { scope: 'draft', draftId, threadId: '' };
  if (!ID_RE.test(threadId || '')) fail(400, '临时附件需要有效的 threadId');
  return { scope: 'temp', draftId, threadId };
}

export async function handleMaterialsRoute(req, res, { db, dataDir, read, send, fail, hash }) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const method = req.method;
  const filePath = key => join(dataDir, 'files', key);

  // 1. 二进制/文本文件上传（内容寻址）
  if (path === '/api/materials/file' && method === 'POST') {
    const rawName = decodeURIComponent(req.headers['x-file-name'] || 'upload');
    const b = await read(req, 80 * 1024 * 1024);
    const det = detectMaterialFile(b, rawName);
    if (det.error) fail(400, det.error);
    const sha256 = hash(b).toString('hex');
    const fileKey = sha256 + '.' + det.ext;
    if (!fs.existsSync(filePath(fileKey))) {
      fs.writeFileSync(filePath(fileKey), b);
    }
    return send({
      fileKey,
      sha256,
      size: b.length,
      ext: det.ext,
      mime: det.mime
    });
  }

  // 2. 检索可访问资料
  if (path === '/api/materials/search' && method === 'GET') {
    const draftId = url.searchParams.get('draftId') || '';
    const threadId = url.searchParams.get('threadId') || '';
    const scope = url.searchParams.get('scope') || 'all';
    const q = url.searchParams.get('q') || '';
    const materialId = url.searchParams.get('materialId') || '';
    if (scope !== 'all' && !SCOPES.has(scope)) fail(400, '不支持的作用域过滤');
    let rows = queryAuthorizedRows(db, { draftId, threadId, scope });
    if (materialId) {
      const target = db.prepare('SELECT * FROM materials WHERE id=?').get(materialId);
      if (!target) fail(404, '资料不存在');
      if (!canAccessMaterial(target, { draftId, threadId })) fail(403, '无权访问该作用域的资料');
      rows = [target];
    }
    return send({ hits: searchMaterials(rows, q) });
  }

  // 3. 列出资料 / 创建资料记录
  if (path === '/api/materials') {
    if (method === 'GET') {
      const draftId = url.searchParams.get('draftId') || '';
      const threadId = url.searchParams.get('threadId') || '';
      const scope = url.searchParams.get('scope') || 'all';
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      if (scope !== 'all' && !SCOPES.has(scope)) fail(400, '不支持的作用域过滤');
      let rows = queryAuthorizedRows(db, { draftId, threadId, scope });
      if (q) {
        rows = rows.filter(r =>
          r.name.toLowerCase().includes(q) || (r.extracted_text || '').toLowerCase().includes(q)
        );
      }
      return send({ materials: rows.map(toPublicSummary) });
    }
    if (method === 'POST') {
      const raw = await read(req, 6 * 1024 * 1024);
      let input;
      try { input = JSON.parse(raw); } catch { fail(400, '无法读取资料元数据'); }
      const bound = validateScopeBinding(input.scope, input.draftId, input.threadId, fail);
      const fileKey = String(input.fileKey || '');
      if (!FILE_KEY_RE.test(fileKey) || !fs.existsSync(filePath(fileKey))) {
        fail(400, '资料文件不存在或标识无效');
      }
      const ext = fileKey.split('.').pop();
      const sha256 = fileKey.split('.')[0];
      const name = sanitizeFileName(input.name);
      const size = Math.max(0, Number(input.size) || fs.statSync(filePath(fileKey)).size);
      const pages = normalizePages(input.pages);
      const extractedText = typeof input.extractedText === 'string'
        ? input.extractedText.slice(0, 600000)
        : pages.map(p => `[第 ${p.page} 页]\n${p.text}`).join('\n\n').slice(0, 600000);
      const pageCount = Number.isInteger(input.pageCount) && input.pageCount >= 0
        ? input.pageCount
        : pages.length;
      const meta = (input.meta && typeof input.meta === 'object' && !Array.isArray(input.meta))
        ? input.meta
        : {};

      // 同作用域去重检测
      const existing = bound.scope === 'public'
        ? db.prepare("SELECT * FROM materials WHERE scope='public' AND sha256=?").get(sha256)
        : bound.scope === 'draft'
          ? db.prepare("SELECT * FROM materials WHERE scope='draft' AND draft_id=? AND sha256=?").get(bound.draftId, sha256)
          : db.prepare("SELECT * FROM materials WHERE scope='temp' AND draft_id=? AND thread_id=? AND sha256=?").get(bound.draftId, bound.threadId, sha256);

      if (existing && !input.allowDuplicate) {
        return send({ duplicate: true, material: toPublicSummary(existing) });
      }

      const id = 'mat_' + Date.now().toString(36) + '_' + randomBytes(4).toString('hex');
      const now = Date.now();
      db.prepare(`
        INSERT INTO materials(id,scope,draft_id,thread_id,name,mime,ext,file_key,size,sha256,page_count,extracted_text,pages_json,meta_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        id, bound.scope, bound.draftId, bound.threadId, name,
        EXT_MIME[ext] || 'application/octet-stream', ext, fileKey, size, sha256,
        pageCount, extractedText, JSON.stringify(pages), JSON.stringify(meta), now, now
      );
      const created = db.prepare('SELECT * FROM materials WHERE id=?').get(id);
      return send({ duplicate: false, material: toPublicSummary(created) }, 201);
    }
  }

  // 4. 复制资料到另一作用域
  const copyMatch = path.match(/^\/api\/materials\/([\w-]{4,80})\/copy$/);
  if (copyMatch && method === 'POST') {
    const id = copyMatch[1];
    const raw = await read(req, 128 * 1024);
    let input;
    try { input = JSON.parse(raw); } catch { fail(400, '请求格式错误'); }
    const row = db.prepare('SELECT * FROM materials WHERE id=?').get(id);
    if (!row) fail(404, '资料不存在');
    if (!canAccessMaterial(row, { draftId: input.sourceDraftId || input.draftId || '', threadId: input.sourceThreadId || input.threadId || '' })) {
      fail(403, '无权访问该作用域的资料');
    }
    const bound = validateScopeBinding(input.scope, input.draftId, input.threadId, fail);
    const existing = bound.scope === 'public'
      ? db.prepare("SELECT * FROM materials WHERE scope='public' AND sha256=?").get(row.sha256)
      : bound.scope === 'draft'
        ? db.prepare("SELECT * FROM materials WHERE scope='draft' AND draft_id=? AND sha256=?").get(bound.draftId, row.sha256)
        : db.prepare("SELECT * FROM materials WHERE scope='temp' AND draft_id=? AND thread_id=? AND sha256=?").get(bound.draftId, bound.threadId, row.sha256);
    if (existing) return send({ duplicate: true, material: toPublicSummary(existing) });

    const newId = 'mat_' + Date.now().toString(36) + '_' + randomBytes(4).toString('hex');
    const now = Date.now();
    const newName = input.name ? sanitizeFileName(input.name) : row.name;
    db.prepare(`
      INSERT INTO materials(id,scope,draft_id,thread_id,name,mime,ext,file_key,size,sha256,page_count,extracted_text,pages_json,meta_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      newId, bound.scope, bound.draftId, bound.threadId, newName,
      row.mime, row.ext, row.file_key, row.size, row.sha256,
      row.page_count, row.extracted_text, row.pages_json, row.meta_json, now, now
    );
    return send({ duplicate: false, material: toPublicSummary(db.prepare('SELECT * FROM materials WHERE id=?').get(newId)) }, 201);
  }

  // 5. 单条资料详情/分页读取/重命名/移动作用域/删除
  const itemMatch = path.match(/^\/api\/materials\/([\w-]{4,80})$/);
  if (itemMatch) {
    const id = itemMatch[1];
    const row = db.prepare('SELECT * FROM materials WHERE id=?').get(id);
    if (!row) fail(404, '资料不存在');

    if (method === 'GET') {
      const draftId = url.searchParams.get('draftId') || '';
      const threadId = url.searchParams.get('threadId') || '';
      if (!canAccessMaterial(row, { draftId, threadId })) {
        fail(403, '无权访问该作用域的资料');
      }
      const summary = toPublicSummary(row);
      const pages = parseJsonSafe(row.pages_json, []);
      const mode = url.searchParams.get('mode') || 'meta';
      if (mode === 'meta') {
        const pageIndex = Array.isArray(pages)
          ? pages.map(p => ({ page: p.page, charCount: p.charCount ?? String(p.text || '').trim().length, needsVisual: !!p.needsVisual }))
          : [];
        return send({ material: summary, pageIndex });
      }
      // 按页读取（PDF）或按字符偏移读取（文本/Word/Markdown）
      const pageParam = Number(url.searchParams.get('page'));
      const startPage = Number(url.searchParams.get('startPage'));
      const endPage = Number(url.searchParams.get('endPage'));
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      const limit = Math.max(200, Math.min(20000, Number(url.searchParams.get('limit')) || 6000));

      if (Array.isArray(pages) && pages.length && (Number.isInteger(pageParam) && pageParam > 0 || Number.isInteger(startPage) && startPage > 0)) {
        const from = Number.isInteger(pageParam) && pageParam > 0 ? pageParam : startPage;
        const to = Number.isInteger(pageParam) && pageParam > 0
          ? pageParam
          : Math.min(pages.length, Number.isInteger(endPage) && endPage >= from ? endPage : from + 2);
        const picked = [];
        let chars = 0;
        for (const p of pages) {
          if (p.page < from || p.page > to) continue;
          const t = String(p.text || '').slice(0, limit);
          if (picked.length && chars + t.length > limit) break;
          picked.push({ page: p.page, text: t, needsVisual: !!p.needsVisual, truncated: String(p.text || '').length > t.length });
          chars += t.length;
        }
        const lastPage = picked.at(-1)?.page || from;
        return send({
          material: summary,
          pages: picked,
          totalPages: pages.length,
          nextPage: lastPage < pages.length ? lastPage + 1 : null
        });
      }

      const full = row.extracted_text || '';
      const slice = full.slice(offset, offset + limit);
      return send({
        material: summary,
        text: slice,
        offset,
        totalChars: full.length,
        nextOffset: offset + slice.length < full.length ? offset + slice.length : null
      });
    }

    if (method === 'PATCH') {
      const raw = await read(req, 6 * 1024 * 1024);
      let input;
      try { input = JSON.parse(raw); } catch { fail(400, '请求格式错误'); }
      const authDraft = input.sourceDraftId || input.draftId || row.draft_id;
      const authThread = input.sourceThreadId || input.threadId || row.thread_id;
      if (!canAccessMaterial(row, { draftId: authDraft, threadId: authThread })) {
        fail(403, '无权修改该作用域的资料');
      }
      let nextScope = row.scope, nextDraft = row.draft_id, nextThread = row.thread_id;
      if (input.scope !== undefined) {
        const bound = validateScopeBinding(input.scope, input.draftId ?? row.draft_id, input.threadId ?? row.thread_id, fail);
        nextScope = bound.scope;
        nextDraft = bound.draftId;
        nextThread = bound.threadId;
      }
      const nextName = input.name !== undefined ? sanitizeFileName(input.name) : row.name;
      const nextPages = input.pages !== undefined ? JSON.stringify(normalizePages(input.pages)) : row.pages_json;
      const nextText = input.extractedText !== undefined ? String(input.extractedText).slice(0, 600000) : row.extracted_text;
      const nextPageCount = Number.isInteger(input.pageCount) ? input.pageCount : row.page_count;
      const now = Date.now();
      db.prepare(`
        UPDATE materials SET scope=?, draft_id=?, thread_id=?, name=?, page_count=?, extracted_text=?, pages_json=?, updated_at=? WHERE id=?
      `).run(nextScope, nextDraft, nextThread, nextName, nextPageCount, nextText, nextPages, now, id);
      return send({ material: toPublicSummary(db.prepare('SELECT * FROM materials WHERE id=?').get(id)) });
    }

    if (method === 'DELETE') {
      const draftId = url.searchParams.get('draftId') || '';
      const threadId = url.searchParams.get('threadId') || '';
      if (!canAccessMaterial(row, { draftId, threadId })) {
        fail(403, '无权删除该作用域的资料');
      }
      db.prepare('DELETE FROM materials WHERE id=?').run(id);
      return send({ ok: true });
    }
  }

  return false;
}
