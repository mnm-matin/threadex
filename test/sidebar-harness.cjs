// Shared Playwright + TypeScript harness for Threadex sidebar browser tests.
const fs = require('node:fs/promises')
const path = require('node:path')
const ts = require('typescript')
const { chromium } = require('playwright-core')
const { executablePath } = require('./browser-path.cjs')

const src = path.resolve(__dirname, '../src')
const origin = 'http://project-threads.test'
const compiled = new Map()

async function transpile(name) {
  const file = path.join(src, name.replace(/\.ts$/, '') + '.ts')
  let body = compiled.get(file)
  if (!body) {
    const source = await fs.readFile(file, 'utf8')
    body = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
    }).outputText
    compiled.set(file, body)
  }
  return body
}

const launchBrowser = () => chromium.launch({ executablePath, headless: true })

async function servePanel(page) {
  await page.route(origin + '/**', async (route) => {
    const name = path.basename(new URL(route.request().url()).pathname) || 'panel.html'
    if (name === 'favicon.ico') return route.fulfill({ status: 404 })
    if (name.endsWith('.html') || name.endsWith('.css')) return route.fulfill({ path: path.join(src, name) })
    try {
      await route.fulfill({ contentType: 'text/javascript', body: await transpile(name) })
    } catch {
      await route.fulfill({ status: 404 })
    }
  })
}

module.exports = { launchBrowser, origin, servePanel }
