// Run with TypeScript and playwright-core available to Node. CHROME_PATH may select a local Chromium.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const ts = require('typescript')
const { chromium } = require('playwright-core')
const src = path.resolve(__dirname, '../src')
test('desktop sidebar menus, pins, search, children and archive in Chromium', async () => {
  const server = http.createServer(async (req, res) => {
    const name = path.basename(new URL(req.url, 'http://localhost').pathname) || 'panel.html'
    try {
      if (name.endsWith('.html') || name.endsWith('.css')) {
        res.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/html')
        res.end(await fs.readFile(path.join(src, name)))
      } else {
        const source = await fs.readFile(path.join(src, name.replace(/\.ts$/, '') + '.ts'), 'utf8')
        res.setHeader('Content-Type', 'text/javascript')
        res.end(
          ts.transpileModule(source, {
            compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
          }).outputText
        )
      }
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  let browser
  try {
    browser = await chromium.launch({
      executablePath:
        process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true
    })
    const page = await browser.newPage({ viewport: { width: 333, height: 640 } })
    const failures = []
    page.on('pageerror', (e) => failures.push(e.message))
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
            if (name === 'threads.assets') return { labels: { codex: 'Codex', claude: 'Claude' } }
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
    await page.goto('http://127.0.0.1:' + server.address().port + '/panel.html')
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const menu = (name) => page.getByRole('menuitem', { name, exact: true })
    const choose = (name) => page.getByRole('menuitemradio', { name, exact: true })
    const options = () => btn('Sidebar options').click()
    await btn('Parent chat').waitFor()
    const titleLeft = name => btn(name).locator('span').first().evaluate(e=>e.getBoundingClientRect().left)
    assert.ok(await titleLeft('Inspect dependencies') > await titleLeft('Parent chat'))
    assert.equal(await titleLeft('Older chat'), await titleLeft('Parent chat'))
    await btn('Collapse Parent chat').click()
    await btn('Expand Parent chat').waitFor()
    await page.reload()
    assert.equal(await btn('Expand Parent chat').getAttribute('aria-expanded'), 'false')
    await btn('Expand Parent chat').click()
    await btn('Inspect dependencies').waitFor()
    await page.getByRole('img', {name:'Scheduled task attached'}).waitFor()
    assert.equal(await btn('Extra chat 8').count(), 0)
    await btn('Show more').click()
    await btn('Extra chat 8').waitFor()
    await btn('Actions for Extra chat 8').click()
    await menu('Mark as unread').click()
    await btn('Extra chat 8').waitFor()
    await btn('Actions for Extra chat 8').click()
    await menu('Mark as read').click()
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
    await menu('New child thread').click()
    await page.getByRole('textbox', { name: 'Child thread title' }).fill('New thread')
    await page.getByRole('textbox', { name: 'Task brief' }).fill('Review the tests.')
    await btn('Start child').click()
    await btn('Actions for Parent chat').click()
    await menu('Archive').click()
    await btn('Parent chat').waitFor({ state: 'hidden' })
    await options()
    await menu('Show').click()
    await choose('Archived').click()
    await btn('Actions for Parent chat').click()
    await menu('Unarchive').click()
    await btn('Parent chat').waitFor({ state: 'hidden' })
    const calls = await page.evaluate(() => window.calls)
    assert.ok(calls.some(([n, d]) => n === 'threads.open' && d.key === 'o'))
    assert.ok(
      calls.some(([n, d]) => n === 'threads.child' && d.key === 'p' && d.prompt === 'Review the tests.')
    )
    assert.deepEqual(failures, [])
  } finally {
    await browser?.close()
    await new Promise((ok) => server.close(ok))
  }
})
