/**
 * DOM-G v4.3 Evidence Gate (shared, zero-dependency Node 24 TypeScript)
 *
 * Implements Blind-Review Protocol v4.3-G (§6–§7) and EvidenceGate-Spec.md.
 *
 * Security model:
 * - Runs on `pull_request_target` against the default branch (`main`).
 * - Reads `.github/evidence-gate/*` strictly from the BASE checkout, never from the PR.
 * - Never checks out, fetches, or executes PR code; reads PR metadata, commits, diffs,
 *   and `reviews/` files exclusively through the GitHub REST API (or injected test deps).
 * - Escapes all control characters in untrusted PR strings before logging.
 * - Fails closed on any missing/unreadable list, API error, head race, invalid RANGE,
 *   append-only verdict violation, SCOPE mismatch, PRIOR tampering, or unresolved BLOCK/stuck state.
 *
 * Runs directly under plain Node 24 (`node scripts/evidence-gate.ts`) using erasable TypeScript
 * and `node:` built-ins only — zero `npm install` required.
 */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// ─── Vocabulary & Types ──────────────────────────────────────────────────────────────────────

export type SeatRole = "qa" | "sa" | "qe";
export const SEAT_ROLES: readonly SeatRole[] = ["qa", "sa", "qe"];

export type ReviewLevel = 0 | 1 | 2;

export type ListName = "low-risk" | "high-risk" | "qe";
export const LIST_NAMES: readonly ListName[] = ["low-risk", "high-risk", "qe"];

export function configPath(file: string): string {
  return `.github/evidence-gate/${file}`;
}

export const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "uv.lock",
  "poetry.lock",
  "Cargo.lock",
  "go.sum",
]);

export const MANIFEST_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)package\.json$/,
  /(?:^|\/)pyproject\.toml$/,
  /(?:^|\/)requirements(?:[-_.][^/]+)?\.txt$/,
  /(?:^|\/)Cargo\.toml$/,
  /(?:^|\/)go\.mod$/,
];

/**
 * Hard-coded mandatory high-risk floor (Blind-Review Protocol v4.3-G §6).
 * No omission or `!` negation in high-risk.paths or glob in low-risk.paths can exempt these paths.
 */
export const MANDATORY_HIGH_RISK_PATTERNS: readonly RegExp[] = [
  /^\.agents(?:\/|$)/,
  /(?:^|\/)AGENTS\.md$/,
  /(?:^|\/)GEMINI\.md$/,
  /^\.claude(?:\/|$)/,
  /(?:^|\/)CLAUDE\.md$/,
  /^\.github(?:\/|$)/,
  /^\.githooks(?:\/|$)/,
  /^\.nvmrc$/,
  /(?:^|\/)evidence-gate(?:\.[^/]+)?$/,
  /(?:^|\/)check-dom-g-rules\.[^/]+$/,
];

export function isMandatoryHighRiskFloor(path: string): boolean {
  return MANDATORY_HIGH_RISK_PATTERNS.some((re) => re.test(path));
}

export interface ChangedFile {
  filename: string;
  previous_filename?: string | null;
  /** GitHub API file status: "added" | "modified" | "removed" | "renamed" | "copied" | "changed" */
  status: string;
}

export interface PrCommit {
  sha: string;
  subject: string;
  files: readonly ChangedFile[];
}

export interface CompareResult {
  /** GitHub compare status: "identical" | "ahead" | "behind" | "diverged" */
  status: string;
  mergeBaseSha: string;
  files: readonly ChangedFile[];
}

export interface ReviewFile {
  /** Entry name directly under `reviews/`, e.g. `53f7ce4-px-qa.md` or `53f7ce4-decision.md`. */
  name: string;
  text: string;
}

export interface GateConfigTexts {
  "low-risk": string | null;
  "high-risk": string | null;
  qe: string | null;
  scopePath: string | null;
  /** Optional seat prefix (e.g. "px" -> expects px-qa/px-sa/px-qe). Null/empty accepts any `<prefix>-<role>` or bare `<role>`. */
  seatPrefix?: string | null;
  /** GitHub login of the sole operator authorized to approve Level-2 / SA ACCEPT overrides via PR review. */
  operatorLogin?: string | null;
}

export interface PrReview {
  userLogin: string;
  /** GitHub PR review state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING" */
  state: string;
  commitId: string;
}

export class GateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GateError";
  }
}

export class PathListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathListError";
  }
}

// ─── Safe Printing ───────────────────────────────────────────────────────────────────────────

/** Escapes control characters so untrusted PR text cannot inject log lines or workflow commands. */
export function printable(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    const control = (code < 0x20 && code !== 0x09) || code === 0x7f;
    out += control ? `\\x${code.toString(16).padStart(2, "0")}` : ch;
  }
  return out;
}

export function toStepSummary(lines: readonly string[], pass: boolean): string {
  const longestRun = Math.max(
    0,
    ...lines.map((l) => Math.max(0, ...(l.match(/`+/g) ?? []).map((r) => r.length))),
  );
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return [`## evidence-gate (v4.3-G): ${pass ? "PASS" : "FAIL"}`, "", `${fence}text`, ...lines, fence, ""].join("\n");
}

// ─── Glob / Path List Engine (.gitignore last-match-wins) ────────────────────────────────────

export interface PathPattern {
  source: string;
  negated: boolean;
  regex: RegExp;
}

export interface PathList {
  name: string;
  patterns: PathPattern[];
}

function segmentToRegex(segment: string): string {
  let out = "";
  for (const ch of segment) {
    if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[\\^$.|+()]/g, "\\$&");
  }
  return out;
}

export function compileGlob(glob: string, where: string): RegExp {
  if (glob === "") throw new PathListError(`${where}: empty pattern`);
  if (glob.startsWith("/")) throw new PathListError(`${where}: leading "/" is not allowed`);
  const forbidden = /[[\]{}]/.exec(glob);
  if (forbidden !== null) {
    throw new PathListError(`${where}: unsupported glob syntax "${forbidden[0]}"`);
  }
  const raw = glob.split("/");
  if (raw.some((s) => s === "")) throw new PathListError(`${where}: empty path segment`);
  const segments = raw.filter((s, i) => !(s === "**" && raw[i - 1] === "**"));
  if (segments.length === 1 && segments[0] === "**") return /^.*$/;
  let re = "";
  segments.forEach((segment, i) => {
    const last = i === segments.length - 1;
    if (segment === "**") {
      if (i === 0) re += "(?:[^/]+/)*";
      else if (last) re += "(?:/[^/]+)*";
      else re += "/(?:[^/]+/)*";
      return;
    }
    if (i > 0 && segments[i - 1] !== "**") re += "/";
    re += segmentToRegex(segment);
  });
  return new RegExp(`^${re}$`);
}

export function parsePathList(name: string, text: string): PathList {
  const patterns: PathPattern[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const negated = line.startsWith("!");
    const glob = negated ? line.slice(1) : line;
    patterns.push({ source: line, negated, regex: compileGlob(glob, `${name}:${index + 1}`) });
  });
  return { name, patterns };
}

export function matchesList(list: PathList, path: string): boolean {
  let matched = false;
  for (const pattern of list.patterns) {
    if (pattern.regex.test(path)) matched = !pattern.negated;
  }
  return matched;
}

export function parseScopePath(text: string | null): string {
  if (text === null) throw new PathListError(`${configPath("scope-path.txt")}: unreadable or missing`);
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
  if (lines.length !== 1) {
    throw new PathListError(`${configPath("scope-path.txt")}: must declare exactly one scope directory path`);
  }
  const raw = lines[0];
  if (raw.startsWith("/") || raw.includes("..") || raw.includes("\\")) {
    throw new PathListError(`${configPath("scope-path.txt")}: invalid scope path "${raw}"`);
  }
  return raw.endsWith("/") ? raw : `${raw}/`;
}

export function parseSeatPrefix(text: string | null | undefined): string | null {
  if (!text) return null;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
  if (lines.length === 0) return null;
  if (lines.length > 1 || !/^[a-z0-9]+$/.test(lines[0])) {
    throw new PathListError(`${configPath("seat-prefix.txt")}: invalid seat prefix`);
  }
  return lines[0];
}

export function parseOperatorLogin(text: string | null | undefined): string | null {
  if (!text) return null;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
  if (lines.length === 0) return null;
  if (lines.length > 1 || !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(lines[0])) {
    throw new PathListError(`${configPath("operator-login.txt")}: invalid GitHub login`);
  }
  return lines[0];
}

// ─── Path Classification & Level Computation (§6) ────────────────────────────────────────────

export function isReviewsPath(path: string): boolean {
  return path.startsWith("reviews/");
}

export function isLockfile(path: string): boolean {
  const base = path.split("/").pop() ?? "";
  return LOCKFILE_NAMES.has(base);
}

export function isManifest(path: string): boolean {
  return MANIFEST_PATTERNS.some((re) => re.test(path));
}

export function isLockfileOrManifest(path: string): boolean {
  return isLockfile(path) || isManifest(path);
}

export interface LevelComputation {
  level: ReviewLevel;
  dueSeats: SeatRole[];
  qeDue: boolean;
  lockfileOnly: boolean;
  lockfileOnlyMaxRounds: number | null;
  allowScopeNone: boolean;
  effectivePaths: string[];
  excludedNewScopeFiles: string[];
  triggers: string[];
  qeTriggers: string[];
  listErrors: string[];
}

export function computeReviewLevel(
  files: readonly ChangedFile[],
  lists: { lowRisk: PathList | null; highRisk: PathList | null; qe: PathList | null },
  scopePrefix: string | null,
  lockfileChecksPassed: boolean,
  listErrors: readonly string[],
): LevelComputation {
  const excludedNewScopeFiles: string[] = [];
  const effectiveSet = new Set<string>();
  const allNonReviewPaths = new Set<string>();

  for (const f of files) {
    const isNewScope =
      scopePrefix !== null &&
      f.status === "added" &&
      !f.previous_filename &&
      f.filename.startsWith(scopePrefix);

    if (!isReviewsPath(f.filename)) {
      allNonReviewPaths.add(f.filename);
      if (isNewScope) {
        excludedNewScopeFiles.push(f.filename);
      } else {
        effectiveSet.add(f.filename);
      }
    }
    if (f.previous_filename && !isReviewsPath(f.previous_filename)) {
      allNonReviewPaths.add(f.previous_filename);
      effectiveSet.add(f.previous_filename);
    }
  }

  const effectivePaths = [...effectiveSet];
  const allowScopeNone =
    allNonReviewPaths.size > 0 && [...allNonReviewPaths].every((p) => isLockfileOrManifest(p));

  const qeUnreadable = lists.qe === null;
  const qeTriggers = qeUnreadable
    ? ["(qe.paths unreadable — fail-closed)"]
    : effectivePaths.filter((p) => matchesList(lists.qe as PathList, p));
  const qeDue = qeUnreadable || qeTriggers.length > 0;

  // Fail closed on unreadable low-risk or high-risk list -> Level 2.
  if (lists.lowRisk === null || lists.highRisk === null) {
    const triggers = [...listErrors];
    const dueSeats: SeatRole[] = qeDue ? ["qa", "sa", "qe"] : ["qa", "sa"];
    return {
      level: 2,
      dueSeats,
      qeDue,
      lockfileOnly: false,
      lockfileOnlyMaxRounds: null,
      allowScopeNone,
      effectivePaths,
      excludedNewScopeFiles,
      triggers,
      qeTriggers,
      listErrors: [...listErrors],
    };
  }

  // High-risk paths (mandatory built-in floor OR repo high-risk.paths) -> Level 2.
  const highRiskHits = effectivePaths.filter(
    (p) => isMandatoryHighRiskFloor(p) || matchesList(lists.highRisk as PathList, p),
  );
  if (highRiskHits.length > 0) {
    const dueSeats: SeatRole[] = qeDue ? ["qa", "sa", "qe"] : ["qa", "sa"];
    return {
      level: 2,
      dueSeats,
      qeDue,
      lockfileOnly: false,
      lockfileOnlyMaxRounds: null,
      allowScopeNone,
      effectivePaths,
      excludedNewScopeFiles,
      triggers: highRiskHits,
      qeTriggers,
      listErrors: [...listErrors],
    };
  }

  // Lockfile-only PR -> Level 0 ONLY if both integrity & 7-day release-age checks passed; else Level 1 (SA alone, 1 round).
  const lockfileOnly = effectivePaths.length > 0 && effectivePaths.every((p) => isLockfile(p));
  if (lockfileOnly) {
    if (lockfileChecksPassed) {
      return {
        level: 0,
        dueSeats: [],
        qeDue: false,
        lockfileOnly: true,
        lockfileOnlyMaxRounds: null,
        allowScopeNone: true,
        effectivePaths,
        excludedNewScopeFiles,
        triggers: effectivePaths,
        qeTriggers: [],
        listErrors: [...listErrors],
      };
    }
    return {
      level: 1,
      dueSeats: ["sa"],
      qeDue: false,
      lockfileOnly: true,
      lockfileOnlyMaxRounds: 1,
      allowScopeNone: true,
      effectivePaths,
      excludedNewScopeFiles,
      triggers: effectivePaths,
      qeTriggers: [],
      listErrors: [...listErrors],
    };
  }

  // All effective paths match low-risk.paths (or only reviews/new-scope changed) -> Level 0.
  // Lockfiles and manifests are NEVER low-risk on non-lockfile-only PRs.
  const nonLowRisk = effectivePaths.filter(
    (p) => isLockfileOrManifest(p) || !matchesList(lists.lowRisk as PathList, p),
  );
  if (nonLowRisk.length === 0) {
    return {
      level: 0,
      dueSeats: [],
      qeDue: false,
      lockfileOnly: false,
      lockfileOnlyMaxRounds: null,
      allowScopeNone,
      effectivePaths,
      excludedNewScopeFiles,
      triggers: effectivePaths.length > 0 ? effectivePaths : ["(only reviews/ or newly added scope file)"],
      qeTriggers: [],
      listErrors: [...listErrors],
    };
  }

  // Anything else -> Level 1 (QA + SA, plus QE if qe.paths matched).
  const dueSeats: SeatRole[] = qeDue ? ["qa", "sa", "qe"] : ["qa", "sa"];
  return {
    level: 1,
    dueSeats,
    qeDue,
    lockfileOnly: false,
    lockfileOnlyMaxRounds: null,
    allowScopeNone,
    effectivePaths,
    excludedNewScopeFiles,
    triggers: nonLowRisk,
    qeTriggers,
    listErrors: [...listErrors],
  };
}

// ─── Verdict, Findings, PRIOR, RANGE, SCOPE & Decision Parsers ───────────────────────────────

export type VerdictOutcome = "pass" | "fail" | "unparseable";

export interface ParsedVerdictLine {
  outcome: VerdictOutcome;
  line: string | null;
  reason: string;
}

const VERDICT_LINE = /^[\s#>*_]*VERDICT[\s*_]*:/;
const LOOSE_VERDICT_LINE = /^[\s#>*_]*verdict\b/i;
const VERDICT_HEADING_ONLY = /^\s*#{1,6}\s*[*_]*VERDICT[*_]*\s*$/;
const VERDICT_WORD = /\bverdict\b/i;
const NON_PASS_WORD = /\b(?:BLOCK|SEND BACK)\b/;

export function parseVerdictLine(text: string): ParsedVerdictLine {
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex((l) => VERDICT_LINE.test(l));
  for (let i = 0; i < first; i++) {
    if (LOOSE_VERDICT_LINE.test(lines[i])) {
      if (VERDICT_HEADING_ONLY.test(lines[i])) {
        let next = i + 1;
        while (next < lines.length && lines[next].trim() === "") next++;
        if (next === first) continue;
      }
      return {
        outcome: "unparseable",
        line: lines[i],
        reason: 'a loose verdict line precedes the first strict "VERDICT:" line',
      };
    }
    if (VERDICT_WORD.test(lines[i]) && NON_PASS_WORD.test(lines[i])) {
      return {
        outcome: "unparseable",
        line: lines[i],
        reason: "a non-pass disposition is named before the first VERDICT: line",
      };
    }
  }
  if (first !== -1) {
    const line = lines[first];
    const match = VERDICT_LINE.exec(line) as RegExpExecArray;
    const value = line
      .slice(match[0].length)
      .replace(/[*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (value === "PASS") return { outcome: "pass", line, reason: "bare PASS" };
    const failing = /^(BLOCK|SEND BACK)\b/.exec(value);
    if (failing !== null) return { outcome: "fail", line, reason: failing[1] };
    if (value === "") return { outcome: "unparseable", line, reason: "empty verdict value" };
    if (/^PASS\b/.test(value)) {
      return { outcome: "unparseable", line, reason: "PASS with a qualifier (only bare PASS is accepted)" };
    }
    return { outcome: "unparseable", line, reason: "value is not PASS or BLOCK" };
  }
  return { outcome: "unparseable", line: null, reason: "no VERDICT: line" };
}

export interface ParsedRange {
  baseSha: string;
  headSha: string;
  rawLine: string;
}

const SECTION_HEADER = /^[\s#>*_]*(VERDICT|RANGE|SCOPE|FINDINGS|EVIDENCE|PRIOR)[\s*_]*:(.*)$/;

function extractSection(text: string, headerName: string): { inline: string; bodyLines: string[]; rawHeaderLine: string } | null {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => {
    const m = SECTION_HEADER.exec(l);
    return m !== null && m[1] === headerName;
  });
  if (start === -1) return null;
  const firstMatch = SECTION_HEADER.exec(lines[start]) as RegExpExecArray;
  const bodyLines: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (SECTION_HEADER.test(lines[i])) break;
    bodyLines.push(lines[i]);
  }
  return { inline: firstMatch[2].trim(), bodyLines, rawHeaderLine: lines[start] };
}

export function parseRange(text: string): ParsedRange | null {
  const sec = extractSection(text, "RANGE");
  if (!sec) return null;
  const cleaned = sec.inline.replace(/[`*_]/g, "").trim();
  const m = /\b([0-9a-f]{7,40})\.\.\.([0-9a-f]{7,40})\b/i.exec(cleaned);
  if (!m) return null;
  return {
    baseSha: m[1].toLowerCase(),
    headSha: m[2].toLowerCase(),
    rawLine: sec.rawHeaderLine,
  };
}

export type ParsedScope =
  | { kind: "none"; canonical: "none"; rawLine: string }
  | { kind: "file"; path: string; sha256: string; canonical: string; rawLine: string };

export function parseScope(text: string): ParsedScope | null {
  const sec = extractSection(text, "SCOPE");
  if (!sec) return null;
  const cleaned = sec.inline.replace(/[`*_]/g, "").trim();
  if (/^none$/i.test(cleaned)) {
    return { kind: "none", canonical: "none", rawLine: sec.rawHeaderLine };
  }
  const shaMatch = /\b([0-9a-f]{64})\b/i.exec(cleaned);
  if (!shaMatch) return null;
  const sha256 = shaMatch[1].toLowerCase();
  // Path is the first non-empty token before the hash (stripping trailing punctuation/labels).
  const beforeSha = cleaned
    .slice(0, shaMatch.index)
    .replace(/(?:sha-?256\s*:?|—|–|-|\(|\||,)+$/gi, "")
    .trim();
  const pathToken = beforeSha.split(/\s+/)[0] ?? "";
  if (!pathToken || pathToken.startsWith("/") || pathToken.includes("..")) return null;
  return {
    kind: "file",
    path: pathToken,
    sha256,
    canonical: `${pathToken} ${sha256}`,
    rawLine: sec.rawHeaderLine,
  };
}

export interface ParsedFinding {
  id: string;
  blocking: boolean;
  raw: string;
}

export interface ParsedPriorEntry {
  id: string;
  declaredBlocking: boolean | null;
  status: "closed" | "open" | "routed" | "unknown";
  raw: string;
}

function parseBlockingMark(line: string): boolean | null {
  if (/\bnon-blocking\b/i.test(line)) return false;
  if (/\bblocking\b/i.test(line)) return true;
  return null;
}

export function parseFindings(text: string): { findings: ParsedFinding[]; errors: string[] } {
  const sec = extractSection(text, "FINDINGS");
  if (!sec) return { findings: [], errors: ["missing FINDINGS: section"] };
  const allLines = [sec.inline, ...sec.bodyLines].map((l) => l.trim()).filter((l) => l !== "");
  if (allLines.length === 0) return { findings: [], errors: ["empty FINDINGS: section"] };
  if (allLines.length === 1 && /^none\.?$/i.test(allLines[0].replace(/[`*_]/g, ""))) {
    return { findings: [], errors: [] };
  }

  const findings: ParsedFinding[] = [];
  const errors: string[] = [];
  for (const line of allLines) {
    const idMatch = /^(?:[-*•]\s*)?(?:\*\*|`)?(F\d+)\b/i.exec(line);
    if (!idMatch) continue;
    const id = idMatch[1].toUpperCase();
    const blocking = parseBlockingMark(line);
    if (blocking === null) {
      errors.push(`finding ${id} is missing an explicit "blocking" or "non-blocking" mark`);
      continue;
    }
    findings.push({ id, blocking, raw: line });
  }
  if (findings.length === 0 && errors.length === 0) {
    // Tolerate a single scope-mismatch block without F-ID only if explicitly labeled; otherwise require F1..FN.
    errors.push('FINDINGS: is not "none" and contains no F<n> entries with blocking/non-blocking marks');
  }
  return { findings, errors };
}

export function parsePrior(text: string): { isNone: boolean; entries: ParsedPriorEntry[]; errors: string[] } {
  const sec = extractSection(text, "PRIOR");
  if (!sec) return { isNone: true, entries: [], errors: [] };
  const allLines = [sec.inline, ...sec.bodyLines].map((l) => l.trim()).filter((l) => l !== "");
  if (allLines.length === 0 || (allLines.length === 1 && /^none\.?$/i.test(allLines[0].replace(/[`*_]/g, "")))) {
    return { isNone: true, entries: [], errors: [] };
  }
  const entries: ParsedPriorEntry[] = [];
  const errors: string[] = [];
  for (const line of allLines) {
    const idMatch = /^(?:[-*•]\s*)?(?:\*\*|`)?(F\d+)\b/i.exec(line);
    if (!idMatch) continue;
    const id = idMatch[1].toUpperCase();
    const declaredBlocking = parseBlockingMark(line);
    let status: ParsedPriorEntry["status"] = "unknown";
    if (/\bclosed\b/i.test(line)) status = "closed";
    else if (/\brouted\b/i.test(line)) status = "routed";
    else if (/\bopen\b/i.test(line)) status = "open";
    else errors.push(`PRIOR entry ${id} is missing status (closed | open | routed)`);
    entries.push({ id, declaredBlocking, status, raw: line });
  }
  if (entries.length === 0 && errors.length === 0) {
    errors.push('PRIOR: is not "none" and contains no F<n> entries');
  }
  return { isNone: false, entries, errors };
}

export interface ParsedDecision {
  file: string;
  hashPrefix: string;
  decision: "FIX-FINAL" | "ACCEPT" | "SPLIT" | "UNPARSEABLE";
  rawLine: string | null;
}

const DECISION_LINE = /^[\s#>*_]*DECISION[\s*_]*:\s*(FIX-FINAL|ACCEPT|SPLIT)\b/;

export function parseDecisionFile(name: string, hashPrefix: string, text: string): ParsedDecision {
  const lines = text.split(/\r?\n/);
  let decision: ParsedDecision["decision"] = "UNPARSEABLE";
  let rawLine: string | null = null;
  for (const l of lines) {
    const m = DECISION_LINE.exec(l);
    if (m) {
      decision = m[1] as "FIX-FINAL" | "ACCEPT" | "SPLIT";
      rawLine = l;
      break;
    }
  }
  return { file: `reviews/${name}`, hashPrefix, decision, rawLine };
}

/**
 * Checks whether the configured operator has an active GitHub APPROVED review
 * specifically on the PR head commit (server-enforced, never spoofable via committed text).
 */
export function hasOperatorHeadApproval(
  reviews: readonly PrReview[],
  operatorLogin: string,
  headSha: string,
): boolean {
  const targetLogin = operatorLogin.toLowerCase();
  const targetHead = headSha.toLowerCase();
  const decisive = reviews.filter((r) => {
    const st = r.state.toUpperCase();
    return (
      r.userLogin.toLowerCase() === targetLogin &&
      (st === "APPROVED" || st === "CHANGES_REQUESTED" || st === "DISMISSED")
    );
  });
  if (decisive.length === 0) return false;
  const latest = decisive[decisive.length - 1];
  return latest.state.toUpperCase() === "APPROVED" && latest.commitId.toLowerCase() === targetHead;
}

// ─── Review Filename Matching & Append-Only Check ────────────────────────────────────────────

export interface MatchedVerdictName {
  hashPrefix: string;
  prefix: string | null;
  role: SeatRole;
  isVoid: boolean;
}

const VERDICT_FILE_RE = /^([0-9a-f]{7,40})-(?:([a-z0-9]+)-)?(qa|sa|qe)(-void)?\.md$/;
const DECISION_FILE_RE = /^([0-9a-f]{7,40})-decision\.md$/;
const STUCK_FILE_RE = /^([0-9a-f]{7,40})-stuck\.md$/;

export function parseVerdictFilename(name: string, requiredPrefix: string | null): MatchedVerdictName | null {
  const m = VERDICT_FILE_RE.exec(name);
  if (!m) return null;
  const hashPrefix = m[1].toLowerCase();
  const prefix = m[2] ? m[2].toLowerCase() : null;
  const role = m[3].toLowerCase() as SeatRole;
  const isVoid = Boolean(m[4]);
  if (requiredPrefix !== null && prefix !== requiredPrefix) return null;
  return { hashPrefix, prefix, role, isVoid };
}

export function isAppendOnlyProtectedFile(path: string): boolean {
  if (!path.startsWith("reviews/")) return false;
  const base = path.slice("reviews/".length);
  if (base.includes("/")) return false;
  return VERDICT_FILE_RE.test(base) || DECISION_FILE_RE.test(base) || STUCK_FILE_RE.test(base);
}

export function checkAppendOnlyVerdicts(commits: readonly PrCommit[]): string[] {
  const violations: string[] = [];
  const addedOnce = new Set<string>();
  for (const c of commits) {
    for (const f of c.files) {
      const checkPath = (p: string, detail: string) => {
        if (isAppendOnlyProtectedFile(p)) {
          violations.push(`append-only violation in commit ${printable(c.sha.slice(0, 7))}: ${detail} ${printable(p)}`);
        }
      };
      if (f.previous_filename && isAppendOnlyProtectedFile(f.previous_filename)) {
        checkPath(f.previous_filename, `${f.status} from`);
      }
      if (isAppendOnlyProtectedFile(f.filename)) {
        if (f.status !== "added") {
          checkPath(f.filename, f.status);
        } else if (addedOnce.has(f.filename)) {
          checkPath(f.filename, "re-added");
        } else {
          addedOnce.add(f.filename);
        }
      }
    }
  }
  return violations;
}

// ─── Main Pure Decision Engine ───────────────────────────────────────────────────────────────

export interface GateInput {
  prNumber: number;
  baseSha: string;
  eventHeadSha: string;
  prHeadSha: string;
  commits: readonly PrCommit[];
  files: readonly ChangedFile[];
  reviewFiles: readonly ReviewFile[];
  /** GitHub Pull Request reviews in chronological order (operator approval verification). */
  prReviews?: readonly PrReview[];
  config: GateConfigTexts;
  lockfileChecksPassed: boolean;
  /** Pure/injected git compare equivalent (`compare(base, head)`). */
  compareCommits: (base: string, head: string) => Promise<CompareResult> | CompareResult;
  /** Pure/injected reader for committed `<SCOPE>` bytes at a PR commit (`git show <commit>:<path>`). */
  readFileBytesAtCommit?: (commitSha: string, repoPath: string) => Promise<Uint8Array | null> | Uint8Array | null;
}

export interface GateResult {
  pass: boolean;
  level: ReviewLevel;
  dueSeats: SeatRole[];
  reasons: string[];
  lines: string[];
}

function resolvePrCommit(commits: readonly PrCommit[], hashPrefix: string): { commit: PrCommit; index: number } | null {
  const lower = hashPrefix.toLowerCase();
  const matches: { commit: PrCommit; index: number }[] = [];
  commits.forEach((commit, index) => {
    if (commit.sha.toLowerCase().startsWith(lower)) matches.push({ commit, index });
  });
  return matches.length === 1 ? matches[0] : null;
}

export async function decideGate(input: GateInput): Promise<GateResult> {
  const lines: string[] = [];
  const reasons: string[] = [];
  lines.push(`evidence-gate (v4.3-G): PR #${input.prNumber}`);
  lines.push(`base: ${printable(input.baseSha)}`);
  lines.push(`head: ${printable(input.eventHeadSha)}`);

  const finish = (level: ReviewLevel, dueSeats: SeatRole[]): GateResult => {
    const pass = reasons.length === 0;
    lines.push(pass ? "RESULT: PASS" : "RESULT: FAIL");
    for (const r of reasons) lines.push(`  - ${r}`);
    return { pass, level, dueSeats, reasons, lines };
  };

  if (input.prHeadSha !== input.eventHeadSha) {
    reasons.push(
      `the PR moved during the run (expected ${printable(input.eventHeadSha)}, saw ${printable(input.prHeadSha)})`,
    );
    return finish(2, ["qa", "sa"]);
  }

  // 1. Parse config files from BASE checkout (fail closed on any unreadable/malformed file).
  const listErrors: string[] = [];
  const parsedLists: { lowRisk: PathList | null; highRisk: PathList | null; qe: PathList | null } = {
    lowRisk: null,
    highRisk: null,
    qe: null,
  };

  const tryParseList = (key: ListName): PathList | null => {
    const raw = input.config[key];
    if (raw === null) {
      listErrors.push(`${configPath(`${key}.paths`)}: missing or unreadable (fail-closed)`);
      return null;
    }
    try {
      return parsePathList(configPath(`${key}.paths`), raw);
    } catch (err) {
      listErrors.push(printable(err instanceof Error ? err.message : String(err)));
      return null;
    }
  };

  parsedLists.lowRisk = tryParseList("low-risk");
  parsedLists.highRisk = tryParseList("high-risk");
  parsedLists.qe = tryParseList("qe");

  let scopePrefix: string | null = null;
  try {
    scopePrefix = parseScopePath(input.config.scopePath);
  } catch (err) {
    listErrors.push(printable(err instanceof Error ? err.message : String(err)));
  }

  let requiredPrefix: string | null = null;
  try {
    requiredPrefix = parseSeatPrefix(input.config.seatPrefix);
  } catch (err) {
    listErrors.push(printable(err instanceof Error ? err.message : String(err)));
  }

  let operatorLogin: string | null = null;
  try {
    operatorLogin = parseOperatorLogin(input.config.operatorLogin);
  } catch (err) {
    listErrors.push(printable(err instanceof Error ? err.message : String(err)));
  }

  // 2. Compute deterministic review level.
  const comp = computeReviewLevel(
    input.files,
    parsedLists,
    scopePrefix,
    input.lockfileChecksPassed,
    listErrors,
  );

  lines.push(`computed level: Level ${comp.level}${comp.lockfileOnly ? " (lockfile-only)" : ""}`);
  lines.push(`due seats: ${comp.dueSeats.length === 0 ? "none" : comp.dueSeats.join(", ")}`);
  lines.push("level triggers:");
  for (const t of comp.triggers) lines.push(`  - ${printable(t)}`);
  if (comp.qeDue) {
    lines.push("qe triggers:");
    for (const t of comp.qeTriggers) lines.push(`  - ${printable(t)}`);
  }
  if (comp.excludedNewScopeFiles.length > 0) {
    lines.push("excluded new scope file(s):");
    for (const s of comp.excludedNewScopeFiles) lines.push(`  - ${printable(s)}`);
  }

  for (const err of listErrors) {
    reasons.push(`config error: ${err}`);
  }

  // 3. Append-only verdict & decision integrity across PR commits.
  const appendViolations = checkAppendOnlyVerdicts(input.commits);
  for (const v of appendViolations) {
    lines.push(`append-only check: FAIL — ${v}`);
    reasons.push(v);
  }

  // Level 0 passes with zero verdict files (as long as config & append-only checks passed).
  if (comp.level === 0) {
    lines.push("verdicts: none required (Level 0)");
    return finish(0, []);
  }

  // 4. Identify void files, stuck notes, and decision files at PR head.
  const voidStems = new Set<string>();
  const voidCountBySeat = new Map<SeatRole, number>();
  const verdictStemsPresent = new Set<string>();
  for (const rf of input.reviewFiles) {
    const vm = parseVerdictFilename(rf.name, requiredPrefix);
    if (vm && !vm.isVoid) {
      verdictStemsPresent.add(`${vm.hashPrefix}-${vm.prefix ? `${vm.prefix}-` : ""}${vm.role}`);
    }
  }
  const decisions: ParsedDecision[] = [];
  const validStuckFiles: { file: string; hashPrefix: string; commitIndex: number }[] = [];

  for (const rf of input.reviewFiles) {
    const vm = parseVerdictFilename(rf.name, requiredPrefix);
    if (vm && vm.isVoid) {
      const stem = `${vm.hashPrefix}-${vm.prefix ? `${vm.prefix}-` : ""}${vm.role}`;
      const resolvedVoid = resolvePrCommit(input.commits, vm.hashPrefix);
      if (rf.text.trim().length === 0) {
        reasons.push(`void file reviews/${printable(rf.name)} is empty (must state reason/ruling)`);
      } else if (!resolvedVoid) {
        reasons.push(`void file reviews/${printable(rf.name)}: commit hash ${printable(vm.hashPrefix)} is not on this PR branch`);
      } else if (!verdictStemsPresent.has(stem)) {
        reasons.push(`void file reviews/${printable(rf.name)} has no matching verdict file reviews/${printable(stem)}.md`);
      } else {
        voidStems.add(stem);
        voidCountBySeat.set(vm.role, (voidCountBySeat.get(vm.role) ?? 0) + 1);
      }
      continue;
    }
    const sm = STUCK_FILE_RE.exec(rf.name);
    if (sm) {
      const hashPrefix = sm[1].toLowerCase();
      const resolved = resolvePrCommit(input.commits, hashPrefix);
      if (rf.text.trim().length === 0) {
        reasons.push(`stuck note reviews/${printable(rf.name)} is empty`);
      } else if (!resolved) {
        reasons.push(`stuck note reviews/${printable(rf.name)}: commit hash ${printable(hashPrefix)} is not on this PR branch`);
      } else {
        validStuckFiles.push({ file: `reviews/${rf.name}`, hashPrefix, commitIndex: resolved.index });
      }
      continue;
    }
    const dm = DECISION_FILE_RE.exec(rf.name);
    if (dm) {
      decisions.push(parseDecisionFile(rf.name, dm[1].toLowerCase(), rf.text));
    }
  }

  // Validate decision files.
  const fixFinalDecisions = decisions.filter((d) => d.decision === "FIX-FINAL");
  const acceptDecisions = decisions.filter((d) => d.decision === "ACCEPT");
  const splitDecisions = decisions.filter((d) => d.decision === "SPLIT");
  for (const d of decisions) {
    if (d.decision === "UNPARSEABLE") {
      reasons.push(`${printable(d.file)}: unparseable DECISION: line`);
    }
  }
  if (fixFinalDecisions.length > 1) {
    reasons.push(`at most one FIX-FINAL decision is allowed (found ${fixFinalDecisions.length})`);
  }
  if (splitDecisions.length > 0) {
    reasons.push(`PR has DECISION: SPLIT (${printable(splitDecisions[0].file)})`);
  }

  // 5. Collect and validate all non-void verdict files per seat.
  interface ValidatedRound {
    file: string;
    role: SeatRole;
    commitSha: string;
    commitIndex: number;
    verdict: ParsedVerdictLine;
    range: ParsedRange;
    scope: ParsedScope | null;
    findings: ParsedFinding[];
    prior: { isNone: boolean; entries: ParsedPriorEntry[]; errors: string[] };
    coversHead: boolean;
  }

  const roundsBySeat = new Map<SeatRole, ValidatedRound[]>();
  for (const role of comp.dueSeats) roundsBySeat.set(role, []);

  for (const rf of input.reviewFiles) {
    const vm = parseVerdictFilename(rf.name, requiredPrefix);
    if (!vm || vm.isVoid) continue;
    const stem = `${vm.hashPrefix}-${vm.prefix ? `${vm.prefix}-` : ""}${vm.role}`;
    if (voidStems.has(stem)) {
      lines.push(`voided verdict ignored: reviews/${printable(rf.name)}`);
      continue;
    }
    if (!roundsBySeat.has(vm.role)) continue;

    const fileLabel = `reviews/${printable(rf.name)}`;
    const resolved = resolvePrCommit(input.commits, vm.hashPrefix);
    if (!resolved) {
      reasons.push(`${fileLabel}: commit hash ${printable(vm.hashPrefix)} is not a unique commit on this PR branch`);
      continue;
    }

    const parsedRange = parseRange(rf.text);
    if (!parsedRange) {
      reasons.push(`${fileLabel}: missing or malformed RANGE: (<base>...<head>)`);
      continue;
    }
    if (!resolved.commit.sha.toLowerCase().startsWith(parsedRange.headSha)) {
      reasons.push(
        `${fileLabel}: RANGE head ${printable(parsedRange.headSha)} does not match filename commit ${printable(vm.hashPrefix)}`,
      );
      continue;
    }

    // Validate RANGE merge-base and base-ancestor invariants via compareCommits.
    const cmpVerdict = await input.compareCommits(parsedRange.baseSha, resolved.commit.sha);
    const cmpBaseTip = await input.compareCommits(input.baseSha, resolved.commit.sha);
    if (cmpVerdict.mergeBaseSha.toLowerCase() !== cmpBaseTip.mergeBaseSha.toLowerCase()) {
      reasons.push(
        `${fileLabel}: RANGE merge-base mismatch (${printable(cmpVerdict.mergeBaseSha)} != ${printable(cmpBaseTip.mergeBaseSha)})`,
      );
      continue;
    }
    const cmpAncestor = await input.compareCommits(parsedRange.baseSha, input.baseSha);
    if (cmpAncestor.status !== "ahead" && cmpAncestor.status !== "identical") {
      reasons.push(
        `${fileLabel}: RANGE base ${printable(parsedRange.baseSha)} is not an ancestor of base tip ${printable(input.baseSha)} (status=${printable(cmpAncestor.status)})`,
      );
      continue;
    }

    // Check whether `<H>` covers PR head (diff `<H>` -> `<HEAD>` contains ONLY safe low-risk paths & `reviews/**`).
    const isSafePostVerdictPath = (p: string): boolean => {
      if (isReviewsPath(p)) return true;
      if (isMandatoryHighRiskFloor(p) || isLockfileOrManifest(p)) return false;
      if (parsedLists.highRisk !== null && matchesList(parsedLists.highRisk, p)) return false;
      return parsedLists.lowRisk !== null && matchesList(parsedLists.lowRisk, p);
    };
    let coversHead = resolved.commit.sha.toLowerCase() === input.prHeadSha.toLowerCase();
    if (!coversHead) {
      const cmpToHead = await input.compareCommits(resolved.commit.sha, input.prHeadSha);
      coversHead = cmpToHead.files.every((f) => {
        const okFile = isSafePostVerdictPath(f.filename);
        const okPrev = !f.previous_filename || isSafePostVerdictPath(f.previous_filename);
        return okFile && okPrev;
      });
    }

    const parsedVerdict = parseVerdictLine(rf.text);
    const parsedScope = parseScope(rf.text);
    const { findings, errors: findingErrors } = parseFindings(rf.text);
    const prior = parsePrior(rf.text);

    for (const fe of findingErrors) reasons.push(`${fileLabel}: ${fe}`);
    for (const pe of prior.errors) reasons.push(`${fileLabel}: ${pe}`);

    if (parsedVerdict.outcome === "unparseable") {
      reasons.push(`${fileLabel}: unparseable VERDICT (${parsedVerdict.reason})`);
    } else if (parsedVerdict.outcome === "pass" && findings.some((f) => f.blocking)) {
      reasons.push(`${fileLabel}: VERDICT is PASS but contains a blocking finding`);
    } else if (parsedVerdict.outcome === "fail" && !findings.some((f) => f.blocking) && findingErrors.length === 0) {
      reasons.push(`${fileLabel}: VERDICT is BLOCK but contains no blocking finding`);
    }

    roundsBySeat.get(vm.role)!.push({
      file: fileLabel,
      role: vm.role,
      commitSha: resolved.commit.sha,
      commitIndex: resolved.index,
      verdict: parsedVerdict,
      range: parsedRange,
      scope: parsedScope,
      findings,
      prior,
      coversHead,
    });
  }

  // 6. Evaluate each due seat's round history, PRIOR integrity, round limits, and stuck state.
  const latestBySeat = new Map<SeatRole, ValidatedRound>();
  const stuckSeats = new Set<SeatRole>();
  const blockingSeats = new Set<SeatRole>();

  const hasFixFinal = fixFinalDecisions.length === 1;
  const fixFinalCommitIndex = hasFixFinal
    ? (resolvePrCommit(input.commits, fixFinalDecisions[0].hashPrefix)?.index ?? -1)
    : -1;
  if (hasFixFinal && fixFinalCommitIndex === -1) {
    reasons.push(`${printable(fixFinalDecisions[0].file)}: decision commit hash is not on this PR branch`);
  }

  for (const role of comp.dueSeats) {
    const rounds = roundsBySeat.get(role) ?? [];
    rounds.sort((a, b) => a.commitIndex - b.commitIndex || a.file.localeCompare(b.file));
    const voidCount = voidCountBySeat.get(role) ?? 0;
    const totalRounds = rounds.length + voidCount;
    lines.push(
      `seat ${role}: ${rounds.length} valid round(s), ${voidCount} voided round(s) (total=${totalRounds})`,
    );

    if (voidCount > 1) {
      reasons.push(`${role}: exceeded maximum 1 voided verdict per PR (found ${voidCount} void files)`);
    }

    if (rounds.length === 0) {
      reasons.push(`${role}: missing valid verdict`);
      continue;
    }

    const knownFindings = new Map<string, boolean>(); // id -> original blocking mark
    let openBlockersFromPrevRound = new Set<string>();
    let seatStuck = false;
    let usedFixFinalRound = false;

    for (let idx = 0; idx < rounds.length; idx++) {
      const roundNum = idx + 1;
      const r = rounds[idx];
      lines.push(
        `  round ${roundNum}: ${r.file} (${r.verdict.outcome}, commit=${r.commitSha.slice(0, 7)}, coversHead=${r.coversHead})`,
      );

      // Check PRIOR against known earlier findings.
      const wasStuckBeforeThisRound = seatStuck;
      let thisRoundLeftPriorBlockerOpen = false;
      if (roundNum === 1) {
        if (!r.prior.isNone) {
          reasons.push(`${r.file}: round 1 must have PRIOR: none`);
        }
      } else {
        const priorById = new Map<string, ParsedPriorEntry>();
        for (const pe of r.prior.entries) {
          priorById.set(pe.id, pe);
          const orig = knownFindings.get(pe.id);
          if (orig === undefined) {
            reasons.push(`${r.file}: PRIOR references unknown earlier finding ${pe.id}`);
            continue;
          }
          if (pe.declaredBlocking !== null && pe.declaredBlocking !== orig) {
            reasons.push(
              `${r.file}: PRIOR altered blocking mark of ${pe.id} (${orig ? "blocking" : "non-blocking"} -> ${pe.declaredBlocking ? "blocking" : "non-blocking"})`,
            );
          }
          if (orig && pe.status === "routed") {
            reasons.push(`${r.file}: PRIOR marked blocking finding ${pe.id} as routed`);
          }
          if (orig && pe.status === "open") {
            thisRoundLeftPriorBlockerOpen = true;
            lines.push(`    -> stuck: earlier blocking finding ${pe.id} remains open`);
            if (r.verdict.outcome === "pass") {
              reasons.push(`${r.file}: VERDICT is PASS while earlier blocking finding ${pe.id} remains open in PRIOR:`);
            }
          }
        }
        // Every open blocking finding from the prior round must be accounted for in PRIOR.
        for (const prevId of openBlockersFromPrevRound) {
          if (!priorById.has(prevId)) {
            reasons.push(`${r.file}: earlier blocking finding ${prevId} omitted from PRIOR:`);
          }
        }
      }

      // Check round limits against prior-round stuck state.
      const isAfterFixFinal = hasFixFinal && fixFinalCommitIndex !== -1 && r.commitIndex >= fixFinalCommitIndex;
      if (comp.lockfileOnlyMaxRounds === 1 && roundNum > 1) {
        if (!isAfterFixFinal || usedFixFinalRound) {
          reasons.push(`${role}: lockfile-only SA review exceeded 1 round`);
        }
      } else if (roundNum === 3) {
        // Round 3 is permitted ONLY when round 2 closed every earlier blocking finding AND BLOCKed on a newly discovered blocker, OR via FIX-FINAL.
        const prevRound = rounds[idx - 1];
        const prevBlockedOnNew =
          prevRound.verdict.outcome === "fail" && prevRound.findings.some((f) => f.blocking);
        if (wasStuckBeforeThisRound) {
          if (isAfterFixFinal && !usedFixFinalRound) {
            usedFixFinalRound = true;
            seatStuck = false; // FIX-FINAL grants one final round
          } else {
            reasons.push(`${role}: round 3 is not allowed when an earlier blocker remained open (stuck)`);
          }
        } else if (!prevBlockedOnNew) {
          reasons.push(
            `${role}: round 3 is only allowed when round 2 closed earlier blockers and BLOCKed on a newly discovered blocker (round 2 was ${prevRound.verdict.outcome})`,
          );
        }
        if (r.verdict.outcome === "fail") {
          seatStuck = true;
          lines.push(`    -> stuck: round 3 returned BLOCK`);
        }
      } else if (roundNum >= 4) {
        if (roundNum === 4 && isAfterFixFinal && !usedFixFinalRound) {
          usedFixFinalRound = true;
          seatStuck = false;
          if (r.verdict.outcome === "fail") {
            seatStuck = true;
            lines.push(`    -> stuck: FIX-FINAL round returned BLOCK`);
          }
        } else {
          reasons.push(`${role}: exceeded maximum 3 rounds (found round ${roundNum})`);
        }
      }

      if (thisRoundLeftPriorBlockerOpen) {
        seatStuck = true;
      }

      // Update known findings and open blockers for next round.
      const nextOpenBlockers = new Set<string>();
      for (const pe of r.prior.entries) {
        if (knownFindings.get(pe.id) === true && pe.status === "open") {
          nextOpenBlockers.add(pe.id);
        }
      }
      for (const f of r.findings) {
        if (knownFindings.has(f.id)) {
          reasons.push(`${r.file}: duplicate finding ID ${f.id} across rounds`);
        } else {
          knownFindings.set(f.id, f.blocking);
        }
        if (f.blocking) nextOpenBlockers.add(f.id);
      }
      openBlockersFromPrevRound = nextOpenBlockers;
    }

    const latest = rounds[rounds.length - 1];
    latestBySeat.set(role, latest);

    // Voided verdicts count toward the hard per-PR total-round ceiling (3 normal, 4 with FIX-FINAL).
    if (comp.lockfileOnlyMaxRounds !== 1) {
      const hardTotalCap =
        hasFixFinal && fixFinalCommitIndex !== -1 && latest.commitIndex >= fixFinalCommitIndex ? 4 : 3;
      if (totalRounds > hardTotalCap) {
        reasons.push(
          `${role}: total rounds including voided verdicts (${totalRounds} = ${rounds.length} valid + ${voidCount} void) exceeded cap of ${hardTotalCap}`,
        );
      }
    }

    if (!latest.coversHead) {
      reasons.push(`${role}: latest verdict ${latest.file} does not cover PR head (non-low-risk changes landed after it)`);
    }
    if (latest.verdict.outcome === "fail") {
      blockingSeats.add(role);
    }
    if (seatStuck) {
      stuckSeats.add(role);
    }
  }

  // 7. Level-2 SA freshness: SA's latest verdict commit >= every other due seat's latest verdict commit.
  if (comp.level === 2 && latestBySeat.has("sa")) {
    const saLatest = latestBySeat.get("sa")!;
    for (const [role, other] of latestBySeat) {
      if (role === "sa") continue;
      if (saLatest.commitIndex < other.commitIndex) {
        reasons.push(
          `Level 2 SA freshness failed: sa reviewed ${saLatest.commitSha.slice(0, 7)} before ${role} reviewed ${other.commitSha.slice(0, 7)}`,
        );
      }
    }
  }

  // 8. SCOPE consistency across all due seats' latest verdicts + committed file SHA-256 verification.
  let referenceScope: { role: SeatRole; scope: ParsedScope } | null = null;
  const scopeHashCache = new Map<string, string | null>();
  for (const role of comp.dueSeats) {
    const latest = latestBySeat.get(role);
    if (!latest) continue;
    if (!latest.scope) {
      reasons.push(`${latest.file}: missing or malformed SCOPE: line`);
      continue;
    }
    if (latest.scope.kind === "none" && !comp.allowScopeNone) {
      reasons.push(`${latest.file}: SCOPE: none is only allowed on lockfile/manifest-only PRs`);
      continue;
    }
    if (latest.scope.kind === "file") {
      if (scopePrefix !== null && !latest.scope.path.startsWith(scopePrefix)) {
        reasons.push(
          `${latest.file}: SCOPE path "${printable(latest.scope.path)}" is outside configured scope-path "${printable(scopePrefix)}"`,
        );
      }
      if (!input.readFileBytesAtCommit) {
        reasons.push(`${latest.file}: cannot verify committed SCOPE file SHA-256 (readFileBytesAtCommit unavailable)`);
      } else {
        const cacheKey = `${latest.commitSha}:${latest.scope.path}`;
        let actualSha: string | null;
        if (scopeHashCache.has(cacheKey)) {
          actualSha = scopeHashCache.get(cacheKey)!;
        } else {
          const bytes = await input.readFileBytesAtCommit(latest.commitSha, latest.scope.path);
          actualSha = bytes === null ? null : createHash("sha256").update(bytes).digest("hex");
          scopeHashCache.set(cacheKey, actualSha);
        }
        if (actualSha === null) {
          reasons.push(
            `${latest.file}: committed SCOPE file "${printable(latest.scope.path)}" not found at commit ${latest.commitSha.slice(0, 7)}`,
          );
        } else if (actualSha !== latest.scope.sha256) {
          reasons.push(
            `${latest.file}: SCOPE SHA-256 mismatch against committed file "${printable(latest.scope.path)}" at ${latest.commitSha.slice(0, 7)} (verdict=${latest.scope.sha256}, actual=${actualSha})`,
          );
        }
      }
    }
    if (referenceScope === null) {
      referenceScope = { role, scope: latest.scope };
    } else if (referenceScope.scope.canonical !== latest.scope.canonical) {
      reasons.push(
        `SCOPE mismatch: ${referenceScope.role} has "${printable(referenceScope.scope.canonical)}" vs ${role} "${printable(latest.scope.canonical)}"`,
      );
    }
  }

  // 9. Unresolved BLOCK / Stuck resolution via ACCEPT or FIX-FINAL.
  // ACCEPT is honored ONLY for seats the gate itself computed as stuck, WITH a committed
  // reviews/<HASH>-stuck.md note, AND on Level 2 or SA BLOCK an active GitHub APPROVED review
  // on PR head from the configured operator login (never spoofable text lines).
  const unresolvedSeats = new Set<SeatRole>([...blockingSeats, ...stuckSeats]);
  if (unresolvedSeats.size > 0) {
    const nonStuckBlockers = [...blockingSeats].filter((s) => !stuckSeats.has(s));
    const validAcceptDecisions = acceptDecisions.filter((d) => {
      const resolved = resolvePrCommit(input.commits, d.hashPrefix);
      if (!resolved) {
        reasons.push(`${printable(d.file)}: ACCEPT decision commit hash is not on this PR branch`);
        return false;
      }
      return true;
    });

    if (nonStuckBlockers.length > 0) {
      for (const s of nonStuckBlockers) {
        const latest = latestBySeat.get(s);
        reasons.push(
          `${s}: BLOCK (${latest ? latest.file : "no passing verdict"}) is not gate-computed stuck — DECISION: ACCEPT applies only to stuck seats`,
        );
      }
    }

    if (stuckSeats.size > 0) {
      const acceptFile = validAcceptDecisions[0] ?? null;
      if (!acceptFile) {
        for (const s of stuckSeats) {
          const latest = latestBySeat.get(s);
          reasons.push(
            `${s}: stuck (${latest ? latest.file : "no passing verdict"}) with no valid ACCEPT or passing FIX-FINAL`,
          );
        }
      } else if (validStuckFiles.length === 0) {
        reasons.push(
          `DECISION: ACCEPT (${printable(acceptFile.file)}) requires a non-empty committed reviews/<HASH>-stuck.md note`,
        );
      } else {
        const requiresOperatorApproval = comp.level === 2 || stuckSeats.has("sa") || blockingSeats.has("sa");
        if (!requiresOperatorApproval) {
          lines.push(
            `stuck seat(s) (${[...stuckSeats].join(", ")}) resolved via ${printable(acceptFile.file)} + ${printable(validStuckFiles[0].file)} (DECISION: ACCEPT)`,
          );
        } else if (!operatorLogin) {
          reasons.push(
            `DECISION: ACCEPT on Level 2 or SA BLOCK requires ${configPath("operator-login.txt")} to verify operator GitHub review`,
          );
        } else if (hasOperatorHeadApproval(input.prReviews ?? [], operatorLogin, input.prHeadSha)) {
          lines.push(
            `stuck seat(s) (${[...stuckSeats].join(", ")}) resolved via ${printable(acceptFile.file)} + ${printable(validStuckFiles[0].file)} + GitHub APPROVED review by ${printable(operatorLogin)} on ${printable(input.prHeadSha.slice(0, 7))}`,
          );
        } else {
          reasons.push(
            `DECISION: ACCEPT on Level 2 or SA BLOCK requires an active GitHub APPROVED review on PR head ${printable(input.prHeadSha.slice(0, 7))} from operator ${printable(operatorLogin)}`,
          );
        }
      }
    }
  }

  return finish(comp.level, comp.dueSeats);
}

// ─── GitHub API I/O Layer (zero external deps) ───────────────────────────────────────────────

export interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type FetchLike = (
  url: string,
  init: { method: "GET"; headers: Record<string, string> },
) => Promise<FetchResponse>;

export interface GateDeps {
  env: Record<string, string | undefined>;
  fetch: FetchLike;
  readOptionalText: (relativePath: string) => string | null;
  write: (line: string) => void;
  appendSummary: (summaryPath: string, markdown: string) => void;
}

const REQUIRED_ENV = ["GATE_REPOSITORY", "GATE_PR_NUMBER", "GATE_HEAD_SHA", "GITHUB_TOKEN"] as const;
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const PAGE = 100;
const GITHUB_FILES_CAP = 300;

function asObject(v: unknown, where: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new GateError(`${where}: expected object`);
  return v as Record<string, unknown>;
}
function asArray(v: unknown, where: string): unknown[] {
  if (!Array.isArray(v)) throw new GateError(`${where}: expected array`);
  return v;
}
function asString(v: unknown, where: string): string {
  if (typeof v !== "string") throw new GateError(`${where}: expected string`);
  return v;
}
function asSha(v: unknown, where: string): string {
  const s = asString(v, where);
  if (!SHA_RE.test(s)) throw new GateError(`${where}: invalid SHA`);
  return s;
}

type GetFn = (path: string) => Promise<unknown>;
type GetOrNullFn = (path: string) => Promise<unknown | null>;

function makeGetters(deps: GateDeps, baseUrl: string, token: string): { get: GetFn; getOrNull: GetOrNullFn } {
  const fetchJson = async (path: string, allow404: boolean): Promise<unknown | null> => {
    let res: FetchResponse;
    try {
      res = await deps.fetch(`${baseUrl}${path}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
    } catch {
      throw new GateError(`GET ${path} failed: request error`);
    }
    if (allow404 && res.status === 404) return null;
    if (!res.ok) throw new GateError(`GET ${path} failed: HTTP ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new GateError(`GET ${path} failed: invalid JSON`);
    }
  };
  return {
    get: (path) => fetchJson(path, false),
    getOrNull: (path) => fetchJson(path, true),
  };
}

async function readPages(get: GetFn, path: string, maxPages: number): Promise<unknown[]> {
  const items: unknown[] = [];
  const sep = path.includes("?") ? "&" : "?";
  for (let page = 1; page <= maxPages; page++) {
    const batch = asArray(await get(`${path}${sep}per_page=${PAGE}&page=${page}`), path);
    items.push(...batch);
    if (batch.length < PAGE) return items;
  }
  throw new GateError(`GET ${path}: exceeded ${maxPages} pages`);
}

function toChangedFile(v: unknown, where: string): ChangedFile {
  const o = asObject(v, where);
  const f: ChangedFile = {
    filename: asString(o.filename, where),
    status: asString(o.status, where),
  };
  if (o.previous_filename !== undefined && o.previous_filename !== null) {
    f.previous_filename = asString(o.previous_filename, where);
  }
  return f;
}

async function readReviewFilesAtHead(
  get: GetFn,
  repo: string,
  headSha: string,
  prCommitShas: readonly string[],
  prFiles: readonly ChangedFile[],
): Promise<ReviewFile[]> {
  const commitPath = `/repos/${repo}/git/commits/${headSha}`;
  const treeSha = asSha(asObject(asObject(await get(commitPath), commitPath).tree, commitPath).sha, commitPath);

  const rootPath = `/repos/${repo}/git/trees/${treeSha}`;
  const root = asObject(await get(rootPath), rootPath);
  if (root.truncated === true) throw new GateError(`GET ${rootPath}: truncated tree`);
  const reviewsEntry = asArray(root.tree, rootPath)
    .map((e) => asObject(e, rootPath))
    .find((e) => e.path === "reviews" && e.type === "tree");
  if (!reviewsEntry) return [];

  const reviewsPath = `/repos/${repo}/git/trees/${asSha(reviewsEntry.sha, rootPath)}`;
  const reviewsTree = asObject(await get(reviewsPath), reviewsPath);
  if (reviewsTree.truncated === true) throw new GateError(`GET ${reviewsPath}: truncated tree`);

  const lowerCommits = prCommitShas.map((s) => s.toLowerCase());
  const touchedReviewNames = new Set<string>();
  for (const f of prFiles) {
    if (f.filename.startsWith("reviews/")) touchedReviewNames.add(f.filename.slice("reviews/".length));
    if (f.previous_filename?.startsWith("reviews/")) {
      touchedReviewNames.add(f.previous_filename.slice("reviews/".length));
    }
  }

  const out: ReviewFile[] = [];
  for (const raw of asArray(reviewsTree.tree, reviewsPath)) {
    const entry = asObject(raw, reviewsPath);
    if (entry.type !== "blob") continue;
    const name = asString(entry.path, reviewsPath);
    const vm = VERDICT_FILE_RE.exec(name);
    const dm = DECISION_FILE_RE.exec(name);
    const sm = STUCK_FILE_RE.exec(name);
    if (!vm && !dm && !sm) continue;
    const hashPrefix = (vm ? vm[1] : dm ? dm[1] : (sm as RegExpExecArray)[1]).toLowerCase();
    const matchesPrCommit = lowerCommits.some((sha) => sha.startsWith(hashPrefix));
    if (!touchedReviewNames.has(name) && !matchesPrCommit) continue;

    const blobPath = `/repos/${repo}/git/blobs/${asSha(entry.sha, reviewsPath)}`;
    const blob = asObject(await get(blobPath), blobPath);
    if (blob.encoding !== "base64") throw new GateError(`GET ${blobPath}: non-base64 blob`);
    out.push({ name, text: Buffer.from(asString(blob.content, blobPath), "base64").toString("utf8") });
  }
  return out;
}

export async function runGate(deps: GateDeps): Promise<number> {
  const emit = (lines: readonly string[], pass: boolean): void => {
    for (const l of lines) deps.write(l);
    const summaryPath = deps.env.GITHUB_STEP_SUMMARY;
    if (summaryPath) deps.appendSummary(summaryPath, toStepSummary(lines, pass));
  };

  try {
    for (const k of REQUIRED_ENV) {
      if (!deps.env[k]) throw new GateError(`missing required environment variable ${k}`);
    }
    const repo = deps.env.GATE_REPOSITORY as string;
    const prNumber = Number(deps.env.GATE_PR_NUMBER);
    if (!Number.isInteger(prNumber) || prNumber <= 0) throw new GateError("invalid GATE_PR_NUMBER");
    const eventHeadSha = deps.env.GATE_HEAD_SHA as string;
    if (!SHA_RE.test(eventHeadSha)) throw new GateError("invalid GATE_HEAD_SHA");

    const baseUrl = (deps.env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
    const { get, getOrNull } = makeGetters(deps, baseUrl, deps.env.GITHUB_TOKEN as string);

    const pullPath = `/repos/${repo}/pulls/${prNumber}`;
    const pull = asObject(await get(pullPath), pullPath);
    const prHeadSha = asSha(asObject(pull.head, pullPath).sha, pullPath);
    const baseSha = asSha(asObject(pull.base, pullPath).sha, pullPath);

    const rawFiles = await readPages(get, `/repos/${repo}/pulls/${prNumber}/files`, 30);
    const files = rawFiles.map((f) => toChangedFile(f, `${pullPath}/files`));
    if (typeof pull.changed_files === "number" && pull.changed_files > files.length) {
      throw new GateError(
        `GET ${pullPath}/files: PR reports ${pull.changed_files} changed files but API returned ${files.length} (fail-closed)`,
      );
    }

    const rawCommits = await readPages(get, `/repos/${repo}/pulls/${prNumber}/commits`, 3);
    if (typeof pull.commits === "number" && pull.commits > rawCommits.length) {
      throw new GateError(
        `GET ${pullPath}/commits: PR reports ${pull.commits} commits but API returned ${rawCommits.length} (fail-closed)`,
      );
    }
    const commits: PrCommit[] = [];
    for (const rc of rawCommits) {
      const cObj = asObject(rc, `${pullPath}/commits`);
      const sha = asSha(cObj.sha, `${pullPath}/commits`);
      const msg = asString(asObject(cObj.commit, `${pullPath}/commits`).message, `${pullPath}/commits`);
      const subject = msg.split(/\r?\n/)[0] ?? "";
      const detailPath = `/repos/${repo}/commits/${sha}`;
      const detail = asObject(await get(detailPath), detailPath);
      const cFiles = asArray(detail.files, detailPath).map((f) => toChangedFile(f, detailPath));
      if (cFiles.length >= GITHUB_FILES_CAP) {
        throw new GateError(
          `GET ${detailPath}: commit file list reached GitHub's ${GITHUB_FILES_CAP}-file cap (fail-closed)`,
        );
      }
      commits.push({ sha, subject, files: cFiles });
    }

    const rawReviews = await readPages(get, `/repos/${repo}/pulls/${prNumber}/reviews`, 10);
    const prReviews: PrReview[] = [];
    for (const rr of rawReviews) {
      const rObj = asObject(rr, `${pullPath}/reviews`);
      if (!rObj.user || typeof rObj.user !== "object") continue;
      const userObj = asObject(rObj.user, `${pullPath}/reviews`);
      prReviews.push({
        userLogin: asString(userObj.login, `${pullPath}/reviews`),
        state: asString(rObj.state, `${pullPath}/reviews`),
        commitId: typeof rObj.commit_id === "string" ? rObj.commit_id : "",
      });
    }

    const reviewFiles = await readReviewFilesAtHead(
      get,
      repo,
      prHeadSha,
      commits.map((c) => c.sha),
      files,
    );
    const compareCache = new Map<string, CompareResult>();
    const compareCommits = async (base: string, head: string): Promise<CompareResult> => {
      const key = `${base}...${head}`;
      if (compareCache.has(key)) return compareCache.get(key)!;
      const cmpPath = `/repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`;
      const cmp = asObject(await get(cmpPath), cmpPath);
      const cmpFiles = Array.isArray(cmp.files) ? cmp.files.map((f) => toChangedFile(f, cmpPath)) : [];
      if (cmpFiles.length >= GITHUB_FILES_CAP) {
        throw new GateError(
          `GET ${cmpPath}: compare file list reached GitHub's ${GITHUB_FILES_CAP}-file cap (fail-closed)`,
        );
      }
      const res: CompareResult = {
        status: asString(cmp.status, cmpPath),
        mergeBaseSha: asSha(asObject(cmp.merge_base_commit, cmpPath).sha, cmpPath),
        files: cmpFiles,
      };
      compareCache.set(key, res);
      return res;
    };

    const fileBytesCache = new Map<string, Uint8Array | null>();
    const readFileBytesAtCommit = async (commitSha: string, repoPath: string): Promise<Uint8Array | null> => {
      const key = `${commitSha}:${repoPath}`;
      if (fileBytesCache.has(key)) return fileBytesCache.get(key)!;
      const encodedPath = repoPath.split("/").map((seg) => encodeURIComponent(seg)).join("/");
      const contentPath = `/repos/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(commitSha)}`;
      const raw = await getOrNull(contentPath);
      if (raw === null) {
        fileBytesCache.set(key, null);
        return null;
      }
      const obj = asObject(raw, contentPath);
      if (obj.type !== "file") {
        fileBytesCache.set(key, null);
        return null;
      }
      let bytes: Uint8Array;
      if (obj.encoding === "base64" && typeof obj.content === "string" && obj.content.length > 0) {
        bytes = Buffer.from(obj.content, "base64");
      } else if (typeof obj.sha === "string") {
        const blobPath = `/repos/${repo}/git/blobs/${asSha(obj.sha, contentPath)}`;
        const blob = asObject(await get(blobPath), blobPath);
        if (blob.encoding !== "base64") throw new GateError(`GET ${blobPath}: non-base64 blob`);
        bytes = Buffer.from(asString(blob.content, blobPath), "base64");
      } else {
        throw new GateError(`GET ${contentPath}: unsupported file content encoding`);
      }
      fileBytesCache.set(key, bytes);
      return bytes;
    };

    const config: GateConfigTexts = {
      "low-risk": deps.readOptionalText(configPath("low-risk.paths")),
      "high-risk": deps.readOptionalText(configPath("high-risk.paths")),
      qe: deps.readOptionalText(configPath("qe.paths")),
      scopePath: deps.readOptionalText(configPath("scope-path.txt")),
      seatPrefix: deps.readOptionalText(configPath("seat-prefix.txt")),
      operatorLogin: deps.readOptionalText(configPath("operator-login.txt")),
    };

    const lockfileChecksPassed =
      deps.env.LOCKFILE_INTEGRITY_PASS === "true" && deps.env.LOCKFILE_AGE_PASS === "true";

    const result = await decideGate({
      prNumber,
      baseSha,
      eventHeadSha,
      prHeadSha,
      commits,
      files,
      reviewFiles,
      prReviews,
      config,
      lockfileChecksPassed,
      compareCommits,
      readFileBytesAtCommit,
    });

    emit(result.lines, result.pass);
    return result.pass ? 0 : 1;
  } catch (err) {
    const msg = err instanceof GateError ? err.message : "unexpected internal error";
    emit([`evidence-gate (v4.3-G): ERROR — ${printable(msg)}`, "RESULT: FAIL"], false);
    return 1;
  }
}

// ─── CLI Entrypoint ──────────────────────────────────────────────────────────────────────────

const isMain =
  typeof process !== "undefined" &&
  Boolean(process.argv[1]) &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const root = process.cwd();
  runGate({
    env: process.env,
    fetch: (url, init) => fetch(url, init),
    readOptionalText: (rel) => {
      const full = join(root, rel);
      if (!existsSync(full)) return null;
      try {
        return readFileSync(full, "utf8");
      } catch {
        return null;
      }
    },
    write: (line) => console.log(line),
    appendSummary: (summaryPath, md) => appendFileSync(summaryPath, md, "utf8"),
  }).then((code) => {
    process.exitCode = code;
  });
}
