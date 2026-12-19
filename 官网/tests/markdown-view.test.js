import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../admin/markdown-view.js';

test('渲染 Markdown 标题、列表、表格、代码块、化学式与数学公式', () => {
  const md = [
    '### 滴定反应',
    '反应式：\\ce{Cr2O7^{2-} + 6Fe^{2+} + 14H+ -> 2Cr^{3+} + 6Fe^{3+} + 7H2O}',
    '',
    '电势公式：$E = E^{\\circ} + \\frac{0.059}{n}$',
    '',
    '| 指示剂 | 变色电势 |',
    '| --- | ---: |',
    '| 二苯胺磺酸钠 | 0.85 V |',
    '',
    '```js',
    'const x = 1 < 2;',
    '```'
  ].join('\n');

  const html = renderMarkdown(md);
  assert.match(html, /<h5 class="ag-md-h">滴定反应<\/h5>/);
  assert.match(html, /<span class="ag-chem">Cr<sub>2<\/sub>O<sub>7<\/sub><sup>2-<\/sup>/);
  assert.match(html, /<span class="ag-math">E = E/);
  assert.match(html, /<table><thead>/);
  assert.match(html, /ag-copy-btn/);
  assert.match(html, /const x = 1 &lt; 2;/);
});

test('严格防 XSS：拒绝脚本标签、事件属性与 javascript 链接，兼容流式未闭合代码块', () => {
  const hostile = '<script>alert(1)</script> <img src=x onerror=alert(2)> [点我](javascript:alert(3))';
  const html = renderMarkdown(hostile);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<img/i);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.match(html, /&lt;script&gt;/);

  const streaming = '```python\nprint("hi")';
  const sHtml = renderMarkdown(streaming);
  assert.match(sHtml, /<pre><code>print\(&quot;hi&quot;\)<\/code><\/pre>/);
});
