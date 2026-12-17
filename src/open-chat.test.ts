import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { adoptedSession, openNativeChat, uuid5 } from './open-chat'
import type { Rpc } from './runtime'

const missing = { ok: false, refusal: { details: { reason: 'recordMissing' } } }
const operation = () => 'test-operation'

test('chat IDs match the ones the Python companion gave, so existing chats keep matching', () => {
  // Values from Python's uuid.uuid5(uuid.NAMESPACE_URL, ...).
  assert.equal(adoptedSession('local:codex:abc'), '4d2b33c0-d9db-59ea-911f-62e34b4352d6')
  assert.equal(uuid5('6ba7b811-9dad-11d1-80b4-00c04fd430c8', 'orca-project-threads:chat:é✓'), 'b2ea46bf-804a-51a3-b7d4-9bcf204968da')
})

test('a saved transcript is adopted once and its tab is reused', async () => {
  const calls: string[] = []
  const saved: { id?: string } = {}
  const runtime: Rpc = async (method, args: any) => {
    calls.push(method)
    if (method === 'agentSession.reveal') return saved.id ? { ok: true, sessionId: args.sessionId, workspaceId: 'workspace' } : missing
    if (method === 'agentSession.createSupport') return { supported: true }
    if (method === 'agentSession.create') {
      const { envelope, ...fields } = args
      assert.deepEqual(fields, { agent: 'claude', worktree: 'id:workspace', resumeFrom: { providerSessionId: 'transcript' } })
      // Python's json.dumps(sort_keys=True, separators=(',', ':')).
      const payload = `{"fields":{"agent":"claude","resumeFrom":{"providerSessionId":"transcript"},"worktree":"id:workspace"},"method":"agentSession.create","sessionId":"${envelope.sessionId}"}`
      assert.equal(envelope.payloadFingerprint, createHash('sha256').update(payload).digest('hex'))
      assert.equal(envelope.clientOperationId, 'test-operation')
      saved.id = envelope.sessionId
      return { ok: true }
    }
    assert.equal(method, 'session.tabs.activate')
    assert.equal(args.navigation, 'host')
    assert.equal(args.tabId, 'agent-session:' + saved.id)
    return { activeTabId: 'tab', tabs: [{ id: 'tab', type: 'agent-session', sessionId: saved.id }] }
  }
  const row = { agent: 'claude', session: 'transcript', workspace: 'workspace', historyId: 'record' }
  await openNativeChat(row, runtime, operation)
  await openNativeChat(row, runtime, operation)
  assert.equal(calls.filter(c => c === 'agentSession.create').length, 1)
  assert.equal(calls.filter(c => c === 'session.tabs.activate').length, 2)
  assert.equal(saved.id, adoptedSession('record'))
})

test('the project button reuses an accepted native chat after selection fails', async () => {
  const session = randomUUID()
  const created: string[] = [], activations: string[] = []
  const runtime: Rpc = async (method, params: any) => {
    if (method === 'agentSession.reveal') return created.length ? { ok: true, sessionId: session, workspaceId: 'project' } : missing
    if (method === 'agentSession.createSupport') {
      assert.deepEqual(params, { worktree: 'id:project', agent: 'codex' })
      return { supported: true }
    }
    if (method === 'agentSession.create') {
      assert.equal(params.envelope.sessionId, session)
      created.push(session)
      return { ok: true }
    }
    assert.equal(method, 'session.tabs.activate')
    activations.push(params.tabId)
    if (activations.length === 1) throw new Error('lost activation response')
    const tab = { type: 'agent-session', sessionId: session, id: 'agent-session:' + session }
    return { activeTabId: tab.id, tabs: [tab] }
  }
  const row = { agent: 'codex', workspace: 'project', newSessionId: session.toUpperCase() }
  await assert.rejects(openNativeChat(row, runtime, operation), /lost activation/)
  assert.deepEqual(await openNativeChat(row, runtime, operation), { sessionId: session, workspace: 'project' })
  assert.deepEqual(created, [session])
  assert.deepEqual(activations, ['agent-session:' + session, 'agent-session:' + session])
})

test('a missing native record can resume its provider source', async () => {
  const calls: [string, any][] = []
  const runtime: Rpc = async (method, params) => {
    calls.push([method, params])
    if (method === 'agentSession.reveal') return missing
    assert.equal(method, 'agentSession.createSupport')
    assert.deepEqual((params as any).resumeFrom, { providerSessionId: 'provider' })
    return { supported: false }
  }
  await assert.rejects(openNativeChat({ agent: 'claude', session: 'provider', nativeId: 'old', workspace: 'project' }, runtime, operation), /cannot resume/)
  assert.equal(calls[0][1].sessionId, 'old')
})

test('an unsupported source or a busy writer never launches a terminal', async () => {
  const busy: Rpc = async method => {
    if (method === 'agentSession.reveal') return missing
    assert.equal(method, 'agentSession.createSupport')
    throw new Error('The terminal is still writing.')
  }
  await assert.rejects(openNativeChat({ agent: 'codex', session: 'old', workspace: 'w' }, busy, operation), /still writing/)
  const noAgent: Rpc = async method => method === 'agentSession.reveal' ? missing : { supported: false, reason: 'agent' }
  await assert.rejects(openNativeChat({ agent: 'muse', session: 'old', workspace: 'w' }, noAgent, operation), /cannot open Muse conversations/i)
})

test('a conversation held by a chat in another project opens that chat', async () => {
  const activated: [string, string][] = []
  const runtime: Rpc = async (method, args: any) => {
    if (method === 'agentSession.reveal') {
      return args.sessionId === 'owner' ? { ok: true, sessionId: 'owner', workspaceId: 'other::/elsewhere' } : missing
    }
    if (method === 'agentSession.createSupport') {
      if (args.agent === 'opencode') throw new Error('agent_session_identity_required')
      return { supported: true }
    }
    if (method === 'agentSession.create') {
      return { ok: false, refusal: { code: 'agent_session_ownership_unknown', message: 'held',
        details: { reason: 'conversationHeldElsewhere', owner: { sessionId: 'owner' } } } }
    }
    activated.push([args.worktree, args.tabId])
    return { activeTabId: args.tabId, tabs: [{ type: 'agent-session', sessionId: 'owner', id: args.tabId }] }
  }
  const row = { agent: 'codex', session: 's', workspace: 'identity:wt2:local:x', historyId: 'record' }
  assert.deepEqual(await openNativeChat(row, runtime, operation), { sessionId: 'owner', workspace: 'other::/elsewhere' })
  assert.deepEqual(activated, [['id:other::/elsewhere', 'agent-session:owner']])
  await assert.rejects(openNativeChat({ agent: 'opencode', session: 's', workspace: 'p::/right', historyId: 'x' }, runtime, operation),
    /cannot find this opencode/)
})

test('an Antigravity reference transcript is refused before any create', async () => {
  const runtime: Rpc = async method => {
    assert.notEqual(method, 'agentSession.create')
    return missing
  }
  await assert.rejects(openNativeChat({ agent: 'antigravity', session: 's', workspace: 'w', filePath: '/Users/x/.gemini/antigravity/brain/3/overview.txt' },
    runtime, operation), /reference transcript/)
})

test('a Codex account home is prepared before resuming', async () => {
  const methods: string[] = []
  const runtime: Rpc = async (method, args: any) => {
    methods.push(method)
    if (method === 'agentSession.reveal') return missing
    if (method === 'aiVault.prepareSessionResume') {
      assert.deepEqual(args, { agent: 'codex', sessionId: 's', filePath: '/f.jsonl', codexHome: '/a/codex-accounts/one/home', executionHostId: 'local' })
      return {}
    }
    if (method === 'agentSession.createSupport') return { supported: true }
    if (method === 'agentSession.create') return { ok: true }
    return { activeTabId: args.tabId, tabs: [{ type: 'agent-session', sessionId: args.tabId.slice(14), id: args.tabId }] }
  }
  await openNativeChat({ agent: 'codex', session: 's', workspace: 'w', historyId: 'h', filePath: '/f.jsonl', codexHome: '/a/codex-accounts/one/home' }, runtime, operation)
  assert.deepEqual(methods.slice(0, 3), ['agentSession.reveal', 'aiVault.prepareSessionResume', 'agentSession.createSupport'])
})

test('refusals read as Orca explains them', async () => {
  const runtime = (refusal: object, support?: object): Rpc => async method => {
    if (method === 'agentSession.reveal') return missing
    if (method === 'agentSession.createSupport') return support || { supported: true }
    return { ok: false, refusal }
  }
  const cases: [object, RegExp][] = [
    [{ code: 'agent_session_conflict', details: { reason: 'conversationHeldElsewhere' } }, /Claude is running this conversation in another terminal/],
    [{ code: 'agent_session_conflict', details: { reason: 'writerBusy' } }, /Another chat is already holding/],
    [{ code: 'agent_session_identity_required', details: { reason: 'transcriptNotFound' } }, /Claude hasn't saved this conversation yet/],
    [{ code: 'agent_session_identity_required', details: { reason: 'transcriptUnreadable', otherFolder: true } }, /saved in another folder/],
    [{ code: 'agent_session_identity_required', details: { reason: 'transcriptUnreadable' } }, /could not be loaded/]
  ]
  const row = { agent: 'claude', session: 's', workspace: 'w', historyId: 'h' }
  for (const [refusal, words] of cases) await assert.rejects(openNativeChat(row, runtime(refusal), operation), words)
  await assert.rejects(openNativeChat(row, runtime({}, { supported: false, reason: 'workspace-access' }), operation), /permission to open this workspace folder/)
  await assert.rejects(openNativeChat({ agent: 'codex', workspace: 'w', newSessionId: randomUUID() }, runtime({}, { supported: false, reason: 'chat-program' }), operation),
    /cannot run a Codex chat/)
})

test('an adopted chat Orca leaves under its default label is reported unnamed', async () => {
  for (const [title, unnamed] of [['Codex Chat', true], ['Personal Ops Super Thread', undefined], [undefined, undefined]] as const) {
    let created = ''
    const runtime: Rpc = async (method, args: any) => {
      if (method === 'agentSession.reveal') return missing
      if (method === 'agentSession.createSupport') return { supported: true }
      if (method === 'agentSession.create') { created = args.envelope.sessionId; return { ok: true } }
      return { activeTabId: 'tab', tabs: [{ id: 'tab', type: 'agent-session', sessionId: created, ...(title ? { title } : {}) }] }
    }
    const chat = await openNativeChat({ agent: 'codex', session: 'thread', workspace: 'workspace', historyId: 'h-' + title }, runtime, operation)
    assert.equal(chat.unnamed, unnamed, String(title))
  }
})

test('a chat Orca selects only after answering still counts as selected', async () => {
  let lists = 0
  const runtime: Rpc = async (method, params: any) => {
    if (method === 'agentSession.reveal') return { ok: true, sessionId: params.sessionId, workspaceId: 'w' }
    const tabs = [{ id: 'agent-session:other', type: 'agent-session', sessionId: 'other' }, { id: 'agent-session:agy', type: 'agent-session', sessionId: 'agy', title: 'Gemini' }]
    if (method === 'session.tabs.activate') return { activeTabId: 'agent-session:other', tabs }
    assert.equal(method, 'session.tabs.list')
    return { activeTabId: ++lists > 1 ? 'agent-session:agy' : 'agent-session:other', tabs }
  }
  assert.deepEqual(await openNativeChat({ agent: 'antigravity', workspace: 'w', nativeId: 'agy' }, runtime), { sessionId: 'agy', workspace: 'w' })
  assert.equal(lists, 2)
  // A tab Orca does not list at all is not waited for.
  await assert.rejects(openNativeChat({ agent: 'antigravity', workspace: 'w', nativeId: 'gone' }, runtime), /could not select/)
})
