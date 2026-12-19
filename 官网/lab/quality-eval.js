const LAYER_KEYS = ['invariants', 'structure', 'intent', 'chemistry', 'composition', 'render', 'export', 'interaction', 'efficiency']

const TEMPLATE_ROLES = new Set(['intro', 'choice', 'written', 'analysis', 'answers', 'questions', 'download'])
const ROLE_TYPES = {
  intro: ['preface'],
  choice: ['p'],
  written: ['p'],
  analysis: ['h1', 'h2', 'p'],
  answers: ['gallery'],
  questions: ['gallery'],
  download: ['downloads']
}

const WORKFLOW_TERMS = [
  'tool_call', 'tool call', 'tool.result', 'tool result',
  '调用工具', '工具调用', '系统提示词', '系统提示', 'system prompt',
  'preflight', 'inspectdraft', 'renderarticle', 'run.end', 'changestate',
  'blockid', 'block id', '内部块', '工作流', '工具链', 'json patch',
  'patch 操作', 'agent loop', '/api/', 'data-a=', 'ag-approval',
  'build(doc)', 'fresh(exam)', '审批通过'
]

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function str(v) {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}

function stripHtml(v) {
  return str(v)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n+/g, ' ')
    .trim()
}

function normLower(v) {
  return stripHtml(v).replace(/\s+/g, '').toLowerCase()
}

function normalizeTitle(v) {
  return stripHtml(v)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[《》<>「」『』“”"'‘’【】\[\]（）()·•—\-_:：,，。.!！?？]/g, '')
}

function rawCell(c) {
  if (isObj(c)) return [c.text, c.value, c.html, c.label, c.content].map(str).filter(Boolean).join(' ')
  return str(c)
}

function rawBlockText(b) {
  if (!isObj(b)) return ''
  const parts = []
  for (const key of ['text', 'body', 'title', 'caption', 'label', 'content', 'html']) {
    if (typeof b[key] === 'string') parts.push(b[key])
  }
  if (Array.isArray(b.items)) {
    for (const item of b.items) {
      if (typeof item === 'string') {
        parts.push(item)
      } else if (isObj(item)) {
        for (const key of ['text', 'body', 'title', 'name', 'label', 'value', 'caption', 'html', 'alt']) {
          if (typeof item[key] === 'string') parts.push(item[key])
        }
      }
    }
  }
  if (Array.isArray(b.rows)) {
    for (const row of b.rows) {
      if (Array.isArray(row)) parts.push(...row.map(rawCell))
      else parts.push(rawCell(row))
    }
  }
  if (Array.isArray(b.cells)) parts.push(...b.cells.map(rawCell))
  return parts.filter(Boolean).join('\n')
}

function visibleBlocks(doc) {
  if (!isObj(doc) || !Array.isArray(doc.blocks)) return []
  return doc.blocks.filter(b => isObj(b) && !b.hidden)
}

function visibleRaw(doc) {
  return visibleBlocks(doc).map(rawBlockText).join('\n')
}

function docRawWithTitle(doc) {
  const title = isObj(doc) && isObj(doc.meta) ? str(doc.meta.title) : ''
  return [title, visibleRaw(doc)].join('\n')
}

function docHas(doc, needle) {
  const rawNeedle = str(needle)
  if (!rawNeedle) return false
  if (/<[^>]+>/.test(rawNeedle)) {
    return docRawWithTitle(doc).toLowerCase().includes(rawNeedle.toLowerCase())
  }
  const n = normLower(rawNeedle)
  return n ? normLower(docRawWithTitle(doc)).includes(n) : false
}

function turnText(turn) {
  if (typeof turn === 'string') return turn
  if (!isObj(turn)) return ''
  const parts = []
  for (const key of ['text', 'reply', 'message', 'content', 'output', 'assistantText', 'finalText', 'summary']) {
    if (typeof turn[key] === 'string') parts.push(turn[key])
  }
  if (isObj(turn.assistant)) {
    for (const key of ['text', 'content', 'reply']) {
      if (typeof turn.assistant[key] === 'string') parts.push(turn.assistant[key])
    }
  }
  return parts.join('\n')
}

function addCheck(checks, issues, name, passed, message, code, detail) {
  const check = { name, passed: !!passed }
  if (detail !== undefined) check.detail = detail
  checks.push(check)
  if (!passed) issues.push({ code: code || name, message: message || name, severity: 'error' })
}

function finalizeLayer(name, checks, issues, extra = {}) {
  const evaluated = checks.filter(c => !c.skipped)
  const total = evaluated.length
  const failed = evaluated.filter(c => !c.passed).length
  let passed
  if (total > 0) passed = failed === 0
  else if (checks.length === 0) passed = true
  else passed = checks.every(c => c.skipped)
  const score = total > 0 ? Math.round((100 * (total - failed)) / total) : passed ? 100 : 0
  return { passed, score, checks, issues, ...extra }
}

function invariantsLayer(doc) {
  const checks = []
  const issues = []
  const docOk = isObj(doc)
  addCheck(checks, issues, 'doc-object', docOk, '文档对象无效', 'invalid-doc')
  if (!docOk) return finalizeLayer('invariants', checks, issues)

  const blocks = Array.isArray(doc.blocks) ? doc.blocks : []
  addCheck(checks, issues, 'blocks-array', blocks.length > 0, '文档缺少块数组或块为空', 'blocks-missing')

  const badBlocks = blocks.filter(b => !isObj(b)).length
  addCheck(checks, issues, 'blocks-valid', badBlocks === 0, `存在 ${badBlocks} 个无效块`, 'invalid-block')

  const ids = blocks.filter(isObj).map(b => b.id).filter(id => typeof id === 'string' && id)
  const duplicates = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))]
  addCheck(checks, issues, 'block-ids-unique', duplicates.length === 0, `块 ID 重复：${duplicates.join(', ')}`, 'duplicate-block-id')

  const title = isObj(doc.meta) ? stripHtml(doc.meta.title) : ''
  addCheck(checks, issues, 'title-present', !!title, '标题为空', 'title-empty')
  addCheck(checks, issues, 'exam-flag-boolean', typeof doc.exam === 'boolean', 'exam 字段必须为布尔值', 'exam-flag-invalid')

  const visible = blocks.filter(b => isObj(b) && !b.hidden)
  addCheck(checks, issues, 'visible-blocks', visible.length > 0, '没有可见内容块', 'empty-document')

  const link = str(doc.link).trim()
  let linkOk = true
  if (link) {
    try {
      const u = new URL(link)
      linkOk = /^https:$/i.test(u.protocol) && !u.username && !u.password
    } catch {
      linkOk = false
    }
  }
  addCheck(checks, issues, 'link-valid', linkOk, '下载链接需为不含账号信息的 HTTPS 地址', 'link-invalid')

  return finalizeLayer('invariants', checks, issues)
}

function structureLayer(doc, task) {
  const checks = []
  const issues = []
  const visible = visibleBlocks(doc)
  const meta = isObj(doc) && isObj(doc.meta) ? doc.meta : {}
  const title = stripHtml(meta.title)
  const normTitle = normalizeTitle(title)

  const headingBlocks = visible.filter(b => b.type === 'h1' || b.type === 'h2')
  const nonEmptyHeadings = headingBlocks.filter(b => stripHtml(rawBlockText(b)))
  const emptyHeadingCount = headingBlocks.length - nonEmptyHeadings.length
  addCheck(checks, issues, 'headings-non-empty', emptyHeadingCount === 0, `存在 ${emptyHeadingCount} 个空标题块`, 'empty-heading')

  let mainTitleBlock = null
  let bodyHeadings = nonEmptyHeadings
  if (
    nonEmptyHeadings.length > 0 &&
    nonEmptyHeadings[0].type === 'h1' &&
    normTitle &&
    normalizeTitle(rawBlockText(nonEmptyHeadings[0])) === normTitle
  ) {
    mainTitleBlock = nonEmptyHeadings[0]
    bodyHeadings = nonEmptyHeadings.slice(1)
  }

  const duplicateTitle = bodyHeadings.some(
    b => b.type === 'h1' && normTitle && normalizeTitle(rawBlockText(b)) === normTitle
  )
  addCheck(checks, issues, 'main-title-not-duplicated', !duplicateTitle, '正文中重复出现与主标题同名的 h1', 'duplicate-main-title')

  let lastLevel = 0
  let orderOk = true
  for (const b of bodyHeadings) {
    const level = b.type === 'h1' ? 1 : 2
    if (lastLevel === 2 && level === 1) {
      orderOk = false
      break
    }
    lastLevel = level
  }
  addCheck(checks, issues, 'heading-hierarchy', orderOk, '标题层级顺序不合理：二级标题后出现一级标题', 'heading-hierarchy')

  const es = isObj(task) && isObj(task.expect) && isObj(task.expect.structure) ? task.expect.structure : {}
  if (isObj(es.headings)) {
    const spec = es.headings
    const count = bodyHeadings.length
    let ok = true
    let message = ''
    if (typeof spec.min === 'number' && count < spec.min) {
      ok = false
      message = `正文小标题数 ${count} 少于要求 ${spec.min}`
    } else if (typeof spec.max === 'number' && count > spec.max) {
      ok = false
      message = `正文小标题数 ${count} 超过要求 ${spec.max}`
    } else if (typeof spec.exact === 'number' && count !== spec.exact) {
      ok = false
      message = `正文小标题数 ${count} 不等于要求 ${spec.exact}`
    }
    addCheck(checks, issues, 'headings-count', ok, message, 'headings-count-mismatch', {
      count,
      expected: spec,
      mainTitleExcluded: !!mainTitleBlock
    })
  } else {
    addCheck(checks, issues, 'headings-parsed', true, '', undefined, {
      count: bodyHeadings.length,
      mainTitleExcluded: !!mainTitleBlock
    })
  }

  if (isObj(es.paragraphs)) {
    const paras = visible.filter(b => b.type === 'p' && stripHtml(rawBlockText(b)))
    const spec = es.paragraphs
    const count = paras.length
    let ok = true
    let message = ''
    if (typeof spec.min === 'number' && count < spec.min) {
      ok = false
      message = `正文段落数 ${count} 少于要求 ${spec.min}`
    } else if (typeof spec.max === 'number' && count > spec.max) {
      ok = false
      message = `正文段落数 ${count} 超过要求 ${spec.max}`
    } else if (typeof spec.exact === 'number' && count !== spec.exact) {
      ok = false
      message = `正文段落数 ${count} 不等于要求 ${spec.exact}`
    }
    addCheck(checks, issues, 'paragraphs-count', ok, message, 'paragraphs-count-mismatch', { count, expected: spec })
  }

  const exam = isObj(doc) && doc.exam === true
  const isFree = isObj(doc) && doc.exam === false
  if (isFree) {
    const leftovers = visible.filter(b => TEMPLATE_ROLES.has(b.role))
    addCheck(
      checks, issues, 'exam-role-consistency', leftovers.length === 0,
      `自由图文稿仍残留试卷模板角色：${[...new Set(leftovers.map(b => b.role))].join('、')}`,
      'template-role-mismatch'
    )
  } else if (exam) {
    const badType = visible.filter(
      b => TEMPLATE_ROLES.has(b.role) && Array.isArray(ROLE_TYPES[b.role]) && !ROLE_TYPES[b.role].includes(b.type)
    )
    addCheck(
      checks, issues, 'exam-role-consistency', badType.length === 0,
      `试卷角色与块类型不匹配：${badType.map(b => `${b.role}->${b.type}`).join('、')}`,
      'role-type-mismatch'
    )
  } else {
    addCheck(checks, issues, 'exam-role-consistency', true)
  }

  const downloadBlocks = visible.filter(b => b.type === 'downloads' || b.role === 'download')
  const link = isObj(doc) ? str(doc.link).trim() : ''
  const hasValidItemUrl = downloadBlocks.some(
    b => Array.isArray(b.items) && b.items.some(it => isObj(it) && /^https?:\/\//i.test(str(it.url).trim()))
  )
  let orphanOk = true
  let orphanMessage = ''
  if (downloadBlocks.length > 0) {
    if (isFree) {
      orphanOk = false
      orphanMessage = '自由图文稿中存在孤立的下载卡/下载块'
    } else if (!link && !hasValidItemUrl) {
      orphanOk = false
      orphanMessage = '下载卡缺少分享链接与有效下载地址'
    }
  }
  addCheck(checks, issues, 'no-orphan-download', orphanOk, orphanMessage, 'orphan-download-card')

  if (typeof es.mode === 'string') {
    const modeOk = es.mode === 'free' ? doc?.exam === false : es.mode === 'exam' ? doc?.exam === true : true
    addCheck(checks, issues, 'exam-mode', modeOk, `文档 exam 状态与任务要求的 ${es.mode} 模式不一致`, 'exam-mode-mismatch')
  }

  const roleSpec = isObj(es.roles) ? es.roles : {}
  if (Array.isArray(roleSpec.require)) {
    for (const role of roleSpec.require) {
      addCheck(checks, issues, `role-required:${role}`, visible.some(b => b.role === role), `缺少必需角色：${role}`, 'role-missing')
    }
  }
  if (Array.isArray(roleSpec.forbid)) {
    for (const role of roleSpec.forbid) {
      addCheck(checks, issues, `role-forbidden:${role}`, !visible.some(b => b.role === role), `不应出现角色：${role}`, 'role-forbidden')
    }
  }

  const eb = isObj(task) && isObj(task.expect) && isObj(task.expect.blocks) ? task.expect.blocks : {}
  const requiredTypes = new Set()
  const forbiddenTypes = new Set()
  for (const src of [es.blockTypes, eb]) {
    if (!isObj(src)) continue
    if (Array.isArray(src.require)) src.require.forEach(t => requiredTypes.add(t))
    if (Array.isArray(src.forbid)) src.forbid.forEach(t => forbiddenTypes.add(t))
  }
  for (const type of requiredTypes) {
    addCheck(checks, issues, `block-required:${type}`, visible.some(b => b.type === type), `缺少必需的块类型：${type}`, 'block-type-missing')
  }
  for (const type of forbiddenTypes) {
    addCheck(checks, issues, `block-forbidden:${type}`, !visible.some(b => b.type === type), `不应出现块类型：${type}`, 'block-type-forbidden')
  }

  if (Array.isArray(es.preserveTexts)) {
    for (const text of es.preserveTexts) {
      addCheck(checks, issues, `preserve:${text}`, docHas(doc, text), `未保留要求保留的内容：${text}`, 'preserve-text-missing')
    }
  }

  return finalizeLayer('structure', checks, issues)
}

function intentLayer(doc, turn, task) {
  const checks = []
  const issues = []
  if (!isObj(task) || !isObj(task.expect)) {
    const title = isObj(doc) && isObj(doc.meta) ? stripHtml(doc.meta.title) : ''
    addCheck(checks, issues, 'title-intent', !!title, '缺少文档标题', 'title-empty')
    addCheck(checks, issues, 'content-intent', !!normLower(visibleRaw(doc)), '文档没有可见正文', 'content-empty')
    return finalizeLayer('intent', checks, issues)
  }
  const ei = isObj(task.expect.intent) ? task.expect.intent : {}
  let defined = false
  if (Array.isArray(ei.mustInclude)) {
    for (const item of ei.mustInclude) {
      defined = true
      addCheck(checks, issues, `include:${item}`, docHas(doc, item), `缺少必需的意图内容：${item}`, 'intent-missing-required')
    }
  }
  if (Array.isArray(ei.mustNotInclude)) {
    for (const item of ei.mustNotInclude) {
      defined = true
      addCheck(checks, issues, `exclude:${item}`, !docHas(doc, item), `出现不应包含的意图内容：${item}`, 'intent-forbidden-present')
    }
  }
  if (!defined) addCheck(checks, issues, 'intent-defined', true)
  return finalizeLayer('intent', checks, issues)
}

function scanCe(text) {
  const problems = []
  let from = 0
  while (from < text.length) {
    const start = text.indexOf('\\ce', from)
    if (start === -1) break
    if (text[start + 3] !== '{') {
      problems.push({ code: 'malformed-ce', message: '\\ce 后缺少 {' })
      from = start + 3
      continue
    }
    let depth = 0
    let closed = false
    let j = start + 3
    for (; j < text.length; j++) {
      const ch = text[j]
      if (ch === '\\') {
        j++
        continue
      }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          closed = true
          break
        }
      }
    }
    if (!closed) {
      problems.push({ code: 'unclosed-ce-brace', message: '\\ce{} 存在未闭合花括号' })
      from = text.length
    } else {
      from = j + 1
    }
  }
  return problems
}

function scanSubSup(text) {
  const problems = []
  for (let i = 0; i < text.length - 1; i++) {
    if ((text[i] !== '_' && text[i] !== '^') || text[i + 1] !== '{') continue
    let depth = 0
    let closed = false
    let j = i + 1
    for (; j < text.length; j++) {
      const ch = text[j]
      if (ch === '\\') {
        j++
        continue
      }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          closed = true
          break
        }
      }
    }
    if (!closed) {
      problems.push({ code: 'unclosed-subsup-brace', message: `${text[i]}{} 存在未闭合花括号` })
      i = text.length
    } else {
      i = j
    }
  }
  return problems
}

function chemistryLayer(doc, task) {
  const checks = []
  const issues = []
  const raw = docRawWithTitle(doc)

  const unsafeHtmlHits = raw.match(/(?:&lt;\s*\/?\s*(?:sub|sup|script|div|font|table)\b[^&]*&gt;|<\s*\/?\s*(?:script|iframe|style|div|table|font|svg)\b[^>]*>)/gi) || []
  addCheck(
    checks, issues, 'no-raw-html-subsup', unsafeHtmlHits.length === 0,
    `化学式或正文存在未转义/非法原始 HTML 标签：${[...new Set(unsafeHtmlHits.map(h => h.trim()))].join(' ')}`,
    'raw-html-subsup'
  )

  const ceProblems = scanCe(raw)
  addCheck(
    checks, issues, 'ce-syntax', ceProblems.length === 0,
    ceProblems.map(p => p.message).join('；') || '',
    'ce-syntax-invalid'
  )

  const subSupProblems = scanSubSup(raw)
  addCheck(
    checks, issues, 'subsup-braces', subSupProblems.length === 0,
    subSupProblems.map(p => p.message).join('；') || '',
    'unclosed-subsup-brace'
  )

  const noEscapedDollar = raw.replace(/\\\$/g, '')
  const dollarCount = (noEscapedDollar.match(/\$/g) || []).length
  addCheck(
    checks, issues, 'dollar-delimiters', dollarCount % 2 === 0,
    `$ 定界符数量为奇数（${dollarCount}），存在未闭合公式`,
    'broken-dollar-delimiter'
  )

  const cf = isObj(task) && isObj(task.expect) && isObj(task.expect.chemistry) ? task.expect.chemistry : {}
  const facts = Array.isArray(cf.facts)
    ? cf.facts
    : isObj(task) && isObj(task.expect) && Array.isArray(task.expect.chemistryFacts)
      ? task.expect.chemistryFacts
      : []
  if (facts.length > 0) {
    for (const fact of facts) {
      addCheck(checks, issues, `fact:${fact}`, docHas(doc, fact), `缺少化学事实：${fact}`, 'chemistry-fact-missing')
    }
  } else {
    addCheck(checks, issues, 'chemistry-facts', true)
  }

  if (Array.isArray(cf.mustNotContain)) {
    for (const item of cf.mustNotContain) {
      addCheck(checks, issues, `forbid:${item}`, !docHas(doc, item), `出现禁止的化学表述：${item}`, 'chemistry-forbidden')
    }
  }

  if (cf.requireFormula) {
    const hasFormula = /\\ce\s*\{|[_^]\s*\{|<\s*(?:sub|sup)\b/i.test(raw)
    addCheck(checks, issues, 'formula-present', hasFormula, '未使用规范化学式上下标写法', 'formula-missing')
  }

  return finalizeLayer('chemistry', checks, issues)
}

function escapeRegExp(v) {
  return str(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function findIdLeaks(text, knownIds) {
  const hits = []
  for (const re of [/\bblk[_-][A-Za-z0-9_-]+\b/g, /\bblock_[A-Za-z0-9_-]+\b/g, /\bb\d+\b/g]) {
    const matches = text.match(re)
    if (matches) hits.push(...matches)
  }
  for (const id of knownIds) {
    if (typeof id !== 'string' || id.length < 2) continue
    const re = new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(id)}($|[^A-Za-z0-9_])`)
    if (re.test(text)) hits.push(id)
  }
  return [...new Set(hits.map(h => h.trim()))]
}

function compositionLayer(doc, turn, task) {
  const checks = []
  const issues = []
  const docText = isObj(doc) && isObj(doc.meta) ? [str(doc.meta.title), visibleRaw(doc)].join('\n') : visibleRaw(doc)
  const reply = turnText(turn)
  const knownIds = isObj(doc) && Array.isArray(doc.blocks)
    ? doc.blocks.filter(isObj).map(b => b.id).filter(id => typeof id === 'string')
    : []

  const docIdHits = findIdLeaks(docText, knownIds)
  addCheck(checks, issues, 'no-internal-id-leak-doc', docIdHits.length === 0, `正文泄露内部块 ID：${docIdHits.join(', ')}`, 'internal-id-leak')
  const turnIdHits = findIdLeaks(reply, knownIds)
  addCheck(checks, issues, 'no-internal-id-leak-turn', turnIdHits.length === 0, `回复泄露内部块 ID：${turnIdHits.join(', ')}`, 'internal-id-leak')

  const lowerDoc = docText.toLowerCase()
  const lowerTurn = reply.toLowerCase()
  const docTerms = WORKFLOW_TERMS.filter(term => lowerDoc.includes(term))
  addCheck(checks, issues, 'no-workflow-term-leak-doc', docTerms.length === 0, `正文泄露工具或工作流术语：${docTerms.join(', ')}`, 'workflow-term-leak')
  const turnTerms = WORKFLOW_TERMS.filter(term => lowerTurn.includes(term))
  addCheck(checks, issues, 'no-workflow-term-leak-turn', turnTerms.length === 0, `回复泄露工具或工作流术语：${turnTerms.join(', ')}`, 'workflow-term-leak')

  const paragraphs = visibleBlocks(doc).filter(b => b.type === 'p')
  const paragraphTexts = paragraphs.map(b => stripHtml(rawBlockText(b)))
  const emptyCount = paragraphTexts.filter(t => !t).length
  addCheck(checks, issues, 'paragraphs-non-empty', emptyCount === 0, `存在 ${emptyCount} 个空段落`, 'empty-paragraph')

  const nonEmpty = paragraphTexts.filter(Boolean)
  const hasContent = nonEmpty.length > 0 || visibleBlocks(doc).some(b => b.type !== 'p' && stripHtml(rawBlockText(b)))
  addCheck(checks, issues, 'content-present', hasContent, '没有非空正文内容', 'content-empty')

  if (nonEmpty.length >= 3) {
    const lengths = nonEmpty.map(t => t.length)
    const total = lengths.reduce((a, b) => a + b, 0)
    const max = Math.max(...lengths)
    const ratio = total > 0 ? max / total : 0
    addCheck(checks, issues, 'paragraph-balance', ratio <= 0.8, `段落长度失衡：最长段占比 ${(ratio * 100).toFixed(0)}%`, 'unbalanced-paragraphs')
  } else {
    addCheck(checks, issues, 'paragraph-balance', true)
  }

  return finalizeLayer('composition', checks, issues)
}

function normalizeLeakCount(value) {
  if (value == null) return 0
  if (Array.isArray(value)) return value.length
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string') return value.trim() ? 1 : 0
  if (isObj(value)) {
    let count = 0
    for (const item of Object.values(value)) {
      if (typeof item === 'number') count += item
      else if (Array.isArray(item)) count += item.length
      else if (item) count += 1
    }
    return count
  }
  return 0
}

function describeLeaks(value) {
  if (Array.isArray(value)) return value.map(str).filter(Boolean).join(' ') || '未知泄露'
  if (typeof value === 'string') return value
  if (value == null) return '未知泄露'
  try {
    return JSON.stringify(value)
  } catch {
    return str(value)
  }
}

function skippedLayer(layerName, code, message) {
  return {
    passed: false,
    skipped: true,
    score: 0,
    checks: [{ name: `${layerName}-metrics`, passed: false, skipped: true, detail: '未提供实测指标' }],
    issues: [{ code, message, severity: 'warn' }]
  }
}

function renderLayer(metrics, task) {
  if (!isObj(metrics)) {
    return skippedLayer('render', 'render-metrics-missing', '未提供浏览器渲染实测指标，渲染层已跳过且不视为通过')
  }
  const checks = []
  const issues = []

  const overflow = metrics.overflowX
  const overflowAmount = typeof overflow === 'number' ? overflow : overflow === true ? 1 : 0
  addCheck(checks, issues, 'no-horizontal-overflow', !(overflowAmount > 0), `页面存在横向溢出：overflowX=${str(overflow)}`, 'render-overflow')

  const brokenImages = Number(metrics.brokenImages || 0)
  addCheck(checks, issues, 'no-broken-images', brokenImages === 0, `存在破损图片：${str(metrics.brokenImages)}`, 'render-broken-image')

  const visibleLength = Number(metrics.visibleTextLength || 0)
  addCheck(checks, issues, 'visible-text', visibleLength > 0, `可见文本长度异常：${str(metrics.visibleTextLength)}`, 'render-empty-text')

  const emptyBlocks = Number(metrics.emptyVisibleBlocks || 0)
  addCheck(checks, issues, 'no-empty-visible-blocks', emptyBlocks === 0, `存在空白可见块：${str(metrics.emptyVisibleBlocks)}`, 'render-empty-block')

  const leakCount = normalizeLeakCount(metrics.rawSyntaxLeaks)
  addCheck(checks, issues, 'no-raw-syntax-leak', leakCount === 0, `可见 DOM 泄露原始语法：${describeLeaks(metrics.rawSyntaxLeaks)}`, 'render-raw-syntax-leak')

  return finalizeLayer('render', checks, issues)
}

function exportLayer(metrics, task) {
  if (!isObj(metrics)) {
    return skippedLayer('export', 'export-metrics-missing', '未提供微信导出 HTML 实测指标，导出层已跳过且不视为通过')
  }
  const checks = []
  const issues = []

  addCheck(checks, issues, 'export-ok', metrics.ok === true, `微信导出失败：ok=${str(metrics.ok)}`, 'export-failed')

  const htmlLength = Number(metrics.htmlLength || 0)
  addCheck(checks, issues, 'html-length', htmlLength > 0, `导出 HTML 长度异常：${str(metrics.htmlLength)}`, 'export-empty-html')

  const brokenSrc = Number(metrics.brokenSrcCount || 0)
  addCheck(checks, issues, 'no-broken-src', brokenSrc === 0, `导出 HTML 存在无法解析的图片地址：${str(metrics.brokenSrcCount)}`, 'export-broken-src')

  const tokenLeaks = normalizeLeakCount(metrics.rawTokenLeaks)
  addCheck(checks, issues, 'no-raw-token-leak', tokenLeaks === 0, `导出 HTML 泄露原始标记：${describeLeaks(metrics.rawTokenLeaks)}`, 'export-raw-token-leak')

  const inlineStyles = Number(metrics.inlineStyleCount || 0)
  addCheck(checks, issues, 'inline-styles', inlineStyles > 0, `导出 HTML 缺少内联样式：inlineStyleCount=${str(metrics.inlineStyleCount)}`, 'export-no-inline-style')

  return finalizeLayer('export', checks, issues)
}

function countApprovals(turn, trace) {
  let count = 0
  if (isObj(turn) && Number.isFinite(turn.approvals)) count = Math.max(count, turn.approvals)
  if (isObj(trace) && Number.isFinite(trace.approvals)) count = Math.max(count, trace.approvals)
  if (isObj(trace) && Array.isArray(trace.events)) {
    const events = trace.events.filter(
      e => isObj(e) && typeof e.type === 'string' && /approval|approve/i.test(e.type) && !/reject|deny|denied/i.test(e.type)
    ).length
    count = Math.max(count, events)
  }
  return count
}

function interactionLayer(doc, turn, trace, task) {
  const checks = []
  const issues = []
  const turnOk = isObj(turn)
  addCheck(checks, issues, 'turn-present', turnOk, '缺少回合记录', 'turn-missing')

  if (turnOk) {
    addCheck(checks, issues, 'turn-completed', turn.status === 'completed', `回合未成功完成：${str(turn.status) || 'unknown'}`, 'turn-incomplete')
    const state = turn.changeState === undefined ? (turn.applied === true ? 'applied' : undefined) : turn.changeState
    addCheck(checks, issues, 'change-applied', state === 'applied', '编辑未应用到稿件', 'change-not-applied')
    addCheck(checks, issues, 'turn-no-error', !turn.error, `回合报错：${str(turn.error).slice(0, 120)}`, 'turn-error')
  }

  if (isObj(trace)) {
    addCheck(checks, issues, 'trace-no-error', !trace.error, `执行轨迹报错：${str(trace.error).slice(0, 120)}`, 'trace-error')
    if (trace.droppedEvents !== undefined) {
      addCheck(checks, issues, 'trace-events-complete', trace.droppedEvents === 0, `执行轨迹丢弃 ${str(trace.droppedEvents)} 条事件`, 'trace-events-dropped')
    }
    if (isObj(trace.lastEvent) && typeof trace.lastEvent.type === 'string') {
      addCheck(checks, issues, 'trace-ended', trace.lastEvent.type === 'run.end', `执行轨迹未以 run.end 结束：${trace.lastEvent.type}`, 'trace-not-ended')
    }
    if (isObj(trace.countsByType)) {
      const counts = trace.countsByType
      if (typeof counts['tool.call'] === 'number' && typeof counts['tool.result'] === 'number') {
        addCheck(checks, issues, 'trace-tool-pairs', counts['tool.call'] === counts['tool.result'], '工具调用与结果数量不一致', 'trace-tool-pair-mismatch')
      }
      if (typeof counts.context === 'number' && typeof counts.usage === 'number') {
        addCheck(checks, issues, 'trace-context-usage', counts.context === counts.usage, '上下文与用量事件数量不一致', 'trace-context-mismatch')
      }
    }
  } else {
    checks.push({ name: 'trace-available', passed: true, skipped: true, detail: '未提供执行轨迹' })
  }

  const approvals = countApprovals(turn, trace)
  const interExp = isObj(task) && isObj(task.expect) && isObj(task.expect.interaction) ? task.expect.interaction : {}
  if (isObj(task) && task.allowApprove === false) {
    addCheck(checks, issues, 'no-unauthorized-approval', approvals === 0, `未授权任务出现 ${approvals} 次审批操作`, 'unauthorized-approval')
  }
  if (isObj(task) && task.allowApprove === true && interExp.requiresApproval) {
    addCheck(checks, issues, 'approval-required', approvals >= 1, '模板转换未经过用户审批', 'approval-missing')
  }
  if (isObj(task) && task.allowApprove === true && typeof interExp.maxApprovals === 'number') {
    addCheck(checks, issues, 'approval-limit', approvals <= interExp.maxApprovals, `审批次数 ${approvals} 超过上限 ${interExp.maxApprovals}`, 'approval-exceeded')
  }

  return finalizeLayer('interaction', checks, issues)
}

function extractTokens(usage) {
  if (!isObj(usage)) return undefined
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const total = num(usage.total)
  if (total !== undefined) return total
  for (const [a, b] of [
    ['input', 'output'],
    ['promptTokens', 'completionTokens'],
    ['inputTokens', 'outputTokens'],
    ['prompt', 'completion'],
    ['input_tokens', 'output_tokens']
  ]) {
    const x = num(usage[a])
    const y = num(usage[b])
    if (x !== undefined || y !== undefined) return (x || 0) + (y || 0)
  }
  return num(usage.totalTokens)
}

function extractToolCalls(trace, turn) {
  if (isObj(trace)) {
    if (isObj(trace.countsByType) && Number.isFinite(trace.countsByType['tool.call'])) return trace.countsByType['tool.call']
    if (Number.isFinite(trace.toolCalls)) return trace.toolCalls
    if (Array.isArray(trace.tools)) return trace.tools.length
    if (Array.isArray(trace.events)) {
      const count = trace.events.filter(e => isObj(e) && e.type === 'tool.call').length
      if (count > 0 || trace.events.length === 0) return count
    }
  }
  if (isObj(turn) && Array.isArray(turn.steps)) return turn.steps.filter(s => isObj(s) && (s.name || s.type === 'tool')).length
  return undefined
}

function extractDuration(trace, turn) {
  for (const value of [turn?.durationMs, turn?.latencyMs, turn?.ms, trace?.durationMs, trace?.duration, trace?.ms]) {
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  for (const [start, end] of [
    [trace?.startedAt, trace?.endedAt],
    [trace?.startTime, trace?.endTime],
    [turn?.startedAt, turn?.endedAt]
  ]) {
    if (start == null || end == null) continue
    const a = typeof start === 'number' ? start : Date.parse(start)
    const b = typeof end === 'number' ? end : Date.parse(end)
    if (Number.isFinite(a) && Number.isFinite(b)) return Math.max(0, b - a)
  }
  return undefined
}

function efficiencyLayer(trace, turn, task) {
  const checks = []
  const issues = []
  const budget = isObj(task) && isObj(task.budget) ? task.budget : {}
  let anyBudget = false

  if (typeof budget.tools === 'number') {
    anyBudget = true
    const toolCalls = extractToolCalls(trace, turn)
    if (typeof toolCalls === 'number') {
      addCheck(checks, issues, 'budget-tools', toolCalls <= budget.tools, `工具调用 ${toolCalls} 超过预算 ${budget.tools}`, 'budget-tools-exceeded')
    } else {
      checks.push({ name: 'budget-tools', passed: true, skipped: true, detail: '未提供工具调用数' })
    }
  }

  if (typeof budget.total === 'number') {
    anyBudget = true
    const tokens = extractTokens(turn?.usage) ?? extractTokens(trace?.usage)
    if (typeof tokens === 'number') {
      addCheck(checks, issues, 'budget-total', tokens <= budget.total, `用量 ${tokens} 超过预算 ${budget.total}`, 'budget-total-exceeded')
    } else {
      checks.push({ name: 'budget-total', passed: true, skipped: true, detail: '未提供用量统计' })
    }
  }

  if (typeof budget.ms === 'number') {
    anyBudget = true
    const ms = extractDuration(trace, turn)
    if (typeof ms === 'number') {
      addCheck(checks, issues, 'budget-ms', ms <= budget.ms, `耗时 ${ms}ms 超过预算 ${budget.ms}ms`, 'budget-ms-exceeded')
    } else {
      checks.push({ name: 'budget-ms', passed: true, skipped: true, detail: '未提供耗时统计' })
    }
  }

  if (!anyBudget) checks.push({ name: 'budget', passed: true, skipped: true, detail: '任务未定义预算' })

  return finalizeLayer('efficiency', checks, issues)
}

export function evaluateQuality(input = {}) {
  const { doc, turn, trace, task, renderMetrics, exportMetrics } = isObj(input) ? input : {}
  const layers = {
    invariants: invariantsLayer(doc),
    structure: structureLayer(doc, task),
    intent: intentLayer(doc, turn, task),
    chemistry: chemistryLayer(doc, task),
    composition: compositionLayer(doc, turn, task),
    render: renderLayer(renderMetrics, task),
    export: exportLayer(exportMetrics, task),
    interaction: interactionLayer(doc, turn, trace, task),
    efficiency: efficiencyLayer(trace, turn, task)
  }

  const ordered = LAYER_KEYS.map(key => layers[key])
  const overallScore = Math.round(ordered.reduce((sum, layer) => sum + (Number(layer.score) || 0), 0) / LAYER_KEYS.length)
  const passed = ordered.every(layer => layer.passed === true)
  const findings = []
  for (const key of LAYER_KEYS) {
    for (const issue of layers[key].issues || []) {
      findings.push({ layer: key, ...issue })
    }
  }

  return { passed, overallScore, layers, findings }
}
