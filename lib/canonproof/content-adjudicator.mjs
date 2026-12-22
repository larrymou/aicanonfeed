/**
 * Host-side adapter between AICanonFeed and CanonProof v0.4.
 *
 * CanonProof receives rules, typed facts/evidence and a JudgePort, then returns
 * grounded readings, deterministic verdicts and verifiable records. This host
 * adapter only observes RSS/page facts, supplies a pinned model profile, applies
 * the declared multi-rule/default-action policy, and formats ledger fields.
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
import { buildObservedEvidence, isRepoUrl } from "../evidence.mjs";
import { compileContentRulebook, CONTENT_RULEBOOK_VERSION } from "./content-rulebook.mjs";
import { normalizeOpenAIBaseUrl, resolveJudgeConfig } from "./config.mjs";

export { normalizeOpenAIBaseUrl };

export const CANONPROOF_VERSION = "0.4.0";
export const CONTENT_PROFILE_ID = "aicanonfeed-content-judge";
export const CONTENT_PROFILE_VERSION = "1";
/** Fixed base seed; CanonProof derives a distinct effective seed per sampleIndex. */
export const CONTENT_BASE_SEED = 17;

export function resolveContentJudgeConfig(env = process.env, { requireTransport = true } = {}) {
  return resolveJudgeConfig(env, { requireTransport });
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
    // All content readings are boolean. An enum token would need its own pinned
    // profile/outputSchemaRef here; defineGatePlan would reject a mismatched pin.
    outputSchema: gateTokenOutputSchemaRef({ type: "boolean" }),
    parser: GATE_TOKEN_PARSER_REF,
  };
}

/**
 * Cache responses by canonical request digest for one item's concurrent Gate runs.
 * Rules that share a token/evidence/profile/sample then consume the same attempt
 * instead of making duplicate paid calls. Failures are shared too, not retried
 * silently under another rule.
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
 * Build the frozen CanonProof schema, Gate plan and rulebook from the active
 * rules. Any uncompiled or text-drifted active rule throws here (fail closed).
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
  // Total repeal is a legitimate governance outcome. With zero active rules
  // there is nothing to run through a Gate plan (and CanonProof correctly
  // rejects a plan with unbound instruments); the host final-rejects every item
  // under no_matching_rule without calling a model.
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

function parsePublicationDate(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * Build the frozen EvidenceBundle from RSS fields and optionally observed page
 * facts. Null means "observed absent" only where the observer actually checked:
 * - summary is null when the pipeline only produced its title fallback;
 * - linked_page_author is null when the fetched HTML exposed no author meta;
 * - linked_page_* parts are omitted when no page fetch succeeded, so tokens that
 *   require them cannot manufacture a reading from unobserved facts.
 */
export function buildContentEvidence(item, observed = null, pageFacts = null) {
  const obs = observed ?? buildObservedEvidence(item, pageFacts);
  const parts = [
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
  ];
  if (pageFacts?.ok) {
    parts.push({
      id: "linked_page_owner_domain",
      kind: "linked_page_owner_domain",
      content: pageFacts.ownerDomain ?? obs.linked_page_owner_domain ?? null,
    });
    parts.push({
      id: "linked_page_author",
      kind: "linked_page_author",
      content: pageFacts.author ?? null,
    });
  } else {
    // Allow tests/other observers to supply already-observed page facts.
    if (obs.linked_page_owner_domain) {
      parts.push({
        id: "linked_page_owner_domain",
        kind: "linked_page_owner_domain",
        content: obs.linked_page_owner_domain,
      });
    }
    if (obs.linked_page_author) {
      parts.push({
        id: "linked_page_author",
        kind: "linked_page_author",
        content: obs.linked_page_author,
      });
    }
  }
  return createEvidenceBundle(parts);
}

/** The only external facts this host asserts. Both are deterministic observations. */
export function buildContentExternalFacts(item) {
  return {
    has_publication_date: {
      status: "observed",
      value: parsePublicationDate(item.pubDate) !== null,
    },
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
    if (attempt.valid === false) {
      failures[attempt.failure] = (failures[attempt.failure] ?? 0) + 1;
    }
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
  const unresolved = run.result.resolutions.filter((r) => r.status === "unresolved");
  const reasons = [...new Set(unresolved.map((r) => r.reason || "unresolved"))];
  const missing = run.result.verdict.missing;
  const bits = [];
  if (missing.length) bits.push(`missing/unresolved required: ${missing.join(",")}`);
  if (reasons.length) bits.push(`reasons: ${reasons.join(",")}`);
  return bits.join("; ") || "insufficient readings";
}

function buildOutcome(runs, categoryByRuleId) {
  const passing = runs.filter((run) => run.result.verdict.status === "pass");
  const unknownRuns = runs.filter((run) => run.result.verdict.status === "unknown");

  if (passing.length === 1) {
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
    const ids = passing.map((run) => run.rule.id).sort();
    return {
      status: "rule_conflict",
      include: false,
      matched: null,
      categoryId: null,
      reason: `Rule conflict: active rules ${ids.join(" and ")} all passed; no host precedence is declared.`,
    };
  }
  if (unknownRuns.length > 0) {
    const detail = unknownRuns
      .map((run) => `${run.rule.id} unknown (${unknownDetail(run)})`)
      .join("; ");
    return {
      status: "unknown",
      include: false,
      matched: null,
      categoryId: null,
      reason: `Gate unknown: ${detail}.`,
    };
  }
  return {
    status: "no_matching_rule",
    include: false,
    matched: null,
    categoryId: null,
    reason: `No active rule passed: ${runs.map((run) => `${run.rule.id} fail`).join(", ")}.`,
  };
}

/**
 * Create a reusable content adjudicator. Pure definitions are validated eagerly;
 * network calls happen only when adjudicate() is invoked.
 */
export function createContentAdjudicator(options = {}) {
  const env = options.env ?? process.env;
  const hasInjectedPort = options.port !== undefined;
  const activeItems =
    options.items ??
    loadActiveRules(options.rulesDir ?? path.join(process.cwd(), "rules")).items;
  const config = {
    ...resolveContentJudgeConfig(env, {
      // With no active rule there is no Gate plan to execute and no request is
      // made; LLM_MODEL is still required for the pinned identity summary.
      requireTransport: !hasInjectedPort && activeItems.length > 0,
    }),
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
  const referencedTokenIds = new Set(
    compiled.rulebook.gates.flatMap((rule) => [...rule.requires, ...rule.optional]),
  );
  const needsPageFacts = [...referencedTokenIds].some((tokenId) => {
    const token = compiled.schema.tokens[tokenId];
    return (
      token?.source === "llm" &&
      token.evidence.some(
        (kind) => kind === "linked_page_author" || kind === "linked_page_owner_domain",
      )
    );
  });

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
    needsPageFacts,
    rules: compiled.rulebook.gates,
    schema: compiled.schema,
    plan: compiled.plan,
    rulebook: compiled.rulebook,

    /**
     * Evaluate every active rule against one observed item, then apply the host's
     * declared outcome policy:
     * - exactly one pass → include under that rule/seed category;
     * - all fail → no rule authorizes inclusion (final non-include, not an error);
     * - any unknown / multiple passes → do not include AND do not mark URL as seen;
     *   caller must defer/re-examine (this host treats it as a retryable error).
     */
    async adjudicate(item, observed = null, { pageFacts = null } = {}) {
      const evidence = buildContentEvidence(item, observed, pageFacts);
      if (compiled.rulebook.gates.length === 0) {
        const reason = "No active content rules; no rule authorizes inclusion.";
        const judgment = {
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
        };
        return {
          include: false,
          categoryId: null,
          matchedRuleId: null,
          reason,
          evidenceStatus: "insufficient",
          evidenceCitations: [],
          error: false,
          gateStatus: "no_matching_rule",
          judgment,
          gateRecord: null,
        };
      }
      const facts = buildContentExternalFacts(item);
      const port = createDeduplicatingPort(basePort);
      const runs = await Promise.all(
        compiled.rulebook.gates.map(async (rule) => {
          const result = await runGate(
            rule,
            { id: item.urlHash, facts, evidence },
            compiled.plan,
            port,
          );
          return { rule, result };
        }),
      );
      const outcome = buildOutcome(runs, compiled.categoryByRuleId);
      let gateRecord = null;
      if (outcome.status === "matched" && outcome.matched) {
        // createGateRecord re-verifies result/rule/plan and binds raw outputs,
        // transcripts, evidence and verdict into one self-contained record.
        gateRecord = createGateRecord(outcome.matched.rule, compiled.plan, outcome.matched.result);
      }
      const evidenceCitations = collectCitations(
        outcome.matched
          ? outcome.matched.result.resolutions
          : runs.flatMap((run) => run.result.resolutions),
      );
      const retryable = outcome.status === "unknown" || outcome.status === "rule_conflict";
      const judgment = {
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
      };
      return {
        include: outcome.include,
        categoryId: outcome.categoryId,
        matchedRuleId: outcome.matched?.rule.id ?? null,
        reason: outcome.reason,
        evidenceStatus:
          outcome.status === "matched"
            ? "sufficient"
            : retryable
              ? "needs_verification"
              : "insufficient",
        evidenceCitations,
        error: retryable,
        gateStatus: outcome.status,
        judgment,
        gateRecord,
      };
    },
  };
}
