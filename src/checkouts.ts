import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { promisify } from 'node:util'

/** Git's registered paths for a linked checkout. A detached checkout has no branch. */
export interface LinkedCheckout { root: string; main: string; branch?: string }

const git = promisify(execFile)

async function registeredCheckout(root: string): Promise<LinkedCheckout | undefined> {
  try {
    // The porcelain format puts the main checkout first. -z preserves newlines and spaces in paths.
    const { stdout } = await git('git', ['--no-optional-locks', '-C', root, 'worktree', 'list', '--porcelain', '-z'],
      { timeout: 3000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' })
    const [first, ...others] = stdout.split('\0\0').map(block => block.split('\0'))
    if (!first[0].startsWith('worktree ') || first.includes('bare')) return
    const main = normalize(first[0].slice('worktree '.length))
    for (const fields of others) {
      if (!fields[0].startsWith('worktree ') || normalize(fields[0].slice('worktree '.length)) !== root) continue
      const branch = fields.find(f => f.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length)
      return { root, main, ...(branch ? { branch } : {}) }
    }
  } catch { /* Missing Git or stale checkout metadata leaves the thread in its recorded folder. */ }
}

/** Resolve local session folders against Git, once per distinct ancestor per refresh. */
export async function linkedCheckouts(paths: Iterable<string>): Promise<Map<string, LinkedCheckout>> {
  const found = new Map<string, LinkedCheckout>()
  const visited = new Map<string, Promise<LinkedCheckout | undefined>>()
  function lookup(folder: string): Promise<LinkedCheckout | undefined> {
    let result = visited.get(folder)
    if (!result) {
      result = inspect(folder)
      visited.set(folder, result)
    }
    return result
  }
  async function inspect(folder: string): Promise<LinkedCheckout | undefined> {
    try {
      const marker = await lstat(join(folder, '.git'))
      // A regular main checkout (including one nested in another worktree) is a boundary.
      if (marker.isFile()) return registeredCheckout(folder)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && dirname(folder) !== folder) return lookup(dirname(folder))
    }
  }
  const todo = [...new Set(paths)].filter(isAbsolute)
  let next = 0
  async function scan() {
    while (next < todo.length) {
      const path = todo[next++]
      const canonical = await realpath(path).catch(() => undefined)
      const checkout = canonical && await lookup(canonical)
      if (checkout) found.set(path, checkout)
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, todo.length) }, scan))
  return found
}
