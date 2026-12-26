# Adopting DOM-G (Gemini & Antigravity Edition)

This guide walks through standing up DOM-G in eight concrete steps, moving from role-to-surface mapping to live-verified CI, VM, and coordinator controls.

Before copying files, internalize the meta-rule from [`methodology/Portable-Operating-Model.md`](methodology/Portable-Operating-Model.md) §0: **separate principles from instantiations.** Adopt the four core invariants (`I1` one human decides, `I2` author != verifier, `I3` raw verification evidence, `I4` honest `ENFORCED` vs `NORM` classification) intact; adapt paths, domain lists, and thresholds to your real risk surface.

---

## Step 1 · Map roles onto surfaces

Do not run coordination and code execution in the same workspace or under the same credentials:

1. **Coordination surface (Antigravity Desktop):**
   - One dedicated local workspace directory per Project Coordinator (`<PROJ>-PC`) — and, if you govern multiple repositories, one Master Coordinator workspace (`DOM-MC`).
   - Holds no product source code and no production secrets.
   - Runs **Gemini 4 Neon (`High`)** (`gemini-4-neon-high`) as the standard model; escalates a single session to **Gemini 4 Carbon (`High`)** (`gemini-4-carbon-high`) only after two consecutive failed attempts on the same issue or explicit operator approval. Never run **Orchestrator**.
   - Names threads `<SEAT>-Th<NNN>` scoped by workspace (`MC-Th001`, `PC-Th001`).

2. **Isolated build surface (Ubuntu 24.04 Linux build VM):**
   - Runs `agy` CLI (`--model gemini-4-neon-high --mode auto`; omit `--sandbox` for git/PR build sessions because `agy v1.6.3 --sandbox` mounts `.git` read-only, isolates loopback `127.0.0.1:8888` Squid, and masks `~/.config` `gh` auth) inside a dedicated unprivileged OS account (`<builduser>`).
   - Main session runs the Tech Lead (`<px>-tl`), which never writes product code at any size.
   - `<px>-tl` spawns fresh subagents via `invoke_subagent`: `<px>-cc` (Coder), `<px>-qa` (Quality Reviewer), `<px>-sa` (Security Reviewer), and `<px>-qe` (Quality Engineer, when `qe.paths` matches).
   - Uses a dedicated GitHub build account (`<agent-github-login>`) — never the human operator's personal GitHub login.

---

## Step 2 · Install the in-repo contract and prove constitution live

1. Copy the contents of [`methodology/repo-template/`](methodology/repo-template/) into the root of your target repository:
   - `AGENTS.md`
   - `.agents/rules/dom-standard.md`
   - `.agents/rules/blind-review-part1.md`
   - `.agents/rules/blind-review-part2.md`
   - `.agents/agents/px-tl.md`, `px-cc.md`, `px-qa.md`, `px-sa.md`, `px-qe.md`
2. Choose a short lowercase seat prefix for your project (for example, `ac` for Acme) and rename `.agents/agents/px-*.md` to `.agents/agents/<px>-*.md`, replacing `<PX>` and `<px>` inside each seat file (including `name: <px>-tl`, etc.).
3. **Preserve Antigravity's substrate constraints:**
   - Every always-on rule file (`AGENTS.md`, `.agents/rules/*.md`) **must stay strictly below `24,000` bytes**, and aggregate always-on rules must stay safely under the **`20,000`-token** ceiling.
   - Every `.agents/agents/<px>-*.md` file **must open with `---` at byte 0** — no UTF-8 BOM, no HTML comment, and no blank line above the YAML frontmatter. A silent frontmatter parse failure causes Antigravity to fall back to a generic agent type that inherits file-write tools.
   - Omit hardcoded `model:` overrides in `.agents/agents/<px>-*.md` so every spawned subagent inherits the session's `--model gemini-4-neon-high`.
4. **Prove constitution live (`Rule 9` / Blind-Review Protocol §2):**
   - Start a fresh `agy --model gemini-4-neon-high` session on the repository, spawn `<px>-qa` and `<px>-sa`, and inspect their live `transcript.jsonl` tool declarations.
   - Record verbatim evidence (`V1`) confirming each seat resolved to its exact custom `TypeName` and that `write_file` and `edit_file` are mechanically absent from `<px>-qa` and `<px>-sa`'s tool schemas. Re-prove after any `agy` CLI upgrade or rulebook merge.

---

## Step 3 · Wire server-side GitHub gates, `.nvmrc`, and least-privilege tokens

1. **Pin exact Node runtime in `.nvmrc`:**
   - Create `.nvmrc` at the repository root containing a single exact `X.Y.Z` Node 24+ release line (for example, `24.13.1` — no `v` prefix, no major-only shorthand).
   - Ensure every GitHub Actions workflow uses `actions/setup-node` with `node-version-file: ".nvmrc"` and zero `node-version:` lines.
2. **Install the shared CI scripts and workflows:**
   - Copy `enforcement/ci/evidence-gate.ts`, `enforcement/ci/evidence-gate.spec.mjs`, and `enforcement/ci/check-dom-g-rules.mjs` into your repository's `scripts/` directory.
   - Copy `enforcement/ci/workflows/evidence-gate.yml` and `enforcement/ci/workflows/dom-g-rule-check.yml` into `.github/workflows/`.
3. **Configure `.github/evidence-gate/`:**
   - `low-risk.paths`: non-executable documentation globs only (never lockfiles, manifests, rules, seats, scope files, or runbooks).
   - `high-risk.paths`: keep the mandatory DOM-G floor (`.agents/**`, `AGENTS.md`, `GEMINI.md`, `.claude/**`, `CLAUDE.md`, `.github/**`, `.githooks/**`, `.nvmrc`, `scripts/evidence-gate*`, `scripts/check-dom-g-rules*`) and append your project's auth, security, and database migration paths.
   - `qe.paths`: UI, API, and runtime globs that require `<px>-qe` end-to-end verification.
   - `scope-path.txt`: directory where `<PROJ>-PC`'s pre-build `<SCOPE>` files are committed (default `docs/scopes/`).
   - `seat-prefix.txt`: your lowercase seat prefix (`<px>`).
   - `operator-login.txt`: the sole human operator's GitHub username (`<operator-github-login>`), required by `evidence-gate` to verify GitHub `APPROVED` PR reviews on head commits for Level-2 or `<px>-sa` stuck `ACCEPT` decisions.
   - `standing-lines.md`: optional project-wide standing instructions pasted verbatim into the §5 blind-review spawn prompt.
4. **Validate locally before pushing:**
   ```bash
   node scripts/check-dom-g-rules.mjs .
   node --test scripts/evidence-gate.spec.mjs
   ```
5. **Lock GitHub credentials and branch protection (`ENFORCED`):**
   - Create a single-repository fine-grained PAT for `<agent-github-login>` with `Contents: Read and write`, `Pull requests: Read and write`, `Workflows: No access`, and `Administration: No access`. (To modify `.github/workflows/*.yml`, follow `dom-standard.md` §3's four-step workflow-toggle protocol.)
   - Protect `main`: require pull requests, require `dom-g-rule-check` and `evidence-gate` status checks to pass, block force-pushes, and restrict `main` push/merge authority exclusively to `<operator-github-login>`.
   - **Prove it live (`V1`):** Attempt one direct push to `main` and one PR merge as `<agent-github-login>`, and record GitHub's verbatim refusal before relying on the repository.

---

## Step 4 · Provision the isolated Ubuntu 24.04 build VM

Follow [`enforcement/vm-blueprint/Ubuntu2404-VM-Blueprint.md`](enforcement/vm-blueprint/Ubuntu2404-VM-Blueprint.md) to stand up a dedicated Ubuntu `24.04 LTS` build VM:

1. Stage `admin_settings.template.json`, `seat_guard.py`, `root-hooks.json`, `provision-dom-g-vm.sh`, and `lock-gemini-hooks.sh` from [`enforcement/vm-blueprint/`](enforcement/vm-blueprint/) into `/tmp/domg-stage` on a clean Ubuntu 24.04 VM.
2. Run Stage 1 as `root`:
   ```bash
   sudo bash /tmp/domg-stage/provision-dom-g-vm.sh \
     --user <builduser> \
     --node <X.Y.Z-from-nvmrc> \
     --agent-login <agent-github-login> \
     --chrome
   ```
   This creates the unprivileged `<builduser>` (no `sudo`), writes fixed minimal dotfiles (`.bashrc`, `.profile`, `.bash_profile`, `.bash_login`, `.bash_logout`, `.gitconfig`, `.inputrc`) and locks them with `chattr +i`, installs SHA-256-verified Node at `/usr/bin/node`, installs `agy` and scoped AppArmor `userns` profiles, starts the zero-wildcard Squid allowlist proxy on `127.0.0.1:8888` + kernel `nftables` UID egress drop, installs `/etc/antigravity/admin_settings.json`, and installs `/usr/local/lib/dom-g/seat_guard.py` + `chattr +a` `/var/log/dom-g/seat-guard.jsonl`.
3. Authenticate `agy` and `gh` as `<builduser>`:
   ```bash
   sudo -u <builduser> -i agy login --no-browser
   sudo -u <builduser> -i gh auth login
   ```
4. Run Stage 2 as `root` to pre-create `agy`'s writable runtime directories and apply `chattr +i` across `~/.gemini`, `~/.gemini/config`, and `~/.gemini/config/hooks.json`:
   ```bash
   sudo bash /tmp/domg-stage/lock-gemini-hooks.sh <builduser> /tmp/domg-stage
   ```
5. Execute all mandatory qualification probes in `Ubuntu2404-VM-Blueprint.md` §3 — including witnessed `Operation not permitted` dotfile/hook-directory rename refusals, outbound `curl` refusal under both sandbox and `BypassSandbox: true`, `seat_guard.py` red/green subagent probes, and a full `agy` session past an OAuth token refresh — and archive the verbatim `V1` outputs.

---

## Step 5 · Bootstrap the coordinator workspace

Set up a clean directory on your workstation for `<PROJ>-PC` (and optionally `DOM-MC`):

1. Create the directory structure:
   ```text
   <PROJ>-PC/
   ├── AGENTS.md                        # Adapted from methodology/Coordinator-Core.md
   ├── .agents/
   │   ├── hooks.json                   # Copied from enforcement/coordinator-hooks/hooks.json
   │   └── hooks/
   │       ├── session_start.py         # Copied from enforcement/coordinator-hooks/session_start.py
   │       └── budget_watch.py          # Copied from enforcement/coordinator-hooks/budget_watch.py
   ├── handoffs/
   │   └── <PROJ>-ThreadHandoff-YYMMDD-v1.md
   ├── records/
   │   ├── <PROJ>-Board-YYMMDD-v1.md
   │   └── <PROJ>-Ledger-YYMMDD-v1.md
   ├── reference/
   └── _<PROJ>-archive/
   ```
2. Configure `DOM_G_PROJECT_PREFIX` (or name the directory `<PROJ>-PC`) and `DOM_G_RELAY_INBOX` (pointing to your shared relay folder, such as a Google Drive `04-Relays/<PROJ>` folder ID) so `session_start.py` injects the latest Handoff, Board, Ledger, and relay inbox automatically at every root `SessionStart` while staying silent inside child subagents.
3. Keep external skills, plugins, and MCP servers disabled by default; install only what the operator explicitly approves and records (for example, a read/upload Drive relay CLI on coordinator workspaces only).

---

## Step 6 · Layer project-specific domain rules cleanly

- Keep `dom-standard.md`, `blind-review-part1.md`, and `blind-review-part2.md` **byte-identical** across every repository you govern under DOM-G so drift checks can verify them by SHA-256.
- Add stack, test-runner, authentication, tenancy, data-residency, and domain invariants under the `## PROJECT LAYER` divider at the bottom of `.agents/agents/<px>-*.md` or in a dedicated `< 24,000`-byte `.agents/rules/<project>.md` file.
- Record any operator-ratified project exception to `dom-standard.md` explicitly in `dom-standard.md` §10.

---

## Step 7 · Label every control `ENFORCED` vs `NORM` honestly

Never over-claim what a runtime hook or sandbox guarantees:

- **Label `ENFORCED` only fail-closed boundaries that the constrained party cannot bypass** (and cite the date last witnessed refusing):
  - Harness tool-schema omission of `write_file` / `edit_file` on constituted `<px>-qa` and `<px>-sa` subagents.
  - Kernel `nftables` UID egress firewall + root-owned `/etc/antigravity/admin_settings.json` + root-owned / `chattr +i` files in root-locked paths.
  - GitHub branch protection on `main`, `<agent-github-login>` token lacking `Workflows` permission, `dom-g-rule-check`, `evidence-gate` on `pull_request_target`, and operator-only merge.
- **Label `NORM` every instructed rule and every fail-open or path-scoped runtime mechanism, naming its compensating backstop in the same sentence:**
  - User-level `hooks.json` (`seat_guard.py`, `session_start.py`, `budget_watch.py`) fails open if the hook process crashes or times out, and `~/.gemini/config/hooks.json` fixes one path under the default `HOME` directory (a process launched with a different `HOME` reads a different `hooks.json`).
  - `agy --sandbox` (`bwrap`) is incompatible with standard git/PR build sessions on `agy v1.6.3` (mounts `.git` read-only, isolates loopback `127.0.0.1:8888` Squid, and masks `~/.config` / transcript paths with `tmpfs`) and permits `BypassSandbox: true` even when enabled; git/PR build sessions run `--mode auto` without `--sandbox`, and `/home/<builduser>` + `.git/config` remain owned by `<builduser>` (treat build-VM home directories as untrusted state; rely on Layer 1a kernel egress + Layer 5 GitHub gates).
  - Shell writes inside `run_command` for `<px>-qa` and `<px>-sa` are guarded best-effort by `seat_guard.py` (`NORM`), verified after every review by `<px>-tl`'s `git status --porcelain` / `git diff --name-only` location-leg check (*lead-verified*), and gated at merge by the operator (`ENFORCED`).

---

## Step 8 · Calibrate context budgets and ceremony to live evidence

DOM-G ships two distinct context-budget profiles in `budget_watch.py`:

- **Coordinator profile (`200,000` `PREPARE` / `300,000` `CLOSE_CHAPTER`):** Alerts the coordinator at `200K` context tokens to avoid opening a major new topic, and requires a clean versioned Handoff + Board/Ledger update + next-thread (`<SEAT>-Th<NNN>`) kickoff at `300K` tokens (or immediately on any auto-compaction).
- **Builder profile (`450,000` `PREPARE` / `550,000` `HANDOVER` — `PROVISIONAL`):** Sized against Gemini 4's `1M`-token window for `<px>-cc` and subagents, with an immediate Hard Stop on any `AUTO_COMPACT` event. **Treat `450K`/`550K` as provisional starting values:** inspect live `transcript.jsonl` token trajectories and actual `agy` compaction behavior on your codebase, and tighten or relax the thresholds based on measured failures.

Schedule a post-mortem after your first 10–15 merged PRs ([`methodology/Portable-Operating-Model.md`](methodology/Portable-Operating-Model.md) §11): inspect real token burn, review round counts, false positives, and operator load, and simplify any ceremony that has not earned its keep.
