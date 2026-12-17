// Browser tests for drag-and-drop nesting and unnesting in the Threadex sidebar.
const { after, before, test } = require('node:test')
const assert = require('node:assert/strict')
const { launchBrowser, origin, servePanel } = require('./sidebar-harness.cjs')

let browser
before(async () => { browser = await launchBrowser() })
after(async () => browser?.close())

async function setup(t) {
  const page = await browser.newPage({ viewport: { width: 333, height: 640 } })
  t.after(() => page.close())
  await servePanel(page)
  await page.addInitScript(() => {
    const base = { native: true, state: 'saved', agent: 'codex' }
    const groups = [
      {
        key: 'g1', name: 'Notebook', host: 'local', target: 'w1',
        workspaceNames: { w1: 'Main' }, workspaceParents: {},
        threads: [
          { ...base, key: 'a', nativeId: 'a', workspace: 'w1', title: 'Alpha chat', time: 30 },
          { ...base, key: 'b', nativeId: 'b', workspace: 'w1', title: 'Beta chat', time: 20 },
          { ...base, key: 'c', nativeId: 'c', workspace: 'w1', title: 'Gamma chat', time: 10 }
        ]
      },
      {
        key: 'g2', name: 'Other project', host: 'local', target: 'w2',
        workspaceNames: { w2: 'Main' }, workspaceParents: {},
        threads: [
          { ...base, key: 'x', nativeId: 'x', workspace: 'w2', title: 'Elsewhere chat', time: 5 }
        ]
      }
    ]
    const find = (k) => {
      for (const g of groups) {
        const t = g.threads.find(t => t.key === k)
        if (t) return { g, t }
      }
    }
    const prefs = {}
    window.nestCalls = []
    window.orca = {
      on() {},
      plugin: {
        on() {},
        async request(name, input) {
          if (name === 'threads.list') return { groups: structuredClone(groups), prefs: { ...prefs }, notices: [] }
          if (name === 'threads.active') return null
          if (name === 'threads.pref') { prefs[input.key] = input.value; return { notice: '' } }
          if (name === 'threads.nest') {
            window.nestCalls.push(input)
            const child = find(input.childKey)
            if (!child) return { notice: 'Refresh to locate this thread.' }
            if (input.parentKey === null) {
              if (!child.t.parentKey) return { notice: 'That thread is not nested under another thread.' }
              delete child.t.parentKey
              return { notice: '' }
            }
            const parent = find(input.parentKey)
            if (!parent) return { notice: 'Refresh to locate the target thread.' }
            if (child.t.key === parent.t.key) return { notice: 'A thread cannot be nested under itself.' }
            if (child.g.host !== 'local' || parent.g.host !== 'local' || child.t.workspace !== parent.t.workspace) {
              return { notice: 'Both threads must be in the same Orca workspace. Orca cannot move a chat between workspaces.' }
            }
            for (let up = parent.t.parentKey; up; up = find(up)?.t.parentKey) {
              if (up === child.t.key) return { notice: `"${child.t.title}" sits above "${parent.t.title}", so nesting it there would make a loop.` }
            }
            child.t.parentKey = parent.t.key
            return { notice: '' }
          }
          throw new Error('Unexpected request ' + name)
        }
      }
    }
  })
  await page.goto(origin + '/panel.html')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Alpha chat').waitFor()
  return { page, button }
}

/** Dispatches a dragstart -> dragover -> (optional assert) -> drop -> dragend sequence so drop-target classes can be inspected live. */
async function dnd(page, fromSel, toSel, { checkHover, drop = true } = {}) {
  const hoverClasses = await page.evaluate(({ fromSel, toSel, drop }) => {
    const from = document.querySelector(fromSel)
    const to = document.querySelector(toSel)
    if (!from || !to) throw new Error(`Missing element: from=${!!from} to=${!!to}`)
    const dt = new DataTransfer()
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
    const rect = to.getBoundingClientRect()
    to.dispatchEvent(new DragEvent('dragover', {
      bubbles: true, cancelable: true, dataTransfer: dt,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
    }))
    const classes = [...to.classList]
    if (drop) {
      to.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: dt,
        clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
      }))
    }
    from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }))
    return classes
  }, { fromSel, toSel, drop })
  if (checkHover) checkHover(hoverClasses)
}

test('drag onto a sibling thread nests it, drag onto project header or top level unnests it, and invalid drops show a notice', async (t) => {
  const { page, button } = await setup(t)
  const titleLeft = (name) => button(name).locator('span.title').evaluate(e => Math.round(e.getBoundingClientRect().left))
  const rowOf = (parent, key) => `.line[data-row='${JSON.stringify([parent, key])}']`

  // 1. Valid nest: drag Beta chat onto Alpha chat -> shows .drop-into (without .drop-invalid) and nests Beta 20px deeper.
  await dnd(page, rowOf('g1', 'b'), rowOf('g1', 'a'), {
    checkHover: (cls) => {
      assert.ok(cls.includes('drop-into'), 'valid thread target highlights with .drop-into: ' + cls)
      assert.ok(!cls.includes('drop-invalid'), 'valid target is not marked invalid: ' + cls)
    }
  })
  await button('Collapse Alpha chat').waitFor()
  assert.equal(await titleLeft('Beta chat') - await titleLeft('Alpha chat'), 20)
  assert.equal(await page.locator('#status').textContent(), '')

  // 2. Invalid loop drop: drag Alpha chat onto its own child Beta chat -> shows .drop-into + .drop-invalid and refuses with a notice.
  await dnd(page, rowOf('g1', 'a'), rowOf('a', 'b'), {
    checkHover: (cls) => {
      assert.ok(cls.includes('drop-into') && cls.includes('drop-invalid'), 'loop target marks invalid: ' + cls)
    }
  })
  await page.waitForFunction(() => /make a loop/.test(document.querySelector('#status').textContent))
  assert.equal(await titleLeft('Beta chat') - await titleLeft('Alpha chat'), 20)

  // 3. Invalid cross-workspace drop: drag Elsewhere chat onto Alpha chat -> shows .drop-invalid and refuses with a notice.
  await dnd(page, rowOf('g2', 'x'), rowOf('g1', 'a'), {
    checkHover: (cls) => {
      assert.ok(cls.includes('drop-into') && cls.includes('drop-invalid'), 'cross-workspace target marks invalid: ' + cls)
    }
  })
  await page.waitForFunction(() => /same Orca workspace/.test(document.querySelector('#status').textContent))

  // 4. Invalid project header drop: drag nested Beta chat onto Other project header -> marks invalid and refuses with a notice.
  await dnd(page, rowOf('a', 'b'), `.line.group[data-row="g2"]`, {
    checkHover: (cls) => {
      assert.ok(cls.includes('drop-unnest') && cls.includes('drop-invalid'), 'wrong project header marks invalid: ' + cls)
    }
  })
  await page.waitForFunction(() => /own project header/.test(document.querySelector('#status').textContent))

  // 5. Valid unnest onto its own project header (Notebook) -> shows .drop-unnest and moves Beta back to top level.
  await dnd(page, rowOf('a', 'b'), `.line.group[data-row="g1"]`, {
    checkHover: (cls) => {
      assert.ok(cls.includes('drop-unnest') && !cls.includes('drop-invalid'), 'own project header highlights with .drop-unnest: ' + cls)
    }
  })
  await button('Collapse Alpha chat').waitFor({ state: 'detached' })
  assert.equal(await titleLeft('Beta chat'), await titleLeft('Alpha chat'))
  assert.equal(await page.locator('#status').textContent(), '')

  // 6. Nest again and unnest by dropping onto the top-level Projects header (and also works on <main>).
  await dnd(page, rowOf('g1', 'c'), rowOf('g1', 'a'))
  await button('Collapse Alpha chat').waitFor()
  assert.equal(await titleLeft('Gamma chat') - await titleLeft('Alpha chat'), 20)

  await dnd(page, rowOf('a', 'c'), `.line.section-head[data-row="projects"]`, {
    checkHover: (cls) => {
      assert.ok(cls.includes('drop-unnest') && !cls.includes('drop-invalid'), 'top-level Projects header highlights with .drop-unnest: ' + cls)
    }
  })
  await button('Collapse Alpha chat').waitFor({ state: 'detached' })
  assert.equal(await titleLeft('Gamma chat'), await titleLeft('Alpha chat'))

  // 7. Nest again and unnest by dropping onto empty space in <main>.
  await dnd(page, rowOf('g1', 'c'), rowOf('g1', 'a'))
  await button('Collapse Alpha chat').waitFor()
  await dnd(page, rowOf('a', 'c'), 'main', {
    checkHover: (cls) => {
      assert.ok(cls.includes('drop-unnest'), 'top-level main highlights with .drop-unnest: ' + cls)
    }
  })
  await button('Collapse Alpha chat').waitFor({ state: 'detached' })
  assert.equal(await titleLeft('Gamma chat'), await titleLeft('Alpha chat'))
})
