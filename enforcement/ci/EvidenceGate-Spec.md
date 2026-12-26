# DOM-G v4.3 Evidence Gate Specification (v1.2)

**Owner:** `DOM-MC` · **Status:** `v1.2` · **Protocol:** Blind-Review Protocol v4.3-G (`blind-review-part2.md` §7) · **Implementation Rule:** Build **once** with a full red/green fixture corpus, then copy unchanged into every DOM-G repository (only the three path lists, scope path, seat prefix, operator login, and standing-lines file differ per repository).

---

## 1. Repository Layout (Project-Configured Inputs)

Every DOM-G repository carries these files under `.github/evidence-gate/` (all on the hard-coded mandatory high-risk floor):

- `low-risk.paths` — glob patterns for Level-0 non-executable docs (never rules, seats, scopes, runbooks, manifests, or lockfiles).
- `high-risk.paths` — mandatory floor (`.agents/**`, `AGENTS.md`, `GEMINI.md`, `.claude/**`, `CLAUDE.md`, `.github/**`, `.githooks/**`, `.nvmrc`, `scripts/evidence-gate*`, `scripts/check-dom-g-rules*`, auth/security/migrations) + project-specific sensitive paths.
- `qe.paths` — glob patterns for UI/API/runtime paths that make `<px>-qe` due.
- `scope-path.txt` — single line naming the directory for committed `<SCOPE>` files (e.g., `docs/scopes/`).
- `seat-prefix.txt` — optional single line naming the repository's seat prefix (e.g., `px`).
- `operator-login.txt` — single line naming the sole operator's GitHub login authorized to submit PR `APPROVED` reviews for Level-2 / `SA` `ACCEPT` decisions.
- `standing-lines.md` — PC-authored standing lines pasted verbatim into the §5 spawn template (empty if none).

## 2. Deterministic Checks (All Fail-Closed)

1. **Level computation & built-in floor:** Inspect `git diff --name-only <BASE>...<HEAD>`, excluding `reviews/**` and any newly added file under `<scope-path>`. Modifying or deleting an existing scope file counts.
   - Any unreadable list file -> **Level 2** (`QE` due if `qe.paths` unreadable).
   - Any file matching the **built-in mandatory high-risk floor** (`.agents/**`, `AGENTS.md`, `GEMINI.md`, `.claude/**`, `CLAUDE.md`, `.github/**`, `.githooks/**`, `.nvmrc`, `evidence-gate*`, `check-dom-g-rules.*`) OR `high-risk.paths` -> **Level 2** (`QA`, `SA`, plus `QE` if `qe.paths` matched). No omission or `!` negation in `high-risk.paths` can exempt a floor path.
   - Lockfile-only PR -> **Level 0** ONLY when both lockfile integrity + 7-day release-age CI checks pass; otherwise **Level 1 (`SA` alone, 1 round)**.
   - Lockfiles and manifests (`package.json`, `pyproject.toml`, `requirements*.txt`, `Cargo.toml`, `go.mod`, etc.) are **never low-risk** on mixed or manifest PRs, even if matched by `low-risk.paths`.
   - All remaining files matching `low-risk.paths` -> **Level 0** (pass with zero verdict files).
   - Anything else -> **Level 1** (`QA`, `SA`, plus `QE` if `qe.paths` matched).
   - Always print the computed level and exact triggering file(s).
2. **Append-only verdict, stuck-note, and decision integrity:** Inspect PR commits against `<BASE>`; fail closed if any commit modifies, deletes, or moves an earlier `reviews/<HASH>-<seat>.md`, `reviews/<HASH>-stuck.md`, or `reviews/<HASH>-decision.md` file. Treat any verdict paired with a non-empty `reviews/<HASH>-<seat>-void.md` on a PR commit as retired, **subject to strict void caps**: at most **1 voided verdict per seat per PR**, no orphan `-void.md` without a matching verdict file, and voided verdicts count toward the hard per-PR total-round ceiling (**3** total rounds without `FIX-FINAL`, **4** with `FIX-FINAL`).
3. **Reviewed commit & valid `RANGE:`:** For every due seat, locate its latest non-void verdict on commit `<H>` where `<H>` is on the PR branch and `git diff --name-only <H> <HEAD>` contains ONLY safe low-risk paths (never floor, high-risk, lockfile, or manifest paths) and `reviews/**`. Verify `RANGE:` ends at `<H>`, `git merge-base <verdict-base> <H> == git merge-base <base-tip> <H>`, and `<verdict-base>` is an ancestor of `<base-tip>`.
4. **Level-2 `SA` freshness:** At Level 2, `SA`'s latest non-void verdict commit must be no earlier than any other due seat's latest verdict commit.
5. **`SCOPE:` consistency & committed SHA-256 verification:** Parse `SCOPE:` from every due seat's latest verdict. Reject `none` unless all non-`reviews/**` changed files are lockfiles/manifests. Require every due seat's `SCOPE:` line to match, lie under `<scope-path>`, and hash (SHA-256) directly to the committed `<SCOPE>` file bytes at the reviewed commit `<H>`.
6. **Round counts, `PRIOR:`, and stuck state:**
   - Parse findings (`F1`, `F2`, ...) and their original `blocking` / `non-blocking` marks across all non-void rounds per seat.
   - Fail closed if any `PRIOR:` entry changes an earlier finding's blocking mark or marks a `blocking` finding `routed`.
   - Fail closed if a seat enters a 3rd round after a passing 2nd round, exceeds 2 rounds while stuck (without `FIX-FINAL`), exceeds 3 rounds total (without `FIX-FINAL`), or marks an earlier `blocking` finding `open` (stuck).
7. **Stuck PR resolution (`reviews/<HASH>-stuck.md` + `reviews/<HASH>-decision.md`):**
   - `DECISION: ACCEPT` is honored **ONLY** for seats the gate itself computed as `stuck` (never a non-stuck round-1 `BLOCK`), AND **ONLY** when a non-empty `reviews/<HASH>-stuck.md` note is committed on the PR branch.
   - Whenever `SA` is stuck/blocking OR the PR is Level 2, `DECISION: ACCEPT` requires an **active GitHub `APPROVED` Pull Request review on the PR head commit** from the configured operator login (`.github/evidence-gate/operator-login.txt`) — never a spoofable text line inside `decision.md`.
8. **API truncation protection:** Fail closed if GitHub's `/commits/{sha}` or `/compare/{base}...{head}` response reaches the 300-file truncation cap, or if returned PR files/commits counts are fewer than `pull.changed_files` / `pull.commits`.

## 3. Required Fixture Corpus (Before First Merge)

The shared `evidence-gate` ships with unit tests (`evidence-gate.spec.mjs`) proving both GREEN and RED for every rule above:
- Level 0 doc-only pass; Level 1 standard pass/missing-seat red; Level 2 high-risk + stale-SA red; unreadable list fail-closed red;
- Built-in floor immunity to `!` negation; mixed lockfile+doc and manifest under `*.json` Level-1 enforcement;
- Scope hash mismatch between seats, `none` on code PR, and direct committed `<SCOPE>` SHA-256 mismatch / missing file;
- Append-only verdict/stuck/decision edit/delete red + single `-void.md` recovery green + >1 void per seat red, orphan `-void.md` red, >3 total rounds (including voids) without `FIX-FINAL` red, and 4 total rounds with `FIX-FINAL` green;
- Re-marked blocker in `PRIOR:` red; `blocking` marked `routed` red; 3rd round after passing 2nd round red; post-verdict QE test file red;
- Stuck-review open blocker red; `ACCEPT` on non-stuck round-1 BLOCK red; `ACCEPT` without `-stuck.md` red; `ACCEPT` on Level-2 / `SA` with self-written `OPERATOR_APPROVAL:` line red; `ACCEPT` on Level-2 / `SA` with stale/dismissed/agent review red; `ACCEPT` with active GitHub `APPROVED` review from operator on head commit green;
- `runGate` end-to-end GitHub REST API wiring + step-summary pass, and fail-closed rejection at GitHub's 300-file commit/compare cap.

END DOM-G-EvidenceGate-v4.3-Spec
