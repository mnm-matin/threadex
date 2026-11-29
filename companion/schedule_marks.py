"""Read thread identities for scheduled tasks without loading Codex prompts or run output."""
import os
import sqlite3
from contextlib import closing
from pathlib import Path
from time import monotonic

from orca_runtime import call


# An attached chat also records its own runs, so the schedule state outranks a run mark.
RANK = dict(run=0, paused=1, attached=2)


def mark(mapping, session, value):
    if session and RANK[value] > RANK.get(mapping.get(session), -1):
        mapping[session] = value


def codex_marks(database):
    marks = {}
    if database.is_file():
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True, timeout=1)) as db:
            columns = {row[1] for row in db.execute('PRAGMA table_info(automations)')}
            if {'kind', 'target_thread_id', 'status'} <= columns:
                for session, status in db.execute("SELECT target_thread_id, status FROM automations WHERE kind='heartbeat' AND target_thread_id IS NOT NULL"):
                    if status in ('ACTIVE', 'PAUSED'):
                        mark(marks, session, 'attached' if status == 'ACTIVE' else 'paused')
            if any(row[1] == 'thread_id' for row in db.execute('PRAGMA table_info(automation_runs)')):
                for session, in db.execute('SELECT thread_id FROM automation_runs'):
                    mark(marks, session, 'run')
    return marks


def orca_marks(rpc):
    marks = {}
    for item in rpc('automation.list', {})['automations']:
        target = item.get('bot') or {}
        if not item.get('once') and target.get('runsIn') == 'chat':
            session = (target.get('chat') or {}).get('sessionId')
            mark(marks, session, 'attached' if item.get('enabled') else 'paused')
    page = dict(preview=True, limit=100)
    while True:
        result = rpc('automation.runs', page)
        for run in result['runs']:
            mark(marks, run.get('chatSessionId'), 'run')
        cursor = result.get('nextCursor')
        if not cursor or cursor == page.get('cursor'):
            break
        page['cursor'] = cursor
    return marks


def read_marks():
    home = Path(os.getenv('CODEX_HOME') or Path.home() / '.codex').expanduser()
    try:
        codex = codex_marks(home.resolve() / 'sqlite' / 'codex.db')
    except (OSError, sqlite3.Error):
        codex = {}
    # Optional schedule lookups share a small budget so a slow scheduler cannot hide chat history.
    deadline = monotonic() + 5
    def read_page(method, params):
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise TimeoutError('Schedule lookup timed out')
        return call(method, params, timeout=remaining)
    try:
        native = orca_marks(read_page)
    except (OSError, ValueError, KeyError, StopIteration):
        native = {}
    return codex, native
