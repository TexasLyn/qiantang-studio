import test from 'node:test'
import assert from 'node:assert/strict'
import {validateLanzouResult} from '../admin/lanzou-verification.js'
import {makeLinkRecord, normalizeLinks, uploadBatch} from '../admin/netdisk.js'

test('合法 links 与期望文件清单通过校验，且不修改输入', () => {
  const response = {
    links: [{
      name: '试题',
      url: 'https://www.ilanzou.com/s/mock-ok',
      files: [{name: '试题.pdf', size: 3, sha256: 'AB12', fileId: 'file-1'}],
    }],
  }
  const expectedFiles = [{name: '试题.pdf', size: 3, sha256: 'ab12'}]
  const before = structuredClone({response, expectedFiles})

  assert.deepEqual(validateLanzouResult(response, expectedFiles), {ok: true, issues: []})
  assert.deepEqual({response, expectedFiles}, before)
})

test('期望文件未出现在任何 link.files 时报告 missing_file', () => {
  const result = validateLanzouResult(
    {links: [{url: 'https://www.ilanzou.com/s/mock-missing', files: []}]},
    [{name: '答案.pdf'}],
  )

  assert.equal(result.ok, false)
  assert.equal(result.issues.length, 1)
  assert.equal(result.issues[0].code, 'missing_file')
  assert.equal(result.issues[0].name, '答案.pdf')
})

test('API 返回清单外文件时报告 unexpected_file', () => {
  const result = validateLanzouResult(
    {links: [{url: 'https://www.ilanzou.com/s/mock-extra', files: [{name: '多出的.exe', fileId: 'file-extra'}]}]},
    [],
  )

  assert.equal(result.ok, false)
  assert.deepEqual(result.issues.map(issue => issue.code), ['unexpected_file'])
  assert.equal(result.issues[0].name, '多出的.exe')
})

test('已匹配文件的 size 不符时报告 size_mismatch', () => {
  const result = validateLanzouResult(
    {links: [{url: 'https://www.ilanzou.com/s/mock-size', files: [{name: '试题.pdf', size: 9, fileId: 'file-1'}]}]},
    [{name: '试题.pdf', size: 10}],
  )

  assert.equal(result.ok, false)
  assert.deepEqual(result.issues.map(issue => issue.code), ['size_mismatch'])
  assert.equal(result.issues[0].expected, 10)
  assert.equal(result.issues[0].actual, 9)
})

test('已匹配文件的 sha256 不符或无法核对时报告 sha256_mismatch', () => {
  const mismatch = validateLanzouResult(
    {links: [{url: 'https://www.ilanzou.com/s/mock-hash', files: [{name: '答案.pdf', sha256: 'ff00', fileId: 'file-2'}]}]},
    [{name: '答案.pdf', sha256: 'aa00'}],
  )
  const absent = validateLanzouResult(
    {links: [{url: 'https://www.ilanzou.com/s/mock-hash', files: [{name: '答案.pdf', fileId: 'file-2'}]}]},
    [{name: '答案.pdf', sha256: 'aa00'}],
  )

  assert.deepEqual(mismatch.issues.map(issue => issue.code), ['sha256_mismatch'])
  assert.deepEqual(absent.issues.map(issue => issue.code), ['sha256_mismatch'])
})

test('links 为空或任一下载项缺 URL 时报告 missing_link', () => {
  const empty = validateLanzouResult({links: []}, [{name: '试题.pdf'}])
  const noUrl = validateLanzouResult(
    {links: [{files: [{name: '试题.pdf', fileId: 'file-1'}]}]},
    [{name: '试题.pdf'}],
  )

  assert.ok(empty.issues.some(issue => issue.code === 'missing_link'))
  assert.deepEqual(noUrl.issues.map(issue => issue.code), ['missing_link'])
})

test('每个响应文件都必须有 fileId', () => {
  const result = validateLanzouResult(
    {links: [{url: 'https://www.ilanzou.com/s/mock-id', files: [{name: '试题.pdf'}]}]},
    [{name: '试题.pdf'}],
  )

  assert.equal(result.ok, false)
  assert.deepEqual(result.issues.map(issue => issue.code), ['missing_file_id'])
  assert.equal(result.issues[0].name, '试题.pdf')
})

test('name、size、sha256 均为可选核对项，缺省名称时按剩余顺序匹配', () => {
  const result = validateLanzouResult(
    {links: [{url: 'https://www.ilanzou.com/s/mock-optional', files: [
      {name: '实际名称不参与猜测.bin', size: 0, fileId: 'file-1'},
      {fileId: 'file-2'},
    ]}]},
    [{size: 0}, {name: '第二项.bin'}],
  )

  assert.deepEqual(result, {ok: true, issues: []})
})

test('可选 name 缺失时，规范化仍保留有 fileId 的文件', () => {
  const raw = {url: 'https://www.ilanzou.com/s/mock-unnamed', files: [{size: 0, fileId: 'file-unnamed'}]}
  const record = makeLinkRecord(raw)
  const normalized = normalizeLinks({meta: {title: '资料'}, links: [record]})

  assert.deepEqual(record.files, [{name: '', size: 0, fileId: 'file-unnamed'}])
  assert.deepEqual(normalized[0].files, [{name: '', size: 0, fileId: 'file-unnamed'}])
})

test('uploadBatch 返回前应用独立校验，缺 fileId 的响应不能通过', async t => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async () => new Response(JSON.stringify({
    links: [{url: 'https://www.ilanzou.com/s/mock-invalid', files: [{name: 'a.txt', size: 1}]}],
  }), {status: 200, headers: {'Content-Type': 'application/json'}})

  await assert.rejects(
    uploadBatch({mode: 'separate', items: [{name: 'a.txt', file: new Blob(['x'])}]}),
    /上传结果校验失败.*fileId/,
  )
})
