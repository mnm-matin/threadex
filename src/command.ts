// The `threadex` command agents run (companion/threadex-cli starts it). The worker also uses the same library
// functions in process. Keep the commands, options and output as they are: skills and agents depend on them.
import { argv, env, exit, stderr, stdout } from 'node:process'
import { parseArgs, type ParseArgsConfig } from 'node:util'
import { brief, dismissChild, live, newChild, readState, setPref, startChild, withLibrary } from './library'
import { listLinked, sendPeer } from './relay'

const CHOICES = '{new,suggest,start,dismiss,brief,send,list}'
const USAGE = `usage: threadex [-h] ${CHOICES} ...

Start subthreads (native chats linked under a parent chat) and share their metadata with Threadex.
A subthread reports back to the chat that started it each time it ends a turn.

commands:
  new        Start a subthread under this chat
  suggest    Suggest a subthread for the user to start
  start ID   Start a suggested task
  dismiss ID Dismiss a suggested task
  brief ID   Print a suggested task's brief
  send ID    Send a message to another session (queued while it is busy)
  list       List the sessions linked to this chat

options for new and suggest:
  --title TITLE   (required)
  --agent AGENT   Orca chat agent for this subthread (default: parent's agent)
  --model MODEL   Exact model ID for the child agent
  --prompt PROMPT The task: files or area, what done looks like (required for suggest)
  --background BACKGROUND
                  What the subthread needs from this conversation, a few sentences
  --parent PARENT Orca native session ID (default: this chat)

options for send:
  --message MESSAGE   The message (required unless --notify-when-idle)
  --summary SUMMARY   A few words on what it is, kept with the receipt
  --notify-when-idle  Get a note here when that session is idle
`

class UsageError extends Error {}

async function main(args: string[]) {
  const [cmd, ...rest] = args
  if (!cmd || cmd === '-h' || cmd === '--help') {
    stdout.write(USAGE)
    return undefined
  }
  const parse = (options: ParseArgsConfig['options'] = {}, positionals = 0) => {
    let parsed: { values: Record<string, unknown>; positionals: string[] }
    try {
      parsed = parseArgs({ args: rest, options: { ...options, help: { type: 'boolean', short: 'h' } }, allowPositionals: positionals > 0, strict: true })
    } catch (error) {
      throw new UsageError((error as Error).message)
    }
    if (parsed.values.help) {
      stdout.write(USAGE)
      return undefined
    }
    if (parsed.positionals.length !== positionals) throw new UsageError(`${cmd} takes ${positionals || 'no'} argument${positionals === 1 ? '' : 's'}`)
    return parsed as { values: Record<string, string | undefined>; positionals: string[] }
  }
  if (cmd === 'new' || cmd === 'suggest') {
    const text = { type: 'string' } as const
    const parsed = parse({ title: text, agent: text, model: text, prompt: text, background: text, parent: text, 'parent-record': text })
    if (!parsed) return undefined
    const { title, agent, model, prompt, background, parent } = parsed.values
    if (title === undefined) throw new UsageError('the following arguments are required: --title')
    if (cmd === 'suggest' && prompt === undefined) throw new UsageError('the following arguments are required: --prompt')
    return withLibrary(db => newChild(db, { cmd, title, agent, model, prompt, background, parent, parentRecord: parsed.values['parent-record'] }))
  }
  if (cmd === 'send') {
    const text = { type: 'string' } as const
    const parsed = parse({ message: text, summary: text, 'notify-when-idle': { type: 'boolean' } }, 1)
    if (!parsed) return undefined
    const { message, summary } = parsed.values
    const notifyWhenIdle = (parsed.values as Record<string, unknown>)['notify-when-idle'] === true
    if (message === undefined && !notifyWhenIdle) throw new UsageError('the following arguments are required: --message')
    return withLibrary(db => sendPeer(db, { from: env.ORCA_AGENT_SESSION_ID, to: parsed.positionals[0], message, summary, notifyWhenIdle }, live))
  }
  if (cmd === 'list') {
    const parsed = parse({ session: { type: 'string' } })
    if (!parsed) return undefined
    const self = (parsed.values.session || env.ORCA_AGENT_SESSION_ID || '').replace(/^orca_session_id:/, '')
    if (!self) throw new Error('Run inside an Orca native chat or supply --session SESSION_ID.')
    return withLibrary(db => listLinked(db, self, live))
  }
  if (cmd === 'start' || cmd === 'dismiss' || cmd === 'brief') {
    const parsed = parse({}, 1)
    if (!parsed) return undefined
    const id = parsed.positionals[0]
    return withLibrary<object>(db => cmd === 'start' ? startChild(db, id) : cmd === 'dismiss' ? dismissChild(db, id) : brief(db, id))
  }
  if (cmd === 'state') {
    if (!parse()) return undefined
    return withLibrary(readState)
  }
  if (cmd === 'set') {
    const parsed = parse({ record: { type: 'string' } }, 2)
    if (!parsed) return undefined
    const [key, value] = parsed.positionals
    let decoded: unknown
    try { decoded = JSON.parse(value) } catch { throw new Error('The value must be JSON.') }
    return withLibrary(db => setPref(db, key, decoded, parsed.values.record))
  }
  throw new UsageError(`invalid choice: '${cmd}' (choose from 'new', 'suggest', 'start', 'dismiss', 'brief', 'send', 'list')`)
}

main(argv.slice(2)).then(result => {
  if (result !== undefined) stdout.write(JSON.stringify(result) + '\n')
}, error => {
  if (error instanceof UsageError) {
    stderr.write(`usage: threadex [-h] ${CHOICES} ...\nthreadex: error: ${error.message}\n`)
    exit(2)
  }
  stderr.write(((error as Error).message || 'Threadex could not complete this command.') + '\n')
  exit(1)
})
