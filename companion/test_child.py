import argparse
import json
import runpy
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

api = runpy.run_path(str(Path(__file__).with_name("orca-child-thread")))
parent = dict(ref="parent", host="local", workspace="p::repo", native=True, nativeId="p", title="Parent", agent="claude")


class ChildThreadTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        with patch.object(Path, "home", return_value=Path(folder.name)):
            self.db = api["connect"]()
        self.addCleanup(self.db.close)
        self.calls = []

    def run_task(self, command="suggest", brief="Review the parser.", agent=None, model=None):
        args = argparse.Namespace(cmd=command, parent_record=json.dumps(parent), title="Review", prompt=brief, agent=agent, model=model)
        return api["new_child"](self.db, args)

    def runtime(self, method, fields):
        self.calls.append((method, fields))
        if method == "agentSession.createSupport":
            return dict(supported=True)
        self.assertEqual(method, "agentSession.create")
        return dict(ok=True)

    def test_suggest_review_start_and_replay(self):
        with patch.dict(api["new_child"].__globals__, dict(call=self.runtime, orca=lambda *a: {})):
            sid = self.run_task()["taskId"]
            self.assertFalse(self.calls)
            self.assertEqual(self.db.execute("SELECT prompt FROM child_tasks").fetchone()[0], "Review the parser.")
            for _ in range(2):
                self.assertEqual(api["start_child"](self.db, sid)["sessionId"], sid)
        self.assertEqual(len(self.calls), 2)
        fields = self.calls[-1][1]
        self.assertEqual(fields["worktree"], "id:p::repo")
        self.assertEqual(fields["firstMessage"]["body"]["blocks"], [dict(type="text", text="Review the parser.")])
        self.assertEqual(fields["envelope"]["sessionId"], sid)
        link = json.loads(self.db.execute("SELECT record FROM children").fetchone()[0])
        self.assertEqual(link["parent"], parent)
        self.assertEqual(link["child"]["nativeId"], sid)

    def test_retry_uses_the_same_operation_and_first_message_after_lost_receipt(self):
        def lost(method, fields):
            result = self.runtime(method, fields)
            if method.endswith(".create"):
                raise OSError("connection lost")
            return result
        def unreachable(*args):
            raise api["OrcaError"]("Orca is not running.", "runtime_unavailable")
        with patch.dict(api["new_child"].__globals__, dict(call=lost, orca=unreachable)):
            result = self.run_task("new")
            sid = result["taskId"]
            self.assertIn("connection lost", result["notice"])
            with self.assertRaises(ValueError):
                api["dismiss_child"](self.db, sid)
        with patch.dict(api["new_child"].__globals__, dict(call=self.runtime, orca=lambda *a: {})):
            api["start_child"](self.db, sid)
        self.assertEqual(self.calls[1], self.calls[2])

    def test_empty_chat_and_dismiss(self):
        with patch.dict(api["new_child"].__globals__, dict(call=self.runtime, orca=lambda *a: {})):
            api["dismiss_child"](self.db, self.run_task()["taskId"])
            self.assertFalse(self.calls)
            self.run_task("new", "")
            self.assertNotIn("firstMessage", self.calls[1][1])

    def test_selected_reviewer_and_model_survive_staging(self):
        with patch.dict(api["new_child"].__globals__, dict(call=self.runtime, orca=lambda *a: {})):
            sid = self.run_task(agent="antigravity", model="gemini-4-neon-high")["taskId"]
            api["start_child"](self.db, sid)
        fields = self.calls[-1][1]
        self.assertEqual(fields["agent"], "antigravity")
        self.assertEqual(fields["options"], {"model": "gemini-4-neon-high"})
        self.assertEqual(fields["optionsMode"], "replace-model-selection")

    def test_a_refused_launch_can_be_dismissed_and_an_accepted_one_is_kept(self):
        def refused(method, fields):
            if method == "session.tabs.list":
                return dict(tabs=[])
            result = self.runtime(method, fields)
            if method.endswith(".create"):
                raise ValueError("Unknown model for this agent.")
            return result
        def unknown(*args):
            raise api["OrcaError"]("No agent", "agent_unknown")
        with patch.dict(api["new_child"].__globals__, dict(call=refused, orca=unknown)):
            sid = self.run_task("new", model="no-such-model")["taskId"]
            self.assertEqual(self.db.execute("SELECT phase FROM child_tasks").fetchone()[0], "starting")
            self.assertEqual(api["dismiss_child"](self.db, sid), dict(notice=""))
        self.assertIsNone(self.db.execute("SELECT 1 FROM child_tasks").fetchone())
        self.assertIsNone(self.db.execute("SELECT 1 FROM children").fetchone())
        with patch.dict(api["new_child"].__globals__, dict(call=refused, orca=lambda *a: dict(places=[]))):
            sid = self.run_task("new")["taskId"]
            self.assertIn("already started", api["dismiss_child"](self.db, sid)["notice"])
        link = json.loads(self.db.execute("SELECT record FROM children").fetchone()[0])
        self.assertEqual(link["child"]["nativeId"], sid)
        self.assertIsNone(self.db.execute("SELECT 1 FROM child_tasks").fetchone())

    def test_agy_alias_selects_the_antigravity_agent(self):
        with patch.dict(api["new_child"].__globals__, dict(call=self.runtime, orca=lambda *a: {})):
            sid = self.run_task(agent="agy")["taskId"]
            api["start_child"](self.db, sid)
        self.assertEqual(self.calls[-1][1]["agent"], "antigravity")

    def test_empty_child_in_tab_inventory_retains_its_parent_after_a_lost_receipt(self):
        def lose_create_reply(method, fields):
            if method == "agentSession.createSupport":
                return {"supported": True}
            self.assertEqual(method, "agentSession.create")
            self.assertNotIn("firstMessage", fields)
            raise OSError("Lost create reply")
        with patch.dict(api["new_child"].__globals__, dict(call=lose_create_reply)):
            sid = self.run_task("new", "")["taskId"]
        def no_agent(*args):
            raise api["OrcaError"]("No agent", "agent_unknown")
        def read_tabs(method, params):
            self.assertEqual((method, params), ("session.tabs.list", {"worktree": "id:p::repo"}))
            return {"tabs": [{"type":"agent-session", "sessionId":sid}]}
        with patch.dict(api["dismiss_child"].__globals__, dict(orca=no_agent, call=read_tabs)):
            self.assertIn("already started", api["dismiss_child"](self.db, sid)["notice"])
        link = json.loads(self.db.execute("SELECT record FROM children").fetchone()[0])
        self.assertEqual(link["parent"], parent)
        self.assertEqual(link["child"]["nativeId"], sid)

    def test_unsupported_host_or_agent_cannot_launch_terminal(self):
        with patch.dict(api["new_child"].__globals__, dict(call=lambda *a: {"supported": False})):
            result = self.run_task("new")
            self.assertIn("cannot start a native", result["notice"])
            api["dismiss_child"](self.db, result["taskId"])


if __name__ == "__main__":
    unittest.main()
