import { assert, test } from 'orca/testing'
import { groupThreads, reference, type Group } from './model'
import { aggregateStatus, capBlocks, checkoutLabel, customSectionLimit, formatAge, hiddenReason, idleDays, layout, projectHide, moreRows, projectListLimit, projectSection,
  rowLimit, sections, stableIds, threadOrderId, threadOrderKey, threadPin, threadTodo, todoOrder, rowPref, visibleRows, isUnread, unreadKeys, type Row } from './navigation'
import { history, live, projects, workspaces } from './fixtures'

test('pins survive grouping changes, and archive, unread and transcript search refer to the same thread', () => {
  const gs = groupThreads(projects, workspaces, [live], history),
    g = gs[0],
    t = g.threads[0]
  const p: Record<string, string | boolean> = { [threadPin(g, t, {})]: true }
  assert.equal(sections(gs, p, '')[0].label, 'Pinned')
  assert.equal(sections(gs, { ...p, group: 'connection' }, '')[1].label, 'Local')
  assert.equal(sections(gs, p, 'absent text', new Set([t.key]))[0].rows[0].t.key, t.key)
  p[rowPref('archive', g, t, p)] = true
  assert.ok(!sections(gs, p, '').some((s) => s.rows.some((r) => r.t.key === t.key)))
  assert.equal(sections(gs, { ...p, view: 'archived' }, '')[0].rows[0].t.key, t.key)
  p[rowPref('archive', g, t, p)] = false
  p[rowPref('unread', g, t, p)] = true
  assert.equal(sections(gs, { ...p, view: 'unread' }, '')[0].rows[0].t.key, t.key)
})
test('manual order moves projects only; chats inside keep the chat sort, and an app archive can be undone here', () => {
  const second = { ...projects[0], id: 'q', name: 'Second', path: '/second' }
  const secondWs = { ...workspaces[0], id: 'q::/second', projectId: 'q', path: '/second' }
  const older = { ...history[0], workspaceId: secondWs.id, sourceKey: 'o', sessionId: 'older', updatedAt: 1, archived: true }
  const gs = groupThreads([...projects, second], [...workspaces, secondWs], [live], [...history, older])
  const p: Record<string, string | boolean> = { projects: 'manual', 'order:projects': JSON.stringify([gs[1].key, gs[0].key]) }
  const view = sections(gs, p, '')
  assert.deepEqual(view.map(s => [s.label, s.rows.length]), [['Second', 0], ['Notebook', 3]])
  assert.deepEqual(view[1].rows.map(r => r.t.title), ['Plan the migration', 'Review changes', 'Investigate build times'])
  const archived = gs.find(g => g.name === 'Second')!
  p[rowPref('archive', archived, archived.threads[0], p)] = false
  assert.deepEqual(sections(gs, p, '').map(s => s.label), ['Second', 'Notebook'])
  assert.deepEqual(sections(gs, { ...p, projects: 'recent' }, '').map(s => s.label), ['Notebook', 'Second'])
})
test('a pin stays on the same saved session after Orca opens it as a native chat', () => {
  const saved = { ...history[0], sourceKey: 'history-source', historyId: 'source', nativeId: null }
  const old = groupThreads(projects, workspaces, [], [saved])[0]
  const pin = threadPin(old, old.threads[0], {})
  const native = groupThreads(projects, workspaces, [live], [{ ...saved, nativeId: 'one' }])[0]
  const row = native.threads.find((t) => t.nativeId === 'one')!
  assert.equal(threadPin(native, row, { [pin]: true }), pin)
  assert.equal(sections([native], { [pin]: true }, '')[0].rows[0].t.key, row.key)
  assert.equal(sections([native], { group: 'folder' }, '')[0].label, 'repo')
})
test('existing pins on any merged transcript of a native chat survive deduplication in either catalog order', () => {
  const older = { ...history[0], agent: 'claude', sessionId: 'claude-a', sourceKey: 'sa', historyId: 'ha', nativeId: 'one', updatedAt: 1000 }
  const newer = { ...older, sessionId: 'claude-b', sourceKey: 'sb', historyId: 'hb', updatedAt: 40000 }
  const oldSingle = groupThreads(projects, workspaces, [], [{ ...older, nativeId: null }])[0]
  const oldPin = threadPin(oldSingle, oldSingle.threads[0], {})
  for (const ordered of [[newer, older], [older, newer]]) {
    const g = groupThreads(projects, workspaces, [], ordered)[0]
    assert.equal(g.threads.length, 1)
    assert.equal(threadPin(g, g.threads[0], { [oldPin]: true }), oldPin)
    assert.equal(sections([g], { [oldPin]: true }, '')[0].label, 'Pinned')
  }
})
test('Codex project threads go to the named workspace of the same folder, shown under their project', () => {
  const named = { ...workspaces[0], id: 'p::/repo::workspace:r', name: 'Recurring tasks' }
  const filed = { ...history[0], workspaceId: null, cwd: '/repo', sourceKey: 'f', codexProject: 'recurring tasks' }
  const other = { ...history[0], workspaceId: null, cwd: '/repo', sourceKey: 'o', sessionId: 'other' }
  const gs = groupThreads(projects, [...workspaces, named], [], [filed, other])
  assert.equal(gs[0].threads.find(t => t.key.includes('"f"'))!.workspace, named.id)
  const view = sections(gs, {}, '')
  assert.deepEqual(view.map(s => [s.label, s.depth, s.rows.length, s.workspace]), [['Notebook', 0, 1, undefined], ['Recurring tasks', 1, 1, named.id]])
  const scheduled = groupThreads(projects, [...workspaces, named], [], [{ ...other, schedule: 'run' as const }])
  assert.equal(scheduled[0].threads[0].workspace, named.id)
  const held = groupThreads(projects, [...workspaces, named], [], [{ ...filed, nativeId: 'n', workspaceId: 'elsewhere::/x' }])
  assert.equal(held[0].threads[0].workspace, named.id)
})
test('pinned threads keep a dragged order', () => {
  const gs = groupThreads(projects, workspaces, [live], history), g = gs[0]
  const [a, b] = g.threads
  const p: Record<string, string | boolean> = { [threadPin(g, a, {})]: true, [threadPin(g, b, {})]: true }
  assert.deepEqual(sections(gs, p, '')[0].rows.map(r => r.t.key), [a.key, b.key])
  p['order:pinned'] = JSON.stringify([threadPin(g, b, p), threadPin(g, a, p)])
  assert.deepEqual(sections(gs, p, '')[0].rows.map(r => r.t.key), [b.key, a.key])
})

test('a pinned thread keeps its subthreads under it in Pinned', () => {
  const gs = groupThreads(projects, workspaces, [live], history), g = gs[0]
  const [a, b] = g.threads
  const linked = [{ ...g, threads: [a, { ...b, parentKey: a.key }] }]
  const [pinned] = sections(linked, { [threadPin(g, a, {})]: true }, '')
  assert.equal(pinned.id, 'pinned')
  assert.deepEqual(pinned.rows.map(r => [r.t.key, r.children.map(c => c.t.key)]), [[a.key, [b.key]]])
})

test('ages step like Orca’s Sessions & History: minutes, hours, days, months, years', () => {
  const now = Date.UTC(2026, 10, 29), minute = 60000, day = 1440 * minute
  assert.deepEqual([30000, 5 * minute, 90 * minute, 3 * day, 45 * day, 400 * day, -minute].map(ago => formatAge(now - ago, now)),
    ['now', '5m', '1h', '3d', '1mo', '1y', 'now'])
})

test('a session ID finds its thread, as in Sessions & History', () => {
  const gs = groupThreads(projects, workspaces, [live], history)
  const titles = (query: string) => sections(gs, { group: 'all' }, query).flatMap(s => s.rows.map(r => r.t.title))
  assert.deepEqual(titles('PREVIOUS'), ['Investigate build times'])
  assert.deepEqual(titles('one'), ['Plan the migration'])
})

test('worktree rows stay in their project while named same-folder workspaces keep their header', () => {
  const [g] = groupThreads(projects, workspaces, [], history)
  const checkout = { root: '/home/user/.codex/worktrees/abcd/notebook', branch: 'topic' }
  const work = { ...g.threads[0], key: 'work', workspace: 'wt', checkout }
  const named = { ...g.threads[0], key: 'named', workspace: 'r' }
  const group = { ...g, checkoutWorkspaces: { wt: checkout }, workspaceNames: { ...g.workspaceNames, wt: 'Checkout', r: 'Recurring' },
    threads: [work, named] }
  assert.deepEqual(sections([group], {}, '').map(s => [s.label, s.rows.map(r => r.t.key)]), [['Notebook', ['work']], ['Recurring', ['named']]])
  assert.equal(checkoutLabel(checkout), 'topic')
  assert.equal(checkoutLabel({ root: checkout.root }), 'abcd')
  assert.equal(checkoutLabel({ root: '/trees/feature' }), 'feature')
  for (const q of ['ABCD', 'ToPic']) assert.deepEqual(sections([group], { group: 'all' }, q)[0].rows.map(r => r.t.key), ['work'])
})

test('same-name projects and connection groups distinguish computers by their Orca IDs', () => {
  const [local] = groupThreads(projects, workspaces, [], history)
  const remotes = ['one', 'two'].map(host => ({ ...local, host, hostName: 'Build server', key: host,
    threads: [{ ...local.threads[0], key: host }] }))
  const groups = [local, ...remotes]
  assert.deepEqual(sections(groups, {}, '').map(s => s.label), ['Notebook', 'Notebook', 'Notebook'])
  assert.deepEqual(sections(groups, { group: 'connection' }, 'build SERVER').map(s => [s.id, s.rows[0].t.key]),
    [['connection:one', 'one'], ['connection:two', 'two']])
  const sameHost = { ...local, path: '/other', key: 'p2' }
  assert.deepEqual(sections([local, sameHost, ...remotes], {}, '').map(s => s.label),
    ['Notebook · /repo', 'Notebook · /other', 'Notebook', 'Notebook'])
})

test('projects filed in a section the user created sit under it, unindented, and fold with it', () => {
  const gs = groupThreads(projects, workspaces, [live], history), g = gs[0]
  const prefs = { sections: JSON.stringify([{ id: 's1', name: 'Clients' }]), [projectSection(g)]: 's1' }
  const list = sections(gs, prefs, '')
  assert.deepEqual(list.slice(0, 2).map(s => [s.label, s.depth]), [['Clients', 0], [g.name, 0]])
  assert.equal(list[0].custom, 's1')
  const folded = sections(gs, { ...prefs, folded: JSON.stringify(['custom:s1']) }, '')
  assert.equal(folded.some(s => s.group?.key === g.key), false)
  // A deleted section returns its projects to the main list.
  assert.equal(sections(gs, { ...prefs, sections: '[]' }, '')[0].group?.key, g.key)
})

test('same-name clones show the differing parent folders on a narrow project header', () => {
  const [g] = groupThreads(projects, workspaces, [], history)
  const clones = ['/home/owner/code/search', '/home/owner/server/apps/search'].map(path => ({ ...g, key: path, path, name: 'search' }))
  assert.deepEqual(sections(clones, {}, '').map(s => s.label), ['search · code', 'search · server/apps'])
})

test('projects order by their newest listed thread and, when the user picks a number of days, idle ones fold into Older', () => {
  const day = 86400000, now = 100 * day
  const group = (name: string, times: number[], extra: Partial<Group> = {}): Group => ({ key: name, name, host: 'local', target: name,
    workspaceNames: {}, workspaceParents: {}, threads: times.map((time, i) => ({ key: name + i, title: name + i, agent: 'codex', state: 'saved', time, workspace: name, native: false })), ...extra })
  const gs = [group('stale', [now - 60 * day]), group('fresh', [now - day]), group('archivedOnly', [now - 1000, now - 50 * day]),
    group('empty', []), group('pinnedOld', [now - 90 * day]), ...[2, 3, 4].map(n => group('new' + n, [now - n * day]))]
  const p = { ['archive:' + reference(gs[2].threads[0], 'local').ref]: true, ['pin:project:pinnedOld']: true, idle: '30' }
  const labels = (prefs: Record<string, unknown>, q = '') => sections(gs, prefs as never, q, new Set(), now).map(s => s.label)
  const top = ['pinnedOld', 'fresh', 'new2', 'new3', 'new4']
  // Codex has no Older fold, so by default every project stays listed.
  const { idle: _, ...plain } = p
  assert.deepEqual(labels(plain), [...top, 'archivedOnly', 'stale', 'empty'])
  assert.deepEqual(labels(p), [...top, 'Older'])
  assert.equal(sections(gs, p, '', new Set(), now).find(s => s.id === 'older')!.older, 3)
  assert.deepEqual(labels({ ...p, 'older:open': true }), [...top, 'Older', 'archivedOnly', 'stale', 'empty'])
  assert.deepEqual(labels({ ...p, idle: 'never' }), [...top, 'archivedOnly', 'stale', 'empty'])
  assert.deepEqual(labels({ ...p, idle: '90' }), [...top, 'archivedOnly', 'stale', 'Older'])
  // Searching lists every match; a manual order is left alone.
  assert.ok(labels(p, 'stale').includes('stale'))
  assert.ok(!labels({ ...p, projects: 'manual' }).includes('Older'))
  // After a long break the newest five stay in view.
  assert.deepEqual(sections(gs, p, '', new Set(), now + 365 * day).filter(s => s.id !== 'older').map(s => s.label), top)
})

test('a user section header counts its projects', () => {
  const gs = groupThreads(projects, workspaces, [live], history)
  const id = 'c1', p = { sections: JSON.stringify([{ id, name: 'Work' }]), [projectSection(gs[0])]: id, folded: JSON.stringify(['custom:' + id]) }
  const head = sections(gs, p, '').find(s => s.custom === id)!
  assert.equal(head.members, 1)
})

test('projects list five rows and ten more per click, and Pinned lists all', () => {
  assert.equal(rowLimit('pinned'), Infinity)
  assert.equal(rowLimit('pinned', 'all'), Infinity)
  assert.equal(rowLimit('["local","p"]'), 5)
  assert.equal(rowLimit('all'), 10)
  assert.equal(rowLimit('x', 'all'), 10)
  for (const id of ['custom:s', 'connection:local', 'agent:codex', '["folder","local","/x"]']) assert.equal(rowLimit(id, 'project'), 5)
  assert.equal(moreRows, 10)
  const g = groupThreads(projects, workspaces, [live], history)[0]
  const row = (key: string, children: Row[] = []): Row => ({ g, t: { ...g.threads[0], key }, children })
  const rows = Array.from({ length: 9 }, (_, i) => row('r' + i, i === 7 ? [row('child')] : []))
  assert.deepEqual(visibleRows(rows, 5).map(r => r.t.key), ['r0', 'r1', 'r2', 'r3', 'r4'])
  assert.equal(visibleRows(rows, 5).hidden, 4)
  assert.equal(visibleRows(rows, Infinity).length, 9)
  assert.equal(visibleRows(rows, Infinity).hidden, 0)
})

test('Show more never hides a single row: six rows at five are all listed', () => {
  const g = groupThreads(projects, workspaces, [live], history)[0]
  const rows = (n: number) => Array.from({ length: n }, (_, i): Row => ({ g, t: { ...g.threads[0], key: 'r' + i }, children: [] }))
  const keys = (list: Row[]) => list.map(r => r.t.key)
  const six = visibleRows(rows(6), 5)
  assert.deepEqual([six.length, six.hidden], [6, 0])
  const seven = visibleRows(rows(7), 5)
  assert.deepEqual([keys(seven), seven.hidden], [['r0', 'r1', 'r2', 'r3', 'r4'], 2])
  assert.deepEqual(visibleRows(rows(5), 5).hidden, 0)
  assert.equal(visibleRows(rows(11), 10).length, 11)
})

test('project lists cap at five with reveal-all and no Show less; user sections at ten with Show less', () => {
  const n = (count: number) => Array.from({ length: count }, (_, i) => i)
  assert.deepEqual([projectListLimit, customSectionLimit], [5, 10])
  assert.deepEqual(capBlocks(n(6), projectListLimit, false), { shown: n(6), hidden: 0, canShowLess: false })
  assert.deepEqual(capBlocks(n(7), projectListLimit, false), { shown: n(5), hidden: 2, canShowLess: false })
  assert.deepEqual(capBlocks(n(9), projectListLimit, true), { shown: n(9), hidden: 0, canShowLess: false })
  assert.deepEqual(capBlocks(n(11), customSectionLimit, false), { shown: n(11), hidden: 0, canShowLess: false })
  assert.deepEqual(capBlocks(n(12), customSectionLimit, false), { shown: n(10), hidden: 2, canShowLess: false })
  assert.deepEqual(capBlocks(n(12), customSectionLimit, true), { shown: n(12), hidden: 0, canShowLess: true })
  // Nothing would fold away, so there is no Show less.
  assert.deepEqual(capBlocks(n(11), customSectionLimit, true), { shown: n(11), hidden: 0, canShowLess: false })
  assert.equal(capBlocks(n(12), 3, true, true).canShowLess, true)
})

const chat = (g: string, key: string, time: number, more: Record<string, unknown> = {}) =>
  ({ key, title: key, agent: 'codex', state: 'saved', time, workspace: g, native: false, ...more })
const project = (name: string, threads: ReturnType<typeof chat>[]): Group =>
  ({ key: name, name, host: 'local', target: name, workspaceNames: {}, workspaceParents: {}, threads })

test('a pinned thread leaves its project for Pinned, and a project with only pinned threads says so', () => {
  const a = project('alpha', [chat('alpha', 'a1', 30), chat('alpha', 'a2', 20, { parentKey: 'a1' }), chat('alpha', 'a3', 10)])
  const b = project('beta', [chat('beta', 'b1', 40)])
  const pin = (g: Group, key: string) => threadPin(g, g.threads.find(t => t.key === key)!, {})
  const p = { [pin(a, 'a1')]: true, [pin(b, 'b1')]: true }
  const list = sections([a, b], p, '')
  assert.deepEqual(list.map(s => [s.id, s.rows.map(r => r.t.key), !!s.pinnedOnly]),
    [['pinned', ['b1', 'a1'], false], ['beta', [], true], ['alpha', ['a3'], false]])
  // Pinned threads still count for the project's place by activity, so pinning a chat does not move its project.
  // A subthread pinned on its own leaves its parent's children.
  const sub = sections([a], { [pin(a, 'a2')]: true }, '')
  assert.deepEqual(sub.map(s => [s.id, s.rows.map(r => [r.t.key, r.children.map(c => c.t.key)])]),
    [['pinned', [['a2', []]]], ['alpha', [['a1', []], ['a3', []]]]])
  // In one list, a pinned thread leaves the flat list; an emptied list is dropped.
  assert.deepEqual(sections([a, b], { ...p, group: 'all' }, '').map(s => [s.id, s.rows.map(r => r.t.key)]), [['pinned', ['b1', 'a1']], ['all', ['a3']]])
  assert.deepEqual(sections([b], { ...p, group: 'all' }, '').map(s => s.id), ['pinned'])
  // The unread view keeps a project whose unread chats are all pinned.
  const unread = { ...p, view: 'unread', [rowPref('unread', b, b.threads[0], p)]: true }
  assert.deepEqual(sections([a, b], unread, '').map(s => [s.id, !!s.pinnedOnly]), [['pinned', false], ['beta', true]])
  // Archived threads are never pulled into Pinned, so they stay in their project.
  const archived = { ...p, view: 'archived', [rowPref('archive', a, a.threads[0], p)]: true }
  assert.deepEqual(sections([a, b], archived, '').map(s => [s.id, s.rows.map(r => r.t.key)]), [['alpha', ['a1']]])
})

test('Pinned keeps its manual order by default and can sort by Last updated', () => {
  const a = project('alpha', [chat('alpha', 'old', 10), chat('alpha', 'new', 50), chat('alpha', 'mid', 30)])
  const p: Record<string, string | boolean> = {}
  for (const t of a.threads) p[threadPin(a, t, {})] = true
  const order = (prefs: Record<string, string | boolean>) => sections([a], prefs, '')[0].rows.map(r => r.t.key)
  p['order:pinned'] = JSON.stringify([threadPin(a, a.threads[0], p), threadPin(a, a.threads[2], p)])
  assert.deepEqual(order(p), ['old', 'mid', 'new'])
  assert.deepEqual(order({ ...p, pinnedSort: 'manual' }), ['old', 'mid', 'new'])
  assert.deepEqual(order({ ...p, pinnedSort: 'recent' }), ['new', 'mid', 'old'])
  // Pins missing from the dragged order follow it, newest first.
  assert.deepEqual(order({ ...p, 'order:pinned': JSON.stringify([threadPin(a, a.threads[0], p)]) }), ['old', 'new', 'mid'])
})

test('a manual thread order holds per section, with new threads first, newest first', () => {
  const a = project('alpha', [chat('alpha', 'a1', 10), chat('alpha', 'a2', 20), chat('alpha', 'a3', 30), chat('alpha', 'a4', 40)])
  const b = project('beta', [chat('beta', 'b1', 5), chat('beta', 'b2', 6)])
  const id = (g: Group, key: string) => threadOrderId(g, g.threads.find(t => t.key === key)!, {})
  assert.equal(threadOrderKey('alpha'), 'order:threads:alpha')
  const p = { sort: 'manual', projects: 'recent', [threadOrderKey('alpha')]: JSON.stringify([id(a, 'a1'), id(a, 'a3')]),
    [threadOrderKey('beta')]: JSON.stringify([id(b, 'b1'), id(b, 'b2')]) }
  const rows = (prefs: Record<string, string | boolean>) => sections([a, b], prefs, '').map(s => [s.id, s.rows.map(r => r.t.key)])
  assert.deepEqual(rows(p), [['alpha', ['a4', 'a2', 'a1', 'a3']], ['beta', ['b1', 'b2']]])
  // Last updated ignores the stored order; a pinned thread no longer floats inside its project.
  assert.deepEqual(rows({ ...p, sort: 'recent' }), [['alpha', ['a4', 'a3', 'a2', 'a1']], ['beta', ['b2', 'b1']]])
  // A stored order may name a thread by any of its ids.
  const byKey = { ...p, [threadOrderKey('beta')]: JSON.stringify(['b2', 'b1']) }
  assert.deepEqual(rows(byKey)[1], ['beta', ['b2', 'b1']])
  // In one list the flat section has its own order.
  const flat = { sort: 'manual', group: 'all', [threadOrderKey('all')]: JSON.stringify([id(b, 'b1'), id(a, 'a1')]) }
  assert.deepEqual(rows(flat), [['all', ['a4', 'a3', 'a2', 'b2', 'b1', 'a1']]])
})

test('a folded section or project shows the most urgent status of its threads, subthreads included', () => {
  const g = project('alpha', [])
  const row = (key: string, state: string, children: Row[] = [], more: Record<string, unknown> = {}): Row =>
    ({ g, t: chat('alpha', key, 1, { state, ...more }), children })
  const unread = { [rowPref('unread', g, row('u', 'saved').t, {})]: true }
  assert.equal(aggregateStatus([], {}), null)
  assert.equal(aggregateStatus([row('x', 'saved'), row('y', 'done')], {}), null)
  assert.equal(aggregateStatus([row('u', 'saved')], unread), 'unread')
  assert.equal(aggregateStatus([row('u', 'saved'), row('w', 'running')], unread), 'working')
  assert.equal(aggregateStatus([row('w', 'working'), row('i', 'waiting')], unread), 'waiting')
  assert.equal(aggregateStatus([row('i', 'waiting'), row('p', 'saved', [row('c', 'blocked')])], {}), 'waiting')
  assert.equal(aggregateStatus([row('w', 'working'), row('p', 'saved', [row('c', 'blocked')])], {}), 'attention')
  assert.equal(aggregateStatus([row('f', 'done', [], { outcome: 'failure' })], {}), 'attention')
  assert.equal(aggregateStatus([row('p', 'saved', [row('q', 'saved', [row('u', 'saved')])])], unread), 'unread')
  assert.equal(aggregateStatus([row('t', 'working', [], { taskPhase: 'running' })], {}), null)
})

test('layout returns structured blocks directly: Pinned, user sections, Projects, Older and flat lists', () => {
  const day = 86400000, now = 100 * day
  const gs = ['a', 'b', 'c', 'd'].map((name, i) => project(name, [chat(name, name + '1', now - (i === 3 ? 60 : i + 1) * day)]))
  gs[1].workspaceNames = { w: 'Nested' }
  gs[1].threads.push(chat('b', 'bw', now - day, { workspace: 'w' }))
  const p = { sections: JSON.stringify([{ id: 's1', name: 'Clients' }]), [projectSection(gs[2])]: 's1', [threadPin(gs[0], gs[0].threads[0], {})]: true }
  const blocks = layout(gs, p, '', new Set(), now)
  assert.equal(blocks.pinned?.id, 'pinned')
  assert.deepEqual(blocks.custom.map(c => [c.head.id, c.blocks.map(b => b.map(s => s.id))]), [['custom:s1', [['c']]]])
  assert.deepEqual(blocks.projects.map(b => b.map(s => s.id)), [['a'], ['b', JSON.stringify(['b', 'w'])], ['d']])
  assert.equal(blocks.older, undefined)
  assert.deepEqual(blocks.flat, [])
  // Older keeps at least five projects in view, so it needs a few more recent ones.
  const more = [...gs, ...['e', 'f', 'g'].map(name => project(name, [chat(name, name + '1', now - 3 * day)]))]
  const older = layout(more, { ...p, idle: '30', 'older:open': true }, '', new Set(), now)
  assert.deepEqual([older.older?.head.id, older.older?.blocks.map(b => b.map(s => s.id)), older.projects.map(b => b[0].id)],
    ['older', [['d']], ['a', 'b', 'e', 'f', 'g']])
  const flat = layout(gs, { ...p, group: 'connection' }, '', new Set(), now)
  assert.deepEqual([flat.pinned?.id, flat.flat.map(s => s.id), flat.projects], ['pinned', ['connection:local'], []])
})

test('idle folding is off unless the user picks a number of days', () => {
  assert.equal(idleDays({}), Infinity)
  assert.equal(idleDays({ idle: 'never' }), Infinity)
  assert.equal(idleDays({ idle: '30' }), 30)
  assert.equal(idleDays({ idle: 'junk' }), Infinity)
})

test('isUnread: Orca\'s read flag wins, its unread flag counts only without a stored mark, and workers, subagents and archives never show it', () => {
  const t = chat('alpha', 'c', 1, { native: true, nativeId: 'c' })
  const g = project('alpha', [t])
  const k = rowPref('unread', g, t, {})
  assert.equal(isUnread(g, t, {}), false)
  assert.equal(isUnread(g, t, { [k]: true }), true)
  // Orca says the user read it, in any window or split, even while Threadex was closed.
  assert.equal(isUnread(g, { ...t, orcaUnread: false }, { [k]: true }), false)
  // Orca says unread and Threadex has stored nothing yet: a chat that finished while the panel was closed.
  assert.equal(isUnread(g, { ...t, orcaUnread: true }, {}), true)
  // The user marked it read here; Orca's flag does not bring the dot back.
  assert.equal(isUnread(g, { ...t, orcaUnread: true }, { [k]: false }), false)
  assert.equal(isUnread(g, { ...t, orchestrated: true }, { [k]: true }), false)
  assert.equal(isUnread(g, { ...t, orchestrated: true, orcaUnread: true }, {}), false)
  assert.equal(isUnread(g, t, { [k]: true, [rowPref('archive', g, t, {})]: true }), false)
  assert.equal(isUnread(g, { ...t, archived: true, orcaUnread: true }, {}), false)
  // A remote chat follows Orca's flag the same way.
  const remote = { ...g, host: 'build-box' }
  assert.equal(isUnread(remote, { ...t, orcaUnread: true }, {}), true)
})

test('unreadKeys lists every set unread mark across a row’s canonical ids', () => {
  const t = chat('alpha', 'live-key', 1, { native: true, nativeId: 'n1', sessions: ['s1', 's2'] })
  const g = project('alpha', [t])
  const s1 = JSON.stringify(['local', 'session', 'codex', 's1'])
  const s2 = JSON.stringify(['local', 'session', 'codex', 's2'])
  const chatId = JSON.stringify(['local', 'chat', 'n1'])
  const p = { ['unread:' + s1]: true, ['unread:' + chatId]: true, ['unread:' + s2]: false, 'unread:other': true }
  assert.deepEqual(unreadKeys(g, t, p), ['unread:' + s1, 'unread:' + chatId])
  assert.deepEqual(unreadKeys(g, t, {}), [])
  // A stale true behind an explicit false is still found, so clearing removes it before it can resurface.
  assert.deepEqual(unreadKeys(g, t, { ['unread:' + s1]: false, ['unread:' + chatId]: true }), ['unread:' + chatId])
  assert.equal(isUnread(g, t, { ['unread:' + s1]: false, ['unread:' + chatId]: true }), false)
})

test('the Unread view and folded headers count only rows isUnread shows', () => {
  const a = chat('alpha', 'a', 3, { native: true, nativeId: 'a', orcaUnread: true })
  const b = chat('alpha', 'b', 2, { native: true, nativeId: 'b', orcaUnread: false })
  const w = chat('alpha', 'w', 1, { native: true, nativeId: 'w', orchestrated: true })
  const g = project('alpha', [a, b, w])
  const p = { [rowPref('unread', g, b, {})]: true, [rowPref('unread', g, w, {})]: true }
  const keys = (prefs: Record<string, string | boolean>) => sections([g], { ...prefs, view: 'unread' }, '').flatMap(s => s.rows.map(r => r.t.key))
  assert.deepEqual(keys(p), ['a'])
  assert.deepEqual(keys({ ...p, [rowPref('unread', g, a, {})]: false }), [])
  const row = (t: typeof a): Row => ({ g, t, children: [] })
  assert.equal(aggregateStatus([row(a)], {}), 'unread')
  assert.equal(aggregateStatus([row(b), row(w)], p), null)
  assert.equal(aggregateStatus([row(a)], { [rowPref('archive', g, a, {})]: true }), null)
  // A worker under its coordinator does not light the folded header either.
  assert.equal(aggregateStatus([{ g, t: b, children: [row(w)] }], p), null)
})

test('To-do sits below Pinned, keeps threads in their projects, and supports manual order or Last updated', () => {
  const a1 = chat('alpha', 'a1', 30)
  const a2 = chat('alpha', 'a2', 10)
  const b1 = chat('beta', 'b1', 20)
  const gs = [project('alpha', [a1, a2]), project('beta', [b1])]
  const pinA1 = threadPin(gs[0], a1, {})
  const todoA1 = threadTodo(gs[0], a1, {})
  const todoA2 = threadTodo(gs[0], a2, {})
  const todoB1 = threadTodo(gs[1], b1, {})
  const prefs: Record<string, string | boolean> = {
    [pinA1]: true,
    [todoA1]: true,
    [todoA2]: true,
    [todoB1]: true,
    [todoOrder]: JSON.stringify([todoA2, todoB1])
  }
  const list = sections(gs, prefs, '')
  assert.deepEqual(list.map(s => s.id), ['pinned', 'todo', 'alpha', 'beta'])
  // Manual order lists dragged To-dos first, then the remaining newest first.
  assert.deepEqual(list[1].rows.map(r => r.t.key), ['a2', 'b1', 'a1'])
  // Pinned a1 leaves alpha, while To-do-only a2 and b1 stay in their projects.
  assert.deepEqual(list[2].rows.map(r => r.t.key), ['a2'])
  assert.deepEqual(list[3].rows.map(r => r.t.key), ['b1'])
  const blocks = layout(gs, prefs, '')
  assert.equal(blocks.pinned?.id, 'pinned')
  assert.equal(blocks.todo?.id, 'todo')
  assert.equal(rowLimit('todo'), Infinity)
  // Last updated overrides the saved drag order.
  assert.deepEqual(sections(gs, { ...prefs, todoSort: 'recent' }, '')[1].rows.map(r => r.t.key), ['a1', 'b1', 'a2'])
  // Checking off removes from To-do without removing from the project; archiving hides from To-do.
  const checked = sections(gs, { ...prefs, [todoA2]: false, [rowPref('archive', gs[1], b1, prefs)]: true }, '')
  assert.deepEqual(checked.find(s => s.id === 'todo')?.rows.map(r => r.t.key), ['a1'])
  assert.deepEqual(checked.find(s => s.id === 'alpha')?.rows.map(r => r.t.key), ['a2'])
  // Merged sessions resolve a true todo mark under any canonical id.
  const merged = chat('alpha', 'new-key', 40, { sessions: ['s2', 's1'], nativeId: 'n1' })
  const mg = project('alpha', [merged])
  const k1 = 'todo:' + JSON.stringify(['local', 'session', 'codex', 's1'])
  const k2 = 'todo:' + JSON.stringify(['local', 'session', 'codex', 's2'])
  assert.equal(threadTodo(mg, merged, { [k2]: false, [k1]: true }), k1)
})

test('canonical stableIds survive transcript moves and workspace changes', () => {
  const g = { key: 'g', name: 'repo', host: 'local', threads: [] } as unknown as Group
  const t = { key: '["local","history","new-hash"]', historyKey: '["local","history","new-hash"]', title: 'T', agent: 'codex',
    state: 'saved', time: 1, workspace: 'w', session: 's1', native: false } as any
  g.threads.push(t)
  const [sessionId] = stableIds(g, t)
  assert.equal(sessionId, '["local","session","codex","s1"]')
  assert.equal(rowPref('archive', g, t, {}), 'archive:' + sessionId)
  assert.equal(rowPref('unread', g, t, {}), 'unread:' + sessionId)
  assert.equal(threadOrderId(g, t, {}), sessionId)
})
test('hidden projects leave every view but the Hidden projects view; rules hide discovered junk, never Orca projects', () => {
  const day = 86400000, now = 400 * day
  const row = (key: string, time: number) => ({ key, title: key, agent: 'codex', state: 'saved', time, workspace: '', native: false }) as Group['threads'][number]
  const group = (key: string[], name: string, path: string, time: number, extra: Partial<Group> = {}): Group =>
    ({ key: JSON.stringify(key), name, path, host: 'local', target: null, threads: [row(name + '-t', time)], workspaceNames: {}, workspaceParents: {}, ...extra })
  const orca = group(['local', 'p'], 'Orca project', '/work/orca', now - 200 * day)
  const fresh = group(['local', 'history-folder', '/work/fresh'], 'fresh', '/work/fresh', now - day)
  const stale = group(['local', 'history-folder', '/work/stale'], 'stale', '/work/stale', now - 45 * day)
  const dated = group(['local', 'history-folder', '/mnt/x/g4v-usecases-20261122/scripts'], 'scripts', '/mnt/x/g4v-usecases-20261122/scripts', now)
  const temp = group(['local', 'history-folder', '/a/.aionui/conversations/codex-temp-1'], 'codex-temp-1', '/a/.aionui/conversations/codex-temp-1', now)
  const tmp = group(['local', 'history-folder', 'temporary'], 'Temporary folders', '', now, { scratch: true })
  const gs = [orca, fresh, stale, dated, temp, tmp]
  const labels = (p: Record<string, string | boolean>) => sections(gs, p, '', new Set(), now).map(s => s.label)
  assert.deepEqual([orca, fresh, stale, dated, temp, tmp].map(g => hiddenReason(g, {}, now)), [null, null, 'idle', 'one-off', 'one-off', 'scratch'])
  assert.deepEqual(labels({}), ['fresh', 'Orca project'])
  assert.deepEqual(labels({ view: 'hidden' }).sort(), ['Temporary folders', 'codex-temp-1', 'scripts', 'stale'])
  // By hand: hide an Orca project, show a folder the rules hide; the idle rule follows the chosen days.
  const p = { [projectHide(orca)]: true, [projectHide(stale)]: false }
  assert.deepEqual(labels(p), ['fresh', 'stale'])
  assert.deepEqual(labels({ autohide: '90' }), ['fresh', 'stale', 'Orca project'])
  assert.deepEqual(labels({ group: 'agent' }).length, 1)
  assert.equal(sections(gs, { group: 'agent' }, '', new Set(), now)[0].rows.length, 2)
  // A pinned thread stays in view; the rest of its hidden project does not.
  const pinned = { [threadPin(stale, stale.threads[0], {})]: true }
  assert.deepEqual(labels(pinned), ['Pinned', 'fresh', 'Orca project'])
  // Every thread archived hides a discovered folder.
  assert.equal(hiddenReason(fresh, { [rowPref('archive', fresh, fresh.threads[0], {})]: true }, now), 'archived')
})

test('orchestration workers neither lift their parent nor move their project', () => {
  const a = project('alpha', [chat('alpha', 'a1', 30),
    chat('alpha', 'worker', 95, { parentKey: 'a1', orchestrated: true }), chat('alpha', 'a2', 40)])
  const b = project('beta', [chat('beta', 'b1', 50), chat('beta', 'loose', 99, { orchestrated: true })])
  const c = project('gamma', [chat('gamma', 'c1', 60)])
  const list = sections([a, b, c], {}, '')
  assert.deepEqual(list.map(s => s.label), ['gamma', 'beta', 'alpha'])
  const alpha = list.find(s => s.label === 'alpha')!
  assert.deepEqual(alpha.rows.map(r => r.t.key), ['a2', 'a1'])
  assert.equal(alpha.rows[1].latest, 30)
  assert.deepEqual(alpha.rows[1].children.map(r => r.t.key), ['worker'])
})
