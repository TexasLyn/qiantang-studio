/* 钱塘化韵 · 通用 Agent 对话内交互协议 —— admin/interactions.js
   由模型通过统一 ask_user 工具动态驱动，严格经由白名单 Schema 校验与受控渲染器生成，
   绝不允许模型输出或执行任意 HTML / JavaScript。
   支持：单选、多选、文本/长文本输入、多字段表单、操作确认、文件选择、方案选择、任务反馈。 */

import { escapeHtml } from './richtext.js';

export const INTERACTION_KINDS = Object.freeze([
  'question', 'confirm', 'plan', 'form', 'file_select', 'feedback'
]);

export const FIELD_TYPES = Object.freeze([
  'single_select', 'multi_select', 'text', 'textarea', 'confirm', 'file_select'
]);

const MAX_FIELDS = 6;
const MAX_OPTIONS = 16;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,48}$/;

function clip(v, max = 300) {
  return String(v == null ? '' : v).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim().slice(0, max);
}

function at(s) {
  return escapeHtml(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* 规范化并严格校验模型传入的 ask_user 参数 */
export function normalizeInteractionSpec(raw, { materials = [] } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('交互参数必须是对象');
  }
  const title = clip(raw.title, 140);
  if (!title) throw new Error('交互组件缺少 title');
  const description = clip(raw.description || '', 500);
  const kind = INTERACTION_KINDS.includes(raw.kind) ? raw.kind : 'question';
  const submitLabel = clip(raw.submitLabel || (kind === 'confirm' ? '确认' : '提交'), 30) || '提交';
  const cancelLabel = clip(raw.cancelLabel || '取消', 30) || '取消';

  if (!Array.isArray(raw.fields) || raw.fields.length < 1 || raw.fields.length > MAX_FIELDS) {
    throw new Error(`fields 必须包含 1 到 ${MAX_FIELDS} 个字段`);
  }

  const seenIds = new Set();
  const fields = raw.fields.map((f, idx) => {
    if (!f || typeof f !== 'object' || Array.isArray(f)) {
      throw new Error(`fields[${idx}] 格式无效`);
    }
    const id = clip(f.id || `f${idx + 1}`, 48);
    if (!SAFE_ID_RE.test(id) || seenIds.has(id)) {
      throw new Error(`字段 id 无效或重复：${id}`);
    }
    seenIds.add(id);

    const type = f.type;
    if (!FIELD_TYPES.includes(type)) {
      throw new Error(`不支持的交互字段类型：${String(type)}`);
    }
    const label = clip(f.label, 120);
    if (!label) throw new Error(`字段 ${id} 缺少 label`);
    const fieldDesc = clip(f.description || '', 300);
    const required = f.required !== false;
    const placeholder = clip(f.placeholder || '', 120);
    const allowCustom = !!f.allowCustom;

    let options = [];
    if (type === 'single_select' || type === 'multi_select') {
      if (!Array.isArray(f.options) || f.options.length < 1 || f.options.length > MAX_OPTIONS) {
        throw new Error(`字段 ${id} 的 options 须包含 1 到 ${MAX_OPTIONS} 项`);
      }
      const seenOpt = new Set();
      options = f.options.map((o, oi) => {
        const obj = typeof o === 'string' ? { value: o, label: o } : o;
        if (!obj || typeof obj !== 'object') throw new Error(`字段 ${id}.options[${oi}] 无效`);
        const value = clip(obj.value ?? obj.label, 120);
        const optLabel = clip(obj.label ?? obj.value, 120);
        if (!value || !optLabel || seenOpt.has(value)) {
          throw new Error(`字段 ${id}.options[${oi}] 缺少值或重复`);
        }
        seenOpt.add(value);
        return {
          value,
          label: optLabel,
          description: clip(obj.description || '', 220),
          badge: clip(obj.badge || '', 24)
        };
      });
    } else if (type === 'file_select') {
      const scopeFilter = ['all', 'temp', 'draft', 'public'].includes(f.materialScope) ? f.materialScope : 'all';
      const scoped = materials.filter(m => scopeFilter === 'all' || m.scope === scopeFilter);
      options = scoped.slice(0, 30).map(m => ({
        value: m.id,
        label: m.name,
        description: `${m.ext.toUpperCase()}${m.pageCount ? ` · ${m.pageCount} 页` : ''}`,
        badge: m.scope === 'public' ? '公共' : m.scope === 'draft' ? '本稿' : '临时'
      }));
    }

    // 规范化默认值
    let defaultValue = null;
    if (type === 'single_select') {
      const dv = f.defaultValue != null ? String(f.defaultValue) : '';
      defaultValue = options.some(o => o.value === dv) ? dv : '';
    } else if (type === 'multi_select' || (type === 'file_select' && f.multiple !== false)) {
      const arr = Array.isArray(f.defaultValue) ? f.defaultValue.map(String) : [];
      defaultValue = arr.filter(v => options.some(o => o.value === v));
    } else if (type === 'file_select') {
      const dv = f.defaultValue != null ? String(f.defaultValue) : '';
      defaultValue = options.some(o => o.value === dv) ? dv : '';
    } else if (type === 'confirm') {
      defaultValue = f.defaultValue === true;
    } else {
      defaultValue = f.defaultValue != null ? clip(f.defaultValue, 2000) : '';
    }

    return {
      id,
      type,
      label,
      description: fieldDesc,
      required,
      placeholder,
      allowCustom,
      multiple: type === 'file_select' ? f.multiple !== false : type === 'multi_select',
      options,
      defaultValue
    };
  });

  return { title, description, kind, submitLabel, cancelLabel, fields };
}

/* 校验用户提交的表单值，输出结构化结果 */
export function validateInteractionSubmission(spec, rawValues) {
  const input = rawValues && typeof rawValues === 'object' ? rawValues : {};
  const values = {};
  const display = [];
  const errors = {};

  for (const f of spec.fields) {
    const v = input[f.id];
    const customText = clip(input[f.id + '__custom'] || '', 500);

    if (f.type === 'single_select' || (f.type === 'file_select' && !f.multiple)) {
      let chosen = typeof v === 'string' ? v.trim() : '';
      if (chosen === '__custom__' && f.allowCustom) {
        if (!customText) {
          if (f.required) errors[f.id] = '请填写自定义内容';
          chosen = '';
        } else {
          values[f.id] = customText;
          display.push({ label: f.label, value: customText });
          continue;
        }
      }
      const opt = f.options.find(o => o.value === chosen);
      if (!opt) {
        if (f.required) errors[f.id] = f.options.length ? '请选择一项' : '当前没有可选资料';
        else values[f.id] = null;
      } else {
        values[f.id] = opt.value;
        display.push({ label: f.label, value: opt.label });
      }
    } else if (f.type === 'multi_select' || (f.type === 'file_select' && f.multiple)) {
      const arr = Array.isArray(v) ? v.map(String) : [];
      const validOpts = f.options.filter(o => arr.includes(o.value));
      const outVals = validOpts.map(o => o.value);
      const outLabels = validOpts.map(o => o.label);
      if (f.allowCustom && customText) {
        outVals.push(customText);
        outLabels.push(customText);
      }
      if (f.required && !outVals.length) {
        errors[f.id] = f.options.length ? '请至少选择一项' : '当前没有可选资料';
      } else {
        values[f.id] = outVals;
        if (outLabels.length) display.push({ label: f.label, value: outLabels.join('、') });
      }
    } else if (f.type === 'confirm') {
      const checked = v === true || v === 'true' || v === 'on';
      if (f.required && !checked) {
        errors[f.id] = '请勾选确认';
      } else {
        values[f.id] = checked;
        display.push({ label: f.label, value: checked ? '已确认' : '未确认' });
      }
    } else {
      const text = clip(v || '', 4000);
      if (f.required && !text) {
        errors[f.id] = '请填写此项';
      } else {
        values[f.id] = text;
        if (text) display.push({ label: f.label, value: text });
      }
    }
  }

  return {
    ok: Object.keys(errors).length === 0,
    values,
    display,
    errors
  };
}

/* 通用受控渲染器：将规范化交互协议渲染为简洁、防 XSS 的对话内组件 */
export function renderInteractionCard(turnId, interaction) {
  const { id, spec, status = 'pending', display = [], error = '' } = interaction;
  if (!spec) return '';

  // 已提交 / 已取消 / 已中断：锁定为清晰的只读历史摘要，杜绝重复提交
  if (status !== 'pending') {
    const cls = status === 'submitted' ? 'is-ok' : 'is-warn';
    const tag = status === 'submitted' ? '✓ 已回复' : status === 'cancelled' ? '⊘ 已取消' : '已中断';
    const summary = status === 'submitted' && display.length
      ? `<div class="ag-ix-summary">${display.map(d =>
          `<div class="ag-ix-sum-row"><em>${escapeHtml(d.label)}</em><span>${escapeHtml(d.value)}</span></div>`
        ).join('')}</div>`
      : '';
    return `<div class="ag-card ag-ix-done ${cls}" data-ix-id="${at(id)}">` +
      `<div class="ag-card-head"><span class="ag-badge ${status === 'submitted' ? 'is-brand' : 'is-warn'}">${tag}</span><b>${escapeHtml(spec.title)}</b></div>` +
      summary +
    `</div>`;
  }

  const kindBadge = {
    question: '需回复',
    confirm: '需确认',
    plan: '方案选择',
    form: '补充信息',
    file_select: '选择资料',
    feedback: '结果反馈'
  }[spec.kind] || '需回复';

  const fieldsHtml = spec.fields.map(f => {
    const reqMark = f.required ? '<i class="ag-req">*</i>' : '';
    const desc = f.description ? `<p class="ag-ix-desc">${escapeHtml(f.description)}</p>` : '';
    let control = '';

    if (f.type === 'single_select' || (f.type === 'file_select' && !f.multiple)) {
      if (!f.options.length) {
        control = `<p class="ag-ix-empty">当前作用域暂无可选资料，请先拖入或上传文件。</p>`;
      } else {
        const items = f.options.map(o => {
          const checked = f.defaultValue === o.value ? ' checked' : '';
          return `<label class="ag-ix-opt">` +
            `<input type="radio" name="ix_${at(id)}_${at(f.id)}" data-ix-field="${at(f.id)}" value="${at(o.value)}"${checked}>` +
            `<span class="ag-ix-opt-body">` +
              `<span class="ag-ix-opt-top"><b>${escapeHtml(o.label)}</b>${o.badge ? `<em class="ag-ix-badge">${escapeHtml(o.badge)}</em>` : ''}</span>` +
              (o.description ? `<small>${escapeHtml(o.description)}</small>` : '') +
            `</span>` +
          `</label>`;
        }).join('');
        const custom = f.allowCustom
          ? `<label class="ag-ix-opt ag-ix-custom">` +
              `<input type="radio" name="ix_${at(id)}_${at(f.id)}" data-ix-field="${at(f.id)}" value="__custom__">` +
              `<span class="ag-ix-opt-body"><input type="text" class="ag-ix-input" data-ix-custom="${at(f.id)}" placeholder="其他说明…"></span>` +
            `</label>`
          : '';
        control = `<div class="ag-ix-opts">${items}${custom}</div>`;
      }
    } else if (f.type === 'multi_select' || (f.type === 'file_select' && f.multiple)) {
      if (!f.options.length) {
        control = `<p class="ag-ix-empty">当前作用域暂无可选资料，请先拖入或上传文件。</p>`;
      } else {
        const defaults = new Set(Array.isArray(f.defaultValue) ? f.defaultValue : []);
        const items = f.options.map(o => {
          const checked = defaults.has(o.value) ? ' checked' : '';
          return `<label class="ag-ix-opt">` +
            `<input type="checkbox" data-ix-field="${at(f.id)}" value="${at(o.value)}"${checked}>` +
            `<span class="ag-ix-opt-body">` +
              `<span class="ag-ix-opt-top"><b>${escapeHtml(o.label)}</b>${o.badge ? `<em class="ag-ix-badge">${escapeHtml(o.badge)}</em>` : ''}</span>` +
              (o.description ? `<small>${escapeHtml(o.description)}</small>` : '') +
            `</span>` +
          `</label>`;
        }).join('');
        const custom = f.allowCustom
          ? `<input type="text" class="ag-ix-input" data-ix-custom="${at(f.id)}" placeholder="补充其他选项（可选）…">`
          : '';
        control = `<div class="ag-ix-opts">${items}</div>${custom}`;
      }
    } else if (f.type === 'confirm') {
      const checked = f.defaultValue === true ? ' checked' : '';
      control = `<label class="ag-ix-check"><input type="checkbox" data-ix-field="${at(f.id)}"${checked}><span>${escapeHtml(f.placeholder || '我已核对并确认')}</span></label>`;
    } else if (f.type === 'textarea') {
      control = `<textarea class="ag-ix-textarea" rows="3" data-ix-field="${at(f.id)}" placeholder="${at(f.placeholder || '请输入…')}">${escapeHtml(f.defaultValue || '')}</textarea>`;
    } else {
      control = `<input type="text" class="ag-ix-input" data-ix-field="${at(f.id)}" value="${at(f.defaultValue || '')}" placeholder="${at(f.placeholder || '请输入…')}">`;
    }

    return `<div class="ag-ix-field" data-field-id="${at(f.id)}">` +
      `<div class="ag-ix-label">${escapeHtml(f.label)}${reqMark}</div>` +
      desc + control +
    `</div>`;
  }).join('');

  return `<form class="ag-card ag-ix-card" data-ix-id="${at(id)}" data-turn-id="${at(turnId)}">` +
    `<div class="ag-card-head"><span class="ag-badge is-brand">${kindBadge}</span><b>${escapeHtml(spec.title)}</b></div>` +
    (spec.description ? `<p class="ag-ix-intro">${escapeHtml(spec.description)}</p>` : '') +
    `<div class="ag-ix-fields">${fieldsHtml}</div>` +
    (error ? `<p class="ag-ix-err">${escapeHtml(error)}</p>` : '') +
    `<div class="ag-card-acts">` +
      `<button type="submit" class="ag-btn-primary" data-a="agentSubmitIx" data-v="${at(id)}">${escapeHtml(spec.submitLabel)}</button>` +
      `<button type="button" class="ag-btn-ghost" data-a="agentCancelIx" data-v="${at(id)}">${escapeHtml(spec.cancelLabel)}</button>` +
    `</div>` +
  `</form>`;
}

/* 从已渲染的表单元素采集用户输入值 */
export function collectInteractionFormValues(formEl, spec) {
  const out = {};
  for (const f of spec.fields) {
    if (f.type === 'single_select' || (f.type === 'file_select' && !f.multiple)) {
      const checked = formEl.querySelector(`input[type="radio"][data-ix-field="${CSS.escape(f.id)}"]:checked`);
      out[f.id] = checked ? checked.value : '';
      const custom = formEl.querySelector(`input[data-ix-custom="${CSS.escape(f.id)}"]`);
      if (custom) out[f.id + '__custom'] = custom.value;
    } else if (f.type === 'multi_select' || (f.type === 'file_select' && f.multiple)) {
      out[f.id] = Array.from(
        formEl.querySelectorAll(`input[type="checkbox"][data-ix-field="${CSS.escape(f.id)}"]:checked`),
        el => el.value
      );
      const custom = formEl.querySelector(`input[data-ix-custom="${CSS.escape(f.id)}"]`);
      if (custom) out[f.id + '__custom'] = custom.value;
    } else if (f.type === 'confirm') {
      const cb = formEl.querySelector(`input[type="checkbox"][data-ix-field="${CSS.escape(f.id)}"]`);
      out[f.id] = !!cb?.checked;
    } else {
      const inp = formEl.querySelector(`[data-ix-field="${CSS.escape(f.id)}"]`);
      out[f.id] = inp ? inp.value : '';
    }
  }
  return out;
}
