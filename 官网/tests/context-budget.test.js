import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ESTIMATED_IMAGE_TOKENS,
  estimateTokens,
  analyzeContextBreakdown,
  createDomainContextState,
  compactDomainContext,
} from '../admin/context-manager.js';
import { runPiAgent } from '../admin/pi-adapter.js';

const FAKE_210KB_JPEG_B64 = 'A'.repeat(280000);

test('Context Budget: 单张 210KB JPEG 图片按视觉块估算(~1280)，严禁 Base64 文本化高估为 70,000', () => {
  const imgMsg = {
    role: 'toolResult',
    toolCallId: 'v1',
    toolName: 'inspect_material_visual',
    content: [
      { type: 'text', text: JSON.stringify({ supported: true, page: 1, width: 905, height: 1280 }) },
      { type: 'image', data: FAKE_210KB_JPEG_B64, mimeType: 'image/jpeg' },
    ],
    isError: false,
  };
  const est = estimateTokens(imgMsg);
  assert.ok(est >= ESTIMATED_IMAGE_TOKENS && est < 2000, `单图估算应在 ~1300 左右，实际 ${est}`);

  const bd = analyzeContextBreakdown({
    systemPrompt: '系统提示',
    tools: [],
    messages: [imgMsg],
    contextWindow: 128000,
  });
  assert.equal(bd.visionFramesResident, 1);
  assert.equal(bd.visionTokens, ESTIMATED_IMAGE_TOKENS);
  assert.ok(bd.totalEstimatedTokens < 2000);
});

test('Context Budget: 严格区分单次上下文窗口(128K)与多步累计消耗(225K)，绝不误报超过上限', async () => {
  let step = 0;
  const totalSteps = 15;
  const res = await runPiAgent({
    messages: [{ role: 'system', content: '钱塘编辑助手' }, { role: 'user', content: '执行 15 步读取与校对' }],
    tools: [
      {
        type: 'function',
        function: {
          name: 'read_item',
          description: '读取条目',
          parameters: { type: 'object', properties: { idx: { type: 'integer' } }, required: ['idx'] },
        },
      },
    ],
    isReadOnly: () => true,
    contextWindow: 128000,
    maxTokens: 128000,
    maxSteps: 20,
    request: async () => {
      step++;
      const usage = {
        prompt_tokens: 14500,
        completion_tokens: 500,
        total_tokens: 15000,
        prompt_tokens_details: { cached_tokens: 10000 },
      };
      if (step < totalSteps) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [{ id: `c_${step}`, type: 'function', function: { name: 'read_item', arguments: JSON.stringify({ idx: step }) } }],
                },
              },
            ],
            usage,
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '15 步全部完成。' } }],
          usage,
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    },
    execute: async (_name, args) => ({ ok: true, idx: args.idx }),
  });

  assert.equal(res.text, '15 步全部完成。');
  assert.equal(res.steps, 15);
  assert.equal(res.usage.total_tokens, 225000, '累计消耗应准确统计为 225,000');
  assert.equal(res.usage.cache_read_tokens, 150000, '累计缓存命中应为 150,000');
  assert.equal(res.contextMetrics.peakContextTokens, 14500, '峰值单次上下文应仅为 14,500（而非 225,000）');
  assert.equal(res.contextMetrics.modelContextWindow, 128000);
});

test('Context Budget: 8 页、20 页与 40 页扫描试卷多模态连续读取，在 128K 窗口下滚动释放视觉帧且保留全部领域不变量', async () => {
  for (const pageCount of [8, 20, 40]) {
    const state = createDomainContextState({
      originalGoal: `请完整阅读 ${pageCount} 页高二化学试卷并替换选择题与非选择题考点，注意 \\ce{BaCO3} 流程与 \\ce{FeSO4} 反应。`,
      docVersion: 3,
      blockCount: 14,
      initialSkill: { id: 'exam-analysis', content: '# 试卷简析\n- 严禁编造题号\n- 每题一行' },
    });
    // 同步回归测试 import_material_to_draft 返回数字 pages 不再报 number is not iterable
    state.recordToolOutcome('import_material_to_draft', { materialId: 'mat_pdf' }, { ok: true, pages: pageCount });

    let step = 0;
    let peakResidentImgs = 0;
    let peakEstTokens = 0;
    const toolsList = [
      {
        type: 'function',
        function: {
          name: 'inspect_material_visual',
          description: '查看指定页视觉画面',
          parameters: { type: 'object', properties: { materialId: { type: 'string' }, page: { type: 'integer' } }, required: ['materialId', 'page'] },
        },
      },
      {
        type: 'function',
        function: {
          name: 'get_document',
          description: '读取文档组件',
          parameters: { type: 'object', properties: { id: { type: 'string' } } },
        },
      },
    ];

    // 每步读取 2 页（模拟真实 8/20/40 页并行读页节奏）
    const totalReadSteps = Math.ceil(pageCount / 2);
    const res = await runPiAgent({
      messages: [
        { role: 'system', content: '你是钱塘化韵高中化学编辑 Agent。' },
        { role: 'user', content: `请逐页读取 ${pageCount} 页扫描试卷并完成全部考点解析。` },
      ],
      tools: toolsList,
      sessionConfig: { provider: 'direct', model: 'mock-128k', vision: true },
      contextState: state,
      isReadOnly: () => true,
      contextWindow: 128000,
      maxTokens: 128000,
      maxSteps: totalReadSteps + 4,
      request: async (payload) => {
        step++;
        const imgParts = payload.messages
          .filter((m) => Array.isArray(m.content))
          .flatMap((m) => m.content.filter((pt) => pt.type === 'image_url'));
        if (imgParts.length > peakResidentImgs) peakResidentImgs = imgParts.length;
        const estTextOnly = payload.messages.reduce((sum, m) => {
          if (typeof m.content === 'string') return sum + Math.ceil(m.content.length / 4);
          if (Array.isArray(m.content)) {
            return sum + m.content.reduce((s, p) => s + (p.type === 'image_url' ? 1280 : Math.ceil((p.text || '').length / 4)), 0);
          }
          return sum;
        }, 0);
        if (estTextOnly > peakEstTokens) peakEstTokens = estTextOnly;

        if (step <= totalReadSteps) {
          const p1 = (step - 1) * 2 + 1;
          const p2 = Math.min(pageCount, p1 + 1);
          const calls = [{ id: `vis_${p1}`, type: 'function', function: { name: 'inspect_material_visual', arguments: JSON.stringify({ materialId: 'mat_pdf', page: p1 }) } }];
          if (p2 !== p1) {
            calls.push({ id: `vis_${p2}`, type: 'function', function: { name: 'inspect_material_visual', arguments: JSON.stringify({ materialId: 'mat_pdf', page: p2 }) } });
          }
          return new Response(
            JSON.stringify({
              choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: calls } }],
              usage: { prompt_tokens: estTextOnly + 1500, completion_tokens: 180, total_tokens: estTextOnly + 1680 },
            }),
            { headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: `已完成全部 ${pageCount} 页视觉扫描读取与考点解析。` } }],
            usage: { prompt_tokens: estTextOnly + 1500, completion_tokens: 400, total_tokens: estTextOnly + 1900 },
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      },
      execute: async (_name, args) => {
        const meta = {
          supported: true,
          attached: true,
          materialId: args.materialId,
          name: `化学试卷_${pageCount}页.pdf`,
          page: args.page,
          width: 905,
          height: 1280,
          bytes: 210000,
          excerpt: `第 ${args.page} 页含化学式 \\ce{BaCO3} 与 \\ce{FeSO4} 考查`,
        };
        return {
          __piContent: [
            { type: 'text', text: JSON.stringify(meta) },
            { type: 'image', data: FAKE_210KB_JPEG_B64, mimeType: 'image/jpeg' },
          ],
          data: meta,
        };
      },
    });

    assert.equal(res.text, `已完成全部 ${pageCount} 页视觉扫描读取与考点解析。`);
    assert.ok(peakResidentImgs <= 2, `${pageCount} 页任务活跃视觉帧不得超过 2 帧，实际 ${peakResidentImgs}`);
    assert.ok(peakEstTokens < 64000, `${pageCount} 页任务峰值单次上下文应远低于 128K，实际 ${peakEstTokens}`);
    assert.ok(res.contextMetrics.compactionEvents.length > 0, `${pageCount} 页任务应触发滚动视觉释放压缩`);
    const cp = state.toCheckpoint();
    assert.equal(cp.accessedResources[0].pages.length, pageCount, `应完整记录全部 ${pageCount} 页访问来源`);
    assert.ok(cp.keyChemicalFacts.some((f) => f.includes('BaCO3') || f.includes('FeSO4')), '应保留关键化学式');
  }
});

test('Context Budget: 重复同参数只读调用自动去重，释放冗余正文', () => {
  const bigDoc = JSON.stringify({ blocks: [{ id: 'blk_choice', text: '考点内容详述与例题解析 '.repeat(220) }] });
  const msgs = [
    { role: 'user', content: '检查文档' },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'g1', name: 'get_document', arguments: { id: 'blk_choice' } }] },
    { role: 'toolResult', toolCallId: 'g1', toolName: 'get_document', content: [{ type: 'text', text: bigDoc }], isError: false },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'g2', name: 'get_document', arguments: { id: 'blk_choice' } }] },
    { role: 'toolResult', toolCallId: 'g2', toolName: 'get_document', content: [{ type: 'text', text: bigDoc }], isError: false },
  ];
  const state = createDomainContextState({ originalGoal: '检查文档' });
  const out = compactDomainContext(msgs, state, { isReadOnly: () => true, contextWindow: 128000, step: 2 });
  assert.match(out[2].content[0].text, /"deduplicated":true/, '旧的重复只读结果必须被自动去重');
  assert.equal(out[4].content[0].text, bigDoc, '最新的只读结果必须完整保留');
  assert.equal(state.compactionEvents[0].deduplicatedReads, 1);
});
