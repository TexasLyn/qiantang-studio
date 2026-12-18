/* ==========================================================================
   65-docx.js —— Word(.docx) 文本提取（离线、无依赖）
   docx 本质是 zip：用浏览器自带的 DecompressionStream 解压 word/document.xml，
   再把段落、标题、列表与表格转成 Markdown，交给 Markdown 解析器生成模块。
   ========================================================================== */

async function inflateRaw(u8) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持解压（DecompressionStream），无法解析 Word 文档');
  }
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/* 极简 zip 读取：只取中央目录里列出的文件 */
async function readZipEntries(buf) {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 docx（zip）文件');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = {};
  for (let i = 0; i < count; i++) {
    if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder('utf-8').decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (local + 30 > u8.length) continue;
    const lNameLen = dv.getUint16(local + 26, true);
    const lExtraLen = dv.getUint16(local + 28, true);
    const start = local + 30 + lNameLen + lExtraLen;
    const raw = u8.subarray(start, start + compSize);
    if (method === 0) out[name] = raw;
    else if (method === 8) {
      try { out[name] = await inflateRaw(raw); } catch (e) { /* 单个条目失败就跳过 */ }
    }
  }
  return out;
}

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function docxRunsToText(xml) {
  let text = '';
  xml.replace(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>|<w:br\s*\/>|<w:tab\s*\/>/g, (m, t) => {
    if (t != null) text += t;
    else if (/<w:tab/.test(m)) text += ' ';
    else text += '\n';
    return '';
  });
  return decodeXmlEntities(text);
}

function docxParagraphToMd(p) {
  const text = docxRunsToText(p).replace(/\n+/g, ' ').trim();
  if (!text) return '';
  const style = /<w:pStyle w:val="([^"]+)"/.exec(p);
  const styleName = style ? style[1] : '';
  if (/^(Heading1|标题1|Title)$/i.test(styleName)) return '# ' + text;
  if (/^(Heading2|标题2)$/i.test(styleName)) return '## ' + text;
  if (/^(Heading3|标题3)$/i.test(styleName)) return '### ' + text;
  if (/<w:numPr[\s>]/.test(p)) return '- ' + text;
  return text;
}

function docxTableToMd(tbl) {
  const rows = [];
  tbl.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (tr) => {
    const cells = [];
    tr.replace(/<w:tc[ >][\s\S]*?<\/w:tc>/g, (tc) => {
      cells.push(docxRunsToText(tc).replace(/\n+/g, ' ').replace(/\|/g, '/').trim());
      return '';
    });
    if (cells.length) rows.push(cells);
    return '';
  });
  if (!rows.length) return '';
  const cols = Math.max.apply(null, rows.map((r) => r.length));
  rows.forEach((r) => { while (r.length < cols) r.push(''); });
  const lines = rows.map((r) => '| ' + r.join(' | ') + ' |');
  if (rows.length > 1) lines.splice(1, 0, '| ' + rows[0].map(() => '---').join(' | ') + ' |');
  return lines.join('\n');
}

async function extractDocxMarkdown(file) {
  const buf = await file.arrayBuffer();
  const entries = await readZipEntries(buf);
  const doc = entries['word/document.xml'];
  if (!doc) throw new Error('这个 docx 里没有找到正文（word/document.xml）');
  const xml = new TextDecoder('utf-8').decode(doc);
  const parts = [];
  const re = /<w:tbl[ >][\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>/g;
  let m;
  while ((m = re.exec(xml))) {
    const chunk = m[0];
    if (chunk.indexOf('<w:tbl') === 0) {
      const t = docxTableToMd(chunk);
      if (t) parts.push(t);
    } else {
      const p = docxParagraphToMd(chunk);
      if (p) parts.push(p);
    }
  }
  return parts.join('\n\n');
}
