import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunTrace } from '../admin/run-trace.js';

test('递归脱敏：嵌套敏感字段与字符串内令牌均被清除', () => {
  const trace = createRunTrace({ maxEvents: 100 });
  trace.event('tool.result', {
    name: 'read_material',
    apiKey: 'sk-abcdefghijklmnopqrstuvwxyz0123',
    nested: { Authorization: 'Bearer abcdef123456', notes: 'token: "zxcvbnm098765"' },
    text: 'Authorization: Bearer abcdefghijklmnop password=hunter2 api_key=AKIA1234567890',
  });
  const data = trace.snapshot().lastEvent.data;
  assert.equal(data.apiKey, '[REDACTED]');
  assert.equal(data.nested.Authorization, '[REDACTED]');
  assert.ok(!JSON.stringify(data).includes('sk-abcdefghijklmnopqrstuvwxyz0123'));
  assert.ok(!JSON.stringify(data).includes('abcdefghijklmnop'));
  assert.ok(!JSON.stringify(data).includes('hunter2'));
  assert.ok(!JSON.stringify(data).includes('AKIA1234567890'));
  assert.ok(!JSON.stringify(data).includes('zxcvbnm098765'));
  assert.equal(data.name, 'read_material');
});

test('二进制与类二进制内容被过滤', () => {
  const trace = createRunTrace();
  const binaryText = 'x'.repeat(10) + String.fromCharCode(1).repeat(60);
  trace.event('tool.result', {
    bytes: new Uint8Array([1, 2, 3, 4]),
    buf: new ArrayBuffer(8),
    image: 'data:image/png;base64,' + 'A'.repeat(40),
    binaryText,
  });
  const data = trace.snapshot().lastEvent.data;
  assert.deepEqual(data.bytes, { $binary: true, bytes: 4 });
  assert.deepEqual(data.buf, { $binary: true, bytes: 8 });
  assert.equal(data.image, '[BASE64_OMITTED]');
  assert.equal(data.binaryText, '[BINARY_OMITTED]');
});

test('长内容去重引用：相同长文本共享同一 $ref', () => {
  const trace = createRunTrace({ maxInline: 64 });
  const long = '化学方程式：\\ce{2H2 + O2 -> 2H2O}，' .repeat(20);
  trace.event('doc', { diff: long });
  trace.event('doc', { snapshot: long });
  const snap = trace.snapshot();
  const blobItems = snap.blobs.items;
  assert.equal(blobItems.length, 1);
  assert.equal(blobItems[0].refs, 2);
  const refs = trace.export().events.map((e) => e.data && (e.data.diff || e.data.snapshot));
  assert.equal(refs[0].$ref, refs[1].$ref);
  assert.equal(refs[0].$ref, blobItems[0].id);
  assert.ok(!JSON.stringify(trace.export()).includes(long));
});

test('有界：事件数、字符串长度、数组、深度均受限', () => {
  let tick = 0;
  const trace = createRunTrace({ maxEvents: 3, maxString: 50, maxDepth: 3, maxArray: 2, now: () => ++tick * 1000 });
  for (let i = 0; i < 5; i++) trace.event('step', { i });
  const snap = trace.snapshot();
  assert.equal(snap.eventCount, 3);
  assert.equal(snap.droppedEvents, 2);
  assert.equal(snap.events, undefined);
  const exported = trace.export();
  assert.equal(exported.events[0].data.i, 2);
  assert.ok(exported.events[0].t >= 0);

  trace.event('bounds', {
    long: 'y'.repeat(200),
    deep: { a: { b: { c: { d: 'x' } } } },
    arr: [1, 2, 3, 4],
  });
  const data = trace.export().events.at(-1).data;
  assert.ok(data.long.length <= 55);
  assert.ok(data.long.includes('…[截断]'));
  assert.equal(data.deep.a.b, '[DepthExceeded]');
  assert.deepEqual(data.arr, [1, 2, { $truncatedArray: 4 }]);
});

test('循环引用与非法值不抛错', () => {
  const trace = createRunTrace();
  const obj = { name: 'loop' };
  obj.self = obj;
  trace.event('state', obj);
  trace.event('weird', { fn: () => {}, big: 10n, nan: NaN, nothing: undefined });
  const events = trace.export().events;
  assert.equal(events[0].data.self, '[Circular]');
  assert.equal(events[0].data.name, 'loop');
  assert.equal(events[1].data.big, '10');
  assert.equal(events[1].data.nan, 'NaN');
  assert.equal(events[1].data.nothing, null);
  assert.ok(!('fn' in events[1].data) || events[1].data.fn === undefined);
});

test('snapshot 聚合工具调用与错误流水', () => {
  const trace = createRunTrace({ runId: 'turn_1', meta: { draftId: 'd1', model: 'glm-4.6' } });
  trace.event('run.start', { prompt: '写一篇化学简析', skill: 'exam-analysis', docVersion: 3 });
  trace.event('tool.call', { callId: 'c1', name: 'validate_document', args: {} });
  trace.event('tool.result', { callId: 'c1', name: 'validate_document', durationMs: 42 });
  trace.event('tool.call', { callId: 'c2', name: 'update_block', args: { id: 'b1' } });
  trace.event('tool.result', { callId: 'c2', name: 'update_block', durationMs: 7, error: '权限不足' });
  trace.event('interaction', { status: 'submitted', display: ['确认'] });
  trace.event('run.end', { status: 'completed' });

  const snap = trace.snapshot();
  assert.equal(snap.runId, 'turn_1');
  assert.equal(snap.meta.draftId, 'd1');
  assert.equal(snap.eventCount, 7);
  assert.equal(snap.countsByType['tool.result'], 2);
  assert.equal(snap.tools.length, 2);
  assert.deepEqual(snap.tools[0], { callId: 'c1', name: 'validate_document', status: 'ok', durationMs: 42 });
  assert.equal(snap.tools[1].status, 'error');
  assert.equal(snap.tools[1].error, '权限不足');
  assert.equal(snap.errors.length, 1);
  assert.equal(snap.errors[0].type, 'tool.result');
  assert.equal(snap.lastEvent.type, 'run.end');
});

test('纯函数：可在无 DOM 环境下运行且注入时钟', () => {
  let t = 1000;
  const trace = createRunTrace({ now: () => t });
  trace.event('usage', { usage: { prompt_tokens: 10, total_tokens: 15 } });
  t += 250;
  trace.event('usage', { usage: { prompt_tokens: 20, total_tokens: 25 } });
  const snap = trace.snapshot();
  assert.equal(snap.elapsedMs, 250);
  const usage = trace.export().events[0].data.usage;
  assert.equal(usage.prompt_tokens, 10);
  assert.equal(usage.total_tokens, 15);
});
