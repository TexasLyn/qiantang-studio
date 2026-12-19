import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeInteractionSpec, validateInteractionSubmission, renderInteractionCard
} from '../admin/interactions.js';

test('通用交互协议规范化：单选、多选、文本、文件选择与默认值', () => {
  const materials = [
    { id: 'm1', name: '2026真题.pdf', scope: 'draft', ext: 'pdf', pageCount: 9 },
    { id: 'm2', name: '品牌规范.md', scope: 'public', ext: 'md', pageCount: 0 }
  ];
  const spec = normalizeInteractionSpec({
    title: '确认试卷整理方案',
    kind: 'plan',
    fields: [
      {
        id: 'style',
        type: 'single_select',
        label: '排版风格',
        defaultValue: 'compact',
        allowCustom: true,
        options: [
          { value: 'compact', label: '精简考点版', description: '每题一行' },
          { value: 'detail', label: '详析版', description: '含解题思路' }
        ]
      },
      {
        id: 'sections',
        type: 'multi_select',
        label: '包含模块',
        defaultValue: ['choice'],
        options: [
          { value: 'choice', label: '选择题' },
          { value: 'written', label: '非选择题' }
        ]
      },
      { id: 'note', type: 'text', label: '补充说明', required: false, placeholder: '可选' },
      { id: 'refFile', type: 'file_select', label: '参考资料', materialScope: 'all', multiple: true, required: false }
    ]
  }, { materials });

  assert.equal(spec.fields.length, 4);
  assert.equal(spec.fields[0].defaultValue, 'compact');
  assert.equal(spec.fields[3].options.length, 2);
  assert.equal(spec.fields[3].options[0].value, 'm1');

  // 必填项校验
  const bad = validateInteractionSubmission(spec, { style: '', sections: [] });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.style && bad.errors.sections);

  // 正常提交 + 自定义选项
  const ok = validateInteractionSubmission(spec, {
    style: '__custom__',
    style__custom: '双栏速查版',
    sections: ['choice', 'written'],
    note: '保留原题号',
    refFile: ['m1']
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.values.style, '双栏速查版');
  assert.deepEqual(ok.values.sections, ['choice', 'written']);
  assert.deepEqual(ok.values.refFile, ['m1']);
  assert.equal(ok.display.length, 4);
});

test('受控渲染防 XSS 与提交后只读锁定态', () => {
  const spec = normalizeInteractionSpec({
    title: '<script>alert(1)</script>确认操作',
    fields: [{ id: 'ok', type: 'confirm', label: '是否继续？' }]
  });
  const pendingHtml = renderInteractionCard('t1', { id: 'ix1', spec, status: 'pending' });
  assert.doesNotMatch(pendingHtml, /<script>/i);
  assert.match(pendingHtml, /&lt;script&gt;/);
  assert.match(pendingHtml, /data-a="agentSubmitIx"/);

  const doneHtml = renderInteractionCard('t1', {
    id: 'ix1', spec, status: 'submitted',
    display: [{ label: '是否继续？', value: '已确认' }]
  });
  assert.doesNotMatch(doneHtml, /data-a="agentSubmitIx"/);
  assert.match(doneHtml, /已回复/);
  assert.match(doneHtml, /已确认/);
});
