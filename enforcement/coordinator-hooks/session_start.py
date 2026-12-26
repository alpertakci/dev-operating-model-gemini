#!/usr/bin/env python3
"""DOM-G SessionStart hook (v1.2): injects latest handoff, board, ledger, and relay inbox.

Gated strictly to root conversations so spawned subagents (where rootConversationId
is present and differs from conversationId) never receive coordinator session-open banners.

Configuration (environment variables or workspace naming):
- DOM_G_PROJECT_PREFIX: explicit record prefix (e.g., "DOM-MC" or "ACME"). If unset,
  inferred from workspace directory name ("DOM-MC" or "<PROJ>-PC") or latest handoff file,
  defaulting to "PROJ".
- DOM_G_RELAY_INBOX: shared relay inbox description/ID (defaults to placeholder Drive relay
  routing for DOM-MC or <PROJ>-PC).
- DOM_G_TIMEZONE: IANA timezone name for session-open banner timestamp (default "UTC").
"""

import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None


VERSION_RE = re.compile(r"-(\d{6})-v(\d+)\.md$")

RELAY_INBOX_BY_PREFIX = {
    "DOM": "DOM/04-Relays (<DRIVE_RELAYS_ROOT_ID>) across project folders — filter: to-DOM-MC",
    "DOM-MC": "DOM/04-Relays (<DRIVE_RELAYS_ROOT_ID>) across project folders — filter: to-DOM-MC",
}

DIR_NAME_TO_PREFIX = {
    "DOM-MC": "DOM-MC",
}


def is_subagent_session(payload: dict) -> bool:
    conv_id = str(payload.get("conversationId") or "").strip()
    root_id = str(payload.get("rootConversationId") or "").strip()
    return bool(conv_id and root_id and conv_id != root_id)


def pick_latest(folder: Path, prefix: str) -> Path | None:
    if not folder.is_dir():
        return None
    candidates = []
    for item in folder.iterdir():
        if not item.is_file() or not item.name.startswith(prefix) or not item.name.endswith(".md"):
            continue
        m = VERSION_RE.search(item.name)
        sort_key = (int(m.group(1)), int(m.group(2)), item.name) if m else (0, 0, item.name)
        candidates.append((sort_key, item))
    if not candidates:
        return None
    candidates.sort(key=lambda pair: pair[0], reverse=True)
    return candidates[0][1]


def pick_latest_with_fallbacks(folder: Path, prefixes: tuple[str, ...], kind: str) -> Path | None:
    if not folder.is_dir():
        return None
    for p in prefixes:
        if kind == "handoff":
            hit = pick_latest(folder, f"{p}-ThreadHandoff-")
            if hit is not None:
                return hit
        else:
            hit = pick_latest(folder, f"{p}-{kind}-")
            if hit is not None:
                return hit
    if kind == "handoff":
        candidates = []
        for item in folder.iterdir():
            if not item.is_file() or not item.name.endswith(".md"):
                continue
            if any(item.name.startswith(p) for p in prefixes) and "Handoff" in item.name:
                m = VERSION_RE.search(item.name)
                sort_key = (int(m.group(1)), int(m.group(2)), item.name) if m else (0, 0, item.name)
                candidates.append((sort_key, item))
        if candidates:
            candidates.sort(key=lambda pair: pair[0], reverse=True)
            return candidates[0][1]
    return None


def detect_project_prefix(project_root: Path) -> str:
    env_prefix = os.environ.get("DOM_G_PROJECT_PREFIX", "").strip()
    if env_prefix:
        return env_prefix
    upper_name = project_root.name.upper()
    dir_mapped = DIR_NAME_TO_PREFIX.get(upper_name)
    if dir_mapped:
        return dir_mapped
    if upper_name.endswith("-PC") and len(upper_name) > 3:
        return project_root.name[:-3].upper()
    handoffs = project_root / "handoffs"
    if handoffs.is_dir():
        for item in sorted(handoffs.iterdir()):
            if item.is_file() and "-ThreadHandoff-" in item.name and item.name.endswith(".md"):
                return item.name.split("-ThreadHandoff-", 1)[0]
            if item.is_file() and "-Handoff-" in item.name and item.name.endswith(".md"):
                return item.name.split("-Handoff-", 1)[0]
    return "PROJ"


def resolve_relay_inbox(prefix: str) -> str:
    env_inbox = os.environ.get("DOM_G_RELAY_INBOX", "").strip()
    if env_inbox:
        return env_inbox
    upper = prefix.upper()
    if upper in RELAY_INBOX_BY_PREFIX:
        return RELAY_INBOX_BY_PREFIX[upper]
    seat = upper if upper.endswith("-PC") else f"{upper}-PC"
    return f"DOM/04-Relays/{prefix} (<DRIVE_RELAYS_FOLDER_ID>) — filter: to-{seat}"


def format_timestamp() -> str:
    now_utc = datetime.now(timezone.utc)
    tz_name = os.environ.get("DOM_G_TIMEZONE", "UTC").strip() or "UTC"
    if ZoneInfo is not None:
        try:
            return now_utc.astimezone(ZoneInfo(tz_name)).strftime("%Y-%m-%d %H:%M %Z")
        except Exception:
            pass
    return now_utc.strftime("%Y-%m-%d %H:%M UTC")


def main() -> int:
    raw = sys.stdin.read().strip()
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        payload = {}

    # Never inject coordinator startup messages into child subagents.
    if is_subagent_session(payload):
        sys.stdout.write("{}")
        return 0

    project_root = Path(__file__).resolve().parents[2]
    if not (project_root / "AGENTS.md").is_file() and payload.get("cwd"):
        project_root = Path(payload["cwd"])

    prefix = detect_project_prefix(project_root)
    prefixes = (prefix, f"{prefix}-PC") if not prefix.upper().endswith("-PC") else (prefix, prefix[:-3])
    latest_handoff = pick_latest_with_fallbacks(project_root / "handoffs", prefixes, "handoff")
    latest_board = pick_latest_with_fallbacks(project_root / "records", prefixes, "Board")
    latest_ledger = pick_latest_with_fallbacks(project_root / "records", prefixes, "Ledger")
    relay_inbox = resolve_relay_inbox(prefix)
    now_label = format_timestamp()

    lines = [
        f"[{prefix} SessionStart Hook | {now_label}]",
        "Mandatory session-open read order (AGENTS.md §3):",
        f"1. Handoff (read in full): {latest_handoff if latest_handoff else 'MISSING — HARD STOP (Rule 1)'}",
        f"2. Board (read in full):   {latest_board if latest_board else 'MISSING — HARD STOP (Rule 1)'}",
        f"3. Ledger (on demand):     {latest_ledger if latest_ledger else 'MISSING'}",
        f"4. Shared Relay Inbox:     {relay_inbox}",
        "State the loaded Handoff and Board versions in your opening line.",
    ]

    result = {
        "injectSteps": [
            {
                "systemMessage": {
                    "systemMessage": "\n".join(lines),
                }
            }
        ]
    }
    sys.stdout.write(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
