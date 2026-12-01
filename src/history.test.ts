import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { antigravityFolder, antigravityTitles, chatAgents, claudeArchived, claudeDesktop, codexProjects, project, readOpenTabs, startFolder } from './history'
import { codexMarks, orcaMarks } from './schedules'
import type { Rpc } from './runtime'

const folder = () => mkdtempSync(join(tmpdir(), 'threadex-history-'))
function database(path: string, sql: string) {
  const db = new DatabaseSync(path)
  db.exec(sql)
  db.close()
}

test('Codex schedule state outranks runs in the same thread', () => {
  const path = join(folder(), 'codex.db')
  assert.deepEqual(codexMarks(path), {})
  assert.equal(existsSync(path), false)
  database(path, `CREATE TABLE automations (kind, target_thread_id, status);
    CREATE TABLE automation_runs (thread_id);
    INSERT INTO automations VALUES ('heartbeat','a','PAUSED'),('heartbeat','a','ACTIVE'),('heartbeat','b','PAUSED'),('cron',NULL,'ACTIVE');
    INSERT INTO automation_runs VALUES ('b'), ('c');`)
  assert.deepEqual(codexMarks(path), { a: 'attached', b: 'paused', c: 'run' })
})

test('run history from before attached schedules', () => {
  const path = join(folder(), 'older.db')
  database(path, "CREATE TABLE automation_runs (thread_id); INSERT INTO automation_runs VALUES ('old');")
  assert.deepEqual(codexMarks(path), { old: 'run' })
})

test('Orca automations page through runs and skip one-time waits', async () => {
  const rpc: Rpc = async (method, args: any) => {
    if (method === 'automation.list') {
      return { automations: [{ bot: { runsIn: 'chat', chat: { sessionId: 'a' } }, enabled: true },
        { bot: { runsIn: 'chat', chat: { sessionId: 'b' } }, once: { by: 2 } }] }
    }
    assert.equal(method, 'automation.runs')
    if ('cursor' in args) return { runs: [{ chatSessionId: 'd' }], nextCursor: null }
    return { runs: [{ chatSessionId: 'a' }, { chatSessionId: 'c' }, { terminalSessionId: 'd' }], nextCursor: 'next' }
  }
  assert.deepEqual(await orcaMarks(rpc), { a: 'attached', c: 'run', d: 'run' })
})

test('project prefers the higher schedule rank and tolerates a missing file path', () => {
  const result = { sessions: [{ id: 'local:codex:t1', sessionId: 't1', agent: 'codex', title: 'Daily check',
    structuredSession: { sessionId: 'native-1', workspaceId: 'w1' } }] }
  const row = project(result, { codexMarks: { t1: 'attached' }, nativeMarks: { 'native-1': 'run' } }).sessions[0]
  assert.equal(row.schedule, 'attached')
  assert.equal(row.filePath, null)
})

test('transcripts without a turn are marked empty', () => {
  const rows = [{ id: 'a', sessionId: 'a', agent: 'codex', messageCount: 0, previewMessages: [{ role: 'system', text: 'x' }] },
    { id: 'b', sessionId: 'b', agent: 'codex', messageCount: 0, previewMessages: [{ role: 'user', text: 'hi' }] },
    { id: 'c', sessionId: 'c', agent: 'codex', messageCount: 3 }]
  const projected = Object.fromEntries(project({ sessions: rows }).sessions.map(s => [s.sessionId, s]))
  assert.deepEqual(['a', 'b', 'c'].map(k => projected[k].empty), [true, undefined, undefined])
})

test('the sidebar keeps preview timestamps and roles only through their effect on the row', () => {
  const timestamp = '2026-01-03T15:30:00Z'
  const catalog = project({ sessions: [{ id: 'example', sessionId: 'example', agent: 'codex',
    title: 'Example session', updatedAt: '2026-01-05T10:00:00Z',
    previewMessages: [{ role: 'assistant', timestamp, text: 'Only the history service needs this body.' }] }] })
  assert.equal(catalog.sessions[0].updatedAt, Date.parse(timestamp))
  assert.equal(catalog.sessions[0].empty, undefined)
  assert.doesNotMatch(JSON.stringify(catalog), /previewMessages|Only the history service/)
})

test('a duplicate history row keeps its newest record, and issues mark the listing partial', () => {
  const rows = [{ id: 'x', sessionId: 'old', agent: 'codex', updatedAt: '2026-01-02T00:00:00Z' },
    { id: 'x', sessionId: 'older', agent: 'codex', updatedAt: '2026-01-01T00:00:00Z' }]
  const result = project({ sessions: rows, issues: [{ kind: 'scan' }] })
  assert.deepEqual(result.sessions.map(s => s.sessionId), ['old'])
  assert.equal(result.partial, true)
  assert.equal(project({ sessions: [], issues: [] }).partial, false)
  assert.throws(() => project({ sessions: [], cancelled: true }), /cancelled/)
})

test('Claude Desktop archive follows the newest record', async () => {
  const root = folder(), org = join(root, 'account', 'org')
  mkdirSync(org, { recursive: true })
  const records = { a: { cliSessionId: 'c1', lastActivityAt: 1, isArchived: false }, b: { cliSessionId: 'c1', lastActivityAt: 2, isArchived: true },
    c: { cliSessionId: 'c2', lastActivityAt: 1, isArchived: false } }
  for (const [name, record] of Object.entries(records)) writeFileSync(join(org, name + '.json'), JSON.stringify(record))
  writeFileSync(join(org, 'broken.json'), '{')
  const archived = await claudeArchived(root)
  assert.deepEqual([...archived], ['c1'])
  const result = { sessions: [{ id: 'local:claude:c1', sessionId: 'c1', agent: 'claude', title: 'Old', createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-03-01T00:00:00Z', previewMessages: [{ role: 'assistant', timestamp: '2026-01-02T00:00:00Z' }] }] }
  const row = project(result, { archivedClaude: archived }).sessions[0]
  assert.equal(row.archived, true)
  assert.equal(row.createdAt, 1767225600000)
  // A rewritten transcript file does not count as new activity.
  assert.equal(row.updatedAt, 1767312000000)
  assert.deepEqual([...await claudeArchived(join(root, 'absent'))], [])
})

test('Codex project names follow thread assignments', async () => {
  const state = join(folder(), 'state.json')
  writeFileSync(state, JSON.stringify({ 'local-projects': { p1: { name: 'recurring tasks' } },
    'thread-project-assignments': { t1: { projectId: 'p1' }, t2: { projectId: 'gone' } } }))
  const names = await codexProjects(state)
  assert.deepEqual(names, { t1: 'recurring tasks' })
  const result = { sessions: [{ id: 'local:codex:t1', sessionId: 't1', agent: 'codex', title: 'Daily' }] }
  assert.equal(project(result, { codexProjectNames: names }).sessions[0].codexProject, 'recurring tasks')
  assert.deepEqual(await codexProjects(join(folder(), 'absent.json')), {})
})

test('a Codex chat starts in the folder its rollout recorded first', async () => {
  const dir = folder(), rollout = join(dir, 'rollout.jsonl')
  writeFileSync(rollout, JSON.stringify({ type: 'session_meta', payload: { cwd: '/start', instructions: 'x'.repeat(100000) } }) + '\n{"type":"turn"}\n')
  assert.equal(await startFolder(rollout), '/start')
  writeFileSync(join(dir, 'other.jsonl'), '{"type":"turn"}\n')
  assert.equal(await startFolder(join(dir, 'other.jsonl')), undefined)
  assert.equal(await startFolder(join(dir, 'absent.jsonl')), undefined)
  const row = { id: 'r', sessionId: 'r', agent: 'codex', filePath: rollout, structuredSession: { workspaceId: 'w', sessionId: 'n' } }
  assert.equal(project({ sessions: [row] }, { startFolders: new Map([[rollout, '/start']]) }).sessions[0].startCwd, '/start')
})

test('open tabs list agent chats and mark an unreadable workspace partial', async () => {
  const rpc: Rpc = async (method, args: any) => {
    assert.equal(method, 'session.tabs.list')
    if (args.worktree === 'id:broken') throw new Error('gone')
    return { tabs: [{ type: 'terminal' }, { type: 'agent-session', sessionId: 's', agent: 'codex', chatStatus: { state: 'working', updatedAt: 5, interrupted: true } },
      { type: 'agent-session', sessionId: 't', agent: 'claude', title: 'Named', chatStatus: { mainAgent: { outcome: 'failure' } } }] }
  }
  assert.deepEqual(await readOpenTabs(['p::/a', 'broken'], rpc), { partial: true, tabs: [
    { workspace: 'p::/a', sessionId: 's', agent: 'codex', title: 'codex', state: 'working', updatedAt: 5, outcome: 'interruption' },
    { workspace: 'p::/a', sessionId: 't', agent: 'claude', title: 'Named', state: 'open', updatedAt: 0, outcome: 'failure' }] })
  assert.deepEqual(await readOpenTabs([], rpc), { tabs: [], partial: false })
})

test('the picker offers the agents Orca lists', async () => {
  const rpc: Rpc = async method => method === 'agentSession.agents' ? { agents: [{ agent: 'codex' }] }
    : { settings: { defaultTuiAgent: 'codex', agentDefaultSurface: 'chat', theme: 'dark' } }
  assert.deepEqual(await chatAgents(rpc), { chatAgents: ['codex'], launchSettings: { defaultTuiAgent: 'codex', agentDefaultSurface: 'chat' } })
  assert.deepEqual(await chatAgents(async () => { throw new Error('unknown method') }), {})
})

test('an Antigravity conversation’s folder comes from its own metadata, since Orca reports none', () => {
  const home = folder()
  const id = '7dff8a72-b0d7-4539-bcc4-a0d4d84b5b05'
  mkdirSync(join(home, '.gemini', 'antigravity', 'conversations'), { recursive: true })
  const db = new DatabaseSync(join(home, '.gemini', 'antigravity', 'conversations', id + '.db'))
  db.exec('CREATE TABLE trajectory_metadata_blob (id text DEFAULT "main", data blob, PRIMARY KEY (id))')
  db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', Buffer.concat([Buffer.from([10, 40]),
    Buffer.from('file:///Users/someone/My%20Project'), Buffer.from([18, 3]), Buffer.from('file:///Users/someone/other')]))
  db.close()
  const transcript = join(home, '.gemini', 'antigravity', 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl')
  assert.equal(antigravityFolder(transcript, home), '/Users/someone/My Project')
  assert.equal(antigravityFolder(transcript.replace(id, 'missing'), home), undefined)
  const row = { id: 'local:antigravity:' + id, sessionId: id, agent: 'antigravity', title: 't', cwd: null, filePath: transcript, messageCount: 3, previewMessages: [] }
  assert.equal(project({ sessions: [row] }, { startFolders: new Map([[transcript, '/Users/someone/My Project']]) }).sessions[0].startCwd, '/Users/someone/My Project')
})

test('Claude Desktop spawned sessions nest under their parent unless their lineage was detached', async () => {
  const dir = join(folder(), 'a', 'o')
  mkdirSync(dir, { recursive: true })
  const write = (name: string, record: object) => writeFileSync(join(dir, name + '.json'), JSON.stringify(record))
  write('p', { sessionId: 'local_p', cliSessionId: 'cli-p', lastActivityAt: 1 })
  write('c', { sessionId: 'local_c', cliSessionId: 'cli-c', lastActivityAt: 1, spawnedFrom: { sessionId: 'local_p', sideSession: true } })
  write('d', { sessionId: 'local_d', cliSessionId: 'cli-d', lastActivityAt: 1, lineageDetached: true, spawnedFrom: { sessionId: 'local_p' } })
  write('x', { sessionId: 'local_x', cliSessionId: 'cli-x', lastActivityAt: 1, spawnedFrom: { sessionId: 'local_gone' } })
  const { parents } = await claudeDesktop(join(dir, '..', '..'))
  assert.deepEqual([...parents], [['cli-c', 'cli-p']])
  const row = (sessionId: string) => ({ id: 'local:claude:' + sessionId, executionHostId: 'local', sessionId, agent: 'claude', title: sessionId, cwd: '/repo', updatedAt: '2026-11-01T00:00:00Z', messageCount: 2, previewMessages: [] })
  const result = project({ sessions: [row('cli-p'), row('cli-c')] }, { claudeParents: parents })
  assert.deepEqual(result.sessions.map(s => [s.sessionId, s.parentSession]), [['cli-p', undefined], ['cli-c', 'cli-p']])
})

test('Antigravity conversations take the title Antigravity gave them, when it has one', async () => {
  const home = folder()
  const annotations = join(home, '.gemini', 'antigravity', 'annotations')
  mkdirSync(annotations, { recursive: true })
  writeFileSync(join(annotations, 'a1.pbtxt'), 'title:"Software Release Status And Plan"  last_user_view_time:{seconds:1}')
  writeFileSync(join(annotations, 'a2.pbtxt'), 'title:"Caf\\303\\251 \\"menu\\""')
  writeFileSync(join(annotations, 'a3.pbtxt'), 'last_user_view_time:{seconds:1}')
  const titles = await antigravityTitles(home)
  assert.deepEqual([...titles].sort(), [['a1', 'Software Release Status And Plan'], ['a2', 'Café "menu"']])
  const row = { id: 'local:antigravity:a1', executionHostId: 'local', sessionId: 'a1', agent: 'antigravity', title: 'where are we at with the release?', cwd: null, messageCount: 2, previewMessages: [] }
  assert.equal(project({ sessions: [row] }, { antigravityTitles: titles }).sessions[0].title, 'Software Release Status And Plan')
  assert.equal(project({ sessions: [row] }).sessions[0].title, 'where are we at with the release?')
})
