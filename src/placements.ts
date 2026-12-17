import type { LinkedCheckout } from './checkouts'
import type { Checkout, Group, History, Thread, Workspace } from './model'

const identity = (host: string, path: string) => JSON.stringify([host, path])
const within = (path: string, root: string) => path === root || path.startsWith(root.endsWith('/') ? root : root + '/')

/** Keep the conversation's project separate from the checkout where Orca must open it. */
export function placeCheckouts(groups: Map<string, Group>, workspaces: Workspace[], local: ReadonlyMap<string, LinkedCheckout>,
  records: Map<Thread, History>, makeGroup: (host: string, path: string) => Group) {
  const projects = new Map<string, Group>()
  for (const g of groups.values()) if (g.path) projects.set(identity(g.host, g.path), g)
  const registered = new Set(workspaces.map(w => identity(w.hostId || 'local', w.projectId || '')))
  const byWorkspace = new Map<string, Workspace>()
  const atRoot = new Map<string, Workspace>()
  const known = new Map<string, { host: string; checkout: Checkout; main: string }>()
  for (const w of workspaces) {
    const host = w.hostId || 'local'
    byWorkspace.set(identity(host, w.id), w)
    const address = identity(host, w.path)
    if (!atRoot.has(address)) atRoot.set(address, w)
    const project = groups.get(identity(host, w.projectId || ''))
    if (project?.target === w.id) atRoot.set(address, w)
    if (!project?.path || w.kind !== 'worktree' || w.path === project.path) continue
    const checkout = { root: w.path, ...(w.branch ? { branch: w.branch } : {}) }
    known.set(address, { host, checkout, main: project.path })
    project.checkoutWorkspaces ??= {}
    project.checkoutWorkspaces[w.id] = checkout
  }
  const tracked = [...known.values()].sort((a, b) => b.checkout.root.length - a.checkout.root.length)
  for (const { main, root, branch } of local.values()) {
    const address = identity('local', root)
    const checkout = { root, ...(branch ? { branch } : {}) }
    known.set(address, { host: 'local', checkout, main })
    const explicit = projects.get(address)
    if (explicit && registered.has(explicit.key)) explicit.checkout = checkout
  }
  const mains = [...new Set([...local.values()].map(c => c.main))].sort((a, b) => b.length - a.length)
  // Move each original row exactly once, including children created from the live feed.
  const entries = [...groups.values()].map(g => ({ g, rows: g.threads.splice(0) }))
  for (const { g, rows } of entries) for (const t of rows) {
    const h = records.get(t)
    const owner = byWorkspace.get(identity(g.host, t.workspace))
    const path = h?.startCwd || h?.cwd || t.folder || owner?.path || ''
    const git = g.host === 'local' ? local.get(path) : undefined
    const origin = git ? known.get(identity('local', git.root)) : tracked.find(c => c.host === g.host && within(path, c.checkout.root))
    const savedCheckout = h?.codexCheckout && h.codexRoot && g.host === 'local' ? { root: h.codexCheckout } : undefined
    let root = origin?.main || (savedCheckout ? h?.codexRoot : undefined)
    // An explicitly filed Codex project can be inside an umbrella Orca folder. Keep its main
    // and linked threads together. Other agents using the same proven main root follow them.
    if (!root && g.host === 'local') root = mains.find(main => within(path, main))
    if (h?.codexRoot && g.host === 'local' && (within(path, h.codexRoot) || root === h.codexRoot)) root = h.codexRoot
    // A narrower, explicitly registered project still owns its main checkout.
    if (root && g.path && registered.has(g.key) && within(path, g.path)) {
      if (origin && g.path === origin.checkout.root && h?.codexRoot !== origin.main) root = g.path
      else if (!origin && !savedCheckout && within(g.path, root)) root = g.path
    }
    let dest = g
    if (root) {
      const address = identity(g.host, root)
      dest = projects.get(address) || makeGroup(g.host, root)
      if (!groups.has(dest.key)) groups.set(dest.key, dest)
      projects.set(address, dest)
      const checkout = origin?.checkout || savedCheckout
      if (checkout) t.checkout = checkout
      const openRoot = checkout?.root || root
      if (!t.nativeId && t.session && owner?.path !== openRoot) {
        const workspace = atRoot.get(identity(g.host, openRoot))
        if (workspace) t.workspace = workspace.id
        else t.openFolder = openRoot
      }
    }
    dest.threads.push(t)
  }
  // Derived history folders have no independent meaning once every thread is filed.
  for (const { g, rows } of entries) if (rows.length && !g.threads.length && !g.target &&
      !Object.keys(g.workspaceNames).length && g.path && g.key === makeGroup(g.host, g.path).key) groups.delete(g.key)
}
