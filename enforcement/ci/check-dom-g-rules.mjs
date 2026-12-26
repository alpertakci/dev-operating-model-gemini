#!/usr/bin/env node
/**
 * DOM-G CI Rule & Seat Integrity Checker (v1.2)
 *
 * Enforces Antigravity substrate limits and DOM-G Project Standard v1.2:
 * 1. Every always-on rule file (AGENTS.md, GEMINI.md, .agents/rules/*.md) < 24,000 bytes (warn >= 22,000).
 * 2. Aggregate always-on rules estimated tokens <= 18,500 (safe margin under 20,000-token cap).
 * 3. Every .agents/agents/*.md opens with "---" at byte 0 (no BOM/comment/blank line),
 *    has valid name:, omits hardcoded model: overrides on build seats, and omits write_file/edit_file on QA/SA.
 * 4. .nvmrc (if present) is exact X.Y.Z on one line.
 * 5. .github/workflows/*.yml (if present) contains zero hardcoded "node-version:" lines.
 * 6. .github/evidence-gate/* (if present) enforces the mandatory high-risk floor, non-negation,
 *    low-risk hygiene, and a single valid GitHub login in operator-login.txt.
 */

import fs from "node:fs";
import path from "node:path";

const HARD_BYTE_LIMIT = 24_000;
const WARN_BYTE_LIMIT = 22_000;
const MAX_ESTIMATED_TOKENS = 18_500;

const targetRoot = path.resolve(process.argv[2] || process.cwd());
const errors = [];
const warnings = [];
const ruleStats = [];

function checkRuleFile(filePath, relPath) {
  const buf = fs.readFileSync(filePath);
  const bytes = buf.length;
  const estTokens = Math.ceil(bytes / 4);
  ruleStats.push({ relPath, bytes, estTokens });

  if (bytes >= HARD_BYTE_LIMIT) {
    errors.push(`RULE_SIZE_EXCEEDED: ${relPath} is ${bytes} B (>= ${HARD_BYTE_LIMIT} B Antigravity truncation cap).`);
  } else if (bytes >= WARN_BYTE_LIMIT) {
    warnings.push(`RULE_SIZE_WARN: ${relPath} is ${bytes} B (>= ${WARN_BYTE_LIMIT} B warning threshold).`);
  }
}

// 1. Check root AGENTS.md / GEMINI.md and .agents/rules/*.md
for (const rootRule of ["AGENTS.md", "GEMINI.md"]) {
  const full = path.join(targetRoot, rootRule);
  if (fs.existsSync(full)) {
    checkRuleFile(full, rootRule);
  }
}

const rulesDir = path.join(targetRoot, ".agents", "rules");
if (fs.existsSync(rulesDir)) {
  for (const name of fs.readdirSync(rulesDir).sort()) {
    if (!name.endsWith(".md")) continue;
    const full = path.join(rulesDir, name);
    const text = fs.readFileSync(full, "utf8");
    const isAlwaysOn = /^---\r?\n[\s\S]*?^trigger:\s*always_on\s*$/m.test(text);
    if (isAlwaysOn) {
      checkRuleFile(full, `.agents/rules/${name}`);
    } else {
      const bytes = fs.statSync(full).size;
      if (bytes >= HARD_BYTE_LIMIT) {
        errors.push(`RULE_SIZE_EXCEEDED: .agents/rules/${name} is ${bytes} B (>= ${HARD_BYTE_LIMIT} B cap).`);
      }
    }
  }
}

const totalBytes = ruleStats.reduce((sum, r) => sum + r.bytes, 0);
const totalEstTokens = ruleStats.reduce((sum, r) => sum + r.estTokens, 0);
if (totalEstTokens > MAX_ESTIMATED_TOKENS) {
  errors.push(
    `RULES_BUDGET_EXCEEDED: always-on rules total ${totalBytes} B (~${totalEstTokens} tokens > ${MAX_ESTIMATED_TOKENS} ceiling).`
  );
}

// 2. Check .agents/agents/*.md frontmatter at byte 0 + seat tool/model rules
const agentsDir = path.join(targetRoot, ".agents", "agents");
const seatStats = [];
if (fs.existsSync(agentsDir)) {
  for (const name of fs.readdirSync(agentsDir).sort()) {
    if (!name.endsWith(".md")) continue;
    const full = path.join(agentsDir, name);
    const rel = `.agents/agents/${name}`;
    const buf = fs.readFileSync(full);

    // Check UTF-8 BOM
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      errors.push(`AGENT_BOM: ${rel} starts with UTF-8 BOM (frontmatter must start at byte 0).`);
      continue;
    }

    const text = buf.toString("utf8");
    if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) {
      errors.push(`AGENT_FRONTMATTER_OFFSET: ${rel} does not open with '---' at byte 0.`);
      continue;
    }

    const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!match) {
      errors.push(`AGENT_FRONTMATTER_UNCLOSED: ${rel} has no closing '---'.`);
      continue;
    }

    const fm = match[1];
    const nameMatch = fm.match(/^name:\s*([a-z0-9][a-z0-9_-]*)\s*$/m);
    if (!nameMatch) {
      errors.push(`AGENT_NAME_MISSING: ${rel} lacks valid lowercase 'name:' field.`);
      continue;
    }
    const seatName = nameMatch[1];

    const modelMatch = fm.match(/^model:\s*(.+)$/m);
    if (modelMatch) {
      const val = modelMatch[1].trim().toLowerCase();
      if (val.includes("orchestrator") || val.includes("flash") || val.includes("lite")) {
        errors.push(`AGENT_BANNED_MODEL: ${rel} declares banned model '${val}'.`);
      } else if (val !== "inherit") {
        errors.push(`AGENT_HARDCODED_MODEL: ${rel} hardcodes model '${val}' (build seats must omit model override to inherit).`);
      }
    }

    const toolsMatch = fm.match(/^tools:\s*\[([^\]]*)\]\s*$/m);
    const tools = toolsMatch
      ? toolsMatch[1]
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : null;

    if (seatName.endsWith("-qa") || seatName.endsWith("-sa")) {
      if (!tools) {
        errors.push(`REVIEWER_TOOLS_UNRESTRICTED: ${rel} (${seatName}) must declare an explicit tools: allowlist.`);
      } else if (tools.some((t) => ["write_file", "edit_file", "replace_file_content", "multi_replace_file_content"].includes(t))) {
        errors.push(`REVIEWER_WRITE_TOOL: ${rel} (${seatName}) must not declare file-write tools (${tools.join(", ")}).`);
      }
    }

    seatStats.push({ rel, seatName, bytes: buf.length, tools: tools ? tools.join(",") : "(inherited)" });
  }
}

// 3. Check .nvmrc if present
const nvmrcPath = path.join(targetRoot, ".nvmrc");
if (fs.existsSync(nvmrcPath)) {
  const val = fs.readFileSync(nvmrcPath, "utf8").trim();
  if (!/^\d+\.\d+\.\d+$/.test(val)) {
    errors.push(`NVMRC_INVALID: .nvmrc must be exact X.Y.Z on one line (found '${val}').`);
  }
}

// 4. Check .github/workflows/*.yml for hardcoded node-version:
const wfDir = path.join(targetRoot, ".github", "workflows");
if (fs.existsSync(wfDir)) {
  for (const name of fs.readdirSync(wfDir).sort()) {
    if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
    const full = path.join(wfDir, name);
    const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/^\s*node-version\s*:/.test(line)) {
        errors.push(`WORKFLOW_NODE_VERSION: .github/workflows/${name}:${idx + 1} hardcodes 'node-version:' (use node-version-file: ".nvmrc").`);
      }
    });
  }
}

// 5. Check .github/evidence-gate/* mandatory high-risk floor, non-negation, low-risk hygiene, and operator-login
const gateDir = path.join(targetRoot, ".github", "evidence-gate");
const REQUIRED_FLOOR_PATTERNS = [
  ".agents/**",
  "AGENTS.md",
  "GEMINI.md",
  ".github/**",
  ".githooks/**",
  ".nvmrc",
];
const FLOOR_PROBE_PATHS = [
  ".agents/agents/px-qa.md",
  "AGENTS.md",
  "GEMINI.md",
  ".github/workflows/evidence-gate.yml",
  ".github/evidence-gate/high-risk.paths",
  ".githooks/pre-commit",
  ".nvmrc",
  "scripts/evidence-gate.ts",
  "package.json",
  "package-lock.json",
];

function compileSimpleGlob(glob) {
  const segments = glob.split("/").filter((s, i, arr) => !(s === "**" && arr[i - 1] === "**"));
  if (segments.length === 1 && segments[0] === "**") return /^.*$/;
  let re = "";
  segments.forEach((seg, i) => {
    const last = i === segments.length - 1;
    if (seg === "**") {
      if (i === 0) re += "(?:[^/]+/)*";
      else if (last) re += "(?:/[^/]+)*";
      else re += "/(?:[^/]+/)*";
      return;
    }
    if (i > 0 && segments[i - 1] !== "**") re += "/";
    for (const ch of seg) {
      if (ch === "*") re += "[^/]*";
      else if (ch === "?") re += "[^/]";
      else re += ch.replace(/[\\^$.|+()]/g, "\\$&");
    }
  });
  return new RegExp(`^${re}$`);
}

function evalPathList(lines, testPath) {
  let matched = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const neg = line.startsWith("!");
    const glob = neg ? line.slice(1) : line;
    if (!glob || glob.startsWith("/") || /[[\]{}]/.test(glob)) continue;
    if (compileSimpleGlob(glob).test(testPath)) matched = !neg;
  }
  return matched;
}

if (fs.existsSync(gateDir)) {
  const highRiskPath = path.join(gateDir, "high-risk.paths");
  if (!fs.existsSync(highRiskPath)) {
    errors.push("GATE_HIGH_RISK_MISSING: .github/evidence-gate/high-risk.paths is missing.");
  } else {
    const hrLines = fs
      .readFileSync(highRiskPath, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.startsWith("#"));
    for (const req of REQUIRED_FLOOR_PATTERNS) {
      if (!hrLines.includes(req)) {
        errors.push(`GATE_FLOOR_MISSING: .github/evidence-gate/high-risk.paths must include mandatory floor entry '${req}'.`);
      }
    }
    if (!hrLines.some((l) => !l.startsWith("!") && l.includes("evidence-gate"))) {
      errors.push("GATE_FLOOR_MISSING: .github/evidence-gate/high-risk.paths must cover the evidence-gate script.");
    }
    const negLines = hrLines.filter((l) => l.startsWith("!"));
    for (const neg of negLines) {
      const glob = neg.slice(1);
      if (glob && !glob.startsWith("/") && !/[[\]{}]/.test(glob)) {
        const re = compileSimpleGlob(glob);
        for (const probe of FLOOR_PROBE_PATHS.slice(0, 8)) {
          if (re.test(probe)) {
            errors.push(`GATE_FLOOR_NEGATED: .github/evidence-gate/high-risk.paths negates mandatory floor path '${probe}' via '${neg}'.`);
          }
        }
      }
    }
    for (const probe of FLOOR_PROBE_PATHS.slice(0, 8)) {
      if (!evalPathList(hrLines, probe)) {
        errors.push(`GATE_FLOOR_UNMATCHED: .github/evidence-gate/high-risk.paths does not match mandatory floor path '${probe}'.`);
      }
    }
  }

  const lowRiskPath = path.join(gateDir, "low-risk.paths");
  if (fs.existsSync(lowRiskPath)) {
    const lrLines = fs.readFileSync(lowRiskPath, "utf8").split(/\r?\n/);
    for (const probe of FLOOR_PROBE_PATHS) {
      if (evalPathList(lrLines, probe)) {
        errors.push(`GATE_LOW_RISK_FORBIDDEN: .github/evidence-gate/low-risk.paths must not match '${probe}'.`);
      }
    }
  }

  const opLoginPath = path.join(gateDir, "operator-login.txt");
  if (!fs.existsSync(opLoginPath)) {
    errors.push("GATE_OPERATOR_LOGIN_MISSING: .github/evidence-gate/operator-login.txt is missing (required for server-enforced ACCEPT).");
  } else {
    const opLines = fs
      .readFileSync(opLoginPath, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.startsWith("#"));
    if (opLines.length !== 1 || !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(opLines[0])) {
      errors.push("GATE_OPERATOR_LOGIN_INVALID: .github/evidence-gate/operator-login.txt must declare exactly one valid GitHub login.");
    }
  }
}

console.log(`DOM-G Rule Check target: ${targetRoot}`);
console.log("Always-on rules:");
for (const r of ruleStats) {
  const pct = ((r.bytes / HARD_BYTE_LIMIT) * 100).toFixed(1);
  console.log(`  - ${r.relPath}: ${r.bytes} B (${pct}% of 24 KB cap, ~${r.estTokens} tokens)`);
}
console.log(`Aggregate always-on: ${totalBytes} B (~${totalEstTokens} / ${MAX_ESTIMATED_TOKENS} ceiling, 20,000 hard budget)`);
console.log(`Seat definitions checked: ${seatStats.length}`);
for (const s of seatStats) {
  console.log(`  - ${s.rel} (${s.seatName}, ${s.bytes} B): tools=[${s.tools}]`);
}

if (warnings.length) {
  console.log("WARNINGS:");
  for (const w of warnings) console.log(`  ! ${w}`);
}

if (errors.length) {
  console.error("ERRORS:");
  for (const e of errors) console.error(`  X ${e}`);
  process.exit(1);
}

console.log("DOM-G RULE CHECK: PASS");
