import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runPiAgent } from '../admin/pi-adapter.js';
import { buildPiBaseUrl, sanitizeUpstreamError } from '../pi-gateway.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverFile = path.resolve(here, '..', 'server.js');
const secret = (n = 16) => randomBytes(n).toString('base64url');

async function startServer(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qth-pi-gw-'));
  const password = secret();
  const child = spawn(process.execPath, [serverFile], {
    cwd: path.dirname(serverFile),
    env: {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      TMPDIR: process.env.TMPDIR || '',
      QTH_DATA: dir,
      PORT: '0',
      ADMIN_PASSWORD: password,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const base = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('服务启动超时: ' + stderr));
    }, 10000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\/admin/);
      if (m) {
        clearTimeout(timer);
        resolve('http://127.0.0.1:' + m[1]);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`服务提前退出(${code}): ${stderr}`));
    });
  });
  return {
    base,
    password,
    async stop() {
      if (child.exitCode === null) {
        await new Promise((resolve) => {
          const t = setTimeout(() => {
            try { child.kill('SIGKILL'); } catch {}
          }, 3000);
          child.once('exit', () => { clearTimeout(t); resolve(); });
          try { child.kill('SIGTERM'); } catch { clearTimeout(t); resolve(); }
        });
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function login(base, password) {
  const res = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { origin: base, 'x-studio': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  assert.equal(res.status, 200);
  return res.headers.getSetCookie()[0].split(';')[0];
}

function sendSse(res, chunks) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

test('Pi Gateway 工具函数：URL 规范化与密钥脱敏', () => {
  assert.equal(buildPiBaseUrl('http://127.0.0.1:3425/v1/chat/completions'), 'http://127.0.0.1:3425/v1');
  assert.equal(buildPiBaseUrl('https://api.example.com/v1/'), 'https://api.example.com/v1');
  assert.equal(buildPiBaseUrl('http://169.254.169.254/latest'), null);
  assert.equal(buildPiBaseUrl('http://user:pass@127.0.0.1:3425/v1'), null);
  const redacted = sanitizeUpstreamError('Auth failed for sk-secret-123456 Bearer abcdef123456', ['sk-secret-123456']);
  assert.ok(!redacted.includes('sk-secret-123456'));
  assert.ok(!redacted.includes('abcdef123456'));
});

test('Pi Gateway (/api/stream): 安全边界、Magpie 无 Key 兼容、stream_options 自动降级与 streamProxy 多轮闭环', { timeout: 60000 }, async () => {
  const seen = [];
  let mode = 'normal';
  let step = 0;

  const mockUpstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    seen.push({ url: req.url, method: req.method, headers: req.headers, body });

    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              id: 'mock-chem-v1',
              display_name: 'Mock Chem',
              tool_call: true,
              reasoning: false,
              modalities: { input: ['text', 'image'] },
              context_window: 128000,
              max_output_tokens: 4096,
            },
          ],
        }),
      );
      return;
    }

    if (mode === 'redirect') {
      res.writeHead(302, { Location: '/evil' });
      res.end();
      return;
    }

    if (mode === 'reject_stream_options' && body?.stream_options) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Unknown parameter: stream_options' } }));
      return;
    }

    if (mode === 'error_with_secret') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `upstream boom ${req.headers.authorization || ''}` } }));
      return;
    }

    step++;
    if (step === 1) {
      sendSse(res, [
        {
          id: 'c1',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [{ index: 0, id: 'call_p1', type: 'function', function: { name: 'get_outline', arguments: '{}' } }],
              },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'c1',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 200, completion_tokens: 25, total_tokens: 225 },
        },
      ]);
      return;
    }

    sendSse(res, [
      {
        id: 'c2',
        object: 'chat.completion.chunk',
        created: 1,
        model: body.model,
        choices: [{ index: 0, delta: { role: 'assistant', content: '通过 Pi 服务端网关完成大纲读取。' }, finish_reason: null }],
      },
      {
        id: 'c2',
        object: 'chat.completion.chunk',
        created: 1,
        model: body.model,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 260, completion_tokens: 20, total_tokens: 280 },
      },
    ]);
  });

  await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve));
  const upPort = mockUpstream.address().port;
  const newapiKey = 'sk-newapi-' + secret();

  const srv = await startServer({
    MAGPIE_URL: `http://127.0.0.1:${upPort}/v1`,
    MAGPIE_MODEL: 'mock-chem-v1',
    MAGPIE_KEY: '', // 故意测试本地 Magpie 无 Key 场景！
    NEW_API_URL: `http://127.0.0.1:${upPort}/v1`,
    NEW_API_MODEL: 'mock-chem-v1',
    NEW_API_KEY: newapiKey,
  });

  const origFetch = globalThis.fetch;
  try {
    const cookie = await login(srv.base, srv.password);

    // 1. 验证静态 vendor/pi-agent-core.js 可由登录态获取
    const vendorRes = await origFetch(`${srv.base}/vendor/pi-agent-core.js`, { headers: { cookie } });
    assert.equal(vendorRes.status, 200);
    assert.match(vendorRes.headers.get('content-type'), /javascript/);

    // 2. 验证未登录 / 跨站 Origin / 缺 CSRF 均被拒绝
    const rUnauth = await origFetch(`${srv.base}/api/stream`, {
      method: 'POST',
      headers: { origin: srv.base, authorization: 'Bearer qth-studio', 'content-type': 'application/json' },
      body: JSON.stringify({ model: { provider: 'magpie', id: 'mock-chem-v1' }, context: { messages: [{ role: 'user', content: 'hi', timestamp: 1 }] } }),
    });
    assert.equal(rUnauth.status, 401);

    const rBadOrigin = await origFetch(`${srv.base}/api/stream`, {
      method: 'POST',
      headers: { cookie, origin: 'http://evil.example', authorization: 'Bearer qth-studio', 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(rBadOrigin.status, 403);

    const rBadModel = await origFetch(`${srv.base}/api/stream`, {
      method: 'POST',
      headers: { cookie, origin: srv.base, authorization: 'Bearer qth-studio', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: { provider: 'magpie', id: 'spoofed-model', baseUrl: 'http://169.254.169.254/v1' },
        context: { messages: [{ role: 'user', content: 'hi', timestamp: 1 }] },
      }),
    });
    assert.equal(rBadModel.status, 400);

    // 3. 在 Node 中模拟浏览器的带 Cookie + Origin fetch，验证真实 runPiAgent -> streamProxy -> /api/stream -> pi-ai 全链路！
    globalThis.fetch = (url, init = {}) => {
      const headers = new Headers(init.headers || {});
      headers.set('cookie', cookie);
      headers.set('origin', srv.base);
      return origFetch(url, { ...init, headers });
    };

    const called = [];
    const result = await runPiAgent({
      messages: [{ role: 'system', content: '你是钱塘编辑助手' }, { role: 'user', content: '查看大纲' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_outline',
            description: '获取大纲',
            parameters: { type: 'object', properties: {}, additionalProperties: false },
          },
        },
      ],
      sessionConfig: { provider: 'magpie', selectedModel: 'mock-chem-v1', vision: true },
      proxyUrl: srv.base,
      isReadOnly: () => true,
      execute: async (name) => {
        called.push(name);
        return [{ id: 'b1', type: 'header' }];
      },
    });

    assert.deepEqual(called, ['get_outline']);
    assert.equal(result.text, '通过 Pi 服务端网关完成大纲读取。');
    assert.equal(result.usage.total_tokens, 505);

    // 验证无 Key Magpie 未发送 Authorization，且未发送不支持的 store 字段
    const chatReqs = seen.filter((s) => s.url === '/v1/chat/completions');
    assert.equal(chatReqs.length, 2);
    assert.equal(chatReqs[0].headers.authorization, undefined);
    assert.equal('store' in chatReqs[0].body, false);

    // 4. 验证 stream_options 400 自动降级重试
    mode = 'reject_stream_options';
    step = 2; // 直接走文本返回
    const retryRes = await runPiAgent({
      messages: [{ role: 'user', content: '降级测试' }],
      tools: [],
      sessionConfig: { provider: 'newapi', selectedModel: 'mock-chem-v1' },
      proxyUrl: srv.base,
      execute: async () => ({}),
    });
    assert.equal(retryRes.text, '通过 Pi 服务端网关完成大纲读取。');
    const newapiReqs = seen.filter((s) => s.url === '/v1/chat/completions').slice(-2);
    assert.equal(newapiReqs[0].headers.authorization, 'Bearer ' + newapiKey);
    assert.ok(newapiReqs[0].body.stream_options);
    assert.equal(newapiReqs[1].body.stream_options, undefined);

    // 5. 验证上游错误密钥脱敏与 3xx 重定向拦截
    mode = 'error_with_secret';
    await assert.rejects(
      () =>
        runPiAgent({
          messages: [{ role: 'user', content: '错误脱敏' }],
          tools: [],
          sessionConfig: { provider: 'newapi', selectedModel: 'mock-chem-v1' },
          proxyUrl: srv.base,
          execute: async () => ({}),
        }),
      (err) => {
        assert.ok(!String(err.message).includes(newapiKey), '错误信息绝不得泄露服务端 API Key');
        return true;
      },
    );

    mode = 'redirect';
    await assert.rejects(
      () =>
        runPiAgent({
          messages: [{ role: 'user', content: '重定向测试' }],
          tools: [],
          sessionConfig: { provider: 'magpie', selectedModel: 'mock-chem-v1' },
          proxyUrl: srv.base,
          execute: async () => ({}),
        }),
      /重定向/,
    );
  } finally {
    globalThis.fetch = origFetch;
    await srv.stop();
    await new Promise((r) => mockUpstream.close(r));
  }
});
