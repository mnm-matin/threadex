import { reference, type Group, type Thread } from './model'
import type { Prefs } from './library'

export interface Row { g: Group; t: Thread; children: Row[]; latest?: number }
/** `workspace` names the Orca workspace a section's + starts chats in, when it is not the project's main one. */
export interface Section { id: string; label: string; rows: Row[]; group?: Group; depth: number; workspace?: string
  /** A section the user created (Codex's custom sidebar sections); it holds projects. */
  custom?: string }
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
export const projectPin = (g: Group) => 'pin:project:' + g.key

export const projectOrder = 'order:projects'
export const pinOrder = 'order:pinned'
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
function compare(a: Row, b: Row, prefs: Prefs) {
  const hasPin = (r: Row): boolean => !!prefs[threadPin(r.g, r.t, prefs)] || r.children.some(hasPin)
  const pin = Number(hasPin(b)) - Number(hasPin(a))
  if (pin) return pin
  if (prefs.sort === 'name') return compareText(a.t.title, b.t.title) || compareText(a.t.key, b.t.key)
  if (prefs.sort === 'created') return (b.t.created ?? b.t.time) - (a.t.created ?? a.t.time) || compareText(a.t.title, b.t.title)
  return (b.latest ?? b.t.time) - (a.latest ?? a.t.time) || compareText(a.t.title, b.t.title)
}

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
      const matched = inherited || hits.has(r.t.key) || [r.g.name, r.g.path, r.g.workspaceNames[r.t.workspace], r.t.title, r.t.agent,
        r.t.folder, r.t.nativeId, ...(r.t.sessions ?? [r.t.session])].some(x => x?.toLowerCase().includes(search))
      r.children = filter(r.children, matched)
      r.latest = r.children.reduce((latest, child) => Math.max(latest, child.latest ?? child.t.time), r.t.time)
      return matched || r.children.length > 0
    }).sort((a, b) => compare(a, b, prefs))
  }
  return filter(roots, !search)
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
      if (labels.has(folder.label)) duplicate.add(folder.label)
      labels.add(folder.label)
    }
    for (const folder of folders.values()) if (duplicate.has(folder.label)) {
      const [,host,path] = JSON.parse(folder.id) as string[]
      folder.label = (path || folder.label) + (host === 'local' ? '' : ' · ' + host)
    }
    return [...folders.values()]
  }
  if (prefs.group === 'agent' || prefs.group === 'connection') {
    const byAgent = new Map<string, Row[]>()
    for (const row of forest(ordered.flatMap(rowsOf), search, prefs, hits)) {
      const name = prefs.group === 'connection' ? row.g.host === 'local' ? 'Local' : row.g.host : row.t.agent || 'Other'
      const bucket = byAgent.get(name)
      if (bucket) bucket.push(row)
      else byAgent.set(name, [row])
    }
    return [...byAgent].sort(([a], [b]) => compareText(a,b)).map(([name, rows]) => ({ id: prefs.group + ':' + name, label: name, rows, depth: 0 }))
  }
  if (prefs.group === 'all') {
    const rows = forest(ordered.flatMap(rowsOf), search, prefs, hits)
    return rows.length ? [{ id: 'all', label: '', rows, depth: 0 }] : []
  }
  const result: Section[] = []
  // A chat Orca holds in another project's workspace is listed under the project where it was recorded.
  const workspaceNames: Record<string, string> = Object.assign({}, ...groups.map(g => g.workspaceNames))
  const counts = new Map<string, number>()
  for (const g of ordered) counts.set(g.name, (counts.get(g.name) || 0) + 1)
  for (const g of ordered) {
    const label = counts.get(g.name)! > 1 ? g.name + ' · ' + (g.path || g.host) : g.name
    const rows = rowsOf(g)
    if (prefs.group !== 'workspace') {
      // Named workspaces sit under their project, like Codex projects that share a folder.
      const named = Object.keys(g.workspaceNames).filter(wid => wid !== g.target && !g.workspaceParents[wid])
      const inNamed = new Set(named)
      const visible = forest(rows.filter(r => !inNamed.has(r.t.workspace)), search, prefs, hits)
      const children = named.map(wid => ({ wid, name: workspaceNames[wid] || wid,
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
      const name = workspaceNames[wid] || wid || label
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

export function rowPref(prefix: string, g: Group, t: Thread, prefs: Prefs) {
  const candidates = [t.historyKey || reference(t,g.host).ref, reference(t,g.host).ref, t.key]
  if (t.historyKeys) candidates.push(...t.historyKeys)
  if (t.paneRowKey) candidates.push(t.paneRowKey)
  for (const sid of t.sessions || (t.session ? [t.session] : []))
    candidates.push(JSON.stringify([g.host, t.workspace, t.agent, sid]))
  const keys = candidates.map(id => prefix + ':' + id)
  if (prefix === 'pin') return keys.find(k => prefs[k] === true) || keys[0]
  return keys.find(k => Object.hasOwn(prefs, k)) ?? keys[0]
}

export function sections(groups: Group[], prefs: Prefs, query: string, hits: ReadonlySet<string> = new Set()): Section[] {
  const archived = prefs.view === 'archived'
  const unread = prefs.view === 'unread'
  const visible = groups.map(g => ({ ...g, threads: g.threads.flatMap(t => {
    if (isArchived(g, t, prefs) !== archived || (unread && !prefs[rowPref('unread', g, t, prefs)])) return []
    const title = prefs[rowPref('title', g, t, prefs)]
    return [typeof title === 'string' && title ? { ...t, title } : t]
  }) }))
  const result = grouped(visible, prefs, query, hits).filter(s => !archived && !unread || s.rows.length)
  const pins: Row[] = []
  // A pinned thread keeps its subthreads under it. A subthread pinned on its own shows separately.
  function collect(rows: Row[]) {
    for (const row of rows) {
      if (prefs[threadPin(row.g, row.t, prefs)]) pins.push(row)
      else collect(row.children)
    }
  }
  for (const section of result) collect(section.rows)
  const pinned = listPref(prefs, pinOrder)
  const pinRank = (r: Row) => { const i = pinned.indexOf(threadPin(r.g, r.t, prefs)); return i < 0 ? Infinity : i }
  pins.sort((a, b) => pinRank(a) - pinRank(b))
  const byProject = !prefs.group || prefs.group === 'project' || prefs.group === 'workspace'
  const arranged = byProject ? inCustomSections(result, prefs, !!query.trim()) : result
  // Like the Codex sidebar: Pinned, then the user's own sections, then the remaining projects.
  if (pins.length && !archived) arranged.unshift({ id: 'pinned', label: 'Pinned', rows: pins, depth: 0 })
  return arranged
}

/** Puts each project the user filed into a section under that section's header, without indenting it (as Codex does). */
function inCustomSections(result: Section[], prefs: Prefs, searching: boolean): Section[] {
  const custom = customSections(prefs)
  if (!custom.length) return result
  const folded = listPref(prefs, 'folded')
  const ids = new Set(custom.map(c => c.id))
  const home = (s: Section) => { const id = s.group && prefs[projectSection(s.group)]; return typeof id === 'string' && ids.has(id) ? id : '' }
  const arranged: Section[] = []
  for (const c of custom) {
    const members = result.filter(s => home(s) === c.id)
    if (searching && !members.length) continue
    const header = { id: 'custom:' + c.id, label: c.name, rows: [], depth: 0, custom: c.id }
    arranged.push(header, ...(searching || !folded.includes(header.id) ? members : []))
  }
  return [...arranged, ...result.filter(s => !home(s))]
}
