import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  parseRichRuns, serializeRichRuns, richToMarkup, markupToRich, markupToHtml,
  richToPlain, hasRichStyle, patchRichHtml, validateRichRuns, chemToRuns
} from '../admin/richtext.js';

const modelSrc = readFileSync(new URL('../../公众号编辑器/js/20-model.js', import.meta.url), 'utf8');
let seq = 0;
const uid = (prefix = 'u') => `${prefix}${++seq}`;
const esc = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const sandbox = { uid, esc };
vm.createContext(sandbox);
vm.runInContext(modelSrc + '\n;globalThis.__model={defs:BLOCK_DEFS,block:newBlock};', sandbox);
globalThis.BLOCK_DEFS = sandbox.__model.defs;
globalThis.uid = uid;
globalThis.newBlock = sandbox.__model.block;
globalThis.esc = esc;

const { transact, diffDocuments, mergeSelectedChanges, revertSelectedChanges } = await import('../admin/commands.js');

const run = (doc, name, args) => transact(doc, name, args, {
  version: 1, expectedVersion: 1, canWrite: true, source: 'agent'
});

test('富文本往返保真：加粗、斜体、下划线、颜色、上下标、换行与实体无损转换', () => {
  const sample = '用 <span style="color:#006456"><strong>Ce<sup>4+</sup></strong></span> 滴定 <u>Fe<sup>2+</sup></u>（1 mol/L H<sub>2</sub>SO<sub>4</sub>）<br>当 0 &lt; pH &lt; 7 时，<em>酸性</em>增强。';
  const runs = parseRichRuns(sample);
  assert.equal(hasRichStyle(sample), true);
  const serialized = serializeRichRuns(runs);
  assert.deepEqual(parseRichRuns(serialized), runs);

  const markup = richToMarkup(sample);
  assert.match(markup, /\[color=#006456\]\*\*Ce\^\{4\+\}\*\*\[\/color\]/);
  assert.match(markup, /\[u\]Fe\^\{2\+\}\[\/u\]/);
  assert.match(markup, /H_\{2\}SO_\{4\}/);
  assert.match(markup, /0 < pH < 7/);
  assert.match(markup, /\*酸性\*/);

  const roundTripped = markupToRich(markup);
  assert.deepEqual(parseRichRuns(roundTripped), runs);
});

test('化学式 \\ce{} 与方程式解析：上下标、电荷、可逆号、结晶水与外层样式保留', () => {
  const eq = '\\ce{Cr2O7^{2-} + 6Fe^{2+} + 14H+ -> 2Cr^{3+} + 6Fe^{3+} + 7H2O}';
  const html = markupToRich(eq);
  assert.match(html, /Cr<sub>2<\/sub>O<sub>7<\/sub><sup>2-<\/sup>/);
  assert.match(html, /6Fe<sup>2\+<\/sup>/);
  assert.match(html, /14H<sup>\+<\/sup>/);
  assert.match(html, /→/);
  assert.match(html, /7H<sub>2<\/sub>O/);

  const rev = markupToRich('\\ce{CH3COOH <=> CH3COO- + H+}');
  assert.match(rev, /CH<sub>3<\/sub>COOH ⇌ CH<sub>3<\/sub>COO<sup>-<\/sup> \+ H<sup>\+<\/sup>/);

  const hydrate = markupToRich('**[color=#006456]\\ce{CuSO4·5H2O}[/color]**');
  assert.match(hydrate, /color:#006456/);
  assert.match(hydrate, /<strong>/);
  assert.match(hydrate, /CuSO<sub>4<\/sub>·5H<sub>2<\/sub>O/);

  // 常规算术与区间不误判
  assert.equal(markupToRich('pH = 3~5，2 * 3 = 6，1 < 2'), 'pH = 3~5，2 * 3 = 6，1 &lt; 2');
  assert.ok(chemToRuns('Ca(OH)2').some(r => r.text === '2' && r.sub));
});

test('$...$ 内嵌套 \\ce{...}：不泄露原始命令与比较符，保留上下标、可逆号与样式', () => {
  const ammonia = markupToHtml('$\\ce{N2 + 3H2 <=> 2NH3}$');
  assert.ok(!ammonia.includes('\\ce{'));
  assert.ok(!ammonia.includes('&lt;=&gt;'));
  assert.match(ammonia, /^N<sub>2<\/sub> \+ 3H<sub>2<\/sub> ⇌ 2NH<sub>3<\/sub>$/);

  const thermo = markupToHtml('$\\ce{2NO2(g) <=> N2O4(g)}\\ \\Delta H < 0$');
  assert.ok(!thermo.includes('\\ce{'));
  assert.ok(!thermo.includes('\\'));
  assert.ok(!thermo.includes('&lt;=&gt;'));
  assert.match(thermo, /2NO<sub>2<\/sub>\(g\) ⇌ N<sub>2<\/sub>O<sub>4<\/sub>\(g\)/);
  assert.match(thermo, /Δ H &lt; 0/);

  const multi = markupToHtml('$\\ce{N2 + 3H2 <=> 2NH3}$ 与 $\\ce{2NO2(g) <=> N2O4(g)}\\ \\Delta H < 0$');
  assert.ok(!multi.includes('\\ce{'));
  assert.ok(!multi.includes('\\'));
  assert.match(multi, /N<sub>2<\/sub> \+ 3H<sub>2<\/sub> ⇌ 2NH<sub>3<\/sub> 与 2NO<sub>2<\/sub>\(g\) ⇌ N<sub>2<\/sub>O<sub>4<\/sub>\(g\)/);

  const nested = markupToHtml('$\\ce{Fe^{2+}} + \\ce{SO4^{2-}}$');
  assert.ok(!nested.includes('\\ce{'));
  assert.match(nested, /Fe<sup>2\+<\/sup>/);
  assert.match(nested, /SO<sub>4<\/sub><sup>2-<\/sup>/);

  const styled = markupToRich('[color=#006456]$\\ce{Fe^{2+}}$[/color]');
  assert.match(styled, /<span style="color:#006456">Fe<sup>2\+<\/sup><\/span>/);

  // 原有独立 \ce{} 与普通 $...$ 数学解析保持兼容
  assert.match(markupToHtml('$\\Delta H < 0$'), /Δ H &lt; 0/);
  assert.match(markupToHtml('\\ce{Fe^{2+}}'), /Fe<sup>2\+<\/sup>/);

  // 第三阶段回归：双重转义 \\ce{}、箭号条件 ->[Cu][\Delta]、嵌套 \frac{\ce{...}}{\ce{...}}
  const doubleEsc = markupToHtml('方程式为 \\\\ce{2CH3CH2OH + O2 ->[Cu][\\\\Delta] 2CH3CHO + 2H2O}。');
  assert.doesNotMatch(doubleEsc, /\\ce\{|\\Delta/);
  assert.match(doubleEsc, /2CH<sub>3<\/sub>CH<sub>2<\/sub>OH/);
  assert.match(doubleEsc, /→\(Cu, Δ\)/);

  const nestedFrac = markupToHtml('$K = \\frac{\\ce{c(NH3)^2}}{\\ce{c(N2) c(H2)^3}}$');
  assert.doesNotMatch(nestedFrac, /\\frac|\\ce\{/);
  assert.match(nestedFrac, /NH<sub>3<\/sub>/);
  assert.match(nestedFrac, /N<sub>2<\/sub>/);
  assert.match(nestedFrac, /H<sub>2<\/sub>/);
});

test('局部范围编辑 patchRichHtml 与 edit_text_range：修改局部文字或样式，完整保留其余格式', () => {
  const original = '<strong>重点：</strong>以 <span style="color:#006456">0.10 mol/L Ce<sup>4+</sup></span> 滴定硫酸铜溶液，注意终点颜色。';
  // 仅替换“硫酸铜”为“硫酸亚铁”，其余加粗、颜色、上标应纹丝不动
  const p1 = patchRichHtml(original, { find: '硫酸铜', replace: '硫酸亚铁' });
  assert.equal(p1.matchedCount, 1);
  assert.match(p1.html, /^<strong>重点：<\/strong>以 <span style="color:#006456">0\.10 mol\/L Ce<sup>4\+<\/sup><\/span> 滴定硫酸亚铁溶液/);

  // 仅对“终点颜色”加粗并标红，不改动任何文字和其他区域
  const p2 = patchRichHtml(p1.html, { find: '终点颜色', style: { bold: true, color: '#a61b14' } });
  assert.equal(richToPlain(p2.html), richToPlain(p1.html));
  assert.match(p2.html, /<span style="color:#a61b14"><strong>终点颜色<\/strong><\/span>/);
  assert.match(p2.html, /<span style="color:#006456">0\.10 mol\/L Ce<sup>4\+<\/sup><\/span>/);

  // 通过 commands.js transact 执行 edit_text_range 与 set_rich_runs
  const blockP = structuredClone(globalThis.newBlock('p'));
  blockP.text = original;
  const blockList = structuredClone(globalThis.newBlock('list'));
  blockList.items = ['第一项含 <strong>Fe<sup>2+</sup></strong>', '第二项待补充'];
  const doc = { meta: { title: '测试', author: '钱塘化韵', digest: '' }, blocks: [blockP, blockList], pdfs: [] };

  const r1 = run(doc, 'edit_text_range', {
    id: blockP.id, field: 'text', find: '硫酸铜', replace: '\\ce{FeSO4}'
  });
  assert.match(r1.doc.blocks[0].text, /<strong>重点：<\/strong>/);
  assert.match(r1.doc.blocks[0].text, /FeSO<sub>4<\/sub>/);

  // 仅修改样式时 diffDocuments 应能呈现标记前后差异
  const rStyle = run(r1.doc, 'edit_text_range', {
    id: blockP.id, field: 'text', find: '注意', style: { underline: true }
  });
  const [styleDiff] = diffDocuments(r1.doc, rStyle.doc);
  assert.ok(styleDiff && styleDiff.before !== styleDiff.after);
  assert.match(styleDiff.after, /\[u\]注意\[\/u\]/);

  // list 项局部编辑
  const rList = run(doc, 'edit_text_range', {
    id: blockList.id, field: 'items', itemIndex: 0, find: '第一项', replace: '步骤一'
  });
  assert.match(rList.doc.blocks[1].items[0], /^步骤一含 <strong>Fe<sup>2\+<\/sup><\/strong>$/);

  // set_rich_runs 直接写入结构化片段
  const rRuns = run(doc, 'set_rich_runs', {
    id: blockP.id, field: 'text',
    runs: [
      { text: '结论：', bold: true, color: '#007e6c' },
      { text: 'H' }, { text: '2', sub: true }, { text: 'O' },
      { br: true },
      { text: '第二行', italic: true }
    ]
  });
  assert.equal(rRuns.result.runCount, 6);
  assert.equal(rRuns.doc.blocks[0].text, '<span style="color:#007e6c"><strong>结论：</strong></span>H<sub>2</sub>O<br><em>第二行</em>');

  // 严禁原始 HTML 注入
  assert.throws(() => run(doc, 'edit_text_range', { id: blockP.id, field: 'text', find: '注意', replace: '<script>x</script>' }), /HTML/);
  assert.throws(() => validateRichRuns([{ text: '<b>hack</b>' }]), /HTML/);
  assert.throws(() => validateRichRuns([{ text: 'x', color: 'red' }]), /十六进制/);

  // 表格单元格安全富文本编译与 XSS 拦截回归（Discovery Loop #3）
  const tblDoc = { meta: { title: '对比', author: '钱塘化韵', digest: '' }, blocks: [structuredClone(globalThis.newBlock('header')), structuredClone(globalThis.newBlock('footer'))], pdfs: [] };
  const tIns = run(tblDoc, 'insert_block', {
    type: 'table',
    props: { head: true, rows: [['**项目**', '化学式'], ['电极反应', '\\ce{Zn - 2e- -> Zn^{2+}}，生成 H_{2}O']] }
  });
  const savedRows = tIns.doc.blocks[1].rows;
  assert.match(savedRows[0][0], /<strong>项目<\/strong>/);
  assert.match(savedRows[1][1], /Zn<sup>2\+<\/sup>/);
  assert.match(savedRows[1][1], /H<sub>2<\/sub>O/);
  assert.doesNotMatch(savedRows[1][1], /\\ce\{|_\{|\^\{/);
  assert.throws(() => run(tblDoc, 'insert_block', { type: 'table', props: { rows: [['<script>alert(1)</script>']] } }), /HTML/);
});

test('局部采纳与局部撤销：审阅模式勾选合入，及事后单块撤回不破坏其他手工修改', () => {
  const a = structuredClone(globalThis.newBlock('p')); a.text = '原段A';
  const b = structuredClone(globalThis.newBlock('p')); b.text = '原段B';
  const base = { meta: { title: '旧标题', author: '钱塘化韵', digest: '' }, blocks: [a, b], pdfs: [] };

  const staged = run(base, 'batch_edit', {
    edits: [
      { name: 'update_meta', args: { title: '新标题' } },
      { name: 'update_block', args: { id: a.id, props: { text: '改段A' } } },
      { name: 'update_block', args: { id: b.id, props: { text: '改段B' } } }
    ]
  }).doc;

  // 仅采纳 meta:title 与块 A，拒绝块 B
  const partial = mergeSelectedChanges(base, staged, ['meta:title', a.id]);
  assert.equal(partial.meta.title, '新标题');
  assert.equal(partial.blocks[0].text, '改段A');
  assert.equal(partial.blocks[1].text, '原段B');

  // 全部应用后，用户手工编辑了块 B，此时仅撤回块 A 应保留用户对块 B 的手工改动
  const afterManual = structuredClone(staged);
  afterManual.blocks[1].text = '用户手工修改B';
  const revertedA = revertSelectedChanges(afterManual, base, [a.id]);
  assert.equal(revertedA.blocks[0].text, '原段A');
  assert.equal(revertedA.blocks[1].text, '用户手工修改B');
  assert.equal(revertedA.meta.title, '新标题');
});

test('局部采纳重排：只应用勾选块移动，不带入未勾选块移动或字段改动', () => {
  const ids = ['A', 'B', 'C', 'D'];
  const blocks = ids.map(id => {
    const b = structuredClone(globalThis.newBlock('p'));
    b.id = id;
    b.text = '原段' + id;
    return b;
  });
  const [a] = blocks;
  const base = { meta: { title: '旧标题', author: '钱塘化韵', digest: '' }, blocks, pdfs: [], link: 'https://pan.example/old', code: 'old' };
  const staged = structuredClone(base);
  staged.blocks = [staged.blocks[1], staged.blocks[0], staged.blocks[3], staged.blocks[2]];
  staged.blocks[0].text = '未勾选改段B';
  staged.blocks[1].text = '勾选改段A';
  staged.meta.title = '新标题';
  staged.link = 'https://pan.example/new';
  staged.code = 'new';

  const partial = mergeSelectedChanges(base, staged, [a.id, 'meta:title']);
  assert.deepEqual(partial.blocks.map(x => x.id), ['B', 'A', 'C', 'D']);
  assert.deepEqual(partial.blocks.map(x => x.text), ['原段B', '勾选改段A', '原段C', '原段D']);
  assert.equal(partial.meta.title, '新标题');
  assert.equal(partial.link, base.link);
  assert.equal(partial.code, base.code);
});
