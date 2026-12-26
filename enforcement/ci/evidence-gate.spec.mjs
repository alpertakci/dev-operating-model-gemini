/**
 * DOM-G v4.3 Evidence Gate — Full Red/Green Fixture Corpus (shared, zero-dependency Node 24 ESM)
 *
 * Runs with zero npm install under plain Node 24:
 *   node --test scripts/evidence-gate.spec.mjs
 *
 * Covers every mandatory case in EvidenceGate-Spec.md §3.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { decideGate, runGate } from "./evidence-gate.ts";

const BASE_SHA = "1111111111111111111111111111111111111111";
const BASE_OLD = "0000000000000000000000000000000000000000";
const C1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const C2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const C3 = "cccccccccccccccccccccccccccccccccccccccc";
const C4 = "dddddddddddddddddddddddddddddddddddddddd";
const SCOPE_SHA = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const SCOPE_SHA_ALT = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

const DEFAULT_CONFIG = {
  "low-risk": ["docs/**", "!docs/scopes/**", "README.md"].join("\n"),
  "high-risk": [
    ".agents/**",
    "AGENTS.md",
    "GEMINI.md",
    ".github/**",
    ".githooks/**",
    ".nvmrc",
    "scripts/evidence-gate*",
    "lib/admin/**",
    "db/migrations/**",
  ].join("\n"),
  qe: ["app/**", "components/**"].join("\n"),
  scopePath: "docs/scopes/",
  seatPrefix: "px",
  operatorLogin: "example-operator",
};

const DEFAULT_SCOPE_BYTES = new TextEncoder().encode(""); // sha256 === SCOPE_SHA

function makeVerdict(opts) {
  const lines = [];
  if (opts.extraTop) lines.push(opts.extraTop);
  lines.push(`VERDICT: ${opts.verdict}`);
  lines.push(`RANGE: ${opts.base ?? BASE_SHA}...${opts.head}`);
  lines.push(`SCOPE: ${opts.scope ?? `docs/scopes/story-1.md ${SCOPE_SHA}`}`);
  lines.push(`FINDINGS: ${opts.findings ?? "none"}`);
  lines.push("EVIDENCE: npm test -> PASS (12/12)");
  lines.push(`PRIOR: ${opts.prior ?? "none"}`);
  return lines.join("\n") + "\n";
}

function makeCompare(commits, opts) {
  const bySha = new Map(commits.map((c, i) => [c.sha.toLowerCase(), { c, i }]));
  return (base, head) => {
    const b = base.toLowerCase();
    const h = head.toLowerCase();
    if (h === BASE_SHA) {
      if (opts?.nonAncestorBases?.has(b)) {
        return { status: "diverged", mergeBaseSha: BASE_OLD, files: [] };
      }
      return { status: b === BASE_SHA ? "identical" : "ahead", mergeBaseSha: b, files: [] };
    }
    const bInfo = bySha.get(b);
    const hInfo = bySha.get(h);
    if (bInfo && hInfo) {
      const slice = commits.slice(bInfo.i + 1, hInfo.i + 1);
      const files = slice.flatMap((c) => [...c.files]);
      return { status: bInfo.i === hInfo.i ? "identical" : "ahead", mergeBaseSha: b, files };
    }
    const mergeBaseSha = opts?.wrongMergeBaseFor?.has(b) ? BASE_OLD : BASE_SHA;
    return { status: "ahead", mergeBaseSha, files: [] };
  };
}

function baseInput(overrides) {
  const head = overrides.prHeadSha ?? overrides.commits[overrides.commits.length - 1].sha;
  return {
    prNumber: 42,
    baseSha: BASE_SHA,
    eventHeadSha: overrides.eventHeadSha ?? head,
    prHeadSha: head,
    commits: overrides.commits,
    files: overrides.files,
    reviewFiles: overrides.reviewFiles ?? [],
    prReviews: overrides.prReviews ?? [],
    config: overrides.config ?? DEFAULT_CONFIG,
    lockfileChecksPassed: overrides.lockfileChecksPassed ?? false,
    compareCommits: overrides.compareCommits ?? makeCompare(overrides.commits),
    readFileBytesAtCommit:
      "readFileBytesAtCommit" in overrides
        ? overrides.readFileBytesAtCommit
        : () => DEFAULT_SCOPE_BYTES,
  };
}

test("GREEN: Level 0 doc-only PR passes with zero verdict files", async () => {
  const files = [{ filename: "docs/notes.md", status: "modified" }];
  const res = await decideGate(baseInput({ commits: [{ sha: C1, subject: "docs: update notes", files }], files }));
  assert.equal(res.pass, true, res.lines.join("\n"));
  assert.equal(res.level, 0);
  assert.deepEqual(res.dueSeats, []);
});

test("GREEN: Level 1 standard PR passes with QA + SA verdicts and new scope file excluded", async () => {
  const c1Files = [
    { filename: "docs/scopes/story-1.md", status: "added" },
    { filename: "lib/utils/format.ts", status: "modified" },
  ];
  const c2Files = [
    { filename: `reviews/${C1.slice(0, 7)}-px-qa.md`, status: "added" },
    { filename: `reviews/${C1.slice(0, 7)}-px-sa.md`, status: "added" },
  ];
  const res = await decideGate(
    baseInput({
      commits: [
        { sha: C1, subject: "feat: formatter", files: c1Files },
        { sha: C2, subject: "chore: verdicts", files: c2Files },
      ],
      files: [...c1Files, ...c2Files],
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
      ],
    }),
  );
  assert.equal(res.pass, true, res.lines.join("\n"));
  assert.equal(res.level, 1);
  assert.deepEqual(res.dueSeats, ["qa", "sa"]);
});

test("RED: Level 1 PR touching QE path fails when px-qe verdict is missing", async () => {
  const files = [{ filename: "components/Hero.tsx", status: "modified" }];
  const res = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "feat: hero", files }],
      files,
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
      ],
    }),
  );
  assert.equal(res.pass, false);
  assert.equal(res.level, 1);
  assert.deepEqual(res.dueSeats, ["qa", "sa", "qe"]);
  assert.ok(res.reasons.some((r) => r.includes("qe: missing")));
});

test("RED: Level 2 high-risk PR fails when SA verdict is earlier than QA verdict", async () => {
  const c1Files = [{ filename: "lib/admin/auth.ts", status: "modified" }];
  const c2Files = [{ filename: "README.md", status: "modified" }];
  const res = await decideGate(
    baseInput({
      commits: [
        { sha: C1, subject: "feat: auth", files: c1Files },
        { sha: C2, subject: "docs: readme", files: c2Files },
      ],
      files: [...c1Files, ...c2Files],
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
        { name: `${C2.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C2 }) },
      ],
    }),
  );
  assert.equal(res.pass, false);
  assert.equal(res.level, 2);
  assert.ok(res.reasons.some((r) => r.includes("Level 2 SA freshness failed")));
});

test("RED: Unreadable high-risk.paths fails closed as Level 2", async () => {
  const files = [{ filename: "docs/notes.md", status: "modified" }];
  const res = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "docs", files }],
      files,
      config: { ...DEFAULT_CONFIG, "high-risk": null },
    }),
  );
  assert.equal(res.pass, false);
  assert.equal(res.level, 2);
  assert.ok(res.reasons.some((r) => r.includes("high-risk.paths")));
});

test("RED: SCOPE SHA-256 mismatch between QA and SA fails closed", async () => {
  const files = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const res = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "feat", files }],
      files,
      reviewFiles: [
        {
          name: `${C1.slice(0, 7)}-px-qa.md`,
          text: makeVerdict({ verdict: "PASS", head: C1, scope: `docs/scopes/s1.md ${SCOPE_SHA}` }),
        },
        {
          name: `${C1.slice(0, 7)}-px-sa.md`,
          text: makeVerdict({ verdict: "PASS", head: C1, scope: `docs/scopes/s1.md ${SCOPE_SHA_ALT}` }),
        },
      ],
    }),
  );
  assert.equal(res.pass, false);
  assert.ok(res.reasons.some((r) => r.includes("SCOPE mismatch")));
});

test("RED: SCOPE: none rejected on code PR", async () => {
  const files = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const res = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "feat", files }],
      files,
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C1, scope: "none" }) },
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1, scope: "none" }) },
      ],
    }),
  );
  assert.equal(res.pass, false);
  assert.ok(res.reasons.some((r) => r.includes("SCOPE: none is only allowed")));
});

test("GREEN: Lockfile-only PR passes Level 0 when integrity+age checks pass, else Level 1 SA-only", async () => {
  const files = [{ filename: "package-lock.json", status: "modified" }];
  const passL0 = await decideGate(
    baseInput({ commits: [{ sha: C1, subject: "chore: lockfile", files }], files, lockfileChecksPassed: true }),
  );
  assert.equal(passL0.pass, true);
  assert.equal(passL0.level, 0);

  const l1SaOnly = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "chore: lockfile", files }],
      files,
      lockfileChecksPassed: false,
      reviewFiles: [{ name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1, scope: "none" }) }],
    }),
  );
  assert.equal(l1SaOnly.pass, true, l1SaOnly.lines.join("\n"));
  assert.equal(l1SaOnly.level, 1);
  assert.deepEqual(l1SaOnly.dueSeats, ["sa"]);
});

test("RED: Modifying or deleting an earlier verdict file fails closed", async () => {
  const c1Files = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const c2Files = [{ filename: `reviews/${C1.slice(0, 7)}-px-qa.md`, status: "modified" }];
  const res = await decideGate(
    baseInput({
      commits: [
        { sha: C1, subject: "feat", files: c1Files },
        { sha: C2, subject: "tamper verdict", files: c2Files },
      ],
      files: c1Files,
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
      ],
    }),
  );
  assert.equal(res.pass, false);
  assert.ok(res.reasons.some((r) => r.includes("append-only violation")));
});

test("GREEN: Single -void.md retires a bad verdict and allows clean recovery within total round cap", async () => {
  const c1Files = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const c2Files = [
    { filename: `reviews/${C1.slice(0, 7)}-px-qa.md`, status: "added" },
    { filename: `reviews/${C1.slice(0, 7)}-px-qa-void.md`, status: "added" },
    { filename: "README.md", status: "modified" },
  ];
  const res = await decideGate(
    baseInput({
      commits: [
        { sha: C1, subject: "feat", files: c1Files },
        { sha: C2, subject: "void bad spawn + clean rerun", files: c2Files },
      ],
      files: [...c1Files, ...c2Files],
      reviewFiles: [
        {
          name: `${C1.slice(0, 7)}-px-qa.md`,
          text: makeVerdict({ verdict: "BLOCK", head: C1, findings: "- F1 lib/utils/format.ts:1 high blocking bad spawn" }),
        },
        { name: `${C1.slice(0, 7)}-px-qa-void.md`, text: "Voided due to constitution spawn failure." },
        { name: `${C2.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C2 }) },
        { name: `${C2.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C2 }) },
      ],
    }),
  );
  assert.equal(res.pass, true, res.lines.join("\n"));
});

test("RED & GREEN: Void cap rejects >1 void per seat, orphan void, and >3 total rounds without FIX-FINAL", async () => {
  const f1 = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const commits4 = [
    { sha: C1, subject: "r1", files: f1 },
    { sha: C2, subject: "r2", files: f1 },
    { sha: C3, subject: "r3", files: f1 },
    { sha: C4, subject: "r4", files: f1 },
  ];

  // 1. Two voids on the same seat -> RED (even if final verdict is PASS)
  const twoVoids = await decideGate(
    baseInput({
      commits: commits4.slice(0, 3),
      files: f1,
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "BLOCK", head: C1, findings: "- F1 lib/utils/format.ts:1 high blocking b1" }) },
        { name: `${C1.slice(0, 7)}-px-qa-void.md`, text: "Void 1: spawn error." },
        { name: `${C2.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "BLOCK", head: C2, findings: "- F1 lib/utils/format.ts:1 high blocking b2" }) },
        { name: `${C2.slice(0, 7)}-px-qa-void.md`, text: "Void 2: second void attempt." },
        { name: `${C3.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C3 }) },
        { name: `${C3.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C3 }) },
      ],
    }),
  );
  assert.equal(twoVoids.pass, false);
  assert.ok(twoVoids.reasons.some((r) => r.includes("exceeded maximum 1 voided verdict")), twoVoids.lines.join("\n"));

  // 2. Orphan -void.md without matching verdict -> RED
  const orphanVoid = await decideGate(
    baseInput({
      commits: commits4.slice(0, 2),
      files: f1,
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa-void.md`, text: "Orphan void file." },
        { name: `${C2.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C2 }) },
        { name: `${C2.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C2 }) },
      ],
    }),
  );
  assert.equal(orphanVoid.pass, false);
  assert.ok(orphanVoid.reasons.some((r) => r.includes("no matching verdict file")), orphanVoid.lines.join("\n"));

  // 3. 1 void + 3 valid rounds = 4 total rounds without FIX-FINAL -> RED (total cap = 3)
  const baseFourRounds = [
    { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "BLOCK", head: C1, findings: "- F1 lib/utils/format.ts:1 high blocking bad spawn" }) },
    { name: `${C1.slice(0, 7)}-px-qa-void.md`, text: "Void 1: bad spawn." },
    { name: `${C2.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "BLOCK", head: C2, findings: "- F1 lib/utils/format.ts:1 high blocking bug 1" }) },
    { name: `${C3.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "BLOCK", head: C3, findings: "- F2 lib/utils/format.ts:9 high blocking bug 2", prior: "- F1 high blocking closed" }) },
    { name: `${C4.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C4, prior: "- F2 high blocking closed" }) },
    { name: `${C4.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C4 }) },
  ];
  const fourNoFixFinal = await decideGate(
    baseInput({ commits: commits4, files: f1, reviewFiles: baseFourRounds }),
  );
  assert.equal(fourNoFixFinal.pass, false);
  assert.ok(fourNoFixFinal.reasons.some((r) => r.includes("total rounds including voided verdicts")), fourNoFixFinal.lines.join("\n"));

  // 4. Same 1 void + 3 valid rounds WITH FIX-FINAL on C3 -> GREEN (cap = 4 with FIX-FINAL)
  const fourWithFixFinal = await decideGate(
    baseInput({
      commits: commits4,
      files: f1,
      reviewFiles: [
        ...baseFourRounds,
        { name: `${C3.slice(0, 7)}-decision.md`, text: "DECISION: FIX-FINAL\nReason: allow final fix after earlier spawn void.\n" },
      ],
    }),
  );
  assert.equal(fourWithFixFinal.pass, true, fourWithFixFinal.lines.join("\n"));
});

test("RED: Re-marking a prior blocking finding as non-blocking or routed fails closed", async () => {
  const c1Files = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const c2Files = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const r1 = {
    name: `${C1.slice(0, 7)}-px-qa.md`,
    text: makeVerdict({ verdict: "BLOCK", head: C1, findings: "- F1 lib/utils/format.ts:10 high blocking missing null check" }),
  };

  const reMarked = await decideGate(
    baseInput({
      commits: [
        { sha: C1, subject: "r1", files: c1Files },
        { sha: C2, subject: "r2", files: c2Files },
      ],
      files: c1Files,
      reviewFiles: [
        r1,
        { name: `${C2.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C2, prior: "- F1 high non-blocking closed" }) },
        { name: `${C2.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C2 }) },
      ],
    }),
  );
  assert.equal(reMarked.pass, false);
  assert.ok(reMarked.reasons.some((r) => r.includes("altered blocking mark of F1")));

  const routed = await decideGate(
    baseInput({
      commits: [
        { sha: C1, subject: "r1", files: c1Files },
        { sha: C2, subject: "r2", files: c2Files },
      ],
      files: c1Files,
      reviewFiles: [
        r1,
        { name: `${C2.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C2, prior: "- F1 high blocking routed" }) },
        { name: `${C2.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C2 }) },
      ],
    }),
  );
  assert.equal(routed.pass, false);
  assert.ok(routed.reasons.some((r) => r.includes("marked blocking finding F1 as routed")));
});

test("RED & GREEN: Stuck review ACCEPT requires stuck state, -stuck.md, and GitHub operator APPROVED review on head", async () => {
  const c1Files = [{ filename: "lib/admin/auth.ts", status: "modified" }];
  const c2Files = [{ filename: "lib/admin/auth.ts", status: "modified" }];
  const baseReviews = [
    { name: `${C2.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C2 }) },
    {
      name: `${C1.slice(0, 7)}-px-sa.md`,
      text: makeVerdict({ verdict: "BLOCK", head: C1, findings: "- F1 lib/admin/auth.ts:5 high blocking session token TTL too wide" }),
    },
    {
      name: `${C2.slice(0, 7)}-px-sa.md`,
      text: makeVerdict({
        verdict: "BLOCK",
        head: C2,
        findings: "- F2 lib/admin/auth.ts:5 high blocking still open",
        prior: "- F1 high blocking open",
      }),
    },
  ];
  const commits = [
    { sha: C1, subject: "r1", files: c1Files },
    { sha: C2, subject: "r2", files: c2Files },
  ];

  // 1. Stuck with no decision -> FAIL
  const stuck = await decideGate(baseInput({ commits, files: c1Files, reviewFiles: baseReviews }));
  assert.equal(stuck.pass, false);
  assert.ok(stuck.reasons.some((r) => r.includes("sa: stuck")));

  // 2. Stuck + ACCEPT without reviews/<HASH>-stuck.md -> FAIL
  const acceptNoStuckNote = await decideGate(
    baseInput({
      commits,
      files: c1Files,
      reviewFiles: [...baseReviews, { name: `${C2.slice(0, 7)}-decision.md`, text: "DECISION: ACCEPT\nReason: accepted.\n" }],
      prReviews: [{ userLogin: "example-operator", state: "APPROVED", commitId: C2 }],
    }),
  );
  assert.equal(acceptNoStuckNote.pass, false);
  assert.ok(acceptNoStuckNote.reasons.some((r) => r.includes("-stuck.md")));

  // 3. Stuck + -stuck.md + self-written OPERATOR_APPROVAL quote WITHOUT GitHub review -> FAIL
  const acceptSpoofedText = await decideGate(
    baseInput({
      commits,
      files: c1Files,
      reviewFiles: [
        ...baseReviews,
        { name: `${C2.slice(0, 7)}-stuck.md`, text: "Stuck note: SA F1 open after round 2." },
        {
          name: `${C2.slice(0, 7)}-decision.md`,
          text: [
            "DECISION: ACCEPT",
            "Reason: accepted with documented compensating control.",
            'OPERATOR_APPROVAL: "yes" (2026-12-26 12:00 UTC)',
          ].join("\n"),
        },
      ],
      prReviews: [],
    }),
  );
  assert.equal(acceptSpoofedText.pass, false);
  assert.ok(acceptSpoofedText.reasons.some((r) => r.includes("GitHub APPROVED review")));

  // 4. Stale approval (on C1 instead of head C2) or non-operator approval or dismissed approval -> FAIL
  const staleApproval = await decideGate(
    baseInput({
      commits,
      files: c1Files,
      reviewFiles: [
        ...baseReviews,
        { name: `${C2.slice(0, 7)}-stuck.md`, text: "Stuck note: SA F1 open." },
        { name: `${C2.slice(0, 7)}-decision.md`, text: "DECISION: ACCEPT\nReason: compensating control.\n" },
      ],
      prReviews: [{ userLogin: "example-operator", state: "APPROVED", commitId: C1 }],
    }),
  );
  assert.equal(staleApproval.pass, false);

  const dismissedApproval = await decideGate(
    baseInput({
      commits,
      files: c1Files,
      reviewFiles: [
        ...baseReviews,
        { name: `${C2.slice(0, 7)}-stuck.md`, text: "Stuck note: SA F1 open." },
        { name: `${C2.slice(0, 7)}-decision.md`, text: "DECISION: ACCEPT\nReason: compensating control.\n" },
      ],
      prReviews: [
        { userLogin: "example-operator", state: "APPROVED", commitId: C2 },
        { userLogin: "example-operator", state: "DISMISSED", commitId: C2 },
      ],
    }),
  );
  assert.equal(dismissedApproval.pass, false);

  const agentApproval = await decideGate(
    baseInput({
      commits,
      files: c1Files,
      reviewFiles: [
        ...baseReviews,
        { name: `${C2.slice(0, 7)}-stuck.md`, text: "Stuck note: SA F1 open." },
        { name: `${C2.slice(0, 7)}-decision.md`, text: "DECISION: ACCEPT\nReason: compensating control.\n" },
      ],
      prReviews: [{ userLogin: "example-agent", state: "APPROVED", commitId: C2 }],
    }),
  );
  assert.equal(agentApproval.pass, false);

  // 5. GREEN: Stuck + -stuck.md + ACCEPT + active GitHub APPROVED review from operator on head C2 -> PASS
  const acceptWithGithubReview = await decideGate(
    baseInput({
      commits,
      files: c1Files,
      reviewFiles: [
        ...baseReviews,
        { name: `${C2.slice(0, 7)}-stuck.md`, text: "Stuck note: SA F1 open after round 2." },
        { name: `${C2.slice(0, 7)}-decision.md`, text: "DECISION: ACCEPT\nReason: accepted with documented compensating control.\n" },
      ],
      prReviews: [
        { userLogin: "example-operator", state: "APPROVED", commitId: C2 },
        { userLogin: "example-operator", state: "COMMENTED", commitId: C2 },
      ],
    }),
  );
  assert.equal(acceptWithGithubReview.pass, true, acceptWithGithubReview.lines.join("\n"));
});

test("RED: Non-stuck first-round QA BLOCK cannot be cleared by DECISION: ACCEPT", async () => {
  const f1 = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const res = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "r1", files: f1 }],
      files: f1,
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "BLOCK", head: C1, findings: "- F1 lib/utils/format.ts:1 high blocking real defect" }) },
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
        { name: `${C1.slice(0, 7)}-stuck.md`, text: "Premature stuck note on round 1." },
        { name: `${C1.slice(0, 7)}-decision.md`, text: "DECISION: ACCEPT\nReason: ship it.\n" },
      ],
      prReviews: [{ userLogin: "example-operator", state: "APPROVED", commitId: C1 }],
    }),
  );
  assert.equal(res.pass, false);
  assert.ok(res.reasons.some((r) => r.includes("not gate-computed stuck")));
});

test("RED: Built-in high-risk floor, manifest minimum, and mixed lockfile rules resist list bypasses", async () => {
  // Case A: Lockfile + README.md with package-lock.json on low-risk.paths and lockfile checks FALSE -> Level 1 (not Level 0)
  const mixedLockFiles = [
    { filename: "README.md", status: "modified" },
    { filename: "package-lock.json", status: "modified" },
  ];
  const mixedLock = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "mixed lockfile + doc", files: mixedLockFiles }],
      files: mixedLockFiles,
      config: { ...DEFAULT_CONFIG, "low-risk": "docs/**\nREADME.md\npackage-lock.json\n" },
      lockfileChecksPassed: false,
    }),
  );
  assert.equal(mixedLock.pass, false);
  assert.equal(mixedLock.level, 1);
  assert.deepEqual(mixedLock.dueSeats, ["qa", "sa"]);

  // Case B: package.json matched by *.json glob in low-risk.paths -> Level 1 (manifest minimum)
  const manifestGlobFiles = [{ filename: "package.json", status: "modified" }];
  const manifestGlob = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "manifest bump", files: manifestGlobFiles }],
      files: manifestGlobFiles,
      config: { ...DEFAULT_CONFIG, "low-risk": "docs/**\n*.json\n" },
    }),
  );
  assert.equal(manifestGlob.pass, false);
  assert.equal(manifestGlob.level, 1);
  assert.deepEqual(manifestGlob.dueSeats, ["qa", "sa"]);

  // Case C: Floor path (.github/workflows/ci.yml) negated in high-risk.paths and added to low-risk.paths -> STILL Level 2
  const negatedFloorFiles = [{ filename: ".github/workflows/ci.yml", status: "modified" }];
  const negatedFloor = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "sneak workflow", files: negatedFloorFiles }],
      files: negatedFloorFiles,
      config: {
        ...DEFAULT_CONFIG,
        "high-risk": ".github/**\n!.github/workflows/**\n.nvmrc\n",
        "low-risk": "docs/**\n.github/workflows/**\n",
      },
    }),
  );
  assert.equal(negatedFloor.pass, false);
  assert.equal(negatedFloor.level, 2);
  assert.deepEqual(negatedFloor.dueSeats, ["qa", "sa"]);
});

test("RED: Third round after a passing second round fails closed", async () => {
  const f1 = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const commits = [
    { sha: C1, subject: "r1", files: f1 },
    { sha: C2, subject: "r2", files: f1 },
    { sha: C3, subject: "r3", files: f1 },
  ];
  const reviews = [C1, C2, C3].flatMap((sha) => [
    { name: `${sha.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: sha }) },
    { name: `${sha.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: sha }) },
  ]);
  const res = await decideGate(baseInput({ commits, files: f1, reviewFiles: reviews }));
  assert.equal(res.pass, false);
  assert.ok(res.reasons.some((r) => r.includes("round 3 is only allowed when round 2")));
});

test("RED: Committed SCOPE file SHA-256 mismatch or missing file fails closed", async () => {
  const f1 = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const reviews = [
    { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
    { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
  ];

  const wrongBytes = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "feat", files: f1 }],
      files: f1,
      reviewFiles: reviews,
      readFileBytesAtCommit: () => new TextEncoder().encode("tampered scope body"),
    }),
  );
  assert.equal(wrongBytes.pass, false);
  assert.ok(wrongBytes.reasons.some((r) => r.includes("SCOPE SHA-256 mismatch against committed file")));

  const missingScope = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "feat", files: f1 }],
      files: f1,
      reviewFiles: reviews,
      readFileBytesAtCommit: () => null,
    }),
  );
  assert.equal(missingScope.pass, false);
  assert.ok(missingScope.reasons.some((r) => r.includes("committed SCOPE file")));
});

test("RED: Post-verdict QE test file invalidates earlier verdicts", async () => {
  const c1Files = [{ filename: "app/page.tsx", status: "modified" }];
  const c2Files = [{ filename: "e2e/new.spec.ts", status: "added" }];
  const res = await decideGate(
    baseInput({
      commits: [
        { sha: C1, subject: "feat: page", files: c1Files },
        { sha: C2, subject: "test: qe spec", files: c2Files },
      ],
      files: [...c1Files, ...c2Files],
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
        { name: `${C1.slice(0, 7)}-px-qe.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
      ],
    }),
  );
  assert.equal(res.pass, false);
  assert.ok(res.reasons.some((r) => r.includes("does not cover PR head")));
});

test("GREEN & RED: Round 3 newly discovered blocker -> FIX-FINAL pass green vs double FIX-FINAL red", async () => {
  const f1 = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const commits = [
    { sha: C1, subject: "r1", files: f1 },
    { sha: C2, subject: "r2", files: f1 },
    { sha: C3, subject: "r3", files: f1 },
    { sha: C4, subject: "r4 fix-final", files: f1 },
  ];
  const reviews = [
    { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "BLOCK", head: C1, findings: "- F1 lib/utils/format.ts:1 high blocking bug 1" }) },
    {
      name: `${C2.slice(0, 7)}-px-qa.md`,
      text: makeVerdict({ verdict: "BLOCK", head: C2, findings: "- F2 lib/utils/format.ts:9 high blocking newly found bug 2", prior: "- F1 high blocking closed" }),
    },
    {
      name: `${C3.slice(0, 7)}-px-qa.md`,
      text: makeVerdict({ verdict: "BLOCK", head: C3, findings: "- F3 lib/utils/format.ts:12 high blocking third round block", prior: "- F2 high blocking closed" }),
    },
    { name: `${C3.slice(0, 7)}-decision.md`, text: "DECISION: FIX-FINAL\nReason: one final fix for F3.\n" },
    { name: `${C4.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C4, prior: "- F3 high blocking closed" }) },
    { name: `${C4.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C4 }) },
  ];

  const fixFinalPass = await decideGate(baseInput({ commits, files: f1, reviewFiles: reviews }));
  assert.equal(fixFinalPass.pass, true, fixFinalPass.lines.join("\n"));

  const doubleFixFinal = await decideGate(
    baseInput({
      commits,
      files: f1,
      reviewFiles: [...reviews, { name: `${C4.slice(0, 7)}-decision.md`, text: "DECISION: FIX-FINAL\nReason: second one.\n" }],
    }),
  );
  assert.equal(doubleFixFinal.pass, false);
  assert.ok(doubleFixFinal.reasons.some((r) => r.includes("at most one FIX-FINAL")));
});

test("RED: Bad RANGE base (non-ancestor) and unreviewed post-verdict code commit fail closed", async () => {
  const f1 = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const f2 = [{ filename: "lib/utils/other.ts", status: "modified" }];

  const badBase = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "feat", files: f1 }],
      files: f1,
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", base: BASE_OLD, head: C1 }) },
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
      ],
      compareCommits: makeCompare([{ sha: C1, subject: "feat", files: f1 }], { nonAncestorBases: new Set([BASE_OLD]) }),
    }),
  );
  assert.equal(badBase.pass, false);
  assert.ok(badBase.reasons.some((r) => r.includes("not an ancestor of base tip")));

  const staleHead = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "feat", files: f1 }, { sha: C2, subject: "unreviewed code", files: f2 }],
      files: [...f1, ...f2],
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
      ],
    }),
  );
  assert.equal(staleHead.pass, false);
  assert.ok(staleHead.reasons.some((r) => r.includes("does not cover PR head")));
});

test("RED: Modifying an existing scope file counts toward review level (not excluded)", async () => {
  const files = [{ filename: "docs/scopes/existing-story.md", status: "modified" }];
  const res = await decideGate(baseInput({ commits: [{ sha: C1, subject: "docs: alter existing scope", files }], files }));
  assert.equal(res.pass, false);
  assert.equal(res.level, 1);
  assert.deepEqual(res.dueSeats, ["qa", "sa"]);
});

test("RED: Qualified PASS and loose verdict line before VERDICT: fail closed", async () => {
  const files = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const qualified = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "feat", files }],
      files,
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS with minor caveat", head: C1 }) },
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
      ],
    }),
  );
  assert.equal(qualified.pass, false);
  assert.ok(qualified.reasons.some((r) => r.includes("PASS with a qualifier")));

  const loose = await decideGate(
    baseInput({
      commits: [{ sha: C1, subject: "feat", files }],
      files,
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "PASS", head: C1, extraTop: "Verdict: BLOCK" }) },
        { name: `${C1.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C1 }) },
      ],
    }),
  );
  assert.equal(loose.pass, false);
  assert.ok(loose.reasons.some((r) => r.includes("loose verdict line")));
});

test("RED: PASS while PRIOR still leaves an earlier blocking finding open fails closed", async () => {
  const f1 = [{ filename: "lib/utils/format.ts", status: "modified" }];
  const res = await decideGate(
    baseInput({
      commits: [
        { sha: C1, subject: "r1", files: f1 },
        { sha: C2, subject: "r2", files: f1 },
        { sha: C3, subject: "r3 fix-final", files: f1 },
      ],
      files: f1,
      reviewFiles: [
        { name: `${C1.slice(0, 7)}-px-qa.md`, text: makeVerdict({ verdict: "BLOCK", head: C1, findings: "- F1 lib/utils/format.ts:1 high blocking bug" }) },
        {
          name: `${C2.slice(0, 7)}-px-qa.md`,
          text: makeVerdict({ verdict: "BLOCK", head: C2, findings: "- F2 lib/utils/format.ts:1 high blocking still broken", prior: "- F1 high blocking open" }),
        },
        { name: `${C2.slice(0, 7)}-decision.md`, text: "DECISION: FIX-FINAL\nReason: one final try.\n" },
        {
          name: `${C3.slice(0, 7)}-px-qa.md`,
          text: makeVerdict({ verdict: "PASS", head: C3, prior: "- F1 high blocking open\n- F2 high blocking closed" }),
        },
        { name: `${C3.slice(0, 7)}-px-sa.md`, text: makeVerdict({ verdict: "PASS", head: C3 }) },
      ],
    }),
  );
  assert.equal(res.pass, false);
  assert.ok(res.reasons.some((r) => r.includes("VERDICT is PASS while earlier blocking finding F1 remains open")));
});

test("GREEN: runGate wires GitHub REST API responses and writes step summary", async () => {
  const qaText = makeVerdict({ verdict: "PASS", head: C1 });
  const saText = makeVerdict({ verdict: "PASS", head: C1 });
  const routes = {
    "/repos/example-org/example-app/pulls/7": { head: { sha: C2 }, base: { sha: BASE_SHA } },
    "/repos/example-org/example-app/pulls/7/files?per_page=100&page=1": [
      { filename: "lib/utils/format.ts", status: "modified" },
      { filename: `reviews/${C1.slice(0, 7)}-px-qa.md`, status: "added" },
      { filename: `reviews/${C1.slice(0, 7)}-px-sa.md`, status: "added" },
    ],
    "/repos/example-org/example-app/pulls/7/commits?per_page=100&page=1": [
      { sha: C1, commit: { message: "feat: format" } },
      { sha: C2, commit: { message: "chore: verdicts" } },
    ],
    "/repos/example-org/example-app/pulls/7/reviews?per_page=100&page=1": [],
    [`/repos/example-org/example-app/contents/docs/scopes/story-1.md?ref=${C1}`]: {
      type: "file",
      encoding: "base64",
      content: "",
      sha: "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
    },
    "/repos/example-org/example-app/git/blobs/e69de29bb2d1d6434b8b29ae775ad8c2e48c5391": {
      encoding: "base64",
      content: "",
    },
    [`/repos/example-org/example-app/commits/${C1}`]: { files: [{ filename: "lib/utils/format.ts", status: "modified" }] },
    [`/repos/example-org/example-app/commits/${C2}`]: {
      files: [
        { filename: `reviews/${C1.slice(0, 7)}-px-qa.md`, status: "added" },
        { filename: `reviews/${C1.slice(0, 7)}-px-sa.md`, status: "added" },
      ],
    },
    [`/repos/example-org/example-app/git/commits/${C2}`]: { tree: { sha: "2222222222222222222222222222222222222222" } },
    "/repos/example-org/example-app/git/trees/2222222222222222222222222222222222222222": {
      truncated: false,
      tree: [{ path: "reviews", type: "tree", sha: "3333333333333333333333333333333333333333" }],
    },
    "/repos/example-org/example-app/git/trees/3333333333333333333333333333333333333333": {
      truncated: false,
      tree: [
        { path: "9999999-px-qa.md", type: "blob", sha: "6666666666666666666666666666666666666666" },
        { path: `${C1.slice(0, 7)}-px-qa.md`, type: "blob", sha: "4444444444444444444444444444444444444444" },
        { path: `${C1.slice(0, 7)}-px-sa.md`, type: "blob", sha: "5555555555555555555555555555555555555555" },
      ],
    },
    "/repos/example-org/example-app/git/blobs/4444444444444444444444444444444444444444": {
      encoding: "base64",
      content: Buffer.from(qaText, "utf8").toString("base64"),
    },
    "/repos/example-org/example-app/git/blobs/5555555555555555555555555555555555555555": {
      encoding: "base64",
      content: Buffer.from(saText, "utf8").toString("base64"),
    },
    [`/repos/example-org/example-app/compare/${BASE_SHA}...${C1}`]: { status: "ahead", merge_base_commit: { sha: BASE_SHA }, files: [] },
    [`/repos/example-org/example-app/compare/${BASE_SHA}...${BASE_SHA}`]: { status: "identical", merge_base_commit: { sha: BASE_SHA }, files: [] },
    [`/repos/example-org/example-app/compare/${C1}...${C2}`]: {
      status: "ahead",
      merge_base_commit: { sha: C1 },
      files: [
        { filename: `reviews/${C1.slice(0, 7)}-px-qa.md`, status: "added" },
        { filename: `reviews/${C1.slice(0, 7)}-px-sa.md`, status: "added" },
      ],
    },
  };

  const out = [];
  let summary = "";
  const code = await runGate({
    env: {
      GATE_REPOSITORY: "example-org/example-app",
      GATE_PR_NUMBER: "7",
      GATE_HEAD_SHA: C2,
      GITHUB_TOKEN: "dummy-test-token",
      GITHUB_STEP_SUMMARY: "/tmp/summary.md",
    },
    fetch: async (url) => {
      const path = url.replace("https://api.github.com", "");
      if (!(path in routes)) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => routes[path] };
    },
    readOptionalText: (rel) => {
      if (rel.endsWith("low-risk.paths")) return DEFAULT_CONFIG["low-risk"];
      if (rel.endsWith("high-risk.paths")) return DEFAULT_CONFIG["high-risk"];
      if (rel.endsWith("qe.paths")) return DEFAULT_CONFIG.qe;
      if (rel.endsWith("scope-path.txt")) return DEFAULT_CONFIG.scopePath;
      if (rel.endsWith("seat-prefix.txt")) return DEFAULT_CONFIG.seatPrefix;
      if (rel.endsWith("operator-login.txt")) return DEFAULT_CONFIG.operatorLogin;
      return null;
    },
    write: (line) => out.push(line),
    appendSummary: (_p, md) => {
      summary += md;
    },
  });

  assert.equal(code, 0, out.join("\n"));
  assert.ok(summary.includes("## evidence-gate (v4.3-G): PASS"));
});

test("RED: runGate fails closed when GitHub commit or compare file list hits 300-file cap", async () => {
  const files300 = Array.from({ length: 300 }, (_, i) => ({ filename: `src/f${i}.ts`, status: "modified" }));
  const routes = {
    "/repos/example-org/example-app/pulls/9": { head: { sha: C1 }, base: { sha: BASE_SHA }, changed_files: 1, commits: 1 },
    "/repos/example-org/example-app/pulls/9/files?per_page=100&page=1": [{ filename: "src/f0.ts", status: "modified" }],
    "/repos/example-org/example-app/pulls/9/commits?per_page=100&page=1": [{ sha: C1, commit: { message: "huge commit" } }],
    [`/repos/example-org/example-app/commits/${C1}`]: { files: files300 },
  };
  const out = [];
  const code = await runGate({
    env: {
      GATE_REPOSITORY: "example-org/example-app",
      GATE_PR_NUMBER: "9",
      GATE_HEAD_SHA: C1,
      GITHUB_TOKEN: "dummy-test-token",
    },
    fetch: async (url) => {
      const path = url.replace("https://api.github.com", "");
      if (!(path in routes)) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => routes[path] };
    },
    readOptionalText: () => null,
    write: (line) => out.push(line),
    appendSummary: () => {},
  });
  assert.equal(code, 1);
  assert.ok(out.some((l) => l.includes("300-file cap")), out.join("\n"));
});
