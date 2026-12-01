import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { NativeChatTarget } from './open-chat'
import { threadWorker } from './worker'
import { groupThreads, type History } from './model'
import { history, live, projects, workspaces } from './fixtures'

const noTabs = async () => ({ tabs: [], partial: false })

test('a conversation is listed with its chat\'s workspace, unless that workspace does not contain its recorded folder', () => {
  const other = { id: 'q', hostId: 'local', name: 'Elsewhere', path: '/elsewhere', kind: 'folder' }
  const otherWs = { id: 'q::/elsewhere', hostId: 'local', projectId: 'q', name: 'Elsewhere', path: '/elsewhere', kind: 'folder' }
  const misfiled = { ...history[0], workspaceId: otherWs.id, cwd: '/repo/sub', nativeId: 'held', historyId: 'h', sourceKey: 's' }
  const tab = { sessionId: 'held', workspace: otherWs.id, title: 'Investigate build times', agent: 'codex', state: 'open' }
  for (const tabs of [[], [tab]]) {
    const gs = groupThreads([...projects, other], [...workspaces, otherWs], [], [misfiled], [], [], tabs)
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

test('a chat just opened from history keeps the transcript time, so the list does not jump', () => {
  const saved = { ...history[0], historyId: 'h', sourceKey: 's', adoptId: 'adopted' }
  const tab = { sessionId: 'adopted', workspace: workspaces[0].id, title: 'Codex Chat', agent: 'codex', state: 'open' }
  const threads = groupThreads(projects, workspaces, [], [saved], [], [], [tab], new Map([['adopted', 99999]]))[0].threads
  assert.equal(threads.length, 1)
  assert.equal(threads[0].nativeId, 'adopted')
  assert.equal(threads[0].time, saved.updatedAt)
})

test('temporary and home folders collect in one group each, last, and unsupported agents are marked', () => {
  const at = (cwd: string, sourceKey: string, agent = 'codex') => ({ ...history[0], workspaceId: null, cwd, sourceKey, agent })
  const gs = groupThreads(projects, workspaces, [], [at('/private/tmp/a', 'a'), at('/private/var/folders/x/T/b', 'b'),
    at('/Users/someone', 'c'), at('/repo', 'd', 'copilot'), at('/proj', 'e', 'claude')], [], [], [], new Map(), { codex: ['codex'], claude: ['claude'] })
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
  assert.equal(groups[1].target, null)
})
test('every thread click requests a chat action and + asks for a native chat', async () => {
  const nativeCalls: (string | undefined)[][] = []
  const calls: string[][] = []
  const cli = async <T,>(args: string[]): Promise<T> => {
    calls.push(args)
    if (args[0] === 'worktree') return { worktrees: [live] } as T
    if (args[1] === 'installed') return { agents: [{ id: 'aider', name: 'Aider' }, { id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex', default: true }] } as T
    return {} as T
  }
  const results = { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false },
    'agent.listSessions': { sessions: history, truncated: false }, 'agents.list': { agents: [] }, 'workspace.open': { opened: true } }
  const host = mockHost({ results })
  const worker = await mountWorker({ default: orca => threadWorker(orca, cli,
    { read: async () => ({ prefs: { fullHistory: true }, links: [] }), set: async () => ({}),
      task: async () => ({}), watch: () => () => {} }, async () => ({ sessions: history, chatAgents: ['claude', 'codex'] }), async target => {
      nativeCalls.push([target.newSessionId || target.nativeId, target.session, target.workspace])
      return { sessionId: target.newSessionId || target.nativeId || 'adopted', workspace: target.workspace }
    }, noTabs) }, { host })
  const { groups } = await worker.request('threads.list')
  const g = groups[0]
  assert.deepEqual(g.threads.map(t => t.title), ['Plan the migration', 'Review changes', 'Investigate build times'])
  const notices = []
  for (const t of g.threads) notices.push((await worker.request('threads.open', { key: t.key })).notice)
  assert.deepEqual(notices, ['', 'This terminal has no saved conversation that Orca can open in Chat.', ''])
  // The + picker follows Orca's menu: chats (default first), then installed agents that start in a terminal.
  assert.deepEqual((await worker.request('threads.agents', { key: g.key })).agents.map(a => `${a.id}:${a.surface}`),
    ['codex:chat', 'claude:chat', 'aider:terminal'])
  await worker.request('threads.new', { key: g.key, sessionId: 'fresh-chat' })
  assert.deepEqual(host.callsOf('workspace.open').map(c => (c as { workspaceId: string }).workspaceId), ['p::/repo', 'p::/repo', 'p::/repo'])
  // Each open selects the chat again after showing its workspace.
  assert.deepEqual(nativeCalls, [['one', undefined, 'p::/repo'], ['one', undefined, 'p::/repo'], [undefined, 'previous', 'p::/repo'],
    ['adopted', undefined, 'p::/repo'], ['fresh-chat', undefined, 'p::/repo'], ['fresh-chat', undefined, 'p::/repo']])
  assert.deepEqual(host.callsOf('agent.resume'), [])
  assert.deepEqual(host.callsOf('terminal.focus'), [])
  assert.deepEqual(calls[calls.length - 1], ['agent', 'installed', '--worktree', 'id:p::/repo'])
  await worker.deactivate()
})

test('child links survive empty chat inventory and provider children keep their parent', () => {
  const parent = { ref: JSON.stringify(['local','p::/repo','chat','one']), title: 'Plan the migration', agent: 'codex',
    native: true, nativeId: 'one', host: 'local', workspace: 'p::/repo' }
  const child = { ...parent, ref: JSON.stringify(['local','p::/repo','chat','new']), title: 'Independent chat', nativeId: 'new' }
  const projected = { ...live, agents: [{ ...live.agents[0], children: [
    { id: 'a', name: 'Review', state: 'working' },
    { id: 'b', parentChildWorkId: 'a', name: 'Read logs', state: 'done' }
  ] }] }
  const groups = groupThreads(projects, workspaces, [projected], history, [{ parent, child, created: 20000 }])
  const threads = groups[0].threads
  const byTitle = (name: string) => threads.find(t => t.title === name)!
  assert.equal(byTitle('Independent chat').parentKey, byTitle('Plan the migration').key)
  assert.equal(byTitle('Review').parentKey, byTitle('Plan the migration').key)
  assert.equal(byTitle('Read logs').parentKey, byTitle('Review').key)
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
  const other = { ...more, sourceKey: 'b', historyId: 'full:b' }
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
  const item = { ...history[0], workspaceId: null, cwd: '/other', agent: 'grok', sourceKey: 'source', historyId: 'local:grok:id:/other' }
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
    async () => ({ sessions: [item] }), async target => { opened.push([target.historyId ?? target.nativeId, target.workspace]); return { sessionId: 'adopted', workspace: target.workspace } }, noTabs) }, { host })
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
    calls.push(args)
    return {hits:[{agent:base.agent,sessionId:base.sessionId,source:{filePath:other.filePath}}],page:{cursor:'next',hasMore:true}} as T
  }
  const worker=await mountWorker({default:orca=>threadWorker(orca,cli,{
    read:async()=>({links:[],prefs:{fullHistory:true}}),set:async()=>({}),task:async()=>({}),watch:()=>()=>{}
  },async()=>({sessions:[base,other]}), undefined, noTabs)},{host})
  try {
    const list=await worker.request('threads.list')
    const result=await worker.request('threads.search',{query:'test message',cursor:'previous'})
    assert.deepEqual(result,{keys:[list.groups[0].threads.find(t=>t.key.includes('s2'))!.key],cursor:'next'})
    assert.deepEqual(calls,[['search','--query','test message','--scope','conversation','--limit','50','--cursor','previous']])
  } finally {await worker.deactivate()}
})

test('empty native tabs appear before the first turn and merge with a live or saved session by ID', () => {
  const tab = {sessionId:'one', workspace:workspaces[0].id, title:'Codex Chat', agent:'codex', state:'open'}
  const seen = new Map([['one', 50000]])
  const blank = groupThreads(projects,workspaces,[],[],[],[],[tab],seen)[0]
  assert.equal(blank.target, workspaces[0].id)
  assert.equal(blank.threads[0].time, 50000)
  assert.equal(blank.threads[0].nativeId, 'one')
  const recorded = {...history[0], title:'Title from history', nativeId:'one', historyId:'h1'}
  const withHistory = groupThreads(projects,workspaces,[],[recorded],[],[],[tab],seen)[0].threads
  assert.equal(withHistory.length,1)
  assert.equal(withHistory[0].time,recorded.updatedAt)
  const afterFirstTurn = groupThreads(projects,workspaces,[live],[recorded],[],[],[tab],seen)[0].threads
  assert.equal(afterFirstTurn.filter(t => t.nativeId === 'one').length, 1)
  assert.equal(afterFirstTurn.find(t => t.nativeId === 'one')?.key,blank.threads[0].key)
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
  }, async () => ({ sessions: [newer, older] }), undefined, noTabs) }, { host })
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
  const tab = { sessionId: 'kid', workspace: alias.id, title: 'Opus review', agent: 'claude', state: 'working' }
  const threads = groupThreads(projects, [...workspaces, alias], [live], [], [{ parent, child, created: 1 }], [], [tab])[0].threads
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
  const tab = { sessionId: 'five', workspace: workspaces[0].id, title: 'Blank', agent: 'codex', state: 'done', outcome: 'cancellation' }
  const byId = new Map(groupThreads(projects, workspaces, [ended], [], [], [], [tab])[0].threads.map(t => [t.nativeId, t.outcome]))
  assert.deepEqual(Object.fromEntries(byId), { one: 'failure', three: 'interruption', four: 'success', five: 'cancellation' })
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
  }, noTabs) }, { host })
  try {
    const { groups } = await worker.request('threads.list')
    for (const t of groups[0].threads) await worker.request('threads.open', { key: t.key })
    assert.deepEqual(opened.sort(), [['a', '/a.jsonl', '/accounts/one/home'], ['b', '/b.jsonl', '/accounts/one/home']])
  } finally { await worker.deactivate() }
})

test('history Orca will not resume in Chat is marked on its row: empty transcripts and Antigravity references', () => {
  const at = (sourceKey: string, more: Partial<History>) => ({ ...history[0], sourceKey, ...more })
  const [g] = groupThreads(projects, workspaces, [], [
    at('empty', { empty: true }), at('held', { empty: true, nativeId: 'chat' }),
    at('ide', { agent: 'antigravity', filePath: '/Users/x/.gemini/antigravity-ide/brain/1/overview.txt' }),
    at('acp', { agent: 'antigravity', filePath: '/Users/x/.gemini/antigravity-acp/brain/2/overview.txt' }),
    at('cli', { agent: 'antigravity', filePath: '/Users/x/.gemini/antigravity-cli/brain/3/overview.txt' })])
  const blocked = (key: string) => g.threads.find(t => t.key === JSON.stringify(['local', 'history', key]))?.blocked
  assert.match(blocked('empty')!, /no messages/)
  assert.equal(blocked('held'), undefined)
  assert.equal(blocked('ide'), undefined)
  assert.equal(blocked('acp'), undefined)
  assert.equal(blocked('cli'), undefined)
  const reference = (key: string) => g.threads.find(t => t.key === JSON.stringify(['local', 'history', key]))?.reference
  assert.deepEqual([reference('ide'), reference('acp'), reference('cli'), reference('empty')], [true, true, undefined, undefined])
})

test('an Antigravity app transcript continues in a new Antigravity chat that reads it, and reopens that same chat', async () => {
  const transcript = '/Users/x/.gemini/antigravity/brain/1/.system_generated/logs/transcript_full.jsonl'
  const row = { ...history[0], historyId: 'agy', sourceKey: 'agy', agent: 'antigravity', filePath: transcript, workspaceId: null, cwd: '/repo' }
  const host = mockHost({ results: { 'project.list': { projects, truncated: false }, 'workspace.list': { workspaces, truncated: false }, 'workspace.open': { opened: true } } })
  const targets: NativeChatTarget[] = []
  const renames: string[][] = []
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>(args: string[]) => { if (args[0] === 'chat') renames.push(args); return { worktrees: [] } as T }, {
    read: async () => ({ links: [], prefs: { fullHistory: true } }), set: async () => ({}), task: async () => ({}), watch: () => () => {}
  }, async () => ({ sessions: [row] }), async target => { targets.push(target); return { sessionId: target.newSessionId || target.nativeId!, workspace: target.workspace } }, noTabs) }, { host })
  try {
    const { groups } = await worker.request('threads.list')
    const [thread] = groups[0].threads
    assert.equal(thread.reference, true)
    assert.equal(thread.blocked, undefined)
    await worker.request('threads.open', { key: thread.key })
    await worker.request('threads.open', { key: thread.key })
    // Each open also reselects the chat's tab after showing its workspace.
    const creates = targets.filter(t => t.newSessionId)
    assert.equal(creates.length, 2)
    assert.equal(creates[0].agent, 'antigravity')
    assert.equal(creates[0].workspace, 'p::/repo')
    assert.equal(creates[0].newSessionId, creates[1].newSessionId, 'the same chat every time')
    assert.match(creates[0].firstMessage!, /^Review the chat transcript at "\/Users\/x\/\.gemini\/antigravity\/brain\/1\//)
    assert.equal(renames[0].at(-1), thread.title)
  } finally { await worker.deactivate() }
})

test('a search page from an older index restarts from the first page, and the panel is told to replace its hits', async () => {
  const base={...history[0],historyId:'h1',sourceKey:'s1',filePath:'/a/one.jsonl'}
  const host=mockHost({results:{'project.list':{projects,truncated:false},'workspace.list':{workspaces,truncated:false}}})
  const calls:string[][]=[]
  const cli=async <T,>(args:string[])=>{
    if (args[0]==='worktree') return {worktrees:[]} as T
    calls.push(args)
    if (args.includes('stale')) return {kind:'stale-cursor'} as T
    if (args.includes('rejected')) throw new Error('The host did not recognise that --cursor value.')
    return {kind:'results',hits:[{agent:base.agent,sessionId:base.sessionId,source:{filePath:base.filePath}}],page:{hasMore:false}} as T
  }
  const worker=await mountWorker({default:orca=>threadWorker(orca,cli,{
    read:async()=>({links:[],prefs:{fullHistory:true}}),set:async()=>({}),task:async()=>({}),watch:()=>()=>{}
  },async()=>({sessions:[base]}), undefined, noTabs)},{host})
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
  }, async () => ({ sessions: [{ ...history[0], historyId: 'h', sourceKey: 's' }] }), undefined, noTabs) }, { host })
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
      'project.list': { projects }, 'workspace.list': { workspaces }
    } })
    const worker = await mountWorker({ default: orca => threadWorker({ ...orca, grantedCapabilities: grants },
      async <T,>(args: string[]) => {
        if (args[0] === 'search') searches.push(args)
        return (args[0] === 'search' ? { hits: [] } : { worktrees: [] }) as T
      }, { read: async () => ({ prefs: { fullHistory: true }, links: [] }), set: async () => ({}), task: async () => ({}), watch: () => () => {} },
      async (_force, includeSchedules) => { scans.push(includeSchedules); return { sessions: [] } }, undefined, noTabs)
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
    'project.list': { projects }, 'workspace.list': { workspaces }, 'agent.listSessions': { sessions: [], truncated: false }
  } })
  const worker = await mountWorker({ default: orca => threadWorker(orca, async <T,>(args: string[]) => {
    if (args[0] === 'search') searches++
    return (args[0] === 'search' ? { hits: [] } : { worktrees: [] }) as T
  }, { read: async () => ({ prefs: { ...prefs }, links: [] }), set: async (key, value) => { prefs[key] = value; return {} },
    task: async () => ({}), watch: () => () => {} },
  async () => { scans++; return { sessions: history } }, undefined, noTabs) }, { host })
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
