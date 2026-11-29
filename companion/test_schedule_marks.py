import runpy
import sqlite3
import tempfile
import unittest
from pathlib import Path

from schedule_marks import codex_marks, orca_marks

history_api = runpy.run_path(str(Path(__file__).with_name('session-history.py')))


class ScheduleMarksTest(unittest.TestCase):
    def test_codex_schedule_state_outranks_runs_in_the_same_thread(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'codex.db'
            self.assertEqual(codex_marks(path), {})
            self.assertFalse(path.exists())
            db = sqlite3.connect(path)
            try:
                db.executescript("""
                    CREATE TABLE automations (kind, target_thread_id, status);
                    CREATE TABLE automation_runs (thread_id);
                    INSERT INTO automations VALUES ('heartbeat','a','PAUSED'),('heartbeat','a','ACTIVE'),
                       ('heartbeat','b','PAUSED'),('cron',NULL,'ACTIVE');
                    INSERT INTO automation_runs VALUES ('b'), ('c');
                """)
                db.commit()
                self.assertEqual(codex_marks(path), {'a': 'attached', 'b': 'paused', 'c': 'run'})
            finally:
                db.close()

    def test_orca_pages_and_one_time_waits(self):
        def rpc(method, args):
            target = dict(runsIn='chat', chat={'sessionId': 'a'})
            if method == 'automation.list':
                return dict(automations=[dict(bot=target, enabled=True),
                            dict(bot=dict(runsIn='chat', chat={'sessionId': 'b'}), once={'by': 2})])
            self.assertEqual(method, 'automation.runs')
            if 'cursor' in args:
                return dict(runs=[dict(chatSessionId='d')], nextCursor=None)
            return dict(runs=[dict(chatSessionId='a'), dict(chatSessionId='c'), dict(terminalSessionId='d')], nextCursor='next')
        self.assertEqual(orca_marks(rpc), {'a': 'attached', 'c': 'run', 'd': 'run'})

    def test_project_prefers_higher_schedule_rank_and_tolerates_missing_file_path(self):
        result = dict(sessions=[dict(id='local:codex:t1', sessionId='t1', agent='codex', title='Daily check',
                                     structuredSession=dict(sessionId='native-1', workspaceId='w1'))])
        projected = history_api['project'](result, codex_marks={'t1': 'attached'}, native_marks={'native-1': 'run'})
        self.assertEqual(projected['sessions'][0]['schedule'], 'attached')
        self.assertIsNone(projected['sessions'][0]['filePath'])

    def test_transcripts_without_a_turn_are_marked_empty(self):
        rows = [dict(id='a', sessionId='a', agent='codex', messageCount=0, previewMessages=[dict(role='system', text='x')]),
                dict(id='b', sessionId='b', agent='codex', messageCount=0, previewMessages=[dict(role='user', text='hi')]),
                dict(id='c', sessionId='c', agent='codex', messageCount=3)]
        projected = {s['sessionId']: s for s in history_api['project'](dict(sessions=rows))['sessions']}
        self.assertEqual([projected[k].get('empty') for k in 'abc'], [True, None, None])

    def test_claude_desktop_archive_follows_the_newest_record(self):
        import json
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / 'account' / 'org'
            root.mkdir(parents=True)
            for name, record in dict(a=dict(cliSessionId='c1', lastActivityAt=1, isArchived=False),
                                     b=dict(cliSessionId='c1', lastActivityAt=2, isArchived=True),
                                     c=dict(cliSessionId='c2', lastActivityAt=1, isArchived=False)).items():
                (root / f'{name}.json').write_text(json.dumps(record))
            archived = history_api['claude_archived'](Path(folder))
        self.assertEqual(archived, {'c1'})
        result = dict(sessions=[dict(id='local:claude:c1', sessionId='c1', agent='claude', title='Old', createdAt='2026-01-01T00:00:00Z',
                                     updatedAt='2026-03-01T00:00:00Z', previewMessages=[dict(role='assistant', timestamp='2026-01-02T00:00:00Z')])])
        row = history_api['project'](result, archived_claude=archived)['sessions'][0]
        self.assertTrue(row['archived'])
        self.assertEqual(row['createdAt'], 1767225600000)
        # A rewritten transcript file does not count as new activity.
        self.assertEqual(row['updatedAt'], 1767312000000)

    def test_codex_project_names_follow_thread_assignments(self):
        import json
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder) / 'state.json'
            state.write_text(json.dumps({'local-projects': {'p1': dict(name='recurring tasks')},
                                         'thread-project-assignments': {'t1': dict(projectId='p1'), 't2': dict(projectId='gone')}}))
            names = history_api['codex_projects'](state)
        self.assertEqual(names, {'t1': 'recurring tasks'})
        result = dict(sessions=[dict(id='local:codex:t1', sessionId='t1', agent='codex', title='Daily')])
        self.assertEqual(history_api['project'](result, codex_project_names=names)['sessions'][0]['codexProject'], 'recurring tasks')

    def test_run_history_from_before_attached_schedules(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'older.db'
            db = sqlite3.connect(path)
            try:
                db.executescript("CREATE TABLE automation_runs (thread_id); INSERT INTO automation_runs VALUES ('old');")
                db.commit()
            finally:
                db.close()
            self.assertEqual(codex_marks(path), {'old': 'run'})


class ChatAgentTests(unittest.TestCase):
    def test_the_picker_offers_the_agents_orca_lists(self):
        chat_agents = history_api['chat_agents']
        def rpc(method, args):
            return dict(agents=[dict(agent='codex')]) if method == 'agentSession.agents' else dict(
                settings=dict(defaultTuiAgent='codex', agentDefaultSurface='chat', theme='dark'))
        self.assertEqual(chat_agents(rpc), dict(chatAgents=['codex'],
                                                launchSettings=dict(defaultTuiAgent='codex', agentDefaultSurface='chat')))
        def old(method, args):
            raise ValueError('unknown method')
        self.assertEqual(chat_agents(old), {})
