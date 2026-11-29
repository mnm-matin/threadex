// Run with the same TypeScript, Playwright and Chromium setup as sidebar-browser.cjs.
const { after, before, test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const ts = require('typescript')
const { chromium } = require('playwright-core')

const src = path.resolve(__dirname, '../src')
const origin = 'http://project-threads.test'
let browser

before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true
  })
})
after(async () => browser?.close())

async function sidebar(t) {
  const page = await browser.newPage({ viewport: { width: 333, height: 640 } })
  t.after(() => page.close())
  await page.route(origin + '/**', async (route) => {
    const name = path.basename(new URL(route.request().url()).pathname)
    if (name === 'favicon.ico') {
      await route.fulfill({ status: 404 })
      return
    }
    if (name.endsWith('.html') || name.endsWith('.css')) {
      await route.fulfill({ path: path.join(src, name) })
      return
    }
    const source = await fs.readFile(path.join(src, name.replace(/\.ts$/, '') + '.ts'), 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
    })
    await route.fulfill({ contentType: 'text/javascript', body: outputText })
  })
  await page.addInitScript(() => {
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
        on() {},
        async request(name, input) {
          if (name === 'threads.list') return { groups: [group, second], prefs, notices: [] }
          if (name === 'threads.agents') return { agents: [{ id: 'codex', name: 'Codex', default: true }] }
          if (name === 'threads.new') { window.created.push(input); return { notice: '' } }
          if (name === 'threads.pref') {
            prefs[input.key] = input.value
            sessionStorage.setItem('prefs', JSON.stringify(prefs))
            return {}
          }
          throw new Error('Unexpected request ' + name)
        }
      }
    }
  })
  await page.goto(origin + '/panel.html')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Parent chat').waitFor()
  return { page, button }
}

async function assertFocused(locator) {
  assert.equal(await locator.evaluate((el) => el === document.activeElement), true, `Expected focus on ${locator}`)
}

test('keyboard submenu navigation and regrouping preserve a pinned thread', async (t) => {
  const { page, button } = await sidebar(t)
  const press = (key) => page.keyboard.press(key)
  const item = (name) => page.getByRole('menuitem', { name, exact: true })
  const options = button('Sidebar options')
  await button('Actions for Parent chat').focus()
  await press('Enter')
  await assertFocused(item('Pin'))
  await press('Enter')
  await button('Pinned').waitFor()

  await options.focus()
  await press('Enter')
  await press('End')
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
  assert.equal(await button('Parent chat').count(), 2)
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
  assert.deepEqual(await headers(), ['Notebook', 'Recurring tasks', 'Second project'])
  await page.locator('.line.group', { hasText: 'Second project' }).dragTo(page.locator('.line.group', { hasText: 'Notebook' }),
    { targetPosition: { x: 20, y: 2 } })
  await page.waitForFunction(() => document.querySelector('.line.group .name span')?.textContent === 'Second project')
  assert.deepEqual(await headers(), ['Second project', 'Notebook', 'Recurring tasks'])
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
