import { watchFile, unwatchFile } from 'node:fs'
import { join } from 'node:path'
import { appData, companion } from './cli'
import type { ChatRef } from './model'

export type Prefs = Record<string, string | boolean>
export interface Link { parent: ChatRef; child: ChatRef; created: number; phase?: 'suggested' | 'starting' }
export interface Library { links: Link[]; pinned?: ChatRef[]; prefs: Prefs }

function call<T>(args: string[]): Promise<T> {
  return companion('orca-child-thread', args, 'Project Threads could not read its library.')
}
/** Links, pins and preferences, kept in a database shared with the `orca-child-thread` command agents run. */
export const library = {
  read: () => call<Library>(['state']),
  set: (key: string, value: string | boolean, record?: ChatRef) => call(['set', key, JSON.stringify(value), ...(record ? ['--record', JSON.stringify(record)] : [])]),
  child: (parent: ChatRef, title: string, prompt?: string) => call<{ notice: string }>(['new', '--title', title,
    '--parent-record', JSON.stringify(parent), ...(prompt ? ['--prompt', prompt] : [])]),
  task: (action: 'start' | 'dismiss' | 'brief', id: string) => call<{ notice?: string; brief?: string }>([action, id]),
  watch(changed: () => void) {
    const path = join(appData('Orca Project Threads'), 'library.sqlite3')
    watchFile(path, { persistent: false, interval: 1800 }, changed)
    return () => unwatchFile(path, changed)
  }
}
