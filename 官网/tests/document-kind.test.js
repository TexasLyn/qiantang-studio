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
const { defs, block: newBlock } = sandbox.__model;
const block = (type,fields) => Object.assign(structuredClone(newBlock(type)),fields);

globalThis.BLOCK_DEFS = defs;
globalThis.uid = uid;
globalThis.newBlock = block;
globalThis.esc = esc;

const { transact, diffDocuments, mergeSelectedChanges } = await import('../admin/commands.js');
const { evaluatePermission, createPermissionGateway } = await import('../admin/permissions.js');

const choose = (found, label) => {
  if (!found) throw new Error('测试素材缺少组件: ' + label);
  return found;
};

// 与 model.fresh(true) 一致的默认试卷模板，仅使用显式字段，避免依赖渲染层。
const examTemplate = () => {
  const header = block('header', { column: '试卷分享', tide: false });
  const intro = block('preface', { role: 'intro', title: '', body: '' });
  const analysis = block('h1', { role: 'analysis', text: '试题简析' });
  const choice = block('p', { role: 'choice', text: '' });
  const written = block('p', { role: 'written', text: '' });
  const answers = block('gallery', { role: 'answers', sortByName: false });
  answers.items = [];
  const questions = block('gallery', { role: 'questions', sortByName: false });
  questions.items = [];
  const download = block('downloads', { role: 'download' });

  const footer = block('footer', {
    intro: '钱塘化韵（Qiantang Chem）是一个浙江省高中选考化学教学与备考资料项目。',
    showQr: false,
  });
  const doc = {
    meta: { title: '化学试卷', author: '', digest: '' },
    exam: true,
    pdfs: [],
    link: '',
    code: '',
    settings: { fontFidelity: true },
    blocks: [header, intro, analysis, choice, written, answers, questions, download, footer],
  };
  return {
    doc,
    ids: {
      header: header.id, intro: intro.id, analysis: analysis.id, choice: choice.id,
      written: written.id, answers: answers.id, questions: questions.id,
      download: download.id, footer: footer.id,
    },
  };
};

const run = (doc, name, args, opts = {}) => transact(doc, name, args, {
  version: 3, expectedVersion: 3, canWrite: true, ...opts,
});
const bodyText = blocks => blocks
  .map(b => [b.text, b.body].filter(v => typeof v === 'string').join(' '))
  .join('\n');

test('空试卷模板：convert_to_article({}) 原子转为自由图文，清空默认简析与模板位', () => {
  const { doc, ids } = examTemplate();
  const snap = structuredClone(doc);
  const { doc: out } = run(doc, 'convert_to_article', {});
  assert.notEqual(out, doc);
  assert.deepEqual(doc, snap, '事务不得修改原稿');
  assert.equal(out.exam, false);
  assert.deepEqual(out.blocks.map(b => b.type), ['header', 'footer']);
  assert.equal(out.blocks[0].id, ids.header);
  assert.equal(out.blocks.at(-1).id, ids.footer);
  assert.equal(out.blocks.at(-1).intro, doc.blocks.at(-1).intro);
  assert.deepEqual(out.blocks.map(b => b.id).filter(id => id === ids.analysis || id === ids.download || id === ids.answers || id === ids.questions || id === ids.choice || id === ids.written || id === ids.intro), []);
  assert.equal(JSON.stringify(out.blocks).includes('试题简析'), false);
  assert.equal(out.blocks.some(b => b.type === 'downloads' || b.type === 'gallery'), false);
  assert.equal(out.blocks.some(b => Object.hasOwn(b, 'role')), false);
  assert.equal(out.pdfs.length, 0);
  assert.ok(!out.link && !out.code);
});

test('已有文本：保留全部非空正文与品牌首尾，不保留 role/downloads 和空模板位', () => {
  const { doc, ids } = examTemplate();
  const texts = {
    intro: '本卷考查化学反应原理，请认真作答。',
    choice: '第1题：下列物质属于电解质的是',
    written: '第2题：写出该反应的离子方程式',
  };
  choose(doc.blocks.find(b => b.id === ids.intro), 'intro').body = texts.intro;
  choose(doc.blocks.find(b => b.id === ids.choice), 'choice').text = texts.choice;
  choose(doc.blocks.find(b => b.id === ids.written), 'written').text = texts.written;
  const snap = structuredClone(doc);
  const { doc: out } = run(doc, 'convert_to_article', {});
  assert.deepEqual(doc, snap);
  assert.equal(out.exam, false);
  assert.equal(out.blocks[0].type, 'header');
  assert.equal(out.blocks[0].id, ids.header);
  assert.equal(out.blocks.at(-1).type, 'footer');
  assert.equal(out.blocks.at(-1).id, ids.footer);
  assert.equal(out.blocks.at(-1).intro, doc.blocks.at(-1).intro);
  const retained = bodyText(out.blocks);
  assert.ok(retained.includes(texts.intro));
  assert.ok(retained.includes(texts.choice));
  assert.ok(retained.includes(texts.written));
  assert.ok(retained.indexOf(texts.intro) < retained.indexOf(texts.choice));
  assert.ok(retained.indexOf(texts.choice) < retained.indexOf(texts.written));
  assert.equal(JSON.stringify(out.blocks).includes('试题简析'), false);
  const body = out.blocks.slice(1, -1);
  assert.equal(body.length, 3);
  for (const b of body) {
    assert.ok((typeof b.text === 'string' && b.text.trim()) || (typeof b.body === 'string' && b.body.trim()), '不得残留空模板位');
    assert.equal(Object.hasOwn(b, 'role'), false);
  }
  assert.ok(out.blocks.every(b => b.type !== 'downloads' && b.type !== 'gallery' && b.role === undefined));
});

test('缺失 link/code 字段的空模板同样可转换，不产生下载内容', () => {
  const { doc } = examTemplate();
  delete doc.link;
  delete doc.code;
  const out = run(doc, 'convert_to_article', {}).doc;
  assert.equal(out.exam, false);
  assert.ok(!out.link && !out.code);
  assert.deepEqual(out.blocks.map(b => b.type), ['header', 'footer']);
});

test('有资料或非模板文档：安全拒绝且不损失数据', () => {
  const cases = [
    ['已有 PDF', tpl => { tpl.pdfs = [{ key: 'assets/paper.pdf', name: '试卷.pdf' }]; }],
    ['已有下载链接', tpl => { tpl.link = 'https://example.com/resource'; }],
    ['已有提取码', tpl => { tpl.code = 'ab12'; }],
    ['下载卡有内容', (tpl, ids) => {
      choose(tpl.blocks.find(b => b.id === ids.download), 'download').items = [{ name: '答案.pdf', url: 'https://example.com/a.pdf' }];
    }],
    ['图集已有页面', (tpl, ids) => {
      choose(tpl.blocks.find(b => b.id === ids.answers), 'answers').items = [
        { id: 'page1', key: 'assets/p1.png', src: 'assets/p1.png', name: '第1页.png' },
      ];
    }],
    ['已是自由图文', tpl => { tpl.exam = false; }],
  ];
  for (const [label, mutate] of cases) {
    const { doc, ids } = examTemplate();
    mutate(doc, ids);
    const snap = structuredClone(doc);
    assert.throws(() => run(doc, 'convert_to_article', {}), `应拒绝：${label}`);
    assert.deepEqual(doc, snap, `拒绝时不得改动原稿：${label}`);
  }
});

test('权限与版本：canWrite 门控、collaborative 高风险审批、版本冲突拒绝', async () => {
  const { doc } = examTemplate();
  const snap = structuredClone(doc);

  assert.throws(() => run(doc, 'convert_to_article', {}, { canWrite: false }), /没有写入权限/);
  assert.throws(() => run(doc, 'convert_to_article', {}, { version: 2 }), /版本不一致/);
  assert.throws(() => run(doc, 'convert_to_article', {}, { expectedVersion: 2 }), /版本不一致/);
  assert.deepEqual(doc, snap);

  let seen = null;
  run(doc, 'convert_to_article', {}, {
    canWrite: (name, args, source) => { seen = [name, source]; return true; },
  });
  assert.deepEqual(seen, ['convert_to_article', 'agent']);

  const edit = { name: 'convert_to_article', args: {} };
  const decision = evaluatePermission('collaborative', [edit], doc);
  assert.equal(decision.risk.level, 'high');
  assert.equal(decision.requireMidTurnApproval, true);

  const prompts = [];
  const gateway = createPermissionGateway({
    getMode: () => 'collaborative',
    requestApproval: async payload => { prompts.push(payload); return false; },
  });
  const denied = await gateway.authorize([edit], doc);
  assert.equal(denied.approved, false);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].risk.level, 'high');

  const allowedGateway = createPermissionGateway({
    getMode: () => 'collaborative',
    requestApproval: async () => ({ approved: true }),
  });
  assert.equal((await allowedGateway.authorize([edit], doc)).approved, true);
});

test('整轮 Diff 与局部合入：仅 doc:kind 一条，mergeSelectedChanges 全有全无', () => {
  const { doc, ids } = examTemplate();
  choose(doc.blocks.find(b => b.id === ids.choice), 'choice').text = '第1题：题干';
  const snap = structuredClone(doc);
  const out = run(doc, 'convert_to_article', {}).doc;
  assert.deepEqual(doc, snap);

  const diffs = diffDocuments(doc, out);
  assert.deepEqual(diffs.map(d => d.id), ['doc:kind']);
  const [entry] = diffs;
  assert.equal(typeof entry.kind, 'string');
  assert.ok(typeof entry.label === 'string' && entry.label.length > 0);
  assert.equal(typeof entry.before, 'string');
  assert.equal(typeof entry.after, 'string');
  assert.equal(diffs.some(d => doc.blocks.some(b => b.id === d.id)), false);

  const selected = mergeSelectedChanges(doc, out, ['doc:kind']);
  assert.deepEqual(selected, out);
  assert.equal(selected.exam, false);
  assert.equal(selected.blocks.some(b => Object.hasOwn(b, 'role') || b.type === 'downloads'), false);
  assert.ok(bodyText(selected.blocks).includes('第1题：题干'));

  assert.deepEqual(mergeSelectedChanges(doc, out, new Set(['doc:kind'])), out);
  assert.deepEqual(mergeSelectedChanges(doc, out, []), doc);
  assert.deepEqual(mergeSelectedChanges(doc, out, ['doc:link']), doc);
});
