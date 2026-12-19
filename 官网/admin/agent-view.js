/* 钱塘化韵 · AI 侧栏原生对话视图 —— admin/agent-view.js
   纯函数 agentView(vm) -> HTML 字符串；事件处理与滚动/焦点由主程序负责。 */
export function agentView(vm){
  var v = vm || {};
  var ic = function(n, s){ try { return icon(n, s) || ''; } catch (e) { return ''; } };
  var tx = function(s){ return esc(s == null ? '' : String(s)); };
  var at = function(s){ return tx(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;'); };
  var num = function(n){ return n !== '' && n != null && isFinite(+n) ? Math.round(+n).toLocaleString('zh-CN') : tx(n == null ? '' : n); };
  var on = function(b){ return b ? '' : ' hidden'; };

  var hints = ['只润色前言', '试题放在答案前', '批量统一图片格式', '检查缺页和题号'];
  var roleName = { user: '我', assistant: 'AI', error: '错误', log: '日志' };
  var actName = {
    insert_block:'插入组件',delete_block:'删除组件',move_page:'移动页面',insert_image:'引用图片',update_meta:'更新文章信息',list_assets: '查看资源', import_pdf: '导入 PDF', read_exam_pages: '读取试卷', read_page: '读取试卷页',
    get_outline: '查看大纲', get_document: '读取组件', update_block: '修改组件', move_block: '移动分组',
    batch_edit: '批量修改', validate_document: '预检稿件', export_wechat_html: '导出微信 HTML',
    get_selection: '读取所选', list_components: '列出组件', get_component_schema: '查看组件结构',
    load_skill: '加载技能', get_document_diff: '核对改动', undo: '撤销试改', render_preview: '生成预览'
  };
  var stText = { running: '执行中', ok: '成功', error: '失败' };
  var toolCount = { total: 0, ok: 0, run: 0, err: 0 };

  var toolView = function (m) {
    var raw = m && m.name ? String(m.name) : '';
    var st = m && m.status === 'running' ? 'running' : m && m.status === 'error' ? 'error' : 'ok';
    var label = actName[raw] || '执行工具操作';
    var text = m && m.text != null && String(m.text) !== '' ? String(m.text)
      : (st === 'ok' ? '已完成' : st === 'error' ? '执行失败' : '正在执行…');
    toolCount.total++;
    if (st === 'ok') toolCount.ok++; else if (st === 'running') toolCount.run++; else toolCount.err++;
    return '<details class="ag-act is-' + st + '" data-tool="' + at(raw) + '" data-status="' + st + '"' + (st === 'error' ? ' open' : '') + '>' +
      '<summary title="' + at(label + '：' + text) + '">' +
        '<span class="ag-act-ic" aria-hidden="true"></span>' +
        '<span class="ag-act-body">' +
          '<span class="ag-act-name">' + tx(label) + '</span>' +
          '<span class="ag-act-res">' + tx(text) + '</span>' +
        '</span>' +
        '<span class="ag-act-st">' + stText[st] + '</span>' +
        '<span class="ag-act-caret" aria-hidden="true"></span>' +
      '</summary>' +
      '<div class="ag-act-detail">' +
        '<span class="ag-act-k">工具</span><code class="ag-act-code">' + tx(raw || '未知') + '</code>' +
        '<span class="ag-act-k">状态</span><span class="ag-act-v">' + stText[st] + '</span>' +
      '</div>' +
    '</details>';
  };

  var log = (v.messages || []).filter(function (m) { return m && typeof m === 'object'; }).map(function (m) {
    if (m.role === 'tool') return toolView(m);
    var cls = roleName[m.role] ? m.role : 'log';
    return '<div class="ag-msg ag-' + cls + '"><b>' + roleName[cls] + '</b><span>' + tx(m.text) + '</span></div>';
  }).join('');

  if (!log) {
    log = '<div class="ag-empty-wrap">' +
      '<p class="ag-empty">添加 PDF 后，试试“按试卷分享模板成稿”。也可以选中画布组件，只修改这一段。</p>' +
      '<div class="ag-empty-acts">' +
        '<button type="button" class="ag-empty-go" data-a="agentHint" data-v="导入附件，按试卷分享模板成稿。读取全部试题页，设置标题、摘要和前言，按原题号逐题撰写考点后检查缺页与漏号。缺少的答案或链接请留空。">' + ic('sparkle', 13) + '<span>按试卷分享模板成稿</span></button>' +
        '<button type="button" class="ag-empty-alt" data-a="agentHint" data-v="检查缺页和题号">检查缺页和题号</button>' +
      '</div>' +
    '</div>';
  }

  var diffs = (v.diff || []).map(function (d) {
    return '<details class="ag-diff" data-change="' + at(d && d.id) + '"><summary>' + tx((d && d.label) || '修改') + '</summary>' +
      '<div class="ag-side ag-before"><i>原文</i><p>' + tx(d && d.before) + '</p></div>' +
      '<div class="ag-side ag-after"><i>改后</i><p>' + tx(d && d.after) + '</p></div></details>';
  }).join('');

  var skillSel = String(v.skill || '');
  var skillLabel = v.activeSkill || '自动选择';
  var skillHit = false;
  var skills = '<option value="">自动选择</option>' + (v.skills || []).map(function (s) {
    var sel = String(v.skill || '') === String(s && s.id);
    if (sel && skillSel) { skillLabel = (s && (s.label || s.id)) || skillLabel; skillHit = true; }
    return '<option value="' + at(s && s.id) + '"' + (sel ? ' selected' : '') + '>' + tx(s && s.label) + '</option>';
  }).join('');
  if (skillSel && !skillHit) skillLabel = v.skill;

  var usageVal = v.usage == null || v.usage === '' ? NaN : +v.usage;
  var budgetVal = v.budget == null || v.budget === '' ? NaN : +v.budget;
  var hasBudget = isFinite(budgetVal) && budgetVal > 0;
  var hasUsage = isFinite(usageVal) && usageVal >= 0;
  var usageText = 'Token ' + num(v.usage) + (hasBudget ? ' / ' + num(v.budget) : '') + (v.estimated ? ' 估算' : '');
  var meter = '';
  if (hasBudget && hasUsage) {
    var pct = Math.max(0, Math.min(100, Math.round(usageVal / budgetVal * 100)));
    meter = '<div class="ag-meter' + (pct >= 100 ? ' is-full' : pct >= 80 ? ' is-warn' : '') + '" role="progressbar" aria-label="Token 使用进度" aria-valuemin="0" aria-valuemax="' + Math.round(budgetVal) + '" aria-valuenow="' + Math.round(usageVal) + '" title="Token ' + pct + '%"><i style="width:' + pct + '%"></i></div>';
  }
  var toolsText = toolCount.total
    ? '<span class="ag-tools">工具 ' + (toolCount.ok + toolCount.err) + '/' + toolCount.total + (toolCount.err ? ' · 失败 ' + toolCount.err : '') + '</span>'
    : '';

  var file = v.file
    ? '<span class="ag-file"><em>' + tx(v.file) + '</em><button type="button" data-a="agentDetach" title="移除 PDF">移除</button></span>'
    : '';

  return '<div class="agent-studio">' +
    '<div class="ag-head">' +
      '<div class="ag-ctx"><b>文章</b><span title="' + at(v.title) + '">' + (v.title ? tx(v.title) : '未命名稿件') + '</span></div>' +
      '<div class="ag-ctx"><b>所选</b><span>' + (v.selection ? tx(v.selection) : '未选中内容') + '</span></div>' +
      '<span class="ag-skill-chip" title="当前技能：' + at(skillLabel) + '"><i>技能</i><span>' + tx(skillLabel) + '</span></span>' +
      '<button type="button" class="ag-model" data-a="settings" title="切换模型" aria-label="当前模型：' + at(v.model ? v.model : '未选择') + '，点击切换">' + ic('sparkle', 13) + '<span>' + (v.model ? tx(v.model) : '选择模型') + '</span></button>' +
    '</div>' +
    '<div class="ag-status' + (v.running ? ' is-run' : '') + '"><i class="ag-dot"></i><span class="ag-st">' +
      (v.status ? tx(v.status) : '待命') + '</span>' +
      '<span class="ag-gap"></span>' + toolsText +
      '<span class="ag-steps">步骤 ' + num(v.steps) + '</span><span class="ag-usage">' + usageText + '</span>' + meter + '</div>' +
    '<div class="ag-feed" id="agent-log" aria-live="polite">' + log + '</div>' +
    (diffs ? '<div class="ag-diffs">' + diffs + '</div>' : '') +
    '<div class="ag-hints">' + hints.map(function (h) {
      return '<button type="button" class="ag-hint" data-a="agentHint" data-v="' + at(h) + '">' + tx(h) + '</button>';
    }).join('') + '</div>' +
    '<div class="ag-compose">' +
      '<textarea id="agent-prompt" rows="3" placeholder="描述需求，例如：把所选段落改得更简洁" aria-label="向 AI 描述需求">' + tx(v.input) + '</textarea>' +
      '<div class="ag-row">' +
        '<select id="agent-skill" aria-label="选择业务">' + skills + '</select>' +
        '<label class="ag-pdf">' + ic('upload', 13) + '<span>添加 PDF</span><input type="file" id="agent-pdf" accept="application/pdf"></label>' +
      '</div>' + file +
      '<div class="ag-actions">' +
        '<button type="button" data-a="analyze">生成试题简析</button>' +
        '<button type="button" data-a="agentUndo"' + on(v.canUndo && !v.running) + '>撤销本轮</button>' +
        '<button type="button" data-a="agentDownload"' + on(v.canExport && !v.running) + '>下载 HTML</button>' +
        '<button type="button" data-a="preview">预览</button>' +
        '<button type="button" data-a="agentClear">清对话</button>' +
        '<button type="button" class="ag-stop" data-a="agentStop"' + on(v.running && !v.committed) + '>' + ic('x', 13) + '停止</button>' +
        '<button type="button" class="ag-send" data-a="agentSend"' + on(!v.running) + '>' + ic('publish', 13) + '发送</button>' +
      '</div>' +
      '<p class="ag-note">发送时将按需附带正文与试题文字。</p>' +
    '</div>' +
  '</div>';
}
