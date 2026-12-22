/** Host adapter applying CanonProof v0.4 Gate adjudication to rule-proposal pre-review. */
import {
  GATE_TOKEN_PARSER_REF,
  GATE_TOKEN_PROMPT_ID,
  GATE_TOKEN_PROMPT_VERSION,
  canonicalDigest,
  createEvidenceBundle,
  createGateRecord,
  createOpenAICompatibleAdapter,
  defineGatePlan,
  gateTokenOutputSchemaRef,
  runGate,
  templatePromptDigest,
} from "@canon/proof";
import { resolveJudgeConfig } from "./config.mjs";
import {
  GOVERNANCE_RULEBOOK_VERSION,
  GOVERNANCE_RULE_ID,
  GOVERNANCE_RULE_VERSION,
  META_RULES_SOURCE_DIGEST,
  META_RULE_TOKENS,
  compileGovernanceRulebook,
  metaRuleForToken,
} from "./governance-rulebook.mjs";

export const GOVERNANCE_CANONPROOF_VERSION = "0.4.0";
export const GOVERNANCE_PROFILE_ID = "aicanonfeed-governance-judge";
export const GOVERNANCE_PROFILE_VERSION = "1";
export const GOVERNANCE_BASE_SEED = 29;
/** Weekly, low-volume pre-review defaults to three independent readings. */
export const GOVERNANCE_DEFAULT_SAMPLES = 3;

function governanceProfile(config) {
  return {
    id: GOVERNANCE_PROFILE_ID,
    version: GOVERNANCE_PROFILE_VERSION,
    kind: "model",
    model: config.model,
    modelVersion: config.modelVersion,
    promptId: GATE_TOKEN_PROMPT_ID,
    promptDigest: templatePromptDigest(GATE_TOKEN_PROMPT_ID, GATE_TOKEN_PROMPT_VERSION),
    params: { temperature: 0, seed: GOVERNANCE_BASE_SEED },
    outputSchema: gateTokenOutputSchemaRef({ type: "boolean" }),
    parser: GATE_TOKEN_PARSER_REF,
  };
}

export function buildGovernanceEvidence(metaRules, proposalBody) {
  return createEvidenceBundle([
    { id: "meta_rules", kind: "meta_rules", content: metaRules },
    { id: "proposal_body", kind: "proposal_body", content: String(proposalBody ?? "") },
  ]);
}

/**
 * @param {object} options
 * @param {string} options.metaRules exact lib/meta-rules.md contents at pre-review time
 * @param {object} [options.env]
 * @param {object} [options.port] scripted JudgePort for tests/injection
 */
export function createGovernanceAdjudicator(options = {}) {
  const env = options.env ?? process.env;
  const hasInjectedPort = options.port !== undefined;
  const config = {
    ...resolveJudgeConfig(env, { requireTransport: !hasInjectedPort }),
    ...(options.model ? { model: options.model } : {}),
    ...(options.modelVersion ? { modelVersion: options.modelVersion } : {}),
  };
  const envHasSamples =
    env.CANONPROOF_SAMPLES !== undefined && String(env.CANONPROOF_SAMPLES).trim() !== "";
  const samplesPerJudge =
    options.samplesPerJudge ??
    (envHasSamples ? config.samplesPerJudge : GOVERNANCE_DEFAULT_SAMPLES);
  const metaRules = String(options.metaRules ?? "");
  const { schema, rulebook } = compileGovernanceRulebook({ metaRules, samplesPerJudge });
  const profile = governanceProfile(config);
  const instruments = Object.fromEntries(
    Object.entries(schema.tokens)
      .filter(([, token]) => token.source === "llm")
      .map(([id]) => [id, [profile]]),
  );
  const plan = defineGatePlan(schema, instruments);
  const rule = rulebook.gates.find((candidate) => candidate.id === GOVERNANCE_RULE_ID);
  const promptDigest = templatePromptDigest(GATE_TOKEN_PROMPT_ID, GATE_TOKEN_PROMPT_VERSION);
  const ruleFingerprint = canonicalDigest({
    engine: "canonproof",
    version: GOVERNANCE_CANONPROOF_VERSION,
    rulebookVersion: GOVERNANCE_RULEBOOK_VERSION,
    model: config.model,
    modelVersion: config.modelVersion,
    schemaDigest: schema.digest,
    planDigest: plan.digest,
    rulebookDigest: rulebook.digest,
    promptDigest,
  }).slice("sha256:".length, "sha256:".length + 12);
  const port =
    options.port ??
    createOpenAICompatibleAdapter({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      timeoutMs: config.timeoutMs,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  return {
    engine: "@canon/proof",
    version: GOVERNANCE_CANONPROOF_VERSION,
    rulebookVersion: GOVERNANCE_RULEBOOK_VERSION,
    model: config.model,
    modelVersion: config.modelVersion,
    samplesPerJudge,
    profile,
    plan,
    schema,
    rulebook,
    rule,
    ruleFingerprint,
    promptDigest,
    schemaDigest: schema.digest,
    planDigest: plan.digest,
    rulebookDigest: rulebook.digest,
    metaRulesDigest: META_RULES_SOURCE_DIGEST,

    /**
     * Deterministic host policy:
     * - all seven readings true → pass;
     * - all resolved and one or more concrete false → reject (only if every
     *   required reading resolved; CanonProof returns unknown first otherwise);
     * - unresolved/abstained/drifted readings → error/retry, never a permanent reject.
     */
    async evaluateProposal({ issueNumber, body }) {
      const evidence = buildGovernanceEvidence(metaRules, body);
      // Governance pre-review has no external observed facts beyond shape/quota
      // gates already enforced by the host before reaching this Gate.
      const result = await runGate(
        rule,
        { id: `issue-${issueNumber}`, facts: {}, evidence },
        plan,
        port,
      );
      const gateStatus = result.verdict.status;
      const verdicts = [
        {
          ruleId: rule.id,
          ruleVersion: rule.version,
          categoryId: null,
          status: gateStatus,
          ruleDigest: result.verdict.ruleDigest,
          caseDigest: result.verdict.caseDigest,
          evidenceDigest: evidence.digest,
          missing: [...result.verdict.missing],
          unresolved: [...result.verdict.unresolved],
          resolutions: result.resolutions.map((resolution) => ({
            tokenId: resolution.tokenId,
            metaRule: metaRuleForToken(resolution.tokenId)?.metaRule ?? null,
            status: resolution.status,
            ...(resolution.value !== undefined ? { value: resolution.value } : {}),
            ...(resolution.reason !== undefined ? { reason: resolution.reason } : {}),
            concreteReadings: resolution.summary.concreteReadings,
            abstentions: resolution.summary.abstentions,
            invalidAttempts: resolution.summary.invalidAttempts,
          })),
        },
      ];
      const failedTokens = result.resolutions
        .filter((resolution) => resolution.status === "resolved" && resolution.value === false)
        .map((resolution) => metaRuleForToken(resolution.tokenId))
        .filter(Boolean)
        .sort((a, b) => a.metaRule.localeCompare(b.metaRule));
      const failedMetaRules = failedTokens.map((entry) => entry.metaRule);
      let status;
      let reason;
      if (gateStatus === "pass") {
        status = "pass";
        reason = "All hard meta-rules M1–M7 are satisfied by the CanonProof Gate readings.";
      } else if (gateStatus === "fail") {
        status = "reject";
        reason = `Meta-rule review failed: ${failedTokens
          .map((entry) => `${entry.metaRule} (${entry.name})`)
          .join(", ")}.`;
      } else {
        status = "error";
        const unresolved = result.resolutions
          .filter((resolution) => resolution.status === "unresolved")
          .map((resolution) => {
            const entry = metaRuleForToken(resolution.tokenId);
            return `${entry?.metaRule ?? resolution.tokenId}:${resolution.reason ?? "unresolved"}`;
          });
        reason = `CanonProof Gate unknown; no pre-review verdict frozen (${unresolved.join(", ") || "insufficient readings"}).`.slice(
          0,
          400,
        );
      }
      const gateRecord =
        status === "pass" || status === "reject" ? createGateRecord(rule, plan, result) : null;
      const judgment = {
        engine: "@canon/proof",
        version: GOVERNANCE_CANONPROOF_VERSION,
        rulebookVersion: GOVERNANCE_RULEBOOK_VERSION,
        schemaDigest: schema.digest,
        planDigest: plan.digest,
        rulebookDigest: rulebook.digest,
        metaRulesDigest: META_RULES_SOURCE_DIGEST,
        evidenceDigest: evidence.digest,
        status: gateStatus === "pass" ? "matched" : gateStatus === "fail" ? "no_matching_rule" : "unknown",
        matchedRuleId: gateStatus === "pass" ? rule.id : null,
        matchedRuleDigest: gateStatus === "pass" ? result.ruleDigest : null,
        recordDigest: gateRecord?.digest ?? null,
        verdicts,
      };
      return {
        status,
        verdict: gateStatus === "error" ? "error" : status,
        reason,
        matchedMetaRules: status === "reject" ? failedMetaRules : [],
        judgment,
        gateRecord,
        ruleVersion: GOVERNANCE_RULE_VERSION,
        samplesPerJudge,
        ruleFingerprint,
        model: config.model,
        modelVersion: config.modelVersion,
        evidenceCitations: [
          ...new Set(
            result.resolutions.flatMap((resolution) =>
              resolution.attempts.flatMap((attempt) =>
                attempt.valid === true ? attempt.evidence.map((ref) => ref.partId) : [],
              ),
            ),
          ),
        ],
      };
    },
  };
}

export { META_RULE_TOKENS };
