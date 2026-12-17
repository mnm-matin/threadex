import type { PluginRequests } from 'orca'
import { AGENT_IMAGES, AGENT_SVGS, agentLabel } from './agent-marks'
import type { Group, Snapshot, Thread } from './model'
import { aggregateStatus, autoHideChoices, autoHideDays, capBlocks, hiddenReason, hideReasons, isDiscovered, projectHide, checkoutLabel, computerName, customSectionLimit, customSections, customSectionsKey, formatAge, idleChoices, idleDays, isArchived, isUnread, layout, listPref, moreRows, olderOpen, pinOrder, projectListLimit, projectOrder, projectPin, projectSection, projectSort, rowLimit, rowPref, threadOrderId, threadOrderKey, threadPin, threadTodo, todoOrder, unreadKeys, visibleRows, type CustomSection, type ProjectBlock, type Row, type Section, type SidebarLayout } from './navigation'
import { mergeGroups } from './pages'
import type { ActiveThread } from './protocol'
import { controls, type Entry, type MenuItem } from './sidebar-menu'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}
function button(label: string, cls: string, click: () => void, tooltip?: string) {
  const b = el('button', cls, label)
  if (tooltip) b.title = tooltip
  b.onclick = click
  return b
}
const paths = {
  folder: 'M2.5 4.5h4.2l1.6 1.8h6.9a.8.8 0 0 1 .8.8v6.6a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8z',
  folderOpen: 'M2.5 13.7V4.5h4.2l1.6 1.8h6v2M2.5 13.7l2-5.4h11.8l-2 5.4z',
  pin: 'm6 3 7 0-1 4 2 3H5l2-3zm3 7v5',
  unpin: 'm6 3 7 0-1 4 2 3H5l2-3zm3 7v5M3 3l12 12',
  more: 'M3 9h.4m5.4 0h.4m5.4 0h.4',
  add: 'M9 3v12M3 9h12',
  down: 'm5 7 4 4 4-4',
  right: 'm7 5 4 4-4 4',
  host: 'M2 3h14v9H2zm4 12h6m-3-3v3',
  worktree: 'M5 6.5v5m0-2a7 5 0 0 0 7-5M7 4.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm0 9a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm7-11a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  clock: 'M16 9a7 7 0 1 1-14 0 7 7 0 1 1 14 0M9 5v4l3 2',
  working: 'M9 2a7 7 0 1 1-7 7',
  attention: 'M16 9a7 7 0 1 1-14 0 7 7 0 1 1 14 0M9 8.4v4M9 5.7h.01',
  waiting: 'M2.5 3.5h13v8.5h-7L5 15v-3H2.5z',
  done: 'm3.5 9 3.5 3.5 7-7',
  todo: 'M14.5 9.5v3.5a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 13V5A1.5 1.5 0 0 1 5 3.5h5.5M6.5 8.5 9 11l6-6.5'
}
function icon(kind: keyof typeof paths) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 18 18')
  svg.setAttribute('aria-hidden', 'true')
  const p = document.createElementNS(svg.namespaceURI, 'path')
  p.setAttribute('d', paths[kind])
  if (kind === 'more') p.setAttribute('stroke-width', '2.6')
  svg.append(p)
  return svg
}
const fallbackLetter = '<svg width="14" height="14" viewBox="0 0 14 14" xmlns="http://www.w3.org/2000/svg"><rect width="14" height="14" rx="3" fill="currentColor" fill-opacity="0.2"></rect><text x="7" y="10.5" text-anchor="middle" font-size="8.5" fill="currentColor" font-weight="700" font-family="system-ui, -apple-system, sans-serif">{letter}</text></svg>'
const agentName = (agent: string) => agentLabel(agent)
function agentMark(agent: string) {
  const holder = el('span', 'agent-mark')
  holder.title = agentName(agent)
  holder.setAttribute('aria-hidden', 'true')
  if (AGENT_IMAGES[agent]) {
    const img = el('img')
    img.src = AGENT_IMAGES[agent]
    img.alt = ''
    img.width = img.height = 14
    img.style.borderRadius = '2px'
    holder.append(img)
  } else {
    const letter = agentName(agent).charAt(0).toUpperCase().replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`)
    holder.innerHTML = AGENT_SVGS[agent] || fallbackLetter.replace('{letter}', letter)
  }
  return holder
}
function iconButton(kind: keyof typeof paths, label: string, click: () => void) {
  const b = button('', 'icon ' + kind, click, label)
  b.setAttribute('aria-label', label)
  b.append(icon(kind))
  return b
}
function indicator(kind: keyof typeof paths | 'stopped', label: string) {
  const item = el('span', 'indicator ' + kind)
  item.setAttribute('role', 'img')
  item.setAttribute('aria-label', label)
  item.title = label
  item.append(icon(kind === 'stopped' ? 'attention' : kind))
  return item
}
function unreadDot() {
  const dot = el('span', 'dot')
  dot.setAttribute('role', 'img')
  dot.setAttribute('aria-label', 'Unread')
  dot.title = 'Unread'
  return dot
}
const hostDetail = (g: Group) => 'Computer · ' + computerName(g) + (g.offline ? ' · offline, showing the last loaded threads' : '')
function locationMark(kind: 'host' | 'worktree', label: string, detail: string, offline = false) {
  const mark = el('span', 'location ' + kind + (offline ? ' offline' : ''))
  mark.title = detail
  mark.setAttribute('aria-hidden', 'true')
  mark.append(icon(kind), el('span', '', label))
  return mark
}
/** The row's state as a trailing indicator and its rank; a lower rank wins the one trailing slot. */
function activity(t: Thread): [number, HTMLElement] | undefined {
  if (t.taskPhase) return
  switch (t.state) {
    case 'working': case 'running': return [2, indicator('working', 'Working')]
    case 'blocked': case 'attention': return [0, indicator('attention', 'Needs attention')]
    case 'waiting': return [1, indicator('waiting', 'Waiting for input')]
    case 'failed': case 'error': return [0, indicator('attention', 'Failed')]
    case 'done': case 'completed':
      if (t.outcome === 'failure') return [0, indicator('attention', 'Failed')]
      if (t.outcome === 'interruption' || t.outcome === 'cancellation') return [0, indicator('stopped', 'Stopped')]
      // Codex shows no finished mark, so a finished thread leaves the slot free for the unread dot or clock.
  }
}
function request<K extends keyof PluginRequests>(
  name: K,
  input: PluginRequests[K]['input'],
  timeoutMs = 120000
): Promise<PluginRequests[K]['output']> {
  const send: <T extends keyof PluginRequests>(
    name: T,
    input: PluginRequests[T]['input'],
    options: { timeoutMs: number }
  ) => Promise<PluginRequests[T]['output']> = orca.plugin.request
  return send(name, input, { timeoutMs })
}
const main = document.querySelector('main')!
const status = document.querySelector<HTMLElement>('#status')!
const historyAccess = document.querySelector<HTMLElement>('#history-access')!
let choosingHistory = false
const filter = document.querySelector<HTMLButtonElement>('#filter')!
const find = document.querySelector<HTMLButtonElement>('#find')!
const reveal = document.querySelector<HTMLButtonElement>('#reveal')!
const box = document.querySelector<HTMLElement>('#searchbox')!
const input = document.querySelector<HTMLInputElement>('#query')!
const pop = controls(document.querySelector<HTMLElement>('#menu')!)
const confirmDialog = document.querySelector<HTMLDialogElement>('#confirm')!
const confirmTitle = document.querySelector<HTMLElement>('#confirm-title')!
const confirmBody = document.querySelector<HTMLElement>('#confirm-body')!
const confirmCancel = document.querySelector<HTMLButtonElement>('#confirm-cancel')!
const confirmOk = document.querySelector<HTMLButtonElement>('#confirm-ok')!
const activeArchiveStates = new Set(['working', 'running', 'blocked', 'waiting'])
function confirmStopArchive(onConfirm: () => void) {
  confirmTitle.textContent = 'Stop and archive this chat?'
  confirmBody.textContent = 'Archiving will stop any ongoing work. You can restore it later from Archived.'
  confirmOk.textContent = 'Stop and archive'
  confirmCancel.onclick = () => confirmDialog.close()
  confirmOk.onclick = () => { confirmDialog.close(); onConfirm() }
  confirmDialog.showModal()
}
let data: Snapshot = { groups: [], notices: [], prefs: {} }
let busy = false,
  loaded = false,
  // The chat Orca shows in the focused workspace (or just clicked here): null when no chat is open there.
  activeThread: ActiveThread = null,
  warning = '',
  loadError = ''
let loading: Promise<void> | undefined,
  again = false,
  force = false
const pendingNewChats = new Map<string, string>()
function newSessionId() {
  // Orca can embed plugin panels in a frame without the secure-context randomUUID API.
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
/** Rows a list shows past its first `rowLimit` after Show more, for the lists Codex keeps in memory only (flat
 *  Recents). Project, workspace, folder, connection and agent lists keep theirs in `expanded:<section id>`. */
const extraRows = new Map<string, number>()
/** By folder, By connection, By agent: whether Show more has revealed every group (in memory, like Recents). */
let groupsExpanded = false
let edit: { key: string; parent: string; title: string } | undefined
/** The custom section whose name is being edited in its header. */
let renamingSection: string | undefined
let brief: { key: string; text: string } | undefined
let searchId = 0,
  timer: ReturnType<typeof setTimeout> | undefined,
  nextCursor: string | undefined
let hits = new Set<string>(),
  searchNote = '',
  // Set while a changed query waits for its transcript matches; the previous matches stay, dimmed, until they land.
  searchPending = false
const prefs = () => data.prefs ?? {}
const savesRows = (s: Section) => !!s.group
const savedRows = (id: string) => {
  const n = Number(prefs()['expanded:' + id])
  return Number.isFinite(n) && n > 0 ? n : 0
}
async function resetRows(ids: string[]) {
  for (const id of ids) {
    extraRows.delete(id)
    if (prefs()['expanded:' + id]) await put('expanded:' + id, false)
  }
}
function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
function showStatus() {
  // Before the first list arrives, a load error stands in the list itself, with Try again.
  status.textContent = [warning, loaded ? loadError : '', searchNote, ...data.notices].filter(Boolean).join(' ')
  historyAccess.hidden = !loaded || (!choosingHistory && prefs().fullHistory !== undefined)
}
/** What the list shows when it has no rows, as Orca's Sessions & History does (AiVaultSessionListStates.tsx). */
function placeholder(): HTMLElement {
  if (!loaded && loadError) {
    const box = el('div', 'placeholder')
    box.setAttribute('role', 'alert')
    box.append(el('p', '', loadError), button('Try again', 'retry', () => { void refresh(true) }))
    return box
  }
  if (!loaded) {
    const box = el('div', 'placeholder loading')
    box.setAttribute('aria-busy', 'true')
    const label = el('p')
    label.append(icon('working'), el('span', '', 'Loading threads…'))
    box.append(label)
    for (let i = 0; i < 6; i++) {
      const bone = el('div', 'skeleton')
      bone.setAttribute('aria-hidden', 'true')
      bone.style.setProperty('--width', [78, 62, 70, 54, 66, 48][i] + '%')
      box.append(bone)
    }
    return box
  }
  const view = prefs().view
  return el('div', 'placeholder', input.value.trim() ? 'No matching threads'
    : view === 'unread' ? 'No unread threads' : view === 'archived' ? 'No archived threads' : view === 'hidden' ? 'No hidden projects' : 'No threads yet')
}
async function refresh(f = false): Promise<void> {
  force ||= f
  if (loading) {
    again = true
    return loading
  }
  loading = (async () => {
    do {
      again = false
      const reload = force
      force = false
      try {
        let page = await request('threads.list', { force: reload })
        const { prefs, notices } = page,
          groups = new Map<string, Group>()
        for (;;) {
          mergeGroups(groups, page.groups)
          if (!page.next) break
          page = await request('threads.page', page.next)
        }
        const previous = data
        data = { groups: [...groups.values()], prefs, notices }
        if (loaded) await markFinished(previous)
        loaded = true
        reconcileRead()
        loadError = ''
      } catch (e) {
        loadError = message(e)
      }
      draw()
    } while (again)
  })().finally(() => {
    loading = undefined
  })
  return loading
}
// Only a turn that was running counts as finishing. A chat blocked on a prompt or waiting for input that then stops was
// answered somewhere (a notification, another window), so it has been read.
const busyStates = new Set(['working', 'running'])
// Like Codex, a chat that finishes while you are elsewhere shows the unread dot until you open it.
async function markFinished(previous: Snapshot) {
  const before = new Map(previous.groups.flatMap(g => g.threads.map(t => [t.key, t.state])))
  for (const g of data.groups) for (const t of g.threads) {
    // The chat open in Orca is being read, and one Orca reports as read was read somewhere.
    if (isActive(t, g) || t.orcaUnread === false) {
      await clearUnread(g, t).catch(() => undefined)
      continue
    }
    // Orchestration workers and observed subagents report to their parent chat. A remote chat cannot be seen as open
    // here, so only Orca's own flag marks it. An archived chat stays out of the way.
    const p = prefs()
    if (t.orchestrated || g.host !== 'local' || isArchived(g, t, p)) continue
    if (!busyStates.has(before.get(t.key) ?? '') || busyStates.has(t.state)) continue
    const k = rowPref('unread', g, t, p)
    if (!p[k]) await put(k, true).catch(() => undefined)
  }
}
/** The unread marks to clear for a row: every set alias, or, when only Orca's flag shows the dot, the row's own key, so
 *  the read is recorded. Marks already being cleared are left out, so a repeated answer does not write them twice. */
function unreadToClear(g: Group, t: Thread, p = prefs()) {
  const keys = unreadKeys(g, t, p)
  if (!keys.length && isUnread(g, t, p)) keys.push(rowPref('unread', g, t, p))
  return keys.filter(k => !clearing.has(k))
}
async function clearKeys(keys: string[]) {
  for (const k of keys) clearing.add(k)
  try {
    const failed = (await Promise.allSettled(keys.map(k => put(k, false)))).find(r => r.status === 'rejected')
    if (failed) throw (failed as PromiseRejectedResult).reason
  } finally {
    for (const k of keys) clearing.delete(k)
  }
}
/** Marks a row read under every id it has stored a mark for. */
const clearUnread = (g: Group, t: Thread) => clearKeys(unreadToClear(g, t))
/** Rows Orca reports as read drop any mark left from before. Not through perform(): this is no click, so it neither
 *  waits for one in progress nor clears its message. Their dot is already hidden, so nothing is redrawn. */
function reconcileRead() {
  const keys = new Set(data.groups.flatMap(g => g.threads.filter(t => t.orcaUnread === false).flatMap(t => unreadToClear(g, t))))
  if (keys.size) void clearKeys([...keys]).catch(() => undefined)
}
const isActive = (t: Thread, g: Group) => {
  const a = activeThread
  if (!a || g.host !== a.host) return false
  if (a.key && t.key === a.key) return true
  if (a.sessionId && (t.nativeId === a.sessionId || t.session === a.sessionId || t.sessions?.includes(a.sessionId))) return true
  return !!a.paneKey && [t.paneRowKey, t.key].some(k => k?.includes(JSON.stringify(a.paneKey)))
}
// Orca has no event for switching chat tabs inside a workspace, so the panel asks which chat is open: on load, when the
// focused workspace changes, when the panel is shown, after an open here, and every 1.5s while visible.
let activeAsked = 0,
  activeAsking = false,
  activeKnown = '',
  activeRetryAt = 0
async function syncActive(always = false) {
  if (activeAsking || (!always && Date.now() < activeRetryAt)) return
  activeAsking = true
  const asked = ++activeAsked
  try {
    const raw = await request('threads.active', {}, 5000)
    const reply = raw && typeof raw === 'object' ? raw : null
    activeRetryAt = 0
    if (asked !== activeAsked) return
    const known = JSON.stringify(reply)
    if (known === activeKnown) return
    activeKnown = known
    activeThread = reply
    showActive()
  } catch {
    activeRetryAt = Date.now() + 10000
  } finally {
    activeAsking = false
  }
}
/** Opened here: highlight the row at once, and let Orca's next answer confirm it. */
function openedHere(key: string, host: string, id: string | undefined) {
  activeAsked++
  activeThread = { host: host as 'local', ...(key ? { key } : {}), ...(id ? { sessionId: id } : {}) }
  activeKnown = ''
  showActive()
  setTimeout(() => void syncActive(true), 300)
}
const rowsByLine = new WeakMap<HTMLElement, Row>()
// Read marks being cleared because their chat is open, so a repeated answer does not write them twice.
const clearing = new Set<string>()
/** Moves the `.current` highlight without rebuilding or scrolling the list. */
function showActive() {
  main.querySelectorAll<HTMLElement>('.line.thread').forEach(line => {
    const row = rowsByLine.get(line)
    line.classList.toggle('current', !!row && isActive(row.t, row.g))
  })
  const open = data.groups.flatMap(g => g.threads.filter(t => isActive(t, g)).map(t => ({ g, t })))
  reveal.setAttribute('aria-disabled', String(!open.length))
  const unread = [...new Set(open.flatMap(({ g, t }) => unreadToClear(g, t)))]
  if (unread.length) void clearKeys(unread).catch(() => undefined).finally(draw)
}
const currentParts = (p = prefs()) => layout(data.groups, p, input.value, hits)
const isEmpty = (parts: SidebarLayout) =>
  !parts.pinned && !parts.todo && !parts.custom.length && !parts.projects.length && !parts.older && !parts.flat.length
/** Locates the open chat inside a structured layout so explicit `#reveal` can unfold and expand what hides it. */
function findActive(parts: SidebarLayout) {
  const path = (rows: Row[]): { rows: Row[]; topIndex: number } | undefined => {
    for (const [topIndex, r] of rows.entries()) {
      if (isActive(r.t, r.g)) return { rows: [r], topIndex }
      const below = (list: Row[]): Row[] | undefined => {
        for (const c of list) {
          if (isActive(c.t, c.g)) return [c]
          const deep = below(c.children)
          if (deep) return [c, ...deep]
        }
      }
      const deep = below(r.children)
      if (deep) return { rows: [r, ...deep], topIndex }
    }
  }
  const inSection = (s: Section, foldIds: string[], expand?: () => Promise<void> | void) => {
    const hit = path(s.rows)
    return hit ? { s, foldIds: [...foldIds, s.id], expand, ...hit } : undefined
  }
  const inBlocks = (blocks: ProjectBlock[], foldIds: string[], listLimit: number, expandList: () => Promise<void> | void) => {
    for (const [bi, block] of blocks.entries()) {
      for (const s of block) {
        const hit = inSection(s, [...foldIds, block[0].id], bi >= listLimit ? expandList : undefined)
        if (hit) return hit
      }
    }
  }
  if (parts.pinned) { const hit = inSection(parts.pinned, []); if (hit) return hit }
  if (parts.todo) { const hit = inSection(parts.todo, []); if (hit) return hit }
  for (const { head, blocks } of parts.custom) {
    const hit = inBlocks(blocks, [head.id], customSectionLimit, () => put('expanded:' + head.id, true))
    if (hit) return hit
  }
  const inProjects = inBlocks(parts.projects, ['projects'], projectListLimit, () => put('projectsExpanded', true))
  if (inProjects) return inProjects
  if (parts.older) {
    const hit = inBlocks(parts.older.blocks, [], 0, () => put(olderOpen, true))
    if (hit) return hit
  }
  for (const [fi, s] of parts.flat.entries()) {
    const hit = inSection(s, [], fi >= projectListLimit ? () => { groupsExpanded = true } : undefined)
    if (hit) return hit
  }
}
/** Unfolds and expands whatever hides the open chat (explicit `#reveal` only). */
async function unfoldActive(): Promise<boolean> {
  const found = findActive(currentParts())
  if (!found) return false
  const folded = listPref(prefs(), 'folded')
  if (folded.some(id => found.foldIds.includes(id))) {
    await put('folded', JSON.stringify(folded.filter(id => !found.foldIds.includes(id))))
  }
  if (found.expand) await found.expand()
  const baseLimit = rowLimit(found.s.id, String(prefs().group || ''))
  if (found.topIndex >= baseLimit) {
    const needed = Math.ceil((found.topIndex + 1 - baseLimit) / moreRows) * moreRows
    if (savesRows(found.s)) {
      if (savedRows(found.s.id) < needed) await put('expanded:' + found.s.id, String(needed))
    } else if ((extraRows.get(found.s.id) ?? 0) < needed) {
      extraRows.set(found.s.id, needed)
    }
  }
  for (const r of found.rows.slice(0, -1)) {
    const k = rowPref('collapsed', r.g, r.t, prefs())
    if (prefs()[k]) await put(k, false)
  }
  return true
}
/** Lights the open chat's row (and its Pinned copy) for a moment, after scrolling the first into view. */
function flashActive() {
  const lines = Array.from(main.querySelectorAll<HTMLElement>('.line.thread.current'))
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches
  lines[0]?.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' })
  for (const line of lines) {
    line.classList.remove('flash')
    void line.offsetWidth
    line.classList.add('flash')
  }
  return lines.length > 0
}
/** Header button: closes a search or Show filter that leaves the open chat out, unfolds/expands what hides it,
 *  scrolls its row into the middle of the list and flashes it. */
async function revealActive() {
  if (!data.groups.some(g => g.threads.some(t => isActive(t, g)))) {
    warning = activeThread === null ? 'No chat is open in the focused workspace.' : 'The open chat isn’t in this list.'
    showStatus()
    return
  }
  if (input.value.trim() && !findActive(currentParts())) searchToggle(false)
  await perform(async () => {
    if (!findActive(currentParts()) && prefs().view && prefs().view !== 'all') {
      await put('view', 'all')
      extraRows.clear()
    }
    if (!(await unfoldActive())) warning = 'The open chat isn’t in this list.'
  })
  if (!flashActive() && !warning) {
    warning = 'The open chat isn’t in this list.'
    showStatus()
  }
}
reveal.onclick = () => void revealActive()
async function perform(action: () => Promise<void>) {
  if (busy) return
  busy = true
  warning = ''
  document.body.classList.add('busy')
  try {
    await action()
  } catch (e) {
    warning = message(e)
  } finally {
    busy = false
    document.body.classList.remove('busy')
    draw()
  }
}
async function put(key: string, value: string | boolean, stop?: boolean) {
  await request('threads.pref', stop ? { key, value, stop: true } : { key, value })
  data.prefs = { ...prefs(), [key]: value }
}
function chooseHistory(full: boolean) {
  void perform(async () => {
    await put('fullHistory', full)
    choosingHistory = false
    hits.clear()
    await refresh()
    queryChanged()
    filter.focus()
  })
}
document.querySelector<HTMLButtonElement>('#history-full')!.onclick = () => chooseHistory(true)
document.querySelector<HTMLButtonElement>('#history-recent')!.onclick = () => chooseHistory(false)
function setPref(key: string, value: string | boolean) {
  void perform(async () => {
    await put(key, value)
    if (key === 'group' || key === 'sort' || key === 'projects' || key === 'view' || key === 'idle' || key === 'autohide') {
      extraRows.clear()
      groupsExpanded = false
    }
  })
}
function picker(title: string, key: string, fallback: string, choices: [string, string][]): MenuItem {
  return {
    label: title,
    children: choices.map(([value, label]) => ({
      label,
      checked: (prefs()[key] || fallback) === value,
      run: () => setPref(key, value)
    }))
  }
}
const organize = () => picker('Organize sidebar', 'group', 'project', [
  ['project', 'By project'],
  ['folder', 'By folder'],
  ['connection', 'By connection'],
  ['all', 'Recents'],
  ['workspace', 'By workspace'],
  ['agent', 'By agent']
])
/** Last updated or Manual order (Codex's two), plus Created and Name. Manual order lets rows be dragged in their list. */
function sortChats(): MenuItem {
  const p = prefs()
  const current = p.sort === 'name' || p.sort === 'created' || p.sort === 'manual' ? String(p.sort) : 'recent'
  return {
    label: 'Sort chats by',
    children: ([['recent', 'Last updated'], ['manual', 'Manual order'], ['created', 'Created'], ['name', 'Name']] as const).map(([value, label]) => ({
      label, checked: current === value, run: () => void perform(async () => {
        // An older version kept a manual project order under `sort`; keep projects where they are.
        if (value === 'manual' && !prefs().projects) await put('projects', projectSort(prefs()))
        await put('sort', value)
        extraRows.clear()
      })
    }))
  }
}
const sortOrderMenu = (prefKey: 'pinnedSort' | 'todoSort'): Entry[] => {
  const current = prefs()[prefKey] === 'recent' ? 'recent' : 'manual'
  return ([['recent', 'Last updated'], ['manual', 'Manual order']] as const).map(([value, label]) => ({
    label, checked: current === value, run: () => setPref(prefKey, value)
  }))
}
/** Folds every project in the Projects section and puts each one's list back to its first rows. */
function collapseAllProjects() {
  void perform(async () => {
    const blocks = currentParts().projects
    const folded = listPref(prefs(), 'folded')
    const heads = blocks.map(b => b[0].id).filter(id => !folded.includes(id))
    if (heads.length) await put('folded', JSON.stringify([...folded, ...heads]))
    await resetRows(blocks.flat().map(s => s.id))
  })
}
function projectsMenu(): Entry[] {
  return [organize(), sortChats(), null, { label: 'Collapse all projects', run: collapseAllProjects }]
}
filter.onclick = () => {
  const byProject = !prefs().group || prefs().group === 'project' || prefs().group === 'workspace'
  const sortProjects: MenuItem = {
    label: 'Sort projects by',
    children: ([['recent', 'Last updated'], ['manual', 'Manual order'], ['name', 'Alphabetical']] as const).map(([value, label]) => ({
      label, checked: projectSort(prefs()) === value, run: () => setPref('projects', value)
    }))
  }
  pop.open(filter, [
    organize(),
    ...(byProject ? [sortProjects, {
      label: 'Move idle projects to Older',
      children: idleChoices.map(([value, label]) => ({
        label: value === 'never' ? 'Never' : 'After ' + label,
        checked: String(idleDays(prefs()) === Infinity ? 'never' : idleDays(prefs())) === value,
        run: () => setPref('idle', value)
      }))
    }, { label: 'New section…', run: () => void newSection() }] : []),
    {
      label: 'Hide idle discovered folders',
      children: autoHideChoices.map(([value, label]) => ({
        label: value === 'never' ? 'Never' : 'After ' + label,
        checked: String(autoHideDays(prefs()) === Infinity ? 'never' : autoHideDays(prefs())) === value,
        run: () => setPref('autohide', value)
      }))
    },
    sortChats(),
    picker('Show', 'view', 'all', [
      ['all', 'All chats'],
      ['unread', 'Unread'],
      ['archived', 'Archived'],
      ['hidden', 'Hidden projects']
    ]),
    null,
    {
      label: 'History access…',
      run: () => {
        choosingHistory = true
        showStatus()
        historyAccess.querySelector('button')?.focus()
      }
    },
    {
      label: 'Display',
      children: [
        {
          label: 'Show timestamps',
          checked: !!prefs().times,
          checkType: 'checkbox',
          run: () => setPref('times', !prefs().times)
        },
        {
          label: 'Colored agent icons',
          checked: !!prefs().colorIcons,
          checkType: 'checkbox',
          run: () => setPref('colorIcons', !prefs().colorIcons)
        }
      ]
    },
    {
      label: 'Let agents start subthreads',
      checked: !!prefs().subthreads,
      checkType: 'checkbox',
      run: () => void perform(async () => {
        const enable = !prefs().subthreads
        warning = (await request('threads.subthreads', { enable })).notice
        data.prefs = { ...prefs(), subthreads: enable }
      })
    },
    {
      label: 'Refresh',
      run: () => {
        void refresh(true)
      }
    }
  ])
}
async function transcriptSearch(id: number, query: string, cursor?: string) {
  try {
    const result = await request('threads.search', { query, ...(cursor ? { cursor } : {}) })
    if (id !== searchId) return
    if (!cursor || result.restarted) hits = new Set()
    for (const key of result.keys) hits.add(key)
    nextCursor = result.cursor
    searchNote = ''
  } catch (e) {
    if (id !== searchId) return
    if (!cursor) hits = new Set()
    searchNote = message(e)
  }
  searchPending = false
  draw()
}
function queryChanged() {
  clearTimeout(timer)
  nextCursor = undefined
  searchNote = ''
  extraRows.clear()
  const id = ++searchId,
    query = input.value.trim()
  if (!query) hits = new Set()
  searchPending = !!query && hits.size > 0
  draw()
  // A new result set starts from its top match, as Sessions & History scrolls its list back up.
  scrollTo({ top: 0 })
  if (query)
    timer = setTimeout(() => {
      void transcriptSearch(id, query)
    }, 250)
}
function searchToggle(open: boolean) {
  box.hidden = !open
  find.setAttribute('aria-expanded', String(open))
  if (open) input.focus()
  else {
    input.value = ''
    queryChanged()
    find.focus()
  }
}
find.onclick = () => searchToggle(box.hidden !== false)
input.oninput = queryChanged
document.querySelector<HTMLButtonElement>('#clear')!.onclick = () => searchToggle(false)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !pop.active && !box.hidden && !edit) searchToggle(false)
})
// As in Orca's Sessions & History (use-ai-vault-session-keyboard-navigation.ts): plain ↑ and ↓ move between rows,
// Enter opens the focused one, and a held Enter does not open it again. Home and End reach the ends.
const rowTargets = '.line > button.name, .more-rows'
main.addEventListener('keydown', (e) => {
  const at = e.target
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !(at instanceof HTMLElement) || !at.matches(rowTargets)) return
  if (e.key === 'Enter' && e.repeat) return e.preventDefault()
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
  const rows = Array.from(main.querySelectorAll<HTMLElement>(rowTargets))
  const index = rows.indexOf(at)
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1
    : Math.min(Math.max(index + (e.key === 'ArrowDown' ? 1 : -1), 0), rows.length - 1)
  e.preventDefault()
  rows[next]?.focus()
  rows[next]?.scrollIntoView({ block: 'nearest' })
})
function menuButton(line: HTMLElement, ariaLabel: string, menu: () => Entry[], into: HTMLElement = line) {
  const b = iconButton('more', ariaLabel, () => pop.open(b, menu()))
  b.setAttribute('aria-haspopup', 'menu')
  into.append(b)
  line.oncontextmenu = (e) => {
    e.preventDefault()
    pop.open(b, menu())
  }
}
function retitle(row: Row, parent: string) {
  edit = { key: row.t.key, parent, title: row.t.title }
  draw()
  main.querySelector<HTMLInputElement>('.editor input')?.focus()
}
function editor(row: Row) {
  const draft = edit!
  const form = el('form', 'editor')
  const name = el('input')
  name.required = true
  name.maxLength = 160
  name.value = draft.title
  name.placeholder = 'Chat title'
  name.setAttribute('aria-label', name.placeholder)
  name.oninput = () => {
    draft.title = name.value
  }
  form.append(name)
  const actions = el('div', 'actions'),
    cancel = button('Cancel', '', () => {
      edit = undefined
      draw()
    })
  cancel.type = 'button'
  const submit = el('button', '', 'Save')
  submit.type = 'submit'
  actions.append(cancel, submit)
  form.append(actions)
  form.onsubmit = (e) => {
    e.preventDefault()
    if (draft.title.trim())
      void perform(async () => {
        const key = row.t.key,
          title = draft.title.trim()
        const result = await request('threads.rename', { key, title })
        warning = result.notice
        edit = undefined
        await refresh(true)
      })
  }
  form.onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      edit = undefined
      draw()
    }
  }
  return form
}
async function task(row: Row, action: 'brief' | 'start' | 'dismiss') {
  await perform(async () => {
    if (action === 'brief' && brief?.key === row.t.key) {
      brief = undefined
      return
    }
    const reply = await request('threads.task', { key: row.t.key, action })
    warning = reply.notice || ''
    brief = action === 'brief' ? { key: row.t.key, text: [reply.brief || 'Empty chat', reply.background && `Background: ${reply.background}`].filter(Boolean).join('\n\n') } : undefined
    if (action !== 'brief') await refresh()
  })
}
function menus(row: Row, parent: string): Entry[] {
  const { g, t } = row,
    p = prefs(),
    pin = threadPin(g, t, p),
    todo = threadTodo(g, t, p),
    unread = rowPref('unread', g, t, p),
    isRead = !isUnread(g, t, p),
    archive = rowPref('archive', g, t, p),
    archived = isArchived(g, t, p)
  const copy = (field: 'title' | 'session' | 'path') => {
    void perform(async () => {
      warning = (await request('threads.copy', { key: t.key, field })).notice
    })
  }
  const copies: MenuItem[] = [{ label: 'Chat title', run: () => copy('title') }]
  if (t.nativeId || t.session) copies.push({ label: 'Session ID', run: () => copy('session') })
  if (t.session && g.host === 'local') copies.push({ label: 'Transcript path', run: () => copy('path') })
  const entries: Entry[] = [
    { label: p[pin] ? 'Unpin' : 'Pin', run: () => setPref(pin, !p[pin]) },
    { label: p[todo] ? 'Remove from To-do' : 'Add to To-do', run: () => setPref(todo, !p[todo]) },
    { label: 'Rename', run: () => retitle(row, parent) }
  ]
  // Mark as unread only where the dot can show: not on orchestration workers, observed subagents, archived chats, or
  // chats Orca reports as read.
  if (!isRead) entries.push({ label: 'Mark as read', run: () => void perform(() => clearUnread(g, t)) })
  else if (isUnread(g, t, { ...p, [unread]: true })) entries.push({ label: 'Mark as unread', run: () => setPref(unread, true) })
  entries.push({ label: 'Copy', children: copies })
  if (g.host === 'local' && t.workspace)
  entries.push(null, {
    label: archived ? 'Unarchive' : 'Archive',
    run: () => {
      if (!archived && t.nativeId && activeArchiveStates.has(t.state)) {
        confirmStopArchive(() => void perform(() => put(archive, true, true)))
      } else setPref(archive, !archived)
    }
  })
  return entries
}
/** A thread row: agent slot, title, one trailing status, and Pin and ⋯ on hover.
 *  `level` is the column its agent slot starts in (panel.css): 0 at the row padding for a top-level row, 1 under a
 *  depth-0 folder's label, and one more per nested folder or subthread level. */
function drawThread(row: Row, parent: string, level: number, into: HTMLElement, showComputer: boolean, section?: Section) {
  const { t, g, children } = row,
    key = t.key,
    p = prefs()
  const line = el('div', 'line thread' + (level ? ' nested' : '') + (isActive(t, g) ? ' current' : '') + (t.blocked ? ' blocked' : ''))
  line.dataset.row = JSON.stringify([parent, key])
  line.style.setProperty('--level', String(level))
  rowsByLine.set(line, row)
  const select = button(
    '',
    'name',
    () => {
      if (t.taskPhase) {
        void task(row, 'brief')
        return
      }
      // Orca's plugin API cannot open a chat on another computer; the row's tooltip says where it opens.
      if (g.host !== 'local' && !t.blocked) return
      void perform(async () => {
        const r = await request('threads.open', { key })
        warning = r.notice
        if (!warning) {
          openedHere(key, g.host, r.sessionId || t.nativeId)
          await clearUnread(g, t)
        }
      })
    },
    t.blocked ? t.title + ' — ' + t.blocked : t.title
  )
  const descriptions = [agentName(t.agent)]
  select.append(agentMark(t.agent), el('span', 'title', t.title))
  if (parent === 'todo' && g.name) {
    descriptions.push('Project ' + g.name)
    select.title += '\nProject · ' + g.name
  }
  const checkout = t.checkout || g.checkout
  if (checkout) {
    const label = checkoutLabel(checkout)
    const detail = `Worktree ${label} · ${checkout.root}`
    descriptions.push(detail)
    select.title += '\n' + detail
    select.append(locationMark('worktree', label, detail))
  }
  if (g.host !== 'local') {
    const label = computerName(g)
    const detail = hostDetail(g)
    descriptions.push(detail)
    select.title += '\n' + detail + (t.blocked ? '' : '\nOpen it from Orca’s Sessions & History on ' + label + '.')
    if (showComputer) select.append(locationMark('host', label, detail, g.offline))
  }
  const collapsed = rowPref('collapsed', g, t, p)
  const searching = !!input.value.trim()
  const open = searching || !p[collapsed]
  if (children.length) {
    const toggle = iconButton(open ? 'down' : 'right', (open ? 'Collapse ' : 'Expand ') + t.title, () => {
      void perform(() => put(collapsed, open))
    })
    toggle.setAttribute('aria-expanded', String(open))
    toggle.classList.add('disclosure')
    toggle.disabled = searching
    line.append(toggle)
  }
  line.append(select)
  // Every state stays in the description; the trailing slot shows only the most urgent one, as in Codex.
  const statuses: [number, HTMLElement][] = []
  const state = activity(t)
  if (state) statuses.push(state)
  if (isUnread(g, t, p)) statuses.push([3, unreadDot()])
  if (t.schedule) {
    const labels = {run: 'Scheduled task run', attached: 'Scheduled task attached', paused: 'Scheduled task paused'}
    // Codex's order: error, input, working, unread, then paused or scheduled (the clock).
    statuses.push([4, indicator('clock', labels[t.schedule])])
  }
  const todo = threadTodo(g, t, p), inTodo = !!p[todo]
  if (inTodo && parent !== 'todo') statuses.push([6, indicator('todo', 'In To-do')])
  statuses.sort((a, b) => a[0] - b[0])
  for (const [, item] of statuses) descriptions.push(item.title)
  if (descriptions.length) select.setAttribute('aria-description', descriptions.join('. '))
  if (t.taskPhase) {
    line.append(
      button(t.taskPhase === 'suggested' ? 'Start' : 'Retry start', 'start', () => {
        void task(row, 'start')
      })
    )
    const dismiss = (t.taskPhase === 'suggested' ? 'Dismiss ' : 'Stop retrying ') + t.title
    const close = button('×', 'icon', () => {
      void task(row, 'dismiss')
    }, dismiss)
    close.setAttribute('aria-label', dismiss)
    line.append(close)
  } else {
    if (p.times && t.time) {
      const age = el('time', 'meta', formatAge(t.time))
      age.dateTime = new Date(t.time).toISOString()
      age.title = new Date(t.time).toLocaleString()
      line.append(age)
    }
    const trail = el('span', 'trail')
    if (statuses[0]) trail.append(statuses[0][1])
    line.append(trail)
    const rail = el('span', 'rail')
    const pin = threadPin(g, t, p), pinned = !!p[pin]
    // Pointer shortcuts; keyboard users reach To-do and Pin from the ⋯ menu, keeping one tab stop per row action.
    const quickTodo = iconButton(inTodo ? 'done' : 'todo', inTodo ? 'Mark ' + t.title + ' done' : 'Add ' + t.title + ' to To-do', () => setPref(todo, !inTodo))
    quickTodo.title = inTodo ? 'Mark done (remove from To-do)' : 'Add to To-do'
    quickTodo.tabIndex = -1
    const quick = iconButton(pinned ? 'unpin' : 'pin', (pinned ? 'Unpin ' : 'Pin ') + t.title, () => setPref(pin, !pinned))
    quick.title = pinned ? 'Unpin chat' : 'Pin chat'
    quick.tabIndex = -1
    rail.append(quickTodo, quick)
    line.append(rail)
    menuButton(line, 'Actions for ' + t.title, () => menus(row, parent), rail)
  }
  // Pinned and To-do keep their own manual order (sorted by Last updated, they can't be dragged). Other thread rows can
  // always be dragged to nest onto a thread in the same workspace or unnest onto their project header / top level; in
  // Manual order, dropping near the top or bottom edge of a sibling reorders it instead.
  if (parent === 'pinned' && !searching && p.pinnedSort !== 'recent') {
    const pins = () => currentLayout.pinned?.rows.map(r => threadPin(r.g, r.t, prefs())) ?? []
    reorderable(line, 'pin', threadPin(g, t, p), pins, ids => saveOrder(pinOrder, ids))
  } else if (parent === 'todo' && !searching && p.todoSort !== 'recent') {
    const todos = () => currentLayout.todo?.rows.map(r => threadTodo(r.g, r.t, prefs())) ?? []
    reorderable(line, 'todo', threadTodo(g, t, p), todos, ids => saveOrder(todoOrder, ids))
  } else if (parent !== 'pinned' && parent !== 'todo' && !searching && !t.taskPhase) {
    nestableThread(line, row, section)
  }
  into.append(line)
  if (edit?.key === key && edit.parent === parent) {
    const form = editor(row)
    form.style.setProperty('--level', String(level))
    into.append(form)
  }
  if (brief?.key === key) {
    const note = el('div', 'brief', brief.text)
    note.style.setProperty('--level', String(level))
    into.append(note)
  }
  if (open) for (const c of children) drawThread(c, key, level + 1, into, showComputer)
}
let currentLayout: SidebarLayout = { custom: [], projects: [], flat: [] }
// Projects in their current order. Moving one, by menu or by dragging, switches projects to manual order.
const projectKeys = () => [...new Set([
  ...currentLayout.custom.flatMap(c => c.blocks),
  ...currentLayout.projects,
  ...(currentLayout.older?.blocks ?? [])
].flatMap(b => b[0].group ? [b[0].group.key] : []))]
function saveOrder(key: string, ids: string[]) {
  void perform(async () => {
    await put(key, JSON.stringify(ids))
    if (key === projectOrder && projectSort(prefs()) !== 'manual') await put('projects', 'manual')
  })
}
function projectMenu(g: Group): Entry[] {
  const keys = projectKeys(),
    index = keys.indexOf(g.key)
  const move = (delta: number) => {
    const next = keys.filter(k => k !== g.key)
    next.splice(index + delta, 0, g.key)
    saveOrder(projectOrder, next)
  }
  return [
    { label: prefs()[projectPin(g)] ? 'Unpin project' : 'Pin project', run: () => setPref(projectPin(g), !prefs()[projectPin(g)]) },
    hiddenReason(g, prefs())
      // Shown by hand, a project stays listed whatever the automatic rules say.
      ? { label: 'Show project', run: () => setPref(projectHide(g), false) }
      : { label: 'Hide project', run: () => setPref(projectHide(g), true) },
    null,
    { label: 'Move up', disabled: index <= 0, run: () => move(-1) },
    { label: 'Move down', disabled: index < 0 || index === keys.length - 1, run: () => move(1) },
    null,
    { label: 'Move to section', children: [
      ...customSections(prefs()).map(c => ({ label: c.name, checked: prefs()[projectSection(g)] === c.id, run: () => setPref(projectSection(g), c.id) })),
      ...(prefs()[projectSection(g)] ? [{ label: 'Remove from section', run: () => setPref(projectSection(g), '') }] : []),
      { label: 'New section…', run: () => void newSection(g) }
    ] }
  ]
}
// Sections the user creates, as in the Codex sidebar: named groups of projects with their own order.
function saveSections(list: CustomSection[]) {
  return put(customSectionsKey, JSON.stringify(list))
}
async function newSection(project?: Group) {
  await perform(async () => {
    const section = { id: newSessionId(), name: 'New section' }
    await saveSections([...customSections(prefs()), section])
    if (project) await put(projectSection(project), section.id)
    renamingSection = section.id
  })
  main.querySelector<HTMLInputElement>('.section-name')?.select()
}
function sectionMenu(section: CustomSection): Entry[] {
  const list = customSections(prefs()), index = list.findIndex(c => c.id === section.id)
  const move = (delta: number) => {
    const next = list.filter(c => c.id !== section.id)
    next.splice(index + delta, 0, section)
    void perform(() => saveSections(next))
  }
  return [
    { label: 'Rename', run: () => { renamingSection = section.id; draw(); main.querySelector<HTMLInputElement>('.section-name')?.select() } },
    { label: 'Move up', disabled: index <= 0, run: () => move(-1) },
    { label: 'Move down', disabled: index === list.length - 1, run: () => move(1) },
    null,
    // Its projects go back to the main list.
    { label: 'Delete section', run: () => void perform(() => saveSections(list.filter(c => c.id !== section.id))) }
  ]
}
function sectionNameEditor(section: CustomSection) {
  const name = el('input', 'section-name')
  name.value = section.name
  name.maxLength = 80
  name.setAttribute('aria-label', 'Section name')
  let done = false
  const finish = (save: boolean) => {
    if (done) return
    done = true
    renamingSection = undefined
    const value = name.value.trim()
    if (save && value && value !== section.name)
      void perform(() => saveSections(customSections(prefs()).map(c => c.id === section.id ? { ...c, name: value } : c)))
    else draw()
  }
  name.onkeydown = e => {
    if (e.key === 'Enter') finish(true)
    else if (e.key === 'Escape') { e.stopPropagation(); finish(false) }
  }
  name.onblur = () => finish(true)
  return name
}
let dragging: { kind: string; id: string; thread?: { g: Group; t: Thread } } | undefined
function isAncestor(ancestorKey: string, row: Row): boolean {
  const byKey = new Map(row.g.threads.map(t => [t.key, t]))
  for (let up: string | undefined = row.t.parentKey, seen = new Set<string>(); up && !seen.has(up); seen.add(up), up = byKey.get(up)?.parentKey) {
    if (up === ancestorKey) return true
  }
  return false
}
const canNestOnto = (moved: { g: Group; t: Thread }, target: Row) =>
  moved.t.key !== target.t.key && moved.g.host === 'local' && target.g.host === 'local' &&
  !!moved.t.workspace && moved.t.workspace === target.t.workspace && !target.t.taskPhase && !isAncestor(moved.t.key, target)
function nestDrop(childKey: string, parentKey: string | null, parentRow?: Row) {
  void perform(async () => {
    const { notice } = await request('threads.nest', { childKey, parentKey })
    warning = notice
    if (!notice) {
      if (parentRow) {
        const collapsed = rowPref('collapsed', parentRow.g, parentRow.t, prefs())
        if (prefs()[collapsed]) await put(collapsed, false)
      }
      await refresh()
    }
  })
}
/** Lets a thread be dragged onto another thread to nest, onto its project header/top level to unnest, and (when in
 *  Manual order inside a section) onto the top or bottom edge of a sibling to reorder. Reads `prefs().sort` live so
 *  switching sort modes without redrawing the DOM works immediately. */
function nestableThread(line: HTMLElement, row: Row, section?: Section) {
  line.draggable = true
  const clear = () => line.classList.remove('drop-before', 'drop-after', 'drop-into', 'drop-invalid')
  const manualKind = () => section && prefs().sort === 'manual' ? 'thread:' + section.id : ''
  const orderId = () => threadOrderId(row.g, row.t, prefs())
  line.ondragstart = e => {
    const kind = manualKind()
    dragging = { kind: kind || 'nest', id: kind ? orderId() : row.t.key, thread: { g: row.g, t: row.t } }
    e.dataTransfer?.setData('text/plain', row.t.key)
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
    line.classList.add('dragging')
  }
  line.ondragend = () => {
    dragging = undefined
    line.classList.remove('dragging')
    main.classList.remove('drop-unnest')
    draw()
  }
  line.ondragover = e => {
    if (!dragging?.thread) return
    if (dragging.thread.t.key === row.t.key) return
    e.preventDefault()
    e.stopPropagation()
    main.classList.remove('drop-unnest')
    const kind = manualKind()
    if (kind && dragging.kind === kind && dragging.id !== orderId()) {
      const rect = line.getBoundingClientRect()
      const ratio = (e.clientY - rect.top) / (rect.height || 1)
      if (ratio < 0.25 || ratio > 0.75) {
        line.classList.remove('drop-into', 'drop-invalid')
        line.classList.toggle('drop-before', ratio < 0.25)
        line.classList.toggle('drop-after', ratio > 0.75)
        return
      }
    }
    line.classList.remove('drop-before', 'drop-after')
    line.classList.add('drop-into')
    line.classList.toggle('drop-invalid', !canNestOnto(dragging.thread, row))
  }
  line.ondragleave = clear
  line.ondrop = e => {
    const moved = dragging
    if (!moved?.thread || moved.thread.t.key === row.t.key) return
    e.preventDefault()
    e.stopPropagation()
    const before = line.classList.contains('drop-before'), after = line.classList.contains('drop-after')
    clear()
    const kind = manualKind()
    if (kind && section && moved.kind === kind && (before || after)) {
      const peers = section.rows.map(r => threadOrderId(r.g, r.t, prefs()))
      const ids = peers.filter(x => x !== moved.id)
      ids.splice(ids.indexOf(orderId()) + (after ? 1 : 0), 0, moved.id)
      saveOrder(threadOrderKey(section.id), ids)
    } else nestDrop(moved.thread.t.key, row.t.key, row)
  }
}
/** Marks a project, workspace or top-level header as an unnest drop target for a dragged nested subthread. */
function unnestTarget(line: HTMLElement, allow: (moved: { g: Group; t: Thread }) => boolean) {
  const clear = () => line.classList.remove('drop-unnest', 'drop-invalid')
  line.addEventListener('dragover', e => {
    if (!dragging?.thread?.t.parentKey) return
    e.preventDefault()
    e.stopPropagation()
    main.classList.remove('drop-unnest')
    line.classList.add('drop-unnest')
    line.classList.toggle('drop-invalid', !allow(dragging.thread))
  })
  line.addEventListener('dragleave', clear)
  line.addEventListener('drop', e => {
    const moved = dragging?.thread
    if (!moved?.t.parentKey) return
    e.preventDefault()
    e.stopPropagation()
    clear()
    if (allow(moved)) nestDrop(moved.t.key, null)
    else { warning = 'Drop onto its own project header or the top level to unnest.'; showStatus() }
  })
}
main.addEventListener('dragover', e => {
  if (!dragging?.thread?.t.parentKey) return
  e.preventDefault()
  main.classList.add('drop-unnest')
})
main.addEventListener('dragleave', e => {
  if (e.target === main) main.classList.remove('drop-unnest')
})
main.addEventListener('drop', e => {
  const moved = dragging?.thread
  main.classList.remove('drop-unnest')
  if (!moved?.t.parentKey) return
  e.preventDefault()
  nestDrop(moved.t.key, null)
})
/** Lets a row be dragged above or below its peers of the same kind, as in the Codex and T3 Code sidebars. */
function reorderable(line: HTMLElement, kind: string, id: string, peers: () => string[], save: (ids: string[]) => void) {
  line.draggable = true
  const clear = () => line.classList.remove('drop-before', 'drop-after')
  line.ondragstart = e => {
    dragging = { kind, id }
    e.dataTransfer?.setData('text/plain', id)
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
    line.classList.add('dragging')
  }
  line.ondragend = () => {
    dragging = undefined
    line.classList.remove('dragging')
    draw()
  }
  line.ondragover = e => {
    if (dragging?.kind !== kind || dragging.id === id) return
    e.preventDefault()
    const after = e.offsetY > line.clientHeight / 2
    line.classList.toggle('drop-after', after)
    line.classList.toggle('drop-before', !after)
  }
  line.ondragleave = clear
  line.ondrop = e => {
    const moved = dragging
    if (moved?.kind !== kind || moved.id === id) return
    e.preventDefault()
    const after = line.classList.contains('drop-after')
    clear()
    const ids = peers().filter(x => x !== moved.id)
    ids.splice(ids.indexOf(id) + (after ? 1 : 0), 0, moved.id)
    save(ids)
  }
}
type Status = ReturnType<typeof aggregateStatus>
const statusLabels = { attention: 'Needs attention', waiting: 'Waiting for input', working: 'Working', unread: 'Unread' } as const
/** The status a folded section or project shows in its trailing slot (Codex: input > approval > error > working >
 *  unread), drawn like a thread row's. */
function statusTrail(status: Status) {
  const trail = el('span', 'trail')
  if (status) trail.append(status === 'unread' ? unreadDot() : indicator(status, statusLabels[status]))
  return trail
}
/** A section header's chevron: right and always shown while folded, down and shown on hover while open (Codex). */
function chevron(open: boolean) {
  const svg = icon(open ? 'down' : 'right')
  svg.classList.add('chevron')
  return svg
}
/** Folds or unfolds a section. Folding a project (or folder) also puts its lists back to their first rows. */
function toggleFold(s: Section, open: boolean, block?: ProjectBlock) {
  void perform(async () => {
    const folded = listPref(prefs(), 'folded')
    await put('folded', JSON.stringify(open ? [...folded, s.id] : folded.filter(k => k !== s.id)))
    if (open && s.label && !s.custom && !['pinned', 'todo', 'projects'].includes(s.id)) {
      await resetRows((block ?? [s]).map(x => x.id))
    }
  })
}
/** A list-level Show more or Show less (a user section's or the Projects section's), at the project labels' column. */
function listButton(text: string, label: string, click: () => void) {
  const b = button(text, 'more-rows list-more', click)
  b.setAttribute('aria-label', label)
  return b
}
/** Draws a section's header and, unless it is folded, its rows. `contents` are the rows a folded header summarises
 *  in its status (a user section's or the Projects section's are its projects' rows). */
function drawSection(s: Section, into: HTMLElement, contents: Row[] = s.rows, block?: ProjectBlock) {
  const folded = listPref(prefs(), 'folded')
  const searching = !!input.value.trim()
  const isOlder = s.older !== undefined
  const open = isOlder ? !!prefs()[olderOpen] : !s.label || searching || !folded.includes(s.id),
    g = s.group
  const location = g || (prefs().group === 'folder' && s.id !== 'pinned' && s.id !== 'todo' ? s.rows[0]?.g : undefined)
  if (s.label) {
    const line = el('div', 'line group' + (s.depth ? ' nested' : ''))
    line.dataset.row = s.id
    line.style.setProperty('--level', String(s.depth))
    const title = button('', 'name', () => {
      if (isOlder) setPref(olderOpen, !open)
      else if (!searching) toggleFold(s, open, block)
    })
    title.setAttribute('aria-expanded', String(open))
    title.title = isOlder
      ? (open ? 'Hide ' : 'Show ') + s.older + ' project' + (s.older === 1 ? '' : 's') + ' with no thread in the last ' + idleDays(prefs()) + ' days'
      : (open ? 'Collapse ' : 'Expand ') + s.label
    const custom = s.custom ? customSections(prefs()).find(c => c.id === s.custom) : undefined
    if (custom && renamingSection === custom.id) {
      line.append(sectionNameEditor(custom))
      into.append(line)
      return
    }
    const head = isOlder || !!custom || s.id === 'pinned' || s.id === 'todo' || s.id === 'projects'
    if (head) {
      line.classList.add('section-head')
      title.append(el('span', '', s.label), chevron(open))
    } else title.append(
      icon(
        g && prefs()[projectPin(g)]
          ? 'pin'
          : s.id.startsWith('connection:')
            ? 'host'
            : g?.checkout ? 'worktree' : open ? 'folderOpen' : 'folder'
      ),
      el('span', '', s.label)
    )
    if (custom && !open) title.title += ' (' + (s.members ?? 0) + ' project' + (s.members === 1 ? '' : 's') + ')'
    if (g?.path && !s.workspace) title.title += '\n' + g.path
    const reason = g && !s.workspace && prefs().view === 'hidden' ? hiddenReason(g, prefs()) : null
    if (reason) title.title += '\n' + hideReasons[reason] + (isDiscovered(g!) ? ' · found in agent history' : ' · Orca project')
    if (g?.checkout) title.title += '\nWorktree · ' + g.checkout.root
    if (location && location.host !== 'local') {
      const computer = computerName(location)
      title.append(locationMark('host', computer, hostDetail(location), location.offline))
      title.setAttribute('aria-label', s.label + ' on ' + computer + (location.offline ? ', offline' : ''))
      title.title += '\n' + hostDetail(location)
    }
    line.append(title)
    if (!open && s.id !== 'pinned') {
      const status = aggregateStatus(contents, prefs())
      line.append(statusTrail(status))
      if (status) title.setAttribute('aria-description', statusLabels[status])
    }
    if (g && (s.workspace || g.target) && g.host === 'local') {
      const where = s.workspace ? { workspace: s.workspace } : {}
      const create = (agent: string) => {
        void perform(async () => {
          let sessionId = pendingNewChats.get(s.id)
          if (!sessionId) {
            sessionId = newSessionId()
            pendingNewChats.set(s.id, sessionId)
          }
          warning = (await request('threads.new', { key: g.key, sessionId, agent, ...where })).notice
          if (warning) return
          pendingNewChats.delete(s.id)
          if (folded.includes(s.id)) await put('folded', JSON.stringify(folded.filter(id => id !== s.id)))
          await refresh()
          openedHere('', g.host, sessionId)
        })
      }
      const add = iconButton('add', 'New thread in ' + s.label, () => {
        if (pop.active) return pop.close(true)
        request('threads.agents', { key: g.key, ...where }).then(({ agents }) => {
          if (!agents.length) throw new Error('Install an agent that Orca can chat with first.')
          if (add.isConnected) pop.open(add, agents.map(a => ({ label: a.name + (a.surface === 'terminal' ? ' · Terminal' : '') + (a.default ? ' (default)' : ''), icon: () => agentMark(a.id), run: () => create(a.id) })))
        }).catch(e => { warning = message(e); draw() })
      })
      add.setAttribute('aria-haspopup', 'menu')
      line.append(add)
    }
    if (custom) menuButton(line, 'Actions for ' + s.label, () => sectionMenu(custom))
    if (s.id === 'pinned') menuButton(line, 'Pinned options', () => sortOrderMenu('pinnedSort'))
    if (s.id === 'todo') menuButton(line, 'To-do options', () => sortOrderMenu('todoSort'))
    if (s.id === 'projects') {
      menuButton(line, 'Projects options', projectsMenu)
      if (!searching) unnestTarget(line, () => true)
    }
    if (g && s.workspace && !searching) unnestTarget(line, moved => moved.g.key === g.key && moved.t.workspace === s.workspace)
    if (g && !s.workspace) {
      menuButton(line, 'Actions for ' + s.label, () => projectMenu(g))
      if (!searching) {
        reorderable(line, 'project', g.key, projectKeys, ids => saveOrder(projectOrder, ids))
        unnestTarget(line, moved => moved.g.key === g.key)
      }
    }
    into.append(line)
  }
  if (!open || isOlder) return
  const saves = savesRows(s)
  const extra = saves ? savedRows(s.id) : extraRows.get(s.id) ?? 0
  const showComputer = !location && !s.id.startsWith('connection:')
  const inFolder = !!s.label && !s.custom && s.id !== 'pinned' && s.id !== 'todo'
  const level = inFolder ? s.depth + 1 : 0
  if (s.pinnedOnly && !s.rows.length) {
    const note = el('div', 'empty-note', 'Chats in Pinned')
    note.style.setProperty('--level', String(s.depth + 1))
    into.append(note)
    return
  }
  const rows = visibleRows(s.rows, rowLimit(s.id, String(prefs().group || '')) + extra)
  for (const row of rows) drawThread(row, s.id, level, into, showComputer, s)
  if (rows.hidden > 0) {
    const more = button('Show more', 'more-rows', () => {
      if (saves) void perform(() => put('expanded:' + s.id, String(extra + moreRows)))
      else {
        extraRows.set(s.id, extra + moreRows)
        draw()
      }
    })
    more.style.setProperty('--level', String(Math.max(level, 1)))
    into.append(more)
  }
}
/** Draws project blocks: a folded project hides its nested workspaces too, and its header sums up all of them. */
function drawBlocks(blocks: ProjectBlock[], into: HTMLElement) {
  const folded = listPref(prefs(), 'folded')
  const searching = !!input.value.trim()
  for (const block of blocks) {
    const [head, ...nested] = block
    drawSection(head, into, block.flatMap(s => s.rows), block)
    if (searching || !head.label || !folded.includes(head.id)) for (const s of nested) drawSection(s, into)
  }
}
function drawList(parts: SidebarLayout, content: HTMLElement) {
  const p = prefs()
  const searching = !!input.value.trim()
  const folded = listPref(p, 'folded')
  const isOpen = (id: string) => searching || !folded.includes(id)
  const rowsIn = (blocks: ProjectBlock[]) => blocks.flat().flatMap(s => s.rows)
  let first = true
  const part = (drawPart: () => void) => {
    const start = content.childElementCount
    drawPart()
    if (content.childElementCount === start) return
    if (!first) content.children[start].classList.add('gap')
    first = false
  }
  if (parts.pinned) part(() => drawSection(parts.pinned!, content))
  if (parts.todo) part(() => drawSection(parts.todo!, content))
  for (const { head, blocks } of parts.custom) part(() => {
    drawSection(head, content, rowsIn(blocks))
    if (!isOpen(head.id) || (!!head.custom && renamingSection === head.custom)) return
    if (searching) return drawBlocks(blocks, content)
    const key = 'expanded:' + head.id
    const capped = capBlocks(blocks, customSectionLimit, p[key] === true, true)
    drawBlocks(capped.shown, content)
    if (capped.hidden > 0) content.append(listButton('Show more', 'Show more in ' + head.label, () => setPref(key, true)))
    else if (capped.canShowLess) content.append(listButton('Show less', 'Show less in ' + head.label, () => setPref(key, false)))
  })
  if (parts.projects.length) part(() => {
    drawSection({ id: 'projects', label: 'Projects', rows: [], depth: 0 }, content, rowsIn(parts.projects))
    if (!isOpen('projects')) return
    if (searching) return drawBlocks(parts.projects, content)
    const capped = capBlocks(parts.projects, projectListLimit, p.projectsExpanded === true, false)
    drawBlocks(capped.shown, content)
    if (capped.hidden > 0) content.append(listButton('Show more', 'Show more projects', () => setPref('projectsExpanded', true)))
  })
  const older = parts.older
  if (older) part(() => {
    drawSection(older.head, content, rowsIn(older.blocks))
    if (p[olderOpen]) drawBlocks(older.blocks, content)
  })
  if (parts.flat.length) part(() => {
    const capped = searching ? { shown: parts.flat, hidden: 0 }
      : capBlocks(parts.flat, projectListLimit, groupsExpanded, false)
    for (const s of capped.shown) drawSection(s, content)
    if (capped.hidden > 0) content.append(listButton('Show more', 'Show more groups', () => {
      groupsExpanded = true
      draw()
    }))
  })
}
/** The rows in view, top first, each with its offset and the row listed above it. None at the top of the list, where
 *  new rows and messages push the list down as usual. */
function rowsInView() {
  if (scrollY <= 0) return []
  const lines = Array.from(main.querySelectorAll<HTMLElement>('[data-row]'))
  const top = header.getBoundingClientRect().bottom
  const seen: { id: string; top: number; above: string }[] = []
  for (const [i, line] of lines.entries()) {
    const r = line.getBoundingClientRect()
    if (r.bottom <= top) continue
    if (r.top >= innerHeight) break
    seen.push({ id: line.dataset.row!, top: r.top, above: lines[i - 1]?.dataset.row ?? '' })
  }
  return seen
}
/** Scrolls so the first of those rows still under the same row keeps its offset. A row that moved, or that a new row
 *  now sits above, does not drag the list with it. Redrawing replaces every row, so the browser's own anchoring
 *  cannot do this, and the status line above the list would push it down too. */
function keepInView(seen: ReturnType<typeof rowsInView>) {
  if (!seen.length) return
  const lines = Array.from(main.querySelectorAll<HTMLElement>('[data-row]'))
  const now = new Map(lines.map((line, i) => [line.dataset.row!, { line, above: lines[i - 1]?.dataset.row ?? '' }]))
  const anchor = seen.find(s => now.get(s.id)?.above === s.above) ?? seen.find(s => now.has(s.id))
  if (!anchor) return
  const shift = now.get(anchor.id)!.line.getBoundingClientRect().top - anchor.top
  if (Math.abs(shift) >= 1) scrollBy(0, shift)
}
function draw() {
  const seen = rowsInView()
  showStatus()
  main.classList.toggle('stale', searchPending)
  if (searchPending) main.setAttribute('aria-busy', 'true')
  else main.removeAttribute('aria-busy')
  if (dragging || pop.active || (edit && main.querySelector('.editor')?.contains(document.activeElement))) return keepInView(seen)
  const parts = currentParts()
  document.body.classList.toggle('color-icons', !!prefs().colorIcons)
  const content = el('div')
  drawList(parts, content)
  if (isEmpty(parts)) content.append(placeholder())
  if (nextCursor)
    content.append(
      button('More search results', 'more-rows', () => {
        const cursor = nextCursor
        nextCursor = undefined
        void transcriptSearch(searchId, input.value.trim(), cursor)
      })
    )
  // Most refreshes change nothing: the rows stay as they are, with their hover, focus and flash, and their scroll.
  if (content.innerHTML !== main.firstElementChild?.innerHTML) {
    currentLayout = parts
    const focused = document.activeElement
    const rowId =
      focused instanceof HTMLButtonElement ? focused.closest<HTMLElement>('[data-row]')?.dataset.row : undefined
    const kind = focused instanceof HTMLButtonElement ? focused.className : ''
    main.replaceChildren(content)
    if (rowId) {
      const row = main.querySelector<HTMLElement>('[data-row="' + CSS.escape(rowId) + '"]')
      const replacement = Array.from(row?.querySelectorAll('button') || []).find((b) => b.className === kind)
      replacement?.focus({ preventScroll: true })
    }
  }
  reveal.setAttribute('aria-disabled', String(!data.groups.some(g => g.threads.some(t => isActive(t, g)))))
  keepInView(seen)
  edges()
}
const header = document.querySelector('header')!
/** The header's hairline shows once the list scrolls under it; the bottom fade while more rows lie below. */
function edges() {
  const scrolled = scrollY > 0
  header.classList.toggle('scrolled', scrolled)
  main.classList.toggle('scrolled', scrolled)
  document.body.classList.toggle('more-below', scrollY + innerHeight < document.documentElement.scrollHeight - 2)
}
addEventListener('scroll', edges, { passive: true })
addEventListener('resize', edges)
orca.plugin.on('threads.changed', () => {
  if (!document.hidden) void refresh()
})
// A new subscriber is first sent the current workspace, which the initial load already covers.
let subscribed = false
orca.on('workspace.changed', () => {
  void syncActive(true)
  if (subscribed && !document.hidden) void refresh()
  subscribed = true
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return
  void refresh()
  void syncActive(true)
})
setInterval(() => {
  if (!document.hidden) void syncActive()
}, 1500)
// Draw the loading rows at once; the first list can take seconds while Orca scans its history.
draw()
void refresh().then(() => syncActive(true))
