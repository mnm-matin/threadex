import { rowPref } from './navigation'
import { library, live, withLibrary, type Library } from './library'
import { sweep } from './relay'
import { readCatalog, readOpenTabs, type Catalog } from './history'
import { catalogPages, type Page } from './pages'
import type { OrcaWorkerApi } from 'orca/worker'
import { copyText, runOrca } from './cli'
import { adoptedSession, antigravityReferencePrompt, openNativeChat } from './open-chat'
import { launchMenu } from './launch-menu'
import { orcaAssets } from './orca-assets'
import { setupSubthreads } from './subthreads'
import { addSchedule, groupThreads, reference, type Group, type History, type LiveWorkspace, type Snapshot, type Thread } from './model'

type Inventory = { worktrees: LiveWorkspace[]; truncated?: boolean }
type Installed = { agents: { id: string; name: string; default?: boolean }[] }

export function threadWorker(orca: OrcaWorkerApi, cli = runOrca, store = library, historySource = readCatalog, direct = openNativeChat, tabSource = readOpenTabs, subthreads = setupSubthreads) {
  let snapshot: Snapshot = { groups: [], notices: [] }
  let loading: Promise<Page> | undefined
  let acting = false
  let revision = 0
  const editions = new Map<number, Page[]>()
  let firstSeen = new Map<string, number>()
  // The catalog behind the current list. `at` is 0 once it is stale; its records still describe the listed rows.
  let cached: { catalog: Catalog; at: number } | undefined
  let ownWrite = 0

  async function recentHistory(notices: string[]): Promise<Catalog> {
    try { return await orca.host.call('agent.listSessions', { limit: 200 }) } catch {
      notices.push('Agent Session History could not be loaded.')
      return { sessions: [] }
    }
  }

  async function historyForView(force: boolean, fullHistory: boolean, notices: string[]): Promise<Catalog> {
    if (!orca.grantedCapabilities.includes('history:read')) {
      notices.push('Session history access is off. Showing open threads.')
      return { sessions: [] }
    }
    if (!fullHistory) {
      cached = undefined
      return recentHistory(notices)
    }
    // Orca keeps its own scan cache, so a short reuse window only absorbs bursts of refreshes.
    if (cached && !force && Date.now() - cached.at < 10000) return cached.catalog
    try {
      const catalog = await historySource(force, orca.grantedCapabilities.includes('automation:read'))
      cached = { catalog, at: Date.now() }
      return catalog
    } catch {
      if (cached) {
        notices.push('History refresh failed. Showing the last loaded sessions.')
        return cached.catalog
      }
      notices.push('Full history is unavailable. Showing Orca’s recent sessions.')
      return recentHistory(notices)
    }
  }

  async function collect(force: boolean): Promise<Page> {
    const notices: string[] = []
    const state = store.read().catch((): Library => {
      notices.push('Thread preferences and links could not be loaded.')
      return { links: [], prefs: {} }
    })
    const [p, w, live, history, saved] = await Promise.all([
      orca.host.call('project.list', {}).catch(() => {
        notices.push('Project names are unavailable. Showing history by folder.')
        return { projects: [], truncated: false }
      }),
      orca.host.call('workspace.list', {}).catch(() => {
        notices.push('Workspace locations could not be loaded.')
        return { workspaces: [], truncated: false }
      }),
      cli<Inventory>(['worktree', 'ps', '--limit', '1000']).catch(() => {
        notices.push('Live threads could not be loaded. Refresh to retry.')
        return { worktrees: [], truncated: false }
      }),
      state.then(saved => historyForView(force, saved.prefs.fullHistory === true, notices)),
      state
    ])
    if (history.partial) notices.push('Orca reported a problem scanning some session history.')
    if (p.truncated || w.truncated || live.truncated) notices.push('Orca returned a partial project or workspace list.')
    const local = new Set(w.workspaces.filter(s => !s.hostId || s.hostId === 'local').map(s => s.id))
    for (const ws of live.worktrees) if (ws.hostId === 'local') local.add(ws.worktreeId)
    const opened = await tabSource([...local]).catch(() => ({ tabs: [], partial: true }))
    if (opened.partial) notices.push('Some open chat tabs could not be read.')
    // A blank chat sorts by when it appeared. Chats already open when the worker started have no such time.
    const now = revision ? Date.now() : 0
    firstSeen = new Map(opened.tabs.map(t => [t.sessionId, firstSeen.get(t.sessionId) ?? now]))
    snapshot = { groups: groupThreads(p.projects, w.workspaces, live.worktrees, history.sessions, saved.links,
      saved.pinned, opened.tabs, firstSeen, orcaAssets()?.chatAdopters), prefs: saved.prefs, notices }
    for (const group of snapshot.groups) {
      if (group.host !== 'local') continue
      for (const t of group.threads) {
        if (t.nativeId) addSchedule(t, history.scheduledChats?.[t.nativeId])
      }
    }
    const pages = catalogPages(snapshot, ++revision)
    editions.set(revision, pages)
    editions.delete(revision - 2)
    return pages[0]
  }
  function list(input?: { force?: boolean }) {
    loading ??= collect(!!input?.force).finally(() => { loading = undefined })
    return loading
  }
  // Open the chat first, then show its workspace as clicking it in Orca's left sidebar does. Orca selects the
  // chat's tab inside it. Showing an empty workspace first would make Orca add its default terminal.
  async function openIn(target: Parameters<typeof direct>[0]) {
    const chat = await direct(target)
    if (chat?.workspace) {
      await orca.host.call('workspace.open', { workspaceId: chat.workspace }).catch(() => undefined)
      // Showing a workspace restores the tab it last had selected, so select the chat again.
      await direct({ agent: target.agent, workspace: chat.workspace, nativeId: chat.sessionId }).catch(() => undefined)
    }
    if (cached) cached.at = 0
    return chat
  }
  // Add an unregistered folder as an Orca folder project (never a Git worktree) and return its workspace.
  async function register(folder: string): Promise<string> {
    await cli(['repo', 'add', '--path', folder, '--kind', 'folder'])
    const { workspaces } = await orca.host.call('workspace.list', {})
    const added = workspaces.find(w => (!w.hostId || w.hostId === 'local') && w.path.replace(/\/+$/, '') === folder.replace(/\/+$/, ''))
    if (!added) throw new Error('Orca added the folder but did not report its workspace. Refresh and try again.')
    // Orca upgrades a folder project that is a Git root to Git unless it has a workspace of its own; a named
    // same-folder workspace keeps it a folder.
    if (added.projectId) await cli(['worktree', 'create', '--repo', `id:${added.projectId}`, '--name', folder.replace(/\/+$/, '').split('/').pop() || 'Main'])
    return added.id
  }
  /** Why this row cannot be opened in Chat, if it cannot. */
  function unopenable(thread: Thread, group: Group) {
    if (thread.taskPhase) return thread.taskPhase === 'starting' ? 'Use Retry start to finish launching this chat.' : 'Start this task to open its chat.'
    if (thread.observed) return 'Orca reports this subagent’s status inside its parent chat.'
    if (thread.blocked) return thread.blocked
    if (group.host !== 'local') return 'Open this chat on its recording host.'
    if (!thread.nativeId && !thread.session) return 'This terminal has no saved conversation that Orca can open in Chat.'
    return ''
  }
  async function open(thread: Thread, group: Group) {
    if (thread.reference && group.host === 'local') return continueInChat(thread, group)
    const notice = unopenable(thread, group)
    if (notice) return { notice }
    const saved = thread.historyId ? cached?.catalog.sessions.find(h => h.historyId === thread.historyId) : undefined
    let workspace = thread.workspace || group.target || ''
    if (!workspace && !thread.nativeId) {
      const folder = thread.folder || group.path
      if (!folder) return { notice: 'Orca could not identify the folder for this chat.' }
      workspace = await register(folder)
    }
    const chat = await openIn({ agent: thread.agent, workspace, nativeId: thread.nativeId, session: thread.session,
      historyId: thread.historyId, filePath: saved?.filePath, codexHome: saved?.codexHome })
    return { notice: '', sessionId: chat?.sessionId }
  }

  /**
   * An Antigravity app transcript continues in a new Antigravity chat whose first message points it at the transcript.
   * The chat's ID comes from the transcript's, so opening the row again reopens that same chat.
   */
  async function continueInChat(thread: Thread, group: Group) {
    const path = cached?.catalog.sessions.find(h => h.historyId === thread.historyId)?.filePath
    if (!path) return { notice: 'Orca has no saved transcript for this conversation.' }
    let workspace = thread.workspace || group.target || ''
    if (!workspace) {
      const folder = thread.folder || group.path
      if (!folder) return { notice: 'Orca could not identify the folder for this conversation.' }
      workspace = await register(folder)
    }
    const chat = await openIn({ agent: 'antigravity', workspace, newSessionId: adoptedSession('antigravity-continue:' + thread.historyId),
      firstMessage: antigravityReferencePrompt(path) })
    if (chat?.sessionId) await cli(['chat', 'rename', '--session', chat.sessionId, '--name', thread.title]).catch(() => undefined)
    return { notice: '', sessionId: chat?.sessionId }
  }

  // One action at a time: Orca selects a single tab, and two opens would race for it.
  async function act<T>(action: () => Promise<T>) {
    if (acting) throw new Error('Another action is still running.')
    acting = true
    try { return await action() } finally { acting = false }
  }
  const noticed = (action: () => Promise<string>) => act(async () => ({ notice: await action() }))
  orca.panels.handle('threads.list', list)
  // Orca's own agent marks and names, read from the installed app; the panel may only show data: images.
  orca.panels.handle('threads.assets', () => {
    const assets = orcaAssets()
    return assets ? { labels: assets.labels, svgs: assets.svgs, images: assets.images, letter: assets.letter } : {}
  })
  orca.panels.handle('threads.page', ({ revision, index }) => {
    const page = editions.get(revision)?.[index]
    if (!page) throw new Error('History was refreshed while loading. Refresh to read the latest list.')
    return page
  })
  orca.panels.handle('threads.open', ({ key }) => act(async () => {
    for (const g of snapshot.groups) {
      const thread = g.threads.find(t => t.key === key)
      if (thread) return open(thread, g)
    }
    throw new Error('This thread is no longer in the list. Refresh and try again.')
  }))
  // A named workspace of the project, or its main checkout, and the agents its + offers there.
  async function newChatTarget(key: string, workspace?: string) {
    const group = snapshot.groups.find(g => g.key === key)
    const target = workspace && Object.hasOwn(group?.workspaceNames ?? {}, workspace) ? workspace : group?.target
    if (!group || !target) throw new Error('Open the project’s main checkout in Orca first.')
    if (group.host !== 'local') throw new Error('Start this project’s chat on its recording host.')
    const selector = /^(id|folder|identity|path):/.test(target) ? target : 'id:' + target
    const { agents } = await cli<Installed>(['agent', 'installed', '--worktree', selector])
    return { target, agents: launchMenu(agents, cached?.catalog, Object.keys(orcaAssets()?.labels ?? {})) }
  }
  orca.panels.handle('threads.agents', async ({ key, workspace }) => ({ agents: (await newChatTarget(key, workspace)).agents }))
  orca.panels.handle('threads.new', ({ key, sessionId, workspace, agent }) => noticed(async () => {
    const { target, agents } = await newChatTarget(key, workspace)
    const chosen = agents.find(a => agent ? a.id === agent : a.default)
    if (!chosen) throw new Error(agent ? `${agent} is not installed for this workspace.` : 'Choose a default agent in Orca first.')
    if (chosen.surface === 'terminal') {
      await orca.host.call('agent.launch', { workspaceId: target, agent: chosen.id })
      await orca.host.call('workspace.open', { workspaceId: target })
    } else await openIn({agent: chosen.id, workspace: target, newSessionId: sessionId})
    return ''
  }))
  orca.panels.handle('threads.search', async ({ query, cursor }) => {
    if (!orca.grantedCapabilities.includes('history:read') || snapshot.prefs?.fullHistory !== true) return { keys: [] }
    if (!query.trim()) return { keys: [] }
    type Hit = { sessionId: string; agent: string; source?: { filePath?: string }; structuredSession?: { sessionId: string } }
    type Reply = { kind: string; hits?: Hit[]; page?: { cursor?: string; hasMore: boolean } }
    const search = (from?: string) => cli<Reply>(['search', '--query', query, '--scope', 'conversation', '--limit', '50', ...(from ? ['--cursor', from] : [])])
    // A cursor belongs to one index generation. Like Sessions & History (use-ai-vault-search.ts), a stale one
    // restarts the search from its first page, and the panel replaces its hits.
    let result = await search(cursor).catch((error): Reply => { if (cursor) return { kind: 'stale-cursor' }; throw error })
    const restarted = !!cursor && (result.kind === 'stale-cursor' || result.kind === 'malformed-cursor')
    if (restarted) result = await search()
    if (!result.hits) throw new Error('Orca’s transcript index is unavailable. Showing matching titles.')
    const records = new Map(cached?.catalog.sessions.map(h => [h.historyId, h]))
    const rows = snapshot.groups.filter(g => g.host === 'local').flatMap(g => g.threads)
    const sources = rows.map(thread => ({
      thread,
      history: (thread.historyIds ?? (thread.historyId ? [thread.historyId] : []))
        .map(id => records.get(id)).filter((h): h is History => !!h)
    }))
    const found = new Set<string>()
    for (const hit of result.hits) {
      const nativeId = hit.structuredSession?.sessionId
      const native = nativeId && rows.find(t => t.nativeId === nativeId)
      if (native) { found.add(native.key); continue }
      const path = hit.source?.filePath
      const sameSession = (h: History) => h.agent === hit.agent && h.sessionId === hit.sessionId
      const candidates = sources.filter(({thread, history}) => history.some(sameSession) ||
        thread.agent === hit.agent && (thread.session === hit.sessionId || thread.sessions?.includes(hit.sessionId)))
      const matches = path ? candidates.filter(({history}) => history.some(h => sameSession(h) && h.filePath === path)) : []
      if (matches.length) {
        for (const {thread} of matches) found.add(thread.key)
      } else if (candidates.length === 1 &&
          !(path && candidates[0].history.some(h => sameSession(h) && h.filePath))) {
        found.add(candidates[0].thread.key)
      }
    }
    return { keys: [...found], ...(result.page?.hasMore && result.page.cursor ? { cursor: result.page.cursor } : {}),
      ...(restarted ? { restarted } : {}) }
  })
  orca.panels.handle('threads.copy', async ({ key, field }) => {
    for (const g of snapshot.groups) {
      const t = g.threads.find(t => t.key === key)
      if (!t) continue
      const title = snapshot.prefs?.[rowPref('title', g, t, snapshot.prefs)]
      // The transcript the chat resumes from, as Sessions & History's Copy Log Path gives it.
      const path = () => cached?.catalog.sessions.find(h => h.historyId === t.historyId)?.filePath
      const text = field === 'title' ? (typeof title === 'string' && title || t.title) : field === 'path' ? path() : t.nativeId || t.session
      if (!text && field === 'path') throw new Error('Orca has no saved transcript for this chat yet.')
      if (!text) break
      await copyText(text)
      return { notice: '' }
    }
    throw new Error('Refresh to locate this thread.')
  })
  orca.panels.handle('threads.rename', ({ key, title }) => noticed(async () => {
    const name = title.trim()
    if (!name || name.length > 160) throw new Error('Use a title of 1 to 160 characters.')
    for (const g of snapshot.groups) {
      const t = g.threads.find(t => t.key === key && !t.taskPhase && !t.observed)
      if (!t) continue
      const titleKey = rowPref('title', g, t, snapshot.prefs || {})
      if (t.nativeId && g.host === 'local') {
        await cli(['chat', 'rename', '--session', t.nativeId, '--name', name])
        if (snapshot.prefs?.[titleKey]) await store.set(titleKey, false)
      } else await store.set(titleKey, name)
      return ''
    }
    throw new Error('Refresh to locate this thread.')
  }))
  orca.panels.handle('threads.pref', async ({ key, value }) => {
    if (key === 'fullHistory') {
      if (typeof value !== 'boolean') throw new Error('Choose full or recent history.')
      await loading
    } else if (!(['sort','projects','group','times','view','folded','sections'].includes(key) || ['pin:','archive:','unread:','order:','collapsed:','section:'].some(prefix => key.startsWith(prefix)))) throw new Error('Unknown preference.')
    const target = value === true && key.startsWith('pin:') ? snapshot.groups.flatMap(g =>
      g.threads.filter(t => key === rowPref('pin',g,t,snapshot.prefs || {})).map(t => reference(t,g.host)))[0] : undefined
    ownWrite = Date.now()
    await store.set(key, value, target)
    snapshot.prefs = { ...snapshot.prefs, [key]: value }
    if (key === 'fullHistory') {
      cached = undefined
      editions.clear()
      orca.panels.post('threads.changed', { changed: true })
    }
    return { notice: '' }
  })
  orca.panels.handle('threads.task', async ({ key, action }) => {
    const task = snapshot.groups.flatMap(g => g.threads).find(t => t.key === key && t.taskPhase)
    if (!task?.nativeId) throw new Error('Refresh to locate this suggested task.')
    return store.task(action, task.nativeId)
  })
  orca.panels.handle('threads.subthreads', async ({ enable }) => {
    const skipped = await subthreads(enable)
    ownWrite = Date.now()
    await store.set('subthreads', enable)
    snapshot.prefs = { ...snapshot.prefs, subthreads: enable }
    return { notice: skipped.length ? `Left ${skipped.join(' and ')} as they were: something else is already there.` : '' }
  })
  // Keep the links pointing at this copy of the plugin after an update moves it.
  void store.read().then(l => { if (l.prefs.subthreads) return subthreads(true) }).catch(() => undefined)
  let pending: ReturnType<typeof setTimeout> | undefined
  const changed = () => {
    if (!pending) pending = setTimeout(() => {
      pending = undefined
      orca.panels.post('threads.changed', { changed: true })
    }, 1500)
  }
  // The panel already shows a preference it just saved, so only another writer's change reloads the list.
  const stopWatching = store.watch(() => { if (Date.now() - ownWrite > 2500) changed() })
  const tick = setInterval(changed, 65000)
  tick.unref?.()
  orca.events.on('agent.status.changed', changed)
  orca.events.on('workspace.created', changed)
  orca.events.on('workspace.removed', changed)
  return () => { stopWatching(); clearTimeout(pending); clearInterval(tick) }
}
/** Relays subthread turns to their parents: a pass shortly after any agent's status changes, and every half minute. */
export function startRelay(orca: OrcaWorkerApi, pass = () => withLibrary(db => sweep(db, live))) {
  let running = false, again = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const run = () => {
    if (running) { again = true; return }
    running = true
    void pass().catch(error => orca.log(`Subthread relay: ${(error as Error).message}`)).finally(() => {
      running = false
      if (again) { again = false; soon() }
    })
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(run, 600) }
  const subscription = orca.events.on('agent.status.changed', soon)
  const tick = setInterval(run, 30000)
  tick.unref?.()
  soon()
  return () => { subscription.dispose(); clearTimeout(timer); clearInterval(tick) }
}

let stop: (() => void) | undefined
export default function activate(orca: OrcaWorkerApi) {
  const list = threadWorker(orca), relay = startRelay(orca)
  stop = () => { list(); relay() }
}
export function deactivate() { stop?.() }
