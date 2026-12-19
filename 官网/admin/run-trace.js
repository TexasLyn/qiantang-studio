const SENSITIVE_KEY_SUFFIXES = [
  'password', 'passwd', 'pwd', 'secret', 'apikey', 'accesstoken', 'refreshtoken',
  'idtoken', 'authtoken', 'sessionid', 'sessionkey', 'authorization', 'cookie',
  'credential', 'credentials', 'privatekey', 'token',
];

const STRING_PATTERNS = [
  [/(?:access|refresh|id)[_-]?token["']?\s*[:=]\s*["']?[^&\s"',}]+/gi,'[REDACTED]'],
  [/\b(?:gh[pousr]_|github_pat_|ya29\.|xox[baprs]-|AIza)[\w.\-]+/g, '[REDACTED]'],
  [/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/g, '[REDACTED]'],
  [/(?:cookie|authorization)\s*:\s*[^\r\n]+/gi, '[REDACTED]'],
  [/((?:password|passwd|secret|api[_ -]?key|(?:access|refresh|id)?[_-]?token)\s*[:=]\s*)[^"'&\s,}]+/gi,'$1[REDACTED]'],
  [/Bearer\s+[A-Za-z0-9._\-+/=]{6,}/gi, 'Bearer [REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[JWT_OMITTED]'],
  [/data:[^;\s]{1,64};base64,[A-Za-z0-9+/=\s]{20,}/gi, '[BASE64_OMITTED]'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[API_KEY_OMITTED]'],
  [/((["']?)(?:password|passwd|secret|token|api[_-]?key|authorization)\2\s*[:=]\s*(["']))[^"']*(\3)/gi, '$1[REDACTED]$4'],
  [/((?:password|passwd|secret|api[_-]?key|access_?token)=)[^&\s]+/gi, '$1[REDACTED]'],
  [/(\/\/)[^/\s:@]+:[^/\s@]+(@)/g, '$1[REDACTED]$2'],
];

const CONTROL_CHARS = /[\u0000-\u0008\u000e-\u001f]/g;

function fnv(str, seed) {
  let h = seed;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function normalizeKey(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isSensitiveKey(key) {
  return key === 'key' || key === 'cookie' || SENSITIVE_KEY_SUFFIXES.some((s) => key === s || key.endsWith(s));
}

function byteSize(value) {
  try {
    if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) return value.byteLength;
    if (ArrayBuffer.isView(value)) return value.byteLength;
    if (typeof Blob !== 'undefined' && value instanceof Blob) return value.size;
  } catch {}
  return 0;
}

function isBinary(value) {
  if (typeof value !== 'object' || value === null) return false;
  if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) return true;
  if (ArrayBuffer.isView(value)) return true;
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

export function createRunTrace(options = {}) {
  const {
    runId = 'run_' + Math.random().toString(36).slice(2, 10),
    meta = null,
    maxEvents = 2000,
    maxString = 4000,
    maxInline = 512,
    maxDepth = 8,
    maxArray = 200,
    maxBlobs = 256,
    now = () => Date.now(),
  } = options;

  const startedAt = now();
  const events = [];
  const blobs = new Map();
  const contents = new Map();
  let dropped = 0;
  let seq = 0;

  function blobRef(text) {
    const id = 'b' + fnv(text, 0x811c9dc5) + fnv(text, 0x9747b28c);
    const preview = text.slice(0, 80);
    const existing = blobs.get(id);
    if (existing) {
      existing.refs++;
      return { $ref: id, chars: existing.chars, preview };
    }
    if (blobs.size >= maxBlobs) return { $ref: null, chars: text.length, preview, evicted: true };
    contents.set(id, text);
    blobs.set(id, { id, chars: text.length, preview, refs: 1 });
    return { $ref: id, chars: text.length, preview };
  }

  function sanitizeString(text) {
    if (/^[A-Za-z0-9+/=]{1024,}$/.test(text)) return '[BASE64_OMITTED]';
    let out = text;
    for (const [pattern, replacement] of STRING_PATTERNS) out = out.replace(pattern, replacement);
    if (out.length > 64) {
      const controls = out.match(CONTROL_CHARS);
      if (controls && controls.length / out.length > 0.2) return '[BINARY_OMITTED]';
    }
    if (out.length > maxString) out = out.slice(0, maxString) + '…[截断]';
    if (out.length > maxInline) return blobRef(out);
    return out;
  }

  function sanitize(value, depth = 0, seen = new Set()) {
    if (value === null || value === undefined) return null;
    const type = typeof value;
    if (type === 'string') return sanitizeString(value);
    if (type === 'number') return Number.isFinite(value) ? value : String(value);
    if (type === 'boolean') return value;
    if (type === 'bigint') return value.toString();
    if (type === 'function' || type === 'symbol') return undefined;
    if (isBinary(value)) return { $binary: true, bytes: byteSize(value) };
    if (type !== 'object') return String(value);
    if (value instanceof Error) {
      return {
        name: value.name,
        message: sanitizeString(String(value.message || '')),
        stack: sanitizeString(String(value.stack || '').slice(0, maxString)),
      };
    }
    if (seen.has(value)) return '[Circular]';
    if (depth >= maxDepth) return '[DepthExceeded]';
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        const out = value.slice(0, maxArray).map((item) => sanitize(item, depth + 1, seen));
        if (value.length > maxArray) out.push({ $truncatedArray: value.length });
        return out;
      }
      const out = Object.create(null);
      for (const [key, item] of Object.entries(value)) {
        out[key] = isSensitiveKey(normalizeKey(key)) ? '[REDACTED]' : sanitize(item, depth + 1, seen);
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }

  function event(type, data) {
    if (events.length >= maxEvents) {
      events.shift();
      dropped++;
    }
    let payload;
    try {
      payload = sanitize(data);
    } catch {
      payload = '[Unserializable]';
    }
    const record = { seq: ++seq, t: now() - startedAt, type: String(type), data: payload };
    events.push(record);
    return record;
  }

  function snapshot() {
    const countsByType = {};
    const tools = new Map();
    const errors = [];
    for (const e of events) {
      countsByType[e.type] = (countsByType[e.type] || 0) + 1;
      const d = e.data && typeof e.data === 'object' ? e.data : {};
      if (e.type === 'tool.call' && d.callId) {
        tools.set(d.callId, { callId: d.callId, name: d.name, status: 'running', durationMs: 0 });
      }
      if (e.type === 'tool.result') {
        const record = tools.get(d.callId) || { callId: d.callId, name: d.name, status: 'ok', durationMs: 0 };
        const failed = Boolean(d.isError || d.error || d.denied || d.result?.error || d.result?.denied);
        tools.set(d.callId, {
          ...record,
          status: failed ? 'error' : 'ok',
          durationMs: Number.isFinite(d.durationMs) ? d.durationMs : 0,
          ...(d.denied ? { denied: true } : {}),
          ...(d.error ? { error: String(d.error?.preview || d.error) } : {}),
        });
      }
      if (/error|denied|fail/i.test(e.type) || d.error || d.denied) {
        errors.push({ seq: e.seq, type: e.type, message: String(d.error?.preview || d.message?.preview || d.error || d.message || '') });
      }
    }
    return {
      runId,
      meta: sanitize(meta),
      startedAt,
      elapsedMs: Math.max(0, now() - startedAt),
      eventCount: events.length,
      droppedEvents: dropped,
      countsByType,
      tools: [...tools.values()],
      errors: errors.slice(-20),
      blobs: { count: blobs.size, items: [...blobs.values()] },
      lastEvent: events.at(-1) || null,
    };
  }

  function serialize() {
    return { ...snapshot(), events: events.slice() };
  }

  return { runId, event, snapshot, export: serialize, contents: () => Object.fromEntries(contents) };
}
