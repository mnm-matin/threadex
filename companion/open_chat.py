"""Open one local chat using Orca's native tab and conversation APIs."""
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import time
import uuid

from orca_runtime import call, open_library


# Matches the provider adoption table in Orca 1.4.278.
ADOPTERS = {agent: (agent,) for agent in ('antigravity', 'claude', 'codex', 'grok', 'hermes', 'omp', 'opencode', 'pi')}
ADOPTERS['opencode2'] = ('opencode2', 'opencode')


# Orca lists a workspace either by `repo::path` ID or by a ready-made selector such as `identity:…`.
SELECTORS = ('id:', 'folder:', 'identity:', 'path:')


def selector(workspace):
    return workspace if workspace.startswith(SELECTORS) else 'id:' + workspace


def plain(workspace):
    return workspace[3:] if workspace.startswith('id:') else workspace


def adopted_session(identity):
    """The native chat ID Threadex gives a saved transcript, so retries and the sidebar agree."""
    # The namespace keeps the plugin's former name so chats it already opened keep their IDs.
    return str(uuid.uuid5(uuid.NAMESPACE_URL, 'orca-project-threads:chat:' + identity))


class Refused(ValueError):
    def __init__(self, refusal):
        super().__init__(refusal.get('message') or refusal.get('code') or 'Orca could not open this chat.')
        self.details = refusal.get('details') or {}


def require_ok(result):
    if result.get('ok') is not True:
        raise Refused(result.get('refusal') or {})
    return result


def activate(session, workspace, rpc):
    result = rpc('session.tabs.activate', dict(worktree=selector(workspace),
                 tabId='agent-session:' + session, navigation='host', intent='user'))
    if not any(t.get('type') == 'agent-session' and t.get('sessionId') == session
               and t['id'] == result.get('activeTabId') for t in result.get('tabs', [])):
        raise ValueError('Orca could not select the requested chat tab.')


def locate(session, rpc, allow_missing=False):
    """Return the workspace that holds a native chat, or None when Orca has no record of it."""
    result = rpc('agentSession.reveal', dict(sessionId=session))
    reason = (result.get('refusal', {}).get('details') or {}).get('reason')
    if allow_missing and reason == 'recordMissing':
        return None
    require_ok(result)
    return result['workspaceId']


def reveal(session, rpc, allow_missing=False):
    workspace = locate(session, rpc, allow_missing)
    if workspace is None:
        return None
    activate(session, workspace, rpc)
    return dict(sessionId=session, workspace=plain(workspace))


def operation_id(fingerprint):
    now = int(time.time() * 1000)
    connection = open_library()
    try:
        with connection:
            connection.execute('CREATE TABLE IF NOT EXISTS chat_open_operations (fingerprint TEXT PRIMARY KEY, operation TEXT NOT NULL, created INTEGER NOT NULL)')
            connection.execute('DELETE FROM chat_open_operations WHERE created < ?', (now - 86400000,))
            connection.execute('INSERT OR IGNORE INTO chat_open_operations VALUES (?, ?, ?)',
                               (fingerprint, f'{now}-{uuid.uuid4().hex}', now))
            return connection.execute('SELECT operation FROM chat_open_operations WHERE fingerprint = ?', (fingerprint,)).fetchone()[0]
    finally:
        connection.close()


def create_chat(session, fields, rpc, operation=None):
    canonical = json.dumps(dict(method='agentSession.create', sessionId=session, fields=fields),
                           ensure_ascii=False, separators=(',', ':'), sort_keys=True).encode()
    fingerprint = hashlib.sha256(canonical).hexdigest()
    envelope = dict(sessionId=session, clientOperationId=operation or operation_id(fingerprint),
                    expectedRuntimeFence=None, payloadFingerprint=fingerprint)
    return require_ok(rpc('agentSession.create', dict(**fields, envelope=envelope)))


def supported_fields(agent, worktree, resume, rpc):
    refusal = None
    for adapter in ADOPTERS[agent]:
        fields = dict(worktree=worktree, agent=adapter, resumeFrom=resume)
        try:
            if rpc('agentSession.createSupport', fields).get('supported'):
                return fields
        except ValueError as error:
            refusal = refusal or error
    # Orca answers with a bare code when it cannot find the transcript from this workspace's folder.
    if refusal is None:
        raise ValueError(f'Orca cannot resume this {agent} conversation in Chat in this workspace.')
    if str(refusal) != 'agent_session_identity_required':
        raise refusal
    raise ValueError(f'Orca cannot find this {agent} conversation from this project folder.')


def open_chat(item, rpc=call):
    """Open the chat and return its native session ID and the workspace that holds it."""
    if 'newSessionId' in item:
        session = str(uuid.UUID(item['newSessionId']))
        shown = reveal(session, rpc, allow_missing=True)
        if shown:
            return shown
        fields = dict(worktree=selector(item['workspace']), agent=item['agent'])
        if not rpc('agentSession.createSupport', fields).get('supported'):
            raise ValueError(f"Orca cannot create a native {item['agent']} chat in this workspace.")
        create_chat(session, fields, rpc)
        activate(session, item['workspace'], rpc)
        return dict(sessionId=session, workspace=plain(item['workspace']))
    agent, source = item['agent'], item.get('session')
    native = item.get('nativeId')
    if native:
        shown = reveal(native, rpc, allow_missing=bool(source))
        if shown:
            return shown
    if agent not in ADOPTERS or not source:
        raise ValueError(f'Orca does not support opening this {agent} history in Chat.')
    file_path = item.get('filePath') or ''
    if agent == 'antigravity':
        # Orca's IDE and ACP history can contain reference-only entries under brain/.
        parts = Path(file_path).parts
        brain = max((i for i, part in enumerate(parts) if part == 'brain'), default=-1)
        reference = (brain >= 1 and parts[brain - 1] == 'antigravity-acp') or (
            brain >= 2 and parts[brain - 2] == '.gemini' and parts[brain - 1] in ('antigravity', 'antigravity-ide'))
        if reference:
            raise ValueError('Orca cannot resume this Antigravity reference transcript in Chat.')

    workspace = item.get('workspace')
    if not workspace:
        raise ValueError('Open the recorded folder as an Orca project to resume this chat there.')
    # Stable operation and chat IDs also recover an accepted create after a lost reply.
    identity = item.get('historyId') or json.dumps([agent, source, workspace])
    session = adopted_session(identity)
    shown = reveal(session, rpc, allow_missing=True)
    if shown:
        return shown

    resume = dict(providerSessionId=source)
    home = Path(item.get('codexHome') or '.')
    if agent == 'codex' and home.name == 'home' and (home.parent.name == 'codex-runtime-home' or home.parent.parent.name == 'codex-accounts'):
        rpc('aiVault.prepareSessionResume', dict(agent=agent, sessionId=source, filePath=file_path,
                                                 codexHome=str(home), executionHostId='local'))
    fields = supported_fields(agent, selector(workspace), resume, rpc)
    try:
        create_chat(session, fields, rpc)
    except Refused as refusal:
        # Orca keeps one native chat per conversation. Open the chat that already holds it, wherever it is.
        owner = (refusal.details.get('owner') or {}).get('sessionId')
        if refusal.details.get('reason') != 'conversationHeldElsewhere' or not owner:
            raise
        return reveal(owner, rpc)
    activate(session, workspace, rpc)
    return dict(sessionId=session, workspace=plain(workspace))


if __name__ == '__main__':
    try:
        print(json.dumps(open_chat(json.loads(sys.argv[1]))))
    except (KeyError, ValueError, OSError, sqlite3.Error, StopIteration) as error:
        sys.exit(str(error) or 'Orca could not open this chat.')
