import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  CONTENT_PROFILE_ID,
  CONTENT_PROFILE_VERSION,
  createContentAdjudicator,
  createDeduplicatingPort,
  buildContentEvidence,
  buildDispatchEvidence,
  compileContentJudgment,
} from "../lib/canonproof/content-adjudicator.mjs";
import {
  CONTENT_RULEBOOK_VERSION,
  compileContentRulebook,
  defineContentSchema,
} from "../lib/canonproof/content-rulebook.mjs";
import {
  CONTENT_CATALOG_VERSION,
  RECORD_LLM_TOKENS,
  DISPATCH_LLM_TOKENS,
  RECORD_TOKEN_IDS,
  DISPATCH_TOKEN_IDS,
  RECORD_EXTERNAL_TOKENS,
  DISPATCH_EXTERNAL_TOKENS,
} from "../lib/content-catalog.mjs";
import { parseExecutableGate, formatExecutableGate } from "../lib/executable-gate.mjs";
import { buildObservedEvidence, buildDispatchObservedEvidence } from "../lib/observations.mjs";
import { buildContentReviewRecord, buildDispatchReviewRecord } from "../lib/content-record.mjs";
import { loadActiveRules } from "../lib/rules.mjs";
import {
  verifyContentDecision,
  verifyDispatchDecision,
  verifyDecisionRecord,
} from "../lib/canonproof/verify-decision.mjs";

const ROOT = process.cwd();
const ENV = { LLM_MODEL: "fake-model", LLM_MODEL_VERSION: "fake-v1" };
const RECORD_LLM_IDS = Object.keys(RECORD_LLM_TOKENS);
const compiledTrusted = (samplesPerJudge = 1) =>
  compileContentJudgment({
    config: { model: ENV.LLM_MODEL, modelVersion: ENV.LLM_MODEL_VERSION, samplesPerJudge },
    samplesPerJudge,
  });

function sampleItem(overrides = {}) {
  return {
    urlHash: "abc123",
    title: "Acme Model 2 released",
    summary: "Acme released Acme Model 2 with image input and tool use.",
    summarySource: "summary",
    link: "https://acme.example/blog/model-2",
    pubDate: "2026-12-24T00:00:00.000Z",
    sourceName: "Acme",
    ...overrides,
  };
}

function sampleDispatch(overrides = {}) {
  return {
    evidenceClass: "dispatch",
    tweetId: "1234567890123456789",
    authorId: "424242",
    handle: "researcher",
    role: "individual",
    publishedAt: "2026-12-24T00:00:00.000Z",
    url: "https://x.com/i/web/status/1234567890123456789",
    text: "We measured a new tool-use failure mode in our lab's 70B checkpoint today.",
    textMode: "full",
    links: ["https://arxiv.org/abs/2612.00001"],
    accountEligible: true,
    referencedTweets: [],
    ...overrides,
  };
}

/** Deterministic scripted transport. `answers[id]` is boolean, null, or {output,version}. */
function scriptedPort(answers = {}, { version = "fake-v1" } = {}) {
  const calls = [];
  return {
    calls,
    async read(request) {
      calls.push(request);
      if (request.kind !== "gate_token") throw new Error("unexpected instrument kind");
      const id = request.token.id;
      const answer = Object.prototype.hasOwnProperty.call(answers, id) ? answers[id] : false;
      if (answer && typeof answer === "object") {
        return { actualModelVersion: answer.version ?? version, output: answer.output };
      }
      if (answer === null) {
        return { actualModelVersion: version, output: { value: null, evidence: [] } };
      }
      const kinds = request.token.evidence ?? [];
      const part = request.evidence.parts.find(
        (p) => kinds.includes(p.kind) && typeof p.content === "string" && p.content,
      );
      if (!part) throw new Error(`no citable part for ${id}`);
      return {
        actualModelVersion: version,
        output: {
          value: Boolean(answer),
          evidence: [{ partId: part.id, quote: part.content.slice(0, 24) }],
        },
      };
    },
  };
}

function makeAdjudicator({ answers = {}, samplesPerJudge = 1, items, env = ENV, version, port, approvedNewsHosts = [] } = {}) {
  const injected = port ?? scriptedPort(answers, { version: version ?? env.LLM_MODEL_VERSION ?? "fake-v1" });
  return {
    port: injected,
    adj: createContentAdjudicator({
      env,
      port: injected,
      approvedNewsHosts,
      ...(items ? { items } : {}),
      ...(samplesPerJudge ? { samplesPerJudge } : {}),
    }),
  };
}

function trustFor(adj) {
  return {
    ...compiledTrusted(adj.samplesPerJudge),
    model: adj.model,
    modelVersion: adj.modelVersion,
    engine: adj.engine,
    version: adj.version,
    rulebookVersion: adj.rulebookVersion,
    ruleFingerprint: adj.ruleFingerprint,
    dispatchRuleFingerprint: adj.dispatchRuleFingerprint,
  };
}

function asDecision(adj, result, item = sampleItem()) {
  const observed = buildObservedEvidence(item);
  return buildContentReviewRecord({
    adjudicator: adj,
    item,
    result,
    observed,
    runId: "run-test",
    decidedAt: "2026-12-24T00:00:00.000Z",
  });
}

function asDispatchDecision(adj, result, item = sampleDispatch()) {
  return buildDispatchReviewRecord({
    adjudicator: adj,
    item,
    result,
    observed: buildDispatchObservedEvidence(item),
    runId: "run-test",
    decidedAt: "2026-12-24T00:00:00.000Z",
  });
}

test("Charter v2 splits record and dispatch catalogs and compiles all five active rules", () => {
  assert.equal(CONTENT_CATALOG_VERSION, 2);
  assert.equal(CONTENT_RULEBOOK_VERSION, 3);
  assert.equal(RECORD_LLM_IDS.length, 9);
  assert.deepEqual(RECORD_EXTERNAL_TOKENS.map((token) => token.id), ["approved_news_source"]);
  assert.equal(RECORD_TOKEN_IDS.size, 10);
  assert.deepEqual(Object.keys(DISPATCH_LLM_TOKENS), ["concrete_firsthand_ai_information"]);
  assert.deepEqual(
    DISPATCH_EXTERNAL_TOKENS.map((token) => token.id),
    ["dispatch_eligible_account", "dispatch_top_level_original"],
  );
  assert.equal(DISPATCH_TOKEN_IDS.size, 3);
  for (const id of Object.keys(RECORD_LLM_TOKENS)) assert.equal(DISPATCH_TOKEN_IDS.has(id), false);
  for (const id of DISPATCH_TOKEN_IDS) assert.equal(RECORD_TOKEN_IDS.has(id), false);

  const { items, groups, skipped } = loadActiveRules(path.join(ROOT, "rules"));
  assert.equal(skipped.length, 0);
  assert.equal(groups.length, 5);
  assert.equal(items.length, 5);
  assert.deepEqual(groups.filter((g) => g.evidenceClass === "record").map((g) => g.category), [
    "releases",
    "research",
    "business",
    "policy",
  ]);
  assert.equal(groups.find((g) => g.evidenceClass === "dispatch").category, null);
  for (const item of items) {
    assert.equal(item.version, 2);
    assert.match(item.body, /### Executable gate/);
    assert.doesNotMatch(item.body, /page_author|linked_page|has_publication_date|repo_link/);
  }

  const recordItems = items.filter((item) => item.evidenceClass === "record");
  const dispatchItems = items.filter((item) => item.evidenceClass === "dispatch");
  const recordCompiled = compileContentRulebook({ items: recordItems, evidenceClass: "record" });
  const dispatchCompiled = compileContentRulebook({ items: dispatchItems, evidenceClass: "dispatch" });
  assert.equal(recordCompiled.rulebook.gates.length, 4);
  assert.equal(dispatchCompiled.rulebook.gates.length, 1);
  const byId = new Map(recordCompiled.rulebook.gates.map((rule) => [rule.id, rule]));
  assert.deepEqual(byId.get("1-1").all.map((entry) => entry.fact), [
    "substantive_ai_release",
    "maker_release_source",
  ]);
  assert.deepEqual(byId.get("2-1").all.map((entry) => entry.fact), [
    "new_ai_research_contribution",
    "original_research_artifact",
  ]);
  assert.deepEqual(byId.get("3-1").all.map((entry) => entry.fact), ["ai_business_event"]);
  assert.deepEqual(byId.get("3-1").any.map((branch) => branch.map((entry) => entry.fact)), [
    ["first_party_business_source"],
    ["substantive_approved_news_report", "approved_news_source"],
  ]);
  assert.deepEqual(byId.get("4-1").all.map((entry) => entry.fact), ["ai_public_power_action"]);
  assert.deepEqual(byId.get("4-1").any.map((branch) => branch.map((entry) => entry.fact)), [
    ["official_policy_action_source"],
    ["substantive_approved_news_report", "approved_news_source"],
  ]);
  assert.deepEqual(dispatchCompiled.rulebook.gates[0].all.map((entry) => entry.fact), [
    "concrete_firsthand_ai_information",
    "dispatch_eligible_account",
    "dispatch_top_level_original",
  ]);
  assert.deepEqual([...recordCompiled.categoryByRuleId.entries()], [
    ["1-1", "releases"],
    ["2-1", "research"],
    ["3-1", "business"],
    ["4-1", "policy"],
  ]);
  assert.equal(dispatchCompiled.categoryByRuleId.get("5-1"), null);
  assert.equal(recordCompiled.schema.tokens.approved_news_source.source, "external");
  assert.equal(recordCompiled.schema.tokens.approved_news_source.source === "llm", false);
  assert.deepEqual(Object.keys(recordCompiled.schema.tokens).sort(), [...RECORD_TOKEN_IDS].sort());
  assert.deepEqual(Object.keys(dispatchCompiled.schema.tokens).sort(), [...DISPATCH_TOKEN_IDS].sort());
  assert.equal("approved_news_source" in dispatchCompiled.schema.tokens, false);
  assert.equal("concrete_firsthand_ai_information" in recordCompiled.schema.tokens, false);
  assert.throws(
    () => compileContentRulebook({ items: [dispatchItems[0]], evidenceClass: "record" }),
    /evidence_class=dispatch/,
  );
});

test("rule compilation rejects malformed, duplicate, empty, unknown, and cross-class gates before calls", () => {
  const { items } = loadActiveRules(path.join(ROOT, "rules"));
  const base = items.find((item) => item.id === "1-1");
  const custom = (id, body, overrides = {}) => ({ ...base, id, body, ...overrides });
  const prose = "Include a substantive AI release from the maker's own release artifact.";
  const compile = (body) => compileContentRulebook({ items: [custom("9-9", body)] });
  assert.throws(() => compile(prose), /9-9.*missing_executable_gate/);
  assert.throws(
    () => compile(`${prose}\n\n${formatExecutableGate({ all: ["not_in_catalog"] })}`),
    /9-9.*unknown_token/,
  );
  assert.throws(
    () => compile(`${prose}\n\n### Executable gate\n\n\`\`\`json\n{"all": [}\n\`\`\``),
    /9-9.*invalid_gate/,
  );
  assert.throws(
    () => compile(`${prose}\n\n### Executable gate\n\n\`\`\`json\n{"all":["substantive_ai_release","substantive_ai_release"]}\n\`\`\``),
    /9-9.*invalid_gate/,
  );
  assert.throws(
    () => compile(`${prose}\n\n### Executable gate\n\n\`\`\`json\n{"all":[],"any":[]}\n\`\`\``),
    /9-9.*invalid_gate/,
  );
  assert.throws(
    () => compile(`${prose}\n\n### Executable gate\n\n\`\`\`json\n{"all":["substantive_ai_release"],"none":["maker_release_source"]}\n\`\`\``),
    /9-9.*invalid_gate/,
  );
  assert.throws(
    () => compile(`${prose}\n\n${formatExecutableGate({ all: ["concrete_firsthand_ai_information"] })}`),
    /9-9.*unknown_token/,
  );
  const valid = compileContentRulebook({
    items: [
      custom(
        "9-9",
        `${prose}\n\n${formatExecutableGate({ all: ["substantive_ai_release"], any: [["maker_release_source"]] })}`,
      ),
    ],
  });
  assert.equal(valid.rulebook.gates.length, 1);
  assert.equal(valid.rulebook.gates[0].id, "9-9");
  assert.equal(valid.categoryByRuleId.get("9-9"), "releases");
});

test("executable gate grammar keeps prose intact, accepts all/any, and rejects ambiguous shapes", () => {
  const text = "Include an item only under the declared record conditions.";
  const parsed = parseExecutableGate(
    `${text}\n\n${formatExecutableGate({
      all: ["substantive_ai_release"],
      any: [["maker_release_source", "approved_news_source"]],
    })}`,
    { knownTokens: RECORD_TOKEN_IDS },
  );
  assert.equal(parsed.ok, undefined, "a valid parse returns the normalized gate directly");
  assert.deepEqual(parsed.all, ["substantive_ai_release"]);
  assert.deepEqual(parsed.any, [["maker_release_source", "approved_news_source"]]);
  assert.equal(
    parseExecutableGate(`${text}\n\n${formatExecutableGate({ all: ["substantive_ai_release"] })}\n\n### Extra\nmore`, {
      knownTokens: RECORD_TOKEN_IDS,
    }).ok,
    false,
  );
  assert.equal(
    parseExecutableGate(`${text}\n\n### Executable gate\n\n\`\`\`json\n{"all":["approved_news_source","approved_news_source"]}\n\`\`\``).code,
    "invalid_gate",
  );
  assert.equal(parseExecutableGate(`${text}\n\n\`\`\`json\n{"all":["approved_news_source"]}\n\`\`\``).code, "missing_executable_gate");
});

test("each record desk has a positive archived path; media branches require the host allowlist", async () => {
  const cases = [
    {
      id: "1-1",
      category: "releases",
      item: sampleItem(),
      answers: { substantive_ai_release: true, maker_release_source: true },
    },
    {
      id: "2-1",
      category: "research",
      item: sampleItem({
        title: "A new reasoning method",
        link: "https://arxiv.org/abs/2612.00001",
        summary: "Paper reports an original benchmark and dataset.",
      }),
      answers: { new_ai_research_contribution: true, original_research_artifact: true },
    },
    {
      id: "3-1",
      category: "business",
      item: sampleItem({ title: "Acme raises a Series B", link: "https://acme.example/news/series-b" }),
      answers: { ai_business_event: true, first_party_business_source: true },
    },
    {
      id: "3-1",
      category: "business",
      item: sampleItem({ title: "Acme raises a Series B", link: "https://www.reuters.com/technology/acme-series-b-2026-12-24/" }),
      answers: { ai_business_event: true, substantive_approved_news_report: true },
      approvedNewsHosts: ["reuters.com"],
    },
    {
      id: "4-1",
      category: "policy",
      item: sampleItem({ title: "Regulator adopts binding AI rule", link: "https://regulator.example/order-1" }),
      answers: { ai_public_power_action: true, official_policy_action_source: true },
    },
    {
      id: "4-1",
      category: "policy",
      item: sampleItem({ title: "Parliament enacts AI safety law", link: "https://apnews.com/article/ai-law-example" }),
      answers: { ai_public_power_action: true, substantive_approved_news_report: true },
      approvedNewsHosts: ["apnews.com"],
    },
  ];
  for (const c of cases) {
    const { adj, port } = makeAdjudicator({ answers: c.answers, approvedNewsHosts: c.approvedNewsHosts || [] });
    assert.equal(adj.rulebookVersion, 3);
    const result = await adj.adjudicate(c.item);
    assert.equal(result.include, true, `${c.id} ${result.reason}`);
    assert.equal(result.evidenceClass, "record");
    assert.equal(result.gateStatus, "matched");
    assert.equal(result.error, false);
    assert.equal(result.matchedRuleId, c.id);
    assert.equal(result.categoryId, c.category);
    assert.equal(result.judgment.activeRuleCount, 4);
    assert.equal(port.calls.length, RECORD_LLM_IDS.length, "each distinct record reading is measured once");
    assert.equal(port.calls.some((call) => call.token.source !== "llm"), false);
    assert.equal(result.gateRecord.result.case.evidence.parts.find((part) => part.id === "summary").content, c.item.summary);
    const decision = asDecision(adj, result, c.item);
    assert.deepEqual(verifyContentDecision(decision, { trusted: trustFor(adj) }), { kind: "archived", issues: [] });
  }
});

test("a self-described news blog or vendor-hosted report cannot satisfy the approved-media branch", async () => {
  for (const [id, link] of [
    ["3-1", "https://ai-insider-blog.example/acme-raises"],
    ["4-1", "https://vendor.example/blog/ai-policy-recommendations"],
  ]) {
    const title = id === "3-1" ? "Acme raises a Series B" : "AI regulator adopts binding rule";
    const item = sampleItem({ title, link });
    const answers = id === "3-1"
      ? { ai_business_event: true, substantive_approved_news_report: true }
      : { ai_public_power_action: true, substantive_approved_news_report: true };
    const { adj } = makeAdjudicator({ answers, approvedNewsHosts: ["reuters.com"] });
    const result = await adj.adjudicate(item);
    assert.equal(result.include, false);
    assert.equal(result.gateStatus, "no_matching_rule");
    assert.equal(result.error, false);
    const verdict = result.judgment.verdicts.find((entry) => entry.ruleId === id);
    assert.equal(verdict.status, "fail");
  }
});

test("dispatch adjudication uses only dispatch readings and writes a record-free archive", async () => {
  const { adj, port } = makeAdjudicator({ answers: { concrete_firsthand_ai_information: true } });
  const item = sampleDispatch();
  const result = await adj.adjudicateDispatch(item);
  assert.equal(result.include, true, result.reason);
  assert.equal(result.evidenceClass, "dispatch");
  assert.equal(result.matchedRuleId, "5-1");
  assert.equal(result.categoryId, null);
  assert.equal(result.judgment.activeRuleCount, 1);
  assert.deepEqual(port.calls.map((call) => call.token.id), ["concrete_firsthand_ai_information"]);
  assert.deepEqual(port.calls[0].token.evidence, ["text"]);
  assert.equal(result.gateRecord.result.case.evidence.parts.find((part) => part.id === "text").content, item.text);
  assert.deepEqual(
    result.gateRecord.result.verdict.checks.map((check) => check.via).sort(),
    [
      "concrete_firsthand_ai_information",
      "dispatch_eligible_account",
      "dispatch_top_level_original",
    ],
  );
  const decision = asDispatchDecision(adj, result, item);
  assert.equal("categoryId" in decision, false);
  assert.equal(decision.evidenceClass, "dispatch");
  assert.equal(decision.ruleFingerprint, adj.dispatchRuleFingerprint);
  assert.deepEqual(verifyDispatchDecision(decision, { trusted: trustFor(adj) }), { kind: "archived", issues: [] });
  assert.deepEqual(verifyDecisionRecord(decision, { trusted: trustFor(adj) }), { kind: "archived", issues: [] });
});

test("dispatch external eligibility facts and the semantic text reading are independent requirements", async () => {
  const { adj } = makeAdjudicator({ answers: { concrete_firsthand_ai_information: true } });
  for (const item of [
    sampleDispatch({ accountEligible: false }),
    sampleDispatch({ referencedTweets: [{ type: "quoted", id: "999" }] }),
    sampleDispatch({ referencedTweets: [{ type: "replied_to", id: "999" }] }),
    sampleDispatch({ referencedTweets: [{ type: "retweeted", id: "999" }] }),
  ]) {
    const result = await adj.adjudicateDispatch(item);
    assert.equal(result.include, false);
    assert.equal(result.error, false);
    assert.equal(result.gateStatus, "no_matching_rule");
    assert.equal(result.gateRecord, null);
  }
  const { adj: opinion } = makeAdjudicator({ answers: { concrete_firsthand_ai_information: false } });
  const rejected = await opinion.adjudicateDispatch(sampleDispatch({ text: "AI will change everything; trust me." }));
  assert.equal(rejected.include, false);
  assert.equal(rejected.gateStatus, "no_matching_rule");
});

test("evidence bundles keep RSS observation and dispatch observation schemas separate", () => {
  const item = sampleItem({ summary: "Title copy", summarySource: "title" });
  const evidence = buildContentEvidence(item, buildObservedEvidence(item));
  assert.equal(evidence.parts.find((part) => part.id === "summary").content, null);
  assert.equal(evidence.parts.find((part) => part.id === "title").content, item.title);
  assert.equal(evidence.parts.find((part) => part.id === "linkHost").content, "acme.example");
  assert.deepEqual(
    evidence.parts.map((part) => part.id),
    ["title", "summary", "link", "linkHost", "pubDate", "sourceName"],
  );
  const dispatchEvidence = buildDispatchEvidence(sampleDispatch());
  assert.deepEqual(dispatchEvidence.parts.map((part) => part.id), [
    "text",
    "authorId",
    "handle",
    "role",
    "publishedAt",
    "url",
  ]);
  assert.equal("linkHost" in dispatchEvidence.parts, false);
  assert.equal("title" in dispatchEvidence.parts, false);
});

test("abstention is a retryable compact decision for records and dispatches, never an include", async () => {
  const record = makeAdjudicator({
    answers: { substantive_ai_release: true, maker_release_source: null },
  }).adj;
  const recordResult = await record.adjudicate(sampleItem());
  assert.equal(recordResult.include, false);
  assert.equal(recordResult.error, true);
  assert.equal(recordResult.gateStatus, "unknown");
  assert.equal(recordResult.gateRecord, null);
  const recordDecision = asDecision(record, recordResult);
  const verifiedRecord = verifyContentDecision(recordDecision, { trusted: trustFor(record) });
  assert.equal(verifiedRecord.kind, "compact");
  assert.deepEqual(verifiedRecord.issues, []);

  const dispatch = makeAdjudicator({ answers: { concrete_firsthand_ai_information: null } }).adj;
  const dispatchResult = await dispatch.adjudicateDispatch(sampleDispatch());
  assert.equal(dispatchResult.include, false);
  assert.equal(dispatchResult.error, true);
  assert.equal(dispatchResult.gateStatus, "unknown");
  const dispatchDecision = asDispatchDecision(dispatch, dispatchResult);
  const verifiedDispatch = verifyDispatchDecision(dispatchDecision, { trusted: trustFor(dispatch) });
  assert.equal(verifiedDispatch.kind, "compact");
  assert.deepEqual(verifiedDispatch.issues, []);
});

test("one passing rule plus another rule's unknown still waits; unknown is never priority-resolved", async () => {
  const { adj } = makeAdjudicator({
    answers: {
      substantive_ai_release: true,
      maker_release_source: true,
      new_ai_research_contribution: null,
    },
  });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.include, false);
  assert.equal(result.error, true);
  assert.equal(result.gateStatus, "unknown");
  assert.equal(result.gateRecord, null);
  const statuses = Object.fromEntries(result.judgment.verdicts.map((verdict) => [verdict.ruleId, verdict.status]));
  assert.equal(statuses["1-1"], "pass");
  assert.equal(statuses["2-1"], "unknown");
  assert.match(result.reason, /tentative pass/);
  const decision = asDecision(adj, result);
  assert.equal(verifyContentDecision(decision).kind, "compact");
  assert.deepEqual(verifyContentDecision(decision).issues, []);
});

test("multiple concrete passes resolve by public Research > Releases > Business > Policy precedence", async () => {
  const cases = [
    {
      expectedRule: "2-1",
      expectedCategory: "research",
      answers: {
        new_ai_research_contribution: true,
        original_research_artifact: true,
        substantive_ai_release: true,
        maker_release_source: true,
      },
    },
    {
      expectedRule: "1-1",
      expectedCategory: "releases",
      answers: {
        substantive_ai_release: true,
        maker_release_source: true,
        ai_business_event: true,
        first_party_business_source: true,
      },
    },
    {
      expectedRule: "3-1",
      expectedCategory: "business",
      answers: {
        ai_business_event: true,
        substantive_approved_news_report: true,
        ai_public_power_action: true,
        official_policy_action_source: true,
      },
      approvedNewsHosts: ["reuters.com"],
      item: sampleItem({ title: "Acme raises a Series B", link: "https://www.reuters.com/business/acme-series-b" }),
    },
  ];
  for (const c of cases) {
    const { adj } = makeAdjudicator({ answers: c.answers, approvedNewsHosts: c.approvedNewsHosts || [] });
    const item = c.item || sampleItem();
    const result = await adj.adjudicate(item);
    assert.equal(result.include, true, result.reason);
    assert.equal(result.error, false);
    assert.equal(result.gateStatus, "matched");
    assert.equal(result.matchedRuleId, c.expectedRule);
    assert.equal(result.categoryId, c.expectedCategory);
    assert.equal(result.judgment.verdicts.filter((verdict) => verdict.status === "pass").length, 2);
    assert.deepEqual(result.passingRuleIds, result.judgment.verdicts.filter((v) => v.status === "pass").map((v) => v.ruleId).sort());
    assert.equal(result.precedence.policy, "record-precedence-v1");
    assert.deepEqual(result.precedence.order, ["research", "releases", "business", "policy"]);
    const decision = asDecision(adj, result, item);
    assert.deepEqual(verifyContentDecision(decision, { trusted: trustFor(adj) }), { kind: "archived", issues: [] });
  }
});

test("all-fail records are final compact non-includes with no archive", async () => {
  const { adj } = makeAdjudicator({ answers: {} });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.include, false);
  assert.equal(result.error, false);
  assert.equal(result.gateStatus, "no_matching_rule");
  assert.equal(result.gateRecord, null);
  assert.equal(result.judgment.matchedRuleId, null);
  const decision = asDecision(adj, result);
  assert.deepEqual(verifyContentDecision(decision), { kind: "compact", issues: [] });
  assert.equal(decision.error, false);
});

test("ungrounded citation invalidates that reading and leaves the candidate unresolved", async () => {
  const fake = { value: true, evidence: [{ partId: "title", quote: "this text is not in the title" }] };
  const { adj } = makeAdjudicator({
    answers: {
      substantive_ai_release: { output: fake },
      maker_release_source: true,
      ai_business_event: true,
      first_party_business_source: true,
    },
  });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.gateStatus, "unknown");
  assert.equal(result.include, false);
  assert.equal(result.gateRecord, null);
  const verdict = result.judgment.verdicts.find((entry) => entry.ruleId === "1-1");
  const failed = verdict.resolutions.find((resolution) => resolution.tokenId === "substantive_ai_release");
  assert.equal(failed.invalidAttempts, 1);
  assert.deepEqual(failed.failures, { ungrounded_citation: 1 });
});

test("provider-reported model version drift is instrument drift, never an accepted reading", async () => {
  const port = scriptedPort({ substantive_ai_release: true, maker_release_source: true }, { version: "different-model-snapshot" });
  const { adj } = makeAdjudicator({ port });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.include, false);
  assert.equal(result.gateStatus, "unknown");
  assert.match(result.reason, /instrument_drift|version_drift/);
  assert.equal(result.judgment.verdicts.find((verdict) => verdict.ruleId === "1-1").status, "unknown");
});

test("zero active rules is supported in both classes with no model, transport, or network requirement", async () => {
  for (const opts of [{ env: {}, items: [] }, { env: {}, items: [], port: { read() { throw new Error("must not call port"); } } }]) {
    const adj = createContentAdjudicator(opts);
    assert.deepEqual(adj.activeRuleIds, []);
    assert.deepEqual(adj.dispatchActiveRuleIds, []);
    const recordResult = await adj.adjudicate(sampleItem());
    assert.equal(recordResult.include, false);
    assert.equal(recordResult.error, false);
    assert.equal(recordResult.gateStatus, "no_matching_rule");
    assert.equal(recordResult.judgment.activeRuleCount, 0);
    assert.equal(recordResult.judgment.planDigest, null);
    assert.equal(recordResult.judgment.rulebookDigest, adj.rulebookDigest);
    assert.deepEqual(recordResult.judgment.verdicts, []);
    assert.equal(recordResult.gateRecord, null);
    assert.deepEqual(verifyContentDecision(asDecision(adj, recordResult)), { kind: "compact", issues: [] });

    const dispatchResult = await adj.adjudicateDispatch(sampleDispatch());
    assert.equal(dispatchResult.include, false);
    assert.equal(dispatchResult.error, false);
    assert.equal(dispatchResult.evidenceClass, "dispatch");
    assert.equal(dispatchResult.judgment.activeRuleCount, 0);
    assert.equal(dispatchResult.judgment.planDigest, null);
    const dispatchDecision = asDispatchDecision(adj, dispatchResult);
    assert.deepEqual(verifyDispatchDecision(dispatchDecision), { kind: "compact", issues: [] });
  }
});

test("a subset rulebook compiles after revocation and an invalid active rule fails before any port call", async () => {
  const { items } = loadActiveRules(path.join(ROOT, "rules"));
  const subset = items.filter((item) => item.id === "1-1");
  const { adj, port } = makeAdjudicator({ items: subset, answers: {} });
  assert.deepEqual(adj.activeRuleIds, ["1-1"]);
  assert.deepEqual(adj.dispatchActiveRuleIds, []);
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.gateStatus, "no_matching_rule");
  assert.equal(result.judgment.activeRuleCount, 1);
  assert.ok(result.judgment.planDigest);
  assert.deepEqual(
    [...new Set(port.calls.map((call) => call.token.id))].sort(),
    ["maker_release_source", "substantive_ai_release"],
  );
  const dispatchResult = await adj.adjudicateDispatch(sampleDispatch());
  assert.equal(dispatchResult.gateStatus, "no_matching_rule");
  assert.equal(dispatchResult.judgment.activeRuleCount, 0);

  const spy = { calls: 0, async read() { this.calls++; throw new Error("must not run"); } };
  assert.throws(
    () => createContentAdjudicator({ env: ENV, items: [{ ...items[0], body: "Broken law without a gate." }], port: spy }),
    /1-1.*missing_executable_gate/,
  );
  assert.equal(spy.calls, 0);
});

test("multi-sample policy derives distinct seeds and requires unanimity; a split leaves unknown", async () => {
  const { adj, port } = makeAdjudicator({
    samplesPerJudge: 3,
    answers: { substantive_ai_release: true, maker_release_source: true },
  });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.include, true);
  assert.equal(port.calls.length, RECORD_LLM_IDS.length * 3);
  assert.deepEqual([...new Set(port.calls.map((call) => call.sampleIndex))].sort(), [0, 1, 2]);
  assert.equal(new Set(port.calls.map((call) => call.profile.params.seed)).size, 3);
  assert.equal(port.calls.some((call) => call.profile.params.seed === 17), false, "base seed is not directly reused");
  assert.equal(
    port.calls.every((call) => call.profile.id === CONTENT_PROFILE_ID && call.profile.version === CONTENT_PROFILE_VERSION),
    true,
  );
  assert.equal(
    result.gateRecord.result.resolutions.find((resolution) => resolution.tokenId === "substantive_ai_release").summary.concreteReadings,
    3,
  );

  const splitPort = {
    async read(request) {
      const id = request.token.id;
      const trueFor = ["substantive_ai_release", "maker_release_source"].includes(id);
      const value = trueFor ? request.sampleIndex !== 2 : false;
      return {
        actualModelVersion: "fake-v1",
        output: { value, evidence: [{ partId: "title", quote: "Acme Model 2" }] },
      };
    },
  };
  const { adj: split } = makeAdjudicator({ samplesPerJudge: 3, port: splitPort });
  const out = await split.adjudicate(sampleItem());
  assert.equal(out.include, false);
  assert.equal(out.gateStatus, "unknown");
  assert.equal(out.gateRecord, null);
});

test("deduplicating port shares identical in-flight requests only", async () => {
  let calls = 0;
  const wrapped = createDeduplicatingPort({
    async read(req) {
      calls++;
      await Promise.resolve();
      return req.id;
    },
  });
  const [a, b, c] = await Promise.all([
    wrapped.read({ id: "same" }),
    wrapped.read({ id: "same" }),
    wrapped.read({ id: "different" }),
  ]);
  assert.equal(calls, 2);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("the real OpenAI-compatible adapter pins prompt, profile, schema and reported model version", async () => {
  const requests = [];
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body, headers: init.headers });
    const system = body.messages.map((message) => message.content).join("\n");
    const trueIds = ["substantive_ai_release", "maker_release_source"];
    const id = trueIds.find((candidate) => system.includes(`Token id: ${candidate}`));
    const content = JSON.stringify({
      value: Boolean(id),
      evidence: [{ partId: "title", quote: "Acme Model 2 released" }],
    });
    return new Response(JSON.stringify({
      model: "fake-v1",
      choices: [{ finish_reason: "stop", message: { content } }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const adj = createContentAdjudicator({
    env: {
      LLM_MODEL: "fake-model",
      LLM_MODEL_VERSION: "fake-v1",
      LLM_BASE_URL: "https://llm.example/v1",
      LLM_API_KEY: "test-secret",
    },
    fetch: fakeFetch,
  });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.include, true);
  assert.equal(result.matchedRuleId, "1-1");
  assert.equal(requests.length, RECORD_LLM_IDS.length);
  assert.equal(requests.every((request) => request.url === "https://llm.example/v1/chat/completions"), true);
  assert.equal(requests.every((request) => request.body.model === "fake-model" && request.body.temperature === 0), true);
  assert.equal(requests.every((request) => Number.isInteger(request.body.seed) && request.body.seed !== 17), true);
  assert.equal(new Set(requests.map((request) => request.body.seed)).size, 1);
  assert.equal(requests.every((request) => request.headers.authorization === "Bearer test-secret"), true);
  assert.equal(requests.some((request) => request.body.response_format?.type === "json_object"), true);
});

test("verifier binds record category/archive/rulebook and separate dispatch snapshot/rulebook; tampering fails", async () => {
  const record = makeAdjudicator({
    answers: { substantive_ai_release: true, maker_release_source: true },
  }).adj;
  const recordResult = await record.adjudicate(sampleItem());
  const decision = asDecision(record, recordResult);
  const trusted = trustFor(record);
  const clone = () => JSON.parse(JSON.stringify(decision));
  assert.deepEqual(verifyContentDecision(clone(), { trusted }), { kind: "archived", issues: [] });

  const titleTamper = clone();
  titleTamper.title = "A completely different headline";
  assert.match(verifyContentDecision(titleTamper, { trusted }).issues.join("\n"), /archived evidence part: title/);
  const categoryTamper = clone();
  categoryTamper.categoryId = "research";
  assert.match(verifyContentDecision(categoryTamper, { trusted }).issues.join("\n"), /categoryId/);
  const digestTamper = clone();
  digestTamper.gateRecord.result.case.evidence.parts[1].content = "forged";
  assert.ok(verifyContentDecision(digestTamper, { trusted }).issues.length > 0);
  const missingArchive = clone();
  delete missingArchive.gateRecord;
  assert.match(verifyContentDecision(missingArchive, { trusted }).issues.join("\n"), /missing its self-contained gateRecord/);
  const priorityTamper = JSON.parse(JSON.stringify(
    asDecision(record, await makeAdjudicator({
      answers: {
        substantive_ai_release: true,
        maker_release_source: true,
        ai_business_event: true,
        first_party_business_source: true,
      },
    }).adj.adjudicate(sampleItem())),
  ));
  assert.equal(priorityTamper.matchedRuleId, "1-1");
  priorityTamper.matchedRuleId = "3-1";
  priorityTamper.judgment.matchedRuleId = "3-1";
  priorityTamper.categoryId = "business";
  assert.match(verifyContentDecision(priorityTamper, { trusted }).issues.join("\n"), /declared record precedence/);
  const wrongRecordTrust = { ...trusted, rulebook: { ...trusted.rulebook, digest: "sha256:unapproved" } };
  assert.ok(verifyContentDecision(clone(), { trusted: wrongRecordTrust }).issues.some((issue) => issue.includes("trusted compiled rulebook")));
  assert.deepEqual(verifyContentDecision({ include: false, promptVersion: 5 }), { kind: "legacy", issues: [] });

  const dispatch = makeAdjudicator({ answers: { concrete_firsthand_ai_information: true } }).adj;
  const dispatchResult = await dispatch.adjudicateDispatch(sampleDispatch());
  const dispatchDecision = asDispatchDecision(dispatch, dispatchResult);
  const dispatchTrusted = trustFor(dispatch);
  const dispatchClone = () => JSON.parse(JSON.stringify(dispatchDecision));
  assert.deepEqual(verifyDispatchDecision(dispatchClone(), { trusted: dispatchTrusted }), { kind: "archived", issues: [] });
  assert.match(verifyContentDecision(dispatchClone()).issues.join("\n"), /evidenceClass must be record/);

  const textTamper = dispatchClone();
  textTamper.text = "A different statement";
  assert.match(verifyDispatchDecision(textTamper, { trusted: dispatchTrusted }).issues.join("\n"), /archived evidence part: text/);
  const linksTamper = dispatchClone();
  linksTamper.links = ["https://forged.example/"];
  assert.match(verifyDispatchDecision(linksTamper, { trusted: dispatchTrusted }).issues.join("\n"), /observedEvidence/);
  const roleTamper = dispatchClone();
  roleTamper.role = "institution";
  assert.match(verifyDispatchDecision(roleTamper, { trusted: dispatchTrusted }).issues.join("\n"), /archived evidence part: role/);
  const categoryInjected = dispatchClone();
  categoryInjected.categoryId = "policy";
  assert.match(verifyDispatchDecision(categoryInjected, { trusted: dispatchTrusted }).issues.join("\n"), /must not carry a record categoryId/);
  const wrongDispatchTrust = { ...dispatchTrusted, dispatchRulebook: { ...dispatchTrusted.dispatchRulebook, digest: "sha256:unapproved" } };
  assert.ok(verifyDispatchDecision(dispatchClone(), { trusted: wrongDispatchTrust }).issues.some((issue) => issue.includes("trusted compiled dispatch rulebook")));
});

test("config normalization validates URL/samples/timeout without touching the network", () => {
  assert.equal(
    createContentAdjudicator({ env: { ...ENV, LLM_BASE_URL: "https://x.example/" }, port: scriptedPort() }).modelVersion,
    "fake-v1",
  );
  assert.throws(() => createContentAdjudicator({ env: {}, port: scriptedPort() }), /requires LLM_MODEL/);
  assert.throws(() => createContentAdjudicator({ env: { ...ENV, CANONPROOF_SAMPLES: "10" }, port: scriptedPort() }), /1 through 9/);
  assert.throws(
    () => createContentAdjudicator({ env: { ...ENV, CANONPROOF_TIMEOUT_MS: "99" }, port: scriptedPort() }),
    /1000 through 300000/,
  );
  assert.throws(() => defineContentSchema(0), /1 through 9/);
  assert.throws(() => defineContentSchema(1, "invalid"), /unknown evidence class/);
});
