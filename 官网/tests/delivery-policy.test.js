import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolvePublicBase,isPublicHttps} from '../admin/delivery-policy.js'

test('公网工作台源不会隐式成为公开资源基址',()=>{
  assert.equal(resolvePublicBase({},'https://qiantangchem.texaslyn.xyz'),'')
  assert.equal(resolvePublicBase({publicAssetBase:'https://cdn.example.com/'},'https://qiantangchem.texaslyn.xyz'),'https://cdn.example.com')
})

test('公开资源地址拒绝内网与凭据 URL',()=>{
  assert.equal(isPublicHttps('https://cdn.example.com'),true)
  assert.equal(isPublicHttps('https://127.0.0.1/media/a'),false)
  assert.equal(isPublicHttps('https://user:pass@example.com/a'),false)
})
