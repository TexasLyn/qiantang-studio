import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const serverFile = path.resolve(dir, '../server.js');

async function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qth-threads-'));
  const proc = spawn(process.execPath, [serverFile], {
    env: { ...process.env, PORT: '0', QTH_DATA: dataDir, ADMIN_PASSWORD: 'test-password-1234' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const baseUrl = await new Promise((resolve, reject) => {
    let buf = '';
    proc.stdout.on('data', d => {
      buf += d.toString();
      const m = buf.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) resolve(m[0]);
    });
    proc.stderr.on('data', d => { buf += d.toString(); });
    proc.on('exit', c => reject(new Error('server exited ' + c + ': ' + buf)));
  });
  return {
    baseUrl,
    stop: () => {
      proc.kill();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  };
}

test('会话持久化 /api/threads CRUD 与技能目录 /api/skills', async () => {
  const srv = await startServer();
  try {
    const hdr = { 'X-Studio': '1', Origin: srv.baseUrl, 'Content-Type': 'application/json' };
    // 未登录拒绝
    const unauth = await fetch(srv.baseUrl + '/api/threads');
    assert.equal(unauth.status, 401);

    // 登录
    const login = await fetch(srv.baseUrl + '/api/login', {
      method: 'POST', headers: hdr, body: JSON.stringify({ password: 'test-password-1234' })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const authHdr = { ...hdr, Cookie: cookie };

    // 技能目录包含 description
    const skillsRes = await fetch(srv.baseUrl + '/api/skills', { headers: { Cookie: cookie } });
    assert.equal(skillsRes.status, 200);
    const { skills } = await skillsRes.json();
    assert.equal(skills.length, 6);
    assert.ok(skills.every(s => s.id && s.label && s.description.length > 5));

    // 保存会话
    const tid = 'thread_demo_001';
    const draftId = 'draft_demo_001';
    const put = await fetch(srv.baseUrl + '/api/threads/' + tid, {
      method: 'PUT',
      headers: authHdr,
      body: JSON.stringify({
        draftId,
        title: '校对化学式',
        thread: {
          id: tid, draftId, title: '校对化学式', permissionMode: 'review',
          items: [{ id: 'm1', type: 'user_message', text: '请帮我校对硫酸铁化学式' }],
          history: []
        }
      })
    });
    assert.equal(put.status, 200);

    // 按 draftId 列表查询
    const listRes = await fetch(srv.baseUrl + '/api/threads?draftId=' + draftId, { headers: { Cookie: cookie } });
    const { threads } = await listRes.json();
    assert.equal(threads.length, 1);
    assert.equal(threads[0].id, tid);
    assert.equal(threads[0].turnCount, 1);
    assert.match(threads[0].preview, /硫酸铁/);

    // 读取详情
    const getRes = await fetch(srv.baseUrl + '/api/threads/' + tid, { headers: { Cookie: cookie } });
    const loaded = await getRes.json();
    assert.equal(loaded.thread.permissionMode, 'review');

    // 删除
    const delRes = await fetch(srv.baseUrl + '/api/threads/' + tid, { method: 'DELETE', headers: authHdr });
    assert.equal(delRes.status, 200);
    const afterDel = await fetch(srv.baseUrl + '/api/threads/' + tid, { headers: { Cookie: cookie } });
    assert.equal(afterDel.status, 404);
  } finally {
    srv.stop();
  }
});
