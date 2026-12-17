import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { env, execPath, platform } from 'node:process'
import { project } from './history'
import type { History, LiveWorkspace, Project, Workspace } from './model'

interface Host { id: string; kind: 'local' | 'ssh' | 'environment'; name: string; machineName?: string }
type Cli = <T>(args: string[]) => Promise<T>
type Routed = (environmentId: string, method: string, params: object) => Promise<any>
type Inventory = { projects: Project[]; workspaces: Workspace[]; live: LiveWorkspace[] }
export interface RemoteSnapshot extends Inventory { hostNames: Record<string, string>; sessions: History[]
  /** Hosts whose last refresh failed; their rows are the last loaded ones. */
  offline: string[] }

const timeout = 20_000
const refreshInterval = 60_000

/** Orca ships its own authenticated, encrypted paired-server client alongside its CLI. Use the same CLI
 * bootstrap and the exact saved environment id. Threadex never handles an endpoint, key or pairing code. */
const pairedCall: Routed = async (id, method, params) => {
  const resources = platform === 'darwin' ? execPath.split('.app/Contents/')[0] + '.app/Contents/Resources'
    : join(dirname(execPath), 'resources')
  const require = createRequire(join(resources, 'app.asar.unpacked', 'out', 'cli', 'index.js'))
  const store = require('../shared/remote-runtime/host-store/runtime-environment-store-execution.js')
  if (!store.environmentStoreRunsInline()) store.useInlineEnvironmentStoreForCli()
  const { RuntimeClient } = require('./runtime/client.js')
  const client = new RuntimeClient(env.ORCA_USER_DATA_PATH, timeout, null, id)
  return (await client.call(method, params, { timeoutMs: timeout })).result
}

function hostKey(host: Host) {
  return host.kind === 'local' ? 'local' : (host.kind === 'environment' ? 'runtime:' : 'ssh:') + host.id
}

/** Only import workspaces owned by the addressed server. A server may also list SSH workspaces it
 * manages; those SSH ids belong to its own catalog. A source must never supply another host's identity. */
async function inventory(id: string, call: Routed): Promise<Inventory> {
  const hostId = 'runtime:' + id
  const [repos, work] = await Promise.all([call(id, 'repo.list', {}), call(id, 'worktree.ps', { limit: 1000 })])
  const owns = (owner?: string) => !owner || owner === 'local' || owner === hostId
  const projects: Project[] = repos.repos.filter((r: any) => !r.connectionId && owns(r.executionHostId) && r.id && r.path)
    .map((r: any) => ({ id: r.id, name: r.displayName || r.path, path: r.path, hostId, hidden: typeof r.hiddenAt === 'number' }))
  const projectIds = new Set(projects.map(p => p.id))
  const workspaces: Workspace[] = [], live: LiveWorkspace[] = []
  for (const w of work.worktrees) {
    if (!owns(w.hostId) || !w.worktreeId || !w.path) continue
    // Orca's folder workspaces have no repository row. Give each its own folder group.
    const projectId = w.repoId || w.worktreeId
    if (!projectIds.has(projectId)) {
      if (w.workspaceKind !== 'folder-workspace') continue
      projects.push({ id: projectId, name: w.displayName || w.repo || w.path, path: w.path, hostId })
      projectIds.add(projectId)
    }
    workspaces.push({ id: w.worktreeId, projectId, path: w.path, hostId, name: w.displayName,
      branch: w.branch?.replace(/^refs\/heads\//, '') || null, kind: w.workspaceKind === 'folder-workspace' ? 'folder' : 'worktree' })
    live.push({ repoId: projectId, worktreeId: w.worktreeId, hostId, path: w.path, displayName: w.displayName,
      parentWorktreeId: w.parentWorktreeId, isMainWorktree: !!w.isMainWorktree, agents: w.agents || [], address: { worktree: w.worktreeId } })
  }
  return { projects, workspaces, live }
}

async function history(id: string, force: boolean, call: Routed) {
  const host = 'runtime:' + id
  const listing = await call(id, 'aiVault.listSessions', { unlimited: true, includeAntigravityIdeSessions: true, force, executionHostId: host })
  // Match Sessions & History's retagRuntimeSession, including old servers that stamp replies "local".
  const rows = listing.sessions.map((r: any) => ({ ...r, executionHostId: host, id: `${host}:${r.agent}:${r.sessionId}:${r.filePath}` }))
  if (!rows.length && listing.issues?.length) throw new Error('Remote history unavailable')
  return project({ ...listing, sessions: rows })
}

interface HostData { inventory?: Inventory; sessions?: History[]; stale?: boolean }
interface Server { stamp: string | number; last: number; loading: boolean; data: HostData }

/** Returns the current snapshot immediately. Each server refreshes in the background. Disabling full
 * history, removing/re-pairing a host or disposing the worker fences out that scan's late results. */
export function createRemoteSource(cli: Cli, call: Routed = pairedCall, changed = () => {}) {
  let names: Record<string, string> = {}, full = false, disposed = false
  let revision = 0, checked = -Infinity, directoryLoading: number | undefined
  const servers = new Map<string, Server>()
  async function refreshHost(id: string, server: Server, force: boolean) {
    const owner = revision
    server.loading = true
    server.last = Date.now()
    const [work, rows] = await Promise.allSettled([inventory(id, call), history(id, force, call)])
    if (disposed || owner !== revision || servers.get(id) !== server) return
    server.loading = false
    const prior = server.data
    let sessions = prior.sessions
    if (rows.status === 'fulfilled') {
      sessions = rows.value.sessions
      if (rows.value.partial && prior.sessions?.length) {
        const found = new Set(sessions.map(s => s.historyId))
        sessions = sessions.concat(prior.sessions.filter(s => !found.has(s.historyId)))
      }
    }
    server.data = {
      inventory: work.status === 'fulfilled' ? work.value : prior.inventory,
      sessions,
      stale: !!((work.status === 'rejected' && prior.inventory) || (rows.status === 'rejected' && prior.sessions) ||
        (rows.status === 'fulfilled' && rows.value.partial && prior.sessions?.length))
    }
    if (work.status === 'fulfilled' || rows.status === 'fulfilled' || prior.stale !== server.data.stale) changed()
  }
  async function discover(force: boolean) {
    const generation = revision
    directoryLoading = generation
    checked = Date.now()
    try {
      const [catalog, pairings] = await Promise.all([cli<{ hosts: Host[] }>(['host', 'list']),
        full ? cli<{ environments: { id: string; pairingRevision?: number; createdAt?: number }[] }>(['environment', 'list']) : undefined])
      if (disposed || generation !== revision || !Array.isArray(catalog?.hosts)) return
      const next = Object.fromEntries(catalog.hosts.filter(h => h.id && h.name).map(h => [hostKey(h), h.name]))
      const different = JSON.stringify(next) !== JSON.stringify(names)
      names = next
      if (!full || !pairings || !Array.isArray(pairings.environments)) {
        if (different) changed()
        return
      }
      const known = new Set<string>()
      const pending: (() => Promise<void>)[] = []
      let removed = false
      for (const pairing of pairings.environments) {
        const id = pairing.id
        if (!Object.hasOwn(names, 'runtime:' + id)) continue
        known.add(id)
        const stamp = pairing.pairingRevision ?? pairing.createdAt ?? id
        let server = servers.get(id)
        if (server?.stamp !== stamp) {
          if (server) removed = true
          server = { stamp, last: -Infinity, loading: false, data: {} }
          servers.set(id, server)
        }
        if (!server.loading && (force || Date.now() - server.last >= refreshInterval)) {
          const entry = server
          pending.push(() => refreshHost(id, entry, force))
        }
      }
      for (const id of servers.keys()) if (!known.has(id)) { servers.delete(id); removed = true }
      if (different || removed) changed()
      // Limit simultaneous remote scans even on installations with many paired computers.
      const drain = async () => {
        while (!disposed && generation === revision && pending.length) await pending.shift()!()
      }
      await Promise.all(Array.from({ length: Math.min(3, pending.length) }, drain))
    } catch { /* The last known catalog is still useful if Orca is unavailable. */ }
    finally { if (directoryLoading === generation) directoryLoading = undefined }
  }
  const read = async (fullHistory: boolean, force = false): Promise<RemoteSnapshot> => {
    if (fullHistory !== full) {
      full = fullHistory
      revision++
      checked = -Infinity
      servers.clear()
    }
    if (!disposed && directoryLoading !== revision && (force || Date.now() - checked >= refreshInterval)) void discover(force)
    const snapshot: RemoteSnapshot = { hostNames: names, projects: [], workspaces: [], live: [], sessions: [], offline: [] }
    if (full) for (const [id, { data }] of servers) {
      if (data.inventory) {
        snapshot.projects.push(...data.inventory.projects)
        snapshot.workspaces.push(...data.inventory.workspaces)
        snapshot.live.push(...data.inventory.live)
      }
      if (data.sessions) snapshot.sessions = snapshot.sessions.concat(data.sessions)
      if (data.stale) snapshot.offline.push('runtime:' + id)
    }
    return snapshot
  }
  return Object.assign(read, { dispose() { disposed = true; revision++; servers.clear() } })
}
