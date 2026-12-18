import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { execPath } from 'node:process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { removeOwnLinks, setupSubthreads, subthreadLinks } from './subthreads'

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

test('setup creates its links, preserves a user-owned chain and reports an occupied directory', async () => {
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

test('upgrades direct links into the Threadex package store and leaves foreign links alone', async () => {
  const { root, store, links, setup } = await sandbox()
  const old = join(store, 'local.threadex', 'a'.repeat(64), 'companion')
  const [command, agents, claude] = links
  for (const { path } of links) await mkdir(dirname(path), { recursive: true })
  await symlink(join(old, 'threadex-cli'), command.path)
  const foreign = join(root, 'someone-else', 'companion', 'threadex')
  await symlink(foreign, agents.path)
  await symlink(join(store, 'other.plugin', 'a'.repeat(64), 'companion', 'threadex'), claude.path)
  assert.deepEqual(await setup(true), [agents.path, claude.path])
  assert.equal(await readlink(command.path), command.target)
  await setup(false)
  assert.equal(await readlink(agents.path), foreign)
  assert.equal(await exists(claude.path), true)
})

test('deactivate removes only the links into this copy, and the next setup restores them', async () => {
  const { store, links, setup } = await sandbox()
  const [command, agents, claude] = links
  await setup(true)
  // Another copy of the plugin already owns one link, as during an update.
  await rm(claude.path)
  const newer = join(store, 'local.threadex', 'c'.repeat(64), 'companion', 'threadex')
  await symlink(newer, claude.path)
  removeOwnLinks(links)
  assert.equal(await exists(command.path), false)
  assert.equal(await exists(agents.path), false)
  assert.equal(await readlink(claude.path), newer)
  await setup(true)
  assert.equal(await readlink(command.path), command.target)
  assert.equal(await readlink(agents.path), agents.target)
})
