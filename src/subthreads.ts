import { lstatSync, mkdirSync, readlinkSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { env, execPath } from 'node:process'
import { fileURLToPath } from 'node:url'
import { appData, libraryFolder } from './runtime'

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

function ownedLink(linkTarget: string, target: string, pluginStore: string) {
  if (linkTarget === target) return true
  const [plugin, hash, folder, name, ...extra] = relative(pluginStore, linkTarget).split(sep)
  return (plugin === 'local.threadex' || plugin === 'mnm-matin.threadex') && /^[0-9a-f]{64}$/.test(hash) &&
    folder === 'companion' && name === basename(target) && !extra.length &&
    linkTarget === join(pluginStore, plugin, hash, folder, name)
}

function updateLink(path: string, target: string, enable: boolean, pluginStore: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat) {
    const linkTarget = stat.isSymbolicLink() ? readlinkSync(path) : ''
    if (!linkTarget || !ownedLink(linkTarget, target, pluginStore)) {
      if (!enable) return true
      try { return realpathSync(path) === realpathSync(target) } catch { return false }
    }
    if (enable && linkTarget === target) return true
    unlinkSync(path)
  }
  if (enable) {
    mkdirSync(dirname(path), { recursive: true })
    symlinkSync(target, path)
  }
  return true
}

export async function setupSubthreads(enable: boolean, links = subthreadLinks(), data = libraryFolder(),
  pluginStore = join(env.ORCA_USER_DATA_PATH || appData('orca'), 'plugins')) {
  if (enable) writeFileSync(join(data, 'runtime'), execPath + '\n')
  return links.filter(({ path, target }) => !updateLink(path, target, enable, pluginStore)).map(l => l.path)
}

/** Removes the links that point at this copy of the plugin, and nothing else. */
export function removeOwnLinks(links = subthreadLinks()) {
  for (const { path, target } of links) {
    try {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(path) === target) unlinkSync(path)
    } catch { /* Leave a link that cannot be read or removed. */ }
  }
}
