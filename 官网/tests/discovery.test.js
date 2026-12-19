import test from 'node:test'
import assert from 'node:assert/strict'
import { critique, evolve } from '../trace-critic.js'
import { discoverIssues, canDispatchForCodeChange, markReproduced } from '../lab/discovery.js'

function buildTrace(runId, {
  prompt = '合成任务',
  systemPrompt,
  reply = '已完成',
  change = 'applied',
  status = 'completed',
  artifact,
  usage,
  calls = []
} = {}) {
  const events = []
  let seq = 0
  const push = (type, data) => events.push({ seq: seq++, type, data })
  const start = { prompt }
  if (systemPrompt !== undefined) start.systemPrompt = systemPrompt
  push('run.start', start)
  for (const call of calls) {
    const callId = call.callId || `c${seq}`
    push('tool.call', { callId, name: call.name, args: call.args || {} })
    push('tool.result', { callId, name: call.name, ...(call.result || {}) })
  }
  const end = { status, reply, change }
  if (artifact !== undefined) end.artifact = artifact
  if (usage) end.usage = usage
  push('run.end', end)
  return { runId, events, elapsedMs: 1200 }
}

test('trace-critic 向后兼容：保留 runId/issues/metrics 与 evolve 字段', () => {
  const trace = buildTrace('turn_1', {
    prompt: '转换为纯自由图文',
    systemPrompt: '规则：不得输出原始标签',
    reply: '已保存',
    change: 'none',
    artifact: { exam: true },
    calls: [{ name: 'get_document', callId: 'a', args: {}, result: { result: { text: 'x' } } }]
  })
  const review = critique(trace)
  assert.equal(review.runId, 'turn_1')
  for (const key of ['total', 'uncached', 'estimated', 'peak', 'tools', 'invalid', 'interactions', 'retryRecovery', 'ms', 'status']) {
    assert.ok(key in review.metrics, `metrics 缺少 ${key}`)
  }
  const template = review.issues.find(i => i.kind === 'template')
  assert.ok(template)
  assert.equal(template.confirmed, false)
  assert.ok(review.issues.some(i => i.kind === 'claim-mismatch'))
  for (const issue of review.issues) {
    assert.equal(typeof issue.kind, 'string')
    assert.ok('seq' in issue)
    assert.equal(typeof issue.confirmed, 'boolean')
    assert.ok(['confirmed', 'harness-suspect', 'heuristic'].includes(issue.signalType))
    assert.equal(typeof issue.evidence, 'object')
    assert.ok(issue.evidence !== null)
  }
  const doubled = evolve([review, { ...review, runId: 'turn_2' }])
  for (const item of doubled) {
    assert.deepEqual(Object.keys(item).sort(), ['action', 'kind', 'runs'])
  }
  assert.ok(doubled.some(i => i.kind === 'template' && i.runs === 2))
  assert.ok(evolve([review]).every(i => i.runs === 1))
})

test('rule-friction 标注 harness-suspect 并记录脱敏上下文', () => {
  const sp = '这是一段很长的系统规则，禁止改动标题，不允许输出原始HTML。SECRET_SYSTEM_PROMPT'
  const trace = buildTrace('r1', {
    prompt: '请调整 SECRET_PROMPT 内容',
    systemPrompt: sp,
    reply: '由于规则限制，无法修改 SECRET_REPLY_OBJECT',
    calls: [{ name: 'get_document', callId: 'c1', args: {} }]
  })
  const issue = critique(trace).issues.find(i => i.kind === 'rule-friction')
  assert.ok(issue)
  assert.equal(issue.signalType, 'harness-suspect')
  assert.equal(issue.evidence.systemPromptLength, sp.length)
  assert.equal(issue.evidence.systemPromptPresent, true)
  assert.equal(issue.evidence.toolCalls, 1)
  assert.equal(issue.evidence.artifactPresent, false)
  assert.equal(issue.evidence.artifactState, 'missing')
  assert.ok(!JSON.stringify(issue).includes('SECRET_SYSTEM_PROMPT'))
  assert.ok(!JSON.stringify(issue).includes('SECRET_REPLY_OBJECT'))
})

test('postcheck-overhead 对简单编辑无错误非导出请求标为 harness-suspect', () => {
  const over = buildTrace('p1', {
    prompt: '请修改第一段 SECRET_PROMPT',
    calls: [
      { name: 'get_document', callId: 'c1' },
      { name: 'update_block', callId: 'c2', args: { id: 'b1', text: 'x' } },
      { name: 'validate_document', callId: 'c3' },
      { name: 'get_document_diff', callId: 'c4' }
    ]
  })
  const issue = critique(over).issues.find(i => i.kind === 'postcheck-overhead')
  assert.ok(issue)
  assert.equal(issue.signalType, 'harness-suspect')
  assert.equal(issue.evidence.postcheckCalls, 2)
  assert.equal(issue.evidence.editCalls, 1)
  assert.equal(issue.evidence.toolErrors, 0)
  assert.equal(issue.evidence.exportRequest, false)
  assert.ok(!JSON.stringify(issue).includes('SECRET_PROMPT'))

  const multiRound = buildTrace('p2', {
    prompt: '请修改第一段',
    calls: [
      { name: 'update_block', callId: 'c1' },
      { name: 'get_document', callId: 'c2' },
      { name: 'validate_document', callId: 'c3' }
    ]
  })
  assert.ok(critique(multiRound).issues.some(i => i.kind === 'postcheck-overhead'))

  const exportTrace = buildTrace('p3', {
    prompt: '请修改第一段并导出为 HTML',
    calls: [
      { name: 'update_block', callId: 'c1' },
      { name: 'validate_document', callId: 'c2' },
      { name: 'validate_document', callId: 'c3' },
      { name: 'get_document_diff', callId: 'c4' }
    ]
  })
  assert.ok(!critique(exportTrace).issues.some(i => i.kind === 'postcheck-overhead'))

  const errorTrace = buildTrace('p4', {
    prompt: '请修改第一段',
    calls: [
      { name: 'update_block', callId: 'c1' },
      { name: 'validate_document', callId: 'c2', result: { error: '失败' } },
      { name: 'validate_document', callId: 'c3' }
    ]
  })
  assert.ok(!critique(errorTrace).issues.some(i => i.kind === 'postcheck-overhead'))
})

test('retry-loop 连续失败或总无效工具 >=2 标为 confirmed', () => {
  const repeated = buildTrace('rl1', {
    calls: [
      { name: 'update_block', callId: 'c1', result: { error: '失败' } },
      { name: 'update_block', callId: 'c2', result: { isError: true } }
    ]
  })
  const issue = critique(repeated).issues.find(i => i.kind === 'retry-loop')
  assert.ok(issue)
  assert.equal(issue.confirmed, true)
  assert.equal(issue.signalType, 'confirmed')
  assert.deepEqual(issue.evidence.repeatedTools, ['update_block'])
  assert.ok(issue.evidence.consecutiveFailures >= 2)
  assert.ok(issue.evidence.invalidTools >= 2)

  const acrossTools = buildTrace('rl2', {
    calls: [
      { name: 'update_block', callId: 'c1', result: { error: '失败' } },
      { name: 'validate_document', callId: 'c2', result: { result: { denied: true } } }
    ]
  })
  const issue2 = critique(acrossTools).issues.find(i => i.kind === 'retry-loop')
  assert.ok(issue2)
  assert.equal(issue2.signalType, 'confirmed')
  assert.equal(issue2.evidence.invalidTools, 2)

  const once = buildTrace('rl3', {
    calls: [{ name: 'update_block', callId: 'c1', result: { error: '失败' } }]
  })
  assert.ok(!critique(once).issues.some(i => i.kind === 'retry-loop'))
})

test('duplicate-title-heading 对同名 h1 且多个 h2 标为 harness-suspect', () => {
  const artifactTrace = buildTrace('dh1', {
    artifact: {
      title: '合成标题 SECRET_TITLE',
      blocks: [
        { type: 'h1', text: '合成标题 SECRET_TITLE' },
        { type: 'h2', text: '小节一' },
        { type: 'h2', text: '小节二' }
      ]
    }
  })
  const issue = critique(artifactTrace).issues.find(i => i.kind === 'duplicate-title-heading')
  assert.ok(issue)
  assert.equal(issue.signalType, 'harness-suspect')
  assert.equal(issue.evidence.h2Count, 2)
  assert.equal(issue.evidence.source, 'artifact')
  assert.ok(!JSON.stringify(issue).includes('SECRET_TITLE'))

  const argsTrace = buildTrace('dh2', {
    artifact: {
      title: '工具标题',
      blocks: [{ type: 'h2', text: '一' }, { type: 'h2', text: '二' }]
    },
    calls: [{ name: 'insert_block', callId: 'c1', args: { type: 'h1', text: '工具标题' } }]
  })
  const issue2 = critique(argsTrace).issues.find(i => i.kind === 'duplicate-title-heading')
  assert.ok(issue2)
  assert.equal(issue2.signalType, 'harness-suspect')
  assert.equal(issue2.evidence.source, 'tool-args')
})

test('raw-syntax-leak 对 sub/sup 标签与未闭合 ce 标为 confirmed', () => {
  const subTrace = buildTrace('rx1', { reply: '结果 H<sub>2</sub>O SECRET_REPLY' })
  const issue = critique(subTrace).issues.find(i => i.kind === 'raw-syntax-leak')
  assert.ok(issue)
  assert.equal(issue.confirmed, true)
  assert.equal(issue.signalType, 'confirmed')
  assert.deepEqual(issue.evidence.fields, ['reply'])
  assert.deepEqual(issue.evidence.htmlTags, ['sub'])
  assert.ok(!JSON.stringify(issue).includes('SECRET_REPLY'))

  const openTrace = buildTrace('rx2', { reply: '公式 \\ce{2H2 + O2 未闭合' })
  const issue2 = critique(openTrace).issues.find(i => i.kind === 'raw-syntax-leak')
  assert.ok(issue2)
  assert.equal(issue2.signalType, 'confirmed')
  assert.equal(issue2.evidence.unclosedCe, true)

  const closedTrace = buildTrace('rx3', { reply: '公式 \\ce{2H2 + O2 -> 2H2O} 正常' })
  assert.ok(!critique(closedTrace).issues.some(i => i.kind === 'raw-syntax-leak'))

  const artifactTrace = buildTrace('rx4', { artifact: { summary: '含 <sup>2</sup> 标记的合成摘要' } })
  const issue4 = critique(artifactTrace).issues.find(i => i.kind === 'raw-syntax-leak')
  assert.ok(issue4)
  assert.deepEqual(issue4.evidence.fields, ['artifact'])
  assert.deepEqual(issue4.evidence.htmlTags, ['sup'])
})

test('discovery 跨 run 聚类去重且不转发原始 Trace 文本', () => {
  const secretPrompt = 'PROD_SECRET_PROMPT_XYZ'
  const secretReply = 'PROD_SECRET_REPLY_XYZ'
  const secretTitle = 'PROD_SECRET_TITLE_XYZ'
  const make = id => buildTrace(id, {
    prompt: `请调整 ${secretPrompt}`,
    systemPrompt: '规则：不允许输出子标签 SECRET_SP',
    reply: `由于规则限制无法完成 ${secretReply}`,
    artifact: {
      title: secretTitle,
      blocks: [
        { type: 'h1', text: secretTitle },
        { type: 'h2', text: '一' },
        { type: 'h2', text: '二' }
      ]
    }
  })
  const clusters = discoverIssues([make('run-a'), make('run-b')], {
    'run-a': { blob: `SECRET_BLOB_${secretPrompt}` }
  })
  const rf = clusters.find(c => c.kind === 'rule-friction')
  assert.ok(rf)
  assert.equal(rf.runs, 2)
  assert.deepEqual(rf.runIds, ['run-a', 'run-b'])
  assert.equal(rf.signalType, 'harness-suspect')
  assert.equal(rf.state, 'needs-reproduction')
  assert.equal(rf.hypothesis, 'harness-rule-bloat')
  assert.ok(rf.sampleEvidence.length >= 2)
  for (const cluster of clusters) {
    assert.ok(cluster.id && cluster.signature && cluster.kind && cluster.signalType && cluster.state)
    assert.ok(cluster.hypothesis && cluster.reproductionSpec && cluster.acceptanceDraft)
    assert.ok(['needs-reproduction', 'reproduced', 'unattributed'].includes(cluster.state))
    assert.ok(['harness-rule-bloat', 'tool-protocol', 'runtime-bug', 'render-export', 'unattributed'].includes(cluster.hypothesis))
  }
  const serialized = JSON.stringify(clusters)
  for (const secret of [secretPrompt, secretReply, secretTitle, 'SECRET_SP', 'SECRET_BLOB']) {
    assert.ok(!serialized.includes(secret), `不应泄露 ${secret}`)
  }
  assert.ok(!JSON.stringify(rf.reproductionSpec).includes(secretTitle))

  const one = buildTrace('run-c', {
    prompt: '请处理',
    calls: [
      { name: 'get_document', callId: 'c1', args: { id: 1 } },
      { name: 'get_document', callId: 'c2', args: { id: 1 } },
      { name: 'get_document', callId: 'c3', args: { id: 1 } }
    ]
  })
  const dup = discoverIssues([one]).find(c => c.kind === 'duplicate-read')
  assert.ok(dup)
  assert.equal(dup.runs, 1)
  assert.deepEqual(dup.runIds, ['run-c'])
  assert.equal(dup.sampleEvidence.length, 2)
})

test('单次孤立且非 confirmed 的异常保留 unattributed，未经复现禁止改代码', () => {
  const isolated = buildTrace('iso-1', {
    prompt: '简单请求',
    reply: '由于无法执行规则所以跳过'
  })
  const rf = discoverIssues([isolated]).find(c => c.kind === 'rule-friction')
  assert.ok(rf)
  assert.equal(rf.signalType, 'harness-suspect')
  assert.equal(rf.runs, 1)
  assert.equal(rf.state, 'unattributed')
  assert.equal(canDispatchForCodeChange(rf), false)
  assert.ok(rf.reproductionSpec)
  assert.ok(rf.acceptanceDraft)

  const confirmed = buildTrace('err-1', { status: 'error', reply: '失败' })
  const runErr = discoverIssues([confirmed]).find(c => c.kind === 'run-error')
  assert.ok(runErr)
  assert.equal(runErr.signalType, 'confirmed')
  assert.equal(runErr.state, 'needs-reproduction')
  assert.equal(canDispatchForCodeChange(runErr), false)

  assert.equal(canDispatchForCodeChange({ state: 'reproduced', reproductionSpec: null, acceptanceDraft: { a: 1 } }), false)
  assert.equal(canDispatchForCodeChange({ state: 'reproduced', reproductionSpec: {}, acceptanceDraft: { a: 1 } }), false)
  assert.equal(canDispatchForCodeChange({ state: 'reproduced', reproductionSpec: { a: 1 }, acceptanceDraft: {} }), false)
  assert.equal(canDispatchForCodeChange({ state: 'reproduced', reproductionSpec: { a: 1 }, acceptanceDraft: { a: 1 } }), true)
  assert.equal(canDispatchForCodeChange({ state: 'needs-reproduction', reproductionSpec: { a: 1 }, acceptanceDraft: { a: 1 } }), false)
})

test('markReproduced 仅在探针确认后推进状态并记录证据', () => {
  const cluster = discoverIssues([buildTrace('s1', {
    calls: [
      { name: 'update_block', callId: 'c1', result: { error: 'e1' } },
      { name: 'update_block', callId: 'c2', result: { error: 'e2' } }
    ]
  })]).find(c => c.kind === 'retry-loop')
  assert.ok(cluster)
  assert.equal(cluster.signalType, 'confirmed')
  assert.equal(cluster.state, 'needs-reproduction')
  assert.equal(canDispatchForCodeChange(cluster), false)

  const unchanged = markReproduced(cluster, { reproduced: false })
  assert.equal(unchanged, cluster)
  assert.equal(cluster.state, 'needs-reproduction')
  assert.equal(canDispatchForCodeChange(cluster), false)

  const advanced = markReproduced(cluster, { reproduced: true, probeId: 'probe-1', attempts: 2, notes: 'synthetic-only' })
  assert.equal(advanced, cluster)
  assert.equal(cluster.state, 'reproduced')
  assert.equal(cluster.reproductionEvidence.reproduced, true)
  assert.equal(cluster.reproductionEvidence.probeId, 'probe-1')
  assert.equal(cluster.reproductionEvidence.attempts, 2)
  assert.equal(canDispatchForCodeChange(cluster), true)
})

test('discovery 根因假设区分四类并可识别无人归因', () => {
  const rf = buildTrace('h1', { prompt: '任务', reply: '受规则限制无法完成' })
  const retry = buildTrace('h2', {
    prompt: '任务',
    calls: [
      { name: 'update_block', callId: 'c1', result: { error: 'e' } },
      { name: 'update_block', callId: 'c2', result: { error: 'e' } }
    ]
  })
  const raw = buildTrace('h3', { prompt: '任务', reply: 'H<sub>2</sub>O' })
  const runtime = buildTrace('h4', { prompt: '任务', status: 'error', reply: '失败' })
  const clusters = discoverIssues([rf, retry, raw, runtime])
  const byKind = kind => clusters.find(c => c.kind === kind)
  assert.equal(byKind('rule-friction').hypothesis, 'harness-rule-bloat')
  assert.equal(byKind('retry-loop').hypothesis, 'tool-protocol')
  assert.equal(byKind('raw-syntax-leak').hypothesis, 'render-export')
  assert.equal(byKind('run-error').hypothesis, 'runtime-bug')
  assert.equal(byKind('rule-friction').state, 'unattributed')
  assert.equal(byKind('run-error').state, 'needs-reproduction')
})
