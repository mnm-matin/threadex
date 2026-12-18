// Run with the same TypeScript, Playwright and Chromium setup as sidebar-browser.cjs.
const { after, before, test } = require('node:test')
const assert = require('node:assert/strict')
const { launchBrowser, origin, servePanel } = require('./sidebar-harness.cjs')

let browser

before(async () => { browser = await launchBrowser() })
after(async () => browser?.close())

async function sidebar(t, { ready = 'Parent chat', groups } = {}) {
  const page = await browser.newPage({ viewport: { width: 333, height: 640 } })
  t.after(() => page.close())
  await servePanel(page)
  await page.addInitScript((groups) => {
    const parent = {
      key: 'p', workspace: 'w', native: true, nativeId: 'p', title: 'Parent chat',
      state: 'working', agent: 'codex', time: 20
    }
    const group = {
      key: 'g', name: 'Notebook', host: 'local', target: 'w',
      threads: [parent, { ...parent, key: 'o', nativeId: 'o', title: 'Older chat', time: 10 }],
      workspaceNames: { w: 'Main', r: 'Recurring tasks' }, workspaceParents: {}
    }
    const second = { key: 'h', name: 'Second project', host: 'local', target: 's',
      threads: [{ ...parent, key: 's1', nativeId: 's1', workspace: 's', title: 'Second chat', state: 'saved', time: 5 }],
      workspaceNames: { s: 'Second project' }, workspaceParents: {} }
    window.created = []
    const prefs = JSON.parse(sessionStorage.getItem('prefs') || '{}')
    window.orca = {
      on() {},
      plugin: {
        // A test fires threads.changed with window.changed(), after setting window.listGroups to the next snapshot.
        on(event, handler) { if (event === 'threads.changed') window.changed = handler },
        async request(name, input) {
          if (name === 'threads.list' && sessionStorage.getItem('hang')) return new Promise(() => {})
          if (name === 'threads.list' && sessionStorage.getItem('failures') > 0) {
            sessionStorage.setItem('failures', sessionStorage.getItem('failures') - 1)
            throw new Error('Orca is still starting.')
          }
          if (name === 'threads.list') {
            window.lists = (window.lists || 0) + 1
            return { groups: window.listGroups || groups || [group, second], prefs, notices: window.listNotices || [] }
          }
          if (name === 'threads.agents') return { agents: [{ id: 'codex', name: 'Codex', default: true }] }
          if (name === 'threads.active') {
            ;(window.activeInputs ||= []).push(input)
            if (window.activeFail) throw new Error('Orca did not answer in time.')
            return window.activeThread ?? null
          }
          if (name === 'threads.open') return { notice: groups ? '' : 'Orca can only continue this Antigravity transcript in a new CLI conversation, not in Chat.' }
          if (name === 'threads.new') { window.created.push(input); return { notice: '' } }
          if (name === 'threads.pref') {
            ;(window.prefCalls ||= []).push(input)
            prefs[input.key] = input.value
            sessionStorage.setItem('prefs', JSON.stringify(prefs))
            return {}
          }
          throw new Error('Unexpected request ' + name)
        }
      }
    }
  }, groups)
  await page.goto(origin + '/panel.html')
  const button = (name) => page.getByRole('button', { name, exact: true })
  if (ready) await button(ready).waitFor()
  return { page, button }
}

async function assertFocused(locator) {
  assert.equal(await locator.evaluate((el) => el === document.activeElement), true, `Expected focus on ${locator}`)
}

test('project headers, worktree rows and pins identify their computer and checkout', async t => {
  const base = { workspace: 'w', native: true, nativeId: 'same-id', state: 'saved', agent: 'codex', time: 20 }
  const local = { key: 'local', name: 'Search', host: 'local', target: 'w', workspaceNames: { w: 'Main' }, workspaceParents: {},
    threads: [{ ...base, key: 'local-chat', title: 'Local chat' }] }
  const root = '/home/user/.codex/worktrees/abcd/search'
  const remote = { ...local, key: 'remote', host: 'ssh-1', hostName: 'Build server', offline: true,
    threads: [{ ...base, key: 'remote-chat', title: 'Remote chat', checkout: { root } }] }
  const { page, button } = await sidebar(t, { ready: 'Remote chat', groups: [local, remote] })
  await page.locator('.name[title="Collapse Search"]').waitFor()
  await button('Search on Build server, offline').waitFor()
  assert.equal(await button('Search on Build server, offline').locator('.host').textContent(), 'Build server')
  const row = button('Remote chat')
  assert.equal(await row.locator('.worktree').textContent(), 'abcd')
  assert.equal(await row.locator('.host').count(), 0)
  assert.ok((await row.getAttribute('aria-description')).includes('Build server'))
  assert.ok((await row.getAttribute('title')).includes(root))
  // An unreachable computer is marked on its header, not announced in the status line.
  assert.equal(await button('Search on Build server, offline').locator('.host.offline').count(), 1)
  assert.match(await row.getAttribute('title'), /offline[\s\S]*Sessions & History on Build server/)
  await row.click()
  assert.equal(await page.getByRole('status').textContent(), '')
  await button('Local chat').click()
  await page.locator('.thread.current').getByRole('button', { name: 'Local chat', exact: true }).waitFor()
  assert.equal(await page.locator('.thread.current').count(), 1)
  await button('Actions for Remote chat').click()
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  const pinned = page.locator('[data-row="pinned"] + .thread')
  await pinned.waitFor()
  assert.equal(await pinned.locator('.location.host').textContent(), 'Build server')
  assert.equal(await pinned.locator('.location.worktree').textContent(), 'abcd')
})

test('keyboard submenu navigation and regrouping preserve a pinned thread', async (t) => {
  const { page, button } = await sidebar(t)
  const press = (key) => page.keyboard.press(key)
  const item = (name) => page.getByRole('menuitem', { name, exact: true })
  const options = button('Sidebar options')
  await button('Actions for Parent chat').focus()
  await press('Enter')
  await assertFocused(item('Rename'))
  await press('ArrowDown')
  await assertFocused(item('Pin'))
  await press('Enter')
  await button('Pinned').waitFor()

  await options.focus()
  await press('Enter')
  await press('End')
  await press('ArrowUp')
  await assertFocused(page.getByRole('menuitemcheckbox', { name: 'Let agents start subthreads' }))
  await press('ArrowUp')
  await assertFocused(item('Display'))
  await press('ArrowRight')
  await assertFocused(page.getByRole('menuitemcheckbox', { name: 'Show timestamps' }))
  await press('ArrowLeft')
  await assertFocused(item('Display'))
  await press('Enter')
  await press('Escape')
  await assertFocused(item('Display'))
  await press('Enter')
  await press('Home')
  await press('Enter')
  await assertFocused(item('Display'))
  await press('Home')
  await press('ArrowRight')
  await assertFocused(page.getByRole('menuitemradio', { name: 'By project', checked: true }))
  await press('ArrowDown')
  await press('ArrowDown')
  await assertFocused(page.getByRole('menuitemradio', { name: 'By connection', checked: false }))
  await press('Enter')
  await button('Local').waitFor()
  await assertFocused(options)

  await page.reload()
  await button('Local').waitFor()
  await button('Pinned').waitFor()
  await page.locator('[data-row="pinned"] + .line').getByRole('button', { name: 'Parent chat', exact: true }).waitFor()
  // Pinned only: a pinned chat is not listed again in its group.
  assert.equal(await button('Parent chat').count(), 1)
})

test('Tab and Shift+Tab resume the sidebar tab order from the row menu trigger', async (t) => {
  const { page, button } = await sidebar(t)
  const actions = button('Actions for Parent chat')
  const press = (key) => page.keyboard.press(key)
  const menu = page.getByRole('menu')
  for (const [key, next] of [['Tab', 'Older chat'], ['Shift+Tab', 'Parent chat']]) {
    await actions.focus()
    await press('Enter')
    await menu.waitFor()
    await press(key)
    await menu.waitFor({ state: 'hidden' })
    assert.equal(await actions.getAttribute('aria-expanded'), 'false')
    await assertFocused(button(next))
  }
  await actions.focus()
  await press('Enter')
  await press('Escape')
  await menu.waitFor({ state: 'hidden' })
  await assertFocused(actions)
})

test('projects reorder by dragging, and a named workspace starts chats in itself', async (t) => {
  const { page, button } = await sidebar(t)
  const headers = () => page.locator('.line.group .name span').allTextContents()
  assert.deepEqual(await headers(), ['Projects', 'Notebook', 'Recurring tasks', 'Second project'])
  await page.locator('.line.group', { hasText: 'Second project' }).dragTo(page.locator('.line.group', { hasText: 'Notebook' }),
    { targetPosition: { x: 20, y: 2 } })
  await page.waitForFunction(() => document.querySelectorAll('.line.group .name span')[1]?.textContent === 'Second project')
  assert.deepEqual(await headers(), ['Projects', 'Second project', 'Notebook', 'Recurring tasks'])
  const prefs = JSON.parse(await page.evaluate(() => sessionStorage.getItem('prefs')))
  assert.equal(prefs.projects, 'manual')
  assert.deepEqual(JSON.parse(prefs['order:projects']), ['h', 'g'])
  await button('New thread in Recurring tasks').click()
  await page.getByRole('menuitem', { name: 'Codex (default)', exact: true }).click()
  await page.waitForFunction(() => window.created.length === 1)
  const [created] = await page.evaluate(() => window.created)
  assert.equal(created.key, 'g')
  assert.equal(created.workspace, 'r')
})

test('a project moves into a section the user creates and names, as in the Codex sidebar', async (t) => {
  const { page, button } = await sidebar(t)
  const item = (name) => page.getByRole('menuitem', { name, exact: true })
  await button('Options for Second project').click()
  await item('Move to section').click()
  await item('New section…').click()
  const name = page.getByRole('textbox', { name: 'Section name' })
  await name.waitFor()
  await name.fill('Clients')
  await name.press('Enter')
  await page.locator('.line.section-head', { hasText: 'Clients' }).waitFor()
  const headers = await page.locator('.line.group .name span').allTextContents()
  assert.deepEqual(headers.slice(0, 2), ['Clients', 'Second project'])
  const prefs = JSON.parse(await page.evaluate(() => sessionStorage.getItem('prefs')))
  const [section] = JSON.parse(prefs.sections)
  assert.equal(section.name, 'Clients')
  assert.equal(prefs['section:h'], section.id)
  await button('Options for Clients').click()
  await item('Remove section').click()
  await page.locator('.line.section-head', { hasText: 'Clients' }).waitFor({ state: 'detached' })
})

test('a message about a clicked row stays in view when the list is scrolled', async (t) => {
  const { page, button } = await sidebar(t)
  // Push the rows a screen or more below the status line, as in a long thread list.
  await page.evaluate(() => { document.querySelector('main').style.paddingTop = '2000px' })
  await button('Second chat').click()
  assert.ok(await page.evaluate(() => window.scrollY) > 1000, 'the click should have scrolled the page down')
  const status = page.getByRole('status')
  await status.getByText('new CLI conversation').waitFor()
  const top = await status.evaluate((el) => el.getBoundingClientRect().top)
  // Just under the sticky header.
  assert.ok(top >= 0 && top < 60, 'status should be pinned to the top of the viewport, was at ' + top)
})

test('a list that fails before its first load offers Try again in place of the rows', async (t) => {
  const { page, button } = await sidebar(t, { ready: '' })
  await page.evaluate(() => { sessionStorage.setItem('failures', '1'); location.reload() })
  await page.getByRole('alert').getByText('Orca is still starting.').waitFor()
  assert.equal(await page.locator('#status').textContent(), '')
  await button('Try again').click()
  await button('Parent chat').waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)
})

test('arrow keys move between rows and headers, and Home and End reach the ends', async (t) => {
  const { page, button } = await sidebar(t)
  const press = (key) => page.keyboard.press(key)
  await button('Parent chat').focus()
  await press('ArrowDown')
  await assertFocused(button('Older chat'))
  await press('ArrowDown')
  await assertFocused(page.locator('.line.group', { hasText: 'Recurring tasks' }).getByRole('button').first())
  await press('ArrowUp')
  await press('ArrowUp')
  await press('ArrowUp')
  await assertFocused(page.locator('.line.group', { hasText: 'Notebook' }).getByRole('button').first())
  await press('End')
  await assertFocused(button('Second chat'))
  await press('ArrowDown')
  await assertFocused(button('Second chat'))
  await press('Home')
  await assertFocused(page.locator('.line.section-head', { hasText: 'Projects' }).getByRole('button').first())
})

test('while the first list loads, the panel shows busy loading rows', async (t) => {
  const { page } = await sidebar(t, { ready: '' })
  await page.evaluate(() => { sessionStorage.setItem('hang', '1'); location.reload() })
  await page.getByText('Loading threads…').waitFor()
  assert.equal(await page.locator('[aria-busy="true"] .skeleton').count(), 6)
})

test('full history has an upfront choice that can be changed from the sidebar menu', async (t) => {
  const { page, button } = await sidebar(t)
  const access = page.getByRole('region', { name: 'History access' })
  await access.getByText(/reads local message previews/).waitFor()
  await button('Use recent sessions').click()
  await access.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('prefs')).fullHistory), false)
  await button('Sidebar options').click()
  await page.getByRole('menuitem', { name: 'History access…' }).click()
  await button('Use full history').click()
  await access.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('prefs')).fullHistory), true)
  await page.reload()
  await button('Parent chat').waitFor()
  assert.equal(await access.isVisible(), false)
})

test('Pinned lists every pinned chat while a project lists five, and rows sit at the Codex label inset', async (t) => {
  const base = { workspace: 'w', native: true, state: 'saved', agent: 'codex' }
  const threads = Array.from({ length: 16 }, (_, i) => ({ ...base, key: 'n' + i, nativeId: 'n' + i, title: 'Chat ' + (i + 1), time: 100 - i }))
  const group = { key: 'g', name: 'Notebook', host: 'local', target: 'w', threads, workspaceNames: { w: 'Main' }, workspaceParents: {} }
  const { page, button } = await sidebar(t, { ready: 'Chat 1', groups: [group] })
  await page.evaluate(() => {
    const prefs = {}
    for (let i = 0; i < 9; i++) prefs['pin:' + JSON.stringify(['local', 'chat', 'n' + i])] = true
    sessionStorage.setItem('prefs', JSON.stringify(prefs))
    location.reload()
  })
  await button('Pinned').waitFor()
  const pinnedRows = await page.evaluate(() => {
    const rows = []
    for (let line = document.querySelector('[data-row="pinned"]').nextElementSibling; line?.classList.contains('thread'); line = line.nextElementSibling) rows.push(line)
    return rows.length
  })
  assert.equal(pinnedRows, 9)
  // The pins left the project: its seven other chats show five, then one Show more. The Projects header starts a new
  // block 16px down, with its first project right under it.
  assert.equal(await button('Show more').count(), 1)
  assert.equal(await button('Chat 9').count(), 1)
  assert.equal(await button('Chat 14').count(), 1)
  assert.equal(await button('Chat 15').count(), 0)
  const project = page.locator('.line.group', { hasText: 'Notebook' })
  assert.equal(await page.locator('.line.section-head', { hasText: 'Projects' }).evaluate(e => getComputedStyle(e).marginTop), '16px')
  assert.equal(await project.evaluate(e => getComputedStyle(e).marginTop), '0px')
  // Section header text at 16px from the edge; project and thread labels both at 40px.
  const left = (locator) => locator.evaluate(e => Math.round(e.getBoundingClientRect().left))
  assert.equal(await left(page.locator('[data-row="pinned"] .name span')), 16)
  assert.equal(await left(project.locator('.name span')), 40)
  assert.equal(await left(page.locator('[data-row="pinned"] + .thread .name span.title')), 40)
  assert.equal(await page.locator('[data-row="pinned"] + .thread').evaluate(e => getComputedStyle(e).height), '30px')
})

test('rows indent like the Codex sidebar: folder threads under the folder label, projects 10px apart', async (t) => {
  const base = { workspace: 'w', native: true, state: 'saved', agent: 'codex' }
  const chat = (key, title, time, extra = {}) => ({ ...base, key, nativeId: key, title, time, ...extra })
  const alpha = { key: 'a', name: 'Alpha', host: 'local', target: 'w', workspaceNames: { w: 'Main', c: 'Company' }, workspaceParents: {},
    threads: [chat('a1', 'Alpha chat', 100), chat('a1s', 'Alpha sub', 99, { parentKey: 'a1' }),
      ...[2, 3, 4, 5, 6, 7].map(i => chat('a' + i, 'Alpha chat ' + i, 90 - i)),
      chat('c1', 'Company chat', 80, { workspace: 'c' }), chat('c1s', 'Company sub', 79, { workspace: 'c', parentKey: 'c1' })] }
  const beta = { key: 'b', name: 'Beta', host: 'local', target: 'v', workspaceNames: { v: 'Main' }, workspaceParents: {},
    threads: [chat('b1', 'Beta chat', 70, { workspace: 'v' }), chat('b2', 'Pinned chat', 60, { workspace: 'v' }),
      chat('b3', 'Pinned sub', 59, { workspace: 'v', parentKey: 'b2' })] }
  const gamma = { key: 'g', name: 'Gamma', host: 'local', target: 'u', workspaceNames: { u: 'Main' }, workspaceParents: {},
    threads: [chat('g1', 'Gamma chat', 50, { workspace: 'u' })] }
  const { page, button } = await sidebar(t, { ready: 'Alpha chat', groups: [alpha, beta, gamma] })
  await page.evaluate(() => {
    sessionStorage.setItem('prefs', JSON.stringify({
      ['pin:' + JSON.stringify(['local', 'chat', 'b2'])]: true,
      sections: JSON.stringify([{ id: 'lab', name: 'Lab' }]),
      'section:g': 'lab'
    }))
    location.reload()
  })
  await page.locator('[data-row="pinned"]').waitFor()
  const x = (locator) => locator.evaluate(e => Math.round(e.getBoundingClientRect().left))
  const line = (name) => page.locator('.line', { has: button(name) })
  const folder = (name) => page.locator('.line.group:not(.section-head)', { has: button(name) })
  const parts = async (row) => [await x(row.locator('.name > :first-child')), await x(row.locator('.name span').first())]
  // Pinned rows come first; a pinned chat and its subthread are also listed under their project.
  const pinned = (key) => page.locator(`.line[data-row='${JSON.stringify(['pinned', key])}'], .line[data-row='${JSON.stringify(['b2', key])}']`).first()
  const thread = async (name) => {
    const row = typeof name === 'string' ? line(name) : name
    return [await x(row.locator('.agent-mark')), await x(row.locator('span.title'))]
  }
  // Section header text at 16px; a pinned row's icon at 16px and title at 40px; its subthread one column in.
  assert.equal(await x(page.locator('[data-row="pinned"] .name span')), 16)
  assert.deepEqual(await thread(pinned('b2')), [16, 40])
  assert.deepEqual(await thread(pinned('b3')), [40, 60])
  // A project's folder at 16px and label at 40px. Its threads leave the column under the folder empty and start
  // under its label, a subthread 20px further in, and Show more on the threads' left edge.
  assert.deepEqual(await parts(folder('Alpha')), [16, 40])
  assert.deepEqual(await thread('Alpha chat'), [40, 60])
  assert.deepEqual(await thread('Alpha sub'), [60, 80])
  assert.equal(await button('Show more').evaluate(e => parseFloat(getComputedStyle(e).paddingLeft) + e.getBoundingClientRect().left), 40)
  // A named workspace nests one column in; its threads sit under its label.
  assert.deepEqual(await parts(folder('Company')), [40, 60])
  assert.deepEqual(await thread('Company chat'), [60, 80])
  assert.deepEqual(await thread('Company sub'), [80, 100])
  // The hover and current pill stays full width at every depth.
  const width = (row) => row.evaluate(e => Math.round(e.getBoundingClientRect().width))
  assert.equal(await width(line('Company sub')), await width(pinned('b2')))
  assert.equal(await x(line('Company sub')), 8)
  // The subthread arrow sits in the empty gutter left of a nested row's agent icon.
  await line('Alpha chat').hover()
  const arrow = line('Alpha chat').locator('.disclosure')
  assert.ok(await x(arrow) + 16 <= 40, 'the arrow stays left of the agent icon')
  assert.equal(await line('Alpha chat').locator('.agent-mark').evaluate(e => getComputedStyle(e).visibility), 'visible')
  // Projects are 10px apart beyond the row pitch; not under a section header, nor a workspace under its parent.
  const margin = (row) => row.evaluate(e => getComputedStyle(e).marginTop)
  assert.equal(await margin(page.locator('.line.section-head', { hasText: 'Projects' })), '16px')
  assert.equal(await margin(folder('Alpha')), '0px')
  assert.equal(await margin(folder('Company')), '10px')
  assert.equal(await margin(folder('Beta')), '10px')
  assert.equal(await margin(folder('Gamma')), '0px')
  const pitch = await page.evaluate(() => {
    const top = (e) => e.getBoundingClientRect().top
    const rows = [...document.querySelectorAll('main .line, main .more-rows')]
    const beta = rows.findIndex(e => e.textContent.includes('Beta') && e.classList.contains('group'))
    return [top(rows[beta]) - top(rows[beta - 1]), top(rows[beta + 1]) - top(rows[beta])]
  })
  assert.deepEqual(pitch, [41, 31])
})

test('the chat Orca has open is highlighted and marked read without a click in the sidebar', async (t) => {
  const { page, button } = await sidebar(t)
  await page.evaluate(() => {
    sessionStorage.setItem('prefs', JSON.stringify({ ['unread:' + JSON.stringify(['local', 'chat', 'o'])]: true }))
    location.reload()
  })
  await button('Older chat').waitFor()
  // The chat is still working, so its one trailing slot shows the spinner; Unread stays in its description.
  const older = page.locator('.line', { has: button('Older chat') })
  assert.equal(await older.locator('.trail [aria-label="Working"]').count(), 1)
  assert.equal(await older.locator('.dot').count(), 0)
  assert.match(await button('Older chat').getAttribute('aria-description'), /Unread/)
  assert.equal(await page.locator('.thread.current').count(), 0)
  await page.evaluate(() => { window.activeThread = { host: 'local', sessionId: 'o' } })
  await page.locator('.thread.current').getByRole('button', { name: 'Older chat', exact: true }).waitFor()
  await page.waitForFunction(() => !/Unread/.test(document.querySelector('.thread.current .name').getAttribute('aria-description')))
  const prefs = JSON.parse(await page.evaluate(() => sessionStorage.getItem('prefs')))
  assert.equal(prefs['unread:' + JSON.stringify(['local', 'chat', 'o'])], false)
  // The highlight moves rather than doubling.
  await page.evaluate(() => { window.activeThread = { host: 'local', paneKey: 'missing', providerSession: 'none', sessionId: 's1' } })
  await page.locator('.thread.current').getByRole('button', { name: 'Second chat', exact: true }).waitFor()
  assert.equal(await page.locator('.thread.current').count(), 1)
  // Hovering a row hides its status and shows Pin and the menu in its place.
  const row = page.locator('.line', { has: button('Parent chat') })
  await button('Parent chat').hover()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.line.thread .trail')).opacity === '0')
  const pin = row.getByRole('button', { name: 'Pin Parent chat', exact: true })
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.line.thread .rail')).opacity === '1')
  await pin.click()
  await button('Pinned').waitFor()
})

test('a row opened here highlights at once, Orca’s answer takes over, and a failed ask changes nothing', async (t) => {
  const base = { workspace: 'w', native: true, state: 'saved', agent: 'codex' }
  const group = { key: 'g', name: 'Notebook', host: 'local', target: 'w', workspaceNames: { w: 'Main' }, workspaceParents: {},
    threads: [{ ...base, key: 'a', nativeId: 'a', title: 'First chat', time: 20 }, { ...base, key: 'b', nativeId: 'b', title: 'Next chat', time: 10 }] }
  const { page, button } = await sidebar(t, { ready: 'First chat', groups: [group] })
  const current = () => page.locator('.thread.current .title').allTextContents()
  await page.evaluate(() => { window.activeThread = { host: 'local', sessionId: 'a' } })
  await page.locator('.thread.current').getByRole('button', { name: 'First chat', exact: true }).waitFor()
  await page.evaluate(() => { window.activeThread = { host: 'local', sessionId: 'b' } })
  await button('Next chat').click()
  assert.deepEqual(await current(), ['Next chat'])
  await page.waitForTimeout(1700)
  assert.deepEqual(await current(), ['Next chat'])
  // Orca not answering keeps the highlight where it is.
  await page.evaluate(() => { window.activeFail = true })
  await page.waitForTimeout(1700)
  assert.deepEqual(await current(), ['Next chat'])
  // The panel never sends its own workspace ID; the worker reads the focused workspace itself.
  const inputs = await page.evaluate(() => window.activeInputs)
  assert.ok(inputs.length >= 3)
  assert.ok(inputs.every(input => !input || input.workspaceId === undefined), JSON.stringify(inputs))
})

/** Fourteen projects of two chats each, newest first; `Target chat` sits in project 12. */
function manyProjects() {
  const base = { workspace: 'w', native: true, state: 'saved', agent: 'codex' }
  return Array.from({ length: 14 }, (_, i) => ({
    key: 'g' + (i + 1), name: 'Project ' + (i + 1), host: 'local', target: 'w', workspaceNames: { w: 'Main' }, workspaceParents: {},
    threads: [
      { ...base, key: 'a' + (i + 1), nativeId: 'a' + (i + 1), title: i === 11 ? 'Target chat' : 'Chat ' + (i + 1), time: 1000 - i * 10 },
      { ...base, key: 'b' + (i + 1), nativeId: 'b' + (i + 1), title: 'Other chat ' + (i + 1), time: 999 - i * 10 }
    ]
  }))
}
const inView = (page, locator) => locator.evaluate(el => {
  const r = el.getBoundingClientRect()
  return r.top >= document.querySelector('header').getBoundingClientRect().bottom - 1 && r.bottom <= innerHeight + 1
})

test('Show current chat closes a search that leaves the open chat out, opens Older, unfolds its project and scrolls to the row', async (t) => {
  const { page, button } = await sidebar(t, { ready: 'Chat 1', groups: manyProjects() })
  const reveal = page.locator('#reveal')
  assert.equal(await reveal.getAttribute('aria-disabled'), 'true')
  // With Older turned on, projects 6 to 14 are idle and folded into it; the target's own project is folded too.
  await page.evaluate(() => { sessionStorage.setItem('prefs', JSON.stringify({ idle: '14', folded: JSON.stringify(['g12']) })); location.reload() })
  await button('Chat 1').waitFor()
  assert.equal(await button('Project 12').count(), 0)
  await page.locator('#find').click()
  await page.locator('#query').fill('zzz')
  await page.evaluate(() => { window.activeThread = { host: 'local', sessionId: 'a12' } })
  await page.waitForFunction(() => document.querySelector('#reveal').getAttribute('aria-disabled') === 'false')
  await reveal.click()
  const row = page.locator('.thread.current', { has: button('Target chat') })
  await row.waitFor()
  await page.waitForFunction(() => document.querySelector('.thread.current').getBoundingClientRect().top < innerHeight)
  await page.waitForTimeout(600)
  assert.ok(await inView(page, row), 'the open chat is scrolled into view')
  assert.ok(await page.evaluate(() => scrollY > 0))
  assert.match(await row.getAttribute('class'), /\bflash\b/)
  assert.equal(await page.locator('#searchbox').isHidden(), true)
  const prefs = JSON.parse(await page.evaluate(() => sessionStorage.getItem('prefs')))
  assert.equal(prefs['older:open'], true)
  assert.deepEqual(JSON.parse(prefs.folded), [])
  assert.equal(await page.locator('#status').textContent(), '')
})

test('switching chats never auto-scrolls or unfolds; Show current chat reveals a hidden or off-screen row on click', async (t) => {
  const { page, button } = await sidebar(t, { ready: 'Chat 1', groups: manyProjects() })
  // aria-disabled keeps the button clickable, so it can say why there is nothing to show.
  await page.locator('#reveal').click({ force: true })
  await page.waitForFunction(() => /No chat is open/.test(document.querySelector('#status').textContent))
  // Projects lists five projects; project 12 is past Show more and folded. Switching to its chat leaves the list still.
  await page.evaluate(() => { sessionStorage.setItem('prefs', JSON.stringify({ folded: JSON.stringify(['g12']) })); location.reload() })
  await button('Chat 1').waitFor()
  assert.equal(await page.locator('[data-row="older"]').count(), 0)
  assert.equal(await button('Project 12').count(), 0)
  await page.evaluate(() => { window.activeThread = { host: 'local', sessionId: 'a12' } })
  await page.waitForFunction(() => document.querySelector('#reveal').getAttribute('aria-disabled') === 'false')
  assert.equal(await button('Project 12').count(), 0)
  assert.equal(await page.evaluate(() => scrollY), 0)
  // Clicking Show current chat expands Projects, unfolds Project 12, scrolls to Target chat and flashes it.
  await page.locator('#reveal').click()
  const row = page.locator('.thread.current', { has: button('Target chat') })
  await row.waitFor()
  await page.waitForFunction(() => document.querySelector('.thread.current').getBoundingClientRect().top < innerHeight)
  await page.waitForTimeout(600)
  assert.ok(await inView(page, row))
  assert.equal(await button('Show more projects').count(), 0)
  assert.deepEqual(JSON.parse(JSON.parse(await page.evaluate(() => sessionStorage.getItem('prefs'))).folded), [])
})

test('static agent marks render immediately without a worker round-trip', async (t) => {
  const { page } = await sidebar(t)
  await page.locator('.thread .agent-mark svg').first().waitFor()
  assert.equal(await page.locator('.thread .agent-mark text').count(), 0)
  assert.equal(await page.locator('.thread .agent-mark').first().getAttribute('title'), 'Codex')
})

/** Projects `g1`… with `counts[i]` chats each, newest project first; chat `k` of project `i` is titled `P<i> chat <k>`. */
function projects(counts, extra = {}) {
  const base = { workspace: 'w', native: true, state: 'saved', agent: 'codex' }
  return counts.map((n, i) => ({
    key: 'g' + (i + 1), name: 'Project ' + (i + 1), host: 'local', target: 'w', workspaceNames: { w: 'Main' }, workspaceParents: {},
    threads: Array.from({ length: n }, (_, k) => ({ ...base, key: `t${i + 1}-${k + 1}`, nativeId: `t${i + 1}-${k + 1}`,
      title: `P${i + 1} chat ${k + 1}`, time: 100000 - i * 100 - k, ...extra[`t${i + 1}-${k + 1}`] }))
  }))
}
const pinKey = (key) => 'pin:' + JSON.stringify(['local', 'chat', key])
const storedPrefs = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('prefs') || '{}'))
async function withPrefs(page, prefs) {
  await page.evaluate((prefs) => { sessionStorage.setItem('prefs', JSON.stringify(prefs)); location.reload() }, prefs)
}
const titlesIn = (page, project) => page.evaluate((project) => {
  const titles = []
  let line = [...document.querySelectorAll('.line.group')].find(e => e.textContent.includes(project))?.nextElementSibling
  for (; line && !line.classList.contains('group'); line = line.nextElementSibling)
    if (line.classList.contains('thread')) titles.push(line.querySelector('.title').textContent)
  return titles
}, project)

test('Codex caps: one hidden row is shown, Projects lists five then all, and a project keeps its Show more until folded', async (t) => {
  const { page, button } = await sidebar(t, { ready: 'P1 chat 1', groups: projects([6, 12, 2, 1, 1, 1, 1]) })
  await withPrefs(page, { [pinKey('t3-1')]: true, [pinKey('t3-2')]: true })
  await button('Pinned').waitFor()
  // Six chats at a limit of five: all six, no Show more.
  assert.equal((await titlesIn(page, 'Project 1')).length, 6)
  // Twelve: five and a Show more.
  assert.equal((await titlesIn(page, 'Project 2')).length, 5)
  // Every chat of project 3 is pinned: the project stays, with a quiet note on its threads' column.
  const note = page.locator('.line.group', { hasText: 'Project 3' }).locator('+ .empty-note')
  assert.equal(await note.textContent(), 'Chats in Pinned')
  assert.equal(await note.evaluate(e => Math.round(e.getBoundingClientRect().left + parseFloat(getComputedStyle(e).paddingLeft))), 40)
  assert.equal(await note.evaluate(e => getComputedStyle(e).fontSize), '13px')
  // Projects: five projects, then Show more for all of them, and no Show less.
  assert.equal(await button('Project 5').count(), 1)
  assert.equal(await button('Project 6').count(), 0)
  // The Projects Show more sits at the folders' column (16px), a project's own at its threads' column (40px).
  const textLeft = (locator) => locator.evaluate(e => Math.round(e.getBoundingClientRect().left + parseFloat(getComputedStyle(e).paddingLeft)))
  assert.equal(await textLeft(button('Show more projects')), 16)
  assert.equal(await textLeft(page.locator('.line.group', { hasText: 'Project 2' }).locator('~ .more-rows').first()), 40)
  assert.equal(await textLeft(page.locator('.line.group', { hasText: 'Project 2' }).getByRole('button').first().locator('svg').first()), 16)
  // ↑ and ↓ pass over the Chats in Pinned note and stop on Show more buttons and the Projects header.
  const header = (name) => page.locator('.line.group', { hasText: name }).getByRole('button').first()
  await header('Project 3').focus()
  await page.keyboard.press('ArrowDown')
  await assertFocused(header('Project 4'))
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await assertFocused(page.locator('.line.group', { hasText: 'Project 2' }).locator('~ .more-rows').first())
  await button('P5 chat 1').focus()
  await page.keyboard.press('ArrowDown')
  await assertFocused(button('Show more projects'))
  await page.keyboard.press('ArrowDown')
  await assertFocused(button('Show more projects'))
  await header('Project 1').focus()
  await page.keyboard.press('ArrowUp')
  await assertFocused(page.locator('.line.section-head', { hasText: 'Projects' }).getByRole('button').first())
  await page.keyboard.press('ArrowUp')
  await assertFocused(button('P3 chat 2'))
  await button('Show more projects').click()
  await button('Project 7').waitFor()
  assert.equal(await button('Show more projects').count(), 0)
  assert.equal(await page.getByRole('button', { name: /Show less/ }).count(), 0)
  assert.equal((await storedPrefs(page)).projectsExpanded, true)
  // A project's Show more adds ten and is kept; there is no Show less.
  await page.locator('.line.group', { hasText: 'Project 2' }).locator('~ .more-rows').first().click()
  await page.waitForFunction(() => document.querySelectorAll('.thread .title').length > 0 &&
    [...document.querySelectorAll('.thread .title')].some(e => e.textContent === 'P2 chat 12'))
  assert.equal((await titlesIn(page, 'Project 2')).length, 12)
  assert.equal((await storedPrefs(page))['expanded:g2'], '10')
  await page.reload()
  await button('P2 chat 12').waitFor()
  assert.equal(await button('Project 7').count(), 1)
  // Folding the project starts its list over, as in Codex.
  await button('Project 2').click()
  await button('P2 chat 1').waitFor({ state: 'detached' })
  assert.equal((await storedPrefs(page))['expanded:g2'], false)
  await button('Project 2').click()
  await button('P2 chat 1').waitFor()
  assert.equal((await titlesIn(page, 'Project 2')).length, 5)
})

test('a user section lists ten projects with Show more and Show less, and Recents lists ten and adds ten', async (t) => {
  const counts = Array.from({ length: 13 }, () => 2)
  const { page, button } = await sidebar(t, { ready: 'P1 chat 1', groups: projects(counts) })
  const filed = Object.fromEntries(counts.map((_, i) => ['section:g' + (i + 1), 'lab']))
  await withPrefs(page, { sections: JSON.stringify([{ id: 'lab', name: 'Lab' }]), ...filed })
  await button('Lab').waitFor()
  assert.equal(await button('Project 10').count(), 1)
  assert.equal(await button('Project 11').count(), 0)
  // Every project is in the section, so there is no Projects section.
  assert.equal(await page.locator('.line.section-head', { hasText: 'Projects' }).count(), 0)
  const textLeft = (locator) => locator.evaluate(e => Math.round(e.getBoundingClientRect().left + parseFloat(getComputedStyle(e).paddingLeft)))
  assert.equal(await textLeft(button('Show more in Lab')), 16)
  await button('Show more in Lab').click()
  await button('Project 13').waitFor()
  assert.equal((await storedPrefs(page))['expanded:custom:lab'], true)
  assert.equal(await textLeft(button('Show less in Lab')), 16)
  await button('Show less in Lab').click()
  await button('Project 11').waitFor({ state: 'detached' })
  assert.equal((await storedPrefs(page))['expanded:custom:lab'], false)
  // Recents: ten chats, ten more per Show more, kept in memory only.
  await withPrefs(page, { group: 'all' })
  await button('P1 chat 1').waitFor()
  const rows = () => page.locator('.thread').count()
  assert.equal(await rows(), 10)
  await button('Show more').click()
  await page.waitForFunction(() => document.querySelectorAll('.thread').length === 20)
  await button('Show more').click()
  await page.waitForFunction(() => document.querySelectorAll('.thread').length === 26)
  assert.equal(await button('Show more').count(), 0)
  assert.equal(Object.keys(await storedPrefs(page)).some(k => k.startsWith('expanded:')), false)
})

test('folded headers show a right chevron and the status they hide instead of a count; Collapse all projects', async (t) => {
  const states = { 't1-1': { state: 'working' }, 't3-1': { state: 'blocked' } }
  const { page, button } = await sidebar(t, { ready: 'P1 chat 1', groups: projects([1, 1, 1], states) })
  const unread = 'unread:' + JSON.stringify(['local', 'chat', 't2-1'])
  await withPrefs(page, { sections: JSON.stringify([{ id: 'lab', name: 'Lab' }]), 'section:g3': 'lab', [unread]: true, 'expanded:g1': '10' })
  await button('Lab').waitFor()
  const head = (name) => page.locator('.line.section-head', { hasText: name })
  const opacity = (locator) => locator.evaluate(e => getComputedStyle(e).opacity)
  // An open section's chevron points down and shows on hover only.
  assert.equal(await opacity(head('Projects').locator('.chevron')), '0')
  await head('Projects').hover()
  await page.waitForFunction(() => getComputedStyle([...document.querySelectorAll('.section-head')].find(e => e.textContent.includes('Projects')).querySelector('.chevron')).opacity === '1')
  // Folded: the chevron points right and stays; the header shows its projects' most urgent status and no count.
  await button('Lab').click()
  await button('P3 chat 1').waitFor({ state: 'detached' })
  await page.mouse.move(300, 600)
  assert.equal(await opacity(head('Lab').locator('.chevron')), '0.7')
  assert.equal(await head('Lab').locator('.trail [aria-label="Needs attention"]').count(), 1)
  assert.equal(await head('Lab').locator('.count').count(), 0)
  const trail = head('Lab').locator('.trail')
  assert.deepEqual(await trail.evaluate(e => [getComputedStyle(e).width, getComputedStyle(e).height]), ['20px', '20px'])
  // On hover the status gives way to the header's ⋯.
  await head('Lab').hover()
  await page.waitForFunction(() => getComputedStyle([...document.querySelectorAll('.section-head')].find(e => e.textContent.includes('Lab')).querySelector('.trail')).opacity === '0')
  // Collapse all projects folds each project in Projects, shows each one's status and starts its Show more over.
  await button('Projects options').click()
  await page.getByRole('menuitem', { name: 'Collapse all projects', exact: true }).click()
  await button('P1 chat 1').waitFor({ state: 'detached' })
  assert.equal(await button('P2 chat 1').count(), 0)
  const prefs = await storedPrefs(page)
  assert.deepEqual(JSON.parse(prefs.folded).sort(), ['custom:lab', 'g1', 'g2'])
  assert.equal(prefs['expanded:g1'], false)
  const project = (name) => page.locator('.line.group:not(.section-head)', { hasText: name })
  assert.equal(await project('Project 1').locator('.trail [aria-label="Working"]').count(), 1)
  assert.equal(await project('Project 2').locator('.trail .dot').count(), 1)
  // Folding Projects sums up both: working outranks unread.
  await button('Projects').click()
  await button('Project 1').waitFor({ state: 'detached' })
  assert.equal(await head('Projects').locator('.trail [aria-label="Working"]').count(), 1)
})

test('Pinned options sort pins by Last updated or Manual order, and Manual order lets chats be dragged in their project', async (t) => {
  const { page, button } = await sidebar(t, { ready: 'P1 chat 1', groups: projects([5, 2]) })
  await withPrefs(page, { [pinKey('t2-1')]: true, [pinKey('t2-2')]: true, 'order:pinned': JSON.stringify([pinKey('t2-2'), pinKey('t2-1')]) })
  await button('Pinned').waitFor()
  const pinned = () => page.evaluate(() => {
    const rows = []
    for (let line = document.querySelector('[data-row="pinned"]').nextElementSibling; line?.classList.contains('thread'); line = line.nextElementSibling)
      rows.push([line.querySelector('.title').textContent, line.draggable])
    return rows
  })
  // Manual order, the default: the stored order, and rows can be dragged.
  assert.deepEqual(await pinned(), [['P2 chat 2', true], ['P2 chat 1', true]])
  await button('Pinned options').click()
  assert.equal(await page.getByRole('menuitemradio', { name: 'Manual order', checked: true }).count(), 1)
  await page.getByRole('menuitemradio', { name: 'Last updated', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-row="pinned"] + .thread .title').textContent === 'P2 chat 1')
  assert.deepEqual(await pinned(), [['P2 chat 1', false], ['P2 chat 2', false]])
  assert.equal((await storedPrefs(page)).pinnedSort, 'recent')
  // Sort chats by ▸ Manual order: dropping near a sibling's top edge saves the project's order.
  await button('Sidebar options').click()
  await page.getByRole('menuitem', { name: 'Sort chats by', exact: true }).click()
  assert.deepEqual((await page.getByRole('menuitemradio').allTextContents()).map(x => x.replace('✓', '')), ['Last updated', 'Manual order', 'Created', 'Name'])
  await page.getByRole('menuitemradio', { name: 'Manual order', exact: true }).click()
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('prefs') || '{}').sort === 'manual')
  await page.locator('.line.thread', { has: button('P1 chat 3') }).dragTo(page.locator('.line.thread', { has: button('P1 chat 1') }),
    { targetPosition: { x: 40, y: 2 } })
  await page.waitForFunction(() => document.querySelector('.line.group:not(.section-head) + .thread .title')?.textContent === 'P1 chat 3')
  assert.deepEqual(await titlesIn(page, 'Project 1'), ['P1 chat 3', 'P1 chat 1', 'P1 chat 2', 'P1 chat 4', 'P1 chat 5'])
  const prefs = await storedPrefs(page)
  assert.equal(prefs.sort, 'manual')
  assert.equal(prefs.projects, 'recent', 'choosing a chat order leaves the project order alone')
  assert.equal(JSON.parse(prefs['order:threads:g1']).length, 5)
  await page.reload()
  await button('P1 chat 3').waitFor()
  assert.deepEqual((await titlesIn(page, 'Project 1')).slice(0, 2), ['P1 chat 3', 'P1 chat 1'])
})

test('By folder lists five groups, then Show more for all of them', async (t) => {
  const groups = projects([1, 1, 1, 1, 1, 1, 1]).map((g, i) => ({ ...g, path: '/work/folder-' + (i + 1) }))
  const { page, button } = await sidebar(t, { ready: 'P1 chat 1', groups })
  await withPrefs(page, { group: 'folder' })
  await button('folder-1').waitFor()
  assert.equal(await page.locator('.line.group').count(), 5)
  await button('Show more groups').click()
  await page.waitForFunction(() => document.querySelectorAll('.line.group').length === 7)
  assert.equal(await button('Show more groups').count(), 0)
})

const unreadOf = (id) => 'unread:' + (Array.isArray(id) ? JSON.stringify(id) : id)
const chatRef = (id) => ['local', 'chat', id]
/** Replaces the worker's snapshot and tells the panel the list changed. */
async function publish(page, groups) {
  await page.evaluate((groups) => { window.listGroups = groups; window.changed({ changed: true }) }, groups)
}

test('a chat that finishes marks unread only for a local, unarchived, user chat whose turn was running', async (t) => {
  const base = { workspace: 'w', native: true, agent: 'claude', time: 50 }
  const local = (threads) => ({ key: 'g', name: 'Notebook', host: 'local', target: 'w', workspaceNames: { w: 'Main' }, workspaceParents: {}, threads })
  const remote = (threads) => ({ key: 'r', name: 'Remote', host: 'build-box', hostName: 'build-box', target: 'w', workspaceNames: { w: 'Main' },
    workspaceParents: {}, threads })
  const rows = [
    ['n', 'Normal chat', 'working', {}],
    ['k', 'Worker chat', 'working', { orchestrated: true, parentKey: 'n' }],
    ['q', 'Asked chat', 'waiting', {}],
    ['b', 'Blocked chat', 'blocked', {}],
    ['a', 'Archived chat', 'working', {}]
  ]
  const snapshot = (done) => [
    local(rows.map(([id, title, state, more]) => ({ ...base, key: id, nativeId: id, title, state: done ? 'done' : state, ...more }))),
    remote([{ ...base, key: 'rm', nativeId: 'rm', title: 'Remote chat', state: done ? 'done' : 'working' }])
  ]
  const { page, button } = await sidebar(t, { ready: 'Normal chat', groups: snapshot(false) })
  await withPrefs(page, { ['archive:' + JSON.stringify(chatRef('a'))]: true })
  await button('Normal chat').waitFor()
  await publish(page, snapshot(true))
  await page.locator('.line', { has: button('Normal chat') }).locator('.trail > .dot').waitFor()
  const prefs = await storedPrefs(page)
  // New marks go under the chat's stable id, which survives its transcript moving.
  const stable = (id) => 'unread:' + JSON.stringify(['local', 'chat', id])
  assert.equal(prefs[stable('n')], true)
  for (const id of ['k', 'q', 'b', 'a']) assert.equal(prefs[unreadOf(chatRef(id))] ?? prefs[stable(id)], undefined, id)
  assert.equal(prefs[unreadOf(['build-box', 'w', 'chat', 'rm'])], undefined)
  assert.equal(await page.locator('.trail > .dot').count(), 1)
})

test('a chat Orca reports as read drops every stored unread mark, on the first list and on later ones', async (t) => {
  const base = { workspace: 'w', native: true, agent: 'claude', time: 50, state: 'done' }
  const snapshot = (orcaUnread) => [{ key: 'g', name: 'Notebook', host: 'local', target: 'w', workspaceNames: { w: 'Main' }, workspaceParents: {},
    threads: [
      { ...base, key: 'live', nativeId: 'live', session: 's-live', title: 'Live chat', orcaUnread },
      { ...base, key: 'seen', nativeId: 'seen', session: 's-seen', title: 'Seen elsewhere', orcaUnread: false, time: 40 }
    ] }]
  const sess = (id) => unreadOf(['local', 'session', 'claude', id])
  const { page, button } = await sidebar(t, { ready: 'Live chat', groups: snapshot(true) })
  // Both rows carry a mark under their session key and another under their chat key.
  await withPrefs(page, { [sess('s-live')]: true, [unreadOf(chatRef('live'))]: true, [sess('s-seen')]: true, [unreadOf(chatRef('seen'))]: true })
  await button('Live chat').waitFor()
  const dot = (title) => page.locator('.line', { has: button(title) }).locator('.trail > .dot')
  await dot('Live chat').waitFor()
  assert.equal(await dot('Seen elsewhere').count(), 0)
  // The first list already reconciles the row Orca reports as read.
  await page.waitForFunction(() => {
    const p = JSON.parse(sessionStorage.getItem('prefs'))
    return p['unread:' + JSON.stringify(['local', 'session', 'claude', 's-seen'])] === false &&
      p['unread:' + JSON.stringify(['local', 'chat', 'seen'])] === false
  })
  await publish(page, snapshot(false))
  await dot('Live chat').waitFor({ state: 'detached' })
  await page.waitForFunction(() => {
    const p = JSON.parse(sessionStorage.getItem('prefs'))
    return p['unread:' + JSON.stringify(['local', 'session', 'claude', 's-live'])] === false &&
      p['unread:' + JSON.stringify(['local', 'chat', 'live'])] === false
  })
  const prefs = await storedPrefs(page)
  assert.deepEqual(Object.entries(prefs).filter(([k, v]) => k.startsWith('unread:') && v), [])
})

test('Mark as read and opening a row clear every unread alias; Orca\'s unread flag shows a dot until read here', async (t) => {
  const base = { workspace: 'w', native: true, agent: 'claude', time: 50, state: 'done' }
  const groups = [{ key: 'g', name: 'Notebook', host: 'local', target: 'w', workspaceNames: { w: 'Main' }, workspaceParents: {},
    threads: [
      { ...base, key: 'm', nativeId: 'm', sessions: ['s-m', 's-old'], title: 'Menu chat' },
      { ...base, key: 'c', nativeId: 'c', session: 's-c', title: 'Clicked chat', time: 40 },
      { ...base, key: 'o', nativeId: 'o', title: 'Orca unread chat', time: 30, orcaUnread: true },
      { ...base, key: 'k', nativeId: 'k', title: 'Worker chat', time: 20, orchestrated: true }
    ] }]
  const sess = (id) => unreadOf(['local', 'session', 'claude', id])
  const { page, button } = await sidebar(t, { ready: 'Menu chat', groups })
  await withPrefs(page, { [sess('s-m')]: true, [unreadOf(chatRef('m'))]: true, [sess('s-old')]: true,
    [sess('s-c')]: true, [unreadOf(chatRef('c'))]: true })
  await button('Menu chat').waitFor()
  const dot = (title) => page.locator('.line', { has: button(title) }).locator('.trail > .dot')
  const item = (name) => page.getByRole('menuitem', { name, exact: true })
  for (const title of ['Menu chat', 'Clicked chat', 'Orca unread chat']) await dot(title).waitFor()
  assert.equal(await dot('Worker chat').count(), 0)
  // An orchestration worker offers no Mark as unread: its dot could never show.
  await button('Actions for Worker chat').click()
  await item('Rename').waitFor()
  assert.equal(await item('Mark as unread').count(), 0)
  await page.keyboard.press('Escape')

  await button('Actions for Menu chat').click()
  await item('Mark as read').click()
  await dot('Menu chat').waitFor({ state: 'detached' })
  let prefs = await storedPrefs(page)
  assert.deepEqual([prefs[sess('s-m')], prefs[unreadOf(chatRef('m'))], prefs[sess('s-old')]], [false, false, false])

  await button('Actions for Orca unread chat').click()
  await item('Mark as read').click()
  await dot('Orca unread chat').waitFor({ state: 'detached' })
  prefs = await storedPrefs(page)
  // The read is recorded under the row's stable key, so Orca's still-set flag does not bring the dot back.
  assert.equal(prefs['unread:' + JSON.stringify(['local', 'chat', 'o'])], false)

  await button('Clicked chat').click()
  await dot('Clicked chat').waitFor({ state: 'detached' })
  prefs = await storedPrefs(page)
  assert.deepEqual([prefs[sess('s-c')], prefs[unreadOf(chatRef('c'))]], [false, false])
  assert.equal(await page.locator('.trail > .dot').count(), 0)
})

test('To-do sits below Pinned, keeps rows in their project, sorts by Manual order or Last updated, and checks off cleanly', async (t) => {
  const base = { workspace: 'w', native: true, agent: 'codex', state: 'saved' }
  const groups = [{ key: 'g', name: 'Notebook', host: 'local', target: 'w', workspaceNames: { w: 'Main' }, workspaceParents: {},
    threads: [
      { ...base, key: 'a', nativeId: 'a', title: 'Pinned chat', time: 30 },
      { ...base, key: 'b', nativeId: 'b', title: 'First task', time: 20, state: 'working' },
      { ...base, key: 'c', nativeId: 'c', title: 'Second task', time: 10 }
    ] }]
  const todoKey = (id) => 'todo:' + JSON.stringify(['local', 'chat', id])
  const { page, button } = await sidebar(t, { ready: 'Pinned chat', groups })
  const item = (name) => page.getByRole('menuitem', { name, exact: true })
  const todoRows = () => page.evaluate(() => {
    const out = []
    for (let line = document.querySelector('[data-row="todo"]')?.nextElementSibling; line?.classList.contains('thread'); line = line.nextElementSibling)
      out.push([line.querySelector('.title').textContent, line.draggable])
    return out
  })

  // Pin Pinned chat, then add First task via hover button and Second task via the ⋯ menu.
  await withPrefs(page, { [pinKey('a')]: true })
  await button('Pinned').waitFor()
  const firstRow = page.locator('.line.thread', { has: button('First task') })
  await button('First task').hover()
  await firstRow.getByRole('button', { name: 'Add First task to To-do', exact: true }).click()
  await button('To-do').waitFor()

  await button('Actions for Second task').click()
  await item('Add to To-do').click()
  await page.waitForFunction(() => {
    const heads = [...document.querySelectorAll('.section-head')].map(e => e.dataset.row)
    return heads.indexOf('pinned') < heads.indexOf('todo') && heads.indexOf('todo') < heads.indexOf('projects')
  })

  // Both tasks stay listed in their project too, with a quiet In To-do mark when no higher status occupies .trail.
  assert.equal(await page.locator('.line.thread', { has: button('Second task') }).count(), 2)
  assert.equal(await page.locator('[data-row=\'["g","c"]\'] .trail [aria-label="In To-do"]').count(), 1)
  assert.equal(await page.locator('[data-row=\'["todo","c"]\'] .trail [aria-label="In To-do"]').count(), 0)
  // Folding To-do shows the most urgent status among its tasks (Working on First task).
  await button('To-do').click()
  assert.equal(await page.locator('[data-row="todo"] .trail [aria-label="Working"]').count(), 1)
  await button('To-do').click()

  // Saved manual order wins while Manual order is active, and To-do options switches to Last updated.
  await withPrefs(page, { [pinKey('a')]: true, [todoKey('b')]: true, [todoKey('c')]: true, 'order:todo': JSON.stringify([todoKey('c'), todoKey('b')]) })
  await page.waitForFunction(() => document.querySelector('[data-row="todo"] + .thread .title')?.textContent === 'Second task')
  assert.deepEqual(await todoRows(), [['Second task', true], ['First task', true]])
  await button('To-do options').click()
  await page.getByRole('menuitemradio', { name: 'Last updated', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-row="todo"] + .thread .title')?.textContent === 'First task')
  assert.deepEqual(await todoRows(), [['First task', false], ['Second task', false]])
  assert.equal((await storedPrefs(page)).todoSort, 'recent')

  // Checking off a task in To-do removes it from To-do while keeping it in its project.
  const todoSecond = page.locator('[data-row=\'["todo","c"]\']')
  await todoSecond.hover()
  await todoSecond.getByRole('button', { name: 'Mark Second task done', exact: true }).click()
  await todoSecond.waitFor({ state: 'detached' })
  assert.equal(await page.locator('[data-row=\'["g","c"]\']').count(), 1)
  assert.equal((await storedPrefs(page))[todoKey('c')], false)
})

test('Hide project removes a project from the list; Show project in the Hidden projects view brings it back', async (t) => {
  const { page, button } = await sidebar(t)
  const item = (name) => page.getByRole('menuitem', { name, exact: true })
  const project = page.locator('.line.group', { hasText: 'Second project' })
  await button('Options for Second project').click()
  await item('Hide project').click()
  await project.waitFor({ state: 'detached' })
  assert.equal(await button('Second chat').count(), 0)
  await button('Sidebar options').click()
  await item('Show').click()
  await page.getByRole('menuitemradio', { name: 'Hidden projects', exact: true }).click()
  await project.waitFor()
  assert.equal(await page.locator('.line.group', { hasText: 'Notebook' }).count(), 0)
  await button('Options for Second project').click()
  await item('Show project').click()
  await page.getByText('No hidden projects').waitFor()
  const prefs = JSON.parse(await page.evaluate(() => sessionStorage.getItem('prefs')))
  assert.equal(prefs['hide:project:h'], false)
})

/** The rows in view below the header, as [data-row, top] pairs. */
const rowsInView = (page) => page.evaluate(() => {
  const top = document.querySelector('header').getBoundingClientRect().bottom
  return [...document.querySelectorAll('main [data-row]')].map(e => [e.dataset.row, Math.round(e.getBoundingClientRect().top)])
    .filter(([, y]) => y >= top - 1 && y < innerHeight - 40)
})
/** Answers the next list with `groups` and `notices`, and waits until the panel has drawn it. */
async function nextList(page, groups, notices = []) {
  // Counted before the change: the panel asks for the list at once.
  const lists = await page.evaluate(([groups, notices]) => {
    const asked = window.lists
    window.listGroups = groups
    window.listNotices = notices
    window.changed({ changed: true })
    return asked
  }, [groups, notices])
  await page.waitForFunction(n => window.lists > n, lists)
  await page.waitForTimeout(150)
}

test('a refresh that changes nothing leaves the rows alone; new rows, a message or a moved row above keep the rows in view in place', async (t) => {
  const groups = manyProjects()
  const { page, button } = await sidebar(t, { ready: 'Chat 1', groups })
  await withPrefs(page, { projectsExpanded: true })
  await button('Chat 14').waitFor()
  // Project 5's second chat is the first row in view.
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('[data-row]')].find(e => e.dataset.row === '["g5","b5"]')
    scrollTo(0, scrollY + row.getBoundingClientRect().top - document.querySelector('header').getBoundingClientRect().bottom)
  })
  const before = await rowsInView(page)
  assert.equal(before[0][0], '["g5","b5"]')
  await page.evaluate(() => { window.drawn = document.querySelector('main').firstElementChild })
  await nextList(page, groups)
  assert.equal(await page.evaluate(() => document.querySelector('main').firstElementChild === window.drawn), true, 'an unchanged list is not redrawn')
  assert.deepEqual(await rowsInView(page), before)
  // A new chat at the top of the list, and a message above the list.
  const added = structuredClone(groups)
  added[0].threads.unshift({ ...added[0].threads[0], key: 'new', nativeId: 'new', title: 'New chat', time: 2000 })
  const notices = ['Orca reported a problem scanning some session history.']
  await nextList(page, added, notices)
  await page.getByRole('status').getByText('problem scanning').waitFor()
  assert.equal(await button('New chat').count(), 1)
  assert.deepEqual(await rowsInView(page), before)
  // The first row in view becomes its project's newest and moves up past the top: the rows below it stay put.
  const moved = structuredClone(added)
  moved[4].threads[1].time = moved[4].threads[0].time + 1
  await nextList(page, moved, notices)
  const after = await rowsInView(page)
  assert.deepEqual(after.slice(1), before.slice(1))
  assert.deepEqual(after[0], ['["g5","a5"]', before[0][1]])
})

test('archiving a running native chat asks to Stop and archive; Cancel does nothing; idle chats archive without a prompt', async (t) => {
  const base = { workspace: 'w', native: true, agent: 'codex' }
  const groups = [{
    key: 'g', name: 'Notebook', host: 'local', target: 'w', workspaceNames: { w: 'Main' }, workspaceParents: {},
    threads: [
      { ...base, key: 'run', nativeId: 'run', title: 'Running chat', state: 'working', time: 20 },
      { ...base, key: 'idle', nativeId: 'idle', title: 'Idle chat', state: 'done', time: 10 }
    ]
  }]
  const { page, button } = await sidebar(t, { ready: 'Running chat', groups })
  const menu = (name) => page.getByRole('menuitem', { name, exact: true })
  const dialog = page.locator('dialog#confirm')

  // Archiving a working native chat opens the Codex-style confirmation dialog.
  await button('Actions for Running chat').click()
  await menu('Archive').click()
  await dialog.waitFor({ state: 'visible' })
  assert.equal(await dialog.locator('#confirm-title').textContent(), 'Stop and archive this chat?')
  assert.equal(await dialog.locator('#confirm-body').textContent(), 'Archiving will stop any ongoing work. You can restore it later from Archived.')

  // Cancel closes the dialog and does nothing.
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await button('Running chat').count(), 1)
  assert.deepEqual(await page.evaluate(() => window.prefCalls || []), [])

  // Confirming sends stop: true and archives the chat.
  await button('Actions for Running chat').click()
  await menu('Archive').click()
  await dialog.getByRole('button', { name: 'Stop and archive', exact: true }).click()
  await button('Running chat').waitFor({ state: 'detached' })
  const calls = await page.evaluate(() => window.prefCalls)
  assert.deepEqual(calls, [{ key: 'archive:' + JSON.stringify(['local', 'chat', 'run']), value: true, stop: true }])

  // Archiving an idle native chat requires no confirmation prompt and sends no stop flag.
  await button('Actions for Idle chat').click()
  await menu('Archive').click()
  await button('Idle chat').waitFor({ state: 'detached' })
  assert.equal(await dialog.isVisible(), false)
  const after = await page.evaluate(() => window.prefCalls)
  assert.deepEqual(after[1], { key: 'archive:' + JSON.stringify(['local', 'chat', 'idle']), value: true })
})
