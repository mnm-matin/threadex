// The browser the panel tests drive: CHROME_PATH, else Playwright's chrome-headless-shell, which opens no
// windows. Full Google Chrome in headless mode still creates real (offscreen) windows that macOS reports.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function headlessShell() {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
  let builds = []
  try { builds = fs.readdirSync(cache).filter(name => name.startsWith('chromium_headless_shell-')) } catch { return undefined }
  builds.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  for (const build of builds) {
    for (const dir of ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac-x64', 'chrome-headless-shell-linux64']) {
      const file = path.join(cache, build, dir, 'chrome-headless-shell')
      if (fs.existsSync(file)) return file
    }
  }
  return undefined
}

const executablePath = process.env.CHROME_PATH || headlessShell()
if (!executablePath) throw new Error('No chrome-headless-shell found: run `npx playwright install chromium-headless-shell` or set CHROME_PATH.')
module.exports = { executablePath }
