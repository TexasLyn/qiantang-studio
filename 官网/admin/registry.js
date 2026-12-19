/* 动态组件注册表：从全局 BLOCK_DEFS 动态读取，模块顶层不访问、不缓存 */

export const roles={intro:'前言',analysis:'试题简析',choice:'一、选择题',written:'二、非选择题',answers:'答案',questions:'试题',download:'资料下载'};
const POSITIONS = ['first', 'last', 'body'];
const DANGER_KEYS = ['__proto__', 'constructor', 'prototype'];
const GLOBAL_FORBIDDEN = ['id', 'role', 'src', 'qrSrc'];
const HTML_TAG_RE = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/;
const RAW_DATA_RE = /^\s*(?:data|blob):/i;
const NO_TAG_PATTERN = '^(?![\\s\\S]*<\\/?[A-Za-z][A-Za-z0-9-]*(?:\\s[^<>]*)?\\/?>)(?!\\s*(?:data|blob):)[\\s\\S]*$';

const STRING_LIMITS = {
  label: 80, tag: 120, prefix: 120, column: 160, issue: 120, lang: 60, source: 300,
  name: 300, caption: 1000, title: 600, body: 20000, intro: 4000, note: 4000, tip: 4000,
  cta: 1000, copyright: 2000, teacherGroup: 300, studentGroup: 300, qrName: 300
};

function getDefs() {
  const g = typeof globalThis !== 'undefined' ? globalThis : null;
  if (g && g.BLOCK_DEFS && typeof g.BLOCK_DEFS === 'object') return g.BLOCK_DEFS;
  if (typeof BLOCK_DEFS !== 'undefined' && BLOCK_DEFS && typeof BLOCK_DEFS === 'object') return BLOCK_DEFS;
  throw new Error('未找到全局 BLOCK_DEFS 组件定义');
}

function safeClone(value) {
  if (Array.isArray(value)) return Array.from(value,safeClone);
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach((key) => {
      if (DANGER_KEYS.indexOf(key) >= 0) return;
      out[key] = safeClone(value[key]);
    });
    return out;
  }
  return value;
}

function getDef(type) {
  const defs = getDefs();
  if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(defs, type)) {
    throw new Error('未知组件类型：' + String(type));
  }
  const def = defs[type];
  if (!def || typeof def !== 'object' || typeof def.create !== 'function') {
    throw new Error('组件定义无效：' + type);
  }
  return def;
}

function agentOf(type, def) {
  const a = def && def.agent && typeof def.agent === 'object' ? def.agent : {};
  const position = POSITIONS.includes(a.position) ? a.position : 'body';
  const label = typeof def.label === 'string' ? def.label : type;
  return {
    description: typeof a.description === 'string' ? a.description : label,
    scenes: Array.isArray(a.scenes) ? a.scenes.slice() : [],
    avoid: Array.isArray(a.avoid) ? a.avoid.slice() : [],
    position: position,
    example: a.example,
    brand: typeof a.brand === 'boolean' ? a.brand : (type === 'header' || type === 'footer')
  };
}

function stringSchema(maxLength) {
  return { type: 'string', maxLength: maxLength, pattern: NO_TAG_PATTERN };
}

function stringLimit(type, key) {
  if (type === 'h1' || type === 'h2') return 600;
  if (type === 'caption' && key === 'text') return 600;
  if (type === 'p' && key === 'text') return 20000;
  if (key === 'text' && type === 'code') return 20000;
  return STRING_LIMITS[key] || 5000;
}

function genericSchema(dv) {
  if (Array.isArray(dv)) {
    const sample = dv.find((item) => item != null);
    let items;
    if (typeof sample === 'string') items = stringSchema(5000);
    else if (typeof sample === 'boolean') items = { type: 'boolean' };
    else if (typeof sample === 'number') items = Number.isInteger(sample) ? { type: 'integer' } : { type: 'number' };
    else items = {};
    return { type: 'array', maxItems: 200, items: items };
  }
  if (typeof dv === 'boolean') return { type: 'boolean' };
  if (typeof dv === 'number') return Number.isInteger(dv) ? { type: 'integer' } : { type: 'number' };
  if (typeof dv === 'string') return stringSchema(5000);
  if (dv && typeof dv === 'object') {
    const properties = {};
    Object.keys(dv).forEach((key) => {
      if (DANGER_KEYS.indexOf(key) >= 0 || GLOBAL_FORBIDDEN.indexOf(key) >= 0) return;
      if (key === 'style' && dv[key] && typeof dv[key] === 'object') return;
      properties[key] = propSchema('', key, dv[key]);
    });
    return { type: 'object', properties: properties, additionalProperties: false };
  }
  return stringSchema(5000);
}

function baseRule(type, key, dv) {
  if (key === 'hidden') return { type: 'boolean' };
  if (key === 'w') return { type: 'integer', minimum: 20, maximum: 100 };
  if (key === 'gap') return { type: 'number', minimum: 0, maximum: 40 };
  if (key === 'natW' || key === 'natH') return { type: 'integer', minimum: 0, maximum: 100000 };
  if (key === 'cols') return { type: 'integer', enum: [1, 2] };
  if (type === 'p' && key === 'align') return { type: 'string', enum: ['left', 'center', 'right', 'justify'] };
  if ((type === 'image' || type === 'gallery') && key === 'align') return { type: 'string', enum: ['center', 'left', 'right'] };
  if (type === 'divider' && key === 'style') return { type: 'string', enum: ['line', 'short', 'double'] };
  if (type === 'callout' && key === 'tone') return { type: 'string', enum: typeof TONES==='object'?Object.keys(TONES):['key','info','warn','err'] };
  if (type === 'list' && key === 'items') {
    return { type: 'array', minItems: 1, maxItems: 200, items: stringSchema(5000) };
  }
  if (type === 'table' && key === 'rows') {
    return {
      type: 'array', minItems: 1, maxItems: 200, items: {
        type: 'array', minItems: 1, maxItems: 30, items: stringSchema(1000)
      }
    };
  }
  if (type === 'table' && key === 'aligns') {
    return { type: 'array', maxItems: 30, items: { type: 'string', enum: ['left', 'center', 'right'] } };
  }
  if (typeof dv === 'boolean') return { type: 'boolean' };
  if (typeof dv === 'number') return Number.isInteger(dv) ? { type: 'integer' } : { type: 'number' };
  if (typeof dv === 'string') return stringSchema(stringLimit(type, key));
  return genericSchema(dv);
}

function propSchema(type, key, dv) {
  const rule = baseRule(type, key, dv);
  rule.default = safeClone(dv);
  return rule;
}

function buildSchema(type, defaults) {
  const properties = { hidden: { type: 'boolean', default: false } };
  Object.keys(defaults).forEach((key) => {
    if (DANGER_KEYS.indexOf(key) >= 0 || GLOBAL_FORBIDDEN.indexOf(key) >= 0) return;
    if (key === 'items' && (type === 'gallery' || type === 'downloads')) return;
    if (key === 'style' && defaults[key] && typeof defaults[key] === 'object') return;
    properties[key] = propSchema(type, key, defaults[key]);
  });
  return { type: 'object', properties: properties, additionalProperties: false };
}

export function listComponents() {
  const defs = getDefs();
  return Object.keys(defs).map((type) => {
    const def = defs[type];
    if (!def || typeof def !== 'object' || typeof def.create !== 'function') return null;
    const a = agentOf(type, def);
    return {
      type: type,
      label: typeof def.label === 'string' ? def.label : type,
      description: a.description,
      position: a.position
    };
  }).filter(Boolean);
}

export function getComponentSchema(type) {
  const def = getDef(type);
  let raw;
  try { raw = def.create(); } catch (e) { throw new Error('无法生成组件默认值：' + type); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('组件默认值无效：' + type);
  const defaults = safeClone(raw);
  const a = agentOf(type, def);
  const schema = buildSchema(type, defaults);
  let example;
  if (a.example && typeof a.example === 'object' && !Array.isArray(a.example)) {
    example = safeClone(a.example);
  } else {
    example = {};
    Object.keys(schema.properties).forEach((key) => {
      if (key === 'hidden') return;
      example[key] = safeClone(schema.properties[key].default);
    });
  }
  return {
    type: type,
    label: typeof def.label === 'string' ? def.label : type,
    description: a.description,
    scenes: a.scenes,
    avoid: a.avoid,
    position: a.position,
    example: example,
    brand: a.brand,
    brandRules: def.agent?.brandRules || '沿用组件内置样式，不接受 HTML 或 CSS。',
    defaults: defaults,
    schema: schema
  };
}

function checkRange(label, value, sch) {
  if (typeof sch.minimum === 'number' && value < sch.minimum) {
    throw new Error(label + ' 不能小于 ' + sch.minimum);
  }
  if (typeof sch.maximum === 'number' && value > sch.maximum) {
    throw new Error(label + ' 不能大于 ' + sch.maximum);
  }
}

function validateString(label, value, sch) {
  if (Array.isArray(sch.enum) && sch.enum.indexOf(value) < 0) {
    throw new Error(label + ' 必须是 ' + sch.enum.join(' / ') + ' 之一');
  }
  if (RAW_DATA_RE.test(value)) throw new Error(label + ' 不允许包含图片原始数据');
  if (HTML_TAG_RE.test(value)) throw new Error(label + ' 不允许包含 HTML 标签');
  if (typeof sch.maxLength === 'number' && value.length > sch.maxLength) {
    throw new Error(label + ' 长度不能超过 ' + sch.maxLength);
  }
}

function validateTableRows(rows) {
  let cols = -1;
  rows.forEach((row, i) => {
    if (!Array.isArray(row)) throw new Error('表格第 ' + (i + 1) + ' 行必须是数组');
    if (!row.length) throw new Error('表格第 ' + (i + 1) + ' 行不能为空');
    if (row.length > 30) throw new Error('表格第 ' + (i + 1) + ' 行列数过多');
    if (cols < 0) cols = row.length;
    else if (row.length !== cols) throw new Error('表格必须是矩形，每行列数需一致');
    row.forEach((cell, j) => {
      if (typeof cell !== 'string') throw new Error('表格第 ' + (i + 1) + ' 行第 ' + (j + 1) + ' 列必须是字符串');
      validateString('表格单元格', cell, stringSchema(1000));
    });
  });
}

function validateValue(label, value, sch) {
  if (!sch || typeof sch !== 'object') {
    if (typeof value === 'string') validateString(label, value, { maxLength: 5000 });
    return;
  }
  if (Array.isArray(sch.enum) && sch.type !== 'string' && sch.enum.indexOf(value) < 0) {
    throw new Error(label + ' 必须是 ' + sch.enum.join(' / ') + ' 之一');
  }
  switch (sch.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw new Error(label + ' 必须是布尔值');
      return;
    case 'integer':
      if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
        throw new Error(label + ' 必须是整数');
      }
      checkRange(label, value, sch);
      return;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(label + ' 必须是数字');
      checkRange(label, value, sch);
      return;
    case 'string':
      if (typeof value !== 'string') throw new Error(label + ' 必须是字符串');
      validateString(label, value, sch);
      return;
    case 'array':
      if (!Array.isArray(value)) throw new Error(label + ' 必须是数组');
      if (typeof sch.minItems === 'number' && value.length < sch.minItems) {
        throw new Error(label + ' 至少需要 ' + sch.minItems + ' 项');
      }
      if (typeof sch.maxItems === 'number' && value.length > sch.maxItems) {
        throw new Error(label + ' 最多允许 ' + sch.maxItems + ' 项');
      }
      if (label === 'table.rows') validateTableRows(value);
      else if (sch.items && (sch.items.type || Array.isArray(sch.items.enum))) {
        value.forEach((item, i) => validateValue(label + '[' + i + ']', item, sch.items));
      } else {
        value.forEach((item, i) => {
          if (typeof item === 'string') validateString(label + '[' + i + ']', item, { maxLength: 5000 });
          else if (typeof item === 'number' && !Number.isFinite(item)) throw new Error(label + '[' + i + '] 必须是有效数字');
          else if (item && typeof item === 'object') throw new Error(label + '[' + i + '] 不允许嵌套对象');
        });
      }
      return;
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' 必须是对象');
      if (sch.properties) {
        Object.keys(value).forEach((key) => {
          if (DANGER_KEYS.indexOf(key) >= 0) throw new Error('属性包含危险键：' + key);
          if (GLOBAL_FORBIDDEN.indexOf(key) >= 0) throw new Error('属性不允许设置 ' + key);
          if (!Object.prototype.hasOwnProperty.call(sch.properties, key)) {
            throw new Error('未知属性：' + label + '.' + key);
          }
          validateValue(label + '.' + key, value[key], sch.properties[key]);
        });
      }
      return;
    default:
      if (typeof value === 'string') validateString(label, value, { maxLength: 5000 });
  }
}

export function validateProps(type, props) {
  const info = getComponentSchema(type);
  if (!props || typeof props !== 'object' || Array.isArray(props) ||
      Object.prototype.toString.call(props) !== '[object Object]') {
    throw new Error('组件属性必须是对象');
  }
  const properties = info.schema.properties;
  Object.keys(props).forEach((key) => {
    if (DANGER_KEYS.indexOf(key) >= 0) throw new Error('属性包含危险键：' + key);
    if (key === 'id' || key === 'role') throw new Error('属性不允许设置 ' + key + '，标识由系统生成');
    if (key === 'src' || key === 'qrSrc') {
      throw new Error('属性不允许直接设置 ' + key + '，请使用图片/二维码专用工具');
    }
    if (key === 'items' && (type === 'gallery' || type === 'downloads')) {
      throw new Error(type + '.items 请使用专用工具管理');
    }
    if (key === 'style' && props[key] && typeof props[key] === 'object') {
      throw new Error('属性不允许使用 style 对象，请使用受控字段');
    }
    if (!Object.prototype.hasOwnProperty.call(properties, key)) throw new Error('未知属性：' + key);
    validateValue(type + '.' + key, props[key], properties[key]);
  });
  if (type === 'table' && Object.prototype.hasOwnProperty.call(props, 'aligns')) {
    const rows = Object.prototype.hasOwnProperty.call(props, 'rows') ? props.rows : info.defaults.rows;
    const cols = Array.isArray(rows) && Array.isArray(rows[0]) ? rows[0].length : 0;
    if (props.aligns.length > cols) throw new Error('属性 aligns 不能超过表格列数');
  }
  return props;
}
