import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { activeTabOf, antigravityAnnotations, antigravityFolder, chatAgents, claudeDesktop, claudeNonInteractive, codexProjects, codexThreadFlags, isClaudeNonInteractiveHead, orchestrationWorkers, project, readActiveTab, startFolder } from './history'
import { claudeCronJobs, claudeMarks, codexMarks, orcaMarks } from './schedules'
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
  const { archived } = await claudeDesktop(root)
  assert.deepEqual([...archived], ['c1'])
  const result = { sessions: [{ id: 'local:claude:c1', sessionId: 'c1', agent: 'claude', title: 'Old', createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-03-01T00:00:00Z', previewMessages: [{ role: 'assistant', timestamp: '2026-01-02T00:00:00Z' }] }] }
  const row = project(result, { archivedClaude: archived }).sessions[0]
  assert.equal(row.archived, true)
  assert.equal(row.createdAt, 1767225600000)
  // A rewritten transcript file does not count as new activity.
  assert.equal(row.updatedAt, 1767312000000)
  assert.deepEqual([...(await claudeDesktop(join(root, 'absent'))).archived], [])
})

/** A Codex home with `.codex-global-state.sqlite` as Codex desktop writes it. */
function codexState(home: string, rows: [scope: string, key: string, value: unknown][]) {
  database(join(home, '.codex-global-state.sqlite'), 'CREATE TABLE settings (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key)) WITHOUT ROWID')
  const db = new DatabaseSync(join(home, '.codex-global-state.sqlite'))
  for (const [scope, key, value] of rows) db.prepare('INSERT INTO settings VALUES (?, ?, ?)').run(scope, key, JSON.stringify(value))
  db.close()
}
const unchanged = (path: string) => { const before = [readFileSync(path), statSync(path).mtimeMs]; return () => assert.deepEqual([readFileSync(path), statSync(path).mtimeMs], before) }

test('Codex projects come from the SQLite global state and stay read-only', async () => {
  const home = folder()
  codexState(home, [['global', 'local-projects', { p1: { name: 'company', rootPaths: ['/biz'] }, p2: { name: 'partnerships', rootPaths: ['/biz', 'relative'] } }],
    ['global', 'thread-project-assignments', { t1: { projectKind: 'local', projectId: 'p2' }, t2: { projectKind: 'local', projectId: 'gone' }, t3: { projectKind: 'local', projectId: 'p1' }, t4: { projectKind: 'remote', projectId: 'p1' } }]])
  const check = unchanged(join(home, '.codex-global-state.sqlite'))
  const names = await codexProjects(home)
  assert.deepEqual(names, { t1: { name: 'partnerships', roots: ['/biz'] }, t3: { name: 'company', roots: ['/biz'] } })
  check()
  assert.ok(!existsSync(join(home, '.codex-global-state.sqlite-journal')))
  const result = { sessions: [{ id: 'local:codex:t1', sessionId: 't1', agent: 'codex', title: 'Daily' }] }
  assert.equal(project(result, { codexProjectNames: names }).sessions[0].codexProject, 'partnerships')
  assert.deepEqual(await codexProjects(folder()), {})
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

test('the tab a workspace shows is its isActive tab, else the one activeTabId or the active group names', async () => {
  const chat = (id: string, isActive = false) => ({ type: 'agent-session', id: 'agent-session:' + id, sessionId: id, agent: 'codex', title: id, isActive })
  // As Orca 1.4.309 answers session.tabs.list.
  assert.deepEqual(activeTabOf({ activeGroupId: 'g', activeTabId: 'agent-session:b', activeTabType: 'agent-session',
    tabGroups: [{ id: 'g', activeTabId: 'agent-session:b' }], tabs: [chat('a'), chat('b', true)] }),
  { type: 'agent-session', id: 'agent-session:b', sessionId: 'b', agent: 'codex' })
  assert.equal(activeTabOf({ activeTabId: 'agent-session:a', tabs: [chat('a'), chat('b')] })?.sessionId, 'a')
  assert.equal(activeTabOf({ activeGroupId: 'g', tabGroups: [{ id: 'h', activeTabId: 'agent-session:x' }, { id: 'g', activeTabId: 'agent-session:b' }], tabs: [chat('a'), chat('b')] })?.sessionId, 'b')
  // A chat tab not listed yet is still named by its tab ID.
  assert.deepEqual(activeTabOf({ activeTabId: 'agent-session:new', tabs: [] }), { type: 'agent-session', id: 'agent-session:new', sessionId: 'new' })
  // A terminal row names the pane its agent status uses.
  assert.deepEqual(activeTabOf({ activeTabId: 'tab-1', tabs: [{ type: 'terminal', id: 'tab-1::leaf-0', parentTabId: 'tab-1', leafId: 'leaf-0', isActive: false },
    { type: 'terminal', id: 'tab-1::leaf-1', parentTabId: 'tab-1', leafId: 'leaf-1', isActive: true }] }),
  { type: 'terminal', id: 'tab-1::leaf-1', paneKey: 'tab-1:leaf-1' })
  assert.deepEqual(activeTabOf({ activeTabId: 'editor-1', tabs: [{ type: 'editor', id: 'editor-1' }] }), { type: 'editor', id: 'editor-1' })
  assert.equal(activeTabOf({ tabs: [chat('a')] }), null)
  assert.equal(activeTabOf(undefined), null)
  const calls: unknown[] = []
  const rpc: Rpc = async (method, args) => { calls.push([method, args]); return { activeTabId: 'agent-session:a', tabs: [chat('a', true)] } }
  assert.equal((await readActiveTab('identity:repo:main', rpc))?.sessionId, 'a')
  assert.deepEqual(calls, [['session.tabs.list', { worktree: 'identity:repo:main' }]])
  await assert.rejects(readActiveTab('p::/a', async () => { throw new Error('gone') }))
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
  const { titles } = await antigravityAnnotations(home)
  assert.deepEqual([...titles].sort(), [['a1', 'Software Release Status And Plan'], ['a2', 'Café "menu"']])
  const row = { id: 'local:antigravity:a1', executionHostId: 'local', sessionId: 'a1', agent: 'antigravity', title: 'where are we at with the release?', cwd: null, messageCount: 2, previewMessages: [] }
  assert.equal(project({ sessions: [row] }, { antigravityTitles: titles }).sessions[0].title, 'Software Release Status And Plan')
  assert.equal(project({ sessions: [row] }).sessions[0].title, 'where are we at with the release?')
})

test('Codex thread flags: exec runs and archived threads by ID, subagents skipped, the database left untouched', () => {
  const home = folder(), path = join(home, 'state_5.sqlite')
  assert.deepEqual(codexThreadFlags(home), { archived: new Set(), exec: new Set() })
  assert.equal(existsSync(path), false)
  database(path, `CREATE TABLE threads (id TEXT PRIMARY KEY, source TEXT, archived INTEGER, rollout_path TEXT);
    INSERT INTO threads VALUES ('exec-1','exec',0,'a'),('exec-2','exec',1,'b'),('vs-1','vscode',0,'c'),('vs-2','vscode',1,'d'),
      ('cli-1','cli',1,'e'),('sub-1','{"subagent":"review"}',1,'f'),('sub-2','{"subagent":{"other":"exec"}}',0,'g'),('old-1',NULL,1,'h');`)
  const before = readFileSync(path), mtime = statSync(path).mtimeMs
  const flags = codexThreadFlags(home)
  assert.deepEqual([...flags.exec].sort(), ['exec-1', 'exec-2'])
  // A thread with no recorded source is no subagent, so its archive still counts.
  assert.deepEqual([...flags.archived].sort(), ['cli-1', 'exec-2', 'old-1', 'vs-2'])
  assert.deepEqual(readFileSync(path), before)
  assert.equal(statSync(path).mtimeMs, mtime)
  assert.equal(existsSync(path + '-wal'), false)
  assert.equal(existsSync(path + '-journal'), false)
})

test('Codex thread flags are empty when the threads table has drifted or the file is not a database', () => {
  const drifted = folder()
  database(join(drifted, 'state_5.sqlite'), "CREATE TABLE threads (id TEXT, kind TEXT); INSERT INTO threads VALUES ('a','exec');")
  assert.deepEqual(codexThreadFlags(drifted), { archived: new Set(), exec: new Set() })
  const missing = folder()
  database(join(missing, 'state_5.sqlite'), 'CREATE TABLE other (id TEXT);')
  assert.deepEqual(codexThreadFlags(missing), { archived: new Set(), exec: new Set() })
  const broken = folder()
  writeFileSync(join(broken, 'state_5.sqlite'), 'not a database')
  assert.deepEqual(codexThreadFlags(broken), { archived: new Set(), exec: new Set() })
})

test('Antigravity archive flags come from both annotation layouts, in every Antigravity home', async () => {
  const home = folder()
  const at = (root: string) => { const dir = join(home, '.gemini', root, 'annotations'); mkdirSync(dir, { recursive: true }); return dir }
  const app = at('antigravity'), ide = at('antigravity-ide'), cli = at('antigravity-cli')
  writeFileSync(join(app, 'multi.pbtxt'), 'title: "Plan the release"\narchived:true\narchival_status_timestamp:{seconds:1}\n')
  writeFileSync(join(app, 'single.pbtxt'), 'title:"Old notes" archived:true  archival_status_timestamp:{seconds:1} conversation_group_id:"g"')
  writeFileSync(join(app, 'open.pbtxt'), 'title:"Still going"  last_user_view_time:{seconds:1}')
  // Not the field itself: a title that mentions it, a false value and a longer field name.
  writeFileSync(join(app, 'lookalike.pbtxt'), 'title:"why archived:true?" unarchived:true archived: false')
  // Escaped quotes stay inside their string, in either quote style.
  writeFileSync(join(app, 'escaped.pbtxt'), 'title:"say \\" archived:true \\"" note:\'it\\\' archived:true\'  archived: false')
  writeFileSync(join(app, 'escaped-archived.pbtxt'), 'title:"ends in \\\\" archived:true')
  writeFileSync(join(ide, 'ide.pbtxt'), 'archived: true')
  writeFileSync(join(cli, 'cli.pbtxt'), 'title:"CLI chat"')
  const { titles, archived } = await antigravityAnnotations(home)
  assert.deepEqual([...archived].sort(), ['escaped-archived', 'ide', 'multi', 'single'])
  assert.equal(titles.get('multi'), 'Plan the release')
  assert.equal(titles.get('cli'), 'CLI chat')
  const row = (sessionId: string, executionHostId = 'local') => ({ id: `${executionHostId}:antigravity:${sessionId}`, executionHostId, sessionId, agent: 'antigravity', title: sessionId, messageCount: 1 })
  const projected = project({ sessions: [row('multi'), row('open'), row('single', 'runtime:fra')] }, { antigravityArchived: archived }).sessions
  assert.deepEqual(projected.map(s => [s.sessionId, !!s.archived]), [['multi', true], ['open', false], ['single', false]])
})

test('a Claude transcript head is a -p run only by a subprocess lineage or a first sdk-cli entrypoint', () => {
  const head = (...lines: object[]) => lines.map(l => JSON.stringify(l)).join('\n') + '\n'
  const queued = { type: 'queue-operation', operation: 'enqueue' }
  assert.equal(isClaudeNonInteractiveHead(head(queued, { type: 'user', entrypoint: 'sdk-cli' }, { type: 'assistant', entrypoint: 'orca' })), true)
  assert.equal(isClaudeNonInteractiveHead(head({ type: 'user', entrypoint: 'claude-desktop' }, { type: 'user', entrypoint: 'sdk-cli' })), false)
  assert.equal(isClaudeNonInteractiveHead(head({ type: 'user', entrypoint: 'orca' })), false)
  assert.equal(isClaudeNonInteractiveHead(head({ type: 'derived-from', v: 1, sessions: [{ type: 'claude_code_session', id: 'p', via: 'subprocess' }] },
    { type: 'user', entrypoint: 'claude-desktop' })), true)
  assert.equal(isClaudeNonInteractiveHead(head({ type: 'derived-from', v: 1, sessions: [{ type: 'claude_code_session', id: 'p', via: 'launch' }] },
    { type: 'user', entrypoint: 'claude-desktop' })), false)
  assert.equal(isClaudeNonInteractiveHead(head({ type: 'derived-from', sessions: 'subprocess' })), false)
  // Only the head counts, and a cut-off or broken line is skipped.
  assert.equal(isClaudeNonInteractiveHead(head(...Array.from({ length: 40 }, () => queued), { entrypoint: 'sdk-cli' })), false)
  assert.equal(isClaudeNonInteractiveHead('{"broken\n' + head({ entrypoint: 'sdk-cli' })), true)
  assert.equal(isClaudeNonInteractiveHead(''), false)
})

test('Claude -p transcripts are found from at most the first 64 KB, and the verdict is kept per file', async () => {
  const dir = folder()
  const write = (name: string, ...lines: object[]) => { const path = join(dir, name); writeFileSync(path, lines.map(l => JSON.stringify(l)).join('\n') + '\n'); return path }
  const print = write('print.jsonl', { type: 'user', entrypoint: 'sdk-cli' })
  const chat = write('chat.jsonl', { type: 'user', entrypoint: 'claude-desktop' })
  // The deciding line starts past the first 64 KB.
  const late = write('late.jsonl', { type: 'user', text: 'x'.repeat(70000) }, { type: 'user', entrypoint: 'sdk-cli' })
  const missing = join(dir, 'missing.jsonl')
  assert.deepEqual([...await claudeNonInteractive([print, chat, late, missing, print])], [print])
  writeFileSync(chat, JSON.stringify({ entrypoint: 'sdk-cli' }) + '\n')
  assert.deepEqual([...await claudeNonInteractive([chat])], [], 'a decided head is not read again')
  writeFileSync(missing, JSON.stringify({ entrypoint: 'sdk-cli' }) + '\n')
  assert.deepEqual([...await claudeNonInteractive([missing])], [missing], 'an unreadable file is tried again')
  // A transcript listed before its first turn is written is decided once the entrypoint arrives.
  const pending = write('pending.jsonl', { type: 'queue-operation', operation: 'enqueue' })
  assert.deepEqual([...await claudeNonInteractive([pending])], [])
  writeFileSync(pending, [{ type: 'queue-operation', operation: 'enqueue' }, { type: 'user', entrypoint: 'sdk-cli' }].map(l => JSON.stringify(l)).join('\n') + '\n')
  assert.deepEqual([...await claudeNonInteractive([pending])], [pending], 'an undecided head is read again')
})

test('project marks Codex exec and Claude -p runs non-interactive unless an Orca chat holds them, and source archives on every local row', () => {
  const row = (agent: string, sessionId: string, extra: object = {}) => ({ id: `local:${agent}:${sessionId}`, executionHostId: 'local', sessionId, agent,
    title: sessionId, filePath: `/t/${sessionId}.jsonl`, messageCount: 2, ...extra })
  const held = { structuredSession: { sessionId: 'native', workspaceId: 'w' } }
  const sessions = [row('codex', 'exec'), row('codex', 'exec-held', held), row('codex', 'archived', { ...held, filePath: '/db#orca-journal:x' }),
    row('codex', 'chat'), row('claude', 'print'), row('claude', 'print-held', held),
    { ...row('codex', 'exec'), id: 'runtime:fra:codex:exec', executionHostId: 'runtime:fra' },
    { ...row('claude', 'print'), id: 'runtime:fra:claude:print', executionHostId: 'runtime:fra' }]
  const projected = project({ sessions }, { codexExec: new Set(['exec', 'exec-held']), codexArchived: new Set(['archived', 'exec']),
    claudeNonInteractive: new Set(['/t/print.jsonl', '/t/print-held.jsonl']) }).sessions
  assert.deepEqual(projected.map(s => [s.hostId, s.sessionId, !!s.nonInteractive, !!s.archived]), [
    ['local', 'exec', true, true], ['local', 'exec-held', false, false], ['local', 'archived', false, true], ['local', 'chat', false, false],
    ['local', 'print', true, false], ['local', 'print-held', false, false], ['runtime:fra', 'exec', false, false], ['runtime:fra', 'print', false, false]])
})

test('orchestrationWorkers reads worker-to-coordinator pairs read-only and handles absent or drifted databases', () => {
  const dir = folder(), path = join(dir, 'orchestration.db')
  assert.deepEqual(orchestrationWorkers(path), new Map())
  assert.equal(existsSync(path), false)
  database(path, `CREATE TABLE dispatch_contexts (id TEXT, assignee_orca_session_id TEXT, creator_orca_session_id TEXT);
    INSERT INTO dispatch_contexts VALUES ('d1','w1','c1'),('d2','w2',NULL),('d3',NULL,'c1'),('d4','w1','c2');`)
  const before = readFileSync(path), mtime = statSync(path).mtimeMs
  assert.deepEqual(orchestrationWorkers(path), new Map([['w1', 'c2'], ['w2', null]]))
  assert.deepEqual(readFileSync(path), before)
  assert.equal(statSync(path).mtimeMs, mtime)
  assert.equal(existsSync(path + '-wal'), false)
  const drifted = join(folder(), 'orchestration.db')
  database(drifted, "CREATE TABLE dispatch_contexts (id TEXT); INSERT INTO dispatch_contexts VALUES ('d1');")
  assert.deepEqual(orchestrationWorkers(drifted), new Map())
  const broken = join(folder(), 'orchestration.db')
  writeFileSync(broken, 'not sqlite')
  assert.deepEqual(orchestrationWorkers(broken), new Map())
})

test('Claude CronCreate jobs mark a running session until deleted, expired or fired', () => {
  const dir = folder()
  const home = join(dir, 'home'), transcript = join(home, 'projects', 'p', 'live.jsonl')
  mkdirSync(join(home, 'projects', 'p'), { recursive: true })
  mkdirSync(join(home, 'sessions'))
  const created = (id: string, at: string, extra: object = {}) => [
    { type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id: `use-${id}`, name: 'CronCreate', input: { cron: '17 */6 * * *' } }] } },
    { type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: `use-${id}`, content: 'Scheduled' }] },
      toolUseResult: { id, humanSchedule: 'Every 6 hours at :17', recurring: true, durable: false, nextFireAt: Date.parse(at) + 3600_000, maxAgeMs: 30 * 86400_000, ...extra } }]
  const lines = [...created('old', '2026-12-14T10:00:00Z'), ...created('cf6723a2', '2026-12-15T13:13:50Z')]
  writeFileSync(transcript, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
  writeFileSync(join(home, 'sessions', '101.json'), JSON.stringify({ pid: 101, sessionId: 'live', startedAt: Date.parse('2026-12-15T12:59:00Z') }))
  writeFileSync(join(home, 'sessions', '102.json'), JSON.stringify({ pid: 102, sessionId: 'gone', startedAt: 0 }))
  const now = Date.parse('2026-12-15T16:00:00Z')
  const running = (pid: number) => pid === 101
  const rows = [{ sessionId: 'live', filePath: transcript }, { sessionId: 'gone', filePath: transcript }]
  assert.deepEqual(claudeMarks(rows, [home], now, running), { live: 'attached' })
  // The job from before the process started died with the earlier process.
  assert.deepEqual(claudeCronJobs(readFileSync(transcript, 'utf8'), Date.parse('2026-12-15T12:59:00Z')).map(j => j.id), ['cf6723a2'])
  // Past its 30-day age limit.
  assert.deepEqual(claudeMarks(rows, [home], now + 31 * 86400_000, running), {})
  // A process that ended leaves no job behind.
  assert.deepEqual(claudeMarks(rows, [home], now, () => false), {})
  // CronDelete removes it; a failed CronDelete does not.
  const del = (id: string, error: boolean) => [
    { type: 'assistant', timestamp: '2026-12-15T15:00:00Z', message: { content: [{ type: 'tool_use', id: `del-${error}`, name: 'CronDelete', input: { id } }] } },
    { type: 'user', timestamp: '2026-12-15T15:00:00Z', message: { content: [{ type: 'tool_result', tool_use_id: `del-${error}`, is_error: error, content: 'x' }] } }]
  writeFileSync(transcript, [...lines, ...del('cf6723a2', true)].map(l => JSON.stringify(l)).join('\n') + '\n')
  assert.deepEqual(claudeMarks(rows, [home], now, running), { live: 'attached' })
  writeFileSync(transcript, [...lines, ...del('cf6723a2', false)].map(l => JSON.stringify(l)).join('\n') + '\n')
  assert.deepEqual(claudeMarks(rows, [home], now, running), {})
  // A one-shot job is gone once it fires.
  const once = created('once', '2026-12-15T14:00:00Z', { recurring: false })
  writeFileSync(transcript, once.map(l => JSON.stringify(l)).join('\n') + '\n')
  assert.deepEqual(claudeMarks(rows, [home], Date.parse('2026-12-15T14:30:00Z'), running), { live: 'attached' })
  assert.deepEqual(claudeMarks(rows, [home], Date.parse('2026-12-15T15:30:00Z'), running), {})
})

test('project marks a Claude chat with a standing CronCreate job, and its Orca chat', () => {
  const result = { sessions: [{ id: 'local:claude:c1', sessionId: 'c1', agent: 'claude', title: 'Logger', structuredSession: { sessionId: 'native-c', workspaceId: 'w1' } },
    { id: 'local:codex:c1', sessionId: 'c1', agent: 'codex', title: 'Same id, other agent' }] }
  const catalog = project(result, { claudeMarks: { c1: 'attached' } })
  assert.deepEqual(catalog.sessions.map(s => s.schedule), ['attached', undefined])
  assert.deepEqual(catalog.scheduledChats, { 'native-c': 'attached' })
})
