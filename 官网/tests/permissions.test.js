import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyEditRisk, evaluatePermission, createPermissionGateway,
  normalizePermissionMode, DEFAULT_PERMISSION_MODE
} from '../admin/permissions.js';

const doc = {
  meta: { title: '测试稿', author: '钱塘化韵', digest: '' },
  blocks: [
    { id: 'b1', type: 'preface', role: 'intro', body: '这是一段很长的原有前言内容。'.repeat(10) },
    { id: 'b2', type: 'p', text: '普通短段落' },
    { id: 'b3', type: 'p', text: '另一段' },
    { id: 'b4', type: 'p', text: '第三段' }
  ]
};

test('权限模式归一化与默认值', () => {
  assert.equal(DEFAULT_PERMISSION_MODE, 'collaborative');
  assert.equal(normalizePermissionMode('review'), 'review');
  assert.equal(normalizePermissionMode('autonomous'), 'autonomous');
  assert.equal(normalizePermissionMode('unknown'), 'collaborative');
});

test('风险评估：区分常规可逆编辑与高风险删除/隐藏/大幅删减/大规模重排', () => {
  const low = classifyEditRisk([{ name: 'update_block', args: { id: 'b2', props: { text: '润色后的短段落' } } }], doc);
  assert.equal(low.level, 'low');
  assert.equal(low.reasons.length, 0);

  const del = classifyEditRisk([{ name: 'delete_block', args: { id: 'b2' } }], doc);
  assert.equal(del.level, 'high');
  assert.equal(del.stats.deleteCount, 1);

  const hide = classifyEditRisk([{ name: 'update_block', args: { id: 'b1', props: { hidden: true } } }], doc);
  assert.equal(hide.level, 'high');
  assert.equal(hide.stats.hideCount, 1);

  const shrink = classifyEditRisk([{ name: 'update_block', args: { id: 'b1', props: { body: '一句话' } } }], doc);
  assert.equal(shrink.level, 'high');
  assert.equal(shrink.stats.majorRewriteCount, 1);

  const restructure = classifyEditRisk([
    { name: 'move_block', args: { id: 'b2', index: 3 } },
    { name: 'move_block', args: { id: 'b3', index: 1 } },
    { name: 'move_block', args: { id: 'b4', index: 2 } }
  ], doc);
  assert.equal(restructure.level, 'high');
  assert.ok(restructure.reasons.some(r => r.action === 'restructure'));
});

test('权限风险等价：范围编辑与 runs 清空或大幅删减均需确认', () => {
  const original = doc.blocks[0].body;
  const edits = [
    { name: 'update_block', args: { id: 'b1', props: { body: '' } } },
    { name: 'edit_text_range', args: { id: 'b1', field: 'body', find: original, replace: '' } },
    { name: 'set_rich_runs', args: { id: 'b1', field: 'body', runs: [] } }
  ];
  for (const edit of edits) {
    const risk = classifyEditRisk([edit], doc);
    assert.equal(risk.level, 'high', edit.name + ' 清空应判高风险');
    assert.equal(risk.stats.majorRewriteCount, 1, edit.name + ' 清空计数');
    assert.equal(risk.reasons[0].action, 'major_rewrite');
    assert.equal(evaluatePermission('collaborative', [edit], doc).requireMidTurnApproval, true);
  }

  const shortened = [
    { name: 'update_block', args: { id: 'b1', props: { body: '只留一句' } } },
    { name: 'edit_text_range', args: { id: 'b1', field: 'body', start: 0, end: Math.ceil(original.length * 0.8), replace: '' } },
    { name: 'set_rich_runs', args: { id: 'b1', field: 'body', runs: [{ text: '只留一句' }] } }
  ];
  for (const edit of shortened) {
    const risk = classifyEditRisk([edit], doc);
    assert.equal(risk.level, 'high', edit.name + ' 大幅删减应判高风险');
    assert.equal(risk.stats.majorRewriteCount, 1, edit.name + ' 大幅删减计数');
  }
});

test('set_download_links 清空已有的任一主链接或下载列表都需确认',()=>{
  const linked={...doc,link:'https://example.org/s/a',code:'ab12',links:[{name:'资料',url:'https://example.org/s/a',files:[{fileId:'f1'}]}]}
  const risk=classifyEditRisk([{name:'set_download_links',args:{links:[]}}],linked)
  assert.equal(risk.level,'high')
  assert.equal(risk.reasons[0].action,'clear_download')
  assert.equal(evaluatePermission('collaborative',[{name:'set_download_links',args:{links:[]}}],linked).requireMidTurnApproval,true)
  const listOnly={...doc,link:'',links:linked.links}
  assert.equal(classifyEditRisk([{name:'update_download_card',args:{clear:true}}],listOnly).level,'high')
})

test('三种权限模式由执行网关确定性控制', async () => {
  const highEdits = [{ name: 'delete_block', args: { id: 'b2' } }];
  const lowEdits = [{ name: 'update_block', args: { id: 'b2', props: { text: '新文字' } } }];

  // 审阅模式：全部进入提案，不中途重复弹窗
  const rev = evaluatePermission('review', lowEdits, doc);
  assert.equal(rev.commitPolicy, 'stage_proposal');
  assert.equal(rev.requireMidTurnApproval, false);

  // 协作模式：低风险自动应用，高风险强制拦截等待确认
  const colLow = evaluatePermission('collaborative', lowEdits, doc);
  assert.equal(colLow.commitPolicy, 'auto_commit');
  assert.equal(colLow.requireMidTurnApproval, false);

  const colHigh = evaluatePermission('collaborative', highEdits, doc);
  assert.equal(colHigh.commitPolicy, 'auto_commit');
  assert.equal(colHigh.requireMidTurnApproval, true);

  // 自主模式：不拦截高风险，自动应用并保留撤销
  const autoHigh = evaluatePermission('autonomous', highEdits, doc);
  assert.equal(autoHigh.commitPolicy, 'auto_commit');
  assert.equal(autoHigh.requireMidTurnApproval, false);

  // 网关实际拦截与拒绝传播
  let asked = 0;
  let mode = 'collaborative';
  const gw = createPermissionGateway({
    getMode: () => mode,
    requestApproval: async ({ items }) => {
      asked++;
      assert.equal(items.length, 1);
      return { approved: false, reason: '暂不删除' };
    }
  });
  const denied = await gw.authorize(highEdits, doc);
  assert.equal(asked, 1);
  assert.equal(denied.approved, false);
  assert.equal(denied.reason, '暂不删除');

  // 切换为自主模式后直接放行
  mode = 'autonomous';
  const allowed = await gw.authorize(highEdits, doc);
  assert.equal(asked, 1);
  assert.equal(allowed.approved, true);
});
