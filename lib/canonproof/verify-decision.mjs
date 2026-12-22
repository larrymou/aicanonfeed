/**
 * Offline checks for content decisions written by the CanonProof pipeline.
 *
 * - Included decisions carry a complete CanonProof GateRecord. Their verdict,
 *   grounded readings, raw-output commitments, sample seeds, rule/plan/evidence
 *   digests and archive integrity are checked from first principles offline.
 * - Final non-includes and retryable/unknown outcomes keep compact summaries
 *   only (to bound ledger growth), so only their internal consistency can be
 *   checked here; they are labelled compact rather than verified archives.
 * - Records written before the CanonProof migration have no `judgment` field
 *   and are reported as legacy, not silently counted as verified.
 */
import { canonicalDigest, verifyGateRecord } from "@canon/proof";
import { metaRuleForToken } from "./governance-rulebook.mjs";

function formatIssue(issue) {
  if (!issue || typeof issue !== "object") return String(issue);
  const path = issue.path ? `${issue.path}: ` : "";
  const code = issue.code ? `[${issue.code}] ` : "";
  return `${code}${path}${issue.message ?? JSON.stringify(issue)}`;
}

function statusShapeIssues(decision) {
  const issues = [];
  const j = decision.judgment;
  const verdicts = Array.isArray(j.verdicts) ? j.verdicts : [];
  const noActiveRules = j.status === "no_matching_rule" && j.activeRuleCount === 0;
  if (!Number.isInteger(j.activeRuleCount) || j.activeRuleCount < 0) {
    issues.push("judgment.activeRuleCount must be a non-negative integer");
  } else if (verdicts.length !== j.activeRuleCount) {
    issues.push("judgment.verdicts length must equal activeRuleCount");
  }
  if (verdicts.length === 0 && !noActiveRules) issues.push("judgment.verdicts is empty");
  const pass = verdicts.filter((v) => v?.status === "pass");
  const unknown = verdicts.filter((v) => v?.status === "unknown");
  const invalid = verdicts.filter(
    (v) => !v || !["pass", "fail", "unknown"].includes(v.status),
  );
  if (invalid.length > 0) issues.push("judgment.verdicts contains an invalid status");

  switch (j.status) {
    case "matched":
      if (j.activeRuleCount < 1) issues.push("matched status requires at least one active rule");
      if (pass.length !== 1) issues.push(`matched status requires exactly one passing rule, got ${pass.length}`);
      if (pass.length === 1 && pass[0].ruleId !== j.matchedRuleId) {
        issues.push("judgment.matchedRuleId does not match the passing verdict");
      }
      if (decision.include !== true) issues.push("matched decision must have include=true");
      if (decision.matchedRuleId !== j.matchedRuleId) {
        issues.push("decision.matchedRuleId does not match judgment.matchedRuleId");
      }
      break;
    case "no_matching_rule":
      if (decision.error === true) issues.push("final no_matching_rule is not a retryable error");
      if (j.activeRuleCount > 0 && j.planDigest === null) {
        issues.push("no_matching_rule with active rules requires a Gate plan digest");
      }
      if (j.activeRuleCount === 0 && j.planDigest !== null) {
        issues.push("no_matching_rule without active rules cannot expose a Gate plan digest");
      }
      if (pass.length !== 0 || unknown.length !== 0 || (j.activeRuleCount > 0 && verdicts.length === 0)) {
        issues.push("no_matching_rule requires every rule verdict to be fail");
      }
      if (decision.include !== false) issues.push("no_matching_rule decision must have include=false");
      if (j.matchedRuleId !== null) issues.push("no_matching_rule must have matchedRuleId=null");
      break;
    case "unknown":
      if (j.activeRuleCount < 1) issues.push("unknown outcome requires at least one active rule");
      if (pass.length !== 0) issues.push("unknown outcome cannot contain a passing rule");
      if (unknown.length === 0) issues.push("unknown outcome requires at least one unknown rule verdict");
      if (decision.include !== false) issues.push("unknown decision must have include=false");
      if (decision.error !== true) issues.push("unknown outcome must remain retryable (error=true)");
      if (j.matchedRuleId !== null) issues.push("unknown outcome must have matchedRuleId=null");
      break;
    case "rule_conflict":
      if (j.activeRuleCount < 2) issues.push("rule_conflict requires at least two active rules");
      if (pass.length < 2) issues.push("rule_conflict requires at least two passing rules");
      if (decision.include !== false) issues.push("rule_conflict decision must have include=false");
      if (decision.error !== true) issues.push("rule_conflict outcome must remain retryable (error=true)");
      if (j.matchedRuleId !== null) issues.push("rule_conflict must have matchedRuleId=null");
      break;
    default:
      issues.push(`unknown judgment.status: ${String(j.status)}`);
  }
  return issues;
}

/**
 * @returns {{kind: "legacy"|"compact"|"archived", issues: string[]}}
 */
export function verifyContentDecision(decision) {
  if (!decision || typeof decision !== "object") {
    return { kind: "compact", issues: ["decision must be an object"] };
  }
  const j = decision.judgment;
  if (!j) {
    // Old governed record shape. Do not claim CanonProof verification for it.
    return { kind: "legacy", issues: [] };
  }
  const issues = [];
  if (j.engine !== "@canon/proof") issues.push(`unexpected judgment.engine: ${String(j.engine)}`);
  if (j.version !== "0.4.0") issues.push(`unexpected judgment.version: ${String(j.version)}`);
  issues.push(...statusShapeIssues(decision));

  const record = decision.gateRecord;
  if (j.status === "matched" && !record) {
    issues.push("matched/include decision is missing its self-contained gateRecord archive");
  }
  if (record) {
    try {
      const verified = verifyGateRecord(record);
      if (verified.length > 0) {
        issues.push(...verified.map((issue) => `gateRecord: ${formatIssue(issue)}`));
      }
    } catch (error) {
      issues.push(`gateRecord verification threw: ${String(error?.message || error)}`);
    }
    if (record.format !== "canonproof.gate-record" || record.formatVersion !== "1") {
      issues.push("gateRecord format/version is not canonproof.gate-record@1");
    }
    if (record.rule?.id !== decision.matchedRuleId || record.rule?.id !== j.matchedRuleId) {
      issues.push("gateRecord rule id does not match the decision's matched rule");
    }
    if (record.result?.verdict?.status !== "pass") {
      issues.push("archived gateRecord verdict is not pass");
    }
    if (record.digest !== j.matchedRecordDigest) {
      issues.push("gateRecord digest does not match judgment.matchedRecordDigest");
    }
    if (record.result?.ruleDigest !== j.matchedRuleDigest) {
      issues.push("gateRecord rule digest does not match judgment.matchedRuleDigest");
    }
    if (record.plan?.digest !== j.planDigest || record.result?.planDigest !== j.planDigest) {
      issues.push("gateRecord plan digest does not match judgment.planDigest");
    }
    if (record.plan?.schemaDigest !== j.schemaDigest || record.result?.schemaDigest !== j.schemaDigest) {
      issues.push("gateRecord schema digest does not match judgment.schemaDigest");
    }
    if (record.result?.case?.evidence?.digest !== j.evidenceDigest) {
      issues.push("gateRecord evidence digest does not match judgment.evidenceDigest");
    }
    if (decision.include !== true) {
      issues.push("only included decisions may carry a passing gateRecord in this ledger");
    }
  }
  return { kind: record ? "archived" : "compact", issues };
}

/**
 * Verify a rule-proposal pre-review decision. Passing and concrete-reject
 * records archive their full GateRecord; unknown/retry errors keep only a
 * compact summary and are labelled compact.
 */
export function verifyGovernanceDecision(decision) {
  if (!decision || typeof decision !== "object") {
    return { kind: "compact", issues: ["decision must be an object"] };
  }
  const j = decision.judgment;
  if (!j) return { kind: "legacy", issues: [] };
  const issues = [];
  if (j.engine !== "@canon/proof") issues.push(`unexpected judgment.engine: ${String(j.engine)}`);
  if (j.version !== "0.4.0") issues.push(`unexpected judgment.version: ${String(j.version)}`);
  const summary = Array.isArray(j.verdicts) ? j.verdicts[0] : null;
  if (!summary) issues.push("judgment.verdicts is empty");
  if (!["pass", "reject", "error"].includes(decision.verdict)) {
    issues.push(`unexpected governance verdict: ${String(decision.verdict)}`);
  }

  if (decision.verdict === "error") {
    if (j.status !== "unknown") issues.push("retryable governance error must keep judgment.status=unknown");
    if (summary?.status !== "unknown") issues.push("retryable governance error requires an unknown Gate verdict");
    if (decision.gateRecord) issues.push("unknown/retryable governance error must not archive a gateRecord");
    if (Array.isArray(decision.matchedMetaRules) && decision.matchedMetaRules.length > 0) {
      issues.push("retryable governance error must not claim matched meta-rules");
    }
    return { kind: "compact", issues };
  }

  const expectedGate = decision.verdict === "pass" ? "pass" : "fail";
  const expectedStatus = decision.verdict === "pass" ? "matched" : "no_matching_rule";
  if (j.status !== expectedStatus) issues.push(`governance ${decision.verdict} has inconsistent judgment.status`);
  if (summary?.status !== expectedGate) issues.push("judgment summary status does not match decision verdict");
  const record = decision.gateRecord;
  if (!record) {
    issues.push(`final governance ${decision.verdict} decision is missing its self-contained gateRecord archive`);
    return { kind: "compact", issues };
  }
  try {
    const verified = verifyGateRecord(record);
    if (verified.length > 0) {
      issues.push(...verified.map((issue) => `gateRecord: ${formatIssue(issue)}`));
    }
  } catch (error) {
    issues.push(`gateRecord verification threw: ${String(error?.message || error)}`);
  }
  if (record.format !== "canonproof.gate-record" || record.formatVersion !== "1") {
    issues.push("gateRecord format/version is not canonproof.gate-record@1");
  }
  if (record.rule?.id !== "meta-rules-pre-review") {
    issues.push("gateRecord is not for the meta-rules-pre-review rule");
  }
  if (record.result?.verdict?.status !== expectedGate) {
    issues.push("gateRecord verdict does not match the pre-review decision");
  }
  if (record.digest !== j.recordDigest) issues.push("gateRecord digest does not match judgment.recordDigest");
  if (record.plan?.digest !== j.planDigest || record.result?.planDigest !== j.planDigest) {
    issues.push("gateRecord plan digest does not match judgment.planDigest");
  }
  if (record.plan?.schemaDigest !== j.schemaDigest || record.result?.schemaDigest !== j.schemaDigest) {
    issues.push("gateRecord schema digest does not match judgment.schemaDigest");
  }
  if (record.result?.case?.evidence?.digest !== j.evidenceDigest) {
    issues.push("gateRecord evidence digest does not match judgment.evidenceDigest");
  }
  const metaPart = record.result?.case?.evidence?.parts?.find((part) => part.kind === "meta_rules");
  if (!metaPart) {
    issues.push("gateRecord evidence lacks the meta_rules part");
  } else if (canonicalDigest(metaPart.content) !== j.metaRulesDigest) {
    issues.push("gateRecord meta-rules digest does not match judgment.metaRulesDigest");
  }
  if (decision.verdict === "pass") {
    if (j.matchedRuleId !== record.rule?.id) issues.push("pass decision does not bind matchedRuleId");
    if (j.matchedRuleDigest !== record.result?.ruleDigest) issues.push("pass decision rule digest mismatch");
    if (!Array.isArray(decision.matchedMetaRules) || decision.matchedMetaRules.length > 0) {
      issues.push("pass decision must not list failed meta-rules");
    }
  } else {
    if (j.matchedRuleId !== null) issues.push("reject decision must not have matchedRuleId");
    const failed = (record.result?.resolutions ?? [])
      .filter((resolution) => resolution.status === "resolved" && resolution.value === false)
      .map((resolution) => metaRuleForToken(resolution.tokenId)?.metaRule)
      .filter(Boolean)
      .sort();
    const claimed = Array.isArray(decision.matchedMetaRules)
      ? [...decision.matchedMetaRules].sort()
      : [];
    if (failed.length === 0) issues.push("reject gateRecord has no concrete false meta-rule reading");
    if (JSON.stringify(claimed) !== JSON.stringify(failed)) {
      issues.push("decision.matchedMetaRules does not match the archived failed readings");
    }
  }
  return { kind: "archived", issues };
}

/** Dispatch a decision/attempt record to the appropriate canonical verifier. */
export function verifyDecisionRecord(decision) {
  if (
    decision &&
    typeof decision === "object" &&
    Object.prototype.hasOwnProperty.call(decision, "issueNumber") &&
    typeof decision.verdict === "string"
  ) {
    return verifyGovernanceDecision(decision);
  }
  return verifyContentDecision(decision);
}
