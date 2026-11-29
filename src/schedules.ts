import { statSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { env } from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { call, type Rpc } from './runtime'
import type { Schedule } from './model'

/** Thread identities for scheduled tasks, read without loading Codex prompts or run output. */
export type Marks = Record<string, Schedule>

// An attached chat also records its own runs, so the schedule state outranks a run mark.
export const RANK: Record<Schedule, number> = { run: 0, paused: 1, attached: 2 }

function mark(marks: Marks, session: unknown, value: Schedule) {
  if (typeof session === 'string' && session && RANK[value] > (session in marks ? RANK[marks[session]] : -1)) marks[session] = value
}

export const codexHome = () => resolve((env.CODEX_HOME || join(homedir(), '.codex')).replace(/^~(?=$|\/)/, homedir()))

/** Codex desktop's heartbeat automations and their runs, from its database opened read-only. */
export function codexMarks(database: string): Marks {
  const marks: Marks = {}
  if (!statSync(database, { throwIfNoEntry: false })?.isFile()) return marks
  const db = new DatabaseSync(database, { readOnly: true, timeout: 1000 })
  try {
    const columns = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name))
    const automations = columns('automations')
    if (['kind', 'target_thread_id', 'status'].every(c => automations.has(c))) {
      for (const row of db.prepare("SELECT target_thread_id, status FROM automations WHERE kind='heartbeat' AND target_thread_id IS NOT NULL").all() as any[]) {
        if (row.status === 'ACTIVE' || row.status === 'PAUSED') mark(marks, row.target_thread_id, row.status === 'ACTIVE' ? 'attached' : 'paused')
      }
    }
    if (columns('automation_runs').has('thread_id')) {
      for (const row of db.prepare('SELECT thread_id FROM automation_runs').all() as any[]) mark(marks, row.thread_id, 'run')
    }
  } finally {
    db.close()
  }
  return marks
}

/** Orca's own automations that run in a chat, and the chats its runs used. */
export async function orcaMarks(rpc: Rpc): Promise<Marks> {
  const marks: Marks = {}
  for (const item of (await rpc('automation.list', {})).automations) {
    const target = item.bot || {}
    if (!item.once && target.runsIn === 'chat') mark(marks, target.chat?.sessionId, item.enabled ? 'attached' : 'paused')
  }
  const page: { preview: boolean; limit: number; cursor?: string } = { preview: true, limit: 100 }
  for (;;) {
    const result = await rpc('automation.runs', page)
    for (const run of result.runs) mark(marks, run.chatSessionId, 'run')
    const cursor = result.nextCursor
    if (!cursor || cursor === page.cursor) break
    page.cursor = cursor
  }
  return marks
}

export async function readMarks(rpc: Rpc = call): Promise<{ codex: Marks; native: Marks }> {
  let codex: Marks = {}
  try { codex = codexMarks(join(realpathSync(codexHome()), 'sqlite', 'codex.db')) } catch { /* optional */ }
  // Optional schedule lookups share a small budget so a slow scheduler cannot hide chat history.
  const deadline = Date.now() + 5000
  const page: Rpc = (method, params) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return Promise.reject(new Error('Schedule lookup timed out'))
    return rpc(method, params, { timeout: remaining })
  }
  const native = await orcaMarks(page).catch((): Marks => ({}))
  return { codex, native }
}
