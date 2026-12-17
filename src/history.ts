import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { open, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { env } from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { adoptedSession, selector } from './open-chat'
import { appData, call, type Rpc } from './runtime'
import { claudeMarks as claudeCronMarks, codexHome, RANK, readMarks, type Marks } from './schedules'
import type { History, Schedule } from './model'

export type Catalog = { sessions: History[]; partial?: boolean; scheduledChats?: Record<string, Schedule>
  /** Agents Orca can start a chat with (`agentSession.agents`), and the settings Orca's new-agent menu reads. */
  chatAgents?: string[]; launchSettings?: LaunchSettings }
export interface LaunchSettings { defaultTuiAgent?: string | null; disabledTuiAgents?: string[]; agentDefaultSurface?: string; nativeChatProviders?: Record<string, boolean> }

/** Runs `work` over `items` with at most `limit` in flight, keeping their order. */
async function pooled<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const lane = async () => { while (next < items.length) { const i = next++; results[i] = await work(items[i]) } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
  return results
}

/** The tab Orca shows in one workspace (`session.tabs.list`): the tab marked `isActive`, else the one `activeTabId` or the
 * active group's `activeTabId` names. A terminal row names its pane as `<parentTabId>:<leafId>`, the key agent statuses use. */
export interface ActiveTab { type: string; id: string; sessionId?: string; agent?: string; paneKey?: string }
export function activeTabOf(result: any): ActiveTab | null {
  const tabs: any[] = Array.isArray(result?.tabs) ? result.tabs : []
  const group = Array.isArray(result?.tabGroups) ? result.tabGroups.find((g: any) => g?.id === result.activeGroupId) : undefined
  const id = typeof result?.activeTabId === 'string' ? result.activeTabId : typeof group?.activeTabId === 'string' ? group.activeTabId : undefined
  const tab = tabs.find(t => t?.isActive === true) || (id ? tabs.find(t => t?.id === id) : undefined)
  if (!tab) {
    // Orca names an agent chat's tab `agent-session:<Orca session ID>`.
    const session = id?.startsWith('agent-session:') ? id.slice('agent-session:'.length) : ''
    return session ? { type: 'agent-session', id: id!, sessionId: session } : null
  }
  const active: ActiveTab = { type: String(tab.type || ''), id: String(tab.id || '') }
  if (tab.type === 'agent-session') {
    const session = typeof tab.sessionId === 'string' ? tab.sessionId : active.id.startsWith('agent-session:') ? active.id.slice(14) : ''
    if (session) active.sessionId = session
    if (typeof tab.agent === 'string') active.agent = tab.agent
  } else if (tab.type === 'terminal' && typeof tab.parentTabId === 'string' && typeof tab.leafId === 'string') {
    active.paneKey = `${tab.parentTabId}:${tab.leafId}`
  }
  return active
}

/** The tab Orca shows in one workspace, from a single `session.tabs.list` call. Rejects when Orca does not answer. */
export async function readActiveTab(workspace: string, rpc: Rpc = call): Promise<ActiveTab | null> {
  return activeTabOf(await rpc('session.tabs.list', { worktree: selector(workspace) }, { timeout: 5000 }))
}

const millis = (timestamp?: string | null) => {
  const time = timestamp ? Date.parse(timestamp) : NaN
  return Number.isNaN(time) ? 0 : time
}

/**
 * What Claude Desktop records about its Claude Code sessions, by CLI session ID: which are archived (the newest desktop
 * record wins) and which were spawned from another session, as its sidebar nests them. A spawned session whose
 * `lineageDetached` is set has left its parent and is not nested.
 */
export async function claudeDesktop(folder = join(appData('Claude'), 'claude-code-sessions')): Promise<{ archived: Set<string>; parents: Map<string, string> }> {
  const list = (path: string) => readdir(path, { withFileTypes: true }).catch(() => [])
  const files: string[] = []
  for (const account of await list(folder)) {
    if (!account.isDirectory()) continue
    for (const org of await list(join(folder, account.name))) {
      if (!org.isDirectory()) continue
      for (const file of await list(join(folder, account.name, org.name))) {
        if (file.name.endsWith('.json')) files.push(join(folder, account.name, org.name, file.name))
      }
    }
  }
  const latest = new Map<string, [number, boolean]>()
  const records = (await pooled(files, 16, path => readFile(path, 'utf8').then(JSON.parse).catch(() => undefined))).filter(r => r && typeof r === 'object')
  const cliOf = new Map<string, string>()
  for (const record of records) {
    const session = record.cliSessionId, when = record.lastActivityAt || 0
    if (typeof record.sessionId === 'string' && session) cliOf.set(record.sessionId, session)
    if (session && when >= (latest.get(session)?.[0] ?? -1)) latest.set(session, [when, !!record.isArchived])
  }
  const parents = new Map<string, string>()
  for (const record of records) {
    const parent = cliOf.get(record.spawnedFrom?.sessionId)
    if (record.cliSessionId && parent && parent !== record.cliSessionId && !record.lineageDetached) parents.set(record.cliSessionId, parent)
  }
  return { archived: new Set([...latest].filter(([, [, archived]]) => archived).map(([session]) => session)), parents }
}

/** Claude Code sessions archived in Claude Desktop, and spawned-session parents, by CLI session ID. */

/**
 * Codex desktop's global state: `settings(scope, key, value)` in `.codex-global-state.sqlite`, values JSON. Codex moved
 * its state there from `.codex-global-state.json`, which it stopped writing in Nov 2026. Always opened read-only: Threadex
 * never writes Codex data. Returns the global-scope values of `keys`; `undefined` when the database is absent or
 * unreadable; keys it lacks are left out.
 */
export function codexSettings(keys: string[], home = codexHome()): Record<string, unknown> | undefined {
  const path = join(home, '.codex-global-state.sqlite')
  if (!existsSync(path)) return undefined
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true, timeout: 1000 })
    const global: Record<string, unknown> = {}
    const marks = keys.map(() => '?').join(',')
    for (const row of db.prepare(`SELECT key, value FROM settings WHERE scope = 'global' AND key IN (${marks})`).all(...keys) as { key: string; value: string }[]) {
      try { global[row.key] = JSON.parse(row.value) } catch { /* a value Codex is rewriting */ }
    }
    return global
  } catch {
    return undefined
  } finally {
    db?.close()
  }
}

const isSqliteLock = (e: any) => e?.errcode === 5 || e?.errcode === 6 || /busy|locked/i.test(String(e?.message || ''))

/**
 * Codex threads Codex itself hides, by thread ID: archived ones, and non-interactive `codex exec` runs (Codex Desktop
 * lists only the cli, vscode, atlas and chatgpt sources). From `threads` in `state_5.sqlite`, opened read-only. Subagent
 * sources (JSON objects) are skipped; Orca never lists them. Empty sets when the database is absent or drifted;
 * SQLITE_BUSY rethrows so background refresh fails closed instead of flooding archived/exec rows.
 */
export function codexThreadFlags(home = codexHome()): { archived: Set<string>; exec: Set<string> } {
  const archived = new Set<string>(), exec = new Set<string>()
  const path = join(home, 'state_5.sqlite')
  if (!existsSync(path)) return { archived, exec }
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true, timeout: 1000 })
    const columns = new Set((db.prepare('PRAGMA table_info(threads)').all() as { name: string }[]).map(c => c.name))
    if (!['id', 'source', 'archived'].every(c => columns.has(c))) return { archived, exec }
    for (const r of db.prepare("SELECT id, source, archived FROM threads WHERE (archived = 1 OR source = 'exec') AND (source IS NULL OR source NOT LIKE '{%')").all() as { id: unknown; source: unknown; archived: unknown }[]) {
      if (typeof r.id !== 'string') continue
      if (Number(r.archived) === 1) archived.add(r.id)
      if (r.source === 'exec') exec.add(r.id)
    }
  } catch (e) { if (isSqliteLock(e)) throw e } finally { db?.close() }
  return { archived, exec }
}

/**
 * Orca orchestration worker sessions, mapped from each worker's Orca session ID to its coordinator's Orca session ID.
 * Read from `dispatch_contexts` in Orca's `orchestration.db`, opened read-only. Threadex shows a worker while it is
 * working and leaves finished workers out of the sidebar once done. Empty when absent or drifted; SQLITE_BUSY rethrows
 * so background refresh fails closed instead of flooding finished worker rows.
 */
export function orchestrationWorkers(path = join(env.ORCA_USER_DATA_PATH || appData('orca'), 'orchestration.db')): Map<string, string | null> {
  const workers = new Map<string, string | null>()
  if (!existsSync(path)) return workers
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true, timeout: 1000 })
    const columns = new Set((db.prepare('PRAGMA table_info(dispatch_contexts)').all() as { name: string }[]).map(c => c.name))
    if (!columns.has('assignee_orca_session_id') || !columns.has('creator_orca_session_id')) return workers
    for (const r of db.prepare('SELECT assignee_orca_session_id, creator_orca_session_id FROM dispatch_contexts WHERE assignee_orca_session_id IS NOT NULL ORDER BY rowid ASC').all() as { assignee_orca_session_id: unknown; creator_orca_session_id: unknown }[]) {
      if (typeof r.assignee_orca_session_id !== 'string' || !r.assignee_orca_session_id) continue
      const creator = typeof r.creator_orca_session_id === 'string' && r.creator_orca_session_id ? r.creator_orca_session_id : null
      workers.set(r.assignee_orca_session_id, creator)
    }
  } catch (e) { if (isSqliteLock(e)) throw e } finally { db?.close() }
  return workers
}

/** Codex desktop's project name for each thread it filed under a project, by Codex session ID. */
interface CodexProject { name: string; roots: string[] }
export async function codexProjects(home = codexHome()): Promise<Record<string, CodexProject>> {
  const data: any = codexSettings(['thread-project-assignments', 'local-projects'], home)
  const result: Record<string, CodexProject> = {}
  for (const [thread, entry] of Object.entries<any>(data?.['thread-project-assignments'] || {})) {
    if (!entry || entry.projectKind && entry.projectKind !== 'local') continue
    const project = data?.['local-projects']?.[entry.projectId]
    if (typeof project?.name === 'string') result[thread] = { name: project.name,
      roots: Array.isArray(project.rootPaths) ? project.rootPaths.filter((p: unknown) => typeof p === 'string' && p.startsWith('/')) : [] }
  }
  return result
}

/** The folder a Codex conversation started in. Resuming it elsewhere moves Orca's reported folder, not this. */
export async function startFolder(path: string): Promise<string | undefined> {
  let file
  try {
    file = await open(path, 'r')
    const chunks: Buffer[] = []
    const chunk = Buffer.alloc(65536)
    for (;;) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null)
      const end = chunk.subarray(0, bytesRead).indexOf(10)
      chunks.push(Buffer.from(chunk.subarray(0, end >= 0 ? end : bytesRead)))
      if (end >= 0 || !bytesRead) break
    }
    const first = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const cwd = first?.type === 'session_meta' ? first.payload?.cwd : undefined
    return typeof cwd === 'string' && cwd ? cwd : undefined
  } catch {
    return undefined
  } finally {
    await file?.close()
  }
}

/**
 * The folder an Antigravity conversation was started in. Orca reports none for these sessions, but Antigravity keeps the
 * workspace in each conversation's metadata (`conversations/<id>.db`, `trajectory_metadata_blob`). Opened read-only.
 */
export function antigravityFolder(transcript: string, home = homedir()): string | undefined {
  // .../brain/<id>/.system_generated/logs/transcript_full.jsonl
  const id = basename(dirname(dirname(dirname(transcript))))
  const database = join(home, '.gemini', 'antigravity', 'conversations', id + '.db')
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(database, { readOnly: true, timeout: 1000 })
    const row = db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get() as { data?: Uint8Array } | undefined
    const uri = row?.data && /file:\/\/\/[\x21-\x7e]+/.exec(Buffer.from(row.data).toString('latin1'))?.[0]
    return uri ? fileURLToPath(uri) : undefined
  } catch {
    return undefined
  } finally {
    db?.close()
  }
}

/**
 * What Antigravity records about its conversations in `annotations/<id>.pbtxt` under each Antigravity home, by
 * conversation ID: the title it gives them ("Software Release Status And Plan"; Orca titles these sessions with their
 * first message instead), and whether they are archived. The pbtxt comes multi-line (`archived:true` on its own line) or
 * single-line (`title:"…" archived:true  archival_status_timestamp:{…}`); unarchiving removes the field.
 */
export async function antigravityAnnotations(home = homedir()): Promise<{ titles: Map<string, string>; archived: Set<string> }> {
  const titles = new Map<string, string>(), archived = new Set<string>()
  for (const root of ['antigravity', 'antigravity-cli', 'antigravity-ide']) {
    const folder = join(home, '.gemini', root, 'annotations')
    const names = (await readdir(folder).catch(() => [] as string[])).filter(name => name.endsWith('.pbtxt'))
    const texts = await pooled(names, 16, name => readFile(join(folder, name), 'utf8').catch(() => ''))
    names.forEach((name, i) => {
      const id = name.slice(0, -6)
      const title = pbtxtString(/^title:\s*"((?:[^"\\]|\\.)*)"/m.exec(texts[i])?.[1])
      if (title && !titles.has(id)) titles.set(id, title)
      // A title can quote the words, so look past quoted strings (text format allows either quote).
      if (/(^|\s)archived:\s*true\b/.test(texts[i].replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""'))) archived.add(id)
    })
  }
  return { titles, archived }
}

/** A protobuf text-format string: escapes and octal UTF-8 bytes. */
function pbtxtString(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const bytes: number[] = []
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, "'": 39, '\\': 92 }
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== '\\') { bytes.push(...Buffer.from(raw[i], 'utf8')); continue }
    const octal = /^[0-7]{1,3}/.exec(raw.slice(i + 1))?.[0]
    if (octal) { bytes.push(parseInt(octal, 8)); i += octal.length; continue }
    const hex = /^x([0-9a-fA-F]{1,2})/.exec(raw.slice(i + 1))
    if (hex) { bytes.push(parseInt(hex[1], 16)); i += hex[0].length; continue }
    bytes.push(simple[raw[i + 1]] ?? raw.charCodeAt(i + 1)); i++
  }
  return Buffer.from(bytes).toString('utf8').trim() || undefined
}

/**
 * Whether a Claude Code transcript head (its first lines) records a non-interactive `claude -p` run: a `derived-from`
 * line naming a session it was started from by `subprocess` (an agent's shell ran it), or `sdk-cli` as the first
 * recorded `entrypoint`. Only the first entrypoint counts: a Desktop chat later resumed with `claude -p` stays a chat.
 * `via: "launch"` is Claude Desktop's own spawn and stays a chat too. Child processes inherit the parent's
 * `CLAUDE_CODE_ENTRYPOINT`, so older `-p` runs started by an agent look interactive and are not caught.
 */
export function isClaudeNonInteractiveHead(text: string): boolean {
  return claudeHead(text).print
}
/** The head's verdict, and whether it is final: a lineage or an entrypoint was seen, or the 40-line head is full. A
 *  transcript Orca lists while its first turn is being written may not hold either yet. */
function claudeHead(text: string): { print: boolean; decided: boolean } {
  let entrypoint: string | undefined
  const lines = text.split('\n').slice(0, 40)
  for (const line of lines) {
    if (!line.trim()) continue
    let entry: any
    try { entry = JSON.parse(line) } catch { continue }
    if (!entry || typeof entry !== 'object') continue
    if (entry.type === 'derived-from' && Array.isArray(entry.sessions) && entry.sessions.some((s: any) => s?.via === 'subprocess')) return { print: true, decided: true }
    if (entrypoint === undefined && typeof entry.entrypoint === 'string') entrypoint = entry.entrypoint
  }
  return { print: entrypoint === 'sdk-cli', decided: entrypoint !== undefined || lines.length >= 40 }
}

const HEAD_BYTES = 65536
// Transcripts only grow at the end, so a decided head's verdict never changes.
const claudeVerdicts = new Map<string, boolean>()

/** The Claude transcripts among `paths` that record a non-interactive `claude -p` run. Reads at most 64 KB of each. */
export async function claudeNonInteractive(paths: string[]): Promise<Set<string>> {
  const unknown = [...new Set(paths)].filter(path => !claudeVerdicts.has(path))
  await pooled(unknown, 16, async path => {
    let file
    try {
      file = await open(path, 'r')
      const chunk = Buffer.alloc(HEAD_BYTES)
      const { bytesRead } = await file.read(chunk, 0, HEAD_BYTES, 0)
      const head = claudeHead(chunk.subarray(0, bytesRead).toString('utf8'))
      // A head still being written is decided again on a later refresh.
      if (head.decided || bytesRead === HEAD_BYTES) claudeVerdicts.set(path, head.print)
    } catch { /* unreadable now: decide on a later refresh */ } finally { await file?.close() }
  })
  return new Set(paths.filter(path => claudeVerdicts.get(path)))
}

export interface Extras { codexMarks?: Marks; nativeMarks?: Marks
  /** Claude session IDs whose running process holds a CronCreate job. */
  claudeMarks?: Marks; archivedClaude?: Set<string>; claudeParents?: Map<string, string>; codexProjectNames?: Record<string, CodexProject>; startFolders?: Map<string, string>; antigravityTitles?: Map<string, string>
  /** Codex thread IDs archived in Codex, and those of `codex exec` runs. */
  codexArchived?: Set<string>; codexExec?: Set<string>
  /** Antigravity conversation IDs archived in Antigravity. */
  antigravityArchived?: Set<string>
  /** Claude transcript paths that record a `claude -p` run. */
  claudeNonInteractive?: Set<string> }

/** The rows of `aiVault.listSessions` worth reading a Codex start folder for. */
const needsStartFolder = (row: any) => row.agent === 'codex' && row.structuredSession?.workspaceId && String(row.filePath || '').endsWith('.jsonl')
/** Antigravity transcripts for which Orca reports no folder. */
const needsAntigravityFolder = (row: any) => row.agent === 'antigravity' && !row.cwd && /[\\/]brain[\\/][^\\/]+[\\/]\.system_generated[\\/]/.test(String(row.filePath || ''))
const isLocal = (row: any) => !row.executionHostId || row.executionHostId === 'local'
/** Claude transcripts worth checking for a `claude -p` run: a chat Orca holds is never one. */
const needsClaudeHead = (row: any) => isLocal(row) && row.agent === 'claude' && !row.structuredSession?.sessionId && String(row.filePath || '').endsWith('.jsonl')

/** Sidebar records from Orca's Agent Session History listing and the read-only extras. */
export function project(result: any, extras: Extras = {}): Catalog {
  if (result.cancelled) throw new Error('Orca cancelled its session history scan.')
  const records = new Map<string, History>()
  const { codexMarks = {}, nativeMarks = {}, claudeMarks = {}, archivedClaude = new Set(), claudeParents = new Map<string, string>(), codexProjectNames = {}, startFolders = new Map(), antigravityTitles: agyTitles = new Map<string, string>(),
    codexArchived = new Set<string>(), codexExec = new Set<string>(), antigravityArchived: agyArchived = new Set<string>(), claudeNonInteractive: claudePrint = new Set<string>() } = extras
  const scheduledChats: Marks = { ...nativeMarks }
  for (const row of result.sessions) {
    const identity: string = row.id
    // Resuming or switching accounts rewrites transcript files, so their file time moves without any new
    // message. The newest previewed message is the conversation's real last activity.
    const said = (row.previewMessages || []).filter((m: any) => m.timestamp).map((m: any) => millis(m.timestamp))
    const updated = said.length ? Math.max(...said) : millis(row.updatedAt || row.modifiedAt || row.createdAt)
    const local = !row.executionHostId || row.executionHostId === 'local'
    const scopedId = JSON.stringify([row.executionHostId || 'local', identity])
    if (records.has(scopedId) && updated <= records.get(scopedId)!.updatedAt) continue
    const owner = row.structuredSession || {}
    const record: History = { sessionId: row.sessionId, historyId: identity, sourceKey: createHash('sha256').update(identity).digest('hex'),
      agent: row.agent, title: (local && row.agent === 'antigravity' && agyTitles.get(row.sessionId)) || row.title || row.agent, hostId: row.executionHostId || 'local', updatedAt: updated,
      cwd: row.cwd ?? null, cwdAliases: row.cwdAliases || [], filePath: row.filePath ?? null, codexHome: row.codexHome ?? null,
      workspaceId: owner.workspaceId ?? null, nativeId: owner.sessionId ?? null,
      createdAt: millis(row.createdAt) || updated, adoptId: adoptedSession(identity) }
    records.set(scopedId, record)
    // Orca refuses to resume a transcript without a single turn (isAiVaultSessionResumableContent).
    if (!row.messageCount && !(row.previewMessages || []).some((m: any) => m.role === 'user' || m.role === 'assistant')) record.empty = true
    const started = local && (needsStartFolder(row) || needsAntigravityFolder(row)) && startFolders.get(row.filePath)
    if (started) record.startCwd = started
    const assignment = local && row.agent === 'codex' && codexProjectNames[row.sessionId]
    if (assignment) {
      record.codexProject = assignment.name
      const path = record.startCwd || record.cwd || ''
      const roots = assignment.roots.filter(p => path === p || path.startsWith(p + '/')).sort((a, b) => b.length - a.length)
      record.codexRoot = roots[0] || (assignment.roots.length === 1 ? assignment.roots[0] : undefined)
      if (record.codexRoot && path) {
        const base = join(codexHome(), 'worktrees')
        const [slot, repo] = relative(base, path).split(sep)
        if (slot && slot !== '..' && repo) record.codexCheckout = join(base, slot, repo)
      }
    }
    if (local && row.agent === 'claude' && archivedClaude.has(row.sessionId)) record.archived = true
    if (local && row.agent === 'claude' && claudeParents.has(row.sessionId)) record.parentSession = claudeParents.get(row.sessionId)
    // Codex archives by thread, so every rollout and the journal row of a chat Orca holds follow it.
    if (local && row.agent === 'codex' && codexArchived.has(row.sessionId)) record.archived = true
    if (local && row.agent === 'antigravity' && agyArchived.has(row.sessionId)) record.archived = true
    // Runs Codex Desktop and Claude hide as non-interactive. A conversation an Orca chat holds is never noise.
    if (local && !owner.sessionId && (row.agent === 'codex' && codexExec.has(row.sessionId) ||
      row.agent === 'claude' && claudePrint.has(row.filePath))) record.nonInteractive = true
    if (record.hostId === 'local') {
      let schedule: Schedule | undefined = nativeMarks[owner.sessionId]
      if (row.agent === 'codex') {
        const codexSchedule = codexMarks[row.sessionId]
        if (codexSchedule && RANK[codexSchedule] > (schedule ? RANK[schedule] : -1)) schedule = codexSchedule
      }
      const cron = row.agent === 'claude' ? claudeMarks[row.sessionId] : undefined
      if (cron && RANK[cron] > (schedule ? RANK[schedule] : -1)) schedule = cron
      if (schedule) record.schedule = schedule
      if (cron && owner.sessionId && RANK[cron] > (scheduledChats[owner.sessionId] ? RANK[scheduledChats[owner.sessionId]] : -1)) scheduledChats[owner.sessionId] = cron
    }
  }
  return { sessions: [...records.values()], partial: filled(result.issues), scheduledChats }
}

/** Whether Orca reported anything: empty lists and objects count as nothing. */
const filled = (value: unknown) => Array.isArray(value) ? value.length > 0
  : value && typeof value === 'object' ? Object.keys(value).length > 0 : !!value

const LAUNCH_SETTINGS = ['defaultTuiAgent', 'disabledTuiAgents', 'agentDefaultSurface', 'nativeChatProviders'] as const

/** What the + picker needs to build Orca's own new-agent menu: the agents Orca can start a chat with and the
 * launch settings that menu reads (buildNewTabAgentMenuRows in Orca's agent-launch-picker-rows.ts). */
export async function chatAgents(rpc: Rpc = call): Promise<Pick<Catalog, 'chatAgents' | 'launchSettings'>> {
  const result: Pick<Catalog, 'chatAgents' | 'launchSettings'> = {}
  try {
    result.chatAgents = ((await rpc('agentSession.agents', {})).agents || []).map((row: any) => row.agent)
    const reply = await rpc('settings.get', {})
    const settings = reply.settings ?? reply
    const launch: Record<string, unknown> = {}
    for (const key of LAUNCH_SETTINGS) if (settings[key] != null) launch[key] = settings[key]
    result.launchSettings = launch as LaunchSettings
  } catch { /* an older Orca without these methods */ }
  return result
}

/** The full Agent Session History listing with schedules, archive flags, non-interactive runs and Codex project names. */
export async function readCatalog(force: boolean, includeSchedules: boolean, rpc: Rpc = call): Promise<Catalog> {
  try {
    const [listing, marks, desktop, names, annotations] = await Promise.all([
      rpc('aiVault.listSessions', { unlimited: true, includeAntigravityIdeSessions: true, force }),
      includeSchedules ? readMarks(rpc) : undefined, claudeDesktop(), codexProjects(), antigravityAnnotations()])
    const localRows: any[] = listing.sessions.filter(isLocal)
    const paths: string[] = [...new Set<string>(localRows.filter((row: any) => needsStartFolder(row) || needsAntigravityFolder(row)).map((row: any) => row.filePath))]
    // Codex rows from another CODEX_HOME carry it; read each home's thread flags once.
    const homes = [...new Set([codexHome(), ...localRows.filter(row => row.agent === 'codex' && typeof row.codexHome === 'string' && row.codexHome).map(row => row.codexHome as string)])]
    const [folders, claudePrint] = await Promise.all([
      pooled(paths, 16, async path => path.endsWith('.jsonl') && !path.includes('.system_generated') ? startFolder(path) : antigravityFolder(path)),
      claudeNonInteractive(localRows.filter(needsClaudeHead).map(row => row.filePath))])
    const startFolders = new Map(paths.flatMap((path, i) => folders[i] ? [[path, folders[i]!] as const] : []))
    const codexArchived = new Set<string>(), codexExec = new Set<string>()
    for (const home of homes) {
      const flags = codexThreadFlags(home)
      for (const id of flags.archived) codexArchived.add(id)
      for (const id of flags.exec) codexExec.add(id)
    }
    // Claude's CronCreate jobs live only in a running process, so only running sessions' transcripts are read.
    const cron = claudeCronMarks(localRows.filter((row: any) => row.agent === 'claude' && row.filePath))
    return project(listing, { codexMarks: marks?.codex, nativeMarks: marks?.native, claudeMarks: cron, archivedClaude: desktop.archived, claudeParents: desktop.parents,
      codexProjectNames: names, startFolders, antigravityTitles: annotations.titles, antigravityArchived: annotations.archived,
      codexArchived, codexExec, claudeNonInteractive: claudePrint })
  } catch {
    throw new Error('Orca’s full session history could not be read.')
  }
}

/**
 * Orca keeps each Antigravity chat's conversations under agy-sessions/<first 32 hex of sha256(chat ID)>/brain/, but
 * lists only the current one as the chat's. Earlier conversations, and any it lists without an owner, are given back
 * to the chat among `chats` (Orca session IDs Threadex knows: open tabs, links, pins, live panes) whose folder holds them.
 */
export function claimAntigravityTranscripts(sessions: History[], chats: Iterable<string | null | undefined>): History[] {
  const folders = new Map<string, string>()
  const known = (id?: string | null) => { if (id) folders.set(createHash('sha256').update(id).digest('hex').slice(0, 32), id) }
  for (const id of chats) known(id)
  for (const h of sessions) if (h.agent === 'antigravity') known(h.nativeId)
  return sessions.map(h => {
    if (h.nativeId || h.agent !== 'antigravity' || (h.hostId || 'local') !== 'local') return h
    const folder = /[\\/]agy-sessions[\\/]([0-9a-f]{32})[\\/]brain[\\/]/.exec(h.filePath || '')
    const owner = folder && folders.get(folder[1])
    return owner ? { ...h, nativeId: owner } : h
  })
}
