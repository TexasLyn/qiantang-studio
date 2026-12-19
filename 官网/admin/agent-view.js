/* 钱塘化韵 · AI 侧栏原生对话视图 —— admin/agent-view.js
   纯函数 agentView(vm) -> HTML 字符串；事件处理与滚动/焦点由主程序负责。 */
export function agentView(vm){
  var v = vm || {};
  var ic = function(n, s){ try { return icon(n, s) || ''; } catch (e) { return ''; } };
  var tx = function(s){ return esc(s == null ? '' : String(s)); };
  var num = function(n){ return n !== '' && isFinite(+n) ? Math.round(+n).toLocaleString('zh-CN') : tx(n); };
  var on = function(b){ return b ? '' : ' hidden'; };

  var hints = ['只润色前言', '试题放在答案前', '批量统一图片格式', '检查缺页和题号'];
  var roleName = { user: '我', assistant: 'AI', error: '错误', log: '日志' };

  var log = (v.messages || []).map(function (m) {
    var r = m && m.role;
    var cls = roleName[r] ? r : 'log';
    return '<div class="ag-msg ag-' + cls + '"><b>' + roleName[cls] + '</b><span>' + tx(m && m.text) + '</span></div>';
  }).join('') || '<p class="ag-empty">添加 PDF 后，试试“按试卷分享模板成稿”。也可以选中画布组件，只修改这一段。</p>';

  var diffs = (v.diff || []).map(function (d) {
    return '<details class="ag-diff" data-change="' + tx(d && d.id) + '"><summary>' + tx((d && d.label) || '修改') + '</summary>' +
      '<div class="ag-side ag-before"><i>原文</i><p>' + tx(d && d.before) + '</p></div>' +
      '<div class="ag-side ag-after"><i>改后</i><p>' + tx(d && d.after) + '</p></div></details>';
  }).join('');

  var skills = '<option value="">自动选择</option>' + (v.skills || []).map(function (s) {
    var id = tx(s && s.id);
    return '<option value="' + id + '"' + (String(v.skill || '') === String(s && s.id) ? ' selected' : '') + '>' + tx(s && s.label) + '</option>';
  }).join('');

  var file = v.file
    ? '<span class="ag-file"><em>' + tx(v.file) + '</em><button type="button" data-a="agentDetach" title="移除 PDF">移除</button></span>'
    : '';

  return '<div class="agent-studio">' +
    '<div class="ag-head">' +
      '<div class="ag-ctx"><b>文章</b><span title="' + tx(v.title) + '">' + (v.title ? tx(v.title) : '未命名稿件') + '</span></div>' +
      '<div class="ag-ctx"><b>所选</b><span>' + (v.selection ? tx(v.selection) : '未选中内容') + '</span></div>' +
      '<button type="button" class="ag-model" data-a="settings" title="切换模型">' + ic('sparkle', 13) + '<span>' + (v.model ? tx(v.model) : '选择模型') + '</span></button>' +
    '</div>' +
    '<div class="ag-status' + (v.running ? ' is-run' : '') + '"><i class="ag-dot"></i><span class="ag-st">' +
      (v.status ? tx(v.status) : '待命') + '</span>' +
      '<span class="ag-gap"></span><span>步骤 ' + num(v.steps) + '</span><span>Token ' + num(v.usage) + (v.estimated?' 估算':'') + '</span></div>' +
    '<div class="ag-feed" id="agent-log" aria-live="polite">' + log + '</div>' +
    (diffs ? '<div class="ag-diffs">' + diffs + '</div>' : '') +
    '<div class="ag-hints">' + hints.map(function (h) {
      return '<button type="button" class="ag-hint" data-a="agentHint" data-v="' + tx(h) + '">' + tx(h) + '</button>';
    }).join('') + '</div>' +
    '<div class="ag-compose">' +
      '<textarea id="agent-prompt" rows="3" placeholder="描述需求，例如：把所选段落改得更简洁" aria-label="向 AI 描述需求">' + tx(v.input) + '</textarea>' +
      '<div class="ag-row">' +
        '<select id="agent-skill" aria-label="选择业务">' + skills + '</select>' +
        '<label class="ag-pdf">' + ic('upload', 13) + '<span>添加 PDF</span><input type="file" id="agent-pdf" accept="application/pdf"></label>' +
      '</div>' + file +
      '<div class="ag-actions">' +
        '<button type="button" data-a="analyze">生成试题简析</button>' +
        '<button type="button" data-a="agentUndo"' + on(v.canUndo&&!v.running) + '>撤销本轮</button>' +
        '<button type="button" data-a="agentDownload"' + on(v.canExport&&!v.running) + '>下载 HTML</button>' +
        '<button type="button" data-a="preview">预览</button>' +
        '<button type="button" data-a="agentClear">清对话</button>' +
        '<button type="button" class="ag-stop" data-a="agentStop"' + on(v.running&&!v.committed) + '>' + ic('x', 13) + '停止</button>' +
        '<button type="button" class="ag-send" data-a="agentSend"' + on(!v.running) + '>' + ic('publish', 13) + '发送</button>' +
      '</div>' +
      '<p class="ag-note">发送时将按需附带正文与试题文字。</p>' +
    '</div>' +
  '</div>';
}
