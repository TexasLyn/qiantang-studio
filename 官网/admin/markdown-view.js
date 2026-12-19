/* 钱塘化韵 · 对话流富文本渲染器 —— admin/markdown-view.js
   纯函数、零 DOM 依赖、严格防 XSS。
   支持：Markdown 标题/列表/引用/表格/代码块（带复制按钮）/分割线、行内粗斜体与代码、
   \ce{...} 化学式与反应方程式、$...$ / $$...$$ 数学公式。 */

import { escapeHtml, chemToRuns, mathToRuns, serializeRichRuns } from './richtext.js';

function renderInline(src) {
  let s = String(src == null ? '' : src);
  const tokens = [];
  const stash = html => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000T${idx}\u0000`;
  };

  // 1. 行内代码（内容纯转义，不二次解析）
  s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));

  // 2. \ce{...} 化学式（支持嵌套大括号）
  s = replaceBraceCommand(s, '\\ce{', inner => {
    const html = serializeRichRuns(chemToRuns(inner));
    return stash(`<span class="ag-chem">${html}</span>`);
  });

  // 3. 行内数学公式 $...$
  s = s.replace(/\$([^$\n]+?)\$/g, (m, inner) => {
    if (/^\s|\s$/.test(inner)) return m;
    const html = serializeRichRuns(mathToRuns(inner));
    return stash(`<span class="ag-math">${html}</span>`);
  });

  // 4. 安全转义剩余文本
  s = escapeHtml(s);

  // 5. 安全链接 [text](https://...)
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
    stash(`<a href="${url}" target="_blank" rel="noreferrer">${label}</a>`)
  );

  // 6. 加粗 / 斜体 / 上下标
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])/g, '$1<em>$2</em>');
  s = s.replace(/\_\{([^{}\n]+)\}/g, '<sub>$1</sub>');
  s = s.replace(/\^\{([^{}\n]+)\}/g, '<sup>$1</sup>');

  // 7. 还原占位
  return s.replace(/\u0000T(\d+)\u0000/g, (_, i) => tokens[Number(i)] || '');
}

function replaceBraceCommand(src, prefix, replacer) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const at = src.indexOf(prefix, i);
    if (at < 0) {
      out += src.slice(i);
      break;
    }
    out += src.slice(i, at);
    let depth = 1;
    let j = at + prefix.length;
    while (j < src.length && depth > 0) {
      if (src[j] === '{') depth++;
      else if (src[j] === '}') depth--;
      j++;
    }
    if (depth === 0) {
      out += replacer(src.slice(at + prefix.length, j - 1));
      i = j;
    } else {
      out += src.slice(at);
      break;
    }
  }
  return out;
}

function isTableDivider(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line || '');
}

function splitTableRow(line) {
  return String(line || '').replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(c => c.trim());
}

export function renderMarkdown(raw) {
  const src = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
  if (!src.trim()) return '';
  const lines = src.split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // 围栏代码块（流式未闭合时同样优雅渲染）
    const fence = /^```+\s*([\w.+-]*)\s*$/.exec(trimmed);
    if (fence) {
      const lang = fence[1] || '';
      const buf = [];
      i++;
      while (i < lines.length && !/^```+\s*$/.test(lines[i].trim())) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const codeText = buf.join('\n');
      out.push(
        `<div class="ag-codeblock">` +
          `<div class="ag-codehead"><span>${escapeHtml(lang || '代码')}</span>` +
          `<button type="button" class="ag-copy-btn" data-a="agentCopyCode">复制</button></div>` +
          `<pre><code>${escapeHtml(codeText)}</code></pre>` +
        `</div>`
      );
      continue;
    }

    // 块级数学公式 $$...$$
    if (trimmed.startsWith('$$')) {
      const single = /^\$\$(.+?)\$\$$/.exec(trimmed);
      if (single) {
        out.push(`<div class="ag-math-block">${serializeRichRuns(mathToRuns(single[1].trim()))}</div>`);
        i++;
        continue;
      }
      const buf = [];
      const first = trimmed.slice(2).trim();
      if (first) buf.push(first);
      i++;
      while (i < lines.length && !lines[i].trim().endsWith('$$')) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        const tail = lines[i].trim().slice(0, -2).trim();
        if (tail) buf.push(tail);
        i++;
      }
      const body = buf.map(l => serializeRichRuns(mathToRuns(l.trim()))).join('<br>');
      out.push(`<div class="ag-math-block">${body}</div>`);
      continue;
    }

    // 标题
    const head = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (head) {
      const level = Math.min(5, head[1].length + 2);
      out.push(`<h${level} class="ag-md-h">${renderInline(head[2])}</h${level}>`);
      i++;
      continue;
    }

    // 分割线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr class="ag-md-hr">');
      i++;
      continue;
    }

    // 表格
    if (trimmed.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const headers = splitTableRow(trimmed);
      const aligns = splitTableRow(lines[i + 1]).map(c =>
        /^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : 'left'
      );
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const thead = '<tr>' + headers.map((h, idx) => `<th style="text-align:${aligns[idx] || 'left'}">${renderInline(h)}</th>`).join('') + '</tr>';
      const tbody = rows.map(r =>
        '<tr>' + headers.map((_, idx) => `<td style="text-align:${aligns[idx] || 'left'}">${renderInline(r[idx] ?? '')}</td>`).join('') + '</tr>'
      ).join('');
      out.push(`<div class="ag-table-wrap"><table><thead>${thead}</thead><tbody>${tbody}</tbody></table></div>`);
      continue;
    }

    // 引用块
    if (/^>\s?/.test(trimmed)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        buf.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote class="ag-md-quote">${buf.map(renderInline).join('<br>')}</blockquote>`);
      continue;
    }

    // 列表（有序 / 无序）
    const listMatch = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/.exec(line);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[2]);
      const items = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/.exec(lines[i]);
        if (!m || (/\d/.test(m[2]) !== ordered)) break;
        items.push(m[3]);
        i++;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag} class="ag-md-list">${items.map(it => `<li>${renderInline(it)}</li>`).join('')}</${tag}>`);
      continue;
    }

    // 普通段落
    const para = [];
    while (i < lines.length) {
      const cur = lines[i];
      const ct = cur.trim();
      if (!ct) break;
      if (/^```+/.test(ct) || /^\$\$/.test(ct) || /^#{1,4}\s+/.test(ct) || /^(-{3,}|\*{3,}|_{3,})$/.test(ct) || /^>\s?/.test(ct)) break;
      if (/^(\s*)([-*+]|\d+[.)])\s+/.test(cur)) break;
      if (ct.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) break;
      para.push(ct);
      i++;
    }
    if (para.length) {
      out.push(`<p class="ag-md-p">${para.map(renderInline).join('<br>')}</p>`);
    } else {
      i++;
    }
  }

  return out.join('');
}
