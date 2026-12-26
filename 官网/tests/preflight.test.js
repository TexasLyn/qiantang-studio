import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectDraft } from '../admin/preflight.js'
const B = (id, f = {}) => ({ id, ...f })
const G = (id, role, items, hidden = false) => B(id, { type: 'gallery', role, items, hidden })
const it = (key, pdf, page, name) => ({ key, pdf, page, name })
const codes = r => r.map(x => x.code)
const base = () => [B('an', { type: 'h1', role: 'analysis', text: '试题简析' }), B('ch', { type: 'p', role: 'choice', text: '一、选择题' }), B('wr', { type: 'p', role: 'written', text: '二、非选择题' })]
const validExam = () => ({ exam: true, meta: { title: '化学模拟卷' }, link: 'https://pan.example/s/1', code: '',
  pdfs: [{ key: 'q', name: '试题.pdf', count: 2 }, { key: 'a', name: '答案.pdf', count: 2 }],
  blocks: [...base(), G('ga', 'answers', [it('A1', 'a', 1, '1'), it('A2', 'a', 2, '2')]), G('gq', 'questions', [it('Q1', 'q', 1, '1'), it('Q2', 'q', 2, '2')])] })
const freeze = o => { if (o && typeof o === 'object') { Object.freeze(o); Object.values(o).forEach(v => freeze(v)) } return o }
test('有效试卷为零提示且无副作用', () => {
  const doc = freeze(validExam()), before = JSON.stringify(doc)
  assert.deepEqual(inspectDraft(doc), [])
  assert.equal(JSON.stringify(doc), before)
  assert.ok(Array.isArray(inspectDraft(undefined)))
})
test('合卷答案拆组不误报错序重复，两组合计覆盖', () => {
  const doc = validExam()
  doc.pdfs = [{ key: 'p1', name: '卷一.pdf', count: 4 }, { key: 'p2', name: '卷二.pdf', count: 4 }]
  doc.blocks = [...base(),
    G('a1', 'answers', [it('A1', 'p1', 3, '1'), it('A2', 'p1', 4, '2')]),
    G('a2', 'answers', [it('A3', 'p2', 3, '1'), it('A4', 'p2', 4, '2')]),
    G('q1', 'questions', [it('Q1', 'p1', 1, '1'), it('Q2', 'p1', 2, '2')]),
    G('q2', 'questions', [it('Q3', 'p2', 1, '1'), it('Q4', 'p2', 2, '2')])]
  assert.deepEqual(inspectDraft(doc), [])
})
test('自由图文列表、表格算内容，旧版缺字段仅提示缺链接', () => {
  const free = { exam: false, meta: { title: '随笔' }, link: 'https://pan.example/s/1', blocks: [B('p', { type: 'p', text: '正文' }), B('im', { type: 'image', key: 'img' }), G('g', '', [{ key: 'k', name: '图.png' }])] }
  assert.deepEqual(inspectDraft(free), [])
  const table = { exam: false, meta: { title: '表格' }, link: 'https://pan.example/s/1', blocks: [B('t', { type: 'table', rows: [['物质', '分类']] })] }
  assert.deepEqual(inspectDraft(table), [])
  const list = { exam: false, meta: { title: '列表' }, link: 'https://pan.example/s/1', blocks: [B('l', { type: 'list', items: ['一', '二'] })] }
  assert.deepEqual(inspectDraft(list), [])
  assert.deepEqual(codes(inspectDraft({ ...list, link: '' })), [])
  const old = { meta: { title: '旧卷' }, blocks: [...base().slice(0, 2),
    G('ga', 'answers', [{ key: 'a1', name: 'a.png', src: '/a' }]), G('gq', 'questions', [{ key: 'q1', name: 'q.png', src: '/q' }])] }
  assert.deepEqual(codes(inspectDraft(old)), ['link-missing'])
})
test('实际模板空稿与分组缺失提示', () => {
  const empty = inspectDraft({ meta: { title: ' ' }, blocks: [B('h', { type: 'header', hidden: true, text: 'x' })] })
  assert.deepEqual(codes(empty).sort(), ['empty-draft', 'link-missing', 'title-empty'])
  const t = empty.find(x => x.code === 'title-empty'), e = empty.find(x => x.code === 'empty-draft')
  assert.deepEqual([t.target, t.severity, e.target, e.severity], ['title', 'warn', 'pages', 'warn'])
  assert.ok(empty.every(x => !x.message.includes('仅提示') && !x.message.includes('不阻断')))
  const tpl = inspectDraft({ exam: true, meta: { title: '新试卷' }, blocks: [
    B('an', { type: 'h1', role: 'analysis', text: '试题简析' }),
    B('dl', { type: 'downloads', title: '资料下载', items: [] })] })
  assert.ok(codes(tpl).includes('empty-draft') && codes(tpl).includes('analysis-empty'))
  const noAns = validExam(); noAns.blocks = noAns.blocks.filter(b => b.id !== 'ga')
  assert.equal(inspectDraft(noAns).find(x => x.code === 'answers-missing').severity, 'warn')
  const noQ = validExam(); noQ.blocks = noQ.blocks.filter(b => b.id !== 'gq')
  const qm = inspectDraft(noQ).find(x => x.code === 'questions-missing')
  assert.deepEqual([qm.target, qm.severity], ['ch', 'warn'])
})
test('缺页按源PDF合计，区分隐藏与重复', () => {
  const doc = { meta: { title: '合卷' }, exam: true, link: 'https://pan.example/s/1', pdfs: [{ key: 'p', name: '合卷.pdf', count: 5 }],
    blocks: [...base().slice(0, 2),
      G('ans', 'answers', [it('A3', 'p', 3, 'a3'), it('A5', 'p', 5, 'a5')], true),
      G('q', 'questions', [it('Q1', 'p', 1, 'q1.png'), it('Q2', 'p', 2, 'q2.png'), it('Q2b', 'p', 2, 'q2b.png'), it('Q4', 'p', 4, 'q4.png')])] }
  const r = inspectDraft(doc)
  assert.deepEqual(codes(r).filter(c => c.startsWith('page')).sort(), ['page-duplicate', 'page-hidden', 'page-hidden'])
  const dup = r.find(x => x.code === 'page-duplicate'), hid = r.filter(x => x.code === 'page-hidden')
  assert.deepEqual([dup.target, dup.severity], ['q', 'warn'])
  assert.ok(hid.every(x => x.severity === 'info' && x.target === 'pages'))
  assert.ok(hid.some(x => x.message.includes('第 3 页')) && hid.some(x => x.message.includes('第 5 页')))
})
test('缺页与超范围按源PDF提示', () => {
  const doc = { meta: { title: '卷' }, exam: true, link: 'https://pan.example/s/1', pdfs: [{ key: 'p', name: '卷.pdf', count: 4 }, { key: 'a', name: '答.pdf', count: 1 }],
    blocks: [...base().slice(0, 2), G('ga', 'answers', [it('A1', 'a', 1, 'a.png')]), G('gq', 'questions', [it('Q1', 'p', 1, 'x.png'), it('Q4', 'p', 4, 'y.png')])] }
  const ms = inspectDraft(doc).filter(x => x.code === 'page-missing')
  assert.equal(ms.length, 2)
  assert.ok(ms.every(x => x.severity === 'warn' && x.target === 'pages' && !x.message.includes('仅提示')))
  assert.ok(ms.some(x => x.message.includes('第 2 页')) && ms.some(x => x.message.includes('第 3 页')))
  doc.blocks[3].items.push(it('Q9', 'p', 9, 'z.png'))
  assert.ok(codes(inspectDraft(doc)).includes('page-range'))
})
test('含隐藏页和原件但无网盘地址不认为纸卷缺页', () => {
  const doc = { meta: { title: '卷' }, exam: true, pdfs: [{ key: 'p', name: '卷.pdf', count: 3 }],
    blocks: [...base(), G('ga', 'answers', [it('A1', 'p', 1, 'a.png')], true),
      G('gq', 'questions', [it('Q2', 'p', 2, 'q2.png'), it('Q3', 'p', 3, 'q3.png')])] }
  const r = inspectDraft(doc)
  assert.ok(!codes(r).some(c => c.startsWith('page-missing') || c === 'page-range' || c === 'page-order'))
  assert.equal(r.filter(x => x.code === 'page-hidden').length, 1)
  assert.ok(codes(r).includes('link-missing'))
})
test('题号取可见choice正文行首，断档重复倒序且不检查written', () => {
  const numDoc = (choice, written = '') => ({ meta: { title: '卷' }, exam: true, link: 'https://pan.example/s/1', blocks: [
    B('an', { type: 'h1', role: 'analysis', text: '试题简析' }),
    B('ch', { type: 'p', role: 'choice', text: choice }),
    B('wr', { type: 'p', role: 'written', text: written }),
    G('ga', 'answers', [{ key: 'a', name: 'a.png' }]), G('gq', 'questions', [{ key: 'q', name: 'q.png' }])] })
  assert.deepEqual(inspectDraft(numDoc('1  物质分类<br>2  离子反应<br>3  有机化学')), [])
  assert.deepEqual(inspectDraft(numDoc('1. 物质分类\n2. 离子反应\n3. 有机化学')), [])
  const bad = inspectDraft(numDoc('1  物质分类<br>2  离子反应<br>2  重复<br>4．考点'))
  assert.ok(codes(bad).includes('number-duplicate') && codes(bad).includes('number-gap'))
  assert.ok(bad.find(x => x.code === 'number-gap').message.includes('2 之后为 4'))
  assert.equal(bad.find(x => x.code === 'number-duplicate').target, 'ch')
  assert.deepEqual(codes(inspectDraft(numDoc('2  离子反应<br>1  物质分类'))), ['number-order'])
  assert.deepEqual(inspectDraft(numDoc('1  物质分类<br>2  离子反应', '3  合题<br>1  分类')), [])
})
test('图片名跳号不误报，重复图提示名称或分组页次且不露内部ID', () => {
  const doc = validExam()
  doc.pdfs = []
  doc.blocks = [...doc.blocks.slice(0, 3), G('ga', 'answers', [{ key: 'a1', name: '1.png' }, { key: 'a2', name: '2.png' }]),
    G('gq', 'questions', [{ key: 'q1', name: '1.png' }, { key: 'q2', name: '4.png' }, { key: 'q3', name: '9.png' }])]
  assert.deepEqual(inspectDraft(doc), [])
  const named = { meta: { title: '卷' }, exam: true, link: 'https://pan.example/s/1', blocks: [
    B('p', { type: 'p', text: '正文' }),
    B('g1', { type: 'gallery', role: 'questions', items: [
      { key: 'k1', hash: 'h1', name: 'a.png', pdf: 'p', page: 1 }, { key: 'k2', hash: 'h1', name: 'b.png', pdf: 'p', page: 2 }] }),
    B('g2', { type: 'gallery', role: 'answers', items: [
      { key: 'k3', hash: 'h2', pdf: 'p', page: 1 }, { key: 'k4', hash: 'h2', pdf: 'p', page: 2 }] })] }
  const dups = inspectDraft(named).filter(x => x.code === 'image-duplicate')
  assert.equal(dups.length, 2)
  assert.ok(dups[0].message.includes('a.png') && dups[0].message.includes('b.png'))
  assert.ok(dups[1].message.includes('第 1 页') && dups[1].message.includes('第 2 页'))
  for (const msg of dups.map(x => x.message)) assert.ok(!/k[1-4]|h[12]|g[12]/.test(msg))
})
test('链接、口令冲突、示例链接与简析空缺', () => {
  const doc = { meta: { title: '卷' }, link: 'http://pan.example/s/1', code: 'abcd', blocks: [
    B('an', { type: 'h1', role: 'analysis', text: '试题简析' }),
    B('p1', { type: 'p', text: '提示：提取码：wxyz' }), B('p2', { type: 'p', text: '正确提取码：abcd' }),
    B('hd', { type: 'p', text: '提取码：zzzz', hidden: true }),
    B('g1', { type: 'gallery', items: [{ key: 'k1', hash: 'h1' }, { key: 'k2', hash: 'h1' }] }),
    B('g2', { type: 'gallery', items: [{ key: 'k1' }] })] }
  const r = inspectDraft(doc), one = c => r.find(x => x.code === c)
  assert.deepEqual(r.filter(x => x.code === 'code-conflict').map(x => x.target), ['p1'])
  assert.ok(one('code-conflict').message.includes('wxyz') && one('code-conflict').message.includes('abcd'))
  assert.deepEqual([one('link-protocol').target, one('link-protocol').severity], ['link', 'warn'])
  assert.deepEqual([one('analysis-empty').target, one('analysis-empty').severity], ['pages', 'info'])
  assert.deepEqual(r.filter(x => x.code === 'image-duplicate').map(x => x.target), ['g1', 'g2'])
  for (const x of r.filter(x => x.code === 'image-duplicate')) assert.ok(!/k1|k2|h1|g1|g2/.test(x.message))
  doc.link = 'https://pan.example/s/1'; doc.blocks[0].text = ''
  doc.blocks[1].role = 'choice'; doc.blocks[1].text = '1  物质分类<br>2  离子反应<br>4．考点'
  const ok = inspectDraft(doc)
  assert.ok(!codes(ok).includes('link-protocol') && !codes(ok).includes('analysis-empty'))
  assert.ok(!codes(ok).includes('code-conflict'))
  const urlBad = validExam(); urlBad.link = 'https://pan.example/s/1?pwd=wxyz'; urlBad.code = 'abcd'
  const ub = inspectDraft(urlBad).find(x => x.code === 'code-conflict')
  assert.deepEqual([ub.target, ub.severity], ['link', 'warn'])
  assert.ok(ub.message.includes('wxyz') && ub.message.includes('abcd'))
  const textBad = { meta: { title: '卷' }, exam: false, link: 'https://pan.example/s/1?code=wxyz', blocks: [
    B('p', { type: 'p', text: '提取码：abcd' })] }
  const tb = inspectDraft(textBad).find(x => x.code === 'code-conflict')
  assert.deepEqual([tb.target, tb.severity], ['p', 'warn'])
  const ex = inspectDraft({ meta: { title: '卷' }, exam: false, link: 'https://example.com/s/1', blocks: [B('p', { type: 'p', text: '正文' })] })
  assert.equal(ex.find(x => x.code === 'link-example').severity, 'info')
  assert.ok(!codes(inspectDraft({ ...textBad, link: 'https://pan.example/s/1?code=abcd' })).includes('code-conflict'))
  const noLink = { meta: { title: '卷' }, exam: true, link: '', blocks: [B('p', { type: 'p', text: '正文' }), B('dl', { type: 'downloads', items: [] })] }
  const lm = inspectDraft(noLink).find(x => x.code === 'link-missing')
  assert.deepEqual([lm.severity, lm.target], ['warn', 'link'])
  noLink.blocks[1].items.push({ name: '讲义.pdf' })
  assert.ok(codes(inspectDraft(noLink)).includes('link-missing'))
  noLink.blocks[1].items.push({ name: '讲义.pdf', url: 'https://pan.example/s/1' })
  assert.ok(!codes(inspectDraft(noLink)).includes('link-missing'))
})
test('多下载链接：normalize 后逐条检查协议、账号、示例与提取码冲突', () => {
  const doc = { meta: { title: '多链接' }, exam: false,
    link: 'https://pan.example/s/main', code: 'main',
    links: [
      { name: '主链接', url: 'https://pan.example/s/main', code: 'main' },
      { name: 'HTTP', url: 'http://pan.example/s/http', code: 'http' },
      { name: '账号', url: 'https://user:pass@pan.example/s/account', code: 'acct' },
      { name: '示例', url: 'https://example.com/s/demo', code: 'demo' },
      { name: '冲突', url: 'https://pan.example/s/conflict?pwd=urlcode', code: 'fieldcode' }
    ], blocks: [B('p', { type: 'p', text: '正文' })] }
  const r = inspectDraft(doc)
  const protocol = r.filter(x => x.code === 'link-protocol')
  assert.deepEqual(protocol.map(x => x.target), ['links.1', 'links.2'])
  assert.ok(protocol.every(x => x.severity === 'warn'))
  const example = r.filter(x => x.code === 'link-example')
  assert.deepEqual(example.map(x => x.target), ['links.3'])
  const conflict = r.filter(x => x.code === 'code-conflict')
  assert.deepEqual(conflict.map(x => x.target), ['links.4'])
  assert.ok(conflict[0].message.includes('urlcode') && conflict[0].message.includes('fieldcode'))
})
test('新模板空卡不误计数，空表空白列表不算内容', () => {
  const tpl = { exam: true, meta: { title: '新试卷' }, link: '', pdfs: [], blocks: [
    B('hd', { type: 'header', text: '试卷分享' }),
    B('in', { type: 'preface', role: 'intro', title: '' }),
    B('an', { type: 'h1', role: 'analysis', text: '试题简析' }),
    B('ch', { type: 'p', role: 'choice' }), B('wr', { type: 'p', role: 'written' }),
    B('ga', { type: 'gallery', role: 'answers', items: [] }), B('gq', { type: 'gallery', role: 'questions', items: [] }),
    B('dl', { type: 'downloads', role: 'download', items: [{ name: '', url: '', code: '' }] }),
    B('ft', { type: 'footer', text: '页脚' })] }
  const r = inspectDraft(tpl), get = c => r.find(x => x.code === c)
  assert.ok(codes(r).includes('empty-draft') && codes(r).includes('link-missing'))
  assert.equal(get('link-missing').severity, 'warn')
  assert.deepEqual([get('analysis-empty').target, get('analysis-empty').severity], ['ch', 'info'])
  const free = { exam: false, meta: { title: '随笔' }, link: '', blocks: [B('p', { type: 'p', text: '正文' })] }
  assert.deepEqual(inspectDraft(free), [])
  const blankFree = { exam: false, meta: { title: '随笔' }, link: '', blocks: [B('p', { type: 'p', text: ' ' })] }
  assert.deepEqual(codes(inspectDraft(blankFree)), ['empty-draft'])
  const blank = { exam: false, meta: { title: '空' }, blocks: [
    B('t', { type: 'table', rows: [['', ' '], [null, '<p>&nbsp;</p>']] }),
    B('l', { type: 'list', items: ['', ' ', { text: '' }] })] }
  assert.ok(codes(inspectDraft(blank)).includes('empty-draft'))
  const table = { exam: false, meta: { title: '表' }, blocks: [B('t', { type: 'table', rows: [['物质', '分类']] }), B('l', { type: 'list', items: [{ text: '一' }] })] }
  assert.ok(!codes(inspectDraft(table)).includes('empty-draft'))
})
test('旧卡真实链接才算下载，含PDF原件缺链接为info，超大页数提示复核', () => {
  const legacy = url => ({ exam: true, meta: { title: '旧卷' }, link: '', pdfs: [], blocks: [...base(),
    B('dl', { type: 'downloads', items: [{ name: '讲义.pdf', url }] }),
    G('ga', 'answers', [{ key: 'a', name: 'a.png' }]), G('gq', 'questions', [{ key: 'q', name: 'q.png' }])] })
  assert.ok(!codes(inspectDraft(legacy('https://pan.example/s/1'))).includes('link-missing'))
  assert.equal(inspectDraft(legacy('')).find(x => x.code === 'link-missing').severity, 'warn')
  const role = inspectDraft({ exam: true, meta: { title: '模板卡' }, link: '', blocks: [
    B('dl', { type: 'downloads', role: 'download', items: [{ name: '', url: 'https://pan.example/s/1', code: '' }] })] })
  assert.ok(codes(role).includes('link-missing') && codes(role).includes('empty-draft'))
  const origin = validExam(); origin.link = ''
  const om = inspectDraft(origin).filter(x => x.code === 'link-missing')
  assert.deepEqual([om.length, om[0].severity, om[0].message], [1, 'info', '已附 PDF 原件，微信正文缺分享链接'])
  const huge = validExam(); huge.link = ''; huge.pdfs = [{ key: 'q', name: '巨卷.pdf', count: 1e9 }]; huge.blocks = base()
  const hr = inspectDraft(huge).filter(x => x.code === 'pdf-count')
  assert.equal(hr.length, 1)
  assert.ok(hr[0].severity === 'warn' && hr[0].message.includes('请复核') && hr[0].message.includes('1000000000'))
  assert.ok(!codes(inspectDraft(huge)).some(c => c === 'page-missing' || c === 'page-range'))
})
