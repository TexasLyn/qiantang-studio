import {createHash, randomBytes, timingSafeEqual} from 'node:crypto'
import {closeSync, constants, existsSync, fsyncSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000
const SESSION_COOKIE = 'qts_session'
const AGENT_SCOPES = new Set(['draft:read', 'draft:write', 'bridge:call', 'lanzou:write', 'wechat:draft'])

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

function sessionFromCookie(header) {
  if (typeof header !== 'string') return null
  for (const part of header.split(';')) {
    const [name, value] = part.trim().split('=')
    if (name === SESSION_COOKIE && /^qts_[A-Za-z0-9_-]{43}$/.test(value)) return value
  }
  return null
}

function hasExactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function isIsoTimestamp(value) {
  if (typeof value !== 'string') return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString() === value
}

function validateAgentKeyData(data) {
  const validRoot = hasExactKeys(data, ['version', 'keys']) && data.version === 1 && Array.isArray(data.keys)
  if (!validRoot) throw new Error('invalid agent key file')
  const ids = new Set()
  for (const record of data.keys) {
    const valid = hasExactKeys(record, ['id', 'secretHash', 'name', 'scopes', 'createdAt', 'revokedAt']) &&
      /^[A-Za-z0-9_-]{12}$/.test(record.id) && /^[a-f0-9]{64}$/.test(record.secretHash) &&
      typeof record.name === 'string' && record.name.length > 0 && record.name.length <= 100 &&
      !/[\u0000-\u001f\u007f]/.test(record.name) && Array.isArray(record.scopes) &&
      new Set(record.scopes).size === record.scopes.length && record.scopes.every(scope => AGENT_SCOPES.has(scope)) &&
      isIsoTimestamp(record.createdAt) && (record.revokedAt === null || isIsoTimestamp(record.revokedAt)) &&
      (record.revokedAt === null || Date.parse(record.revokedAt) >= Date.parse(record.createdAt)) && !ids.has(record.id)
    if (!valid) throw new Error('invalid agent key file')
    ids.add(record.id)
  }
  return data
}

function readAgentKeyData(path) {
  let descriptor
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (error.code === 'ENOENT') return {version: 1, keys: []}
    if (error.code === 'ELOOP') throw new Error('invalid agent key file')
    throw error
  }
  try {
    const stats = fstatSync(descriptor)
    if (!stats.isFile()) throw new Error('invalid agent key file')
    if (stats.mode & 0o077) throw new Error('insecure agent key file permissions')
    let data
    try {
      data = JSON.parse(readFileSync(descriptor, 'utf8'))
    } catch {
      throw new Error('invalid agent key file')
    }
    return validateAgentKeyData(data)
  } finally {
    closeSync(descriptor)
  }
}

function writeAgentKeyData(path, data) {
  const temporary = `${path}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
  let descriptor
  try {
    descriptor = openSync(temporary, 'wx', 0o600)
    writeFileSync(descriptor, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    renameSync(temporary, path)
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
    if (existsSync(temporary)) unlinkSync(temporary)
  }
}

export function createAgentKeyStore({filePath, now = Date.now} = {}) {
  return {
    issueAgentKey({name, scopes = []} = {}) {
      if (typeof name !== 'string' || name.length === 0 || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) {
        throw new TypeError('invalid agent key name')
      }
      if (Array.isArray(scopes) && new Set(scopes).size !== scopes.length) {
        throw new TypeError('invalid agent key scopes')
      }
      if (!Array.isArray(scopes) || scopes.some(scope => !AGENT_SCOPES.has(scope))) {
        throw new TypeError('unknown agent scope')
      }
      const id = randomBytes(9).toString('base64url')
      const secret = randomBytes(32).toString('base64url')
      const createdAt = new Date(now()).toISOString()
      const record = {id, secretHash: hashToken(secret), name, scopes: [...scopes], createdAt, revokedAt: null}
      const data = readAgentKeyData(filePath)
      data.keys.push(record)
      mkdirSync(dirname(filePath), {recursive: true})
      writeAgentKeyData(filePath, data)
      return {token: `qta_${id}.${secret}`, id, name, scopes: [...scopes], createdAt}
    },

    listAgentKeys() {
      return readAgentKeyData(filePath).keys.map(({id, name, scopes, createdAt, revokedAt}) => ({id, name, scopes: [...scopes], createdAt, revokedAt}))
    },

    revokeAgentKey(id) {
      const data = readAgentKeyData(filePath)
      const record = data.keys.find(key => key.id === id && key.revokedAt === null)
      if (!record) return false
      record.revokedAt = new Date(now()).toISOString()
      writeAgentKeyData(filePath, data)
      return true
    },

    authenticate(token) {
      const match = typeof token === 'string' && /^qta_([A-Za-z0-9_-]{12})\.([A-Za-z0-9_-]{43})$/.exec(token)
      if (!match) return null
      const data = readAgentKeyData(filePath)
      const record = data.keys.find(key => key.id === match[1] && key.revokedAt === null)
      if (!record) return null
      const expected = Buffer.from(record.secretHash, 'hex')
      const actual = Buffer.from(hashToken(match[2]), 'hex')
      if (!timingSafeEqual(expected, actual)) return null
      return {type: 'agent', id: record.id, name: record.name, scopes: [...record.scopes]}
    }
  }
}

export function createAuth({databasePath, agentKeysPath, sessionTtlMs = DEFAULT_SESSION_TTL_MS, secureCookie = false, now = Date.now} = {}) {
  mkdirSync(dirname(databasePath), {recursive: true})
  const db = new DatabaseSync(databasePath)
  const agentKeys = createAgentKeyStore({filePath: agentKeysPath, now})
  db.exec(`CREATE TABLE IF NOT EXISTS human_sessions (
    token_hash TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`)

  return {
    createHumanSession({subject = 'admin'} = {}) {
      const token = `qts_${randomBytes(32).toString('base64url')}`
      const createdAt = now()
      const expiresAt = createdAt + sessionTtlMs
      db.prepare('INSERT INTO human_sessions (token_hash, subject, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(hashToken(token), subject, createdAt, expiresAt)
      return {
        token,
        expiresAt,
        cookie: `${SESSION_COOKIE}=${token}; Max-Age=${Math.floor(sessionTtlMs / 1000)}; HttpOnly; Path=/; SameSite=Strict${secureCookie ? '; Secure' : ''}`
      }
    },

    issueAgentKey(options) {
      return agentKeys.issueAgentKey(options)
    },

    listAgentKeys() {
      return agentKeys.listAgentKeys()
    },

    revokeAgentKey(id) {
      return agentKeys.revokeAgentKey(id)
    },

    authenticate({cookie, authorization} = {}) {
      if (authorization !== undefined) {
        const match = typeof authorization === 'string' && /^Bearer (qta_[A-Za-z0-9_-]{12}\.[A-Za-z0-9_-]{43})$/.exec(authorization)
        return match ? agentKeys.authenticate(match[1]) : null
      }
      const token = sessionFromCookie(cookie)
      if (!token) return null
      const tokenHash = hashToken(token)
      const row = db.prepare('SELECT subject, expires_at FROM human_sessions WHERE token_hash = ?').get(tokenHash)
      if (!row) return null
      if (row.expires_at <= now()) {
        db.prepare('DELETE FROM human_sessions WHERE token_hash = ?').run(tokenHash)
        return null
      }
      return {type: 'human', subject: row.subject, expiresAt: row.expires_at}
    },

    logoutHumanSession(cookie) {
      const token = sessionFromCookie(cookie)
      if (!token) return false
      return db.prepare('DELETE FROM human_sessions WHERE token_hash = ?').run(hashToken(token)).changes > 0
    },

    cleanupExpiredSessions() {
      return db.prepare('DELETE FROM human_sessions WHERE expires_at <= ?').run(now()).changes
    },

    hasScope(identity, scope) {
      if (identity?.type === 'human') return true
      return identity?.type === 'agent' && Array.isArray(identity.scopes) && identity.scopes.includes(scope)
    },

    close() {
      db.close()
    }
  }
}
