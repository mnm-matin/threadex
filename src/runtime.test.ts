import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'
import { call } from './runtime'

// A stand-in for Orca's runtime socket: answers each request with `reply(request, socket)`.
async function fakeRuntime(reply: (request: any, socket: Socket) => void) {
  // Short path: Unix socket paths are limited to about 100 bytes.
  const profile = mkdtempSync(join('/tmp', 'tx-'))
  chmodSync(profile, 0o700)
  const endpoint = join(profile, 's.sock')
  const server = createServer(socket => {
    let text = ''
    socket.on('data', chunk => {
      text += chunk
      if (text.includes('\n')) reply(JSON.parse(text), socket)
    })
  })
  await new Promise<void>(resolve => server.listen(endpoint, resolve))
  writeFileSync(join(profile, 'orca-runtime.json'), JSON.stringify({ runtimeId: 'rt', authToken: 'token', transports: [{ kind: 'unix', endpoint }] }))
  env.ORCA_USER_DATA_PATH = profile
  return () => new Promise(resolve => server.close(resolve))
}

test('a runtime call sends the token, skips keepalives and reads a reply split across chunks', { skip: !process.getuid }, async () => {
  const big = 'x'.repeat(300000)
  const close = await fakeRuntime((request, socket) => {
    assert.equal(request.authToken, 'token')
    assert.equal(request.method, 'aiVault.listSessions')
    assert.deepEqual(request.params, { force: true })
    const frame = JSON.stringify({ id: request.id, ok: true, _meta: { runtimeId: 'rt' }, result: { big, word: 'é' } }) + '\n'
    socket.write('{"_keepalive":true}\n')
    const bytes = Buffer.from(frame)
    socket.write(bytes.subarray(0, 1001))
    setTimeout(() => socket.end(bytes.subarray(1001)), 10)
  })
  try {
    assert.deepEqual(await call('aiVault.listSessions', { force: true }), { big, word: 'é' })
  } finally {
    await close()
  }
})

test('a runtime refusal, a foreign reply and a silent runtime are errors', { skip: !process.getuid }, async () => {
  let mode = 'refuse'
  const close = await fakeRuntime((request, socket) => {
    if (mode === 'refuse') socket.end(JSON.stringify({ id: request.id, ok: false, error: { message: 'No such method' } }) + '\n')
    else if (mode === 'foreign') socket.end(JSON.stringify({ id: request.id, ok: true, _meta: { runtimeId: 'other' }, result: {} }) + '\n')
    else if (mode === 'close') socket.end()
  })
  try {
    await assert.rejects(call('x', {}), /No such method/)
    mode = 'foreign'
    await assert.rejects(call('x', {}), /unexpected runtime response/)
    mode = 'close'
    await assert.rejects(call('x', {}), /closed the runtime connection/)
    mode = 'silent'
    await assert.rejects(call('x', {}, { timeout: 50 }), /did not answer in time/)
  } finally {
    await close()
  }
})
