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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qth-bridge-'));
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

const wait = ms => new Promise(r => setTimeout(r, ms));

test('外部代理桥：鉴权、无页面 503、SSE 页面代执行并回传结果', async () => {
  const srv = await startServer();
  try {
    const hdr = { 'X-Studio': '1', Origin: srv.baseUrl };
    const login = await fetch(srv.baseUrl + '/api/login', {
      method: 'POST',
      headers: { ...hdr, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-password-1234' })
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const auth = { ...hdr, Cookie: cookie };
    const jsonAuth = { ...auth, 'Content-Type': 'application/json' };

    // 未登录被拒
    let r = await fetch(srv.baseUrl + '/api/bridge/status');
    assert.equal(r.status, 401);

    // 没有页面连接
    let st = await (await fetch(srv.baseUrl + '/api/bridge/status', { headers: auth })).json();
    assert.equal(st.connected, false);
    r = await fetch(srv.baseUrl + '/api/bridge/call', { method: 'POST', headers: jsonAuth, body: JSON.stringify({ tool: 'get_outline' }) });
    assert.equal(r.status, 503);

    // 假页面：连 SSE，读事件
    const ac = new AbortController();
    const workerId = 'worker-legacy-test';
    const connectionId = 'connection-legacy-test';
    const stream = await fetch(srv.baseUrl + '/api/bridge/stream?workerId=' + workerId + '&connectionId=' + connectionId, { headers: { Cookie: cookie }, signal: ac.signal });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get('content-type'), /text\/event-stream/);
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    const jobs = [];
    let buf = '';
    const pump = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = (chunk.match(/^event: (.+)$/m) || [])[1];
            const data = (chunk.match(/^data: (.+)$/m) || [])[1];
            if (ev === 'job' && data) jobs.push(JSON.parse(data));
          }
        }
      } catch {}
    })();

    for (let i = 0; i < 100; i++) {
      st = await (await fetch(srv.baseUrl + '/api/bridge/status', { headers: auth })).json();
      if (st.connected) break;
      await wait(20);
    }
    assert.equal(st.connected, true);

    // 页面报上草稿与工具名
    r = await fetch(srv.baseUrl + '/api/bridge/announce', {
      method: 'POST', headers: jsonAuth,
      body: JSON.stringify({ workerId, connectionId, draftId: 'draft_abc', title: '测试稿', tools: ['get_outline', 'export_wechat_html'] })
    });
    assert.equal(r.status, 200);
    st = await (await fetch(srv.baseUrl + '/api/bridge/status', { headers: auth })).json();
    assert.equal(st.draftId, 'draft_abc');
    assert.deepEqual(st.tools, ['get_outline', 'export_wechat_html']);

    // 成功调用：job 推给页面，页面回 result，call 拿到同样的内容
    const callPromise = fetch(srv.baseUrl + '/api/bridge/call', {
      method: 'POST', headers: jsonAuth,
      body: JSON.stringify({ tool: 'get_outline', draftId: 'draft_abc' })
    }).then(x => x.json());
    for (let i = 0; i < 100 && !jobs.length; i++) await wait(20);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].tool, 'get_outline');
    assert.equal(jobs[0].draftId, 'draft_abc');
    await fetch(srv.baseUrl + '/api/bridge/result', {
      method: 'POST', headers: jsonAuth,
      body: JSON.stringify({ id: jobs[0].id, requestId: jobs[0].requestId, workerId, connectionId, ok: true, result: { tool: 'get_outline', result: [{ id: 'b1' }], mutated: false, rev: 1 } })
    });
    const out = await callPromise;
    assert.equal(out.ok, true);
    assert.deepEqual(out.result.result, [{ id: 'b1' }]);

    // 失败调用：页面回 ok:false
    const callPromise2 = fetch(srv.baseUrl + '/api/bridge/call', {
      method: 'POST', headers: jsonAuth,
      body: JSON.stringify({ tool: 'nope' })
    }).then(x => x.json());
    for (let i = 0; i < 100 && jobs.length < 2; i++) await wait(20);
    assert.equal(jobs.length, 2);
    await fetch(srv.baseUrl + '/api/bridge/result', {
      method: 'POST', headers: jsonAuth,
      body: JSON.stringify({ id: jobs[1].id, requestId: jobs[1].requestId, workerId, connectionId, ok: false, error: '工具或参数无效' })
    });
    const out2 = await callPromise2;
    assert.equal(out2.ok, false);
    assert.equal(out2.error, '工具或参数无效');

    // 断线后 status 变回未连接
    ac.abort();
    await pump;
    for (let i = 0; i < 100; i++) {
      st = await (await fetch(srv.baseUrl + '/api/bridge/status', { headers: auth })).json();
      if (!st.connected) break;
      await wait(20);
    }
    assert.equal(st.connected, false);
  } finally {
    srv.stop();
  }
});
