// The `threadex` command agents run (companion/threadex-cli starts it). The worker also uses the same library
// functions in process. Keep the commands, options and output as they are: skills and agents depend on them.
import { readFileSync } from 'node:fs'
import { argv, env, exit, stderr, stdout } from 'node:process'
import { parseArgs, type ParseArgsConfig } from 'node:util'
import { archiveThread, brief, dismissChild, live, nestChild, newChild, startChild, unnestChild, withLibrary } from './library'
import { listLinked, promptContext, sendPeer, takePromptNotes, wrapUp } from './relay'

const CHOICES = '{new,suggest,start,dismiss,brief,nest,unnest,archive,unarchive,send,list,inbox,wrap-up}'
const USAGE = `usage: threadex [-h] ${CHOICES} ...

Start subthreads (native chats linked under a parent chat) and share their metadata with Threadex.
A subthread reports back to the chat that started it each time it ends a turn.

commands:
  new        Start a subthread under this chat
  suggest    Suggest a subthread for the user to start
  start ID   Start a suggested task
  dismiss ID Dismiss a suggested task
  brief ID   Print a suggested task's brief
  nest ID    Move an existing chat under this chat (or --parent), as a subthread that reports here.
             A terminal agent can be nested too; it is listed there but does not report.
  unnest ID  Make a nested chat a thread of its own again
  archive ID [--stop]  Archive a chat in Threadex (--stop stops a working chat first; unarchive ID restores it)
  send ID    Send a message to another session (queued while it is busy)
  list       List the sessions linked to this chat
  inbox      Read pending child reports for this turn
  wrap-up --recap TEXT   Save the summary of this child turn

options for new and suggest:
  --title TITLE   (required)
  --agent AGENT   Orca chat agent for this subthread (default: parent's agent)
  --model MODEL   Exact model ID for the child agent
  --prompt PROMPT The task: files or area, what done looks like (required for suggest; - reads it from stdin)
  --background BACKGROUND
                  What the subthread needs from this conversation, a few sentences
  --parent PARENT Orca native session ID (default: this chat)
  --folder FOLDER Start it in the Orca project holding FOLDER (default: the parent's).
                  It is listed in that project instead of nested, and still reports here.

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
    const parsed = parse({ title: text, agent: text, model: text, prompt: text, background: text, parent: text, folder: text })
    if (!parsed) return undefined
    const { title, agent, model, background, parent, folder } = parsed.values
    // `--prompt -` reads the task from stdin, so a quoted heredoc keeps backticks and $ out of the shell's hands.
    const prompt = parsed.values.prompt === '-' ? readFileSync(0, 'utf8').trim() : parsed.values.prompt
    if (title === undefined) throw new UsageError('the following arguments are required: --title')
    if (cmd === 'suggest' && prompt === undefined) throw new UsageError('the following arguments are required: --prompt')
    return withLibrary(db => newChild(db, { cmd, title, agent, model, prompt, background, parent, folder }))
  }
  if (cmd === 'nest' || cmd === 'unnest') {
    const parsed = parse(cmd === 'nest' ? { parent: { type: 'string' } } : {}, 1)
    if (!parsed) return undefined
    const id = parsed.positionals[0].replace(/^orca_session_id:/, '')
    return withLibrary<object>(db => cmd === 'nest' ? nestChild(db, id, parsed.values.parent) : unnestChild(db, id))
  }
  if (cmd === 'archive' || cmd === 'unarchive') {
    const parsed = parse(cmd === 'archive' ? { stop: { type: 'boolean' } } : {}, 1)
    if (!parsed) return undefined
    const stop = (parsed.values as Record<string, unknown>).stop === true
    return withLibrary<object>(db => archiveThread(db, parsed.positionals[0], cmd === 'archive', live, { stop }))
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
  if (cmd === 'wrap-up' || cmd === 'inbox' || cmd === 'prompt-hook') {
    const parsed = parse(cmd === 'wrap-up' ? { recap: { type: 'string' } } : {})
    if (!parsed) return
    const self = env.ORCA_AGENT_SESSION_ID?.replace(/^orca_session_id:/, '')
    if (cmd === 'prompt-hook') {
      if (!self && !env.ORCA_USER_DATA_PATH) return
      const input = JSON.parse(readFileSync(0, 'utf8'))
      // A stalled host must not hold up the person's prompt. The normal worker keeps undelivered notes.
      const deadline = Date.now() + 4000
      const orca = { ...live, rpc: (method: string, params: object) =>
        live.rpc(method, params, { timeout: Math.max(1, deadline - Date.now()) }) }
      return withLibrary(db => promptContext(db, orca, self, input))
    }
    if (!self) throw new Error('Run inside an Orca native chat.')
    if (cmd === 'inbox') return withLibrary(db => takePromptNotes(db, live, self))
    await withLibrary(db => wrapUp(db, live, self, parsed.values.recap || ''))
    return { saved: true }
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
  throw new UsageError(`invalid choice: '${cmd}' (choose from ${CHOICES})`)
}

main(argv.slice(2)).then(result => {
  if (result !== undefined) stdout.write(JSON.stringify(result) + '\n')
}, error => {
  if (argv[2] === 'prompt-hook') return
  if (error instanceof UsageError) {
    stderr.write(`usage: threadex [-h] ${CHOICES} ...\nthreadex: error: ${error.message}\n`)
    exit(2)
  }
  stderr.write(((error as Error).message || 'Threadex could not complete this command.') + '\n')
  exit(1)
})
