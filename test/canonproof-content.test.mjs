/**
 * Integration tests for the CanonProof v0.4 content judgment path.
 * No network or credentials: a scripted JudgePort and an injected fetch simulate
 * the model endpoint; CanonProof still performs its real parsing, grounding,
 * resolution, Gate evaluation and archive verification.
 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GATE_TOKEN_PARSER_REF,
  GATE_TOKEN_PROMPT_ID,
  GATE_TOKEN_PROMPT_VERSION,
  canonicalDigest,
  deriveSampleSeed,
  gateTokenOutputSchemaRef,
  runGate,
  templatePromptDigest,
  verifyGateRecord,
} from "@canon/proof";
import { loadActiveRules } from "../lib/rules.mjs";
import { buildObservedEvidence } from "../lib/evidence.mjs";
import {
  CONTENT_BASE_SEED,
  buildContentEvidence,
  buildContentExternalFacts,
  compileContentJudgment,
  createContentAdjudicator,
  normalizeOpenAIBaseUrl,
} from "../lib/canonproof/content-adjudicator.mjs";
import { verifyContentDecision } from "../lib/canonproof/verify-decision.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODEL = "fixture-provider/model";
const MODEL_VERSION = "fixture-provider/model@2026-12-01";
const ENV = { LLM_MODEL: MODEL, LLM_MODEL_VERSION: MODEL_VERSION };

function activeItems() {
  return loadActiveRules(path.join(ROOT, "rules")).items;
}

function makeItem(overrides = {}) {
  return {
    urlHash: "fixture-hash-0001",
    url: "https://github.com/acme/widget/",
    link: "https://github.com/acme/widget/",
    title: "Acme releases a new open-source developer framework",
    summary: "Acme published the source code for its new open-source AI developer framework today.",
    summarySource: "summary",
    pubDate: "2026-12-22T00:00:00.000Z",
    sourceName: "Fixture Feed",
    sourceCategory: "tools",
    ...overrides,
  };
}

function scriptedPort({ title, values = {}, refs = null, actualModelVersion = MODEL_VERSION }) {
  const calls = [];
  return {
    calls,
    async read(request) {
      calls.push(request);
      assert.equal(request.kind, "gate_token");
      const unfiltered = typeof values === "function" ? values(request) : values;
      const value = Object.prototype.hasOwnProperty.call(unfiltered, request.token.id)
        ? unfiltered[request.token.id]
        : false;
      let evidence;
      if (value === null) evidence = [];
      else if (refs && typeof refs[request.token.id] === "function") {
        evidence = refs[request.token.id](request, value);
      } else if (refs && refs[request.token.id]) {
        evidence = refs[request.token.id];
      } else {
        evidence = [{ partId: "title", quote: title }];
      }
      return {
        output: { value, evidence },
        actualModelVersion,
      };
    },
  };
}

function makeAdjudicator(port, { samplesPerJudge = 1, items = activeItems() } = {}) {
  return createContentAdjudicator({ env: ENV, port, items, samplesPerJudge });
}

test("compiles the five active seed rules and pins their prose, prompt, schema and parser", () => {
  const items = activeItems();
  const adjudicator = makeAdjudicator(scriptedPort({ title: "unused" }), { samplesPerJudge: 3 });
  assert.equal(adjudicator.engine, "@canon/proof");
  assert.equal(adjudicator.version, "0.4.0");
  assert.equal(adjudicator.rulebookVersion, 1);
  assert.deepEqual(adjudicator.rules.map((r) => r.id), ["1-1", "2-1", "3-1", "4-1", "5-1"]);
  assert.equal(adjudicator.samplesPerJudge, 3);
  assert.equal(adjudicator.needsPageFacts, true);
  const llmTokens = Object.values(adjudicator.schema.tokens).filter((t) => t.source === "llm");
  assert.equal(llmTokens.length, 12);
  for (const token of llmTokens) {
    assert.equal(token.type, "boolean");
    assert.equal(token.resolution.samplesPerJudge, 3);
    assert.equal(token.resolution.minValid, 3);
    assert.deepEqual(token.resolution.agreement, [{ stat: "agreement", op: "gte", value: 1 }]);
  }
  assert.equal(adjudicator.profile.model, MODEL);
  assert.equal(adjudicator.profile.modelVersion, MODEL_VERSION);
  assert.equal(adjudicator.profile.promptId, GATE_TOKEN_PROMPT_ID);
  assert.equal(
    adjudicator.profile.promptDigest,
    templatePromptDigest(GATE_TOKEN_PROMPT_ID, GATE_TOKEN_PROMPT_VERSION),
  );
  assert.deepEqual(adjudicator.profile.outputSchema, gateTokenOutputSchemaRef({ type: "boolean" }));
  assert.deepEqual(adjudicator.profile.parser, GATE_TOKEN_PARSER_REF);
  assert.equal(adjudicator.plan.schemaDigest, adjudicator.schemaDigest);
  assert.equal(adjudicator.rulebook.schema.digest, adjudicator.schemaDigest);

  // Amending the human-operated markdown without compiling/pinning it must fail
  // closed before any model call or decision.
  const tampered = items.map((r) =>
    r.id === "5-1" ? { ...r, body: `${r.body}\nSilent extra prose amendment.` } : r,
  );
  assert.throws(
    () =>
      compileContentJudgment({
        config: { model: MODEL, modelVersion: MODEL_VERSION },
        items: tampered,
        samplesPerJudge: 1,
      }),
    /not compiled from the active rule text/,
  );
  const extra = [
    ...items,
    { ...items[0], id: "6-1", version: 1, category: "other", body: "A new active prose rule." },
  ];
  assert.throws(
    () =>
      compileContentJudgment({
        config: { model: MODEL, modelVersion: MODEL_VERSION },
        items: extra,
        samplesPerJudge: 1,
      }),
    /no compiled CanonProof Gate rule/,
  );
});

test("normalizes provider base URLs and requires explicit model configuration", () => {
  assert.equal(normalizeOpenAIBaseUrl("https://api.example.com"), "https://api.example.com/v1");
  assert.equal(normalizeOpenAIBaseUrl("https://api.example.com/v1/"), "https://api.example.com/v1");
  assert.throws(
    () => createContentAdjudicator({ env: {}, port: scriptedPort({ title: "x" }) }),
    /requires LLM_MODEL/,
  );
  assert.throws(
    () =>
      createContentAdjudicator({
        env: { LLM_MODEL: MODEL, LLM_BASE_URL: "https://judge.example", LLM_API_KEY: "" },
      }),
    /requires LLM_API_KEY/,
  );
});

test("each passing category produces a verified self-contained GateRecord", async (t) => {
  const cases = [
    {
      name: "1-1 official owner announcement",
      item: makeItem({
        url: "https://openai.com/index/model-x/",
        link: "https://openai.com/index/model-x/",
        title: "OpenAI releases Model X",
        summary: "OpenAI announced availability of the new Model X model today.",
      }),
      values: { specific_model_named: true, model_release_action: true, official_owner_announcement: true },
      expected: { ruleId: "1-1", categoryId: "model-releases" },
    },
    {
      name: "2-1 original research artifact",
      item: makeItem({
        url: "https://arxiv.org/abs/2612.00001",
        link: "https://arxiv.org/abs/2612.00001",
        title: "A new benchmark for reasoning models",
        summary: "The paper introduces a new AI reasoning benchmark and reports peer-reviewed results.",
      }),
      values: { new_ai_research_result: true, original_research_artifact_link: true },
      expected: { ruleId: "2-1", categoryId: "research" },
    },
    {
      name: "3-1 industry business event",
      item: makeItem({
        url: "https://news.example.com/ai-startup-raises",
        link: "https://news.example.com/ai-startup-raises",
        title: "AI startup raises new financing round",
        summary: "The company announced a new funding round from investors.",
      }),
      values: { ai_industry_business_event: true, industry_event_source_link: true },
      expected: { ruleId: "3-1", categoryId: "industry" },
    },
    {
      name: "4-1 policy or government action",
      item: makeItem({
        url: "https://gov.example.org/ai-act",
        link: "https://gov.example.org/ai-act",
        title: "Government publishes new AI regulation",
        summary: "The new law sets official policy requirements for AI systems.",
      }),
      values: { ai_policy_or_government_action: true, policy_official_or_reputable_source_link: true },
      expected: { ruleId: "4-1", categoryId: "policy" },
    },
    {
      name: "5-1 opensource repository link",
      item: makeItem(),
      values: { announces_new_oss_ai_tool_resource: true },
      expected: { ruleId: "5-1", categoryId: "tools-oss" },
    },
    {
      name: "5-1 official tool announcement on a non-repository link",
      item: makeItem({
        url: "https://acme.example/blog/open-agent",
        link: "https://acme.example/blog/open-agent",
      }),
      values: { announces_new_oss_ai_tool_resource: true, official_tool_announcement_link: true },
      expected: { ruleId: "5-1", categoryId: "tools-oss" },
    },
  ];

  for (const c of cases) {
    await t.test(c.name, async () => {
      const port = scriptedPort({ title: c.item.title, values: c.values });
      const adjudicator = makeAdjudicator(port);
      const result = await adjudicator.adjudicate(c.item, buildObservedEvidence(c.item, null));
      assert.equal(result.include, true);
      assert.equal(result.error, false);
      assert.equal(result.gateStatus, "matched");
      assert.equal(result.matchedRuleId, c.expected.ruleId);
      assert.equal(result.categoryId, c.expected.categoryId);
      assert.equal(result.evidenceStatus, "sufficient");
      assert.ok(result.evidenceCitations.includes("title"));
      assert.equal(result.judgment.engine, "@canon/proof");
      assert.equal(result.judgment.status, "matched");
      assert.equal(result.judgment.matchedRuleId, c.expected.ruleId);
      assert.equal(result.gateRecord.format, "canonproof.gate-record");
      assert.equal(result.gateRecord.formatVersion, "1");
      assert.equal(result.gateRecord.rule.id, c.expected.ruleId);
      assert.equal(result.gateRecord.result.verdict.status, "pass");
      assert.deepEqual(verifyGateRecord(result.gateRecord), []);
      assert.equal(result.judgment.matchedRecordDigest, result.gateRecord.digest);
      const offline = verifyContentDecision(result);
      assert.equal(offline.kind, "archived");
      assert.deepEqual(offline.issues, []);
    });
  }
});

test("samples use policy-free instruments, distinct CanonProof-derived seeds, raw-output commitments and deduped calls", async () => {
  const item = makeItem({
    url: "https://openai.com/index/model-x/",
    link: "https://openai.com/index/model-x/",
    title: "OpenAI releases Model X",
    summary: "OpenAI announced availability of the new Model X model today.",
  });
  const port = scriptedPort({
    title: item.title,
    values: { specific_model_named: true, model_release_action: true, official_owner_announcement: true },
  });
  const adjudicator = makeAdjudicator(port, { samplesPerJudge: 3 });
  const result = await adjudicator.adjudicate(item, buildObservedEvidence(item, null));
  assert.equal(result.include, true);
  assert.equal(result.matchedRuleId, "1-1");
  assert.equal(port.calls.length, 33, "11 evidence-ready tokens x 3 samples; page-author token has missing evidence");
  const callsByToken = new Map();
  for (const call of port.calls) {
    assert.equal(call.kind, "gate_token");
    assert.equal(call.profile.kind, "model");
    assert.equal(call.profile.modelVersion, MODEL_VERSION);
    assert.equal(call.profile.promptDigest, adjudicator.profile.promptDigest);
    assert.equal(call.profile.outputSchema.digest, adjudicator.profile.outputSchema.digest);
    assert.equal(call.profile.parser.digest, adjudicator.profile.parser.digest);
    assert.equal(call.token.source, "llm");
    assert.equal("resolution" in call.token, false, "resolution thresholds never cross the JudgePort boundary");
    assert.equal("tolerance" in call.profile, false);
    assert.equal(call.schemaDigest, adjudicator.schemaDigest);
    assert.equal(call.sampleIndex >= 0 && call.sampleIndex < 3, true);
    const expectedSeed = deriveSampleSeed(adjudicator.profile, call.sampleIndex);
    assert.equal(call.profile.params.seed, expectedSeed);
    assert.equal(call.profile.params.seed === CONTENT_BASE_SEED, false);
    assert.equal(call.evidence.digest, result.judgment.evidenceDigest);
    const list = callsByToken.get(call.token.id) ?? [];
    list.push(call);
    callsByToken.set(call.token.id, list);
  }
  for (const calls of callsByToken.values()) {
    assert.equal(calls.length, 3);
    assert.deepEqual(calls.map((c) => c.sampleIndex).sort(), [0, 1, 2]);
    assert.equal(new Set(calls.map((c) => c.profile.params.seed)).size, 3);
  }

  const record = result.gateRecord;
  assert.deepEqual(verifyGateRecord(record), []);
  assert.ok(record.result.resolutions.length >= 3);
  for (const resolution of record.result.resolutions) {
    if (resolution.reason === "missing_evidence") {
      assert.equal(resolution.tokenId, "news_article_with_author");
      assert.equal(resolution.attempts.length, 0);
      continue;
    }
    assert.equal(resolution.attempts.length, 3);
    for (const attempt of resolution.attempts) {
      assert.equal(attempt.valid, true);
      assert.equal(attempt.seed, deriveSampleSeed(adjudicator.profile, attempt.sampleIndex));
      assert.match(attempt.requestDigest, /^sha256:[0-9a-f]{64}$/);
      assert.match(attempt.rawDigest, /^sha256:[0-9a-f]{64}$/);
      assert.equal(attempt.rawDigest, canonicalDigest(attempt.rawOutput));
      assert.deepEqual(attempt.rawOutput.evidence, [{ partId: "title", quote: item.title }]);
    }
  }
  assert.equal(result.judgment.verdicts.find((v) => v.ruleId === "1-1").status, "pass");

  // Tampering with an archived raw output invalidates the self-contained record.
  const tampered = structuredClone(record);
  const reading = tampered.result.resolutions.find((r) => r.attempts[0]?.valid);
  reading.attempts[0].rawOutput.value = !reading.attempts[0].rawOutput.value;
  assert.ok(verifyGateRecord(tampered).length > 0);
});

test("news-article branch uses observed page facts; an unresolved optional branch does not block an official-owner pass", async () => {
  const article = makeItem({
    url: "https://technews.example/story/model-y",
    link: "https://technews.example/story/model-y",
    title: "Lab X releases Model Y",
    summary: "TechNews reports on the newly available Model Y from Lab X.",
  });
  const pageFacts = { ok: true, ownerDomain: "technews.example", author: "Jane Doe", reason: "" };
  const observed = buildObservedEvidence(article, pageFacts);
  const newsPort = scriptedPort({
    title: article.title,
    values: {
      specific_model_named: true,
      model_release_action: true,
      official_owner_announcement: false,
      news_article_with_author: true,
    },
    refs: {
      news_article_with_author: [
        { partId: "title", quote: article.title },
        { partId: "linked_page_author", quote: "Jane Doe" },
        { partId: "linked_page_owner_domain", quote: "technews.example" },
      ],
    },
  });
  const newsResult = await makeAdjudicator(newsPort).adjudicate(article, observed, { pageFacts });
  assert.equal(newsResult.include, true);
  assert.equal(newsResult.matchedRuleId, "1-1");
  assert.deepEqual(verifyGateRecord(newsResult.gateRecord), []);
  assert.ok(newsResult.evidenceCitations.includes("linked_page_author"));
  assert.ok(newsResult.evidenceCitations.includes("linked_page_owner_domain"));
  const newsResolution = newsResult.gateRecord.result.resolutions.find(
    (r) => r.tokenId === "news_article_with_author",
  );
  assert.equal(newsResolution.status, "resolved");
  assert.equal(newsResolution.value, true);

  // Without fetched page facts the same token has missing evidence, but the
  // official branch alone is sufficient for a pass.
  const officialItem = makeItem({
    url: "https://openai.com/index/model-x/",
    link: "https://openai.com/index/model-x/",
    title: "OpenAI releases Model X",
    summary: "OpenAI announced availability of the new Model X model today.",
  });
  const officialPort = scriptedPort({
    title: officialItem.title,
    values: { specific_model_named: true, model_release_action: true, official_owner_announcement: true },
  });
  const officialResult = await makeAdjudicator(officialPort).adjudicate(
    officialItem,
    buildObservedEvidence(officialItem, null),
  );
  assert.equal(officialResult.include, true);
  assert.equal(officialResult.matchedRuleId, "1-1");
  assert.equal(officialPort.calls.some((c) => c.token.id === "news_article_with_author"), false);
  const unresolvedNews = officialResult.gateRecord.result.resolutions.find(
    (r) => r.tokenId === "news_article_with_author",
  );
  assert.equal(unresolvedNews.status, "unresolved");
  assert.equal(unresolvedNews.reason, "missing_evidence");
  assert.equal(unresolvedNews.attempts.length, 0);
  assert.deepEqual(verifyGateRecord(officialResult.gateRecord), []);

  // If the official branch is false and the page-fact branch is unresolved,
  // Kleene any is unknown, not fail.
  const unknownPort = scriptedPort({
    title: officialItem.title,
    values: { specific_model_named: true, model_release_action: true, official_owner_announcement: false },
  });
  const unknown = await makeAdjudicator(unknownPort).adjudicate(
    officialItem,
    buildObservedEvidence(officialItem, null),
  );
  assert.equal(unknown.include, false);
  assert.equal(unknown.error, true);
  assert.equal(unknown.gateStatus, "unknown");
  assert.equal(unknown.gateRecord, null);
  assert.match(unknown.reason, /1-1 unknown/);
  assert.match(unknown.reason, /missing_evidence/);
  assert.equal(unknown.judgment.verdicts.find((v) => v.ruleId === "1-1").status, "unknown");
  assert.deepEqual(verifyContentDecision(unknown), { kind: "compact", issues: [] });
});

test("missing inferred author is observed absence (false), not an invented reading", () => {
  const item = makeItem({
    title: "Lab X releases Model Y",
    summary: "Coverage of the newly available Model Y.",
    link: "https://technews.example/story",
    url: "https://technews.example/story",
  });
  const observed = buildObservedEvidence(item, {
    ok: true,
    ownerDomain: "technews.example",
    author: null,
    reason: "",
  });
  const evidence = buildContentEvidence(
    item,
    observed,
    { ok: true, ownerDomain: "technews.example", author: null },
  );
  const author = evidence.parts.find((p) => p.id === "linked_page_author");
  const owner = evidence.parts.find((p) => p.id === "linked_page_owner_domain");
  assert.equal(author.kind, "linked_page_author");
  assert.equal(author.content, null);
  assert.equal(owner.content, "technews.example");
  const facts = buildContentExternalFacts(item);
  assert.deepEqual(facts.repo_link, { status: "observed", value: false });
  assert.deepEqual(facts.has_publication_date, { status: "observed", value: true });

  // A title fallback is not promoted to a real summary observation.
  const noSummary = makeItem({ summarySource: "title_fallback", summary: item.title });
  const noSummaryEvidence = buildContentEvidence(noSummary, buildObservedEvidence(noSummary, null), null);
  assert.equal(noSummaryEvidence.parts.find((p) => p.id === "summary").content, null);
  assert.equal(noSummaryEvidence.parts.some((p) => p.kind === "linked_page_author"), false);
});

test("ungrounded citation and abstention leave the rule unknown rather than false", async () => {
  const item = makeItem();
  const badCitePort = scriptedPort({
    title: item.title,
    values: { announces_new_oss_ai_tool_resource: true },
    refs: {
      announces_new_oss_ai_tool_resource: [{ partId: "title", quote: "a quote absent from this evidence" }],
    },
  });
  const badCite = await makeAdjudicator(badCitePort).adjudicate(item, buildObservedEvidence(item, null));
  assert.equal(badCite.include, false);
  assert.equal(badCite.error, true);
  assert.equal(badCite.gateStatus, "unknown");
  assert.equal(badCite.gateRecord, null);
  const r5 = badCite.judgment.verdicts.find((v) => v.ruleId === "5-1");
  assert.equal(r5.status, "unknown");
  const r5Announce = r5.resolutions.find((r) => r.tokenId === "announces_new_oss_ai_tool_resource");
  assert.equal(r5Announce.status, "unresolved");
  assert.equal(r5Announce.invalidAttempts, 1);
  assert.equal(r5Announce.concreteReadings, 0);
  assert.deepEqual(r5Announce.failures, { ungrounded_citation: 1 });

  // Also inspect the raw CanonProof resolution directly to confirm the failure
  // classification and that no concrete reading was emitted.
  const adjudicator = makeAdjudicator(badCitePort);
  const rule = adjudicator.rules.find((r) => r.id === "5-1");
  const raw = await runGate(
    rule,
    {
      id: item.urlHash,
      facts: buildContentExternalFacts(item),
      evidence: buildContentEvidence(item, buildObservedEvidence(item, null), null),
    },
    adjudicator.plan,
    badCitePort,
  );
  const rawAttempt = raw.resolutions.find((r) => r.tokenId === "announces_new_oss_ai_tool_resource").attempts[0];
  assert.equal(rawAttempt.valid, false);
  assert.equal(rawAttempt.failure, "ungrounded_citation");

  const abstainPort = scriptedPort({
    title: item.title,
    values: { announces_new_oss_ai_tool_resource: null },
  });
  const abstain = await makeAdjudicator(abstainPort).adjudicate(item, buildObservedEvidence(item, null));
  assert.equal(abstain.include, false);
  assert.equal(abstain.error, true);
  assert.equal(abstain.gateStatus, "unknown");
  const abstainResolution = abstain.judgment.verdicts
    .find((v) => v.ruleId === "5-1")
    .resolutions.find((r) => r.tokenId === "announces_new_oss_ai_tool_resource");
  assert.equal(abstainResolution.status, "unresolved");
  assert.equal(abstainResolution.abstentions, 1);
  assert.equal(abstainResolution.concreteReadings, 0);
  assert.equal(abstainResolution.invalidAttempts, 0);
});

test("runtime model-version drift invalidates every reading and remains retryable unknown", async () => {
  const item = makeItem();
  const driftPort = scriptedPort({
    title: item.title,
    values: { announces_new_oss_ai_tool_resource: true },
    actualModelVersion: "fixture-provider/model@2026-12-02",
  });
  const result = await makeAdjudicator(driftPort).adjudicate(item, buildObservedEvidence(item, null));
  assert.equal(result.include, false);
  assert.equal(result.error, true);
  assert.equal(result.gateStatus, "unknown");
  assert.equal(result.gateRecord, null);
  assert.equal(result.evidenceCitations.length, 0);
  assert.ok(result.judgment.verdicts.every((v) => v.status === "unknown"));
  for (const verdict of result.judgment.verdicts) {
    for (const resolution of verdict.resolutions) {
      if (resolution.reason === "missing_evidence") continue;
      assert.equal(resolution.concreteReadings, 0);
      assert.equal(resolution.invalidAttempts, 1);
      assert.deepEqual(resolution.failures, { version_drift: 1 });
    }
  }
  assert.deepEqual(verifyContentDecision(result), { kind: "compact", issues: [] });
});

test("all-fail is a final non-include, while media-only model coverage exposes a real 1-1/3-1 conflict", async () => {
  const item = makeItem({
    url: "https://technews.example/story/model-y",
    link: "https://technews.example/story/model-y",
    title: "Lab X releases Model Y",
    summary: "TechNews reports on the newly available Model Y from Lab X.",
  });
  const pageFacts = { ok: true, ownerDomain: "technews.example", author: "Jane Doe" };
  const noMatch = await makeAdjudicator(scriptedPort({ title: item.title })).adjudicate(
    item,
    buildObservedEvidence(item, pageFacts),
    { pageFacts },
  );
  assert.equal(noMatch.include, false);
  assert.equal(noMatch.error, false);
  assert.equal(noMatch.gateStatus, "no_matching_rule");
  assert.equal(noMatch.evidenceStatus, "insufficient");
  assert.equal(noMatch.gateRecord, null);
  assert.ok(noMatch.judgment.verdicts.every((v) => v.status === "fail"));
  assert.deepEqual(verifyContentDecision(noMatch), { kind: "compact", issues: [] });

  const conflict = await makeAdjudicator(
    scriptedPort({
      title: item.title,
      values: {
        specific_model_named: true,
        model_release_action: true,
        official_owner_announcement: false,
        news_article_with_author: true,
        ai_industry_business_event: true,
        industry_event_source_link: true,
      },
    }),
  ).adjudicate(item, buildObservedEvidence(item, pageFacts), { pageFacts });
  assert.equal(conflict.include, false);
  assert.equal(conflict.error, true);
  assert.equal(conflict.gateStatus, "rule_conflict");
  assert.equal(conflict.gateRecord, null);
  assert.match(conflict.reason, /1-1 and 3-1/);
  assert.deepEqual(
    conflict.judgment.verdicts.filter((v) => v.status === "pass").map((v) => v.ruleId),
    ["1-1", "3-1"],
  );
  assert.equal(conflict.judgment.matchedRuleId, null);
  assert.deepEqual(verifyContentDecision(conflict), { kind: "compact", issues: [] });
});

test("offline verifier distinguishes archives, compact summaries and legacy records and rejects tampering", async () => {
  const item = makeItem();
  const result = await makeAdjudicator(
    scriptedPort({ title: item.title, values: { announces_new_oss_ai_tool_resource: true } }),
  ).adjudicate(item, buildObservedEvidence(item, null));
  assert.equal(verifyContentDecision({ include: true, promptVersion: "2" }).kind, "legacy");
  assert.deepEqual(verifyContentDecision(result), { kind: "archived", issues: [] });

  const tamperedRaw = structuredClone(result);
  tamperedRaw.gateRecord.result.resolutions[0].attempts[0].rawOutput.value = false;
  const rawCheck = verifyContentDecision(tamperedRaw);
  assert.equal(rawCheck.kind, "archived");
  assert.ok(rawCheck.issues.length > 0);

  const missingArchive = structuredClone(result);
  delete missingArchive.gateRecord;
  assert.ok(
    verifyContentDecision(missingArchive).issues.some((issue) => /missing its self-contained gateRecord/.test(issue)),
  );

  const dishonestInclude = structuredClone(result);
  dishonestInclude.gateRecord.result.verdict.status = "fail";
  assert.ok(verifyContentDecision(dishonestInclude).issues.length > 0);

  const compactFalsePass = {
    include: false,
    error: false,
    judgment: {
      engine: "@canon/proof",
      version: "0.4.0",
      status: "no_matching_rule",
      matchedRuleId: null,
      verdicts: [{ ruleId: "5-1", status: "pass" }],
    },
  };
  assert.ok(verifyContentDecision(compactFalsePass).issues.length > 0);
});

test("revoking a seed rule compiles the remaining subset; revoking all rules final-rejects without model calls", async () => {
  const item = makeItem({
    link: "https://news.example/acme-model/",
    url: "https://news.example/acme-model/",
    title: "Acme describes its framework update",
    summary: "Acme published release notes for a developer framework update.",
  });

  // Revoke 1-1: the other four executable rules remain active and run. The only
  // linked-page token belonged to 1-1, so page facts are no longer needed.
  const fourItems = activeItems().filter((entry) => entry.id !== "1-1");
  const subsetPort = scriptedPort({ title: item.title });
  const subset = makeAdjudicator(subsetPort, { items: fourItems });
  assert.deepEqual(subset.activeRuleIds, ["2-1", "3-1", "4-1", "5-1"]);
  assert.deepEqual(subset.rules.map((rule) => rule.id), ["2-1", "3-1", "4-1", "5-1"]);
  assert.equal(subset.needsPageFacts, false);
  assert.equal(subset.plan.schemaDigest, subset.schemaDigest);
  const subsetResult = await subset.adjudicate(item, buildObservedEvidence(item, null));
  assert.equal(subsetPort.calls.length, 8, "the four removed 1-1 tokens are never requested");
  assert.equal(subsetResult.gateStatus, "no_matching_rule");
  assert.equal(subsetResult.error, false);
  assert.equal(subsetResult.judgment.activeRuleCount, 4);
  assert.deepEqual(
    subsetResult.judgment.verdicts.map((verdict) => verdict.ruleId),
    ["2-1", "3-1", "4-1", "5-1"],
  );
  assert.deepEqual(verifyContentDecision(subsetResult), { kind: "compact", issues: [] });

  // Revoke everything: no active rule authorizes inclusion. This is a final
  // non-include, not a crash or model error, and needs no credentials or port.
  const empty = createContentAdjudicator({
    env: { LLM_MODEL: MODEL, LLM_MODEL_VERSION: MODEL_VERSION },
    items: [],
    samplesPerJudge: 1,
  });
  assert.equal(empty.plan, null);
  assert.equal(empty.planDigest, null);
  assert.equal(empty.needsPageFacts, false);
  assert.equal(empty.rules.length, 0);
  const emptyResult = await empty.adjudicate(item, buildObservedEvidence(item, null));
  assert.equal(emptyResult.include, false);
  assert.equal(emptyResult.error, false);
  assert.equal(emptyResult.gateStatus, "no_matching_rule");
  assert.equal(emptyResult.gateRecord, null);
  assert.match(emptyResult.reason, /No active content rules/);
  assert.equal(emptyResult.judgment.activeRuleCount, 0);
  assert.deepEqual(emptyResult.judgment.verdicts, []);
  assert.deepEqual(verifyContentDecision(emptyResult), { kind: "compact", issues: [] });
  const forgedEmpty = structuredClone(emptyResult);
  forgedEmpty.judgment.activeRuleCount = 1;
  assert.ok(verifyContentDecision(forgedEmpty).issues.length > 0);
});

test("the real OpenAI-compatible adapter pins prompt/schema/parser/model version and returns a verified record", async () => {
  const item = makeItem();
  const requests = [];
  let calls = 0;
  const fakeFetch = async (url, init) => {
    calls++;
    requests.push({ url, init, body: JSON.parse(init.body) });
    const body = requests.at(-1).body;
    const system = body.messages[0].content;
    const isAnnounce = system.includes("announces_new_oss_ai_tool_resource");
    const value = isAnnounce;
    const output = {
      value,
      evidence: value ? [{ partId: "title", quote: item.title }] : [{ partId: "title", quote: item.title }],
    };
    return new Response(
      JSON.stringify({
        model: MODEL_VERSION,
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const adjudicator = createContentAdjudicator({
    env: {
      LLM_MODEL: MODEL,
      LLM_MODEL_VERSION: MODEL_VERSION,
      LLM_BASE_URL: "https://judge.example",
      LLM_API_KEY: "test-secret-key",
    },
    fetch: fakeFetch,
    items: activeItems(),
    samplesPerJudge: 1,
  });
  const result = await adjudicator.adjudicate(item, buildObservedEvidence(item, null));
  assert.equal(calls, 11, "news-article token is skipped because its required page facts were not observed");
  for (const { url, init, body } of requests) {
    assert.equal(url, "https://judge.example/v1/chat/completions");
    assert.equal(init.method, "POST");
    assert.equal(init.headers.authorization, "Bearer test-secret-key");
    assert.equal(init.headers["content-type"], "application/json");
    assert.equal(body.model, MODEL);
    assert.equal(body.response_format.type, "json_object");
    assert.equal(body.temperature, 0);
    assert.equal(typeof body.seed, "number");
    assert.equal(body.messages.length, 2);
    assert.match(body.messages[0].content, /Token id:/);
    assert.match(body.messages[0].content, /canonproof|grounded|evidence/i);
    assert.doesNotMatch(body.messages[0].content, /samplesPerJudge|minValid|content-unanimous/);
  }
  assert.equal(result.include, true);
  assert.equal(result.matchedRuleId, "5-1");
  assert.equal(result.error, false);
  assert.deepEqual(verifyGateRecord(result.gateRecord), []);
  const reading = result.gateRecord.result.resolutions
    .find((r) => r.tokenId === "announces_new_oss_ai_tool_resource")
    .attempts[0];
  assert.equal(reading.valid, true);
  assert.equal(reading.seed, deriveSampleSeed(adjudicator.profile, 0));
  assert.equal(typeof reading.rawOutput, "string");
  assert.equal(reading.rawDigest, canonicalDigest(reading.rawOutput));
});
