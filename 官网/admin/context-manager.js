/**
 * 钱塘化韵 Studio · 领域上下文工程与预算管理器（admin/context-manager.js）
 *
 * 核心职责：
 * 1. 多模态安全 Token 估算：绝不对 ImageContent Base64 做 JSON.stringify 文本估算，
 *    按真实视觉块预算（~1,280 tokens/帧）估算，并剥离未回放的 thinking 块。
 * 2. 四层请求前上下文压缩（接入 Pi transformContext）：
 *    - Tier 1：视觉帧滚动窗口（活跃上下文常驻 <= 2 帧，更早视觉帧释放为结构化指针，支持 8/20/40 页扫描件）
 *    - Tier 2：重复只读工具结果去重（相同 tool + args 的旧只读返回自动折叠为指针）
 *    - Tier 3：较早大体积只读结果保真折叠（保留 materialId、页码、blockIds 与关键化学式）
 *    - Tier 4：按真实模型上下文窗口（扣除输出/推理预留空间）动态裁剪历史并注入 7 项领域不变量检查点锚点
 * 3. 输出透明的上下文构成明细与压缩日志，供开发者调试视图明确区分「单次上下文占用」与「任务累计消耗」。
 */

const CHEM_EXTRACT_RE = /\\ce\{[^{}]{1,80}\}|\b(?:[A-Z][a-z]?(?:\d|_\{\d+\}|[₀-₉])?){2,}(?:[+-]|\^\{[0-9+-]+\})?\b/g;
const QNUM_EXTRACT_RE = /第\s*\d{1,2}\s*题/g;

export const ESTIMATED_IMAGE_TOKENS = 1280;

function extractText(blocks) {
  if (typeof blocks === 'string') return blocks;
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

export function estimateTextTokens(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  let units = 0;
  for (const ch of s) units += (ch.codePointAt(0) > 127 ? 4 : 1);
  return Math.max(1, Math.ceil(units / 4));
}

/**
 * 结构化多模态安全估算：
 * - 绝不对 ImageContent 的 Base64 字符串做文本长度估算（防止单图被高估 55 倍）
 * - 默认不将未回放的 thinking 计入上游请求上下文占用（除非 includeThinking=true）
 */
export function estimateMessageTokens(message, { includeThinking = false } = {}) {
  if (!message || typeof message !== 'object') return 0;
  if (typeof message.content === 'string') {
    return estimateTextTokens(message.content) + 4;
  }
  if (!Array.isArray(message.content)) return 4;
  let total = 4;
  for (const block of message.content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text') {
      total += estimateTextTokens(block.text || '');
    } else if (block.type === 'image') {
      total += ESTIMATED_IMAGE_TOKENS;
    } else if (block.type === 'toolCall') {
      total += estimateTextTokens(block.name || '') + estimateTextTokens(JSON.stringify(block.arguments || {})) + 8;
    } else if (block.type === 'thinking') {
      if (includeThinking) total += estimateTextTokens(block.thinking || '');
    }
  }
  return total;
}

export function estimateTokens(value) {
  if (typeof value === 'string') return estimateTextTokens(value);
  if (Array.isArray(value)) {
    let sum = 0;
    for (const item of value) {
      if (item && typeof item === 'object' && 'role' in item) {
        sum += estimateMessageTokens(item);
      } else {
        sum += estimateTextTokens(JSON.stringify(item) ?? '');
      }
    }
    return sum;
  }
  if (value && typeof value === 'object' && 'role' in value) {
    return estimateMessageTokens(value);
  }
  return estimateTextTokens(JSON.stringify(value) ?? '');
}

/**
 * 统计当前待发送上下文的逐项构成明细（脱敏、多模态安全）
 */
export function analyzeContextBreakdown({
  systemPrompt = '',
  tools = [],
  messages = [],
  contextWindow = 128000,
} = {}) {
  let systemTokens = systemPrompt ? estimateTextTokens(systemPrompt) : 0;
  const toolsTokens = Array.isArray(tools) && tools.length ? estimateTextTokens(JSON.stringify(tools)) : 0;
  let skillTokens = 0;
  let userTokens = 0;
  let assistantTokens = 0;
  let thinkingTokens = 0;
  let toolCallArgsTokens = 0;
  let toolResultTextTokens = 0;
  let visionTokens = 0;
  let visionFramesResident = 0;
  let compactionSummaryTokens = 0;

  for (const msg of messages || []) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'system') {
      const txt = typeof msg.content === 'string' ? msg.content : extractText(msg.content);
      systemTokens += estimateTextTokens(txt);
      continue;
    }
    if (msg.role === 'user') {
      const txt = typeof msg.content === 'string' ? msg.content : extractText(msg.content);
      const tok = estimateTextTokens(txt);
      if (txt.startsWith('【钱塘化韵任务状态锚点')) {
        compactionSummaryTokens += tok;
      } else {
        userTokens += tok;
      }
      if (Array.isArray(msg.content)) {
        for (const b of msg.content) {
          if (b?.type === 'image') {
            visionFramesResident++;
            visionTokens += ESTIMATED_IMAGE_TOKENS;
          }
        }
      }
      continue;
    }
    if (msg.role === 'assistant') {
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      for (const b of blocks) {
        if (!b) continue;
        if (b.type === 'text') assistantTokens += estimateTextTokens(b.text || '');
        else if (b.type === 'thinking') thinkingTokens += estimateTextTokens(b.thinking || '');
        else if (b.type === 'toolCall') {
          toolCallArgsTokens += estimateTextTokens(b.name || '') + estimateTextTokens(JSON.stringify(b.arguments || {})) + 8;
        }
      }
      continue;
    }
    if (msg.role === 'toolResult') {
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const txt = extractText(blocks);
      const tok = estimateTextTokens(txt);
      if (msg.toolName === 'load_skill') {
        skillTokens += tok;
      } else {
        toolResultTextTokens += tok;
      }
      for (const b of blocks) {
        if (b?.type === 'image') {
          visionFramesResident++;
          visionTokens += ESTIMATED_IMAGE_TOKENS;
        }
      }
    }
  }

  // 注意：未回放的 thinking 不计入上游实际发送上下文占用
  const totalEstimatedTokens =
    systemTokens +
    toolsTokens +
    skillTokens +
    userTokens +
    assistantTokens +
    toolCallArgsTokens +
    toolResultTextTokens +
    visionTokens +
    compactionSummaryTokens;

  const win = Math.max(4096, Number(contextWindow) || 128000);
  const utilizationPct = Math.min(100, Math.round((totalEstimatedTokens / win) * 1000) / 10);

  return {
    systemTokens,
    toolsTokens,
    toolCount: Array.isArray(tools) ? tools.length : 0,
    skillTokens,
    userTokens,
    assistantTokens,
    thinkingTokens,
    toolCallArgsTokens,
    toolResultTextTokens,
    visionTokens,
    visionFramesResident,
    compactionSummaryTokens,
    totalEstimatedTokens,
    modelContextWindow: win,
    utilizationPct,
  };
}

export function extractChemicalFacts(text, max = 16) {
  const src = String(text || '');
  if (!src) return [];
  const found = new Set();
  for (const m of src.matchAll(CHEM_EXTRACT_RE)) {
    const val = m[0].trim();
    if (val.length >= 2 && /[0-9₀-₉\\]/.test(val)) {
      found.add(val);
      if (found.size >= max) break;
    }
  }
  for (const m of src.matchAll(QNUM_EXTRACT_RE)) {
    found.add(m[0].replace(/\s+/g, ''));
    if (found.size >= max) break;
  }
  return [...found];
}

function summarizeSkillRules(skillId, content) {
  const lines = String(content || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('---') && !l.startsWith('name:') && !l.startsWith('description:'));
  const keyLines = lines
    .filter((l) => l.startsWith('#') || l.startsWith('-') || l.startsWith('*') || /^\d+\./.test(l))
    .slice(0, 8);
  const summary = (keyLines.length ? keyLines : lines.slice(0, 5)).join('；').slice(0, 420);
  return { id: skillId, summary };
}

export function createDomainContextState({
  originalGoal = '',
  docVersion = 0,
  blockCount = 0,
  initialSkill = null,
  initialRefs = [],
} = {}) {
  const loadedSkills = new Map();
  if (initialSkill?.id) {
    loadedSkills.set(initialSkill.id, summarizeSkillRules(initialSkill.id, initialSkill.content || initialSkill.label));
  }
  const accessedResources = new Map();
  for (const ref of initialRefs || []) {
    if (ref?.kind === 'material' && ref.id) {
      accessedResources.set(ref.id, {
        id: ref.id,
        name: ref.label || ref.id,
        pages: new Set(ref.page ? [ref.page] : []),
      });
    }
  }
  const keyChemicalFacts = new Set(extractChemicalFacts(originalGoal, 16));
  const completedSteps = [];
  const pendingItems = [];
  const compactionEvents = [];
  let currentDocVersion = docVersion;
  let currentBlockCount = blockCount;
  let docChangeCount = 0;

  function addFacts(text) {
    for (const f of extractChemicalFacts(text, 12)) {
      if (keyChemicalFacts.size < 36) keyChemicalFacts.add(f);
    }
  }

  return {
    get originalGoal() {
      return originalGoal;
    },
    get docVersion() {
      return currentDocVersion;
    },
    get docChangeCount() {
      return docChangeCount;
    },
    get compactionEvents() {
      return compactionEvents.slice();
    },
    recordCompactionEvent(evt) {
      if (evt) compactionEvents.push({ ...evt, at: Date.now() });
    },
    updateDocSnapshot({ version, blockCount: nextCount, changeCount }) {
      if (Number.isInteger(version)) currentDocVersion = version;
      if (Number.isInteger(nextCount)) currentBlockCount = nextCount;
      if (Number.isInteger(changeCount)) docChangeCount = changeCount;
    },
    recordToolOutcome(name, args = {}, result = {}, { isError = false } = {}) {
      if (args) addFacts(JSON.stringify(args));
      if (result?.denied) {
        pendingItems.push(`权限拦截：${name}（${result.error || '用户拒绝'}）`);
        return;
      }
      if (isError || result?.error) {
        pendingItems.push(`待处理异常：${name}（${String(result?.error || '执行失败').slice(0, 120)}）`);
        return;
      }
      if (name === 'load_skill' && args?.id) {
        loadedSkills.set(args.id, summarizeSkillRules(args.id, typeof result === 'string' ? result : JSON.stringify(result)));
        completedSteps.push(`已加载规范 ${args.id}`);
      } else if (
        (name === 'read_material' || name === 'get_material_info' || name === 'inspect_material_visual') &&
        (result?.material?.id || result?.materialId || args?.materialId)
      ) {
        const mid = result?.material?.id || result?.materialId || args?.materialId;
        const mname = result?.material?.name || result?.name || mid;
        if (!accessedResources.has(mid)) {
          accessedResources.set(mid, { id: mid, name: mname, pages: new Set() });
        }
        const rec = accessedResources.get(mid);
        if (mname && rec.name === mid) rec.name = mname;
        if (Number.isInteger(args?.page)) rec.pages.add(args.page);
        if (Number.isInteger(result?.page)) rec.pages.add(result.page);
        if (Array.isArray(result?.pages)) {
          for (const p of result.pages) {
            if (Number.isInteger(p?.page)) rec.pages.add(p.page);
            if (p?.text) addFacts(p.text.slice(0, 1200));
          }
        }
        if (typeof result?.text === 'string') addFacts(result.text.slice(0, 1200));
        if (name === 'inspect_material_visual' && result?.attached) {
          completedSteps.push(`已视觉读取 ${mname}${result.page ? ` 第${result.page}页` : ''}`);
        }
      } else if (name === 'import_material_to_draft') {
        completedSteps.push(`已导入资料至画布（共 ${Number(result?.pages || 0)} 页）`);
      } else if (name === 'cite_material' && result?.citation) {
        const c = result.citation;
        if (c.excerpt) addFacts(c.excerpt);
        if (!accessedResources.has(c.id)) {
          accessedResources.set(c.id, { id: c.id, name: c.name || c.id, pages: new Set() });
        }
        if (Number.isInteger(c.page)) accessedResources.get(c.id).pages.add(c.page);
      } else if (name === 'validate_document' && Array.isArray(result)) {
        if (result.length === 0) {
          completedSteps.push('validate_document 通过（0 项问题）');
        } else {
          pendingItems.push(`发布检查发现 ${result.length} 项：${result.slice(0, 3).map((x) => x.message || x.code).join('；')}`);
        }
      } else if (name === 'ask_user') {
        if (result?.status === 'submitted') {
          completedSteps.push(`用户已确认「${args?.title || '交互'}」`);
        } else {
          pendingItems.push(`用户取消了「${args?.title || '交互'}」`);
        }
      } else if (
        ['edit_text_range', 'update_block', 'insert_block', 'delete_block', 'move_block', 'batch_edit', 'set_rich_runs', 'update_meta', 'duplicate_block', 'convert_block', 'update_download_card', 'set_download_links'].includes(name)
      ) {
        completedSteps.push(`${name}(${args?.id || args?.type || 'doc'})`);
      }
    },
    toCheckpoint(extra = {}) {
      return {
        originalGoal: String(originalGoal || '').slice(0, 600),
        docVersion: currentDocVersion,
        blockCount: currentBlockCount,
        docChangeCount,
        loadedSkills: [...loadedSkills.values()],
        accessedResources: [...accessedResources.values()].map((r) => ({
          id: r.id,
          name: r.name,
          pages: [...r.pages].sort((a, b) => a - b),
        })),
        keyChemicalFacts: [...keyChemicalFacts].slice(0, 28),
        completedSteps: completedSteps.slice(-24),
        pendingItems: pendingItems.slice(-8),
        updatedAt: Date.now(),
        ...extra,
      };
    },
    formatCheckpointBlock(extra = {}) {
      const cp = this.toCheckpoint(extra);
      const lines = [
        '【钱塘化韵任务状态锚点（压缩保留，禁止遗忘）】',
        `- 用户原始目标：${cp.originalGoal}`,
        `- 当前文档状态：v${cp.docVersion}（${cp.blockCount} 个组件，本轮已变更 ${cp.docChangeCount} 处）`,
      ];
      if (cp.loadedSkills.length) {
        lines.push(`- 已生效编辑规范：${cp.loadedSkills.map((s) => `[${s.id}] ${s.summary}`).join(' | ')}`);
      }
      if (cp.accessedResources.length) {
        lines.push(
          `- 已读资料与引用来源：${cp.accessedResources
            .map((r) => `${r.name}(id=${r.id}${r.pages.length ? `, 第${r.pages.join('/')}页` : ''})`)
            .join('；')}`,
        );
      }
      if (cp.keyChemicalFacts.length) {
        lines.push(`- 关键化学式与题号：${cp.keyChemicalFacts.join('、')}`);
      }
      if (cp.completedSteps.length) {
        lines.push(`- 已完成步骤：${cp.completedSteps.join(' → ')}`);
      }
      if (cp.pendingItems.length) {
        lines.push(`- 待处理/待确认事项：${cp.pendingItems.join('；')}`);
      }
      return lines.join('\n');
    },
  };
}

function stableArgsKey(name, args) {
  if (!args || typeof args !== 'object') return `${name}:{}`;
  const sorted = Object.keys(args)
    .sort()
    .reduce((acc, k) => {
      acc[k] = args[k];
      return acc;
    }, {});
  return `${name}:${JSON.stringify(sorted)}`;
}

/**
 * 面向钱塘化韵的四层领域上下文预算压缩器（供 Pi transformContext 调用）
 */
export function compactDomainContext(
  messages,
  state = null,
  {
    isReadOnly = null,
    contextWindow = null,
    maxTokens = null, // 兼容旧参数名
    maxVisionFrames = 2,
    systemPrompt = '',
    tools = [],
    step = 0,
  } = {},
) {
  if (!Array.isArray(messages) || !messages.length) return messages;
  const effectiveWindow = Math.max(1024, Number(contextWindow ?? maxTokens) || 128000);
  const reserveOutput = Math.min(16384, Math.max(256, Math.floor(effectiveWindow * 0.15)));
  const targetInputBudget = Math.max(512, Math.floor((effectiveWindow - reserveOutput) * 0.72));

  const beforeTokens =
    estimateTextTokens(systemPrompt) +
    (tools.length ? estimateTextTokens(JSON.stringify(tools)) : 0) +
    estimateTokens(messages);

  let out = messages.slice();
  let evictedVisionFrames = 0;
  let deduplicatedReads = 0;
  let foldedToolResults = 0;
  let droppedMessages = 0;

  // Tier 1：视觉帧滚动释放（常驻最新 maxVisionFrames 帧，更早视觉帧释放为结构化元信息指针）
  const imageMsgIndices = [];
  for (let i = 0; i < out.length; i++) {
    if (out[i]?.role === 'toolResult' && Array.isArray(out[i].content) && out[i].content.some((c) => c.type === 'image')) {
      imageMsgIndices.push(i);
    }
  }
  if (imageMsgIndices.length > maxVisionFrames) {
    const dropSet = new Set(imageMsgIndices.slice(0, imageMsgIndices.length - maxVisionFrames));
    out = out.map((m, idx) => {
      if (!dropSet.has(idx)) return m;
      evictedVisionFrames++;
      const textOnly = extractText(m.content);
      let meta = {};
      try { meta = JSON.parse(textOnly); } catch {}
      const stub = {
        evictedVisionFrame: true,
        materialId: meta.materialId || meta.assetId || undefined,
        name: meta.name || undefined,
        page: meta.page || undefined,
        note: '该页视觉图像已完成前轮读取并滚动释放以节省上下文窗口；如需再次核对画面可重新调用 inspect_material_visual。',
      };
      return {
        ...m,
        content: [{ type: 'text', text: JSON.stringify(stub) }],
      };
    });
  }

  // Tier 2：重复大体积只读工具去重（当较新同参数读取覆盖了较早的同参数大体积副本，且中间未因小体积前后比对所需时折叠旧副本）
  if (typeof isReadOnly === 'function') {
    const callKeyById = new Map();
    for (const m of out) {
      if (m?.role === 'assistant' && Array.isArray(m.content)) {
        for (const b of m.content) {
          if (b?.type === 'toolCall' && b.id && isReadOnly(b.name)) {
            callKeyById.set(b.id, stableArgsKey(b.name, b.arguments));
          }
        }
      }
    }
    const latestIdxByKey = new Map();
    for (let i = 0; i < out.length; i++) {
      const m = out[i];
      if (m?.role === 'toolResult' && !m.isError) {
        const key = callKeyById.get(m.toolCallId);
        if (key) latestIdxByKey.set(key, i);
      }
    }
    out = out.map((m, idx) => {
      if (m?.role !== 'toolResult' || m.isError) return m;
      const key = callKeyById.get(m.toolCallId);
      if (!key || latestIdxByKey.get(key) === idx) return m;
      const txt = extractText(m.content);
      if (txt.length <= 1500) return m;
      deduplicatedReads++;
      return {
        ...m,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              deduplicated: true,
              tool: m.toolName,
              note: '已由后续同参数读取结果覆盖，旧副本已自动去重。',
            }),
          },
        ],
      };
    });
  }

  // Tier 3：折叠早于最近 2 个助手轮次的大体积只读工具结果（保留关键元数据与化学式）
  const assistantIndices = [];
  for (let i = 0; i < out.length; i++) {
    if (out[i]?.role === 'assistant') assistantIndices.push(i);
  }
  if (assistantIndices.length >= 3 && typeof isReadOnly === 'function') {
    const cutoff = assistantIndices[assistantIndices.length - 2];
    out = out.map((m, idx) => {
      if (idx >= cutoff || m?.role !== 'toolResult') return m;
      if (!isReadOnly(m.toolName)) return m;
      const text = extractText(m.content);
      const hasImages = Array.isArray(m.content) && m.content.some((b) => b.type === 'image');
      if (hasImages || text.length <= 1800) return m;
      foldedToolResults++;
      const chemFacts = extractChemicalFacts(text, 8);
      let metaHint = {};
      try {
        const parsed = JSON.parse(text);
        if (parsed?.material?.id) metaHint.materialId = parsed.material.id;
        if (parsed?.material?.name) metaHint.materialName = parsed.material.name;
        if (Array.isArray(parsed?.pages)) metaHint.pages = parsed.pages.map((p) => p.page).filter(Boolean);
        if (Array.isArray(parsed?.blocks)) metaHint.blockIds = parsed.blocks.map((b) => b.id).filter(Boolean).slice(0, 8);
      } catch {}
      return {
        ...m,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              compacted: true,
              tool: m.toolName,
              originalChars: text.length,
              ...metaHint,
              ...(chemFacts.length ? { preservedFacts: chemFacts } : {}),
              note: '该较早只读结果已按钱塘领域策略折叠，已保留关键元数据与化学式线索；如需原文可再次调用该工具。',
            }),
          },
        ],
      };
    });
  }

  // Tier 4：基于真实单次模型上下文窗口（扣除输出/推理空间）动态裁剪并保留 7 项领域不变量锚点
  const fixedOverhead =
    estimateTextTokens(systemPrompt) +
    (tools.length ? estimateTextTokens(JSON.stringify(tools)) : 0);
  const currentTotal = fixedOverhead + estimateTokens(out);

  if (currentTotal > targetInputBudget) {
    let lastUserIdx = -1;
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i]?.role === 'user' && !(typeof out[i].content === 'string' && out[i].content.startsWith('【钱塘化韵任务状态锚点'))) {
        lastUserIdx = i;
        break;
      }
    }

    const systems = out.filter((m) => m?.role === 'system');
    const checkpointMsg = state
      ? {
          role: 'user',
          content: state.formatCheckpointBlock(),
          timestamp: Date.now(),
        }
      : null;

    // 按 (assistant + 紧随 toolResult) 或独立消息分组，确保不破坏 tool_call / toolResult 配对
    const groupInteractions = (list) => {
      const groups = [];
      let i = 0;
      while (i < list.length) {
        const m = list[i];
        if (m?.role === 'assistant') {
          const g = [m];
          i++;
          while (i < list.length && list[i]?.role === 'toolResult') {
            g.push(list[i++]);
          }
          groups.push(g);
        } else {
          groups.push([m]);
          i++;
        }
      }
      return groups;
    };

    if (lastUserIdx > 0) {
      const currentTurn = out.slice(lastUserIdx);
      const earlier = out.slice(0, lastUserIdx).filter((m) => m?.role !== 'system');
      let used =
        fixedOverhead +
        estimateTokens(systems) +
        estimateTokens(currentTurn) +
        (checkpointMsg ? estimateTokens(checkpointMsg) : 0);
      const earlierGroups = groupInteractions(earlier);
      const keptGroups = [];
      for (let i = earlierGroups.length - 1; i >= 0; i--) {
        const cost = estimateTokens(earlierGroups[i]);
        if (used + cost <= targetInputBudget) {
          keptGroups.unshift(...earlierGroups[i]);
          used += cost;
        } else {
          break;
        }
      }
      droppedMessages += earlier.length - keptGroups.length;
      out = [
        ...systems,
        ...(droppedMessages > 0 && checkpointMsg ? [checkpointMsg] : []),
        ...keptGroups,
        ...currentTurn,
      ];
    }

    // 若单个超长任务（如 20 页/40 页连续读取）内当前轮次本身已超单次预算，则按助手+工具组从早到晚折叠中间轮次，始终保留首条用户目标 + 检查点锚点 + 最近 2 个完整交互组
    if (fixedOverhead + estimateTokens(out) > targetInputBudget) {
      const sysList = out.filter((m) => m?.role === 'system');
      const nonSys = out.filter((m) => m?.role !== 'system');
      // 复用交互分组，确保不破坏 tool_call / toolResult 配对
      const groups = groupInteractions(nonSys);
      if (groups.length > 4) {
        const tailKeep = groups.slice(-2);
        const headUser = groups.find((g) => g[0]?.role === 'user' && !(typeof g[0].content === 'string' && g[0].content.startsWith('【钱塘化韵任务状态锚点')));
        const middle = groups.slice(0, -2).filter((g) => g !== headUser);
        const keptMid = [];
        let used =
          fixedOverhead +
          estimateTokens(sysList) +
          (headUser ? estimateTokens(headUser) : 0) +
          (checkpointMsg ? estimateTokens(checkpointMsg) : 0) +
          estimateTokens(tailKeep.flat());
        for (let i = middle.length - 1; i >= 0; i--) {
          const cost = estimateTokens(middle[i]);
          if (used + cost <= targetInputBudget) {
            keptMid.unshift(middle[i]);
            used += cost;
          } else {
            droppedMessages += middle[i].length;
          }
        }
        out = [
          ...sysList,
          ...(headUser || []),
          ...(checkpointMsg ? [checkpointMsg] : []),
          ...keptMid.flat(),
          ...tailKeep.flat(),
        ];
      }
    }
  }

  const afterTokens = fixedOverhead + estimateTokens(out);
  if (evictedVisionFrames || deduplicatedReads || foldedToolResults || droppedMessages) {
    state?.recordCompactionEvent?.({
      step,
      beforeTokens,
      afterTokens,
      evictedVisionFrames,
      deduplicatedReads,
      foldedToolResults,
      droppedMessages,
    });
  }

  return out;
}

/**
 * 供「继续执行」恢复中断长任务时拼装检查点提示
 */
export function buildResumePromptFromCheckpoint(checkpoint, currentDocVersion) {
  if (!checkpoint || typeof checkpoint !== 'object') return '';
  const lines = [
    '【从中断检查点继续执行】',
    `原始目标：${checkpoint.originalGoal || ''}`,
    `中断前文档版本：v${checkpoint.docVersion ?? '?'}；当前文档版本：v${currentDocVersion ?? '?'}`,
  ];
  if (checkpoint.loadedSkills?.length) {
    lines.push(`已生效规范：${checkpoint.loadedSkills.map((s) => s.id).join('、')}`);
  }
  if (checkpoint.completedSteps?.length) {
    lines.push(`中断前的操作记录（暂存修改可能未提交，先核对文档，不能沿用之前的授权）：${checkpoint.completedSteps.join(' → ')}`);
  }
  if (checkpoint.accessedResources?.length) {
    lines.push(`此前访问资料：${checkpoint.accessedResources.map((r) => `${r.name}(${r.id})`).join('、')}`);
  }
  if (checkpoint.keyChemicalFacts?.length) {
    lines.push(`关键化学式与题号：${checkpoint.keyChemicalFacts.join('、')}`);
  }
  if (checkpoint.pendingItems?.length) {
    lines.push(`未完成或待确认项：${checkpoint.pendingItems.join('；')}`);
  }
  lines.push('请先核对当前文档最新状态，继续完成原始目标中尚未完成的部分。');
  return lines.join('\n');
}
