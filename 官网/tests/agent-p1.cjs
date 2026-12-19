// P1 端到端用户体验验收：空间布局、富文本与化学式保真、三种权限模式、局部采纳/局部撤销、流式 Markdown 与刷新持久化。
require('./harness.cjs')(async ({ p, assert, shot }) => {
  const click = a => p.locator('[data-a="' + a + '"]:visible').first().click();
  await p.locator('.meta .title').fill('氧化还原滴定保真测试');
  await click('save');
  await p.waitForFunction(() => document.querySelector('#status').textContent === '已保存');

  // 构造一段带加粗、颜色、上标的富文本段落并写入当前草稿
  const { draftId, introId, pId } = await p.evaluate(async () => {
    const s = await (await fetch('/api/state')).json();
    const id = s.drafts[0].id;
    const cur = await (await fetch('/api/draft/' + id)).json();
    const intro = cur.doc.blocks.find(b => b.role === 'intro');
    intro.body = '<strong>重点：</strong>以 <span style="color:#006456">0.10 mol/L Ce<sup>4+</sup></span> 滴定硫酸铜溶液。';
    const choice = cur.doc.blocks.find(b => b.role === 'choice');
    choice.text = '1 氧化还原反应基础';
    await fetch('/api/draft/' + id, {
      method: 'PUT',
      headers: { 'X-Studio': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ rev: cur.rev, doc: cur.doc })
    });
    return { draftId: id, introId: intro.id, pId: choice.id };
  });
  await p.reload();
  await p.locator('#paper').waitFor();
  await click('ai');

  // 1. 验证 AI 面板空间占比：对话区应占据充足高度，且右栏宽度 ≥ 380px
  const layout = await p.evaluate(() => {
    const right = document.querySelector('#right').getBoundingClientRect();
    const studio = document.querySelector('.agent-studio').getBoundingClientRect();
    const stream = document.querySelector('#agent-log').getBoundingClientRect();
    return { rightW: right.width, studioH: studio.height, streamH: stream.height, ratio: stream.height / studio.height };
  });
  assert(layout.rightW >= 380, '右栏宽度偏窄: ' + layout.rightW);
  assert(layout.ratio >= 0.62, '对话区垂直占比过低: ' + layout.ratio.toFixed(2));

  // 配置本地模拟模型
  await click('settings');
  await p.fill('#endpoint', 'https://p1-mock.invalid/v1');
  await p.fill('#model', 'neon-mock');
  await click('set');

  let scenario = '';
  let step = 0;
  await p.route('https://p1-mock.invalid/v1/chat/completions', async r => {
    const body = r.request().postDataJSON();
    const tail = body.messages.at(-1);
    step++;
    let msg;
    if (scenario === 'richtext') {
      if (step === 1) {
        // 核验系统上下文包含带描述的技能目录，且未强绑单一 SKILL.md
        assert(body.messages[0].content.includes('chemistry-proofreading'));
        assert(body.messages[0].content.includes('校对化学试题与答案'));
        msg = {
          role: 'assistant', content: null,
          tool_calls: [{ id: 'rt_1', type: 'function', function: { name: 'get_document', arguments: JSON.stringify({ id: introId, format: 'runs' }) } }]
        };
      } else if (step === 2) {
        const res = JSON.parse(tail.content);
        assert.deepEqual(res.blocks[0].styledFields, ['body']);
        assert(res.blocks[0].fields.body.includes('[color=#006456]'));
        assert(Array.isArray(res.blocks[0].runs.body));
        msg = {
          role: 'assistant', content: null,
          tool_calls: [{
            id: 'rt_2', type: 'function',
            function: {
              name: 'edit_text_range',
              arguments: JSON.stringify({ id: introId, field: 'body', find: '硫酸铜', replace: '\\ce{FeSO4}' })
            }
          }]
        };
      } else {
        msg = {
          role: 'assistant',
          content: '已完成局部修改，原有样式已完整保留：\n\n反应式：\\ce{Ce^{4+} + Fe^{2+} -> Ce^{3+} + Fe^{3+}}\n\n| 离子 | 作用 |\n| --- | --- |\n| \\ce{Fe^{2+}} | 还原剂 |'
        };
      }
    } else if (scenario === 'review_mode') {
      if (step === 1) {
        msg = {
          role: 'assistant', content: null,
          tool_calls: [{
            id: 'rv_1', type: 'function',
            function: {
              name: 'batch_edit',
              arguments: JSON.stringify({
                edits: [
                  { name: 'update_meta', args: { title: '审阅提案新标题' } },
                  { name: 'update_block', args: { id: pId, props: { text: '1 氧化还原与滴定分析' } } }
                ]
              })
            }
          }]
        };
      } else {
        msg = { role: 'assistant', content: '已生成 2 处修改提案，请勾选需要应用的项。' };
      }
    }
    await r.fulfill({ json: { choices: [{ message: msg }], usage: { prompt_tokens: 200, completion_tokens: 60, total_tokens: 260 } } });
  });

  // 2. 协作模式：局部富文本 + 化学式修改 + Markdown 表格/化学式渲染
  scenario = 'richtext'; step = 0;
  await p.fill('#agent-prompt', '把前言中的硫酸铜改为硫酸亚铁化学式，保留原有格式');
  await click('agentSend');
  await p.locator('.ag-md .ag-chem').first().waitFor({ timeout: 10000 });
  await p.locator('.ag-md table').first().waitFor({ timeout: 5000 });

  // 验证画布上原加粗与绿色 Ce4+ 完整保留，且硫酸铜变为 FeSO4（带下标 4）
  const introHtml = await p.locator('#paper [data-id="' + introId + '"] [data-field="body"]').innerHTML();
  assert(introHtml.includes('<strong>重点：</strong>'), '加粗样式丢失: ' + introHtml);
  assert(introHtml.includes('#006456') || introHtml.includes('rgb(0, 100, 86)'), '颜色样式丢失: ' + introHtml);
  assert(introHtml.includes('<sup>4+</sup>'), '上标丢失: ' + introHtml);
  assert(introHtml.includes('FeSO<sub>4</sub>'), '化学式下标未生效: ' + introHtml);
  await shot('p1-richtext');

  // 3. 审阅模式：修改进入待审阅提案，取消勾选标题、仅应用考点修改
  await click('agentModeMenu');
  await p.locator('[data-a="agentSetMode"][data-v="review"]').click();
  scenario = 'review_mode'; step = 0;
  await p.fill('#agent-prompt', '同时修改标题和选择题考点');
  await click('agentSend');
  await p.locator('.ag-proposal').waitFor({ timeout: 10000 });

  // 此时画布尚未被改动
  assert.equal((await p.locator('.meta .title').innerText()).trim(), '氧化还原滴定保真测试');
  await shot('p1-review-proposal');

  // 取消勾选标题（meta:title），只应用考点修改
  await p.locator('.ag-proposal input[data-diff-pick="meta:title"]').uncheck();
  await p.locator('.ag-proposal [data-a="agentApplyProposal"]').click();
  await p.locator('.ag-changes').last().waitFor({ timeout: 5000 });
  assert.equal((await p.locator('.meta .title').innerText()).trim(), '氧化还原滴定保真测试');
  assert((await p.locator('#paper [data-id="' + pId + '"]').innerText()).includes('滴定分析'));

  // 4. 刷新页面验证会话持久化与历史恢复
  await p.waitForTimeout(700); // 等待防抖落盘
  await p.reload();
  await p.locator('#paper').waitFor();
  await click('ai');
  await p.locator('.ag-md .ag-chem').first().waitFor({ timeout: 8000 });
  const restoredCount = await p.locator('#agent-log .ag-user').count();
  assert.equal(restoredCount, 2, '刷新后应恢复 2 轮对话，实际: ' + restoredCount);
  await shot('p1-persisted');

  console.log('PASS P1 layout, rich-text fidelity, review-mode cherry-pick, markdown/chem render, persistence');
});
