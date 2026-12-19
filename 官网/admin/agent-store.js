/* 钱塘化韵 · Agent 会话状态与持久化存储 —— admin/agent-store.js
   结构化管理对话线程（items / history / permissionMode / proposals / snapshots），
   并自动同步到服务端 SQLite（/api/threads）。 */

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

/* 序列化用于落盘的线程对象（剥离不可持久化的 File/Promise/超大中间对象，保留完整可读轨迹与摘要） */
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
        changeState: it.changeState === 'pending' ? 'expired' : (it.changeState || 'none'),
        revertedIds: Array.isArray(it.revertedIds) ? it.revertedIds : [],
        approvals: Array.isArray(it.approvals) ? it.approvals.map(a => ({
          id: a.id,
          items: a.items || [],
          status: a.status === 'pending' ? 'denied' : a.status,
          reason: a.reason || ''
        })) : [],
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
