import type { Group, Snapshot } from './model'

export interface Page extends Snapshot { next?: { revision: number; index: number } }

// The panel bridge allows 1 MiB per response. Keep source identifiers in the worker.
export function catalogPages(snapshot: Snapshot, revision: number): Page[] {
  const pages: Page[] = [{ groups: [], notices: snapshot.notices, prefs: snapshot.prefs }]
  let size = 0
  function append(group: Group) {
    const bytes = Buffer.byteLength(JSON.stringify(group))
    if (size && size + bytes > 384 * 1024) {
      pages[pages.length - 1].next = { revision, index: pages.length }
      pages.push({ groups: [], notices: [] })
      size = 0
    }
    pages[pages.length - 1].groups.push(group)
    size += bytes
  }
  for (const group of snapshot.groups) {
    for (let i = 0; i < Math.max(group.threads.length, 1); i += 64) {
      const threads = group.threads.slice(i, i + 64).map(({ historyId, historyIds, ...thread }) => thread)
      append({ ...group, threads })
    }
  }
  return pages
}

export function mergeGroups(target: Map<string, Group>, groups: Group[]) {
  for (const group of groups) {
    const previous = target.get(group.key)
    if (previous) previous.threads.push(...group.threads)
    else target.set(group.key, { ...group, threads: [...group.threads] })
  }
}
