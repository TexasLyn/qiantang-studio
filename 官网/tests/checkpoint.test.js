import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const STUBS = {
  model: 'data:text/javascript,' + encodeURIComponent('export async function request() { return null; }'),
  permissions: 'data:text/javascript,' + encodeURIComponent(
    "export const DEFAULT_PERMISSION_MODE = 'collaborative'; export function normalizePermissionMode(m) { return m || DEFAULT_PERMISSION_MODE; }"
  )
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/(^|\/)model\.js$/.test(specifier)) return { url: STUBS.model, shortCircuit: true };
    if (/(^|\/)permissions\.js$/.test(specifier)) return { url: STUBS.permissions, shortCircuit: true };
    return nextResolve(specifier, context);
  }
});

const { serializeThread, sanitizeCheckpoint } = await import('../admin/agent-store.js');

function makeThread(overrides = {}) {
  return {
    id: 'th_1',
    draftId: 'dr_1',
    title: '测试',
    permissionMode: 'collaborative',
    items: [
      {
        id: 'turn_1',
        type: 'assistant_turn',
        status: 'waiting',
        startedAt: 1000,
        finishedAt: 0,
        steps: [{ callId: 'c1', name: 'read_material', status: 'running' }],
        approvals: [{ id: 'a1', status: 'pending', items: [{ id: 'x' }] }],
        interactions: [{ id: 'ix1', status: 'pending', spec: {}, display: [] }],
        changeState: 'none',
        ...overrides
      }
    ],
    history: []
  };
}

test('保留白名单检查点字段并中断运行态', () => {
  const checkpoint = {
    originalGoal: '整理试卷',
    docVersion: 3,
    blockCount: 12,
    docChangeCount: 2,
    loadedSkills: [{ id: 'exam', summary: '按题号成稿' }],
    accessedResources: [{ id: 'm1', name: '试卷.pdf', pages: [3, 1, 3] }],
    keyChemicalFacts: ['H2SO4', '第3题'],
    completedSteps: ['已加载规范 exam', 'read_material(m1)'],
    pendingItems: ['待处理异常：validate_document'],
    updatedAt: 1700000000000,
    stage: 'tool',
    approvals: [{ id: 'a1', status: 'pending' }],
    pendingProposal: { writes: [{ op: 'insert' }] },
    uncommittedWrites: [{ id: 'w1' }],
    pendingWrites: [{ id: 'w2' }]
  };
  const out = serializeThread(makeThread({ checkpoint }));
  const turn = out.items[0];
  assert.equal(turn.status, 'aborted');
  assert.equal(turn.steps[0].status, 'aborted');
  assert.deepEqual(turn.checkpoint, {
    originalGoal: '整理试卷',
    docVersion: 3,
    blockCount: 12,
    docChangeCount: 2,
    loadedSkills: [{ id: 'exam', summary: '按题号成稿' }],
    accessedResources: [{ id: 'm1', name: '试卷.pdf', pages: [1, 3] }],
    keyChemicalFacts: ['H2SO4', '第3题'],
    completedSteps: ['已加载规范 exam', 'read_material(m1)'],
    pendingItems: ['待处理异常：validate_document'],
    updatedAt: 1700000000000,
    stage: 'tool'
  });
  assert.equal('approvals' in turn.checkpoint, false);
  assert.equal('pendingProposal' in turn.checkpoint, false);
  assert.equal('uncommittedWrites' in turn.checkpoint, false);
  assert.equal('pendingWrites' in turn.checkpoint, false);
  assert.equal(turn.approvals[0].status, 'denied');
  assert.equal(turn.interactions[0].status, 'interrupted');
});

test('无检查点或非法检查点返回 null 且保持旧协议兼容', () => {
  const legacy = serializeThread(makeThread());
  assert.equal(legacy.items[0].checkpoint, null);
  assert.equal(sanitizeCheckpoint(undefined), null);
  assert.equal(sanitizeCheckpoint('cp'), null);
  assert.equal(sanitizeCheckpoint(42), null);
  assert.equal(sanitizeCheckpoint([1, 2]), null);
});

test('恶意类型容错且有界', () => {
  const throwing = {};
  Object.defineProperty(throwing, 'originalGoal', { get() { throw new Error('boom'); } });
  Object.defineProperty(throwing, 'completedSteps', {
    get() {
      return new Proxy([], { get() { throw new Error('proxy'); } });
    }
  });
  throwing.loadedSkills = [null, 1, 'x', { id: 5 }, { id: 'ok', summary: { toString() { throw new Error('x'); } } }];
  throwing.accessedResources = [
    { id: 'r1', name: Symbol('n'), pages: [1, '2', NaN, Infinity, -1, 7] },
    null,
    { id: 'r2', get pages() { throw new Error('pages'); } }
  ];
  throwing.keyChemicalFacts = ['H2O', { bad: true }, Symbol('s'), 42, 'H2O', 'x'.repeat(500)];
  throwing.pendingItems = [() => {}, null, '修复'];
  throwing.docVersion = NaN;
  throwing.blockCount = Infinity;
  throwing.docChangeCount = -3;
  throwing.updatedAt = '123';
  throwing.stage = { toString() { return 'tool'; } };

  let cp;
  assert.doesNotThrow(() => { cp = sanitizeCheckpoint(throwing, 999); });
  assert.equal(cp.originalGoal, '');
  assert.equal(cp.docVersion, 0);
  assert.equal(cp.blockCount, 0);
  assert.equal(cp.docChangeCount, 0);
  assert.equal(cp.updatedAt, 999);
  assert.equal(cp.stage, '');
  assert.deepEqual(cp.loadedSkills, [{ id: 'ok', summary: '' }]);
  assert.deepEqual(cp.accessedResources, [
    { id: 'r1', name: 'r1', pages: [1, 7] },
    { id: 'r2', name: 'r2', pages: [] }
  ]);
  assert.deepEqual(cp.keyChemicalFacts, ['H2O', 'x'.repeat(120)]);
  assert.deepEqual(cp.completedSteps, []);
  assert.deepEqual(cp.pendingItems, ['修复']);

  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  assert.doesNotThrow(() => sanitizeCheckpoint(revoked.proxy));
  assert.equal(sanitizeCheckpoint(revoked.proxy), null);
});

test('边界截断与原型污染防护', () => {
  const hostile = JSON.parse('{"__proto__":{"polluted":true},"originalGoal":"g","stage":"../stage;drop","polluted":true}');
  const cp = sanitizeCheckpoint({
    ...hostile,
    originalGoal: 'a'.repeat(1000),
    loadedSkills: Array.from({ length: 60 }, (_, i) => ({ id: 's' + i, summary: 'b'.repeat(900) })),
    accessedResources: Array.from({ length: 60 }, (_, i) => ({ id: 'r' + i, name: 'n'.repeat(500), pages: Array.from({ length: 100 }, (_, j) => j) })),
    keyChemicalFacts: Array.from({ length: 50 }, (_, i) => 'f' + i),
    completedSteps: Array.from({ length: 50 }, (_, i) => '步骤' + i + 'z'.repeat(500)),
    pendingItems: Array.from({ length: 20 }, (_, i) => '待' + i)
  });
  assert.equal(cp.originalGoal.length, 600);
  assert.equal(cp.stage, '');
  assert.equal(cp.loadedSkills.length, 32);
  assert.equal(cp.loadedSkills[0].summary.length, 500);
  assert.equal(cp.accessedResources.length, 40);
  assert.equal(cp.accessedResources[0].pages.length, 64);
  assert.equal(cp.keyChemicalFacts.length, 28);
  assert.equal(cp.completedSteps.length, 24);
  assert.ok(cp.completedSteps.every((s) => s.length <= 300));
  assert.equal(cp.pendingItems.length, 8);
  assert.equal(Object.getPrototypeOf(cp), Object.prototype);
  assert.equal(({}).polluted, undefined);
  assert.equal('polluted' in cp, false);
  assert.ok(JSON.stringify(cp).length <= 64000);
});

test('序列化结果可经 JSON 往返且渲染恢复所需字段完整', () => {
  const out = serializeThread(makeThread({
    checkpoint: {
      originalGoal: '目标',
      docVersion: 1,
      completedSteps: ['step1'],
      accessedResources: [{ id: 'm1', name: '资料', pages: [2] }],
      stage: 'wait'
    }
  }));
  const roundTrip = JSON.parse(JSON.stringify(out));
  const cp = roundTrip.items[0].checkpoint;
  assert.equal(cp.stage, 'wait');
  assert.deepEqual(cp.completedSteps, ['step1']);
  assert.deepEqual(cp.accessedResources, [{ id: 'm1', name: '资料', pages: [2] }]);
  assert.equal(cp.updatedAt, 1000);
});
