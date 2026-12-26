/* 钱塘化韵官网 · 设计原型脚本
   作用：注入公共页头页脚、用示例数据渲染列表与详情、演示筛选搜索与各状态。
   这是设计稿的演示逻辑，不是生产代码。 */
(function () {
  'use strict';

  /* ---------------- 示例数据 ----------------
     real: true  的条目来自团队提供的真实样本；其余均为版式示例。 */
  const GROUPS = { teacher: '994819682', student: '651602631' };

  const PAPERS = [
    { id: 'xianyu-2026-12', real: true, title: '27届｜12月县域模拟 化学', cohort: 2027, exam: '2026.12', examNote: '日期待核', pub: '12-03', pubFull: '2026-12-03', answers: 'full', kind: 'third', get: 'group', source: '县域模拟考试（第三方命题）', pages: 14, preview: ['xianyu-ans-1', 'xianyu-ans-2', 'xianyu-q-1'] },
    { id: 'qiangji-2026-11', title: '27届｜11月强基联盟 化学', cohort: 2027, exam: '2026.11', pub: '11-20', pubFull: '2026-11-20', answers: 'full', kind: 'third', get: 'group' },
    { id: 'qicai-2026-10', title: '27届｜10月七彩阳光联考 化学', cohort: 2027, exam: '2026.10', pub: '10-23', pubFull: '2026-10-23', answers: 'full', kind: 'typeset', get: 'direct' },
    { id: 'kaixue-2026-09', title: '27届｜9月开学联考 化学', cohort: 2027, exam: '2026.09', examNote: '日期待核', pub: '09-25', pubFull: '2026-09-25', answers: 'none', kind: 'third', get: 'group' },
    { id: 'xuankao-2026-06', real: true, title: '2026年6月浙江选考化学试题（排版稿）', cohort: 2026, exam: '2026.06', pub: '待核', pubFull: null, answers: 'none', kind: 'typeset', get: 'direct', source: '浙江省普通高校招生选考科目考试', pages: 9, size: '1.2 MB', preview: ['xuankao-1', 'xuankao-2', 'xuankao-3'] },
    { id: 'xuankao-2026-01', title: '26届｜2026年1月浙江选考 化学', cohort: 2026, exam: '2026.01', pub: '01-28', pubFull: '2026-01-28', answers: 'full', kind: 'typeset', get: 'direct' },
    { id: 'xianyu-2025-12', title: '26届｜12月县域模拟 化学', cohort: 2026, exam: '2025.12', pub: '12-04', pubFull: '2025-12-04', answers: 'full', kind: 'third', get: 'group' },
    { id: 'xuankao-2025-06', title: '25届｜2025年6月浙江选考 化学', cohort: 2025, exam: '2025.06', pub: '07-12', pubFull: '2025-07-12', answers: 'full', kind: 'third', get: 'group' },
    { id: 'xuankao-2025-01', title: '25届｜2025年1月浙江选考 化学', cohort: 2025, exam: '2025.01', pub: '01-30', pubFull: '2025-01-30', answers: 'full', kind: 'typeset', get: 'direct' },
  ];

  const ORIGINALS = {
    bianjiaoliao: {
      real: true, title: '浙江化学必修一边角料', cover: '',
      sub: '把必修一教材里容易被忽略的边角知识逐条梳理，配表格式对照。', scope: '高一同步、高三一轮复习',
      updated: '2026-12-03', version: 'v1.0', pages: 8,
      intro: ['资料正文为 8 页文档图像，按「教材章节 → 易漏点 → 对照表」组织，可直接打印。', '带水印阅读版免费；Word 与无水印版本可能收费。'],
      declare: '部分内容由 AI 审阅、纠错，可能仍有一些不妥的地方。感谢柴老师和李一寒老师的指导建议。',
      preview: ['bj-1', 'bj-2'],
      versions: [
        { id: 'free', name: '带水印 PDF 阅读版', desc: 'PDF · 8 页 · 可打印，带公众号水印', price: 0, how: 'direct' },
        { id: 'pdf', name: '无水印 PDF', desc: 'PDF · 清晰无水印，适合投影与分发', price: 9.9, how: 'platform' },
        { id: 'word', name: 'Word 可编辑版', desc: 'DOCX · 可自行增删与改编', price: 14.9, how: 'platform' },
      ],
      log: [['2026-12-03', 'v1.0', '首次发布']],
    },
    pingxi: {
      title: '化学选考试题评析', cover: '/_site/assets/preview/cover-pingxi.jpg',
      sub: '2026 年 6 月浙江选考化学逐题解析：考什么、为什么这样考、还能怎么考。', scope: '高三备考、教师教研',
      updated: '2026-11-28', version: 'v1.2', pages: 22,
      intro: ['逐题解析选考试题，标注知识点、难度与常见失分点，并给出可替换的变式训练。', '购买后可在「已购资料」中获取后续修订。'],
      declare: '',
      preview: ['xuankao-1', 'xuankao-2', 'xuankao-3'],
      versions: [{ id: 'pdf', name: '完整版 PDF', desc: 'PDF · 22 页 · 含全部逐题解析', price: 19.9, how: 'platform' }],
      log: [['2026-11-28', 'v1.2', '补充第 18、20 题的变式训练'], ['2026-11-10', 'v1.1', '修正两处图例标注'], ['2026-10-30', 'v1.0', '首次发布']],
    },
    fanying: {
      title: '化学反应原理 专题整理', cover: '', sub: '速率、平衡、电化学与溶液中的离子平衡，一张张图理清楚。', scope: '高三二轮专题',
      updated: '2026-10-19', version: 'v2.1', pages: 16,
      intro: ['以图像和对照表为主，共 16 页。'], declare: '', preview: [],
      versions: [{ id: 'free', name: '试读版 PDF', desc: 'PDF · 前 4 页', price: 0, how: 'direct' }, { id: 'full', name: '完整版 PDF + Word', desc: '16 页 · 后续修订免费获取', price: 29, how: 'platform' }],
      log: [['2026-10-19', 'v2.1', '重绘电化学章节 3 张图'], ['2026-09-02', 'v2.0', '按新教材调整章节顺序']],
    },
  };

  const ARTICLES = [
    { real: true, title: '27届｜12月县域模拟 化学', date: '2026-12-03', tag: '试卷' },
    { real: true, title: '浙江化学考得那么细，那么我们也要细细品读了——浙江化学必修一边角料', date: '2026-12-03', tag: '原创' },
    { title: '化学选考试题评析', date: '2026-11-28', tag: '原创' },
    { title: '27届｜11月强基联盟 化学', date: '2026-11-20', tag: '试卷' },
  ];

  /* ---------------- 图标（细线，24 栅格） ---------------- */
  const I = (d, extra) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" width="1em" height="1em"${extra || ''}><path d="${d}"/></svg>`;
  const ICON = {
    search: I('M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5'),
    download: I('M12 4v11M7 10l5 5 5-5M5 20h14'),
    chat: I('M4 5h16v11H9l-5 4zM8 9h8M8 12h5'),
    article: I('M5 3h14v18H5zM8 8h8M8 12h8M8 16h5'),
    right: I('M9 6l6 6-6 6'),
    down: I('M6 9l6 6 6-6'),
    check: I('M5 12.5l4.5 4.5L19 7'),
    checkCircle: I('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 12.5l2.5 2.5 4.5-5'),
    clock: I('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3.5 2'),
    alert: I('M12 3.5l9.5 16.5H2.5zM12 10v4.5M12 17.5v.01'),
    info: I('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 7.5v.01'),
    xCircle: I('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 9l6 6M15 9l-6 6'),
    home: I('M4 11l8-7 8 7v9H4zM10 20v-6h4v6'),
    papers: I('M6 3h9l4 4v14H6zM15 3v4h4M9 11h6M9 15h6'),
    pen: I('M4 20h16M5 16l10-10 3 3-10 10H5z'),
    box: I('M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8'),
    menu: I('M4 7h16M4 12h16M4 17h16'),
    close: I('M6 6l12 12M18 6L6 18'),
    copy: I('M9 9h11v11H9zM5 15V4h11'),
    refresh: I('M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5'),
    history: I('M4 12a8 8 0 1 0 2.3-5.7M4 4v5h5M12 8v4l3 2'),
    mail: I('M3 6h18v12H3zM3 7l9 6 9-6'),
    external: I('M14 5h5v5M19 5l-8 8M11 6H5v13h13v-6'),
    file: I('M7 3h7l5 5v13H7zM14 3v5h5'),
    lock: I('M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3'),
    group: I('M8 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM2.5 20a5.5 5.5 0 0 1 11 0M16 8a3 3 0 0 1 0 6M17 20a5.5 5.5 0 0 0-4.5-5.4'),
    phone: I('M8 3h8v18H8zM11 18h2'),
    pc: I('M3 5h18v11H3zM9 20h6M12 16v4'),
  };
  const ic = (n) => ICON[n] || '';

  /* ---------------- 工具 ---------------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const params = new URLSearchParams(location.search);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const money = (v) => (v === 0 ? '免费' : `¥${v}`);
  const pt = (real) => (real ? '<i class="pt pt-real">真实样本</i>' : '<i class="pt">示例</i>');

  function copy(text, btn) {
    const done = () => {
      const old = btn.innerHTML;
      btn.classList.add('is-copied');
      btn.innerHTML = `${ic('check')}已复制`;
      setTimeout(() => { btn.classList.remove('is-copied'); btn.innerHTML = old; }, 1800);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, done);
    else done();
  }

  const groupBtn = (who, cls) => {
    const g = who === 'teacher' ? '教师' : '学生';
    return `<button type="button" class="btn btn--ghost btn--sm ${cls || ''}" data-copy="${GROUPS[who]}" title="点击复制${g}QQ群号">${ic('chat')}${g}群 <span class="num">${GROUPS[who]}</span></button>`;
  };

  /* ---------------- 公共页头 / 页脚 ---------------- */
  const NAV = [['index.html', '首页', 'home'], ['papers.html', '试卷', 'papers'], ['originals.html', '原创资料', 'pen'], ['library.html', '已购', 'box'], ['about.html', '关于', 'article']];
  const path = location.pathname.split('/').pop() || 'index.html';

  function chrome() {
    const nav = NAV.map(([href, label, icon]) =>
      `<a href="${href}"${href === path ? ' aria-current="page"' : ''}>${label}</a>`).join('');
    const tabbar = NAV.slice(0, 4).map(([href, label, icon]) =>
      `<a href="${href}"${href === path ? ' aria-current="page"' : ''}>${ic(icon)}${label}</a>`).join('');
    const bar = document.createElement('div');
    bar.className = 'pt-bar';
    bar.innerHTML = `设计原型 · 未标「真实样本」的条目与所有价格均为示例 · 非生产系统 <a href="overview.html">原型总览</a><a href="/admin">管理工作台 →</a>`;
    document.body.prepend(bar);

    const header = document.createElement('header');
    header.className = 'header';
    header.innerHTML = `<div class="wrap">
      <a class="brand" href="index.html"><img src="/_site/assets/brand/logo-lockup@2x.png" alt="钱塘化韵 Qiantang Chem" width="192" height="44"></a>
      <nav class="nav" aria-label="主导航">${nav}</nav>
      <div class="header-actions"><a class="btn btn--quiet btn--sm" href="about.html#mp">${ic('article')}公众号</a>${groupBtn('teacher')}${groupBtn('student')}</div>
      <button class="icon-btn menu-btn" type="button" aria-expanded="false" aria-controls="mnav" aria-label="打开菜单">${ic('menu')}</button>
    </div>`;
    bar.after(header);

    const mnav = document.createElement('nav');
    mnav.className = 'mobile-nav';
    mnav.id = 'mnav';
    mnav.setAttribute('aria-label', '移动端导航');
    mnav.innerHTML = `${NAV.map(([href, label]) => `<a href="${href}"${href === path ? ' aria-current="page"' : ''}>${label}</a>`).join('')}
      <h4>管理</h4><div class="inline"><a class="btn btn--quiet" href="/admin">${ic('box')}管理工作台 →</a></div>
      <h4>社群入口</h4><div class="inline"><a class="btn btn--ghost" href="about.html#mp">${ic('article')}微信公众号</a>${groupBtn('teacher')}${groupBtn('student')}</div>`;
    header.after(mnav);

    const tabs = document.createElement('nav');
    tabs.className = 'tabbar';
    tabs.setAttribute('aria-label', '底部导航');
    tabs.innerHTML = tabbar;
    document.body.append(tabs);
    document.body.classList.add('has-tabbar');
    if ($('.stickybar')) document.body.classList.add('has-sticky');

    const btn = $('.menu-btn');
    btn.addEventListener('click', () => {
      const open = mnav.classList.toggle('is-open');
      btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-label', open ? '关闭菜单' : '打开菜单');
      btn.innerHTML = open ? ic('close') : ic('menu');
    });

    const footer = document.createElement('footer');
    footer.className = 'footer';
    footer.innerHTML = `<div class="tide" aria-hidden="true"></div><div class="wrap">
      <div class="footer-grid">
        <div class="footer-brand"><img src="/_site/assets/brand/wordmark-full@2x.png" alt="钱塘化韵 · Mol to more." width="260" height="83">
          <p>面向浙江高中化学教师与学生的资料站。由两名在读大学生课余维护，公益分享，收费仅为覆盖成本。</p></div>
        <div><h4>资料</h4><ul><li><a href="papers.html">试卷库</a></li><li><a href="originals.html">原创资料</a></li><li><a href="library.html">已购资料</a></li></ul></div>
        <div><h4>社群</h4><ul><li><a href="about.html#mp">微信公众号</a></li><li>教师 QQ 群 <span class="num">${GROUPS.teacher}</span></li><li>学生 QQ 群 <span class="num">${GROUPS.student}</span></li></ul></div>
        <div><h4>说明</h4><ul><li><a href="about.html#get">资料怎么获取</a></li><li><a href="about.html#rights">版权与授权</a></li><li><a href="about.html#privacy">隐私说明</a></li><li><a href="/admin">管理工作台 ↗</a></li></ul></div>
      </div>
      <div class="footer-bottom"><span>© 2026 钱塘化韵 · <span class="latin">Mol to more.</span></span><span><i class="pt">示例</i> 浙ICP备XXXXXXXX号</span></div>
    </div>`;
    document.body.append(footer);

    document.addEventListener('click', (e) => {
      const b = e.target.closest('[data-copy]');
      if (b) copy(b.dataset.copy, b);
      const d = e.target.closest('[data-dl]');
      if (d && !d.disabled && !d.dataset.busy) {
        d.dataset.busy = '1';
        const old = d.innerHTML;
        d.innerHTML = `${ic('check')}已开始下载`;
        setTimeout(() => { d.innerHTML = old; delete d.dataset.busy; }, 1800);
      }
    });
  }

  /* ---------------- 试卷目录 ---------------- */
  const tagAnswers = (p) => (p.answers === 'full' ? '<span class="tag tag--ok">含答案</span>' : '<span class="tag tag--warn">答案待补</span>');
  const tagKind = (p) => (p.kind === 'typeset' ? '<span class="tag tag--teal">排版稿</span>' : '<span class="tag">原件</span>');
  const getLabel = (p) => (p.get === 'direct' ? `<span class="row-get">${ic('download')}直接下载</span>` : `<span class="row-get">${ic('chat')}QQ 群获取</span>`);

  function paperRow(p) {
    return `<a class="row" href="paper.html?id=${p.id}">
      <span class="row-date">${p.exam}<small>${p.examNote || ''}</small></span>
      <span><span class="row-title">${esc(p.title)}</span><span class="row-sub">${tagAnswers(p)}${tagKind(p)}<span class="row-note">${p.get === 'group' ? '第三方命题' : '钱塘化韵排版'}</span>${pt(p.real)}</span></span>
      ${getLabel(p)}
      <span class="row-pub">${p.pub === '待核' ? '<i class="pt">发布待核</i>' : p.pub + ' 发布'}</span>
    </a>`;
  }

  function renderPapers(host, list, { archiveFrom = 2, flat = false } = {}) {
    if (flat) { host.innerHTML = `<div class="rows">${list.map(paperRow).join('')}</div>`; return; }
    const cohorts = [...new Set(list.map((p) => p.cohort))].sort((a, b) => b - a);
    host.innerHTML = cohorts.map((c, i) => {
      const items = list.filter((p) => p.cohort === c);
      const block = `<div class="cohort"><b>${c}</b><span>届 · ${items.length} 份</span><span class="line"></span></div>
        <div class="rows">${items.map(paperRow).join('')}</div>`;
      if (i >= archiveFrom) {
        return `<details class="archive" ${params.get('all') ? 'open' : ''}><summary class="btn btn--ghost archive-more">展开往届归档（${c} 届，${items.length} 份）</summary>${block}</details>`;
      }
      return block;
    }).join('');
  }

  function papersPage() {
    const host = $('#paper-list');
    if (!host) return;
    const state = { cohort: 'all', q: params.get('q') || '', ans: false, ym: 'all' };
    const count = $('#result-count');
    const search = $('#q');
    const ymSel = $('#ym');
    if (search) search.value = state.q;
    const months = [...new Set(PAPERS.map((p) => p.exam))].sort().reverse();
    if (ymSel) ymSel.innerHTML = '<option value="all">全部考期</option>' + months.map((m) => `<option value="${m}">${m.replace('.', ' 年 ')} 月</option>`).join('');

    function apply(skel) {
      const run = () => {
        const q = state.q.trim().toLowerCase();
        const list = PAPERS.filter((p) =>
          (state.cohort === 'all' || String(p.cohort) === state.cohort) &&
          (!state.ans || p.answers === 'full') &&
          (state.ym === 'all' || p.exam === state.ym) &&
          (!q || p.title.toLowerCase().includes(q) || p.exam.includes(q) || String(p.cohort).includes(q)));
        $$('.seg [data-cohort]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cohort === state.cohort)));
        $('#ans').checked = state.ans;
        count.textContent = `共 ${list.length} 份 · 按考试时间倒序`;
        if (!list.length) {
          const hasAny = PAPERS.some((p) => (state.cohort === 'all' || String(p.cohort) === state.cohort));
          host.innerHTML = `<div class="state">${ic(hasAny ? 'search' : 'papers')}
            <h3>${hasAny ? `没有找到与「${esc(state.q)}」相关的试卷` : '这一届还没有收录试卷'}</h3>
            <p>${hasAny ? '可以换个关键词（如「选考」「模拟」），或只保留一个筛选条件再试。' : '新试卷会在公众号推文发布后同步上架，也可以先到 QQ 群文件里找找。'}</p>
            <div class="inline"><button class="btn btn--ghost" type="button" data-reset>${ic('refresh')}清除筛选</button>${groupBtn('teacher')}${groupBtn('student')}</div></div>`;
          $('[data-reset]', host).addEventListener('click', () => { Object.assign(state, { cohort: 'all', q: '', ans: false, ym: 'all' }); search.value = ''; ymSel.value = 'all'; apply(false); });
          return;
        }
        renderPapers(host, list, { archiveFrom: state.cohort === 'all' ? 2 : 9 });
      };
      if (skel) {
        host.innerHTML = Array.from({ length: 4 }, () => '<div class="skel-row"><span class="skel"></span><span><span class="skel" style="width:70%"></span><span class="skel" style="width:36%"></span></span><span class="skel"></span><span class="skel"></span></div>').join('');
        setTimeout(run, 220);
      } else run();
    }
    if (params.get('state') === 'loading') {
      host.innerHTML = Array.from({ length: 5 }, () => '<div class="skel-row"><span class="skel"></span><span><span class="skel" style="width:70%"></span><span class="skel" style="width:36%"></span></span><span class="skel"></span><span class="skel"></span></div>').join('');
      return;
    }
    $$('.seg [data-cohort]').forEach((b) => b.addEventListener('click', () => { state.cohort = b.dataset.cohort; apply(true); }));
    $('#ans').addEventListener('change', (e) => { state.ans = e.target.checked; apply(true); });
    ymSel.addEventListener('change', (e) => { state.ym = e.target.value; apply(true); });
    let timer;
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.q = search.value; apply(true); }, 180); });
    $('.toolbar').addEventListener('submit', (e) => { e.preventDefault(); state.q = search.value; apply(true); });
    apply(false);
  }

  /* ---------------- 试卷详情 ---------------- */
  function paperDetail() {
    const host = $('#paper-detail');
    if (!host) return;
    const p = PAPERS.find((x) => x.id === params.get('id')) || PAPERS.find((x) => x.id === 'xuankao-2026-06');
    const st = params.get('state');
    document.title = `${p.title} · 钱塘化韵`;
    const direct = p.get === 'direct';
    const size = p.size || '2.4 MB';
    const isX = p.id === 'xuankao-2026-06';

    const banners = {
      unavailable: `<div class="callout callout--warn">${ic('alert')}<div><strong>下载暂不可用</strong>：文件正在重新上传，通常半小时内恢复。在此之前可以到 QQ 群文件获取。</div></div>`,
      corrected: `<div class="callout callout--info">${ic('info')}<div><strong>更正说明（v2）</strong>：已修正第 12 题的图例标注与第 18 题的一处单位。请重新下载；旧版文件仍在下方保留。</div></div>`,
      offline: `<div class="callout callout--err">${ic('xCircle')}<div><strong>此资料已暂停提供</strong>：因授权原因暂时下架。已下载的文件不受影响。</div></div>`,
    };

    const files = direct
      ? `<div class="table-wrap"><table class="table"><thead><tr><th>版本</th><th>内容</th><th>格式</th><th>大小</th><th>水印</th><th></th></tr></thead><tbody>
          <tr><td class="num">${st === 'corrected' ? 'v2' : 'v1'}</td><td>${p.answers === 'none' ? '试题' : '试题 + 答案'}</td><td>PDF</td><td class="num">${size}</td><td>${isX ? '无' : '公众号水印'}</td><td class="t-right"><button class="btn btn--primary btn--sm" type="button" data-dl>${ic('download')}下载</button></td></tr>
          ${st === 'corrected' ? `<tr class="is-old"><td class="num">v1</td><td>试题（已被替代）</td><td>PDF</td><td class="num">1.1 MB</td><td>无</td><td class="t-right"><button class="btn btn--ghost btn--sm" type="button" data-dl>${ic('download')}旧版</button></td></tr>` : ''}
          ${p.answers === 'none' ? '<tr><td>—</td><td>参考答案</td><td>—</td><td>—</td><td>—</td><td class="t-right muted">答案待补</td></tr>' : ''}
        </tbody></table></div>`
      : `<p class="small muted">官网不提供这份原件的直接下载。群文件内包含试题与参考答案两张长图（图片格式）。</p>`;

    const preview = (p.preview || ['xuankao-1', 'xuankao-2', 'xuankao-3']).map((n, i) => `<figure class="thumb"><img src="/_site/assets/preview/${n}.jpg" alt="第 ${i + 1} 页预览" loading="lazy"><span>${i + 1} / ${p.pages || 9}</span></figure>`).join('')
      + `<div class="thumb thumb--more"><a href="paper.html?id=${p.id}&all=1">查看全部 ${p.pages || 9} 页</a></div>`;

    const how = direct
      ? `<div class="panel get-panel">
          <h3>获取这份资料</h3>
          <div class="lead-price"><b>免费</b><span class="muted small">无需登录</span></div>
          ${st === 'offline' ? '' : `<div class="stack"><button class="btn btn--primary btn--block btn--lg" type="button" data-dl ${st === 'unavailable' ? 'disabled' : ''}>${ic('download')}${st === 'unavailable' ? '暂不可用' : `下载 PDF · ${size}`}</button>
          <button class="btn btn--ghost btn--block" type="button" data-copy="${GROUPS.teacher}">${ic('chat')}复制教师群号，去群文件获取</button></div>`}
          <ul class="get-list get-list--plain"><li><span>这是钱塘化韵的排版稿，可直接打印</span></li><li><span>下载链接 30 分钟内有效，过期后重新点击即可</span></li><li><span>同一个文件也可以在 QQ 群文件里找到</span></li></ul>
          <p class="pt-note small">试读后觉得有用，欢迎推荐给同事；请勿用于商业转售。</p>
        </div>`
      : `<div class="panel get-panel">
          <h3>如何获取</h3>
          <p class="small" style="margin-bottom:var(--s4)">这份试卷由第三方命题，官网提供信息与预览，<strong>原件在 QQ 群文件中获取</strong>。</p>
          <div class="stack"><button class="btn btn--primary btn--block btn--lg" type="button" data-copy="${GROUPS.teacher}">${ic('chat')}教师群 <span class="num">${GROUPS.teacher}</span></button>
          <button class="btn btn--ghost btn--block" type="button" data-copy="${GROUPS.student}">${ic('chat')}学生群 <span class="num">${GROUPS.student}</span></button>
          <a class="btn btn--ghost btn--block" href="#article">${ic('article')}在公众号原文中查看</a></div>
          <p class="group-note">加群后在「群文件 › 2027 届 › 12 月」文件夹内；文件名与本页标题一致。</p>
        </div>`;

    host.innerHTML = `
      <div class="detail-head"><div class="crumb"><a href="papers.html">试卷</a><span>/</span><span>${p.cohort} 届</span></div>
        <h1>${esc(p.title)}</h1>
        <div class="tags">${tagAnswers(p)}${tagKind(p)}${p.get === 'group' ? '<span class="tag">第三方命题</span>' : ''}${p.real ? '<span class="tag tag--ok">真实样本</span>' : '<span class="tag tag--info">示例数据</span>'}${st === 'corrected' ? '<span class="tag tag--info">已更正</span>' : ''}${st === 'offline' ? '<span class="tag tag--err">已下架</span>' : ''}</div>
        <dl class="meta">
          <div><dt>考试时间</dt><dd>${p.exam.replace('.', ' 年 ')} 月${p.examNote ? ` <i class="pt">${p.examNote}</i>` : ''}</dd></div>
          <div><dt>发布</dt><dd>${p.pubFull ? p.pubFull : '<i class="pt">待核</i>'}</dd></div>
          <div><dt>科目</dt><dd>化学</dd></div>
          ${p.source ? `<div><dt>来源</dt><dd>${p.source}</dd></div>` : ''}
        </dl>
      </div>
      ${banners[st] ? `<div style="margin-bottom:var(--s5)">${banners[st]}</div>` : ''}
      <div class="cols">
        <div>
          <section class="detail-sec" style="padding-top:0"><h2>在线预览 <span>先看内容，再决定怎么拿</span></h2><div class="preview">${preview}</div></section>
          <section class="detail-sec"><h2>文件与版本</h2>${files}</section>
          <section class="detail-sec"><h2>来源与说明</h2>
            <dl class="meta" style="border:0;padding:0">
              <div><dt>来源</dt><dd>${p.source || (direct ? '钱塘化韵整理排版' : '交流群与网络收集')}</dd></div>
              <div><dt>加工</dt><dd>${direct ? '重新排版，保留原题序' : '未改动原件'}</dd></div>
              <div><dt>授权状态</dt><dd>${direct ? '团队成果，免费分享' : '<span class="tag tag--warn">第三方作品 · 授权待核</span>'}</dd></div>
            </dl>
            ${direct ? '' : '<p class="pt-note" style="margin-top:var(--s3)">如果你是这份试卷的权利人并希望我们撤下相关信息，请通过公众号联系我们。</p>'}
          </section>
          <section class="detail-sec"><h2>相关入口</h2><p class="linkrow"><a href="#article">公众号原文</a><button class="linkbtn" type="button" data-copy="${GROUPS.teacher}">教师群</button><button class="linkbtn" type="button" data-copy="${GROUPS.student}">学生群</button></p></section>
        </div>
        <aside class="aside">${how}
          <div class="panel panel-quiet"><h3 style="font-size:var(--fs-lg)">找不到想要的？</h3><p class="small muted" style="margin-bottom:var(--s3)">往届试卷在归档里；群里问一句通常更快。</p><a class="btn btn--quiet" href="papers.html?all=1">${ic('history')}查看往届归档</a></div>
        </aside>
      </div>
      <div class="stickybar">${direct
        ? `<button class="icon-btn" type="button" data-copy="${GROUPS.teacher}" aria-label="复制教师群号">${ic('chat')}</button><button class="btn btn--primary btn--block" type="button" data-dl ${st === 'unavailable' || st === 'offline' ? 'disabled' : ''}>${ic('download')}${st === 'unavailable' ? '暂不可用' : `下载 PDF · ${size}`}</button>`
        : `<button class="icon-btn" type="button" data-copy="${GROUPS.student}" aria-label="复制学生群号">${ic('chat')}</button><button class="btn btn--primary btn--block" type="button" data-copy="${GROUPS.teacher}">${ic('chat')}复制教师群号，加群获取</button>`}</div>`;

  }

  /* ---------------- 原创资料 ---------------- */
  function card(o, id) {
    const prices = o.versions.filter((v) => v.price > 0).map((v) => v.price);
    const priceLine = prices.length ? `<span class="num">${money(Math.min(...prices))}${prices.length > 1 ? ' 起' : ''}</span>` : '<span>免费</span>';
    const free = o.versions.some((v) => v.price === 0);
    return `<a class="card" href="original.html?id=${id}">
      <div class="cover ${o.cover ? '' : 'cover--css'}">${o.cover ? `<img src="${o.cover}" alt="" loading="lazy">` : `<i>原创资料</i><img class="mark" src="/_site/assets/brand/logo-mark@2x.png" alt=""><span>${esc(o.title)}</span>`}</div>
      <div><h3>${esc(o.title)}</h3><p>${esc(o.sub)}</p>
        <div class="card-meta">${o.real ? '<span class="tag tag--ok">真实样本</span>' : '<span class="tag tag--info">示例</span>'}${free ? '<span class="tag tag--teal">有免费版</span>' : ''}<span>${priceLine}</span><span class="muted">更新 ${o.updated}</span></div></div>
    </a>`;
  }

  function originalsPage() {
    const host = $('#original-cards');
    if (host) host.innerHTML = Object.entries(ORIGINALS).map(([id, o]) => card(o, id)).join('');
    const feed = $('#article-feed');
    if (feed) feed.innerHTML = ARTICLES.slice(0, 3).map((a) => `<li><time>${a.date}</time><a href="#article">${esc(a.title)}</a><span class="tag ${a.tag === '原创' ? 'tag--seal' : ''}">${a.tag}</span></li>`).join('');
  }

  function originalDetail() {
    const host = $('#original-detail');
    if (!host) return;
    const id = ORIGINALS[params.get('id')] ? params.get('id') : 'bianjiaoliao';
    const o = ORIGINALS[id];
    const insite = params.get('mode') === 'insite';
    const bought = params.get('state') === 'bought';
    document.title = `${o.title} · 钱塘化韵`;

    const versions = o.versions.map((v, i) => {
      const first = v.price > 0 && !o.versions.slice(0, i).some((x) => x.price > 0);
      const owned = bought && v.price > 0;
      const label = v.price === 0 ? `下载 · 免费` : owned ? '' : insite ? `选择并去支付 ${money(v.price)}` : `前往购买 ${money(v.price)}`;
      return `<label class="version ${v.price === 0 ? 'version--free' : ''} ${owned ? 'is-current' : ''}">
        <input type="radio" name="ver" value="${v.id}" ${v.price > 0 && first ? 'checked' : ''}>
        <span class="version-top"><b>${v.name}</b><span class="price">${v.price === 0 ? '免费' : money(v.price) + ' <small>示例</small>'}</span></span>
        <p>${v.desc}</p>
        ${v.price === 0 ? `<button class="btn btn--ghost btn--sm" type="button" data-dl>${ic('download')}${label}</button>` : owned ? '' : `<a class="btn ${first ? 'btn--primary' : 'btn--ghost'} btn--sm" href="${insite ? 'checkout.html' : '#platform'}" ${insite ? '' : 'data-note="外链"'}>${ic(insite ? 'lock' : 'external')}${label}</a>`}
        <span class="have">${ic('checkCircle')}已购买 · 可下载最新版</span>
      </label>`;
    }).join('');

    host.innerHTML = `
      <div class="detail-head"><div class="crumb"><a href="originals.html">原创资料</a><span>/</span><span>${esc(o.scope)}</span></div>
        <h1>${esc(o.title)}</h1>
        <div class="tags"><span class="tag tag--seal">原创</span>${o.real ? '<span class="tag tag--ok">真实样本</span>' : '<span class="tag tag--info">示例数据</span>'}<span class="tag">${o.version} · ${o.pages} 页</span>${bought ? '<span class="tag tag--teal">已购买</span>' : ''}</div>
        <dl class="meta"><div><dt>适用</dt><dd>${o.scope}</dd></div><div><dt>最近更新</dt><dd class="num">${o.updated}</dd></div><div><dt>当前版本</dt><dd class="num">${o.version}</dd></div></dl>
      </div>
      ${bought ? `<div class="callout callout--ok" style="margin-bottom:var(--s5)">${ic('checkCircle')}<div><strong>你已购买这份资料</strong>：以下版本可直接下载，后续更新免费获取。记得保存领取链接，换设备时凭链接或订单号找回。</div></div>` : ''}
      <div class="cols">
        <div>
          <section class="detail-sec" style="padding-top:0"><div class="orig-grid"><div class="orig-cover">${o.cover ? `<img src="${o.cover}" alt="${esc(o.title)} 封面">` : `<div class="cover cover--css" style="aspect-ratio:4/5"><i>原创资料</i><img class="mark" src="/_site/assets/brand/logo-mark@2x.png" alt=""><span>${esc(o.title)}</span></div>`}</div>
            <div class="prose">${o.intro.map((t) => `<p>${t}</p>`).join('')}
              <h3>试读</h3><div class="preview" style="grid-auto-columns:148px">${o.preview.length ? o.preview.map((n, i) => `<figure class="thumb"><img src="/_site/assets/preview/${n}.jpg" alt="试读第 ${i + 1} 页" loading="lazy"><span>试读 ${i + 1}</span></figure>`).join('') : '<p class="small muted" style="grid-column:1/-1">示例条目，暂无试读页。</p>'}</div>
              ${o.declare ? `<p class="declare">${o.declare}</p>` : ''}
            </div></div></section>
          <section class="detail-sec"><h2>更新记录 <span>购买后免费获取</span></h2><ul class="log">${o.log.map(([d, v, t]) => `<li><time>${d}</time><b>${v}</b><span>${t}</span></li>`).join('')}</ul></section>
          <section class="detail-sec"><h2>购买后怎么再次下载</h2><p class="small" style="max-width:40em">本站没有账号系统。完成购买后页面会给出一条<strong>领取链接</strong>，收藏它即可随时重新下载；也可以随时回到购买平台的「我的订单」，或用订单号在<a href="library.html">已购资料</a>页找回。</p></section>
        </div>
        <aside class="aside"><div class="panel get-panel">
          <h3>${bought ? '下载' : '选择版本'}</h3>
          <div class="versions">${versions}</div>
          <ul class="get-list get-list--plain" style="margin-top:var(--s4)"><li><span>购买后可随时重新下载，不限次数与时间</span></li><li><span>后续修订免费获取</span></li>${insite ? '' : `<li><span>付款与售后在第三方平台完成，本站不接触你的支付信息</span></li>`}</ul>
          <p class="pt-note small">价格、页数与更新日期为版式示例，以正式上架信息为准。</p>
        </div></aside>
      </div>
      <div class="stickybar">${bought ? `<button class="btn btn--primary btn--block" type="button" data-dl>${ic('download')}下载最新版</button>` : `<button class="icon-btn" type="button" data-go="top" aria-label="选择版本">${ic('file')}</button><a class="btn btn--primary btn--block" href="${insite ? 'checkout.html' : '#platform'}">${ic('external')}${o.versions.some((v) => v.price > 0) ? '选择版本并购买' : '下载'}</a>`}</div>`;

    host.addEventListener('click', (e) => {
      const g = e.target.closest('[data-go]');
      if (g) $('.versions').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  /* ---------------- 购买结果 / 已购找回（演示逻辑） ---------------- */
  const ITEM = ORIGINALS.bianjiaoliao;
  const ORDER = '20261206-8F3K2A';

  function resultPage() {
    const host = $('#order-result');
    if (!host) return;
    const st = ['success', 'pending', 'failed'].includes(params.get('state')) ? params.get('state') : 'success';
    const summary = `<dl class="summary"><dt>资料</dt><dd>${ITEM.title}</dd><dt>版本</dt><dd>无水印 PDF + Word</dd><dt>实付</dt><dd class="num">¥24.80</dd><dt>订单号</dt><dd class="num">${ORDER}</dd><dt>状态</dt><dd>${st === 'success' ? '已支付' : st === 'pending' ? '确认中' : '已关闭'}</dd></dl>`;
    const tpl = {
      success: `<div class="result-ic">${ic('checkCircle')}</div><h1>支付成功</h1><p>订单号 <span class="num">${ORDER}</span> <i class="pt">示例</i><br>已购买：${ITEM.title} · 无水印 PDF + Word 可编辑版</p>
        <div class="panel result-box"><h3>现在可以下载</h3><div class="result-actions"><button class="btn btn--primary btn--block" type="button" data-dl>${ic('download')}下载 无水印 PDF</button><button class="btn btn--ghost btn--block" type="button" data-dl>${ic('download')}下载 Word 可编辑版</button></div>
        <div class="callout callout--warn" style="margin-top:var(--s4)">${ic('alert')}<div><strong>请保存你的领取链接</strong>　<span class="num">qthy.example/r/8F3K2A</span> <i class="pt">示例</i><br>换设备或清除浏览器数据后，凭这条链接或订单号即可再次下载。</div></div></div>
        <p class="small muted" style="margin-top:var(--s4)">也可以随时在购买平台的「我的订单」中重新打开。</p>`,
      pending: `<div class="result-ic result-ic--warn">${ic('clock')}</div><h1>支付结果确认中</h1><p>通常 1 分钟内完成，最长不超过 10 分钟。<strong>请勿重复付款。</strong></p>
        <div class="panel result-box">${summary}</div>
        <div class="result-actions" style="max-width:360px;margin-left:auto;margin-right:auto"><button class="btn btn--primary" type="button" data-refresh>${ic('refresh')}我已支付，刷新查询</button><a class="btn btn--ghost" href="order-result.html?state=success">演示：查询到支付成功</a></div>
        <p class="small muted" style="margin-top:var(--s4)">超过 10 分钟仍未更新？带上订单号在公众号联系我们，不要再次付款。</p>`,
      failed: `<div class="result-ic result-ic--err">${ic('xCircle')}</div><h1>支付未完成</h1><p>订单已关闭，没有扣款。你可以重新发起支付。</p>
        <div class="panel result-box">${summary}</div>
        <div class="result-actions" style="max-width:360px;margin-left:auto;margin-right:auto"><a class="btn btn--primary" href="checkout.html">重新支付</a><a class="btn btn--ghost" href="original.html?id=bianjiaoliao">返回资料页</a></div>
        <p class="small muted" style="margin-top:var(--s4)">如果你已经付款却看到这个页面，请先在支付应用里核对账单，再带上订单号联系我们。</p>`,
    };
    host.innerHTML = `<div class="result-page">${tpl[st]}</div>`;
    document.title = `购买结果 · 钱塘化韵`;
    host.addEventListener('click', (e) => {
      if (e.target.closest('[data-refresh]')) location.href = 'order-result.html?state=success';
    });
  }

  function libraryPage() {
    const host = $('#library');
    if (!host) return;
    const out = $('#found');
    const fill = () => { $('#oid').value = ORDER; $('#omail').value = 'laoshi@example.com'; };
    host.addEventListener('click', (e) => {
      if (e.target.closest('[data-fill]')) { fill(); out.hidden = true; }
    });
    $('#find-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const ok = $('#oid').value.trim().length >= 6 && /.+@.+\..+/.test($('#omail').value);
      out.hidden = false;
      out.innerHTML = ok
        ? `<div class="callout callout--ok" style="margin-bottom:var(--s4)">${ic('checkCircle')}<div><strong>找到 2 份已购资料</strong>。以下链接为临时签名链接，可重复获取。</div></div>
           <div class="panel"><h3 style="font-size:var(--fs-lg)">${ITEM.title}</h3><p class="small muted" style="margin-bottom:var(--s3)">无水印 PDF + Word 可编辑版 · <span class="num">v1.0</span> · 购买于 <span class="num">2026-12-03</span></p><div class="inline"><button class="btn btn--primary btn--sm" type="button" data-dl>${ic('download')}下载 PDF</button><button class="btn btn--ghost btn--sm" type="button" data-dl>${ic('download')}下载 Word</button></div></div>
           <div class="panel"><h3 style="font-size:var(--fs-lg)">化学反应原理 专题整理 <span class="tag tag--info">有新版本</span></h3><p class="small muted" style="margin-bottom:var(--s3)">完整版 PDF + Word · 购买时 <span class="num">v2.0</span> · 当前 <span class="num">v2.1</span>（更新于 <span class="num">2026-10-19</span>）</p><div class="inline"><button class="btn btn--primary btn--sm" type="button" data-dl>${ic('download')}下载最新版 v2.1</button><a class="btn btn--quiet btn--sm" href="original.html?id=fanying">查看更新说明</a></div></div>`
        : `<div class="callout callout--err">${ic('alert')}<div><strong>没有找到匹配的订单</strong>。请核对订单号与购买时填写的邮箱；也可以回到购买平台的「我的订单」中查看。</div></div>`;
    });
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    chrome();
    $$('[data-ic]').forEach((el) => { el.outerHTML = ic(el.dataset.ic); });
    papersPage();
    paperDetail();
    originalsPage();
    originalDetail();
    resultPage();
    libraryPage();
    const homeLatest = $('#home-latest');
    if (homeLatest) renderPapers(homeLatest, PAPERS.filter((p) => p.cohort >= 2026).slice(0, 6), { flat: true });
    const homeCards = $('#home-cards');
    if (homeCards) homeCards.innerHTML = [['pingxi', ORIGINALS.pingxi], ['bianjiaoliao', ORIGINALS.bianjiaoliao], ['fanying', ORIGINALS.fanying]].map(([id, o]) => card(o, id)).join('');
    const homeFeed = $('#home-feed');
    if (homeFeed) homeFeed.innerHTML = ARTICLES.map((a) => `<li><time>${a.date}</time><a href="#article">${esc(a.title)}</a><span class="tag ${a.tag === '原创' ? 'tag--seal' : ''}">${a.tag}</span></li>`).join('');
    // 脚本渲染出的固定操作条也要计入底部留白
    if ($('.stickybar')) document.body.classList.add('has-sticky');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
