/**
 * Host-side adapter between AICanonFeed's RSS feed and CanonProof v0.4.
 *
 * The host observes public RSS metadata, compiles the active rule packages into
 * CanonProof rules, supplies one pinned boolean model profile and applies the
 * declared multi-rule publication policy. CanonProof performs validation,
 * grounded readings, resolution, Gate verdicts and archive creation.
 */
import path from "node:path";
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
import { loadActiveRules } from "../rules.mjs";
import { buildObservedEvidence, isRepoUrl } from "../observations.mjs";
import {
  CONTENT_RULEBOOK_VERSION,
  compileContentRulebook,
} from "./content-rulebook.mjs";
import { normalizeOpenAIBaseUrl, resolveJudgeConfig } from "./config.mjs";

export { normalizeOpenAIBaseUrl };

export const CANONPROOF_VERSION = "0.4.0";
export const CONTENT_PROFILE_ID = "aicanonfeed-content-judge";
export const CONTENT_PROFILE_VERSION = "2";
/** Fixed base seed; CanonProof derives a distinct effective seed per sampleIndex. */
export const CONTENT_BASE_SEED = 17;

export function resolveContentJudgeConfig(env = process.env, { requireTransport = true, requireModel = true } = {}) {
  return resolveJudgeConfig(env, { requireTransport, requireModel });
}

function makeProfile(config) {
  return {
    id: CONTENT_PROFILE_ID,
    version: CONTENT_PROFILE_VERSION,
    kind: "model",
    model: config.model,
    modelVersion: config.modelVersion,
    promptId: GATE_TOKEN_PROMPT_ID,
    promptDigest: templatePromptDigest(GATE_TOKEN_PROMPT_ID, GATE_TOKEN_PROMPT_VERSION),
    params: { temperature: 0, seed: CONTENT_BASE_SEED },
    outputSchema: gateTokenOutputSchemaRef({ type: "boolean" }),
    parser: GATE_TOKEN_PARSER_REF,
  };
}

/**
 * Cache responses by canonical request digest for one item's concurrent Gate runs.
 * Rules that share a token/evidence/profile/sample consume one paid attempt.
 */
export function createDeduplicatingPort(port) {
  const pending = new Map();
  return {
    async read(request) {
      const key = canonicalDigest(request);
      let promise = pending.get(key);
      if (!promise) {
        promise = Promise.resolve().then(() => port.read(request));
        pending.set(key, promise);
      }
      return promise;
    },
  };
}

/**
 * Compile active rules into schema, Gate plan and rulebook. Invalid or missing
 * executable gates throw here, before any provider request.
 */
export function compileContentJudgment({
  config,
  items,
  samplesPerJudge = config.samplesPerJudge,
  rulesDir,
}) {
  const activeItems = items ?? loadActiveRules(rulesDir ?? path.join(process.cwd(), "rules")).items;
  const sampleCount = samplesPerJudge ?? 1;
  const { schema, rulebook, categoryByRuleId } = compileContentRulebook({
    items: activeItems,
    samplesPerJudge: sampleCount,
  });
  const profile = makeProfile(config);
  const hasRules = rulebook.gates.length > 0;
  // Total repeal is a valid state. With no rules there is nothing to execute
  // and no plan to construct; the host final-rejects with activeRuleCount=0.
  const plan = hasRules
    ? defineGatePlan(
        schema,
        Object.fromEntries(
          Object.entries(schema.tokens)
            .filter(([, token]) => token.source === "llm")
            .map(([id]) => [id, [profile]]),
        ),
      )
    : null;
  const promptDigest = templatePromptDigest(GATE_TOKEN_PROMPT_ID, GATE_TOKEN_PROMPT_VERSION);
  const ruleFingerprint = canonicalDigest({
    engine: "canonproof",
    version: CANONPROOF_VERSION,
    rulebookVersion: CONTENT_RULEBOOK_VERSION,
    model: config.model,
    modelVersion: config.modelVersion,
    schemaDigest: schema.digest,
    planDigest: plan?.digest ?? null,
    rulebookDigest: rulebook.digest,
    promptDigest,
  }).slice("sha256:".length, "sha256:".length + 12);
  return {
    engine: "@canon/proof",
    version: CANONPROOF_VERSION,
    rulebookVersion: CONTENT_RULEBOOK_VERSION,
    model: config.model,
    modelVersion: config.modelVersion,
    activeItems,
    sampleCount,
    schema,
    rulebook,
    plan,
    profile,
    categoryByRuleId,
    ruleFingerprint,
    promptDigest,
    activeRuleIds: activeItems.map((item) => item.id).sort(),
  };
}

/**
 * Frozen EvidenceBundle for one observed RSS item. All parts are public feed
 * metadata. A title-only synthetic summary is observed absence (`null`), not a
 * real summary. No article body, inferred claims, or page fetches are used.
 */
export function buildContentEvidence(item, observed = null) {
  const obs = observed ?? buildObservedEvidence(item);
  return createEvidenceBundle([
    { id: "title", kind: "title", content: String(item.title || "") },
    {
      id: "summary",
      kind: "summary",
      content:
        item.summarySource === "summary" && typeof item.summary === "string" && item.summary.trim()
          ? item.summary
          : null,
    },
    { id: "link", kind: "link", content: String(item.link || "") },
    { id: "linkHost", kind: "linkHost", content: obs.linkHost ?? null },
    { id: "pubDate", kind: "pubDate", content: item.pubDate ?? null },
    { id: "sourceName", kind: "sourceName", content: item.sourceName ?? obs.sourceName ?? null },
  ]);
}

/** Deterministic host observation used by rule predicates. */
export function buildContentExternalFacts(item) {
  return {
    repo_link: {
      status: "observed",
      value: isRepoUrl(item.link),
    },
  };
}

function collectCitations(resolutions) {
  const found = new Set();
  for (const resolution of resolutions ?? []) {
    for (const attempt of resolution.attempts ?? []) {
      if (attempt.valid !== true) continue;
      for (const ref of attempt.evidence ?? []) found.add(ref.partId);
    }
  }
  return [...found];
}

function compactResolution(resolution) {
  const failures = {};
  for (const attempt of resolution.attempts ?? []) {
    if (attempt.valid === false) failures[attempt.failure] = (failures[attempt.failure] ?? 0) + 1;
  }
  return {
    tokenId: resolution.tokenId,
    status: resolution.status,
    ...(resolution.value !== undefined ? { value: resolution.value } : {}),
    ...(resolution.reason !== undefined ? { reason: resolution.reason } : {}),
    concreteReadings: resolution.summary.concreteReadings,
    abstentions: resolution.summary.abstentions,
    invalidAttempts: resolution.summary.invalidAttempts,
    ...(Object.keys(failures).length > 0 ? { failures } : {}),
  };
}

function compactVerdict(run, categoryByRuleId) {
  const verdict = run.result.verdict;
  return {
    ruleId: run.rule.id,
    ruleVersion: run.rule.version,
    categoryId: categoryByRuleId.get(run.rule.id) ?? null,
    status: verdict.status,
    ruleDigest: verdict.ruleDigest,
    caseDigest: verdict.caseDigest,
    ...(verdict.evidenceDigest ? { evidenceDigest: verdict.evidenceDigest } : {}),
    missing: [...verdict.missing],
    unresolved: [...verdict.unresolved],
    resolutions: run.result.resolutions.map(compactResolution),
  };
}

function unknownDetail(run) {
  const unresolved = run.result.resolutions.filter((resolution) => resolution.status === "unresolved");
  const reasons = [...new Set(unresolved.map((resolution) => resolution.reason || "unresolved"))];
  const bits = [];
  if (run.result.verdict.missing.length) bits.push(`missing/unresolved required: ${run.result.verdict.missing.join(",")}`);
  if (reasons.length) bits.push(`reasons: ${reasons.join(",")}`);
  return bits.join("; ") || "insufficient readings";
}

function buildOutcome(runs, categoryByRuleId) {
  const passing = runs.filter((run) => run.result.verdict.status === "pass");
  const unknownRuns = runs.filter((run) => run.result.verdict.status === "unknown");
  // A pass is not final while another active rule could also pass. Otherwise
  // an unrelated abstention would turn a real legislative conflict into an
  // include depending on model randomness. Within the passing rule itself,
  // optional-branch abstentions that do not change its resolved verdict are fine.
  if (passing.length === 1 && unknownRuns.length === 0) {
    const matched = passing[0];
    return {
      status: "matched",
      include: true,
      matched,
      categoryId: categoryByRuleId.get(matched.rule.id) ?? null,
      reason: `Rule ${matched.rule.id}@${matched.rule.version} passed the CanonProof Gate.`,
    };
  }
  if (passing.length > 1) {
    return {
      status: "rule_conflict",
      include: false,
      matched: null,
      categoryId: null,
      reason: `Rule conflict: active rules ${passing.map((run) => run.rule.id).sort().join(" and ")} all passed; no host precedence is declared.`,
    };
  }
  if (unknownRuns.length > 0) {
    return {
      status: "unknown",
      include: false,
      matched: null,
      categoryId: null,
      reason: `Gate unknown: ${unknownRuns.map((run) => `${run.rule.id} unknown (${unknownDetail(run)})`).join("; ")}${passing.length ? `; tentative pass under ${passing.map((run) => run.rule.id).join(",")} is not final until all active rules resolve.` : "."}`,
    };
  }
  return {
    status: "no_matching_rule",
    include: false,
    matched: null,
    categoryId: null,
    reason: runs.length
      ? `No active rule passed: ${runs.map((run) => `${run.rule.id} fail`).join(", ")}.`
      : "No active content rules; no rule authorizes inclusion.",
  };
}

/** Create a reusable content adjudicator. Definitions validate eagerly; network runs lazily. */
export function createContentAdjudicator(options = {}) {
  const env = options.env ?? process.env;
  const hasInjectedPort = options.port !== undefined;
  const activeItems =
    options.items ?? loadActiveRules(options.rulesDir ?? path.join(process.cwd(), "rules")).items;
  const noRules = activeItems.length === 0;
  const resolved = resolveContentJudgeConfig(env, {
    requireTransport: !hasInjectedPort && !noRules,
    requireModel: !noRules,
  });
  const config = {
    ...resolved,
    ...(noRules && !resolved.model ? { model: "unused-no-active-rules", modelVersion: "unused-no-active-rules" } : {}),
    ...(options.model ? { model: options.model } : {}),
    ...(options.modelVersion ? { modelVersion: options.modelVersion } : {}),
  };
  const samplesPerJudge = options.samplesPerJudge ?? config.samplesPerJudge;
  const compiled = compileContentJudgment({
    config,
    samplesPerJudge,
    items: activeItems,
    rulesDir: options.rulesDir,
  });
  const basePort =
    compiled.rulebook.gates.length === 0
      ? null
      : (options.port ??
        createOpenAICompatibleAdapter({
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          timeoutMs: config.timeoutMs,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        }));

  return {
    engine: "@canon/proof",
    version: CANONPROOF_VERSION,
    rulebookVersion: CONTENT_RULEBOOK_VERSION,
    model: config.model,
    modelVersion: config.modelVersion,
    profile: compiled.profile,
    samplesPerJudge: compiled.sampleCount,
    schemaDigest: compiled.schema.digest,
    planDigest: compiled.plan?.digest ?? null,
    rulebookDigest: compiled.rulebook.digest,
    ruleFingerprint: compiled.ruleFingerprint,
    promptDigest: compiled.promptDigest,
    activeRuleIds: compiled.activeRuleIds,
    rules: compiled.rulebook.gates,
    schema: compiled.schema,
    plan: compiled.plan,
    rulebook: compiled.rulebook,

    /**
     * Run every active rule, then apply the declared host outcome policy:
     * one pass includes; all fail is a final non-include; any unknown or
     * multiple passes is retryable and never marks the URL as seen.
     */
    async adjudicate(item, observed = null) {
      const evidence = buildContentEvidence(item, observed);
      if (compiled.rulebook.gates.length === 0) {
        return {
          include: false,
          categoryId: null,
          matchedRuleId: null,
          reason: "No active content rules; no rule authorizes inclusion.",
          evidenceStatus: "insufficient",
          evidenceCitations: [],
          error: false,
          gateStatus: "no_matching_rule",
          judgment: {
            engine: "@canon/proof",
            version: CANONPROOF_VERSION,
            rulebookVersion: CONTENT_RULEBOOK_VERSION,
            schemaDigest: compiled.schema.digest,
            planDigest: null,
            rulebookDigest: compiled.rulebook.digest,
            evidenceDigest: evidence.digest,
            status: "no_matching_rule",
            activeRuleCount: 0,
            matchedRuleId: null,
            matchedRuleDigest: null,
            matchedRecordDigest: null,
            verdicts: [],
          },
          gateRecord: null,
        };
      }
      const facts = buildContentExternalFacts(item);
      const port = createDeduplicatingPort(basePort);
      const runs = await Promise.all(
        compiled.rulebook.gates.map(async (rule) => {
          const result = await runGate(rule, { id: item.urlHash, facts, evidence }, compiled.plan, port);
          return { rule, result };
        }),
      );
      const outcome = buildOutcome(runs, compiled.categoryByRuleId);
      let gateRecord = null;
      if (outcome.status === "matched" && outcome.matched) {
        gateRecord = createGateRecord(outcome.matched.rule, compiled.plan, outcome.matched.result);
      }
      const evidenceCitations = collectCitations(
        outcome.matched
          ? outcome.matched.result.resolutions
          : runs.flatMap((run) => run.result.resolutions),
      );
      const retryable = outcome.status === "unknown" || outcome.status === "rule_conflict";
      return {
        include: outcome.include,
        categoryId: outcome.categoryId,
        matchedRuleId: outcome.matched?.rule.id ?? null,
        reason: outcome.reason,
        evidenceStatus: outcome.status === "matched" ? "sufficient" : retryable ? "needs_verification" : "insufficient",
        evidenceCitations,
        error: retryable,
        gateStatus: outcome.status,
        judgment: {
          engine: "@canon/proof",
          version: CANONPROOF_VERSION,
          rulebookVersion: CONTENT_RULEBOOK_VERSION,
          schemaDigest: compiled.schema.digest,
          planDigest: compiled.plan.digest,
          rulebookDigest: compiled.rulebook.digest,
          evidenceDigest: evidence.digest,
          status: outcome.status,
          activeRuleCount: runs.length,
          matchedRuleId: outcome.matched?.rule.id ?? null,
          matchedRuleDigest: outcome.matched?.result.ruleDigest ?? null,
          matchedRecordDigest: gateRecord?.digest ?? null,
          verdicts: runs.map((run) => compactVerdict(run, compiled.categoryByRuleId)),
        },
        gateRecord,
      };
    },
  };
}
