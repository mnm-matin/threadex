import { lstatSync, mkdirSync, readlinkSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { env, execPath } from 'node:process'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { withLibrary } from './library'
import { appData, libraryFolder, transaction } from './runtime'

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

type Link = { path: string; target: string }

function linkAt(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!stat) return undefined
  if (!stat.isSymbolicLink()) return { target: '', identity: '' }
  return { target: readlinkSync(path), identity: [stat.dev, stat.ino, stat.birthtimeNs].join(':') }
}

/** Older releases recorded only the opt-in. Adopt their direct links into Orca's Threadex install store once. */
function initializeOwners(db: DatabaseSync, links: Link[], pluginStore: string) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='subthread_links'").get()) return
  db.exec('CREATE TABLE subthread_links (path TEXT PRIMARY KEY, target TEXT NOT NULL, identity TEXT NOT NULL)')
  if (!db.prepare("SELECT 1 FROM preferences WHERE key='subthreads' AND value='true'").get()) return
  const record = db.prepare('INSERT INTO subthread_links VALUES (?, ?, ?)')
  for (const { path, target } of links) {
    const link = linkAt(path)
    if (!link?.target) continue
    const [plugin, hash, folder, name, ...extra] = relative(pluginStore, link.target).split(sep)
    if ((plugin === 'local.threadex' || plugin === 'mnm-matin.threadex') && /^[0-9a-f]{64}$/.test(hash)
      && folder === 'companion' && name === basename(target) && !extra.length
      && link.target === join(pluginStore, plugin, hash, folder, name)) {
      record.run(path, link.target, link.identity)
    }
  }
}

/** A link supplied by the user may already work. Only replace or remove the recorded filesystem entry. */
function updateLink(db: DatabaseSync, { path, target }: Link, enable: boolean): boolean {
  const link = linkAt(path)
  if (link) {
    const ours = db.prepare('SELECT 1 FROM subthread_links WHERE path=? AND target=? AND identity=?')
      .get(path, link.target, link.identity)
    if (!ours) {
      if (!enable) return true
      try { return realpathSync(path) === realpathSync(target) } catch { return false }
    }
    if (enable && link.target === target) return true
    unlinkSync(path)
  }
  if (enable) {
    mkdirSync(dirname(path), { recursive: true })
    symlinkSync(target, path)
    db.prepare('INSERT OR REPLACE INTO subthread_links VALUES (?, ?, ?)').run(path, target, linkAt(path)!.identity)
  } else {
    db.prepare('DELETE FROM subthread_links WHERE path=?').run(path)
  }
  return true
}

export async function setupSubthreads(enable: boolean, links = subthreadLinks(), data = libraryFolder(),
  pluginStore = join(env.ORCA_USER_DATA_PATH || appData('orca'), 'plugins')) {
  const oldName = 'orca-child-thread'
  const legacy = { path: join(dirname(links[0].path), oldName), target: join(dirname(links[0].target), oldName) }
  return withLibrary(db => {
    transaction(db, () => initializeOwners(db, [...links, legacy], pluginStore))
    if (enable) writeFileSync(join(data, 'runtime'), execPath + '\n')
    transaction(db, () => updateLink(db, legacy, false))
    const skipped: string[] = []
    for (const link of links) {
      if (!transaction(db, () => updateLink(db, link, enable))) skipped.push(link.path)
    }
    return skipped
  }, join(data, 'library.sqlite3'))
}
