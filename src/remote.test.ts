import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createRemoteSource } from './remote'

const hosts = [{ kind: 'local', name: 'this computer', id: 'local' },
  { kind: 'environment', name: 'Server', id: 'one' }, { kind: 'ssh', name: 'Server', id: 'ssh-one' }]
const listing = (sessionId: string) => ({ sessions: [{ id: 'untrusted', agent: 'codex', sessionId,
  filePath: '/sessions/' + sessionId, executionHostId: 'local', cwd: '/src/a', title: 'Review', messageCount: 1 }] })
const repo = { id: 'a', displayName: 'A', path: '/src/a' }
const workspace = { worktreeId: 'a::/src/a', repoId: 'a', path: '/src/a', hostId: 'local',
  branch: 'refs/heads/main', isMainWorktree: true, agents: [] }

test('paired histories and workspaces carry the addressed Orca host, and recent mode only reads host names', async () => {
  const calls: string[] = []
  const cli = async <T,>(args: string[]) => (args[0] === 'host' ? { hosts } : { environments: [{ id: 'one', pairingRevision: 7 }] }) as T
  const source = createRemoteSource(cli, async (id, method) => {
    assert.equal(id, 'one')
    calls.push(method)
    if (method === 'repo.list') return { repos: [repo, { ...repo, id: 'other', connectionId: 'foreign-ssh' }] }
    if (method === 'worktree.ps') return { worktrees: [workspace, { ...workspace, hostId: 'ssh:serves-another-host' }] }
    return listing('same')
  })
  await source(false)
  await setImmediate()
  assert.deepEqual((await source(false)).hostNames, { local: 'this computer', 'runtime:one': 'Server', 'ssh:ssh-one': 'Server' })
  assert.deepEqual(calls, [])
  assert.deepEqual((await source(true)).sessions, [])
  await setImmediate()
  const page = await source(true)
  assert.equal(page.sessions[0].historyId, 'runtime:one:codex:same:/sessions/same')
  assert.equal(page.sessions[0].hostId, 'runtime:one')
  assert.deepEqual(page.projects.map(p => p.id), ['a'])
  assert.deepEqual(page.workspaces.map(w => [w.hostId, w.branch]), [['runtime:one', 'main']])
  assert.equal(page.live[0].hostId, 'runtime:one')
  assert.deepEqual(calls.sort(), ['aiVault.listSessions', 'repo.list', 'worktree.ps'])
  assert.deepEqual((await source(false)).sessions, [])
  source.dispose()
})

test('remote scans preserve the last successful data on disconnect and forget it when pairing changes', async () => {
  let paired = true, offline = false, pairingRevision = 1, partial = false
  const cli = async <T,>(args: string[]) => (args[0] === 'host' ? { hosts }
    : { environments: paired ? [{ id: 'one', pairingRevision }] : [] }) as T
  const source = createRemoteSource(cli, async (_id, method) => {
    if (offline) throw new Error('Unreachable')
    if (method === 'repo.list') return { repos: [repo] }
    if (method === 'worktree.ps') return { worktrees: [workspace] }
    return partial ? { ...listing('second'), issues: ['skipped file'] } : listing('first')
  })
  async function refresh() { await source(true, true); await setImmediate(); return source(true) }
  assert.equal((await refresh()).sessions.length, 1)
  partial = true
  assert.deepEqual((await refresh()).sessions.map(s => s.sessionId), ['second', 'first'])
  offline = true
  const cached = await refresh()
  assert.equal(cached.sessions.length, 2)
  assert.equal(cached.projects.length, 1)
  assert.deepEqual(cached.offline, [cached.projects[0].hostId])
  pairingRevision++
  assert.deepEqual((await refresh()).sessions, [])
  offline = false
  assert.equal((await refresh()).sessions.length, 1)
  paired = false
  assert.deepEqual((await refresh()).sessions, [])
  source.dispose()
})

test('a late response cannot restore opted-out histories or notify a disposed worker', async () => {
  let release!: () => void, completed = false, changes = 0
  const blocked = new Promise<void>(resolve => { release = resolve })
  const cli = async <T,>(args: string[]) => (args[0] === 'host' ? { hosts } : { environments: [{ id: 'one' }] }) as T
  const source = createRemoteSource(cli, async (_id, method) => {
    if (method === 'repo.list') return { repos: [] }
    if (method === 'worktree.ps') return { worktrees: [] }
    await blocked
    completed = true
    return listing('late')
  }, () => { changes++ })
  await source(true)
  await setImmediate()
  assert.equal(completed, false)
  assert.deepEqual((await source(false)).sessions, [])
  await setImmediate()
  const before = changes
  source.dispose()
  release()
  await setImmediate()
  assert.equal(completed, true)
  assert.equal(changes, before)
  assert.deepEqual((await source(false)).sessions, [])
})
