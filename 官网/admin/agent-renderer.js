/* 钱塘化韵 · AI 工作台增量 DOM 渲染器 —— admin/agent-renderer.js
   采用三区常驻骨架 + 按 item.id / 分段 key 局部增量更新，彻底消除流式输出期间全量 innerHTML 重建导致的焦点丢失与闪烁。
   渲染顺序遵循现代 Harness 的交错时间线：文本段、工具活动胶囊、审批卡与交互卡按 turn.timeline 顺序混排。 */

import { renderMarkdown } from './markdown-view.js';
import { renderInteractionCard } from './interactions.js';
import { SCOPE_LABELS, ACCEPTED_MATERIAL_EXTS } from './materials.js';

const tx = s => esc(s == null ? '' : String(s));
const at = s => tx(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const ic = (name, size = 14) => { try { return icon(name, size) || ''; } catch { return ''; } };
const fmtNum = n => (n !== '' && n != null && Number.isFinite(+n) ? Math.round(+n).toLocaleString('zh-CN') : '0');
const fmtDur = ms => (!ms || ms < 10 ? '' : ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's');

const CHAT_ICON = '<svg class="ag-thread-ic" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 3.4h9.6a1 1 0 0 1 1 1v5.7a1 1 0 0 1-1 1H7.3L4.2 13.4v-2.3H3.2a1 1 0 0 1-1-1V4.4a1 1 0 0 1 1-1z"/></svg>';

export const TOOL_LABELS = {
  get_document: '读取组件',
  get_outline: '查看大纲',
  get_selection: '读取选区',
  list_components: '发现组件',
  get_component_schema: '查看组件结构',
  insert_block: '插入组件',
  update_block: '修改组件',
  edit_text_range: '局部编辑',
  set_rich_runs: '写入富文本',
  delete_block: '删除组件',
  move_block: '移动组件',
  batch_edit: '批量编辑',
  update_meta: '更新文章信息',
  list_assets: '查看画布素材',
  read_exam_pages: '读取试卷页',
  read_page: '读取单页',
  insert_image: '引用图片',
  move_page: '调整页序',
  import_pdf: '导入 PDF',
  list_materials: '列出资料',
  search_materials: '检索资料',
  get_material_info: '查看资料信息',
  read_material: '读取资料',
  inspect_material_visual: '查看视觉页面',
  cite_material: '引用资料来源',
  import_material_to_draft: '导入资料入稿',
  ask_user: '向用户询问',
  validate_document: '稿件预检',
  get_document_diff: '核对改动',
  render_preview: '生成预览',
  export_wechat_html: '导出微信 HTML',
  undo: '回退试改',
  load_skill: '加载技能'
};

const DIFF_KIND = {
  added: { cls: 'is-add', label: '新增' },
  removed: { cls: 'is-del', label: '删除' },
  moved: { cls: 'is-move', label: '移动' },
  meta: { cls: 'is-meta', label: '信息' },
  updated: { cls: 'is-edit', label: '修改' }
};

/* ── 工具活动胶囊：运行中 = 星标呼吸 + 流光文案；完成后 = 无边框极简单行摘要 ── */
function renderActSummary(steps, running) {
  const total = steps.length;
  const active = steps.find(s => s.status === 'running');
  const errs = steps.filter(s => s.status === 'error' || s.status === 'denied').length;
  const names = [...new Set(steps.map(s => TOOL_LABELS[s.name] || s.name || '工具调用'))];
  const preview = names.slice(0, 3).join('、') + (names.length > 3 ? ' 等' : '');
  if (running && active) {
    const lbl = TOOL_LABELS[active.name] || active.name || '处理';
    return `<span class="ag-act-ic"><span class="ag-spark">${ic('sparkle', 13)}</span></span>` +
      `<span class="ag-act-title is-shimmer">正在${tx(lbl)}…</span>` +
      `<span class="ag-act-meta">${total} 步</span>`;
  }
  const iconHtml = errs
    ? '<span class="ag-dot-err">!</span>'
    : '<span class="ag-dot-ok">✓</span>';
  const meta = [errs ? `${errs} 项异常` : '', `${total} 步`].filter(Boolean).join(' · ');
  return `${iconHtml}<span class="ag-act-title">${tx(preview)}</span><span class="ag-act-meta">· ${tx(meta)}</span>`;
}

function renderActStep(s) {
  const lbl = TOOL_LABELS[s.name] || s.name || '工具调用';
  const st = s.status || 'ok';
  const stMap = { running: '执行中', ok: '完成', error: '失败', denied: '已拒绝', aborted: '已中止' };
  const dur = fmtDur(s.durationMs);
  return `<div class="ag-step is-${st}" data-call-id="${at(s.callId)}">` +
    `<div class="ag-step-row">` +
      `<i class="ag-step-ic"></i>` +
      `<span class="ag-step-name">${tx(lbl)}</span>` +
      `<span class="ag-step-sum" title="${at(s.summary || '')}">${tx(s.summary || (st === 'running' ? '处理中…' : stMap[st] || ''))}</span>` +
      (dur ? `<span class="ag-step-dur">${tx(dur)}</span>` : '') +
    `</div>` +
  `</div>`;
}

function renderActGroup(steps, running, open) {
  return `<details class="ag-trace-box ag-act"${open ? ' open' : ''}>` +
    `<summary class="ag-act-sum">${renderActSummary(steps, running)}</summary>` +
    `<div class="ag-trace-steps ag-act-steps">${steps.map(renderActStep).join('')}</div>` +
  `</details>`;
}

function renderApprovalCard(turnId, approval) {
  const st = approval.status || 'pending';
  if (st !== 'pending') {
    const ok = st === 'approved';
    return `<div class="ag-inline-note ${ok ? 'is-ok' : 'is-warn'}" data-approval-id="${at(approval.id)}">` +
      `<span>${ok ? '✓ 已批准执行高风险操作' : '⊘ 已拒绝高风险操作'}${approval.reason && !ok ? ' · ' + tx(approval.reason) : ''}</span>` +
    `</div>`;
  }
  const items = (approval.items || []).map(it =>
    `<li>${tx(it.summary || it.targetLabel || '高风险修改')}</li>`
  ).join('');
  return `<div class="ag-card ag-approval" data-approval-id="${at(approval.id)}" data-turn-id="${at(turnId)}">` +
    `<div class="ag-card-head"><span class="ag-badge is-warn">需确认</span><b>协作模式拦截了以下高风险修改</b></div>` +
    `<ul class="ag-risk-list">${items}</ul>` +
    `<div class="ag-card-acts">` +
      `<button type="button" class="ag-btn-primary" data-a="agentApprove" data-v="${at(approval.id)}">批准执行</button>` +
      `<button type="button" class="ag-btn-ghost" data-a="agentReject" data-v="${at(approval.id)}">拒绝</button>` +
    `</div>` +
  `</div>`;
}

function renderCitations(citations) {
  if (!Array.isArray(citations) || !citations.length) return '';
  return `<div class="ag-citations">` +
    `<span class="ag-cite-k">参考来源</span>` +
    citations.map(c =>
      `<button type="button" class="ag-cite-chip" data-a="agentOpenCitation" data-v="${at(c.id + '|' + (c.page || ''))}" title="${at(c.excerpt || c.label)}">` +
        `${ic('file', 11)}<span>${tx(c.label || c.name)}</span>` +
      `</button>`
    ).join('') +
  `</div>`;
}

function renderDiffCard(turn) {
  const diffs = turn.diff || [];
  if (!diffs.length) return '';
  const state = turn.changeState || 'none';
  const reverted = new Set(turn.revertedIds || []);

  if (state === 'none') {
    if (turn.status === 'running' || turn.status === 'waiting') {
      return `<div class="ag-inline-note">已暂存 ${diffs.length} 处修改（本轮完成后提交）</div>`;
    }
    return '';
  }
  if (state === 'discarded') {
    return `<div class="ag-inline-note">已放弃本轮 ${diffs.length} 处修改提案</div>`;
  }
  if (state === 'expired') {
    return `<div class="ag-inline-note">此历史提案已过期（共 ${diffs.length} 处修改记录）</div>`;
  }
  if (state === 'conflict') {
    return `<div class="ag-inline-note is-warn">⚠ ${tx(turn.conflictReason || '草稿版本已更新，该历史提案已锁定失效，避免覆盖当前内容')}</div>`;
  }
  if (state === 'reverted') {
    return `<div class="ag-inline-note">已撤销本轮全部 ${diffs.length} 处修改</div>`;
  }

  const isPending = state === 'pending';
  const selected = turn.selectedDiffIds ? new Set(turn.selectedDiffIds) : new Set(diffs.map(d => d.id));
  const activeCount = isPending ? selected.size : diffs.filter(d => !reverted.has(d.id)).length;

  const rows = diffs.map(d => {
    const k = DIFF_KIND[d.kind] || DIFF_KIND.updated;
    const isRev = !isPending && reverted.has(d.id);
    const isChecked = isPending && selected.has(d.id);
    const canJump = d.id && !/^(meta|doc):/.test(d.id);
    const canPartialRevert = !isPending && !isRev && turn.canRevert;
    return `<div class="ag-diff-item${isRev ? ' is-reverted' : ''}" data-diff-id="${at(d.id)}">` +
      `<div class="ag-diff-row">` +
        (isPending
          ? `<label class="ag-diff-check"><input type="checkbox" data-diff-pick="${at(d.id)}" data-turn-id="${at(turn.id)}"${isChecked ? ' checked' : ''}></label>`
          : '') +
        `<span class="ag-kind ${k.cls}">${k.label}</span>` +
        `<details class="ag-diff-det" data-change="${at(turn.id + ':' + d.id)}">` +
          `<summary>${tx(d.label || '修改')}${isRev ? '<em>已撤回</em>' : ''}</summary>` +
          `<div class="ag-diff-sides">` +
            (d.before !== '' ? `<div class="ag-side ag-before"><i>改前</i><p>${tx(d.before)}</p></div>` : '') +
            (d.after !== '' ? `<div class="ag-side ag-after"><i>改后</i><p>${tx(d.after)}</p></div>` : '') +
          `</div>` +
        `</details>` +
        `<div class="ag-diff-ops">` +
          (canJump ? `<button type="button" class="ag-mini" data-a="jump" data-v="${at(d.id)}" title="定位到画布">定位</button>` : '') +
          (canPartialRevert ? `<button type="button" class="ag-mini" data-a="agentRevertOne" data-v="${at(turn.id + '|' + d.id)}" title="仅撤回此项修改">撤回</button>` : '') +
        `</div>` +
      `</div>` +
    `</div>`;
  }).join('');

  if (isPending) {
    return `<div class="ag-card ag-proposal" data-turn-id="${at(turn.id)}">` +
      `<div class="ag-card-head"><span class="ag-badge is-brand">待审阅</span><b>共 ${diffs.length} 处修改提案</b><span class="ag-card-sub">已选 ${activeCount}/${diffs.length}</span></div>` +
      `<div class="ag-diff-list">${rows}</div>` +
      `<div class="ag-card-acts">` +
        `<button type="button" class="ag-btn-primary" data-a="agentApplyProposal" data-v="${at(turn.id)}"${activeCount ? '' : ' disabled'}>应用所选（${activeCount}）</button>` +
        `<button type="button" class="ag-btn-ghost" data-a="agentDiscardProposal" data-v="${at(turn.id)}">放弃</button>` +
      `</div>` +
    `</div>`;
  }

  return `<details class="ag-changes" data-changes-turn="${at(turn.id)}">` +
    `<summary>` +
      `<span class="ag-dot-ok">✓</span>` +
      `<span class="ag-changes-title">已应用 ${activeCount} 处修改</span>` +
      (turn.canUndo ? `<button type="button" class="ag-mini ag-undo-btn" data-a="agentUndo" data-v="${at(turn.id)}">撤销本轮</button>` : '') +
    `</summary>` +
    `<div class="ag-diff-list">${rows}</div>` +
  `</details>`;
}

function renderTurnError(turn) {
  if (!turn.error && turn.status !== 'aborted') return '';
  const msg = turn.error || '任务已停止，未提交修改。';
  const needModel = /模型|API|配置|HTTP 401|HTTP 403/i.test(msg);
  const canContinue = Boolean(turn.checkpoint && (turn.checkpoint.completedSteps?.length || turn.checkpoint.accessedResources?.length));
  return `<div class="ag-card ag-err-card">` +
    `<p class="ag-err-text">${tx(msg)}</p>` +
    `<div class="ag-card-acts">` +
      (canContinue ? `<button type="button" class="ag-mini is-brand" data-a="agentContinue" data-v="${at(turn.id)}">从检查点继续</button>` : '') +
      `<button type="button" class="ag-mini" data-a="agentRetry" data-v="${at(turn.id)}">重试</button>` +
      (needModel ? `<button type="button" class="ag-mini" data-a="settings">模型设置</button>` : '') +
    `</div>` +
  `</div>`;
}

function renderTurnDebug(turn) {
  const d = turn.debug;
  if (!turn.showDebug || !d) return '';
  const m = d.model || {};
  const u = d.usage || turn.usage || {};
  const ctx = d.contextSources || {};
  const cm = d.contextMetrics || {};
  const bd = cm.lastBreakdown || null;
  const win = cm.modelContextWindow || m.contextWindow || u.context_window || m.capabilities?.context || 128000;
  const peakCtx = cm.peakContextTokens || u.peak_context_tokens || bd?.totalEstimatedTokens || 0;
  const lastCtx = cm.lastRequestPromptTokens || u.last_context_tokens || bd?.totalEstimatedTokens || 0;
  const peakPct = win ? Math.min(100, Math.round((peakCtx / win) * 1000) / 10) : 0;

  const capBadges = [
    m.transport || '',
    m.vision ? '视觉开启' : '纯文本',
    m.capabilities?.reasoning ? '推理模型' : '',
    `${Math.round(win / 1000)}K 窗口`
  ].filter(Boolean).join(' · ');

  const singleCtxLine = [
    `当前 ${fmtNum(lastCtx)}`,
    `峰值 ${fmtNum(peakCtx)} / ${fmtNum(win)} (${peakPct}%)`,
    bd ? `驻留视觉帧 ${bd.visionFramesResident}` : ''
  ].filter(Boolean).join(' · ');

  const cumulativeLine = [
    `累计输入 ${fmtNum(u.prompt_tokens || 0)}`,
    `累计输出 ${fmtNum(u.completion_tokens || 0)}`,
    `任务合计 ${fmtNum(u.total_tokens || 0)}${u.estimated ? ' (估)' : ''}`,
    u.cache_read_tokens ? `缓存命中 ${fmtNum(u.cache_read_tokens)}` : '',
    u.reasoning_tokens ? `推理 ${fmtNum(u.reasoning_tokens)}` : ''
  ].filter(Boolean).join(' · ');

  const breakdownHtml = bd
    ? `<div class="ag-dbg-row"><span>上下文构成</span><b>` +
      `系统 ${fmtNum(bd.systemTokens)} · 工具(${bd.toolCount}) ${fmtNum(bd.toolsTokens)} · Skill ${fmtNum(bd.skillTokens)} · 对话 ${fmtNum(bd.userTokens + bd.assistantTokens)} · 工具结果 ${fmtNum(bd.toolResultTextTokens + bd.toolCallArgsTokens)} · 视觉(${bd.visionFramesResident}帧) ${fmtNum(bd.visionTokens)}` +
      (bd.compactionSummaryTokens ? ` · 摘要 ${fmtNum(bd.compactionSummaryTokens)}` : '') +
      `</b></div>`
    : '';

  const compEvents = cm.compactionEvents || [];
  const compHtml = compEvents.length
    ? `<div class="ag-dbg-row"><span>压缩记录</span><b>共触发 ${compEvents.length} 次：` +
      tx(compEvents.slice(-3).map(e =>
        `第${e.step || '?'}步 ${fmtNum(e.beforeTokens)}→${fmtNum(e.afterTokens)}` +
        [e.evictedVisionFrames ? `释放视觉${e.evictedVisionFrames}帧` : '', e.deduplicatedReads ? `去重${e.deduplicatedReads}` : '', e.foldedToolResults ? `折叠${e.foldedToolResults}` : '', e.droppedMessages ? `裁剪${e.droppedMessages}条` : ''].filter(Boolean).join('/')
      ).join('；')) +
      `</b></div>`
    : `<div class="ag-dbg-row"><span>压缩记录</span><b>未触发（当前占用未达压缩阈值）</b></div>`;

  const skillsLine = d.skillsLoaded?.length ? d.skillsLoaded.join(', ') : '无（默认通用规范）';
  const ctxLine = [
    `文档 v${ctx.draftVersion ?? '-'} (${ctx.blockCount ?? 0} 组件)`,
    ctx.hasSelection ? '含选区' : '无选区',
    ctx.refMaterials ? `@资料 ${ctx.refMaterials}` : '',
    ctx.refBlocks ? `@组件 ${ctx.refBlocks}` : '',
    `资料目录 ${ctx.totalMaterials ?? 0}`,
    ctx.visionFrames ? `视觉帧 ${ctx.visionFrames}` : ''
  ].filter(Boolean).join(' · ');
  const toolRows = (d.toolCalls || []).map((t, i) =>
    `<tr><td>${i + 1}</td><td><code>${tx(t.name)}</code></td><td>${tx(t.status)}</td><td>${t.durationMs ? `${t.durationMs}ms` : '-'}</td><td>${tx(t.argsPreview || '-')}</td><td>${tx(t.summary || '-')}</td></tr>`
  ).join('');
  const deniedHtml = d.deniedReasons?.length
    ? `<div class="ag-dbg-row"><span>权限拦截</span><b class="is-warn">${tx(d.deniedReasons.join('；'))}</b></div>`
    : '';
  const errHtml = d.error
    ? `<div class="ag-dbg-row"><span>诊断错误</span><b class="is-err">${tx(d.error)}</b></div>`
    : '';
  return `<details class="ag-debug">` +
    `<summary>调试详情 · ${tx(m.provider || '-')} / ${tx(m.modelId || '-')} · ${(d.toolCalls || []).length} 次工具调用${d.elapsedMs ? ` · ${d.elapsedMs}ms` : ''}</summary>` +
    `<div class="ag-dbg-body">` +
      `<div class="ag-dbg-row"><span>模型与能力</span><b>${tx(m.modelId || '-')}（${tx(capBadges)}）</b></div>` +
      `<div class="ag-dbg-row"><span>单次上下文</span><b>${tx(singleCtxLine)}</b></div>` +
      breakdownHtml +
      compHtml +
      `<div class="ag-dbg-row"><span>任务累计</span><b>${tx(cumulativeLine)}</b></div>` +
      `<div class="ag-dbg-row"><span>加载 Skill</span><b>${tx(skillsLine)}</b></div>` +
      `<div class="ag-dbg-row"><span>上下文来源</span><b>${tx(ctxLine)}</b></div>` +
      deniedHtml +
      errHtml +
      (toolRows
        ? `<div class="ag-dbg-table-wrap"><table class="ag-dbg-table"><thead><tr><th>#</th><th>工具</th><th>状态</th><th>耗时</th><th>参数</th><th>结果</th></tr></thead><tbody>${toolRows}</tbody></table></div>`
        : '') +
    `</div>` +
  `</details>`;
}

/* 底部只保留用户真正需要的操作，技术遥测一律不默认展示（调试面板仅在 turn.showDebug 时出现） */
function renderTurnFooter(turn) {
  if (turn.status === 'running' || turn.status === 'waiting') return '';
  const acts = [];
  if (turn.hasExport) {
    acts.push(`<button type="button" class="ag-mini is-brand" data-a="agentDownload" data-v="${at(turn.id)}">下载微信 HTML</button>`);
  }
  const dbgHtml = renderTurnDebug(turn);
  if (!acts.length && !dbgHtml) return '';
  return (acts.length ? `<div class="ag-turn-foot"><span class="ag-turn-acts">${acts.join('')}</span></div>` : '') + dbgHtml;
}

/* ── 时间线分段：把 turn.timeline 归一化为「文本 / 工具组 / 审批 / 交互」四类分段 ── */
function resolveToolSteps(e, byId) {
  if (Array.isArray(e.steps)) return e.steps.filter(Boolean);
  if (e.step) return [e.step];
  if (Array.isArray(e.callIds)) return e.callIds.map(id => byId.get(id)).filter(Boolean);
  if (e.callId) return [byId.get(e.callId) || e];
  if (e.name) return [e];
  return [];
}

function collectSegments(turn) {
  const steps = (turn.steps || []).filter(Boolean);
  const running = turn.status === 'running' || turn.status === 'waiting';
  const tl = Array.isArray(turn.timeline) ? turn.timeline.filter(Boolean) : null;

  if (!tl || !tl.length) {
    const segs = [];
    if (steps.length) segs.push({ key: 'g0', kind: 'tool', steps, running });
    if ((turn.approvals || []).length) segs.push({ key: 'a0', kind: 'approvals', approvals: turn.approvals });
    if ((turn.interactions || []).length) segs.push({ key: 'i0', kind: 'interactions', interactions: turn.interactions });
    if (turn.text) segs.push({ key: 't0', kind: 'text', text: turn.text });
    return segs;
  }

  const byId = new Map(steps.filter(s => s.callId).map(s => [s.callId, s]));
  const apprById = new Map((turn.approvals || []).filter(a => a && a.id).map(a => [a.id, a]));
  const ixById = new Map((turn.interactions || []).filter(ix => ix && ix.id).map(ix => [ix.id, ix]));
  const seenAppr = new Set();
  const seenIx = new Set();
  const segs = [];
  let nText = 0, nAppr = 0, nIx = 0, nTool = 0;
  const pushTool = list => {
    if (!list.length) return;
    const prev = segs[segs.length - 1];
    if (prev && prev.kind === 'tool') prev.steps = prev.steps.concat(list);
    else segs.push({ key: 'g' + (nTool++), kind: 'tool', steps: list, running });
  };
  const pushText = txt => { if (txt) segs.push({ key: 't' + (nText++), kind: 'text', text: txt }); };
  const pushApproval = a => { if (a) { if (a.id) seenAppr.add(a.id); segs.push({ key: 'a' + (nAppr++), kind: 'approvals', approvals: [a] }); } };
  const pushIx = ix => { if (ix) { if (ix.id) seenIx.add(ix.id); segs.push({ key: 'i' + (nIx++), kind: 'interactions', interactions: [ix] }); } };

  for (const raw of tl) {
    const e = raw && raw.entry ? raw.entry : raw;
    if (!e || typeof e !== 'object') continue;
    const type = String(e.type || e.kind || '').toLowerCase();
    if (/approv/.test(type)) pushApproval(e.approval || (e.id ? apprById.get(e.id) : null) || e);
    else if (/interact|^ix$|ask|card/.test(type)) pushIx(e.interaction || e.ix || (e.id ? ixById.get(e.id) : null) || e);
    else if (/tool|step|call/.test(type)) pushTool(resolveToolSteps(e, byId));
    else if (/text|md|markdown|message|content/.test(type)) pushText(e.text || e.markdown || e.content || '');
    else if (e.steps || e.step || e.callId || e.callIds) pushTool(resolveToolSteps(e, byId));
    else if (e.approval || (e.items && e.id)) pushApproval(e.approval || e);
    else if (e.interaction || e.ix || e.fields || e.display) pushIx(e.interaction || e.ix || e);
    else if (typeof e.text === 'string' || typeof e.markdown === 'string') pushText(e.text || e.markdown || '');
    else if (e.name) pushTool([e]);
  }
  for (const a of (turn.approvals || [])) if (a && (!a.id || !seenAppr.has(a.id))) pushApproval(a);
  for (const ix of (turn.interactions || [])) if (ix && (!ix.id || !seenIx.has(ix.id))) pushIx(ix);
  if (!nText && turn.text) pushText(turn.text);
  return segs;
}

function segmentSignature(seg) {
  if (seg.kind === 'tool') {
    return JSON.stringify([seg.steps.map(s => [s.callId, s.name, s.status, s.summary, s.durationMs]), seg.running]);
  }
  if (seg.kind === 'approvals') return JSON.stringify(seg.approvals);
  if (seg.kind === 'interactions') {
    return JSON.stringify(seg.interactions.map(ix => [ix.id, ix.status, ix.error || '', ix.display || []]));
  }
  return seg.text;
}

function buildSegmentNode(seg, turn, wasOpen) {
  const node = document.createElement('div');
  node.className = 'ag-seg';
  node.dataset.seg = seg.key;
  node.dataset.sig = seg.sig;
  if (seg.kind === 'tool') {
    const hasError = seg.steps.some(s => s.status === 'error' || s.status === 'denied');
    node.innerHTML = renderActGroup(seg.steps, seg.running, wasOpen || hasError);
  } else if (seg.kind === 'approvals') {
    node.innerHTML = seg.approvals.map(a => renderApprovalCard(turn.id, a)).join('');
  } else if (seg.kind === 'interactions') {
    node.innerHTML = seg.interactions.map(ix => renderInteractionCard(turn.id, ix)).join('');
  } else {
    node.innerHTML = `<div class="ag-md">${renderMarkdown(seg.text)}</div>`;
  }
  return node;
}

export function createAgentRenderer(panel) {
  let mounted = false;
  const itemNodes = new Map();
  let streamEl = null;
  let barTitleEl = null;
  let modelBtnEl = null;
  let modeBtnEl = null;
  let uploadsEl = null;
  let chipsEl = null;
  let promptEl = null;
  let sendBtnEl = null;
  let stopBtnEl = null;
  let liveStatusEl = null;
  let popoverEl = null;
  let dropHintEl = null;

  function ensureShell() {
    if (mounted && panel.querySelector('.agent-studio')) return;
    itemNodes.clear();
    panel.innerHTML =
      `<div class="agent-studio">` +
        `<div class="ag-bar" data-a="ai">` +
          `<button type="button" class="ag-thread-btn" data-a="agentThreads" title="切换或管理历史对话">` +
            `${CHAT_ICON}<span class="ag-thread-title">新对话</span><span class="ag-caret">▾</span>` +
          `</button>` +
          `<button type="button" class="ag-icon-btn" data-a="agentNewThread" title="新建对话" aria-label="新建对话">${ic('plus', 14)}</button>` +
          `<span class="ag-bar-gap"></span>` +
          `<button type="button" class="ag-icon-btn" data-a="agentMore" title="更多操作" aria-label="更多操作">${ic('more', 14)}</button>` +
        `</div>` +
        `<div class="ag-stream" id="agent-log" aria-live="polite"></div>` +
        `<div class="ag-composer">` +
          `<div class="ag-uploads" hidden></div>` +
          `<div class="ag-composer-card">` +
            `<div class="ag-chips" hidden></div>` +
            `<textarea id="agent-prompt" rows="2" placeholder="输入需求，@ 引用资料或组件，/ 调用技能…" aria-label="向 AI 描述需求"></textarea>` +
            `<div class="ag-composer-bar">` +
              `<label class="ag-icon-btn ag-attach" title="上传参考资料（PDF/图片/Word/MD/TXT，不插入画布）">${ic('upload', 14)}<input type="file" id="agent-files" multiple accept="${ACCEPTED_MATERIAL_EXTS}"></label>` +
              `<input type="file" id="agent-pdf" accept="application/pdf" hidden>` +
              `<button type="button" class="ag-icon-btn" data-a="agentRefMenu" title="引用资料或组件 (@)">@</button>` +
              `<button type="button" class="ag-icon-btn" data-a="agentSkillMenu" title="选择技能 (/)">/</button>` +
              `<span class="ag-live-status"></span>` +
              `<button type="button" class="ag-pill ag-mode-pill" data-a="agentModeMenu" title="切换 Agent 执行权限"><span>协作</span></button>` +
              `<button type="button" class="ag-pill ag-model-pill" data-a="settings" title="切换模型">${ic('sparkle', 12)}<span>选择模型</span></button>` +
              `<button type="button" class="ag-stop-btn" data-a="agentStop" hidden>${ic('x', 13)}停止</button>` +
              `<button type="button" class="ag-send-btn" data-a="agentSend" title="发送 (Enter)" aria-label="发送">${ic('publish', 15)}<span class="ag-sr-only">发送</span></button>` +
            `</div>` +
          `</div>` +
        `</div>` +
        `<div class="ag-drop-hint" hidden>松开上传为 AI 参考资料（不会自动插入画布）</div>` +
        `<div class="ag-popover" hidden></div>` +
      `</div>`;
    mounted = true;
    streamEl = panel.querySelector('#agent-log');
    barTitleEl = panel.querySelector('.ag-thread-title');
    modelBtnEl = panel.querySelector('.ag-model-pill');
    modeBtnEl = panel.querySelector('.ag-mode-pill');
    uploadsEl = panel.querySelector('.ag-uploads');
    chipsEl = panel.querySelector('.ag-chips');
    promptEl = panel.querySelector('#agent-prompt');
    sendBtnEl = panel.querySelector('.ag-send-btn');
    stopBtnEl = panel.querySelector('.ag-stop-btn');
    liveStatusEl = panel.querySelector('.ag-live-status');
    popoverEl = panel.querySelector('.ag-popover');
    dropHintEl = panel.querySelector('.ag-drop-hint');
  }

  function autoResizePrompt() {
    if (!promptEl) return;
    promptEl.style.height = 'auto';
    promptEl.style.height = Math.min(140, Math.max(44, promptEl.scrollHeight)) + 'px';
  }

  function setDragActive(on) {
    if (dropHintEl) dropHintEl.hidden = !on;
  }

  function renderEmptyState(isExam) {
    const hints = isExam
      ? [
          ['按试卷模板成稿', '导入附件，按试卷分享模板成稿。读取全部试题页，设置标题、摘要和前言，按原题号逐题撰写考点后检查缺页与漏号。缺少的答案或链接请留空。'],
          ['检查缺页与题号', '检查当前稿件的缺页、题号连续性与品牌结构，并列出待核对项。'],
          ['优化当前选中段落', '帮我润色当前选中的段落，保留已有加粗和化学式格式。']
        ]
      : [
          ['整理文章结构与排版', '帮我梳理这篇文章的结构层次，并优化标题与段落排版。'],
          ['化学式与术语校对', '校对全文中的化学式、离子方程式和术语表达，保留原有样式。'],
          ['润色当前选中段落', '帮我润色当前选中的段落，使其更清晰简洁。']
        ];
    return `<div class="ag-welcome">` +
      `<div class="ag-welcome-mark"><span class="ag-spark">${ic('sparkle', 20)}</span></div>` +
      `<span class="ag-welcome-eyebrow">化韵助手</span>` +
      `<h4>你好，今天想编辑什么？</h4>` +
      `<p>可拖入 PDF、Word、图片或 Markdown 作为参考资料（不污染画布），输入 @ 引用资料或组件。</p>` +
      `<div class="ag-starters">` +
        hints.map(([label, val]) =>
          `<button type="button" class="ag-starter" data-a="agentHint" data-v="${at(val)}">${tx(label)}</button>`
        ).join('') +
      `</div>` +
    `</div>`;
  }

  function buildUserNode(item) {
    const el = document.createElement('div');
    el.className = 'ag-item ag-user';
    el.dataset.itemId = item.id;
    const metas = [];
    if (item.skillHint) metas.push(`<span class="ag-u-tag">/${tx(item.skillHint)}</span>`);
    if (item.fileName) metas.push(`<span class="ag-u-tag">${ic('file', 11)}${tx(item.fileName)}</span>`);
    for (const ref of item.references || []) {
      if (ref.kind === 'material') {
        metas.push(`<button type="button" class="ag-u-tag is-link" data-a="agentOpenCitation" data-v="${at(ref.id + '|')}">${ic('file', 11)}@${tx(ref.label)}</button>`);
      } else if (ref.kind === 'block') {
        metas.push(`<button type="button" class="ag-u-tag is-link" data-a="jump" data-v="${at(ref.id)}">@${tx(ref.label)}</button>`);
      }
    }
    if (item.selectionLabel) metas.push(`<span class="ag-u-tag">所选：${tx(item.selectionLabel)}</span>`);
    el.innerHTML =
      (metas.length ? `<div class="ag-u-metas">${metas.join('')}</div>` : '') +
      `<div class="ag-u-bubble">${tx(item.text)}</div>`;
    return el;
  }

  function buildTurnNode(turn) {
    const el = document.createElement('div');
    el.className = 'ag-item ag-turn';
    el.dataset.itemId = turn.id;
    el.innerHTML =
      `<div class="ag-turn-thinking"></div>` +
      `<div class="ag-turn-flow"></div>` +
      `<div class="ag-turn-citations"></div>` +
      `<div class="ag-turn-changes"></div>` +
      `<div class="ag-turn-error"></div>` +
      `<div class="ag-turn-footer"></div>`;
    updateTurnNode(el, turn, true);
    return el;
  }

  /* 交错时间线：逐分段按签名增量替换，未变化的分段节点原样保留（不打断填写中的表单） */
  function updateFlow(el, turn, force) {
    const flowHost = el.querySelector('.ag-turn-flow');
    const running = turn.status === 'running' || turn.status === 'waiting';
    const segs = collectSegments(turn).map(s => Object.assign(s, { sig: segmentSignature(s) }));

    const openKeys = new Set();
    for (const d of flowHost.querySelectorAll('details.ag-act[open]')) {
      openKeys.add(d.closest('.ag-seg')?.dataset.seg || '');
    }

    const existing = new Map();
    for (const node of Array.from(flowHost.children)) {
      if (node.dataset.seg) existing.set(node.dataset.seg, node);
    }

    const wanted = new Set(segs.map(s => s.key));
    for (const [key, node] of existing) {
      if (!wanted.has(key)) {
        node.remove();
        existing.delete(key);
      }
    }

    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      let node = existing.get(seg.key);
      if (!node || node.dataset.sig !== seg.sig) {
        const wasOpen = openKeys.has(seg.key);
        const fresh = buildSegmentNode(seg, turn, wasOpen);
        if (node) node.replaceWith(fresh);
        node = fresh;
      }
      const cur = flowHost.children[i];
      if (cur !== node) flowHost.insertBefore(node, cur || null);
    }

    const hasText = segs.some(s => s.kind === 'text' && s.text);
    const hasRunningTool = segs.some(s => s.kind === 'tool' && s.steps.some(x => x.status === 'running'));
    const thinkHost = el.querySelector('.ag-turn-thinking');
    const thinkSig = running && !hasText && !hasRunningTool ? '1' : '';
    if (force || thinkHost.dataset.sig !== thinkSig) {
      thinkHost.dataset.sig = thinkSig;
      thinkHost.innerHTML = thinkSig
        ? `<div class="ag-thinking">` +
            `<span class="ag-spark">${ic('sparkle', 14)}</span>` +
            `<span class="ag-thinking-txt is-shimmer">正在思考…</span>` +
            `<span class="ag-dots"><i></i><i></i><i></i></span>` +
          `</div>`
        : '';
    }
  }

  function updateTurnNode(el, turn, force = false) {
    const running = turn.status === 'running' || turn.status === 'waiting';
    el.classList.toggle('is-running', running);

    updateFlow(el, turn, force);

    const citeHost = el.querySelector('.ag-turn-citations');
    const citeSig = JSON.stringify(turn.citations || []);
    if (force || citeHost.dataset.sig !== citeSig) {
      citeHost.dataset.sig = citeSig;
      citeHost.innerHTML = renderCitations(turn.citations);
    }

    const diffHost = el.querySelector('.ag-turn-changes');
    const diffSig = JSON.stringify([
      turn.changeState, turn.conflictReason || '', turn.canUndo, turn.canRevert,
      turn.revertedIds || [],
      turn.selectedDiffIds || null,
      (turn.diff || []).map(d => [d.id, d.label, d.before.length, d.after.length])
    ]);
    if (force || diffHost.dataset.sig !== diffSig) {
      diffHost.dataset.sig = diffSig;
      const opened = new Set(Array.from(diffHost.querySelectorAll('details[open]'), d => d.dataset.change || d.dataset.changesTurn));
      diffHost.innerHTML = renderDiffCard(turn);
      for (const d of diffHost.querySelectorAll('details')) {
        const key = d.dataset.change || d.dataset.changesTurn;
        if (key && opened.has(key)) d.open = true;
      }
    }

    const errHost = el.querySelector('.ag-turn-error');
    const errSig = `${turn.status}|${turn.error || ''}`;
    if (force || errHost.dataset.sig !== errSig) {
      errHost.dataset.sig = errSig;
      errHost.innerHTML = renderTurnError(turn);
    }

    const footHost = el.querySelector('.ag-turn-footer');
    const footSig = `${turn.status}|${turn.hasExport ? 1 : 0}|${turn.showDebug ? 1 : 0}|${turn.debug ? JSON.stringify(turn.debug) : ''}`;
    if (force || footHost.dataset.sig !== footSig) {
      footHost.dataset.sig = footSig;
      footHost.innerHTML = renderTurnFooter(turn);
    }
  }

  function renderHeaderAndComposer(vm) {
    barTitleEl.textContent = vm.threadTitle || '新对话';

    const modelLabel = vm.model || '选择模型';
    const modelSpan = modelBtnEl.querySelector('span');
    if (modelSpan) modelSpan.textContent = modelLabel;
    modelBtnEl.title = `当前模型：${modelLabel}（点击切换）`;
    modelBtnEl.classList.toggle('is-unset', !vm.model);

    const modeLabels = {review: '审阅', collaborative: '协作', autonomous: '自主'};
    const modeLabel = modeLabels[vm.permissionMode] || modeLabels.collaborative;
    const modeSpan = modeBtnEl?.querySelector('span');
    if (modeSpan) modeSpan.textContent = modeLabel;
    if (modeBtnEl) modeBtnEl.title = `当前执行权限：${modeLabel}（点击切换）`;

    // 内联上传进度（无弹窗打断）
    const uploads = vm.uploads || [];
    const upSig = JSON.stringify(uploads);
    if (uploadsEl.dataset.sig !== upSig) {
      uploadsEl.dataset.sig = upSig;
      uploadsEl.innerHTML = uploads.map(u =>
        `<div class="ag-up-row"><span class="ag-spin"></span><b>${tx(u.name)}</b><em>${tx(u.status)}</em></div>`
      ).join('');
      uploadsEl.hidden = !uploads.length;
    }

    // 上下文、@ 引用与附件芯片（空时彻底隐藏，零占位）
    const chips = [];
    if (vm.selection && vm.useSelection) {
      chips.push(`<span class="ag-chip" title="本次对话参考当前选区"><em>所选</em><span>${tx(vm.selection)}</span><button type="button" class="ag-chip-x" data-a="agentMuteSelection" aria-label="忽略选区">×</button></span>`);
    }
    if (vm.skillLabel) {
      chips.push(`<span class="ag-chip is-brand"><em>/</em><span>${tx(vm.skillLabel)}</span><button type="button" class="ag-chip-x" data-a="agentClearSkill" aria-label="清除指定技能">×</button></span>`);
    }
    if (vm.fileName) {
      chips.push(`<span class="ag-chip ag-file"><em>PDF</em><span>${tx(vm.fileName)}</span><button type="button" class="ag-chip-x" data-a="agentDetach" aria-label="移除 PDF">×</button></span>`);
    }
    for (const ref of vm.references || []) {
      if (ref.kind === 'material') {
        const sc = SCOPE_LABELS[ref.scope] || ref.scope;
        chips.push(
          `<span class="ag-chip is-brand" data-ref-id="${at(ref.id)}">` +
            `<button type="button" class="ag-chip-scope" data-a="agentChipScope" data-v="${at(ref.id)}" title="点击调整资料作用域">${tx(sc)}▾</button>` +
            `<button type="button" class="ag-chip-open" data-a="agentOpenCitation" data-v="${at(ref.id + '|' + (ref.page || ''))}" title="点击预览 ${at(ref.label)}">@${tx(ref.label)}</button>` +
            `<button type="button" class="ag-chip-x" data-a="agentRemoveRef" data-v="${at('material:' + ref.id)}" aria-label="移除引用">×</button>` +
          `</span>`
        );
      } else if (ref.kind === 'block') {
        chips.push(
          `<span class="ag-chip">` +
            `<button type="button" class="ag-chip-open" data-a="jump" data-v="${at(ref.id)}">@${tx(ref.label)}</button>` +
            `<button type="button" class="ag-chip-x" data-a="agentRemoveRef" data-v="${at('block:' + ref.id)}" aria-label="移除引用">×</button>` +
          `</span>`
        );
      }
    }

    const chipHtml = chips.join('');
    if (chipsEl.dataset.sig !== chipHtml) {
      chipsEl.dataset.sig = chipHtml;
      chipsEl.innerHTML = chipHtml;
      chipsEl.hidden = !chips.length;
    }

    if (promptEl && promptEl.value !== vm.input) {
      promptEl.value = vm.input;
      autoResizePrompt();
    }

    liveStatusEl.textContent = vm.running ? (vm.status || '处理中…') : '';
    liveStatusEl.classList.toggle('is-active', !!vm.running);
    stopBtnEl.hidden = !(vm.running && !vm.committed);
    sendBtnEl.hidden = !!vm.running;
    sendBtnEl.disabled = !!vm.running;
  }

  function render(vm) {
    ensureShell();
    const stickBottom = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 36;

    renderHeaderAndComposer(vm);

    const items = vm.items || [];
    if (!items.length) {
      if (!streamEl.querySelector('.ag-welcome')) {
        itemNodes.clear();
        streamEl.innerHTML = renderEmptyState(vm.isExam);
      }
    } else {
      const welcome = streamEl.querySelector('.ag-welcome');
      if (welcome) welcome.remove();
      const wanted = new Set(items.map(it => it.id));
      for (const [id, node] of itemNodes) {
        if (!wanted.has(id)) {
          node.remove();
          itemNodes.delete(id);
        }
      }
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        let node = itemNodes.get(it.id);
        if (!node) {
          node = it.type === 'user_message' ? buildUserNode(it) : buildTurnNode(it);
          itemNodes.set(it.id, node);
          streamEl.appendChild(node);
        } else if (it.type === 'assistant_turn') {
          updateTurnNode(node, it);
        }
      }
    }

    if (stickBottom) {
      streamEl.scrollTop = streamEl.scrollHeight;
    }
  }

  // 浮层定位：以 .agent-studio 为坐标系。垂直方向只允许落在「面板顶部 ~ 输入区上沿」之间，
  // 绝不遮挡输入框；水平方向夹在面板内并保留边距；高度超出可用空间时内部滚动。
  function showPopover(html, anchor) {
    ensureShell();
    if (!html) {
      popoverEl.hidden = true;
      popoverEl.innerHTML = '';
      return;
    }
    popoverEl.innerHTML = html;
    popoverEl.hidden = false;
    popoverEl.style.maxHeight = 'none';
    if (!anchor) return;

    const studioEl = panel.querySelector('.agent-studio');
    const studioRect = studioEl.getBoundingClientRect();
    const composerRect = (panel.querySelector('.ag-composer') || studioEl).getBoundingClientRect();
    const rect = anchor.getBoundingClientRect();
    const vh = document.documentElement.clientHeight || studioRect.bottom;
    const GAP = 6;
    const EDGE = 8;

    const barRect = panel.querySelector('.ag-bar')?.getBoundingClientRect();
    const safeTop = Math.max((barRect ? barRect.bottom : studioRect.top) + EDGE, EDGE);
    const safeBottom = Math.min(composerRect.top - EDGE, vh - EDGE);

    const popW = popoverEl.offsetWidth;
    const maxLeft = Math.max(EDGE, studioRect.width - popW - EDGE);
    popoverEl.style.left = Math.round(Math.max(EDGE, Math.min(rect.left - studioRect.left, maxLeft))) + 'px';
    popoverEl.style.right = 'auto';

    // 锚点在输入区内（@ / / / 引用芯片 / 文本框）只能向上展开，且以安全底边为基准计算可用高度
    const inComposer = rect.top >= composerRect.top - 1;
    const roomBelow = safeBottom - (rect.bottom + GAP);
    const anchorAboveBottom = inComposer ? safeBottom : Math.min(rect.top - GAP, safeBottom);
    const roomAbove = anchorAboveBottom - safeTop;
    const natural = popoverEl.scrollHeight;
    const placeBelow = !inComposer && (roomBelow >= natural || roomBelow >= roomAbove);

    const maxAllowed = Math.min(380, Math.max(0, placeBelow ? roomBelow : roomAbove));
    popoverEl.style.maxHeight = Math.max(120, Math.min(natural, maxAllowed)) + 'px';
    if (placeBelow) {
      popoverEl.style.top = Math.round(rect.bottom - studioRect.top + GAP) + 'px';
      popoverEl.style.bottom = 'auto';
    } else {
      popoverEl.style.top = 'auto';
      popoverEl.style.bottom = Math.round(studioRect.bottom - anchorAboveBottom) + 'px';
    }
  }

  function hidePopover() {
    if (popoverEl) {
      popoverEl.hidden = true;
      popoverEl.innerHTML = '';
    }
  }

  function resetMount() {
    mounted = false;
    itemNodes.clear();
  }

  return { render, autoResizePrompt, setDragActive, showPopover, hidePopover, resetMount };
}
