import { readdirSync, readFileSync, statSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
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

/** Claude config homes whose `sessions/<pid>.json` files name the running Claude processes: the default home,
 * `CLAUDE_CONFIG_DIR`, Orca's per-account profiles, and the homes the listed transcripts live in. */
export function claudeHomes(transcripts: string[] = []): string[] {
  const homes = new Set([join(homedir(), '.claude')])
  if (env.CLAUDE_CONFIG_DIR) homes.add(resolve(env.CLAUDE_CONFIG_DIR))
  const profiles = join(homedir(), 'Library', 'Application Support', 'orca', 'claude-profiles')
  try { for (const name of readdirSync(profiles)) homes.add(join(profiles, name, 'home')) } catch { /* no Orca profiles */ }
  for (const path of transcripts) if (/[\\/]projects[\\/][^\\/]+[\\/][^\\/]+\.jsonl$/.test(path)) homes.add(dirname(dirname(dirname(path))))
  return [...homes]
}

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch (error: any) { return error?.code === 'EPERM' }
}

/** Running Claude processes by session ID, with when each started, from `<home>/sessions/<pid>.json`. */
export function liveClaudeSessions(homes: string[], isAlive: (pid: number) => boolean = alive): Map<string, number> {
  const live = new Map<string, number>()
  for (const home of homes) {
    let names: string[] = []
    try { names = readdirSync(join(home, 'sessions')) } catch { continue }
    for (const name of names) {
      if (!/^\d+\.json$/.test(name)) continue
      try {
        const info = JSON.parse(readFileSync(join(home, 'sessions', name), 'utf8'))
        if (typeof info.sessionId !== 'string' || !Number.isInteger(info.pid) || !isAlive(info.pid)) continue
        live.set(info.sessionId, Math.max(live.get(info.sessionId) ?? 0, Number(info.startedAt) || 0))
      } catch { /* written now: read on a later refresh */ }
    }
  }
  return live
}

export interface CronJob { id: string; recurring: boolean; nextFireAt: number; expiresAt: number }

/** The CronCreate jobs a Claude transcript records since `since` and does not remove with CronDelete. */
export function claudeCronJobs(transcript: string, since = 0): CronJob[] {
  const jobs = new Map<string, CronJob>()
  const deletes = new Map<string, string>()
  for (const line of transcript.split('\n')) {
    // Only CronCreate and CronDelete calls and their results are worth parsing.
    if (!line.includes('"Cron') && !line.includes('"humanSchedule"') && ![...deletes.keys()].some(use => line.includes(use))) continue
    let entry: any
    try { entry = JSON.parse(line) } catch { continue }
    const content = entry?.message?.content
    if (!Array.isArray(content)) continue
    const at = Date.parse(entry.timestamp) || 0
    for (const block of content) {
      if (block?.type === 'tool_use' && block.name === 'CronDelete' && typeof block.input?.id === 'string') deletes.set(block.id, block.input.id)
      if (block?.type !== 'tool_result' || block.is_error) continue
      const job = entry.toolUseResult
      const deleted = deletes.get(block.tool_use_id)
      if (deleted) jobs.delete(deleted)
      else if (at >= since && job && typeof job.id === 'string' && typeof job.humanSchedule === 'string') {
        const age = Number(job.maxAgeMs)
        jobs.set(job.id, { id: job.id, recurring: job.recurring !== false, nextFireAt: Number(job.nextFireAt) || Infinity, expiresAt: age > 0 ? at + age : Infinity })
      }
    }
  }
  return [...jobs.values()]
}

/** Whether a job still stands: before its age limit and, for a one-shot job, before it fires. */
export const standing = (job: CronJob, now = Date.now()) => job.expiresAt > now && (job.recurring || job.nextFireAt > now)

const cronScans = new Map<string, { stamp: string; jobs: CronJob[] }>()

/** Claude sessions with a CronCreate job standing in their running process. Session-only jobs live in the
 * Claude process's memory, so a session counts only while its process runs, and only for jobs created since
 * that process started. */
export function claudeMarks(rows: { sessionId: string; filePath?: string | null }[], homes = claudeHomes(rows.flatMap(r => r.filePath ? [r.filePath] : [])),
  now = Date.now(), isAlive?: (pid: number) => boolean): Marks {
  const marks: Marks = {}
  const live = liveClaudeSessions(homes, isAlive)
  for (const row of rows) {
    const started = live.get(row.sessionId)
    if (started === undefined || !row.filePath) continue
    try {
      const stat = statSync(row.filePath)
      const stamp = `${stat.size}:${stat.mtimeMs}:${started}`
      let scan = cronScans.get(row.filePath)
      if (scan?.stamp !== stamp) {
        const text = readFileSync(row.filePath, 'utf8')
        scan = { stamp, jobs: text.includes('"CronCreate"') ? claudeCronJobs(text, started) : [] }
        cronScans.set(row.filePath, scan)
      }
      if (scan.jobs.some(job => standing(job, now))) mark(marks, row.sessionId, 'attached')
    } catch { /* unreadable now */ }
  }
  return marks
}
