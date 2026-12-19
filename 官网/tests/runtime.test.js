import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent } from '../admin/runtime.js';

const encoder = new TextEncoder();

function sseResponse(events, fragmentSize = 0) {
  const source = events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
  const bytes = encoder.encode(source);
  const body = new ReadableStream({
    start(controller) {
      if (!fragmentSize) controller.enqueue(bytes);
      else for (let offset = 0; offset < bytes.length; offset += fragmentSize) {
        controller.enqueue(bytes.slice(offset, offset + fragmentSize));
      }
      controller.close();
    }
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}

function toolResponse(id, name, args, usage) {
  return jsonResponse({
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{ id, type: 'function', function: { name, arguments: args } }]
      }
    }],
    ...(usage ? { usage } : {})
  });
}

function textResponse(text, usage) {
  return jsonResponse({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }],
    ...(usage ? { usage } : {})
  });
}

const input = () => [{ role: 'system', content: '助手' }, { role: 'user', content: '当前任务' }];

test('SSE 跨行和 UTF-8 碎片合并，中文 delta 完整且无 usage 时标明估算', async () => {
  const events = [
    { choices: [{ delta: { content: '你' } }] },
    { choices: [{ delta: { content: '好' } }] },
    { choices: [{ delta: { content: '，世界' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] }
  ];
  let payload;
  const deltas = [];
  const result = await runAgent({
    messages: input(),
    request: async value => (payload = value, sseResponse(events, 3)),
    execute: async () => assert.fail('不应执行工具'),
    maxTokens: 1000,
    onEvent: event => {
      if (event.type === 'delta') deltas.push(event.text);
    }
  });
  assert.equal(result.text, '你好，世界');
  assert.equal(deltas.join(''), '你好，世界');
  assert.equal(result.steps, 1);
  assert.equal(result.usage.estimated, true);
  assert.equal(result.usage.total_tokens, result.usage.prompt_tokens + result.usage.completion_tokens);
  assert.equal(payload.stream, true);
  assert.ok(payload.max_tokens > 0 && payload.max_tokens <= 1000);
});

test('多步骤、多 index 工具名和参数合并，串行执行并回填 tool_call_id', async () => {
  const first = [
    { choices: [{ delta: { tool_calls: [
      { index: 1, id: 'call_b', type: 'function', function: { name: 's', arguments: '{"a":' } },
      { index: 0, id: 'call_a', type: 'function', function: { name: 'read', arguments: '{"path":' } }
    ] } }] },
    { choices: [{ delta: { tool_calls: [
      { index: 1, function: { name: 'um', arguments: '1,"b":2}' } },
      { index: 0, function: { name: '_file', arguments: '"a"}' } }
    ] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } }
  ];
  const responses = [sseResponse(first, 5), textResponse('完成', { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 })];
  const payloads = [];
  const order = [];
  const eventCalls = [];
  let active = 0;
  let maxActive = 0;
  const result = await runAgent({
    messages: input(),
    request: async payload => (payloads.push(payload), responses.shift()),
    execute: async (name, args) => {
      active++;
      maxActive = Math.max(maxActive, active);
      order.push([name, args]);
      await new Promise(resolve => setTimeout(resolve, 2));
      active--;
      return { ok: name };
    },
    onEvent: event => {
      if (event.type === 'call') eventCalls.push(event);
    }
  });
  assert.equal(result.text, '完成');
  assert.equal(result.steps, 2);
  assert.deepEqual(result.usage, { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 });
  assert.deepEqual(order, [['read_file', { path: 'a' }], ['sum', { a: 1, b: 2 }]]);
  assert.deepEqual(eventCalls.map(event => event.name), ['read_file', 'sum']);
  assert.equal(maxActive, 1);
  const assistant = payloads[1].messages.find(message => message.role === 'assistant' && message.tool_calls);
  assert.equal(assistant.content, null);
  const tools = payloads[1].messages.filter(message => message.role === 'tool');
  assert.deepEqual(tools.map(message => message.tool_call_id), ['call_a', 'call_b']);
  assert.deepEqual(tools.map(message => JSON.parse(message.content)), [{ ok: 'read_file' }, { ok: 'sum' }]);
});

test('工具异常作为 result 和 tool 消息返回，让下一轮模型恢复', async () => {
  const responses = [toolResponse('call_1', 'broken', '{}'), textResponse('已恢复')];
  const payloads = [];
  const results = [];
  const result = await runAgent({
    messages: input(),
    request: async payload => (payloads.push(payload), responses.shift()),
    execute: async () => { throw new Error('bad'); },
    onEvent: event => {
      if (event.type === 'result') results.push(event.result);
    }
  });
  assert.equal(result.text, '已恢复');
  const tool = payloads[1].messages.at(-1);
  assert.equal(tool.role, 'tool');
  assert.equal(tool.tool_call_id, 'call_1');
  assert.match(tool.content, /工具执行失败：bad/);
  assert.match(results[0].error, /bad/);
});

test('模型等待超时触发取消并抛中文错误', async () => {
  let observedSignal;
  await assert.rejects(runAgent({
    messages: input(),
    timeoutMs: 15,
    request: (payload, signal) => {
      observedSignal = signal;
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    },
    execute: async () => ({})
  }), /操作超时/);
  assert.equal(observedSignal.aborted, true);
});

test('外部取消传递到工具执行，不再请求下一轮', async () => {
  const outer = new AbortController();
  let requests = 0;
  let toolSignal;
  await assert.rejects(runAgent({
    messages: input(),
    signal: outer.signal,
    request: async () => (requests++, toolResponse('call_1', 'wait', '{}')),
    execute: (name, args, signal) => {
      toolSignal = signal;
      outer.abort();
      return new Promise((resolve, reject) => {
        if (signal.aborted) reject(new Error('aborted'));
        else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
  }), /操作已取消/);
  assert.equal(toolSignal.aborted, true);
  assert.equal(requests, 1);
});

test('步数与累计 token 均有硬上限', async () => {
  let requests = 0;
  await assert.rejects(runAgent({
    messages: input(),
    maxSteps: 1,
    request: async () => (requests++, toolResponse('call_1', 'noop', '{}', { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 })),
    execute: async () => ({ ok: true })
  }), /达到最大步数 1/);
  assert.equal(requests, 1);

  await assert.rejects(runAgent({
    messages: [{ role: 'user', content: 'hi' }],
    maxTokens: 100,
    request: async () => textResponse('too much', { prompt_tokens: 80, completion_tokens: 30, total_tokens: 110 }),
    execute: async () => ({})
  }), /超过 token 上限 100/);
});

test('截断流和非法参数均在任何工具执行前失败', async () => {
  let executions = 0;
  const execute = async () => (executions++, {});
  const truncatedBytes = encoder.encode('data: {"choices":[{"delta":{"content":"未完"}}]}\n\n');
  const truncated = new Response(new ReadableStream({
    start(controller) { controller.enqueue(truncatedBytes); controller.close(); }
  }), { headers: { 'content-type': 'text/event-stream' } });
  await assert.rejects(runAgent({
    messages: input(), request: async () => truncated, execute
  }), /响应流意外中断/);

  await assert.rejects(runAgent({
    messages: input(),
    request: async () => toolResponse('call_1', 'bad_args', '{broken'),
    execute
  }), /参数 JSON 解析失败/);
  assert.equal(executions, 0);
});

test('上下文按完整组裁剪，保留 system、当前任务、工具配对且限制结果长度', async () => {
  const history = [{ role: 'system', content: '保留系统规则' }];
  for (let index = 0; index < 20; index++) {
    history.push({ role: 'user', content: `旧问题${index}${'x'.repeat(300)}` });
    history.push({ role: 'assistant', content: `旧回答${index}${'y'.repeat(300)}` });
  }
  history.push({ role: 'user', content: '必须保留的当前任务' });
  const responses = [
    toolResponse('call_long', 'long_result', '{}', { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 }),
    textResponse('结束', { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 })
  ];
  const payloads = [];
  const result = await runAgent({
    messages: history,
    maxTokens: 5000,
    request: async payload => (payloads.push(payload), responses.shift()),
    execute: async () => ({ data: 'z'.repeat(10000) })
  });
  assert.equal(result.text, '结束');
  const context = payloads[1].messages;
  assert.equal(context[0].content, '保留系统规则');
  assert.ok(context.some(message => message.content === '必须保留的当前任务'));
  const assistantIndex = context.findIndex(message => message.tool_calls?.[0]?.id === 'call_long');
  assert.ok(assistantIndex >= 0);
  assert.equal(context[assistantIndex + 1].tool_call_id, 'call_long');
  assert.ok(context[assistantIndex + 1].content.length <= 6000);
  assert.ok(!context.some(message => message.role === 'tool' && message.tool_call_id !== 'call_long'));
});

test('剩余预算不足时拒绝丢弃最后一次工具结果并盲目重试', async ()=>{
  let calls=0
  await assert.rejects(runAgent({
    messages:[{role:'user',content:'核对当前文章'}], maxTokens:1000,
    request:async()=>{calls++;return toolResponse('call_large','get_document','{}',{prompt_tokens:50,completion_tokens:20,total_tokens:70})},
    execute:async()=>({body:'正文'.repeat(1000)})
  }),/无法保留最新工具结果/)
  assert.equal(calls,1)
})

test('模型参数损坏时整批不执行，有限重试后仅执行修正的工具',async()=>{
  const responses=[
    toolResponse('bad','batch_edit','{"edits":'),
    toolResponse('fixed','update_block','{"id":"intro","props":{"body":"说明"}}'),
    textResponse('完成')
  ]
  const events=[],invocations=[]
  const result=await runAgent({
    messages:input(),repairArguments:true,
    request:async payload=>{
      if(responses.length===2)assert.match(payload.messages[0].content,/未执行/)
      return responses.shift()
    },
    onEvent:e=>events.push(e.type),
    execute:async name=>{invocations.push(name);return {ok:true}}
  })
  assert.deepEqual(invocations,['update_block'])
  assert.equal(result.steps,3)
  assert(events.includes('retry'))
  assert(!JSON.stringify(result.messages).includes('"bad"'))
  let n=0
  await assert.rejects(runAgent({
    messages:input(),repairArguments:true,
    request:async()=>{n++;return toolResponse('bad','update_block','{')},
    execute:async()=>assert.fail()
  }),/参数 JSON 解析失败/)
  assert.equal(n,3)
})

test('只读工具并发执行、事件携带 callId，且等待人工审批期间暂停超时计时', async () => {
  const twoReads = jsonResponse({
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'c_r1', type: 'function', function: { name: 'read_a', arguments: '{}' } },
          { id: 'c_r2', type: 'function', function: { name: 'read_b', arguments: '{}' } },
          { id: 'c_w1', type: 'function', function: { name: 'write_c', arguments: '{}' } }
        ]
      }
    }]
  });
  const responses = [twoReads, textResponse('全部完成')];
  let active = 0, maxReadActive = 0;
  const callEvents = [], resultEvents = [];
  const payloads = [];
  const result = await runAgent({
    messages: input(),
    timeoutMs: 60,
    isReadOnly: name => name.startsWith('read_'),
    request: async payload => (payloads.push(payload), responses.shift()),
    onEvent: e => {
      if (e.type === 'call') callEvents.push(e);
      if (e.type === 'result') resultEvents.push(e);
    },
    execute: async (name, _args, _signal, ctx) => {
      if (name.startsWith('read_')) {
        active++;
        maxReadActive = Math.max(maxReadActive, active);
        await new Promise(r => setTimeout(r, 15));
        active--;
        return { read: name };
      }
      // 模拟等待用户点击审批超过 timeoutMs（80ms > 60ms），暂停计时后不应误超时
      ctx.pauseTimeout();
      await new Promise(r => setTimeout(r, 80));
      ctx.resumeTimeout();
      return { wrote: name };
    }
  });
  assert.equal(result.text, '全部完成');
  assert.equal(maxReadActive, 2);
  assert.deepEqual(callEvents.map(e => e.callId), ['c_r1', 'c_r2', 'c_w1']);
  assert.equal(resultEvents.length, 3);
  assert.ok(resultEvents.every(e => typeof e.callId === 'string' && Number.isFinite(e.durationMs)));
  const toolMsgs = payloads[1].messages.filter(m => m.role === 'tool');
  assert.deepEqual(toolMsgs.map(m => m.tool_call_id), ['c_r1', 'c_r2', 'c_w1']);
});
