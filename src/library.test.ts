import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrcaError } from './cli'
import { connect, dismissChild, newChild, readState, setPref, startChild, type ChildRequest, type Orca } from './library'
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
  assert.deepEqual(fields.firstMessage.body.blocks, [{ type: 'text', text: 'Review the parser.' }])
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
})
