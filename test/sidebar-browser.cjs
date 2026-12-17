// Run with TypeScript and playwright-core available to Node. CHROME_PATH may select a local Chromium.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { launchBrowser, origin, servePanel } = require('./sidebar-harness.cjs')
test('desktop sidebar menus, pins, search, children and archive in Chromium', async () => {
  let browser
  try {
    browser = await launchBrowser()
    const page = await browser.newPage({ viewport: { width: 333, height: 640 } })
    const failures = []
    page.on('pageerror', (e) => failures.push(e.message))
    await servePanel(page)
    await page.addInitScript(() => {
      Object.defineProperty(crypto, 'randomUUID', { value: undefined })
      const parent = {
        key: 'p',
        workspace: 'w',
        native: true,
        nativeId: 'p',
        title: 'Parent chat',
        state: 'working',
        agent: 'codex',
        time: 20
      }
      const task = {
        ...parent,
        key: 's',
        nativeId: 's',
        title: 'Inspect dependencies',
        parentKey: 'p',
        taskPhase: 'suggested'
      }
      const retry = { ...task, key: 'r', nativeId: 'r', title: 'Retry review', taskPhase: 'starting' }
      const older = { ...parent, key: 'o', nativeId: 'o', title: 'Older chat', state:'saved', schedule:'attached' }
      const extra = Array.from({ length: 8 }, (_, i) => ({
        ...parent, key: 'e' + i, nativeId: 'e' + i, title: 'Extra chat ' + (i + 1), state: 'saved', time: 10 - i
      }))
      const g = {
        key: 'g',
        name: 'Notebook',
        host: 'local',
        target: 'w',
        threads: [parent, task, retry, ...extra],
        workspaceNames: { w: 'Main' },
        workspaceParents: {}
      }
      window.calls = []
      const prefs = JSON.parse(localStorage.getItem('prefs') || '{}')
      window.orca = {
        on() {},
        plugin: {
          on(event, handler) {
            if (event === 'threads.changed') window.reportParentState = (state, outcome) => {
              parent.state = state
              parent.outcome = outcome
              handler({ changed:true })
            }
          },
          async request(name, d) {
            window.calls.push([name, d])
            if (name === 'threads.list')
              return { groups: [g], prefs, notices: [], next: { revision: 1, index: 1 } }
            if (name === 'threads.page') return { groups: [{ ...g, threads: [older] }], notices: [] }
            // Orca's open chat in the focused workspace; none until a test sets one.
            if (name === 'threads.active') return window.activeThread ?? null
            if (name === 'threads.agents') return { agents: [{ id: 'codex', name: 'Codex', default: true }, { id: 'claude', name: 'Claude' }] }
            if (name === 'threads.new') {
              if (window.calls.filter(([called]) => called === 'threads.new').length === 1)
                throw new Error('Lost reply')
              g.threads.push({...parent, key:d.sessionId, nativeId:d.sessionId, title:'New native chat'})
            }
            if (name === 'threads.pref') {
              prefs[d.key] = d.value
              localStorage.setItem('prefs', JSON.stringify(prefs))
            }
            if (name === 'threads.search') return { keys: d.query === 'inside transcript' ? ['o'] : [] }
            if (name === 'threads.task' && d.action === 'brief') return { brief: 'Read package changes.' }
            if (name === 'threads.task' && d.action === 'dismiss') g.threads = g.threads.filter(t => t.key !== d.key)
            if (name === 'threads.task' && d.action === 'start') {
              delete task.taskPhase
              task.state = 'working'
            }
            if (name === 'threads.rename') parent.title = d.title
            return { notice: '' }
          }
        }
      }
    })
    await page.goto(origin + '/panel.html')
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const menu = (name) => page.getByRole('menuitem', { name, exact: true })
    const choose = (name) => page.getByRole('menuitemradio', { name, exact: true })
    const options = () => btn('Sidebar options').click()
    await btn('Parent chat').waitFor()
    const titleLeft = name => btn(name).locator('span').first().evaluate(e=>e.getBoundingClientRect().left)
    // A subthread sits one 20px column past its parent, its icon under the parent's title.
    assert.equal(await titleLeft('Inspect dependencies') - await titleLeft('Parent chat'), 20)
    assert.equal(await titleLeft('Older chat'), await titleLeft('Parent chat'))
    await btn('Collapse Parent chat').click()
    await btn('Expand Parent chat').waitFor()
    await page.reload()
    assert.equal(await btn('Expand Parent chat').getAttribute('aria-expanded'), 'false')
    await btn('Expand Parent chat').click()
    await btn('Inspect dependencies').waitFor()
    await page.getByRole('img', {name:'Scheduled task attached'}).waitFor()
    // Five rows per project, as in Codex.
    await btn('Extra chat 3').waitFor()
    assert.equal(await btn('Extra chat 4').count(), 0)
    assert.equal(await btn('Extra chat 8').count(), 0)
    // The chat Orca has open is highlighted when visible, without forcing hidden rows past Show more.
    await page.evaluate(() => { window.activeThread = { host: 'local', sessionId: 'e1' } })
    await page.locator('.thread.current').getByRole('button', { name: 'Extra chat 2', exact: true }).waitFor()
    assert.equal(await page.locator('.thread.current').count(), 1)
    assert.equal(await btn('Extra chat 4').count(), 0)
    const current = await page.locator('.thread.current').evaluate(e => getComputedStyle(e).backgroundColor)
    assert.notEqual(current, 'rgba(0, 0, 0, 0)')
    // Switching to a chat behind Show more leaves the list alone until Show more or Show current chat is clicked.
    await page.evaluate(() => { window.activeThread = { host: 'local', sessionId: 'e6' } })
    await page.waitForFunction(() => document.querySelectorAll('.thread.current').length === 0)
    assert.equal(await btn('Extra chat 7').count(), 0)
    await page.evaluate(() => { window.activeThread = null })
    await btn('Show more').click()
    await btn('Extra chat 8').waitFor()
    await btn('Actions for Extra chat 8').click()
    await menu('Mark as unread').click()
    await btn('Extra chat 8').waitFor()
    // The unread dot is Codex's: 8px, #0285ff, in the row's trailing status slot.
    const dot = page.locator('.line', { has: btn('Extra chat 8') }).locator('.trail > .dot')
    assert.deepEqual(await dot.evaluate(e => { const s = getComputedStyle(e); return [s.width, s.height, s.backgroundColor] }),
      ['8px', '8px', 'rgb(2, 133, 255)'])
    assert.match(await btn('Extra chat 8').getAttribute('aria-description'), /Unread/)
    await btn('Actions for Extra chat 8').click()
    await menu('Mark as read').click()
    await dot.waitFor({ state: 'detached' })
    assert.equal(await btn('Older chat').getAttribute('aria-description'), 'Codex. Scheduled task attached')
    await page.emulateMedia({reducedMotion:'reduce'})
    assert.equal(await page.locator('.indicator.working svg').first().evaluate(e=>getComputedStyle(e).animationName), 'none')
    assert.equal(await page.getByRole('img', {name:'Working'}).count(), 1)
    await page.evaluate(() => window.reportParentState('waiting'))
    await page.getByRole('img', {name:'Waiting for input'}).waitFor()
    await page.evaluate(() => window.reportParentState('done'))
    await page.getByRole('img', {name:'Waiting for input'}).waitFor({state:'detached'})
    assert.equal(await page.getByRole('img', {name:'Working'}).count(), 0)
    await page.evaluate(() => window.reportParentState('done', 'failure'))
    await page.getByRole('img', {name:'Failed'}).waitFor()
    await page.evaluate(() => window.reportParentState('done', 'success'))
    await page.getByRole('img', {name:'Failed'}).waitFor({state:'detached'})
    await btn('Stop retrying Retry review').click()
    await btn('Retry review').waitFor({state:'detached'})
    assert.equal(await page.getByRole('searchbox').count(), 0)
    await btn('New thread in Notebook').click()
    await menu('Codex (default)').click()
    await page.getByText('Lost reply').waitFor()
    await btn('New thread in Notebook').click()
    await menu('Claude').click()
    await btn('New native chat').waitFor()
    const starts = await page.evaluate(() => window.calls.filter(([name]) => name === 'threads.new').map(([,input])=>input.sessionId))
    assert.equal(starts.length,2)
    assert.match(starts[0], /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    assert.equal(starts[0], starts[1])
    assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name === 'threads.new').map(([,input])=>input.agent)), ['codex', 'claude'])
    await btn('Actions for Parent chat').click()
    await menu('Pin').click()
    await btn('Pinned').waitFor()
    // As in Codex, a pinned chat leaves its project for Pinned, and keeps its subthreads under it.
    assert.equal(await btn('Parent chat').count(), 1)
    assert.equal(await page.locator('[data-row="pinned"] + .thread .title').textContent(), 'Parent chat')
    // Folding Pinned hides its rows; its chevron points right and stays shown, and Pinned shows no status.
    await btn('Pinned').click()
    await btn('Parent chat').waitFor({ state: 'detached' })
    assert.equal(await btn('Pinned').getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator('[data-row="pinned"] .chevron').evaluate(e => getComputedStyle(e).opacity), '0.7')
    assert.equal(await page.locator('[data-row="pinned"] .trail').count(), 0)
    await btn('Pinned').click()
    await btn('Actions for Parent chat').click()
    await menu('Mark as unread').click()
    await options()
    await menu('Organize sidebar').click()
    await choose('Recents').click()
    await btn('Search threads').click()
    await page.getByRole('searchbox').fill('inside transcript')
    await btn('Older chat').waitFor()
    await btn('Older chat').click()
    await btn('Close search').click()
    await btn('Inspect dependencies').click()
    await page.getByText('Read package changes.').waitFor()
    await btn('Start').click()
    await btn('Inspect dependencies').locator('..').getByRole('img', {name:'Working'}).waitFor()
    await btn('Actions for Parent chat').click()
    assert.equal(await menu('New subthread').count(), 0, 'subthreads are started by an agent, not from the menu')
    await page.keyboard.press('Escape')
    await btn('Actions for Parent chat').click()
    await menu('Archive').click()
    await btn('Parent chat').waitFor({ state: 'hidden' })
    await options()
    await menu('Show').click()
    await choose('Archived').click()
    await btn('Actions for Parent chat').click()
    await menu('Unarchive').click()
    await btn('Parent chat').waitFor({ state: 'hidden' })
    await options()
    await menu('Display').click()
    await page.getByRole('menuitemcheckbox', { name: 'Colored agent icons' }).click()
    await page.waitForFunction(() => document.body.classList.contains('color-icons'))
    const calls = await page.evaluate(() => window.calls)
    assert.ok(calls.some(([n]) => n === 'threads.active'))
    assert.ok(calls.some(([n, d]) => n === 'threads.open' && d.key === 'o'))
    assert.deepEqual(failures, [])
  } finally {
    await browser?.close()
  }
})
