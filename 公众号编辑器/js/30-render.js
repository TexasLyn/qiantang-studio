/* ==========================================================================
   30-render.js —— 文章渲染器（预览与导出共用）
   产出：纯内联样式的 HTML 字符串，不含 class、<style>、<script>、按钮或任何编辑器控件。
   预览（设计稿）与导出（剪贴板 / HTML 文件）走同一个函数，保证所见即所得。
   ========================================================================== */

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
function numMark(i) { return i <= 20 ? CIRCLED[i - 1] : '(' + i + ')'; }

/* ---------- 富文本 → 导出用内联 HTML ---------- */
/* 盘古之白：中英文之间自动补一个空格（pangu.js 的规则式做法，MIT）
   只处理纯文本节点，不动标签；网址与纯英文/纯中文不受影响 */
const PANGU_CJK = '\\u2E80-\\u2EFF\\u2F00-\\u2FDF\\u3040-\\u30FF\\u3100-\\u312F\\u3200-\\u32FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\uFE30-\\uFE4F\\uFF00-\\uFFEF';
const PANGU_A = 'A-Za-z0-9@%&\\$';
function panguText(s) {
  const t = String(s == null ? '' : s);
  if (!/[\u4E00-\u9FFF]/.test(t) || !/[A-Za-z0-9]/.test(t) || /https?:\/\//i.test(t)) return t;
  return t
    .replace(new RegExp('([' + PANGU_CJK + '])([' + PANGU_A + '])', 'g'), '$1 $2')
    .replace(new RegExp('([' + PANGU_A + '])([' + PANGU_CJK + '])', 'g'), '$1 $2');
}

const CHEM_SUB_MAP = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', 'n': 'ₙ' };
const CHEM_SUP_MAP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', 'n': 'ⁿ' };
function chemUnicode(raw, map) {
  const s = String(raw == null ? '' : raw);
  if (!s) return null;
  let out = '';
  for (const ch of s) {
    if (!Object.prototype.hasOwnProperty.call(map, ch)) return null;
    out += map[ch];
  }
  return out;
}

const BODY_INK = '#2c3533';
const TINT_TEAL = 'rgba(0,126,108,0.06)';
const TINT_GRAY = 'rgba(128,128,128,0.08)';

function exportRichNode(node, pangu, chem) {
  if (node.nodeType === 3) return esc(pangu ? panguText(node.nodeValue) : node.nodeValue);
  if (node.nodeType !== 1) return '';
  const tag = node.tagName;
  const kids = Array.from(node.childNodes).map(function (c) { return exportRichNode(c, pangu, chem); }).join('');
  switch (tag) {
    case 'BR': return '<br>';
    case 'STRONG': return '<strong style="font-weight:700;">' + kids + '</strong>';
    case 'EM': return '<em style="font-style:italic;">' + kids + '</em>';
    case 'U': return '<span style="text-decoration:underline;">' + kids + '</span>';
    case 'SUB': {
      if (chem) { const u = chemUnicode(node.textContent, CHEM_SUB_MAP); if (u != null) return u; }
      return '<span style="font-size:0.72em;vertical-align:sub;">' + kids + '</span>';
    }
    case 'SUP': {
      if (chem) { const u = chemUnicode(node.textContent, CHEM_SUP_MAP); if (u != null) return u; }
      return '<span style="font-size:0.72em;vertical-align:super;">' + kids + '</span>';
    }
    case 'SPAN': {
      const st = node.style || {};
      const va = String(st.verticalAlign || '').toLowerCase();
      if (chem && (va === 'super' || va === 'sub')) {
        const u = chemUnicode(node.textContent, va === 'sub' ? CHEM_SUB_MAP : CHEM_SUP_MAP);
        if (u != null) return u;
      }
      const parts = [];
      const col = normColor(st.color);
      if (col) parts.push('color:' + col);
      if (va === 'super' || va === 'sub') parts.push('font-size:0.72em;vertical-align:' + va);
      return parts.length ? '<span style="' + parts.join(';') + '">' + kids + '</span>' : kids;
    }
    default: return kids;
  }
}
function exportRich(html, pangu, chem) {
  const tpl = document.createElement('template');
  tpl.innerHTML = sanitizeRich(html);
  return Array.from(tpl.content.childNodes).map(function (n) { return exportRichNode(n, pangu, chem); }).join('');
}

/* ---------- 渲染上下文 ---------- */
function RenderCtx(opts, prepared) {
  this.opts = Object.assign({
    mode: 'design',            // design | export
    imageMode: 'keep',         // keep | placeholder | collect
    placeholderRemote: false,
    includeTide: false,
    maxW: 1080,
    headFont: 'song',
    brandFonts: false,     // 预览与导出的 HTML 文件用内嵌品牌字体；剪贴板导出关闭
    markBlocks: false,     // 仅预览用：给每个模块包一层 data-bid，方便定位与高亮
    pangu: true,           // 中英文之间自动补空格
    darkGuard: false,      // 默认关闭白底补丁：根节点透明，交给微信深色模式自适应
    fontFidelity: false,   // 标题转图片，保证微信里仍是品牌宋体
    bodySize: 15,          // 正文字号（px）
    bodyLineHeight: 1.85,  // 正文行距
    bodyBold: false,       // 正文加粗
    unicodeChem: false     // 化学上下标转 Unicode（微信后台会丢弃部分内联 sub/sup）
  }, opts || {});
  const o = this.opts;
  const bs = Number(o.bodySize);
  o.bodySize = isFinite(bs) && bs >= 10 && bs <= 40 ? bs : 15;
  const blh = Number(o.bodyLineHeight);
  o.bodyLineHeight = isFinite(blh) && blh >= 1 && blh <= 3 ? blh : 1.85;
  o.bodyBold = !!o.bodyBold;
  o.unicodeChem = !!o.unicodeChem;
  o.darkGuard = !!o.darkGuard;
  this.prepared = prepared || null;
  this.images = [];
  this.secNo = 0;
  this.placeholders = 0;
}
RenderCtx.prototype.headFont = function () {
  if (this.opts.headFont === 'hei') return this.opts.brandFonts ? F.heiBrand : F.hei;
  return this.opts.brandFonts ? F.songBrand : F.song;
};
RenderCtx.prototype.bodyFont = function () { return this.opts.brandFonts ? F.heiBrand : F.hei; };
RenderCtx.prototype.numFont = function () { return this.opts.brandFonts ? F.numBrand : F.num; };

RenderCtx.prototype.placeholderHTML = function (rec, widthPct) {
  rec.placeholder = true;
  rec.index = ++this.placeholders;
  const w = widthPct ? 'width:' + widthPct + '%;' : '';
  return '<section style="' + w + 'box-sizing:border-box;margin:0 auto;border:1px solid ' + C.lineStrong + ';background:' + C.paper2 + ';padding:16px 12px;text-align:center;">' +
    '<section style="font-size:13px;line-height:1.6;color:' + C.ink700 + ';">图片占位 ' + numMark(rec.index) + '</section>' +
    '<section style="font-size:12px;line-height:1.6;color:' + C.ink500 + ';margin-top:4px;">' + esc(rec.name || '未命名图片') + (rec.natW ? ' · ' + rec.natW + '×' + rec.natH : '') + '</section>' +
    '<section style="font-size:12px;line-height:1.6;color:' + C.ink500 + ';">请在公众号后台此处插入图片</section>' +
    '</section>';
};
RenderCtx.prototype.brokenHTML = function (rec, why) {
  rec.broken = true;
  return '<section style="border:1px solid ' + C.errLine + ';background:' + C.errBg + ';color:' + C.errFg + ';padding:12px;font-size:13px;line-height:1.6;">' +
    '图片无法导出：' + esc(rec.name || '未命名图片') + '（' + esc(why || '地址无效') + '）</section>';
};

/* 标题字体保真：把标题文字渲染成 PNG，保证在微信里仍是品牌宋体 */
RenderCtx.prototype.heading = function (key, html, st) {
  if (!this.opts.fontFidelity) return null;
  const text = plainOf(html);
  if (!text) return null;
  const rec = {
    key: key, src: '', name: '标题：' + text.slice(0, 14), kind: 'heading',
    natW: 0, natH: 0, local: true, remote: false, broken: false, placeholder: false, index: 0,
    text: text, style: st
  };
  this.images.push(rec);
  if (this.opts.imageMode === 'placeholder') return this.placeholderHTML(rec, 100);
  const prep = this.prepared ? this.prepared.get(key) : null;
  if (!prep || !prep.ok) return this.brokenHTML(rec, (prep && prep.reason) || '标题渲染失败');
  return '<img src="' + esc(prep.src) + '" alt="' + esc(text) + '" style="display:block;width:100%;max-width:' + (st.maxWidth || 343) + 'px;height:auto;border:0;" />';
};
RenderCtx.prototype.rich = function (html) { return exportRich(html, this.opts.pangu !== false, this.opts.unicodeChem === true); };
RenderCtx.prototype.bodyStyle = function () {
  const o = this.opts;
  return 'font-size:' + o.bodySize + 'px;line-height:' + o.bodyLineHeight + ';font-weight:' + (o.bodyBold ? 700 : 400) + ';';
};
RenderCtx.prototype.txt = function (s) { return esc(panguText(s)).replace(/\n/g, '<br>'); };

RenderCtx.prototype.img = function (key, src, meta, styleStr, alt) {
  meta = meta || {};
  const rec = {
    key: key, src: src || '', name: meta.name || '', kind: meta.kind || 'image',
    natW: meta.natW || 0, natH: meta.natH || 0,
    local: isDataImg(src), remote: isRemoteImg(src),
    broken: !isUsableSrc(src), placeholder: false, index: 0
  };
  this.images.push(rec);
  const prep = this.prepared ? this.prepared.get(key) : null;
  if (prep && !prep.ok) rec.broken = true;
  if (rec.broken) {
    const why = isBlobUrl(src) ? 'blob 地址无法导出' : (prep && prep.reason) ? prep.reason : (src ? '地址无效' : '未上传图片');
    return this.brokenHTML(rec, why);
  }
  const mode = this.opts.imageMode;
  const needPh = mode === 'placeholder' && (rec.local || (rec.remote && this.opts.placeholderRemote));
  if (needPh) return this.placeholderHTML(rec, meta.widthPct);
  const finalSrc = prep && prep.ok ? prep.src : src;
  return '<img src="' + esc(finalSrc) + '" alt="' + esc(alt || rec.name || '') + '" style="' + styleStr + '" />';
};

RenderCtx.prototype.tide = function (where) {
  /* 潮纹只用整幅原始比例摆放，不裁切；右对齐，只在左侧渐隐（VI 第 4 节） */
  if (this.opts.mode === 'design') {
    return '<section style="margin-top:10px;line-height:0;text-align:right;">' +
      '<section style="display:inline-block;width:72%;max-width:100%;-webkit-mask-image:linear-gradient(to right,transparent 0%,#000 52%);mask-image:linear-gradient(to right,transparent 0%,#000 52%);opacity:.46;">' +
      '<img src="' + QTH_ASSETS.tide + '" alt="" style="display:block;width:100%;height:auto;border:0;" />' +
      '</section></section>';
  }
  if (!this.opts.includeTide) return '';
  return '<section style="margin-top:10px;line-height:0;text-align:right;">' +
    this.img('brand:tide:' + where, QTH_ASSETS.tide, { name: '潮纹装饰', kind: 'brand', natW: 1201, natH: 540 },
      'display:inline-block;width:72%;max-width:100%;height:auto;border:0;opacity:.46;', '') +
    '</section>';
};

/* ---------- 各模块渲染 ---------- */
const RENDERERS = {};

RENDERERS.header = function (b, ctx) {
  let h = '<section style="padding:22px 0 0;">';
  if (b.showLogo !== false) {
    h += '<span style="background:#ffffff;padding:4px 10px;border-radius:6px;display:inline-block;">' +
      ctx.img('brand:lockup', QTH_ASSETS.lockup, { name: '钱塘化韵 Logo', kind: 'brand', natW: 385, natH: 88 },
        'display:block;height:40px;width:auto;border:0;', '钱塘化韵') + '</span>';
  }
  const meta = [b.column, b.issue].filter(Boolean).map((s) => ctx.txt(s)).join(' · ');
  if (meta || b.seal) {
    h += '<section style="margin-top:14px;font-size:12px;line-height:1.5;color:' + C.ink500 + ';letter-spacing:.18em;">' +
      '<span style="display:inline-block;width:28px;height:1px;background:' + C.lineStrong + ';vertical-align:middle;margin-right:10px;"></span>' +
      meta +
      (b.seal ? ctx.img('brand:seal', QTH_ASSETS.seal, { name: '原创印章', kind: 'brand', natW: 152, natH: 154 },
        'display:inline-block;height:20px;width:auto;vertical-align:middle;margin-left:8px;border:0;', '原创') : '') +
      '</section>';
  }
  h += '<section style="margin-top:16px;height:1px;background:' + C.line + ';"></section>';
  h += ctx.tide('header');
  return h + '</section>';
};

function renderNoteBlock(b, ctx, isEnd) {
  const f = ctx.headFont();
  const label = b.label || (isEnd ? '结语' : '前言');
  const bottom = isEnd ? 'border-bottom:2px solid ' + C.teal100 + ';' : 'border-bottom:1px solid ' + C.line + ';';
  return '<section style="margin:' + (isEnd ? '30px 0 0' : '26px 0 22px') + ';padding:16px 16px 14px;background:' + TINT_TEAL + ';border-top:1px solid ' + C.line + ';' + bottom + '">' +
    '<section style="font-size:12px;line-height:1.5;letter-spacing:.2em;color:' + C.teal700 + ';">' + ctx.txt(label) + '</section>' +
    (b.title ? (ctx.heading('head:' + b.id, b.title, { size: 20, weight: 600, color: C.ink, lineHeight: 1.4, family: ctx.headFont(), maxWidth: 311 }) ||
      '<section style="margin-top:6px;font-family:' + f + ';font-size:20px;line-height:1.4;font-weight:600;color:' + C.ink + ';">' + ctx.rich(b.title) + '</section>') : '') +
    (b.body ? '<section style="margin-top:10px;' + ctx.bodyStyle() + 'color:' + BODY_INK + ';">' + ctx.rich(b.body) + '</section>' : '') +
    '</section>';
}
RENDERERS.preface = function (b, ctx) { return renderNoteBlock(b, ctx, false); };
RENDERERS.conclusion = function (b, ctx) { return renderNoteBlock(b, ctx, true); };

RENDERERS.h1 = function (b, ctx) {
  const f = ctx.headFont();
  const numbered = b.numbered !== false;
  let no = '';
  if (numbered) { ctx.secNo++; no = '<section style="font-family:' + ctx.numFont() + ';font-size:12px;line-height:1.5;letter-spacing:.18em;color:' + C.teal700 + ';">' + pad2(ctx.secNo) + '</section>'; }
  const title = ctx.heading('head:' + b.id, b.text, { size: 22, weight: 600, color: C.ink, lineHeight: 1.4, family: f, maxWidth: 343 }) ||
    '<section style="margin-top:' + (no ? '6px' : '0') + ';font-family:' + f + ';font-size:22px;line-height:1.4;font-weight:600;letter-spacing:.02em;color:' + C.ink + ';">' + ctx.rich(b.text) + '</section>';
  return '<section style="margin:34px 0 16px;">' + no + title +
    '<section style="margin-top:12px;height:1px;background:' + C.line + ';"></section>' +
    '</section>';
};

RENDERERS.h2 = function (b, ctx) {
  const f = ctx.headFont();
  const title = ctx.heading('head:' + b.id, b.text, { size: 18, weight: 600, color: C.ink, lineHeight: 1.45, family: f, maxWidth: 331 }) ||
    '<section style="border-left:2px solid ' + C.teal100 + ';padding-left:10px;font-family:' + f + ';font-size:18px;line-height:1.45;font-weight:600;color:' + C.ink + ';">' + ctx.rich(b.text) + '</section>';
  return '<section style="margin:26px 0 12px;">' + title + '</section>';
};

RENDERERS.p = function (b, ctx) {
  const align = b.align === 'center' ? 'center' : b.align === 'right' ? 'right' : b.align === 'justify' ? 'justify' : 'left';
  return '<p style="margin:0 0 16px;' + ctx.bodyStyle() + 'color:' + BODY_INK + ';text-align:' + align + ';">' + ctx.rich(b.text) + '</p>';
};

RENDERERS.list = function (b, ctx) {
  const items = (b.items || []).filter((t) => plainOf(t));
  if (!items.length) return '';
  const rows = items.map((t, i) => {
    const mark = b.ordered ? (i + 1) + '.' : '•';
    return '<tr>' +
      '<td style="width:26px;padding:0 8px 0 0;vertical-align:top;font-family:' + ctx.numFont() + ';' + ctx.bodyStyle() + 'color:' + C.teal700 + ';">' + mark + '</td>' +
      '<td style="padding:0;vertical-align:top;' + ctx.bodyStyle() + 'color:' + BODY_INK + ';">' + ctx.rich(t) + '</td>' +
      '</tr>';
  }).join('');
  return '<table style="width:100%;border-collapse:collapse;margin:0 0 16px;"><tbody>' + rows + '</tbody></table>';
};

RENDERERS.callout = function (b, ctx) {
  const T = TONES[b.tone] || TONES.key;
  const tag = b.tag == null ? T.tag : b.tag;
  const head = (tag || b.title)
    ? '<section style="margin-bottom:6px;font-size:14px;line-height:1.5;font-weight:600;color:' + T.fg + ';">' +
      (tag ? '<span style="display:inline-block;font-size:12px;line-height:1.5;padding:0 6px;margin-right:8px;border:1px solid ' + T.fg + ';">' + ctx.txt(tag) + '</span>' : '') +
      (b.title ? ctx.rich(b.title) : '') + '</section>'
    : '';
  return '<section style="margin:0 0 18px;padding:14px 16px;background:' + TINT_GRAY + ';border-left:3px solid ' + T.fg + ';">' + head +
    (b.body ? '<section style="' + ctx.bodyStyle() + 'color:' + BODY_INK + ';">' + ctx.rich(b.body) + '</section>' : '') +
    '</section>';
};

RENDERERS.card = function (b, ctx) {
  const f = ctx.headFont();
  return '<section style="margin:0 0 20px;border:1px solid ' + C.line + ';border-top:2px solid ' + C.teal + ';background:' + TINT_TEAL + ';padding:16px 16px 14px;">' +
    (b.tag ? '<section style="font-size:12px;line-height:1.5;letter-spacing:.14em;color:' + C.teal700 + ';">' + ctx.txt(b.tag) + '</section>' : '') +
    (b.title ? (ctx.heading('head:' + b.id, b.title, { size: 18, weight: 600, color: C.ink, lineHeight: 1.45, family: f, maxWidth: 311 }) ||
      '<section style="margin-top:6px;font-family:' + f + ';font-size:18px;line-height:1.45;font-weight:600;color:' + C.ink + ';">' + ctx.rich(b.title) + '</section>') : '') +
    '<section style="margin-top:10px;height:1px;background:' + C.line + ';"></section>' +
    (b.body ? '<section style="margin-top:10px;' + ctx.bodyStyle() + 'color:' + BODY_INK + ';">' + ctx.rich(b.body) + '</section>' : '') +
    (b.note ? '<section style="margin-top:10px;font-size:13px;line-height:1.6;color:' + C.ink500 + ';border-left:2px solid ' + C.teal100 + ';padding-left:8px;">' + ctx.rich(b.note) + '</section>' : '') +
    '</section>';
};

RENDERERS.quote = function (b, ctx) {
  return '<section style="margin:0 0 18px;padding:2px 0 2px 14px;border-left:2px solid ' + C.teal100 + ';">' +
    (b.body ? '<section style="' + ctx.bodyStyle() + 'color:' + BODY_INK + ';">' + ctx.rich(b.body) + '</section>' : '') +
    (b.source ? '<section style="margin-top:6px;font-size:13px;line-height:1.6;color:' + C.ink500 + ';">—— ' + ctx.txt(b.source) + '</section>' : '') +
    '</section>';
};

RENDERERS.divider = function (b, ctx) {
  if (b.style === 'short') {
    return '<section style="margin:26px 0;text-align:center;"><span style="display:inline-block;width:28px;height:1px;background:' + C.teal + ';"></span></section>';
  }
  if (b.style === 'double') {
    return '<section style="margin:26px 0;"><section style="height:1px;background:' + C.line + ';"></section>' +
      '<section style="margin-top:3px;height:2px;background:' + C.teal100 + ';"></section></section>';
  }
  return '<section style="margin:26px 0;height:1px;background:' + C.line + ';"></section>';
};

RENDERERS.image = function (b, ctx) {
  const w = clamp(Number(b.w) || 100, 20, 100);
  const align = b.align === 'left' || b.align === 'right' ? b.align : 'center';
  const margin = align === 'center' ? '0 auto' : align === 'left' ? '0 auto 0 0' : '0 0 0 auto';
  const style = 'display:block;width:' + w + '%;max-width:100%;height:auto;margin:' + margin + ';' +
    (b.border ? 'border:1px solid ' + C.line + ';' : '') + (b.radius ? 'border-radius:2px;' : '');
  return '<section style="margin:0 0 20px;">' +
    ctx.img('img:' + b.id, b.src, { name: b.name || '图片', kind: 'image', natW: b.natW, natH: b.natH, widthPct: w }, style, b.name) +
    (b.caption ? '<section style="margin-top:8px;font-size:13px;line-height:1.6;color:' + C.ink500 + ';text-align:' + (align === 'center' ? 'center' : align) + ';">' + ctx.txt(b.caption) + '</section>' : '') +
    '</section>';
};

RENDERERS.gallery = function (b, ctx) {
  const items = (b.items || []).filter((it) => it && it.src);
  if (!items.length) return '';
  const w = clamp(Number(b.w) || 100, 20, 100);
  const align = b.align === 'left' || b.align === 'right' ? b.align : 'center';
  const gap = clamp(Number(b.gap) || 0, 0, 40);
  const cols = b.cols === 2 ? 2 : 1;
  const imgStyle = 'display:block;width:100%;max-width:100%;height:auto;border:0;';
  const cell = (it, i) => ctx.img('gal:' + it.id, it.src, { name: it.name || ('图片 ' + (i + 1)), kind: 'image', natW: it.natW, natH: it.natH, widthPct: 100 }, imgStyle, it.name) +
    (b.numbering ? '<section style="margin-top:4px;font-size:12px;line-height:1.5;color:' + C.ink500 + ';text-align:center;">第 ' + (i + 1) + ' 页</section>' : '');
  let body = '';
  if (cols === 2) {
    let rows = '';
    for (let i = 0; i < items.length; i += 2) {
      rows += '<tr>' +
        '<td style="width:50%;padding:0 ' + (gap / 2) + 'px ' + gap + 'px 0;vertical-align:top;">' + cell(items[i], i) + '</td>' +
        '<td style="width:50%;padding:0 0 ' + gap + 'px ' + (gap / 2) + 'px;vertical-align:top;">' + (items[i + 1] ? cell(items[i + 1], i + 1) : '') + '</td>' +
        '</tr>';
    }
    body = '<table style="width:100%;border-collapse:collapse;table-layout:fixed;"><tbody>' + rows + '</tbody></table>';
  } else {
    body = items.map((it, i) => '<section style="margin:0 0 ' + gap + 'px;">' + cell(it, i) + '</section>').join('');
  }
  const ml = align === 'center' || align === 'right' ? 'auto' : '0';
  const mr = align === 'center' || align === 'left' ? 'auto' : '0';
  return '<section style="margin:0 0 20px;width:' + w + '%;margin-left:' + ml + ';margin-right:' + mr + ';">' + body +
    (b.caption ? '<section style="margin-top:8px;font-size:13px;line-height:1.6;color:' + C.ink500 + ';text-align:' + (align === 'center' ? 'center' : align) + ';">' + ctx.txt(b.caption) + '</section>' : '') +
    '</section>';
};

RENDERERS.code = function (b, ctx) {
  const text = String(b.text == null ? '' : b.text);
  if (!text.trim()) return '';
  const lines = text.split('\n').map((l) => esc(l).replace(/ /g, '&nbsp;')).join('<br>');
  return '<section style="margin:0 0 18px;padding:12px 14px;background:' + TINT_GRAY + ';border:1px solid ' + C.line + ';border-left:2px solid ' + C.teal100 + ';">' +
    (b.lang ? '<section style="font-size:12px;line-height:1.5;color:' + C.ink500 + ';letter-spacing:.14em;margin-bottom:6px;">' + ctx.txt(b.lang) + '</section>' : '') +
    '<section style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;line-height:1.7;color:' + C.ink700 + ';white-space:pre-wrap;word-break:break-word;">' + lines + '</section>' +
    '</section>';
};

RENDERERS.caption = function (b, ctx) {
  return '<section style="margin:0 0 18px;font-size:13px;line-height:1.6;color:' + C.ink500 + ';text-align:center;">' +
    (b.prefix ? '<span style="color:' + C.teal700 + ';">' + ctx.txt(b.prefix) + '</span>　' : '') +
    ctx.rich(b.text) + '</section>';
};

RENDERERS.table = function (b, ctx) {
  const rows = b.rows || [];
  if (!rows.length) return '';
  const cols = Math.max.apply(null, rows.map((r) => r.length));
  const aligns = Array.isArray(b.aligns) ? b.aligns : [];
  const o = ctx.opts;
  const cell = (c, isHead, ci) => '<td style="padding:8px 10px;border:1px solid ' + C.line + ';vertical-align:top;font-size:' + o.bodySize + 'px;line-height:' + o.bodyLineHeight + ';font-weight:' + (isHead ? (o.bodyBold ? 700 : 600) : (o.bodyBold ? 700 : 400)) + ';word-break:break-word;text-align:' + (aligns[ci] || 'left') + ';' +
    (isHead ? 'background:' + TINT_GRAY + ';color:' + C.ink + ';' : 'color:' + BODY_INK + ';') + '">' + ctx.rich(c) + '</td>';
  let body = '';
  rows.forEach((r, ri) => {
    const isHead = !!b.head && ri === 0;
    let cells = '';
    for (let ci = 0; ci < cols; ci++) cells += cell(r[ci] == null ? '' : r[ci], isHead, ci);
    body += '<tr>' + cells + '</tr>';
  });
  return '<section style="margin:0 0 20px;overflow-x:auto;"><table style="width:100%;border-collapse:collapse;table-layout:fixed;">' + body + '</table></section>';
};

const _qrCache = new Map();
function cachedQR(text) {
  if (!text) return null;
  if (_qrCache.has(text)) return _qrCache.get(text);
  const d = makeQRDataURL(text);
  const rec = d ? { src: d, size: makeQRDataURL.lastSize || 0 } : null;
  _qrCache.set(text, rec);
  return rec;
}

RENDERERS.downloads = function (b, ctx) {
  const f = ctx.headFont();
  const items = (b.items || []);
  let h = '<section style="margin:0 0 22px;border:1px solid ' + C.line + ';background:transparent;">';
  h += '<section style="padding:14px 16px;background:' + TINT_GRAY + ';border-bottom:1px solid ' + C.line + ';">' +
    '<section style="font-size:12px;line-height:1.5;letter-spacing:.16em;color:' + C.teal700 + ';">资料下载</section>' +
    (b.title ? '<section style="margin-top:4px;font-family:' + f + ';font-size:18px;line-height:1.45;font-weight:600;color:' + C.ink + ';">' + ctx.rich(b.title) + '</section>' : '') +
    (b.intro ? '<section style="margin-top:6px;font-size:13px;line-height:1.7;color:' + C.ink700 + ';">' + ctx.rich(b.intro) + '</section>' : '') +
    '</section>';
  items.forEach((it, i) => {
    const show = it.show || {};
    const last = i === items.length - 1;
    h += '<section style="padding:16px;' + (last ? '' : 'border-bottom:1px solid ' + C.line + ';') + '">';
    if (show.name !== false && it.name) {
      h += '<section style="font-size:17px;line-height:1.45;font-weight:600;color:' + C.ink + ';">' +
        '<span style="font-family:' + ctx.numFont() + ';color:' + C.teal700 + ';margin-right:8px;">' + pad2(i + 1) + '</span>' + ctx.txt(it.name) + '</section>';
    }
    if (show.format !== false && it.format) {
      h += '<section style="margin-top:6px;"><span style="display:inline-block;font-size:12px;line-height:1.5;padding:1px 6px;border:1px solid ' + C.lineStrong + ';color:' + C.ink700 + ';">' + ctx.txt(it.format) + '</span></section>';
    }
    if (show.desc !== false && it.desc) {
      h += '<section style="margin-top:8px;font-size:14px;line-height:1.7;color:' + C.ink700 + ';">' + ctx.rich(it.desc) + '</section>';
    }
    if (show.url !== false && it.url) {
      h += '<section style="margin-top:10px;padding:10px 12px;background:' + TINT_GRAY + ';border:1px solid ' + C.line + ';">' +
        '<section style="font-size:12px;line-height:1.5;color:' + C.ink500 + ';">下载地址（复制到浏览器打开）</section>' +
        '<section style="margin-top:4px;font-family:' + ctx.numFont() + ';font-size:13px;line-height:1.6;color:' + C.teal700 + ';word-break:break-all;">' + ctx.txt(it.url) + '</section>' +
        '</section>';
    }
    if (show.code !== false && it.code) {
      h += '<section style="margin-top:8px;font-size:14px;line-height:1.6;color:' + C.ink700 + ';">提取码：<span style="font-family:' + ctx.numFont() + ';font-weight:600;letter-spacing:.08em;color:' + C.ink + ';">' + ctx.txt(it.code) + '</span></section>';
    }
    if (show.note !== false && it.note) {
      h += '<section style="margin-top:8px;font-size:13px;line-height:1.6;color:' + C.ink500 + ';border-left:2px solid ' + C.teal100 + ';padding-left:8px;">' + ctx.rich(it.note) + '</section>';
    }
    if (show.qr !== false && it.qrMode !== 'none') {
      let qrSrc = '', qrName = '', qrSize = 0;
      if (it.qrMode === 'upload') { qrSrc = it.qrSrc || ''; qrName = it.qrName || '下载二维码'; }
      else if (it.url) {
        const q = cachedQR(it.url);
        if (q) { qrSrc = q.src; qrName = '下载二维码（按下载地址生成）'; qrSize = q.size; }
      }
      if (qrSrc) {
        h += '<section style="margin-top:12px;text-align:center;">' +
          ctx.img('qr:' + it.id, qrSrc, { name: qrName, kind: 'qr', natW: qrSize, natH: qrSize }, 'display:inline-block;width:132px;height:auto;border:1px solid ' + C.line + ';background:#FFFFFF;', '下载二维码') +
          '<section style="margin-top:6px;font-size:12px;line-height:1.5;color:' + C.ink500 + ';">扫码下载</section></section>';
      }
    }
    h += '</section>';
  });
  if (b.tip) {
    h += '<section style="padding:10px 16px;background:' + TINT_GRAY + ';border-top:1px solid ' + C.line + ';font-size:12px;line-height:1.7;color:' + C.ink500 + ';">' + ctx.rich(b.tip) + '</section>';
  }
  return h + '</section>';
};

RENDERERS.footer = function (b, ctx) {
  let h = '<section style="margin-top:30px;background:' + TINT_GRAY + ';border-top:1px solid ' + C.line + ';padding:20px 16px 0;">';
  h += '<span style="background:#ffffff;padding:4px 10px;border-radius:6px;display:inline-block;">' +
    ctx.img('brand:lockup:footer', QTH_ASSETS.lockup, { name: '钱塘化韵 Logo', kind: 'brand', natW: 385, natH: 88 },
      'display:block;height:36px;width:auto;border:0;', '钱塘化韵') + '</span>';
  if (b.intro) h += '<section style="margin-top:12px;font-size:14px;line-height:1.7;color:' + C.ink700 + ';">' + ctx.rich(b.intro) + '</section>';
  if (b.cta) h += '<section style="margin-top:12px;font-size:15px;line-height:1.6;font-weight:600;color:' + C.teal700 + ';">' + ctx.rich(b.cta) + '</section>';
  if (b.showQr !== false) {
    if (b.qrSrc) {
      h += '<section style="margin-top:14px;text-align:center;">' +
        ctx.img('footer:qr', b.qrSrc, { name: b.qrName || '公众号二维码', kind: 'qr' },
          'display:inline-block;width:132px;height:auto;border:1px solid ' + C.line + ';background:#FFFFFF;', '公众号二维码') +
        '<section style="margin-top:6px;font-size:12px;line-height:1.5;color:' + C.ink500 + ';">微信搜索「钱塘化韵」关注</section></section>';
    } else if (ctx.opts.mode === 'design') {
      h += '<section style="margin-top:14px;padding:12px;border:1px dashed ' + C.lineStrong + ';text-align:center;font-size:12px;line-height:1.6;color:' + C.ink500 + ';">请在左侧「品牌页脚」里上传公众号二维码</section>';
    }
  }
  if (b.showGroups) {
    h += '<section style="margin-top:14px;padding-top:12px;border-top:1px solid ' + C.line + ';font-size:13px;line-height:1.8;color:' + C.ink700 + ';">' +
      '教师 QQ 群 <span style="font-family:' + ctx.numFont() + ';">' + ctx.txt(b.teacherGroup) + '</span><br>' +
      '学生 QQ 群 <span style="font-family:' + ctx.numFont() + ';">' + ctx.txt(b.studentGroup) + '</span></section>';
  }
  if (b.copyright) {
    h += '<section style="margin-top:14px;padding-top:12px;border-top:1px solid ' + C.line + ';font-size:12px;line-height:1.7;color:' + C.ink500 + ';">' + ctx.rich(b.copyright) + '</section>';
  }
  h += ctx.tide('footer');
  return h + '</section>';
};

/* ---------- 整篇 ---------- */
function wrapArticle(inner, ctx) {
  /* 深色模式：默认透明底让微信自行适配；仅当显式开启 darkGuard 时才铺浅色底 */
  const guard = ctx && ctx.opts.darkGuard ? 'background-color:' + C.paper + ';' : 'background:transparent;';
  const font = ctx ? ctx.bodyFont() : F.hei;
  const o = ctx ? ctx.opts : { bodySize: 15, bodyLineHeight: 1.85 };
  return '<section style="max-width:677px;margin:0 auto;padding:0 16px;box-sizing:border-box;font-family:' + font + ';font-size:' + o.bodySize + 'px;line-height:' + o.bodyLineHeight + ';color:' + BODY_INK + ';letter-spacing:.01em;word-break:break-word;overflow-wrap:break-word;text-align:left;' + guard + '">' + inner + '</section>';
}

function renderArticle(article, opts, prepared) {
  const ctx = new RenderCtx(opts, prepared);
  const parts = [];
  (article.blocks || []).forEach((b) => {
    if (!b || b.hidden) return;
    const fn = RENDERERS[b.type];
    if (!fn) return;
    const out = fn(b, ctx);
    if (!out) return;
    parts.push(ctx.opts.markBlocks ? '<div data-bid="' + esc(b.id) + '">' + out + '</div>' : out);
  });
  return { html: wrapArticle(parts.join(''), ctx), images: ctx.images, placeholders: ctx.placeholders };
}

async function ensureBrandFonts() {
  if (!document.fonts || !document.fonts.load) return;
  try {
    await Promise.all([
      document.fonts.load('600 22px "QTH Song"'),
      document.fonts.load('600 22px "QTH Latin Serif"'),
      document.fonts.load('400 16px "QTH Latin Sans"')
    ]);
  } catch (e) { /* 字体没加载成功就用系统字体，不影响功能 */ }
}

const NO_LINE_START = '，。、；：？！）】」』》%';
function wrapCanvasText(cx, text, maxW) {
  const lines = [];
  let cur = '';
  for (const ch of String(text)) {
    const test = cur + ch;
    if (cur && cx.measureText(test).width > maxW) {
      if (NO_LINE_START.indexOf(ch) >= 0) { cur = test; continue; }
      lines.push(cur);
      cur = ch;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/* 标题字体保真：按手机正文宽度排版，3 倍像素输出，透明底 */
async function renderTextImage(text, st) {
  st = st || {};
  const W = st.maxWidth || 343;
  const scale = 3;
  const size = st.size || 22;
  const lh = Math.round(size * (st.lineHeight || 1.4));
  const font = (st.weight || 600) + ' ' + size + 'px ' + (st.family || F.songBrand);
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = font;
  const lines = wrapCanvasText(probe, text, W);
  const H = lines.length * lh + 6;
  const cv = document.createElement('canvas');
  cv.width = W * scale;
  cv.height = H * scale;
  const cx = cv.getContext('2d');
  cx.scale(scale, scale);
  cx.font = font;
  cx.fillStyle = st.color || C.ink;
  cx.textBaseline = 'middle';
  lines.forEach((ln, i) => cx.fillText(ln, 0, lh / 2 + i * lh + 3));
  return { src: cv.toDataURL('image/png'), w: W * scale, h: H * scale, ok: true, remote: false };
}

/* 第一遍渲染只收集图片引用，第二遍按引用重绘成可导出的位图 */
async function prepareImages(article, opts) {
  const pass1 = renderArticle(article, Object.assign({}, opts, { imageMode: 'collect' }), null);
  const map = new Map();
  if (opts.fontFidelity) await ensureBrandFonts();
  for (const rec of pass1.images) {
    if (map.has(rec.key)) continue;
    if (rec.kind === 'heading') {
      try { map.set(rec.key, await renderTextImage(rec.text, rec.style)); }
      catch (e) { map.set(rec.key, { ok: false, reason: (e && e.message) || '标题渲染失败' }); }
      continue;
    }
    if (!rec.src) { map.set(rec.key, { ok: false, reason: '没有图片地址' }); continue; }
    if (isRemoteImg(rec.src)) { map.set(rec.key, { ok: true, src: rec.src, remote: true }); continue; }
    try { map.set(rec.key, await rasterize(rec.src, opts.maxW, { forcePng: rec.kind === 'qr' })); }
    catch (e) { map.set(rec.key, { ok: false, reason: (e && e.message) || '图片处理失败' }); }
  }
  return map;
}

async function buildExport(article, opts) {
  const o = Object.assign({
    mode: 'export',
    imageMode: 'keep',
    placeholderRemote: false,
    includeTide: false,
    maxW: 1080,
    headFont: (article.settings && article.settings.headFont) || 'song',
    brandFonts: false,
    darkGuard: false,
    fontFidelity: false,
    markBlocks: false,
    pangu: true,
    bodySize: 15,
    bodyLineHeight: 1.85,
    bodyBold: false,
    unicodeChem: false
  }, opts || {});
  const prepared = await prepareImages(article, o);
  const out = renderArticle(article, o, prepared);
  return {
    html: out.html,
    text: toPlainText(out.html),
    images: out.images,
    placeholders: out.placeholders,
    prepared: prepared
  };
}

/* ---------- 纯文本 ---------- */
const PLAIN_BLOCKS = { SECTION: 1, P: 1, DIV: 1, TABLE: 1, TR: 1, H1: 1, H2: 1, H3: 1, LI: 1 };
function toPlainText(html) {
  const box = document.createElement('div');
  box.innerHTML = html;
  const out = [];
  const walk = (n) => {
    if (n.nodeType === 3) { out.push(n.nodeValue); return; }
    if (n.nodeType !== 1) return;
    const t = n.tagName;
    if (t === 'IMG') { out.push('[图片' + (n.getAttribute('alt') ? '：' + n.getAttribute('alt') : '') + ']'); return; }
    if (t === 'BR') { out.push('\n'); return; }
    const block = PLAIN_BLOCKS[t];
    if (block) out.push('\n');
    for (const c of n.childNodes) walk(c);
    if (block) out.push('\n');
  };
  walk(box);
  return out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* ---------- 独立 HTML 文件 ---------- */
function wrapStandaloneHTML(article, inner) {
  const title = esc((article.meta && article.meta.title) || '钱塘化韵 · 公众号图文');
  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<title>' + title + '</title>\n</head>\n' +
    '<body style="margin:0;padding:0;background:#F4F8F7;">\n' +
    '<div style="max-width:677px;margin:0 auto;background:#FFFFFF;padding:16px 0;">' + inner + '</div>\n' +
    '</body>\n</html>\n';
}
