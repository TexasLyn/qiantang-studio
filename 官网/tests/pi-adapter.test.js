import test from 'node:test';
import assert from 'node:assert/strict';
import { runPiAgent, convertPiContextToOpenAI, compactPiMessages } from '../admin/pi-adapter.js';

const encoder = new TextEncoder();

function sseResponse(events, fragmentSize = 0) {
  const source = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
  const bytes = encoder.encode(source);
  const body = new ReadableStream({
    start(controller) {
      if (!fragmentSize) {
        controller.enqueue(bytes);
      } else {
        for (let offset = 0; offset < bytes.length; offset += fragmentSize) {
          controller.enqueue(bytes.slice(offset, offset + fragmentSize));
        }
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}

function toolJson(calls, usage) {
  return jsonResponse({
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: typeof c.args === 'string' ? c.args : JSON.stringify(c.args) },
          })),
        },
      },
    ],
    ...(usage ? { usage } : {}),
  });
}

function textJson(text, usage, finishReason = 'stop') {
  return jsonResponse({
    choices: [{ finish_reason: finishReason, message: { role: 'assistant', content: text } }],
    ...(usage ? { usage } : {}),
  });
}

const sampleTools = [
  {
    type: 'function',
    function: {
      name: 'read_doc',
      description: '读取组件',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_doc',
      description: '删除组件',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_user',
      description: '向用户提问',
      parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
    },
  },
];

test('Pi Adapter: SSE 跨字节 UTF-8 碎片合并、推理增量与估算 usage', async () => {
  const events = [
    { choices: [{ delta: { reasoning_content: '先思考' } }] },
    { choices: [{ delta: { content: '你' } }] },
    { choices: [{ delta: { content: '好，钱塘化韵' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ];
  const deltas = [];
  const thoughts = [];
  const res = await runPiAgent({
    messages: [{ role: 'system', content: '系统' }, { role: 'user', content: '问候' }],
    tools: sampleTools,
    request: async () => sseResponse(events, 3),
    execute: async () => assert.fail('不应执行工具'),
    onEvent: (ev) => {
      if (ev.type === 'delta') deltas.push(ev.text);
      if (ev.type === 'thinking') thoughts.push(ev.text);
    },
    maxTokens: 4000,
  });
  assert.equal(res.text, '你好，钱塘化韵');
  assert.equal(deltas.join(''), '你好，钱塘化韵');
  assert.equal(thoughts.join(''), '先思考');
  assert.equal(res.steps, 1);
  assert.equal(res.usage.estimated, true);
  assert.ok(res.usage.total_tokens > 0);
});

test('Pi Adapter: 多 index 工具拼接、只读并发与 beforeToolCall 权限拦截', async () => {
  let step = 0;
  const executed = [];
  let blockedCalls = 0;
  const res = await runPiAgent({
    messages: [{ role: 'system', content: '系统' }, { role: 'user', content: '读两块再删一块' }],
    tools: sampleTools,
    isReadOnly: (name) => name === 'read_doc',
    request: async () => {
      step++;
      if (step === 1) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 1, id: 'c2', type: 'function', function: { name: 'read_doc', arguments: '{"id":' } },
                    { index: 0, id: 'c1', type: 'function', function: { name: 'read_doc', arguments: '{"id":"b1"}' } },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 1, function: { arguments: '"b2"}' } }] },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          },
        ]);
      }
      if (step === 2) {
        return toolJson([{ id: 'c3', name: 'delete_doc', args: { id: 'b2' } }], {
          prompt_tokens: 150,
          completion_tokens: 15,
          total_tokens: 165,
        });
      }
      return textJson('已按权限拦截结果保留组件 b2。', {
        prompt_tokens: 180,
        completion_tokens: 18,
        total_tokens: 198,
      });
    },
    beforeToolCall: async ({ toolCall }) => {
      if (toolCall.name === 'delete_doc') {
        blockedCalls++;
        return { block: true, reason: '用户拒绝删除组件 b2' };
      }
      return undefined;
    },
    execute: async (name, args) => {
      executed.push({ name, args });
      return { ok: true, id: args.id };
    },
  });
  assert.equal(step, 3);
  assert.deepEqual(
    executed.map((e) => e.args.id).sort(),
    ['b1', 'b2'],
  );
  assert.equal(blockedCalls, 1);
  assert.equal(res.text, '已按权限拦截结果保留组件 b2。');
  assert.equal(res.usage.total_tokens, 120 + 165 + 198);
});

test('Pi Adapter: ask_user 挂起暂停超时计时并恢复原上下文', async () => {
  let step = 0;
  let resumedWith = null;
  const res = await runPiAgent({
    messages: [{ role: 'system', content: '系统' }, { role: 'user', content: '需要询问' }],
    tools: sampleTools,
    timeoutMs: 120,
    request: async (payload) => {
      step++;
      if (step === 1) return toolJson([{ id: 'ask_1', name: 'ask_user', args: { q: '选哪个方案？' } }]);
      const toolMsg = payload.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'ask_1');
      resumedWith = JSON.parse(toolMsg.content);
      return textJson('已收到用户选择 A。');
    },
    execute: async (name, _args, _sig, ctx) => {
      assert.equal(name, 'ask_user');
      ctx.pauseTimeout();
      // 等待时间超过 timeoutMs(120ms)，因已暂停计时，不应触发超时
      await new Promise((r) => setTimeout(r, 200));
      ctx.resumeTimeout();
      return { status: 'submitted', values: { choice: 'A' } };
    },
  });
  assert.deepEqual(resumedWith, { status: 'submitted', values: { choice: 'A' } });
  assert.equal(res.text, '已收到用户选择 A。');
});

test('Pi Adapter: 未知工具名通过 missingToolError 返回中文自纠并继续完成任务', async () => {
  let step = 0;
  let correctionSeen = '';
  const res = await runPiAgent({
    messages: [{ role: 'system', content: '系统' }, { role: 'user', content: '测试容错' }],
    tools: sampleTools,
    request: async (payload) => {
      step++;
      if (step === 1) return toolJson([{ id: 'bad_1', name: 'non_existent_bash', args: {} }]);
      const errMsg = payload.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'bad_1');
      correctionSeen = errMsg?.content || '';
      return textJson('抱歉，已改用合法流程回复。');
    },
    execute: async () => assert.fail('未知工具绝不应进入 execute'),
  });
  assert.match(correctionSeen, /未知工具 "non_existent_bash"/);
  assert.match(correctionSeen, /read_doc/);
  assert.equal(res.text, '抱歉，已改用合法流程回复。');
});

test('Pi Adapter: 截断输出（finish_reason=length）不静默通过且拒绝残缺调用', async () => {
  await assert.rejects(
    () =>
      runPiAgent({
        messages: [{ role: 'system', content: '系统' }, { role: 'user', content: '生成长文' }],
        tools: sampleTools,
        request: async () => textJson('半截文本', null, 'length'),
        execute: async () => ({}),
      }),
    /模型输出因长度限制被截断/,
  );
});

test('Pi Adapter: 工具返回多模态 ImageContent 自动转为 OpenAI image_url 且支持旧只读折叠', async () => {
  const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  let step = 0;
  let sawImagePart = false;
  const res = await runPiAgent({
    messages: [{ role: 'system', content: '系统' }, { role: 'user', content: '看图' }],
    tools: sampleTools,
    sessionConfig: { provider: 'direct', model: 'vision-mock', vision: true },
    request: async (payload) => {
      step++;
      if (step === 1) return toolJson([{ id: 'v1', name: 'read_doc', args: { id: 'p1' } }]);
      const imgMsg = payload.messages.find(
        (m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'),
      );
      sawImagePart = Boolean(
        imgMsg?.content.some((p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/png;base64,')),
      );
      return textJson('已查看图像。');
    },
    execute: async () => ({
      __piContent: [
        { type: 'text', text: '{"ok":true}' },
        { type: 'image', data: tinyPng, mimeType: 'image/png' },
      ],
      data: { ok: true },
    }),
  });
  assert.equal(sawImagePart, true);
  assert.equal(res.text, '已查看图像。');

  // 验证 compactPiMessages 折叠早期大只读返回
  const huge = 'x'.repeat(5000);
  const compacted = compactPiMessages(
    [
      { role: 'user', content: '任务' },
      { role: 'assistant', content: [{ type: 'toolCall', id: '1', name: 'read_doc', arguments: {} }] },
      { role: 'toolResult', toolCallId: '1', toolName: 'read_doc', content: [{ type: 'text', text: huge }], isError: false },
      { role: 'assistant', content: [{ type: 'text', text: '中间1' }] },
      { role: 'assistant', content: [{ type: 'text', text: '中间2' }] },
      { role: 'assistant', content: [{ type: 'text', text: '最新' }] },
    ],
    (name) => name === 'read_doc',
  );
  const foldedText = compacted[2].content[0].text;
  assert.match(foldedText, /"compacted":true/);
  assert.ok(foldedText.length < 400);

  // 验证 convertPiContextToOpenAI 过滤不支持视觉模型时的图片
  const nonVision = convertPiContextToOpenAI(
    {
      messages: [
        { role: 'toolResult', toolCallId: '1', toolName: 'read_doc', content: [{ type: 'image', data: tinyPng, mimeType: 'image/png' }], isError: false },
      ],
    },
    { input: ['text'] },
  );
  assert.equal(nonVision.messages.length, 1);
  assert.equal(nonVision.messages[0].role, 'tool');
});

test('Pi Adapter: 外部 AbortSignal 立即中止且不遗留执行', async () => {
  const ctrl = new AbortController();
  const promise = runPiAgent({
    messages: [{ role: 'user', content: '等待中止' }],
    tools: sampleTools,
    signal: ctrl.signal,
    request: async (_payload, s) =>
      new Promise((_, reject) => {
        s.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      }),
    execute: async () => ({}),
  });
  setTimeout(() => ctrl.abort(), 30);
  await assert.rejects(() => promise, /操作已取消/);
});
