import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process, { env, platform } from 'node:process'
import { DatabaseSync } from 'node:sqlite'

/** A call to one Orca runtime method. Tests pass a fake in its place. */
export type Rpc = (method: string, params: object, options?: { timeout?: number }) => Promise<any>

/** Where desktop apps keep per-user data. */
export function appData(name: string) {
  const base = platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : platform === 'win32' ? env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    : env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(base, name)
}

/** Threadex's own data folder. The plugin was called Project Threads before 0.15. */
export function libraryFolder() {
  const folder = appData('Threadex'), before = appData('Orca Project Threads')
  if (!existsSync(folder) && existsSync(before)) renameSync(before, folder)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  return folder
}

/** The database of links, pins and preferences that the sidebar and the `threadex` command share. */
export function openLibrary(path = join(libraryFolder(), 'library.sqlite3')) {
  return new DatabaseSync(path, { timeout: 10000 })
}

/** JSON with keys sorted at every level, for Orca payload fingerprints. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().filter(k => (value as any)[k] !== undefined)
      .map(k => JSON.stringify(k) + ':' + canonical((value as any)[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}

/** An operation ID Orca accepts: starts with the timestamp, which opens its replay window. */
export const operationFor = (uuid = randomUUID(), now = Date.now()) => `${now}-${uuid.replace(/-/g, '')}`

/** Runs `action` in one write transaction. */
export function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

interface RuntimeMetadata { runtimeId: string; authToken: string; transports: { kind: string; endpoint: string }[] }

/** The socket and token Orca's own CLI uses, from `orca-runtime.json` in the Orca profile. */
function runtimeEndpoint() {
  const uid = process.getuid?.()
  if (platform === 'win32' || uid === undefined) throw new Error('Threadex reaches Orca through a local socket, which this system does not offer.')
  const profile = env.ORCA_USER_DATA_PATH || appData('orca')
  const metadata: RuntimeMetadata = JSON.parse(readFileSync(join(profile, 'orca-runtime.json'), 'utf8'))
  const endpoint = metadata.transports.find(t => t.kind === 'unix')?.endpoint
  if (!endpoint) throw new Error('Orca runtime socket is unavailable.')
  // Match the CLI's local socket ownership check, including relocated sockets.
  const parent = statSync(dirname(endpoint))
  if (parent.uid !== uid || parent.mode & 0o077 || !lstatSync(endpoint).isSocket()) throw new Error('Orca runtime socket is unavailable.')
  return { endpoint, metadata }
}

/** Authenticated call to Orca's local runtime, one request per connection, as Orca's CLI makes them. */
export const call: Rpc = (method, params, { timeout = 90000 } = {}) => new Promise((resolve, reject) => {
  let target: ReturnType<typeof runtimeEndpoint>
  try { target = runtimeEndpoint() } catch (error) { return reject(error) }
  const { endpoint, metadata } = target
  const id = randomUUID()
  const socket = connect(endpoint)
  // Replies can be tens of megabytes: keep the chunks and look for the newline only in the newest one.
  let chunks: Buffer[] = []
  let settled = false
  const finish = (error: Error | null, result?: unknown) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    socket.destroy()
    if (error) reject(error)
    else resolve(result)
  }
  const timer = setTimeout(() => finish(new Error('Orca did not answer in time.')), timeout)
  socket.on('connect', () => socket.write(JSON.stringify({ id, authToken: metadata.authToken, method, params }) + '\n'))
  socket.on('data', (chunk: Buffer) => {
    let end: number
    while (!settled && (end = chunk.indexOf(10)) >= 0) {
      const line = Buffer.concat([...chunks, chunk.subarray(0, end)]).toString('utf8')
      chunk = chunk.subarray(end + 1)
      chunks = []
      let frame: any
      try { frame = JSON.parse(line) } catch { return finish(new Error('Orca returned an unexpected runtime response.')) }
      if ('_keepalive' in frame) continue
      if (frame.id !== id || (frame._meta?.runtimeId ?? metadata.runtimeId) !== metadata.runtimeId) {
        return finish(new Error('Orca returned an unexpected runtime response.'))
      }
      if (!frame.ok) return finish(new Error(frame.error?.message || 'Orca could not complete this request.'))
      return finish(null, frame.result)
    }
    if (chunk.length) chunks.push(chunk)
  })
  socket.on('error', error => finish(error))
  socket.on('close', () => finish(new Error('Orca closed the runtime connection.')))
})
