import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { execPath } from 'node:process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { connect, setPref } from './library'
import { setupSubthreads, subthreadLinks } from './subthreads'

async function sandbox() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'threadex-')))
  const home = join(root, 'home')
  const store = join(root, 'plugins')
  const companion = join(store, 'local.threadex', 'b'.repeat(64), 'companion')
  await mkdir(join(companion, 'threadex'), { recursive: true })
  await writeFile(join(companion, 'threadex-cli'), '')
  const links = subthreadLinks(home, companion)
  const setup = (enable: boolean) => setupSubthreads(enable, links, root, store)
  return { root, store, home, companion, links, setup }
}
const exists = (path: string) => lstat(path).then(() => true, () => false)

test('setup records its links, preserves a user-owned chain and reports an occupied directory', async () => {
  const { root, links, setup } = await sandbox()
  const [command, agents, claude] = links
  await mkdir(agents.path, { recursive: true })
  assert.deepEqual(await setup(true), [agents.path])
  assert.equal(await readFile(join(root, 'runtime'), 'utf8'), execPath + '\n')
  assert.equal(await readlink(command.path), command.target)
  await rm(agents.path, { recursive: true })
  await rm(claude.path)
  await symlink(agents.path, claude.path)
  assert.deepEqual(await setup(true), [])
  assert.equal(await realpath(claude.path), agents.target)
  await setup(false)
  assert.equal(await exists(command.path), false)
  assert.equal(await exists(agents.path), false)
  assert.equal(await readlink(claude.path), agents.path)
})

test('an opted-in older installation upgrades only direct links into the Threadex package store', async () => {
  const { root, store, links, setup } = await sandbox()
  const db = connect(join(root, 'library.sqlite3'))
  try { setPref(db, 'subthreads', true) } finally { db.close() }
  const old = join(store, 'local.threadex', 'a'.repeat(64), 'companion')
  const [command, agents, claude] = links
  const legacy = join(dirname(command.path), 'orca-child-thread')
  for (const { path } of links) await mkdir(dirname(path), { recursive: true })
  await symlink(join(old, 'threadex-cli'), command.path) // The old package has already been removed.
  await symlink(join(old, 'orca-child-thread'), legacy)
  const foreign = join(root, 'someone-else', 'companion', 'threadex')
  await symlink(foreign, agents.path)
  await symlink(join(store, 'other.plugin', 'a'.repeat(64), 'companion', 'threadex'), claude.path)
  assert.deepEqual(await setup(true), [agents.path, claude.path])
  assert.equal(await readlink(command.path), command.target)
  assert.equal(await exists(legacy), false)
  await setup(false)
  assert.equal(await readlink(agents.path), foreign)
  assert.equal(await exists(claude.path), true)
})

test('a new opt-in leaves pre-existing links alone, including a direct link to this release', async () => {
  const { root, links, setup } = await sandbox()
  const [command] = links
  await mkdir(dirname(command.path), { recursive: true })
  await symlink(command.target, command.path)
  const legacy = join(dirname(command.path), 'orca-child-thread')
  const foreign = join(root, 'external', 'companion', 'orca-child-thread')
  await symlink(foreign, legacy)
  assert.deepEqual(await setup(true), [])
  await setup(false)
  assert.equal(await readlink(command.path), command.target)
  assert.equal(await readlink(legacy), foreign)
})

test('an update moves owned links and preserves a replacement even if it has the original target', async () => {
  const { root, home, links, setup } = await sandbox()
  await setup(true)
  const replacement = join(root, 'replacement')
  await symlink(links[0].target, replacement)
  await rename(replacement, links[0].path)
  const next = subthreadLinks(home, join(root, 'next', 'companion'))
  assert.deepEqual(await setupSubthreads(true, next, root), [links[0].path])
  assert.equal(await readlink(links[1].path), next[1].target)
  await setupSubthreads(false, next, root)
  assert.equal(await readlink(links[0].path), links[0].target)
  assert.equal(await exists(links[1].path), false)
})
