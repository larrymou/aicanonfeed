import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CONTENT_PROFILE_ID,
  CONTENT_PROFILE_VERSION,
  createContentAdjudicator,
  createDeduplicatingPort,
  buildContentEvidence,
  compileContentJudgment,
} from "../lib/canonproof/content-adjudicator.mjs";
import {
  CONTENT_RULEBOOK_VERSION,
  compileContentRulebook,
  defineContentSchema,
  CONTENT_LLM_TOKENS,
} from "../lib/canonproof/content-rulebook.mjs";
import {
  CONTENT_TOKEN_IDS,
  CONTENT_EXTERNAL_TOKENS,
} from "../lib/content-catalog.mjs";
import { parseExecutableGate, formatExecutableGate } from "../lib/executable-gate.mjs";
import { buildObservedEvidence, isRepoUrl } from "../lib/observations.mjs";
import { buildContentReviewRecord } from "../lib/content-record.mjs";
import { loadActiveRules } from "../lib/rules.mjs";
import { verifyContentDecision } from "../lib/canonproof/verify-decision.mjs";

const ROOT = process.cwd();
const ENV = { LLM_MODEL: "fake-model", LLM_MODEL_VERSION: "fake-v1" };
const ALL_TOKENS = Object.keys(CONTENT_LLM_TOKENS);
const compiledTrusted = (samplesPerJudge = 1) =>
  compileContentJudgment({
    config: { model: ENV.LLM_MODEL, modelVersion: ENV.LLM_MODEL_VERSION },
    samplesPerJudge,
  });

function sampleItem(overrides = {}) {
  return {
    urlHash: "abc123",
    title: "Acme Model 2 released",
    summary: "Acme released Acme Model 2 with image input and tool use.",
    summarySource: "summary",
    link: "https://acme.example/blog/model-2",
    pubDate: "2026-12-22T00:00:00.000Z",
    sourceName: "Acme",
    ...overrides,
  };
}

/** Deterministic scripted transport. `answers[id]` is boolean, null (abstain), or an override object. */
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
      const part = request.evidence.parts.find((p) => kinds.includes(p.kind) && typeof p.content === "string" && p.content);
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

function makeAdjudicator({ answers = {}, samplesPerJudge = 1, items, env = ENV, version, port } = {}) {
  const injected = port ?? scriptedPort(answers, { version: version ?? env.LLM_MODEL_VERSION ?? "fake-v1" });
  return {
    port: injected,
    adj: createContentAdjudicator({
      env,
      port: injected,
      ...(items ? { items } : {}),
      ...(samplesPerJudge ? { samplesPerJudge } : {}),
    }),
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
    decidedAt: "2026-12-22T00:00:00.000Z",
  });
}

test("catalog compiles the five redesigned active rules without a hand-maintained rule-id table", () => {
  assert.equal(CONTENT_RULEBOOK_VERSION, 2);
  assert.equal(CONTENT_EXTERNAL_TOKENS.length, 1);
  assert.equal(CONTENT_TOKEN_IDS.size, 12);
  assert.equal(ALL_TOKENS.length, 11);
  const { items, groups, skipped } = loadActiveRules(path.join(ROOT, "rules"));
  assert.equal(skipped.length, 0);
  assert.equal(groups.length, 5);
  assert.equal(items.length, 5);
  const compiled = compileContentRulebook({ items, samplesPerJudge: 1 });
  assert.equal(compiled.rulebook.gates.length, 5);
  const byId = new Map(compiled.rulebook.gates.map((rule) => [rule.id, rule]));
  assert.deepEqual(byId.get("1-1").all.map((c) => c.fact), [
    "specific_ai_model_named",
    "new_model_release",
    "official_owner_release_source",
  ]);
  assert.equal(byId.get("1-1").any.length, 0);
  assert.deepEqual(byId.get("2-1").all.map((c) => c.fact), [
    "new_ai_research_result",
    "original_research_artifact_link",
  ]);
  assert.deepEqual(byId.get("3-1").all.map((c) => c.fact), [
    "ai_industry_business_event",
    "industry_event_evidence_link",
  ]);
  assert.deepEqual(byId.get("4-1").all.map((c) => c.fact), [
    "ai_government_policy_action",
    "policy_action_source_link",
  ]);
  const tools = byId.get("5-1");
  assert.deepEqual(tools.all.map((c) => c.fact), ["open_source_ai_tool_release"]);
  assert.deepEqual(tools.optional, ["repo_link", "official_tool_source_link"]);
  assert.deepEqual(tools.any.map((branch) => branch.map((c) => c.fact)), [
    ["repo_link"],
    ["official_tool_source_link"],
  ]);
  assert.equal(compiled.categoryByRuleId.get("1-1"), "model-releases");
  assert.equal(compiled.categoryByRuleId.get("5-1"), "tools-oss");
  assert.equal(compiled.schema.tokens.specific_ai_model_named.source, "llm");
  assert.equal(compiled.schema.tokens.repo_link.source, "external");
  // The schema covers the declared catalog, and seed prose excludes page-fetch facts.
  assert.equal(Object.keys(compiled.schema.tokens).length, 12);
  for (const item of items) {
    assert.equal(item.version, 1);
    assert.match(item.body, /### Executable gate/);
    assert.doesNotMatch(item.body, /page_author|linked_page|has_publication_date/);
  }
});

test("rule compilation is dynamic yet rejects missing, malformed, empty, duplicate or unknown gates before calls", () => {
  const { items } = loadActiveRules(path.join(ROOT, "rules"));
  const base = items.find((it) => it.id === "1-1");
  const custom = (id, body) => ({ ...base, id, body });
  const prose = "Include a named model released by its owner on an official blog post.";
  assert.throws(() => compileContentRulebook({ items: [custom("9-9", prose)] }), /9-9.*missing_executable_gate/);
  assert.throws(() => compileContentRulebook({ items: [custom("9-9", `${prose}\n\n${formatExecutableGate({ all: ["not_in_catalog"] })}`)] }), /9-9.*unknown_token/);
  assert.throws(() => compileContentRulebook({ items: [custom("9-9", `${prose}\n\n### Executable gate\n\n\`\`\`json\n{"all": [}\n\`\`\``)] }), /9-9.*invalid_gate/);
  assert.throws(() => compileContentRulebook({ items: [custom("9-9", `${prose}\n\n### Executable gate\n\n\`\`\`json\n{"all":["repo_link","repo_link"]}\n\`\`\``)] }), /9-9.*invalid_gate/);
  assert.throws(() => compileContentRulebook({ items: [custom("9-9", `${prose}\n\n### Executable gate\n\n\`\`\`json\n{"all":[],"any":[]}\n\`\`\``)] }), /9-9.*invalid_gate/);
  assert.throws(() => compileContentRulebook({ items: [custom("9-9", `${prose}\n\n### Executable gate\n\n\`\`\`json\n{"all":["repo_link"],"none":["repo_link"]}\n\`\`\``)] }), /9-9.*invalid_gate/);
  const valid = compileContentRulebook({
    items: [custom("9-9", `${prose}\n\n${formatExecutableGate({ all: ["new_model_release"], any: [["repo_link"], ["official_tool_source_link"]] })}`)],
  });
  assert.equal(valid.rulebook.gates.length, 1);
  assert.equal(valid.rulebook.gates[0].id, "9-9");
  assert.deepEqual(valid.categoryByRuleId.get("9-9"), base.category);
});

test("executable gate grammar keeps prose intact, accepts all/any, and rejects ambiguous shapes", () => {
  const text = "Include an item only under the declared policy conditions.";
  const parsed = parseExecutableGate(`${text}\n\n${formatExecutableGate({ all: ["new_model_release"], any: [["repo_link", "official_tool_source_link"]] })}`, { knownTokens: CONTENT_TOKEN_IDS });
  assert.equal(parsed.ok, undefined, "a valid parse returns the normalized gate directly");
  assert.deepEqual(parsed.all, ["new_model_release"]);
  assert.deepEqual(parsed.any, [["repo_link", "official_tool_source_link"]]);
  assert.equal(parseExecutableGate(`${text}\n\n${formatExecutableGate({ all: ["repo_link"] })}\n\n### Extra\nmore`, { knownTokens: CONTENT_TOKEN_IDS }).ok, false);
  assert.equal(parseExecutableGate(`${text}\n\n### Executable gate\n\n\`\`\`json\n{"all":["repo_link","repo_link"]}\n\`\`\``).code, "invalid_gate");
  assert.equal(parseExecutableGate(`${text}\n\n\`\`\`json\n{"all":["repo_link"]}\n\`\`\``).code, "missing_executable_gate");
});

test("each category has a positive end-to-end path, archive and bound verifier acceptance", async () => {
  const cases = [
    {
      id: "1-1", category: "model-releases", item: sampleItem(),
      answers: { specific_ai_model_named: true, new_model_release: true, official_owner_release_source: true },
    },
    {
      id: "2-1", category: "research",
      item: sampleItem({ title: "A new reasoning method", link: "https://arxiv.org/abs/2612.00001", summary: "Paper reports original benchmark results." }),
      answers: { new_ai_research_result: true, original_research_artifact_link: true },
    },
    {
      id: "3-1", category: "industry",
      item: sampleItem({ title: "Acme raises a Series B", link: "https://acme.example/news/series-b" }),
      answers: { ai_industry_business_event: true, industry_event_evidence_link: true },
    },
    {
      id: "4-1", category: "policy",
      item: sampleItem({ title: "Regulator adopts binding AI rule", link: "https://regulator.example/order-1" }),
      answers: { ai_government_policy_action: true, policy_action_source_link: true },
    },
    {
      id: "5-1", category: "tools-oss",
      item: sampleItem({ title: "Acme Agent v1.0 released", link: "https://github.com/acme/agent" }),
      answers: { open_source_ai_tool_release: true, official_tool_source_link: false },
    },
  ];
  for (const c of cases) {
    const { adj, port } = makeAdjudicator({ answers: c.answers });
    assert.equal(adj.samplesPerJudge, 1);
    assert.equal(adj.rulebookVersion, 2);
    assert.ok(adj.promptDigest.startsWith("sha256:"));
    const result = await adj.adjudicate(c.item);
    assert.equal(result.include, true, c.id + " " + result.reason);
    assert.equal(result.gateStatus, "matched");
    assert.equal(result.error, false);
    assert.equal(result.matchedRuleId, c.id);
    assert.equal(result.categoryId, c.category);
    assert.equal(port.calls.length, ALL_TOKENS.length, "each distinct reading is measured once for a one-sample item");
    assert.equal(result.judgment.activeRuleCount, 5);
    const decision = asDecision(adj, result, c.item);
    const trusted = {
      ...compiledTrusted(),
      model: adj.model,
      modelVersion: adj.modelVersion,
      engine: adj.engine,
      version: adj.version,
      rulebookVersion: adj.rulebookVersion,
      ruleFingerprint: adj.ruleFingerprint,
    };
    assert.deepEqual(verifyContentDecision(decision, { trusted }), { kind: "archived", issues: [] });
    assert.equal(result.evidenceCitations.length > 0, true);
    assert.equal(result.gateRecord.result.case.evidence.parts[1].content, c.item.summary);
  }
});

test("5-1 also accepts an official non-code-host link and rejects unrelated links", async () => {
  const item = sampleItem({ title: "Acme Agent v1.0 released", link: "https://acme.example/agent" });
  const { adj, port } = makeAdjudicator({
    answers: { open_source_ai_tool_release: true, official_tool_source_link: true },
  });
  const passed = await adj.adjudicate(item);
  assert.equal(passed.include, true);
  assert.equal(passed.matchedRuleId, "5-1");
  assert.equal(isRepoUrl(item.link), false);
  assert.equal(port.calls.length, 11);

  const { adj: second } = makeAdjudicator({ answers: { open_source_ai_tool_release: true } });
  const rejected = await second.adjudicate(item);
  assert.equal(rejected.include, false);
  assert.equal(rejected.error, false);
  assert.equal(rejected.gateStatus, "no_matching_rule");
  assert.match(rejected.reason, /5-1 fail/);
});

test("evidence bundle records observed RSS metadata and treats title-only fallback summary as absent", () => {
  const item = sampleItem({ summary: "Title copy", summarySource: "title" });
  const evidence = buildContentEvidence(item, buildObservedEvidence(item));
  assert.equal(evidence.parts.find((p) => p.id === "summary").content, null);
  assert.equal(evidence.parts.find((p) => p.id === "title").content, item.title);
  assert.equal(evidence.parts.find((p) => p.id === "linkHost").content, "acme.example");
  assert.deepEqual(
    buildContentEvidence(sampleItem()).parts.map((p) => p.id),
    ["title", "summary", "link", "linkHost", "pubDate", "sourceName"],
  );
});

test("abstention is retryable compact output, never an include or a verified archive", async () => {
  const { adj } = makeAdjudicator({
    answers: { specific_ai_model_named: true, new_model_release: true, official_owner_release_source: null },
  });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.include, false);
  assert.equal(result.error, true);
  assert.equal(result.gateStatus, "unknown");
  assert.equal(result.gateRecord, null);
  assert.equal(result.matchedRuleId, null);
  assert.equal(result.judgment.matchedRuleId, null);
  const decision = asDecision(adj, result);
  const verified = verifyContentDecision(decision, {
    trusted: {
      ...compiledTrusted(),
      ...Object.fromEntries(["model", "modelVersion", "engine", "version", "rulebookVersion", "ruleFingerprint"].map((k) => [k, adj[k]])),
    },
  });
  assert.equal(verified.kind, "compact");
  assert.deepEqual(verified.issues, []);
  assert.ok(decision.error);
  assert.equal(decision.evidenceCitations.length > 0, true);
});

test("one passing rule plus another rule's unknown is not final: no include and no archive", async () => {
  const { adj } = makeAdjudicator({
    answers: {
      specific_ai_model_named: true,
      new_model_release: true,
      official_owner_release_source: true,
      new_ai_research_result: null,
    },
  });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.include, false);
  assert.equal(result.error, true);
  assert.equal(result.gateStatus, "unknown");
  assert.equal(result.gateRecord, null);
  const statuses = Object.fromEntries(result.judgment.verdicts.map((v) => [v.ruleId, v.status]));
  assert.equal(statuses["1-1"], "pass");
  assert.equal(statuses["2-1"], "unknown");
  assert.match(result.reason, /tentative pass/);
  const decision = asDecision(adj, result);
  assert.equal(verifyContentDecision(decision).kind, "compact");
  assert.deepEqual(verifyContentDecision(decision).issues, []);
});

test("two rules passing is a retryable rule_conflict with no indexable include", async () => {
  const { adj } = makeAdjudicator({
    answers: {
      specific_ai_model_named: true,
      new_model_release: true,
      official_owner_release_source: true,
      ai_industry_business_event: true,
      industry_event_evidence_link: true,
    },
  });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.include, false);
  assert.equal(result.error, true);
  assert.equal(result.gateStatus, "rule_conflict");
  assert.equal(result.gateRecord, null);
  assert.equal(result.judgment.verdicts.filter((v) => v.status === "pass").length, 2);
  const decision = asDecision(adj, result);
  assert.deepEqual(verifyContentDecision(decision), { kind: "compact", issues: [] });
  assert.match(result.reason, /1-1 and 3-1/);
});

test("all-fail records a final non-include and needs no archive", async () => {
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

test("an ungrounded quote invalidates that reading and leaves the item unresolved without archive", async () => {
  const fake = { value: true, evidence: [{ partId: "title", quote: "this text is not in the title" }] };
  const { adj } = makeAdjudicator({
    answers: { new_model_release: { output: fake }, specific_ai_model_named: true },
  });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.gateStatus, "unknown");
  assert.equal(result.include, false);
  assert.equal(result.gateRecord, null);
  const v = result.judgment.verdicts.find((x) => x.ruleId === "1-1");
  const failed = v.resolutions.find((r) => r.tokenId === "new_model_release");
  assert.equal(failed.invalidAttempts, 1);
  assert.deepEqual(failed.failures, { ungrounded_citation: 1 });
});

test("a wrong provider-reported model version is instrument drift, never an accepted reading", async () => {
  const port = scriptedPort({ new_model_release: true }, { version: "different-model-snapshot" });
  const { adj } = makeAdjudicator({ port });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.include, false);
  assert.equal(result.gateStatus, "unknown");
  assert.match(result.reason, /instrument_drift|version_drift/);
  assert.equal(result.judgment.verdicts.find((v) => v.ruleId === "1-1").status, "unknown");
});

test("zero active rules is a supported final state with no model, transport or network requirement", async () => {
  for (const opts of [{ env: {}, items: [] }, { env: {}, items: [], port: { read() { throw new Error("must not call port"); } } }]) {
    const adj = createContentAdjudicator(opts);
    assert.deepEqual(adj.activeRuleIds, []);
    const result = await adj.adjudicate(sampleItem());
    assert.equal(result.include, false);
    assert.equal(result.error, false);
    assert.equal(result.gateStatus, "no_matching_rule");
    assert.equal(result.judgment.activeRuleCount, 0);
    assert.equal(result.judgment.planDigest, null);
    assert.equal(result.judgment.rulebookDigest, adj.rulebookDigest);
    assert.deepEqual(result.judgment.verdicts, []);
    assert.equal(result.gateRecord, null);
    assert.equal(result.evidenceCitations.length, 0);
    const decision = asDecision(adj, result);
    assert.deepEqual(verifyContentDecision(decision), { kind: "compact", issues: [] });
  }
});

test("a subset rulebook compiles after revocation and an invalid active rule fails before any port call", async () => {
  const { items } = loadActiveRules(path.join(ROOT, "rules"));
  const subset = items.filter((it) => it.id === "5-1");
  const { adj, port } = makeAdjudicator({ items: subset, answers: {} });
  assert.deepEqual(adj.activeRuleIds, ["5-1"]);
  const result = await adj.adjudicate(sampleItem({ link: "https://github.com/acme/agent" }));
  assert.equal(result.gateStatus, "no_matching_rule");
  assert.equal(result.judgment.activeRuleCount, 1);
  assert.ok(result.judgment.planDigest);
  assert.equal(result.gateRecord, null);
  assert.deepEqual(
    [...new Set(port.calls.map((c) => c.token.id))].sort(),
    ["official_tool_source_link", "open_source_ai_tool_release"],
  );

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
    answers: {
      specific_ai_model_named: true,
      new_model_release: true,
      official_owner_release_source: true,
    },
  });
  const result = await adj.adjudicate(sampleItem());
  assert.equal(result.include, true);
  assert.equal(port.calls.length, ALL_TOKENS.length * 3);
  assert.deepEqual([...new Set(port.calls.map((c) => c.sampleIndex))].sort(), [0, 1, 2]);
  assert.equal(new Set(port.calls.map((c) => c.profile.params.seed)).size, 3);
  assert.equal(port.calls.some((c) => c.profile.params.seed === 17), false, "base seed is not directly reused");
  assert.equal(port.calls.every((c) => c.profile.id === CONTENT_PROFILE_ID && c.profile.version === CONTENT_PROFILE_VERSION), true);
  assert.equal(result.gateRecord.result.resolutions.find((r) => r.tokenId === "specific_ai_model_named").summary.concreteReadings, 3);

  const splitPort = {
    async read(request) {
      const id = request.token.id;
      const trueFor = ["specific_ai_model_named", "new_model_release", "official_owner_release_source"].includes(id);
      const value = trueFor ? request.sampleIndex !== 2 : false;
      return {
        actualModelVersion: "fake-v1",
        output: {
          value,
          evidence: value ? [{ partId: "title", quote: "Acme Model 2" }] : [{ partId: "title", quote: "Acme Model 2" }],
        },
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
    const system = body.messages.map((m) => m.content).join("\n");
    const trueIds = ["specific_ai_model_named", "new_model_release", "official_owner_release_source"];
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
  assert.equal(requests.length, 11);
  assert.equal(requests.every((r) => r.url === "https://llm.example/v1/chat/completions"), true);
  assert.equal(requests.every((r) => r.body.model === "fake-model" && r.body.temperature === 0), true);
  assert.equal(requests.every((r) => Number.isInteger(r.body.seed) && r.body.seed !== 17), true);
  assert.equal(new Set(requests.map((r) => r.body.seed)).size, 1);
  assert.equal(requests.every((r) => r.headers.authorization === "Bearer test-secret"), true);
  assert.equal(requests.some((r) => r.body.response_format?.type === "json_object"), true);
  assert.ok(result.include);
});

test("offline verifier binds display fields, category, archive and rulebook; legacy stays unverified", async () => {
  const { adj } = makeAdjudicator({
    answers: { specific_ai_model_named: true, new_model_release: true, official_owner_release_source: true },
  });
  const result = await adj.adjudicate(sampleItem());
  const decision = asDecision(adj, result);
  const trusted = {
    ...compiledTrusted(),
    model: adj.model,
    modelVersion: adj.modelVersion,
    engine: adj.engine,
    version: adj.version,
    rulebookVersion: adj.rulebookVersion,
    ruleFingerprint: adj.ruleFingerprint,
  };
  const clone = () => JSON.parse(JSON.stringify(decision));

  const ok = verifyContentDecision(clone(), { trusted });
  assert.equal(ok.kind, "archived");
  assert.deepEqual(ok.issues, []);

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

  const unknownArchive = clone();
  unknownArchive.judgment.status = "unknown";
  unknownArchive.gateStatus = "unknown";
  unknownArchive.error = true;
  unknownArchive.include = false;
  assert.ok(verifyContentDecision(unknownArchive, { trusted }).issues.length > 0);

  assert.deepEqual(verifyContentDecision({ include: false, promptVersion: 5 }), { kind: "legacy", issues: [] });
  assert.match(verifyContentDecision({ judgmentEngine: "@canon/proof", judgment: null }).issues.join("\n"), /missing its compact judgment/);

  const wrongTrust = { ...trusted, rulebook: { ...trusted.rulebook, digest: "sha256:unapproved" } };
  const rejected = verifyContentDecision(clone(), { trusted: wrongTrust });
  assert.ok(rejected.issues.some((i) => i.includes("trusted compiled rulebook")));
});

test("config normalization validates URL/samples/timeout without touching the network", () => {
  assert.equal(createContentAdjudicator({ env: { ...ENV, LLM_BASE_URL: "https://x.example/" }, port: scriptedPort() }).modelVersion, "fake-v1");
  assert.throws(() => createContentAdjudicator({ env: {}, port: scriptedPort() }), /requires LLM_MODEL/);
  assert.throws(() => createContentAdjudicator({ env: { ...ENV, CANONPROOF_SAMPLES: "10" }, port: scriptedPort() }), /1 through 9/);
  assert.throws(() => createContentAdjudicator({ env: { ...ENV, CANONPROOF_TIMEOUT_MS: "99" }, port: scriptedPort() }), /1000 through 300000/);
  assert.throws(() => defineContentSchema(0), /1 through 9/);
});
