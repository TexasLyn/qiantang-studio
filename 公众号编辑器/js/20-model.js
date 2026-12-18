/* ==========================================================================
   20-model.js —— 文章数据模型、模块定义、富文本清洗、示例文章
   ========================================================================== */

const ARTICLE_VERSION = 1;

function newDownloadItem() {
  return {
    id: uid('dl'),
    name: '',
    desc: '',
    format: '',
    url: '',
    code: '',
    note: '',
    qrMode: 'auto',   // auto | upload | none
    qrSrc: '',
    qrName: '',
    show: { name: true, desc: true, format: true, url: true, code: true, note: true, qr: true }
  };
}

const BLOCK_DEFS = {
  header: {
    label: '品牌页眉', group: '品牌',
    create: () => ({ showLogo: true, column: '', issue: '', seal: false, tide: true })
  },
  preface: {
    label: '前言', group: '品牌',
    create: () => ({ label: '前言', title: '写在前面', body: '' })
  },
  h1: {
    label: '一级标题', group: '正文',
    create: () => ({ text: '', numbered: true })
  },
  h2: {
    label: '二级标题', group: '正文',
    create: () => ({ text: '' })
  },
  p: {
    label: '普通段落', group: '正文',
    create: () => ({ text: '', align: 'left' })
  },
  list: {
    label: '列表', group: '正文',
    create: () => ({ ordered: false, items: [''] })
  },
  callout: {
    label: '重点提示框', group: '正文',
    create: () => ({ tone: 'key', tag: '重点', title: '', body: '' })
  },
  card: {
    label: '知识卡片', group: '正文',
    create: () => ({ tag: '知识卡片', title: '', body: '', note: '' })
  },
  quote: {
    label: '引用块', group: '正文',
    create: () => ({ body: '', source: '' })
  },
  divider: {
    label: '分割线', group: '正文',
    create: () => ({ style: 'line' })
  },
  image: {
    label: '图片', group: '正文',
    create: () => ({ src: '', name: '', natW: 0, natH: 0, w: 100, align: 'center', caption: '', border: false, radius: false })
  },
  caption: {
    label: '图片说明', group: '正文',
    create: () => ({ prefix: '图 1', text: '' })
  },
  gallery: {
    label: '图片组', group: '正文',
    create: () => ({ items: [], cols: 1, w: 100, align: 'center', gap: 8, caption: '', numbering: false, sortByName: true })
  },
  code: {
    label: '公式 / 代码块', group: '正文',
    create: () => ({ text: '', lang: '' })
  },
  table: {
    label: '表格', group: '正文',
    create: () => ({ head: true, rows: [['表头', '表头'], ['内容', '内容']], aligns: [] })
  },
  downloads: {
    label: '资料下载', group: '品牌',
    create: () => ({ title: '资料下载', intro: '', tip: '微信内无法直接打开外部链接，请复制链接到浏览器，或扫码下载。', items: [newDownloadItem()] })
  },
  conclusion: {
    label: '结语', group: '品牌',
    create: () => ({ label: '结语', title: '写在最后', body: '' })
  },
  footer: {
    label: '品牌页脚', group: '品牌',
    create: () => ({
      intro: '钱塘化韵（Qiantang Chem）是一个高中化学教学与备考资料项目，重点服务浙江高三备考，由两名在读大学生利用课余时间维护。',
      cta: '关注「钱塘化韵」，新资料第一时间推送',
      copyright: '© 2026 钱塘化韵 · Mol to more.　原创资料的著作权归钱塘化韵团队所有，转载请保留署名。',
      showGroups: false,
      teacherGroup: '',
      studentGroup: '',
      showQr: true,
      qrSrc: '',
      qrName: ''
    })
  }
};

const ADD_GROUPS = [
  { name: '品牌', types: ['header', 'preface', 'conclusion', 'downloads', 'footer'] },
  { name: '正文', types: ['h1', 'h2', 'p', 'list', 'callout', 'card', 'quote', 'divider', 'image', 'gallery', 'caption', 'table', 'code'] }
];

function newBlock(type) {
  const def = BLOCK_DEFS[type];
  if (!def) throw new Error('未知模块类型：' + type);
  const b = def.create();
  b.id = uid('b');
  b.type = type;
  b.hidden = false;
  return b;
}

/* 默认的空白文章：只保留品牌页眉与页脚，其余模块按需添加 */
function newBlankArticle() {
  const art = newArticle();
  art.blocks.push(newBlock('header'), newBlock('footer'));
  return art;
}

function newArticle() {
  return {
    v: ARTICLE_VERSION,
    meta: { title: '', author: '钱塘化韵', digest: '' },
    settings: { headFont: 'song', imgMax: 1080, tide: false, placeholderRemote: false, darkGuard: true, fontFidelity: false, mdAuto: false, pangu: true },
    blocks: []
  };
}

/* ---------- 富文本清洗：只保留内联格式，丢掉一切块级与危险标签 ---------- */
const RICH_BLOCK_TAGS = { DIV: 1, P: 1, LI: 1, UL: 1, OL: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, TR: 1, TABLE: 1, SECTION: 1, BLOCKQUOTE: 1 };

function normColor(raw) {
  if (!raw) return '';
  let v = String(raw).trim().toLowerCase();
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(v);
  if (m) {
    v = '#' + [m[1], m[2], m[3]].map((n) => pad2(parseInt(n, 10).toString(16))).join('');
  }
  if (/^#[0-9a-f]{3}$/.test(v)) v = '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
  return /^#[0-9a-f]{6}$/.test(v) ? v : '';
}

function cleanRichNode(node) {
  if (node.nodeType === 3) return esc(node.nodeValue);
  if (node.nodeType !== 1) return '';
  const tag = node.tagName;
  const kids = Array.from(node.childNodes).map(cleanRichNode).join('');
  switch (tag) {
    case 'BR': return '<br>';
    case 'B': case 'STRONG': return '<strong>' + kids + '</strong>';
    case 'I': case 'EM': return '<em>' + kids + '</em>';
    case 'U': case 'INS': return '<u>' + kids + '</u>';
    case 'SUB': return '<sub>' + kids + '</sub>';
    case 'SUP': return '<sup>' + kids + '</sup>';
    case 'FONT': {
      const col = normColor(node.getAttribute('color'));
      return col ? '<span style="color:' + col + '">' + kids + '</span>' : kids;
    }
    case 'SPAN': {
      const st = node.style || {};
      const parts = [];
      const col = normColor(st.color);
      if (col) parts.push('color:' + col);
      const va = String(st.verticalAlign || '').toLowerCase();
      if (va === 'super' || va === 'sub') parts.push('vertical-align:' + va + ';font-size:0.72em');
      return parts.length ? '<span style="' + parts.join(';') + '">' + kids + '</span>' : kids;
    }
    default:
      if (RICH_BLOCK_TAGS[tag]) return kids + '<br>';
      return kids;
  }
}

function sanitizeRich(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html == null ? '' : html);
  let out = Array.from(tpl.content.childNodes).map(cleanRichNode).join('');
  out = out.replace(/(<br>\s*){3,}/g, '<br><br>').replace(/^(<br>)+/, '').replace(/(<br>)+$/, '');
  return out;
}

function plainOf(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = sanitizeRich(html);
  return (tpl.content.textContent || '').replace(/\s+/g, ' ').trim();
}

/* ---------- 草稿校验：导入 JSON 时用 ---------- */
function normalizeArticle(raw) {
  const warnings = [];
  if (raw && typeof raw === 'object' && raw.article && typeof raw.article === 'object') raw = raw.article;
  if (!raw || typeof raw !== 'object') throw new Error('草稿内容不是有效的 JSON 对象');
  const art = newArticle();
  if (raw.meta && typeof raw.meta === 'object') {
    art.meta.title = String(raw.meta.title || '');
    art.meta.author = String(raw.meta.author || '');
    art.meta.digest = String(raw.meta.digest || '');
  }
  if (raw.settings && typeof raw.settings === 'object') {
    const s = raw.settings;
    art.settings.headFont = s.headFont === 'hei' ? 'hei' : 'song';
    art.settings.imgMax = [677, 1080, 1600].indexOf(Number(s.imgMax)) >= 0 ? Number(s.imgMax) : 1080;
    art.settings.tide = !!s.tide;
    art.settings.placeholderRemote = !!s.placeholderRemote;
    art.settings.darkGuard = s.darkGuard !== false;
    art.settings.fontFidelity = !!s.fontFidelity;
    art.settings.mdAuto = !!s.mdAuto;
    art.settings.pangu = s.pangu !== false;
  }
  const blocks = Array.isArray(raw.blocks) ? raw.blocks : [];
  blocks.forEach((b, i) => {
    if (!b || typeof b !== 'object' || !BLOCK_DEFS[b.type]) {
      warnings.push('第 ' + (i + 1) + ' 个模块类型无法识别，已跳过');
      return;
    }
    const base = newBlock(b.type);
    const merged = Object.assign(base, deepClone(b));
    merged.id = String(b.id || base.id);
    merged.type = b.type;
    merged.hidden = !!b.hidden;
    if (b.type === 'list') {
      merged.items = (Array.isArray(b.items) ? b.items : ['']).map((t) => sanitizeRich(t));
      if (!merged.items.length) merged.items = [''];
    }
    if (b.type === 'table') {
      const rows = Array.isArray(b.rows) ? b.rows : [];
      merged.rows = rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c == null ? '' : c)) : [String(r)]));
      if (!merged.rows.length) merged.rows = [['表头'], ['内容']];
      merged.aligns = Array.isArray(b.aligns) ? b.aligns.map((a) => (a === 'center' || a === 'right' ? a : 'left')) : [];
    }
    if (b.type === 'gallery') {
      const raw = Array.isArray(b.items) ? b.items : [];
      merged.items = raw.map((it) => ({
        id: String((it && it.id) || uid('g')),
        src: String((it && it.src) || ''),
        name: String((it && it.name) || ''),
        natW: Number((it && it.natW) || 0),
        natH: Number((it && it.natH) || 0),
        bytes: Number((it && it.bytes) || 0)
      }));
      const dropped = merged.items.filter((it) => !it.src || isBlobUrl(it.src)).length;
      if (dropped) warnings.push('图片组里有 ' + dropped + ' 张图片地址不可用，已跳过');
      merged.items = merged.items.filter((it) => it.src && !isBlobUrl(it.src));
    }
    if (b.type === 'downloads') {
      merged.items = (Array.isArray(b.items) ? b.items : []).map((it) => {
        const base2 = newDownloadItem();
        const m = Object.assign(base2, deepClone(it || {}));
        m.id = String((it && it.id) || base2.id);
        m.show = Object.assign({ name: true, desc: true, format: true, url: true, code: true, note: true, qr: true }, (it && it.show) || {});
        return m;
      });
      if (!merged.items.length) merged.items = [newDownloadItem()];
    }
    if (b.type === 'image' && b.src && isBlobUrl(b.src)) {
      warnings.push('图片「' + (b.name || '未命名') + '」保存的是 blob 地址，无法导出，请重新上传');
      merged.src = '';
    }
    art.blocks.push(merged);
  });
  return { article: art, warnings: warnings };
}

/* ---------- 示例文章：化学教育主题，覆盖全部排版模块 ---------- */
function buildSampleArticle() {
  const art = newArticle();
  art.meta.title = '氧化还原滴定的终点判断：指示剂与电势突跃';
  art.meta.author = '钱塘化韵';
  art.meta.digest = '把「突跃范围」算出来，再回头看指示剂该怎么选。';

  const add = (type, fields) => {
    const b = newBlock(type);
    Object.assign(b, fields || {});
    art.blocks.push(b);
    return b;
  };

  add('header', { column: '化学教学 · 滴定专题', issue: '第 12 期', seal: true, tide: true });

  add('preface', {
    label: '前言',
    title: '写在前面',
    body: '终点判断是氧化还原滴定最容易出错的一步。本文用 Ce<sup>4+</sup> 滴定 Fe<sup>2+</sup> 的经典体系，把「突跃范围」算出来，再回头看指示剂该怎么选。<br>本文为示例文章，用于展示编辑器的全部排版模块；文中的资料链接与提取码为示例数据。'
  });

  add('h1', { text: '终点为什么能跳', numbered: true });
  add('p', {
    text: '终点判断这件事，核心只有一句话：<strong>指示剂的变色电势，必须落在滴定突跃范围之内</strong>。'
  });
  add('p', {
    text: '氧化还原滴定的终点不是靠颜色「看着差不多」，而是靠电势的突跃。当滴定剂过量千分之一时，体系电势会从 0.95 V 一路跳到 1.26 V——这个区间只有 0.3 V 左右，却足以让合适的指示剂在几滴之内完成变色。'
  });

  add('h2', { text: '突跃范围怎么算' });
  add('p', { text: '以 0.1000 mol/L Ce(SO<sub>4</sub>)<sub>2</sub> 滴定 20.00 mL 0.1000 mol/L Fe<sup>2+</sup>（1 mol/L H<sub>2</sub>SO<sub>4</sub>）为例：' });
  add('list', {
    ordered: true,
    items: [
      '计量点前 0.1%：<span style="color:#006456">Fe<sup>3+</sup> / Fe<sup>2+</sup> = 999 : 1</span>，E = 0.77 + 0.059 × lg 999 ≈ 0.95 V',
      '计量点后 0.1%：Ce<sup>4+</sup> / Ce<sup>3+</sup> = 1 : 999，E = 1.44 + 0.059 × lg(1/999) ≈ 1.26 V',
      '两式相减，突跃范围约 0.31 V，宽度主要由两个电对的条件电势之差决定。'
    ]
  });
  add('code', {
    lang: '公式',
    text: 'E = E° + (0.059 / n) · lg([Ox] / [Red])\n\n计量点前：E = E°(Fe³⁺/Fe²⁺) + 0.059 · lg([Fe³⁺]/[Fe²⁺])\n计量点后：E = E°(Ce⁴⁺/Ce³⁺) + 0.059 · lg([Ce⁴⁺]/[Ce³⁺])'
  });
  add('callout', {
    tone: 'key',
    tag: '重点',
    title: '用条件电势，不用标准电势',
    body: '上面的 0.77 V 与 1.44 V 都是 1 mol/L H<sub>2</sub>SO<sub>4</sub> 中的条件电势。换成盐酸介质，Ce<sup>4+</sup>/Ce<sup>3+</sup> 的电势会明显下降，突跃范围随之变窄，指示剂的选择也要跟着改。'
  });

  add('image', {
    src: drawTitrationCurve(),
    name: '图1-电位滴定曲线.png',
    natW: 1080,
    natH: 700,
    w: 100,
    align: 'center',
    caption: '图 1　Ce⁴⁺ 滴定 Fe²⁺ 的电位滴定曲线（示例插图）',
    border: true
  });

  add('h1', { text: '指示剂选在哪里', numbered: true });
  add('p', {
    text: '指示剂的变色电势是一个固定值。落在突跃范围内就能准确指示终点；落在范围外，就会出现<strong>终点提前</strong>或<strong>终点拖后</strong>。'
  });
  add('table', {
    head: true,
    rows: [
      ['指示剂', '变色电势 E/V', '颜色变化', '典型用途'],
      ['二苯胺磺酸钠', '0.85', '无色 → 紫红', 'K₂Cr₂O₇ 滴定 Fe²⁺（需加 H₃PO₄）'],
      ['邻二氮菲亚铁', '1.06', '浅蓝 → 红', 'Ce⁴⁺ 滴定 Fe²⁺'],
      ['KMnO₄（自身）', '1.51', '无色 → 浅紫红', 'KMnO₄ 滴定 Fe²⁺、C₂O₄²⁻'],
      ['淀粉', '—', '无色 → 蓝', '碘量法']
    ]
  });
  add('image', {
    src: drawIndicatorBand(),
    name: '图2-指示剂变色电势.png',
    natW: 1080,
    natH: 560,
    w: 92,
    align: 'center',
    caption: '图 2　指示剂变色电势与突跃范围对照（示例插图）',
    border: true
  });

  add('card', {
    tag: '知识卡片',
    title: '条件电势会被什么改变',
    body: '介质酸度、配合物、沉淀与离子强度都会改变电对的条件电势。<br>· <strong>酸度</strong>：H<sup>+</sup> 参与电极反应时，pH 直接改变电势；<br>· <strong>配合物</strong>：如 H<sub>3</sub>PO<sub>4</sub> 与 Fe<sup>3+</sup> 配合，降低 Fe<sup>3+</sup>/Fe<sup>2+</sup> 的条件电势；<br>· <strong>沉淀</strong>：生成难溶物会显著降低对应离子的有效浓度。',
    note: '判断终点之前，先确认反应介质与指示剂是否匹配。'
  });

  add('quote', {
    body: '氧化还原滴定的终点，取决于指示剂的变色电势是否落在滴定突跃范围内；突跃越窄，对指示剂的要求越苛刻。',
    source: '本节小结'
  });

  add('h2', { text: '三个常见错误' });
  add('list', {
    ordered: false,
    items: [
      '把标准电势直接代入计算，忽略介质与酸度的影响。',
      '只记指示剂的颜色，不看它的变色电势是否在突跃范围内。',
      '终点时滴定剂过量太多，导致<span style="color:#A61B14">终点拖后</span>、结果偏高。'
    ]
  });
  add('callout', {
    tone: 'warn',
    tag: '注意',
    title: 'H₃PO₄ 不是「顺手加的」',
    body: '用 K<sub>2</sub>Cr<sub>2</sub>O<sub>7</sub> 滴定 Fe<sup>2+</sup> 时加入 H<sub>3</sub>PO<sub>4</sub>，是为了让 Fe<sup>3+</sup> 形成稳定的配合物，把 Fe<sup>3+</sup>/Fe<sup>2+</sup> 的条件电势降下来，使二苯胺磺酸钠（0.85 V）的变色点落进突跃范围。不加 H<sub>3</sub>PO<sub>4</sub>，终点会提前到达。'
  });

  add('divider', { style: 'line' });

  add('h1', { text: '配套练习（图片版）', numbered: true });
  add('p', { text: '试卷以图片版分发时，用「图片组」一次导入全部页面：导入时按文件名自动排好顺序，之后可以拖拽调整、增删单页。' });
  add('gallery', {
    items: [
      { id: uid('g'), src: drawExamPage(1), name: '试卷-第1页.png', natW: 760, natH: 1040, bytes: 0 },
      { id: uid('g'), src: drawExamPage(2), name: '试卷-第2页.png', natW: 760, natH: 1040, bytes: 0 }
    ],
    cols: 1, w: 100, align: 'center', gap: 10,
    caption: '配套练习原卷（示例图片，非真实试卷）',
    numbering: true, sortByName: true
  });

  add('h1', { text: '练一练', numbered: true });
  add('p', {
    text: '用 0.1000 mol/L K<sub>2</sub>Cr<sub>2</sub>O<sub>7</sub> 滴定 20.00 mL 0.1000 mol/L Fe<sup>2+</sup>，若不加 H<sub>3</sub>PO<sub>4</sub>，终点会提前还是拖后？'
  });
  add('p', {
    text: '提示：<u>先写出两个电对的条件电势</u>，<em>再</em>比较指示剂变色电势的位置。'
  });

  const dl1 = newDownloadItem();
  Object.assign(dl1, {
    name: '2026 年 6 月浙江选考化学试题（排版稿）',
    desc: '排版稿，含答案与评分参考，适合直接打印。',
    format: 'PDF',
    url: 'https://example.com/qthy/2026-06-zhejiang-chemistry.pdf',
    code: '9x2k',
    note: '示例链接与提取码，正式发布前请替换为真实地址。',
    qrMode: 'auto'
  });
  const dl2 = newDownloadItem();
  Object.assign(dl2, {
    name: '氧化还原滴定专题练习（含答案）',
    desc: '20 道题，覆盖突跃范围计算与指示剂选择。',
    format: 'PDF · 2.4 MB',
    url: 'https://example.com/qthy/redox-titration.pdf',
    code: 'h7m4',
    note: '',
    qrMode: 'auto',
    show: { name: true, desc: true, format: true, url: true, code: true, note: false, qr: true }
  });
  add('downloads', {
    title: '资料下载',
    intro: '本期配套资料如下。链接与提取码为示例数据，请替换后再发布。',
    tip: '微信内无法直接打开外部链接，请复制链接到浏览器，或扫码下载。',
    items: [dl1, dl2]
  });

  add('conclusion', {
    label: '结语',
    title: '写在最后',
    body: '终点判断说到底是一道「电势题」，不是「颜色题」。把突跃范围算出来，指示剂自然就选对了。<br>如果这篇文章对你有帮助，欢迎转发给正在备考的同学。'
  });

  add('footer', {});

  return art;
}
