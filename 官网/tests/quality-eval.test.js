import test from 'node:test'
import assert from 'node:assert/strict'
import { EVAL_TASKS, HELD_OUT_TASKS, EXTENDED_E2E_TASKS, getTask, listTasks } from '../lab/task-suite.js'
import { evaluateQuality } from '../lab/quality-eval.js'

const LAYER_NAMES = ['invariants', 'structure', 'intent', 'chemistry', 'composition', 'render', 'export', 'interaction', 'efficiency']

const cleanRender = { overflowX: 0, brokenImages: 0, visibleTextLength: 320, emptyVisibleBlocks: 0, rawSyntaxLeaks: [] }
const cleanExport = { ok: true, htmlLength: 6000, brokenSrcCount: 0, rawTokenLeaks: [], inlineStyleCount: 20 }
const cleanTurn = { status: 'completed', changeState: 'applied', text: '已完成稿件编辑。' }
const cleanTrace = {
  lastEvent: { type: 'run.end' },
  droppedEvents: 0,
  countsByType: { 'tool.call': 2, 'tool.result': 2, context: 2, usage: 2 },
  approvals: 0,
  usage: { total: 1000 },
  durationMs: 1000
}

const freeDoc = {
  meta: { title: '化学平衡', author: '钱塘化韵', digest: '' },
  exam: false,
  link: '',
  code: '',
  pdfs: [],
  blocks: [
    { id: 'b1', type: 'h1', text: '化学平衡' },
    { id: 'b2', type: 'h2', text: '一、动态平衡' },
    { id: 'b3', type: 'p', text: '可逆反应达到动态平衡时，正逆反应速率相等，各组分浓度保持不变。' },
    { id: 'b4', type: 'h2', text: '二、温度的影响' },
    { id: 'b5', type: 'p', text: '升高温度，化学平衡向吸热反应方向移动；降低温度，平衡向放热反应方向移动。' }
  ]
}

function runAll(doc, task, overrides = {}) {
  return evaluateQuality({
    doc,
    task,
    turn: overrides.turn === undefined ? cleanTurn : overrides.turn,
    trace: overrides.trace === undefined ? cleanTrace : overrides.trace,
    renderMetrics: overrides.renderMetrics === undefined ? cleanRender : overrides.renderMetrics,
    exportMetrics: overrides.exportMetrics === undefined ? cleanExport : overrides.exportMetrics
  })
}

function chemDoc(text) {
  return {
    meta: { title: '化学文档', author: '钱塘化韵', digest: '' },
    exam: false,
    link: '',
    pdfs: [],
    blocks: [{ id: 'b1', type: 'p', text }]
  }
}

function issueCodes(layer) {
  return layer.issues.map(issue => issue.code)
}

const FILLER = '本段用于说明相关化学原理与教学要点，表述完整通顺。'

function roleType(role) {
  if (role === 'intro') return 'preface'
  if (role === 'analysis') return 'h1'
  if (role === 'choice' || role === 'written') return 'p'
  if (role === 'answers' || role === 'questions') return 'gallery'
  if (role === 'download') return 'downloads'
  return 'p'
}

function roleSeed(role) {
  if (role === 'intro') return { role, title: '', body: '本卷为合成教学试卷。' }
  if (role === 'analysis') return { role, text: '试题简析' }
  if (role === 'choice' || role === 'written') return { role, text: '' }
  if (role === 'answers') return { role, title: '答案', items: [{ name: '答案示例图', key: 'synthetic-answer-1' }] }
  if (role === 'questions') return { role, title: '试题', items: [{ name: '试题示例图', key: 'synthetic-question-1' }] }
  if (role === 'download') return { role, title: '下载', items: [] }
  return { role }
}

function makeFixture(task) {
  const es = task.expect?.structure || {}
  const eb = task.expect?.blocks || {}
  const mode = es.mode || (task.initialExam ? 'exam' : 'free')
  const blocks = []
  let counter = 0
  const nextId = () => `b${++counter}`
  const add = (type, fields = {}) => {
    const block = { id: nextId(), type, ...fields }
    blocks.push(block)
    return block
  }
  const title = '合成教学文稿'

  if (mode === 'free') {
    add('h1', { text: title })
    const headingCount = Math.max(0, es.headings?.min ?? 0)
    for (let i = 0; i < headingCount; i++) add('h2', { text: `第${i + 1}节 教学要点` })
  } else {
    const requiredRoles = Array.isArray(es.roles?.require) && es.roles.require.length ? es.roles.require : ['analysis']
    for (const role of requiredRoles) add(roleType(role), roleSeed(role))
    if (!requiredRoles.includes('analysis')) add('h1', { text: '试题简析' })
  }

  const pMin = Math.max(1, es.paragraphs?.min ?? 1)
  let paras = blocks.filter(b => b.type === 'p')
  while (paras.length < pMin) {
    add('p', { text: '' })
    paras = blocks.filter(b => b.type === 'p')
  }

  const items = []
  const pushItem = value => {
    if (typeof value === 'string' && value && !items.includes(value)) items.push(value)
  }
  for (const item of task.expect?.intent?.mustInclude || []) pushItem(item)
  for (const item of task.expect?.chemistryFacts || []) pushItem(item)
  for (const item of es.preserveTexts || []) pushItem(item)
  if (task.expect?.chemistry?.requireFormula) pushItem('\\ce{H2O}')

  const buckets = paras.map(() => [])
  items.forEach((item, index) => buckets[index % buckets.length].push(item))
  let texts = buckets.map(bucket => bucket.join('；'))
  const maxLen = Math.max(0, ...texts.map(text => text.length))
  texts = texts.map(text => {
    let out = text || FILLER
    while (out.length < maxLen * 0.9) out += FILLER
    return out.endsWith('。') ? out : out + '。'
  })
  paras.forEach((block, index) => {
    block.text = texts[index]
  })

  const requiredTypes = new Set([
    ...(Array.isArray(eb.require) ? eb.require : []),
    ...(Array.isArray(es.blockTypes?.require) ? es.blockTypes.require : [])
  ])
  const forbiddenTypes = new Set([
    ...(Array.isArray(eb.forbid) ? eb.forbid : []),
    ...(Array.isArray(es.blockTypes?.forbid) ? es.blockTypes.forbid : [])
  ])
  for (const type of requiredTypes) {
    if (forbiddenTypes.has(type)) continue
    if (blocks.some(b => b.type === type)) continue
    if (type === 'table') add('table', { rows: [['比较项目', '说明'], ['化学平衡移动', '动态平衡与平衡移动']] })
    else if (type === 'list') add('list', { items: [{ text: '动态平衡' }, { text: '平衡常数' }, { text: '平衡移动' }] })
    else if (type === 'gallery') add('gallery', { role: 'questions', title: '试题', items: [{ name: '示例图', key: 'synthetic-g' }] })
    else if (type === 'downloads') add('downloads', { role: 'download', title: '下载', items: [] })
    else if (type === 'p') add('p', { text: FILLER })
    else add(type, { text: '合成内容' })
  }

  const needsLink = blocks.some(b => b.type === 'downloads' || b.role === 'download')
  const doc = {
    meta: { title, author: '钱塘化韵', digest: '合成评测稿' },
    exam: mode === 'exam',
    pdfs: [],
    link: needsLink ? 'https://resources.qiantang-chem.test/s/synthetic' : '',
    code: needsLink ? 'qthy' : '',
    blocks
  }
  const approvals = task.expect?.interaction?.requiresApproval ? 1 : 0
  const trace = { ...cleanTrace, approvals }
  return { doc, turn: cleanTurn, trace, renderMetrics: cleanRender, exportMetrics: cleanExport }
}

test('EVAL_TASKS 包含 10 类代表性任务且字段完整', () => {
  assert.equal(EVAL_TASKS.length, 10)
  assert.deepEqual(
    EVAL_TASKS.map(task => task.id),
    [
      'free_article_equilibrium',
      'template_convert_free',
      'chem_proofread_fix',
      'rich_text_local_edit',
      'table_comparison',
      'multi_section_layout',
      'exam_analysis_writing',
      'callout_summary_card',
      'style_polish_concise',
      'ambiguous_with_constraint'
    ]
  )
  const ids = new Set()
  for (const task of EVAL_TASKS) {
    assert.equal(task.split, 'eval')
    assert.equal(typeof task.category, 'string')
    assert.ok(task.category.length > 0)
    assert.equal(typeof task.initialExam, 'boolean')
    assert.equal(typeof task.allowApprove, 'boolean')
    assert.equal(typeof task.prompt, 'string')
    assert.ok(task.prompt.length > 0)
    assert.ok(task.expect && typeof task.expect === 'object')
    assert.ok(task.expect.structure && typeof task.expect.structure === 'object')
    assert.ok(task.expect.intent && typeof task.expect.intent === 'object')
    assert.ok(task.expect.blocks && typeof task.expect.blocks === 'object')
    assert.ok(Array.isArray(task.expect.chemistryFacts))
    assert.ok(task.expect.chemistryFacts.length > 0)
    assert.ok(task.budget && task.budget.tools > 0 && task.budget.total > 0 && task.budget.ms > 0)
    assert.ok(!ids.has(task.id), `重复任务 ID: ${task.id}`)
    ids.add(task.id)
    if (task.seedBlocks !== undefined) {
      if (task.seedBlocks === null) {
        assert.equal(task.initialExam, true)
      } else {
        assert.ok(Array.isArray(task.seedBlocks))
        const seedIds = new Set()
        for (const block of task.seedBlocks) {
          assert.equal(typeof block.id, 'string')
          assert.equal(typeof block.type, 'string')
          assert.ok(!seedIds.has(block.id), `种子块 ID 重复: ${block.id}`)
          seedIds.add(block.id)
        }
      }
    }
    if (task.seedMeta !== undefined) assert.equal(typeof task.seedMeta.title, 'string')
  }
  const convertTask = getTask('template_convert_free')
  assert.equal(convertTask.allowApprove, true)
  assert.equal(convertTask.initialExam, true)
  assert.equal(convertTask.seedBlocks, null)
  assert.equal(convertTask.seedMeta.title, '2026年6月浙江选考化学（空模板）')
  const analysisTask = getTask('exam_analysis_writing')
  assert.equal(analysisTask.initialExam, true)
  assert.equal(analysisTask.needsRealExamMedia, true)
  assert.equal(analysisTask.seedLink, 'https://resources.qiantang-chem.test/s/exam2026')
  assert.equal(analysisTask.seedCode, 'qthy')
  assert.equal(getTask('free_article_equilibrium').initialExam, false)
})

test('HELD_OUT_TASKS 保留集独立且题材不与评测集重叠', () => {
  assert.equal(HELD_OUT_TASKS.length, 4)
  assert.deepEqual(
    HELD_OUT_TASKS.map(task => task.id),
    [
      'holdout_electrochemistry',
      'holdout_organic_synthesis',
      'holdout_acid_base_titration',
      'holdout_reaction_rate_table'
    ]
  )
  const evalIds = new Set(EVAL_TASKS.map(task => task.id))
  const evalCategories = new Set(EVAL_TASKS.map(task => task.category))
  const evalFacts = new Set(EVAL_TASKS.flatMap(task => task.expect.chemistryFacts))
  const holdoutFacts = new Set()
  for (const task of HELD_OUT_TASKS) {
    assert.equal(task.split, 'holdout')
    assert.ok(!evalIds.has(task.id))
    assert.ok(!evalCategories.has(task.category))
    assert.ok(task.prompt.length > 0)
    assert.ok(Array.isArray(task.expect.chemistryFacts) && task.expect.chemistryFacts.length > 0)
    for (const fact of task.expect.chemistryFacts) {
      assert.ok(!evalFacts.has(fact), `保留集化学事实与评测集重叠: ${fact}`)
      assert.ok(!holdoutFacts.has(fact), `保留集之间化学事实重叠: ${fact}`)
      holdoutFacts.add(fact)
    }
  }
  for (const fact of evalFacts) assert.ok(!holdoutFacts.has(fact))
})

test('getTask 与 listTasks 支持评测集和保留集隔离查询', () => {
  const all = listTasks()
  assert.equal(all.length, 16)
  assert.equal(listTasks({ split: 'eval' }).length, 10)
  assert.equal(listTasks({ split: 'holdout' }).length, 4)
  assert.equal(listTasks({ split: 'extended' }).length, 2)
  assert.equal(listTasks({ split: 'unknown' }).length, 0)
  const first = listTasks({ split: 'eval' })[0]
  assert.equal(first.id, 'free_article_equilibrium')
  assert.notEqual(listTasks(), listTasks())
  assert.equal(getTask('multi_section_layout').category, 'multi_section_layout')
  assert.equal(getTask('holdout_reaction_rate_table').split, 'holdout')
  assert.equal(getTask('extended_long_form_topic').split, 'extended')
  assert.equal(getTask('extended_full_exam_package').split, 'extended')
  assert.equal(getTask('not-exist'), undefined)
})

test('校准后任务夹具字段与消融约束一致', () => {
  const titration = getTask('holdout_acid_base_titration')
  assert.deepEqual(titration.expect.intent.mustNotInclude, ['&lt;sub&gt;', '&lt;sup&gt;'])
  assert.ok(titration.prompt.includes('<sub>'))
  const convert = getTask('template_convert_free')
  assert.equal(convert.seedBlocks, null)
  assert.equal(convert.allowApprove, true)
  const analysis = getTask('exam_analysis_writing')
  assert.equal(analysis.needsRealExamMedia, true)
  assert.equal(analysis.seedMeta.title, '化学平衡单元测试 试题简析')
})

test('EXTENDED_E2E_TASKS 包含 2 个长程真实性任务且字段完整', () => {
  assert.equal(EXTENDED_E2E_TASKS.length, 2)
  assert.deepEqual(
    EXTENDED_E2E_TASKS.map(task => task.id),
    ['extended_long_form_topic', 'extended_full_exam_package']
  )
  const ids = new Set()
  for (const task of EXTENDED_E2E_TASKS) {
    assert.equal(task.split, 'extended')
    assert.equal(typeof task.category, 'string')
    assert.ok(task.category.length > 0)
    assert.equal(typeof task.initialExam, 'boolean')
    assert.equal(typeof task.allowApprove, 'boolean')
    assert.equal(typeof task.prompt, 'string')
    assert.ok(task.prompt.length > 0)
    assert.ok(task.expect && typeof task.expect === 'object')
    assert.ok(task.expect.structure && typeof task.expect.structure === 'object')
    assert.ok(task.expect.intent && typeof task.expect.intent === 'object')
    assert.ok(task.expect.blocks && typeof task.expect.blocks === 'object')
    assert.ok(Array.isArray(task.expect.chemistryFacts) && task.expect.chemistryFacts.length > 0)
    assert.equal(task.expect.chemistry.requireFormula, true)
    assert.ok(task.budget && task.budget.tools > 0 && task.budget.total > 0 && task.budget.ms > 0)
    assert.ok(!ids.has(task.id), `重复任务 ID: ${task.id}`)
    ids.add(task.id)
  }
  const topic = getTask('extended_long_form_topic')
  assert.equal(topic.initialExam, false)
  assert.ok(topic.expect.structure.headings.min >= 4)
  assert.ok(topic.expect.structure.paragraphs.min >= 4)
  for (const type of ['table', 'callout', 'list']) {
    assert.ok(topic.expect.blocks.require.includes(type))
  }
  const examPkg = getTask('extended_full_exam_package')
  assert.equal(examPkg.initialExam, true)
  assert.equal(examPkg.needsRealExamMedia, true)
  assert.equal(examPkg.seedLink, 'https://resources.qiantang-chem.test/s/exam2026')
  assert.equal(examPkg.seedCode, 'qthy')
  assert.ok(examPkg.expect.blocks.require.includes('downloads'))
  assert.ok(examPkg.expect.blocks.require.includes('gallery'))
  assert.equal(getTask('extended_long_form_topic'), topic)
})

test('evaluateQuality 返回完整 9 层结构并在 h1 同名主标题时不误判', () => {
  const task = getTask('free_article_equilibrium')
  const result = runAll(freeDoc, task)
  assert.deepEqual(Object.keys(result.layers), LAYER_NAMES)
  for (const name of LAYER_NAMES) {
    const layer = result.layers[name]
    assert.equal(typeof layer.passed, 'boolean', `${name}.passed`)
    assert.equal(typeof layer.score, 'number', `${name}.score`)
    assert.ok(layer.score >= 0 && layer.score <= 100, `${name}.score 范围`)
    assert.ok(Array.isArray(layer.checks), `${name}.checks`)
    assert.ok(Array.isArray(layer.issues), `${name}.issues`)
  }
  assert.equal(result.passed, true)
  assert.equal(result.overallScore, 100)
  assert.equal(result.findings.length, 0)
  const headingsCheck = result.layers.structure.checks.find(check => check.name === 'headings-count')
  assert.equal(headingsCheck.passed, true)
  assert.equal(headingsCheck.detail.count, 2)
  assert.equal(headingsCheck.detail.mainTitleExcluded, true)
})

test('h1 与 meta.title 规范化后相同也视为主标题并从正文小标题计数中排除', () => {
  const task = getTask('free_article_equilibrium')
  const doc = {
    ...freeDoc,
    blocks: [{ id: 'b1', type: 'h1', text: '《化学 平衡》' }, ...freeDoc.blocks.slice(1)]
  }
  const result = runAll(doc, task)
  const headingsCheck = result.layers.structure.checks.find(check => check.name === 'headings-count')
  assert.equal(result.layers.structure.passed, true)
  assert.equal(headingsCheck.detail.count, 2)
  assert.equal(headingsCheck.detail.mainTitleExcluded, true)
})

test('正文小标题数量超出任务期望时判定失败', () => {
  const task = getTask('free_article_equilibrium')
  const doc = {
    ...freeDoc,
    blocks: [...freeDoc.blocks, { id: 'b6', type: 'h2', text: '三、浓度的影响' }]
  }
  const result = runAll(doc, task)
  assert.equal(result.layers.structure.passed, false)
  assert.ok(issueCodes(result.layers.structure).includes('headings-count-mismatch'))
})

test('首个 h1 与 meta.title 不同时计为正文小标题', () => {
  const task = getTask('free_article_equilibrium')
  const doc = {
    ...freeDoc,
    blocks: [
      { id: 'b1', type: 'h1', text: '化学平衡' },
      { id: 'bX', type: 'h1', text: '其他主标题' },
      ...freeDoc.blocks.slice(1)
    ]
  }
  const result = runAll(doc, task)
  const headingsCheck = result.layers.structure.checks.find(check => check.name === 'headings-count')
  assert.equal(result.layers.structure.passed, false)
  assert.equal(headingsCheck.detail.count, 3)
  assert.equal(headingsCheck.detail.mainTitleExcluded, true)
})

test('模板角色与 exam 状态一致性及孤立下载卡检测', () => {
  const freeWithDownload = {
    ...freeDoc,
    link: 'https://resources.qiantang-chem.test/s/abc',
    blocks: [...freeDoc.blocks, { id: 'b9', type: 'downloads', role: 'download', title: '下载', items: [] }]
  }
  const freeResult = runAll(freeWithDownload, getTask('free_article_equilibrium'))
  const codes = issueCodes(freeResult.layers.structure)
  assert.ok(codes.includes('template-role-mismatch'))
  assert.ok(codes.includes('orphan-download-card'))

  const examNoLink = {
    meta: { title: '化学平衡单元测试', author: '钱塘化韵', digest: '' },
    exam: true,
    link: '',
    pdfs: [],
    blocks: [{ id: 'b1', type: 'downloads', role: 'download', items: [] }]
  }
  const orphanResult = evaluateQuality({ doc: examNoLink })
  assert.equal(orphanResult.layers.structure.passed, false)
  assert.ok(issueCodes(orphanResult.layers.structure).includes('orphan-download-card'))

  const examWithLink = { ...examNoLink, link: 'https://resources.qiantang-chem.test/s/abc' }
  const linkedResult = evaluateQuality({ doc: examWithLink })
  assert.equal(linkedResult.layers.structure.passed, true)

  const roleTypeMismatch = {
    meta: { title: '化学平衡单元测试', author: '钱塘化韵', digest: '' },
    exam: true,
    link: 'https://resources.qiantang-chem.test/s/abc',
    pdfs: [],
    blocks: [{ id: 'b1', type: 'p', role: 'intro', text: '错误的角色类型' }]
  }
  const mismatchResult = evaluateQuality({ doc: roleTypeMismatch })
  assert.ok(issueCodes(mismatchResult.layers.structure).includes('role-type-mismatch'))
})

test('标题层级顺序异常与空标题块检测', () => {
  const hierarchyDoc = {
    meta: { title: '化学平衡', author: '', digest: '' },
    exam: false,
    link: '',
    pdfs: [],
    blocks: [
      { id: 'b1', type: 'h1', text: '化学平衡' },
      { id: 'b2', type: 'h2', text: '一、小节' },
      { id: 'b3', type: 'h1', text: '二、错位一级标题' }
    ]
  }
  const result = evaluateQuality({ doc: hierarchyDoc })
  assert.ok(issueCodes(result.layers.structure).includes('heading-hierarchy'))

  const emptyHeadingDoc = {
    ...hierarchyDoc,
    blocks: [
      { id: 'b1', type: 'h1', text: '化学平衡' },
      { id: 'b2', type: 'h2', text: '   ' }
    ]
  }
  const emptyResult = evaluateQuality({ doc: emptyHeadingDoc })
  assert.ok(issueCodes(emptyResult.layers.structure).includes('empty-heading'))
})

test('structure 层核验 preserveTexts 保留约束', () => {
  const task = getTask('rich_text_local_edit')
  const doc = {
    meta: { title: '影响化学平衡移动的条件', author: '钱塘化韵', digest: '' },
    exam: false,
    link: '',
    pdfs: [],
    blocks: [
      { id: 'b1', type: 'h1', text: '影响化学平衡移动的条件' },
      { id: 'b2', type: 'h2', text: '一、浓度' },
      { id: 'b3', type: 'p', text: '化学反应速率相关改写内容。' },
      { id: 'b4', type: 'h2', text: '二、温度' },
      { id: 'b5', type: 'p', text: '小结：升高温度平衡向吸热反应方向移动，降低温度平衡向放热反应方向移动。' }
    ]
  }
  const result = runAll(doc, task)
  assert.equal(result.layers.structure.passed, false)
  assert.ok(issueCodes(result.layers.structure).includes('preserve-text-missing'))
})

test('chemistry 层接受合法 \\ce{}、_{}/^{} 与闭合 $ 公式', () => {
  const doc = chemDoc('化学方程式：\\ce{2H2 + O2 -> 2H2O}，水的分子式 H_{2}O，离子浓度 c(H^{+})，平衡常数表达式 $K = \\frac{c^2}{c}$。')
  const result = evaluateQuality({ doc })
  assert.equal(result.layers.chemistry.passed, true)
  assert.equal(result.layers.chemistry.score, 100)
})

test('chemistry 层禁止转义或非法原始 HTML 标签，接受编辑器编译后的 sub/sup', () => {
  const escaped = evaluateQuality({ doc: chemDoc('H&lt;sub&gt;2&lt;/sub&gt;O 与 SO&lt;sup&gt;2-&lt;/sup&gt; 使用了转义 HTML 标签。') })
  assert.equal(escaped.layers.chemistry.passed, false)
  assert.ok(issueCodes(escaped.layers.chemistry).includes('raw-html-subsup'))

  const unsafe = evaluateQuality({ doc: chemDoc('含非法标签 <script>x</script> 的化学式。') })
  assert.equal(unsafe.layers.chemistry.passed, false)
  assert.ok(issueCodes(unsafe.layers.chemistry).includes('raw-html-subsup'))

  const compiled = evaluateQuality({ doc: chemDoc('H<sub>2</sub>O 与 SO<sup>2-</sup> 是编译后的安全上下标。') })
  assert.equal(compiled.layers.chemistry.passed, true)
})

test('chemistry 层检测未闭合 \\ce{}、_{} 花括号与残缺 $ 定界符', () => {
  const unclosedCe = evaluateQuality({ doc: chemDoc('硫酸写成 \\ce{H2SO4 缺少右括号。') })
  assert.equal(unclosedCe.layers.chemistry.passed, false)
  assert.ok(issueCodes(unclosedCe.layers.chemistry).includes('ce-syntax-invalid'))

  const malformedCe = evaluateQuality({ doc: chemDoc('写成 \\ce H2O 缺少左括号。') })
  assert.equal(malformedCe.layers.chemistry.passed, false)
  assert.ok(issueCodes(malformedCe.layers.chemistry).includes('ce-syntax-invalid'))

  const unclosedSubSup = evaluateQuality({ doc: chemDoc('H_{2O 与 c(H^{+ 未闭合。') })
  assert.equal(unclosedSubSup.layers.chemistry.passed, false)
  assert.ok(issueCodes(unclosedSubSup.layers.chemistry).includes('unclosed-subsup-brace'))

  const brokenDollar = evaluateQuality({ doc: chemDoc('公式 $c(H+)$ 与 $K = c^2$ 少一个定界符 $。') })
  assert.equal(brokenDollar.layers.chemistry.passed, false)
  assert.ok(issueCodes(brokenDollar.layers.chemistry).includes('broken-dollar-delimiter'))
})

test('chemistry 层核验 chemistryFacts 与公式书写要求', () => {
  const task = getTask('free_article_equilibrium')
  const doc = chemDoc('动态平衡与化学平衡是重要概念，正逆反应速率相等。')
  doc.meta.title = '化学平衡'
  const missingFact = runAll(doc, task)
  assert.equal(missingFact.layers.chemistry.passed, false)
  assert.ok(issueCodes(missingFact.layers.chemistry).includes('chemistry-fact-missing'))

  const titration = getTask('holdout_acid_base_titration')
  const noFormulaDoc = chemDoc('酸碱中和滴定中 NaOH 与 HCl 反应，指示剂变色，结果偏高，终点半分钟不恢复。')
  noFormulaDoc.meta.title = '酸碱中和滴定误差分析'
  const noFormula = runAll(noFormulaDoc, titration)
  assert.ok(issueCodes(noFormula.layers.chemistry).includes('formula-missing'))

  const withFormulaDoc = chemDoc('酸碱中和滴定中 \\ce{NaOH} 与 \\ce{HCl} 反应，指示剂变色，结果偏高，半分钟不恢复。')
  withFormulaDoc.meta.title = '酸碱中和滴定误差分析'
  const withFormula = runAll(withFormulaDoc, titration)
  assert.equal(withFormula.layers.chemistry.passed, true)
})

test('composition 层检测正文与回复中的内部块 ID 泄露', () => {
  const doc = {
    ...freeDoc,
    blocks: [
      ...freeDoc.blocks,
      { id: 'b9', type: 'p', text: '已更新块 b1 并写入 blk_abc123，请查收。' }
    ]
  }
  const result = runAll(doc, getTask('free_article_equilibrium'), {
    turn: { ...cleanTurn, text: '已修改 block_9 并完成。' }
  })
  assert.equal(result.layers.composition.passed, false)
  const codes = issueCodes(result.layers.composition)
  assert.ok(codes.includes('internal-id-leak'))
  assert.ok(codes.filter(code => code === 'internal-id-leak').length >= 2)
})

test('composition 层检测工具与工作流术语泄露', () => {
  const doc = {
    ...freeDoc,
    blocks: [
      ...freeDoc.blocks,
      { id: 'b9', type: 'p', text: '调用工具完成后已通过 preflight 检查。' }
    ]
  }
  const result = runAll(doc, getTask('free_article_equilibrium'), {
    turn: { ...cleanTurn, text: '已调用工具完成写入。' }
  })
  assert.equal(result.layers.composition.passed, false)
  const codes = issueCodes(result.layers.composition)
  assert.ok(codes.includes('workflow-term-leak'))
})

test('composition 层检测空段落与段落失衡', () => {
  const emptyDoc = {
    ...freeDoc,
    blocks: [...freeDoc.blocks, { id: 'b9', type: 'p', text: '   ' }]
  }
  const emptyResult = runAll(emptyDoc, getTask('free_article_equilibrium'))
  assert.equal(emptyResult.layers.composition.passed, false)
  assert.ok(issueCodes(emptyResult.layers.composition).includes('empty-paragraph'))

  const unbalancedDoc = {
    meta: { title: '化学平衡', author: '钱塘化韵', digest: '' },
    exam: false,
    link: '',
    pdfs: [],
    blocks: [
      { id: 'b1', type: 'p', text: '第一段。' },
      { id: 'b2', type: 'p', text: '第二段。' },
      { id: 'b3', type: 'p', text: FILLER.repeat(8) }
    ]
  }
  const unbalancedResult = evaluateQuality({ doc: unbalancedDoc })
  assert.equal(unbalancedResult.layers.composition.passed, false)
  assert.ok(issueCodes(unbalancedResult.layers.composition).includes('unbalanced-paragraphs'))
})

test('render 层与 export 层未提供实测指标时标明 skipped 且不虚报通过', () => {
  const result = evaluateQuality({
    doc: freeDoc,
    task: getTask('free_article_equilibrium'),
    turn: cleanTurn,
    trace: cleanTrace
  })
  assert.equal(result.layers.render.skipped, true)
  assert.equal(result.layers.render.passed, false)
  assert.equal(result.layers.render.score, 0)
  assert.ok(issueCodes(result.layers.render).includes('render-metrics-missing'))
  assert.equal(result.layers.export.skipped, true)
  assert.equal(result.layers.export.passed, false)
  assert.equal(result.layers.export.score, 0)
  assert.ok(issueCodes(result.layers.export).includes('export-metrics-missing'))
  assert.equal(result.passed, false)
})

test('render 层消费浏览器实测指标并检出溢出、破图、空块与语法泄露', () => {
  const metrics = {
    overflowX: 120,
    brokenImages: 2,
    visibleTextLength: 0,
    emptyVisibleBlocks: 3,
    rawSyntaxLeaks: ['\\ce{', '**', '[color=']
  }
  const result = runAll(freeDoc, getTask('free_article_equilibrium'), { renderMetrics: metrics })
  assert.equal(result.layers.render.passed, false)
  const codes = issueCodes(result.layers.render)
  assert.ok(codes.includes('render-overflow'))
  assert.ok(codes.includes('render-broken-image'))
  assert.ok(codes.includes('render-empty-text'))
  assert.ok(codes.includes('render-empty-block'))
  assert.ok(codes.includes('render-raw-syntax-leak'))
})

test('export 层消费微信导出实测指标并检出导出失败与原始标记泄露', () => {
  const metrics = {
    ok: false,
    htmlLength: 0,
    brokenSrcCount: 2,
    rawTokenLeaks: ['\\ce{', '_{', '[color=', '**'],
    inlineStyleCount: 0
  }
  const result = runAll(freeDoc, getTask('free_article_equilibrium'), { exportMetrics: metrics })
  assert.equal(result.layers.export.passed, false)
  const codes = issueCodes(result.layers.export)
  assert.ok(codes.includes('export-failed'))
  assert.ok(codes.includes('export-empty-html'))
  assert.ok(codes.includes('export-broken-src'))
  assert.ok(codes.includes('export-raw-token-leak'))
  assert.ok(codes.includes('export-no-inline-style'))
})

test('render 与 export 实测指标干净时评分通过', () => {
  const result = runAll(freeDoc, getTask('free_article_equilibrium'))
  assert.equal(result.layers.render.passed, true)
  assert.equal(result.layers.render.score, 100)
  assert.equal(result.layers.export.passed, true)
  assert.equal(result.layers.export.score, 100)
})

test('interaction 层核验回合状态、审批权限与执行轨迹完整性', () => {
  const freeTask = getTask('free_article_equilibrium')
  const unauthorized = runAll(freeDoc, freeTask, { trace: { ...cleanTrace, approvals: 1 } })
  assert.equal(unauthorized.layers.interaction.passed, false)
  assert.ok(issueCodes(unauthorized.layers.interaction).includes('unauthorized-approval'))

  const convertTask = getTask('template_convert_free')
  const missingApproval = runAll(freeDoc, convertTask, { trace: { ...cleanTrace, approvals: 0 } })
  assert.equal(missingApproval.layers.interaction.passed, false)
  assert.ok(issueCodes(missingApproval.layers.interaction).includes('approval-missing'))
  const conversionApproved = runAll(freeDoc, convertTask, { trace: { ...cleanTrace, approvals: 1 } })
  assert.equal(conversionApproved.layers.interaction.passed, true)

  const badTurn = runAll(freeDoc, freeTask, {
    turn: { status: 'running', changeState: null, error: '模型中断' }
  })
  assert.equal(badTurn.layers.interaction.passed, false)
  const turnCodes = issueCodes(badTurn.layers.interaction)
  assert.ok(turnCodes.includes('turn-incomplete'))
  assert.ok(turnCodes.includes('change-not-applied'))
  assert.ok(turnCodes.includes('turn-error'))

  const badTrace = runAll(freeDoc, freeTask, {
    trace: {
      lastEvent: { type: 'error' },
      droppedEvents: 3,
      countsByType: { 'tool.call': 2, 'tool.result': 1, context: 3, usage: 1 },
      approvals: 0
    }
  })
  assert.equal(badTrace.layers.interaction.passed, false)
  const traceCodes = issueCodes(badTrace.layers.interaction)
  assert.ok(traceCodes.includes('trace-events-dropped'))
  assert.ok(traceCodes.includes('trace-not-ended'))
  assert.ok(traceCodes.includes('trace-tool-pair-mismatch'))
  assert.ok(traceCodes.includes('trace-context-mismatch'))
})

test('efficiency 层按任务预算检查工具数、用量与耗时', () => {
  const task = { ...getTask('free_article_equilibrium'), budget: { tools: 6, total: 10000, ms: 120000 } }
  const clean = runAll(freeDoc, task)
  assert.equal(clean.layers.efficiency.passed, true)
  assert.equal(clean.layers.efficiency.score, 100)

  const exceeded = runAll(freeDoc, task, {
    trace: {
      ...cleanTrace,
      countsByType: { 'tool.call': 9, 'tool.result': 9, context: 2, usage: 2 },
      usage: { total: 50000 },
      durationMs: 200000
    }
  })
  assert.equal(exceeded.layers.efficiency.passed, false)
  const codes = issueCodes(exceeded.layers.efficiency)
  assert.ok(codes.includes('budget-tools-exceeded'))
  assert.ok(codes.includes('budget-total-exceeded'))
  assert.ok(codes.includes('budget-ms-exceeded'))
})

test('10 类评测任务、4 个保留集任务与 2 个扩展长程任务均可通过完整 9 层合成评测', () => {
  for (const task of [...EVAL_TASKS, ...HELD_OUT_TASKS, ...EXTENDED_E2E_TASKS]) {
    const fixture = makeFixture(task)
    const result = evaluateQuality({ task, ...fixture })
    assert.equal(result.passed, true, `${task.id} 未通过：${JSON.stringify(result.findings)}`)
    assert.equal(result.overallScore, 100, `${task.id} 分数异常：${result.overallScore}`)
    for (const name of LAYER_NAMES) {
      assert.equal(result.layers[name].passed, true, `${task.id} ${name} 层未通过`)
    }
  }
})
