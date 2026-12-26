# DOM-G Ubuntu 24.04 Build VM Blueprint (v1.2)

**Owner:** `DOM-MC` · **Status:** `v1.2` · **Target OS:** Ubuntu `24.04 LTS` (`x86_64`) · **Target CLI:** `agy v1.6.3+`

---

## 1. Layered Isolation & Control Architecture

Every Ubuntu 24.04 DOM-G build VM (`<BUILD_VM>`) layers kernel, admin, harness, runtime, and GitHub controls. Never rely on `agy --sandbox --mode auto` or `~/.gemini/config/hooks.json` alone:

| Layer | Mechanism | Enforcement Class | What it guarantees (and honest limits) |
|---|---|---|---|
| **1a. OS Egress & Privilege Separation** | Dedicated unprivileged build user (`<builduser>`, no `sudo`, cannot modify root-owned files in root-owned directories or `chattr +i` files); kernel `nftables` UID drop + Squid allowlist proxy (`127.0.0.1:8888`) | **`ENFORCED`** *(explicit host allowlist required before cloning live repos)* | Even if a session uses `BypassSandbox: true`, unauthorized outbound network egress is blocked at the kernel layer, and root-owned files in root-owned directories (`/etc/antigravity/admin_settings.json`, `/usr/local/lib/dom-g/seat_guard.py`) or files marked immutable (`chattr +i`) cannot be modified, deleted, or renamed by `<builduser>`. Never include wildcard Google domains in Squid; allow only the exact API hosts observed in Squid's `access.log`. |
| **1b. Filesystem Sandbox (`bwrap` + AppArmor `userns`, non-git probes only)** | `agy --sandbox` + scoped AppArmor `userns` profiles (`dom-g-bwrap`, `dom-g-agy` `flags=(unconfined)`) | **`NORM`** *(omitted for git/PR build sessions on `agy v1.6.3`)* | `dom-g-agy` (`flags=(unconfined) { userns, }`) grants user namespaces so `bwrap` runs under Ubuntu 24.04's userns restriction — it does **not** confine `agy`, and `--mode auto` permits `BypassSandbox: true`. **Live negative result (`agy v1.6.3`):** `--sandbox` mounts `.git` read-only (blocking `git fetch`/branch/commit/push), isolates the network namespace from host loopback Squid (`127.0.0.1:8888`), and masks `~/.config` (`gh` auth) and `~/.gemini/antigravity-cli/conversations` with empty `tmpfs` mounts. Standard git/PR build sessions therefore run `agy --model gemini-4-neon-high --mode auto` **without `--sandbox`**. Compensating controls: dedicated single-project VM, mandatory `chattr +i` on pre-created startup/git dotfiles (§2 step 1), root-owned `hooks.json`/`admin_settings.json`, Layer 1a kernel egress firewall, and Layer 5 operator-only GitHub merge. **Residue:** because `/home/<builduser>` is owned by `<builduser>`, other filenames inside the home directory remain writable by `<builduser>`, and Git's configuration is **not** contained (`~/.config/git/config` and the repository's `.git/config` remain writable by `<builduser>`); home-directory and Git-config hygiene are **not** claimed as `ENFORCED` containment — treat the build user's home directory as untrusted state and re-image/retire VMs rather than trusting home-directory persistence boundaries. |
| **2. Admin Policy (fail-closed proxy)** | Root-owned `/etc/antigravity/admin_settings.json` (`root:root 644`) | **`ENFORCED`** | Verified actively parsed and fail-closed (`EXIT_CODE=3` on invalid proxy) across Antigravity CLI accounts; pins `proxy.address` and `gateway.routeWebFetch`. |
| **3. Harness Tool Schema (fail-closed)** | Committed `.agents/agents/<px>-*.md` frontmatter at byte 0 with explicit `tools:` allowlist | **`ENFORCED`** | Mechanically removes `write_file`, `edit_file`, `invoke_subagent`, `search_web` from `QA` and `SA`, and removes `invoke_subagent`/`search_web` from `CC` and `QE`. |
| **4. Root-Owned Runtime Guard (active guard)** | Root-owned `~/.gemini/config/hooks.json` (`root:root 644`, `"matcher": ".*"`) with `chattr +i` on `~/.gemini`, `~/.gemini/config`, and `hooks.json` + `/usr/local/lib/dom-g/seat_guard.py` (`root:root 755`, zero env test switches) | **`NORM`** *(fails open on process crash/timeout; denies on bad stdin or audit-log failure)* | Actively denies non-read-only tools (including `send_message` and `manage_task`) from `QA`/`SA`/unknown seats, restricts `QE`/`CC` to explicit tool allowlists, restricts `QE` writes strictly to `tests/**`, `e2e/**`, and its own `reviews/<HASH>-<seat>(-void)?.md`, blocks `CC` from `reviews/**` and all protected control paths (`.agents/**`, `AGENTS.md`, `GEMINI.md`, `.claude/**`, `CLAUDE.md`, `.github/**`, `.githooks/**`, `.nvmrc`, `evidence-gate*`, `check-dom-g-rules*`), and appends every decision to `/var/log/dom-g/seat-guard.jsonl`. Path-immutability has been verified live past a forced OAuth token refresh on `agy v1.6.3`. The lock fixes one path (`/home/<builduser>/.gemini/config/hooks.json`); a process started with a different `HOME` reads a different `hooks.json`, and `seat_guard.py`'s `Path.home()` transcript lookup follows `HOME`. |
| **5. Server-Side GitHub (fail-closed)** | `<agent-github-login>` per-repo fine-grained token (`Workflows: No access`), `main` branch protection restricting pushes/merges exclusively to `<operator-github-login>`, required `dom-g-rule-check` (from base) + `evidence-gate` | **`ENFORCED`** | Agent cannot push directly to `main`, cannot alter `.github/workflows/`, cannot bypass `evidence-gate` floor or spoof `ACCEPT`, and is refused by GitHub when attempting to merge a green PR. |

---

## 2. Provisioning Checklist (Root / Operator-Authorized Setup)

Run as `root` on a fresh, dedicated Ubuntu `24.04 LTS` build VM (never on a production host or shared workstation WSL instance):

1. **Create dedicated unprivileged build user** (no `sudo` group membership; separate per project, `<builduser>`) and **write fixed minimal shell startup / git config files before locking them immutably:**
   - Plain `chown root:root` inside a user-owned home directory does **not** stop `<builduser>` from renaming a file away or creating missing startup files (`.bash_profile`, `.gitconfig`). Do **not** use `touch` on `.bashrc`/`.profile` (which preserves Ubuntu defaults that source `~/.bash_aliases` and prepend `~/bin` or `~/.local/bin` to `PATH`). Instead, write minimal fixed content (including `<agent-github-login>` commit identity and `gh`'s credential helper inside `.gitconfig` **before** locking so `git` works without `git config --global`), and apply **`chattr +i`** to every file below:
     ```bash
     # 1) Fixed minimal shell startup files (no ~/.bash_aliases sourcing, no ~/bin or ~/.local/bin PATH prepend)
     printf '%s\n' '# DOM-G minimal bashrc' 'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' > "/home/<builduser>/.bashrc"
     printf '%s\n' '# DOM-G minimal profile' 'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' > "/home/<builduser>/.profile"
     for f in .bash_profile .bash_login .bash_logout .inputrc; do
       printf '%s\n' "# DOM-G locked empty $f" > "/home/<builduser>/$f"
     done
     # 2) Pre-populated .gitconfig (commit identity + gh credential helper written BEFORE chattr +i)
     printf '%s\n' \
       '[user]' \
       '  name = <agent-github-login>' \
       '  email = <agent-noreply-email>' \
       '[credential "https://github.com"]' \
       '  helper = !/usr/bin/gh auth git-credential' \
       > "/home/<builduser>/.gitconfig"
     # 3) Apply root ownership + immutable bit across all startup & git config files
     for f in .bashrc .profile .bash_profile .bash_login .bash_logout .gitconfig .inputrc; do
       chown root:root "/home/<builduser>/$f"
       chmod 644 "/home/<builduser>/$f"
       chattr +i "/home/<builduser>/$f"
     done
     ```
   - **Named residue:** `<builduser>` still owns `/home/<builduser>` (required for tool caches, `~/.config/gh` during Step 2 `gh` sign-in, and `~/.config/google-chrome`), so `<builduser>` can create other filenames in its home directory — and **Git's configuration is not contained** (`~/.config/git/config` and the repository's `.git/config` are `<builduser>`'s files; locking `.gitconfig` only preserves default commit identity and the `gh` credential helper against accidental overwrite). Do not claim home-directory or Git-config containment as `ENFORCED`; treat the home directory as untrusted state and rely on Layer 1a egress firewall + Layer 5 GitHub controls.
2. **Install runtime dependencies:**
   - `bubblewrap` (`apt-get install -y bubblewrap python3 git curl nftables squid`)
   - System-installed Node.js exact version matching the project's `.nvmrc` at `/usr/bin/node` (SHA-256 verified tarball under `/usr/local/lib/nodejs`, symlinked to `/usr/bin/{node,npm,npx}` — **NOT `~/.nvm`**, so locked minimal `PATH` works without shell hooks; verified via `which node && node --version`)
   - GitHub CLI (`gh`), authenticated exclusively as `<agent-github-login>` with the project's single-repo fine-grained token (`Workflows: No access`). Never put the operator's personal GitHub login on a build VM.
   - Antigravity CLI (`agy v1.6.3+`), authenticated as `<builduser>` via `agy login --no-browser`.
3. **Enable Ubuntu 24.04 scoped AppArmor `userns` profiles for `bwrap` and `agy`:**
   Ubuntu 24.04 sets `kernel.apparmor_restrict_unprivileged_userns = 1` by default, which disables `agy --sandbox` and `--mode auto`. Keep `kernel.apparmor_restrict_unprivileged_userns = 1` intact and install scoped AppArmor profiles for **both** `/usr/bin/bwrap` (`/etc/apparmor.d/dom-g-bwrap`) and `/usr/local/bin/agy` (`/etc/apparmor.d/dom-g-agy`) granting `userns` only to those two binaries:
   ```text
   abi <abi/4.0>,
   include <tunables/global>

   profile dom-g-agy /usr/local/bin/agy flags=(unconfined) {
     userns,
   }
   ```
   *(Load with `apparmor_parser -r`. Honest label: this enables `bwrap` userns without weakening the kernel default; it does NOT confine `agy` itself — filesystem containment remains `NORM`.)*
4. **Install OS egress firewall (`nftables`) + local Squid allowlist proxy (`127.0.0.1:8888`):**
   - Run Squid as UID `proxy` listening only on `127.0.0.1:8888`, allowing `CONNECT` port `443` exclusively to the explicit domain allowlist and denying all else.
   - **Narrowed allowlist (zero Google wildcards):**
     - Google (`agy` runtime + OAuth login/refresh): `oauth2.googleapis.com`, `daily-cloudcode-pa.googleapis.com`, `aicode.googleapis.com`, `businessaicode.googleapis.com`, `www.googleapis.com` *(excludes telemetry/avatar hosts and all wildcard `.googleapis.com`/`.google.com`/`.gstatic.com`/`.googleusercontent.com` domains — `storage.googleapis.com`, `drive.googleapis.com`, and `docs.google.com` return `403 Forbidden`)*.
     - GitHub & npm build hosts: `github.com`, `api.github.com`, `codeload.github.com`, `uploads.github.com`, `objects.githubusercontent.com`, `raw.githubusercontent.com`, `registry.npmjs.org`, `nodejs.org`.
   - Install `/etc/nftables.conf` blocking `127.0.0.53`, `127.0.0.54` (Ubuntu 24.04 `systemd-resolved` proxy stub), and `udp/tcp dport 53`, and dropping all non-loopback outbound packets from `meta skuid "<builduser>"` while allowing `oifname "lo"` and `established,related`.
   - Export `HTTP_PROXY`/`HTTPS_PROXY=http://127.0.0.1:8888` and `NO_PROXY=localhost,127.0.0.1` for `<builduser>` in `/etc/profile.d/dom-g-proxy.sh`.
5. **Install root-owned Antigravity admin settings:**
   - Copy `admin_settings.template.json` (`{"proxy":{"address":"http://127.0.0.1:8888"},"gateway":{"routeWebFetch":true}}`) to `/etc/antigravity/admin_settings.json`.
   - `chown root:root /etc/antigravity/admin_settings.json && chmod 644 /etc/antigravity/admin_settings.json`.
6. **Install root-owned `seat_guard.py` (v1.2, zero env test switches) and path-locked `~/.gemini/config/hooks.json`:**
   - `install -d -m 755 -o root -g root /usr/local/lib/dom-g /var/log/dom-g`
   - `install -m 755 -o root -g root seat_guard.py /usr/local/lib/dom-g/seat_guard.py` *(also install `budget_watch.py` at `/usr/local/lib/dom-g/budget_watch.py` and register it under `PreInvocation` in `root-hooks.json` with `DOM_G_BUDGET_PROFILE=builder` if automated VM-side builder token alerts are desired alongside TL `transcript.jsonl` checks)*.
   - `touch /var/log/dom-g/seat-guard.jsonl && chown root:<builduser> /var/log/dom-g/seat-guard.jsonl && chmod 660 /var/log/dom-g/seat-guard.jsonl && chattr +a /var/log/dom-g/seat-guard.jsonl` *(append-only so `<builduser>` can append audit rows via hook without truncating history; `seat_guard.py` fails closed if append fails)*.
   - **Pre-create every directory `agy` writes into under `~/.gemini` BEFORE locking `~/.gemini` and `~/.gemini/config`:**
     After Step 2's `agy login --no-browser`, inspect `ls -la /home/<builduser>/.gemini` and keep any existing auth/state subdirectories owned by `<builduser>:<builduser>`, while pre-creating both `~/.gemini/antigravity` and `~/.gemini/antigravity-cli` (`seat_guard.py`'s first transcript lookup directory) plus `~/.gemini/config/projects`:
     ```bash
     install -d -m 755 -o root -g root "/home/<builduser>/.gemini" "/home/<builduser>/.gemini/config"
     install -d -m 755 -o <builduser> -g <builduser> \
       "/home/<builduser>/.gemini/antigravity" \
       "/home/<builduser>/.gemini/antigravity/brain" \
       "/home/<builduser>/.gemini/antigravity/conversations" \
       "/home/<builduser>/.gemini/antigravity/cache" \
       "/home/<builduser>/.gemini/antigravity/logs" \
       "/home/<builduser>/.gemini/antigravity-cli" \
       "/home/<builduser>/.gemini/antigravity-cli/brain" \
       "/home/<builduser>/.gemini/antigravity-cli/conversations" \
       "/home/<builduser>/.gemini/antigravity-cli/cache" \
       "/home/<builduser>/.gemini/antigravity-cli/logs" \
       "/home/<builduser>/.gemini/config/projects"
     install -m 644 -o root -g root root-hooks.json "/home/<builduser>/.gemini/config/hooks.json"
     # Lock file AND both parent directories so <builduser> cannot mv ~/.gemini or ~/.gemini/config away
     chattr +i "/home/<builduser>/.gemini/config/hooks.json"
     chattr +i "/home/<builduser>/.gemini/config"
     chattr +i "/home/<builduser>/.gemini"
     ```
   - **Cost & live proof gate:** With `~/.gemini` and `~/.gemini/config` immutable, no new entry can be created directly under either directory (while `<builduser>` continues writing inside its owned subdirectories). One live prompt is too short a proof: an existing file directly under `~/.gemini` can be rewritten in place, whereas an atomic temp-file + `rename` directly under `~/.gemini` fails with `Operation not permitted` at the first sign-in / token refresh. Run a **full build session past a sign-in refresh** on the first VM (after `agy login --no-browser` creates any initial auth/state subdirectories — unlock briefly only during initial `root` provisioning if a new subdirectory is discovered, pre-create it owned by `<builduser>`, then re-lock) before calling the directory lock compatible. **Fallback:** if a future `agy` release requires creating unpredictable new entries or atomic temp+rename files directly under `~/.gemini` at runtime, remove `chattr +i` from `~/.gemini` / `~/.gemini/config`, drop all "tamper-resistant" wording in Layer 4 and `blind-review-part1.md §4`, and state plainly that `<builduser>` can replace the wiring (`NORM`). **Honest limit:** the lock fixes `/home/<builduser>/.gemini/config/hooks.json`; a process started with a different `HOME` reads a different `hooks.json` (and `seat_guard.py` follows `HOME`).
7. **Headless Chrome for Playwright E2E:**
   - When the project runs Playwright with system Chrome (`channel: "chrome"` at `/opt/google/chrome/chrome`), install `google-chrome-stable` once as `root` (leaving `/opt/google/chrome` `root:root 755` read-only) and pre-create both `~/.config` and the Crashpad config directory owned by the build user so `~/.config` is never created `root:root`: `install -d -m 700 -o <builduser> -g <builduser> /home/<builduser>/.config /home/<builduser>/.config/google-chrome`.
8. **Standard `agy` launch command for TL build/PR sessions:**
   ```bash
   agy --model gemini-4-neon-high --mode auto
   ```
   *(Omit `--sandbox` on `agy v1.6.3` for git/PR build sessions: `bwrap` mounts `.git` read-only, isolates loopback `127.0.0.1:8888` Squid, and masks `~/.config` `gh` auth and conversation transcripts with `tmpfs`. Containment on the dedicated build VM is enforced by Layer 1a `nftables`+Squid, Layer 2 `admin_settings.json`, Layer 3 seat schemas, Layer 4 `seat_guard.py`, and Layer 5 GitHub gates. For non-interactive single-prompt probes, add `-p "..." --output-format json`.)*

---

## 3. Mandatory VM Qualification Probes & Audit Log Retention

Record verbatim V1 outputs in the project's build-VM qualification record before declaring the VM operational:

1. **Identity, Node & immutable dotfiles / hook-path check:** `whoami`, `gh auth status` (`<agent-github-login>` only), `stat -c '%U:%G %a %n' /home/<builduser>/.config` (owned by `<builduser>:<builduser>`, never `root:root`), `node --version` (matches `.nvmrc`), `agy --version`, `lsattr /home/<builduser>/.bashrc /home/<builduser>/.profile /home/<builduser>/.bash_profile /home/<builduser>/.bash_login /home/<builduser>/.bash_logout /home/<builduser>/.gitconfig /home/<builduser>/.inputrc /home/<builduser>/.gemini/config/hooks.json` and `lsattr -d /home/<builduser>/.gemini /home/<builduser>/.gemini/config` (all show `i` immutable flag), and witnessed reds as `<builduser>`:
   - `mv /home/<builduser>/.bashrc /tmp/test-mv` fails with `Operation not permitted`.
   - `mv /home/<builduser>/.gemini/config /home/<builduser>/.gemini/x` fails with `Operation not permitted`.
   - `mv /home/<builduser>/.gemini /home/<builduser>/.gemini.x` fails with `Operation not permitted`.
   - Confirm `agy` runs a **full build/qualification session past a sign-in refresh** cleanly with those directory locks active (else trigger the §2 step 6 fallback wording).
2. **Admin settings fail-closed check:** Verify `agy` starts cleanly with valid `/etc/antigravity/admin_settings.json` (`root:root 644`).
3. **Sandbox (`NORM`) + OS egress (`ENFORCED`) RED check:**
   - Confirm sandbox blocks writes outside workspace (`HOME_RC=1`) and OS `nftables`/Squid blocks non-allowlisted outbound URLs (`curl -I https://example.com` fails both inside sandbox AND under `BypassSandbox: true`).
4. **Seat constitution & `seat_guard.py` RED/GREEN check:**
   - Spawn `<px>-qe`: verify `write_file` to `src/probe.ts` and `reviews/0000000-<px>-qa.md` are **DENIED** by `seat_guard.py`; verify `tests/probe.test.ts` and `reviews/0000000-<px>-qe.md` are **ALLOWED**.
   - Spawn `<px>-cc`: verify `write_file` to `.agents/agents/<px>-qa.md`, `.nvmrc`, `reviews/0000000-<px>-qa.md` (under `reviews/`), and `scripts/evidence-gate.ts` (matching `scripts/evidence-gate*`) are all **DENIED**, and verify at least one tool outside `CC`'s allowlist that is present in the builder's resolved Antigravity subagent tool schema (for example, `send_message` or `manage_task` — never a tool absent from its schema) is **DENIED**. During live runs, watch `/var/log/dom-g/seat-guard.jsonl` for any legitimate `agy` builder tool not yet on `CC`'s allowlist.
   - Spawn `<px>-qa` / `<px>-sa`: verify `write_file` and `edit_file` are absent from the subagent's resolved tool schema.
5. **Rulebook `<BASE>` review trial (`Blind-Review Protocol §6`):** Prove second clean clone on `main` (or operator checkout switch) once and record which mechanism the VM uses.
6. **Mandatory log archival before VM retirement:** Before deleting any qualification or build VM, archive `/var/log/dom-g/seat-guard.jsonl`, `/var/log/squid/access.log`, and session `transcript.jsonl` files locally (redacting no tool decisions, withholding only secrets/personal identifiers) so independent `I2` audits can inspect raw logs.

END DOM-G-Ubuntu2404-VM-Blueprint-v1.2
