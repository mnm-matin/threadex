import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { linkedCheckouts } from './checkouts'

test('worktree folders retain their checkout identity and group only under the main checkout Git records', async t => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'threadex-checkouts-')))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const main = join(tmp, 'project'), detached = join(tmp, 'abcd', 'project'), named = join(tmp, 'feature checkout')
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=' + join(tmp, 'no-hooks'), ...args], { stdio: 'pipe' })
  git('init', main)
  git('-C', main, 'commit', '--allow-empty', '-m', 'base')
  git('-C', main, 'worktree', 'add', '--detach', detached)
  git('-C', main, 'worktree', 'add', '-b', 'feature/changes', named)
  const sub = join(detached, 'src'), nested = join(detached, 'independent')
  mkdirSync(sub)
  git('init', nested)
  const alias = join(tmp, 'alias')
  symlinkSync(sub, alias, 'dir')
  const duplicate = join(tmp, 'other', 'project')
  mkdirSync(duplicate, { recursive: true })
  copyFileSync(join(detached, '.git'), join(duplicate, '.git'))
  const found = await linkedCheckouts([sub, named, alias, duplicate, nested, main, detached, 'project'])
  assert.deepEqual(found.get(named), { root: named, main, branch: 'feature/changes' })
  for (const cwd of [detached, sub, alias]) assert.deepEqual(found.get(cwd), { root: detached, main })
  assert.deepEqual([...found.keys()].sort(), [detached, named, sub, alias].sort())
  git('-C', main, 'worktree', 'remove', '--force', named)
  assert.equal((await linkedCheckouts([named])).size, 0)
})
