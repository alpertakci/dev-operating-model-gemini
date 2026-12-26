---
trigger: always_on
description: DOM-G Blind-Review Protocol v4.3-G (Part 2 of 2) — Review Levels, Rulebook Review, Round Limits, Stuck Reviews, Evidence Gate Spec, Lead Handling, Honest Limits, and Adoption.
---

# Blind-Review Protocol v4.3-G — Part 2 (Levels, Rounds & Evidence Gate)

<!-- DOM-G BLIND-REVIEW PROTOCOL v4.3-G (Part 2) · v1.2 · Owner: DOM-MC · Companion to blind-review-part1.md. Together they form the complete DOM-G Blind-Review Protocol v4.3-G. -->

## 6 · Review levels — sized to risk, set by the files a PR changes

The review level is computed deterministically from `git diff --name-only <BASE>...<HASH>` against three committed lists in the repository: the **low-risk list**, the **high-risk list**, and the **QE list**. The project also declares one **scope path**. **Nobody declares the level**: the server-side `evidence-gate` computes it so the author never rates its own change. Verdict files (`reviews/**`) and a newly added scope file under the scope path are excluded from the level computation; modifying or deleting an existing scope file counts.

| Level | When | Review required |
|---|---|---|
| **0 · no seats** | every changed file is on the low-risk list | none; CI runs, and the gate passes with no verdict files |
| **1 · standard** | anything else | `QA` and `SA`; plus `QE` when any path on the project's QE list is touched |
| **2 · high-risk** | any changed file is on the high-risk list | `QA`, `SA`, and `QE` where due; **`SA` re-runs on every correction round** |

- **Low-risk list:** Documents that nothing executes or obeys. Never include lockfiles, manifests, seat files, rules files, scope/acceptance files, project instructions, or production runbooks (lockfile-only PRs are handled by the gate's built-in lockfile rule below, never via `low-risk.paths`).
- **Lockfiles:** A lockfile-only PR is level 0 ONLY when CI verifies both: (a) every changed entry's integrity hash equals the upstream registry's hash for that version, and (b) every new version was published at least **7 days** earlier. A security fix requiring a newer release is level 1 with `SA` alone, one round. Until CI runs both checks, lockfile-only PRs are level 1 with `SA` alone, one round. A mixed PR touching a lockfile plus any other path is never level 0 (`evidence-gate` enforces this in code regardless of `low-risk.paths`).
- **Manifests** (`package.json`, `requirements*.txt`, `pyproject.toml`, `Cargo.toml`, `go.mod`) are **level 1 at minimum** (enforced in `evidence-gate` code regardless of `low-risk.paths`), even when only version numbers move.
- **High-risk list floor (hard-coded in `evidence-gate` AND asserted by `dom-g-rule-check` in every DOM-G repository):**
  - Rulebook: `.agents/**`, `AGENTS.md`, `GEMINI.md`, `.claude/**`, `CLAUDE.md`, project instruction docs
  - CI & gate: `.github/**`, the evidence gate's own code wherever it lives, all three path lists, the scope-path file, and any open-PR switch list (§10)
  - Hooks & runtime pin: `.githooks/**`, `.nvmrc`
  - Security & state: authentication/authorization/security code, database migrations, and project-specific guard files.
- **QE list:** Names UI/API/runtime paths that make `QE` due. Protected identically to the low-risk and high-risk lists.
- **Changing the lists:** Raising review (adding to high-risk or QE, removing from low-risk) goes through a level-2 PR. Lowering review (adding to low-risk, removing from high-risk or QE, changing scope path, adding to switch open-PR list) ALSO requires explicit **operator ratification**.
- **Fail closed:** Unlisted file -> level 1. Unreadable low-risk or high-risk list -> level 2. Unreadable QE list -> `QE` due.

### Rulebook changes — reviewed from `<BASE>`'s seat definitions
For any PR modifying `.agents/**`, `AGENTS.md`, or `GEMINI.md`:
- The TL spawns reviewers from a **fresh `agy` session started in a checkout at `<BASE>`**, not the PR branch.
- That session's first commands, recorded verbatim in the PR, are:
  - `git rev-parse HEAD`
  - `git diff --quiet <BASE> -- .agents/ AGENTS.md GEMINI.md; echo "exit=$?"` showing `exit=0`
  - Followed by §2's constitution proof from the same session.
- When DOM or the PC supplied the full file text, the PC also verifies the committed SHA-256 matches the supplied hash.
- **Checkout mechanism (chosen and proven once per VM):** either a second clean clone kept on `main` with its own `agy` session, or the operator switching the working checkout to `<BASE>` and back.
- **Fallback:** If the `<BASE>` mechanism is unproven or fails on a PR, seats run from the PR's definitions, the PR records the check showing `exit=1`, and **the operator reads the rulebook diff directly before merging** (the operator's verbatim yes with clock time recorded in the PR).
- **Ratified-hash bypass:** A rulebook file whose committed SHA-256 equals that of a DOM-G file the operator already ratified word-for-word (`dom-standard.md`, `blind-review-part1.md`, `blind-review-part2.md`, core `AGENTS.md`) needs neither the `<BASE>` session nor an extra operator diff read — the hash proves exact identity.

## 7 · Round limit, append-only verdicts, and stuck reviews

- **Valid round:** One verdict from one seat on one commit whose `RANGE:` ends at `<HASH>`, where `git merge-base <verdict-base> <HASH>` equals `git merge-base <base-branch-tip> <HASH>`, and `<verdict-base>` is an ancestor of `<base-branch-tip>`. A verdict failing either check counts as neither a round nor a verdict; the gate rejects it.
- **Reviewed commit:** A verdict on `<HASH>` covers the PR head when `<HASH>` is on the PR branch and `git diff --name-only <HASH> <head>` contains ONLY safe low-risk paths and `reviews/**`. Later low-risk or verdict-only commits do not invalidate valid verdicts.
- **Correction rounds:** Round 1 always runs at full strength. A correction round moving no product code (no path off the low-risk list) is re-read only by the seat that raised the finding; a round touching any high-risk path re-runs `SA` regardless.
- **Round limit & stuck definition:** At most **2 rounds per seat per PR** — a 3rd round is allowed ONLY when round 2 closed every earlier `blocking` finding and `BLOCK`ed solely on a newly discovered blocker. A review is **stuck** when:
  1. Any seat marks one of its own earlier `blocking` findings `open` in `PRIOR:`; OR
  2. Its 3rd round returns `BLOCK`.
  An open `non-blocking` finding is marked `routed` (follow-up or board item) and never makes a review stuck. From round 2 onward, any finding needing no product-code change is recorded and `routed`, not re-reviewed.
- **Append-only verdicts & void files:** The gate turns red if a PR modifies, deletes, or moves any previously committed verdict, stuck-note, or decision file. To void or retire a verdict (location-leg violation, constitution/spawn failure, or operator ruling removing the guarded code), commit a new non-empty file `reviews/<HASH>-<seat>-void.md` naming the reason or ruling (paired with an existing verdict on a PR commit). Voiding retires the broken verdict's findings, **subject to strict caps**: at most **1 voided verdict per seat per PR**, and voided verdicts still count toward the hard per-PR total-round ceiling (**3** total rounds without `FIX-FINAL`, **4** with `FIX-FINAL`).
- **Stuck review route:** The TL stops and writes `reviews/<HASH>-stuck.md` in plain English (no code): what remains open, what could go wrong and how likely, what fixing costs, and the TL's proposal. The TL reports this note verbatim to the operator, who relays it to the PC and steps in when appropriate.
- **PC stuck decisions (one-line reason):**
  - **`FIX-FINAL`:** Fix lands; the blocking seat gets one final round. If that round `BLOCK`s, only `ACCEPT` or `SPLIT` remain (never a second `FIX-FINAL`).
  - **`ACCEPT`:** Finding stands with its reason in the decision file and PR body. **`ACCEPT` applies ONLY to seats the gate itself computed as stuck, requires a committed `reviews/<HASH>-stuck.md` note, and on an `SA` `BLOCK` or any level-2 PR requires an active GitHub `APPROVED` review on the PR head commit from the configured operator login (`.github/evidence-gate/operator-login.txt`).**
  - **`SPLIT`:** Return the PR to be split into smaller items.
- **Decision file:** PC relays the text + SHA-256; TL commits it byte-for-byte as `reviews/<HASH>-decision.md` starting `DECISION: FIX-FINAL | ACCEPT | SPLIT` and records its SHA-256 in the PR. (For Level-1 non-`SA` stuck `ACCEPT`, the decision file is instructed; for `SA` `BLOCK` or Level-2 `ACCEPT`, server-side GitHub PR review approval by the operator login is `ENFORCED` by `evidence-gate`.)

### Required `evidence-gate` CI behavior (`ENFORCED`, server-side fail-closed)
Every DOM-G repository runs one shared `evidence-gate` required check on `main` that MUST:
1. Compute the PR level (`0`/`1`/`2`) and `QE` due status from changed files + the hard-coded floor/manifest/lockfile rules + the three lists (excluding `reviews/**` and a newly added scope file); fail closed on unreadable lists or GitHub API file/commit truncation caps.
2. Pass level 0 with zero verdict files.
3. For levels 1 and 2, require every due seat's latest non-void verdict on a commit from which PR head differs only in safe low-risk paths and `reviews/**`, with a valid merge-base `RANGE:`.
4. At level 2, require `SA`'s latest verdict on a commit no earlier than any other due seat's latest verdict.
5. Parse `SCOPE:`: allow `none` only on lockfile/manifest-only PRs, require all due seats' `SCOPE:` lines to agree under `<scope-path>`, and verify the declared SHA-256 directly against the committed `<SCOPE>` file bytes at the reviewed commit.
6. Count each seat's rounds, parse `PRIOR:` and finding IDs, and fail closed if: an earlier `blocking` finding is marked `open`, a `PRIOR:` entry alters an earlier finding's blocking mark, a `blocking` finding is marked `routed`, a 3rd round follows a passing 2nd round, or the round limit is exceeded.
7. Fail closed on any edited, deleted, or moved verdict, stuck-note, or decision file; enforce void limits (at most 1 non-empty paired `-void.md` per seat per PR on a PR commit; voided verdicts count toward the hard total-round ceiling of 3 without `FIX-FINAL`, or 4 with `FIX-FINAL`).
8. On a gate-computed stuck seat (never a non-stuck round-1 `BLOCK`), pass only on `FIX-FINAL`'s passing round or a valid `ACCEPT` decision file paired with a non-empty `reviews/<HASH>-stuck.md` note — and on `SA` `BLOCK` or any level-2 PR, require an active GitHub `APPROVED` review on PR head from the configured operator login.
9. Print the computed level and the exact file(s) that triggered it.

## 8 · Lead handling rules

- **Constitution before verdicts:** Prove §2 before trusting the first verdict of a constitution; include output in close report. Constitution failure = spawn failure, never roll back verified code.
- **Spawn order:** Spawn read-only reviewers (`QA`, `SA`) in parallel. Spawn `QE` (which may write inside the test tree) **after** read-only seats return so worktree diffs stay clean. Level 0 spawns none.
- **Post-review location-leg check:** After every reviewer returns, TL runs `git status --porcelain` and `git diff --name-only` (V1 verbatim). Any touch outside `reviews/` (for `QA`/`SA`) or test tree + `reviews/` (for `QE`) voids that verdict via `-void.md`.
- **Unlaundered relay:** Print each verdict verbatim (`cat reviews/<HASH>-<seat>.md`) into the PR/close report or link the committed file (V6). Never override a `BLOCK`; only route it. Missing verdict = no close.

## 9 · Honest limits

This protocol defends against drift, self-preference, and unverified claims — not deliberate lead fabrication across every instructed control; the operator's merge gate and server-side CI (`evidence-gate`, branch protection, `<agent-github-login>` token without workflow scope) are the fail-closed floor. Weights-level blind spots are shared across Gemini reviewers; tests, demonstrated reds, and the human gate cover that layer. The path lists, scope file hash, decision file, `<BASE>` checkout proof, and `seat_guard.py` hook are explicitly labeled where instructed or fail-open so no gap is hidden.

## 10 · Adoption & switch

- New DOM-G repositories adopt Protocol v4.3-G from commit 1: carry `dom-standard.md`, `blind-review-part1.md`, `blind-review-part2.md`, the three path lists, scope path, operator login, standing lines, `dom-g-rule-check`, and the shared v4.3 `evidence-gate` as required checks on `main`.
- The v4.3 `evidence-gate` is built **once** with full unit/corpus tests (passing both green and red fixtures), then copied unchanged into every subsequent DOM-G repository; only the three lists, scope path, seat prefix, operator login, and standing lines differ per project.

END DOM-G-BlindReviewProtocol-v4.3-G-Part2
