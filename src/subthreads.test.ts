import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, symlink, writeFile } from 'node:fs/promises'
import { execPath } from 'node:process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setupSubthreads, subthreadLinks } from './subthreads'

async function sandbox() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'threadex-')))
  const companion = join(root, 'plugin', 'companion')
  await mkdir(join(companion, 'threadex'), { recursive: true })
  await writeFile(join(companion, 'threadex-cli'), '')
  return { root, home: join(root, 'home'), links: subthreadLinks(join(root, 'home'), companion), runtime: () => join(root, 'runtime') }
}
const exists = (path: string) => lstat(path).then(() => true, () => false)

test('setup links the command and both skill folders, and removing them leaves other files alone', async () => {
  const { home, links, runtime } = await sandbox()
  await mkdir(join(home, '.claude', 'skills', 'threadex'), { recursive: true })
  await mkdir(join(home, '.local', 'bin'), { recursive: true })
  await symlink('/old/plugin/companion/orca-child-thread', join(home, '.local', 'bin', 'orca-child-thread'))
  assert.deepEqual(await setupSubthreads(true, links, runtime), [join(home, '.claude', 'skills', 'threadex')])
  assert.equal(await readFile(runtime(), 'utf8'), execPath + '\n')
  assert.equal(await readlink(links[0].path), links[0].target)
  assert.equal(await readlink(links[1].path), links[1].target)
  assert.equal(await exists(join(home, '.local', 'bin', 'orca-child-thread')), false)
  await setupSubthreads(false, links, runtime)
  assert.equal(await exists(links[0].path), false)
  assert.equal(await exists(links[1].path), false)
  assert.equal(await exists(links[2].path), true)
})

test('a link into an older plugin copy moves to this one', async () => {
  const { home, links, runtime } = await sandbox()
  await mkdir(join(home, '.local', 'bin'), { recursive: true })
  await symlink('/gone/0.17.0/companion/threadex-cli', links[0].path)
  await setupSubthreads(true, links, runtime)
  assert.equal(await readlink(links[0].path), links[0].target)
})
