#!/usr/bin/env node
/**
 * Phase B6 validation orchestrator (isolated PGlite tests + optional Playwright).
 * Usage:
 *   node tools/b6-validate.mjs
 *   RUN_PLAYWRIGHT=1 WEB_ORIGIN=http://localhost:3000 node tools/b6-validate.mjs
 */
import { execSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(process.cwd());

console.log("=== B6: backend matching validation (isolated synthetic data) ===\n");
try {
  execSync("node --test --test-concurrency=1 tests/matching-b6-validation.test.js", {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env },
  });
} catch {
  process.exitCode = 1;
  console.error("\nBackend B6 tests failed.");
}

const reportPath = join(root, "docs", "B6_MATCHING_VALIDATION_REPORT.md");
try {
  const md = await readFile(reportPath, "utf8");
  console.log("\n--- Report written:", reportPath, `(${md.length} bytes)`);
} catch (error) {
  console.warn("Report not found:", error.message);
}

if (process.env.RUN_PLAYWRIGHT === "1") {
  console.log("\n=== B6: Playwright matches E2E ===\n");
  const feRoot = join(root, "..", "weconnect-frontend");
  try {
    execSync("node tools/e2e-matches-ui.mjs", { cwd: feRoot, stdio: "inherit" });
    execSync("node tools/e2e-b6-flow.mjs", { cwd: feRoot, stdio: "inherit" });
  } catch {
    process.exitCode = 1;
  }
} else {
  console.log("\n(Set RUN_PLAYWRIGHT=1 with dev servers running to include browser E2E.)");
}

console.log("\nB6 validation complete. Review docs/B6_MATCHING_VALIDATION_REPORT.md before further development.");