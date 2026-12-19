/* 钱塘化韵 · 结构化富文本与化学式保真引擎 —— admin/richtext.js
   纯 ESM、零 DOM 依赖（浏览器与 Node.js 测试通用）。
   支持：
   1. 编辑器安全内联 HTML <-> 结构化 Run[] 无损往返
   2. 结构化 Run[] <-> 模型友好安全标记（**加粗**、*斜体*、[u]下划线[/u]、[color=#hex]颜色[/color]、_{下标}、^{上标}、\ce{} 化学式、$...$ 行内公式）
   3. 基于偏移量或匹配片段的局部范围编辑（保留未改动区间的全部样式） */

const STYLE_KEYS = ['bold', 'italic', 'underline', 'sub', 'sup', 'color'];
const HTML_TAG_RE = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/;
const RAW_DATA_RE = /^\s*(?:data|blob):/i;
const MAX_RUNS = 2000;
const MAX_TEXT_LEN = 20000;

const MATH_SYMBOLS = [
  ['\\rightleftharpoons', '⇌'], ['\\leftrightarrow', '↔'], ['\\rightarrow', '→'], ['\\leftarrow', '←'],
  ['\\to', '→'], ['\\Delta', 'Δ'], ['\\delta', 'δ'], ['\\alpha', 'α'], ['\\beta', 'β'], ['\\gamma', 'γ'],
  ['\\lambda', 'λ'], ['\\mu', 'μ'], ['\\pi', 'π'], ['\\sigma', 'σ'], ['\\omega', 'ω'], ['\\Omega', 'Ω'],
  ['\\cdot', '·'], ['\\times', '×'], ['\\div', '÷'], ['\\pm', '±'], ['\\mp', '∓'],
  ['\\leq', '≤'], ['\\geq', '≥'], ['\\approx', '≈'], ['\\neq', '≠'], ['\\infty', '∞'],
  ['\\quad', '  '], ['\\\\', ' '], ['\\ ', ' '], ['\\,', ' '], ['\\;', ' '], ['\\%', '%'], ['\\&', '&']
];

export function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function decodeHtmlEntities(s) {
  return String(s == null ? '' : s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|#39);/gi, (m, code) => {
    const low = code.toLowerCase();
    if (low === 'amp') return '&';
    if (low === 'lt') return '<';
    if (low === 'gt') return '>';
    if (low === 'quot') return '"';
    if (low === 'apos' || low === '#39') return "'";
    if (low === 'nbsp') return ' ';
    if (low.startsWith('#x')) {
      const cp = parseInt(low.slice(2), 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    if (low.startsWith('#')) {
      const cp = parseInt(low.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return m;
  });
}

export function normalizeHexColor(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let v = raw.trim().toLowerCase();
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/.exec(v);
  if (rgb) {
    const hex = [rgb[1], rgb[2], rgb[3]]
      .map(n => Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, '0'))
      .join('');
    return '#' + hex;
  }
  if (/^#[0-9a-f]{3}$/.test(v)) {
    v = '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
  }
  return /^#[0-9a-f]{6}$/.test(v) ? v : '';
}

function cleanStyle(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  if (raw.bold) out.bold = true;
  if (raw.italic) out.italic = true;
  if (raw.underline) out.underline = true;
  if (raw.sub && !raw.sup) out.sub = true;
  else if (raw.sup) out.sup = true;
  const color = normalizeHexColor(raw.color);
  if (color) out.color = color;
  return out;
}

function sameStyle(a, b) {
  for (const k of STYLE_KEYS) {
    if ((a[k] || undefined) !== (b[k] || undefined)) return false;
  }
  return true;
}

export function normalizeRuns(runs) {
  const out = [];
  for (const r of runs || []) {
    if (!r || typeof r !== 'object') continue;
    if (r.br) {
      out.push({ br: true });
      continue;
    }
    const text = String(r.text ?? '');
    if (!text) continue;
    const style = cleanStyle(r);
    const parts = text.split(/\r\n|\r|\n/);
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) out.push({ br: true });
      if (!parts[i]) continue;
      const prev = out.at(-1);
      if (prev && !prev.br && sameStyle(prev, style)) {
        prev.text += parts[i];
      } else {
        out.push({ text: parts[i], ...style });
      }
    }
  }
  return out;
}

function parseStyleAttr(attrText) {
  const m = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrText || '');
  const styleStr = m ? (m[1] ?? m[2] ?? '') : '';
  const patch = {};
  for (const decl of styleStr.split(';')) {
    const colon = decl.indexOf(':');
    if (colon < 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim().toLowerCase();
    if (prop === 'color') {
      const hex = normalizeHexColor(val);
      if (hex) patch.color = hex;
    } else if (prop === 'vertical-align') {
      if (val === 'super') { patch.sup = true; delete patch.sub; }
      else if (val === 'sub') { patch.sub = true; delete patch.sup; }
    } else if (prop === 'font-weight' && (val === 'bold' || Number(val) >= 600)) {
      patch.bold = true;
    } else if (prop === 'font-style' && val === 'italic') {
      patch.italic = true;
    } else if (prop === 'text-decoration' && val.includes('underline')) {
      patch.underline = true;
    }
  }
  return patch;
}

function parseColorAttr(attrText) {
  const m = /\bcolor\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrText || '');
  return normalizeHexColor(m ? (m[1] ?? m[2] ?? m[3] ?? '') : '');
}

const BLOCK_BREAK_TAGS = new Set(['div', 'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'section', 'blockquote']);

/* 安全解析编辑器内联 HTML 为结构化 Run[] */
export function parseRichRuns(html) {
  const src = String(html == null ? '' : html);
  if (!src) return [];
  const runs = [];
  const stack = [{}];
  const currentStyle = () => {
    const merged = {};
    for (const frame of stack) {
      for (const k of STYLE_KEYS) {
        if (frame[k] !== undefined) merged[k] = frame[k];
      }
      if (frame.sup) delete merged.sub;
      if (frame.sub) delete merged.sup;
    }
    return cleanStyle(merged);
  };
  const tagStack = [];
  const tokenRe = /<(\/?)([A-Za-z][A-Za-z0-9-]*)(\s[^<>]*?)?(\/?)>|[^<]+|</g;
  let match;
  while ((match = tokenRe.exec(src))) {
    const full = match[0];
    if (!match[2]) {
      const text = decodeHtmlEntities(full);
      if (text) runs.push({ text, ...currentStyle() });
      continue;
    }
    const closing = match[1] === '/';
    const tag = match[2].toLowerCase();
    const attrs = match[3] || '';
    const selfClosing = match[4] === '/' || tag === 'br';
    if (tag === 'br') {
      runs.push({ br: true });
      continue;
    }
    if (closing) {
      if (BLOCK_BREAK_TAGS.has(tag) && runs.length && !runs.at(-1).br) {
        runs.push({ br: true });
      }
      for (let i = tagStack.length - 1; i >= 0; i--) {
        if (tagStack[i] === tag) {
          tagStack.splice(i, 1);
          stack.splice(i + 1, 1);
          break;
        }
      }
      continue;
    }
    if (selfClosing) continue;
    let frame = {};
    if (tag === 'strong' || tag === 'b') frame.bold = true;
    else if (tag === 'em' || tag === 'i') frame.italic = true;
    else if (tag === 'u' || tag === 'ins') frame.underline = true;
    else if (tag === 'sub') frame.sub = true;
    else if (tag === 'sup') frame.sup = true;
    else if (tag === 'font') {
      const c = parseColorAttr(attrs);
      if (c) frame.color = c;
    } else if (tag === 'span') {
      frame = parseStyleAttr(attrs);
    }
    tagStack.push(tag);
    stack.push(frame);
  }
  return normalizeRuns(runs);
}

function wrapHtmlOuter(runs, keys) {
  if (!runs.length) return '';
  if (!keys.length) {
    return runs.map(r => {
      if (r.br) return '<br>';
      let chunk = escapeHtml(r.text);
      if (r.sub) chunk = '<sub>' + chunk + '</sub>';
      else if (r.sup) chunk = '<sup>' + chunk + '</sup>';
      return chunk;
    }).join('');
  }
  const [key, ...rest] = keys;
  let out = '';
  let i = 0;
  while (i < runs.length) {
    const r = runs[i];
    if (r.br) {
      out += '<br>';
      i++;
      continue;
    }
    const val = r[key];
    if (!val) {
      let j = i + 1;
      while (j < runs.length && !runs[j].br && !runs[j][key]) j++;
      out += wrapHtmlOuter(runs.slice(i, j), rest);
      i = j;
      continue;
    }
    let j = i + 1;
    while (j < runs.length && !runs[j].br && runs[j][key] === val) j++;
    const inner = wrapHtmlOuter(runs.slice(i, j), rest);
    if (key === 'color') out += '<span style="color:' + val + '">' + inner + '</span>';
    else if (key === 'bold') out += '<strong>' + inner + '</strong>';
    else if (key === 'italic') out += '<em>' + inner + '</em>';
    else if (key === 'underline') out += '<u>' + inner + '</u>';
    else out += inner;
    i = j;
  }
  return out;
}

/* 将结构化 Run[] 序列化为与 20-model.js sanitizeRich 完全兼容的紧凑安全内联 HTML */
export function serializeRichRuns(runs) {
  return wrapHtmlOuter(normalizeRuns(runs), ['color', 'bold', 'italic', 'underline']);
}

export function runsToPlain(runs) {
  return normalizeRuns(runs).map(r => (r.br ? '\n' : r.text)).join('');
}

export function richToPlain(html) {
  return runsToPlain(parseRichRuns(html));
}

export function hasRichStyle(html) {
  return parseRichRuns(html).some(r => !r.br && STYLE_KEYS.some(k => !!r[k]));
}

/* \ce{...} 化学式解析 → Run[]，保留外层样式 */
export function chemToRuns(ceSrc, baseStyle = {}) {
  const base = cleanStyle(baseStyle);
  let src = String(ceSrc == null ? '' : ceSrc);
  src = src
    .replace(/\\\\(Delta|uparrow|downarrow|cdot|rightleftharpoons|leftrightarrow|rightarrow|leftarrow|to)\b/g, '\\$1')
    .replace(/\\Delta\b/g, 'Δ').replace(/\\uparrow\b/g, '↑').replace(/\\downarrow\b/g, '↓').replace(/\\cdot\b/g, '·')
    .replace(/<=>\[([^\]]*)\]\[([^\]]*)\]/g, (_, a, b) => `⇌(${[a, b].filter(Boolean).join(', ')})`)
    .replace(/<=>\[([^\]]*)\]/g, (_, a) => a ? `⇌(${a})` : '⇌')
    .replace(/->\[([^\]]*)\]\[([^\]]*)\]/g, (_, a, b) => `→(${[a, b].filter(Boolean).join(', ')})`)
    .replace(/->\[([^\]]*)\]/g, (_, a) => a ? `→(${a})` : '→')
    .replace(/<=>|⇄/g, '⇌').replace(/->/g, '→').replace(/<-/g, '←');
  const runs = [];
  const push = (text, extra) => {
    if (!text) return;
    runs.push({ text, ...cleanStyle({ ...base, ...extra }) });
  };
  let i = 0;
  let lastKind = 'sep'; // 'sep' | 'atom' | 'sub' | 'sup'
  while (i < src.length) {
    const ch = src[i];
    if (ch === '^') {
      if (src[i + 1] === '{') {
        const end = src.indexOf('}', i + 2);
        if (end >= 0) {
          push(src.slice(i + 2, end), { sup: true });
          i = end + 1;
          lastKind = 'sup';
          continue;
        }
      }
      const m = /^\^(\d+[+\-−]|[+\-−]\d*|\d+)/.exec(src.slice(i));
      if (m) {
        push(m[1], { sup: true });
        i += m[0].length;
        lastKind = 'sup';
        continue;
      }
      push('^');
      i++;
      lastKind = 'sep';
      continue;
    }
    if (ch === '_') {
      if (src[i + 1] === '{') {
        const end = src.indexOf('}', i + 2);
        if (end >= 0) {
          push(src.slice(i + 2, end), { sub: true });
          i = end + 1;
          lastKind = 'sub';
          continue;
        }
      }
      const m = /^_(\d+)/.exec(src.slice(i));
      if (m) {
        push(m[1], { sub: true });
        i += m[0].length;
        lastKind = 'sub';
        continue;
      }
      push('_');
      i++;
      lastKind = 'sep';
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const m = /^\d+/.exec(src.slice(i));
      const digits = m[0];
      if (lastKind === 'atom') {
        push(digits, { sub: true });
        lastKind = 'sub';
      } else {
        push(digits);
        lastKind = 'sep';
      }
      i += digits.length;
      continue;
    }
    if ((ch === '+' || ch === '-' || ch === '−') && (lastKind === 'atom' || lastKind === 'sub' || lastKind === 'sup')) {
      const m = /^[+\-−]{1,3}/.exec(src.slice(i));
      const next = src[i + m[0].length] || '';
      if (!/[0-9A-Za-z]/.test(next)) {
        push(m[0], { sup: true });
        i += m[0].length;
        lastKind = 'sup';
        continue;
      }
    }
    if (/[A-Za-z)\]]/.test(ch)) {
      push(ch);
      lastKind = 'atom';
      i++;
      continue;
    }
    push(ch);
    lastKind = 'sep';
    i++;
  }
  return normalizeRuns(runs);
}

function expandBalancedFrac(input) {
  let src = input;
  let safety = 0;
  const readGroup = (s, start) => {
    if (s[start] !== '{') return null;
    let depth = 1, j = start + 1;
    while (j < s.length && depth > 0) {
      if (s[j] === '{') depth++;
      else if (s[j] === '}') depth--;
      j++;
    }
    return depth === 0 ? { inner: s.slice(start + 1, j - 1), end: j } : null;
  };
  while (src.includes('\\frac{') && safety++ < 40) {
    const at = src.indexOf('\\frac{');
    const num = readGroup(src, at + 5);
    if (!num) break;
    let next = num.end;
    while (next < src.length && /\s/.test(src[next])) next++;
    const den = readGroup(src, next);
    if (!den) break;
    src = src.slice(0, at) + '(' + num.inner + ')/(' + den.inner + ')' + src.slice(den.end);
  }
  return src;
}

/* 行内 $...$ 数学公式解析 → Run[]，支持嵌套 \ce{...}、\frac{}{} 与普通数学符号混排 */
export function mathToRuns(mathSrc, baseStyle = {}) {
  const base = cleanStyle(baseStyle);
  const raw = expandBalancedFrac(
    String(mathSrc == null ? '' : mathSrc)
      .replace(/\\\\ce\{/g, '\\ce{')
      .replace(/\\\\frac\{/g, '\\frac{')
      .replace(/\\\\(Delta|uparrow|downarrow|cdot|rightleftharpoons|leftrightarrow|rightarrow|leftarrow|to)\b/g, '\\$1')
  );
  const runs = [];
  let i = 0;
  let segStart = 0;
  const flushMath = end => {
    if (end > segStart) runs.push(...mathSegmentToRuns(raw.slice(segStart, end), base));
  };
  while (i < raw.length) {
    if (raw.startsWith('\\ce{', i)) {
      let depth = 1, j = i + 4;
      while (j < raw.length && depth > 0) {
        if (raw[j] === '{') depth++;
        else if (raw[j] === '}') depth--;
        j++;
      }
      if (depth === 0) {
        flushMath(i);
        runs.push(...chemToRuns(raw.slice(i + 4, j - 1), base));
        i = j;
        segStart = j;
        continue;
      }
    }
    i++;
  }
  flushMath(raw.length);
  return normalizeRuns(runs);
}

function mathSegmentToRuns(mathSrc, base) {
  let src = String(mathSrc == null ? '' : mathSrc);
  src = src.replace(/\\text\{([^}]*)\}/g, '$1');
  src = src.replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)');
  for (const [tex, uni] of MATH_SYMBOLS) {
    src = src.split(tex).join(uni);
  }
  // 展开 \mathrm{...} / \text{...} / \operatorname{...}，兼容常见化学式 LaTeX 写法
  for (const cmd of ['\\mathrm{', '\\text{', '\\operatorname{']) {
    let safety = 0;
    while (src.includes(cmd) && safety++ < 40) {
      const at = src.indexOf(cmd);
      let depth = 1, j = at + cmd.length;
      while (j < src.length && depth > 0) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') depth--;
        j++;
      }
      if (depth !== 0) break;
      src = src.slice(0, at) + src.slice(at + cmd.length, j - 1) + src.slice(j);
    }
  }
  const runs = [];
  const push = (text, extra) => {
    if (!text) return;
    runs.push({ text, ...cleanStyle({ ...base, ...extra }) });
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '^' || ch === '_') {
      const extra = ch === '^' ? { sup: true } : { sub: true };
      if (src[i + 1] === '{') {
        const end = src.indexOf('}', i + 2);
        if (end >= 0) {
          push(src.slice(i + 2, end), extra);
          i = end + 1;
          continue;
        }
      }
      const next = src[i + 1];
      if (next && /[0-9A-Za-z+\-−]/.test(next)) {
        push(next, extra);
        i += 2;
        continue;
      }
    }
    push(ch);
    i++;
  }
  return normalizeRuns(runs);
}

/* 将安全标记（Markdown 行内 + \ce{} + $...$ + [color=#hex] + [u] + _{} + ^{}）解析为 Run[] */
export function markupToRuns(markup, baseStyle = {}) {
  const src = String(markup == null ? '' : markup)
    .replace(/\\\\ce\{/g, '\\ce{')
    .replace(/\\\\frac\{/g, '\\frac{');
  if (!src) return [];
  const base = cleanStyle(baseStyle);
  const runs = [];
  let buf = '';
  const flush = () => {
    if (!buf) return;
    runs.push({ text: buf, ...base });
    buf = '';
  };

  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\r') {
      flush();
      if (src[i + 1] === '\n') i++;
      runs.push({ br: true });
      i++;
      continue;
    }
    if (ch === '\n') {
      flush();
      runs.push({ br: true });
      i++;
      continue;
    }
    // 转义反斜杠（非 \ce{）
    if (ch === '\\' && src.startsWith('\\ce{', i)) {
      let depth = 1, j = i + 4;
      while (j < src.length && depth > 0) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') depth--;
        j++;
      }
      if (depth === 0) {
        flush();
        runs.push(...chemToRuns(src.slice(i + 4, j - 1), base));
        i = j;
        continue;
      }
    }
    // [color=#rrggbb]...[/color]
    if (ch === '[' && src.slice(i, i + 7).toLowerCase() === '[color=') {
      const m = /^\[color=(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})\]/.exec(src.slice(i));
      if (m) {
        const end = src.toLowerCase().indexOf('[/color]', i + m[0].length);
        if (end >= 0) {
          const color = normalizeHexColor(m[1]);
          if (color) {
            flush();
            runs.push(...markupToRuns(src.slice(i + m[0].length, end), { ...base, color }));
            i = end + '[/color]'.length;
            continue;
          }
        }
      }
    }
    // [u]...[/u]
    if (ch === '[' && src.slice(i, i + 3).toLowerCase() === '[u]') {
      const end = src.toLowerCase().indexOf('[/u]', i + 3);
      if (end >= 0) {
        flush();
        runs.push(...markupToRuns(src.slice(i + 3, end), { ...base, underline: true }));
        i = end + 4;
        continue;
      }
    }
    // **bold**
    if (ch === '*' && src[i + 1] === '*') {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2 && !src.slice(i + 2, end).includes('\n')) {
        flush();
        runs.push(...markupToRuns(src.slice(i + 2, end), { ...base, bold: true }));
        i = end + 2;
        continue;
      }
    }
    // *italic*（首尾不能是空白，避免 2 * 3 误判）
    if (ch === '*' && src[i + 1] && src[i + 1] !== '*' && !/\s/.test(src[i + 1])) {
      let end = -1;
      for (let j = i + 1; j < src.length; j++) {
        if (src[j] === '\n') break;
        if (src[j] === '*' && src[j - 1] !== '*' && src[j + 1] !== '*' && !/\s/.test(src[j - 1])) {
          end = j;
          break;
        }
      }
      if (end > i + 1) {
        flush();
        runs.push(...markupToRuns(src.slice(i + 1, end), { ...base, italic: true }));
        i = end + 1;
        continue;
      }
    }
    // _{sub} 与 ^{sup}
    if ((ch === '_' || ch === '^') && src[i + 1] === '{') {
      const end = src.indexOf('}', i + 2);
      if (end > i + 2 && !src.slice(i + 2, end).includes('\n')) {
        flush();
        const extra = ch === '_' ? { sub: true, sup: false } : { sup: true, sub: false };
        runs.push(...markupToRuns(src.slice(i + 2, end), { ...base, ...extra }));
        i = end + 1;
        continue;
      }
    }
    // $inline math$（首尾非空白，且同行闭合）
    if (ch === '$' && src[i + 1] && src[i + 1] !== '$' && !/\s/.test(src[i + 1])) {
      const end = src.indexOf('$', i + 1);
      if (end > i + 1 && !/\s/.test(src[end - 1]) && !src.slice(i + 1, end).includes('\n')) {
        flush();
        runs.push(...mathToRuns(src.slice(i + 1, end), base));
        i = end + 1;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  flush();
  return normalizeRuns(runs);
}

export function markupToRich(markup) {
  return serializeRichRuns(markupToRuns(markup));
}

export function markupToHtml(markup) {
  return markupToRich(markup);
}

/* 将安全内联 HTML 反向转换为无损的模型友好标记（按连续外层样式分组，减少重复包裹） */
export function richToMarkup(html) {
  const runs = parseRichRuns(html);
  return runsToMarkup(runs);
}

function wrapOuter(runs, keys) {
  if (!runs.length) return '';
  if (!keys.length) {
    return runs.map(r => {
      if (r.br) return '\n';
      let t = r.text;
      if (r.sub) t = '_{' + t + '}';
      else if (r.sup) t = '^{' + t + '}';
      return t;
    }).join('');
  }
  const [key, ...rest] = keys;
  let out = '';
  let i = 0;
  while (i < runs.length) {
    const r = runs[i];
    if (r.br) {
      out += '\n';
      i++;
      continue;
    }
    const val = r[key];
    if (!val) {
      let j = i + 1;
      while (j < runs.length && !runs[j].br && !runs[j][key]) j++;
      out += wrapOuter(runs.slice(i, j), rest);
      i = j;
      continue;
    }
    let j = i + 1;
    while (j < runs.length && !runs[j].br && runs[j][key] === val) j++;
    const inner = wrapOuter(runs.slice(i, j), rest);
    if (key === 'color') out += '[color=' + val + ']' + inner + '[/color]';
    else if (key === 'bold') out += '**' + inner + '**';
    else if (key === 'italic') out += '*' + inner + '*';
    else if (key === 'underline') out += '[u]' + inner + '[/u]';
    else out += inner;
    i = j;
  }
  return out;
}

export function runsToMarkup(runs) {
  const norm = normalizeRuns(runs);
  return wrapOuter(norm, ['color', 'bold', 'italic', 'underline']);
}

/* 校验并清理 Agent/外部传入的结构化 Run[] */
export function validateRichRuns(runs) {
  if (!Array.isArray(runs)) throw new Error('runs 必须是数组');
  if (runs.length > MAX_RUNS) throw new Error('runs 项数过多');
  const out = [];
  let totalLen = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`runs[${i}] 必须是对象`);
    for (const k of Object.keys(r)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new Error('非法键: ' + k);
      if (!['br', 'text', ...STYLE_KEYS].includes(k)) throw new Error(`runs[${i}] 包含未知属性: ${k}`);
    }
    if (r.br === true) {
      out.push({ br: true });
      continue;
    }
    if (typeof r.text !== 'string') throw new Error(`runs[${i}].text 必须是字符串`);
    if (RAW_DATA_RE.test(r.text)) throw new Error(`runs[${i}].text 不允许原始图片数据`);
    if (HTML_TAG_RE.test(r.text)) throw new Error(`runs[${i}].text 不允许包含 HTML 标签`);
    totalLen += r.text.length;
    if (totalLen > MAX_TEXT_LEN) throw new Error('富文本长度超出上限');
    const style = {};
    for (const flag of ['bold', 'italic', 'underline', 'sub', 'sup']) {
      if (r[flag] !== undefined) {
        if (typeof r[flag] !== 'boolean') throw new Error(`runs[${i}].${flag} 必须是布尔值`);
        if (r[flag]) style[flag] = true;
      }
    }
    if (style.sub && style.sup) throw new Error(`runs[${i}] 不能同时设置 sub 与 sup`);
    if (r.color !== undefined && r.color !== '' && r.color !== null) {
      const hex = normalizeHexColor(r.color);
      if (!hex) throw new Error(`runs[${i}].color 必须是合法的十六进制颜色`);
      style.color = hex;
    }
    out.push({ text: r.text, ...style });
  }
  return normalizeRuns(out);
}

/* 按纯文本偏移量切分 Run[]：返回 { prefix, target, suffix } */
function sliceRunsByOffset(runs, start, end) {
  const prefix = [], target = [], suffix = [];
  let pos = 0;
  for (const r of runs) {
    const len = r.br ? 1 : r.text.length;
    const rStart = pos;
    const rEnd = pos + len;
    pos = rEnd;
    if (rEnd <= start) {
      prefix.push(r);
    } else if (rStart >= end) {
      suffix.push(r);
    } else if (r.br) {
      target.push(r);
    } else {
      const style = cleanStyle(r);
      const cutA = Math.max(0, start - rStart);
      const cutB = Math.min(len, end - rStart);
      if (cutA > 0) prefix.push({ text: r.text.slice(0, cutA), ...style });
      if (cutB > cutA) target.push({ text: r.text.slice(cutA, cutB), ...style });
      if (cutB < len) suffix.push({ text: r.text.slice(cutB), ...style });
    }
  }
  return { prefix, target, suffix };
}

function applyStylePatch(run, patch) {
  if (run.br) return run;
  const next = { text: run.text, ...cleanStyle(run) };
  for (const k of ['bold', 'italic', 'underline', 'sub', 'sup']) {
    if (Object.hasOwn(patch, k)) {
      if (patch[k] === true) {
        next[k] = true;
        if (k === 'sub') delete next.sup;
        if (k === 'sup') delete next.sub;
      } else if (patch[k] === false || patch[k] === null) {
        delete next[k];
      }
    }
  }
  if (Object.hasOwn(patch, 'color')) {
    if (!patch.color) delete next.color;
    else {
      const hex = normalizeHexColor(patch.color);
      if (!hex) throw new Error('style.color 必须是合法的十六进制颜色');
      next.color = hex;
    }
  }
  return next;
}

function validateStylePatch(style) {
  if (!style || typeof style !== 'object' || Array.isArray(style)) throw new Error('style 必须是对象');
  for (const k of Object.keys(style)) {
    if (!STYLE_KEYS.includes(k)) throw new Error('未知样式属性: ' + k);
    if (k === 'color') {
      if (style[k] !== null && style[k] !== false && style[k] !== '' && !normalizeHexColor(style[k])) {
        throw new Error('style.color 必须是合法的十六进制颜色');
      }
    } else if (style[k] !== null && typeof style[k] !== 'boolean') {
      throw new Error(`style.${k} 必须是布尔值或 null`);
    }
  }
}

/* 局部范围富文本编辑：支持按偏移 (start/end) 或按文本匹配 (find)，严格保留未修改区域样式 */
export function patchRichHtml(html, spec) {
  if (!spec || typeof spec !== 'object') throw new Error('编辑参数无效');
  const { find, occurrence = 1, start, end, replace, style, preserveStyle = true } = spec;
  if (replace === undefined && style === undefined) {
    throw new Error('replace 与 style 至少需要提供一项');
  }
  if (replace !== undefined) {
    if (typeof replace !== 'string') throw new Error('replace 必须是字符串');
    if (RAW_DATA_RE.test(replace)) throw new Error('replace 不允许原始图片数据');
    if (HTML_TAG_RE.test(replace)) throw new Error('replace 不允许包含 HTML 标签');
  }
  if (style !== undefined) validateStylePatch(style);

  let runs = parseRichRuns(html);
  const beforePlain = runsToPlain(runs);
  const ranges = [];

  if (find !== undefined) {
    if (typeof find !== 'string' || !find) throw new Error('find 必须是非空字符串');
    if (start !== undefined || end !== undefined) throw new Error('find 与 start/end 不能同时使用');
    let idx = 0;
    const all = [];
    while ((idx = beforePlain.indexOf(find, idx)) >= 0) {
      all.push([idx, idx + find.length]);
      idx += find.length;
    }
    if (!all.length) throw new Error('未在目标字段中找到匹配文本');
    if (occurrence === 'all') {
      ranges.push(...all);
    } else {
      if (!Number.isSafeInteger(occurrence) || occurrence < 1 || occurrence > all.length) {
        throw new Error(`未找到第 ${occurrence} 处匹配（共 ${all.length} 处）`);
      }
      ranges.push(all[occurrence - 1]);
    }
  } else {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > beforePlain.length) {
      throw new Error(`文本范围 [${start}, ${end}] 超出长度 ${beforePlain.length}`);
    }
    ranges.push([start, end]);
  }

  // 从后向前应用范围修改，保证偏移量不漂移
  for (let rIdx = ranges.length - 1; rIdx >= 0; rIdx--) {
    const [a, b] = ranges[rIdx];
    const { prefix, target, suffix } = sliceRunsByOffset(runs, a, b);
    let mid;
    if (replace !== undefined) {
      const firstStyled = target.find(x => !x.br) || prefix.findLast?.(x => !x.br) || {};
      const inherited = preserveStyle ? cleanStyle(firstStyled) : {};
      mid = markupToRuns(replace, inherited);
      if (style) mid = mid.map(run => applyStylePatch(run, style));
    } else {
      mid = target.map(run => applyStylePatch(run, style));
    }
    runs = normalizeRuns([...prefix, ...mid, ...suffix]);
  }

  const afterPlain = runsToPlain(runs);
  if (afterPlain.length > MAX_TEXT_LEN) throw new Error('修改后文本长度超出上限');
  return {
    html: serializeRichRuns(runs),
    runs,
    matchedCount: ranges.length,
    beforePlain,
    afterPlain
  };
}
