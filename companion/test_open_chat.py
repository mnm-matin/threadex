import hashlib
import json
import unittest
import uuid
from unittest.mock import patch
from open_chat import open_chat


class DirectOpenTests(unittest.TestCase):
    def test_saved_transcript_is_adopted_once_and_existing_tab_reused(self):
        calls = []
        saved = {}
        def runtime(method, args):
            calls.append(method)
            if method == 'agentSession.reveal':
                return (dict(ok=True, sessionId=args['sessionId'], workspaceId='workspace') if saved else
                        dict(ok=False, refusal=dict(details=dict(reason='recordMissing'))))
            if method == 'agentSession.createSupport':
                return dict(supported=True)
            if method == 'agentSession.create':
                envelope = args['envelope']
                sid = envelope['sessionId']
                fields = {k:v for k,v in args.items() if k != 'envelope'}
                self.assertEqual(fields, dict(agent='claude', worktree='id:workspace', resumeFrom=dict(providerSessionId='transcript')))
                payload = json.dumps(dict(fields=fields, method=method, sessionId=sid), sort_keys=True, separators=(',', ':'))
                self.assertEqual(envelope['payloadFingerprint'], hashlib.sha256(payload.encode()).hexdigest())
                saved['id'] = sid
                return dict(ok=True)
            self.assertEqual(method, 'session.tabs.activate')
            self.assertEqual(args['navigation'], 'host')
            self.assertEqual(args['tabId'], 'agent-session:' + saved['id'])
            return dict(activeTabId='tab', tabs=[dict(id='tab', type='agent-session', sessionId=saved['id'])])
        row = dict(agent='claude', session='transcript', workspace='workspace', historyId='record')
        with patch('open_chat.operation_id', return_value='test-operation'):
            open_chat(row, runtime)
            open_chat(row, runtime)
        self.assertEqual(calls.count('agentSession.create'), 1)
        self.assertEqual(calls.count('session.tabs.activate'), 2)

    def test_project_button_reuses_accepted_native_chat_after_selection_fails(self):
        session = str(uuid.uuid4())
        created = []
        activations = []

        def runtime(method, params):
            if method == 'agentSession.reveal':
                if not created:
                    return dict(ok=False, refusal=dict(details=dict(reason='recordMissing')))
                return dict(ok=True, sessionId=session, workspaceId='project')
            if method == 'agentSession.createSupport':
                self.assertEqual(params, dict(worktree='id:project', agent='codex'))
                return dict(supported=True)
            if method == 'agentSession.create':
                self.assertEqual(params['envelope']['sessionId'], session)
                created.append(session)
                return dict(ok=True)
            self.assertEqual(method, 'session.tabs.activate')
            activations.append(params['tabId'])
            if len(activations) == 1:
                raise OSError('lost activation response')
            tab = dict(type='agent-session', sessionId=session, id='agent-session:' + session)
            return dict(activeTabId=tab['id'], tabs=[tab])

        row = dict(agent='codex', workspace='project', newSessionId=session)
        with patch('open_chat.operation_id', return_value='test-operation'):
            with self.assertRaises(OSError):
                open_chat(row, runtime)
            open_chat(row, runtime)
        self.assertEqual(created, [session])
        self.assertEqual(activations, ['agent-session:' + session] * 2)

    def test_missing_native_record_can_resume_its_provider_source(self):
        row = dict(agent='claude', session='provider', nativeId='old', workspace='project')
        calls = []
        def runtime(method, params):
            calls.append((method, params))
            if method == 'agentSession.reveal':
                return dict(ok=False, refusal=dict(details=dict(reason='recordMissing')))
            self.assertEqual(method, 'agentSession.createSupport')
            self.assertEqual(params['resumeFrom'], dict(providerSessionId='provider'))
            return dict(supported=False)
        with self.assertRaisesRegex(ValueError, 'cannot resume'):
            open_chat(row, runtime)
        self.assertEqual(calls[0][1]['sessionId'], 'old')

    def test_unsupported_source_and_busy_writer_never_launch_a_terminal(self):
        def busy(method, args):
            if method == 'agentSession.reveal':
                return dict(ok=False, refusal=dict(details=dict(reason='recordMissing')))
            self.assertEqual(method, 'agentSession.createSupport')
            raise ValueError('The terminal is still writing.')
        with self.assertRaisesRegex(ValueError, 'still writing'):
            open_chat(dict(agent='codex', session='old', workspace='w'), busy)
        def no_agent(method, args):
            if method == 'agentSession.reveal':
                return dict(ok=False, refusal=dict(details=dict(reason='recordMissing')))
            return dict(supported=False, reason='agent')
        with self.assertRaises(ValueError):
            open_chat(dict(agent='muse', session='old', workspace='w'), no_agent)

    def test_conversation_held_by_a_chat_in_another_project_opens_that_chat(self):
        activated = []
        def runtime(method, args):
            if method == 'agentSession.reveal':
                if args['sessionId'] == 'owner':
                    return dict(ok=True, sessionId='owner', workspaceId='other::/elsewhere')
                return dict(ok=False, refusal=dict(details=dict(reason='recordMissing')))
            if method == 'agentSession.createSupport':
                if args['agent'] == 'opencode':
                    raise ValueError('agent_session_identity_required')
                return dict(supported=True)
            if method == 'agentSession.create':
                return dict(ok=False, refusal=dict(code='agent_session_ownership_unknown', message='held',
                            details=dict(reason='conversationHeldElsewhere', owner=dict(sessionId='owner'))))
            activated.append((args['worktree'], args['tabId']))
            return dict(activeTabId=args['tabId'], tabs=[dict(type='agent-session', sessionId='owner', id=args['tabId'])])
        row = dict(agent='codex', session='s', workspace='identity:wt2:local:x', historyId='record')
        with patch('open_chat.operation_id', return_value='op'):
            self.assertEqual(open_chat(row, runtime), dict(sessionId='owner', workspace='other::/elsewhere'))
        self.assertEqual(activated, [('id:other::/elsewhere', 'agent-session:owner')])
        with self.assertRaisesRegex(ValueError, 'cannot find this opencode'):
            open_chat(dict(agent='opencode', session='s', workspace='p::/right', historyId='x'), runtime)

    def test_refusals_read_as_orca_explains_them(self):
        def runtime(refusal, support=None):
            def call(method, args):
                if method == 'agentSession.reveal':
                    return dict(ok=False, refusal=dict(details=dict(reason='recordMissing')))
                if method == 'agentSession.createSupport':
                    return support or dict(supported=True)
                return dict(ok=False, refusal=refusal)
            return call
        cases = [
            (dict(code='agent_session_conflict', details=dict(reason='conversationHeldElsewhere')), 'Claude is running this conversation in another terminal'),
            (dict(code='agent_session_conflict', details=dict(reason='writerBusy')), 'Another chat is already holding'),
            (dict(code='agent_session_identity_required', details=dict(reason='transcriptNotFound')), "Claude hasn't saved this conversation yet"),
            (dict(code='agent_session_identity_required', details=dict(reason='transcriptUnreadable', otherFolder=True)), 'saved in another folder'),
            (dict(code='agent_session_identity_required', details=dict(reason='transcriptUnreadable')), 'could not be loaded'),
        ]
        row = dict(agent='claude', session='s', workspace='w', historyId='h')
        with patch('open_chat.operation_id', return_value='op'):
            for refusal, words in cases:
                with self.assertRaisesRegex(ValueError, words):
                    open_chat(row, runtime(refusal))
            with self.assertRaisesRegex(ValueError, 'permission to open this workspace folder'):
                open_chat(row, runtime({}, dict(supported=False, reason='workspace-access')))
            with self.assertRaisesRegex(ValueError, 'cannot run a Codex chat'):
                open_chat(dict(agent='codex', workspace='w', newSessionId=str(uuid.uuid4())), runtime({}, dict(supported=False, reason='chat-program')))


if __name__ == '__main__':
    unittest.main()
