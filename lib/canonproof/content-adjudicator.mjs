/**
 * Host-side adapter between AICanonFeed observations and CanonProof v0.4.
 *
 * Record and dispatch rules share validation, grounded readings, resolution,
 * Gate verdicts and archive creation. They compile into separate schemas with
 * disjoint evidence fields. Record rules decide the four record desks using
 * the declared public precedence; dispatch rules decide only the signed
 * dispatch block. A dispatch never receives a record desk verdict.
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
import { RECORD_PRIORITY, RECORD_PRECEDENCE_POLICY, isCategory } from "../constants.mjs";
import {
  buildObservedEvidence,
  buildDispatchObservedEvidence,
} from "../observations.mjs";
import { approvedNewsHostSet, loadApprovedMedia } from "../approved-media.mjs";
import {
  CONTENT_RULEBOOK_VERSION,
  compileContentRulebook,
} from "./content-rulebook.mjs";
import { normalizeOpenAIBaseUrl, resolveJudgeConfig } from "./config.mjs";

export { normalizeOpenAIBaseUrl };

export const CANONPROOF_VERSION = "0.4.0";
export const CONTENT_PROFILE_ID = "aicanonfeed-content-judge";
export const CONTENT_PROFILE_VERSION = "3";
/** Fixed base seed; CanonProof derives a distinct effective seed per sampleIndex. */
export const CONTENT_BASE_SEED = 17;
export { RECORD_PRECEDENCE_POLICY };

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

function classItems(activeItems, evidenceClass) {
  return activeItems.filter((item) => (item.evidenceClass ?? "record") === evidenceClass);
}

function compileClass({ items, evidenceClass, sampleCount, profile, promptDigest, config }) {
  const { schema, rulebook, categoryByRuleId } = compileContentRulebook({
    items,
    samplesPerJudge: sampleCount,
    evidenceClass,
  });
  const hasRules = rulebook.gates.length > 0;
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
  const ruleFingerprint = canonicalDigest({
    engine: "canonproof",
    evidenceClass,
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
    evidenceClass,
    schema,
    rulebook,
    plan,
    categoryByRuleId,
    ruleFingerprint,
    activeRuleIds: items.map((item) => item.id).sort(),
  };
}

/**
 * Compile active rules into separate record/dispatch schemas, Gate plans and
 * rulebooks. Invalid or missing executable gates throw here, before any call.
 */
export function compileContentJudgment({
  config,
  items,
  samplesPerJudge = config.samplesPerJudge,
  rulesDir,
}) {
  const activeItems = items ?? loadActiveRules(rulesDir ?? path.join(process.cwd(), "rules")).items;
  const sampleCount = samplesPerJudge ?? 1;
  const profile = makeProfile(config);
  const promptDigest = templatePromptDigest(GATE_TOKEN_PROMPT_ID, GATE_TOKEN_PROMPT_VERSION);
  const recordItems = classItems(activeItems, "record");
  const dispatchItems = classItems(activeItems, "dispatch");
  for (const item of activeItems) {
    const cls = item?.evidenceClass ?? "record";
    if (cls !== "record" && cls !== "dispatch") {
      throw new Error(`Rule ${item?.id}: unknown evidence class ${String(cls)}`);
    }
  }
  for (const item of recordItems) {
    if (!isCategory(item.category)) {
      throw new Error(`Rule ${item.id}: unknown record category ${String(item.category)}`);
    }
  }
  const record = compileClass({
    items: recordItems,
    evidenceClass: "record",
    sampleCount,
    profile,
    promptDigest,
    config,
  });
  const dispatch = compileClass({
    items: dispatchItems,
    evidenceClass: "dispatch",
    sampleCount,
    profile,
    promptDigest,
    config,
  });
  return {
    engine: "@canon/proof",
    version: CANONPROOF_VERSION,
    rulebookVersion: CONTENT_RULEBOOK_VERSION,
    model: config.model,
    modelVersion: config.modelVersion,
    activeItems,
    sampleCount,
    schema: record.schema,
    rulebook: record.rulebook,
    plan: record.plan,
    profile,
    categoryByRuleId: record.categoryByRuleId,
    ruleFingerprint: record.ruleFingerprint,
    promptDigest,
    activeRuleIds: record.activeRuleIds,
    dispatchSchema: dispatch.schema,
    dispatchRulebook: dispatch.rulebook,
    dispatchPlan: dispatch.plan,
    dispatchCategoryByRuleId: dispatch.categoryByRuleId,
    dispatchRuleFingerprint: dispatch.ruleFingerprint,
    dispatchActiveRuleIds: dispatch.activeRuleIds,
    dispatchSchemaDigest: dispatch.schema.digest,
    dispatchPlanDigest: dispatch.plan?.digest ?? null,
    dispatchRulebookDigest: dispatch.rulebook.digest,
  };
}

/**
 * Frozen EvidenceBundle for one observed RSS item. All parts are public feed
 * metadata. A title-only synthetic summary is observed absence (`null`).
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

/** Frozen EvidenceBundle for one dispatch, limited to the allowed text snapshot and signature fields. */
export function buildDispatchEvidence(post, observed = null) {
  const obs = observed ?? buildDispatchObservedEvidence(post);
  return createEvidenceBundle([
    { id: "text", kind: "text", content: obs.text || null },
    { id: "authorId", kind: "authorId", content: obs.authorId || null },
    { id: "handle", kind: "handle", content: obs.handle || null },
    { id: "role", kind: "role", content: obs.role || null },
    { id: "publishedAt", kind: "publishedAt", content: obs.publishedAt || null },
    { id: "url", kind: "url", content: obs.url || null },
  ]);
}

/** Deterministic host observation used by record rule predicates. */
export function buildContentExternalFacts(item, { approvedNewsHosts = [] } = {}) {
  let host = null;
  try {
    host = new URL(String(item.link || "")).hostname || null;
  } catch {
    host = null;
  }
  return {
    approved_news_source: {
      status: "observed",
      value: approvedNewsHostSet(approvedNewsHosts).length > 0 && isApprovedHost(host, approvedNewsHosts),
    },
  };
}

function isApprovedHost(host, approved) {
  const h = String(host || "").toLowerCase().replace(/\.$/, "");
  if (!h) return false;
  return approvedNewsHostSet(approved).some((domain) => h === domain || h.endsWith(`.${domain}`));
}

/** Deterministic host observations used by dispatch predicates. */
export function buildDispatchExternalFacts(post) {
  const referenced = Array.isArray(post.referencedTweets) ? post.referencedTweets : null;
  const topLevel =
    referenced !== null &&
    referenced.length === 0 &&
    Boolean(String(post.text || "").trim());
  return {
    dispatch_eligible_account: {
      status: "observed",
      value: post.accountEligible === true,
    },
    dispatch_top_level_original: {
      status: "observed",
      value: topLevel,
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

/**
 * Apply the declared outcome policy. An unknown reading always keeps the
 * candidate pending, even if one or more gates tentatively pass. When all
 * gates resolve and several pass, record desks use the public precedence
 * Research -> Releases -> Business -> Policy; every verdict stays in the audit.
 */
export function buildOutcome(runs, categoryByRuleId, { evidenceClass = "record" } = {}) {
  const passing = runs.filter((run) => run.result.verdict.status === "pass");
  const unknownRuns = runs.filter((run) => run.result.verdict.status === "unknown");
  const passingRuleIds = passing.map((run) => run.rule.id).sort();
  if (unknownRuns.length > 0) {
    return {
      status: "unknown",
      include: false,
      matched: null,
      categoryId: null,
      passingRuleIds,
      reason: `Gate unknown: ${unknownRuns.map((run) => `${run.rule.id} unknown (${unknownDetail(run)})`).join("; ")}${passing.length ? `; tentative pass under ${passingRuleIds.join(",")} is not final until all active rules resolve.` : "."}`,
    };
  }
  if (passing.length > 0) {
    const sorted = [...passing].sort((a, b) => {
      if (evidenceClass === "record") {
        const ca = categoryByRuleId.get(a.rule.id);
        const cb = categoryByRuleId.get(b.rule.id);
        const pa = RECORD_PRIORITY.indexOf(ca);
        const pb = RECORD_PRIORITY.indexOf(cb);
        if (pa !== pb) return (pa < 0 ? 999 : pa) - (pb < 0 ? 999 : pb);
      }
      return String(a.rule.id).localeCompare(String(b.rule.id));
    });
    const matched = sorted[0];
    const categoryId = categoryByRuleId.get(matched.rule.id) ?? null;
    const precedence =
      evidenceClass === "record"
        ? { policy: RECORD_PRECEDENCE_POLICY, order: [...RECORD_PRIORITY], passingRuleIds }
        : { policy: "dispatch-single-class-v1", passingRuleIds };
    return {
      status: "matched",
      include: true,
      matched,
      categoryId,
      passingRuleIds,
      precedence,
      reason:
        passing.length > 1
          ? `Rule ${matched.rule.id}@${matched.rule.version} selected by declared ${evidenceClass} precedence among passing rules ${passingRuleIds.join(", ")}.`
          : `Rule ${matched.rule.id}@${matched.rule.version} passed the CanonProof Gate.`,
    };
  }
  return {
    status: "no_matching_rule",
    include: false,
    matched: null,
    categoryId: null,
    passingRuleIds: [],
    reason: runs.length
      ? `No active rule passed: ${runs.map((run) => `${run.rule.id} fail`).join(", ")}.`
      : "No active content rules; no rule authorizes inclusion.",
  };
}

function compactJudgment({
  compiledClass,
  evidenceClass,
  evidenceDigest,
  outcome,
  runs,
  gateRecord,
}) {
  return {
    engine: "@canon/proof",
    version: CANONPROOF_VERSION,
    rulebookVersion: CONTENT_RULEBOOK_VERSION,
    evidenceClass,
    schemaDigest: compiledClass.schema.digest,
    planDigest: compiledClass.plan?.digest ?? null,
    rulebookDigest: compiledClass.rulebook.digest,
    evidenceDigest,
    status: outcome.status,
    activeRuleCount: runs.length,
    matchedRuleId: outcome.matched?.rule.id ?? null,
    matchedRuleDigest: outcome.matched?.result.ruleDigest ?? null,
    matchedRecordDigest: gateRecord?.digest ?? null,
    ...(outcome.passingRuleIds ? { passingRuleIds: outcome.passingRuleIds } : { passingRuleIds: [] }),
    ...(outcome.precedence ? { precedence: outcome.precedence } : {}),
    verdicts: runs.map((run) => compactVerdict(run, compiledClass.categoryByRuleId)),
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
  const hasAnyRules =
    compiled.rulebook.gates.length > 0 || compiled.dispatchRulebook.gates.length > 0;
  const basePort = !hasAnyRules
    ? null
    : (options.port ??
      createOpenAICompatibleAdapter({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        timeoutMs: config.timeoutMs,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      }));
  const approvedNewsHosts = options.approvedNewsHosts
    ? approvedNewsHostSet(options.approvedNewsHosts)
    : approvedNewsHostSet(loadApprovedMedia(options.root ?? process.cwd()));

  async function adjudicateRecord(item, observed = null) {
    const cls = {
      schema: compiled.schema,
      rulebook: compiled.rulebook,
      plan: compiled.plan,
      categoryByRuleId: compiled.categoryByRuleId,
    };
    const evidence = buildContentEvidence(item, observed);
    if (cls.rulebook.gates.length === 0) {
      const outcome = buildOutcome([], cls.categoryByRuleId, { evidenceClass: "record" });
      const judgment = compactJudgment({
        compiledClass: cls,
        evidenceClass: "record",
        evidenceDigest: evidence.digest,
        outcome,
        runs: [],
        gateRecord: null,
      });
      return {
        evidenceClass: "record",
        include: false,
        categoryId: null,
        matchedRuleId: null,
        passingRuleIds: [],
        reason: outcome.reason,
        evidenceStatus: "insufficient",
        evidenceCitations: [],
        error: false,
        gateStatus: "no_matching_rule",
        judgment,
        gateRecord: null,
      };
    }
    const facts = buildContentExternalFacts(item, { approvedNewsHosts });
    const port = createDeduplicatingPort(basePort);
    const runs = await Promise.all(
      cls.rulebook.gates.map(async (rule) => {
        const result = await runGate(rule, { id: item.urlHash, facts, evidence }, cls.plan, port);
        return { rule, result };
      }),
    );
    const outcome = buildOutcome(runs, cls.categoryByRuleId, { evidenceClass: "record" });
    let gateRecord = null;
    if (outcome.status === "matched" && outcome.matched) {
      gateRecord = createGateRecord(outcome.matched.rule, cls.plan, outcome.matched.result);
    }
    const evidenceCitations = collectCitations(
      outcome.matched ? outcome.matched.result.resolutions : runs.flatMap((run) => run.result.resolutions),
    );
    const retryable = outcome.status === "unknown";
    const judgment = compactJudgment({
      compiledClass: cls,
      evidenceClass: "record",
      evidenceDigest: evidence.digest,
      outcome,
      runs,
      gateRecord,
    });
    return {
      evidenceClass: "record",
      include: outcome.include,
      categoryId: outcome.categoryId,
      matchedRuleId: outcome.matched?.rule.id ?? null,
      passingRuleIds: outcome.passingRuleIds,
      precedence: outcome.precedence ?? null,
      reason: outcome.reason,
      evidenceStatus: outcome.status === "matched" ? "sufficient" : retryable ? "needs_verification" : "insufficient",
      evidenceCitations,
      error: retryable,
      gateStatus: outcome.status,
      judgment,
      gateRecord,
    };
  }

  async function adjudicateDispatch(post, observed = null) {
    const cls = {
      schema: compiled.dispatchSchema,
      rulebook: compiled.dispatchRulebook,
      plan: compiled.dispatchPlan,
      categoryByRuleId: compiled.dispatchCategoryByRuleId,
    };
    const evidence = buildDispatchEvidence(post, observed);
    if (cls.rulebook.gates.length === 0) {
      const outcome = buildOutcome([], cls.categoryByRuleId, { evidenceClass: "dispatch" });
      const judgment = compactJudgment({
        compiledClass: cls,
        evidenceClass: "dispatch",
        evidenceDigest: evidence.digest,
        outcome,
        runs: [],
        gateRecord: null,
      });
      return {
        evidenceClass: "dispatch",
        include: false,
        categoryId: null,
        matchedRuleId: null,
        passingRuleIds: [],
        reason: "No active dispatch rules; no rule authorizes inclusion.",
        evidenceStatus: "insufficient",
        evidenceCitations: [],
        error: false,
        gateStatus: "no_matching_rule",
        judgment,
        gateRecord: null,
      };
    }
    const facts = buildDispatchExternalFacts(post);
    const caseId = String(post.tweetId ?? post.id ?? "");
    const port = createDeduplicatingPort(basePort);
    const runs = await Promise.all(
      cls.rulebook.gates.map(async (rule) => {
        const result = await runGate(rule, { id: caseId, facts, evidence }, cls.plan, port);
        return { rule, result };
      }),
    );
    const outcome = buildOutcome(runs, cls.categoryByRuleId, { evidenceClass: "dispatch" });
    let gateRecord = null;
    if (outcome.status === "matched" && outcome.matched) {
      gateRecord = createGateRecord(outcome.matched.rule, cls.plan, outcome.matched.result);
    }
    const evidenceCitations = collectCitations(
      outcome.matched ? outcome.matched.result.resolutions : runs.flatMap((run) => run.result.resolutions),
    );
    const retryable = outcome.status === "unknown";
    const judgment = compactJudgment({
      compiledClass: cls,
      evidenceClass: "dispatch",
      evidenceDigest: evidence.digest,
      outcome,
      runs,
      gateRecord,
    });
    return {
      evidenceClass: "dispatch",
      include: outcome.include,
      categoryId: null,
      matchedRuleId: outcome.matched?.rule.id ?? null,
      passingRuleIds: outcome.passingRuleIds,
      precedence: outcome.precedence ?? null,
      reason: outcome.reason,
      evidenceStatus: outcome.status === "matched" ? "sufficient" : retryable ? "needs_verification" : "insufficient",
      evidenceCitations,
      error: retryable,
      gateStatus: outcome.status,
      judgment,
      gateRecord,
    };
  }

  return {
    engine: "@canon/proof",
    version: CANONPROOF_VERSION,
    rulebookVersion: CONTENT_RULEBOOK_VERSION,
    model: config.model,
    modelVersion: config.modelVersion,
    profile: compiled.profile,
    samplesPerJudge: compiled.sampleCount,
    schema: compiled.schema,
    plan: compiled.plan,
    rulebook: compiled.rulebook,
    schemaDigest: compiled.schema.digest,
    planDigest: compiled.plan?.digest ?? null,
    rulebookDigest: compiled.rulebook.digest,
    ruleFingerprint: compiled.ruleFingerprint,
    promptDigest: compiled.promptDigest,
    activeRuleIds: compiled.activeRuleIds,
    rules: compiled.rulebook.gates,
    dispatchSchema: compiled.dispatchSchema,
    dispatchPlan: compiled.dispatchPlan,
    dispatchRulebook: compiled.dispatchRulebook,
    dispatchSchemaDigest: compiled.dispatchSchemaDigest,
    dispatchPlanDigest: compiled.dispatchPlanDigest,
    dispatchRulebookDigest: compiled.dispatchRulebookDigest,
    dispatchRuleFingerprint: compiled.dispatchRuleFingerprint,
    dispatchActiveRuleIds: compiled.dispatchActiveRuleIds,
    dispatchRules: compiled.dispatchRulebook.gates,
    approvedNewsHosts: [...approvedNewsHosts],
    adjudicateRecord,
    adjudicateDispatch,
    /** Route by evidence class; plain record-shaped items remain records. */
    async adjudicate(item, observed = null) {
      return item?.evidenceClass === "dispatch"
        ? adjudicateDispatch(item, observed)
        : adjudicateRecord(item, observed);
    },
  };
}
