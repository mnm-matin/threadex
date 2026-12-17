import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrcaError } from './cli'
import { archiveThread, brief, connect, dismissChild, nestChild, newChild, readState, setPref, startChild, unnestChild, type ChildRequest, type Orca } from './library'
import { firstMessage, framedBrief } from './relay'
import type { Rpc } from './runtime'

const parent = { ref: 'parent', host: 'local', workspace: 'p::repo', native: true, nativeId: 'p', title: 'Parent', agent: 'claude' }

function setup(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'threadex-library-'))
  const db = connect(join(folder, 'library.sqlite3'))
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }) })
  const calls: [string, any][] = []
  const runtime: Rpc = async (method, fields) => {
    calls.push([method, fields])
    if (method === 'agentSession.createSupport') return { supported: true }
    assert.equal(method, 'agentSession.create')
    return { ok: true }
  }
  const orca = (rpc: Rpc, cli: Orca['cli'] = (async () => ({})) as Orca['cli']): Orca => ({ rpc, cli })
  const run = (o: Orca, cmd: ChildRequest['cmd'] = 'suggest', prompt = 'Review the parser.', agent?: string, model?: string) =>
    newChild(db, { cmd, parentRecord: JSON.stringify(parent), title: 'Review', prompt, agent, model }, o)
  const one = (sql: string) => db.prepare(sql).get() as Record<string, any> | undefined
  return { db, calls, runtime, orca, run, one }
}

const unknownAgent = async (): Promise<never> => { throw new OrcaError('No agent', 'agent_unknown') }

test('suggest, review, start and replay', async t => {
  const { db, calls, runtime, orca, run, one } = setup(t)
  const o = orca(runtime)
  const sid = (await run(o)).taskId!
  assert.equal(calls.length, 0)
  assert.equal(one('SELECT prompt FROM child_tasks')!.prompt, 'Review the parser.')
  for (let i = 0; i < 2; i++) assert.equal((await startChild(db, sid, o)).sessionId, sid)
  assert.equal(calls.length, 2)
  const fields = calls.at(-1)![1]
  assert.equal(fields.worktree, 'id:p::repo')
  assert.deepEqual(fields.firstMessage.body.blocks, [{ type: 'text', text: firstMessage('p', framedBrief('Review the parser.')) }])
  assert.match(fields.firstMessage.body.blocks[0].text, /<\/system-reminder>\n\nTask \(from the session that started this one\):\nReview the parser\.$/)
  assert.equal(fields.envelope.sessionId, sid)
  const link = JSON.parse(one('SELECT record FROM children')!.record)
  assert.deepEqual(link.parent, parent)
  assert.equal(link.child.nativeId, sid)
})

test('a retry uses the same operation and first message after a lost receipt', async t => {
  const { db, calls, runtime, orca, run } = setup(t)
  const lost: Rpc = async (method, fields) => {
    const result = await runtime(method, fields)
    if (method.endsWith('.create')) throw new Error('connection lost')
    return result
  }
  const unreachable = async (): Promise<never> => { throw new OrcaError('Orca is not running.', 'runtime_unavailable') }
  const result = await run(orca(lost, unreachable), 'new')
  const sid = result.taskId!
  assert.match(result.notice, /connection lost/)
  await assert.rejects(dismissChild(db, sid, orca(lost, unreachable)))
  await startChild(db, sid, orca(runtime))
  assert.deepEqual(calls[1], calls[2])
})

test('an empty chat has no first message, and a suggestion can be dismissed', async t => {
  const { db, calls, runtime, orca, run } = setup(t)
  const o = orca(runtime)
  await dismissChild(db, (await run(o)).taskId!, o)
  assert.equal(calls.length, 0)
  await run(o, 'new', '')
  assert.equal('firstMessage' in calls[1][1], false)
})

test('a selected reviewer and model survive staging', async t => {
  const { db, calls, runtime, orca, run } = setup(t)
  const o = orca(runtime)
  await startChild(db, (await run(o, 'suggest', 'Review the parser.', 'antigravity', 'gemini-4-neon-high')).taskId!, o)
  const fields = calls.at(-1)![1]
  assert.equal(fields.agent, 'antigravity')
  assert.deepEqual(fields.options, { model: 'gemini-4-neon-high' })
  assert.equal(fields.optionsMode, 'replace-model-selection')
})

test('a refused launch can be dismissed and an accepted one is kept', async t => {
  const { db, runtime, orca, run, one } = setup(t)
  const refused: Rpc = async (method, fields) => {
    if (method === 'session.tabs.list') return { tabs: [] }
    const result = await runtime(method, fields)
    if (method.endsWith('.create')) throw new Error('Unknown model for this agent.')
    return result
  }
  let sid = (await run(orca(refused, unknownAgent), 'new', 'Review the parser.', undefined, 'no-such-model')).taskId!
  assert.equal(one('SELECT phase FROM child_tasks')!.phase, 'starting')
  assert.deepEqual(await dismissChild(db, sid, orca(refused, unknownAgent)), { notice: '' })
  assert.equal(one('SELECT 1 FROM child_tasks'), undefined)
  assert.equal(one('SELECT 1 FROM children'), undefined)
  const shown = orca(refused, (async () => ({ places: [] })) as Orca['cli'])
  sid = (await run(shown, 'new')).taskId!
  assert.match((await dismissChild(db, sid, shown)).notice, /already started/)
  assert.equal(JSON.parse(one('SELECT record FROM children')!.record).child.nativeId, sid)
  assert.equal(one('SELECT 1 FROM child_tasks'), undefined)
})

test('the agy alias selects the antigravity agent', async t => {
  const { db, calls, runtime, orca, run } = setup(t)
  const o = orca(runtime)
  await startChild(db, (await run(o, 'suggest', 'Review the parser.', 'agy')).taskId!, o)
  assert.equal(calls.at(-1)![1].agent, 'antigravity')
})

test('an empty child in the tab inventory keeps its parent after a lost receipt', async t => {
  const { db, orca, run, one } = setup(t)
  const loseCreateReply: Rpc = async (method, fields: any) => {
    if (method === 'agentSession.createSupport') return { supported: true }
    assert.equal(method, 'agentSession.create')
    assert.equal('firstMessage' in fields, false)
    throw new Error('Lost create reply')
  }
  const sid = (await run(orca(loseCreateReply), 'new', '')).taskId!
  const readTabs: Rpc = async (method, params) => {
    assert.deepEqual([method, params], ['session.tabs.list', { worktree: 'id:p::repo' }])
    return { tabs: [{ type: 'agent-session', sessionId: sid }] }
  }
  assert.match((await dismissChild(db, sid, orca(readTabs, unknownAgent))).notice, /already started/)
  const link = JSON.parse(one('SELECT record FROM children')!.record)
  assert.deepEqual(link.parent, parent)
  assert.equal(link.child.nativeId, sid)
})

test('an unsupported host or agent never launches a terminal', async t => {
  const { db, orca, run } = setup(t)
  const o = orca(async () => ({ supported: false }))
  const result = await run(o, 'new')
  assert.match(result.notice, /cannot start a native/)
  await dismissChild(db, result.taskId!, o)
})

test('preferences, pins and links read back as the sidebar stores them', async t => {
  const { db, runtime, orca, run } = setup(t)
  setPref(db, 'sort', 'name')
  setPref(db, 'pin:a', true, JSON.stringify(parent))
  setPref(db, 'pin:b', true)
  const sid = (await run(orca(runtime))).taskId!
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
  const { db, calls, runtime, orca, one } = setup(t)
  const o = orca(runtime)
  const request = (parentRecord: object, background?: string) =>
    newChild(db, { cmd: 'suggest', parentRecord: JSON.stringify(parentRecord), title: 'Review', prompt: 'Review the parser.', background }, o)
  const sid = (await request(parent, 'The user prefers tables.')).taskId!
  assert.deepEqual(brief(db, sid), { brief: 'Review the parser.', background: 'The user prefers tables.' })
  await startChild(db, sid, o)
  const text = calls.at(-1)![1].firstMessage.body.blocks[0].text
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
  await nestChild(db, 'leaf', 'top', o)
  const parents = (db.prepare('SELECT record FROM children').all() as { record: string }[]).map(r => JSON.parse(r.record))
  assert.deepEqual(parents.map(l => [l.child.nativeId, l.parent.nativeId, l.nested]), [['mid', 'top', true], ['leaf', 'top', true]])
  assert.equal(one("SELECT turn FROM relay_turns WHERE session='leaf'")!.turn, 't1')
  assert.equal(one("SELECT 1 AS x FROM relay_turns WHERE session='mid'"), undefined)
  await assert.rejects(nestChild(db, 'top', 'mid', o), /loop/)
  await assert.rejects(nestChild(db, 'top', 'top', o), /itself/)
  await assert.rejects(nestChild(db, 'away', 'top', o), /same Orca workspace/)
  assert.deepEqual(unnestChild(db, 'orca_session_id:leaf'), { sessionId: 'leaf', nested: false })
  assert.equal(one("SELECT 1 AS x FROM relay_turns WHERE session='leaf'"), undefined)
  assert.throws(() => unnestChild(db, 'leaf'), /not nested/)
})

test('--folder starts the subthread in the project holding that folder', async t => {
  const { db, calls, runtime, orca } = setup(t)
  const asked: string[] = []
  const cli = (async (args: string[]) => {
    if (args[0] !== 'worktree') return {}
    asked.push(args[3])
    if (args[3] === 'path:/home/me/personal') return { worktree: { id: 'r::/home/me/personal', hostId: 'local' } }
    throw new OrcaError('selector_not_found', 'selector_not_found')
  }) as Orca['cli']
  const o = orca(runtime, cli)
  await newChild(db, { cmd: 'new', parentRecord: JSON.stringify(parent), title: 'Deposit search', prompt: 'Search.', folder: '/home/me/personal/trip/notes' }, o)
  assert.deepEqual(asked, ['path:/home/me/personal/trip/notes', 'path:/home/me/personal/trip', 'path:/home/me/personal'])
  assert.equal(calls.at(-1)![1].worktree, 'id:r::/home/me/personal')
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
