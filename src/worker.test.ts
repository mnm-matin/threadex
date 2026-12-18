import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { connect, readState, removeNestedLink, saveNestedLink } from './library'
import { dismissArchivedChat, Refused, type NativeChatTarget } from './open-chat'
import { threadWorker } from './worker'
import { groupThreads, type History } from './model'
import { rowPref, sections } from './navigation'
import { claimAntigravityTranscripts, type ActiveTab } from './history'
import { history, live, projects, workspaces } from './fixtures'

test('a conversation is listed with its chat\'s workspace, unless that workspace does not contain its recorded folder', () => {
  const other = { id: 'q', hostId: 'local', name: 'Elsewhere', path: '/elsewhere', kind: 'folder' }
  const otherWs = { id: 'q::/elsewhere', hostId: 'local', projectId: 'q', name: 'Elsewhere', path: '/elsewhere', kind: 'folder' }
  const misfiled = { ...history[0], workspaceId: otherWs.id, cwd: '/repo/sub', nativeId: 'held', historyId: 'h', sourceKey: 's' }
  const liveHeld = { ...live, repoId: 'q', worktreeId: otherWs.id, path: otherWs.path, agents: [{ paneKey: 'structured-agent-session-held', orcaSessionId: 'held', agentType: 'codex', state: 'done', structuredHostOwned: true }] }
  for (const running of [[], [liveHeld]]) {
    const gs = groupThreads([...projects, other], [...workspaces, otherWs], running, [misfiled])
    const rows = gs.find(g => g.name === 'Notebook')!.threads
    assert.equal(rows.length, 1)
    assert.equal(rows[0].nativeId, 'held')
    assert.equal(gs.find(g => g.name === 'Elsewhere')?.threads.length ?? 0, 0)
  }
  const filed = groupThreads([...projects, other], [...workspaces, otherWs], [], [{ ...misfiled, cwd: '/elsewhere' }])
  assert.equal(filed.find(g => g.name === 'Elsewhere')!.threads.length, 1)
  // A conversation started in /elsewhere and later resumed from /repo still belongs to the chat's workspace.
  const resumed = groupThreads([...projects, other], [...workspaces, otherWs], [], [{ ...misfiled, startCwd: '/elsewhere' }])
  assert.equal(resumed.find(g => g.name === 'Elsewhere')!.threads.length, 1)
})

test('a live chat keeps the transcript time even while working, so the list does not jump', () => {
  const saved = { ...history[0], historyId: 'h', sourceKey: 's', adoptId: 'adopted', updatedAt: 10000 }
  const running = { ...live, agents: [{ ...live.agents[0], orcaSessionId: 'adopted', state: 'working', updatedAt: 99999 }] }
  const threads = groupThreads(projects, workspaces, [running], [saved])[0].threads
  assert.equal(threads.length, 1)
  assert.equal(threads[0].nativeId, 'adopted')
  assert.equal(threads[0].time, saved.updatedAt)
})

test('temporary and home folders collect in one group each, last, and unsupported agents are marked', () => {
  const at = (cwd: string, sourceKey: string, agent = 'codex') => ({ ...history[0], sessionId: sourceKey, workspaceId: null, cwd, sourceKey, agent })
  const gs = groupThreads(projects, workspaces, [], [at('/private/tmp/a', 'a'), at('/private/var/folders/x/T/b', 'b'),
    at('/Users/someone', 'c'), at('/repo', 'd', 'copilot'), at('/proj', 'e', 'claude')], [], [], { codex: ['codex'], claude: ['claude'] })
  assert.deepEqual(gs.slice(0, 2).map(g => g.name), ['Notebook', 'proj'])
  assert.deepEqual(gs.slice(2).map(g => g.name).sort(), ['Home folder', 'Temporary folders'])
  const temporary = gs.find(g => g.name === 'Temporary folders')!
  assert.equal(temporary.threads.length, 2)
  assert.match(temporary.threads[0].blocked!, /outside a project folder/)
  assert.match(gs[0].threads[0].blocked!, /copilot/)
  assert.equal(gs[1].threads[0].blocked, undefined)
})

test('threads stay scoped by host and workspace even when a session ID is reused', () => {
  const remote = { ...projects[0], hostId: 'ssh:server' }
  const remoteWs = { ...workspaces[0], hostId: 'ssh:server' }
  const same = { ...history[0], sessionId: 'one' }
  const groups = groupThreads([...projects, remote], [...workspaces, remoteWs], [live], [same, { ...same, hostId: 'ssh:server' }])
  assert.equal(groups[0].threads.length, 2)
  assert.equal(groups[1].threads.length, 1)
  assert.equal(groups[1].threads[0].native, false)
  assert.equal(groups[1].target, remoteWs.id)
})
test('every thread click requests a chat action and + asks for a native chat', async () => {
  const nativeCalls: (string | undefined)[][] = []
  const calls: string[][] = []
  const cli = async <T,>(args: string[]): Promise<T> => {
    calls.push(args)
    if (args[0] === 'worktree') return { worktrees: [live] } as T
    if (args[1] === 'installed') return { agents: [{ id: 'aider', name: 'Aider' }, { id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex', default: true }] } as T
    if (args[1] === 'launch') return { outcome: { kind: 'structured', sessionId: 'fresh-chat' } } as T
    return {} as T
  }
  const results = { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false },
    'agent.listSessions': { sessions: history, truncated: false }, 'agents.list': { agents: [] }, 'workspace.open': { opened: true } }
  const host = mockHost({ results })
  const worker = await mountWorker({ default: orca => threadWorker(orca, cli,
    { read: async () => ({ prefs: { fullHistory: true }, links: [] }), set: async () => ({}),
      task: async () => ({}), watch: () => () => {} }, async () => ({ sessions: history, chatAgents: ['claude', 'codex'] }), async target => {
      nativeCalls.push([target.nativeId, target.session, target.workspace])
      return { sessionId: target.nativeId || 'adopted', workspace: target.workspace }
    }) }, { host })
  const page = await worker.request('threads.list')
  assert.deepEqual(JSON.parse(JSON.stringify(page)), page)
  const g = page.groups[0]
  assert.deepEqual(g.threads.map(t => t.title), ['Plan the migration', 'Review changes', 'Investigate build times'])
  const notices = []
  for (const t of g.threads) notices.push((await worker.request('threads.open', { key: t.key })).notice)
  assert.deepEqual(notices, ['', 'This terminal has no saved conversation that Orca can open in Chat.', ''])
  // The + picker follows Orca's menu: chats (default first), then installed agents that start in a terminal.
  assert.deepEqual((await worker.request('threads.agents', { key: g.key })).agents.map(a => `${a.id}:${a.surface}`),
    ['codex:chat', 'claude:chat', 'aider:terminal'])
  assert.deepEqual(await worker.request('threads.new', { key: g.key }), { notice: '', sessionId: 'fresh-chat' })
  assert.deepEqual(calls.find(c => c[1] === 'launch'), ['agent', 'launch', '--agent', 'codex', '--worktree', 'id:p::/repo', '--surface', 'chat', '--focus'])
  assert.deepEqual(host.callsOf('workspace.open').map(c => (c as { workspaceId: string }).workspaceId), ['p::/repo', 'p::/repo', 'p::/repo'])
  // Each open selects the chat again after showing its workspace.
  assert.deepEqual(nativeCalls, [['one', undefined, 'p::/repo'], ['one', undefined, 'p::/repo'], [undefined, 'previous', 'p::/repo'],
    ['adopted', undefined, 'p::/repo']])
  assert.deepEqual(host.callsOf('agent.resume'), [])
  assert.deepEqual(host.callsOf('terminal.focus'), [])
  assert.deepEqual(calls[calls.length - 2], ['agent', 'installed', '--worktree', 'id:p::/repo'])
  await worker.deactivate()
})

test('child links survive empty chat inventory and observed subagents are omitted', () => {
  const parent = { ref: JSON.stringify(['local','p::/repo','chat','one']), title: 'Plan the migration', agent: 'codex',
    native: true, nativeId: 'one', host: 'local', workspace: 'p::/repo' }
  const child = { ...parent, ref: JSON.stringify(['local','p::/repo','chat','new']), title: 'Independent chat', nativeId: 'new' }
  const groups = groupThreads(projects, workspaces, [live], history, [{ parent, child, created: 20000 }])
  const threads = groups[0].threads
  const byTitle = (name: string) => threads.find(t => t.title === name)!
  assert.equal(byTitle('Independent chat').parentKey, byTitle('Plan the migration').key)
  assert.deepEqual(JSON.parse(JSON.stringify(groups)), groups)
})

test('pins retain a saved conversation that has aged out of Orca history', () => {
  const h = history[0], ref = JSON.stringify([h.hostId,h.workspaceId,h.agent,h.sessionId])
  const pinned = { ref, title: h.title, workspace: h.workspaceId, agent: h.agent, host: h.hostId, native: false, session: h.sessionId }
  const retained = groupThreads(projects, workspaces, [], [], [], [pinned])[0].threads
  assert.equal(retained.length, 1)
  assert.equal(retained[0].session, h.sessionId)
  assert.deepEqual(groupThreads(projects, workspaces, [], history, [], [pinned])[0].threads.length, 1)
})

test('full history preserves distinct source rows, nested project paths, external folders and unknown working directories', () => {
  const more = { ...history[0], workspaceId: null, cwd: '/repo/nested', sourceKey: 'a', historyId: 'full:a' }
  const other = { ...more, sessionId: 'other', sourceKey: 'b', historyId: 'full:b' }
  const external = { ...more, cwd: '/repo-other', sourceKey: 'c', agent: 'grok' }
  const unknown = { ...more, cwd: null, sourceKey: 'd', agent: 'muse' }
  const gs = groupThreads(projects, workspaces, [], [more, other, external, unknown])
  assert.equal(gs.find(g => g.name === 'Notebook')?.threads.length, 2)
  assert.equal(gs.find(g => g.name === 'repo-other')?.threads[0].workspace, '')
  assert.equal(gs.find(g => g.name === 'Unknown folder')?.threads[0].agent, 'muse')
  assert.deepEqual(JSON.parse(JSON.stringify(gs)), gs)
  assert.equal(new Set(gs.flatMap(g => g.threads.map(t => t.key))).size, 4)
})

test('a history click in an unregistered folder adds it as an Orca folder project and opens the chat there', async () => {
  const item = { ...history[0], workspaceId: null, cwd: '/other', agent: 'grok', sourceKey: 'source', historyId: 'local:grok:id:/other', filePath: '/Users/x/.grok/sessions/id/summary.json' }
  const added = { id: 'r::/other', hostId: 'local', projectId: 'r', name: 'other', path: '/other', kind: 'folder', branch: '' }
  let registered = false
  const host = mockHost({ results: { 'project.list': { projects, truncated: false },
    'workspace.list': () => ({ workspaces: registered ? [...workspaces, added] : workspaces, truncated: false }), 'workspace.open': { opened: true } } })
  const opened: unknown[] = [], calls: string[][] = []
  const cli = async <T,>(args: string[]) => {
    calls.push(args)
    if (args[0] === 'repo') registered = true
    return { worktrees: [] } as T
  }
  const worker = await mountWorker({ default: orca => threadWorker(orca, cli, { read: async () => ({ prefs: { fullHistory: true }, links: [] }),
      set: async () => ({}), task: async () => ({}), watch: () => () => {} },
    async () => ({ sessions: [item] }), async target => { opened.push([target.historyId ?? target.nativeId, target.workspace]); return { sessionId: 'adopted', workspace: target.workspace } }) }, { host })
  try {
    const page = await worker.request('threads.list')
    const t = page.groups.find(g => g.name === 'other')!.threads[0]
    assert.equal(t.historyId, undefined)
    assert.equal((await worker.request('threads.open', { key: t.key })).notice, '')
    assert.deepEqual(calls.filter(c => c[0] === 'repo'), [['repo', 'add', '--path', '/other', '--kind', 'folder']])
    assert.deepEqual(calls.filter(c => c[1] === 'create'), [['worktree', 'create', '--repo', 'id:r', '--name', 'other']])
    assert.deepEqual(opened, [[item.historyId, added.id], ['adopted', added.id]])
    assert.deepEqual(host.callsOf('workspace.open').map(c => (c as { workspaceId: string }).workspaceId), [added.id])
  } finally { await worker.deactivate() }
})

test('native transcript search resolves the exact history file and preserves the Orca page cursor', async () => {
  const base={...history[0],historyId:'h1',sourceKey:'s1',filePath:'/a/one.jsonl'}
  const other={...base,historyId:'h2',sourceKey:'s2',filePath:'/b/one.jsonl'}
  const host=mockHost({results:{'project.list':{projects,truncated:false},'workspace.list':{workspaces,truncated:false}}})
  const calls:string[][]=[]
  const cli=async <T,>(args:string[])=>{
    if (args[0]==='worktree') return {worktrees:[]} as T
    if (args[0]==='host') return {hosts:[]} as T
    if (args[0]==='environment') return {environments:[]} as T
    calls.push(args)
    return {hits:[{agent:base.agent,sessionId:base.sessionId,source:{filePath:other.filePath}}],page:{cursor:'next',hasMore:true}} as T
  }
  const worker=await mountWorker({default:orca=>threadWorker(orca,cli,{
    read:async()=>({links:[],prefs:{fullHistory:true}}),set:async()=>({}),task:async()=>({}),watch:()=>()=>{}
  },async()=>({sessions:[base,other]}))},{host})
  try {
    const list=await worker.request('threads.list')
    const result=await worker.request('threads.search',{query:'test message',cursor:'previous'})
    assert.deepEqual(result,{keys:[list.groups[0].threads.find(t=>t.key.includes('s2'))!.key],cursor:'next'})
    assert.deepEqual(calls,[['search','--query','test message','--scope','conversation','--limit','50','--cursor','previous']])
  } finally {await worker.deactivate()}
})

test('several transcripts of one native chat stay one row, and closed chats resume from the newest transcript', () => {
  const first = { ...history[0], sessionId: 'claude-a', nativeId: 'one', historyId: 'ha', sourceKey: 'sa', filePath: '/a.jsonl', title: 'Plan the migration', updatedAt: 1000, schedule: 'run' as const }
  const second = { ...first, sessionId: 'claude-b', historyId: 'hb', sourceKey: 'sb', filePath: '/b.jsonl', updatedAt: 40000, schedule: 'attached' as const }
  const open = groupThreads(projects, workspaces, [live], [first, second])[0].threads.filter(t => t.nativeId === 'one')
  assert.equal(open.length, 1)
  assert.equal(open[0].state, 'working')
  assert.equal(open[0].time, 40000)
  assert.equal(open[0].schedule, 'attached')
  assert.deepEqual(open[0].historyKeys, [JSON.stringify(['local', 'history', 'sa']), JSON.stringify(['local', 'history', 'sb'])])
  assert.deepEqual(open[0].sessions, ['claude-a', 'claude-b'])
  assert.deepEqual(open[0].historyIds, ['ha', 'hb'])
  const closed = groupThreads(projects, workspaces, [], [first, second])[0].threads
  assert.equal(closed.length, 1)
  assert.equal(closed[0].session, 'claude-b')
  assert.equal(closed[0].historyId, 'hb')
  assert.equal(closed[0].historyKey, JSON.stringify(['local', 'history', 'sa']))
  assert.deepEqual(closed[0].historyKeys, [JSON.stringify(['local', 'history', 'sa']), JSON.stringify(['local', 'history', 'sb'])])
  const reversed = groupThreads(projects, workspaces, [], [second, first])[0].threads
  assert.equal(reversed.length, 1)
  assert.equal(reversed[0].session, 'claude-b')
  assert.equal(reversed[0].historyId, 'hb')
  assert.deepEqual(reversed[0].historyKeys, [JSON.stringify(['local', 'history', 'sb']), JSON.stringify(['local', 'history', 'sa'])])
  assert.deepEqual(reversed[0].sessions, ['claude-b', 'claude-a'])
  assert.deepEqual(reversed[0].historyIds, ['hb', 'ha'])
})

test('exact transcript search finds a merged native chat from any of its saved transcripts and omits historyIds from pages', async () => {
  const older = { ...history[0], agent: 'claude', sessionId: 'claude-a', nativeId: 'one', historyId: 'ha', sourceKey: 'sa', filePath: '/a/one.jsonl', updatedAt: 1000 }
  const newer = { ...older, sessionId: 'claude-b', historyId: 'hb', sourceKey: 'sb', filePath: '/b/two.jsonl', updatedAt: 40000 }
  const host = mockHost({ results: { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false } } })
  let hit = { agent: 'claude', sessionId: 'claude-a', source: { filePath: '/a/one.jsonl' } }
  const cli = async <T,>(args: string[]) => (args[0] === 'worktree' ? { worktrees: [] } : { hits: [hit] }) as T
  const worker = await mountWorker({ default: orca => threadWorker(orca, cli, {
    read: async () => ({ links: [], prefs: { fullHistory: true } }), set: async () => ({}), task: async () => ({}), watch: () => () => {}
  }, async () => ({ sessions: [newer, older] })) }, { host })
  try {
    const page = await worker.request('threads.list')
    const row = page.groups[0].threads[0]
    assert.equal(row.historyId, undefined)
    assert.equal(row.historyIds, undefined)
    assert.deepEqual(row.historyKeys, [JSON.stringify(['local', 'history', 'sb']), JSON.stringify(['local', 'history', 'sa'])])
    assert.deepEqual(await worker.request('threads.search', { query: 'from older transcript' }), { keys: [row.key] })
    hit = { agent: 'claude', sessionId: 'claude-b', source: { filePath: '/b/two.jsonl' } }
    assert.deepEqual(await worker.request('threads.search', { query: 'from newer transcript' }), { keys: [row.key] })
    hit = { agent: 'claude', sessionId: 'claude-a', source: { filePath: '' } }
    assert.deepEqual(await worker.request('threads.search', { query: 'session fallback' }), { keys: [row.key] })
    hit = { agent: 'claude', sessionId: 'claude-a', source: { filePath: '/different/source.jsonl' } }
    assert.deepEqual(await worker.request('threads.search', { query: 'a different transcript' }), { keys: [] })
  } finally { await worker.deactivate() }
})

test('a child link finds its chat by native ID when Orca lists it under another workspace of the same checkout', () => {
  const alias = { ...workspaces[0], id: 'alias-workspace', name: 'Alias' }
  const parent = { ref: JSON.stringify(['local','p::/repo','chat','one']), title: 'Plan the migration', agent: 'codex',
    native: true, nativeId: 'one', host: 'local', workspace: 'p::/repo' }
  const child = { ...parent, ref: JSON.stringify(['local','p::/repo','chat','kid']), title: 'Opus review', agent: 'claude', nativeId: 'kid' }
  const aliasLive = { ...live, worktreeId: alias.id, address: { worktree: 'id:' + alias.id }, agents: [{ paneKey: 'structured-agent-session-kid', orcaSessionId: 'kid', agentType: 'claude', state: 'working', structuredHostOwned: true, conversationName: 'Opus review' }] }
  const threads = groupThreads(projects, [...workspaces, alias], [live, aliasLive], [], [{ parent, child, created: 1 }])[0].threads
  const kids = threads.filter(t => t.nativeId === 'kid')
  assert.equal(kids.length, 1)
  assert.equal(kids[0].state, 'working')
  assert.equal(kids[0].parentKey, threads.find(t => t.nativeId === 'one')!.key)
})

test('a finished turn keeps Orca’s failure or interruption outcome', () => {
  const ended = { ...live, agents: [
    { ...live.agents[0], state: 'done', mainAgent: { state: 'done', outcome: 'failure' } },
    { ...live.agents[0], paneKey: 'structured-agent-session-three', orcaSessionId: 'three', state: 'done', interrupted: true },
    { ...live.agents[0], paneKey: 'structured-agent-session-four', orcaSessionId: 'four', state: 'done', mainAgent: { state: 'done', outcome: 'success' } }
  ] }
  const byId = new Map(groupThreads(projects, workspaces, [ended], [])[0].threads.map(t => [t.nativeId, t.outcome]))
  assert.deepEqual(Object.fromEntries(byId), { one: 'failure', three: 'interruption', four: 'success' })
})

test('a second saved chat opened before the next refresh still carries its transcript file', async () => {
  const first = { ...history[0], sessionId: 'a', historyId: 'ha', sourceKey: 'sa', filePath: '/a.jsonl', codexHome: '/accounts/one/home' }
  const second = { ...first, sessionId: 'b', historyId: 'hb', sourceKey: 'sb', filePath: '/b.jsonl' }
  const host = mockHost({ results: { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false }, 'workspace.open': { opened: true } } })
  const opened: (string | null | undefined)[][] = []
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>() => ({ worktrees: [] }) as T, {
    read: async () => ({ links: [], prefs: { fullHistory: true } }), set: async () => ({}), task: async () => ({}), watch: () => () => {}
  }, async () => ({ sessions: [first, second] }), async target => {
    if (target.session) opened.push([target.session, target.filePath, target.codexHome])
    return { sessionId: 'native-' + target.session, workspace: target.workspace }
  }) }, { host })
  try {
    const { groups } = await worker.request('threads.list')
    for (const t of groups[0].threads) await worker.request('threads.open', { key: t.key })
    assert.deepEqual(opened.sort(), [['a', '/a.jsonl', '/accounts/one/home'], ['b', '/b.jsonl', '/accounts/one/home']])
  } finally { await worker.deactivate() }
})

test('history Orca will not resume in Chat is marked on its row: empty transcripts and Antigravity references', () => {
  const at = (sourceKey: string, more: Partial<History>) => ({ ...history[0], sessionId: sourceKey, sourceKey, ...more })
  const [g] = groupThreads(projects, workspaces, [], [
    at('empty', { empty: true }), at('held', { empty: true, nativeId: 'chat' }),
    at('ide', { agent: 'antigravity', filePath: '/Users/x/.gemini/antigravity-ide/brain/1/overview.txt' }),
    at('acp', { agent: 'antigravity', filePath: '/Users/x/.gemini/antigravity-acp/brain/2/overview.txt' }),
    at('cli', { agent: 'antigravity', filePath: '/Users/x/.gemini/antigravity-cli/brain/3/overview.txt' }),
    at('grok-old', { agent: 'grok', filePath: '/Users/x/.grok/sessions/s1/summary.json' }),
    at('grok-new', { agent: 'grok', filePath: '/Users/x/.grok/conversations/s2.jsonl' })])
  const blocked = (key: string) => g.threads.find(t => t.key === JSON.stringify(['local', 'history', key]))?.blocked
  assert.match(blocked('empty')!, /no messages/)
  assert.equal(blocked('held'), undefined)
  assert.equal(blocked('ide'), undefined)
  assert.equal(blocked('acp'), undefined)
  assert.equal(blocked('cli'), undefined)
  // Orca adopts Grok only from its legacy sessions store.
  assert.equal(blocked('grok-old'), undefined)
  assert.match(blocked('grok-new')!, /grok/)
  const reference = (key: string) => g.threads.find(t => t.key === JSON.stringify(['local', 'history', key]))?.reference
  assert.deepEqual([reference('ide'), reference('acp'), reference('cli'), reference('empty')], [true, true, undefined, undefined])
})

test('a saved chat Orca adopts without a name takes the row title; a named one is left alone', async () => {
  const named = { ...history[0], sessionId: 'a', historyId: 'ha', sourceKey: 'sa', title: 'Personal Ops Super Thread' }
  const kept = { ...named, sessionId: 'b', historyId: 'hb', sourceKey: 'sb', title: 'Already named' }
  const host = mockHost({ results: { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false }, 'workspace.open': { opened: true } } })
  const renames: string[][] = []
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>(args: string[]) => { if (args[0] === 'chat') renames.push(args); return { worktrees: [] } as T }, {
    read: async () => ({ links: [], prefs: { fullHistory: true } }), set: async () => ({}), task: async () => ({}), watch: () => () => {}
  }, async () => ({ sessions: [named, kept] }), async target => ({ sessionId: 'native-' + (target.session || target.nativeId),
    workspace: target.workspace, ...(target.session === 'a' ? { unnamed: true as const } : {}) })) }, { host })
  try {
    const { groups } = await worker.request('threads.list')
    for (const t of groups[0].threads) await worker.request('threads.open', { key: t.key })
    assert.deepEqual(renames, [['chat', 'rename', '--session', 'native-a', '--name', 'Personal Ops Super Thread']])
  } finally { await worker.deactivate() }
})

test('an Antigravity app transcript continues in a new Antigravity chat that reads it, and reopens that same chat', async () => {
  const transcript = '/Users/x/.gemini/antigravity/brain/1/.system_generated/logs/transcript_full.jsonl'
  const row = { ...history[0], historyId: 'agy', sourceKey: 'agy', agent: 'antigravity', filePath: transcript, workspaceId: null, cwd: '/repo' }
  const host = mockHost({ results: { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false }, 'workspace.open': { opened: true } } })
  const targets: NativeChatTarget[] = []
  const renames: string[][] = [], launches: string[][] = []
  const prefs: Record<string, string | boolean> = { fullHistory: true }
  const cli = async <T,>(args: string[]) => {
    if (args[0] === 'chat') renames.push(args)
    if (args[1] === 'launch') { launches.push(args); return { outcome: { kind: 'structured', sessionId: 'agy-chat' } } as T }
    return { worktrees: [] } as T
  }
  const worker = await mountWorker({ default: orca => threadWorker(orca, cli, {
    read: async () => ({ links: [], prefs: { ...prefs } }), set: async (key: string, value: string | boolean) => { prefs[key] = value; return {} }, task: async () => ({}), watch: () => () => {}
  }, async () => ({ sessions: [row] }), async target => { targets.push(target); return { sessionId: target.nativeId!, workspace: target.workspace } }) }, { host })
  try {
    const { groups } = await worker.request('threads.list')
    const [thread] = groups[0].threads
    assert.equal(thread.reference, true)
    assert.equal(thread.blocked, undefined)
    await worker.request('threads.open', { key: thread.key })
    await worker.request('threads.open', { key: thread.key })
    // The first open starts the chat; the second reopens that same chat.
    assert.equal(launches.length, 1)
    assert.equal(launches[0][3], 'antigravity')
    assert.equal(launches[0][5], 'id:p::/repo')
    assert.match(launches[0][9], /^Review the chat transcript at "\/Users\/x\/\.gemini\/antigravity\/brain\/1\//)
    // Opening it shows its workspace and selects the chat again.
    assert.deepEqual(targets.map(t => t.nativeId), ['agy-chat', 'agy-chat'])
    assert.equal(renames[0].at(-1), thread.title)
  } finally { await worker.deactivate() }
})

test('a search page from an older index restarts from the first page, and the panel is told to replace its hits', async () => {
  const base={...history[0],historyId:'h1',sourceKey:'s1',filePath:'/a/one.jsonl'}
  const host=mockHost({results:{'project.list':{projects,truncated:false},'workspace.list':{workspaces,truncated:false}}})
  const calls:string[][]=[]
  const cli=async <T,>(args:string[])=>{
    if (args[0]==='worktree') return {worktrees:[]} as T
    if (args[0]==='host') return {hosts:[]} as T
    if (args[0]==='environment') return {environments:[]} as T
    calls.push(args)
    if (args.includes('stale')) return {kind:'stale-cursor'} as T
    if (args.includes('rejected')) throw new Error('The host did not recognise that --cursor value.')
    return {kind:'results',hits:[{agent:base.agent,sessionId:base.sessionId,source:{filePath:base.filePath}}],page:{hasMore:false}} as T
  }
  const worker=await mountWorker({default:orca=>threadWorker(orca,cli,{
    read:async()=>({links:[],prefs:{fullHistory:true}}),set:async()=>({}),task:async()=>({}),watch:()=>()=>{}
  },async()=>({sessions:[base]}))},{host})
  try {
    const list=await worker.request('threads.list')
    const key=list.groups[0].threads[0].key
    for (const cursor of ['stale','rejected'])
      assert.deepEqual(await worker.request('threads.search',{query:'q',cursor}),{keys:[key],restarted:true})
    assert.deepEqual(calls.map(c=>c.slice(-2)),[['--cursor','stale'],['--limit','50'],['--cursor','rejected'],['--limit','50']])
  } finally {await worker.deactivate()}
})

test('copying the transcript path of a chat without a saved transcript explains why', async () => {
  const host = mockHost({ results: { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false } } })
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>() => ({ worktrees: [] }) as T, {
    read: async () => ({ links: [], prefs: { fullHistory: true } }), set: async () => ({}), task: async () => ({}), watch: () => () => {}
  }, async () => ({ sessions: [{ ...history[0], historyId: 'h', sourceKey: 's' }] })) }, { host })
  try {
    const { groups } = await worker.request('threads.list')
    await assert.rejects(worker.request('threads.copy', { key: groups[0].threads[0].key, field: 'path' }), /no saved transcript/)
  } finally { await worker.deactivate() }
})

test('a Claude session spawned from another in Claude Desktop is listed under it', () => {
  const at = (sessionId: string, parentSession?: string): History => ({ ...history[0], sourceKey: sessionId, historyId: sessionId, sessionId, agent: 'claude',
    title: sessionId, cwd: '/repo', workspaceId: null, ...(parentSession ? { parentSession } : {}) })
  const [g] = groupThreads(projects, workspaces, [], [at('parent'), at('child', 'parent'), at('stray', 'missing'), at('loop', 'loop')])
  const parentOf = (title: string) => g.threads.find(t => t.title === title)?.parentKey
  const parent = g.threads.find(t => t.title === 'parent')!
  assert.deepEqual([parentOf('parent'), parentOf('child'), parentOf('stray'), parentOf('loop')], [undefined, parent.key, undefined, undefined])
})

test('the worker respects the history and automation grants for reads outside the host API', async () => {
  for (const grants of [[], ['history:read'], ['history:read', 'automation:read']]) {
    const scans: boolean[] = []
    const searches: string[][] = []
    const host = mockHost({ capabilities: ['workspace:read', ...grants], results: {
      'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false }
    } })
    const worker = await mountWorker({ default: orca => threadWorker({ ...orca, grantedCapabilities: grants },
      async <T,>(args: string[]) => {
        if (args[0] === 'search') searches.push(args)
        return (args[0] === 'search' ? { hits: [] } : { worktrees: [] }) as T
      }, { read: async () => ({ prefs: { fullHistory: true }, links: [] }), set: async () => ({}), task: async () => ({}), watch: () => () => {} },
      async (_force, includeSchedules) => { scans.push(includeSchedules); return { sessions: [] } })
    }, { host })
    try {
      await worker.request('threads.list')
      await worker.request('threads.search', { query: 'example' })
      assert.deepEqual(scans, grants.includes('history:read') ? [grants.includes('automation:read')] : [])
      assert.equal(searches.length, grants.includes('history:read') ? 1 : 0)
    } finally { await worker.deactivate() }
  }
})

test('a fresh install reads standard session metadata until full history is enabled and drops its cache on opt-out', async () => {
  const prefs: Record<string, boolean | string> = {}
  let scans = 0, searches = 0
  const host = mockHost({ results: {
    'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false }, 'agent.listSessions': { sessions: [], truncated: false }
  } })
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>(args: string[]) => {
    if (args[0] === 'search') searches++
    return (args[0] === 'search' ? { hits: [] } : { worktrees: [] }) as T
  }, { read: async () => ({ prefs: { ...prefs }, links: [] }), set: async (key, value) => { prefs[key] = value; return {} },
    task: async () => ({}), watch: () => () => {} },
  async () => { scans++; return { sessions: history } }) }, { host })
  try {
    for (const choice of [undefined, true, false]) {
      if (choice !== undefined) await worker.request('threads.pref', { key: 'fullHistory', value: choice })
      await worker.request('threads.list')
      await worker.request('threads.search', { query: 'demo' })
      assert.equal(scans, choice === undefined ? 0 : 1)
      assert.equal(searches, scans)
    }
    assert.equal(host.callsOf('agent.listSessions').length, 2)
  } finally { await worker.deactivate() }
})

test('main and detached worktrees share a project but keep the workspace they open on each host', () => {
  const laptop = { ...projects[0], path: '/projects' }
  const main = '/projects/search', left = '/worktrees/7f4c/search', right = '/worktrees/b080/search'
  const ws = { ...workspaces[0], path: laptop.path }
  const files = [main, left, right].map((cwd, i) => ({ ...history[0], workspaceId: i ? null : ws.id,
    sessionId: String(i), sourceKey: String(i), cwd, codexRoot: main, codexProject: 'search' }))
  const other = { ...files[1], hostId: 'runtime:vps' }
  const local = new Map([left, right].map(root => [root, { main, root }]))
  const grouped = groupThreads([laptop], [ws], [], [...files, other], [], [], undefined, local)
  const search = grouped.find(g => g.host === 'local' && g.path === main)!
  assert.deepEqual(search.threads.map(t => [t.session, t.checkout?.root, t.openFolder]), [
    ['0', undefined, main], ['1', left, left], ['2', right, right]])
  assert.equal(grouped.filter(g => g.host === 'local' && g.path?.startsWith('/worktrees/')).length, 0)
  assert.equal(grouped.find(g => g.host === other.hostId)?.threads[0].checkout, undefined)
  const registered = { ...laptop, id: 'real', path: main }
  const worktree = { ...ws, id: 'wid', projectId: registered.id, path: left, branch: 'fix/one' }
  const second = groupThreads([laptop, registered], [ws, worktree], [], files, [], [], undefined, local)
  const child = second.find(g => g.path === main)!.threads.find(t => t.session === '1')!
  assert.equal(child.workspace, 'wid')
  assert.equal(child.openFolder, undefined)
})

test('remote Orca worktree metadata groups by owning project without consulting a local Git directory', () => {
  const hostId = 'runtime:remote', project = { ...projects[0], hostId }
  const child = { ...workspaces[0], id: 'other', path: '/srv/work/topic', branch: 'topic', hostId }
  const row = { ...history[0], workspaceId: child.id, hostId }
  const [g] = groupThreads([project], [child], [], [row])
  assert.deepEqual(g.threads[0].checkout, { root: child.path, branch: 'topic' })
  assert.deepEqual(g.checkoutWorkspaces?.[child.id], g.threads[0].checkout)
})

test('a removed managed checkout stays filed using its explicit Codex assignment', () => {
  const path = '/managed/worktrees/f21a/topic'
  const row = { ...history[0], workspaceId: null, cwd: path, codexCheckout: path, codexRoot: '/repos/topic', codexProject: 'topic' }
  const [g] = groupThreads([], [], [], [row])
  assert.equal(g.path, row.codexRoot)
  assert.equal(g.threads[0].openFolder, path)
  assert.equal(g.threads[0].checkout?.root, path)
})


test('clicking the same transcript ID on different computers can only adopt in its local worktree', async () => {
  const child = { ...workspaces[0], id: 'checkout-id', path: '/fixture/topic', branch: 'topic' }
  const remote = { ...projects[0], hostId: 'runtime:other' }
  const row = { ...history[0], sourceKey: 'same', cwd: child.path, workspaceId: child.id }
  const missing = { ...row, sessionId: 'gone', sourceKey: 'gone', workspaceId: null,
    cwd: '/nonexistent/removed/checkout', codexRoot: projects[0].path, codexCheckout: '/nonexistent/removed/checkout' }
  const host = mockHost({ results: { 'project.list': { projects: [...projects, remote], truncated: false },
    'workspace.list': { workspaces: [...workspaces, child, { ...child, hostId: remote.hostId }], truncated: false },
    'workspace.open': { opened: true } } })
  const opens: NativeChatTarget[] = [], registrations: string[][] = []
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>(args: string[]) => {
    if (args[0] === 'repo') registrations.push(args)
    return { hosts: [], environments: [], worktrees: [] } as T
  }, { read: async () => ({ links: [], prefs: { fullHistory: true } }), set: async () => ({}), task: async () => ({}), watch: () => () => {} },
    async () => ({ sessions: [row, { ...row, hostId: remote.hostId }, missing] }),
    async target => { opens.push(target); return { sessionId: 'chat', workspace: target.workspace } }) }, { host })
  try {
    const { groups } = await worker.request('threads.list')
    const local = groups.find(g => g.host === 'local')!
    const remoteRow = groups.find(g => g.host === remote.hostId)!.threads[0]
    assert.match((await worker.request('threads.open', { key: remoteRow.key })).notice, /Sessions & History/)
    assert.equal(opens.length, 0)
    await worker.request('threads.open', { key: local.threads.find(t => t.session === row.sessionId)!.key })
    assert.deepEqual(opens.map(o => o.workspace), [child.id, child.id])
    await assert.rejects(worker.request('threads.open', { key: local.threads.find(t => t.session === 'gone')!.key }), /worktree is unavailable/)
    assert.deepEqual(registrations, [])
  } finally { await worker.deactivate() }
})

test('the panel can save idle folding, the Older fold and icon colours, and nothing outside the known preferences', async () => {
  const saved: [string, unknown][] = []
  const host = mockHost({ results: { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false } } })
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>() => ({ worktrees: [] }) as T,
    { read: async () => ({ prefs: {}, links: [] }), set: async (key, value) => { saved.push([key, value]); return {} }, task: async () => ({}), watch: () => () => {} },
    async () => ({ sessions: [] })) }, { host })
  try {
    for (const [key, value] of [['idle', '90'], ['older:open', true], ['colorIcons', false], ['pin:["local","history","x"]', true], ['order:pinned', '[]']] as const)
      assert.deepEqual(await worker.request('threads.pref', { key, value }), { notice: '' })
    assert.deepEqual(saved, [['idle', '90'], ['older:open', true], ['colorIcons', false], ['pin:["local","history","x"]', true], ['order:pinned', '[]']])
    await assert.rejects(worker.request('threads.pref', { key: 'idleness', value: true }), /Unknown preference/)
    await assert.rejects(worker.request('threads.pref', { key: 'older', value: true }), /Unknown preference/)
  } finally { await worker.deactivate() }
})

test('the panel can save the Pinned and To-do sorts, Show more states and manual thread orders', async () => {
  const saved: [string, unknown, unknown][] = []
  const host = mockHost({ results: { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false } } })
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>() => ({ worktrees: [] }) as T,
    { read: async () => ({ prefs: { fullHistory: true }, links: [] }), set: async (key, value, target) => { saved.push([key, value, target]); return {} }, task: async () => ({}), watch: () => () => {} },
    async () => ({ sessions: history })) }, { host })
  try {
    await worker.request('threads.list', undefined)
    const todoKey = 'todo:' + JSON.stringify(['local', 'session', 'codex', history[0].sessionId])
    const prefs = [['pinnedSort', 'recent'], ['todoSort', 'recent'], ['order:todo', JSON.stringify([todoKey])],
      [todoKey, true], ['projectsExpanded', true], ['expanded:custom:s1', true], ['expanded:p::/repo', '20'],
      ['order:threads:p::/repo', '["a","b"]'], ['sort', 'manual']] as const
    for (const [key, value] of prefs) assert.deepEqual(await worker.request('threads.pref', { key, value }), { notice: '' })
    assert.deepEqual(saved.map(([key, value]) => [key, value]), prefs.map(([key, value]) => [key, value]))
    assert.equal((saved.find(([key]) => key === todoKey)?.[2] as { session?: string } | undefined)?.session, history[0].sessionId)
    for (const key of ['pinnedSortMode', 'todoSortMode', 'projectsExpandedAll', 'expanded', 'expandedcustom'])
      await assert.rejects(worker.request('threads.pref', { key, value: true }), /Unknown preference/)
  } finally { await worker.deactivate() }
})

test('the rollouts Codex compressed or rotated for one thread are one row, and a pin on any older rollout still holds', () => {
  const at = (sourceKey: string, updatedAt: number, more: Partial<History> = {}) => ({ ...history[0], sessionId: 'thread', sourceKey,
    historyId: 'local:codex:thread:/s/' + sourceKey, title: 'Title ' + sourceKey, updatedAt, createdAt: updatedAt, workspaceId: null, cwd: '/repo', ...more })
  const hk = (sourceKey: string) => JSON.stringify(['local', 'history', sourceKey])
  const rollouts = [at('r1', 1000), at('r2', 5000), at('r3', 3000, { cwd: '/elsewhere', schedule: 'run' })]
  for (const order of [rollouts, [...rollouts].reverse()]) {
    const gs = groupThreads(projects, workspaces, [], [...order, { ...history[0], sessionId: 'unrelated', sourceKey: 'u', updatedAt: 2000 }])
    const rows = gs.flatMap(g => g.threads.map(t => ({ g, t }))).filter(({ t }) => t.session === 'thread')
    assert.equal(rows.length, 1)
    const { g, t } = rows[0]
    // The newest rollout leads: its key, title, time and transcript; the thread was created with its first rollout.
    assert.equal(g.name, 'Notebook')
    assert.equal(t.key, hk('r2'))
    assert.equal(t.historyKey, hk('r2'))
    assert.equal(t.title, 'Title r2')
    assert.equal(t.time, 5000)
    assert.equal(t.historyId, 'local:codex:thread:/s/r2')
    assert.equal(t.created, 1000)
    assert.equal(t.schedule, 'run')
    assert.deepEqual([...t.historyKeys!].sort(), [hk('r1'), hk('r2'), hk('r3')])
    assert.deepEqual([...t.historyIds!].sort(), ['local:codex:thread:/s/r1', 'local:codex:thread:/s/r2', 'local:codex:thread:/s/r3'])
    assert.equal(gs.find(g => g.name === 'elsewhere'), undefined)
    assert.equal(gs.flatMap(g => g.threads).length, 2)
    // A pin, read mark or archive saved under the thread's canonical session id applies across rotated rollouts.
    const sid = JSON.stringify(['local', 'session', 'codex', 'thread'])
    const prefs = { ['pin:' + sid]: true, ['unread:' + sid]: true, 'order:pinned': JSON.stringify(['pin:' + sid]) }
    assert.equal(rowPref('pin', g, t, prefs), 'pin:' + sid)
    assert.equal(rowPref('unread', g, t, prefs), 'unread:' + sid)
    const view = sections(gs, prefs, '')
    assert.equal(view[0].id, 'pinned')
    assert.deepEqual(view[0].rows.map(r => r.t.key), [hk('r2')])
  }
  // A saved pin record naming an older rollout finds the merged row instead of adding a placeholder.
  const pinned = { ref: hk('r1'), title: 'Title r1', workspace: 'p::/repo', agent: 'codex', host: 'local', native: false, session: 'thread' }
  assert.equal(groupThreads(projects, workspaces, [], rollouts, [], [pinned])[0].threads.length, 1)
  // When an Orca chat holds the thread, the saved rollouts join that chat's row.
  const chat = { ...live, agents: [live.agents[0]] }
  const held = groupThreads(projects, workspaces, [chat], [at('r2', 5000, { nativeId: 'one', workspaceId: 'p::/repo' }), at('r1', 1000)])[0].threads
  assert.equal(held.length, 1)
  assert.equal(held[0].nativeId, 'one')
  assert.deepEqual(held[0].historyKeys, [hk('r2'), hk('r1')])
  // Two Orca chats on one Codex thread stay two rows; a different agent's session ID is never merged.
  const twoChats = groupThreads(projects, workspaces, [], [at('r2', 5000, { nativeId: 'a', workspaceId: 'p::/repo' }), at('r1', 1000, { nativeId: 'b', workspaceId: 'p::/repo' })])[0].threads
  assert.equal(twoChats.length, 2)
  assert.equal(groupThreads(projects, workspaces, [], [at('r1', 1000, { agent: 'claude' }), at('r2', 5000, { agent: 'claude' })])[0].threads.length, 2)
})

test('the active thread is the focused workspace’s active chat or pane, and a failed read keeps the last answer', async () => {
  const remote = { id: 'r::/srv', hostId: 'server', projectId: 'r', name: 'Server', path: '/srv', kind: 'worktree', branch: 'main' }
  let context: unknown = { workspaceId: 'p::/repo', branch: 'main', displayName: 'Main', terminals: [] }
  let tab: ActiveTab | null | Error = { type: 'agent-session', id: 'agent-session:one', sessionId: 'one', agent: 'codex' }
  const asked: string[] = []
  const host = mockHost({ results: { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces: [...workspaces, remote], truncated: false },
    'workspace.readContext': () => context } })
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>(args: string[]) => (args[0] === 'worktree' ? { worktrees: [live] } : {}) as T,
    { read: async () => ({ prefs: { fullHistory: true }, links: [] }), set: async () => ({}), task: async () => ({}), watch: () => () => {} },
    async () => ({ sessions: [{ ...history[0], nativeId: 'one', sourceKey: 's', historyId: 'h' }] }), undefined, undefined,
    async workspace => { asked.push(workspace); if (tab instanceof Error) throw tab; return tab }) }, { host })
  try {
    // Before the first list it knows only what the tab says.
    assert.deepEqual(await worker.request('threads.active'), { host: 'local', sessionId: 'one' })
    const { groups } = await worker.request('threads.list')
    const key = groups[0].threads.find(t => t.nativeId === 'one')!.key
    assert.deepEqual(await worker.request('threads.active'), { host: 'local', key, sessionId: 'one' })
    tab = { type: 'terminal', id: 'terminal::leaf', paneKey: 'terminal-two' }
    const pane = { host: 'local', key: JSON.stringify(['local', 'p::/repo', 'terminal-two']), paneKey: 'terminal-two' }
    assert.deepEqual(await worker.request('threads.active', { workspaceId: 'p::/repo' }), pane)
    assert.equal(host.callsOf('workspace.readContext').length, 2)
    // A workspace ID the list never saw (a panel's stripped or path-free one) gives way to the worker's own context.
    assert.deepEqual(await worker.request('threads.active', { workspaceId: 'identity:stale' }), pane)
    assert.equal(host.callsOf('workspace.readContext').length, 3)
    tab = new Error('Orca did not answer in time.')
    assert.deepEqual(await worker.request('threads.active'), pane)
    tab = { type: 'editor', id: 'editor-1' }
    assert.equal(await worker.request('threads.active'), null)
    context = { workspaceId: 'r::/srv', branch: 'main', displayName: 'Server', terminals: [] }
    assert.equal(await worker.request('threads.active'), null)
    context = null
    assert.equal(await worker.request('threads.active'), null)
    assert.deepEqual(asked, ['p::/repo', 'p::/repo', 'p::/repo', 'p::/repo', 'p::/repo', 'p::/repo'])
  } finally { await worker.deactivate() }
})

test('Codex exec and Claude -p runs stay out of the list unless an Orca chat holds them or they are pinned or linked', () => {
  const run = (sessionId: string, extra: Partial<History> = {}): History => ({ ...history[0], sessionId, sourceKey: sessionId, historyId: sessionId,
    title: sessionId, nonInteractive: true, ...extra })
  const chat = { ...history[0], sessionId: 'chat', sourceKey: 'chat', title: 'A real chat' }
  const runs = [run('quiet'), run('pinned'), run('child', { agent: 'claude' }), run('held', { nativeId: 'n1' }),
    run('stray', { workspaceId: null, cwd: '/elsewhere' }), chat]
  const titles = (groups: ReturnType<typeof groupThreads>) => groups.flatMap(g => g.threads.map(t => t.title)).sort()
  const plain = groupThreads(projects, workspaces, [], runs)
  assert.deepEqual(titles(plain), ['A real chat', 'held'])
  assert.equal(plain.some(g => g.name === 'elsewhere'), false, 'no empty folder group is left for a hidden run')
  const at = (k: string) => JSON.stringify(['local', 'history', k])
  const pinned = { ref: at('pinned'), title: 'pinned', workspace: 'p::/repo', agent: 'codex', host: 'local', native: false, session: 'pinned' }
  // The child is linked by its provider identity, as a link made before history listed it records it.
  const parent = { ref: JSON.stringify(['local', 'p::/repo', 'chat', 'one']), title: 'Plan the migration', agent: 'codex', native: true, nativeId: 'one', host: 'local', workspace: 'p::/repo' }
  const child = { ref: JSON.stringify(['local', 'p::/repo', 'claude', 'child']), title: 'old title', agent: 'claude', native: false, host: 'local', workspace: 'p::/repo', session: 'child' }
  const shown = groupThreads(projects, workspaces, [live], runs, [{ parent, child, created: 1 }], [pinned])
  const rows = shown[0].threads
  const pin = rows.find(t => t.session === 'pinned')!, sub = rows.find(t => t.session === 'child')!
  assert.equal(pin.key, at('pinned'))
  assert.equal(pin.state, 'saved')
  assert.equal(pin.historyId, 'pinned')
  assert.equal(sub.key, at('child'))
  assert.equal(sub.title, 'child')
  assert.equal(sub.parentKey, rows.find(t => t.nativeId === 'one')!.key)
  assert.equal(rows.filter(t => t.session === 'child').length, 1)
  assert.equal(rows.some(t => t.session === 'quiet'), false)
})

test('a chat open in Orca stays in view when its agent’s own app archived it; a saved row is archived', () => {
  const archived = { ...history[0], sourceKey: 's', historyId: 'h', archived: true }
  const openLive = { ...live, agents: [{ paneKey: 'structured-agent-session-n1', orcaSessionId: 'n1', agentType: 'codex', state: 'done', structuredHostOwned: true }] }
  const [saved] = groupThreads(projects, workspaces, [], [archived])[0].threads
  assert.equal(saved.archived, true)
  const [opened] = groupThreads(projects, workspaces, [openLive], [{ ...archived, nativeId: 'n1' }])[0].threads
  assert.equal(opened.nativeId, 'n1')
  assert.equal(opened.archived, undefined)
  // A terminal pane that runs the conversation, matched by provider session.
  const pane = { ...live, agents: [{ paneKey: 'terminal-9', agentType: 'codex', state: 'done', sessionId: 'previous', conversationName: 'Investigate build times' }] }
  const [running] = groupThreads(projects, workspaces, [pane], [archived])[0].threads
  assert.equal(running.session, 'previous')
  assert.equal(running.archived, undefined)
  // The chat that holds a Codex thread stays unarchived when an archived older rollout merges into it.
  const rollout = { ...archived, sourceKey: 'older', historyId: 'older', nativeId: undefined, workspaceId: null, cwd: '/repo', updatedAt: 9000 }
  const merged = groupThreads(projects, workspaces, [openLive], [{ ...archived, nativeId: 'n1' }, rollout])[0].threads
  assert.equal(merged.length, 1)
  assert.equal(merged[0].archived, undefined)
  // A Codex chat saved in Orca's journal (no live pane) still follows Codex's archive.
  const journal = groupThreads(projects, workspaces, [], [{ ...archived, nativeId: 'n1' }])[0].threads
  assert.equal(journal[0].nativeId, 'n1')
  assert.equal(journal[0].archived, true)
})

test('live rows carry Orca’s own unread flag, and orchestration workers show while working and hide once done', () => {
  const coordinator = 'structured-agent-session-coord:1'
  const workspace = { ...live, agents: [
    { paneKey: coordinator, orcaSessionId: 'coord', agentType: 'claude', state: 'working', structuredHostOwned: true, activity: { unread: false } },
    { paneKey: 'structured-agent-session-worker:2', orcaSessionId: 'worker', agentType: 'claude', state: 'working', structuredHostOwned: true,
      parentPaneKey: coordinator, activity: { unread: true, childOf: coordinator } },
    { paneKey: 'structured-agent-session-folded:3', orcaSessionId: 'folded', agentType: 'claude', state: 'waiting', structuredHostOwned: true, activity: { unread: true, childOf: coordinator } },
    { paneKey: 'structured-agent-session-done:6', orcaSessionId: 'done-worker', agentType: 'claude', state: 'done', structuredHostOwned: true,
      parentPaneKey: coordinator, activity: { unread: true, childOf: coordinator } },
    { paneKey: 'terminal-4', agentType: 'codex', state: 'done', activity: {} },
    { paneKey: 'terminal-5', agentType: 'codex', state: 'done' }] }
  const rows = new Map(groupThreads(projects, workspaces, [workspace], [])[0].threads.map(t => [t.nativeId || t.key, t]))
  assert.equal(rows.get('coord')!.orcaUnread, false)
  assert.equal(rows.get('coord')!.orchestrated, undefined)
  assert.equal(rows.get('worker')!.orcaUnread, true)
  assert.equal(rows.get('worker')!.orchestrated, true)
  assert.equal(rows.get('worker')!.parentKey, rows.get('coord')!.key)
  assert.equal(rows.get('folded')!.orchestrated, true)
  assert.equal(rows.has('done-worker'), false)
  for (const pane of ['terminal-4', 'terminal-5']) {
    const row = rows.get(JSON.stringify(['local', 'p::/repo', pane]))!
    assert.equal('orcaUnread' in row || 'orchestrated' in row, false)
  }
  // A Threadex subthread link nests a chat without making it an orchestration worker.
  const parent = { ref: JSON.stringify(['local', 'p::/repo', 'chat', 'coord']), title: 'c', agent: 'claude', native: true, nativeId: 'coord', host: 'local', workspace: 'p::/repo' }
  const child = { ref: JSON.stringify(['local', 'p::/repo', 'chat', 'sub']), title: 'Subthread', agent: 'claude', native: true, nativeId: 'sub', host: 'local', workspace: 'p::/repo' }
  const linked = groupThreads(projects, workspaces, [workspace], [], [{ parent, child, created: 1 }])[0].threads.find(t => t.nativeId === 'sub')!
  assert.equal(linked.parentKey, rows.get('coord')!.key)
  assert.equal(linked.orchestrated, undefined)
})

test('orchestration.db hides released and lingering done workers unless busy, pinned, or linked, and nests active ones under coordinator', () => {
  const workers = new Map<string, string | null>([
    ['w-history', 'coord'],
    ['w-lingering', 'coord'],
    ['w-busy-released', 'coord'],
    ['w-pinned', 'coord']
  ])
  const ws = { ...live, agents: [
    { paneKey: 'structured-agent-session-coord:1', orcaSessionId: 'coord', agentType: 'antigravity', state: 'done', structuredHostOwned: true, conversationName: 'Coordinator' },
    { paneKey: 'structured-agent-session-w-lingering:2', orcaSessionId: 'w-lingering', agentType: 'claude', state: 'done', structuredHostOwned: true, conversationName: 'Lingering worker' },
    { paneKey: 'structured-agent-session-w-busy-released:4', orcaSessionId: 'w-busy-released', agentType: 'claude', state: 'working', structuredHostOwned: true, conversationName: 'Busy released worker' }
  ] }
  const hist = [
    { sessionId: 's1', workspaceId: 'p::/repo', hostId: 'local', agent: 'claude', title: 'Released history worker', updatedAt: 100, nativeId: 'w-history', sourceKey: 'hk-1' },
    { sessionId: 's2', workspaceId: 'p::/repo', hostId: 'local', agent: 'claude', title: 'Pinned worker', updatedAt: 90, nativeId: 'w-pinned', sourceKey: 'hk-2' }
  ]
  const pinned = [{ ref: JSON.stringify(['local', 'history', 'hk-2']), title: 'Pinned worker', agent: 'claude', workspace: 'p::/repo', host: 'local', native: false, nativeId: 'w-pinned', session: 's2' }]
  const threads = groupThreads(projects, workspaces, [ws], hist, [], pinned, undefined, new Map(), workers)[0].threads
  const byNative = new Map(threads.map(t => [t.nativeId!, t]))
  assert.deepEqual([...byNative.keys()].sort(), ['coord', 'w-busy-released', 'w-pinned'])
  assert.equal(byNative.get('w-busy-released')!.parentKey, byNative.get('coord')!.key)
  assert.equal(byNative.get('w-busy-released')!.orchestrated, true)
  assert.equal(byNative.get('w-pinned')!.parentKey, byNative.get('coord')!.key)
  assert.equal(byNative.get('w-pinned')!.orchestrated, true)
})

test('catalog pages keep Orca’s unread and orchestration flags', async () => {
  const { catalogPages } = await import('./pages')
  const workspace = { ...live, agents: [{ paneKey: 'terminal-1', agentType: 'codex', state: 'working', parentPaneKey: 'terminal-0', activity: { unread: true, childOf: 'terminal-0' } }] }
  const groups = groupThreads(projects, workspaces, [workspace], [])
  const [page] = catalogPages({ groups, notices: [] }, 1)
  const row = page.groups[0].threads.find(t => t.key === JSON.stringify(['local', 'p::/repo', 'terminal-1']))!
  assert.equal(row.orcaUnread, true)
  assert.equal(row.orchestrated, true)
})

test('a conversation a CLI terminal runs is one row with that terminal; clicking tries Chat and focuses the terminal while the CLI holds it', async () => {
  // The agent ran from a temporary folder, so its saved transcript files under Temporary folders, not the terminal's workspace.
  const saved = { ...history[0], sessionId: 'agy-1', agent: 'antigravity', title: 'Release notes', workspaceId: null, cwd: '/tmp/x',
    historyId: 'h-agy', sourceKey: 's-agy', updatedAt: 40000 }
  const terminal = { paneKey: 'tab:leaf', address: 'term_a', hasLivePty: true, conversationName: 'agy', agentType: 'antigravity', state: 'done', updatedAt: 39000 }
  const running = { ...live, agents: [{ ...terminal, sessionId: 'agy-1' }] }
  const merged = groupThreads(projects, workspaces, [running], [saved])
  assert.deepEqual(merged.flatMap(g => g.threads.map(t => [g.name, t.title, t.terminal, t.session, t.historyKey, t.time])),
    [['Notebook', 'Release notes', 'term_a', 'agy-1', JSON.stringify(['local', 'history', 's-agy']), 40000]])
  // Without the session Orca cannot be matched, so the saved row stays apart.
  assert.equal(groupThreads(projects, workspaces, [{ ...live, agents: [terminal] }], [saved]).flatMap(g => g.threads).length, 2)
  // Once the terminal closes, the saved row keeps the same identity.
  assert.equal(groupThreads(projects, workspaces, [], [saved]).flatMap(g => g.threads)[0].key, merged[0].threads[0].historyKey)

  const results = { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false },
    'agents.list': { agents: [{ terminalId: 'term_a', title: 'agy', agent: 'antigravity', state: 'done', stateStartedAt: 1, sessionId: 'agy-1' }] },
    'terminal.focus': { focused: true } }
  const host = mockHost({ results })
  let opens = 0
  const held = new Refused({ code: 'agent_session_conflict', details: { reason: 'conversationHeldElsewhere' } }, 'antigravity')
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>() => ({ worktrees: [{ ...live, agents: [terminal] }] }) as T, {
    read: async () => ({ links: [], prefs: { fullHistory: true } }), set: async () => ({}), task: async () => ({}), watch: () => () => {}
  }, async () => ({ sessions: [saved] }), async () => { opens++; throw held }) }, { host })
  try {
    const { groups } = await worker.request('threads.list')
    const rows = groups.flatMap(g => g.threads)
    assert.equal(rows.length, 1)
    assert.equal((await worker.request('threads.open', { key: rows[0].key })).notice, '')
    assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term_a' }])
    assert.equal(opens, 1)
  } finally { await worker.deactivate() }
})

test('a saved row whose conversation a terminal holds focuses that exact terminal, and never guesses another', async () => {
  const saved = { ...history[0], sessionId: 'agy-1', agent: 'antigravity', title: 'Release notes', historyId: 'h-agy', sourceKey: 's-agy' }
  const pane = (n: string, updatedAt: number) => ({ paneKey: 'tab:' + n, address: 'term_' + n, hasLivePty: true, conversationName: 'agy ' + n, agentType: 'antigravity', state: 'done', updatedAt })
  const held = new Refused({ code: 'agent_session_conflict', details: { reason: 'conversationHeldElsewhere' } }, 'antigravity')
  for (const [sessions, focused, notice] of [
    [{ term_old: 'agy-1' }, 'term_old', /^$/],
    [{}, undefined, /running this conversation in another terminal/]
  ] as const) {
    // Orca had not reported the session when the list was built, so the rows are apart and the saved row asks Orca first.
    let reported = false
    const results = { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false }, 'terminal.focus': { focused: true },
      'agents.list': () => ({ agents: !reported ? [] : Object.entries(sessions).map(([terminalId, sessionId]) =>
        ({ terminalId, sessionId, title: null, agent: 'antigravity', state: 'done', stateStartedAt: 1 })) }) }
    const host = mockHost({ results })
    const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>() => ({ worktrees: [{ ...live, agents: [pane('old', 1), pane('new', 2)] }] }) as T, {
      read: async () => ({ links: [], prefs: { fullHistory: true } }), set: async () => ({}), task: async () => ({}), watch: () => () => {}
    }, async () => ({ sessions: [saved] }), async () => { throw held }) }, { host })
    try {
      const { groups } = await worker.request('threads.list')
      const row = groups.flatMap(g => g.threads).find(t => t.title === 'Release notes')!
      assert.equal(row.terminal, undefined)
      reported = true
      if (focused) assert.match((await worker.request('threads.open', { key: row.key })).notice, notice)
      else await assert.rejects(worker.request('threads.open', { key: row.key }), notice)
      assert.deepEqual(host.callsOf('terminal.focus'), focused ? [{ terminalId: focused }] : [])
    } finally { await worker.deactivate() }
  }
})

test('an Antigravity conversation Orca lists without its chat goes back to the chat that owns its agy-sessions folder', () => {
  const chat = '11111111-2222-4333-8444-555555555555'
  const file = (s: string) => `/Users/m/Library/Application Support/orca/agy-sessions/cf4c4732fd3b8f8a55b60871950a2f22/brain/${s}/.system_generated/logs/transcript_full.jsonl`
  const current = { ...history[0], agent: 'antigravity', sessionId: 'now', title: 'Sidebar redesign', historyId: 'h-now', sourceKey: 's-now', filePath: file('now'), nativeId: chat, updatedAt: 20000 }
  const earlier = { ...current, sessionId: 'before', title: 'Antigravity before', historyId: 'h-before', sourceKey: 's-before', filePath: file('before'), nativeId: null, workspaceId: null, updatedAt: 10000 }
  const parent = { ref: JSON.stringify(['local', 'p::/repo', 'chat', 'one']), title: 'Plan', agent: 'codex', native: true, nativeId: 'one', host: 'local', workspace: 'p::/repo' }
  const child = { ref: JSON.stringify(['local', 'p::/repo', 'chat', chat]), title: 'Sidebar redesign', agent: 'antigravity', native: true, nativeId: chat, host: 'local', workspace: 'p::/repo' }
  // The chat is closed: only its link and its transcripts are left, and Orca names the owner of one of them.
  for (const sessions of [[current, earlier], [earlier]]) {
    const claimed = claimAntigravityTranscripts(sessions, [parent.nativeId, child.nativeId])
    const rows = groupThreads(projects, workspaces, [live], claimed, [{ parent, child, created: 1 }]).flatMap(g => g.threads).filter(t => t.agent === 'antigravity')
    assert.equal(rows.length, 1)
    assert.equal(rows[0].nativeId, chat)
    assert.equal(rows[0].parentKey, JSON.stringify(['local', 'p::/repo', 'chat', 'one']))
    assert.equal(rows[0].blocked, undefined)
  }
})

test('threads.nest nests and unnests threads in the same workspace and refuses cross-workspace, self and loop drops', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'threadex-nest-'))
  const dbPath = join(dir, 'library.sqlite3')
  const withDb = <T,>(fn: (db: ReturnType<typeof connect>) => T) => { const db = connect(dbPath); try { return fn(db) } finally { db.close() } }
  const second = { ...projects[0], id: 'q', name: 'Other', path: '/other' }
  const secondWs = { ...workspaces[0], id: 'q::/other', projectId: 'q', path: '/other' }
  const sessions: History[] = [
    { ...history[0], sessionId: 's-a', sourceKey: 'sa', historyId: 'ha', nativeId: 'chat-a', title: 'Alpha', workspaceId: 'p::/repo', updatedAt: 3000 },
    { ...history[0], sessionId: 's-b', sourceKey: 'sb', historyId: 'hb', nativeId: 'chat-b', title: 'Beta', workspaceId: 'p::/repo', updatedAt: 2000 },
    { ...history[0], sessionId: 's-c', sourceKey: 'sc', historyId: 'hc', nativeId: 'chat-c', title: 'Other workspace', workspaceId: 'q::/other', cwd: '/other', updatedAt: 1000 }
  ]
  const host = mockHost({ results: {
    'project.list': { projects: [...projects, second], truncated: false },
    'workspace.list': { workspaces: [...workspaces, secondWs], truncated: false }
  } })
  const store = {
    read: async () => ({ ...withDb(readState), prefs: { fullHistory: true } }),
    set: async () => ({}), task: async () => ({}), watch: () => () => {},
    nest: async (child: Parameters<typeof saveNestedLink>[1], parent: Parameters<typeof saveNestedLink>[2]) => withDb(db => saveNestedLink(db, child, parent)),
    unnest: async (child: Parameters<typeof saveNestedLink>[1]) => withDb(db => removeNestedLink(db, child.ref, child.nativeId))
  }
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>() => ({ worktrees: [] }) as T, store, async () => ({ sessions })) }, { host })
  try {
    const first = await worker.request('threads.list')
    const byTitle = (groups: typeof first.groups, title: string) => groups.flatMap(g => g.threads).find(t => t.title === title)!
    const alpha = byTitle(first.groups, 'Alpha'), beta = byTitle(first.groups, 'Beta'), other = byTitle(first.groups, 'Other workspace')
    // Valid nest in the same workspace.
    assert.deepEqual(await worker.request('threads.nest', { childKey: beta.key, parentKey: alpha.key }), { notice: '' })
    const nested = await worker.request('threads.list')
    assert.equal(byTitle(nested.groups, 'Beta').parentKey, byTitle(nested.groups, 'Alpha').key)
    // Self drop refused.
    assert.match((await worker.request('threads.nest', { childKey: alpha.key, parentKey: alpha.key })).notice, /nested under itself/)
    // Loop drop refused: Alpha sits above Beta.
    assert.match((await worker.request('threads.nest', { childKey: alpha.key, parentKey: beta.key })).notice, /make a loop/)
    // Cross-workspace drop refused.
    assert.match((await worker.request('threads.nest', { childKey: other.key, parentKey: alpha.key })).notice, /same Orca workspace/)
    // Unnest removes the link.
    assert.deepEqual(await worker.request('threads.nest', { childKey: beta.key, parentKey: null }), { notice: '' })
    const unnested = await worker.request('threads.list')
    assert.equal(byTitle(unnested.groups, 'Beta').parentKey, undefined)
    // Unnesting a top-level thread returns a clear notice.
    assert.match((await worker.request('threads.nest', { childKey: beta.key, parentKey: null })).notice, /not nested/)
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('archiving an idle native chat closes and clears attention; active chats require stop (close -> archive -> ack); non-native only archives', async () => {
  const events: string[] = []
  const rpcCalls: [string, unknown][] = []
  const logged: string[] = []
  let failDismiss = false
  const fakeRpc = async (method: string, params: object) => {
    events.push(method)
    rpcCalls.push([method, params])
    if (method === 'agentSession.history') return { liveCursor: { epoch: 3, sequence: 12 } }
    if (failDismiss) throw new Error('rpc down')
    return { ok: true }
  }
  const agents = [
    { paneKey: 'structured-agent-session-idle', orcaSessionId: 'idle', agentType: 'codex', state: 'done', structuredHostOwned: true },
    { paneKey: 'structured-agent-session-busy', orcaSessionId: 'busy', agentType: 'codex', state: 'working', structuredHostOwned: true },
    { paneKey: 'structured-agent-session-wait', orcaSessionId: 'wait', agentType: 'codex', state: 'waiting', structuredHostOwned: true },
    { paneKey: 'structured-agent-session-blk', orcaSessionId: 'blk', agentType: 'codex', state: 'blocked', structuredHostOwned: true }
  ]
  const histOnly = { ...history[0], sessionId: 'hist-1', sourceKey: 'hist-1', historyId: 'h1', nativeId: null }
  const prefs: Record<string, string | boolean> = { fullHistory: true }
  const host = mockHost({ results: {
    'project.list': { projects, truncated: false },
    'workspace.list': { workspaces, truncated: false },
    'agents.list': { agents: [] }
  } })
  const worker = await mountWorker({ default: orca => threadWorker(
    { ...orca, log: msg => logged.push(msg) },
    async <T,>() => ({ worktrees: [{ ...live, agents }] }) as T,
    { read: async () => ({ prefs: { ...prefs }, links: [] }), set: async (k, v) => { events.push('set:' + k); prefs[k] = v; return {} }, task: async () => ({}), watch: () => () => {} },
    async () => ({ sessions: [histOnly] }), undefined, undefined, undefined, () => new Map(),
    (sid, _rpc, log, opts) => dismissArchivedChat(sid, fakeRpc, log, opts)
  ) }, { host })
  try {
    await worker.request('threads.list')
    const archKey = (id: string) => 'archive:' + JSON.stringify(['local', 'chat', id])
    // Idle native chat: archives, then closes tab and acknowledges attention.
    await worker.request('threads.pref', { key: archKey('idle'), value: true })
    assert.equal(prefs[archKey('idle')], true)
    assert.deepEqual(events, ['set:' + archKey('idle'), 'agentSession.history', 'agentSession.close', 'agentSession.acknowledgeAttention'])
    assert.deepEqual(rpcCalls[2], ['agentSession.acknowledgeAttention', { sessionId: 'idle', observedCursor: { epoch: 3, sequence: 12 } }])
    // Unarchive does nothing extra.
    events.length = 0; rpcCalls.length = 0
    await worker.request('threads.pref', { key: archKey('idle'), value: false })
    assert.equal(prefs[archKey('idle')], false)
    assert.deepEqual(rpcCalls, [])
    // Active chat with stop: true -> close, then write archive mark, then acknowledgeAttention.
    events.length = 0; rpcCalls.length = 0
    await worker.request('threads.pref', { key: archKey('busy'), value: true, stop: true })
    assert.equal(prefs[archKey('busy')], true)
    assert.deepEqual(events, ['agentSession.history', 'agentSession.close', 'set:' + archKey('busy'), 'agentSession.acknowledgeAttention'])
    // Active chat without stop: archive only, never close.
    events.length = 0; rpcCalls.length = 0
    for (const id of ['wait', 'blk']) {
      await worker.request('threads.pref', { key: archKey(id), value: true })
      assert.equal(prefs[archKey(id)], true)
    }
    assert.deepEqual(rpcCalls, [])
    // History-only (non-native) row: only gets archive mark, never close or acknowledge.
    const histArch = 'archive:' + JSON.stringify(['local', 'session', 'codex', 'hist-1'])
    await worker.request('threads.pref', { key: histArch, value: true })
    assert.equal(prefs[histArch], true)
    assert.deepEqual(rpcCalls, [])
    // Failure in close / acknowledgeAttention is logged and still archives.
    failDismiss = true
    await worker.request('threads.pref', { key: archKey('busy'), value: true, stop: true })
    assert.equal(prefs[archKey('busy')], true)
    assert.equal(logged.length, 2)
  } finally { await worker.deactivate() }
})
