import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { listComponents, getComponentSchema, validateProps } from '../admin/registry.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const modelPath = path.resolve(here, '../../公众号编辑器/js/20-model.js');

function loadBlockDefs() {
  const code = fs.readFileSync(modelPath, 'utf8');
  let seq = 0;
  const ctx = vm.createContext({
    uid: (prefix) => (prefix || 'x') + '_' + (++seq)
  });
  vm.runInContext(code, ctx, { filename: modelPath });
  return vm.runInContext('BLOCK_DEFS', ctx);
}

const defs = loadBlockDefs();
globalThis.BLOCK_DEFS = defs;

test('listComponents 从 BLOCK_DEFS 动态生成且位置正确', () => {
  const list = listComponents();
  assert.deepEqual(list.map((x) => x.type).sort(), Object.keys(defs).sort());
  for (const item of list) {
    const def = defs[item.type];
    assert.equal(item.label, def.label);
    assert.equal(item.description, def.agent.description);
    assert.equal(typeof item.description, 'string');
    if (item.type === 'header') assert.equal(item.position, 'first');
    else if (item.type === 'footer') assert.equal(item.position, 'last');
    else assert.equal(item.position, 'body');
  }
});

test('getComponentSchema 返回完整元数据、默认值、示例与 JSON Schema', () => {
  for (const type of Object.keys(defs)) {
    const info = getComponentSchema(type);
    assert.equal(info.type, type);
    assert.equal(info.label, defs[type].label);
    assert.equal(typeof info.description, 'string');
    assert.ok(Array.isArray(info.scenes));
    assert.ok(Array.isArray(info.avoid));
    assert.equal(typeof info.brand, 'boolean');
    assert.ok(info.brandRules.length > 5);
    assert.ok(['first', 'last', 'body'].includes(info.position));
    if (type === 'downloads') {
      assert.equal(typeof info.defaults.items[0].id, 'string');
      assert.match(info.defaults.items[0].id, /^dl_/);
    } else {
      assert.deepEqual(info.defaults, structuredClone(defs[type].create()));
    }
    assert.equal(info.schema.type, 'object');
    assert.equal(info.schema.additionalProperties, false);
    assert.equal(info.schema.properties.hidden.type, 'boolean');
    assert.equal(typeof info.example, 'object');
    assert.equal(validateProps(type, info.example), info.example);
    assert.ok(!('src' in info.schema.properties));
    if (type === 'gallery' || type === 'downloads') assert.ok(!('items' in info.schema.properties));
  }
  const image = getComponentSchema('image');
  assert.equal(image.schema.properties.w.minimum, 20);
  assert.equal(image.schema.properties.w.maximum, 100);
  assert.equal(image.schema.properties.align.enum.length, 3);
  const gallery = getComponentSchema('gallery');
  assert.equal(gallery.schema.properties.gap.minimum, 0);
  assert.equal(gallery.schema.properties.gap.maximum, 40);
  assert.deepEqual(gallery.schema.properties.cols.enum, [1, 2]);
  const table = getComponentSchema('table');
  assert.equal(table.schema.properties.rows.type, 'array');
});

test('validateProps 成功返回原对象并保留数理小于符号', () => {
  const patch = { text: '当 pH < 7 且 n < 3 时，反应向右进行。', align: 'justify', hidden: false };
  assert.equal(validateProps('p', patch), patch);
  assert.equal(validateProps('image', { w: 20, align: 'left' }).w, 20);
});

test('validateProps 接受边界值并拒绝越界与非法类型', () => {
  assert.equal(validateProps('image', { w: 20, hidden: true }).w, 20);
  assert.equal(validateProps('image', { w: 100 }).w, 100);
  assert.throws(() => validateProps('image', { w: 19 }), /20/);
  assert.throws(() => validateProps('image', { w: 101 }), /100/);
  assert.throws(() => validateProps('gallery', { gap: 41 }), /40/);
  assert.throws(() => validateProps('gallery', { gap: -1 }), /0/);
  assert.throws(() => validateProps('gallery', { cols: 3 }), /1 \/ 2/);
  assert.throws(() => validateProps('p', { hidden: 'yes' }), /布尔/);
  assert.throws(() => validateProps('p', { align: 'middle' }), /left/);
  assert.throws(() => validateProps('divider', { style: 'dash' }), /line/);
  assert.throws(() => validateProps('callout', { tone: 'danger' }), /key/);
  assert.throws(() => validateProps('p', { unknown: 1 }), /未知属性/);
});

test('validateProps 拒绝危险字段、HTML、style 对象与原型污染', () => {
  assert.throws(() => validateProps('image', { src: 'https://x/y.png' }), /src/);
  assert.throws(() => validateProps('footer', { qrSrc: 'https://x/q.png' }), /qrSrc/);
  assert.throws(() => validateProps('gallery', { items: [] }), /items/);
  assert.throws(() => validateProps('downloads', { items: [] }), /items/);
  assert.throws(() => validateProps('p', { id: 'b1' }), /id/);
  assert.throws(() => validateProps('p', { role: 'admin' }), /role/);
  assert.throws(() => validateProps('p', { text: '<b>加粗</b>' }), /HTML/);
  assert.throws(() => validateProps('p', { text: 'data:image/png;base64,AAAA' }), /原始数据/);
  assert.throws(() => validateProps('divider', { style: { color: 'red' } }), /style/);
  assert.throws(() => validateProps('p', { style: { color: 'red' } }), /style|未知/);
  const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => validateProps('p', polluted), /危险键/);
  assert.equal({}.polluted, undefined);
  assert.throws(() => validateProps('p', []), /对象/);
  assert.throws(() => validateProps('p', null), /对象/);
});

test('validateProps 校验列表、表格矩形与长度约束', () => {
  assert.throws(() => validateProps('list', { items: [] }), /至少/);
  assert.throws(() => validateProps('list', { items: [1] }), /字符串/);
  assert.throws(() => validateProps('table', { rows: [['a', 'b'], ['c']] }), /矩形/);
  assert.throws(() => validateProps('table', { rows: [] }), /至少/);
  assert.throws(() => validateProps('table', { rows: [['a']], aligns: ['center', 'left'] }), /列数/);
  assert.throws(() => validateProps('p', { text: '长'.repeat(20001) }), /长度/);
});

test('动态新增模拟组件无需改注册表即可发现并校验', () => {
  defs.demoWidget = {
    label: '模拟组件',
    create: () => ({ title: '', count: 2, enabled: true }),
    agent: {
      description: '测试用动态组件',
      scenes: ['模拟场景'],
      avoid: ['模拟禁用'],
      position: 'body',
      example: { title: '示例', count: 3, enabled: true },
      brand: false
    }
  };
  try {
    assert.ok(listComponents().some((x) => x.type === 'demoWidget'));
    const info = getComponentSchema('demoWidget');
    assert.equal(info.label, '模拟组件');
    assert.equal(info.schema.properties.count.type, 'integer');
    assert.equal(validateProps('demoWidget', info.example), info.example);
    assert.throws(() => validateProps('demoWidget', { count: '2' }), /整数/);
    assert.throws(() => validateProps('demoWidget', { nope: true }), /未知属性/);
    assert.throws(() => validateProps('missing', {}), /未知组件类型/);
  } finally {
    delete defs.demoWidget;
  }
});
