import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, sep } from 'node:path'
import { call, openLibrary, transaction, type Rpc } from './runtime'

// Chat agents to try for a history row; Orca's createSupport decides whether each can take it over. OpenCode 2
// rows can also be taken over by an OpenCode chat (CLI_CONVERSATION_ADOPTING_AGENTS in Orca's source).
const adopters = (agent: string) => agent === 'opencode2' ? [agent, 'opencode'] : [agent]
// The names Orca's agent catalog gives them (src/agent-icons.ts holds the full list).
const LABELS: Record<string, string> = { antigravity: 'Antigravity', claude: 'Claude', codex: 'Codex', grok: 'Grok', hermes: 'Hermes',
  omp: 'OMP', opencode: 'OpenCode', opencode2: 'OpenCode 2', pi: 'Pi' }
export const label = (agent?: string) => (agent && LABELS[agent]) || agent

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

async function activate(session: string, workspace: string, rpc: Rpc) {
  const result = await rpc('session.tabs.activate', { worktree: selector(workspace), tabId: 'agent-session:' + session, navigation: 'host', intent: 'user' })
  if (!(result.tabs || []).some((t: any) => t.type === 'agent-session' && t.sessionId === session && t.id === result.activeTabId)) {
    throw new Error('Orca could not select the requested chat tab.')
  }
}

export interface OpenedChat { sessionId: string; workspace: string }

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
      db.prepare('INSERT OR IGNORE INTO chat_open_operations VALUES (?, ?, ?)').run(fingerprint, `${now}-${randomUUID().replace(/-/g, '')}`, now)
      return (db.prepare('SELECT operation FROM chat_open_operations WHERE fingerprint = ?').get(fingerprint) as { operation: string }).operation
    })
  } finally {
    db.close()
  }
}

/** JSON with keys sorted at every level, as Python's `json.dumps(sort_keys=True)` wrote it in earlier versions. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().filter(k => (value as any)[k] !== undefined)
      .map(k => JSON.stringify(k) + ':' + canonical((value as any)[k])).join(',') + '}'
  }
  return JSON.stringify(value)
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

/** Antigravity's IDE and ACP history can contain reference-only entries under brain/ (isAntigravityReferenceSession). */
function antigravityReference(filePath: string) {
  const parts = filePath.split(sep)
  const brain = parts.lastIndexOf('brain')
  return (brain >= 1 && parts[brain - 1] === 'antigravity-acp') ||
    (brain >= 2 && parts[brain - 2] === '.gemini' && ['antigravity', 'antigravity-ide'].includes(parts[brain - 1]))
}

function canonicalUuid(value: string) {
  const hex = value.toLowerCase().replace(/^urn:uuid:/, '').replace(/[{}-]/g, '')
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error('badly formed hexadecimal UUID string')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export interface NativeChatTarget {
  agent: string; workspace: string; nativeId?: string; newSessionId?: string; session?: string; historyId?: string
  filePath?: string; codexHome?: string | null
  /** With `newSessionId`: the new chat's first message. */
  firstMessage?: string
}

/** Opens the chat and resolves with its native session ID and the workspace that holds it. */
export async function openNativeChat(item: NativeChatTarget, rpc: Rpc = call, newOperation = operationId): Promise<OpenedChat> {
  const create = (session: string, fields: Fields) => createChat(session, fields, rpc, undefined, newOperation)
  if (item.newSessionId !== undefined) {
    const session = canonicalUuid(item.newSessionId)
    const shown = await reveal(session, rpc, true)
    if (shown) return shown
    const { workspace } = item
    const fields: Fields = { worktree: selector(workspace), agent: item.agent }
    const support = await rpc('agentSession.createSupport', fields)
    if (!support.supported) {
      throw new Error(support.reason ? unavailable(support.reason, item.agent) : `Orca cannot create a native ${item.agent} chat in this workspace.`)
    }
    if (item.firstMessage) fields.firstMessage = { clientMessageId: session, body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: item.firstMessage }] } }
    await create(session, fields)
    await activate(session, workspace, rpc)
    return { sessionId: session, workspace: plain(workspace) }
  }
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
  await activate(session, workspace, rpc)
  return { sessionId: session, workspace: plain(workspace) }
}

/**
 * The first message of a chat that continues an Antigravity app transcript. Orca cannot resume those in Chat, and its
 * Continue in CLI starts a new conversation with this prompt (antigravityTranscriptReferencePrompt); Threadex starts the
 * new conversation as a chat instead.
 */
export const antigravityReferencePrompt = (filePath: string) =>
  `Review the chat transcript at ${JSON.stringify(filePath)}. Confirm your understanding of the previous conversation and continue from where it left off. This starts a new conversation using the original transcript as a reference.`
