import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const modelSrc = readFileSync(new URL('../../公众号编辑器/js/20-model.js', import.meta.url), 'utf8');
let seq = 0;
const uid = (prefix = 'u') => `${prefix}${++seq}`;
const esc = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const sandbox = { uid, esc };
vm.createContext(sandbox);
vm.runInContext(modelSrc + '\n;globalThis.__model={defs:BLOCK_DEFS,block:newBlock};', sandbox);
const { defs, block } = sandbox.__model;

globalThis.BLOCK_DEFS = defs;
globalThis.uid = uid;
globalThis.newBlock = block;
globalThis.esc = esc;

const { transact, diffDocuments } = await import('../admin/commands.js');
const { getComponentSchema, validateProps, listComponents } = await import('../admin/registry.js');

assert.ok(Array.isArray(listComponents()) && listComponents().length > 0);
assert.equal(getComponentSchema('header').position, 'first');
assert.equal(getComponentSchema('footer').position, 'last');
assert.equal(getComponentSchema('gallery').position, 'body');
assert.ok(defs.p && defs.gallery && defs.image && defs.header && defs.footer);

const mk = type => structuredClone(block(type));
const mkP = text => { const b = mk('p'); b.text = text; return b; };
const mkDoc = blocks => ({ meta: { title: '旧标题', author: '旧作者', digest: '旧摘要' }, blocks, pdfs: [] });
const run = (doc, name, args, opts = {}) => transact(doc, name, args, {
  version: 3, expectedVersion: 3, canWrite: true, ...opts,
});
const galleryIds = (doc, blockId) => doc.blocks.find(b => b.id === blockId).items.map(it => it.id);
const locate = (doc, id) => {
  for (const b of doc.blocks) {
    if (!Array.isArray(b.items)) continue;
    const index = b.items.findIndex(it => it.id === id);
    if (index >= 0) return { groupId: b.id, index };
  }
  return null;
};

test('环境：模型可从 vm 加载，schema 与 props 校验可用', () => {
  assert.doesNotThrow(() => validateProps('p', { hidden: true }));
  assert.throws(() => validateProps('p', { src: 'x' }), /src/);
  assert.equal(typeof block('p'), 'object');
});

test('版本与权限：version/expectedVersion 须匹配且为安全整数，doc 无 version', () => {
  const doc = mkDoc([mkP('正文')]);
  const snap = structuredClone(doc);
  const edit = { title: '新标题' };
  assert.throws(() => run(doc, 'update_meta', edit, { version: 2 }), /版本不一致/);
  assert.throws(() => run(doc, 'update_meta', edit, { expectedVersion: 2 }), /版本不一致/);
  assert.throws(() => run(doc, 'update_meta', edit, { version: '3', expectedVersion: '3' }), /版本不一致/);
  assert.throws(() => run(doc, 'update_meta', edit, { version: 1.5, expectedVersion: 1.5 }), /版本不一致/);
  assert.throws(() => transact(doc, 'update_meta', edit, { canWrite: true }), /版本不一致/);
  assert.throws(() => run(doc, 'update_meta', edit, { canWrite: false }), /没有写入权限/);
  assert.throws(() => run(doc, 'update_meta', edit, { canWrite: () => { throw new Error('x'); } }), /没有写入权限/);
  assert.throws(() => run(doc, 'update_meta', edit, { source: 'robot' }), /非法来源/);
  const seen = [];
  const { doc: out, result } = run(doc, 'update_meta', edit, {
    canWrite: (name, args, source) => { seen.push([name, source]); return true; },
  });
  assert.deepEqual(seen, [['update_meta', 'agent']]);
  assert.deepEqual(result, { fields: ['title'] });
  assert.notEqual(out, doc);
  assert.equal(out.meta.title, '新标题');
  assert.equal(Object.hasOwn(out, 'version'), false);
  assert.deepEqual(doc, snap);
});

test('参数严格：未知命令/键、原型污染、HTML、hidden 与 meta 非法值均拒绝', () => {
  const doc = mkDoc([mkP('甲'), mkP('乙')]);
  const snap = structuredClone(doc);
  const id = doc.blocks[1].id;
  const bad = [
    () => run(doc, 'no_such_command', {}),
    () => run(doc, 'insert_block', {}),
    () => run(doc, 'insert_block', { type: 'no_such_type' }),
    () => run(doc, 'insert_block', { type: 'p', bogus: 1 }),
    () => run(doc, 'insert_block', { type: 'p', props: 'bad' }),
    () => run(doc, 'update_block', { id, props: { bogus: 1 } }),
    () => run(doc, 'update_block', { id, props: { hidden: 'yes' } }),
    () => run(doc, 'update_block', { id, props: { id: 'hack' } }),
    () => run(doc, 'update_block', { id, props: { role: 'hack' } }),
    () => run(doc, 'update_block', JSON.parse(`{"id":"${id}","__proto__":{"polluted":1}}`)),
    () => run(doc, 'update_block', { id: 'missing', props: { hidden: true } }),
    () => run(doc, 'update_block', { id, props: { text: '<b>x</b>' } }),
    () => run(doc, 'update_meta', { bogus: 1 }),
    () => run(doc, 'update_meta', {}),
    () => run(doc, 'update_meta', { title: '<script>1</script>' }),
    () => run(doc, 'update_meta', { title: 123 }),
  ];
  for (const fn of bad) {
    assert.throws(fn);
    assert.deepEqual(doc, snap);
  }
  assert.equal({}.polluted, undefined);
});

test('精确修改：仅改目标块指定字段，富文本被转义', () => {
  const a = mkP('甲'), b = mkP('乙');
  const doc = mkDoc([a, b]);
  const { doc: out, result } = run(doc, 'update_block', { id: b.id, props: { hidden: true } });
  assert.deepEqual(result, { id: b.id });
  assert.deepEqual(out.blocks[0], a);
  assert.equal(out.blocks[1].id, b.id);
  assert.equal(out.blocks[1].type, 'p');
  assert.equal(out.blocks[1].hidden, true);
  for (const k of Object.keys(b)) if (k !== 'hidden') assert.deepEqual(out.blocks[1][k], b[k]);
  const o2 = run(doc, 'update_block', { id: a.id, props: { text: '1 < 2\n二' } }).doc;
  assert.equal(o2.blocks[0].text, '1 &lt; 2<br>二');
  assert.deepEqual(o2.blocks[1], b);
});

test('位置与块操作：插入按区域边界，move 不越过页脚，delete 保护首尾与模板 role', () => {
  const h = mk('header'), a = mkP('甲'), b = mkP('乙'), c = mkP('丙'), f = mk('footer');
  const doc = mkDoc([h, a, b, c, f]);
  const snap = structuredClone(doc);
  const r = run(doc, 'insert_block', { type: 'p', index: 2, props: { text: '新段' } });
  assert.equal(r.doc.blocks[2].id, r.result.id);
  assert.equal(r.doc.blocks[2].text, '新段');
  assert.equal(r.doc.blocks.at(-1).id, f.id);
  assert.throws(() => run(doc, 'insert_block', { type: 'p', index: 5 }), /索引超出正文区域/);
  assert.throws(() => run(mkDoc([a]), 'insert_block', { type: 'header', index: 2 }), /索引超出页首区域/);
  assert.throws(() => run(mkDoc([a]), 'insert_block', { type: 'footer', index: 0 }), /索引超出页尾区域/);
  for(const type of ['header','footer'])assert.throws(()=>run(doc,'insert_block',{type}), /已有首尾品牌/);
  assert.throws(()=>run(doc,'insert_block',{type:'image'}), /insert_image/);
  assert.equal(run(doc,'insert_block',{type:'p',index:4}).doc.blocks.at(-1).id, f.id);
  const rh = run(mkDoc([a]), 'insert_block', { type: 'header' });
  assert.equal(rh.doc.blocks[0].id, rh.result.id);
  const rf = run(mkDoc([a]), 'insert_block', { type: 'footer' });
  assert.equal(rf.doc.blocks.at(-1).id, rf.result.id);

  const moved = run(doc, 'move_block', { id: b.id, index: 3 });
  assert.deepEqual(moved.result, { id: b.id });
  assert.deepEqual(moved.doc.blocks.map(x => x.id), [h.id, a.id, c.id, b.id, f.id]);
  assert.equal(moved.doc.blocks.at(-1).id, f.id);
  assert.throws(() => run(doc, 'move_block', { id: b.id, index: 4 }), /目标位置超出正文区域/);
  assert.throws(() => run(doc, 'move_block', { id: b.id, index: 0 }), /目标位置超出正文区域/);
  assert.throws(() => run(doc, 'move_block', { id: b.id, index: 1.5 }), /安全整数/);
  assert.throws(() => run(doc, 'move_block', { id: h.id, index: 3 }), /首尾模块不可移动/);
  assert.throws(() => run(doc, 'move_block', { id: f.id, index: 3 }), /首尾模块不可移动/);

  const del = run(doc, 'delete_block', { id: b.id });
  assert.deepEqual(del.result, { id: b.id });
  assert.deepEqual(del.doc.blocks.map(x => x.id), [h.id, a.id, c.id, f.id]);
  assert.throws(() => run(doc, 'delete_block', { id: h.id }), /首尾模板模块不可删除/);
  assert.throws(() => run(doc, 'delete_block', { id: f.id }), /首尾模板模块不可删除/);
  const roled = mkP('模板段');
  roled.role = 'choice';
  const docRole = mkDoc([h, roled, f]);
  assert.throws(() => run(docRole, 'delete_block', { id: roled.id }), /模板 role 模块不可删除/);
  assert.deepEqual(doc, snap);
});

test('batch_edit：顺序执行、上限 80、禁嵌套与 local_edit，失败不污染原稿', () => {
  const a = mkP('甲'), b = mkP('乙');
  const doc = mkDoc([a, b]);
  const snap = structuredClone(doc);
  const edits = [
    { name: 'update_meta', args: { title: '批量' } },
    { name: 'update_block', args: { id: b.id, props: { hidden: true } } },
  ];
  const { doc: out, result } = run(doc, 'batch_edit', { edits });
  assert.equal(out.meta.title, '批量');
  assert.equal(out.blocks[1].hidden, true);
  assert.deepEqual(out.blocks[0], a);
  assert.deepEqual(result, { results: [{ fields: ['title'] }, { id: b.id }] });
  assert.equal(run(doc, 'batch_edit', { edits: Array.from({ length: 80 }, () => edits[0]) }).result.results.length, 80);
  const bad = [
    () => run(doc, 'batch_edit', { edits: [] }),
    () => run(doc, 'batch_edit', { edits: 'x' }),
    () => run(doc, 'batch_edit', { edits: Array.from({ length: 81 }, () => edits[0]) }),
    () => run(doc, 'batch_edit', { edits: [{ name: 'nope', args: {} }] }),
    () => run(doc, 'batch_edit', { edits: [{ name: 'batch_edit', args: { edits: [] } }] }),
    () => run(doc, 'batch_edit', { edits: [{ name: 'local_edit', args: {} }] }),
    () => run(doc, 'batch_edit', { edits: [edits[0], { name: 'update_block', args: { id: 'missing', props: { hidden: true } } }] }),
  ];
  for (const fn of bad) {
    assert.throws(fn);
    assert.deepEqual(doc, snap);
  }
});

test('素材与图页：insert_image 用 key/内部 src，禁外链；move_page 在两个 gallery 间移动', () => {
  const pBlock = mkP('正文');
  const g1 = mk('gallery'), g2 = mk('gallery');
  g1.items = [
    { id: 'p1', key: 'assets/p1.png', src: 'assets/p1.png', name: '第1页.png', pdf:'private-pdf', page:1, text:'private-ocr', natW:728 },
    { id: 'p2', key: 'assets/p2.png', src: 'assets/p2.png', name: '第2页.png' },
    { id: 'p4', src: 'assets/p4.png', name: '第4页.png' },
    { id: 'pbad', src: 'https://evil.example/b.png', name: '坏页.png' },
  ];
  g2.items = [{ id: 'p3', key: 'assets/p3.png', src: 'assets/p3.png', name: '第3页.png' }];
  const doc = mkDoc([g1, g2, pBlock]);
  const snap = structuredClone(doc);

  assert.throws(() => run(doc, 'insert_image', { assetId: 'https://evil.example/a.png' }), /不允许外链资源/);
  assert.throws(() => run(doc, 'insert_image', { assetId: 'no-such-asset' }), /未找到引用资源/);
  assert.throws(() => run(doc, 'insert_image', { assetId: 'pbad' }), /不允许外链资源/);
  assert.throws(() => run(doc, 'insert_image', { assetId: 'assets/p1.png', props: { src: 'x' } }), /不允许传入 src/);
  assert.throws(() => run(doc, 'insert_image', { assetId: 'assets/p1.png', props: { w: 999 } }), /不能大于/);

  const added = run(doc, 'insert_image', { assetId: 'assets/p1.png' });
  const newBlock = added.doc.blocks.at(-1);
  assert.equal(newBlock.id, added.result.id);
  assert.equal(newBlock.key, 'assets/p1.png');
  assert.equal(Object.hasOwn(newBlock, 'src'), false);
  assert.ok(diffDocuments(doc, added.doc).some(e => e.id === newBlock.id));

  const srcAdded = run(doc, 'insert_image', { assetId: 'p4', groupId: g2.id, index: 0 });
  const srcItem = srcAdded.doc.blocks.find(b => b.id === g2.id).items[0];
  assert.equal(srcItem.id, srcAdded.result.id);
  assert.equal(srcItem.src, 'assets/p4.png');
  assert.equal(Object.hasOwn(srcItem, 'key'), false);
  assert.equal(galleryIds(srcAdded.doc, g2.id).length, 2);

  const keyAdded = run(doc, 'insert_image', { assetId: 'assets/p1.png', groupId: g2.id, index: 1 });
  const keyItem = keyAdded.doc.blocks.find(b => b.id === g2.id).items[1];
  assert.equal(keyItem.id, keyAdded.result.id);
  assert.deepEqual([keyItem.page,keyItem.pdf,keyItem.text,keyItem.natW],[1,'private-pdf','private-ocr',728]);
  assert.doesNotMatch(JSON.stringify(diffDocuments(doc,keyAdded.doc)),/private-|assets\//);
  assert.equal(keyItem.key, 'assets/p1.png');
  assert.equal(Object.hasOwn(keyItem, 'src'), false);
  assert.deepEqual(galleryIds(keyAdded.doc, g1.id), ['p1', 'p2', 'p4', 'pbad']);

  const moved = run(doc, 'move_page', { id: 'p1', groupId: g2.id, index: 1 });
  assert.deepEqual(moved.result, { id: 'p1' });
  assert.deepEqual(galleryIds(moved.doc, g1.id), ['p2', 'p4', 'pbad']);
  assert.deepEqual(galleryIds(moved.doc, g2.id), ['p3', 'p1']);
  assert.deepEqual(locate(moved.doc, 'p1'), { groupId: g2.id, index: 1 });
  assert.ok(diffDocuments(doc, moved.doc).length > 0);

  const reordered = run(doc, 'move_page', { id: 'p1', groupId: g1.id, index: 3 });
  assert.deepEqual(galleryIds(reordered.doc, g1.id), ['p2', 'p4', 'pbad', 'p1']);
  assert.throws(() => run(doc, 'move_page', { id: 'p1', groupId: g1.id, index: 4 }), /索引超出图集范围/);
  assert.throws(() => run(doc, 'move_page', { id: 'p1', groupId: pBlock.id, index: 0 }), /目标不是图集/);
  assert.throws(() => run(doc, 'move_page', { id: 'missing', groupId: g2.id, index: 0 }), /未找到页面/);
  assert.deepEqual(doc, snap);
});

test('local_edit：仅 manual，可返回新 doc 或就地修改，文档结构不合法拒绝', () => {
  const doc = mkDoc([mkP('甲')]);
  const snap = structuredClone(doc);
  const apply = d => { d.meta.title = '手动'; };
  assert.throws(() => run(doc, 'local_edit', { apply }), /local_edit 仅限 manual 来源/);
  assert.throws(() => run(doc, 'local_edit', { apply }, { source: 'agent' }), /local_edit 仅限 manual 来源/);
  const out = run(doc, 'local_edit', { apply }, { source: 'manual' });
  assert.equal(out.doc.meta.title, '手动');
  assert.deepEqual(out.result, {});
  assert.deepEqual(doc, snap);
  const replaced = run(doc, 'local_edit', {
    apply: d => ({ ...structuredClone(d), meta: { ...d.meta, title: '替换' } }),
  }, { source: 'manual' }).doc;
  assert.equal(replaced.meta.title, '替换');
  const bad = [
    { apply: d => { d.blocks = 'bad'; } },
    { apply: d => ({ ...d, meta: null }) },
    { apply: d => ({ ...d, blocks: [...d.blocks, { ...d.blocks[0], id: d.blocks[0].id }] }) },
    { apply: d => ({ ...d, blocks: [{ id: 'x', type: 'no_such_type' }] }) },
    { apply: 'not-a-function' },
    { apply, extra: 1 },
    {},
  ];
  for (const args of bad) assert.throws(() => run(doc, 'local_edit', args, { source: 'manual' }));
  assert.deepEqual(doc, snap);
});

test('diffDocuments：增删、移动、多项 meta 分别显示、样式与 base64', () => {
  const a = mkP('甲'), b = mkP('乙'), c = mkP('丙');
  const doc = mkDoc([a, b, c]);
  const check = diff => {
    for (const e of diff) {
      assert.ok(e && typeof e.id === 'string' && typeof e.label === 'string');
      assert.equal(typeof e.before, 'string');
      assert.equal(typeof e.after, 'string');
    }
    return diff;
  };
  assert.deepEqual(diffDocuments(doc, structuredClone(doc)), []);

  const ins = run(doc, 'insert_block', { type: 'p', props: { text: '新增' } }).doc;
  const newId = ins.blocks.find(x => !doc.blocks.some(y => y.id === x.id)).id;
  const dIns = check(diffDocuments(doc, ins));
  assert.equal(dIns.length, 1);
  assert.equal(dIns[0].id, newId);
  assert.equal(dIns[0].label, '新增');
  assert.equal(dIns[0].before, '');
  assert.ok(dIns[0].after.includes('新增'));

  const dDel = check(diffDocuments(doc, run(doc, 'delete_block', { id: b.id }).doc));
  assert.equal(dDel.length, 1);
  assert.equal(dDel[0].id, b.id);
  assert.equal(dDel[0].label, '乙');
  assert.ok(dDel[0].before.includes('乙'));
  assert.equal(dDel[0].after, '');

  const dMove = check(diffDocuments(doc, run(doc, 'move_block', { id: a.id, index: 2 }).doc));
  assert.equal(dMove.length, 3);
  const moveA = dMove.find(e => e.id === a.id);
  assert.equal(moveA.before, '第1位');
  assert.equal(moveA.after, '第3位');

  const dMeta = check(diffDocuments(doc, run(doc, 'update_meta', { title: '新标题', author: '新作者' }).doc));
  assert.equal(dMeta.length, 2);
  assert.deepEqual(dMeta.map(e => e.id), ['meta:title', 'meta:author']);
  assert.deepEqual(dMeta.map(e => e.label), ['标题', '作者']);
  assert.deepEqual(dMeta.map(e => [e.before, e.after]), [['旧标题', '新标题'], ['旧作者', '新作者']]);

  const dHidden = check(diffDocuments(doc, run(doc, 'update_block', { id: c.id, props: { hidden: true } }).doc));
  assert.equal(dHidden.length, 1);
  assert.equal(dHidden[0].id, c.id);
  assert.ok(dHidden[0].before.includes('丙'));
  assert.ok(dHidden[0].after.includes('已隐藏'));

  const dAlign = check(diffDocuments(doc, run(doc, 'update_block', { id: c.id, props: { align: 'center' } }).doc));
  assert.equal(dAlign.length, 1);
  assert.ok(dAlign[0].before.includes('align=left'));
  assert.ok(dAlign[0].after.includes('align=center'));

  const g = mk('gallery');
  g.caption = '旧图注';
  g.items = [{ id: 'gi1', src: 'data:image/png;base64,' + 'A'.repeat(120) }];
  const docG = mkDoc([g]);
  const dG = check(diffDocuments(docG, run(docG, 'update_block', { id: g.id, props: { caption: '新图注' } }).doc));
  assert.equal(dG.length, 1);
  assert.equal(dG[0].id, g.id);
  assert.ok(dG[0].after.includes('新图注'));
  assert.ok(dG[0].before.includes('旧图注'));
  assert.equal(JSON.stringify(dG).includes('AAAA'), false);
});

test('回归：空白自由稿 [header,p,footer] 下 batch_edit 越界回滚并提示 [1..2]，省略或 index=2 成功', () => {
  const h = mk('header'), p = mkP('正文'), f = mk('footer');
  const doc = mkDoc([h, p, f]);
  const snap = structuredClone(doc);
  for (const idx of [0, 3]) {
    assert.throws(() => run(doc, 'batch_edit', {
      edits: [
        { name: 'update_meta', args: { title: '不应生效' } },
        { name: 'insert_block', args: { type: 'p', props: { text: '越界' }, index: idx } },
      ],
    }), err => /索引超出正文区域/.test(err.message) && err.message.includes('[1..2]'));
    assert.deepEqual(doc, snap);
  }
  const omitted = run(doc, 'batch_edit', {
    edits: [
      { name: 'update_meta', args: { title: '生效' } },
      { name: 'insert_block', args: { type: 'p', props: { text: '页脚前' } } },
    ],
  });
  assert.equal(omitted.doc.meta.title, '生效');
  assert.deepEqual(omitted.doc.blocks.map(x => x.id), [h.id, p.id, omitted.result.results[1].id, f.id]);
  assert.equal(omitted.doc.blocks[2].text, '页脚前');
  assert.equal(omitted.doc.blocks.at(-1).id, f.id);
  const atTwo = run(doc, 'batch_edit', {
    edits: [{ name: 'insert_block', args: { type: 'p', props: { text: '索引2' }, index: 2 } }],
  });
  assert.deepEqual(atTwo.doc.blocks.map(x => x.id), [h.id, p.id, atTwo.result.results[0].id, f.id]);
  assert.equal(atTwo.doc.blocks[2].text, '索引2');
  assert.equal(atTwo.doc.blocks.at(-1).id, f.id);
  assert.deepEqual(doc, snap);
});

test('长前言在结尾的修改仍能在侧栏 Diff 对比',()=>{
  const intro=mk('preface')
  intro.body='前言'.repeat(320)+'旧结尾'
  const doc=mkDoc([intro])
  const next=run(doc,'update_block',{id:intro.id,props:{body:intro.body.replace('旧','新')}})
  const [diff]=diffDocuments(doc,next.doc)
  assert.match(diff.before,/旧结尾/)
  assert.match(diff.after,/新结尾/)
})

test('edit_text_range：省略 field 时按块类型推断默认字段，仍拒绝非法字段',()=>{
  const p=mkP('旧内容');
  const callout=mk('callout'); callout.body='提示正文';
  const intro=mk('preface'); intro.body='前言正文';
  const list=mk('list'); list.items=['第一项','第二项'];
  const gallery=mk('gallery');
  const quote=mk('quote'); quote.body='引用正文'; quote.source='引用来源';
  const doc=mkDoc([p,callout,intro,list,gallery,quote]);
  const snap=structuredClone(doc);

  const rp=run(doc,'edit_text_range',{id:p.id,find:'旧内容',replace:'新内容'});
  assert.equal(rp.result.field,'text');
  assert.match(rp.doc.blocks[0].text,/新内容/);

  const rc=run(doc,'edit_text_range',{id:callout.id,find:'提示正文',replace:'提示更新'});
  assert.equal(rc.result.field,'body');
  assert.match(rc.doc.blocks[1].body,/提示更新/);

  const ri=run(doc,'edit_text_range',{id:intro.id,find:'前言正文',replace:'前言更新'});
  assert.equal(ri.result.field,'body');
  assert.match(ri.doc.blocks[2].body,/前言更新/);

  const rl=run(doc,'edit_text_range',{id:list.id,itemIndex:1,find:'第二项',replace:'改后项'});
  assert.equal(rl.result.field,'items');
  assert.equal(rl.result.itemIndex,1);
  assert.match(rl.doc.blocks[3].items[1],/改后项/);

  const rq=run(doc,'edit_text_range',{id:quote.id,find:'引用正文',replace:'引用更新'});
  assert.equal(rq.result.field,'body');
  assert.match(rq.doc.blocks[5].body,/引用更新/);
  assert.equal(rq.doc.blocks[5].source,'引用来源');
  const toolsSrc=readFileSync(new URL('../admin/tools.js',import.meta.url),'utf8');
  assert.match(toolsSrc,/p\/h1\/h2\/h3→text，quote→body，callout\/preface→body/);

  assert.throws(()=>run(doc,'edit_text_range',{id:p.id,field:'bogus',find:'旧内容',replace:'x'}),/不支持富文本编辑|field 无效/);
  assert.throws(()=>run(doc,'edit_text_range',{id:gallery.id,find:'旧内容',replace:'x'}),/field 无效/);
  assert.deepEqual(doc,snap);
});

test('set_rich_runs：遵守组件 schema 的字段与列表项长度上限',()=>{
  const heading=mk('h1'); heading.text='旧标题';
  const list=mk('list'); list.items=['旧项'];
  const doc=mkDoc([heading,list]);
  const snap=structuredClone(doc);
  assert.throws(()=>run(doc,'update_block',{id:heading.id,props:{text:'题'.repeat(601)}}),/600/);
  assert.throws(()=>run(doc,'set_rich_runs',{id:heading.id,field:'text',runs:[{text:'题'.repeat(601)}]}),/600/);
  assert.throws(()=>run(doc,'set_rich_runs',{id:list.id,field:'items',itemIndex:0,runs:[{text:'项'.repeat(5001)}]}),/5000/);
  const ok=run(doc,'set_rich_runs',{id:heading.id,field:'text',runs:[{text:'题'.repeat(600)}]});
  assert.equal(ok.doc.blocks[0].text,'题'.repeat(600));
  assert.deepEqual(doc,snap);
});

test('edit_text_range：find 未命中返回纯文本前 80 字预览与自描述提示，原稿不变',()=>{
  const long='长文本'.repeat(30)+'目标';
  const p=mkP(long);
  const doc=mkDoc([p]);
  const snap=structuredClone(doc);
  let err;
  try{
    run(doc,'edit_text_range',{id:p.id,find:'不存在的片段',replace:'x'});
  }catch(e){err=e;}
  assert.ok(err instanceof Error);
  assert.match(err.message,/未找到/);
  assert.match(err.message,/预览/);
  assert.match(err.message,/find 按纯文本匹配，不含富文本标记；整段改写可用 update_block/);
  const m=/预览：“([^”]*)”/.exec(err.message);
  assert.ok(m);
  assert.ok(m[1].length<=81);
  assert.ok(m[1].includes('长文本'));
  assert.ok(m[1].includes('长文本'.repeat(26)));
  assert.equal(m[1].endsWith('…'),true);
  assert.deepEqual(doc,snap);
});

test('回归：findBlockIndex 报未找到模块时附带当前有效 ID 摘要（最多 12 个）',()=>{
  const h=mk('header');h.id='b1';
  const p1=mkP('甲');p1.id='b2';
  const p2=mkP('乙');p2.id='b3';
  const f=mk('footer');f.id='b4';
  const doc=mkDoc([h,p1,p2,f]);
  let err;
  try{run(doc,'update_block',{id:'old-id',props:{hidden:true}});}catch(e){err=e;}
  assert.ok(err instanceof Error);
  assert.match(err.message,/未找到模块: old-id/);
  assert.ok(err.message.includes('当前有效 ID：'));
  assert.ok(err.message.includes('b1(header)'));
  assert.ok(err.message.includes('b2(p)'));
  assert.ok(err.message.includes('b4(footer)'));

  const many=[];
  const mh=mk('header');mh.id='b1';many.push(mh);
  for(let i=2;i<=16;i++){const b=mkP('段'+i);b.id='b'+i;many.push(b);}
  const mt=mk('footer');mt.id='b17';many.push(mt);
  const docMany=mkDoc(many);
  let msg='';
  try{run(docMany,'delete_block',{id:'nope'});}catch(e){msg=e.message;}
  assert.match(msg,/未找到模块: nope/);
  assert.ok(msg.includes('b1(header)'));
  assert.ok(msg.includes('b12(p)'));
  assert.equal(msg.includes('b13('),false);
  assert.equal(msg.includes('b17('),false);
});

test('回归：deleteBlock 模板 role 提示 hidden:true 与 convert_to_article 替代方案',()=>{
  const h=mk('header'),roled=mkP('模板段'),f=mk('footer');
  roled.id='r1';roled.role='choice';
  const doc=mkDoc([h,roled,f]);
  let err;
  try{run(doc,'delete_block',{id:'r1'});}catch(e){err=e;}
  assert.ok(err instanceof Error);
  assert.match(err.message,/模板 role 模块不可删除/);
  assert.ok(err.message.includes('update_block'));
  assert.ok(err.message.includes('hidden:true'));
  assert.ok(err.message.includes('convert_to_article'));
});

test('set_download_links 原子写入全部下载项、同步主链接并彻底清空',()=>{
  const doc=mkDoc([mkP('正文')]),snapshot=structuredClone(doc)
  const links=[
    {name:'试题',url:'https://example.org/s/a',code:'ab12',term:0,createdAt:123,files:[{name:'a.pdf',size:10,fileId:'f1'}]},
    {name:'答案',url:'https://example.org/s/b',code:'',term:0,files:[{name:'b.pdf',size:20,fileId:'f2'}]},
  ]
  const first=run(doc,'set_download_links',{links})
  assert.equal(first.doc.links.length,2)
  assert.equal(first.doc.link,'https://example.org/s/a')
  assert.equal(first.doc.code,'ab12')
  assert(first.doc.blocks.some(b=>b.role==='download'&&!b.hidden))
  assert.deepEqual(doc,snapshot)
  const cleared=run(first.doc,'set_download_links',{links:[]})
  assert.deepEqual(cleared.doc.links,[])
  assert.equal(cleared.doc.link,'')
  assert.equal(cleared.doc.code,'')
  assert.throws(()=>run(doc,'set_download_links',{links:[{name:'坏',url:'https://u:p@example.org/a',files:[{fileId:'f'}]}]}),/HTTPS/)
  assert.throws(()=>run(doc,'set_download_links',{links:[{name:'坏',url:'https://example.org/a',files:[{name:'a.pdf'}]}]}),/fileId/)
});
