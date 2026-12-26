# Changelog

All notable changes to the **Dev Operating Model — Gemini & Antigravity Edition (DOM-G)** public repository are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Public releases are cut as **marked snapshots** mapped to the corresponding internal DOM-G standard revision.

## [1.0.1] - 2026-12-26

### Fixed

- **Build-VM `agy` launch command & `bwrap` `--sandbox` negative result (`Ubuntu2404-VM-Blueprint.md`, `ADOPTING.md`, `README.md`):** Documented the live-verified `agy v1.6.3 --sandbox` (`bubblewrap`) incompatibility with git/PR build workflows on Squid-firewalled VMs (`--sandbox` mounts `.git` read-only, isolates the network namespace from host loopback Squid `127.0.0.1:8888`, and masks `~/.config` `gh` auth and conversation transcripts with empty `tmpfs` mounts). Updated the standard build-VM `TL` launch command to `agy --model gemini-4-neon-high --mode auto` (without `--sandbox`, relying on the dedicated VM boundary, Layer 1a kernel `nftables` + Squid egress lock, `chattr +i` dotfiles/hook locks, `seat_guard.py`, and Layer 5 server-side GitHub gates) and noted optional VM-side `budget_watch.py` (`PreInvocation`) installation alongside `seat_guard.py`.

## [1.0.0] - 2026-12-26

Initial public release of **DOM-G** (`DOM-G v1.2` snapshot).

### Added

- **Methodology & governance templates (`methodology/`, CC BY 4.0):**
  - `methodology/Portable-Operating-Model.md` (v3): foundational two-layer operating principles (surfaces, review gates, change-size calibration, hard stops, verification discipline, defense-in-depth, handoffs, evidence trails, and operational-monitoring separation).
  - `methodology/Coordinator-Core.md` (`v1.2`): brand-free `AGENTS.md` template for Antigravity Desktop coordinator workspaces (`<PROJ>-PC` / `DOM-MC`), including `<SEAT>-Th<NNN>` thread naming, `200K`/`300K` chapter thresholds, non-verbal `[V]` verification, and shared relay inbox discipline.
  - `methodology/repo-template/`: copy-ready in-repo contract (`AGENTS.md`, `.agents/rules/dom-standard.md` v1.2, `.agents/rules/blind-review-part1.md` & `blind-review-part2.md` v4.3-G, byte-0 frontmatter seat definitions `px-tl.md`, `px-cc.md`, `px-qa.md`, `px-sa.md`, `px-qe.md` with explicit `PROVISIONAL` `450K`/`550K` builder thresholds, and `.github/evidence-gate/` starter configuration files).
- **Server-side CI & rule enforcement (`enforcement/ci/`, MIT):**
  - `EvidenceGate-Spec.md` (CC BY 4.0) and `evidence-gate.ts` (MIT): zero-dependency Node 24 TypeScript implementation of the v4.3-G `pull_request_target` evidence gate (deterministic Level `0`/`1`/`2` classification, built-in high-risk floor, lockfile/manifest guards, append-only verdict/stuck/decision check, max-1 `-void.md` per seat + hard `3`/`4` total-round ceiling, committed `<SCOPE>` SHA-256 verification, `PRIOR:` immutability, API 300-file truncation fail-closed check, and server-verified operator GitHub `APPROVED` PR review on head commit for Level-2 / `SA` stuck `ACCEPT`).
  - `evidence-gate.spec.mjs`: 25-test red/green unit and GitHub REST API fixture corpus.
  - `check-dom-g-rules.mjs`: CI validator enforcing `< 24,000`-byte always-on rule caps, `< 18,500` estimated token ceiling, byte-0 agent YAML frontmatter, read-only `QA`/`SA` tool schemas, exact `.nvmrc`, zero workflow `node-version:` lines, and `.github/evidence-gate/` floor integrity.
  - `workflows/evidence-gate.yml` and `workflows/dom-g-rule-check.yml`: SHA-pinned GitHub Actions workflows running `<BASE>`'s trusted checker and gate.
- **Ubuntu 24.04 build-VM blueprint & runtime guard (`enforcement/vm-blueprint/`, MIT / CC BY 4.0 doc):**
  - `Ubuntu2404-VM-Blueprint.md`, `provision-dom-g-vm.sh`, `lock-gemini-hooks.sh`, `admin_settings.template.json`, `root-hooks.json`, and `seat_guard.py` (`PreToolUse` subagent tool allowlist, `<px>-qe` test-tree + own-verdict boundary, `<px>-cc` control-path lock, best-effort read-only reviewer shell guard, and fail-closed append-only JSONL audit logging).
- **Coordinator continuity hooks & test suites (`enforcement/coordinator-hooks/`, `enforcement/tests/`, MIT):**
  - `hooks.json`, `session_start.py` (root-gated session-open banner), and `budget_watch.py` (`coordinator` `200K`/`300K` and provisional `builder` `450K`/`550K` token, model-drift, and auto-compaction monitors).
  - `test_dom_g_guards.py` and `verify_brand_free.py` automated verification suites.
- **Adoption & dual-license documentation:** `README.md`, `ADOPTING.md`, `CONTRIBUTING.md`, `LICENSE` (`CC BY 4.0`), and `LICENSE-CODE` (`MIT`).
