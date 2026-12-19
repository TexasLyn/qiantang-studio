/* 钱塘化韵 · Agent 会话状态与持久化存储 —— admin/agent-store.js
   结构化管理对话线程（items / history / permissionMode / pendingProposal / interactions / citations），
   并自动同步到服务端 SQLite（/api/threads）。删除会话不会影响草稿资料或公共资料。 */

import { request } from './model.js';
import { DEFAULT_PERMISSION_MODE, normalizePermissionMode } from './permissions.js';

const MODE_STORAGE_KEY = 'qt-agent-permission-mode';

export function loadSavedPermissionMode() {
  try {
    return normalizePermissionMode(localStorage.getItem(MODE_STORAGE_KEY) || DEFAULT_PERMISSION_MODE);
  } catch {
    return DEFAULT_PERMISSION_MODE;
  }
}

export function savePermissionMode(mode) {
  const m = normalizePermissionMode(mode);
  try { localStorage.setItem(MODE_STORAGE_KEY, m); } catch {}
  return m;
}

/* 确定性轻量文档指纹（FNV-1a 32-bit），用于刷新后检测待审阅提案是否发生版本冲突 */
export function hashDoc(doc) {
  let str = '';
  try {
    str = JSON.stringify({
      meta: doc?.meta || {},
      blocks: doc?.blocks || [],
      link: doc?.link || '',
      code: doc?.code || '',
      pdfs: doc?.pdfs || []
    });
  } catch {
    str = '';
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function createEmptyThread(draftId, permissionMode = loadSavedPermissionMode()) {
  const now = Date.now();
  return {
    id: typeof uid === 'function' ? uid('th') : 'th_' + now.toString(36) + Math.random().toString(36).slice(2, 6),
    draftId: draftId || '',
    title: '新对话',
    permissionMode: normalizePermissionMode(permissionMode),
    provider: '',
    createdAt: now,
    updatedAt: now,
    items: [],
    history: []
  };
}

function safeProposalSnapshot(prop) {
  if (!prop || typeof prop !== 'object') return null;
  try {
    const raw = JSON.stringify(prop);
    // 防止极端超大提案撑爆单条会话 2 MiB 上限
    if (raw.length > 900000) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function safeDebugSnapshot(dbg) {
  if (!dbg || typeof dbg !== 'object') return null;
  const cm = dbg.contextMetrics && typeof dbg.contextMetrics === 'object'
    ? {
        modelContextWindow: dbg.contextMetrics.modelContextWindow || 0,
        lastRequestPromptTokens: dbg.contextMetrics.lastRequestPromptTokens || 0,
        peakContextTokens: dbg.contextMetrics.peakContextTokens || 0,
        lastBreakdown: dbg.contextMetrics.lastBreakdown || null,
        compactionEvents: Array.isArray(dbg.contextMetrics.compactionEvents)
          ? dbg.contextMetrics.compactionEvents.slice(-24)
          : [],
        stepMetrics: Array.isArray(dbg.contextMetrics.stepMetrics)
          ? dbg.contextMetrics.stepMetrics.slice(-40)
          : []
      }
    : null;
  return {
    provider: dbg.provider || '',
    model: dbg.model || '',
    transport: dbg.transport || '',
    capabilities: dbg.capabilities || null,
    loadedSkills: Array.isArray(dbg.loadedSkills) ? dbg.loadedSkills.slice(0, 12) : [],
    contextSources: dbg.contextSources || null,
    contextMetrics: cm,
    toolCallsCount: dbg.toolCallsCount || 0,
    durationMs: dbg.durationMs || 0,
    deniedReasons: Array.isArray(dbg.deniedReasons) ? dbg.deniedReasons.slice(0, 20) : [],
    error: dbg.error ? String(dbg.error).slice(0, 400) : ''
  };
}

/* 安全读取未知对象字段（容忍抛错 getter / Proxy） */
function readField(obj, key) {
  try { return obj[key]; } catch { return undefined; }
}

function safeArray(value, max) {
  try {
    if (!Array.isArray(value)) return [];
    const len = readField(value, 'length');
    const n = typeof len === 'number' && Number.isFinite(len) ? Math.min(Math.max(0, Math.trunc(len)), max) : 0;
    const out = [];
    for (let i = 0; i < n; i++) out.push(readField(value, i));
    return out;
  } catch {
    return [];
  }
}

function safeString(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function safeInt(value, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0 } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const n = Math.trunc(value);
  return n < min || n > max ? fallback : n;
}

const CHECKPOINT_STAGE_RE = /^[a-z][a-z0-9_-]{0,31}$/i;
const MAX_CHECKPOINT_BYTES = 64000;

function uniqueIds(list, maxItemLen, maxItems) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const s = item.slice(0, maxItemLen);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

/* 有界、严格白名单、恶意类型容错的检查点快照：仅保留恢复所需字段，
   不携带审批/提案/未提交写操作，避免刷新或重启后重放。 */
export function sanitizeCheckpoint(cp, fallbackUpdatedAt = 0) {
  if (!cp || typeof cp !== 'object') return null;
  let isArray = true;
  try { isArray = Array.isArray(cp); } catch { return null; }
  if (isArray) return null;
  const rawStage = safeString(readField(cp, 'stage'), 32).trim();
  const loadedSkills = [];
  for (const item of safeArray(readField(cp, 'loadedSkills'), 32)) {
    if (!item || typeof item !== 'object') continue;
    const id = safeString(readField(item, 'id'), 120).trim();
    if (!id) continue;
    loadedSkills.push({ id, summary: safeString(readField(item, 'summary'), 500) });
  }
  const accessedResources = [];
  for (const item of safeArray(readField(cp, 'accessedResources'), 40)) {
    if (!item || typeof item !== 'object') continue;
    const id = safeString(readField(item, 'id'), 160).trim();
    if (!id) continue;
    const pageSet = new Set();
    for (const p of safeArray(readField(item, 'pages'), 64)) {
      if (typeof p === 'number' && Number.isSafeInteger(p) && p >= 0 && p <= 100000) pageSet.add(p);
    }
    accessedResources.push({
      id,
      name: safeString(readField(item, 'name'), 200).trim() || id,
      pages: [...pageSet].sort((a, b) => a - b)
    });
  }
  const updatedAt = safeInt(readField(cp, 'updatedAt'), { min: 0, fallback: 0 });
  const snapshot = {
    originalGoal: safeString(readField(cp, 'originalGoal'), 600),
    docVersion: safeInt(readField(cp, 'docVersion'), { min: 0, max: 1e9, fallback: 0 }),
    blockCount: safeInt(readField(cp, 'blockCount'), { min: 0, max: 1e9, fallback: 0 }),
    docChangeCount: safeInt(readField(cp, 'docChangeCount'), { min: 0, max: 1e9, fallback: 0 }),
    loadedSkills,
    accessedResources,
    keyChemicalFacts: uniqueIds(safeArray(readField(cp, 'keyChemicalFacts'), 28), 120, 28),
    completedSteps: uniqueIds(safeArray(readField(cp, 'completedSteps'), 24), 300, 24),
    pendingItems: uniqueIds(safeArray(readField(cp, 'pendingItems'), 8), 300, 8),
    updatedAt: updatedAt || safeInt(fallbackUpdatedAt, { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 }),
    stage: CHECKPOINT_STAGE_RE.test(rawStage) ? rawStage : ''
  };
  try {
    if (new TextEncoder().encode(JSON.stringify(snapshot)).length > MAX_CHECKPOINT_BYTES) return null;
  } catch {
    return null;
  }
  return snapshot;
}

/* 序列化用于落盘的线程对象（保留待审阅提案快照、交互历史、引用溯源与脱敏调试指标） */
export function serializeThread(thread) {
  const items = (thread.items || []).slice(-60).map(it => {
    if (it.type === 'user_message') {
      return {
        id: it.id,
        type: 'user_message',
        text: String(it.text || '').slice(0, 8000),
        fileName: it.fileName || '',
        skillHint: it.skillHint || '',
        selectionLabel: it.selectionLabel || '',
        references: Array.isArray(it.references) ? it.references.slice(0, 20) : [],
        createdAt: it.createdAt || Date.now()
      };
    }
    if (it.type === 'assistant_turn') {
      const steps = (it.steps || []).slice(-60).map(s => ({
        callId: s.callId,
        name: s.name,
        kind: s.kind || 'tool',
        argsPreview: String(s.argsPreview || '').slice(0, 400),
        status: s.status === 'running' ? 'aborted' : (s.status || 'ok'),
        summary: String(s.summary || '').slice(0, 300),
        durationMs: Number.isFinite(s.durationMs) ? s.durationMs : 0
      }));
      const status = (it.status === 'running' || it.status === 'waiting') ? 'aborted' : it.status;
      const proposal = it.changeState === 'pending' ? safeProposalSnapshot(it.pendingProposal) : null;
      return {
        id: it.id,
        type: 'assistant_turn',
        status,
        permissionMode: it.permissionMode || thread.permissionMode,
        steps,
        text: String(it.text || '').slice(0, 24000),
        error: it.error ? String(it.error).slice(0, 500) : '',
        usage: it.usage || null,
        stepCount: it.stepCount || 0,
        startedAt: it.startedAt || 0,
        finishedAt: it.finishedAt || 0,
        diff: Array.isArray(it.diff) ? it.diff.slice(0, 60) : [],
        changeState: it.changeState === 'pending' ? (proposal ? 'pending' : 'expired') : (it.changeState || 'none'),
        conflictReason: it.conflictReason || '',
        selectedDiffIds: Array.isArray(it.selectedDiffIds) ? it.selectedDiffIds.slice(0, 60) : null,
        pendingProposal: proposal,
        revertedIds: Array.isArray(it.revertedIds) ? it.revertedIds : [],
        approvals: Array.isArray(it.approvals) ? it.approvals.map(a => ({
          id: a.id,
          items: a.items || [],
          status: a.status === 'pending' ? 'denied' : a.status,
          reason: a.status === 'pending' ? '页面刷新导致等待审批中断' : (a.reason || '')
        })) : [],
        interactions: Array.isArray(it.interactions) ? it.interactions.map(ix => ({
          id: ix.id,
          spec: ix.spec,
          status: ix.status === 'pending' ? 'interrupted' : ix.status,
          display: Array.isArray(ix.display) ? ix.display : []
        })) : [],
        citations: Array.isArray(it.citations) ? it.citations.slice(0, 30) : [],
        checkpoint: sanitizeCheckpoint(readField(it, 'checkpoint'), it.finishedAt || it.startedAt || 0),
        debug: safeDebugSnapshot(it.debug),
        promptText: String(it.promptText || '').slice(0, 4000),
        hasExport: false
      };
    }
    return it;
  });

  return {
    id: thread.id,
    draftId: thread.draftId,
    title: String(thread.title || '新对话').slice(0, 120),
    permissionMode: normalizePermissionMode(thread.permissionMode),
    provider: thread.provider || '',
    createdAt: thread.createdAt || Date.now(),
    updatedAt: Date.now(),
    items,
    history: (thread.history || []).slice(-16)
  };
}

export async function listDraftThreads(draftId) {
  if (!draftId) return [];
  try {
    const res = await request('/api/threads?draftId=' + encodeURIComponent(draftId));
    return Array.isArray(res?.threads) ? res.threads : [];
  } catch {
    return [];
  }
}

export async function fetchThread(threadId) {
  if (!threadId) return null;
  const res = await request('/api/threads/' + encodeURIComponent(threadId));
  return res?.thread || null;
}

export async function persistThread(thread) {
  if (!thread?.id || !thread?.draftId || !thread.items?.length) return null;
  const body = serializeThread(thread);
  return request('/api/threads/' + encodeURIComponent(thread.id), 'PUT', {
    draftId: thread.draftId,
    title: body.title,
    thread: body
  });
}

export async function removeThread(threadId) {
  if (!threadId) return null;
  return request('/api/threads/' + encodeURIComponent(threadId), 'DELETE');
}
