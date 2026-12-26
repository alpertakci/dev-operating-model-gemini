# Contributing to DOM-G

Thank you for taking the time to report defects, sharpen a specification, or propose an enforcement improvement for **DOM-G (Dev Operating Model — Gemini & Antigravity Edition)**.

---

## Scope & maintainer ratification (`I1`)

This repository publishes marked snapshots of an active operating model and its deterministic enforcement kit. Issues and pull requests are welcome, particularly for:

- Defects, bypass vectors, or edge cases in `enforcement/ci/evidence-gate.ts`, `check-dom-g-rules.mjs`, `seat_guard.py`, or the coordinator hooks (ideally paired with a demonstrated-red regression test).
- Antigravity CLI (`agy`) or Ubuntu 24.04 substrate behavior changes affecting frontmatter parsing, hook execution, `bubblewrap` / AppArmor user namespaces, or proxy routing.
- Ambiguities, contradictions, or byte-budget improvements in `methodology/` templates and `ADOPTING.md`.

Under `I1` (one human decides), the repository maintainer reviews and ratifies what enters a snapshot release. Opinionated workflow preferences that apply only to a single team's stack belong in that team's `PROJECT LAYER` or `dom-standard.md` §10 rather than the shared core.

---

## Opening an issue

When reporting an enforcement bug or substrate change, include:

1. Exact runtime versions (`node --version`, `python --version`, `agy --version`, OS version).
2. Minimal reproduction steps and the **verbatim command output** (`V1` — never a paraphrased summary).
3. Whether the issue affects a fail-closed **`ENFORCED`** control or a fail-open **`NORM`** guard.

---

## Pull request checklist

Before opening a pull request, run all three zero-dependency checks from the repository root and paste their verbatim summary lines into the PR description:

1. **Rule-size, frontmatter, and high-risk floor validation:**
   ```bash
   node enforcement/ci/check-dom-g-rules.mjs methodology/repo-template
   ```
   Every always-on rule file (`AGENTS.md`, `.agents/rules/*.md`) must remain strictly below `24,000` bytes, and every `.agents/agents/*.md` file must open with `---` at byte 0 (no UTF-8 BOM or leading comment).
2. **Evidence-gate 25+ test fixture corpus:**
   ```bash
   node --test enforcement/ci/evidence-gate.spec.mjs
   ```
3. **Hook, `seat_guard.py`, and repository hygiene unit tests:**
   ```bash
   python -m unittest discover -s enforcement/tests -v
   ```

### Hygiene rules for commits and files

- **LF line endings only (`\n`):** Keep `.gitattributes` (`* text=auto eol=lf`) and UTF-8 without BOM across every file.
- **Zero external runtime dependencies:** `enforcement/ci/*.{ts,mjs}` must run on plain Node 24+ built-ins (`node:*`), and Python scripts must run on the Python 3.10+ standard library.
- **Brand-free & sanitized examples:** Never include real hostnames, internal IP addresses, personal email addresses, local workstation paths, cloud account IDs, or real repository/Drive identifiers in docs, fixtures, or commits. Use generic placeholders (`<OPERATOR>`, `<PROJ>-PC`, `<px>`, `example-operator`, `example-agent`).
- **No commit attribution trailers:** Omit `Co-Authored-By`, `Generated-By`, `Generated-with`, and robot emojis from commit messages.
- **Honest enforcement labels (`I4`):** Never label a fail-open hook or instructed norm as `ENFORCED`.

---

## Licensing of contributions

By submitting a pull request to this repository, you agree to license your contributions under the repository's dual-license structure:

- Changes to methodology prose, specifications, and governance templates (`README.md`, `ADOPTING.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `methodology/**`, `enforcement/ci/EvidenceGate-Spec.md`, `enforcement/vm-blueprint/Ubuntu2404-VM-Blueprint.md`) are licensed under **CC BY 4.0** ([`LICENSE`](LICENSE)).
- Changes to executable scripts, hooks, workflows, configurations, and tests under `enforcement/` are licensed under the **MIT License** ([`LICENSE-CODE`](LICENSE-CODE)).
