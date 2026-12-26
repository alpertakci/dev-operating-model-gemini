#!/usr/bin/env python3
"""Unit and demonstrated-red test suite for DOM-G enforcement guards, hooks, rule check, and brand-free gate.

Runs with zero external dependencies via:
    python -m unittest discover -s enforcement/tests -v
"""

from __future__ import annotations

import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SESSION_START = REPO_ROOT / "enforcement" / "coordinator-hooks" / "session_start.py"
BUDGET_WATCH = REPO_ROOT / "enforcement" / "coordinator-hooks" / "budget_watch.py"
SEAT_GUARD = REPO_ROOT / "enforcement" / "vm-blueprint" / "seat_guard.py"
RULE_CHECK = REPO_ROOT / "enforcement" / "ci" / "check-dom-g-rules.mjs"
REPO_TEMPLATE = REPO_ROOT / "methodology" / "repo-template"
VERIFY_BRAND_FREE = REPO_ROOT / "enforcement" / "tests" / "verify_brand_free.py"


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


seat_guard = _load_module("seat_guard", SEAT_GUARD)
verify_brand_free = _load_module("verify_brand_free", VERIFY_BRAND_FREE)


def run_hook(script: Path, payload: dict | str, env_extra: dict | None = None) -> dict:
    env = os.environ.copy()
    for key in ("DOM_G_PROJECT_PREFIX", "DOM_G_RELAY_INBOX", "DOM_G_PROFILE", "DOM_G_TIMEZONE"):
        env.pop(key, None)
    if env_extra:
        env.update(env_extra)
    raw = payload if isinstance(payload, str) else json.dumps(payload)
    proc = subprocess.run(
        [sys.executable, str(script)],
        input=raw,
        text=True,
        capture_output=True,
        env=env,
        check=True,
    )
    return json.loads(proc.stdout.strip() or "{}")


def run_seat_guard_inproc(payload: dict | str, audit_log: Path) -> dict:
    orig_log = seat_guard.AUDIT_LOG_PATH
    orig_stdin = sys.stdin
    seat_guard.AUDIT_LOG_PATH = audit_log
    sys.stdin = io.StringIO(payload if isinstance(payload, str) else json.dumps(payload))
    buf = io.StringIO()
    try:
        with redirect_stdout(buf):
            rc = seat_guard.main()
        assert rc == 0
        return json.loads(buf.getvalue().strip())
    finally:
        seat_guard.AUDIT_LOG_PATH = orig_log
        sys.stdin = orig_stdin


class TestCoordinatorHooks(unittest.TestCase):
    def test_session_start_root_vs_subagent(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pc_ws = Path(tmp) / "ACME-PC"
            (pc_ws / "handoffs").mkdir(parents=True)
            (pc_ws / "records").mkdir(parents=True)
            (pc_ws / "AGENTS.md").write_text("# ACME-PC\n", encoding="utf-8")
            (pc_ws / "handoffs" / "ACME-ThreadHandoff-261226-v2.md").write_text("# Handoff v2\n", encoding="utf-8")
            (pc_ws / "handoffs" / "ACME-ThreadHandoff-261225-v1.md").write_text("# Handoff v1\n", encoding="utf-8")
            (pc_ws / "records" / "ACME-Board-261226-v3.md").write_text("# Board v3\n", encoding="utf-8")
            (pc_ws / "records" / "ACME-Ledger-261226-v1.md").write_text("# Ledger v1\n", encoding="utf-8")

            out_root = run_hook(
                SESSION_START,
                {"conversationId": "conv-root", "rootConversationId": "conv-root", "cwd": str(pc_ws)},
            )
            self.assertIn("injectSteps", out_root)
            msg = out_root["injectSteps"][0]["systemMessage"]["systemMessage"]
            self.assertIn("ACME-ThreadHandoff-261226-v2.md", msg)
            self.assertIn("ACME-Board-261226-v3.md", msg)
            self.assertIn("ACME-Ledger-261226-v1.md", msg)
            self.assertIn("to-ACME-PC", msg)

            out_mc = run_hook(
                SESSION_START,
                {"conversationId": "conv-root", "rootConversationId": "conv-root", "cwd": str(pc_ws)},
                {"DOM_G_PROJECT_PREFIX": "DOM-MC"},
            )
            msg_mc = out_mc["injectSteps"][0]["systemMessage"]["systemMessage"]
            self.assertIn("to-DOM-MC", msg_mc)

            out_custom_inbox = run_hook(
                SESSION_START,
                {"conversationId": "conv-root", "rootConversationId": "conv-root", "cwd": str(pc_ws)},
                {"DOM_G_RELAY_INBOX": "custom-relay-folder — filter: to-ACME-PC"},
            )
            msg_custom = out_custom_inbox["injectSteps"][0]["systemMessage"]["systemMessage"]
            self.assertIn("custom-relay-folder — filter: to-ACME-PC", msg_custom)

            out_child = run_hook(
                SESSION_START,
                {"conversationId": "conv-child", "rootConversationId": "conv-root", "cwd": str(pc_ws)},
            )
            self.assertEqual(out_child, {})

    def test_budget_watch_profiles_compaction_and_model_drift(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            tx = tmp_path / "transcript.jsonl"
            art = tmp_path / "artifacts"

            tx.write_text(
                json.dumps(
                    {
                        "type": "PLANNER_RESPONSE",
                        "model": "gemini-4-neon-high",
                        "input_tokens": 10_000,
                        "cache_read_tokens": 200_000,
                    }
                )
                + "\n",
                encoding="utf-8",
            )
            out = run_hook(
                BUDGET_WATCH,
                {
                    "conversationId": "c1",
                    "rootConversationId": "c1",
                    "transcriptPath": str(tx),
                    "artifactDirectoryPath": str(art),
                },
            )
            msg = out["injectSteps"][0]["systemMessage"]["systemMessage"]
            self.assertIn("PREPARE HANDOFF", msg)
            self.assertIn("(coordinator)", msg)

            # Debounced repeat call on same conversation
            out_repeat = run_hook(
                BUDGET_WATCH,
                {
                    "conversationId": "c1",
                    "rootConversationId": "c1",
                    "transcriptPath": str(tx),
                    "artifactDirectoryPath": str(art),
                },
            )
            self.assertEqual(out_repeat, {})

            # Child subagent uses provisional builder profile (silent at 210K, fires at >=450K)
            out_sub_210k = run_hook(
                BUDGET_WATCH,
                {
                    "conversationId": "c-sub",
                    "rootConversationId": "c1",
                    "transcriptPath": str(tx),
                    "artifactDirectoryPath": str(art),
                },
            )
            self.assertEqual(out_sub_210k, {})

            tx.write_text(
                json.dumps(
                    {
                        "type": "PLANNER_RESPONSE",
                        "model": "gemini-4-neon-high",
                        "input_tokens": 10_000,
                        "cache_read_tokens": 450_000,
                    }
                )
                + "\n",
                encoding="utf-8",
            )
            out_sub_460k = run_hook(
                BUDGET_WATCH,
                {
                    "conversationId": "c-sub",
                    "rootConversationId": "c1",
                    "transcriptPath": str(tx),
                    "artifactDirectoryPath": str(art),
                },
            )
            msg_sub = out_sub_460k["injectSteps"][0]["systemMessage"]["systemMessage"]
            self.assertIn("(builder)", msg_sub)
            self.assertIn("PREPARE HANDOFF", msg_sub)

            tx.write_text(
                json.dumps({"type": "AUTO_COMPACT", "compacted": True})
                + "\n"
                + json.dumps(
                    {
                        "type": "PLANNER_RESPONSE",
                        "model": "Orchestrator (Neon)",
                        "input_tokens": 50_000,
                        "cache_read_tokens": 0,
                    }
                )
                + "\n",
                encoding="utf-8",
            )
            out_bad = run_hook(
                BUDGET_WATCH,
                {
                    "conversationId": "c-bad",
                    "rootConversationId": "c-bad",
                    "transcriptPath": str(tx),
                    "artifactDirectoryPath": str(art),
                },
            )
            msg_bad = out_bad["injectSteps"][0]["systemMessage"]["systemMessage"]
            self.assertIn("COMPACTION DETECTED", msg_bad)
            self.assertIn("NON-STANDARD MODEL", msg_bad)


class TestSeatGuard(unittest.TestCase):
    def test_seat_guard_boundaries_and_fail_closed_checks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            ws = tmp_path / "repo"
            ws.mkdir()
            audit_log = tmp_path / "seat-guard.jsonl"

            brain = tmp_path / "brain"
            root_logs = brain / "root-1" / ".system_generated" / "logs"
            child_qe_logs = brain / "child-qe" / ".system_generated" / "logs"
            child_qa_logs = brain / "child-qa" / ".system_generated" / "logs"
            child_cc_logs = brain / "child-cc" / ".system_generated" / "logs"
            child_unk_logs = brain / "child-unk" / ".system_generated" / "logs"
            for d in (root_logs, child_qe_logs, child_qa_logs, child_cc_logs, child_unk_logs):
                d.mkdir(parents=True)

            (root_logs / "transcript.jsonl").write_text(
                "\n".join(
                    [
                        json.dumps({"tool_calls": [{"id": "call-1", "name": "invoke_subagent", "args": {"TypeName": "px-qe"}}]}),
                        json.dumps({"tool_call_id": "call-1", "result": "launched conversationId=child-qe"}),
                        json.dumps({"tool_calls": [{"id": "call-2", "name": "invoke_subagent", "args": {"TypeName": "px-qa"}}]}),
                        json.dumps({"tool_call_id": "call-2", "result": "launched conversationId=child-qa"}),
                        json.dumps({"tool_calls": [{"id": "call-3", "name": "invoke_subagent", "args": {"TypeName": "px-cc"}}]}),
                        json.dumps({"tool_call_id": "call-3", "result": "launched conversationId=child-cc"}),
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            def call(cid: str, logs: Path, tool: str, args: dict) -> dict:
                return run_seat_guard_inproc(
                    {
                        "conversationId": cid,
                        "rootConversationId": "root-1",
                        "transcriptPath": str(logs / "transcript.jsonl"),
                        "workspacePaths": [str(ws)],
                        "cwd": str(ws),
                        "toolCall": {"name": tool, "args": args},
                    },
                    audit_log,
                )

            # Unknown subagent write_file -> DENY
            self.assertEqual(call("child-unk", child_unk_logs, "write_file", {"Path": str(ws / "src" / "app.ts")})["decision"], "deny")

            # Subprocess with env test/audit overrides -> ignored, still DENY
            rogue_log = tmp_path / "rogue.jsonl"
            out_env = run_hook(
                SEAT_GUARD,
                {
                    "conversationId": "child-unk",
                    "rootConversationId": "root-1",
                    "workspacePaths": [str(ws)],
                    "cwd": str(ws),
                    "toolCall": {"name": "write_file", "args": {"Path": str(ws / "src" / "app.ts")}},
                },
                {"DOM_G_TEST_SEAT_TYPE": "root", "DOM_G_AUDIT_LOG": str(rogue_log)},
            )
            self.assertEqual(out_env["decision"], "deny")
            self.assertFalse(rogue_log.exists())

            # Malformed stdin -> DENY
            self.assertEqual(run_seat_guard_inproc("{not valid json", audit_log)["decision"], "deny")

            # Unwritable audit log -> DENY (fail-closed)
            unwritable = tmp_path / "dir_as_file"
            unwritable.mkdir()
            out_log_fail = run_seat_guard_inproc(
                {
                    "conversationId": "root-1",
                    "rootConversationId": "root-1",
                    "workspacePaths": [str(ws)],
                    "cwd": str(ws),
                    "toolCall": {"name": "read_file", "args": {"Path": str(ws / "README.md")}},
                },
                unwritable,
            )
            self.assertEqual(out_log_fail["decision"], "deny")
            self.assertIn("audit log write failed", out_log_fail["reason"])

            # QE path boundaries (product code & foreign verdicts denied; tests/ and own verdict allowed)
            self.assertEqual(call("child-qe", child_qe_logs, "write_file", {"Path": str(ws / "src" / "app.ts")})["decision"], "deny")
            self.assertEqual(call("child-qe", child_qe_logs, "write_file", {"Path": str(ws / "tests" / ".." / "src" / "app.ts")})["decision"], "deny")
            self.assertEqual(call("child-qe", child_qe_logs, "write_file", {"Path": str(ws / "reviews" / "c282ac7-px-qa.md")})["decision"], "deny")
            self.assertEqual(call("child-qe", child_qe_logs, "write_file", {"Path": str(ws / "reviews" / "c282ac7-decision.md")})["decision"], "deny")
            self.assertEqual(call("child-qe", child_qe_logs, "write_file", {"Path": str(ws / "reviews" / "c282ac7-px-qe.md")})["decision"], "allow")
            self.assertEqual(call("child-qe", child_qe_logs, "write_file", {"Path": str(ws / "reviews" / "c282ac7-px-qe-void.md")})["decision"], "allow")
            self.assertEqual(call("child-qe", child_qe_logs, "write_file", {"Path": str(ws / "tests" / "login.spec.ts")})["decision"], "allow")

            # CC protected control paths and reviews/ denied; product src/ allowed
            self.assertEqual(call("child-cc", child_cc_logs, "write_file", {"Path": str(ws / ".agents" / "agents" / "px-qa.md")})["decision"], "deny")
            self.assertEqual(call("child-cc", child_cc_logs, "write_file", {"Path": str(ws / ".nvmrc")})["decision"], "deny")
            self.assertEqual(call("child-cc", child_cc_logs, "write_file", {"Path": str(ws / ".github" / "evidence-gate" / "high-risk.paths")})["decision"], "deny")
            self.assertEqual(call("child-cc", child_cc_logs, "write_file", {"Path": str(ws / ".github" / "workflows" / "ci.yml")})["decision"], "deny")
            self.assertEqual(call("child-cc", child_cc_logs, "write_file", {"Path": str(ws / "AGENTS.md")})["decision"], "deny")
            self.assertEqual(call("child-cc", child_cc_logs, "write_file", {"Path": str(ws / "scripts" / "evidence-gate.ts")})["decision"], "deny")
            self.assertEqual(call("child-cc", child_cc_logs, "write_file", {"Path": str(ws / "scripts" / "check-dom-g-rules.mjs")})["decision"], "deny")
            self.assertEqual(call("child-cc", child_cc_logs, "write_file", {"Path": str(ws / "reviews" / "c282ac7-px-qa.md")})["decision"], "deny")
            self.assertEqual(call("child-cc", child_cc_logs, "write_file", {"Path": str(ws / "src" / "app.ts")})["decision"], "allow")

            # Unlisted write tools & reviewer-to-reviewer messaging denied
            self.assertEqual(call("child-qa", child_qa_logs, "create_file", {"Path": str(ws / "src" / "a.ts")})["decision"], "deny")
            self.assertEqual(call("child-qe", child_qe_logs, "apply_patch", {"Path": str(ws / "src" / "a.ts")})["decision"], "deny")
            self.assertEqual(call("child-cc", child_cc_logs, "apply_patch", {"Path": str(ws / "src" / "a.ts")})["decision"], "deny")
            self.assertEqual(call("child-qa", child_qa_logs, "send_message", {"to": "px-sa", "text": "hi"})["decision"], "deny")

            # Read-only shell guard: mutating git/gh denied, plain reads allowed
            self.assertEqual(call("child-qa", child_qa_logs, "run_command", {"CommandLine": "git push origin main"})["decision"], "deny")
            self.assertEqual(call("child-qa", child_qa_logs, "run_command", {"CommandLine": "git -C . push origin HEAD:main"})["decision"], "deny")
            self.assertEqual(call("child-qa", child_qa_logs, "run_command", {"CommandLine": "gh pr merge 11 --squash"})["decision"], "deny")
            self.assertEqual(call("child-qa", child_qa_logs, "run_command", {"CommandLine": "git stash -u"})["decision"], "deny")
            self.assertEqual(call("child-qa", child_qa_logs, "run_command", {"CommandLine": "git stash"})["decision"], "deny")
            self.assertEqual(call("child-qa", child_qa_logs, "run_command", {"CommandLine": "git stash list"})["decision"], "allow")
            self.assertEqual(call("child-qa", child_qa_logs, "run_command", {"CommandLine": "git stash show"})["decision"], "allow")
            self.assertEqual(call("child-qa", child_qa_logs, "run_command", {"CommandLine": "git diff A...B -- .agents/"})["decision"], "allow")
            self.assertEqual(call("child-qa", child_qa_logs, "run_command", {"CommandLine": "grep -rn tee src/"})["decision"], "allow")

            audit_entries = [json.loads(line) for line in audit_log.read_text(encoding="utf-8").splitlines() if line.strip()]
            self.assertGreaterEqual(len(audit_entries), 20)

    def test_seat_guard_parallel_agy_transcript(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            ws = tmp_path / "repo"
            ws.mkdir()
            audit_log = tmp_path / "seat-guard-parallel.jsonl"

            brain = tmp_path / "brain"
            root_logs = brain / "root-par" / ".system_generated" / "logs"
            qe_logs = brain / "conv-qe" / ".system_generated" / "logs"
            qa_logs = brain / "conv-qa" / ".system_generated" / "logs"
            sa_logs = brain / "conv-sa" / ".system_generated" / "logs"
            for d in (root_logs, qe_logs, qa_logs, sa_logs):
                d.mkdir(parents=True)

            (root_logs / "transcript.jsonl").write_text(
                "\n".join(
                    [
                        json.dumps(
                            {
                                "step_index": 1,
                                "type": "PLANNER_RESPONSE",
                                "tool_calls": [
                                    {"name": "invoke_subagent", "args": {"TypeName": '"px-qe"'}},
                                    {"name": "invoke_subagent", "args": {"TypeName": '"px-qa"'}},
                                    {"name": "invoke_subagent", "args": {"TypeName": '"px-sa"'}},
                                ],
                            }
                        ),
                        json.dumps(
                            {
                                "step_index": 2,
                                "type": "GENERIC",
                                "content": 'Created the following subagent:\n{\n  "conversationId": "conv-qe"\n}',
                            }
                        ),
                        json.dumps(
                            {
                                "step_index": 3,
                                "type": "GENERIC",
                                "content": 'Created the following subagent:\n{\n  "conversationId": "conv-qa"\n}',
                            }
                        ),
                        json.dumps(
                            {
                                "step_index": 4,
                                "type": "GENERIC",
                                "content": 'Created the following subagent:\n{\n  "conversationId": "conv-sa"\n}',
                            }
                        ),
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            out_qe_ok = run_seat_guard_inproc(
                {
                    "conversationId": "conv-qe",
                    "rootConversationId": "root-par",
                    "transcriptPath": str(qe_logs / "transcript.jsonl"),
                    "workspacePaths": [str(ws)],
                    "cwd": str(ws),
                    "toolCall": {"name": "write_file", "args": {"Path": str(ws / "tests" / "ok.test.ts")}},
                },
                audit_log,
            )
            self.assertEqual(out_qe_ok["decision"], "allow")

            out_qe_bad = run_seat_guard_inproc(
                {
                    "conversationId": "conv-qe",
                    "rootConversationId": "root-par",
                    "transcriptPath": str(qe_logs / "transcript.jsonl"),
                    "workspacePaths": [str(ws)],
                    "cwd": str(ws),
                    "toolCall": {"name": "write_file", "args": {"Path": str(ws / "src" / "bad.ts")}},
                },
                audit_log,
            )
            self.assertEqual(out_qe_bad["decision"], "deny")
            self.assertIn("(px-qe)", out_qe_bad["reason"])

            out_sa_bad = run_seat_guard_inproc(
                {
                    "conversationId": "conv-sa",
                    "rootConversationId": "root-par",
                    "transcriptPath": str(sa_logs / "transcript.jsonl"),
                    "workspacePaths": [str(ws)],
                    "cwd": str(ws),
                    "toolCall": {"name": "write_file", "args": {"Path": str(ws / "tests" / "sneak.test.ts")}},
                },
                audit_log,
            )
            self.assertEqual(out_sa_bad["decision"], "deny")
            self.assertIn("(px-sa)", out_sa_bad["reason"])


class TestRepoTemplateAndBrandFreeGate(unittest.TestCase):
    def test_repo_template_passes_dom_g_rule_check(self) -> None:
        node_bin = shutil.which("node")
        self.assertIsNotNone(node_bin, "node binary is required for check-dom-g-rules.mjs")
        proc = subprocess.run(
            [str(node_bin), str(RULE_CHECK), str(REPO_TEMPLATE)],
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"check-dom-g-rules.mjs failed:\n{proc.stdout}\n{proc.stderr}")
        self.assertIn("DOM-G RULE CHECK: PASS", proc.stdout)

    def test_repository_is_brand_free_and_lf_clean(self) -> None:
        findings, file_count, _ = verify_brand_free.verify_repository(REPO_ROOT)
        self.assertGreaterEqual(file_count, 40)
        self.assertEqual(findings, [], "\n".join(findings))

    def test_brand_free_scanner_demonstrated_reds(self) -> None:
        # Clean generic prose + git SHA + baseline word must produce zero findings
        clean_sample = (
            "Commit 11d5960a326750d5838078e36cf38b85af677262 establishes the baseline anchor "
            "for <PROJ>-PC and example-operator.\n"
        )
        self.assertEqual(verify_brand_free.scan_text(clean_sample, "clean.md"), [])

        # Structural internal ticket / host path / Drive ID synthetic probes must be caught
        trk_tag = "TRK-" + "042"
        k_tag = "K" + "99"
        xo_tag = "XO-" + "06"
        win_path = "C:" + "\\Users\\demo"
        fake_drive_id = "1AbCdEfGhIjKlMn" + "OpQrStUvWxYz012345"

        self.assertTrue(verify_brand_free.scan_text(f"Ref {trk_tag}", "t1.md"))
        self.assertTrue(verify_brand_free.scan_text(f"Finding {k_tag}", "t2.md"))
        self.assertTrue(verify_brand_free.scan_text(f"Fix {xo_tag}", "t3.md"))
        self.assertTrue(verify_brand_free.scan_text(f"Open {win_path}", "t4.md"))
        self.assertTrue(verify_brand_free.scan_text(f"Folder {fake_drive_id}", "t5.md"))


if __name__ == "__main__":
    unittest.main()
