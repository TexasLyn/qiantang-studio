// P3.2 专项 E2E：真实 PDF 指定页与图片多模态视觉输入、非视觉降级与可折叠调试视图
require('./harness.cjs')(async ({ p, pdf, assert, fs, temp }) => {
  const act = (a) => p.locator(`[data-a="${a}"]:visible`).first().click();
  const dact = (a) => p.locator(`dialog [data-a="${a}"]`).click();

  // 生成一张真实可读 PNG 测试图片（含化学式标签）
  const pngPath = temp + '/chem-setup.png';
  const pngB64 = await p.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 240;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 480, 240);
    ctx.strokeStyle = '#006456';
    ctx.lineWidth = 4;
    ctx.strokeRect(16, 16, 448, 208);
    ctx.fillStyle = '#111827';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText('FeSO4 + H2O2', 95, 130);
    return c.toDataURL('image/png').split(',')[1];
  });
  fs.writeFileSync(pngPath, Buffer.from(pngB64, 'base64'));

  await p.locator('.meta .title').fill('P3.2 多模态与调试验收');
  await act('save');
  await p.waitForFunction(() => document.querySelector('#status').textContent === '已保存');

  await act('ai');

  // 上传 1 份 PDF + 1 张 PNG 到 AI 参考资料区
  await p.setInputFiles('#agent-files', [pdf, pngPath]);
  await p.waitForFunction(() => document.querySelectorAll('.ag-chip').length >= 2, null, { timeout: 25000 });

  // 收集模型请求，验证非视觉模式绝不发图、视觉模式真实发送压缩 JPEG image_url
  let mode = 'non-vision';
  let step = 0;
  let sawNonVisionImage = false;
  let sawPdfImagePart = false;
  let sawPngImagePart = false;
  let maxImageBytes = 0;
  let matIds = [];

  await p.route('https://vision-mock.invalid/v1/chat/completions', async (r) => {
    const body = r.request().postDataJSON();
    step++;
    const hasImg = body.messages.some(
      (m) => Array.isArray(m.content) && m.content.some((pt) => pt.type === 'image_url'),
    );
    if (mode === 'non-vision') {
      if (hasImg) sawNonVisionImage = true;
      if (step === 1) {
        const sys = body.messages[0].content;
        const m = sys.match(/"resources":(\{[\s\S]*?\})\s*,\s*"skills"/);
        if (m) {
          const resObj = JSON.parse(m[1]);
          matIds = resObj.items;
        }
        const imgMat = matIds.find((x) => x.ext === 'png');
        return r.fulfill({
          json: {
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    { id: 'nv_1', type: 'function', function: { name: 'inspect_material_visual', arguments: JSON.stringify({ materialId: imgMat.id }) } },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 300, completion_tokens: 20, total_tokens: 320 },
          },
        });
      }
      const toolOut = JSON.parse(body.messages.at(-1).content);
      assert.equal(toolOut.supported, false, '非视觉模式必须返回 supported=false');
      return r.fulfill({
        json: {
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '当前未开启视觉模型，已如实说明无法看图。' } }],
          usage: { prompt_tokens: 350, completion_tokens: 24, total_tokens: 374 },
        },
      });
    }

    // 视觉模式：先读 PDF 第 1 页，再读 PNG 图片，校验真实 image_url 注入
    const imgParts = body.messages
      .filter((m) => Array.isArray(m.content))
      .flatMap((m) => m.content.filter((pt) => pt.type === 'image_url'));
    for (const ip of imgParts) {
      assert.match(ip.image_url.url, /^data:image\/jpeg;base64,/);
      const b64 = ip.image_url.url.split(',')[1];
      const bytes = Math.floor((b64.length * 3) / 4);
      if (bytes > maxImageBytes) maxImageBytes = bytes;
      assert.ok(bytes > 500 && bytes <= 450 * 1024, `视觉帧体积应受控 (got ${bytes})`);
    }

    if (step === 1) {
      const pdfMat = matIds.find((x) => x.ext === 'pdf');
      return r.fulfill({
        json: {
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  { id: 'v_pdf', type: 'function', function: { name: 'inspect_material_visual', arguments: JSON.stringify({ materialId: pdfMat.id, page: 1 }) } },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 500, completion_tokens: 22, total_tokens: 522, prompt_tokens_details: { cached_tokens: 240 } },
        },
      });
    }
    if (step === 2) {
      if (imgParts.length >= 1) sawPdfImagePart = true;
      const pngMat = matIds.find((x) => x.ext === 'png');
      return r.fulfill({
        json: {
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  { id: 'v_png', type: 'function', function: { name: 'inspect_material_visual', arguments: JSON.stringify({ materialId: pngMat.id }) } },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 800, completion_tokens: 25, total_tokens: 825, prompt_tokens_details: { cached_tokens: 400 } },
        },
      });
    }
    if (imgParts.length >= 2) sawPngImagePart = true;
    return r.fulfill({
      json: {
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已完成 PDF 第 1 页与实验图视觉读取。' } }],
        usage: { prompt_tokens: 1100, completion_tokens: 30, total_tokens: 1130, prompt_tokens_details: { cached_tokens: 600 } },
      },
    });
  });

  // 1. 配置直连模型（先关闭视觉开关）
  await act('settings');
  await p.fill('#endpoint', 'https://vision-mock.invalid/v1');
  await p.fill('#model', 'mock-vision');
  await p.fill('#key', 'sk-vision-secret-key-999');
  if (await p.locator('#vision').isChecked()) await p.locator('#vision').uncheck();
  await dact('set');
  await p.locator('dialog').waitFor({ state: 'hidden' });

  await p.fill('#agent-prompt', '请查看上传的图片内容。');
  await act('agentSend');
  await p.locator('#agent-log').getByText('当前未开启视觉模型').waitFor({ timeout: 20000 });
  await p.locator('[data-a="agentStop"]:visible').waitFor({ state: 'hidden' });
  assert.equal(sawNonVisionImage, false, '非视觉模式严禁上传图片');

  // 2. 开启视觉开关，验证 PDF 页 + PNG 真实视觉输入
  mode = 'vision';
  step = 0;
  await act('settings');
  await p.locator('#vision').check();
  await dact('set');
  await p.locator('dialog').waitFor({ state: 'hidden' });

  await p.fill('#agent-prompt', '请查看 PDF 第 1 页和实验图 PNG 的视觉画面。');
  await act('agentSend');
  await p.locator('#agent-log').getByText('已完成 PDF 第 1 页与实验图视觉读取。').waitFor({ timeout: 30000 });
  await p.locator('[data-a="agentStop"]:visible').waitFor({ state: 'hidden' });

  assert.equal(sawPdfImagePart, true, 'PDF 指定页必须发送真实 image_url 视觉帧');
  assert.equal(sawPngImagePart, true, 'PNG 图片必须发送真实 image_url 视觉帧');

  // 3. 验证调试面板默认隐藏，开启后展示缓存/视觉帧/耗时且严格脱敏
  assert.equal(await p.locator('.ag-debug').count(), 0, '调试面板默认必须隐藏');
  await act('agentMore');
  await act('agentToggleDebug');
  await p.locator('.ag-debug').first().waitFor({ timeout: 5000 });
  await p.locator('.ag-debug > summary').last().click();
  const dbgText = await p.locator('.ag-debug').last().innerText();
  assert.ok(dbgText.includes('视觉帧 2'), '调试面板应显示视觉帧计数: ' + dbgText);
  assert.ok(dbgText.includes('缓存命中'), '调试面板应显示缓存命中统计: ' + dbgText);
  assert.ok(dbgText.includes('inspect_material_visual'), '调试面板应展示工具调用明细');
  assert.ok(!dbgText.includes('sk-vision-secret-key-999'), '调试面板严禁泄露 API Key');
  assert.ok(!dbgText.includes('data:image/'), '调试面板严禁存储原始 base64');

  console.log(`PASS P3.2 multimodal vision (PDF+PNG real frames, max ${Math.round(maxImageBytes / 1024)}KB) + non-vision fallback + redacted debug panel`);
});
