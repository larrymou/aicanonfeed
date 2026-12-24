/**
 * Offline integrity checks for decisions written by the CanonProof pipeline.
 *
 * Integrity is not authenticity: anyone who can rewrite the ledger can invent
 * a self-consistent record with synthetic model outputs and recompute hashes.
 * Supplying `trusted` (compiled from the repository's current rules/meta-rules)
 * also binds the archive or compact summary to the approved rulebook, schema,
 * plan, profile, category and exact observed feed fields. It still cannot prove
 * that a remote model actually produced a recorded output or that a reading is
 * semantically true. Compact unknown/conflict outcomes are not archives.
 */
import { canonicalDigest, verifyGateRecord } from "@canon/proof";
import { buildObservedEvidence, buildDispatchObservedEvidence } from "../observations.mjs";
import { META_RULES_SOURCE_DIGEST, metaRuleForToken } from "./governance-rulebook.mjs";
import { RECORD_PRIORITY, RECORD_PRECEDENCE_POLICY } from "../constants.mjs";
import { isCharterV1Record } from "../legacy-records.mjs";

function formatIssue(issue) {
  if (!issue || typeof issue !== "object") return String(issue);
  const path = issue.path ? `${issue.path}: ` : "";
  const code = issue.code ? `[${issue.code}] ` : "";
  return `${code}${path}${issue.message ?? JSON.stringify(issue)}`;
}

function sameValue(a, b) {
  return canonicalDigest(a) === canonicalDigest(b);
}

function recordPriority(verdicts) {
  return [...verdicts].sort((a, b) => {
    const pa = RECORD_PRIORITY.indexOf(a?.categoryId);
    const pb = RECORD_PRIORITY.indexOf(b?.categoryId);
    if (pa !== pb) return (pa < 0 ? 999 : pa) - (pb < 0 ? 999 : pb);
    return String(a?.ruleId || "").localeCompare(String(b?.ruleId || ""));
  });
}

function statusShapeIssues(decision, { evidenceClass = "record" } = {}) {
  const issues = [];
  const j = decision.judgment;
  const exhausted = decision.retryExhausted;
  const finalizedExhausted = decision.gateStatus === "retry_exhausted";
  if (decision.retryAttempts !== undefined) {
    const a = decision.retryAttempts;
    if (
      !a ||
      !Number.isInteger(a.attempt) ||
      a.attempt < 1 ||
      !Number.isInteger(a.maxAttempts) ||
      a.maxAttempts < 1 ||
      a.attempt > a.maxAttempts
    ) {
      issues.push("retryAttempts must record integer attempt within maxAttempts");
    }
  }
  if (exhausted !== undefined) {
    if (
      !exhausted ||
      !Number.isInteger(exhausted.attempts) ||
      !Number.isInteger(exhausted.maxAttempts) ||
      exhausted.maxAttempts < 1 ||
      exhausted.attempts !== exhausted.maxAttempts ||
      !["unknown", "rule_conflict", "error"].includes(exhausted.lastGateStatus)
    ) {
      issues.push("retryExhausted must record attempts equal to maxAttempts and the final retryable gate status");
    }
  }
  if (finalizedExhausted) {
    if (!exhausted) issues.push("retry_exhausted gateStatus requires retryExhausted details");
    if (decision.error === true) issues.push("exhausted final non-include is not a retryable error");
    if (decision.evidenceStatus !== "insufficient") {
      issues.push("retry_exhausted final decision must have insufficient evidence");
    }
    if (!["unknown", "rule_conflict"].includes(j.status)) {
      issues.push("retry_exhausted may only finalize an unknown or rule_conflict judgment");
    }
  }
  const verdicts = Array.isArray(j.verdicts) ? j.verdicts : [];
  if ((decision.evidenceClass ?? null) !== evidenceClass) {
    issues.push(`decision.evidenceClass must be ${evidenceClass}`);
  }
  if (j.evidenceClass !== undefined && j.evidenceClass !== evidenceClass) {
    issues.push(`judgment.evidenceClass must be ${evidenceClass}`);
  }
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
  const passIds = pass.map((v) => v.ruleId).sort();
  if (!Array.isArray(j.passingRuleIds) || !sameValue([...j.passingRuleIds].sort(), passIds)) {
    issues.push("judgment.passingRuleIds must list every passing rule");
  }
  if (
    evidenceClass === "record" &&
    decision.passingRuleIds !== undefined &&
    (!Array.isArray(decision.passingRuleIds) || !sameValue([...decision.passingRuleIds].sort(), passIds))
  ) {
    issues.push("decision.passingRuleIds must match the passing verdicts");
  }
  if (!finalizedExhausted && decision.gateStatus !== j.status) {
    issues.push("decision.gateStatus must equal judgment.status");
  }
  if (j.status !== "matched") {
    if (decision.include !== false) issues.push(`${j.status} decision must have include=false`);
  }

  switch (j.status) {
    case "matched":
      if (j.activeRuleCount < 1) issues.push("matched status requires at least one active rule");
      if (pass.length < 1) issues.push("matched status requires at least one passing rule");
      if (pass.length >= 1 && !pass.some((v) => v.ruleId === j.matchedRuleId)) {
        issues.push("judgment.matchedRuleId does not match the passing verdict");
      }
      if (unknown.length > 0) {
        issues.push("matched status is premature while another active rule is unknown");
      }
      if (decision.include !== true) issues.push("matched decision must have include=true");
      if (decision.error === true) issues.push("matched decision must not be retryable");
      if (decision.evidenceStatus !== "sufficient") issues.push("matched decision must have sufficient evidence");
      if (decision.matchedRuleId !== j.matchedRuleId) {
        issues.push("decision.matchedRuleId does not match judgment.matchedRuleId");
      }
      if (evidenceClass === "record") {
        const matchedVerdict = pass.find((v) => v.ruleId === j.matchedRuleId);
        if (matchedVerdict && decision.categoryId !== matchedVerdict.categoryId) {
          issues.push("decision.categoryId does not match the matched verdict category");
        }
        if (pass.length > 1) {
          const expected = recordPriority(pass)[0];
          if (expected && expected.ruleId !== j.matchedRuleId) {
            issues.push(`matched rule must follow declared record precedence (${RECORD_PRIORITY.join(" > ")})`);
          }
          const precedence = j.precedence;
          if (
            !precedence ||
            precedence.policy !== RECORD_PRECEDENCE_POLICY ||
            !sameValue(precedence.order, [...RECORD_PRIORITY]) ||
            !sameValue(precedence.passingRuleIds, passIds)
          ) {
            issues.push("multi-pass record judgment must record the declared precedence and passing rules");
          }
          if (!sameValue(decision.precedence, j.precedence)) {
            issues.push("decision.precedence must equal judgment.precedence");
          }
        }
      } else if (decision.categoryId != null) {
        issues.push("dispatch decisions must not carry a record categoryId");
      }
      break;
    case "no_matching_rule":
      if (decision.error === true) issues.push("final no_matching_rule is not a retryable error");
      if (decision.evidenceStatus !== "insufficient") issues.push("no_matching_rule must have insufficient evidence");
      if (j.activeRuleCount > 0 && j.planDigest === null) {
        issues.push("no_matching_rule with active rules requires a Gate plan digest");
      }
      if (j.activeRuleCount === 0 && j.planDigest !== null) {
        issues.push("no_matching_rule without active rules cannot expose a Gate plan digest");
      }
      if (pass.length !== 0 || unknown.length !== 0 || (j.activeRuleCount > 0 && verdicts.length === 0)) {
        issues.push("no_matching_rule requires every rule verdict to be fail");
      }
      if (j.matchedRuleId !== null) issues.push("no_matching_rule must have matchedRuleId=null");
      break;
    case "unknown":
      if (j.activeRuleCount < 1) issues.push("unknown outcome requires at least one active rule");
      // One tentative pass alongside another rule's unknown is still retryable:
      // not final while another rule could also pass.
      if (pass.length === 1 && unknown.length === 0) issues.push("unknown outcome needs an unknown rule verdict");
      if (unknown.length === 0) issues.push("unknown outcome requires at least one unknown rule verdict");
      if (!finalizedExhausted && decision.error !== true) issues.push("unknown outcome must remain retryable (error=true)");
      if (!finalizedExhausted && decision.evidenceStatus !== "needs_verification") {
        issues.push("unknown outcome must have needs_verification evidence status");
      }
      if (j.matchedRuleId !== null) issues.push("unknown outcome must have matchedRuleId=null");
      break;
    case "rule_conflict":
      if (j.activeRuleCount < 2) issues.push("rule_conflict requires at least two active rules");
      if (pass.length < 2) issues.push("rule_conflict requires at least two passing rules");
      if (!finalizedExhausted && decision.error !== true) issues.push("rule_conflict outcome must remain retryable (error=true)");
      if (!finalizedExhausted && decision.evidenceStatus !== "needs_verification") {
        issues.push("rule_conflict must have needs_verification evidence status");
      }
      if (j.matchedRuleId !== null) issues.push("rule_conflict must have matchedRuleId=null");
      break;
    default:
      issues.push(`unknown judgment.status: ${String(j.status)}`);
  }
  return issues;
}

function trustedMetadataIssues(decision, j, trusted, kind) {
  const issues = [];
  if (!trusted) return issues;
  const compiledLabel =
    kind === "dispatch" ? "trusted compiled dispatch rulebook" : "trusted compiled rulebook";
  const compare = (label, actual, expected) => {
    if (actual !== expected) issues.push(`${label} does not match the ${compiledLabel}`);
  };
  if (kind === "content" || kind === "dispatch") {
    const classSchema = kind === "dispatch" ? trusted.dispatchSchema : trusted.schema;
    const classPlan = kind === "dispatch" ? trusted.dispatchPlan : trusted.plan;
    const classRulebook = kind === "dispatch" ? trusted.dispatchRulebook : trusted.rulebook;
    compare("judgment.rulebookDigest", j.rulebookDigest, classRulebook?.digest ?? trusted.dispatchRulebookDigest);
    compare("judgment.schemaDigest", j.schemaDigest, classSchema?.digest ?? trusted.dispatchSchemaDigest);
    compare("judgment.planDigest", j.planDigest, classPlan?.digest ?? trusted.dispatchPlanDigest ?? null);
  }
  if (kind === "content") {
    compare("decision.rulebookDigest", decision.rulebookDigest, trusted.rulebook.digest);
    compare("decision.schemaDigest", decision.schemaDigest, trusted.schema.digest);
    compare("decision.planDigest", decision.planDigest, trusted.plan?.digest ?? null);
    compare("decision.samplesPerJudge", decision.samplesPerJudge, trusted.sampleCount);
    compare("decision.engine", decision.judgmentEngine, trusted.engine);
    compare("decision.engineVersion", decision.judgmentEngineVersion, trusted.version);
    compare("decision.rulebookVersion", decision.judgmentRulebookVersion, trusted.rulebookVersion);
    compare("decision.ruleFingerprint", decision.ruleFingerprint, trusted.ruleFingerprint);
    compare("decision.model", decision.model, trusted.model);
    compare("decision.modelVersion", decision.modelVersion, trusted.modelVersion);
    if (j.status === "matched") {
      compare(
        "decision.categoryId",
        decision.categoryId,
        trusted.categoryByRuleId.get(j.matchedRuleId) ?? null,
      );
    }
  } else if (kind === "dispatch") {
    compare("decision.rulebookDigest", decision.rulebookDigest, trusted.dispatchRulebookDigest);
    compare("decision.schemaDigest", decision.schemaDigest, trusted.dispatchSchemaDigest);
    compare("decision.planDigest", decision.planDigest, trusted.dispatchPlanDigest ?? null);
    compare("decision.samplesPerJudge", decision.samplesPerJudge, trusted.sampleCount);
    compare("decision.engine", decision.judgmentEngine, trusted.engine);
    compare("decision.engineVersion", decision.judgmentEngineVersion, trusted.version);
    compare("decision.rulebookVersion", decision.judgmentRulebookVersion, trusted.rulebookVersion);
    compare("decision.ruleFingerprint", decision.ruleFingerprint, trusted.dispatchRuleFingerprint);
    compare("decision.model", decision.model, trusted.model);
    compare("decision.modelVersion", decision.modelVersion, trusted.modelVersion);
  } else {
    compare("decision.rulebookVersion", j.rulebookVersion, trusted.rulebookVersion);
    compare("decision.metaRulesDigest", j.metaRulesDigest, trusted.metaRulesDigest);
    compare("decision.model", decision.model, trusted.model);
    compare("decision.modelVersion", decision.modelVersion, trusted.modelVersion);
  }
  return issues;
}

function archiveEvidenceIssues(decision, record, expectedUrlHash) {
  const issues = [];
  const evidence = record.result?.case?.evidence;
  if (!evidence || !Array.isArray(evidence.parts)) return ["gateRecord evidence is missing"];
  if (expectedUrlHash !== undefined && record.result?.case?.id !== expectedUrlHash) {
    issues.push("gateRecord case id does not match decision.urlHash");
  }
  const byId = new Map(evidence.parts.map((part) => [part.id, part.content]));
  const observedSummary =
    decision.observedEvidence?.summarySource === "summary" &&
    typeof decision.summary === "string" &&
    decision.summary.trim()
      ? decision.summary
      : null;
  const expectedHost = (() => {
    try {
      return new URL(String(decision.url || "")).hostname || null;
    } catch {
      return null;
    }
  })();
  const expected = {
    title: String(decision.title || ""),
    summary: observedSummary,
    link: String(decision.url || ""),
    linkHost: expectedHost,
    pubDate: decision.pubDate ?? null,
    sourceName: decision.sourceName ?? null,
  };
  if (!sameValue([...byId.keys()].sort(), Object.keys(expected).sort())) {
    issues.push("gateRecord evidence parts do not match the public observation schema");
  }
  for (const [id, value] of Object.entries(expected)) {
    if (!byId.has(id) || !sameValue(byId.get(id), value)) {
      issues.push(`decision field shown to readers does not match archived evidence part: ${id}`);
    }
  }
  const recomputedObserved = buildObservedEvidence({
    title: decision.title,
    summary: decision.summary,
    summarySource: decision.observedEvidence?.summarySource,
    link: decision.url,
    pubDate: decision.pubDate,
    sourceName: decision.sourceName,
  });
  if (!sameValue(decision.observedEvidence, recomputedObserved)) {
    issues.push("decision.observedEvidence does not match the decision's observed fields");
  }
  return issues;
}

function archiveDispatchEvidenceIssues(decision, record) {
  const issues = [];
  const evidence = record.result?.case?.evidence;
  if (!evidence || !Array.isArray(evidence.parts)) return ["gateRecord evidence is missing"];
  if (String(record.result?.case?.id ?? "") !== String(decision.tweetId ?? "")) {
    issues.push("gateRecord case id does not match decision.tweetId");
  }
  const byId = new Map(evidence.parts.map((part) => [part.id, part.content]));
  const expected = {
    text: decision.text ?? null,
    authorId: decision.authorId ?? null,
    handle: decision.handle ?? null,
    role: decision.role ?? null,
    publishedAt: decision.publishedAt ?? null,
    url: decision.url ?? null,
  };
  if (!sameValue([...byId.keys()].sort(), Object.keys(expected).sort())) {
    issues.push("gateRecord evidence parts do not match the dispatch observation schema");
  }
  for (const [id, value] of Object.entries(expected)) {
    if (!byId.has(id) || !sameValue(byId.get(id), value)) {
      issues.push(`dispatch field shown to readers does not match archived evidence part: ${id}`);
    }
  }
  const recomputedObserved = buildDispatchObservedEvidence({
    tweetId: decision.tweetId,
    authorId: decision.authorId,
    handle: decision.handle,
    role: decision.role,
    publishedAt: decision.publishedAt,
    url: decision.url,
    text: decision.text,
    textMode: decision.textMode,
    links: decision.links,
  });
  if (!sameValue(decision.observedEvidence, recomputedObserved)) {
    issues.push("decision.observedEvidence does not match the dispatch's signed fields");
  }
  return issues;
}

/**
 * @param {object} decision public content-review JSON
 * @param {{trusted?: object}} options compiled rulebook/plan (recommended)
 * @returns {{kind: "legacy"|"compact"|"archived", issues: string[]}}
 */
export function verifyContentDecision(decision, { trusted = null } = {}) {
  if (!decision || typeof decision !== "object") {
    return { kind: "compact", issues: ["decision must be an object"] };
  }
  // Charter v1 records used another rulebook and category vocabulary. They
  // remain historical evidence in Git but are never rebound to Charter v2.
  if (isCharterV1Record(decision)) {
    return { kind: "legacy", issues: [] };
  }
  if (decision.evidenceClass !== undefined && decision.evidenceClass !== "record") {
    return {
      kind: "compact",
      issues: ["decision.evidenceClass must be record; dispatch decisions use verifyDispatchDecision"],
    };
  }
  const j = decision.judgment;
  if (!j) {
    if (decision.retryExhausted && decision.retryAttempts && decision.judgmentEngine) {
      const issues = [];
      if (decision.include !== false || decision.error === true) {
        issues.push("exhausted exception decision must be a final non-include");
      }
      if (
        decision.gateStatus !== "retry_exhausted" ||
        decision.retryExhausted.lastGateStatus !== "error" ||
        decision.retryAttempts.attempt !== decision.retryAttempts.maxAttempts
      ) {
        issues.push("exhausted exception metadata is inconsistent");
      }
      return { kind: "compact", issues };
    }
    if (decision.retryAttempts && decision.error === true && decision.judgmentEngine) {
      return { kind: "compact", issues: [] };
    }
    if (decision.judgmentEngine) {
      return { kind: "compact", issues: ["CanonProof decision is missing its compact judgment"] };
    }
    // Old governed record shape. Never counted as verified.
    return { kind: "legacy", issues: [] };
  }
  const issues = [];
  if (j.engine !== "@canon/proof") issues.push(`unexpected judgment.engine: ${String(j.engine)}`);
  if (j.version !== "0.4.0") issues.push(`unexpected judgment.version: ${String(j.version)}`);
  issues.push(...statusShapeIssues(decision));
  issues.push(...trustedMetadataIssues(decision, j, trusted, "content"));

  const record = decision.gateRecord;
  if (j.status === "matched" && !record) {
    issues.push("matched/include decision is missing its self-contained gateRecord archive");
  }
  if (!record && j.status !== "matched") {
    if (decision.matchedRuleId != null || decision.matchedRuleDigest != null) {
      issues.push("non-matching decision must not claim a matched rule");
    }
  }
  if (record) {
    try {
      const verified = verifyGateRecord(record);
      if (verified.length > 0) issues.push(...verified.map((issue) => `gateRecord: ${formatIssue(issue)}`));
    } catch (error) {
      issues.push(`gateRecord verification threw: ${String(error?.message || error)}`);
    }
    if (record.format !== "canonproof.gate-record" || record.formatVersion !== "1") {
      issues.push("gateRecord format/version is not canonproof.gate-record@1");
    }
    if (record.rule?.id !== decision.matchedRuleId || record.rule?.id !== j.matchedRuleId) {
      issues.push("gateRecord rule id does not match the decision's matched rule");
    }
    if (record.result?.verdict?.status !== "pass") issues.push("archived gateRecord verdict is not pass");
    if (record.digest !== j.matchedRecordDigest) issues.push("gateRecord digest does not match judgment.matchedRecordDigest");
    if (record.result?.ruleDigest !== j.matchedRuleDigest) issues.push("gateRecord rule digest does not match judgment.matchedRuleDigest");
    if (record.plan?.digest !== j.planDigest || record.result?.planDigest !== j.planDigest) {
      issues.push("gateRecord plan digest does not match judgment.planDigest");
    }
    if (record.plan?.schemaDigest !== j.schemaDigest || record.result?.schemaDigest !== j.schemaDigest) {
      issues.push("gateRecord schema digest does not match judgment.schemaDigest");
    }
    if (record.result?.case?.evidence?.digest !== j.evidenceDigest) {
      issues.push("gateRecord evidence digest does not match judgment.evidenceDigest");
    }
    if (decision.include !== true) issues.push("only included decisions may carry a passing gateRecord in this ledger");
    const matched = Array.isArray(j.verdicts) ? j.verdicts.find((v) => v?.ruleId === record.rule?.id) : null;
    if (!matched || matched.status !== "pass") {
      issues.push("archived rule is not the passing verdict in the compact judgment");
    } else {
      if (matched.ruleDigest !== record.result?.ruleDigest) issues.push("compact verdict ruleDigest disagrees with archive");
      if (matched.caseDigest !== record.result?.verdict?.caseDigest) issues.push("compact verdict caseDigest disagrees with archive");
      if (matched.evidenceDigest !== j.evidenceDigest) issues.push("compact verdict evidenceDigest disagrees with archive");
    }
    issues.push(...archiveEvidenceIssues(decision, record, decision.urlHash));
    if (trusted) {
      const expectedRule = trusted.rulebook.gates?.find((rule) => rule.id === record.rule?.id);
      if (!expectedRule) issues.push("archived rule id is not present in the trusted rulebook");
      else if (!sameValue(record.rule, expectedRule)) {
        issues.push("archived rule object does not equal the trusted compiled rule");
      }
    }
  }
  return { kind: record ? "archived" : "compact", issues };
}

/**
 * Verify a signed-dispatch decision. Dispatch archives bind the stored text
 * snapshot (full or permitted excerpt), signature metadata and dispatch
 * rulebook/plan/evidence digests, never a record category or record source.
 */
export function verifyDispatchDecision(decision, { trusted = null } = {}) {
  if (!decision || typeof decision !== "object") {
    return { kind: "compact", issues: ["decision must be an object"] };
  }
  if (decision.evidenceClass !== "dispatch") {
    return { kind: "compact", issues: ["dispatch decision must declare evidenceClass=dispatch"] };
  }
  const j = decision.judgment;
  if (!j) {
    const issues = [];
    if (
      decision.error !== true ||
      decision.include !== false ||
      decision.gateStatus !== "error" ||
      !decision.judgmentEngine
    ) {
      issues.push("dispatch decision without a judgment must be a compact adjudication error");
    }
    return { kind: "compact", issues };
  }
  const issues = [];
  if (j.engine !== "@canon/proof") issues.push(`unexpected judgment.engine: ${String(j.engine)}`);
  if (j.version !== "0.4.0") issues.push(`unexpected judgment.version: ${String(j.version)}`);
  if (j.evidenceClass !== "dispatch") issues.push("dispatch judgment must declare evidenceClass=dispatch");
  issues.push(...statusShapeIssues(decision, { evidenceClass: "dispatch" }));
  issues.push(...trustedMetadataIssues(decision, j, trusted, "dispatch"));

  const record = decision.gateRecord;
  if (j.status === "matched" && !record) {
    issues.push("matched/include dispatch decision is missing its self-contained gateRecord archive");
  }
  if (!record && j.status !== "matched") {
    if (decision.matchedRuleId != null || j.matchedRuleDigest != null) {
      issues.push("non-matching dispatch decision must not claim a matched rule");
    }
  }
  if (record) {
    try {
      const verified = verifyGateRecord(record);
      if (verified.length > 0) issues.push(...verified.map((issue) => `gateRecord: ${formatIssue(issue)}`));
    } catch (error) {
      issues.push(`gateRecord verification threw: ${String(error?.message || error)}`);
    }
    if (record.format !== "canonproof.gate-record" || record.formatVersion !== "1") {
      issues.push("gateRecord format/version is not canonproof.gate-record@1");
    }
    if (record.rule?.id !== decision.matchedRuleId || record.rule?.id !== j.matchedRuleId) {
      issues.push("gateRecord rule id does not match the dispatch decision's matched rule");
    }
    if (record.result?.verdict?.status !== "pass") issues.push("archived gateRecord verdict is not pass");
    if (record.digest !== j.matchedRecordDigest) issues.push("gateRecord digest does not match judgment.matchedRecordDigest");
    if (record.result?.ruleDigest !== j.matchedRuleDigest) issues.push("gateRecord rule digest does not match judgment.matchedRuleDigest");
    if (record.plan?.digest !== j.planDigest || record.result?.planDigest !== j.planDigest) {
      issues.push("gateRecord plan digest does not match judgment.planDigest");
    }
    if (record.plan?.schemaDigest !== j.schemaDigest || record.result?.schemaDigest !== j.schemaDigest) {
      issues.push("gateRecord schema digest does not match judgment.schemaDigest");
    }
    if (record.result?.case?.evidence?.digest !== j.evidenceDigest) {
      issues.push("gateRecord evidence digest does not match judgment.evidenceDigest");
    }
    if (decision.include !== true) issues.push("only included dispatches may carry a passing gateRecord");
    const matched = Array.isArray(j.verdicts) ? j.verdicts.find((v) => v?.ruleId === record.rule?.id) : null;
    if (!matched || matched.status !== "pass") {
      issues.push("archived rule is not the passing verdict in the dispatch judgment");
    } else {
      if (matched.ruleDigest !== record.result?.ruleDigest) issues.push("compact dispatch verdict ruleDigest disagrees with archive");
      if (matched.caseDigest !== record.result?.verdict?.caseDigest) issues.push("compact dispatch verdict caseDigest disagrees with archive");
      if (matched.evidenceDigest !== j.evidenceDigest) issues.push("compact dispatch verdict evidenceDigest disagrees with archive");
    }
    issues.push(...archiveDispatchEvidenceIssues(decision, record));
    if (trusted) {
      const expectedRule = trusted.dispatchRulebook?.gates?.find((rule) => rule.id === record.rule?.id);
      if (!expectedRule) issues.push("archived dispatch rule id is not present in the trusted dispatch rulebook");
      else if (!sameValue(record.rule, expectedRule)) {
        issues.push("archived dispatch rule object does not equal the trusted compiled dispatch rule");
      }
    }
  }
  return { kind: record ? "archived" : "compact", issues };
}

/** Verify a rule-proposal pre-review decision (final pass/reject archiving or compact retry). */
export function verifyGovernanceDecision(decision, { trusted = null } = {}) {
  if (!decision || typeof decision !== "object") {
    return { kind: "compact", issues: ["decision must be an object"] };
  }
  const j = decision.judgment;
  if (!j) return { kind: "legacy", issues: [] };
  const issues = [];
  if (j.engine !== "@canon/proof") issues.push(`unexpected judgment.engine: ${String(j.engine)}`);
  if (j.version !== "0.4.0") issues.push(`unexpected judgment.version: ${String(j.version)}`);
  issues.push(...trustedMetadataIssues(decision, j, trusted, "governance"));
  const summary = Array.isArray(j.verdicts) ? j.verdicts[0] : null;
  if (!summary) issues.push("judgment.verdicts is empty");
  if (!trusted && j.metaRulesDigest !== META_RULES_SOURCE_DIGEST) {
    issues.push("judgment.metaRulesDigest is not the pinned meta-rules digest");
  }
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
    if (verified.length > 0) issues.push(...verified.map((issue) => `gateRecord: ${formatIssue(issue)}`));
  } catch (error) {
    issues.push(`gateRecord verification threw: ${String(error?.message || error)}`);
  }
  if (record.format !== "canonproof.gate-record" || record.formatVersion !== "1") {
    issues.push("gateRecord format/version is not canonproof.gate-record@1");
  }
  if (record.rule?.id !== "meta-rules-pre-review") issues.push("gateRecord is not for the meta-rules-pre-review rule");
  if (record.result?.verdict?.status !== expectedGate) issues.push("gateRecord verdict does not match the pre-review decision");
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
  if (trusted) {
    if (!sameValue(record.rule, trusted.rule)) issues.push("archived governance rule does not equal the trusted compiled rule");
    const expectedMeta = trusted.metaRulesDigest;
    if (j.metaRulesDigest !== expectedMeta) issues.push("judgment meta-rules digest is not pinned");
    if (decision.proposalBody !== undefined && typeof decision.proposalBody === "string") {
      const bodyPart = record.result?.case?.evidence?.parts?.find((part) => part.id === "proposal_body");
      if (!bodyPart || bodyPart.content !== decision.proposalBody) issues.push("proposalBody field does not match archived proposal_body part");
    }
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
    const claimed = Array.isArray(decision.matchedMetaRules) ? [...decision.matchedMetaRules].sort() : [];
    if (failed.length === 0) issues.push("reject gateRecord has no concrete false meta-rule reading");
    if (JSON.stringify(claimed) !== JSON.stringify(failed)) {
      issues.push("decision.matchedMetaRules does not match the archived failed readings");
    }
  }
  return { kind: "archived", issues };
}

/** Dispatch a decision/attempt record to the appropriate canonical verifier. */
export function verifyDecisionRecord(decision, options = {}) {
  if (
    decision &&
    typeof decision === "object" &&
    Object.prototype.hasOwnProperty.call(decision, "issueNumber") &&
    typeof decision.verdict === "string"
  ) {
    return verifyGovernanceDecision(decision, options);
  }
  if (decision && decision.evidenceClass === "dispatch") {
    return verifyDispatchDecision(decision, options);
  }
  return verifyContentDecision(decision, options);
}
