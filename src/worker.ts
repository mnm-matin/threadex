import { stat } from 'node:fs/promises'
import { rowKeys, rowPref } from './navigation'
import { library, live, withLibrary } from './library'
import { sweep } from './relay'
import { linkedCheckouts } from './checkouts'
import { createRemoteSource } from './remote'
import { chatAgents, claimAntigravityTranscripts, orchestrationWorkers, readActiveTab, readCatalog, type Catalog } from './history'
import type { ActiveThread } from './protocol'
import { catalogPages, type Page } from './pages'
import type { OrcaWorkerApi } from 'orca/worker'
import { copyText, runOrca } from './cli'
import { ACTIVE_CHAT_STATES, antigravityReferencePrompt, dismissArchivedChat, launchChat, openNativeChat, Refused } from './open-chat'
import { launchMenu } from './launch-menu'
import { AGENT_ORDER, CHAT_ADOPTERS } from './agent-marks'
import { removeOwnLinks, setupSubthreads } from './subthreads'
import { addSchedule, groupThreads, reference, type Group, type History, type LiveWorkspace, type Snapshot, type Thread } from './model'

type Inventory = { worktrees: LiveWorkspace[]; truncated?: boolean }
type Installed = { agents: { id: string; name: string; default?: boolean }[] }

export function threadWorker(orca: OrcaWorkerApi, cli = runOrca, store: Pick<typeof library, 'read' | 'set' | 'task' | 'watch'> & Partial<Pick<typeof library, 'nest' | 'unnest'>> = library, historySource = readCatalog, direct = openNativeChat, subthreads = setupSubthreads, activeSource = readActiveTab,
  workerSource: () => ReadonlyMap<string, string | null> = historySource === readCatalog ? orchestrationWorkers : () => new Map(),
  dismiss: typeof dismissArchivedChat | undefined = historySource === readCatalog ? dismissArchivedChat : undefined, launch = launchChat) {
  let snapshot: Snapshot = { groups: [], notices: [] }
  let loading: Promise<Page> | undefined
  let acting = false
  let revision = 0
  const editions = new Map<number, Page[]>()
  // The catalog behind the current list. `at` is 0 once it is stale; its records still describe the listed rows.
  let cached: { catalog: Catalog; at: number } | undefined
  let ownWrite = 0
  let remoteWorkspaces = new Set<string>()
  // Every workspace ID the last list saw (Orca's `workspace.list` IDs and live worktree IDs).
  let knownWorkspaces = new Set<string>()
  let lastActive: ActiveThread = null
  // This host's live workspaces from the last list, for finding the terminal that runs a conversation.
  let localLive: LiveWorkspace[] = []
  const remoteSource = createRemoteSource(cli, undefined, () => changed())

  async function historyForView(force: boolean, fullHistory: boolean, notices: string[]): Promise<Catalog> {
    if (!orca.grantedCapabilities.includes('history:read')) {
      notices.push('Session history access is off. Showing open threads.')
      return { sessions: [] }
    }
    if (!fullHistory) {
      cached = undefined
      return await orca.host.call('agent.listSessions', { limit: 200 })
    }
    // Orca keeps its own scan cache, so a short reuse window only absorbs bursts of refreshes.
    if (cached && !force && Date.now() - cached.at < 10000) return cached.catalog
    try {
      const catalog = await historySource(force, orca.grantedCapabilities.includes('automation:read'))
      cached = { catalog, at: Date.now() }
      return catalog
    } catch (error) {
      if (cached) {
        notices.push('History refresh failed. Showing the last loaded sessions.')
        return cached.catalog
      }
      throw error
    }
  }

  async function collect(force: boolean): Promise<Page> {
    const notices: string[] = []
    const saved = await store.read()
    const [p, w, live, history, remote] = await Promise.all([
      orca.host.call('project.list', {}),
      orca.host.call('workspace.list', {}),
      cli<Inventory>(['worktree', 'ps', '--limit', '1000']),
      historyForView(force, saved.prefs.fullHistory === true, notices),
      remoteSource(orca.grantedCapabilities.includes('history:read') && saved.prefs.fullHistory === true, force)
    ])
    if (history.partial) notices.push('Orca reported a problem scanning some session history.')
    if (p.truncated || w.truncated || live.truncated) notices.push('Orca returned a partial project or workspace list.')
    const local = new Set(w.workspaces.filter(s => !s.hostId || s.hostId === 'local').map(s => s.id))
    remoteWorkspaces = new Set(w.workspaces.filter(s => s.hostId && s.hostId !== 'local').map(s => s.id))
    for (const ws of live.worktrees) if (ws.hostId === 'local') local.add(ws.worktreeId)
    localLive = live.worktrees.filter(ws => ws.hostId === 'local')
    await Promise.all(localLive.map(ws => terminalSessions(ws).then(sessions => {
      for (const agent of ws.agents) {
        const session = agent.address && sessions.get(agent.address)
        if (session && !agent.sessionId) agent.sessionId = session
      }
    })))
    knownWorkspaces = new Set([...local, ...remoteWorkspaces])
    const paths = new Set<string>()
    for (const ws of w.workspaces) if (!ws.hostId || ws.hostId === 'local') paths.add(ws.path)
    for (const row of history.sessions) {
      const path = row.startCwd || row.cwd
      if (path && (!row.hostId || row.hostId === 'local')) paths.add(path)
    }
    const checkouts = await linkedCheckouts(paths)
    // The local inventory sometimes includes a paired server already. Each host owns its own IDs.
    const distinct = <T,>(items: T[], id: (item: T) => string) => [...new Map(items.map(item => [id(item), item])).values()]
    const projects = distinct([...remote.projects, ...p.projects], p => JSON.stringify([p.hostId || 'local', p.id]))
    const workspaces = distinct([...remote.workspaces, ...w.workspaces], w => JSON.stringify([w.hostId || 'local', w.id]))
    const inventory = distinct([...remote.live, ...live.worktrees], w => JSON.stringify([w.hostId || 'local', w.worktreeId]))
    const chatIds = [...saved.links.flatMap(l => [l.parent.nativeId, l.child.nativeId]),
      ...(saved.pinned || []).map(r => r.nativeId), ...localLive.flatMap(ws => ws.agents.map(a => a.orcaSessionId))]
    const sessions = claimAntigravityTranscripts(history.sessions, chatIds)
    snapshot = { groups: groupThreads(projects, workspaces, inventory, [...sessions, ...remote.sessions], saved.links,
      saved.pinned, CHAT_ADOPTERS, checkouts, workerSource()), prefs: saved.prefs, notices }
    for (const group of snapshot.groups) {
      const name = remote.hostNames[group.host]
      if (name) group.hostName = name
      if (remote.offline.includes(group.host)) group.offline = true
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
  const isTerminal = (agent: LiveWorkspace['agents'][number]) =>
    !agent.structuredHostOwned && !agent.paneKey?.startsWith('structured-agent-session-') && !!agent.hasLivePty && !!agent.address
  /** The provider session each live terminal agent of a workspace runs, by terminal handle (`agents.list`). `orca
   *  worktree ps` names the pane's terminal but not its session. */
  async function terminalSessions(ws: LiveWorkspace): Promise<Map<string, string>> {
    if (!ws.agents.some(isTerminal)) return new Map()
    const { agents } = await orca.host.call('agents.list', { workspaceId: ws.worktreeId }).catch(() => ({ agents: [] }))
    return new Map(agents.flatMap(a => a.terminalId && a.sessionId ? [[a.terminalId, a.sessionId] as const] : []))
  }
  /** The live terminal whose CLI runs this conversation, when Orca reports its provider session. Never a guess: showing
   *  another terminal of the same agent opened unrelated Claude sessions as terminals. */
  async function heldTerminal(thread: Thread): Promise<string | undefined> {
    const sessions = new Set(thread.sessions || (thread.session ? [thread.session] : []))
    const candidates = localLive.flatMap(ws => ws.agents.filter(a => isTerminal(a) && a.agentType === thread.agent).map(agent => ({ ws, agent })))
    for (const ws of new Set(candidates.map(c => c.ws))) {
      const running = await terminalSessions(ws)
      const exact = candidates.find(c => c.ws === ws && sessions.has(running.get(c.agent.address!) || ''))
      if (exact) return exact.agent.address!
    }
    return undefined
  }
  async function focusTerminal(terminal: string) {
    const { focused } = await orca.host.call('terminal.focus', { terminalId: terminal })
    if (cached) cached.at = 0
    return focused ? '' : 'Orca did not switch to the terminal. Try again.'
  }
  /** Why this row cannot be opened in Chat, if it cannot. */
  function unopenable(thread: Thread, group: Group) {
    if (thread.taskPhase) return thread.taskPhase === 'starting' ? 'Use Retry start to finish launching this chat.' : 'Start this task to open its chat.'
    if (thread.blocked) return thread.blocked
    if (group.host !== 'local') return 'Open this conversation in Orca’s Sessions & History on ' + (group.hostName || group.host) + '.'
    if (!thread.nativeId && !thread.session) return 'This terminal has no saved conversation that Orca can open in Chat.'
    return ''
  }
  async function workspaceFor(thread: Thread, group: Group) {
    if (thread.openFolder) {
      if (thread.checkout && !(await stat(thread.openFolder).catch(() => undefined))?.isDirectory())
        throw new Error('The recorded worktree is unavailable on this computer: ' + thread.openFolder)
      return register(thread.openFolder)
    }
    const workspace = thread.workspace || group.target
    if (workspace || thread.nativeId) return workspace || ''
    const folder = thread.folder || group.path
    if (!folder) throw new Error('Orca could not identify the folder for this chat.')
    return register(folder)
  }
  async function open(thread: Thread, group: Group) {
    // Threads open in Chat. A terminal row is shown in its terminal only when it has no saved conversation, or
    // (below) when the CLI in it still holds the conversation and Orca refuses Chat.
    if (thread.terminal && !thread.nativeId && !thread.session && group.host === 'local') return { notice: await focusTerminal(thread.terminal) }
    if (thread.reference && group.host === 'local') return continueInChat(thread, group)
    const notice = unopenable(thread, group)
    if (notice) return { notice }
    const saved = thread.historyId ? cached?.catalog.sessions.find(h => h.historyId === thread.historyId && h.hostId === group.host) : undefined
    const workspace = await workspaceFor(thread, group)
    let chat
    try {
      chat = await openIn({ agent: thread.agent, workspace, nativeId: thread.nativeId, session: thread.session,
        historyId: thread.historyId, filePath: saved?.filePath, codexHome: saved?.codexHome })
    } catch (error) {
      // A CLI in a terminal holds the conversation and Orca names no chat that owns it: show that terminal instead.
      if (!(error instanceof Refused && error.details.reason === 'conversationHeldElsewhere' && !error.details.owner)) throw error
      const held = thread.terminal && group.host === 'local' ? thread.terminal : await heldTerminal(thread)
      if (!held) throw error
      return { notice: await focusTerminal(held) }
    }
    // A chat Orca adopted without a name would replace this row's title with "<Agent> Chat"; give it the row's title,
    // which is the Session History title Orca meant to use.
    if (chat?.unnamed && thread.title && thread.title !== thread.agent) {
      await cli(['chat', 'rename', '--session', chat.sessionId, '--name', thread.title]).catch(() => undefined)
    }
    return { notice: '', sessionId: chat?.sessionId }
  }

  // Launches Orca could not confirm, by workspace and agent: the next try replays the same launch instead of starting another.
  const lostLaunches = new Map<string, string>()
  /** Starts a new chat with `orca agent launch` and shows it. */
  async function startChat(agent: string, workspace: string, prompt?: string) {
    const key = workspace + '\n' + agent + '\n' + (prompt || '')
    const chat = await launch(cli, { agent, workspace, prompt, focus: true, retry: lostLaunches.get(key) })
    if (chat.operation) {
      lostLaunches.set(key, chat.operation)
      throw new Error('Orca could not confirm that the chat started. Try again to finish it; Orca will not start a second one.')
    }
    lostLaunches.delete(key)
    await orca.host.call('workspace.open', { workspaceId: chat.workspace }).catch(() => undefined)
    if (cached) cached.at = 0
    if (!chat.sessionId) throw new Error('Orca started this agent in a terminal, because it could not open it as a chat here.')
    return chat
  }

  /**
   * An Antigravity app transcript continues in a new Antigravity chat whose first message points it at the transcript.
   * Threadex remembers that chat, so opening the row again reopens it.
   */
  async function continueInChat(thread: Thread, group: Group) {
    const path = cached?.catalog.sessions.find(h => h.historyId === thread.historyId && h.hostId === group.host)?.filePath
    if (!path) return { notice: 'Orca has no saved transcript for this conversation.' }
    const workspace = await workspaceFor(thread, group)
    const key = 'continued:' + thread.historyId
    const earlier = (await store.read()).prefs[key]
    if (typeof earlier === 'string' && earlier) {
      const chat = await openIn({ agent: 'antigravity', workspace, nativeId: earlier }).catch(() => undefined)
      if (chat) return { notice: '', sessionId: chat.sessionId }
    }
    const chat = await startChat('antigravity', workspace, antigravityReferencePrompt(path))
    await store.set(key, chat.sessionId!)
    await cli(['chat', 'rename', '--session', chat.sessionId!, '--name', thread.title]).catch(() => undefined)
    return { notice: '', sessionId: chat.sessionId }
  }

  // One action at a time: Orca selects a single tab, and two opens would race for it.
  async function act<T>(action: () => Promise<T>) {
    if (acting) throw new Error('Another action is still running.')
    acting = true
    try { return await action() } finally { acting = false }
  }
  const noticed = (action: () => Promise<string>) => act(async () => ({ notice: await action() }))
  orca.panels.handle('threads.list', list)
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
    const [{ agents }, picker] = await Promise.all([
      cli<Installed>(['agent', 'installed', '--worktree', selector]),
      cached?.catalog.chatAgents ? cached.catalog : historySource === readCatalog ? chatAgents() : undefined
    ])
    return { target, agents: launchMenu(agents, picker, AGENT_ORDER) }
  }
  orca.panels.handle('threads.agents', async ({ key, workspace }) => ({ agents: (await newChatTarget(key, workspace)).agents }))
  orca.panels.handle('threads.new', ({ key, workspace, agent }) => act(async () => {
    const { target, agents } = await newChatTarget(key, workspace)
    const chosen = agents.find(a => agent ? a.id === agent : a.default)
    if (!chosen) throw new Error(agent ? `${agent} is not installed for this workspace.` : 'Choose a default agent in Orca first.')
    if (chosen.surface === 'terminal') {
      await orca.host.call('agent.launch', { workspaceId: target, agent: chosen.id })
      await orca.host.call('workspace.open', { workspaceId: target })
      return { notice: '' }
    }
    return { notice: '', sessionId: (await startChat(chosen.id, target)).sessionId }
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
    const records = new Map(cached?.catalog.sessions.filter(h => h.hostId === 'local').map(h => [h.historyId, h]))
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
      const path = () => cached?.catalog.sessions.find(h => h.historyId === t.historyId && h.hostId === g.host)?.filePath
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
      const t = g.threads.find(t => t.key === key && !t.taskPhase)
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
  // The thread Orca shows now: the active tab of the focused workspace (or of `workspaceId`). Tab switches inside a
  // workspace raise no event, so the panel asks. A failed read answers the last result rather than clearing it.
  orca.panels.handle('threads.active', async input => {
    try {
      // A panel may hold a path-free or stripped workspace ID (Orca 1.4.309 strips it from frame contexts), so only an ID
      // the last list saw is taken as given; otherwise the worker's own context names the focused workspace.
      let workspaceId = input?.workspaceId && knownWorkspaces.has(input.workspaceId) ? input.workspaceId : undefined
      if (!workspaceId) workspaceId = (await orca.host.call('workspace.readContext', {}))?.workspaceId
      if (!workspaceId || remoteWorkspaces.has(workspaceId)) return lastActive = null
      const tab = await activeSource(workspaceId)
      if (!tab || !tab.sessionId && !tab.paneKey) return lastActive = null
      const rows = snapshot.groups.filter(g => g.host === 'local').flatMap(g => g.threads)
      const row = tab.sessionId ? rows.find(t => t.nativeId === tab.sessionId)
        : rows.find(t => [t.key, t.paneRowKey].some(k => k?.endsWith(',' + JSON.stringify(tab.paneKey) + ']') && JSON.parse(k).length === 3))
      return lastActive = { host: 'local', ...(row ? { key: row.key } : {}),
        ...(tab.sessionId ? { sessionId: tab.sessionId } : {}), ...(tab.paneKey ? { paneKey: tab.paneKey } : {}) }
    } catch {
      return lastActive
    }
  })
  // `pinnedSort` and `todoSort` order Pinned and To-do; `projectsExpanded` is the Projects list's Show more.
  // `expanded:<section id>` keeps a project's or user section's Show more, and `order:threads:<section id>` a manual thread order (under `order:`).
  const PREFS = ['sort', 'projects', 'group', 'times', 'view', 'folded', 'sections', 'idle', 'colorIcons', 'pinnedSort', 'todoSort', 'projectsExpanded', 'autohide']
  const PREF_PREFIXES = ['pin:', 'todo:', 'archive:', 'unread:', 'order:', 'collapsed:', 'section:', 'older:', 'expanded:', 'hide:']
  orca.panels.handle('threads.pref', async ({ key, value, stop }) => {
    if (key === 'fullHistory') {
      if (typeof value !== 'boolean') throw new Error('Choose full or recent history.')
      await loading
    } else if (!(PREFS.includes(key) || PREF_PREFIXES.some(prefix => key.startsWith(prefix)))) throw new Error('Unknown preference.')
    const savedPrefix = key.startsWith('pin:') ? 'pin' : key.startsWith('todo:') ? 'todo' : ''
    const target = value === true && savedPrefix ? snapshot.groups.flatMap(g =>
      g.threads.filter(t => rowKeys(savedPrefix, g, t).includes(key)).map(t => reference(t, g.host)))[0] : undefined
    const save = async () => {
      ownWrite = Date.now()
      await store.set(key, value, target)
      snapshot.prefs = { ...snapshot.prefs, [key]: value }
    }
    if (key.startsWith('archive:') && value === true && dismiss) {
      const row = snapshot.groups.filter(g => g.host === 'local')
        .flatMap(g => g.threads.map(t => ({ g, t })))
        .find(({ g, t }) => rowKeys('archive', g, t).includes(key))
      if (row?.t.nativeId) {
        if (ACTIVE_CHAT_STATES.has(row.t.state)) {
          if (stop) await dismiss(row.t.nativeId, undefined, msg => orca.log(msg), { writeMark: save })
          else await save()
        } else {
          await save()
          await dismiss(row.t.nativeId, undefined, msg => orca.log(msg))
        }
      } else await save()
    } else await save()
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
  orca.panels.handle('threads.nest', ({ childKey, parentKey }) => act(async () => {
    const find = (k: string) => {
      for (const g of snapshot.groups) {
        const t = g.threads.find(t => t.key === k)
        if (t) return { g, t }
      }
    }
    const child = find(childKey)
    if (!child || child.t.taskPhase) return { notice: 'Refresh to locate this thread.' }
    try {
      const childRef = reference(child.t, child.g.host)
      if (parentKey === null) {
        await (store.unnest ?? library.unnest)(childRef)
      } else {
        const parent = find(parentKey)
        if (!parent || parent.t.taskPhase) return { notice: 'Refresh to locate the target thread.' }
        await (store.nest ?? library.nest)(childRef, reference(parent.t, parent.g.host))
      }
      ownWrite = Date.now()
      return { notice: '' }
    } catch (error) {
      return { notice: error instanceof Error ? error.message : String(error) }
    }
  }))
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
  return () => { remoteSource.dispose(); stopWatching(); clearTimeout(pending); clearInterval(tick) }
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
/** Orca runs this on quit, reload, update, disable and uninstall alike. The links come back on the next activation
 * while the setting is on, so an uninstalled Threadex leaves none behind. */
export function deactivate() {
  stop?.()
  removeOwnLinks()
}
