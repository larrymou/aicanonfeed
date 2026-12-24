#!/usr/bin/env node
/**
 * Verify committed content and governance decisions offline (no GitHub or model credentials).
 *
 * Usage:
 *   node scripts/verify-decisions.mjs [--json] [file-or-directory ...]
 *
 * With no paths, scans decisions/content-reviews/ (records),
 * decisions/dispatch-reviews/ (signed dispatches), and pre-review-* files in
 * decisions/rule-reviews/. Records without a CanonProof judgment, and records
 * archived under the superseded Charter v1 rulebook, are reported as
 * legacy-skipped, never counted as verified.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyDecisionRecord } from "../lib/canonproof/verify-decision.mjs";
import { compileContentJudgment } from "../lib/canonproof/content-adjudicator.mjs";
import { createGovernanceAdjudicator } from "../lib/canonproof/governance-adjudicator.mjs";
import { loadActiveRules } from "../lib/rules.mjs";

const ROOT = process.cwd();

/** Recompile content rules from the repository's currently approved files. */
function trustedContent(decision) {
  const samplesPerJudge = decision.samplesPerJudge;
  if (!Number.isInteger(samplesPerJudge) || samplesPerJudge < 1 || samplesPerJudge > 9) {
    throw new Error("decision.samplesPerJudge is missing or invalid");
  }
  const items = loadActiveRules(path.join(ROOT, "rules")).items;
  return compileContentJudgment({
    config: {
      model: String(decision.model || ""),
      modelVersion: String(decision.modelVersion || ""),
    },
    items,
    samplesPerJudge,
  });
}

/** Recompile governance rules from the checked-out pinned meta-rules text. */
function trustedGovernance(decision) {
  const samplesPerJudge = decision.samplesPerJudge;
  if (!Number.isInteger(samplesPerJudge) || samplesPerJudge < 1 || samplesPerJudge > 9) {
    throw new Error("decision.samplesPerJudge is missing or invalid");
  }
  const metaRules = fs.readFileSync(path.join(ROOT, "lib", "meta-rules.md"), "utf8");
  const noNetworkPort = { async read() { throw new Error("verification must not call a model"); } };
  return createGovernanceAdjudicator({
    metaRules,
    env: {
      LLM_MODEL: String(decision.model || "verification-only"),
      LLM_MODEL_VERSION: String(decision.modelVersion || "verification-only"),
    },
    port: noNetworkPort,
    samplesPerJudge,
  });
}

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
    const dispatchDir = path.join(process.cwd(), "decisions", "dispatch-reviews");
    const ruleReviewsDir = path.join(process.cwd(), "decisions", "rule-reviews");
    if (fs.existsSync(contentDir)) files.push(...listJsonFiles(contentDir));
    if (fs.existsSync(dispatchDir)) files.push(...listJsonFiles(dispatchDir));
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
    let trusted = null;
    let trustError = null;
    if (decision?.judgment) {
      try {
        trusted = decision.issueNumber !== undefined && decision.verdict !== undefined
          ? trustedGovernance(decision)
          : trustedContent(decision);
      } catch (error) {
        trustError = `could not compile trusted rulebook: ${String(error?.message || error)}`;
      }
    }
    const { kind, issues } = verifyDecisionRecord(decision, { trusted });
    if (trustError) issues.push(trustError);
    counts[kind]++;
    if (issues.length > 0) {
      counts.failed++;
      failures.push({ file, issues });
    }
  }
  const report = {
    ok: counts.failed === 0,
    ...counts,
    integrityNote:
      "Canonical digests establish record integrity and internal consistency, not that a remote model actually produced the recorded output or that its reading is true. With the checked-out approved rules, verification also binds each new record to their compiled rulebook/schema/plan/profile and displayed fields. This is not a signature or trusted timestamp: rewrite access can forge a self-consistent ledger.",
    archivedNote:
      "archived = self-contained GateRecord verified and bound to current compiled rules (included record decisions, included signed dispatches, and final governance pre-review pass/reject); compact = internally checked summary only (negative or unknown content/dispatch outcomes and retryable outcomes); legacy = pre-CanonProof or superseded Charter v1 record, not verified here",
    failures,
  };
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(
      `[verify-decisions] scanned=${counts.scanned} archived-integrity-checked=${counts.archived} compact-integrity-checked=${counts.compact} legacy-skipped=${counts.legacy} failed=${counts.failed}`,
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
