#!/usr/bin/env node
import {randomBytes} from 'node:crypto'
import {closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, unlinkSync, writeFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {homedir} from 'node:os'
import {createAgentKeyStore} from '../auth.js'

const args = process.argv.slice(2)

function option(name) {
  const index = args.indexOf(name)
  if (index === -1 || index + 1 >= args.length) return undefined
  return args[index + 1]
}

function writeSecret(path, token) {
  mkdirSync(dirname(path), {recursive: true, mode: 0o700})
  const temporary = `${path}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
  let descriptor
  try {
    descriptor = openSync(temporary, 'wx', 0o600)
    writeFileSync(descriptor, `${token}\n`, 'utf8')
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    linkSync(temporary, path)
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
    if (existsSync(temporary)) unlinkSync(temporary)
  }
}

try {
  const filePath = option('--file') || process.env.QTH_AGENT_KEYS_FILE || process.env.QIANTANG_AGENT_KEYS_FILE || join(homedir(), '.config', 'qiantangchem', 'agent-keys.json')
  const store = createAgentKeyStore({filePath})
  const command = args[0]
  if (command === 'issue') {
    const name = option('--name')
    const scopesText = option('--scopes')
    const scopes = scopesText ? scopesText.split(',') : []
    const issued = store.issueAgentKey({name, scopes})
    const secretPath = option('--secret-out') || `${filePath}.${issued.id}.secret`
    try {
      writeSecret(secretPath, issued.token)
    } catch (error) {
      store.revokeAgentKey(issued.id)
      throw error
    }
    console.log(`issued id=${issued.id}; secret-file=${secretPath}`)
  } else if (command === 'list') {
    console.log(JSON.stringify(store.listAgentKeys(), null, 2))
  } else if (command === 'revoke') {
    const id = option('--id')
    if (!store.revokeAgentKey(id)) throw new Error('agent key not found or already revoked')
    console.log(`revoked id=${id}`)
  } else {
    throw new Error('usage: agent-keys.mjs issue|list|revoke [--file PATH] [--name NAME] [--scopes a,b] [--id ID] [--secret-out PATH]')
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
