import { createHash } from 'node:crypto'
import { open, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { adoptedSession, selector } from './open-chat'
import { appData, call, type Rpc } from './runtime'
import { codexHome, RANK, readMarks, type Marks } from './schedules'
import type { History, NativeTab, Schedule } from './model'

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

/** The agent-session tabs open in each workspace, read through Orca's runtime. */
export async function readOpenTabs(workspaces: string[], rpc: Rpc = call): Promise<{ tabs: NativeTab[]; partial: boolean }> {
  const results = await pooled(workspaces, 4, async workspace => {
    try {
      const result = await rpc('session.tabs.list', { worktree: selector(workspace) }, { timeout: 30000 })
      const tabs: NativeTab[] = []
      for (const t of result.tabs) {
        if (t.type !== 'agent-session') continue
        const status = t.chatStatus || {}
        if (typeof t.sessionId !== 'string' || typeof t.agent !== 'string') throw new Error('Unexpected tab')
        const tab: NativeTab = { workspace, sessionId: t.sessionId, agent: t.agent, title: t.title || t.agent,
          state: status.state || 'open', updatedAt: status.updatedAt || 0 }
        let outcome = status.mainAgent?.outcome
        if (status.interrupted && (!outcome || outcome === 'success')) outcome = 'interruption'
        if (outcome) tab.outcome = outcome
        tabs.push(tab)
      }
      return tabs
    } catch {
      return undefined
    }
  })
  return { tabs: results.flatMap(r => r ?? []), partial: results.includes(undefined) }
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

/** Claude Code sessions archived in Claude Desktop, by CLI session ID. */
export const claudeArchived = async (folder?: string) => (await claudeDesktop(folder)).archived

/** Codex desktop's project name for each thread it filed under a project, by Codex session ID. */
export async function codexProjects(state = join(codexHome(), '.codex-global-state.json')): Promise<Record<string, string>> {
  let data: any
  try { data = JSON.parse(await readFile(state, 'utf8')) } catch { return {} }
  const names: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries<any>(data?.['local-projects'] || {})) names[key] = value?.name
  const result: Record<string, string> = {}
  for (const [thread, entry] of Object.entries<any>(data?.['thread-project-assignments'] || {})) {
    const name = entry && typeof entry === 'object' && names[entry.projectId]
    if (name) result[thread] = name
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
 * The titles Antigravity gives its conversations ("Software Release Status And Plan"), by conversation ID. Orca titles
 * these sessions with their first message instead. Read from `annotations/<id>.pbtxt` under each Antigravity home.
 */
export async function antigravityTitles(home = homedir()): Promise<Map<string, string>> {
  const titles = new Map<string, string>()
  for (const root of ['antigravity', 'antigravity-cli', 'antigravity-ide']) {
    const folder = join(home, '.gemini', root, 'annotations')
    const names = (await readdir(folder).catch(() => [] as string[])).filter(name => name.endsWith('.pbtxt'))
    const texts = await pooled(names, 16, name => readFile(join(folder, name), 'utf8').catch(() => ''))
    names.forEach((name, i) => {
      const title = pbtxtString(/^title:\s*"((?:[^"\\]|\\.)*)"/m.exec(texts[i])?.[1])
      if (title && !titles.has(name.slice(0, -6))) titles.set(name.slice(0, -6), title)
    })
  }
  return titles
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

export interface Extras { codexMarks?: Marks; nativeMarks?: Marks; archivedClaude?: Set<string>; claudeParents?: Map<string, string>; codexProjectNames?: Record<string, string>; startFolders?: Map<string, string>; antigravityTitles?: Map<string, string> }

/** The rows of `aiVault.listSessions` worth reading a Codex start folder for. */
const needsStartFolder = (row: any) => row.agent === 'codex' && row.structuredSession?.workspaceId && String(row.filePath || '').endsWith('.jsonl')
/** Antigravity transcripts for which Orca reports no folder. */
const needsAntigravityFolder = (row: any) => row.agent === 'antigravity' && !row.cwd && /[\\/]brain[\\/][^\\/]+[\\/]\.system_generated[\\/]/.test(String(row.filePath || ''))

/** Sidebar records from Orca's Agent Session History listing and the read-only extras. */
export function project(result: any, extras: Extras = {}): Catalog {
  if (result.cancelled) throw new Error('Orca cancelled its session history scan.')
  const records = new Map<string, History>()
  const { codexMarks = {}, nativeMarks = {}, archivedClaude = new Set(), claudeParents = new Map<string, string>(), codexProjectNames = {}, startFolders = new Map(), antigravityTitles: agyTitles = new Map<string, string>() } = extras
  for (const row of result.sessions) {
    const identity: string = row.id
    // Resuming or switching accounts rewrites transcript files, so their file time moves without any new
    // message. The newest previewed message is the conversation's real last activity.
    const said = (row.previewMessages || []).filter((m: any) => m.timestamp).map((m: any) => millis(m.timestamp))
    const updated = said.length ? Math.max(...said) : millis(row.updatedAt || row.modifiedAt || row.createdAt)
    if (records.has(identity) && updated <= records.get(identity)!.updatedAt) continue
    const owner = row.structuredSession || {}
    const record: History = { sessionId: row.sessionId, historyId: identity, sourceKey: createHash('sha256').update(identity).digest('hex'),
      agent: row.agent, title: (row.agent === 'antigravity' && agyTitles.get(row.sessionId)) || row.title || row.agent, hostId: row.executionHostId || 'local', updatedAt: updated,
      cwd: row.cwd ?? null, cwdAliases: row.cwdAliases || [], filePath: row.filePath ?? null, codexHome: row.codexHome ?? null,
      workspaceId: owner.workspaceId ?? null, nativeId: owner.sessionId ?? null,
      createdAt: millis(row.createdAt) || updated, adoptId: adoptedSession(identity) }
    records.set(identity, record)
    // Orca refuses to resume a transcript without a single turn (isAiVaultSessionResumableContent).
    if (!row.messageCount && !(row.previewMessages || []).some((m: any) => m.role === 'user' || m.role === 'assistant')) record.empty = true
    const started = (needsStartFolder(row) || needsAntigravityFolder(row)) && startFolders.get(row.filePath)
    if (started) record.startCwd = started
    if (row.agent === 'codex' && codexProjectNames[row.sessionId]) record.codexProject = codexProjectNames[row.sessionId]
    if (row.agent === 'claude' && archivedClaude.has(row.sessionId)) record.archived = true
    if (row.agent === 'claude' && claudeParents.has(row.sessionId)) record.parentSession = claudeParents.get(row.sessionId)
    if (record.hostId === 'local') {
      let schedule: Schedule | undefined = nativeMarks[owner.sessionId]
      if (row.agent === 'codex') {
        const codexSchedule = codexMarks[row.sessionId]
        if (codexSchedule && RANK[codexSchedule] > (schedule ? RANK[schedule] : -1)) schedule = codexSchedule
      }
      if (schedule) record.schedule = schedule
    }
  }
  return { sessions: [...records.values()], partial: filled(result.issues), scheduledChats: nativeMarks }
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

/** The full Agent Session History listing with schedules, archive flags and Codex project names. */
export async function readCatalog(force: boolean, includeSchedules: boolean, rpc: Rpc = call): Promise<Catalog> {
  try {
    const [listing, marks, desktop, names, agents, agyTitles] = await Promise.all([
      rpc('aiVault.listSessions', { unlimited: true, includeAntigravityIdeSessions: true, force }),
      includeSchedules ? readMarks(rpc) : undefined, claudeDesktop(), codexProjects(), chatAgents(rpc), antigravityTitles()])
    const paths: string[] = [...new Set<string>(listing.sessions.filter((row: any) => needsStartFolder(row) || needsAntigravityFolder(row)).map((row: any) => row.filePath))]
    const folders = await pooled(paths, 16, async path => path.endsWith('.jsonl') && !path.includes('.system_generated') ? startFolder(path) : antigravityFolder(path))
    const startFolders = new Map(paths.flatMap((path, i) => folders[i] ? [[path, folders[i]!] as const] : []))
    return { ...project(listing, { codexMarks: marks?.codex, nativeMarks: marks?.native, archivedClaude: desktop.archived, claudeParents: desktop.parents, codexProjectNames: names, startFolders, antigravityTitles: agyTitles }), ...agents }
  } catch {
    throw new Error('Orca’s full session history could not be read.')
  }
}
