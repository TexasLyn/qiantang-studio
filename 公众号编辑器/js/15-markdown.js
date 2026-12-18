/* ==========================================================================
   15-markdown.js —— Markdown → 文章模块
   目标：AI 给的考点梳理、表格、列表可以直接变成排版模块，而不是一坨纯文本。
   支持：标题、段落、有序/无序列表、引用、表格（含对齐）、分割线、围栏代码、
        图片、行内粗斜体与代码、\ce{} 化学式、$...$ 行内公式的常见写法。
   ========================================================================== */

const LATEX_SYMBOLS = [
  ['\\rightleftharpoons', '⇌'], ['\\leftrightarrow', '↔'], ['\\rightarrow', '→'], ['\\leftarrow', '←'],
  ['\\to', '→'], ['\\Delta', 'Δ'], ['\\delta', 'δ'], ['\\alpha', 'α'], ['\\beta', 'β'], ['\\gamma', 'γ'],
  ['\\lambda', 'λ'], ['\\mu', 'μ'], ['\\pi', 'π'], ['\\sigma', 'σ'], ['\\omega', 'ω'], ['\\Omega', 'Ω'],
  ['\\cdot', '·'], ['\\times', '×'], ['\\div', '÷'], ['\\pm', '±'], ['\\mp', '∓'],
  ['\\leq', '≤'], ['\\geq', '≥'], ['\\approx', '≈'], ['\\neq', '≠'], ['\\infty', '∞'],
  ['\\quad', '  '], ['\\,', ' '], ['\;', ' '], ['\\%', '%'], ['\\&', '&amp;']
];

/* \ce{H2SO4} / \ce{SO4^2-} / \ce{Fe^{3+}} → 带上下标的 HTML 片段（输入已转义） */
function chemFromCe(src) {
  let s = String(src || '');
  s = s.replace(/<=>|⇄/g, '⇌').replace(/->|→/g, '→').replace(/<-/g, '←');
  /* 显式上下标 */
  s = s.replace(/\^\{([^}]*)\}/g, '<sup>$1</sup>').replace(/\^([0-9+\-−])/g, '<sup>$1</sup>');
  s = s.replace(/_\{([^}]*)\}/g, '<sub>$1</sub>').replace(/_([0-9]+)/g, '<sub>$1</sub>');
  /* 角标：紧跟字母或右括号的数字（行首系数不受影响） */
  s = s.replace(/([A-Za-z\)])(\d+)/g, '$1<sub>$2</sub>');
  /* 电荷：紧跟角标、上标或字母的 + / - */
  s = s.replace(/(<\/sub>|<\/sup>|[A-Za-z\)])([+\-−]{1,3})(?![0-9A-Za-z])/g, '$1<sup>$2</sup>');
  return s;
}

function latexInline(src) {
  let s = String(src || '');
  s = s.replace(/\\text\{([^}]*)\}/g, '$1');
  s = s.replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)');
  s = s.replace(/\^\{([^}]*)\}/g, '<sup>$1</sup>').replace(/\^([0-9a-zA-Z+\-])/g, '<sup>$1</sup>');
  s = s.replace(/_\{([^}]*)\}/g, '<sub>$1</sub>').replace(/_([0-9a-zA-Z])/g, '<sub>$1</sub>');
  for (const pair of LATEX_SYMBOLS) s = s.split(pair[0]).join(pair[1]);
  return s;
}

/* 行内解析：输入是原始文本，先转义再插入标签 */
function mdInline(text) {
  let s = esc(String(text == null ? '' : text));
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (m, c) => { codes.push(c); return '\u0001' + (codes.length - 1) + '\u0001'; });
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (m, alt, url) => '[图片：' + (alt || url) + ']');
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (m, t, u) => (u && u !== t ? t + '（' + u + '）' : t));
  s = s.replace(/\\ce\{([^}]*)\}/g, (m, c) => chemFromCe(c));
  s = s.replace(/\$([^$\n]+)\$/g, (m, c) => latexInline(c));
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '$1');
  s = s.replace(/\u0001(\d+)\u0001/g, (m, i) => '<span style="font-family:ui-monospace,Menlo,Consolas,monospace">' + codes[Number(i)] + '</span>');
  return s;
}

const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/;
function joinMdLines(lines) {
  let out = '';
  for (const ln of lines) {
    const t = ln.trim();
    if (!t) continue;
    if (!out) { out = t; continue; }
    const prev = out[out.length - 1];
    out += (CJK_RE.test(prev) || CJK_RE.test(t[0])) ? t : ' ' + t;
  }
  return out;
}

function parseTableRow(line) {
  return String(line).replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
}
function isTableDivider(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(String(line || ''));
}

function looksLikeMarkdown(text) {
  const t = String(text || '');
  if (t.length < 6) return false;
  return /(^|\n)\s{0,3}#{1,6}\s+\S/.test(t) ||
    /(^|\n)\s*\|.+\|\s*\n\s*\|?[\s:-]+\|/.test(t) ||
    /(^|\n)\s*([-*+]|\d+[.)])\s+\S/.test(t) ||
    /\*\*[^*\n]+\*\*/.test(t) ||
    /(^|\n)\s*>\s+\S/.test(t) ||
    /```/.test(t) ||
    /\\ce\{[^}]+\}/.test(t);
}

/* 返回模块数组（已带 id / type / hidden） */
function parseMarkdown(md) {
  const lines = String(md == null ? '' : md).replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  const push = (type, fields) => {
    const b = newBlock(type);
    Object.assign(b, fields || {});
    blocks.push(b);
    return b;
  };

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trim();

    if (!line) { i++; continue; }

    const fence = /^```+\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] || '';
      const buf = [];
      i++;
      while (i < lines.length && !/^```+\s*$/.test(lines[i].trim())) { buf.push(lines[i]); i++; }
      i++;
      push('code', { text: buf.join('\n'), lang: lang });
      continue;
    }

    const head = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (head) {
      const level = (line.match(/^#+/) || ['#'])[0].length;
      push(level === 1 ? 'h1' : 'h2', { text: mdInline(head[1]) });
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) { push('divider', { style: 'line' }); i++; continue; }

    if (line.indexOf('|') >= 0 && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const header = parseTableRow(lines[i]);
      const aligns = parseTableRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : 'left'));
      i += 2;
      const rows = [header.map((c) => plainOf(mdInline(c)))];
      while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') >= 0) {
        rows.push(parseTableRow(lines[i]).map((c) => plainOf(mdInline(c))));
        i++;
      }
      const cols = Math.max.apply(null, rows.map((r) => r.length));
      rows.forEach((r) => { while (r.length < cols) r.push(''); });
      push('table', { head: true, rows: rows, aligns: aligns.slice(0, cols) });
      continue;
    }

    if (/^>\s?/.test(line)) {
      const buf = [];
      let source = '';
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        const t = lines[i].trim().replace(/^>\s?/, '');
        if (/^(——|--|—)\s*/.test(t)) source = t.replace(/^(——|--|—)\s*/, '');
        else buf.push(t);
        i++;
      }
      push('quote', { body: mdInline(joinMdLines(buf)), source: source });
      continue;
    }

    const li = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/.exec(raw);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const items = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/.exec(lines[i]);
        if (!m) {
          if (items.length && /^\s{2,}\S/.test(lines[i]) && lines[i].trim()) {
            items[items.length - 1] += ' ' + lines[i].trim();
            i++;
            continue;
          }
          break;
        }
        items.push(m[3]);
        i++;
      }
      push('list', { ordered: ordered, items: items.map((t) => mdInline(t)) });
      continue;
    }

    const img = /^!\[([^\]]*)\]\(([^)\s]+)[^)]*\)$/.exec(line);
    if (img && /^https?:\/\//i.test(img[2])) {
      push('image', { src: img[2], name: img[1] || '外链图片', w: 100, align: 'center', caption: img[1] || '' });
      i++;
      continue;
    }

    const buf = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (!t) break;
      if (/^#{1,6}\s+/.test(t) || /^```/.test(t) || /^(-{3,}|\*{3,}|_{3,})$/.test(t) || /^>\s?/.test(t)) break;
      if (/^(\s*)([-*+]|\d+[.)])\s+/.test(lines[i])) break;
      if (t.indexOf('|') >= 0 && i + 1 < lines.length && isTableDivider(lines[i + 1])) break;
      buf.push(t);
      i++;
    }
    if (buf.length) push('p', { text: mdInline(joinMdLines(buf)) });
    else i++;
  }
  return blocks;
}

function textToMarkdown(text) {
  return String(text || '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
}
