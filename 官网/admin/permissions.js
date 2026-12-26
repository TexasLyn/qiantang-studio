/* 钱塘化韵 · Agent 统一执行权限网关 —— admin/permissions.js
   由代码层强制执行权限模式（而非依赖 Prompt 软约束）：
   - review（审阅模式）：所有文档修改进入待审阅提案，人工确认后合入画布。
   - collaborative（协作模式，默认）：常规低风险可逆操作自动应用；删隐/大规模改动等高风险操作需对话内确认。
   - autonomous（自主模式）：授权范围内连续执行，保留完整审计轨迹、前后对比与局部/整轮撤销。 */

import { roles as ROLES } from './registry.js';
import { richToPlain, patchRichHtml, runsToPlain } from './richtext.js';

export const PERMISSION_MODES = Object.freeze({
  review: {
    id: 'review',
    label: '审阅',
    title: '审阅模式',
    description: '所有修改进入待审阅提案，逐块确认后应用'
  },
  collaborative: {
    id: 'collaborative',
    label: '协作',
    title: '协作模式',
    description: '常规可逆修改自动应用，删除/隐藏/大幅改动需确认'
  },
  autonomous: {
    id: 'autonomous',
    label: '自主',
    title: '自主模式',
    description: '授权范围内连续执行，完整记录并随时可撤销'
  }
});

export const DEFAULT_PERMISSION_MODE = 'collaborative';

export function normalizePermissionMode(mode) {
  return Object.hasOwn(PERMISSION_MODES, mode) ? mode : DEFAULT_PERMISSION_MODE;
}

const RICH_TEXT_FIELDS = ['text', 'body', 'title', 'intro', 'note', 'tip', 'cta', 'copyright'];
const DEFAULT_RICH_FIELDS = { p: 'text', h1: 'text', h2: 'text', h3: 'text', quote: 'body', callout: 'body', preface: 'body', list: 'items' };

function blockLabel(doc, id) {
  const b = (doc?.blocks || []).find(x => x && x.id === id);
  if (!b) return id || '未知组件';
  if (b.role && ROLES[b.role]) return ROLES[b.role];
  const plain = richToPlain(b.text || b.body || b.title || '').replace(/\s+/g, ' ').trim();
  if (plain) return plain.slice(0, 18) + (plain.length > 18 ? '…' : '');
  const def = typeof globalThis.BLOCK_DEFS === 'object' ? globalThis.BLOCK_DEFS[b.type] : null;
  return def?.label || b.type || id;
}

function measureShrink(oldHtml, newRaw) {
  const oldPlain = richToPlain(oldHtml || '').trim();
  if (oldPlain.length < 80) return null;
  const nextPlain = String(newRaw ?? '').trim();
  const ratio = 1 - nextPlain.length / oldPlain.length;
  if (nextPlain.length === 0) return { oldLen: oldPlain.length, nextLen: 0, ratio: 1, cleared: true };
  if (ratio >= 0.6) return { oldLen: oldPlain.length, nextLen: nextPlain.length, ratio, cleared: false };
  return null;
}

function richEditValue(doc, args, allowDefault) {
  const block = (doc?.blocks || []).find(x => x && x.id === args.id);
  if (!block) return null;
  const field = args.field ?? (allowDefault ? DEFAULT_RICH_FIELDS[block.type] : undefined);
  if (block.type === 'list' && field === 'items') {
    const i = args.itemIndex;
    if (!Number.isSafeInteger(i) || !Array.isArray(block.items) || i < 0 || i >= block.items.length) return null;
    return block.items[i];
  }
  if (!RICH_TEXT_FIELDS.includes(field) || !Object.hasOwn(block, field)) return null;
  return block[field];
}

/* 确定性风险评估：分析单条或批量编辑操作 */
export function classifyEditRisk(edits, doc) {
  const list = Array.isArray(edits) ? edits : [];
  const reasons = [];
  const movedBlocks = new Set();
  const affectedBlocks = new Set();
  let deleteCount = 0;
  let hideCount = 0;
  let majorRewriteCount = 0;

  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const { name, args = {} } = e;
    if (args.id) affectedBlocks.add(args.id);

    if (name === 'delete_block') {
      deleteCount++;
      reasons.push({
        id: args.id,
        action: 'delete',
        targetLabel: blockLabel(doc, args.id),
        summary: `删除组件「${blockLabel(doc, args.id)}」`
      });
    } else if (name === 'update_block') {
      if (args.props?.hidden === true) {
        hideCount++;
        reasons.push({
          id: args.id,
          action: 'hide',
          targetLabel: blockLabel(doc, args.id),
          summary: `隐藏组件「${blockLabel(doc, args.id)}」`
        });
      }
      const existing = (doc?.blocks || []).find(x => x && x.id === args.id);
      if (existing && args.props && typeof args.props === 'object') {
        for (const k of RICH_TEXT_FIELDS) {
          if (!Object.hasOwn(args.props, k)) continue;
          const shrink = measureShrink(existing[k], args.props[k]);
          if (shrink) {
            majorRewriteCount++;
            reasons.push({
              id: args.id,
              action: 'major_rewrite',
              targetLabel: blockLabel(doc, args.id),
              summary: shrink.cleared
                ? `清空「${blockLabel(doc, args.id)}」原有 ${shrink.oldLen} 字正文`
                : `大幅删减「${blockLabel(doc, args.id)}」正文（${shrink.oldLen} 字 → ${shrink.nextLen} 字）`
            });
          }
        }
      }
    } else if (name === 'edit_text_range' || name === 'set_rich_runs') {
      const oldValue = richEditValue(doc, args, name === 'edit_text_range');
      if (oldValue !== null) {
        let nextPlain;
        try {
          nextPlain = name === 'edit_text_range'
            ? richToPlain(patchRichHtml(oldValue, args).html)
            : runsToPlain(args.runs);
        } catch {}
        if (nextPlain !== undefined) {
          const shrink = measureShrink(oldValue, nextPlain);
          if (shrink) {
            majorRewriteCount++;
            reasons.push({
              id: args.id,
              action: 'major_rewrite',
              targetLabel: blockLabel(doc, args.id),
              summary: shrink.cleared
                ? `清空「${blockLabel(doc, args.id)}」原有 ${shrink.oldLen} 字正文`
                : `大幅删减「${blockLabel(doc, args.id)}」正文（${shrink.oldLen} 字 → ${shrink.nextLen} 字）`
            });
          }
        }
      }
    } else if (name === 'move_block') {
      if (args.id) movedBlocks.add(args.id);
    } else if (name === 'convert_block') {
      const existing = (doc?.blocks || []).find(x => x && x.id === args.id);
      if (existing?.role && ROLES[existing.role]) {
        reasons.push({
          id: args.id,
          action: 'convert_role_block',
          targetLabel: blockLabel(doc, args.id),
          summary: `转换模板组件「${blockLabel(doc, args.id)}」类型为 ${args.targetType}`
        });
      }
    } else if (name === 'convert_to_article') {
      reasons.push({
        id: 'doc:kind',
        action: 'convert_to_article',
        targetLabel: '图文类型',
        summary: '将试卷模板整轮转为自由图文（保留正文，清理默认与空模板位）'
      });
    } else if (name === 'update_download_card') {
      if ((args.clear === true || args.link === '') && (doc?.link||(Array.isArray(doc?.links)&&doc.links.some(link=>link?.url)))) {
        reasons.push({
          id: 'doc:link',
          action: 'clear_download',
          targetLabel: '资料下载链接',
          summary: '清空现有资料下载链接与提取码'
        });
      }
    } else if (name === 'set_download_links') {
      const hasExisting=!!doc?.link||(Array.isArray(doc?.links)&&doc.links.some(link=>link?.url))
      if(Array.isArray(args.links)&&args.links.length===0&&hasExisting){
        reasons.push({id:'doc:link',action:'clear_download',targetLabel:'资料下载链接',summary:'清空全部资料下载链接与提取码'})
      }
    } else if (name === 'import_material_to_draft') {
      const existingPages = (doc?.blocks || []).reduce((n, b) => n + (b.type === 'gallery' ? (b.items?.length || 0) : 0), 0);
      if (existingPages > 0) {
        reasons.push({
          id: args.materialId || 'material',
          action: 'import_material',
          targetLabel: args.name || '资料库文件',
          summary: `将资料「${args.name || args.materialId}」导入当前已有图页的文章画布`
        });
      }
    }
  }

  if (movedBlocks.size >= 3) {
    reasons.push({
      id: 'structure:move',
      action: 'restructure',
      targetLabel: `${movedBlocks.size} 个模块`,
      summary: `大规模调整 ${movedBlocks.size} 个组件顺序`
    });
  }

  // 批量大规模删除或大规模重写
  const level = reasons.length > 0 ? 'high' : 'low';
  return {
    level,
    reasons,
    stats: {
      totalEdits: list.length,
      deleteCount,
      hideCount,
      moveCount: movedBlocks.size,
      majorRewriteCount,
      affectedBlocks: affectedBlocks.size
    }
  };
}

/* 统一权限决策：给定权限模式与编辑列表，返回执行与提交策略 */
export function evaluatePermission(mode, edits, doc) {
  const normalized = normalizePermissionMode(mode);
  const risk = classifyEditRisk(edits, doc);
  return {
    mode: normalized,
    risk,
    requireMidTurnApproval: normalized === 'collaborative' && risk.level === 'high',
    commitPolicy: normalized === 'review' ? 'stage_proposal' : 'auto_commit'
  };
}

/* 创建绑定到会话的权限执行网关 */
export function createPermissionGateway({ getMode, requestApproval }) {
  return {
    get mode() {
      return normalizePermissionMode(typeof getMode === 'function' ? getMode() : DEFAULT_PERMISSION_MODE);
    },
    evaluate(edits, doc) {
      return evaluatePermission(this.mode, edits, doc);
    },
    async authorize(edits, doc) {
      const decision = this.evaluate(edits, doc);
      if (!decision.requireMidTurnApproval) {
        return { approved: true, decision };
      }
      if (typeof requestApproval !== 'function') {
        return { approved: false, decision, reason: '未配置审批交互通道，已拦截高风险操作' };
      }
      const res = await requestApproval({
        mode: decision.mode,
        risk: decision.risk,
        items: decision.risk.reasons
      });
      if (res === true || res?.approved === true) {
        return { approved: true, decision };
      }
      return {
        approved: false,
        decision,
        abort: !!res?.abort,
        reason: (res && typeof res.reason === 'string' && res.reason.trim())
          ? res.reason.trim()
          : '用户拒绝执行该高风险操作'
      };
    }
  };
}
