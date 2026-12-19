import { critique } from '../trace-critic.js'

const HYPOTHESIS_BY_KIND = {
  'rule-friction':'harness-rule-bloat',
  'schema-cost':'harness-rule-bloat',
  'context-cost':'harness-rule-bloat',
  'interruption':'harness-rule-bloat',
  'exam-rule':'harness-rule-bloat',
  'postcheck-overhead':'harness-rule-bloat',
  'duplicate-read':'harness-rule-bloat',
  'duplicate-title-heading':'harness-rule-bloat',
  'retry-loop':'tool-protocol',
  'tool-error':'tool-protocol',
  'missing-result':'tool-protocol',
  'raw-syntax-leak':'render-export',
  'template':'render-export',
  'incomplete':'runtime-bug',
  'run-error':'runtime-bug',
  'claim-mismatch':'runtime-bug'
}

const SIGNAL_PRIORITY = { confirmed: 3, 'harness-suspect': 2, heuristic: 1 }

const SYNTHETIC_INPUTS = {
  'rule-friction': {
    promptTemplate: '合成文档任务：按最小规则修改指定段落，并报告受限或无法执行的步骤。',
    documentTemplate: '含 1 个标题与 2 个段落的合成文档。',
    toolSequence: ['get_document', 'update_block']
  },
  'postcheck-overhead': {
    promptTemplate: '合成单次编辑：将第 1 段替换为占位文本。',
    documentTemplate: '含 2 个段落的合成文档。',
    toolSequence: ['get_document', 'update_block', 'validate_document', 'get_document_diff']
  },
  'retry-loop': {
    promptTemplate: '合成任务：调用目标工具并返回结果。',
    documentTemplate: '含 1 个段落的合成文档。',
    toolSequence: ['get_document']
  },
  'duplicate-title-heading': {
    promptTemplate: '合成排版任务：在文档中组织标题与小节。',
    documentTemplate: '含 1 个 h1 与 2 个 h2 的合成结构。',
    toolSequence: ['update_block']
  },
  'raw-syntax-leak': {
    promptTemplate: '合成渲染任务：在正文中包含下标与化学式占位内容。',
    documentTemplate: '含 1 个段落的合成文档。',
    toolSequence: ['update_block']
  }
}

const DEFAULT_SYNTHETIC_INPUT = {
  promptTemplate: '合成最小任务：按给定结构生成并返回结果。',
  documentTemplate: '含 1 个标题与 2 个段落的合成文档。',
  toolSequence: []
}

function sanitizeToken(value){
  return typeof value === 'string' ? value.replace(/[^\w-]/g, '').slice(0, 40) : ''
}

function issueTool(issue){
  const ev = issue?.evidence || {}
  if (typeof ev.tool === 'string' && ev.tool) return sanitizeToken(ev.tool) || 'general'
  switch (issue?.kind) {
    case 'postcheck-overhead': return 'postcheck'
    case 'duplicate-title-heading': return 'heading'
    case 'raw-syntax-leak': return 'render'
    case 'rule-friction': return 'rule'
    case 'schema-cost': return 'get_component_schema'
    case 'context-cost': return 'context'
    case 'template': return 'template'
    default: return 'general'
  }
}

function contextTag(issue){
  const ev = issue?.evidence || {}
  switch (issue?.kind) {
    case 'rule-friction':
      return `sp:${ev.systemPromptPresent ? '1' : '0'}:art:${ev.artifactPresent ? '1' : '0'}`
    case 'postcheck-overhead':
      return `pc:${(ev.postcheckCalls || 0) > 1 ? 'multi' : 'extra'}`
    case 'duplicate-title-heading':
      return `src:${sanitizeToken(ev.source) || 'artifact'}`
    case 'raw-syntax-leak':
      return `field:${(ev.fields || []).slice().sort().join('+')}:ce:${ev.unclosedCe ? '1' : '0'}`
    case 'retry-loop':
      return `tools:${(ev.repeatedTools || []).slice().sort().join('+')}`
    default:
      return `sig:${issue?.signalType || 'heuristic'}`
  }
}

function hypothesisFor(issue){
  return HYPOTHESIS_BY_KIND[issue?.kind] || 'unattributed'
}

function hashString(value){
  let h = 2166136261
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function nonEmpty(value){
  if (value == null) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return Boolean(value)
}

function buildReproductionSpec(cluster, tool){
  const first = cluster.sampleEvidence[0]?.evidence || {}
  const conditions = {
    signalType: cluster.signalType,
    minIndependentRuns: cluster.runs >= 2 ? 2 : 1,
    tool: tool || 'general'
  }
  for (const key of ['toolErrors','postcheckCalls','editCalls','toolCalls','invalidTools','missingResults','h2Count','h1Count','systemPromptPresent','artifactPresent']){
    if (typeof first[key] === 'number' || typeof first[key] === 'boolean') conditions[key] = first[key]
  }
  const syntheticInput = { ...(SYNTHETIC_INPUTS[cluster.kind] || DEFAULT_SYNTHETIC_INPUT) }
  syntheticInput.toolSequence = [...syntheticInput.toolSequence]
  return {
    independent: true,
    syntheticOnly: true,
    hypothesis: cluster.hypothesis,
    kind: cluster.kind,
    structuralConditions: conditions,
    syntheticInput,
    expectedSignal: { kind: cluster.kind, signalType: cluster.signalType },
    note: '仅使用脱敏结构条件与合成输入模板，不包含来源 Trace 文本。'
  }
}

function buildAcceptanceDraft(cluster){
  return {
    status: 'draft',
    requiresIndependentProbe: true,
    criteria: [
      `合成输入在独立环境中可稳定触发 ${cluster.kind} 信号`,
      '独立复现探针 confirmed 前不得派发代码修改',
      '修复后同一合成输入不再产生该信号，且既有回归测试保持通过'
    ],
    regressionCase: {
      fixture: `${cluster.kind}-synthetic`,
      signal: cluster.kind,
      structuralOnly: true
    }
  }
}

export function discoverIssues(traces, contentsByRun = {}){
  const clusters = new Map()
  const usedIds = new Set()
  if (!Array.isArray(traces)) return []
  traces.forEach((trace, index) => {
    if (!trace || !Array.isArray(trace.events)) return
    const runId = trace.runId ?? `anon-${index}`
    const contents = contentsByRun && typeof contentsByRun === 'object' ? (contentsByRun[trace.runId] || {}) : {}
    const review = critique(trace, contents)
    for (const issue of review.issues){
      const tool = issueTool(issue)
      const signature = `${issue.kind}|${tool}|${contextTag(issue)}`
      let cluster = clusters.get(signature)
      if (!cluster){
        const baseId = `cluster-${hashString(signature)}`
        let id = baseId
        for (let n = 2; usedIds.has(id); n++) id = `${baseId}-${n}`
        usedIds.add(id)
        cluster = {
          id,
          signature,
          kind: issue.kind,
          signalType: issue.signalType || (issue.confirmed ? 'confirmed' : 'heuristic'),
          runs: 0,
          runIds: [],
          sampleEvidence: [],
          hypothesis: hypothesisFor(issue),
          state: 'unattributed',
          reproductionSpec: null,
          acceptanceDraft: null
        }
        clusters.set(signature, cluster)
      }
      if (!cluster.runIds.includes(runId)){
        cluster.runIds.push(runId)
        cluster.runs = cluster.runIds.length
      }
      if ((SIGNAL_PRIORITY[issue.signalType] || 0) > (SIGNAL_PRIORITY[cluster.signalType] || 0)){
        cluster.signalType = issue.signalType
      }
      if (cluster.sampleEvidence.length < 3){
        cluster.sampleEvidence.push({ runId, seq: issue.seq, evidence: { ...(issue.evidence || {}) } })
      }
    }
  })
  const result = []
  for (const cluster of clusters.values()){
    const tool = contextAndTool(cluster.signature)
    cluster.state = (cluster.signalType === 'confirmed' || cluster.runs >= 2) ? 'needs-reproduction' : 'unattributed'
    cluster.reproductionSpec = buildReproductionSpec(cluster, tool)
    cluster.acceptanceDraft = buildAcceptanceDraft(cluster)
    result.push(cluster)
  }
  return result
}

function contextAndTool(signature){
  const parts = signature.split('|')
  return parts.length >= 2 ? parts[1] : 'general'
}

export function canDispatchForCodeChange(cluster){
  return Boolean(cluster) && cluster.state === 'reproduced' &&
    nonEmpty(cluster.reproductionSpec) && nonEmpty(cluster.acceptanceDraft)
}

export function markReproduced(cluster, probeResult){
  if (!cluster || typeof cluster !== 'object') return cluster
  if (probeResult?.reproduced !== true) return cluster
  cluster.state = 'reproduced'
  const evidence = { reproduced: true }
  for (const [key, value] of Object.entries(probeResult)){
    if (key === 'reproduced') continue
    if (value == null || typeof value === 'number' || typeof value === 'boolean') evidence[key] = value
    else if (typeof value === 'string') evidence[key] = value.length <= 200 ? value : `${value.slice(0, 200)}…`
  }
  cluster.reproductionEvidence = evidence
  return cluster
}
