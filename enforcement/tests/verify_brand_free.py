#!/usr/bin/env python3
"""Automated brand-free, no-leak, LF-line-ending, and commit-hygiene gate for DOM-G.

Scans every tracked file (or working-tree file prior to first commit) and full `git log -p`
patch history, failing non-zero on:
1. Any match against the salted SHA-256 substring/token denylist (private project names,
   private seat prefixes, workstation/VM host labels, personal names, internal cloud/IP/Drive
   identifiers, or local user paths — stored strictly as one-way SHA-256 digests so the
   public repository never embeds raw private identifiers).
2. Any structural internal-ticket, workstation-path, or Drive-ID pattern (tracker IDs,
   audit finding codes, local drive-letter user paths, or real 25+ character Google Drive
   folder/file IDs).
3. Any CRLF (`\\r`) line ending or UTF-8 BOM (`\\xef\\xbb\\xbf`) in repository files.
4. Any commit attribution trailer (`Co-Authored-By:`, `Generated-By:`, `Generated-with:`)
   in `git log` commit messages.
"""

from __future__ import annotations

import hashlib
import re
import subprocess
import sys
from pathlib import Path

SALT = "dom-g-brand-free-v1:"

# Salted SHA-256[:24] digests of lowercased forbidden substrings, grouped by character length.
DENY_SUBSTRING_HASHES_BY_LEN: dict[int, frozenset[str]] = {
    5: frozenset(
        {
            "1508c6d12525e58f0f5f64d0",
            "15e4735a95aff3f3dd0c57f2",
            "1bc015bc94e6b876a0c9a41a",
            "3ad7545afab13b9072ead677",
            "8d735d976b7b0266dde8e24f",
            "e8b827d4820aa4e092e25353",
            "fab988b7fc0a1114cf4a9ff6",
        }
    ),
    6: frozenset(
        {
            "755d524d2aa6370c69209973",
            "9a9c9f1cf09493a7cbdc739f",
            "bb3f92318068522b7a04b111",
            "ce19c495b08ee4e795901585",
        }
    ),
    7: frozenset(
        {
            "17dded9ba3e913de1e3a9897",
            "a5fa72d627542eac6e6b06df",
            "e6d4bbf8bcc8d9ae7d455e42",
        }
    ),
    8: frozenset(
        {
            "10a0113e8fb696fc00d75b8c",
            "23ff3b02d472904ecf7b6823",
            "31f106920802ab909d89137a",
            "326205628ac6f6f63c3d1900",
            "32b41b242ef6046e5e35dd76",
            "4f7751a64d32246d48ee2fbf",
            "5ae4c5973374fed9a2b45d17",
            "79d0b22c232dc1bedcc984dd",
            "9ac340bf1f77508ab1cd64c2",
            "a3c474ecd6f220b11a409b89",
            "a87393d090b7cea95666baec",
            "ab1583d0ed202f641047f4ef",
            "b39376b516637676b8332731",
            "f2228436c492b5932431a03e",
            "f44db63c89e2bb9e2da435b8",
        }
    ),
    9: frozenset(
        {
            "44899eb89fcbd72f970fb89b",
            "528ae691458bccfa7e37e235",
            "6496da05bdde1cfb6ad2afb6",
            "740dc96dd61637b1c769b8f6",
            "b6570793450ab33db5ad0ef0",
            "c46b13d1b2449c8c64070908",
        }
    ),
    11: frozenset(
        {
            "01c6fa3c5cabb41f8cad44c0",
            "da59bbde70bf727c7c895719",
        }
    ),
    12: frozenset(
        {
            "7d2c56d7b7f1ae562c595570",
            "8b7dd19a36de20ec0cb5c464",
        }
    ),
    13: frozenset(
        {
            "43c9d2a95654740ea3a60cee",
            "4c9d986cd44ad7b2e49bd331",
            "95001687b703ca7b11363f64",
            "9a0f4fcf1d49783f17656ed3",
            "f808da08bd9145723a9fde57",
        }
    ),
    14: frozenset(
        {
            "233f86f4a82ec7982cd1833b",
            "2eee6f9251316158595fceb2",
            "d9cc2be4fbdda2598012c6a7",
        }
    ),
    15: frozenset(
        {
            "a113cf8d81b8c703c620ca7e",
        }
    ),
    16: frozenset(
        {
            "611f6279377997a44cc107d8",
            "aa7f49b05034d931b777ac37",
        }
    ),
}

# Salted SHA-256[:24] digests of lowercased alphanumeric word tokens.
DENY_WORD_TOKEN_HASHES: frozenset[str] = frozenset(
    {
        "1c41a14c4553294bfa7e1528",
    }
)

STRUCTURAL_DENY_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("INTERNAL_TRACKER_TAG", re.compile(r"\bTRK-\d+\b", re.IGNORECASE)),
    ("INTERNAL_FINDING_TAG", re.compile(r"\bK\d{2,3}\b", re.IGNORECASE)),
    ("INTERNAL_XO_CODE", re.compile(r"\bXO-(?:\d{2,3}|MC|DOMMC|QUAL|EmptyVM|Layer\d|PilotVM)\b", re.IGNORECASE)),
    ("LOCAL_HOST_PATH", re.compile(r"\b[A-Za-z]:[\\/](?:Users|Gemini)\b", re.IGNORECASE)),
    (
        "REAL_GDRIVE_ID",
        re.compile(
            r"\b(?=1[A-Za-z0-9_-]{24,43}\b)(?=[A-Za-z0-9_-]*[G-Zg-z])"
            r"(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)"
            r"1[A-Za-z0-9_-]{24,43}\b"
        ),
    ),
)

COMMIT_TRAILER_RE = re.compile(r"^\s*(?:Co-Authored-By|Generated-By|Generated-with)\s*:", re.IGNORECASE | re.MULTILINE)
WORD_TOKEN_RE = re.compile(r"[a-z0-9]+")


def _digest(token_lower: str) -> str:
    return hashlib.sha256((SALT + token_lower).encode("utf-8")).hexdigest()[:24]


def _redact(token: str) -> str:
    if len(token) <= 2:
        return "**"
    return f"{token[0]}***{token[-1]} (len={len(token)})"


def scan_text(text: str, source_label: str) -> list[str]:
    """Scan a single text blob for hashed denylist substrings/words and structural patterns."""
    findings: list[str] = []
    lower = text.lower()

    matched_substrings: set[str] = set()
    for length, digests in DENY_SUBSTRING_HASHES_BY_LEN.items():
        if len(lower) < length:
            continue
        unique_windows = {lower[i : i + length] for i in range(len(lower) - length + 1)}
        for window in unique_windows:
            if _digest(window) in digests:
                matched_substrings.add(window)

    matched_words: set[str] = set()
    for tok in set(WORD_TOKEN_RE.findall(lower)):
        if _digest(tok) in DENY_WORD_TOKEN_HASHES:
            matched_words.add(tok)

    if matched_substrings or matched_words:
        for line_no, raw_line in enumerate(text.splitlines(), 1):
            low_line = raw_line.lower()
            for sub in sorted(matched_substrings):
                if sub in low_line:
                    findings.append(f"{source_label}:{line_no}: DENYLIST_SUBSTRING {_redact(sub)}")
            line_words = set(WORD_TOKEN_RE.findall(low_line))
            for word in sorted(matched_words):
                if word in line_words:
                    findings.append(f"{source_label}:{line_no}: DENYLIST_TOKEN {_redact(word)}")

    for rule_name, pattern in STRUCTURAL_DENY_PATTERNS:
        for line_no, raw_line in enumerate(text.splitlines(), 1):
            m = pattern.search(raw_line)
            if m:
                findings.append(f"{source_label}:{line_no}: {rule_name} {_redact(m.group(0))}")

    return findings


def list_repository_files(repo_root: Path) -> list[Path]:
    """Return git-tracked files plus untracked non-ignored working-tree files."""
    files: set[Path] = set()
    git_dir = repo_root / ".git"
    if git_dir.exists():
        proc = subprocess.run(
            ["git", "-C", str(repo_root), "ls-files", "--cached", "--others", "--exclude-standard"],
            text=True,
            capture_output=True,
            check=False,
        )
        if proc.returncode == 0:
            for rel in proc.stdout.splitlines():
                rel = rel.strip()
                if rel:
                    p = repo_root / rel
                    if p.is_file():
                        files.add(p)
    if not files:
        for p in repo_root.rglob("*"):
            if p.is_file() and ".git" not in p.parts and "__pycache__" not in p.parts:
                files.add(p)
    return sorted(files)


def verify_repository(repo_root: Path) -> tuple[list[str], int, bool]:
    """Verify all files and git history under repo_root.

    Returns (findings, scanned_file_count, git_log_scanned).
    """
    findings: list[str] = []
    files = list_repository_files(repo_root)

    for path in files:
        rel = path.relative_to(repo_root).as_posix()
        raw = path.read_bytes()
        if raw.startswith(b"\xef\xbb\xbf"):
            findings.append(f"{rel}:1: UTF8_BOM file starts with UTF-8 BOM")
        if b"\r" in raw:
            findings.append(f"{rel}:1: CRLF_DETECTED file contains CR (\\r) bytes; LF required")
        text = raw.decode("utf-8", errors="replace")
        findings.extend(scan_text(text, rel))

    git_log_scanned = False
    if (repo_root / ".git").exists():
        head_check = subprocess.run(
            ["git", "-C", str(repo_root), "rev-parse", "--verify", "HEAD"],
            text=True,
            capture_output=True,
            check=False,
        )
        if head_check.returncode == 0:
            log_patch = subprocess.run(
                ["git", "-C", str(repo_root), "log", "-p", "--all"],
                text=True,
                encoding="utf-8",
                errors="replace",
                capture_output=True,
                check=True,
            )
            git_log_scanned = True
            findings.extend(scan_text(log_patch.stdout, "git-log-patch"))

            log_bodies = subprocess.run(
                ["git", "-C", str(repo_root), "log", "--all", "--format=%H%n%B%n---END-COMMIT---"],
                text=True,
                encoding="utf-8",
                errors="replace",
                capture_output=True,
                check=True,
            )
            if COMMIT_TRAILER_RE.search(log_bodies.stdout):
                findings.append("git-log-commits:1: COMMIT_TRAILER forbidden attribution trailer in commit message")

    return findings, len(files), git_log_scanned


def main() -> int:
    repo_root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
    findings, file_count, git_log_scanned = verify_repository(repo_root)
    log_status = "scanned" if git_log_scanned else "no commits yet"
    if findings:
        print(f"BRAND-FREE CHECK: FAIL ({len(findings)} finding(s) across {file_count} files; git log: {log_status})")
        for item in findings:
            print(f"  X {item}")
        return 1
    print(f"BRAND-FREE CHECK: PASS (0 matches across {file_count} files; git log: {log_status})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
