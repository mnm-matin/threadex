import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'
import { OrcaError } from './cli'
import { archiveThread, brief, connect, dismissChild, nestChild, newChild, readState, setPref, startChild, unnestChild, type ChildRequest, type Orca } from './library'
import { firstMessage, framedBrief } from './relay'
import type { Rpc } from './runtime'

const parent = { ref: 'parent', host: 'local', workspace: 'p::repo', native: true, nativeId: 'p', title: 'Parent', agent: 'claude' }

function setup(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'threadex-library-'))
  const db = connect(join(folder, 'library.sqlite3'))
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }) })
  // `orca agent launch` calls; the chat it starts is chat-1, chat-2 and so on.
  const calls: string[][] = []
  const launcher = (async (args: string[]) => {
    if (args[1] !== 'launch') return {}
    calls.push(args)
    return { outcome: { kind: 'structured', sessionId: 'chat-' + calls.length } }
  }) as Orca['cli']
  const orca = (rpc: Rpc = async () => ({}), cli: Orca['cli'] = launcher): Orca => ({ rpc, cli })
  const via = (cli: Orca['cli']) => orca(undefined, cli)
  const run = (o: Orca, cmd: ChildRequest['cmd'] = 'suggest', prompt = 'Review the parser.', agent?: string, model?: string) =>
    newChild(db, { cmd, parentRecord: JSON.stringify(parent), title: 'Review', prompt, agent, model }, o)
  const one = (sql: string) => db.prepare(sql).get() as Record<string, any> | undefined
  return { db, calls, launcher, orca, via, run, one }
}

/** The value after `name` in a CLI call. */
const flag = (args: string[], name: string) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
const lostLaunch = async (): Promise<never> => {
  throw new OrcaError('Orca could not confirm the launch outcome.', 'agent_session_operation_unknown', { operationId: '1700000000000-' + 'a'.repeat(32) })
}

test('suggest, review, start and replay', async t => {
  const { db, calls, orca, run, one } = setup(t)
  const o = orca()
  const task = (await run(o)).taskId!
  assert.equal(calls.length, 0)
  assert.equal(one('SELECT prompt FROM child_tasks')!.prompt, 'Review the parser.')
  for (let i = 0; i < 2; i++) assert.equal((await startChild(db, task, o)).sessionId, 'chat-1')
  assert.equal(calls.length, 1)
  const args = calls[0]
  assert.deepEqual(args.slice(0, 8), ['agent', 'launch', '--agent', 'claude', '--worktree', 'id:p::repo', '--surface', 'chat'])
  assert.equal(flag(args, '--prompt'), firstMessage('p', framedBrief('Review the parser.')))
  assert.match(flag(args, '--prompt')!, /<\/system-reminder>\n\nTask \(from the session that started this one\):\nReview the parser\.$/)
  assert.equal(args.includes('--focus'), false)
  const link = JSON.parse(one('SELECT record FROM children')!.record)
  assert.deepEqual(link.parent, parent)
  assert.equal(link.child.nativeId, 'chat-1')
  assert.equal(link.child.ref, JSON.stringify(['local', 'p::repo', 'chat', 'chat-1']))
  assert.deepEqual({ ...one('SELECT session FROM relay_turns') }, { session: 'chat-1' })
})

test('a launch Orca could not confirm is replayed with its operation ID, never started twice', async t => {
  const { db, calls, launcher, via, run, one } = setup(t)
  const result = await run(via(lostLaunch), 'new')
  assert.match(result.notice, /could not confirm/)
  assert.equal(one('SELECT phase FROM child_tasks')!.phase, 'starting')
  await startChild(db, result.taskId!, via(launcher))
  assert.equal(flag(calls[0], '--retry-launch'), '1700000000000-' + 'a'.repeat(32))
  assert.equal(one('SELECT 1 AS x FROM child_tasks'), undefined)
})

test('an empty chat has no first message, and a suggestion can be dismissed', async t => {
  const { db, calls, orca, run } = setup(t)
  const o = orca()
  assert.deepEqual(await dismissChild(db, (await run(o)).taskId!), { notice: '' })
  assert.equal(calls.length, 0)
  await run(o, 'new', '')
  assert.equal(calls[0].includes('--prompt'), false)
})

test('a selected reviewer and model survive staging', async t => {
  const { db, calls, orca, run } = setup(t)
  const o = orca()
  await startChild(db, (await run(o, 'suggest', 'Review the parser.', 'antigravity', 'gemini-4-neon-high')).taskId!, o)
  assert.equal(flag(calls[0], '--agent'), 'antigravity')
  assert.equal(flag(calls[0], '--model'), 'gemini-4-neon-high')
})

test('a refused launch can be dismissed; an unconfirmed one says its chat may exist', async t => {
  const { db, via, run, one } = setup(t)
  const refused = async (): Promise<never> => { throw new OrcaError('Unknown model for this agent.', 'invalid_argument') }
  let task = (await run(via(refused), 'new', 'Review the parser.', undefined, 'no-such-model')).taskId!
  assert.equal(one('SELECT phase FROM child_tasks')!.phase, 'starting')
  assert.match((await dismissChild(db, task)).notice, /may|If Orca did start/)
  assert.equal(one('SELECT 1 AS x FROM child_tasks'), undefined)
  assert.equal(one('SELECT 1 AS x FROM children'), undefined)
  task = (await run(via(lostLaunch), 'new')).taskId!
  assert.match((await dismissChild(db, task)).notice, /stays open/)
  await assert.rejects(dismissChild(db, task), /already been started or dismissed/)
})

test('the agy alias selects the antigravity agent', async t => {
  const { db, calls, orca, run } = setup(t)
  const o = orca()
  await startChild(db, (await run(o, 'suggest', 'Review the parser.', 'agy')).taskId!, o)
  assert.equal(flag(calls[0], '--agent'), 'antigravity')
})

test('an agent Orca starts in a terminal instead is not linked', async t => {
  const { db, via, run, one } = setup(t)
  const terminal = (async () => ({ outcome: { kind: 'terminal', handle: 'term-1' } })) as Orca['cli']
  const result = await run(via(terminal), 'new')
  assert.match(result.notice, /in a terminal/)
  assert.equal(one('SELECT 1 AS x FROM children'), undefined)
  await assert.rejects(dismissChild(db, result.taskId!), /already been started or dismissed/)
})

test('preferences, pins and links read back as the sidebar stores them', async t => {
  const { db, orca, run } = setup(t)
  setPref(db, 'sort', 'name')
  setPref(db, 'pin:a', true, JSON.stringify(parent))
  setPref(db, 'pin:b', true)
  const sid = (await run(orca())).taskId!
  let state = readState(db)
  assert.deepEqual(state.prefs, { sort: 'name', 'pin:a': true, 'pin:b': true })
  assert.deepEqual(state.pinned, [parent])
  assert.deepEqual(state.links.map(l => [l.child.nativeId, l.phase]), [[sid, 'suggested']])
  setPref(db, 'pin:a', false)
  state = readState(db)
  assert.deepEqual(state.pinned, [])
  assert.equal(state.prefs['pin:a'], false)
  // To-do shares the saved-reference table under its own key prefix so checking off a to-do leaves pins intact.
  setPref(db, 'pin:a', true, JSON.stringify(parent))
  setPref(db, 'todo:a', true, JSON.stringify(parent))
  assert.equal(readState(db).pinned?.length, 2)
  setPref(db, 'todo:a', false)
  state = readState(db)
  assert.deepEqual(state.pinned, [parent])
  assert.equal(state.prefs['todo:a'], false)
  assert.equal(state.prefs['pin:a'], true)
})

test('a brief with background is framed as Desktop frames it', async t => {
  const { db, calls, orca, one } = setup(t)
  const o = orca()
  const request = (parentRecord: object, background?: string) =>
    newChild(db, { cmd: 'suggest', parentRecord: JSON.stringify(parentRecord), title: 'Review', prompt: 'Review the parser.', background }, o)
  const sid = (await request(parent, 'The user prefers tables.')).taskId!
  assert.deepEqual(brief(db, sid), { brief: 'Review the parser.', background: 'The user prefers tables.' })
  await startChild(db, sid, o)
  const text = flag(calls[0], '--prompt')!
  assert.ok(text.endsWith('Task (from the session that started this one):\nBackground (from the session that started this one):\nThe user prefers tables.\n\nTask:\nReview the parser.'))
  const link = JSON.parse(one('SELECT record FROM children')!.record)
  assert.equal(link.background, undefined)
  assert.deepEqual({ ...one('SELECT turn, reported FROM relay_turns') }, { turn: '', reported: 0 })
  await assert.rejects(newChild(db, { cmd: 'new', parentRecord: JSON.stringify(parent), title: 'x', background: 'context only' }, o), /--prompt/)
})

test('nest moves an existing chat under a parent, refuses loops and other workspaces, and unnest frees it', async t => {
  const { db, orca, one } = setup(t)
  const chats: Record<string, { worktreeId: string; title: string }> = {
    top: { worktreeId: 'p::repo', title: 'Top' }, mid: { worktreeId: 'p::repo', title: 'Mid' },
    leaf: { worktreeId: 'p::repo', title: 'Leaf' }, away: { worktreeId: 'q::other', title: 'Away' } }
  const cli = (async (args: string[]) => {
    const chat = chats[args[2].replace('orca_session_id:', '')]
    return { places: chat ? [{ kind: 'chat', hostId: 'local', agent: 'claude', ...chat }] : [] }
  }) as Orca['cli']
  const o = orca(async () => ({}), cli)
  db.prepare("INSERT INTO relay_turns VALUES ('leaf', 't1', 1, 0, 'old', 0)").run()
  assert.deepEqual(await nestChild(db, 'mid', 'top', o), { sessionId: 'mid', parent: 'top', title: 'Mid', parentTitle: 'Top' })
  await nestChild(db, 'leaf', 'mid', o)
  // A report still waiting for the old parent follows the chat to its new one.
  db.prepare("INSERT INTO relay_notes VALUES ('turn:leaf:t2', 'mid', 'leaf', 'note', 1, 0, NULL)").run()
  await nestChild(db, 'leaf', 'top', o)
  assert.equal(one("SELECT recipient FROM relay_notes WHERE id='turn:leaf:t2'")!.recipient, 'top')
  const parents = (db.prepare('SELECT record FROM children').all() as { record: string }[]).map(r => JSON.parse(r.record))
  assert.deepEqual(parents.map(l => [l.child.nativeId, l.parent.nativeId, l.nested]), [['mid', 'top', true], ['leaf', 'top', true]])
  assert.equal(one("SELECT turn FROM relay_turns WHERE session='leaf'")!.turn, 't1')
  assert.equal(one("SELECT 1 AS x FROM relay_turns WHERE session='mid'"), undefined)
  await assert.rejects(nestChild(db, 'top', 'mid', o), /loop/)
  await assert.rejects(nestChild(db, 'top', 'top', o), /itself/)
  await assert.rejects(nestChild(db, 'away', 'top', o), /same Orca workspace/)
  assert.deepEqual(unnestChild(db, 'orca_session_id:leaf'), { sessionId: 'leaf', nested: false })
  assert.equal(one("SELECT 1 AS x FROM relay_turns WHERE session='leaf'"), undefined)
  assert.equal(one("SELECT 1 AS x FROM relay_notes WHERE source='leaf'"), undefined)
  assert.throws(() => unnestChild(db, 'leaf'), /not nested/)
})

test('nest takes a terminal agent as the child, keyed as the sidebar keys it, and unnest frees it by its Orca session ID', async t => {
  const { db, orca } = setup(t)
  const saved = { pane: env.ORCA_PANE_KEY, claude: env.CLAUDE_CODE_SESSION_ID }
  t.after(() => { for (const [k, v] of [['ORCA_PANE_KEY', saved.pane], ['CLAUDE_CODE_SESSION_ID', saved.claude]] as const) v === undefined ? delete env[k] : env[k] = v })
  const places: Record<string, unknown[]> = { top: [{ kind: 'chat', hostId: 'local', agent: 'claude', worktreeId: 'p::repo', title: 'Top' }],
    term: [{ kind: 'terminal', hostId: 'local', agent: 'claude', worktreeId: 'p::repo', title: 'Term', paneKey: 'tab-1:leaf-1' }] }
  const o = orca(async () => ({}), (async (args: string[]) => ({ places: places[args[2].replace('orca_session_id:', '')] || [] })) as Orca['cli'])
  const link = () => (db.prepare('SELECT id, record FROM children').all() as { id: string; record: string }[]).map(r => ({ id: r.id, ...JSON.parse(r.record) }))
  // Run inside that terminal, its provider session comes from the agent's environment.
  env.ORCA_PANE_KEY = 'tab-1:leaf-1'
  env.CLAUDE_CODE_SESSION_ID = 'prov-1'
  assert.deepEqual(await nestChild(db, 'term', 'top', o), { sessionId: 'term', parent: 'top', title: 'Term', parentTitle: 'Top' })
  const [first] = link()
  assert.equal(first.id, JSON.stringify(['local', 'session', 'claude', 'prov-1']))
  assert.deepEqual([first.child.native, first.child.session, first.child.terminalSession, first.child.nativeId], [false, 'prov-1', 'term', undefined])
  // Nesting again replaces the link; unnest finds it by the terminal's Orca session ID.
  await nestChild(db, 'orca_session_id:term', 'top', o)
  assert.equal(link().length, 1)
  assert.deepEqual(unnestChild(db, 'term'), { sessionId: 'term', nested: false })
  // From elsewhere, the terminal is keyed by its pane, as its sidebar row is.
  env.ORCA_PANE_KEY = 'tab-9:leaf-9'
  await nestChild(db, 'term', 'top', o)
  assert.deepEqual([link()[0].id, link()[0].child.session], [JSON.stringify(['local', 'p::repo', 'tab-1:leaf-1']), undefined])
  // A terminal cannot be the parent: reports go to native chats.
  await assert.rejects(nestChild(db, 'top', 'term', o), /term runs in a terminal/)
})

test('--folder starts the subthread in the project holding that folder', async t => {
  const { db, calls, launcher, via } = setup(t)
  const asked: string[] = []
  const cli = (async (args: string[]) => {
    if (args[0] !== 'worktree') return launcher(args)
    asked.push(args[3])
    if (args[3] === 'path:/home/me/personal') return { worktree: { id: 'r::/home/me/personal', hostId: 'local' } }
    throw new OrcaError('selector_not_found', 'selector_not_found')
  }) as Orca['cli']
  const o = via(cli)
  await newChild(db, { cmd: 'new', parentRecord: JSON.stringify(parent), title: 'Deposit search', prompt: 'Search.', folder: '/home/me/personal/trip/notes' }, o)
  assert.deepEqual(asked, ['path:/home/me/personal/trip/notes', 'path:/home/me/personal/trip', 'path:/home/me/personal'])
  assert.equal(flag(calls[0], '--worktree'), 'id:r::/home/me/personal')
  const link = JSON.parse((db.prepare('SELECT record FROM children').get() as { record: string }).record)
  assert.equal(link.child.workspace, 'r::/home/me/personal')
  assert.equal(link.parent.nativeId, 'p')
})

test('archive writes the provider session and chat keys the sidebar reads, and unarchive clears them', async t => {
  const { db, orca, one } = setup(t)
  const rpcCalls: [string, unknown][] = []
  const cli = (state = 'done') => (async () => ({ places: [{ kind: 'chat', hostId: 'local', agent: 'claude', worktreeId: 'p::repo', title: 'Done', state }] })) as Orca['cli']
  const o = orca(async (method: string, params: unknown) => {
    rpcCalls.push([method, params])
    return method === 'agentSession.history' ? { providerSession: { id: 'prov' }, liveCursor: { epoch: 2, sequence: 9 } } : { ok: true }
  }, cli())
  assert.deepEqual(await archiveThread(db, 'orca_session_id:kid', true, o), { sessionId: 'kid', title: 'Done', archived: true })
  const value = (k: string) => one(`SELECT value FROM preferences WHERE key='archive:${k}'`)?.value
  assert.equal(value('["local","session","claude","prov"]'), 'true')
  assert.equal(value('["local","chat","kid"]'), 'true')
  // Idle native chat: closes tab and clears Orca attention using the newest journal cursor.
  assert.deepEqual(rpcCalls.slice(1), [
    ['agentSession.close', { sessionId: 'kid' }],
    ['agentSession.acknowledgeAttention', { sessionId: 'kid', observedCursor: { epoch: 2, sequence: 9 } }]
  ])
  // Unarchive does nothing extra.
  const unarchiveCalls: string[] = []
  await archiveThread(db, 'kid', false, orca(async (m: string) => { unarchiveCalls.push(m); throw new Error('offline') }, cli()))
  assert.equal(value('["local","chat","kid"]'), 'false')
  assert.deepEqual(unarchiveCalls, ['agentSession.history'])
  // Active (working/blocked/waiting) native chat: refused without --stop; with --stop runs close -> archive -> acknowledgeAttention.
  for (const state of ['working', 'running', 'blocked', 'waiting']) {
    const activeCalls: string[] = []
    await assert.rejects(
      archiveThread(db, 'busy-' + state, true, orca(async (m: string) => { activeCalls.push(m); return {} }, cli(state))),
      /That thread is working; add --stop to stop and archive it\./
    )
    assert.equal(value(`["local","chat","busy-${state}"]`), undefined)
    assert.deepEqual(activeCalls, [])
  }
  const stopSteps: string[] = []
  await archiveThread(db, 'busy-stop', true, orca(async (m: string) => {
    stopSteps.push(m)
    if (m === 'agentSession.close') assert.equal(value('["local","chat","busy-stop"]'), undefined, 'close runs before archive mark')
    if (m === 'agentSession.acknowledgeAttention') assert.equal(value('["local","chat","busy-stop"]'), 'true', 'archive mark runs before acknowledgeAttention')
    return m === 'agentSession.history' ? { providerSession: { id: 'p-stop' }, liveCursor: { epoch: 4, sequence: 7 } } : { ok: true }
  }, cli('working')), { stop: true })
  assert.equal(value('["local","chat","busy-stop"]'), 'true')
  assert.deepEqual(stopSteps, ['agentSession.history', 'agentSession.close', 'agentSession.acknowledgeAttention'])
  // Bookkeeping failure in close / acknowledgeAttention is logged and still archives.
  const logged: string[] = []
  await archiveThread(db, 'flaky', true, orca(async (m: string) => {
    if (m === 'agentSession.history') return { providerSession: { id: 'pf' }, window: { newest: { epoch: 1, sequence: 4 } } }
    throw new Error(m + ' boom')
  }, cli('done')), { log: msg => logged.push(msg) })
  assert.equal(value('["local","chat","flaky"]'), 'true')
  assert.equal(logged.length, 2)
  // A closed chat has no place in Orca: a linked one is archived from its link.
  const closed = (async () => ({ places: [] })) as Orca['cli']
  await assert.rejects(archiveThread(db, 'gone', true, orca(async () => ({}), closed)), /could not identify/)
  db.prepare('INSERT INTO children VALUES (?, ?)').run('ref-gone', JSON.stringify({ parent: {}, child: { nativeId: 'gone', host: 'local', agent: 'claude', title: 'Gone' }, created: 1 }))
  assert.deepEqual(await archiveThread(db, 'gone', true, orca(async () => ({ providerSession: { id: 'p2' } }), closed)), { sessionId: 'gone', title: 'Gone', archived: true })
  assert.equal(value('["local","session","claude","p2"]'), 'true')
})
