import { createHash } from 'node:crypto'
import { basename, dirname } from 'node:path'
import { AGENT_LABELS } from './agent-marks'
import { antigravityReference } from './model'
import { call, canonical, openLibrary, operationFor, transaction, type Rpc } from './runtime'

// Chat agents to try for a history row; Orca's createSupport decides whether each can take it over.
const adopters = (agent: string) => agent === 'opencode2' ? [agent, 'opencode'] : [agent]
export const label = (agent?: string) => (agent && AGENT_LABELS[agent]) || agent

// Orca lists a workspace either by `repo::path` ID or by a ready-made selector such as `identity:…`.
export const selector = (workspace: string) => /^(id|folder|identity|path):/.test(workspace) ? workspace : 'id:' + workspace
const plain = (workspace: string) => workspace.startsWith('id:') ? workspace.slice(3) : workspace

/** Name-based UUID (RFC 4122 version 5), identical to Python's `uuid.uuid5`, which earlier versions used. */
export function uuid5(namespace: string, name: string) {
  const hash = createHash('sha1').update(Buffer.from(namespace.replace(/-/g, ''), 'hex')).update(name, 'utf8').digest()
  hash[6] = (hash[6] & 0x0f) | 0x50
  hash[8] = (hash[8] & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
const NAMESPACE_URL = '6ba7b811-9dad-11d1-80b4-00c04fd430c8'

/** The native chat ID Threadex gives a saved transcript, so retries and the sidebar agree. */
// The namespace keeps the plugin's former name so chats it already opened keep their IDs.
export const adoptedSession = (identity: string) => uuid5(NAMESPACE_URL, 'orca-project-threads:chat:' + identity)

interface Refusal { code?: string; message?: string; details?: Record<string, any> }

/** Orca's own words for a refused resume (notifyAiVaultSessionResumeInChatFailure and the refusal reason words). */
function explain(refusal: Refusal, agent?: string) {
  const { code } = refusal, details = refusal.details || {}
  const name = label(agent) || 'The agent'
  if (details.reason === 'conversationHeldElsewhere' && !details.owner) {
    return `${name} is running this conversation in another terminal. Quit it there or close that terminal, then try again.`
  }
  if (code === 'agent_session_conflict') return 'Another chat is already holding this conversation.'
  if (code === 'agent_session_identity_required') {
    if (details.otherFolder) return 'This conversation was saved in another folder.'
    if (details.reason === 'transcriptNotFound') return `${name} hasn't saved this conversation yet. Try again after it replies.`
    return "This conversation's history could not be loaded, so it cannot be resumed in chat."
  }
  return refusal.message || code || 'Orca could not open this chat.'
}

/** Why `agentSession.createSupport` declined, in Orca's words (structuredChatUnavailableText). */
function unavailable(reason: string, agent: string) {
  if (reason === 'workspace-access') return "Orca doesn't have permission to open this workspace folder. Check the folder's permissions and try again."
  if (reason === 'remote') return 'Chat is not available over SSH. Open this chat on its recording host.'
  if (reason === 'agent') return `Orca cannot open ${label(agent)} conversations in Chat.`
  return `This workspace cannot run a ${label(agent)} chat. Check the agent installation in Orca.`
}

export class Refused extends Error {
  details: Record<string, any>
  constructor(refusal: Refusal, agent?: string) {
    super(explain(refusal, agent))
    this.details = refusal.details || {}
  }
}

function requireOk(result: any, agent?: string) {
  if (result?.ok !== true) throw new Refused(result?.refusal || {}, agent)
  return result
}

/** Selects the chat's tab and resolves with the title Orca shows on it. */
async function activate(session: string, workspace: string, rpc: Rpc): Promise<string | undefined> {
  const worktree = selector(workspace)
  let result = await rpc('session.tabs.activate', { worktree, tabId: 'agent-session:' + session, navigation: 'host', intent: 'user' })
  const tabOf = (r: any, selected: boolean) => (r?.tabs || []).find((t: any) => t.type === 'agent-session' && t.sessionId === session && (!selected || t.id === r.activeTabId))
  // Orca can answer with the layout from before the switch, notably for a chat whose tab it has only just reopened; the
  // window selects the tab a moment later.
  for (let wait = 0; !tabOf(result, true) && tabOf(result, false) && wait < 8; wait++) {
    await new Promise(resolve => setTimeout(resolve, 250))
    result = await rpc('session.tabs.list', { worktree }, { timeout: 5000 })
  }
  const tab = tabOf(result, true)
  if (!tab) throw new Error('Orca could not select the requested chat tab.')
  return typeof tab.title === 'string' ? tab.title : undefined
}

export interface OpenedChat {
  sessionId: string; workspace: string
  /** This call adopted a saved transcript and Orca left the chat under its generic "<Agent> Chat" name. */
  unnamed?: true
}

/** Selects a native chat's tab, or resolves with undefined when Orca has no record of it and `allowMissing`. */
async function reveal(session: string, rpc: Rpc, allowMissing = false): Promise<OpenedChat | undefined> {
  const result = await rpc('agentSession.reveal', { sessionId: session })
  if (allowMissing && result.refusal?.details?.reason === 'recordMissing') return undefined
  const workspace: string = requireOk(result).workspaceId
  await activate(session, workspace, rpc)
  return { sessionId: session, workspace: plain(workspace) }
}

/** The client operation ID for one create, kept for a day so a retry after a lost reply replays it. */
export function operationId(fingerprint: string) {
  const now = Date.now()
  const db = openLibrary()
  try {
    return transaction(db, () => {
      db.exec('CREATE TABLE IF NOT EXISTS chat_open_operations (fingerprint TEXT PRIMARY KEY, operation TEXT NOT NULL, created INTEGER NOT NULL)')
      db.prepare('DELETE FROM chat_open_operations WHERE created < ?').run(now - 86400000)
      db.prepare('INSERT OR IGNORE INTO chat_open_operations VALUES (?, ?, ?)').run(fingerprint, operationFor(undefined, now), now)
      return (db.prepare('SELECT operation FROM chat_open_operations WHERE fingerprint = ?').get(fingerprint) as { operation: string }).operation
    })
  } finally {
    db.close()
  }
}

export type Fields = Record<string, unknown> & { agent: string; worktree: string }

export async function createChat(session: string, fields: Fields, rpc: Rpc, operation?: string, newOperation = operationId) {
  const fingerprint = createHash('sha256').update(canonical({ method: 'agentSession.create', sessionId: session, fields })).digest('hex')
  const envelope = { sessionId: session, clientOperationId: operation || newOperation(fingerprint), expectedRuntimeFence: null, payloadFingerprint: fingerprint }
  return requireOk(await rpc('agentSession.create', { ...fields, envelope }), fields.agent)
}

async function supportedFields(agent: string, worktree: string, resume: object, rpc: Rpc): Promise<Fields> {
  let refusal: Error | undefined, reason: string | undefined
  for (const adapter of adopters(agent)) {
    const fields = { worktree, agent: adapter, resumeFrom: resume }
    try {
      const support = await rpc('agentSession.createSupport', fields)
      if (support.supported) return fields
      reason ||= support.reason
    } catch (error) {
      refusal ||= error as Error
    }
  }
  // Orca answers with a bare code when it cannot find the transcript from this workspace's folder.
  if (!refusal) throw new Error(reason ? unavailable(reason, agent) : `Orca cannot resume this ${agent} conversation in Chat in this workspace.`)
  if (refusal.message !== 'agent_session_identity_required') throw refusal
  throw new Error(`Orca cannot find this ${agent} conversation from this project folder.`)
}

export interface NativeChatTarget {
  agent: string; workspace: string; nativeId?: string; session?: string; historyId?: string
  filePath?: string; codexHome?: string | null
}

export type Cli = <T = any>(args: string[]) => Promise<T>

export interface LaunchedChat { sessionId?: string; workspace: string; operation?: string }

/**
 * Starts a new native chat with `orca agent launch --surface chat`. `retry` replays a launch whose reply was lost, with the
 * operation ID Orca gave in its error; a launch Orca could not confirm resolves with that ID and no session.
 * Without a session, Orca fell back to a terminal.
 */
export async function launchChat(cli: Cli, target: { agent: string; workspace: string; prompt?: string; model?: string; focus?: boolean; retry?: string }): Promise<LaunchedChat> {
  const args = ['agent', 'launch', '--agent', target.agent, '--worktree', selector(target.workspace), '--surface', 'chat',
    ...(target.prompt ? ['--prompt', target.prompt] : []), ...(target.model ? ['--model', target.model] : []),
    ...(target.focus ? ['--focus'] : []), ...(target.retry ? ['--retry-launch', target.retry] : [])]
  try {
    const result = await cli<{ outcome: { kind: string; sessionId?: string } }>(args)
    return { workspace: plain(target.workspace), ...(result.outcome?.kind === 'structured' ? { sessionId: result.outcome.sessionId } : {}) }
  } catch (error) {
    const operation = (error as { code?: string; data?: { operationId?: unknown } }).data?.operationId
    if ((error as { code?: string }).code === 'agent_session_operation_unknown' && typeof operation === 'string') {
      return { workspace: plain(target.workspace), operation }
    }
    throw error
  }
}

/** Opens a chat Orca already has, or resumes a saved conversation as one, and resolves with its native session ID and workspace. */
export async function openNativeChat(item: NativeChatTarget, rpc: Rpc = call, newOperation = operationId): Promise<OpenedChat> {
  const create = (session: string, fields: Fields) => createChat(session, fields, rpc, undefined, newOperation)
  const { agent, session: source, nativeId: native } = item
  if (native) {
    const shown = await reveal(native, rpc, !!source)
    if (shown) return shown
  }
  if (!source) throw new Error(`Orca does not support opening this ${agent} history in Chat.`)
  const filePath = item.filePath || ''
  if (agent === 'antigravity' && antigravityReference(filePath)) throw new Error('Orca cannot resume this Antigravity reference transcript in Chat.')

  const workspace = item.workspace
  if (!workspace) throw new Error('Open the recorded folder as an Orca project to resume this chat there.')
  // Stable operation and chat IDs also recover an accepted create after a lost reply.
  const session = adoptedSession(item.historyId || JSON.stringify([agent, source, workspace]))
  const shown = await reveal(session, rpc, true)
  if (shown) return shown

  const home = item.codexHome || '.'
  if (agent === 'codex' && basename(home) === 'home' &&
      (basename(dirname(home)) === 'codex-runtime-home' || basename(dirname(dirname(home))) === 'codex-accounts')) {
    await rpc('aiVault.prepareSessionResume', { agent, sessionId: source, filePath, codexHome: home, executionHostId: 'local' })
  }
  const fields = await supportedFields(agent, selector(workspace), { providerSessionId: source }, rpc)
  try {
    await create(session, fields)
  } catch (error) {
    // Orca keeps one native chat per conversation. Open the chat that already holds it, wherever it is.
    const owner = error instanceof Refused && error.details.reason === 'conversationHeldElsewhere' && error.details.owner?.sessionId
    if (!owner) throw error
    return (await reveal(owner, rpc))!
  }
  // Orca names an adopted chat after its Session History title, but that lookup gives up after 2 seconds and can come
  // back empty; the chat then keeps Orca's default label (defaultAgentChatLabel).
  const title = await activate(session, workspace, rpc)
  return { sessionId: session, workspace: plain(workspace), ...(title === `${label(fields.agent)} Chat` ? { unnamed: true as const } : {}) }
}

/**
 * The first message of a chat that continues an Antigravity app transcript. Orca cannot resume those in Chat, and its
 * Continue in CLI starts a new conversation with this prompt (antigravityTranscriptReferencePrompt); Threadex starts the
 * new conversation as a chat instead.
 */
export const antigravityReferencePrompt = (filePath: string) =>
  `Review the chat transcript at ${JSON.stringify(filePath)}. Confirm your understanding of the previous conversation and continue from where it left off. This starts a new conversation using the original transcript as a reference.`

/** States where closing the native chat tab stops or interrupts ongoing work or a prompt. */
export const ACTIVE_CHAT_STATES = new Set(['working', 'running', 'blocked', 'waiting'])

/** Closes a native chat tab (`agentSession.close`). */
export async function closeChat(sessionId: string, rpc: Rpc = call) {
  await rpc('agentSession.close', { sessionId })
}

/**
 * Closes a native chat's tab and clears its Orca notification (`agentSession.acknowledgeAttention`) when archiving.
 * When `writeMark` is passed (confirmed stop of a running chat), runs `close` -> `writeMark` -> `acknowledgeAttention`.
 * Failures in close/history/acknowledgeAttention are treated as bookkeeping: logged and never allowed to block archiving.
 */
export async function dismissArchivedChat(
  sessionId: string,
  rpc: Rpc = call,
  log: (msg: string) => void = () => {},
  options?: {
    tail?: { liveCursor?: { epoch?: unknown; sequence?: unknown }; window?: { newest?: { epoch?: unknown; sequence?: unknown } | null } }
    writeMark?: () => Promise<void> | void
  }
) {
  let cursor = options?.tail?.liveCursor || options?.tail?.window?.newest
  if (!cursor) {
    try {
      const reply = await rpc('agentSession.history', { sessionId, direction: 'tail', limit: 1 })
      cursor = reply?.liveCursor || reply?.window?.newest
    } catch (error) {
      log(`Archive history cursor for ${sessionId}: ${(error as Error).message}`)
    }
  }
  try {
    await closeChat(sessionId, rpc)
  } catch (error) {
    log(`Archive close for ${sessionId}: ${(error as Error).message}`)
  }
  if (options?.writeMark) await options.writeMark()
  if (cursor && typeof cursor.epoch === 'number' && typeof cursor.sequence === 'number') {
    try {
      await rpc('agentSession.acknowledgeAttention', { sessionId, observedCursor: { epoch: cursor.epoch, sequence: cursor.sequence } })
    } catch (error) {
      log(`Archive attention ack for ${sessionId}: ${(error as Error).message}`)
    }
  }
}
