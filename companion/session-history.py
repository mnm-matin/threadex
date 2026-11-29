"""Read the local Agent Session History All listing and return sidebar metadata."""
import hashlib
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from open_chat import adopted_session, selector
from orca_runtime import app_data, call
from schedule_marks import RANK, read_marks

CLAUDE_DESKTOP = app_data('Claude') / 'claude-code-sessions'


def read_catalog(force=False):
    return call('aiVault.listSessions', dict(unlimited=True, includeAntigravityIdeSessions=True, force=force))


def open_tabs(workspaces):
    def read(workspace):
        target = selector(workspace)
        try:
            result = call('session.tabs.list', dict(worktree=target))
            tabs = []
            for t in result['tabs']:
                if t.get('type') != 'agent-session':
                    continue
                status = t.get('chatStatus') or {}
                tab = dict(workspace=workspace, sessionId=t['sessionId'], agent=t['agent'],
                           title=t.get('title') or t['agent'], state=status.get('state') or 'open',
                           updatedAt=status.get('updatedAt') or 0)
                outcome = (status.get('mainAgent') or {}).get('outcome')
                if status.get('interrupted') and (not outcome or outcome == 'success'):
                    outcome = 'interruption'
                if outcome:
                    tab['outcome'] = outcome
                tabs.append(tab)
            return tabs
        except (OSError, ValueError, KeyError, StopIteration):
            return None
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(read, workspaces))
    return dict(tabs=[tab for result in results if result for tab in result], partial=None in results)


def millis(timestamp):
    return int(datetime.fromisoformat(timestamp.replace('Z', '+00:00')).timestamp() * 1000) if timestamp else 0


def claude_archived(folder=CLAUDE_DESKTOP):
    """Claude Code sessions archived in Claude Desktop, by CLI session ID. The newest desktop record wins."""
    latest = {}
    for path in folder.glob('*/*/*.json'):
        try:
            record = json.loads(path.read_bytes())
        except (OSError, ValueError):
            continue
        session, when = record.get('cliSessionId'), record.get('lastActivityAt') or 0
        if session and when >= latest.get(session, (-1, False))[0]:
            latest[session] = (when, bool(record.get('isArchived')))
    return {session for session, (_, archived) in latest.items() if archived}


def codex_projects(state=None):
    """Codex desktop's project name for each thread it filed under a project, by Codex session ID."""
    state = Path(state or Path(os.getenv('CODEX_HOME') or Path.home() / '.codex') / '.codex-global-state.json')
    try:
        data = json.loads(state.read_bytes())
    except (OSError, ValueError):
        return {}
    names = {key: (value or {}).get('name') for key, value in (data.get('local-projects') or {}).items()}
    return {thread: names[entry['projectId']] for thread, entry in (data.get('thread-project-assignments') or {}).items()
            if isinstance(entry, dict) and names.get(entry.get('projectId'))}


def start_folder(path):
    """The folder a Codex conversation started in. Resuming it elsewhere moves Orca's reported folder, not this."""
    try:
        with open(path, 'rb') as rollout:
            first = json.loads(rollout.readline())
    except (OSError, ValueError, TypeError):
        return None
    return (first.get('payload') or {}).get('cwd') if first.get('type') == 'session_meta' else None


def project(result, codex_marks=None, native_marks=None, archived_claude=frozenset(), codex_project_names=None):
    if result.get('cancelled'):
        raise ValueError('Orca cancelled its session history scan.')
    records = {}
    for row in result['sessions']:
        identity = row['id']
        # Resuming or switching accounts rewrites transcript files, so their file time moves without any new
        # message. The newest previewed message is the conversation's real last activity.
        said = [millis(m['timestamp']) for m in row.get('previewMessages') or [] if m.get('timestamp')]
        updated = max(said) if said else millis(row.get('updatedAt') or row.get('modifiedAt') or row.get('createdAt'))
        if identity in records and updated <= records[identity]['updatedAt']:
            continue
        owner = row.get('structuredSession') or {}
        records[identity] = dict(sessionId=row['sessionId'], historyId=identity,
                                 sourceKey=hashlib.sha256(identity.encode()).hexdigest(),
                                 agent=row['agent'], title=row.get('title') or row['agent'],
                                 hostId=row.get('executionHostId') or 'local', updatedAt=updated,
                                 cwd=row.get('cwd'), cwdAliases=row.get('cwdAliases') or [],
                                 filePath=row.get('filePath'), codexHome=row.get('codexHome'),
                                 workspaceId=owner.get('workspaceId'), nativeId=owner.get('sessionId'),
                                 createdAt=millis(row.get('createdAt')) or updated, adoptId=adopted_session(identity))
        # Orca refuses to resume a transcript without a single turn (isAiVaultSessionResumableContent).
        if not row.get('messageCount') and not any(m.get('role') in ('user', 'assistant') for m in row.get('previewMessages') or []):
            records[identity]['empty'] = True
        if row['agent'] == 'codex' and owner.get('workspaceId') and str(row.get('filePath') or '').endswith('.jsonl'):
            started = start_folder(row['filePath'])
            if started:
                records[identity]['startCwd'] = started
        if row['agent'] == 'codex' and (codex_project_names or {}).get(row['sessionId']):
            records[identity]['codexProject'] = codex_project_names[row['sessionId']]
        if row['agent'] == 'claude' and row['sessionId'] in archived_claude:
            records[identity]['archived'] = True
        if records[identity]['hostId'] == 'local':
            schedule = (native_marks or {}).get(owner.get('sessionId'))
            if row['agent'] == 'codex':
                codex_schedule = (codex_marks or {}).get(row['sessionId'])
                if codex_schedule and RANK[codex_schedule] > RANK.get(schedule, -1):
                    schedule = codex_schedule
            if schedule:
                records[identity]['schedule'] = schedule
    return dict(sessions=list(records.values()), partial=bool(result.get('issues')), scheduledChats=native_marks or {})


LAUNCH_SETTINGS = ('defaultTuiAgent', 'disabledTuiAgents', 'agentDefaultSurface', 'nativeChatProviders')


def chat_agents(rpc=call):
    """What the + picker needs to build Orca's own new-agent menu: the agents Orca can start a chat with and the
    launch settings that menu reads (buildNewTabAgentMenuRows in Orca's agent-launch-picker-rows.ts)."""
    result = {}
    try:
        result['chatAgents'] = [row['agent'] for row in rpc('agentSession.agents', {}).get('agents') or []]
        settings = rpc('settings.get', {})
        settings = settings.get('settings', settings)
        result['launchSettings'] = {key: settings[key] for key in LAUNCH_SETTINGS if settings.get(key) is not None}
    except ValueError:
        pass
    return result


if __name__ == '__main__':
    try:
        if sys.argv[1:] == ['tabs']:
            result = open_tabs(json.load(sys.stdin))
        else:
            result = project(read_catalog('--refresh' in sys.argv[1:]), *read_marks(), claude_archived(), codex_projects())
            result.update(chat_agents())
        json.dump(result, sys.stdout, separators=(',', ':'))
    except (OSError, ValueError, KeyError, StopIteration, TypeError):
        sys.exit('Orca’s full session history could not be read.')
