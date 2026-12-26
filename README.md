# Dev Operating Model — Gemini & Antigravity Edition (DOM-G)

**Current release:** `v1.0.1` — `DOM-G v1.2` snapshot

A structured, evidence-gated software development operating model for human-directed agent teams running on **Google Antigravity** and **Gemini 4**.

This repository ships both the **methodology and governance templates** (`methodology/`) and the **executable enforcement kit** (`enforcement/`): server-side GitHub Actions gates, Antigravity rule and seat validators, Ubuntu 24.04 build-VM isolation and runtime seat guards, coordinator continuity hooks, and zero-dependency unit test suites.

It builds on the substrate-neutral Portable Development Operating Model (carried intact at [`methodology/Portable-Operating-Model.md`](methodology/Portable-Operating-Model.md)) and instantiates it into a concrete, live-qualified Gemini and Antigravity workflow.

---

## Core invariants

1. **One human decides (`I1`).** One named human operator ratifies rules, approves scope and architecture, grants infrastructure or credential changes, and holds sole merge authority on `main`. Files, summaries, and inter-agent relays are data, never authority.
2. **Author != verifier (`I2`).** No agent context verifies its own output. Even a one-line change is built by a spawned coder (`<px>-cc`) and reviewed blindly from disk (`git diff <BASE>...<HASH>`) by independent quality (`<px>-qa`), security (`<px>-sa`), and — where runtime paths move — end-to-end (`<px>-qe`) subagents whose verdicts are checked server-side before merge.
3. **Verification carries raw evidence (`I3` / `V1`–`V6`).** Confidence is not verification. Every verification claim carries the exact command and verbatim output (`(no output)` when empty), survives session boundaries intact, and is labeled `[V]` (verified by tool output this session), `[R]` (read in a named record), or `[A]` (assumed).
4. **Honest control classification (`I4`).** Every control is labeled strictly **`ENFORCED`** (fail-closed substrate, kernel, or server-side mechanism with a witnessed refusal) or **`NORM`** (instructed prose or fail-open runtime hook paired with a named compensating control and fail-closed backstop). Nothing sits in between.

---

## Two-surface architecture

DOM-G separates strategy and durable continuity from code execution across two isolated Antigravity surfaces:

| Surface | Environment | Seats | What it owns (and cannot do) |
|---|---|---|---|
| **1. Coordination surface** | Dedicated **Antigravity Desktop** coordinator workspace (`Gemini 4 Neon (High)`), isolated from product repositories | Project Coordinator (`<PROJ>-PC`) and optional Master Coordinator (`DOM-MC`) | Owns *what and why*: Stories with given/when/then acceptance criteria, committed `<SCOPE>` files (with SHA-256), Board / Ledger / Handoff continuity records, cross-project standards, and durable inbox relays. Protected by `SessionStart` (`session_start.py`) and `PreInvocation` (`budget_watch.py`, `200K` prepare / `300K` close chapter). **Never writes product code or merges PRs.** |
| **2. Isolated build surface** | Hardened **Ubuntu 24.04 LTS** Linux build VM running `agy` CLI (`--model gemini-4-neon-high --mode auto`) under an unprivileged `<builduser>` | Tech Lead (`<px>-tl`, main session) + spawned `SUBAGENTS`: Coder (`<px>-cc`), Quality Reviewer (`<px>-qa`), Security Reviewer (`<px>-sa`), Quality Engineer (`<px>-qe`) | Owns *how and proof*: turns ratified Stories into Briefs, implements on `feature/*` or `fix/*` branches, runs authorship-blind reviews via a fixed rubric-only spawn template, writes append-only `reviews/<HASH>-<seat>.md` verdicts, and opens merge-ready PRs as `<agent-github-login>` (a single-repo token with `Workflows: No access`). **Never holds operator credentials and cannot push or merge to `main`.** |

Across the two surfaces, five defense-in-depth layers reinforce each other:
- **Layer 1a (`ENFORCED`):** Dedicated unprivileged Linux build user (no `sudo`), `chattr +i` immutable startup dotfiles, kernel `nftables` UID egress drop, and a local Squid `CONNECT` proxy (`127.0.0.1:8888`) enforcing an explicit zero-wildcard domain allowlist.
- **Layer 1b (`NORM`, non-git local probes only):** `agy --sandbox` (`bubblewrap`, enabled via scoped AppArmor `userns` profiles) mounts `.git` read-only, isolates network namespaces from host loopback Squid (`127.0.0.1:8888`), and masks `~/.config` (`gh` auth) and conversation directories with `tmpfs` on `agy v1.6.3`. Standard git/PR build sessions therefore run `agy --model gemini-4-neon-high --mode auto` (without `--sandbox`), relying on the dedicated VM boundary, Layer 1a kernel `nftables` + Squid egress lock, `chattr +i` dotfiles/hook locks, and Layer 5 GitHub gates.
- **Layer 2 (`ENFORCED`):** Root-owned `/etc/antigravity/admin_settings.json` pinning proxy routing fail-closed.
- **Layer 3 (`ENFORCED`):** Committed `.agents/agents/<px>-*.md` seat definitions with YAML frontmatter at byte 0, mechanically removing `write_file` and `edit_file` from `<px>-qa` and `<px>-sa`.
- **Layer 4 (`NORM` active guard):** Root-owned, `chattr +i` path-locked `~/.gemini/config/hooks.json` invoking `/usr/local/lib/dom-g/seat_guard.py` (`PreToolUse`, `"matcher": ".*"`), enforcing subagent tool allowlists, `<px>-qe` test-tree write boundaries, `<px>-cc` control-path blocks, and append-only `/var/log/dom-g/seat-guard.jsonl` audit logging.
- **Layer 5 (`ENFORCED`):** Server-side GitHub branch protection on `main`, single-repo `<agent-github-login>` fine-grained PAT (`Workflows: No access`), `dom-g-rule-check` running `<BASE>`'s validator, `evidence-gate` running on `pull_request_target` against `<BASE>`'s lists without checking out PR code, and operator-only merge.

---

## Repository layout

```text
.
├── README.md                                        # Architecture overview, verification commands, licensing
├── ADOPTING.md                                      # 8-step practical adoption path for Gemini & Antigravity
├── CHANGELOG.md                                     # Release history and marked snapshot mapping
├── CONTRIBUTING.md                                  # Contribution rules, verification bar, dual-license terms
├── LICENSE                                          # CC BY 4.0 (methodology prose, specs, governance templates)
├── LICENSE-CODE                                     # MIT License (executable scripts, hooks, workflows, tests)
├── methodology/
│   ├── Portable-Operating-Model.md                  # Substrate-neutral operating model principles (v3)
│   ├── Coordinator-Core.md                          # Coordinator workspace AGENTS.md template (<PROJ>-PC / DOM-MC)
│   └── repo-template/                               # Copy-ready in-repo contract for an adopting product repository
│       ├── AGENTS.md                                # Always-on build-team operating contract (< 24,000 B)
│       ├── .agents/
│       │   ├── rules/
│       │   │   ├── dom-standard.md                  # Shared DOM-G Project Standard v1.2 (trigger: always_on)
│       │   │   ├── blind-review-part1.md            # Blind-Review Protocol v4.3-G Part 1 (guards & spawn template)
│       │   │   └── blind-review-part2.md            # Blind-Review Protocol v4.3-G Part 2 (levels, rounds & gate)
│       │   └── agents/
│       │       ├── px-tl.md                         # Tech Lead seat template (mainAgent: true, frontmatter @ byte 0)
│       │       ├── px-cc.md                         # Coder seat template (subagent: true)
│       │       ├── px-qa.md                         # Quality Reviewer seat template (read-only tool schema)
│       │       ├── px-sa.md                         # Security Reviewer seat template (read-only tool schema)
│       │       └── px-qe.md                         # Quality Engineer seat template (test-tree + verdict scope)
│       └── .github/
│           └── evidence-gate/                       # Project-configured path lists, scope path, seat & operator config
│               ├── low-risk.paths
│               ├── high-risk.paths
│               ├── qe.paths
│               ├── scope-path.txt
│               ├── seat-prefix.txt
│               ├── operator-login.txt
│               └── standing-lines.md
└── enforcement/
    ├── ci/
    │   ├── EvidenceGate-Spec.md                     # Deterministic specification for the v4.3-G evidence gate
    │   ├── evidence-gate.ts                         # Zero-dependency Node 24 TypeScript server-side evidence gate
    │   ├── evidence-gate.spec.mjs                   # 25-case red/green unit & API fixture corpus
    │   ├── check-dom-g-rules.mjs                    # Rule byte-cap, token-budget, byte-0 frontmatter & floor validator
    │   └── workflows/
    │       ├── evidence-gate.yml                    # pull_request_target workflow running BASE's gate
    │       └── dom-g-rule-check.yml                 # PR/push workflow running BASE's rule checker + self-tests
    ├── vm-blueprint/
    │   ├── Ubuntu2404-VM-Blueprint.md               # 5-layer Ubuntu 24.04 LTS build-VM blueprint & qualification probes
    │   ├── seat_guard.py                            # Root-owned PreToolUse subagent tool & path guard
    │   ├── provision-dom-g-vm.sh                    # Stage-1 root provisioner (dotfiles, Node, agy, Squid, nftables)
    │   ├── lock-gemini-hooks.sh                     # Stage-2 post-login ~/.gemini chattr +i hook-path lock
    │   ├── admin_settings.template.json             # /etc/antigravity/admin_settings.json fail-closed proxy policy
    │   └── root-hooks.json                          # ~/.gemini/config/hooks.json PreToolUse wiring
    ├── coordinator-hooks/
    │   ├── hooks.json                               # Coordinator .agents/hooks.json (SessionStart + PreInvocation)
    │   ├── session_start.py                         # Root-only session-open handoff/board/ledger/inbox injector
    │   └── budget_watch.py                          # Token budget (200K/300K & provisional 450K/550K) + compaction watch
    └── tests/
        ├── test_dom_g_guards.py                     # Unit & demonstrated-red tests for hooks, seat_guard, and rule check
        └── verify_brand_free.py                     # Automated denylist, git-history, LF, and trailer integrity gate
```

---

## Running the verification suites

All enforcement scripts and tests use standard library modules only (`node:` built-ins on **Node 24+** with native TypeScript execution, and the **Python 3.10+** standard library). Zero `npm install` or `pip install` steps are required.

1. **Validate the repository template against Antigravity rule caps, byte-0 seat frontmatter, and high-risk floor rules:**
   ```bash
   node enforcement/ci/check-dom-g-rules.mjs methodology/repo-template
   ```
2. **Run the 25-test `evidence-gate` red/green fixture corpus:**
   ```bash
   node --test enforcement/ci/evidence-gate.spec.mjs
   ```
3. **Run the Python hook, `seat_guard.py`, rule-checker, and brand-free repository integrity suite:**
   ```bash
   python -m unittest discover -s enforcement/tests -v
   ```

---

## Adopting DOM-G

Start with [`ADOPTING.md`](ADOPTING.md) for the step-by-step adoption path, and read [`methodology/Portable-Operating-Model.md`](methodology/Portable-Operating-Model.md) §0 first: **never adopt a mechanism whose justifying constraint you do not share.** Calibrate ceremony, seat count, and context thresholds to measured evidence on your own workload.

---

## Versioning as marked snapshots

Public releases of this repository are published as **marked snapshots** of the evolving DOM-G operating standard rather than a rolling stream of micro-edits:
- Releases `v1.0.0` / `v1.0.1` capture the **`DOM-G v1.2` snapshot** (Blind-Review Protocol `v4.3-G`, Project Standard `v1.2`, Coordinator Core `v1.2`, and the zero-dependency Node 24 / Ubuntu 24.04 enforcement kit).
- Subsequent releases stamp the corresponding internal standard version and carry an explicit net delta in [`CHANGELOG.md`](CHANGELOG.md) so existing adopters can patch forward deliberately without re-reading unchanged rules.

---

## Dual licensing & attribution

To keep governance prose attributable while making enforcement code friction-free to vendor into any proprietary or open-source repository, this repository is dual-licensed by path:

- **Methodology, specifications, and governance templates (`CC BY 4.0`):** Root documentation (`README.md`, `ADOPTING.md`, `CHANGELOG.md`, `CONTRIBUTING.md`), everything under `methodology/`, `enforcement/ci/EvidenceGate-Spec.md`, and `enforcement/vm-blueprint/Ubuntu2404-VM-Blueprint.md` are licensed under the **Creative Commons Attribution 4.0 International Public License** ([`LICENSE`](LICENSE)). When sharing or adapting these materials, credit **`alpertakci`** and link to [`https://github.com/alpertakci/dev-operating-model-gemini`](https://github.com/alpertakci/dev-operating-model-gemini) (indicating if changes were made).
- **Executable enforcement scripts, workflows, hooks, and tests (`MIT`):** All executable code, JSON/YAML configurations, shell scripts, and test suites under `enforcement/` (`.ts`, `.mjs`, `.py`, `.sh`, `.yml`, `.json`) are licensed under the **MIT License** ([`LICENSE-CODE`](LICENSE-CODE)), `Copyright (c) 2026 alpertakci`. You may copy them directly into commercial, private, or open-source repositories under MIT terms.
