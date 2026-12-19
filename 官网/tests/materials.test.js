import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectMaterialFile, sanitizeFileName } from '../materials-service.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const serverFile = path.resolve(dir, '../server.js');

async function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qth-mat-'));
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

test('文件类型魔数校验与路径安全文件名清洗', () => {
  assert.equal(sanitizeFileName('../../etc/passwd\x00.pdf'), '._._etc_passwd.pdf');
  assert.equal(detectMaterialFile(Buffer.from('%PDF-1.7\nhello'), 'exam.pdf').ext, 'pdf');
  assert.equal(detectMaterialFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]), 'fig.png').ext, 'png');
  assert.equal(detectMaterialFile(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0]), 'answer.docx').ext, 'docx');
  assert.equal(detectMaterialFile(Buffer.from('# 化学规范\nH2SO4'), 'guide.md').ext, 'md');
  assert.ok(detectMaterialFile(Buffer.from([0x00, 0x01, 0x02]), 'fake.md').error);
  assert.ok(detectMaterialFile(Buffer.from('MZ executable'), 'evil.exe').error);
});

test('统一资料库 API：三作用域隔离、去重、移动/复制、分页检索、删除会话不影响资料库（场景 E）', async () => {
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

    const upload = async (name, buf, extra) => {
      const fRes = await fetch(srv.baseUrl + '/api/materials/file', {
        method: 'POST',
        headers: { ...auth, 'X-File-Name': encodeURIComponent(name) },
        body: buf
      });
      assert.equal(fRes.status, 200);
      const uploaded = await fRes.json();
      const mRes = await fetch(srv.baseUrl + '/api/materials', {
        method: 'POST',
        headers: jsonAuth,
        body: JSON.stringify({ name, fileKey: uploaded.fileKey, size: uploaded.size, ...extra })
      });
      return { status: mRes.status, body: await mRes.json() };
    };

    // 1. 在草稿 A 上传本稿 PDF（带分页）+ 临时答案 + 公共编辑规范
    const pdfA = await upload('2026浙江选考化学.pdf', Buffer.from('%PDF-1.7\nfake-pdf-body'), {
      scope: 'draft', draftId: 'draft_AAA',
      pageCount: 2,
      pages: [
        { page: 1, text: '一、选择题 1. 下列属于强电解质的是硫酸' },
        { page: 2, text: '二、非选择题 17. 配平氧化还原方程式 Cr2O7^2- + Fe^2+' }
      ]
    });
    assert.equal(pdfA.status, 201);
    assert.equal(pdfA.body.duplicate, false);

    // 重复上传检测
    const pdfDup = await upload('2026浙江选考化学-副本.pdf', Buffer.from('%PDF-1.7\nfake-pdf-body'), {
      scope: 'draft', draftId: 'draft_AAA', pageCount: 2
    });
    assert.equal(pdfDup.body.duplicate, true);
    assert.equal(pdfDup.body.material.id, pdfA.body.material.id);

    const tempAns = await upload('参考答案.txt', Buffer.from('第1题选A，第17题考查电化学平衡。'), {
      scope: 'temp', draftId: 'draft_AAA', threadId: 'thread_001',
      extractedText: '第1题选A，第17题考查电化学平衡。'
    });
    assert.equal(tempAns.status, 201);

    const pubGuide = await upload('钱塘化韵编辑规范.md', Buffer.from('# 规范\n化学式需标注上下标，不得编造题号。'), {
      scope: 'public',
      extractedText: '# 规范\n化学式需标注上下标，不得编造题号。'
    });
    assert.equal(pubGuide.status, 201);

    // 2. 场景 E：跨草稿 / 跨会话越权访问必须被执行层 403 拒绝
    const crossDraft = await fetch(`${srv.baseUrl}/api/materials/${pdfA.body.material.id}?draftId=draft_BBB&threadId=thread_999&mode=read`, { headers: { Cookie: cookie } });
    assert.equal(crossDraft.status, 403);

    const crossThread = await fetch(`${srv.baseUrl}/api/materials/${tempAns.body.material.id}?draftId=draft_AAA&threadId=thread_002&mode=read`, { headers: { Cookie: cookie } });
    assert.equal(crossThread.status, 403);

    // 公共资料在草稿 B 下可正常访问
    const pubInB = await fetch(`${srv.baseUrl}/api/materials/${pubGuide.body.material.id}?draftId=draft_BBB&mode=read`, { headers: { Cookie: cookie } });
    assert.equal(pubInB.status, 200);
    assert.match((await pubInB.json()).text, /化学式需标注上下标/);

    // 3. 按页读取 PDF 第 2 页 & 关键词检索
    const page2Res = await fetch(`${srv.baseUrl}/api/materials/${pdfA.body.material.id}?draftId=draft_AAA&mode=read&page=2`, { headers: { Cookie: cookie } });
    const page2 = await page2Res.json();
    assert.equal(page2.pages.length, 1);
    assert.equal(page2.pages[0].page, 2);
    assert.match(page2.pages[0].text, /Cr2O7/);

    const searchRes = await fetch(`${srv.baseUrl}/api/materials/search?draftId=draft_AAA&threadId=thread_001&q=${encodeURIComponent('电化学')}`, { headers: { Cookie: cookie } });
    const search = await searchRes.json();
    assert.equal(search.hits.length, 1);
    assert.equal(search.hits[0].materialId, tempAns.body.material.id);

    // 4. 重命名 + 移动作用域 + 复制到公共资料
    const moved = await fetch(`${srv.baseUrl}/api/materials/${tempAns.body.material.id}`, {
      method: 'PATCH',
      headers: jsonAuth,
      body: JSON.stringify({
        name: '官方参考答案.txt',
        scope: 'draft',
        sourceDraftId: 'draft_AAA',
        sourceThreadId: 'thread_001',
        draftId: 'draft_AAA'
      })
    });
    assert.equal(moved.status, 200);
    const movedBody = await moved.json();
    assert.equal(movedBody.material.name, '官方参考答案.txt');
    assert.equal(movedBody.material.scope, 'draft');

    const copied = await fetch(`${srv.baseUrl}/api/materials/${pdfA.body.material.id}/copy`, {
      method: 'POST',
      headers: jsonAuth,
      body: JSON.stringify({ scope: 'public', sourceDraftId: 'draft_AAA' })
    });
    assert.equal(copied.status, 201);
    assert.equal((await copied.json()).material.scope, 'public');

    // 5. 创建并删除会话，确认草稿资料与公共资料完好无损
    await fetch(`${srv.baseUrl}/api/threads/thread_001`, {
      method: 'PUT', headers: jsonAuth,
      body: JSON.stringify({ draftId: 'draft_AAA', title: '测试会话', thread: { id: 'thread_001', items: [] } })
    });
    await fetch(`${srv.baseUrl}/api/threads/thread_001`, { method: 'DELETE', headers: auth });
    const listAfterDel = await (await fetch(`${srv.baseUrl}/api/materials?draftId=draft_AAA`, { headers: { Cookie: cookie } })).json();
    assert.ok(listAfterDel.materials.some(m => m.id === pdfA.body.material.id));
    assert.ok(listAfterDel.materials.some(m => m.id === pubGuide.body.material.id));
  } finally {
    srv.stop();
  }
});
