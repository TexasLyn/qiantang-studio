require('./harness.cjs')(async ({p, assert}) => {
  async function setup() {
    await p.reload()
    await p.waitForLoadState('networkidle')
    await p.waitForSelector('#dialogBody', {state: 'attached'})
    await p.evaluate(async () => {
      const {openNetdisk} = await import('/admin/netdisk.js')
      const area = document.querySelector('#dialogBody')
      const dialog = document.querySelector('dialog')
      const makeDoc = title => ({
        meta: {title}, links: [], link: '', code: '', pdfs: [{key: 'a'.repeat(64) + '.pdf', name: '试题.pdf'}],
        blocks: [{type: 'downloads', role: 'download', hidden: true}],
      })
      const api = {
        state: {lanzou: true}, id: 'draft-A', version: 7, doc: makeDoc('稿件甲'),
        mutate(fn, message, expected = api.version) {
          if (expected !== api.version) throw Error('文档已修改')
          const next = structuredClone(api.doc)
          fn(next)
          api.doc = next
          api.version++
          api.mutations.push({draftId: api.id, expected, message})
        },
        async save() { api.saves++ },
        toast(message) { api.toasts.push(message) },
        toasts: [], errors: [], mutations: [], saves: 0,
      }
      const nativeFetch = window.fetch.bind(window)
      window.__netdiskTest = {api, makeDoc, started: false, signal: null}
      window.fetch = (url, options = {}) => {
        if (String(url) === '/api/lanzou/batch') {
          const state = window.__netdiskTest
          state.started = true
          state.signal = options.signal || null
          return new Promise((resolve, reject) => {
            const response = () => new Response(JSON.stringify({links: [{
              name: '试题', url: 'https://www.ilanzou.com/s/mock-browser', code: 'ab12', term: 0,
              files: [{name: '试题.pdf', size: 1, fileId: 'mock-file-1'}],
            }]}), {status: 200, headers: {'Content-Type': 'application/json'}})
            state.release = () => resolve(response())
            options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {once: true})
          })
        }
        if (String(url).startsWith('/media/') && options.method === 'HEAD') {
          return Promise.resolve(new Response(null, {status: 200, headers: {'Content-Length': '1'}}))
        }
        return nativeFetch(url, options)
      }
      openNetdisk(api, {
        modal(title, html) { area.innerHTML = html; if (!dialog.open) dialog.showModal() },
        area,
        error(error) { api.errors.push(String(error?.message || error)) },
        closeDialog() { dialog.close() },
        dialog,
      })
    })
  }
  async function startUpload() {
    await p.click('[data-lz="go"]')
    await p.waitForFunction(() => window.__netdiskTest.started)
  }

  // AbortSignal 必须真正传到 fetch，并在关闭面板时取消。
  await setup()
  await startUpload()
  const signal = await p.evaluate(() => ({
    present: window.__netdiskTest.signal instanceof AbortSignal,
    aborted: window.__netdiskTest.signal?.aborted,
  }))
  assert.deepEqual(signal, {present: true, aborted: false})
  await p.evaluate(() => document.querySelector('dialog').close())
  await p.waitForFunction(() => window.__netdiskTest.signal?.aborted, null, {timeout: 1500})
  await p.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)))
  assert.deepEqual(await p.evaluate(() => window.__netdiskTest.api.errors), [], '主动取消不应再显示 AbortError')
  console.log('PASS upload abort signal')

  // 上传期间切到另一草稿，响应不得写入原稿或新稿。
  await setup()
  await startUpload()
  const before = await p.evaluate(() => {
    const state = window.__netdiskTest
    const api = state.api
    const originalA = structuredClone(api.doc)
    state.draftA = api.doc
    api.id = 'draft-B'
    api.version = 80
    api.doc = state.makeDoc('稿件乙')
    const originalB = structuredClone(api.doc)
    state.originalA = originalA
    state.originalB = originalB
    state.release()
    return {originalA, originalB}
  })
  await p.waitForFunction(() => window.__netdiskTest.api.saves > 0 || window.__netdiskTest.api.errors.length > 0)
  const after = await p.evaluate(() => ({
    draftA: window.__netdiskTest.draftA,
    current: window.__netdiskTest.api.doc,
    toasts: window.__netdiskTest.api.toasts,
  }))
  assert.deepEqual(after.current, before.originalB, '上传结果写入了另一草稿')
  assert.deepEqual(after.draftA, before.originalA, '原草稿不应在竞态保护前被改写')
  const driftReconciliation = await p.evaluate(() => ({
    status: document.querySelector('[data-status="needs_reconciliation"]')?.dataset.status || '',
    text: document.querySelector('#lz-root')?.innerText || '',
  }))
  assert.equal(driftReconciliation.status, 'needs_reconciliation')
  assert.match(driftReconciliation.text, /mock-browser/)
  assert.match(driftReconciliation.text, /ab12/)
  assert.match(driftReconciliation.text, /mock-file-1/)
  console.log('PASS cross-draft upload isolation')

  // 面板已随切稿移除时，也要通过错误通道给出完整对账状态和结果。
  await setup()
  await startUpload()
  await p.evaluate(() => {
    const state = window.__netdiskTest
    state.api.id = 'draft-B'
    state.api.version = 80
    state.api.doc = state.makeDoc('稿件乙')
    document.querySelector('#lz-root').remove()
    state.release()
  })
  await p.waitForFunction(() => window.__netdiskTest.api.errors.length > 0)
  const detached = await p.evaluate(() => window.__netdiskTest.api.errors.join('\n'))
  assert.match(detached, /needs_reconciliation/)
  assert.match(detached, /mock-browser/)
  assert.match(detached, /ab12/)
  assert.match(detached, /mock-file-1/)
  console.log('PASS detached panel preserves reconciliation result')

  // 同一草稿的版本前进后，旧上传结果不能覆盖或混入后续编辑。
  await setup()
  await startUpload()
  const edited = await p.evaluate(() => {
    const state = window.__netdiskTest
    state.api.mutate(doc => { doc.meta.title = '上传期间的后续编辑' }, '后续编辑')
    state.editedDoc = structuredClone(state.api.doc)
    state.release()
    return state.editedDoc
  })
  await p.waitForFunction(() => window.__netdiskTest.api.saves > 0 || window.__netdiskTest.api.errors.length > 0)
  const afterEdit = await p.evaluate(() => ({
    doc: window.__netdiskTest.api.doc,
    version: window.__netdiskTest.api.version,
  }))
  assert.deepEqual(afterEdit.doc, edited, '旧上传结果写入了已继续编辑的草稿')
  assert.equal(afterEdit.version, 8, '上传返回后不应再增加文档版本')
  console.log('PASS same-draft version isolation')

  // 草稿保存失败必须进入失败路径，不能继续 toast 上传成功。
  await setup()
  await startUpload()
  await p.evaluate(() => {
    const state = window.__netdiskTest
    state.api.save = async () => { state.api.saves++; throw Error('磁盘写入失败（mock）') }
    state.release()
  })
  await p.waitForFunction(() => window.__netdiskTest.api.toasts.length > 0 || window.__netdiskTest.api.errors.length > 0)
  const saveFailure = await p.evaluate(() => ({
    errors: window.__netdiskTest.api.errors,
    toasts: window.__netdiskTest.api.toasts,
  }))
  assert.ok(saveFailure.errors.some(message => message.includes('磁盘写入失败（mock）')))
  assert.equal(saveFailure.toasts.some(message => message.includes('上传成功')), false, '保存失败后不得提示上传成功')
  const saveReconciliation = await p.evaluate(() => ({
    status: document.querySelector('[data-status="needs_reconciliation"]')?.dataset.status || '',
    text: document.querySelector('#lz-root')?.innerText || '',
  }))
  assert.equal(saveReconciliation.status, 'needs_reconciliation')
  assert.match(saveReconciliation.text, /mock-browser/)
  assert.match(saveReconciliation.text, /磁盘写入失败（mock）/)
  console.log('PASS save failure blocks success')

  // 合法响应且保存成功时才写入并提示成功。
  await setup()
  await startUpload()
  await p.evaluate(() => window.__netdiskTest.release())
  await p.waitForFunction(() => window.__netdiskTest.api.toasts.some(message => message.includes('上传成功')))
  const saved = await p.evaluate(() => ({
    doc: window.__netdiskTest.api.doc,
    saves: window.__netdiskTest.api.saves,
    reconciliation: !!document.querySelector('[data-status="needs_reconciliation"]'),
  }))
  assert.equal(saved.saves, 1)
  assert.equal(saved.doc.links.length, 1)
  assert.equal(saved.doc.links[0].fileId, undefined)
  assert.equal(saved.doc.links[0].files[0].fileId, 'mock-file-1')
  assert.equal(saved.doc.link, 'https://www.ilanzou.com/s/mock-browser')
  assert.equal(saved.doc.code, 'ab12')
  assert.equal(saved.reconciliation, false)
  console.log('PASS validated upload saves before success toast')
})
