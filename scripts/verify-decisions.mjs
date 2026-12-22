#!/usr/bin/env node
/**
 * Verify committed content and governance decisions offline (no GitHub or model credentials).
 *
 * Usage:
 *   node scripts/verify-decisions.mjs [--json] [file-or-directory ...]
 *
 * With no paths, scans decisions/content-reviews/ and pre-review-* files in
 * decisions/rule-reviews/. Legacy records without a CanonProof judgment are
 * reported as legacy-skipped, never counted as verified.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyDecisionRecord } from "../lib/canonproof/verify-decision.mjs";

function listJsonFiles(target) {
  const stat = fs.statSync(target);
  if (stat.isFile()) return [target];
  return fs
    .readdirSync(target)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => path.join(target, name));
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const targets = args.filter((arg) => arg !== "--json");
  const defaultScan = targets.length === 0;
  const files = [];
  if (defaultScan) {
    const contentDir = path.join(process.cwd(), "decisions", "content-reviews");
    const ruleReviewsDir = path.join(process.cwd(), "decisions", "rule-reviews");
    if (fs.existsSync(contentDir)) files.push(...listJsonFiles(contentDir));
    if (fs.existsSync(ruleReviewsDir)) {
      files.push(
        ...listJsonFiles(ruleReviewsDir).filter((file) => path.basename(file).startsWith("pre-review-")),
      );
    }
  } else {
    for (const target of targets) {
      const resolved = path.resolve(target);
      if (!fs.existsSync(resolved)) {
        throw new Error(`verification target does not exist: ${target}`);
      }
      files.push(...listJsonFiles(resolved));
    }
  }
  const counts = { scanned: 0, legacy: 0, compact: 0, archived: 0, failed: 0 };
  const failures = [];
  for (const file of files) {
    counts.scanned++;
    let decision;
    try {
      decision = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      counts.failed++;
      failures.push({ file, issues: [`invalid JSON: ${String(error?.message || error)}`] });
      continue;
    }
    const { kind, issues } = verifyDecisionRecord(decision);
    counts[kind]++;
    if (issues.length > 0) {
      counts.failed++;
      failures.push({ file, issues });
    }
  }
  const report = {
    ok: counts.failed === 0,
    ...counts,
    archivedNote:
      "archived = first-principles GateRecord verification (included content decisions and final governance pre-review pass/reject); compact = internally checked summary only (negative content outcomes and retryable/unknown outcomes); legacy = pre-CanonProof record, not verified here",
    failures,
  };
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(
      `[verify-decisions] scanned=${counts.scanned} archived-verified=${counts.archived} compact-checked=${counts.compact} legacy-skipped=${counts.legacy} failed=${counts.failed}`,
    );
    for (const failure of failures) {
      console.error(`FAIL ${path.relative(process.cwd(), failure.file)}`);
      for (const issue of failure.issues) console.error(`  - ${issue}`);
    }
    if (counts.failed === 0) console.log("[verify-decisions] OK");
  }
  if (counts.failed > 0) process.exitCode = 1;
}

// Run only when invoked as a CLI (also keeps importing helpers side-effect free).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`[verify-decisions] ${String(error?.message || error)}`);
    process.exitCode = 2;
  }
}
