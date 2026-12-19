import test from 'node:test';
import assert from 'node:assert/strict';
import { examSections, sectionIssues, regroupTopics } from '../admin/exam-sections.js';

const lines = (from, to, label = '题干') =>
  Array.from({ length: to - from + 1 }, (_, i) => `${from + i}．${label}${from + i}`);

function paperText(choice, written, { punct = false } = {}) {
  const cHead = `一、选择题 （本大题共 ${choice} 小题，每小题3分）${punct ? '；' : ''}`;
  const wHead = `二、非选择题 （本大题共 ${written} 小题，共52分）${punct ? '。' : ''}`;
  return [cHead, ...lines(1, choice), wHead, ...lines(choice + 1, choice + written)].join('\n');
}

const gallery = (texts) => ({
  type: 'gallery',
  role: 'questions',
  items: texts.map((text, i) => ({ pdf: `pdf-key-${i + 1}`, text, role: 'questions' })),
});

const para = (role, items) => ({
  type: 'p',
  role,
  text: items.join('<br>'),
});

function docOf(texts, analysis) {
  const blocks = [gallery(Array.isArray(texts) ? texts : [texts])];
  if (analysis) blocks.push(para('choice', analysis.choice), para('written', analysis.written));
  return { blocks };
}

test('examSections: 16+4 标准原文', () => {
  assert.deepEqual(examSections(docOf(paperText(16, 4))), { choice: 16, written: 4 });
});

test('examSections: 非16+4且标题含分号与中文句点', () => {
  const doc = docOf(paperText(10, 10, { punct: true }));
  assert.deepEqual(examSections(doc), { choice: 10, written: 10 });
});

test('examSections: 缺可信标题返回 null', () => {
  const text = ['一、选择题', ...lines(1, 10), '二、非选择题', ...lines(11, 20)].join('\n');
  assert.equal(examSections(docOf(text)), null);
});

test('examSections: 标题后首题号不符返回 null', () => {
  const text = [
    '一、选择题 （本大题共 10 小题，每小题3分）',
    ...lines(2, 11),
    '二、非选择题 （本大题共 10 小题，共52分）',
    ...lines(12, 21),
  ].join('\n');
  assert.equal(examSections(docOf(text)), null);
});

test('examSections: 仅同一PDF的多页原文可合并识别', () => {
  const texts = [
    ['一、选择题 （本大题共 10 小题，每小题3分）；', ...lines(1, 10)].join('\n'),
    ['二、非选择题 （本大题共 10 小题，共52分）。', ...lines(11, 20)].join('\n'),
  ];
  const doc = docOf(texts);
  assert.equal(examSections(doc),null);
  doc.blocks[0].items[1].pdf='pdf-key-1';
  assert.deepEqual(examSections(doc), { choice: 10, written: 10 });
});

test('examSections: 多个PDF重复原件不可信返回 null', () => {
  const full = paperText(10, 10);
  assert.equal(examSections(docOf([full, full])), null);
});

test('sectionIssues: 正常分组无问题', () => {
  const doc = docOf(paperText(10, 10), {
    choice: lines(1, 10, '简析'),
    written: lines(11, 20, '简析'),
  });
  assert.deepEqual(sectionIssues(doc), []);
});

test('sectionIssues: 漏最后一题报 exam-sections', () => {
  const doc = docOf(paperText(10, 10), {
    choice: lines(1, 10, '简析'),
    written: lines(11, 19, '简析'),
  });
  const issues = sectionIssues(doc);
  assert.ok(Array.isArray(issues) && issues.length > 0);
  assert.ok(issues.every((i) => i.code === 'exam-sections' && typeof i.message === 'string' && i.message.length > 0));
});

test('sectionIssues: 分组错位报 exam-sections', () => {
  const doc = docOf(paperText(10, 10), {
    choice: lines(1, 9, '简析'),
    written: lines(10, 20, '简析'),
  });
  const issues = sectionIssues(doc);
  assert.ok(issues.some((i) => i.code === 'exam-sections' && typeof i.message === 'string' && i.message.length > 0));
});

test('regroupTopics: 10+10错误分栏重排且不改原稿', () => {
  const doc = docOf(paperText(10, 10), {
    choice: lines(1, 12, '简析'),
    written: lines(13, 20, '简析'),
  });
  const before = structuredClone(doc);
  assert.deepEqual(regroupTopics(doc), {
    choice: lines(1, 10, '简析').join('<br>'),
    written: lines(11, 20, '简析').join('<br>'),
  });
  assert.deepEqual(doc, before);
});

test('regroupTopics: 正常分栏返回 null', () => {
  const doc = docOf(paperText(10, 10), {
    choice: lines(1, 10, '简析'),
    written: lines(11, 20, '简析'),
  });
  assert.equal(regroupTopics(doc), null);
});

test('regroupTopics: 缺失或重复题号返回 null', () => {
  const missing = docOf(paperText(10, 10), {
    choice: lines(1, 10, '简析'),
    written: lines(11, 19, '简析'),
  });
  assert.equal(regroupTopics(missing), null);
  const dup = docOf(paperText(10, 10), {
    choice: lines(1, 10, '简析'),
    written: lines(10, 20, '简析'),
  });
  assert.equal(regroupTopics(dup), null);
});
