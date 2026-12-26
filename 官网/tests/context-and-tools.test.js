import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// 加载真实 20-model.js
const modelSrc = readFileSync(new URL('../../公众号编辑器/js/20-model.js', import.meta.url), 'utf8');
let seq = 0;
const uid = (p = 'u') => `${p}${++seq}`;
const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
const sandbox = { uid, esc };
vm.createContext(sandbox);
vm.runInContext(modelSrc + '\n;globalThis.__model={defs:BLOCK_DEFS,block:newBlock};', sandbox);
globalThis.BLOCK_DEFS = sandbox.__model.defs;
globalThis.uid = uid;
globalThis.newBlock = sandbox.__model.block;
globalThis.esc = esc;

const { transact, diffDocuments, revertSelectedChanges, mergeSelectedChanges } = await import('../admin/commands.js');
const { evaluatePermission } = await import('../admin/permissions.js');
const { renderMarkdown } = await import('../admin/markdown-view.js');
const {
  createDomainContextState,
  compactDomainContext,
  buildResumePromptFromCheckpoint,
} = await import('../admin/context-manager.js');
const { runPiAgent } = await import('../admin/pi-adapter.js');

function mkDoc() {
  const header = structuredClone(globalThis.newBlock('header'));
  const p1 = structuredClone(globalThis.newBlock('p'));
  p1.id = 'p_1';
  p1.text = '<span style="color:#006456"><strong>氧化还原</strong></span>：FeSO<sub>4</sub> 易被氧化。';
  const intro = structuredClone(globalThis.newBlock('preface'));
  intro.id = 'intro_1';
  intro.role = 'intro';
  intro.body = '原始前言内容';
  const footer = structuredClone(globalThis.newBlock('footer'));
  return { meta: { title: '测试稿', author: '钱塘', digest: '' }, blocks: [header, intro, p1, footer], pdfs: [] };
}

test('P3.3 领域上下文压缩：保留全部 7 项领域不变量并限制多模态视觉帧数', () => {
  const state = createDomainContextState({
    originalGoal: '请校对第 12 题中的 \\ce{FeSO4} 反应式并补全下载卡。',
    docVersion: 5,
    blockCount: 9,
    initialSkill: { id: 'chemistry-proofreading', content: '# 化学内容校对\n- 化学式须使用上下标\n- 严禁篡改题号' },
  });
  state.recordToolOutcome('read_material', { materialId: 'mat_1', page: 3 }, {
    material: { id: 'mat_1', name: '2026浙江化学真题.pdf' },
    pages: [{ page: 3, text: '第 12 题：2FeSO4 + H2O2 + H2SO4' }],
  });
  state.recordToolOutcome('edit_text_range', { id: 'p_1', replace: '\\ce{FeSO4}' }, { ok: true });
  state.recordToolOutcome('validate_document', {}, [{ code: 'missing-link', message: '缺少下载链接' }]);
  state.updateDocSnapshot({ version: 6, blockCount: 10, changeCount: 1 });

  const tinyImg = { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' };
  const messages = [
    { role: 'system', content: '系统提示' },
    { role: 'user', content: '很早以前的闲聊 ' + '甲'.repeat(2000) },
    { role: 'assistant', content: [{ type: 'text', text: '早期回复 ' + '乙'.repeat(2000) }] },
    { role: 'toolResult', toolCallId: 'img1', toolName: 'inspect_material_visual', content: [{ type: 'text', text: '{"page":1}' }, tinyImg], isError: false },
    { role: 'toolResult', toolCallId: 'img2', toolName: 'inspect_material_visual', content: [{ type: 'text', text: '{"page":2}' }, tinyImg], isError: false },
    { role: 'toolResult', toolCallId: 'img3', toolName: 'inspect_material_visual', content: [{ type: 'text', text: '{"page":3}' }, tinyImg], isError: false },
    { role: 'user', content: '请继续核对第 12 题并保存。' },
  ];

  const compacted = compactDomainContext(messages, state, {
    isReadOnly: (n) => n === 'inspect_material_visual',
    maxTokens: 1600,
    maxVisionFrames: 2,
  });

  // 校验最多保留 2 帧最新视觉图（第 1 帧已被折叠）
  const imgCount = compacted.reduce(
    (acc, m) => acc + (Array.isArray(m.content) ? m.content.filter((c) => c.type === 'image').length : 0),
    0,
  );
  assert.ok(imgCount <= 2, `视觉帧不应超过 2 帧，实际 ${imgCount}`);

  // 校验触发预算压缩后注入的检查点锚点保留全部 7 项不变量
  const joined = JSON.stringify(compacted);
  assert.ok(joined.includes('请校对第 12 题'), '必须保留用户原始目标');
  assert.ok(joined.includes('chemistry-proofreading'), '必须保留已生效编辑规范');
  assert.ok(joined.includes('FeSO4'), '必须保留关键化学式');
  assert.ok(joined.includes('2026浙江化学真题.pdf'), '必须保留资料引用来源');
  assert.ok(joined.includes('v6'), '必须保留当前文档版本');
  assert.ok(joined.includes('edit_text_range(p_1)'), '必须保留已完成步骤');
  assert.ok(joined.includes('缺少下载链接'), '必须保留未完成/待处理事项');

  // 校验中断恢复提示生成
  const resume = buildResumePromptFromCheckpoint(state.toCheckpoint({ stage: 'aborted' }), 7);
  assert.match(resume, /中断前文档版本：v6；当前文档版本：v7/);
  assert.match(resume, /edit_text_range\(p_1\)/);
});

test('P3.3 动态工具发现：运行中调用 discover_tools 按需挂载新工具并在同轮执行', async () => {
  const coreTools = [
    {
      type: 'function',
      function: {
        name: 'discover_tools',
        description: '按需发现并挂载扩展工具',
        parameters: { type: 'object', properties: { group: { type: 'string' } } },
      },
    },
  ];
  const lazyTool = {
    type: 'function',
    function: {
      name: 'read_material',
      description: '读取资料内容',
      parameters: { type: 'object', properties: { materialId: { type: 'string' } }, required: ['materialId'] },
    },
  };

  let step = 0;
  let step2SawLazyTool = false;
  let lazyExecuted = false;

  const res = await runPiAgent({
    messages: [{ role: 'system', content: '助手' }, { role: 'user', content: '先发现资料工具再读取资料' }],
    tools: coreTools,
    isReadOnly: () => true,
    request: async (payload) => {
      step++;
      if (step === 1) {
        assert.equal(payload.tools.length, 1, '首轮应仅注入基础工具');
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [{ id: 'd1', type: 'function', function: { name: 'discover_tools', arguments: '{"group":"materials"}' } }],
                },
              },
            ],
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      if (step === 2) {
        step2SawLazyTool = payload.tools.some((t) => t.function.name === 'read_material');
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_material', arguments: '{"materialId":"m_9"}' } }],
                },
              },
            ],
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '动态挂载并读取完成。' } }] }),
        { headers: { 'content-type': 'application/json' } },
      );
    },
    execute: async (name, args, _sig, ctx) => {
      if (name === 'discover_tools') {
        const activated = ctx.activateTools([lazyTool]);
        return { ok: true, activated };
      }
      if (name === 'read_material') {
        lazyExecuted = args.materialId === 'm_9';
        return { text: '资料第 1 页内容' };
      }
      throw new Error('unexpected tool ' + name);
    },
  });

  assert.equal(step2SawLazyTool, true, '第 2 轮请求必须包含动态挂载的 read_material 工具');
  assert.equal(lazyExecuted, true, '动态挂载的工具必须可直接执行');
  assert.equal(res.text, '动态挂载并读取完成。');
});

test('P3.3 原子编辑命令：duplicate_block / convert_block / update_download_card 及权限与撤销', () => {
  const base = mkDoc();
  const opts = { version: 1, expectedVersion: 1, canWrite: true, source: 'agent' };

  // 1. duplicate_block 保留富文本样式并分配新 ID，拒绝复制品牌页眉
  const dup = transact(base, 'duplicate_block', { id: 'p_1' }, opts);
  assert.equal(dup.doc.blocks.length, base.blocks.length + 1);
  assert.notEqual(dup.result.id, 'p_1');
  const cloned = dup.doc.blocks.find((b) => b.id === dup.result.id);
  assert.equal(cloned.text, base.blocks.find((b) => b.id === 'p_1').text);
  assert.throws(() => transact(base, 'duplicate_block', { id: base.blocks[0].id }, opts), /不可复制/);

  // 2. convert_block 在文本类组件间无损转换，且转换模板角色触发高风险判定
  const conv = transact(dup.doc, 'convert_block', { id: dup.result.id, targetType: 'callout' }, opts);
  const converted = conv.doc.blocks.find((b) => b.id === dup.result.id);
  assert.equal(converted.type, 'callout');
  assert.ok(converted.body.includes('FeSO<sub>4</sub>'), '转换后必须保留原富文本内容');
  assert.equal(
    evaluatePermission('collaborative', [{ name: 'convert_block', args: { id: 'intro_1', targetType: 'p' } }], base).risk.level,
    'high',
  );

  // 3. update_download_card 校验 HTTPS、自动挂载下载卡、进入 diff 与局部撤销、清空触发高风险
  assert.throws(
    () => transact(base, 'update_download_card', { link: 'http://insecure.example/a' }, opts),
    /HTTPS/,
  );
  const withLink = transact(base, 'update_download_card', { link: 'https://www.ilanzou.com/s/chem2026', code: 'qt88' }, opts);
  assert.equal(withLink.doc.link, 'https://www.ilanzou.com/s/chem2026');
  assert.equal(withLink.doc.code, 'qt88');
  assert.ok(withLink.doc.blocks.some((b) => b.role === 'download'), '应自动创建资料下载卡组件');
  const diffs = diffDocuments(base, withLink.doc);
  assert.ok(diffs.some((d) => d.id === 'doc:link') && diffs.some((d) => d.id === 'doc:code'));
  const reverted = revertSelectedChanges(withLink.doc, base, ['doc:link', 'doc:code']);
  assert.equal(reverted.link || '', '');
  assert.equal(
    evaluatePermission('collaborative', [{ name: 'update_download_card', args: { clear: true } }], withLink.doc).risk.level,
    'high',
  );
  const multi=structuredClone(withLink.doc)
  multi.links=[{name:'试题',url:multi.link,code:multi.code,files:[{fileId:'f1'}]},{name:'答案',url:'https://example.org/s/b',code:'',files:[{fileId:'f2'}]}]
  const cleared=transact(multi,'update_download_card',{clear:true},opts)
  assert.deepEqual(cleared.doc.links,[],'清空主链接时必须同步清空全部下载项')
  assert.equal(cleared.doc.blocks.find(b=>b.role==='download')?.hidden,true)
  const recoded=transact(multi,'update_download_card',{code:'new1'},opts)
  assert.equal(recoded.doc.links[0].code,'new1')
  assert.equal(recoded.doc.links[1].code,'')
  const linkDiffs=diffDocuments(multi,recoded.doc)
  assert(linkDiffs.some(d=>d.id==='doc:links'),'下载列表变化必须进入审阅 Diff')
  const mergedLinks=mergeSelectedChanges(multi,recoded.doc,['doc:links'])
  assert.equal(mergedLinks.code,'new1')
  assert.equal(mergedLinks.links[0].code,'new1')
  const revertedLinks=revertSelectedChanges(recoded.doc,multi,['doc:links'])
  assert.equal(revertedLinks.code,'qt88')
  assert.deepEqual(revertedLinks.links,multi.links)
});

test('P3.3 化学式渲染优化：兼容 $\\mathrm{FeSO_4}$ 与 $\\text{H_2O}$ 写法', () => {
  const html = renderMarkdown('反应式：$2\\mathrm{FeSO_4} + \\mathrm{H_2O_2}$ 与 $\\text{H_2O}$');
  assert.ok(!html.includes('\\mathrm'), '不应残留原始 \\mathrm 指令: ' + html);
  assert.ok(html.includes('FeSO<sub>4</sub>'), '应渲染下标 FeSO₄: ' + html);
  assert.ok(html.includes('H<sub>2</sub>O<sub>2</sub>'), '应渲染下标 H₂O₂: ' + html);
});
