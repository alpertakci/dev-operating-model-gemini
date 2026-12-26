---
trigger: always_on
description: DOM-G Project Standard v1.2 — shared governance for repositories adopting Gemini/Antigravity DOM-G.
---

# DOM-G project standard

Version 1.2 · owner `DOM-MC` · shared governance standard for repositories adopting Gemini and Antigravity under DOM-G. Each project repository carries this file unchanged at `.agents/rules/dom-standard.md` from its switch to DOM-G. Where a project rule says otherwise, this file wins.

## 1. Who decides

- The operator decides how a project works. `DOM-MC` proposes. A project PC recommends.
- A PC never rules on GitHub accounts, tokens or permissions, credentials, models or effort, CI runtime versions, the review protocol's lists (Blind-Review Protocol §6), or this file. It sends its recommendation to `DOM-MC` and waits.
- Carrying out an update DOM has already ruled, such as moving `.nvmrc` to a Node security release, is not a ruling.
- A project differs from this file only by the operator's ruling, recorded in the DOM-G registry upon ratification and listed in §10.
- Why: when three PCs fill the same gap, they fill it three ways. One owner keeps the projects consistent.

## 2. GitHub access

- Agents push branches and open pull requests as `<agent-github-login>`. The operator's own GitHub login is never on a machine where agents run.
- One token per repository, held only by that project's build login:
  - A fine-grained token where GitHub allows one: Contents and Pull requests read and write; Workflows and Administration No access; any other permission read-only at most.
  - A classic token only where GitHub requires it for an outside collaborator: the `repo` scope, `read:org` if `gh` needs it, and never `workflow`.
- Only the operator merges into `main`. Agents never merge, approve, or push to `main`.
- Why workflow access stays off: a pull request that can change a workflow can rewrite the checks that judge it, including its own tests, scans, and the evidence gate.

## 3. Changing a workflow

A workflow is any file under `.github/workflows/`. To change one:

1. The TL makes the commit as the branch's only unpushed commit, does not push it, and reports its hash and `git show --stat` for it.
2. The operator turns workflow access on for that project's token: Workflows to Read and write on a fine-grained token, or the `workflow` scope on a classic one. If the organization asks the operator to approve the change, the operator approves it as its owner.
3. The TL pushes the branch and reports `git ls-remote origin <branch>` showing the same hash.
4. The operator turns workflow access off again.
5. The pull request goes through review under the Blind-Review Protocol, the evidence gate, and the operator's merge, as always.

A refused push is a Hard Stop. The TL never tries another route: not the GitHub contents API, not another token, not another account.

## 4. Node versions

- One file at the repository root holds the exact Node version: `.nvmrc`, one line, `X.Y.Z`. No `v`, no range, no major-only value.
- Every workflow sets up Node with `actions/setup-node` and `node-version-file: ".nvmrc"`. No workflow carries a `node-version:` line.
- The evidence gate's checkout includes `.nvmrc`.
- The project's build machines run the version in `.nvmrc`.
- A Node update is a change to `.nvmrc` alone. It needs no workflow change and no token change.
- `.nvmrc` is on the review protocol's high-risk list (§6). A pull request that changes it merges on its own, before other open pull requests.
- Why: a version typed into a workflow can change only through a workflow change, and a major-only value such as `24` runs whatever version GitHub's runner has cached, which can be below a security fix.

## 5. Models and reasoning tier

- Every Antigravity (`agy`) build session, coordinator session, and build seat runs **Gemini 4 Neon (`High`)** (`gemini-4-neon-high`) as the standard default. This includes research sessions, reviewers (`QA`, `SA`, `QE`), and helpers.
- Build seat files under `.agents/agents/` omit hardcoded model overrides so they inherit the session's model (`gemini-4-neon-high`). Every `agy` build-session start command explicitly pins the model (`--model gemini-4-neon-high`).
- **Escalation rule:** Escalate a single session to **Gemini 4 Carbon (`High`)** (`gemini-4-carbon-high`) ONLY on demonstrated struggle (two consecutive failed attempts on the same issue) or for an operator-approved standalone deep-reasoning task. Record the justification in the close report.
- **Prohibited:** Never run **Orchestrator** for any DOM seat or session. Never downgrade to Flash/Lite models for DOM build or review seats unless the operator rules a specific §10 exception.
- Application components that invoke an LLM at runtime (such as a backend worker service calling Vertex AI or the Gemini API) explicitly pin `gemini-4-neon` in their service config and enforce strict per-role tool removal + native JSON Schema validation.
- Every build report's usage line reports tokens and model breakdown directly from `transcript.jsonl` / `agy --output-format json`. Any unapproved model in the transcript is a finding the PC sends to `DOM-MC`.
- Only the operator changes the standard model or reasoning tier.
- Why: one uniform model removes a variable from every review and usage read, and `budget_watch.py` flags drift mechanically.

## 6. Writing `.agents/` and `AGENTS.md` files

- A seat writes `AGENTS.md` or `.agents/**` files only with `write_file` or `edit_file` — never through `run_command`, a script, or git plumbing.
- Every always-on rule file (`AGENTS.md`, `.agents/rules/*.md`) MUST remain strictly below **24,000 bytes** (Antigravity's truncation cap) and within the aggregate **20,000-token** always-on budget. CI (`dom-g-rule-check`) enforces byte and frontmatter limits automatically.
- Every seat file under `.agents/agents/*.md` MUST place its opening `---` frontmatter delimiter at **byte 0** (no BOM, no comment, no blank line above it).
- When DOM or the PC supplies a file's full text, the relay states its SHA-256 and the TL's committed file must match it. Otherwise the TL reports each changed file's SHA-256 after the edit.
- Any change under `.agents/**` or `AGENTS.md` is reviewed as a rulebook change under Blind-Review Protocol §6 (seats spawned from `<BASE>`'s definitions, with the protocol's ratified-hash bypass and fallback).
- A refusal by the harness, sandbox, or `seat_guard.py` is a Hard Stop. Containment is never loosened to get past a refusal.

## 7. Review and the evidence gate

- Review follows DOM-G's Blind-Review Protocol, carried unchanged across `.agents/rules/blind-review-part1.md` and `.agents/rules/blind-review-part2.md`.
- Every repository runs the **evidence gate** as a required status check on `main`, built once and copied unchanged, with the protocol's three path lists (`low-risk`, `high-risk`, `qe`) and scope path. The high-risk floor (§6) is the same in every repository, and no path on it is exempt.
- **CI test grouping (CI-split standard):** Where CI runs a selective test suite, keep selecting tests by what a PR changes, but group CI jobs by **measured runtime** (target `<= 25%` of job timeout, e.g. `<= 15 min` on a 60-min job limit) rather than growing a single app-area bucket. Verify inside CI that every selected test runs **exactly once** (fail closed on any mismatch), derive timings from CI's own results (never hand-edited files), never let PR branch files skip tests, fix order-dependent test failures at the root, and never mask slow groups by raising job timeouts.
- **External skills, plugins & MCP servers:** No external skill, plugin, or MCP server may be installed or enabled in any DOM-G workspace or build VM without explicit operator approval and entry in the project's §10 exceptions / governance registry (for example, an approved Drive relay plugin restricted to coordinator Desktop workspaces only).
- The lists change only as Protocol §6 says: raising review goes through an ordinary level-2 PR; lowering review also requires the operator's ratification.
- Why: the operator does not read code, so the gate is the one fail-closed server-side check that holds whatever an agent writes.

## 8. Relays, threads, and reports

- **Thread naming:** `<SEAT>-Th<NNN>` scoped by workspace — `MC-Th<NNN>` for `DOM-MC`, `PC-Th<NNN>` for project coordinators, and `<SEAT>-Th<NNN>` for specialist or build seats (no project prefix and no date). File and relay names keep full `<PROJ>-<SEAT>` prefixes and dates.
- **Relay file name:** `YYMMDD-HHMM-from-<SENDER>-to-<RECEIVER>-<topic>.md`.
- **Relay frame:** First line `# <SENDER> -> <RECEIVER> · <subject> · YYYY-MM-DD HH:MM <zone>` (configured project timezone, e.g., `UTC`). Next line `Read:` with the last `END` line received. Last line `END <SENDER> -> <RECEIVER> <topic>`, nothing after it.
- **Machine labels only:** Approved role labels such as `<WORKSTATION>`, `<BUILD_VM>`, `<STAGING_VM>`, and `<PROD_HOST>`. Never a hostname, SSH name, tailnet/NAT address, local OS username, or shell prompt (replace prompts with `$`).
- **Evidence & risk labels:** Every claim carries `[V]`, `[R]`, or `[A]`. Never mark any external console, GitHub, cloud, or Drive mutation `[V]` on verbal confirmation alone — verify via tool read-back, CLI/API output, or screenshot. Times come from a system clock. Every risk carries its mitigation options in the same reply or document.

## 9. How shared files are kept

- `AGENTS.md` (core section), `.agents/rules/dom-standard.md`, `.agents/rules/blind-review-part1.md`, and `.agents/rules/blind-review-part2.md` are byte-identical across repositories that have switched to DOM-G; their SHA-256 hashes are recorded in the central `ProjectRegistry` and monitored continuously for drift upon operator ratification.
- Drift checks verify on each DOM-G repository's `main`: shared-file SHA-256 hashes, `<24 KB` rule sizes, byte-0 agent frontmatter, seat model compliance, zero workflow `node-version:` lines, exact `.nvmrc` format, `.github/evidence-gate/operator-login.txt`, and the high-risk list floor.
- Only `DOM-MC` writes a new version, and only the operator ratifies it.

## 10. Project differences ruled by the operator

(none)

END DOM-G-ProjectStandard-v1.2
