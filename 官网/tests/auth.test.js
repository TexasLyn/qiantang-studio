import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createAgentKeyStore, createAuth} from '../auth.js'

const CLI_PATH = fileURLToPath(new URL('../scripts/agent-keys.mjs', import.meta.url))

function fixture(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'qiantang-auth-'))
  const databasePath = join(directory, 'auth.sqlite')
  const agentKeysPath = join(directory, 'agent-keys.json')
  const auth = createAuth({databasePath, agentKeysPath, ...options})
  t.after(() => {
    auth.close?.()
    rmSync(directory, {recursive: true, force: true})
  })
  return {auth, directory, databasePath, agentKeysPath}
}

test('human cookie session authenticates and stores only its SHA-256 hash', t => {
  const {auth, databasePath} = fixture(t)
  const session = auth.createHumanSession({subject: 'admin'})

  assert.ok(/^qts_/.test(session.token))
  assert.ok(/^qts_session=qts_/.test(session.cookie))
  const identity = auth.authenticate({cookie: session.cookie})
  assert.equal(identity.type, 'human')
  assert.equal(identity.subject, 'admin')

  const db = new DatabaseSync(databasePath)
  const rows = db.prepare('SELECT token_hash, subject FROM human_sessions').all()
  db.close()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].subject, 'admin')
  assert.equal(rows[0].token_hash, createHash('sha256').update(session.token).digest('hex'))
  assert.ok(!Object.values(rows[0]).includes(session.token))
})

test('human cookies default to twelve hours with safe browser attributes', t => {
  const {auth} = fixture(t, {now: () => 1_000_000})
  const session = auth.createHumanSession()

  assert.equal(session.expiresAt, 1_000_000 + 12 * 60 * 60 * 1000)
  assert.ok(/; Max-Age=43200(?:;|$)/.test(session.cookie))
  assert.ok(/; HttpOnly(?:;|$)/.test(session.cookie))
  assert.ok(/; Path=\/(?:;|$)/.test(session.cookie))
  assert.ok(/; SameSite=Strict(?:;|$)/.test(session.cookie))
  assert.ok(!session.cookie.includes('Secure'))
})

test('secureCookie adds Secure for HTTPS deployments', t => {
  const {auth} = fixture(t, {secureCookie: true})
  const session = auth.createHumanSession()
  assert.ok(/; Secure(?:;|$)/.test(session.cookie))
})

test('human sessions survive closing and reopening the database', t => {
  const directory = mkdtempSync(join(tmpdir(), 'qiantang-auth-restart-'))
  const databasePath = join(directory, 'auth.sqlite')
  const options = {databasePath, agentKeysPath: join(directory, 'agent-keys.json')}
  const first = createAuth(options)
  const session = first.createHumanSession({subject: 'restart-admin'})
  first.close()

  const second = createAuth(options)
  t.after(() => {
    second.close()
    rmSync(directory, {recursive: true, force: true})
  })
  const identity = second.authenticate({cookie: session.cookie})
  assert.equal(identity.type, 'human')
  assert.equal(identity.subject, 'restart-admin')
})

test('expired human sessions are rejected and removed at the configured deadline', t => {
  let currentTime = 10_000
  const {auth, databasePath} = fixture(t, {now: () => currentTime, sessionTtlMs: 5_000})
  const session = auth.createHumanSession()
  assert.equal(session.expiresAt, 15_000)
  assert.ok(/; Max-Age=5(?:;|$)/.test(session.cookie))

  currentTime = 14_999
  assert.equal(auth.authenticate({cookie: session.cookie}).type, 'human')
  currentTime = 15_000
  assert.equal(auth.authenticate({cookie: session.cookie}), null)

  const db = new DatabaseSync(databasePath)
  const count = db.prepare('SELECT COUNT(*) AS count FROM human_sessions').get().count
  db.close()
  assert.equal(count, 0)
})

test('logging out revokes only the presented human cookie', t => {
  const {auth} = fixture(t)
  const first = auth.createHumanSession({subject: 'first'})
  const second = auth.createHumanSession({subject: 'second'})

  assert.equal(auth.logoutHumanSession(first.cookie), true)
  assert.equal(auth.authenticate({cookie: first.cookie}), null)
  assert.equal(auth.authenticate({cookie: second.cookie}).subject, 'second')
  assert.equal(auth.logoutHumanSession(first.cookie), false)
  assert.equal(auth.logoutHumanSession('not-a-cookie'), false)
})

test('expired-session cleanup deletes expired rows and keeps active rows', t => {
  let currentTime = 10_000
  const {auth} = fixture(t, {now: () => currentTime, sessionTtlMs: 5_000})
  const expired = auth.createHumanSession({subject: 'expired'})
  currentTime = 12_000
  const active = auth.createHumanSession({subject: 'active'})
  currentTime = 16_000

  assert.equal(auth.cleanupExpiredSessions(), 1)
  assert.equal(auth.authenticate({cookie: expired.cookie}), null)
  assert.equal(auth.authenticate({cookie: active.cookie}).subject, 'active')
  assert.equal(auth.cleanupExpiredSessions(), 0)
})

test('agent keys authenticate by Bearer token and persist only the secret hash', t => {
  const {auth, agentKeysPath} = fixture(t, {now: () => 1_700_000_000_000})
  const issued = auth.issueAgentKey({name: 'robot', scopes: ['draft:read', 'bridge:call']})
  const match = /^qta_([A-Za-z0-9_-]{12})\.([A-Za-z0-9_-]{43})$/.exec(issued.token)
  assert.ok(match)
  assert.equal(issued.id, match[1])
  assert.equal(issued.createdAt, '2023-11-14T22:13:20.000Z')

  const fileText = readFileSync(agentKeysPath, 'utf8')
  const data = JSON.parse(fileText)
  assert.equal(data.version, 1)
  assert.equal(data.keys.length, 1)
  assert.deepEqual(Object.keys(data.keys[0]).sort(), ['createdAt', 'id', 'name', 'revokedAt', 'scopes', 'secretHash'])
  assert.equal(data.keys[0].secretHash, createHash('sha256').update(match[2]).digest('hex'))
  assert.equal(data.keys[0].revokedAt, null)
  assert.ok(!fileText.includes(issued.token))
  assert.ok(!fileText.includes(match[2]))

  const identity = auth.authenticate({authorization: `Bearer ${issued.token}`})
  assert.equal(identity.type, 'agent')
  assert.equal(identity.id, issued.id)
  assert.equal(identity.name, 'robot')
  assert.deepEqual(identity.scopes, ['draft:read', 'bridge:call'])
})

test('new agent keys have no scopes or website publishing rights by default', t => {
  const {auth} = fixture(t)
  const issued = auth.issueAgentKey({name: 'minimal'})
  assert.deepEqual(issued.scopes, [])
  const identity = auth.authenticate({authorization: `Bearer ${issued.token}`})

  for (const scope of ['draft:read', 'draft:write', 'bridge:call', 'lanzou:write', 'wechat:draft', 'website:publish']) {
    assert.equal(auth.hasScope(identity, scope), false)
  }
})

test('agent scopes are limited to the five supported permissions', t => {
  const {auth} = fixture(t)
  const scopes = ['draft:read', 'draft:write', 'bridge:call', 'lanzou:write', 'wechat:draft']
  const issued = auth.issueAgentKey({name: 'all-supported', scopes})
  const identity = auth.authenticate({authorization: `Bearer ${issued.token}`})
  for (const scope of scopes) assert.equal(auth.hasScope(identity, scope), true)

  for (const scope of ['website:publish', 'admin:*', '*', '__proto__', 'draft:read\u0000admin', null]) {
    assert.throws(() => auth.issueAgentKey({name: 'malicious', scopes: [scope]}), /unknown agent scope/i)
  }
})

test('agent key listing hides hashes and revocation disables authentication', t => {
  let currentTime = 1_700_000_000_000
  const {auth} = fixture(t, {now: () => currentTime})
  const first = auth.issueAgentKey({name: 'first', scopes: ['draft:read']})
  const second = auth.issueAgentKey({name: 'second'})

  const before = auth.listAgentKeys()
  assert.deepEqual(before.map(key => key.id), [first.id, second.id])
  assert.deepEqual(Object.keys(before[0]).sort(), ['createdAt', 'id', 'name', 'revokedAt', 'scopes'])
  assert.equal(before[0].revokedAt, null)

  currentTime += 60_000
  assert.equal(auth.revokeAgentKey(first.id), true)
  assert.equal(auth.authenticate({authorization: `Bearer ${first.token}`}), null)
  assert.equal(auth.authenticate({authorization: `Bearer ${second.token}`}).id, second.id)
  assert.equal(auth.listAgentKeys()[0].revokedAt, '2023-11-14T22:14:20.000Z')
  assert.equal(auth.revokeAgentKey(first.id), false)
  assert.equal(auth.revokeAgentKey('missing-id'), false)
})

test('hasScope keeps human admin access while rejecting missing identities', t => {
  const {auth} = fixture(t)
  const session = auth.createHumanSession()
  const identity = auth.authenticate({cookie: session.cookie})

  assert.equal(auth.hasScope(identity, 'draft:write'), true)
  assert.equal(auth.hasScope(identity, 'website:publish'), true)
  assert.equal(auth.hasScope(null, 'draft:read'), false)
  assert.equal(auth.hasScope(undefined, 'draft:read'), false)
})

test('agent key files are created 0600 and insecure permissions fail closed', t => {
  const {auth, agentKeysPath} = fixture(t)
  const issued = auth.issueAgentKey({name: 'secure-file'})
  assert.equal(statSync(agentKeysPath).mode & 0o777, 0o600)

  chmodSync(agentKeysPath, 0o640)
  assert.throws(() => auth.listAgentKeys(), /insecure agent key file permissions/i)
  assert.throws(() => auth.authenticate({authorization: `Bearer ${issued.token}`}), /insecure agent key file permissions/i)
  assert.throws(() => auth.issueAgentKey({name: 'must-not-write'}), /insecure agent key file permissions/i)
  assert.throws(() => auth.revokeAgentKey(issued.id), /insecure agent key file permissions/i)
})

test('agent key updates preserve the old file when an atomic write cannot start', t => {
  const {auth, directory, agentKeysPath} = fixture(t)
  auth.issueAgentKey({name: 'original'})
  const before = readFileSync(agentKeysPath, 'utf8')
  chmodSync(directory, 0o500)
  try {
    assert.throws(() => auth.issueAgentKey({name: 'interrupted'}))
    assert.equal(readFileSync(agentKeysPath, 'utf8'), before)
  } finally {
    chmodSync(directory, 0o700)
  }
})

test('stored agent records with unknown scopes are rejected fail closed', t => {
  const {auth, agentKeysPath} = fixture(t)
  const issued = auth.issueAgentKey({name: 'tampered', scopes: ['draft:read']})
  const data = JSON.parse(readFileSync(agentKeysPath, 'utf8'))
  data.keys[0].scopes = ['website:publish']
  writeFileSync(agentKeysPath, JSON.stringify(data))

  assert.throws(() => auth.authenticate({authorization: `Bearer ${issued.token}`}), /invalid agent key file/i)
  assert.throws(() => auth.listAgentKeys(), /invalid agent key file/i)
  assert.throws(() => auth.issueAgentKey({name: 'no-append'}), /invalid agent key file/i)
  assert.throws(() => auth.revokeAgentKey(issued.id), /invalid agent key file/i)
})

test('malformed or ambiguous agent key records are rejected as invalid files', t => {
  const {auth, agentKeysPath} = fixture(t)
  const valid = {
    version: 1,
    keys: [{
      id: 'a'.repeat(12),
      secretHash: 'b'.repeat(64),
      name: 'valid',
      scopes: ['draft:read'],
      createdAt: '2023-11-14T22:13:20.000Z',
      revokedAt: null
    }]
  }
  const variants = [
    data => { data.version = 2 },
    data => { data.admin = true },
    data => { data.keys = {} },
    data => { data.keys[0].id = '../admin' },
    data => { data.keys[0].secretHash = 'z'.repeat(64) },
    data => { data.keys[0].secretHash = 'abc' },
    data => { data.keys[0].name = '' },
    data => { data.keys[0].name = 'bad\u0000name' },
    data => { data.keys[0].scopes = ['draft:read', 'draft:read'] },
    data => { data.keys[0].admin = true },
    data => { data.keys[0].createdAt = 'not-a-date' },
    data => { data.keys[0].revokedAt = 'not-a-date' },
    data => { data.keys[0].revokedAt = '2020-01-01T00:00:00.000Z' },
    data => { data.keys.push({...data.keys[0]}) }
  ]

  for (const mutate of variants) {
    const data = structuredClone(valid)
    mutate(data)
    writeFileSync(agentKeysPath, JSON.stringify(data), {mode: 0o600})
    assert.throws(() => auth.listAgentKeys(), /invalid agent key file/i)
  }
})

test('issuance rejects invalid names and duplicate scope lists before writing', t => {
  const {auth} = fixture(t)
  const invalid = [
    {name: ''},
    {name: 'bad\u0000name'},
    {name: 'x'.repeat(101)},
    {name: null},
    {name: 'duplicate', scopes: ['draft:read', 'draft:read']},
    {name: 'not-an-array', scopes: 'draft:read'}
  ]
  for (const options of invalid) {
    assert.throws(() => auth.issueAgentKey(options), /invalid agent key|unknown agent scope/i)
  }
  assert.deepEqual(auth.listAgentKeys(), [])
})

test('agent key paths reject symbolic links instead of following them', t => {
  const {auth, directory, agentKeysPath} = fixture(t)
  const target = join(directory, 'target.json')
  writeFileSync(target, JSON.stringify({version: 1, keys: []}), {mode: 0o600})
  symlinkSync(target, agentKeysPath)

  assert.throws(() => auth.listAgentKeys(), /invalid agent key file/i)
})

test('standalone agent key stores need no session database', t => {
  const directory = mkdtempSync(join(tmpdir(), 'qiantang-key-store-'))
  const filePath = join(directory, 'keys.json')
  const databasePath = join(directory, 'must-not-exist.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const store = createAgentKeyStore({filePath, now: () => 1_700_000_000_000})

  const issued = store.issueAgentKey({name: 'standalone', scopes: ['lanzou:write']})
  assert.equal(store.listAgentKeys()[0].id, issued.id)
  assert.equal(store.revokeAgentKey(issued.id), true)
  assert.equal(existsSync(databasePath), false)
})

test('CLI issuance writes a 0600 secret file and never prints the token', t => {
  const directory = mkdtempSync(join(tmpdir(), 'qiantang-key-cli-'))
  const filePath = join(directory, 'keys.json')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const result = spawnSync(process.execPath, [CLI_PATH, 'issue', '--file', filePath, '--name', 'cli-test', '--scopes', 'draft:read,bridge:call'], {encoding: 'utf8'})

  assert.equal(result.status, 0)
  const secretFiles = readdirSync(directory).filter(name => name.endsWith('.secret'))
  assert.equal(secretFiles.length, 1)
  const secretPath = join(directory, secretFiles[0])
  const token = readFileSync(secretPath, 'utf8').trim()
  assert.ok(/^qta_[A-Za-z0-9_-]{12}\.[A-Za-z0-9_-]{43}$/.test(token))
  assert.equal(statSync(secretPath).mode & 0o777, 0o600)
  assert.equal(statSync(filePath).mode & 0o777, 0o600)
  assert.ok(!result.stdout.includes(token))
  assert.ok(!result.stderr.includes(token))
  assert.ok(!result.stdout.includes('qta_'))
  assert.ok(!readFileSync(filePath, 'utf8').includes(token))
})

test('CLI 默认把密钥库放在用户配置目录而不是项目数据目录', t => {
  const directory = mkdtempSync(join(tmpdir(), 'qiantang-key-home-'))
  const home = join(directory, 'home'), cwd = join(directory, 'project')
  mkdirSync(home);mkdirSync(cwd)
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const result = spawnSync(process.execPath, [CLI_PATH, 'issue', '--name', 'default-home', '--scopes', 'draft:read',
    '--secret-out', join(directory, 'agent.secret')], {encoding: 'utf8', cwd,
    env: {...process.env, HOME: home, QTH_AGENT_KEYS_FILE: '', QIANTANG_AGENT_KEYS_FILE: ''}})
  assert.equal(result.status, 0, result.stderr)
  assert.equal(existsSync(join(home, '.config', 'qiantangchem', 'agent-keys.json')), true)
  assert.equal(existsSync(join(cwd, '.data', 'agent-keys.json')), false)
})

test('CLI list and revoke expose metadata without hashes or secrets', t => {
  const directory = mkdtempSync(join(tmpdir(), 'qiantang-key-cli-lifecycle-'))
  const filePath = join(directory, 'keys.json')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const store = createAgentKeyStore({filePath})
  const issued = store.issueAgentKey({name: 'lifecycle', scopes: ['wechat:draft']})

  const listed = spawnSync(process.execPath, [CLI_PATH, 'list', '--file', filePath], {encoding: 'utf8'})
  assert.equal(listed.status, 0)
  assert.ok(listed.stdout.includes(issued.id))
  assert.ok(listed.stdout.includes('lifecycle'))
  assert.ok(listed.stdout.includes('wechat:draft'))
  assert.ok(!listed.stdout.includes('secretHash'))
  assert.ok(!listed.stdout.includes(issued.token))
  assert.ok(!listed.stdout.includes('qta_'))

  const revoked = spawnSync(process.execPath, [CLI_PATH, 'revoke', '--file', filePath, '--id', issued.id], {encoding: 'utf8'})
  assert.equal(revoked.status, 0)
  assert.ok(!revoked.stdout.includes(issued.token))
  assert.equal(store.listAgentKeys()[0].revokedAt !== null, true)
})
