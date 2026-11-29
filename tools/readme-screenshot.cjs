// Renders the panel with made-up projects and threads for the README screenshot (docs/screenshot.png).
// Agent icons come from the installed Orca, as in the real panel. Run:
//   node --no-warnings tools/readme-screenshot.cjs
// with typescript and playwright-core resolvable (NODE_PATH) and a local Chrome (CHROME_PATH).
const fs = require('node:fs/promises')
const path = require('node:path')
const ts = require('typescript')
const { chromium } = require('playwright-core')

const src = path.resolve(__dirname, '../src')
const out = path.resolve(__dirname, '../docs/screenshot.png')
const origin = 'http://threadex.test'
const ORCA_ASSETS = '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets'

// Orca's built-in dark theme (src/renderer/src/assets/main.css).
const theme = {
  '--orca-background': '#0a0a0a', '--orca-foreground': '#f0f0f0', '--orca-popover': '#171717',
  '--orca-primary': '#e5e5e5', '--orca-muted-foreground': '#acacac', '--orca-accent': '#404040',
  '--orca-border': 'rgb(255 255 255 / 0.07)', '--orca-ring': '#737373'
}

const now = Date.now(), min = 60000, hour = 60 * min, day = 24 * hour
let n = 0
const t = (title, agent, ago, extra = {}) => {
  const key = 'demo-' + ++n
  return { key, historyKey: key, title, agent, state: 'saved', time: now - ago, native: true, nativeId: key, ...extra }
}
const project = (name, threads) => {
  const target = 'w-' + name
  return { key: 'g-' + name, name, host: 'local', target, workspaceNames: {}, workspaceParents: {},
    threads: threads.map(x => ({ ...x, workspace: target })) }
}

const launch = t('Ship the new onboarding flow', 'claude', 2 * min, { state: 'working' })
const groups = [
  project('acme-storefront', [
    launch,
    t('Review onboarding copy', 'codex', 9 * min, { parentKey: launch.key, state: 'done', outcome: 'success' }),
    t('Fix signup end-to-end tests', 'claude', 4 * min, { parentKey: launch.key, state: 'working' }),
    t('Add Apple Pay to checkout', 'codex', 25 * min, { state: 'waiting' }),
    t('Speed up product search', 'claude', 3 * hour),
    t('Investigate flaky cart test', 'opencode', 1 * day),
    t('Move product images to the CDN', 'antigravity', 3 * day)
  ]),
  project('northwind-api', [
    t('Rate limiting for the public API', 'claude', 50 * min),
    t('Plan the Postgres 17 upgrade', 'codex', 2 * day),
    t('Weekly dependency updates', 'codex', 6 * hour, { schedule: 'attached' })
  ]),
  project('design-system', [
    t('Dark mode colour tokens', 'codex', 5 * hour),
    t('Accessibility audit of buttons', 'claude', 2 * day)
  ]),
  project('research-notes', [
    t('Compare vector database benchmarks', 'grok', 4 * day)
  ])
]
const all = groups.flatMap(g => g.threads)
const pick = title => all.find(x => x.title === title)
const prefs = {
  sections: JSON.stringify([{ id: 'clients', name: 'Client work' }]),
  'section:g-acme-storefront': 'clients',
  'section:g-northwind-api': 'clients',
  ['pin:' + pick('Compare vector database benchmarks').key]: true,
  ['pin:' + pick('Weekly dependency updates').key]: true,
  ['unread:' + pick('Rate limiting for the public API').key]: true
}

;(async () => {
  const { orcaAssets } = await import(path.join(src, 'orca-assets.ts'))
  const { chatAdopters, ...marks } = orcaAssets(ORCA_ASSETS)
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true
  })
  const page = await browser.newPage({ viewport: { width: 340, height: 650 }, deviceScaleFactor: 2, colorScheme: 'dark' })
  await page.route(origin + '/**', async route => {
    const name = path.basename(new URL(route.request().url()).pathname)
    if (name === 'favicon.ico') return route.fulfill({ status: 404 })
    if (name.endsWith('.html') || name.endsWith('.css')) return route.fulfill({ path: path.join(src, name) })
    const source = await fs.readFile(path.join(src, name.replace(/\.ts$/, '') + '.ts'), 'utf8')
    const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    await route.fulfill({ contentType: 'text/javascript', body: outputText })
  })
  await page.addInitScript(({ theme, groups, prefs, marks }) => {
    window.orca = { on() {}, plugin: { on() {}, async request(name) {
      if (name === 'threads.list') return { groups, prefs, notices: [] }
      if (name === 'threads.assets') return marks
      return {}
    } } }
    const paint = () => { for (const [k, v] of Object.entries(theme)) document.documentElement.style.setProperty(k, v) }
    if (document.documentElement) paint(); else document.addEventListener('readystatechange', paint, { once: true })
  }, { theme, groups, prefs, marks })
  page.on('console', m => m.type() === 'error' && console.error(m.text()))
  page.on('pageerror', e => console.error(e.message))
  await page.goto(origin + '/panel.html')
  await page.getByRole('button', { name: 'Ship the new onboarding flow', exact: true }).first().waitFor({ timeout: 8000 }).catch(async e => { await page.screenshot({ path: out }); throw e })
  await page.mouse.move(0, 0)
  await fs.mkdir(path.dirname(out), { recursive: true })
  await page.screenshot({ path: out })
  await browser.close()
  console.log('Saved ' + out)
})()
