import type { PluginRequests } from 'orca'
import type { Group, Snapshot, Thread } from './model'
import { customSections, customSectionsKey, formatAge, isArchived, listPref, pinOrder, projectOrder, projectPin, projectSection, projectSort, rowPref, sections, threadPin, type CustomSection, type Row, type Section } from './navigation'
import { mergeGroups } from './pages'
import { controls, type Entry, type MenuItem } from './sidebar-menu'
import { followSidebarColour } from './surface'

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
  folder: 'M2 5h5l1.8 2H16v7H2zm0 2h14',
  pin: 'm6 3 7 0-1 4 2 3H5l2-3zm3 7v5',
  more: 'M3 9h.4m5.4 0h.4m5.4 0h.4',
  add: 'M9 3v12M3 9h12',
  down: 'm5 7 4 4 4-4',
  right: 'm7 5 4 4-4 4',
  host: 'M2 3h14v9H2zm4 12h6m-3-3v3',
  clock: 'M16 9a7 7 0 1 1-14 0 7 7 0 1 1 14 0M9 5v4l3 2',
  working: 'M9 2a7 7 0 1 1-7 7',
  attention: 'M9 2.5 16 15H2zM9 7v3.5m0 2h.01',
  waiting: 'M2.5 3.5h13v8.5h-7L5 15v-3H2.5z',
  done: 'm3.5 9 3.5 3.5 7-7'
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
// Orca's own marks and names, sent by the worker from the installed Orca (orca-assets.ts).
let marks: { labels?: Record<string, string>; svgs?: Record<string, string>; images?: Record<string, string>; letter?: string } = {}
const agentName = (agent: string) => marks.labels?.[agent] || agent || 'Agent'
const fallbackLetter = '<svg width="14" height="14" viewBox="0 0 14 14" xmlns="http://www.w3.org/2000/svg"><rect width="14" height="14" rx="3" fill="currentColor" fill-opacity="0.2"></rect><text x="7" y="10.5" text-anchor="middle" font-size="8.5" fill="currentColor" font-weight="700" font-family="system-ui, -apple-system, sans-serif">{letter}</text></svg>'
/** The agent's mark exactly as Orca's Sessions & History draws it (see orca-assets.ts). */
function agentMark(agent: string) {
  const holder = el('span', 'agent-mark')
  holder.title = agentName(agent)
  holder.setAttribute('aria-hidden', 'true')
  if (marks.images?.[agent]) {
    const img = el('img')
    img.src = marks.images[agent]
    img.alt = ''
    img.width = img.height = 14
    img.style.borderRadius = '2px'
    holder.append(img)
  } else {
    const letter = agentName(agent).charAt(0).toUpperCase().replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`)
    holder.innerHTML = marks.svgs?.[agent] || (marks.letter || fallbackLetter).replace('{letter}', letter)
  }
  return holder
}
function iconButton(kind: keyof typeof paths, label: string, click: () => void) {
  const b = button('', 'icon ' + kind, click, label)
  b.setAttribute('aria-label', label)
  b.append(icon(kind))
  return b
}
function indicator(kind: keyof typeof paths, label: string) {
  const item = el('span', 'indicator ' + kind)
  item.setAttribute('role', 'img')
  item.setAttribute('aria-label', label)
  item.title = label
  item.append(icon(kind))
  return item
}
function activity(t: Thread) {
  if (t.taskPhase) return
  switch (t.state) {
    case 'working': case 'running': return indicator('working', 'Working')
    case 'blocked': case 'attention': return indicator('attention', 'Needs attention')
    case 'waiting': return indicator('waiting', 'Waiting for input')
    case 'failed': case 'error': return indicator('attention', 'Failed')
    case 'done': case 'completed':
      if (t.outcome === 'failure') return indicator('attention', 'Failed')
      if (t.outcome === 'interruption' || t.outcome === 'cancellation') return indicator('attention', 'Stopped')
      if (t.parentKey && (!t.outcome || t.outcome === 'success')) return indicator('done', 'Completed')
  }
}
function request<K extends keyof PluginRequests>(
  name: K,
  input: PluginRequests[K]['input']
): Promise<PluginRequests[K]['output']> {
  const send: <T extends keyof PluginRequests>(
    name: T,
    input: PluginRequests[T]['input'],
    options: { timeoutMs: number }
  ) => Promise<PluginRequests[T]['output']> = orca.plugin.request
  return send(name, input, { timeoutMs: 120000 })
}
const main = document.querySelector('main')!
const status = document.querySelector<HTMLElement>('#status')!
const historyAccess = document.querySelector<HTMLElement>('#history-access')!
let choosingHistory = false
const filter = document.querySelector<HTMLButtonElement>('#filter')!
const find = document.querySelector<HTMLButtonElement>('#find')!
const box = document.querySelector<HTMLElement>('#searchbox')!
const input = document.querySelector<HTMLInputElement>('#query')!
const pop = controls(document.querySelector<HTMLElement>('#menu')!)
let data: Snapshot = { groups: [], notices: [], prefs: {} }
let busy = false,
  loaded = false,
  // The row last opened here: its key until the list reloads, then the native chat Orca opened for it.
  active = '',
  activeChat = '',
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
const limits = new Map<string, number>()
let groupLimit = 10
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
    : view === 'unread' ? 'No unread threads' : view === 'archived' ? 'No archived threads' : 'No threads yet')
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
const busyStates = new Set(['working', 'running', 'blocked', 'waiting'])
// Like Codex, a chat that finishes while you are elsewhere shows the unread dot until you open it.
async function markFinished(previous: Snapshot) {
  const before = new Map(previous.groups.flatMap(g => g.threads.map(t => [t.key, t.state])))
  for (const g of data.groups) for (const t of g.threads) {
    if (isActive(t) || t.observed || !busyStates.has(before.get(t.key) ?? '') || busyStates.has(t.state)) continue
    const k = rowPref('unread', g, t, prefs())
    if (!prefs()[k]) await put(k, true).catch(() => undefined)
  }
}
const isActive = (t: Thread) => t.key === active || (!!activeChat && t.nativeId === activeChat)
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
async function put(key: string, value: string | boolean) {
  await request('threads.pref', { key, value })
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
    if (key === 'group' || key === 'sort' || key === 'projects' || key === 'view') {
      limits.clear()
      groupLimit = 10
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
filter.onclick = () => {
  const byProject = !prefs().group || prefs().group === 'project' || prefs().group === 'workspace'
  const sortProjects: MenuItem = {
    label: 'Sort projects by',
    children: ([['recent', 'Last updated'], ['manual', 'Manual order'], ['name', 'Alphabetical']] as const).map(([value, label]) => ({
      label, checked: projectSort(prefs()) === value, run: () => setPref('projects', value)
    }))
  }
  const chatSort = prefs().sort === 'name' || prefs().sort === 'created' ? String(prefs().sort) : 'recent'
  pop.open(filter, [
    picker('Organize sidebar', 'group', 'project', [
      ['project', 'By project'],
      ['folder', 'By folder'],
      ['connection', 'By connection'],
      ['all', 'Recents'],
      ['workspace', 'By workspace'],
      ['agent', 'By agent']
    ]),
    ...(byProject ? [sortProjects, { label: 'New section…', run: () => void newSection() }] : []),
    {
      label: 'Sort chats by',
      children: ([['recent', 'Last updated'], ['created', 'Created'], ['name', 'Alphabetical']] as const).map(([value, label]) => ({
        label, checked: chatSort === value, run: () => setPref('sort', value)
      }))
    },
    picker('Show', 'view', 'all', [
      ['all', 'All chats'],
      ['unread', 'Unread'],
      ['archived', 'Archived']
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
  limits.clear()
  groupLimit = 10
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
find.onclick = () => searchToggle(box.hidden)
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
function actionButton(line: HTMLElement, label: string, menu: () => Entry[]) {
  const b = iconButton('more', 'Actions for ' + label, () => pop.open(b, menu()))
  b.setAttribute('aria-haspopup', 'menu')
  line.append(b)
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
    brief = action === 'brief' ? { key: row.t.key, text: reply.brief || 'Empty chat' } : undefined
    if (action !== 'brief') await refresh()
  })
}
function menus(row: Row, parent: string): Entry[] {
  const { g, t } = row,
    p = prefs(),
    pin = threadPin(g, t, p),
    unread = rowPref('unread', g, t, p),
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
    { label: 'Rename', run: () => retitle(row, parent) },
    { label: p[unread] ? 'Mark as read' : 'Mark as unread', run: () => setPref(unread, !p[unread]) }
  ]
  if (t.reference)
    entries.push({ label: 'Continue in CLI', run: () => void perform(async () => {
      warning = (await request('threads.continueCli', { key: t.key })).notice
    }) })
  entries.push({ label: 'Copy', children: copies })
  if (g.host === 'local' && t.workspace)
  entries.push(null, {
    label: archived ? 'Unarchive' : 'Archive',
    run: () => setPref(archive, !archived)
  })
  return entries
}
function drawThread(row: Row, parent: string, depth: number, into: HTMLElement) {
  const { t, g, children } = row,
    key = t.key,
    p = prefs()
  const line = el('div', 'line thread' + (isActive(t) ? ' current' : '') + (t.blocked ? ' blocked' : ''))
  line.dataset.row = JSON.stringify([parent, key])
  line.style.setProperty('--depth', String(depth))
  if (!depth) line.classList.add('top')
  const select = button(
    '',
    'name',
    () => {
      if (t.taskPhase) {
        void task(row, 'brief')
        return
      }
      void perform(async () => {
        const r = await request('threads.open', { key })
        warning = r.notice
        if (!warning) {
          active = key
          activeChat = r.sessionId || t.nativeId || ''
          const k = rowPref('unread', g, t, p)
          if (p[k]) await put(k, false)
        }
      })
    },
    t.blocked ? t.title + ' — ' + t.blocked : t.title
  )
  const descriptions = [agentName(t.agent)]
  select.append(agentMark(t.agent), el('span', '', t.title))
  if (p[rowPref('unread', g, t, p)]) {
    select.append(el('i', 'dot'))
    descriptions.push('Unread')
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
  const state = activity(t)
  line.append(select)
  if (state) {
    line.append(state)
    descriptions.push(state.title)
  }
  if (t.schedule) {
    const labels = {run: 'Scheduled task run', attached: 'Scheduled task attached', paused: 'Scheduled task paused'}
    line.append(indicator('clock', labels[t.schedule]))
    descriptions.push(labels[t.schedule])
  }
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
    if (!state && t.observed)
      line.append(el('span', 'meta', t.state))
    if (p.times && t.time) {
      const age = el('time', 'meta', formatAge(t.time))
      age.dateTime = new Date(t.time).toISOString()
      age.title = new Date(t.time).toLocaleString()
      line.append(age)
    }
    if (!t.observed) actionButton(line, t.title, () => menus(row, parent))
  }
  if (parent === 'pinned' && !searching) {
    const pins = () => projectSections.find(s => s.id === 'pinned')?.rows.map(r => threadPin(r.g, r.t, prefs())) ?? []
    reorderable(line, 'pin', threadPin(g, t, p), pins, ids => saveOrder(pinOrder, ids))
  }
  into.append(line)
  if (edit?.key === key && edit.parent === parent) into.append(editor(row))
  if (brief?.key === key) into.append(el('div', 'brief', brief.text))
  if (open) for (const c of children) drawThread(c, key, depth + 1, into)
}
let projectSections: Section[] = []
// Projects in their current order. Moving one, by menu or by dragging, switches projects to manual order.
const projectKeys = () => [...new Set(projectSections.flatMap(s => s.group && s.depth === 0 ? [s.group.key] : []))]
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
let dragging: { kind: string; id: string } | undefined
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
function drawSection(s: Section, into: HTMLElement) {
  const folded = listPref(prefs(), 'folded')
  const searching = !!input.value.trim()
  const open = !s.label || searching || !folded.includes(s.id),
    g = s.group
  if (s.label) {
    const line = el('div', 'line group')
    line.dataset.row = s.id
    line.style.setProperty('--depth', String(s.depth))
    const title = button('', 'name', () => {
      if (!searching) setPref('folded', JSON.stringify(open ? [...folded, s.id] : folded.filter((k) => k !== s.id)))
    })
    title.setAttribute('aria-expanded', String(open))
    title.title = (open ? 'Collapse ' : 'Expand ') + s.label
    const custom = s.custom ? customSections(prefs()).find(c => c.id === s.custom) : undefined
    if (custom && renamingSection === custom.id) {
      line.append(sectionNameEditor(custom))
      into.append(line)
      return
    }
    // Pinned is a section like the user's own: plain muted text, no icon, and its rows sit unindented.
    const head = custom || s.id === 'pinned'
    if (head) line.classList.add('section-head')
    if (head) title.append(el('span', '', s.label))
    else title.append(
      icon(
        g && prefs()[projectPin(g)]
          ? 'pin'
          : s.id.startsWith('connection:')
            ? 'host'
            : 'folder'
      ),
      el('span', '', s.label)
    )
    line.append(title)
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
          active = ''
          activeChat = sessionId
        })
      }
      // Like Orca's own new-chat button: pick the agent, Orca's default first.
      // Not through perform(): its redraw would replace the button the menu opens from.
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
    if (custom) actionButton(line, s.label, () => sectionMenu(custom))
    if (g && !s.workspace) {
      actionButton(line, s.label, () => projectMenu(g))
      if (!searching) reorderable(line, 'project', g.key, projectKeys, ids => saveOrder(projectOrder, ids))
    }
    into.append(line)
  }
  if (!open) return
  const limit = limits.get(s.id) ?? 8
  for (const row of s.rows.slice(0, limit)) drawThread(row, s.id, s.depth + (s.label && s.id !== 'pinned' ? 1 : 0), into)
  if (s.rows.length > limit)
    into.append(
      button('Show more', 'more-rows', () => {
        limits.set(s.id, limit + 8)
        draw()
      })
    )
}
function draw() {
  showStatus()
  main.classList.toggle('stale', searchPending)
  if (searchPending) main.setAttribute('aria-busy', 'true')
  else main.removeAttribute('aria-busy')
  if (dragging || pop.active || (edit && main.querySelector('.editor')?.contains(document.activeElement))) return
  const list = sections(data.groups, prefs(), input.value, hits)
  projectSections = list
  const content = el('div')
  for (const section of list.slice(0, groupLimit)) drawSection(section, content)
  if (!list.length) content.append(placeholder())
  if (list.length > groupLimit)
    content.append(
      button('Show more groups', 'more-rows', () => {
        groupLimit += 10
        draw()
      })
    )
  if (nextCursor)
    content.append(
      button('More search results', 'more-rows', () => {
        const cursor = nextCursor
        nextCursor = undefined
        void transcriptSearch(searchId, input.value.trim(), cursor)
      })
    )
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
orca.plugin.on('threads.changed', () => {
  if (!document.hidden) void refresh()
})
// A new subscriber is first sent the current workspace, which the initial load already covers.
let subscribed = false
orca.on('workspace.changed', () => {
  if (subscribed && !document.hidden) void refresh()
  subscribed = true
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refresh()
})
followSidebarColour()
// Draw the loading rows at once; the first list can take seconds while Orca scans its history.
draw()
void request('threads.assets', undefined).then(reply => { marks = reply || {}; draw() }).catch(() => undefined)
void refresh()
