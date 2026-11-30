import type { Link, Prefs } from './library'
export interface Project { id: string; name: string; path: string; hostId: string | null; hidden?: boolean }
export interface Workspace { id: string; projectId?: string | null; path: string; hostId: string | null; kind: string; name?: string }
export interface NativeTab { workspace: string; sessionId: string; agent: string; title: string; state: string; updatedAt?: number; outcome?: string }
export type Schedule = 'attached' | 'paused' | 'run'
export interface LiveWorkspace {
  displayName?: string; parentWorktreeId?: string | null; worktreeId: string; repoId: string; hostId: string; path: string; isMainWorktree: boolean
  address: { worktree: string }
  agents: {
    paneKey: string; agentType: string; conversationName?: string; displayName?: string
    taskTitle?: string; state: string; updatedAt?: number; orcaSessionId?: string
    structuredHostOwned?: boolean; sessionId?: string; parentPaneKey?: string | null
    children?: ChildStatus[]; subagents?: ChildStatus[]; mainAgent?: { state?: string; outcome?: string }; interrupted?: boolean
  }[]
}
interface ChildStatus {
  id: string; parentChildWorkId?: string; name?: string; description?: string; agentType?: string
  state: string; observedAt?: number; startedAt?: number
}
export interface ChatRef {
  ref: string; title: string; workspace: string; host: string; agent: string; native: boolean
  nativeId?: string; session?: string
}
export interface History { sessionId: string; workspaceId: string | null; hostId: string; agent: string; title: string; updatedAt: number
  cwd?: string | null; cwdAliases?: string[]; startCwd?: string; nativeId?: string | null; historyId?: string; sourceKey?: string; filePath?: string; codexHome?: string | null; schedule?: Schedule
  createdAt?: number | null; adoptId?: string; archived?: boolean
  /** The Claude session this one was spawned from in Claude Desktop, by CLI session ID. */
  parentSession?: string
  /** The transcript holds no turn yet, so Orca will not resume it. */
  empty?: boolean
  /** The Codex desktop project the thread is filed under; several can share one folder. */
  codexProject?: string }
export interface Thread {
  key: string; title: string; agent: string; state: string; time: number; outcome?: string
  taskPhase?: Link['phase']; historyKey?: string; historyKeys?: string[]; folder?: string; paneRowKey?: string; schedule?: Schedule
  workspace: string; native: boolean; nativeId?: string; parentKey?: string; observed?: boolean; session?: string; sessions?: string[]; historyId?: string; historyIds?: string[]
  created?: number
  /** Archived in the agent's own app (Claude Desktop). A Threadex archive preference overrides it. */
  archived?: boolean
  /** Why Orca cannot open this conversation in Chat. */
  blocked?: string
  /** An Antigravity app transcript: Orca can only continue it in a new CLI conversation that reads it. */
  reference?: true
}
/** `scratch` groups collect conversations recorded in temporary or home folders. */
export interface Group { key: string; name: string; host: string; target: string | null; threads: Thread[]; workspaceNames: Record<string,string>; workspaceParents: Record<string,string>; path?: string; scratch?: boolean }
export interface Snapshot { groups: Group[]; notices: string[]; prefs?: Prefs }
const key = (...parts: string[]) => JSON.stringify(parts)
const onHost = (id: string | null) => id || 'local'
const pathOf = (value: string) => value.replace(/[\\/]+$/, '') || '/'
const within = (path: string, root: string) => path === root || path.startsWith(root === '/' ? '/' : root + '/')
/** Antigravity IDE, 2.0 and Orca chat transcripts that agy cannot resume natively; Orca only continues them in a new CLI
 *  conversation (isAntigravityReferenceSession in antigravity-session-origin.ts). */
export function antigravityReference(filePath = '') {
  const parts = filePath.split(/[\\/]+/).filter(Boolean), brain = parts.lastIndexOf('brain')
  return brain >= 1 && parts[brain - 1] === 'antigravity-acp' ||
    brain >= 2 && parts[brain - 2] === '.gemini' && ['antigravity', 'antigravity-ide'].includes(parts[brain - 1])
}
const temporary = /^(\/private)?\/(tmp|var\/folders)(\/|$)/
const home = /^\/(Users|home)\/[^/]+$/
function folderGroup(host: string, folder: string): Group {
  const scratch = temporary.test(folder) ? 'temporary' : home.test(folder) ? 'home' : !folder ? 'unknown' : ''
  const name = scratch === 'temporary' ? 'Temporary folders' : scratch === 'home' ? 'Home folder'
    : scratch === 'unknown' ? 'Unknown folder' : folder.split(/[\\/]/).pop() || folder
  return { key: key(host, 'history-folder', scratch || folder), name, path: scratch === 'temporary' ? '' : folder, host,
    target: null, threads: [], workspaceNames: {}, workspaceParents: {}, ...(scratch ? { scratch: true } : {}) }
}
const scheduleRank: Record<Schedule, number> = { run: 0, paused: 1, attached: 2 }
export function addSchedule(row: Thread, schedule?: Schedule) {
  if (schedule && (!row.schedule || scheduleRank[schedule] > scheduleRank[row.schedule])) row.schedule = schedule
}
// Orca's turn outcome. A finished turn that failed or stopped is not reported as completed.
function outcomeOf(state: string, outcome?: string, interrupted?: boolean) {
  if (state !== 'done') return {}
  if (interrupted && (!outcome || outcome === 'success')) return { outcome: 'interruption' }
  return outcome ? { outcome } : {}
}

export function reference(t: Thread, host: string): ChatRef {
  const ref = t.nativeId ? key(host, t.workspace, 'chat', t.nativeId) : t.key
  return { ref, title: t.title, agent: t.agent, workspace: t.workspace, host, native: t.native,
    ...(t.nativeId ? { nativeId: t.nativeId } : {}), ...(t.session ? { session: t.session } : {}) }
}

export function groupThreads(projects: Project[], workspaces: Workspace[], live: LiveWorkspace[], history: History[], links: Link[] = [], pinned: ChatRef[] = [], openTabs: NativeTab[] = [], firstSeen: ReadonlyMap<string, number> = new Map(),
  /** Orca's adoption table (orca-assets.ts); without it every agent is offered and Orca decides on click. */
  chatAdopters?: Record<string, string[]>): Group[] {
  const groups = new Map<string, Group>()
  const byWorkspace = new Map<string, Group>()
  const roots = new Map<string, string>()
  const byId = new Map<string, Workspace>()
  const hidden = new Set<string>()
  for (const project of projects) {
    const id = key(onHost(project.hostId), project.id)
    if (project.hidden) hidden.add(id)
    groups.set(id, { key: id, name: project.name, path: project.path, host: onHost(project.hostId), target: null, threads: [], workspaceNames: {}, workspaceParents: {} })
    roots.set(id, pathOf(project.path))
  }
  for (const w of workspaces) {
    const host = onHost(w.hostId)
    const id = key(host, w.projectId || '')
    const group = groups.get(id)
    if (!group) continue
    byWorkspace.set(key(host, w.id), group)
    byId.set(key(host, w.id), w)
    group.workspaceNames[w.id] = w.name || w.path.split('/').pop() || w.id
    if (host === 'local' && pathOf(w.path) === roots.get(id) && !group.target) group.target = w.id
  }
  const rows = new Map<string, Thread>()
  const providerRows = new Map<string, Thread>()
  const nativeRows = new Map<string, Thread>()
  // Orca session IDs are unique per host, so one chat keeps one row across workspace aliases.
  const nativeIds = new Map<string, Thread>()
  const historyAliases = new Map<string, Thread>()
  const historyTimes = new Map<Thread, number>()
  const spawned = new Map<Thread, string>()
  const appendUnique = (list: string[] | undefined, first: string | undefined, next: string) => {
    const items = list ? [...list] : first ? [first] : []
    if (!items.includes(next)) items.push(next)
    return items.length > 1 ? items : undefined
  }
  for (const w of live) {
    const host = onHost(w.hostId)
    const wid = byId.has(key(host, w.worktreeId)) ? w.worktreeId : w.address.worktree
    const group = groups.get(key(host, w.repoId)) || byWorkspace.get(key(host, wid))
    if (!group) continue
    byWorkspace.set(key(host, wid), group)
    if (w.displayName) group.workspaceNames[wid] = w.displayName
    if (w.parentWorktreeId) group.workspaceParents[wid] = w.parentWorktreeId
    if (w.isMainWorktree && pathOf(w.path) === roots.get(group.key)) group.target = wid
    // A native chat is keyed by its Orca session, which outlives the pane that shows it.
    const isNative = (agent: LiveWorkspace['agents'][number]) =>
      !!agent.structuredHostOwned || !!agent.paneKey?.startsWith('structured-agent-session-')
    const paneRows = new Map(w.agents.map(agent => [agent.paneKey, isNative(agent) && agent.orcaSessionId
      ? key(host, wid, 'chat', agent.orcaSessionId) : key(host, wid, agent.paneKey)] as const))
    for (const agent of w.agents) {
      const id = paneRows.get(agent.paneKey)!
      if (!agent.paneKey || rows.has(id)) continue
      const row: Thread = {
        key: id, title: agent.conversationName || agent.displayName || agent.taskTitle || agent.agentType,
        agent: agent.agentType, state: agent.state, time: agent.updatedAt || 0, workspace: wid, ...(w.path ? { folder: w.path } : {}),
        ...outcomeOf(agent.state, agent.mainAgent?.outcome, agent.interrupted),
        native: isNative(agent),
        ...(agent.orcaSessionId && isNative(agent) ? { nativeId: agent.orcaSessionId, paneRowKey: key(host,wid,agent.paneKey) } : {}),
        ...(agent.parentPaneKey ? { parentKey: paneRows.get(agent.parentPaneKey) || key(host, wid, agent.parentPaneKey) } : {})
      }
      group.threads.push(row)
      rows.set(id, row)
      if (row.nativeId) {
        nativeRows.set(key(host, wid, row.nativeId), row)
        if (!nativeIds.has(key(host, row.nativeId))) nativeIds.set(key(host, row.nativeId), row)
      }
      for (const child of agent.children ?? agent.subagents ?? []) {
        const childKey = key(host, wid, agent.paneKey, 'child', child.id)
        if (!child.id || rows.has(childKey)) continue
        const status: Thread = { key: childKey, parentKey: child.parentChildWorkId ?
          key(host, wid, agent.paneKey, 'child', child.parentChildWorkId) : id,
          title: child.name || child.description || child.agentType || 'Subagent',
          agent: child.agentType || row.agent, workspace: wid, time: child.observedAt || child.startedAt || 0,
          state: child.state, native: false, observed: true }
        group.threads.push(status)
        rows.set(childKey, status)
      }
      for (const sid of [agent.sessionId, agent.orcaSessionId]) {
        if (sid) providerRows.set(key(host, wid, row.agent, sid), row)
      }
    }
  }
  // The activity feed has no row for an empty chat until its first turn.
  for (const tab of openTabs) {
    const host = 'local', wid = tab.workspace
    const identity = key(host, wid, tab.sessionId)
    const group = byWorkspace.get(key(host, wid))
    if (!group || nativeRows.has(identity) || nativeIds.has(key(host, tab.sessionId))) continue
    const folder = byId.get(key(host, wid))?.path
    const row: Thread = {key: key(host, wid, 'chat', tab.sessionId), ...(folder ? { folder } : {}),
      native: true, nativeId: tab.sessionId, workspace: wid, agent: tab.agent,
      title: tab.title, state: tab.state, time: tab.updatedAt || 0, ...outcomeOf(tab.state, tab.outcome)}
    group.threads.push(row)
    rows.set(row.key, row)
    nativeRows.set(identity, row)
    nativeIds.set(key(host, tab.sessionId), row)
  }
  // Prefer the most specific registered path. Several workspaces can share a checkout.
  const locations = [
    ...workspaces.flatMap(w => {
      const g = byWorkspace.get(key(onHost(w.hostId), w.id))
      return g && w.path ? [{ group: g, path: pathOf(w.path), workspace: w.id }] : []
    }),
    ...[...groups.values()].filter(g => g.path).map(g => ({ group: g, path: pathOf(g.path!), workspace: '' }))
  ].sort((a, b) => b.path.length - a.path.length ||
    Number(b.workspace === b.group.target) - Number(a.workspace === a.group.target))
  for (const h of history) {
    const host = onHost(h.hostId)
    const paths = (h.startCwd ? [h.startCwd] : [h.cwd, ...(h.cwdAliases || [])]).filter((p): p is string => !!p).map(pathOf)
    const holds = (folder?: string) => !folder || !paths.length || paths.some(p => within(p, pathOf(folder)))
    // A conversation belongs to the workspace of the native chat that holds it while that workspace contains the
    // folder the conversation started in (Orca reports the folder of a Codex conversation's latest resume, so
    // `startCwd` wins). A chat held in an unrelated workspace is listed under its recorded folder; clicking it
    // opens the chat where Orca holds it.
    const owner = h.workspaceId ? byId.get(key(host, h.workspaceId)) : undefined
    const linked = !!owner && holds(owner.path)
    let wid = linked ? owner!.id : ''
    let group = linked ? byWorkspace.get(key(host, wid)) : undefined
    if (!group) {
      const location = locations.find(l => l.group.host === host && paths.some(p => within(p, l.path)))
      group = location?.group
      wid = location?.workspace || group?.target || ''
      // Codex can split one folder into several projects. A named Orca workspace of the same name takes its threads.
      // Scheduled chats that Codex filed nowhere go to a "Recurring …" workspace when the project has one.
      const wanted = h.codexProject?.trim().toLowerCase()
      const matches = (name: string) => wanted ? name.trim().toLowerCase() === wanted : !!h.schedule && /^recurring\b/i.test(name.trim())
      const named = group && Object.entries(group.workspaceNames).find(([id, name]) =>
        matches(name) && holds(byId.get(key(host, id))?.path))
      if (named) wid = named[0]
    }
    if (!group) {
      const fallback = folderGroup(host, paths[0] || '')
      group = groups.get(fallback.key)
      if (!group) groups.set(fallback.key, group = fallback)
    }
    const providerKey = key(host, wid, h.agent, h.sessionId)
    const id = h.sourceKey ? key(host, 'history', h.sourceKey) : providerKey
    const nativeId = h.nativeId || undefined
    // A chat Threadex just opened appears in the tab list before the history scan links it.
    const nativeRow = [nativeId, h.adoptId].map(n => n ? nativeRows.get(key(host, wid, n)) || nativeIds.get(key(host, n)) : undefined)
      .find(row => row)
    const liveRow = nativeRow || providerRows.get(providerKey)
    if (nativeRow && !holds(nativeRow.folder)) {
      for (const g of groups.values()) {
        const at = g.threads.indexOf(nativeRow)
        if (at >= 0 && g !== group) { g.threads.splice(at, 1); group.threads.push(nativeRow) }
      }
      if (paths[0]) nativeRow.folder = paths[0]
    }
    // Orca can record several provider transcripts for one native chat, for example after a resume.
    const hasHistory = !!(liveRow && (liveRow.historyKey || liveRow.historyId || liveRow.session))
    if (liveRow && (!hasHistory || nativeRow)) {
      if (!hasHistory) {
        liveRow.session = h.sessionId
        liveRow.historyKey = id
        if (h.historyId) liveRow.historyId = h.historyId
        historyTimes.set(liveRow, h.updatedAt)
      } else {
        const keys = appendUnique(liveRow.historyKeys, liveRow.historyKey || liveRow.key, id)
        if (keys) liveRow.historyKeys = keys
        if (h.sessionId) {
          const sessions = appendUnique(liveRow.sessions, liveRow.session, h.sessionId)
          if (sessions) liveRow.sessions = sessions
        }
        if (h.historyId) {
          const ids = appendUnique(liveRow.historyIds, liveRow.historyId, h.historyId)
          if (ids) liveRow.historyIds = ids
        }
        if (liveRow.historyKey !== id) historyAliases.set(id, liveRow)
        historyAliases.set(providerKey, liveRow)
        // Resume a chat from its newest transcript while preserving every attached source identity.
        if (h.updatedAt > (historyTimes.get(liveRow) ?? -Infinity)) {
          liveRow.session = h.sessionId
          if (h.historyId) liveRow.historyId = h.historyId
          historyTimes.set(liveRow, h.updatedAt)
        }
      }
      addSchedule(liveRow, h.schedule)
      if (h.archived) liveRow.archived = true
      if (h.createdAt) liveRow.created = Math.min(liveRow.created ?? Infinity, h.createdAt)
      // Opening a chat must not move it up the list. Its transcript's last message decides the time,
      // unless the chat is working now.
      const busy = ['working', 'blocked', 'waiting'].includes(liveRow.state)
      liveRow.time = busy ? Math.max(liveRow.time, h.updatedAt) : Math.max(historyTimes.get(liveRow) ?? 0, h.updatedAt)
      continue
    }
    if (rows.has(id)) continue
    const folder = h.cwd || byId.get(key(host,wid))?.path
    // As Sessions & History decides (ai-vault-session-resume-in-chat.ts); a chat Orca already holds reopens instead.
    const blocked = host === 'local' && (chatAdopters && !Object.hasOwn(chatAdopters, h.agent) ? `Orca can’t open ${h.agent} history in Chat.`
      : nativeId ? ''
      : h.agent === 'antigravity' && antigravityReference(h.filePath) ? 'Orca can only continue this Antigravity transcript in a new CLI conversation, not in Chat.'
      : h.empty ? 'This conversation has no messages yet, so Orca can’t resume it in Chat.'
      : !wid && (group.scratch || !folder) ? 'This conversation was recorded outside a project folder, so Orca can’t resume it in Chat.' : '')
    const row: Thread = { key: id, title: h.title.trim() || h.agent, agent: h.agent, state: 'saved',
      time: h.updatedAt, workspace: wid, ...(folder ? { folder } : {}), session: h.sessionId, native: false,
      ...(nativeId ? { nativeId } : {}), ...(h.createdAt ? { created: h.createdAt } : {}),
      ...(h.historyId ? { historyId: h.historyId } : {}), ...(h.sourceKey ? {historyKey:id} : {}),
      ...(h.schedule ? {schedule: h.schedule} : {}), ...(h.archived ? { archived: true } : {}), ...(blocked ? { blocked } : {}),
      ...(!nativeId && host === 'local' && h.agent === 'antigravity' && antigravityReference(h.filePath) ? { reference: true as const } : {}) }
    group.threads.push(row)
    rows.set(id, row)
    if (h.parentSession) spawned.set(row, h.parentSession)
    historyTimes.set(row, h.updatedAt)
    if (nativeId) nativeIds.set(key(host, nativeId), row)
  }
  // Claude Desktop nests a spawned session under its parent, when both sit in the same project.
  for (const group of groups.values()) {
    const bySession = new Map<string, Thread>()
    for (const t of group.threads) for (const sid of t.sessions || (t.session ? [t.session] : [])) if (t.agent === 'claude') bySession.set(sid, t)
    for (const t of group.threads) {
      const parent = spawned.has(t) ? bySession.get(spawned.get(t)!) : undefined
      if (parent && parent !== t && !t.parentKey) t.parentKey = parent.key
    }
  }
  const identities = new Map<string, Thread>()
  for (const group of groups.values()) for (const t of group.threads) {
    identities.set(t.key, t)
    if (t.paneRowKey) identities.set(t.paneRowKey, t)
    if (t.historyKey) identities.set(t.historyKey, t)
    if (t.historyKeys) for (const hk of t.historyKeys) identities.set(hk, t)
    identities.set(reference(t, group.host).ref, t)
    for (const sid of t.sessions || (t.session ? [t.session] : []))
      identities.set(key(group.host, t.workspace, t.agent, sid), t)
  }
  for (const [id, t] of historyAliases) if (!identities.has(id)) identities.set(id, t)
  function linkedRow(ref: ChatRef, group: Group, time: number): Thread {
    const existing = identities.get(ref.ref) || (ref.nativeId ? nativeIds.get(key(ref.host, ref.nativeId)) : undefined) ||
      (ref.session ? identities.get(key(ref.host, ref.workspace, ref.agent, ref.session)) : undefined)
    if (existing) {
      if (ref.session && !existing.session) existing.session = ref.session
      if (ref.nativeId && !existing.nativeId) existing.nativeId = ref.nativeId
      return existing
    }
    const row: Thread = { key: ref.ref, title: ref.title, workspace: ref.workspace, agent: ref.agent,
      native: ref.native, time, state: !ref.native && ref.session ? 'saved' : 'linked',
      ...(ref.nativeId ? { nativeId: ref.nativeId } : {}), ...(ref.session ? { session: ref.session } : {}) }
    group.threads.push(row)
    identities.set(ref.ref, row)
    if (ref.nativeId) nativeIds.set(key(ref.host, ref.nativeId), row)
    return row
  }
  for (const ref of pinned) {
    const group = byWorkspace.get(key(ref.host, ref.workspace))
    if (group) linkedRow(ref, group, 0)
  }
  for (const link of links) {
    const group = byWorkspace.get(key(link.parent.host, link.parent.workspace))
    if (!group || group !== byWorkspace.get(key(link.child.host, link.child.workspace))) continue
    const parent = linkedRow(link.parent, group, 0)
    const child = linkedRow(link.child, group, link.created)
    if (child !== parent) {
      child.parentKey = parent.key
      if (link.phase) child.taskPhase = link.phase
    }
  }
  for (const group of groups.values()) {
    for (const row of group.threads) if (!row.time && row.nativeId) row.time = firstSeen.get(row.nativeId) ?? 0
    group.threads.sort((a, b) => b.time - a.time || a.key.localeCompare(b.key))
  }
  return [...groups.values()].filter(g => !hidden.has(g.key) || g.threads.length).sort((a, b) =>
    Number(!!a.scratch) - Number(!!b.scratch) || (b.threads[0]?.time || 0) - (a.threads[0]?.time || 0) || a.name.localeCompare(b.name))
}
