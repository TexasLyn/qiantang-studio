/**
 * 钱塘化韵 Studio · 领域上下文工程与任务检查点管理器（admin/context-manager.js）
 *
 * 设计目标：
 * Pi 的 transformContext 仅提供扩展钩子，不包含面向化学教育内容生产的保留策略。
 * 本模块负责在长任务与上下文压缩过程中，严格保留以下 7 项领域不变量：
 * 1. 用户原始目标（originalGoal）
 * 2. 已加载的编辑规范与 Skill 关键约束（loadedSkills）
 * 3. 化学式、方程式与关键题号数据（keyChemicalFacts）
 * 4. 文件引用与资料来源（accessedResources / citations）
 * 5. 当前文档版本与变更计数（docVersion / docChangeCount）
 * 6. 已完成的任务步骤（completedSteps）
 * 7. 尚未完成的任务、未解决检查项及待确认事项（pendingItems）
 */

const CHEM_EXTRACT_RE = /\\ce\{[^{}]{1,80}\}|\b(?:[A-Z][a-z]?(?:\d|_\{\d+\}|[₀-₉])?){2,}(?:[+-]|\^\{[0-9+-]+\})?\b/g;
const QNUM_EXTRACT_RE = /第\s*\d{1,2}\s*题/g;

function extractText(blocks) {
  if (typeof blocks === 'string') return blocks;
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  let units = 0;
  for (const ch of text) units += (ch.codePointAt(0) > 127 ? 4 : 1);
  return Math.max(1, Math.ceil(units / 4));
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
  let currentDocVersion = docVersion;
  let currentBlockCount = blockCount;
  let docChangeCount = 0;

  function addFacts(text) {
    for (const f of extractChemicalFacts(text, 12)) {
      if (keyChemicalFacts.size < 28) keyChemicalFacts.add(f);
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
      } else if ((name === 'read_material' || name === 'get_material_info' || name === 'inspect_material_visual') && result?.material?.id || args?.materialId) {
        const mid = result?.material?.id || result?.materialId || args?.materialId;
        const mname = result?.material?.name || result?.name || mid;
        if (!accessedResources.has(mid)) {
          accessedResources.set(mid, { id: mid, name: mname, pages: new Set() });
        }
        const rec = accessedResources.get(mid);
        if (mname && rec.name === mid) rec.name = mname;
        if (Number.isInteger(args?.page)) rec.pages.add(args.page);
        for (const p of result?.pages || []) {
          if (Number.isInteger(p?.page)) rec.pages.add(p.page);
          if (p?.text) addFacts(p.text.slice(0, 1200));
        }
        if (typeof result?.text === 'string') addFacts(result.text.slice(0, 1200));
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
        ['edit_text_range', 'update_block', 'insert_block', 'delete_block', 'move_block', 'batch_edit', 'set_rich_runs', 'update_meta', 'duplicate_block', 'convert_block', 'update_download_card'].includes(name)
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
        keyChemicalFacts: [...keyChemicalFacts].slice(0, 24),
        completedSteps: completedSteps.slice(-16),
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

/**
 * 面向钱塘化韵的领域上下文压缩器（供 Pi transformContext 调用）
 */
export function compactDomainContext(
  messages,
  state = null,
  { isReadOnly = null, maxTokens = 128000, maxVisionFrames = 2 } = {},
) {
  if (!Array.isArray(messages) || !messages.length) return messages;
  let out = messages.slice();

  // 第 1 层：控制上下文中留存的视觉图像帧数量（保留最新 maxVisionFrames 帧，折叠更早的视觉帧）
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
      const textOnly = extractText(m.content);
      return {
        ...m,
        content: [
          {
            type: 'text',
            text: `${textOnly}\n[早期视觉帧已自动折叠以控制多模态上下文成本，如需再次核对画面可重新调用 inspect_material_visual]`,
          },
        ],
      };
    });
  }

  // 第 2 层：折叠早于最近 2 个助手轮次的大体积只读工具结果，同时保留关键资料 ID、页码与化学式线索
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
      if (!hasImages && text.length <= 2400) return m;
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

  // 第 3 层：当估算 Token 超过预算 80% 时，裁剪最早的历史轮次并注入领域任务检查点锚点
  const budget = Math.max(512, Math.floor(maxTokens * 0.8));
  if (estimateTokens(out) <= budget) return out;

  let lastUserIdx = -1;
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i]?.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx <= 0) return out;

  const systems = out.filter((m) => m?.role === 'system');
  const currentTurn = out.slice(lastUserIdx);
  const earlier = out.slice(0, lastUserIdx).filter((m) => m?.role !== 'system');

  const checkpointMsg = state
    ? {
        role: 'user',
        content: state.formatCheckpointBlock(),
        timestamp: Date.now(),
      }
    : null;

  let used = estimateTokens(systems) + estimateTokens(currentTurn) + (checkpointMsg ? estimateTokens(checkpointMsg) : 0);
  const keptEarlier = [];
  for (let i = earlier.length - 1; i >= 0; i--) {
    const cost = estimateTokens(earlier[i]);
    if (used + cost <= budget) {
      keptEarlier.unshift(earlier[i]);
      used += cost;
    } else {
      break;
    }
  }

  const droppedCount = earlier.length - keptEarlier.length;
  return [
    ...systems,
    ...(droppedCount > 0 && checkpointMsg ? [checkpointMsg] : []),
    ...keptEarlier,
    ...currentTurn,
  ];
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
    lines.push(`中断前已完成步骤（请核对当前文档，不要重复做已完成的修改）：${checkpoint.completedSteps.join(' → ')}`);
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
