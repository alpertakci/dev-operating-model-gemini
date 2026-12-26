#!/usr/bin/env python3
"""DOM-G PreInvocation hook (v1.2): monitors token budget, model drift, and compaction.

Supports two profiles via DOM_G_PROFILE env var:
- coordinator (default): PREPARE at 200,000 / CLOSE_CHAPTER at 300,000
- builder:               PREPARE at 450,000 / HANDOVER      at 550,000 (provisional)

Child subagents automatically use the builder thresholds when DOM_G_PROFILE is unset,
preventing coordinator 200K/300K banners from firing prematurely on build subagents.
"""

import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

PROFILES = {
    "coordinator": (200_000, 300_000, "CLOSE CHAPTER"),
    "builder": (450_000, 550_000, "HANDOVER BUILDER"),
}
APPROVED_MODEL_TOKENS = ("neon", "carbon")
BANNED_MODEL_TOKENS = ("orchestrator", "flash", "lite")


def resolve_profile(payload: dict) -> tuple[str, int, int, str]:
    env_profile = os.environ.get("DOM_G_PROFILE", "").strip().lower()
    if env_profile in PROFILES:
        prep, close, label = PROFILES[env_profile]
        return env_profile, prep, close, label

    conv_id = str(payload.get("conversationId") or "").strip()
    root_id = str(payload.get("rootConversationId") or "").strip()
    if conv_id and root_id and conv_id != root_id:
        prep, close, label = PROFILES["builder"]
        return "builder", prep, close, label

    prep, close, label = PROFILES["coordinator"]
    return "coordinator", prep, close, label


def inspect_transcript(transcript_path: Path) -> dict:
    info = {
        "context_tokens": 0,
        "input_tokens": 0,
        "cache_read_tokens": 0,
        "output_tokens": 0,
        "model": "",
        "compaction_detected": False,
        "turn_count": 0,
    }
    if not transcript_path.is_file():
        return info

    with transcript_path.open("r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue

            step_type = str(entry.get("type", "")).upper()
            source = str(entry.get("source", "")).upper()
            if "COMPACT" in step_type or "COMPACT" in source or entry.get("compacted") is True:
                info["compaction_detected"] = True

            if "input_tokens" in entry or "cache_read_tokens" in entry:
                inp = int(entry.get("input_tokens") or 0)
                cache = int(entry.get("cache_read_tokens") or 0)
                out = int(entry.get("output_tokens") or 0)
                info["input_tokens"] = inp
                info["cache_read_tokens"] = cache
                info["output_tokens"] = out
                info["context_tokens"] = inp + cache
                info["turn_count"] += 1
                if entry.get("model"):
                    info["model"] = str(entry["model"])

    return info


def load_state(state_path: Path) -> dict:
    if not state_path.is_file():
        return {}
    try:
        return json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def save_state(state_path: Path, state: dict) -> None:
    try:
        state_path.parent.mkdir(parents=True, exist_ok=True)
        state_path.write_text(json.dumps(state, indent=2), encoding="utf-8")
    except OSError:
        pass


def append_audit(audit_path: Path, record: dict) -> None:
    try:
        audit_path.parent.mkdir(parents=True, exist_ok=True)
        with audit_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record) + "\n")
    except OSError:
        pass


def main() -> int:
    raw = sys.stdin.read().strip()
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        sys.stdout.write("{}")
        return 0

    transcript_raw = payload.get("transcriptPath") or ""
    artifact_raw = payload.get("artifactDirectoryPath") or ""
    conv_id = str(payload.get("conversationId") or "unknown")
    invocation_num = int(payload.get("invocationNum") or 0)

    if not transcript_raw:
        sys.stdout.write("{}")
        return 0

    profile, prepare_threshold, close_threshold, close_label = resolve_profile(payload)
    info = inspect_transcript(Path(transcript_raw))
    scratch_dir = Path(artifact_raw) / "scratch" if artifact_raw else Path(__file__).resolve().parent
    state_path = scratch_dir / ".dom_g_budget_state.json"
    audit_path = scratch_dir / ".dom_g_budget_audit.jsonl"

    state = load_state(state_path)
    seen = set(state.get(conv_id, []))
    alerts = []

    if info["compaction_detected"] and "COMPACTION_DETECTED" not in seen:
        seen.add("COMPACTION_DETECTED")
        alerts.append(
            "[DOM-G BUDGET WATCH — HARD STOP: COMPACTION DETECTED] "
            "Auto-compaction occurred in this session. Do not rely on compacted memory: "
            "verify state from disk files, commit clean progress or write a new versioned handoff, "
            "and continue in a fresh session."
        )

    ctx = info["context_tokens"]
    if ctx >= close_threshold and "CLOSE_LIMIT" not in seen:
        seen.add("CLOSE_LIMIT")
        seen.add("PREPARE_LIMIT")
        alerts.append(
            f"[DOM-G BUDGET WATCH ({profile}) — {close_label} ({ctx:,} tokens >= {close_threshold:,})] "
            "Finish the current step at a clean committed/recorded boundary and hand over to a fresh session."
        )
    elif ctx >= prepare_threshold and "PREPARE_LIMIT" not in seen:
        seen.add("PREPARE_LIMIT")
        alerts.append(
            f"[DOM-G BUDGET WATCH ({profile}) — PREPARE HANDOFF ({ctx:,} tokens >= {prepare_threshold:,})] "
            f"Context crossed {prepare_threshold:,} tokens. Avoid starting a large new unit of work and "
            f"prepare clean handover before {close_threshold:,} tokens."
        )

    model_lower = info["model"].lower()
    is_banned = any(tok in model_lower for tok in BANNED_MODEL_TOKENS)
    is_approved = any(tok in model_lower for tok in APPROVED_MODEL_TOKENS)
    if model_lower and (is_banned or not is_approved):
        if "MODEL_DRIFT" not in seen:
            seen.add("MODEL_DRIFT")
            alerts.append(
                f"[DOM-G MODEL WATCH — NON-STANDARD MODEL: {info['model']}] "
                "Ratified DOM-G standard is Gemini 4 Neon (High), or Carbon only on demonstrated "
                "struggle / operator approval. Never Orchestrator. Report this immediately."
            )

    if alerts or invocation_num == 0:
        append_audit(
            audit_path,
            {
                "ts": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "conversationId": conv_id,
                "profile": profile,
                "invocationNum": invocation_num,
                "context_tokens": ctx,
                "model": info["model"],
                "compaction_detected": info["compaction_detected"],
                "alerts_fired": len(alerts),
            },
        )

    if alerts:
        state[conv_id] = sorted(seen)
        save_state(state_path, state)
        result = {
            "injectSteps": [
                {
                    "systemMessage": {
                        "systemMessage": "\n\n".join(alerts),
                    }
                }
            ]
        }
        sys.stdout.write(json.dumps(result))
    else:
        sys.stdout.write("{}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
