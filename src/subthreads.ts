import { lstat, mkdir, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { execPath } from 'node:process'
import { fileURLToPath } from 'node:url'
import { libraryFolder } from './runtime'

/**
 * The opt-in setup that lets agents start subthreads: the `threadex` command and the skill that tells agents
 * how to use it. Each is a link into this copy of the plugin, so it follows the plugin across updates.
 */
export function subthreadLinks(home = homedir(), companion = fileURLToPath(new URL('../companion/', import.meta.url))) {
  const skill = join(companion, 'threadex')
  return [
    { path: join(home, '.local', 'bin', 'threadex'), target: join(companion, 'threadex-cli') },
    // Codex and other agents read ~/.agents/skills. Claude Code reads ~/.claude/skills.
    { path: join(home, '.agents', 'skills', 'threadex'), target: skill },
    { path: join(home, '.claude', 'skills', 'threadex'), target: skill }
  ]
}

const resolved = (path: string) => realpath(path).catch(() => '')

/** Whether `path` is a link Threadex made: absent, ours, or something else that must be left alone. */
async function owner(path: string, target: string): Promise<'absent' | 'ours' | 'other'> {
  const stat = await lstat(path).catch(() => undefined)
  if (!stat) return 'absent'
  if (!stat.isSymbolicLink()) return 'other'
  // An older plugin copy's companion folder, or a chain of links that already reaches this one.
  if (/[/\\]companion[/\\](threadex|threadex-cli|orca-child-thread)[/\\]?$/.test(await readlink(path))) return 'ours'
  return (await resolved(path)) === (await resolved(target)) ? 'ours' : 'other'
}

/**
 * Adds or removes the links. Anything else already at one of the paths stays, and is reported back. Enabling also
 * records this Orca's executable, which `companion/threadex-cli` runs in Node mode, so the command follows Orca.
 */
export async function setupSubthreads(enable: boolean, links = subthreadLinks(), runtime = () => join(libraryFolder(), 'runtime')) {
  const skipped: string[] = []
  if (enable) await writeFile(runtime(), execPath + '\n')
  // The command was called orca-child-thread before Threadex named these subthreads.
  const legacy = join(dirname(links[0].path), 'orca-child-thread')
  if ((await owner(legacy, links[0].target)) === 'ours') await rm(legacy)
  for (const { path, target } of links) {
    const state = await owner(path, target)
    if (state === 'other') {
      if (enable) skipped.push(path)
      continue
    }
    if (!enable) {
      if (state === 'ours') await rm(path)
      continue
    }
    if (state === 'ours' && (await resolved(path)) === (await resolved(target))) continue
    if (state === 'ours') await rm(path)
    await mkdir(dirname(path), { recursive: true })
    await symlink(target, path)
  }
  return skipped
}
