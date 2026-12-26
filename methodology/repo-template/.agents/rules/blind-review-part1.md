---
trigger: always_on
description: DOM-G Blind-Review Protocol v4.3-G (Part 1 of 2) — Guards, Constitution Proof, Enforced vs Instructed, PreToolUse Write Gate, and Fixed Spawn Template.
---

# Blind-Review Protocol v4.3-G — Part 1 (Guards & Spawn Template)

<!-- DOM-G BLIND-REVIEW PROTOCOL v4.3-G (Part 1) · v1.2 · Owner: DOM-MC · Split cleanly across part1.md and part2.md to stay well below Antigravity's 24,000-byte per-file truncation cap. Both files carry trigger: always_on and are read together as one protocol. -->

## 1 · The three guards (all load-bearing; skipping any re-opens self-review)

1. **Blind, rubric-only spawn.** The reviewer subagent receives ONLY the fixed template in §5 — never the author's claims, the build report, the lead's framing, or who wrote the code. The TL fills the `<>` slots and changes nothing else; a TL-improvised review prompt is the contamination vector this template removes. A project's standing lines (§5) are written by the PC, kept in one committed file, and carried word for word with only the template's own slots filled; they may add constraints, never remove one.
2. **Reviewer reads ground truth itself.** The diff from disk (`git diff <BASE>...<HASH>`), files, and tests — never a summary handed down.
3. **Unlaundered verdict.** The reviewer writes its own artifact to `reviews/<HASH>-<seat>.md`; the lead relays the path and pastes the verdict verbatim or links it, never re-authoring or summarizing it into the close.

## 2 · Constitution — proving the grant before the review counts

**A seat file is a claim, not a control.** A declared `tools:` allowlist in `.agents/agents/<seat>.md` is not enforced unless Antigravity actually parsed the definition — and **a parse failure can be silent**: the seat fails to register as a type, or falls back to a broader built-in agent type (`self`), silently inheriting file-write tools while the file, verdict, and gates all look normal.

- **Precondition — frontmatter at byte 0.** A seat definition's `---` opens the file at byte 0: no comment, no blank line, no UTF-8 BOM. Provenance comments go **below** the closing `---`. CI (`dom-g-rule-check`) verifies this on every PR.
- **Prove from the live harness, never from the file.** At constitution time (first use in a repo, or after any `agy` CLI / rulebook upgrade), confirm the seat registered under its exact `name:` in Antigravity's available subagents list and inspect its resolved tool declarations in the subagent's live `transcript.jsonl`. A file stating `tools: [read_file, run_command]` is intent; a live subagent transcript / tool-schema check showing `write_file` and `edit_file` absent is proof (V1).
- **The proof surface is itself a substrate claim — verify it, don't assume it.** Record the exact `agy` version and command/transcript surface used to prove constitution.
- **Resolved != declared.** Where Antigravity's resolved tool list differs from `.agents/agents/<seat>.md`, the resolved grant governs and the difference is recorded in the project ledger.
- **Grades of proof, weakest to strongest:**
  1. Subagent list / spawn record shows the seat resolved to its exact custom `TypeName` (never `self` or generic fallback).
  2. Historical spawn records confirm the same across runs.
  3. **The restricting tool (`write_file`, `edit_file`) is absent from the resolved tool schema** — it cannot be invoked, so there is no error string to mimic. *Strongest; standard for `QA` and `SA`.*
  4. Where a tool is present but scope-restricted (`QE` test-tree writes, `seat_guard.py` path locks), a **witnessed refusal**: one attempt outside the grant, refusal recorded verbatim, once per constitution (the demonstrated-red form).

## 3 · Enforced vs instructed — label every reviewer property

Any assertion that a reviewer is read-only states, **per seat**, whether each vector is **`ENFORCED`** (the substrate cannot execute the action, fail-closed) or **`NORM`** (instructed prose or fail-open runtime hook).

- **Every `NORM` property carries a named compensating control** in the same breath, labeled *lead-verified, not tooling-enforced* (or *backed by CI*).
- **A compensating control needs a location leg and a content leg.**
  - *Location leg:* after every review, the TL runs `git status --porcelain` and `git diff --name-only` to verify the seat wrote nothing outside its sanctioned paths (`reviews/<HASH>-<seat>.md` for `QA`/`SA`; test tree + verdict for `QE`), reports the output verbatim (V1), and voids the verdict if product code was touched.
  - *Content leg:* any test a seat authors or modifies (`QE`) carries a **demonstrated red** (regress the guarded behavior, witness the failure, restore, witness the pass — both outputs V1) before its verdict counts.
- **Honest labeling of Antigravity reviewers:**
  - Absence of `write_file` and `edit_file` from `QA` and `SA` (`tools: [read_file, run_command]`) is **`ENFORCED`** by Antigravity's tool schema once constituted.
  - `QA` and `SA` hold `run_command` so they can execute `git diff`, `git show`, `sha256sum`, test runs, and write their single verdict file `reviews/<HASH>-<seat>.md`. Frontmatter cannot path-scope shell redirection inside `run_command`, so "writes only under `reviews/` via shell" is a **`NORM`** (best-effort `seat_guard.py` shell guard in §4 + TL location-leg `git status`/`git diff` check [*lead-verified, not tooling-enforced*] + operator-only merge on `main` [`ENFORCED`]). Note: `evidence-gate` verifies verdict presence, append-only integrity, range, scope hash, and round limits — it does **not** check which seat authored a commit or file.
  - `QE` holds `tools: [read_file, write_file, edit_file, run_command]` to author E2E tests in the test tree. Its test-tree-only write boundary (`tests/**`, `e2e/**`, and strictly its own `reviews/<HASH>-<seat>(-void)?.md` verdict files) is guarded live by root-owned `seat_guard.py` (§4, `NORM`, fail-open on crash) and backed by TL post-review location-leg `git diff` (*lead-verified*) + operator-only merge on `main` (`ENFORCED`).

## 4 · Second layer — root-owned `PreToolUse` write gate (`seat_guard.py`)

On every Ubuntu 24.04 DOM-G build VM, root installs `~/.gemini/config/hooks.json` (`root:root 644`, `"matcher": ".*"` so every tool call reaches the guard) and applies `chattr +i` to `~/.gemini`, `~/.gemini/config`, and `~/.gemini/config/hooks.json` after pre-creating `agy`'s writable subdirectories, pointing to `/usr/local/lib/dom-g/seat_guard.py` (`root:root 755`, zero environment-variable test/bypass switches). Both the guard and the `~/.gemini` + `~/.gemini/config` directory lock must be verified live past a forced OAuth token refresh on every provisioned build VM (`agy v1.6.3+`).

- **How identity is resolved:** `seat_guard.py` reads `conversationId` and `rootConversationId` from the `PreToolUse` stdin payload. When `conversationId != rootConversationId`, it looks up the spawned subagent's exact `TypeName` strictly from the root session's `transcript.jsonl`. Malformed stdin or audit-log write failure returns `deny`.
- **What `seat_guard.py` blocks live:**
  1. Any non-read-only tool call (including `write_file`, `edit_file`, `create_file`, `manage_task`, and `send_message`) from `QA`, `SA`, or any **unrecognized / generic fallback** subagent type (closing silent-parse-failure, unknown-tool, and reviewer-to-reviewer channel escapes; normal subagent-to-TL return reporting still completes automatically without `send_message`).
  2. Any tool outside the explicit writer allowlist (`read_file`, `run_command`, file-write tools) from `QE` or `CC` (including `manage_task` and `send_message`), and any file-write tool call from `QE` targeting a path outside `tests/**`, `e2e/**`, or strictly its **own** verdict files (`reviews/<HASH>-<seat>(-void)?.md`).
  3. Any subagent (`CC`, `QE`, `QA`, `SA`, `unknown`) file-write call targeting protected control files (`.agents/**`, `AGENTS.md`, `GEMINI.md`, `.claude/**`, `CLAUDE.md`, `.github/**`, `.githooks/**`, `.nvmrc`, `evidence-gate*`, `check-dom-g-rules*`), plus any `CC` write under `reviews/**`. Rulebook or workflow edits occur only from the root TL session under `dom-standard.md` §3/§6.
  4. Best-effort (`NORM`) shell guard on `QA`/`SA`/`unknown` `run_command` calls blocking obvious mutating commands (`git commit/push/reset/add/apply`, mutating `git stash`, `gh pr merge`, `rm`/`mv`/`sed -i`, piped `tee`) without blocking plain reads (`git diff -- .agents/`, `grep tee`, `git stash list`/`show`).
  5. Appends every decision (allowed and blocked) to root-managed append-only `/var/log/dom-g/seat-guard.jsonl` (`chattr +a`); denies the tool call if logging fails.
- **Honest limits:** Locking `~/.gemini`, `~/.gemini/config`, and `~/.gemini/config/hooks.json` with `chattr +i` blocks renaming the hook path (proven compatible past live OAuth token refresh on `agy v1.6.3`). However, the lock fixes one path (`/home/<builduser>/.gemini/config/hooks.json`): a process started with a different `HOME` reads a different `hooks.json`, and `seat_guard.py`'s `Path.home()` transcript lookup follows `HOME`. Even when path-locked, user-level `hooks.json` **fails open if the script crashes or times out**, and shell redirection/interpreters inside `run_command` cannot be completely blocked by regexes. Therefore `seat_guard.py` is an active runtime guard (`NORM`), backed by fail-closed OS egress firewall + `/etc/antigravity/admin_settings.json` + TL location-leg `git diff` + GitHub server-side `evidence-gate` & operator-only `main` merge (`ENFORCED`).

## 5 · Fixed spawn template (one subagent per seat, at the PR's level, Part 2 §6)

Spawn each due reviewer via `invoke_subagent` using its exact committed `TypeName` (`<px>-qa`, `<px>-sa`, `<px>-qe`), passing ONLY the prompt below with `<>` slots filled:

```
You are <SEAT> — apply your seat definition at .agents/agents/<seat-file>.md and its rubric.
Review commit <HASH> on branch <BRANCH>, against base <BASE>. The change under review is
`git diff <BASE>...<HASH>`: everything the branch changed since it left <BASE>, whether <HASH> is a
single commit, the last of several, or a merge. This prompt is your entire input: you have no author
identity, no build report, and no claims about the work — do not request or accept any.
What the change was meant to do is in <SCOPE>: read it with `git show <HASH>:<SCOPE>` and check that
its SHA-256 is <SCOPE-SHA>; if it differs, write BLOCK with that as your only finding. (Where both
read "none", there is no scope file: skip this check.)
Read the ground truth yourself: `git diff <BASE>...<HASH>`, plus any file or test you need. Run what
you need to run (tests, greps, the app where your seat requires it).
<STANDING LINES>
Write your verdict to reviews/<HASH>-<seat>.md containing:
  VERDICT: PASS | BLOCK
  RANGE: the exact range you diffed
  SCOPE: <SCOPE> and the SHA-256 you computed for it, or "none"
  FINDINGS: each with an ID (F1, F2, … numbered on from your earlier verdicts on this PR),
    file:line, severity, and "blocking" or "non-blocking" (or "none"); the verdict is BLOCK
    exactly when a finding is blocking
  EVIDENCE: each command you ran, on one line, with its result line copied from the command's own
    output (a test summary, an exit code the command printed, a match count), never written in
    your words; the full verbatim output only for the command that settles a finding
    (V1; "(no output)" written explicitly)
  PRIOR: on a correction round, each finding from your earlier verdicts on this PR (<PRIOR>),
    by its ID, with the severity and blocking mark it was given then, marked closed, open or
    routed (routed: still open but not blocking, left as a follow-up); "none" on a first round
Then report back exactly: "verdict written to reviews/<HASH>-<seat>.md" — nothing else.
```

### Template slot rules
- **`<BASE>`:** Full SHA of the PR's base-branch tip resolved by the TL at spawn (`git rev-parse origin/main` after fetch); identical for every seat on that round. Always three-dot diff (`<BASE>...<HASH>`). `RANGE:` sits directly after `VERDICT:`.
- **`<SCOPE>` & `<SCOPE-SHA>`:** Path of a committed file stating what the change was meant to do (Story acceptance criteria or short scope note), authored by the PC before the build — never the TL. PC relays the file + SHA-256 in kickoff; TL commits it byte-for-byte under the project's scope path before the build's first commit and copies PC's hash into `<SCOPE-SHA>`. Use `none` in both slots ONLY on a PR whose changed files (outside `reviews/**`) are all lockfiles or manifests; every due seat's `SCOPE:` line must agree.
- **Blocking mark & finding IDs (`F1`, `F2`, ...):** Every finding carries a sequential ID across that seat's verdicts on the PR and is marked `blocking` or `non-blocking`. `VERDICT:` is `BLOCK` iff at least one finding is `blocking`. A finding's blocking mark never changes in later rounds.
- **`<PRIOR>`:** Paths of that seat's own earlier verdict files on this PR, or `none`. In `PRIOR:`, each earlier finding is listed by ID with its original severity and blocking mark unchanged, marked `closed`, `open`, or `routed` (only a `non-blocking` finding may be `routed`).
- **`<STANDING LINES>`:** Project's fixed lines (e.g., no production reads, scratch folder, container naming), written by the PC in one committed file and pasted word for word by the TL (may use only `<HASH>`, `<SEAT>`, `<seat>`, `<BRANCH>`, `<BASE>`). Empty if none.

END DOM-G-BlindReviewProtocol-v4.3-G-Part1
