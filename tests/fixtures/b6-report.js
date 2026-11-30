import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

export const b6Report = {
  generatedAt: new Date().toISOString(),
  isolated: true,
  scenarios: [],
  strategies: [],
  performance: [],
  security: [],
  e2e: [],
  bugsFixed: [],
  limitations: [
    "B6 synthetic developers exist only in ephemeral PGlite tests (email domain @synthetic.b6.invalid).",
    "Live Groq results depend on GROQ_API_KEY; without it, hybrid reports mock/fallback honestly.",
    "Company delivery evaluations are not fully simulated for every persona — practice/assessment drive most ranking tests.",
    "Playwright B6 flow requires running frontend + API locally; documented separately when servers are up.",
  ],
};

export function recordScenario(row) {
  b6Report.scenarios.push(row);
}

export function recordStrategy(row) {
  b6Report.strategies.push(row);
}

export function recordPerformance(row) {
  b6Report.performance.push(row);
}

export function recordSecurity(row) {
  b6Report.security.push(row);
}

export function recordE2E(row) {
  b6Report.e2e.push(row);
}

export async function writeB6Artifacts(rootDir) {
  const dir = join(rootDir, "tools", "b6-artifacts");
  const docsDir = join(rootDir, "docs");
  await mkdir(dir, { recursive: true });
  await mkdir(docsDir, { recursive: true });
  await writeFile(join(dir, "b6-report.json"), JSON.stringify(b6Report, null, 2));
  const md = formatMarkdown(b6Report);
  await writeFile(join(docsDir, "B6_MATCHING_VALIDATION_REPORT.md"), md);
  return { dir, md };
}

function formatMarkdown(report) {
  const lines = [
    "# Phase B6 — Matching Quality Validation Report",
    "",
    `Generated: **${report.generatedAt}** (isolated synthetic data only)`,
    "",
    "> This report does **not** certify production readiness. It documents B6 validation in CI/isolated fixtures.",
    "",
    "## 1. Synthetic scenarios",
    "",
    "| Project | Expected top slugs | Actual top 3 | Quality check |",
    "| --- | --- | --- | --- |",
    ...report.scenarios.map(s =>
      `| ${s.project} | ${(s.expected || []).join(", ")} | ${(s.actual || []).join(", ")} | ${s.pass ? "PASS" : "REVIEW"} — ${s.notes || ""} |`,
    ),
    "",
    "## 2. Matching strategies",
    "",
    "| Case | Strategy requested | Strategy applied | Execution | AI OK | Notes |",
    "| --- | --- | --- | --- | --- | --- |",
    ...report.strategies.map(s =>
      `| ${s.case} | ${s.requested} | ${s.applied} | ${s.execution} | ${s.aiSucceeded} | ${s.notes || ""} |`,
    ),
    "",
    "## 3. Performance",
    "",
    ...report.performance.map(p => `- **${p.label}**: ${p.ms}ms${p.detail ? ` — ${p.detail}` : ""}`),
    "",
    "## 4. Security & privacy",
    "",
    ...report.security.map(s => `- ${s.pass ? "✓" : "✗"} ${s.check}: ${s.detail}`),
    "",
    "## 5. E2E (Playwright)",
    "",
    ...(report.e2e.length
      ? report.e2e.map(e => `- ${e.pass ? "PASS" : "FAIL"} ${e.name}${e.detail ? ` — ${e.detail}` : ""}`)
      : ["- Not run in this CI pass (see `tools/b6-validate.mjs` with live servers)."]),
    "",
    "## 6. Bugs fixed during B6",
    "",
    ...(report.bugsFixed.length ? report.bugsFixed.map(b => `- ${b}`) : ["- None required during B6 harness creation."]),
    "",
    "## 7. Remaining limitations",
    "",
    ...report.limitations.map(l => `- ${l}`),
    "",
  ];
  return lines.join("\n");
}