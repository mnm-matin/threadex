import { randomUUID } from 'node:crypto'
import { watchFile, unwatchFile } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { env } from 'node:process'
import type { DatabaseSync } from 'node:sqlite'
import { OrcaError, runOrca } from './cli'
import { ACTIVE_CHAT_STATES, dismissArchivedChat, launchChat } from './open-chat'
import { call, libraryFolder, openLibrary, transaction } from './runtime'
import { firstMessage, framedBrief, relaySchema, watchChild, type Orca } from './relay'
import type { ChatRef } from './model'

export type { Orca } from './relay'

export type Prefs = Record<string, string | boolean>
export interface Link { parent: ChatRef; child: ChatRef; created: number; phase?: 'suggested' | 'starting' }
export interface Library { links: Link[]; pinned?: ChatRef[]; prefs: Prefs }

export const live: Orca = { rpc: call, cli: args => runOrca(args, 45000) }

/** Opens the library shared with the `threadex` command, creating its tables. The schema must stay as it is. */
export function connect(path?: string) {
  const db = openLibrary(path)
  db.exec(`CREATE TABLE IF NOT EXISTS children (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pinned_threads (key TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS child_tasks (id TEXT PRIMARY KEY, link TEXT NOT NULL, prompt TEXT NOT NULL, operation TEXT NOT NULL, phase TEXT NOT NULL);`)
  relaySchema(db)
  return db
}

const refKey = (...parts: string[]) => JSON.stringify(parts)
// The agy CLI is Orca's antigravity agent.
const AGENT_ALIASES: Record<string, string> = { agy: 'antigravity', gemini: 'antigravity' }

/** The Orca chat this command runs in, with its live state. With `terminal`, a terminal agent is accepted too. */
async function chatPlace(id: string | undefined, orca: Orca, terminal = false): Promise<{ ref: ChatRef & { host: string }; state?: string }> {
  if (!id) throw new Error('Run inside an Orca native chat or supply --parent SESSION_ID.')
  const sid = id.replace(/^orca_session_id:/, '')
  const { places } = await orca.cli<{ places: any[] }>(['agent', 'show', 'orca_session_id:' + sid])
  const chats = places.filter(p => p.kind === 'chat')
  const terminals = places.filter(p => p.kind === 'terminal')
  if (terminal && !chats.length && terminals.length === 1) {
    const p = terminals[0]
    // The sidebar keys a terminal row by its provider session once history names it, else by its pane.
    // Orca's CLI does not report the provider session; the agent's own environment does when it nests itself.
    const own = p.paneKey && p.paneKey === env.ORCA_PANE_KEY
    const session: string | undefined = p.sessionId ||
      (own ? (p.agent === 'claude' ? env.CLAUDE_CODE_SESSION_ID : p.agent === 'codex' ? env.CODEX_THREAD_ID : undefined) : undefined)
    return {
      ref: { ref: session ? refKey(p.hostId, 'session', p.agent, session) : refKey(p.hostId, p.worktreeId, p.paneKey), title: p.title || p.agent,
        workspace: p.worktreeId, host: p.hostId, agent: p.agent, native: false, terminalSession: sid, ...(session ? { session } : {}) },
      state: typeof p.state === 'string' ? p.state : undefined
    }
  }
  if (chats.length !== 1) {
    throw new Error(terminals.length
      ? `${sid} runs in a terminal. Threadex links only Orca native chats.`
      : `Orca could not identify one open chat for ${sid}.`)
  }
  const p = chats[0]
  return {
    ref: { ref: refKey(p.hostId, p.worktreeId, 'chat', sid), title: p.title || p.agent, workspace: p.worktreeId, host: p.hostId,
      agent: p.agent, native: true, nativeId: sid,
      ...(p.agent === 'codex' && sid === env.ORCA_AGENT_SESSION_ID && env.CODEX_THREAD_ID ? { session: env.CODEX_THREAD_ID } : {}) },
    state: typeof p.state === 'string' ? p.state : undefined
  }
}
const currentParent = async (id: string | undefined, orca: Orca) => (await chatPlace(id, orca)).ref

export interface ChildRequest { cmd: 'new' | 'suggest'; title: string; prompt?: string; background?: string; agent?: string; model?: string; parent?: string; parentRecord?: string
  folder?: string }

/** The local Orca workspace whose folder holds `folder`: the folder itself or its nearest registered parent. */
async function workspaceFor(folder: string, orca: Orca): Promise<string> {
  const home = env.HOME || ''
  let path = resolve(folder.replace(/^~(?=$|\/)/, home))
  for (;;) {
    try {
      const { worktree } = await orca.cli<{ worktree: { id: string; hostId?: string } }>(['worktree', 'show', '--worktree', 'path:' + path])
      if (worktree?.id && (worktree.hostId ?? 'local') === 'local') return worktree.id
    } catch (error) {
      if (!(error instanceof OrcaError) || error.code !== 'selector_not_found') throw error
    }
    if (dirname(path) === path) throw new Error(`No Orca project holds ${folder}. Add it in Orca first.`)
    path = dirname(path)
  }
}

/** Records a subthread as a suggested task and returns the task ID. Orca names the chat when it starts. */
async function stageChild(db: DatabaseSync, request: ChildRequest, orca: Orca) {
  const parent: ChatRef = request.parentRecord ? JSON.parse(request.parentRecord) : await currentParent(request.parent || env.ORCA_AGENT_SESSION_ID, orca)
  const title = request.title.trim(), prompt = (request.prompt || '').trim(), background = (request.background || '').trim()
  if (!title || title.length > 160) throw new Error('Choose a subthread title between 1 and 160 characters.')
  if (request.cmd === 'suggest' && !prompt) throw new Error('Give the suggested task a brief.')
  if (background && !prompt) throw new Error('Give the task itself with --prompt; --background only adds context to it.')
  // The brief goes to `orca agent launch` as one argument, and Linux caps a single argument at 128 KiB.
  if (Buffer.byteLength(prompt + background) > 100 * 1024) throw new Error('This brief is too long; keep it under 100 KB.')
  if (parent.host !== 'local' || !parent.workspace) throw new Error('Choose a thread in a local Orca workspace.')
  // A subthread in another project is listed there, not nested, and still reports to its parent.
  const workspace = request.folder ? await workspaceFor(request.folder, orca) : parent.workspace
  const sid = randomUUID()
  const agent = request.agent ? AGENT_ALIASES[request.agent] || request.agent : parent.agent
  const child: ChatRef & { model?: string } = { ref: refKey(parent.host, workspace, 'chat', sid), nativeId: sid, title, native: true,
    agent, workspace, host: parent.host, ...(request.model ? { model: request.model } : {}) }
  const link: Link & { background?: string } = { parent, child, created: Date.now(), ...(background ? { background } : {}) }
  transaction(db, () => db.prepare("INSERT INTO child_tasks VALUES (?, ?, ?, ?, 'suggested')").run(sid, JSON.stringify(link), prompt, ''))
  return sid
}

type TaskRow = { link: string; prompt: string; phase: string }

/** Launches a suggested or half-started subthread with `orca agent launch`. A launch Orca could not confirm keeps its
 * operation ID, and Retry start replays that launch instead of starting a second chat. */
export async function startChild(db: DatabaseSync, sid: string, orca: Orca = live): Promise<{ sessionId: string; notice: string }> {
  const row = db.prepare('SELECT link, prompt, operation FROM child_tasks WHERE id=?').get(sid) as (TaskRow & { operation: string }) | undefined
  if (!row) {
    const started = db.prepare("SELECT json_extract(record, '$.child.nativeId') AS id FROM children WHERE json_extract(record, '$.task')=? OR json_extract(record, '$.child.nativeId')=?").get(sid, sid) as { id: string } | undefined
    if (started) return { sessionId: started.id, notice: '' }
    throw new Error('This suggested task is no longer available.')
  }
  const { background, ...link } = JSON.parse(row.link)
  const child = link.child
  db.prepare("UPDATE child_tasks SET phase='starting' WHERE id=?").run(sid)
  // Desktop's framing of a side session's brief, after a reminder of how a subthread reports back.
  const prompt = row.prompt ? firstMessage(link.parent.nativeId ?? '', framedBrief(row.prompt, background)) : undefined
  const chat = await launchChat(orca.cli, { agent: child.agent, workspace: child.workspace, prompt, model: child.model, retry: row.operation.startsWith('launch:') ? row.operation.slice(7) : undefined })
  if (chat.operation) {
    db.prepare('UPDATE child_tasks SET operation=? WHERE id=?').run('launch:' + chat.operation, sid)
    throw new Error('Orca could not confirm that the subthread started. Retry start finishes it without starting a second chat.')
  }
  if (!chat.sessionId) {
    db.prepare('DELETE FROM child_tasks WHERE id=?').run(sid)
    throw new Error('Orca started this subthread in a terminal, because it could not open it as a chat there. It is not linked.')
  }
  const id = chat.sessionId
  const started = { ...link, task: sid, child: { ...child, nativeId: id, ref: refKey(child.host, child.workspace, 'chat', id) } }
  transaction(db, () => {
    db.prepare('INSERT OR REPLACE INTO children VALUES (?, ?)').run(started.child.ref, JSON.stringify(started))
    db.prepare('DELETE FROM child_tasks WHERE id=?').run(sid)
    watchChild(db, id)
  })
  let notice = ''
  try {
    await orca.cli(['chat', 'rename', '--session', id, '--name', child.title])
  } catch (error) {
    notice = `Child started. Orca could not rename its tab. ${(error as Error).message}`
  }
  return { sessionId: id, notice }
}

export async function newChild(db: DatabaseSync, request: ChildRequest, orca: Orca = live): Promise<{ taskId?: string; sessionId?: string; notice: string }> {
  const sid = await stageChild(db, request, orca)
  if (request.cmd === 'suggest') return { taskId: sid, notice: '' }
  try {
    return await startChild(db, sid, orca)
  } catch (error) {
    return { taskId: sid, notice: `Check the suggested subthread before retrying. ${(error as Error).message}` }
  }
}

export async function dismissChild(db: DatabaseSync, sid: string): Promise<{ notice: string }> {
  const row = db.prepare('SELECT phase FROM child_tasks WHERE id=?').get(sid) as { phase: string } | undefined
  if (!row) throw new Error('This task has already been started or dismissed.')
  const removed = transaction(db, () => db.prepare('DELETE FROM child_tasks WHERE id=? AND phase=?').run(sid, row.phase).changes)
  if (!removed) throw new Error('This task has already been started or dismissed.')
  // After a launch Orca could not confirm, the chat may exist. It stays open where Orca put it.
  return { notice: row.phase === 'starting' ? 'If Orca did start this chat, it stays open in its workspace.' : '' }
}

/**
 * Links `child` under `parent` in the same local Orca workspace, refusing self-links, cross-workspace links and loops.
 * Used by both `threadex nest` and the sidebar's drag-and-drop handler.
 */
export function saveNestedLink(db: DatabaseSync, child: ChatRef, parent: ChatRef) {
  const childId = child.nativeId || child.ref, parentId = parent.nativeId || parent.ref
  if (childId === parentId) throw new Error('A thread cannot be nested under itself.')
  if (child.host !== 'local' || parent.host !== 'local' || !child.workspace || !parent.workspace) {
    throw new Error('Choose threads in a local Orca workspace.')
  }
  if (child.workspace !== parent.workspace) {
    throw new Error('Both threads must be in the same Orca workspace. Orca cannot move a chat between workspaces.')
  }
  const parentOf = new Map<string, string>()
  for (const r of db.prepare('SELECT record FROM children').all() as { record: string }[]) {
    const l = JSON.parse(r.record) as Link
    const c = l.child?.nativeId || l.child?.ref, p = l.parent?.nativeId || l.parent?.ref
    if (c && p) parentOf.set(c, p)
  }
  for (let up: string | undefined = parentId, seen = new Set<string>(); up && !seen.has(up); seen.add(up), up = parentOf.get(up)) {
    if (up === childId) throw new Error(`"${child.title}" sits above "${parent.title}", so nesting it there would make a loop.`)
  }
  const link: Link & { nested: true } = { parent, child, created: Date.now(), nested: true }
  transaction(db, () => {
    if (child.nativeId) db.prepare("DELETE FROM children WHERE id=? OR json_extract(record, '$.child.nativeId')=?").run(child.ref, child.nativeId)
    else if (child.terminalSession) db.prepare("DELETE FROM children WHERE id=? OR json_extract(record, '$.child.terminalSession')=?").run(child.ref, child.terminalSession)
    else db.prepare('DELETE FROM children WHERE id=?').run(child.ref)
    db.prepare('INSERT INTO children VALUES (?, ?)').run(child.ref, JSON.stringify(link))
    // Reports still waiting for the old parent go to the new one.
    if (child.nativeId) db.prepare("UPDATE relay_notes SET recipient=? WHERE source=? AND outbox IS NULL AND id LIKE 'turn:%'").run(parent.nativeId ?? null, child.nativeId)
    // No relay_turns row: the next relay pass starts from its current turn, so its past turns are not reported.
  })
}

/** Removes a chat's parent link by ref or native session ID, so it stands alone again and reports to nobody. */
export function removeNestedLink(db: DatabaseSync, ref: string, nativeId?: string) {
  const removed = transaction(db, () => {
    const gone = nativeId
      ? db.prepare("DELETE FROM children WHERE id=? OR json_extract(record, '$.child.nativeId')=? OR json_extract(record, '$.child.terminalSession')=?").run(ref, nativeId, nativeId).changes
      : db.prepare("DELETE FROM children WHERE id=? OR json_extract(record, '$.child.nativeId')=?").run(ref, ref).changes
    const session = nativeId || ref
    if (gone) db.prepare('DELETE FROM relay_turns WHERE session=?').run(session)
    // A chat that stands alone reports to nobody, including reports its parent has not read yet.
    if (gone) db.prepare("DELETE FROM relay_notes WHERE source=? AND outbox IS NULL AND id LIKE 'turn:%'").run(session)
    return gone
  })
  if (!removed) throw new Error('That thread is not nested under another thread.')
}

/**
 * Moves an existing chat under a parent chat in the same Orca workspace (`threadex nest`). The sidebar then nests it
 * there and its later turns report to that parent, as if the parent had started it. A chat has one parent, so
 * this replaces any earlier one. `unnestChild` lets it stand alone again.
 */
export async function nestChild(db: DatabaseSync, sid: string, parentId?: string, orca: Orca = live) {
  const child = (await chatPlace(sid, orca, true)).ref
  const parent = await currentParent(parentId || env.ORCA_AGENT_SESSION_ID, orca)
  saveNestedLink(db, child, parent)
  return { sessionId: child.nativeId || child.terminalSession, parent: parent.nativeId, title: child.title, parentTitle: parent.title }
}

/** Removes a chat's parent link (`threadex unnest`), so it is listed as a thread of its own and reports to nobody. */
export function unnestChild(db: DatabaseSync, sid: string) {
  const id = sid.replace(/^orca_session_id:/, '')
  removeNestedLink(db, id, id)
  return { sessionId: id, nested: false }
}

/** Archives or unarchives a chat (`threadex archive` / `unarchive`), writing the same stable keys the sidebar reads first:
 *  the provider session's and the Orca chat's. Archiving a working/blocked/waiting chat requires `--stop`, which stops
 *  and closes it, writes the archive mark, and clears Orca's notification. Archiving an idle local native chat writes
 *  the archive mark, closes its tab, and clears its notification. Bookkeeping failures are logged and never block archiving. */
export async function archiveThread(
  db: DatabaseSync,
  sid: string,
  archived: boolean,
  orca: Orca = live,
  options: { stop?: boolean; log?: (msg: string) => void } = {}
) {
  const id = sid.replace(/^orca_session_id:/, '')
  const log = options.log ?? (msg => console.error(msg))
  // A closed chat has no place in Orca; a linked one is still known from its link.
  const linked = (db.prepare("SELECT json_extract(record, '$.child') AS child FROM children WHERE json_extract(record, '$.child.nativeId')=?")
    .get(id) as { child?: string } | undefined)?.child
  const place: { ref: { host: string; agent?: string; nativeId?: string; title: string }; state?: string } = await chatPlace(id, orca).catch(error => {
    if (!linked) throw error
    const child = JSON.parse(linked)
    return { ref: { host: child.host || 'local', agent: child.agent, nativeId: id, title: child.title || '' } }
  })
  const chat = place.ref
  const active = archived && chat.host === 'local' && !!chat.nativeId && ACTIVE_CHAT_STATES.has(place.state || '')
  if (active && !options.stop) throw new Error('That thread is working; add --stop to stop and archive it.')
  const reply = await orca.rpc('agentSession.history', { sessionId: chat.nativeId, direction: 'tail', limit: 1 }).catch(() => undefined)
  const provider: string | undefined = reply?.providerSession?.id
  const keys = [...(provider ? [refKey(chat.host, 'session', chat.agent || '', provider)] : []), refKey(chat.host, 'chat', chat.nativeId!)]
  const writeMark = () => transaction(db, () => {
    for (const key of keys) db.prepare('INSERT OR REPLACE INTO preferences VALUES (?, ?)').run('archive:' + key, JSON.stringify(archived))
  })
  if (active) {
    await dismissArchivedChat(chat.nativeId!, orca.rpc, log, { tail: reply, writeMark })
  } else {
    writeMark()
    if (archived && chat.host === 'local' && chat.nativeId) {
      await dismissArchivedChat(chat.nativeId, orca.rpc, log, { tail: reply })
    }
  }
  return { sessionId: chat.nativeId, title: chat.title, archived }
}

export function brief(db: DatabaseSync, sid: string) {
  const row = db.prepare('SELECT prompt, link FROM child_tasks WHERE id=?').get(sid) as { prompt: string; link: string } | undefined
  if (!row) throw new Error('This suggested task is no longer available.')
  const { background } = JSON.parse(row.link)
  return { brief: row.prompt, ...(background ? { background } : {}) }
}

/** Saves a preference. A pin or to-do also keeps the row's reference, so it survives the row leaving the list. */
export function setPref(db: DatabaseSync, key: string, value: unknown, record?: string) {
  transaction(db, () => {
    db.prepare('INSERT OR REPLACE INTO preferences VALUES (?, ?)').run(key, JSON.stringify(value))
    if (key.startsWith('pin:') || key.startsWith('todo:')) {
      if (value && record) db.prepare('INSERT OR REPLACE INTO pinned_threads VALUES (?, ?)').run(key, record)
      else if (!value) db.prepare('DELETE FROM pinned_threads WHERE key = ?').run(key)
    }
  })
  return {}
}

export function readState(db: DatabaseSync): Library {
  db.exec('BEGIN')
  try {
    const links: Link[] = (db.prepare('SELECT record FROM children ORDER BY rowid').all() as { record: string }[]).map(r => JSON.parse(r.record))
    for (const r of db.prepare('SELECT link, phase FROM child_tasks ORDER BY rowid').all() as TaskRow[]) links.push({ ...JSON.parse(r.link), phase: r.phase })
    const pinned = (db.prepare('SELECT record FROM pinned_threads').all() as { record: string }[]).map(r => JSON.parse(r.record))
    const prefs: Prefs = {}
    for (const r of db.prepare('SELECT key, value FROM preferences').all() as { key: string; value: string }[]) prefs[r.key] = JSON.parse(r.value)
    return { links, pinned, prefs }
  } finally {
    db.exec('COMMIT')
  }
}

/** Opens the library for one action and always closes it. */
export async function withLibrary<T>(action: (db: DatabaseSync) => T | Promise<T>, path?: string): Promise<T> {
  const db = connect(path)
  try { return await action(db) } finally { db.close() }
}

/** Links, pins and preferences, kept in a database shared with the `threadex` command agents run. */
export const library = {
  read: () => withLibrary(readState),
  set: (key: string, value: string | boolean, record?: ChatRef) => withLibrary(db => setPref(db, key, value, record && JSON.stringify(record))),
  task: (action: 'start' | 'dismiss' | 'brief', id: string): Promise<{ notice?: string; brief?: string; background?: string }> =>
    withLibrary<{ notice?: string; brief?: string; background?: string }>(db => action === 'start' ? startChild(db, id) : action === 'dismiss' ? dismissChild(db, id) : brief(db, id)),
  nest: (child: ChatRef, parent: ChatRef) => withLibrary(db => saveNestedLink(db, child, parent)),
  unnest: (child: ChatRef) => withLibrary(db => removeNestedLink(db, child.ref, child.nativeId)),
  watch(changed: () => void) {
    const path = join(libraryFolder(), 'library.sqlite3')
    watchFile(path, { persistent: false, interval: 1800 }, changed)
    return () => unwatchFile(path, changed)
  }
}
