#!/usr/bin/env python3
"""DOM-G PreToolUse seat guard (v1.2) — root-owned active runtime guard.

Installed at /usr/local/lib/dom-g/seat_guard.py (root:root 755) and wired from
root-owned ~/.gemini/config/hooks.json (root:root 644, chattr +i).

Enforcement classification:
- Active tamper-resistant runtime guard while healthy (`NORM` because user-level
  hooks.json fails open if the Python process crashes or times out). Backed by
  fail-closed harness tool schemas (`.agents/agents/*.md`), Layer 1a kernel OS
  egress firewall, TL post-review `git diff` location-leg checks, and Layer 5
  GitHub server-side `evidence-gate` + operator-only `main` merge restrictions.

What it enforces live:
1. Resolves subagent TypeName strictly via rootConversationId -> root transcript.jsonl.
   Zero environment-variable test/bypass switches exist in production.
2. Fails closed (`decision: deny`) on malformed/empty stdin or audit-log write failure.
3. Blocks any non-read-only tool (including write_file/edit_file/create_file/send_message) for QA, SA,
   and ANY unrecognized/fallback subagent type (closing silent-parse-failure, unknown-tool, and
   reviewer-to-reviewer channel escapes).
4. Restricts QE and CC to explicit tool allowlists (closing unrecognized tool names such as apply_patch).
   Restricts QE file writes strictly to `tests/`, `e2e/`, and its OWN verdict files
   (`reviews/<HASH>-<seat>(-void)?.md`) inside the workspace.
5. Blocks CC file writes to `reviews/**` and all protected control paths: `.agents/**`, `AGENTS.md`,
   `GEMINI.md`, `.claude/**`, `CLAUDE.md`, `.github/**`, `.githooks/**`, `.nvmrc`, `evidence-gate*`,
   and `check-dom-g-rules*`.
6. Best-effort (`NORM`) shell command guard for QA/SA/unknown reviewers blocking obvious
   mutating commands (`git commit/push/reset/add/apply`, mutating `git stash`, `gh pr merge`, `rm`/`mv`/`sed -i`,
   piped `tee`) without false-positiving on plain reads like `git diff -- .agents/`, `grep tee`, or `git stash list`.
7. Appends every decision (allowed and blocked) to `/var/log/dom-g/seat-guard.jsonl`.
"""

import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

AUDIT_LOG_PATH = Path("/var/log/dom-g/seat-guard.jsonl")

READONLY_ALLOWED_TOOLS = frozenset(
    {
        "read_file",
        "run_command",
        "find_by_name",
        "grep_search",
        "list_dir",
        "view_file",
        "view_file_outline",
        "view_code_item",
    }
)

FILE_WRITE_TOOLS = frozenset(
    {
        "write_file",
        "edit_file",
        "replace_file_content",
        "multi_replace_file_content",
        "write_to_file",
        "create_file",
    }
)

WRITER_ALLOWED_TOOLS = READONLY_ALLOWED_TOOLS | FILE_WRITE_TOOLS

QE_TEST_PREFIXES = ("tests/", "e2e/")

PROTECTED_CONTROL_PREFIXES = (
    ".agents/",
    ".claude/",
    ".github/",
    ".githooks/",
)

PROTECTED_CONTROL_EXACT = frozenset(
    {
        ".agents",
        ".claude",
        ".github",
        ".githooks",
        "AGENTS.md",
        "GEMINI.md",
        "CLAUDE.md",
        ".nvmrc",
    }
)

PROTECTED_CONTROL_BASENAME_PREFIXES = (
    "evidence-gate",
    "check-dom-g-rules",
)

# Best-effort NORM shell guard for QA/SA/unknown reviewers (never claimed fail-closed).
READONLY_SHELL_DENY_PATTERNS = (
    re.compile(
        r"\bgit(?:\s+-[^\s]+(?:\s+[^\s]+)?)*\s+(?:commit|push|reset|checkout\s+-b|add|apply|stash(?!\s+(?:list|show)\b))\b"
    ),
    re.compile(r"\bgh\s+pr\s+merge\b"),
    re.compile(r"(?:^|[;&|]\s*)(?:rm|mv|chmod|chown)\b"),
    re.compile(r"\bsed\s+-i\b"),
    re.compile(r"(?:^|[;&|]\s*)tee\b"),
)


def write_audit(record: dict) -> bool:
    try:
        p = AUDIT_LOG_PATH
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, sort_keys=True) + "\n")
        return True
    except OSError:
        return False


def emit(decision: str, reason: str, audit_record: dict) -> int:
    audit_record["decision"] = decision
    audit_record["reason"] = reason
    if not write_audit(audit_record):
        decision = "deny"
        reason = "DOM-G SEAT LOCK: audit log write failed (fail-closed)."
    out = {"decision": decision}
    if reason:
        out["reason"] = reason
    sys.stdout.write(json.dumps(out))
    return 0


def find_root_transcript(payload: dict) -> Path | None:
    root_id = str(payload.get("rootConversationId") or "").strip()
    if not root_id:
        return None
    child_transcript = str(payload.get("transcriptPath") or "").strip()
    candidates = []
    if child_transcript:
        p = Path(child_transcript)
        for parent in p.parents:
            if parent.name == "brain":
                candidates.append(parent / root_id / ".system_generated" / "logs" / "transcript.jsonl")
                break
    home = Path.home()
    candidates.extend(
        [
            home / ".gemini" / "antigravity-cli" / "brain" / root_id / ".system_generated" / "logs" / "transcript.jsonl",
            home / ".gemini" / "antigravity" / "brain" / root_id / ".system_generated" / "logs" / "transcript.jsonl",
            home / ".gemini" / "antigravity-ide" / "brain" / root_id / ".system_generated" / "logs" / "transcript.jsonl",
        ]
    )
    for cand in candidates:
        if cand.is_file():
            return cand
    return None


def _unwrap_str(value: object) -> str:
    """Unwrap plain or JSON-double-encoded strings from Antigravity compact transcripts."""
    if not isinstance(value, str):
        return ""
    s = value.strip()
    if len(s) >= 2 and s[0] == '"' and s[-1] == '"':
        try:
            decoded = json.loads(s)
            if isinstance(decoded, str):
                return decoded.strip()
        except json.JSONDecodeError:
            pass
    return s


def resolve_subagent_type(payload: dict) -> str:
    """Resolve spawned subagent TypeName strictly from root transcript.jsonl."""
    conv_id = str(payload.get("conversationId") or "").strip()
    root_id = str(payload.get("rootConversationId") or "").strip()
    if not conv_id or not root_id:
        return "unknown"
    if conv_id == root_id:
        return "root"

    root_tx = find_root_transcript(payload)
    if not root_tx:
        return "unknown"

    pending_by_call_id: dict[str, str] = {}
    step_idx_to_seat: dict[int, str] = {}
    pending_queue: list[str] = []
    conv_to_seat: dict[str, str] = {}
    conv_re = re.compile(r'"conversationId"\s*:\s*"([^"]+)"')

    try:
        with root_tx.open("r", encoding="utf-8", errors="replace") as fh:
            for raw_line in fh:
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError:
                    continue

                step_idx = entry.get("step_index")
                tool_calls = entry.get("tool_calls") or []
                for idx, tc in enumerate(tool_calls):
                    if tc.get("name") == "invoke_subagent":
                        args = tc.get("args") or tc.get("arguments") or {}
                        if isinstance(args, str):
                            try:
                                args = json.loads(args)
                            except json.JSONDecodeError:
                                args = {}
                        tname = _unwrap_str(args.get("TypeName"))
                        if tname:
                            pending_queue.append(tname)
                            if isinstance(step_idx, int):
                                step_idx_to_seat[step_idx + 1 + idx] = tname
                            if tc.get("id"):
                                pending_by_call_id[str(tc["id"])] = tname

                tc_id = str(entry.get("tool_call_id") or entry.get("callId") or "")
                content = entry.get("content")
                if isinstance(content, str) and "Created the following subagent:" in content:
                    m = conv_re.search(content)
                    if m:
                        cid = m.group(1)
                        seat = None
                        if isinstance(step_idx, int) and step_idx in step_idx_to_seat:
                            seat = step_idx_to_seat[step_idx]
                        elif tc_id and tc_id in pending_by_call_id:
                            seat = pending_by_call_id[tc_id]
                        elif pending_queue:
                            seat = pending_queue.pop(0)
                        if seat:
                            conv_to_seat[cid] = seat
                            if cid == conv_id:
                                return seat.lower()

                if conv_id in line:
                    if conv_id in conv_to_seat:
                        return conv_to_seat[conv_id].lower()
                    if isinstance(step_idx, int) and step_idx in step_idx_to_seat:
                        return step_idx_to_seat[step_idx].lower()
                    if tc_id and tc_id in pending_by_call_id:
                        return pending_by_call_id[tc_id].lower()
    except OSError:
        return "unknown"

    return conv_to_seat.get(conv_id, "unknown").lower()


def classify_seat(seat_type: str) -> str:
    if seat_type == "root":
        return "root"
    if seat_type.endswith("-qa") or seat_type == "qa":
        return "qa"
    if seat_type.endswith("-sa") or seat_type == "sa":
        return "sa"
    if seat_type.endswith("-qe") or seat_type == "qe":
        return "qe"
    if seat_type.endswith("-cc") or seat_type == "cc":
        return "cc"
    return "unknown"


def normalize_rel_path(target_raw: str, cwd: str, workspace_paths: list[str]) -> str | None:
    if not target_raw:
        return None
    base = Path(workspace_paths[0]).resolve() if workspace_paths else Path(cwd or ".").resolve()
    target = Path(target_raw)
    resolved = target.resolve() if target.is_absolute() else (base / target).resolve()
    try:
        rel = resolved.relative_to(base)
    except ValueError:
        return None
    return rel.as_posix()


def is_protected_control_path(rel: str) -> bool:
    if rel in PROTECTED_CONTROL_EXACT:
        return True
    if any(rel.startswith(prefix) for prefix in PROTECTED_CONTROL_PREFIXES):
        return True
    base_name = Path(rel).name
    return any(base_name.startswith(prefix) for prefix in PROTECTED_CONTROL_BASENAME_PREFIXES)


def is_qe_own_verdict_path(rel: str, seat_type: str) -> bool:
    """Allow QE under reviews/ strictly to its own verdict/void files."""
    safe_seat = re.escape(seat_type)
    return bool(re.fullmatch(rf"reviews/[0-9a-f]{{7,40}}-{safe_seat}(?:-void)?\.md", rel))


def evaluate_payload(payload: object) -> tuple[str, str, dict]:
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if not isinstance(payload, dict):
        return (
            "deny",
            "DOM-G SEAT LOCK: malformed or unreadable PreToolUse payload (fail-closed).",
            {"ts": ts, "seatType": "unknown", "role": "unknown", "tool": "", "target": ""},
        )

    tool_call = payload.get("toolCall")
    if not isinstance(tool_call, dict):
        tool_call = {}
    tool_name = str(tool_call.get("name") or "").strip()
    args = tool_call.get("args")
    if not isinstance(args, dict):
        args = {}
    cwd = str(payload.get("cwd") or "")
    ws_paths = payload.get("workspacePaths") or []
    if not isinstance(ws_paths, list):
        ws_paths = []

    seat_type = resolve_subagent_type(payload)
    role = classify_seat(seat_type)

    target_raw = str(args.get("Path") or args.get("TargetFile") or args.get("path") or "")
    cmd_raw = str(args.get("CommandLine") or args.get("command") or "")

    audit_rec = {
        "ts": ts,
        "conversationId": str(payload.get("conversationId") or ""),
        "rootConversationId": str(payload.get("rootConversationId") or ""),
        "seatType": seat_type,
        "role": role,
        "tool": tool_name,
        "target": target_raw,
    }

    # Root TL session is governed by OS/GitHub/admin_settings controls, not subagent locks.
    if role == "root":
        return ("allow", "", audit_rec)

    # Read-only and unknown subagents may ONLY call explicitly allowlisted read/command tools.
    if role in ("qa", "sa", "unknown") and tool_name not in READONLY_ALLOWED_TOOLS:
        return (
            "deny",
            f"DOM-G SEAT LOCK ({seat_type}): tool '{tool_name}' is forbidden for {role} subagents.",
            audit_rec,
        )

    # Writer subagents (QE, CC) may ONLY call explicitly allowlisted read/write/command tools.
    if role in ("qe", "cc") and tool_name not in WRITER_ALLOWED_TOOLS:
        return (
            "deny",
            f"DOM-G SEAT LOCK ({seat_type}): tool '{tool_name}' is forbidden for {role} subagents.",
            audit_rec,
        )

    is_file_write = tool_name in FILE_WRITE_TOOLS

    if is_file_write:
        rel = normalize_rel_path(target_raw, cwd, ws_paths)
        audit_rec["relPath"] = rel

        if rel is None:
            return (
                "deny",
                f"DOM-G SEAT LOCK ({seat_type}): writes outside workspace root are forbidden ({target_raw}).",
                audit_rec,
            )

        if is_protected_control_path(rel):
            return (
                "deny",
                f"DOM-G SEAT LOCK ({seat_type}): subagent cannot modify protected control path '{rel}'.",
                audit_rec,
            )

        if role == "qe":
            in_tests = any(rel.startswith(prefix) for prefix in QE_TEST_PREFIXES)
            own_verdict = is_qe_own_verdict_path(rel, seat_type)
            if not (in_tests or own_verdict):
                return (
                    "deny",
                    f"DOM-G SEAT LOCK ({seat_type}): QE writes are restricted to tests/, e2e/, or own reviews/<HASH>-{seat_type}(-void)?.md ({rel}).",
                    audit_rec,
                )
            return ("allow", "", audit_rec)

        if role == "cc":
            if rel == "reviews" or rel.startswith("reviews/"):
                return (
                    "deny",
                    f"DOM-G SEAT LOCK ({seat_type}): CC cannot write verdict or review artifacts under '{rel}'.",
                    audit_rec,
                )
            return ("allow", "", audit_rec)

    if tool_name == "run_command" and role in ("qa", "sa", "unknown"):
        for pat in READONLY_SHELL_DENY_PATTERNS:
            if pat.search(cmd_raw):
                return (
                    "deny",
                    f"DOM-G SEAT LOCK ({seat_type}): mutating shell command blocked for {role} reviewer.",
                    audit_rec,
                )

    return ("allow", "", audit_rec)


def main() -> int:
    raw = sys.stdin.read().strip()
    if not raw:
        payload: object = None
    else:
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            payload = None

    decision, reason, audit_rec = evaluate_payload(payload)
    return emit(decision, reason, audit_rec)


if __name__ == "__main__":
    raise SystemExit(main())
