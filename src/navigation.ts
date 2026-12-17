import type { Group, Thread } from './model'
import type { Prefs } from './library'

export interface Row { g: Group; t: Thread; children: Row[]; latest?: number }
/** `workspace` names the Orca workspace a section's + starts chats in, when it is not the project's main one. */
export interface Section { id: string; label: string; rows: Row[]; group?: Group; depth: number; workspace?: string
  /** A section the user created (Codex's custom sidebar sections); it holds projects. */
  custom?: string
  /** The header of the projects nobody has touched lately; its count of projects. */
  older?: number
  /** For a user section's header: how many projects it holds, shown while it is folded. */
  members?: number
  /** A project left with no rows only because every listed thread is pinned; Codex shows "Chats in Pinned". */
  pinnedOnly?: boolean }
/** One depth-0 project with the workspaces nested under it, the unit Codex caps in its Projects and user sections. */
export type ProjectBlock = Section[]
export interface SidebarLayout {
  pinned?: Section
  todo?: Section
  custom: Array<{ head: Section; blocks: ProjectBlock[] }>
  projects: ProjectBlock[]
  older?: { head: Section; blocks: ProjectBlock[] }
  flat: Section[]
}
export interface CustomSection { id: string; name: string }
/** User-created sections, in order (Codex: sidebar-custom-sections). */
export const customSectionsKey = 'sections'
export const projectSection = (g: Group) => 'section:' + g.key
export function customSections(prefs: Prefs): CustomSection[] {
  try {
    const list = JSON.parse(String(prefs[customSectionsKey] || '[]'))
    return Array.isArray(list) ? list.filter((s): s is CustomSection => typeof s?.id === 'string' && typeof s?.name === 'string') : []
  } catch { return [] }
}
export function threadPin(g: Group, t: Thread, prefs: Prefs) {
  return rowPref('pin',g,t,prefs)
}
export function threadTodo(g: Group, t: Thread, prefs: Prefs) {
  return rowPref('todo', g, t, prefs)
}
export const projectPin = (g: Group) => 'pin:project:' + g.key
/** Hide project: true hides a project by hand, false keeps it listed against the automatic rules. Unset follows them. */
export const projectHide = (g: Group) => 'hide:project:' + g.key
/** Days without a thread after which a discovered folder hides. `autohide` = 'never' turns the idle rule off. */
export const autoHideChoices = [['14', '2 weeks'], ['30', '1 month'], ['90', '3 months'], ['never', 'Never']] as const
export const autoHideDays = (prefs: Prefs) => prefs.autohide === 'never' ? Infinity : Number(prefs.autohide) > 0 ? Number(prefs.autohide) : 30
/** Folders apps make for one run: AionUi's codex-temp-* and opencode-temp-*, Hypercluster run owners, the Codex and
 *  ChatGPT apps' per-chat folders, Codex exports, and any folder named scratch, temp or tmp or stamped with a date. */
const oneOff = [/\/\.aionui\//, /\/AionUi\//, /\/\.hypercluster\//, /\/Documents\/(Codex|ChatGPT)\//, /\/\.codex\//, /\/\.hermes\//]
const oneOffName = /(^|[-_.])(scratch|temp|tmp)([-_.]|$)|(^|[-_])20\d\d-?[01]\d-?[0-3]\d([-_]|$)/i
export type HideReason = 'manual' | 'scratch' | 'one-off' | 'archived' | 'idle'
export const hideReasons: Record<HideReason, string> = { manual: 'Hidden by you', scratch: 'Temporary, home or unknown folder',
  'one-off': 'One-off folder', archived: 'Every thread archived', idle: 'No thread for a while' }
/** Whether a project is hidden, and why. Orca projects hide only by hand, as Codex lists only projects added on purpose.
 *  A folder found in history also hides when it is a scratch or one-off folder, when all its threads are archived, or
 *  while it is idle; the idle rule lifts on new activity. Pinning a project or filing it in a section keeps it listed. */
export function hiddenReason(g: Group, prefs: Prefs, now = Date.now()): HideReason | null {
  const own = prefs[projectHide(g)]
  if (typeof own === 'boolean') return own ? 'manual' : null
  if (!isDiscovered(g) || prefs[projectPin(g)] || prefs[projectSection(g)]) return null
  if (g.scratch) return 'scratch'
  const path = g.path || ''
  if (oneOff.some(r => r.test(path)) || path.split(/[\\/]/).some(part => oneOffName.test(part))) return 'one-off'
  if (g.threads.length && g.threads.every(t => isArchived(g, t, prefs))) return 'archived'
  const last = Math.max(0, ...g.threads.map(t => t.time || 0))
  return now - last > autoHideDays(prefs) * 86400000 ? 'idle' : null
}
/** A folder group made from the folder an agent recorded, not an Orca project. */
export const isDiscovered = (g: Group) => { try { return JSON.parse(g.key)[1] === 'history-folder' } catch { return false } }
export const computerName = (g: Group) => g.host === 'local' ? 'Local' : g.hostName || g.host

/** Codex puts a detached checkout in worktrees/<id>/<repo>; the repository name alone is ambiguous. */
export function checkoutLabel(checkout: NonNullable<Thread['checkout']>) {
  const parts = checkout.root.split(/[\\/]/).filter(Boolean)
  return checkout.branch || (parts.at(-3) === 'worktrees' && parts.at(-2)) || parts.at(-1) || checkout.root
}

export const projectOrder = 'order:projects'
export const pinOrder = 'order:pinned'
export const todoOrder = 'order:todo'
/** A preference that stores a list of keys. Anything unreadable counts as empty. */
export function listPref(prefs: Prefs, name: string): string[] {
  try {
    const list: unknown = JSON.parse(String(prefs[name] || '[]'))
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
/** How projects are ordered. Older versions stored a manual project order under `sort`. */
export const projectSort = (prefs: Prefs) => prefs.projects || (prefs.sort === 'manual' ? 'manual' : 'recent')
/** Days without a thread after which a project folds into Older. `idle` = 'never' keeps every project in the list. */
export const idleChoices = [['14', '2 weeks'], ['30', '1 month'], ['90', '3 months'], ['never', 'Never']] as const
/** Codex has no Older fold, so projects only fold when the user chose a number of days. */
export const idleDays = (prefs: Prefs) => Number(prefs.idle) > 0 ? Number(prefs.idle) : Infinity
export const olderOpen = 'older:open'
const minShown = 5
/** A Threadex archive preference wins over the agent app's own archive state. */
export function isArchived(g: Group, t: Thread, prefs: Prefs) {
  const k = rowPref('archive', g, t, prefs)
  return Object.hasOwn(prefs, k) ? !!prefs[k] : !!t.archived
}

/** A compact age, with the steps of Orca's Sessions & History (ai-vault-session-time.tsx): minutes, hours, days
 *  under 30, months under 12, then years. */
export function formatAge(time: number, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - time) / 60000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return minutes + 'm'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + 'h'
  const days = Math.floor(hours / 24)
  if (days < 30) return days + 'd'
  const months = Math.floor(days / 30)
  return months < 12 ? months + 'mo' : Math.floor(months / 12) + 'y'
}

function compareText(a: string, b: string) { return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) }
/** Pinned threads leave their project for Pinned (Codex), so rows sort by the chosen order alone. A manual order is
 *  applied per section afterwards (`manualOrder`); within it, and among children, rows fall back to Last updated. */
function compare(a: Row, b: Row, prefs: Prefs) {
  if (prefs.sort === 'name') return compareText(a.t.title, b.t.title) || compareText(a.t.key, b.t.key)
  if (prefs.sort === 'created') return (b.t.created ?? b.t.time) - (a.t.created ?? a.t.time) || compareText(a.t.title, b.t.title)
  return (b.latest ?? b.t.time) - (a.latest ?? a.t.time) || compareText(a.t.title, b.t.title)
}

/** A row Orca shows only while it works: an orchestration worker. */
const transient = (r: Row) => !!r.t.orchestrated
function forest(rows: Row[], search: string, prefs: Prefs, hits: ReadonlySet<string>): Row[] {
  // Process one edge at a time so an incomplete or cyclic host snapshot leaves every row reachable.
  const index = new Map(rows.map(r => [r.t.key, r]))
  const roots = []
  for (const row of rows) {
    const parent = index.get(row.t.parentKey || '')
    let ancestor = parent
    const seen = new Set([row.t.key])
    while (ancestor && !seen.has(ancestor.t.key)) {
      seen.add(ancestor.t.key)
      ancestor = index.get(ancestor.t.parentKey || '')
    }
    if (parent && !ancestor) parent.children.push(row)
    else roots.push(row)
  }
  function filter(siblings: Row[], inherited: boolean): Row[] {
    return siblings.filter(r => {
      // Like Sessions & History's filter text, a session ID or the recorded folder finds the thread too.
      const checkout = r.t.checkout || r.g.checkout
      const matched = inherited || hits.has(r.t.key) || [r.g.name, r.g.path, computerName(r.g), r.g.host, r.g.workspaceNames[r.t.workspace],
        checkout?.root, checkout?.branch, r.t.title, r.t.agent,
        r.t.folder, r.t.nativeId, ...(r.t.sessions ?? [r.t.session])].some(x => x?.toLowerCase().includes(search))
      r.children = filter(r.children, matched)
      // Observed subagents and orchestration workers come and go with their turns, so they don't lift their parent.
      r.latest = r.children.reduce((latest, child) => transient(child) ? latest : Math.max(latest, child.latest ?? child.t.time), r.t.time)
      return matched || r.children.length > 0
    }).sort((a, b) => compare(a, b, prefs))
  }
  return filter(roots, !search)
}

/** Show the differing directories first when the same computer has two copies of a project. */
function distinguishingPath(group: Group, siblings: Group[]) {
  const path = group.path || ''
  const parts = path.split('/')
  if (parts.at(-1) !== group.name || parts.length < 3) return path || group.host
  const parents = siblings.map(g => (g.path || '').split('/').slice(0, -1))
  let shared = 0
  while (shared < parts.length - 2 && parents.every(p => p[shared] === parts[shared])) shared++
  return parts.slice(shared, -1).join('/') || path
}

function grouped(groups: Group[], prefs: Prefs, query: string, hits: ReadonlySet<string>): Section[] {
  const search = query.trim().toLowerCase()
  const order = projectSort(prefs)
  const saved = listPref(prefs, projectOrder)
  const rank = (g: Group) => { const i = saved.indexOf(g.key); return i < 0 ? Infinity : i }
  // Groups arrive newest first; a stable sort keeps that order among equals.
  const ordered = [...groups].sort((a, b) =>
    Number(!!prefs[projectPin(b)]) - Number(!!prefs[projectPin(a)]) || Number(!!a.scratch) - Number(!!b.scratch) ||
    (order === 'name' ? compareText(a.name, b.name) : order === 'manual' ? rank(a) - rank(b) : 0))
  const rowsOf = (g: Group) => g.threads.map(t => ({ g, t, children: [] as Row[] }))
  if (prefs.group === 'folder') {
    const folders = new Map<string, Section>()
    for (const row of forest(ordered.flatMap(rowsOf), search, prefs, hits)) {
      const path = row.t.folder || row.g.path || ''
      const id = JSON.stringify(['folder',row.g.host,path])
      if (!folders.has(id)) folders.set(id,{id,label:path.split('/').filter(Boolean).at(-1) || path || 'Unknown folder',rows:[],depth:0})
      folders.get(id)!.rows.push(row)
    }
    const labels = new Set<string>(), duplicate = new Set<string>()
    for (const folder of folders.values()) {
      const key = JSON.stringify([folder.rows[0].g.host, folder.label])
      if (labels.has(key)) duplicate.add(key)
      labels.add(key)
    }
    for (const folder of folders.values()) if (duplicate.has(JSON.stringify([folder.rows[0].g.host, folder.label]))) {
      const [, , path] = JSON.parse(folder.id) as string[]
      folder.label = path || folder.label
    }
    return [...folders.values()]
  }
  if (prefs.group === 'agent' || prefs.group === 'connection') {
    const connected = prefs.group === 'connection'
    const buckets = new Map<string, Row[]>()
    for (const row of forest(ordered.flatMap(rowsOf), search, prefs, hits)) {
      const key = connected ? row.g.host : row.t.agent || 'Other'
      const bucket = buckets.get(key)
      if (bucket) bucket.push(row)
      else buckets.set(key, [row])
    }
    const groups = [...buckets].map(([key, rows]) => ({ id: prefs.group + ':' + key, label: connected ? computerName(rows[0].g) : key, rows, depth: 0 }))
    if (connected) {
      const names = groups.map(s => s.label)
      for (const s of groups) if (s.rows[0].g.host !== 'local' && names.indexOf(s.label) !== names.lastIndexOf(s.label))
        s.label += ' · ' + s.rows[0].g.host
    }
    return groups.sort((a, b) => compareText(a.label, b.label))
  }
  if (prefs.group === 'all') {
    const rows = forest(ordered.flatMap(rowsOf), search, prefs, hits)
    return rows.length ? [{ id: 'all', label: '', rows, depth: 0 }] : []
  }
  const result: Section[] = []
  // A chat Orca holds in another project's workspace is listed under the project where it was recorded.
  const workspaceNames = new Map<string, string>()
  for (const g of groups) for (const [id, name] of Object.entries(g.workspaceNames)) workspaceNames.set(JSON.stringify([g.host, id]), name)
  const projectNameKey = (g: Group) => JSON.stringify([g.host, g.name])
  const peers = new Map<string, Group[]>()
  for (const g of ordered) {
    const key = projectNameKey(g)
    const siblings = peers.get(key)
    if (siblings) siblings.push(g)
    else peers.set(key, [g])
  }
  for (const g of ordered) {
    const siblings = peers.get(projectNameKey(g))!
    const label = siblings.length === 1 ? g.name : g.name + ' · ' + distinguishingPath(g, siblings)
    const rows = rowsOf(g)
    if (prefs.group !== 'workspace') {
      // Named workspaces sit under their project, like Codex projects that share a folder.
      const named = Object.keys(g.workspaceNames).filter(wid => wid !== g.target && !g.workspaceParents[wid] && !g.checkoutWorkspaces?.[wid])
      const inNamed = new Set(named)
      const visible = forest(rows.filter(r => !inNamed.has(r.t.workspace)), search, prefs, hits)
      const children = named.map(wid => ({ wid, name: g.workspaceNames[wid] || wid,
        rows: forest(rows.filter(r => r.t.workspace === wid), search, prefs, hits) }))
        .filter(c => c.rows.length || !search || c.name.toLowerCase().includes(search))
        .sort((a, b) => compareText(a.name, b.name))
      if (visible.length || children.length || !search || label.toLowerCase().includes(search))
        result.push({ id: g.key, label, rows: visible, group: g, depth: 0 })
      for (const c of children)
        result.push({ id: JSON.stringify([g.key, c.wid]), label: c.name, rows: c.rows, group: g, depth: 1, workspace: c.wid })
      continue
    }
    const names = new Set([...Object.keys(g.workspaceNames), ...rows.map(r => r.t.workspace)])
    const visited = new Set<string>()
    function add(wid: string, depth: number) {
      if (visited.has(wid)) return
      visited.add(wid)
      const name = workspaceNames.get(JSON.stringify([g.host, wid])) || wid || label
      const visible = forest(rows.filter(r => r.t.workspace === wid), search, prefs, hits)
      if (visible.length || !search || name.toLowerCase().includes(search))
        result.push({ id: JSON.stringify([g.key, wid]), label: label === name ? label : label + ' / ' + name, rows: visible, depth,
          group: g, ...(wid && wid !== g.target ? { workspace: wid } : {}) })
      for (const child of names) if (g.workspaceParents[child] === wid) add(child, depth + 1)
    }
    for (const wid of names) if (!names.has(g.workspaceParents[wid])) add(wid, 0)
    for (const wid of names) add(wid, 0)
  }
  return result
}

/** Rows a section lists before Show more, as in the Codex sidebar: all pinned chats, ten in the flat Recents list
 *  (In one list), five per project, workspace, folder, agent or connection; each Show more adds `moreRows`. */
export const rowLimit = (sectionId: string, groupMode?: string) =>
  sectionId === 'pinned' || sectionId === 'todo' ? Infinity : groupMode === 'all' || sectionId === 'all' ? 10 : 5
export const moreRows = 10
/** Project blocks the Projects section lists before Show more, which then reveals all of them, with no Show less. */
export const projectListLimit = 5
/** Project blocks a user section lists before Show more, which reveals all of them; Show less folds back to ten. */
export const customSectionLimit = 10

/** Capped list: never hides a single item behind Show more (six items at a limit of five are all shown). */
function cap<T>(items: T[], limit: number): { shown: T[]; hidden: number } {
  return limit >= items.length - 1 ? { shown: items, hidden: 0 } : { shown: items.slice(0, limit), hidden: items.length - limit }
}
export function visibleRows(rows: Row[], limit: number): Row[] & { hidden: number } {
  const { shown, hidden } = cap(rows, limit)
  return Object.assign(shown === rows ? [...rows] : shown, { hidden })
}
export function capBlocks<T>(blocks: T[], limit: number, expanded: boolean,
  showLess = limit === customSectionLimit): { shown: T[]; hidden: number; canShowLess: boolean } {
  const folded = cap(blocks, limit)
  return expanded ? { shown: blocks, hidden: 0, canShowLess: showLess && folded.hidden > 0 } : { ...folded, canShowLess: false }
}

/** The status a folded section or project shows for its threads, by Codex's priority: needs attention (or failed),
 *  waiting for input, working, then unread. Subthreads count too. */
export function aggregateStatus(rows: Row[], prefs: Prefs): 'attention' | 'waiting' | 'working' | 'unread' | null {
  const ranks = ['attention', 'waiting', 'working', 'unread'] as const
  let best: number = ranks.length
  const visit = (r: Row) => {
    const t = r.t
    if (!t.taskPhase) {
      if (['blocked', 'attention', 'failed', 'error'].includes(t.state) ||
        (['done', 'completed'].includes(t.state) && t.outcome === 'failure')) best = 0
      else if (t.state === 'waiting') best = Math.min(best, 1)
      else if (t.state === 'working' || t.state === 'running') best = Math.min(best, 2)
    }
    if (best > 3 && isUnread(r.g, t, prefs)) best = 3
    if (best) r.children.forEach(visit)
  }
  for (const r of rows) { if (!best) break; visit(r) }
  return ranks[best] ?? null
}

/** The pref holding a section's manual thread order (Codex: sidebar-project-thread-orders). */
export const threadOrderKey = (sectionId: string) => 'order:threads:' + sectionId
/** The canonical id a thread is stored under in a manual thread order. */
export const threadOrderId = (g: Group, t: Thread, _prefs?: Prefs) => stableIds(g, t)[0]

/**
 * Canonical thread ids that survive a transcript moving or changing workspace: provider session(s), Orca chat,
 * falling back to `t.key` for unlinked terminals.
 */
export function stableIds(g: Group, t: Thread): string[] {
  const ids = (t.sessions || (t.session ? [t.session] : [])).map(sid => JSON.stringify([g.host, 'session', t.agent, sid]))
  if (t.nativeId) ids.push(JSON.stringify([g.host, 'chat', t.nativeId]))
  return ids.length ? ids : [t.key]
}
/** Every canonical key a row's `prefix` state may be kept under. */
export const rowKeys = (prefix: string, g: Group, t: Thread) => stableIds(g, t).map(id => prefix + ':' + id)
export function rowPref(prefix: string, g: Group, t: Thread, prefs: Prefs) {
  const keys = rowKeys(prefix, g, t)
  if (prefix === 'pin' || prefix === 'todo') return keys.find(k => prefs[k] === true) || keys[0]
  return keys.find(k => Object.hasOwn(prefs, k)) ?? keys[0]
}

/** Every stored unread mark of a row that is set, under any of its canonical ids. */
export function unreadKeys(g: Group, t: Thread, prefs: Prefs): string[] {
  return [...new Set(rowKeys('unread', g, t))].filter(k => !!prefs[k])
}
/**
 * Whether a row shows the unread dot. Archived rows, Orca's observed subagents and orchestration workers never do.
 * Orca's own read flag (`activity.unread`) wins when it says read: the chat was seen in some Orca window or split,
 * maybe while this panel was closed. Otherwise the row's stored mark decides, and a row without one follows Orca's
 * flag, which catches a live chat that finished while the panel was not listening.
 */
export function isUnread(g: Group, t: Thread, prefs: Prefs): boolean {
  if (isArchived(g, t, prefs) || t.orchestrated || t.orcaUnread === false) return false
  const k = rowPref('unread', g, t, prefs)
  return Object.hasOwn(prefs, k) ? !!prefs[k] : t.orcaUnread === true
}

/** Builds the structured Codex sidebar layout directly (no flatten-then-regroup passes). */
export function layout(groups: Group[], prefs: Prefs, query: string, hits: ReadonlySet<string> = new Set(), now = Date.now()): SidebarLayout {
  const archived = prefs.view === 'archived'
  const unread = prefs.view === 'unread'
  const hiddenView = prefs.view === 'hidden'
  const hidden = new Set(groups.filter(g => hiddenReason(g, prefs, now)).map(g => g.key))
  // A hidden project lists nothing but its pinned and to-do threads.
  const held = (g: Group, t: Thread) => !!prefs[threadPin(g, t, prefs)] || !!prefs[threadTodo(g, t, prefs)]
  const visible = groups.flatMap(g => {
    if (hiddenView !== hidden.has(g.key)) return hiddenView ? [] : g.threads.some(t => held(g, t)) ? [{ ...g, threads: g.threads.filter(t => held(g, t)) }] : []
    return [g]
  }).map(g => ({ ...g, threads: g.threads.flatMap(t => {
    if (!hiddenView && (isArchived(g, t, prefs) !== archived || (unread && !isUnread(g, t, prefs)))) return []
    const title = prefs[rowPref('title', g, t, prefs)]
    return [typeof title === 'string' && title ? { ...t, title } : t]
  }) }))
  if (hiddenView) {
    const blocks = toBlocks(grouped(visible, { ...prefs, group: 'project' }, query, hits))
    return { custom: [], projects: sortBlocks(blocks, prefs).recent, flat: [] }
  }
  const result = grouped(visible, prefs, query, hits).filter(s => (!archived && !unread || s.rows.length) && (s.rows.length || !s.group || !hidden.has(s.group.key)))
  const pins: Row[] = [], todos: Row[] = []
  const pinnedRow = (r: Row) => !!prefs[threadPin(r.g, r.t, prefs)]
  const todoRow = (r: Row) => !!prefs[threadTodo(r.g, r.t, prefs)]
  function collect(rows: Row[], match: (r: Row) => boolean, into: Row[]) {
    for (const row of rows) {
      if (match(row)) into.push(row)
      else collect(row.children, match, into)
    }
  }
  if (!archived) for (const section of result) {
    collect(section.rows, pinnedRow, pins)
    collect(section.rows, todoRow, todos)
  }
  const newest = (a: Row, b: Row) => (b.latest ?? b.t.time) - (a.latest ?? a.t.time)
  const sortList = (rows: Row[], sortPref: unknown, orderKey: string, keyOf: (r: Row) => string) => {
    if (sortPref === 'recent') rows.sort(newest)
    else {
      const saved = listPref(prefs, orderKey)
      const rank = (r: Row) => { const i = saved.indexOf(keyOf(r)); return i < 0 ? Infinity : i }
      rows.sort((a, b) => { const x = rank(a), y = rank(b); return x === y ? newest(a, b) : x === Infinity ? 1 : y === Infinity ? -1 : x - y })
    }
  }
  sortList(pins, prefs.pinnedSort, pinOrder, r => threadPin(r.g, r.t, prefs))
  sortList(todos, prefs.todoSort, todoOrder, r => threadTodo(r.g, r.t, prefs))
  const byProject = !prefs.group || prefs.group === 'project' || prefs.group === 'workspace'
  const searching = !!query.trim()
  const stripPins = (list: Section[]) => {
    if (!pins.length) return list
    const unpinned = (rows: Row[]): Row[] => rows.filter(r => !pinnedRow(r)).map(r => ({ ...r, children: unpinned(r.children) }))
    return list.filter(s => {
      if (!s.rows.length) return true
      s.rows = unpinned(s.rows)
      if (s.rows.length) return true
      if (!s.group || hidden.has(s.group.key)) return false
      s.pinnedOnly = true
      return true
    })
  }
  const applyManual = (list: Section[]) => {
    if (prefs.sort === 'manual') for (const s of list) s.rows = manualOrder(s.rows, listPref(prefs, threadOrderKey(s.id)))
    return list
  }
  const out: SidebarLayout = { custom: [], projects: [], flat: [] }
  if (pins.length && !archived) out.pinned = { id: 'pinned', label: 'Pinned', rows: pins, depth: 0 }
  if (todos.length && !archived) out.todo = { id: 'todo', label: 'To-do', rows: todos, depth: 0 }
  if (!byProject) {
    out.flat = applyManual(stripPins(result))
    return out
  }
  // Projects are placed with their pinned threads still counted, so pinning a chat does not move its project.
  const { recent, idle } = sortBlocks(toBlocks(result), prefs, searching || archived || unread, now)
  const cleanBlocks = (blocks: ProjectBlock[]) => blocks.map(b => applyManual(stripPins(b))).filter(b => b.length)
  const custom = customSections(prefs)
  const customIds = new Set(custom.map(c => c.id))
  const homeOf = (b: ProjectBlock) => { const id = b[0].group && prefs[projectSection(b[0].group)]; return typeof id === 'string' && customIds.has(id) ? id : '' }
  for (const c of custom) {
    const members = cleanBlocks(recent.filter(b => homeOf(b) === c.id))
    if (searching && !members.length) continue
    out.custom.push({
      head: { id: 'custom:' + c.id, label: c.name, rows: [], depth: 0, custom: c.id, members: new Set(members.map(b => b[0].group?.key)).size },
      blocks: members
    })
  }
  out.projects = cleanBlocks(recent.filter(b => !homeOf(b)))
  const olderBlocks = cleanBlocks(idle)
  if (olderBlocks.length) out.older = { head: { id: 'older', label: 'Older', rows: [], depth: 0, older: olderBlocks.length }, blocks: olderBlocks }
  return out
}

/** Flat section view of `layout()`, honoring `folded` and `older:open` prefs. */
export function sections(groups: Group[], prefs: Prefs, query: string, hits: ReadonlySet<string> = new Set(), now = Date.now()): Section[] {
  const parts = layout(groups, prefs, query, hits, now)
  const folded = listPref(prefs, 'folded'), searching = !!query.trim()
  const out: Section[] = []
  if (parts.pinned) out.push(parts.pinned)
  if (parts.todo) out.push(parts.todo)
  for (const { head, blocks } of parts.custom) {
    out.push(head)
    if (searching || !folded.includes(head.id)) out.push(...blocks.flat())
  }
  out.push(...parts.projects.flat())
  if (parts.older) {
    out.push(parts.older.head)
    if (prefs[olderOpen]) out.push(...parts.older.blocks.flat())
  }
  out.push(...parts.flat)
  return out
}

/** A manual thread order (Codex): threads missing from it are new and come first, newest first, then the stored order. */
function manualOrder(rows: Row[], order: string[]): Row[] {
  if (rows.length < 2) return rows
  const index = new Map(order.map((id, i) => [id, i]))
  const rank = (r: Row) => Math.min(...[...stableIds(r.g, r.t), r.t.key].map(id => index.get(id) ?? Infinity))
  const ranks = new Map(rows.map(r => [r, rank(r)]))
  return [...rows].sort((a, b) => {
    const x = ranks.get(a)!, y = ranks.get(b)!
    if (x === Infinity && y === Infinity) return (b.latest ?? b.t.time) - (a.latest ?? a.t.time)
    return x === y ? 0 : x === Infinity ? -1 : y === Infinity ? 1 : x - y
  })
}

function toBlocks(list: Section[]): ProjectBlock[] {
  const blocks: ProjectBlock[] = []
  for (const s of list) {
    if (s.depth === 0 || !blocks.length || blocks.at(-1)![0].group !== s.group) blocks.push([s])
    else blocks.at(-1)!.push(s)
  }
  return blocks
}

/** Orders project blocks by newest non-transient thread and splits idle ones into Older when `idleDays` is finite. */
function sortBlocks(blocks: ProjectBlock[], prefs: Prefs, showAll = true, now = Date.now()): { recent: ProjectBlock[]; idle: ProjectBlock[] } {
  const latest = new Map(blocks.map(b => [b, Math.max(0, ...b.flatMap(s => s.rows.filter(r => !transient(r)).map(r => r.latest ?? r.t.time)))]))
  const order = projectSort(prefs)
  const sectionIds = new Set(customSections(prefs).map(c => c.id))
  const pinned = (b: ProjectBlock) => !!b[0].group && !!prefs[projectPin(b[0].group)]
  const filed = (b: ProjectBlock) => { const id = b[0].group && prefs[projectSection(b[0].group)]; return typeof id === 'string' && sectionIds.has(id) }
  const kept = (b: ProjectBlock) => !b[0].group || pinned(b) || filed(b)
  if (order === 'recent') blocks.sort((a, b) => Number(pinned(b)) - Number(pinned(a)) ||
    Number(!!a[0].group?.scratch) - Number(!!b[0].group?.scratch) || latest.get(b)! - latest.get(a)!)
  const cutoff = now - idleDays(prefs) * 86400000
  if (showAll || order === 'manual' || !Number.isFinite(cutoff)) return { recent: blocks, idle: [] }
  const shown = new Set(blocks.filter(b => kept(b) || latest.get(b)! >= cutoff))
  for (const b of [...blocks].sort((a, b) => latest.get(b)! - latest.get(a)!)) if (shown.size < minShown) shown.add(b)
  return { recent: blocks.filter(b => shown.has(b)), idle: blocks.filter(b => !shown.has(b)) }
}
