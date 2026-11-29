import { assert, test } from 'orca/testing'
import { groupThreads } from './model'
import { formatAge, projectSection, sections, threadPin, rowPref } from './navigation'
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
  const older = { ...history[0], workspaceId: secondWs.id, sourceKey: 'o', updatedAt: 1, archived: true }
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
  const legacyPin = 'pin:' + JSON.stringify(['local', 'p::/repo', 'claude', 'claude-a'])
  for (const ordered of [[newer, older], [older, newer]]) {
    const g = groupThreads(projects, workspaces, [], ordered)[0]
    assert.equal(g.threads.length, 1)
    assert.equal(threadPin(g, g.threads[0], { [oldPin]: true }), oldPin)
    assert.equal(sections([g], { [oldPin]: true }, '')[0].label, 'Pinned')
    assert.equal(threadPin(g, g.threads[0], { [legacyPin]: true }), legacyPin)
    assert.equal(sections([g], { [legacyPin]: true }, '')[0].label, 'Pinned')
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
