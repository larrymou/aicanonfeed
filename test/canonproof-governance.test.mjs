/**
 * Governance pre-review through the CanonProof v0.4 Gate. A scripted
 * JudgePort keeps all tests offline; CanonProof performs real validation,
 * grounding, resolution, archive verification and deterministic verdicts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GATE_TOKEN_PARSER_REF,
  GATE_TOKEN_PROMPT_ID,
  GATE_TOKEN_PROMPT_VERSION,
  canonicalDigest,
  deriveSampleSeed,
  gateTokenOutputSchemaRef,
  templatePromptDigest,
  verifyGateRecord,
} from "@canon/proof";
import {
  GOVERNANCE_RULE_ID,
  META_RULES_SOURCE_DIGEST,
  META_RULE_TOKENS,
  compileGovernanceRulebook,
} from "../lib/canonproof/governance-rulebook.mjs";
import {
  GOVERNANCE_BASE_SEED,
  buildGovernanceEvidence,
  createGovernanceAdjudicator,
} from "../lib/canonproof/governance-adjudicator.mjs";
import { verifyDecisionRecord, verifyGovernanceDecision } from "../lib/canonproof/verify-decision.mjs";
import { evaluateProposalBody, buildRuleFile, parseFrontmatter, loadActiveRules } from "../lib/rules.mjs";
import { formatExecutableGate } from "../lib/executable-gate.mjs";
import { compileContentRulebook } from "../lib/canonproof/content-rulebook.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const META_RULES = fs.readFileSync(path.join(ROOT, "lib", "meta-rules.md"), "utf8");
const MODEL = "fixture-provider/governance-model";
const MODEL_VERSION = "fixture-provider/governance-model@2026-12-01";
const ENV = { LLM_MODEL: MODEL, LLM_MODEL_VERSION: MODEL_VERSION };
const ALL_TRUE = Object.fromEntries(
  META_RULE_TOKENS.map((entry) => [entry.tokenId, true]),
);
const BODY = [
  "## Proposal Type",
  "revoke",
  "## Target Rule",
  "5-1",
  "## Rule Text",
  "Revoke this seed rule because the community no longer wants this category of coverage.",
].join("\n");

function scriptedPort({ values = ALL_TRUE, actualModelVersion = MODEL_VERSION, refs = null } = {}) {
  const calls = [];
  return {
    calls,
    async read(request) {
      calls.push(request);
      assert.equal(request.kind, "gate_token");
      const value = Object.prototype.hasOwnProperty.call(values, request.token.id)
        ? values[request.token.id]
        : true;
      let evidence;
      if (value === null) evidence = [];
      else if (refs && typeof refs[request.token.id] === "function") {
        evidence = refs[request.token.id](request, value);
      } else if (refs && refs[request.token.id]) evidence = refs[request.token.id];
      else evidence = [{ partId: "proposal_body", quote: "## Proposal Type" }];
      return { output: { value, evidence }, actualModelVersion };
    },
  };
}

function makeAdjudicator(port, { samplesPerJudge = 1, metaRules = META_RULES } = {}) {
  return createGovernanceAdjudicator({
    env: ENV,
    port,
    metaRules,
    samplesPerJudge,
  });
}

test("compiles M1–M7 into a prose-pinned CanonProof rule with a pinned boolean profile", () => {
  assert.equal(META_RULES_SOURCE_DIGEST, canonicalDigest(META_RULES));
  assert.equal(META_RULE_TOKENS.length, 7);
  assert.deepEqual(
    META_RULE_TOKENS.map((entry) => entry.metaRule),
    ["M1", "M2", "M3", "M4", "M5", "M6", "M7"],
  );
  const adjudicator = makeAdjudicator(scriptedPort(), { samplesPerJudge: 3 });
  assert.equal(
    createGovernanceAdjudicator({ env: ENV, port: scriptedPort(), metaRules: META_RULES })
      .samplesPerJudge,
    3,
    "governance defaults to three samples when CANONPROOF_SAMPLES is unset",
  );
  assert.equal(adjudicator.engine, "@canon/proof");
  assert.equal(adjudicator.version, "0.4.0");
  assert.equal(adjudicator.rule.id, GOVERNANCE_RULE_ID);
  assert.equal(adjudicator.rule.version, "2");
  assert.deepEqual(adjudicator.rule.requires, META_RULE_TOKENS.map((entry) => entry.tokenId));
  assert.deepEqual(adjudicator.rule.optional, []);
  assert.equal(adjudicator.rule.all.length, 7);
  assert.ok(adjudicator.rule.all.every((condition) => condition.op === "eq" && condition.value === true));
  assert.deepEqual(adjudicator.rule.any, []);
  assert.deepEqual(adjudicator.rule.none, []);
  assert.equal(adjudicator.profile.model, MODEL);
  assert.equal(adjudicator.profile.modelVersion, MODEL_VERSION);
  assert.equal(adjudicator.profile.promptId, GATE_TOKEN_PROMPT_ID);
  assert.equal(
    adjudicator.profile.promptDigest,
    templatePromptDigest(GATE_TOKEN_PROMPT_ID, GATE_TOKEN_PROMPT_VERSION),
  );
  assert.deepEqual(adjudicator.profile.outputSchema, gateTokenOutputSchemaRef({ type: "boolean" }));
  assert.deepEqual(adjudicator.profile.parser, GATE_TOKEN_PARSER_REF);
  assert.equal(adjudicator.profile.params.seed, GOVERNANCE_BASE_SEED);
  for (const token of Object.values(adjudicator.schema.tokens)) {
    assert.equal(token.type, "boolean");
    assert.deepEqual(token.evidence, ["meta_rules", "proposal_body"]);
    assert.equal(token.resolution.samplesPerJudge, 3);
    assert.equal(token.resolution.minValid, 3);
  }
  assert.throws(
    () => compileGovernanceRulebook({ metaRules: `${META_RULES}\nAn extra amendment.` }),
    /Meta-rules text is not the version compiled/,
  );
  assert.throws(
    () => makeAdjudicator(scriptedPort(), { metaRules: `${META_RULES}\nAn extra amendment.` }),
    /refusing to pre-review/,
  );
});

test("all seven true establishes pass and archives a first-principles-verifiable record", async () => {
  const port = scriptedPort();
  const adjudicator = makeAdjudicator(port);
  const result = await adjudicator.evaluateProposal({ issueNumber: 42, body: BODY });
  assert.equal(port.calls.length, 7);
  for (const call of port.calls) {
    assert.equal("resolution" in call.token, false);
    assert.equal(call.profile.modelVersion, MODEL_VERSION);
    assert.equal(call.evidence.digest, result.judgment.evidenceDigest);
    assert.deepEqual(call.evidence.parts.map((part) => part.kind), ["meta_rules", "proposal_body"]);
    assert.equal(call.token.evidence.includes("meta_rules"), true);
  }
  assert.equal(result.status, "pass");
  assert.equal(result.verdict, "pass");
  assert.deepEqual(result.matchedMetaRules, []);
  assert.match(result.reason, /All hard meta-rules M1–M7 are satisfied/);
  assert.equal(result.judgment.status, "matched");
  assert.equal(result.judgment.matchedRuleId, GOVERNANCE_RULE_ID);
  assert.equal(result.judgment.matchedRuleDigest, result.gateRecord.result.ruleDigest);
  assert.equal(result.judgment.recordDigest, result.gateRecord.digest);
  assert.equal(result.judgment.metaRulesDigest, META_RULES_SOURCE_DIGEST);
  assert.equal(result.gateRecord.rule.id, GOVERNANCE_RULE_ID);
  assert.equal(result.gateRecord.result.verdict.status, "pass");
  assert.deepEqual(verifyGateRecord(result.gateRecord), []);
  assert.ok(result.evidenceCitations.includes("proposal_body"));
  const offline = verifyGovernanceDecision({ issueNumber: 42, ...result });
  assert.equal(offline.kind, "archived");
  assert.deepEqual(offline.issues, []);
  assert.deepEqual(verifyDecisionRecord({ issueNumber: 42, ...result }), offline);
});

test("concrete failed readings reject with only the failing meta-rules matched and a verified archive", async () => {
  const port = scriptedPort({
    values: { ...ALL_TRUE, m2_objectively_verifiable: false, m5_within_hard_boundary: false },
  });
  const result = await makeAdjudicator(port).evaluateProposal({ issueNumber: 43, body: BODY });
  assert.equal(result.status, "reject");
  assert.equal(result.verdict, "reject");
  assert.deepEqual(result.matchedMetaRules, ["M2", "M5"]);
  assert.match(result.reason, /M2 \(Declared conditions\)/);
  assert.match(result.reason, /M5 \(Boundary\)/);
  assert.equal(result.judgment.status, "no_matching_rule");
  assert.equal(result.judgment.matchedRuleId, null);
  assert.equal(result.judgment.recordDigest, result.gateRecord.digest);
  assert.equal(result.gateRecord.result.verdict.status, "fail");
  assert.deepEqual(verifyGateRecord(result.gateRecord), []);
  assert.deepEqual(verifyGovernanceDecision({ issueNumber: 43, ...result }), {
    kind: "archived",
    issues: [],
  });

  const tampered = structuredClone({ issueNumber: 43, ...result });
  tampered.matchedMetaRules = ["M2"];
  const tamperedCheck = verifyGovernanceDecision(tampered);
  assert.equal(tamperedCheck.kind, "archived");
  assert.ok(tamperedCheck.issues.some((issue) => /matchedMetaRules does not match/.test(issue)));

  const rawTampered = structuredClone({ issueNumber: 43, ...result });
  rawTampered.gateRecord.result.verdict.status = "pass";
  assert.ok(verifyGovernanceDecision(rawTampered).issues.length > 0);
});

test("abstention and missing readings stay unknown/retryable, even alongside a concrete false", async () => {
  const abstainPort = scriptedPort({
    values: { ...ALL_TRUE, m5_within_hard_boundary: null },
  });
  const abstain = await makeAdjudicator(abstainPort).evaluateProposal({ issueNumber: 44, body: BODY });
  assert.equal(abstain.status, "error");
  assert.equal(abstain.verdict, "error");
  assert.deepEqual(abstain.matchedMetaRules, []);
  assert.equal(abstain.gateRecord, null);
  assert.equal(abstain.judgment.status, "unknown");
  assert.equal(abstain.judgment.recordDigest, null);
  assert.match(abstain.reason, /Gate unknown/);
  assert.match(abstain.reason, /insufficient_valid_readings/);
  assert.deepEqual(verifyGovernanceDecision({ issueNumber: 44, ...abstain }), {
    kind: "compact",
    issues: [],
  });
  const m5 = abstain.judgment.verdicts[0].resolutions.find(
    (resolution) => resolution.tokenId === "m5_within_hard_boundary",
  );
  assert.equal(m5.status, "unresolved");
  assert.equal(m5.abstentions, 1);
  assert.equal(m5.concreteReadings, 0);

  // CanonProof phase 1 refuses to conclude fail while a required reading is
  // unresolved: pre-review must retry, not freeze a rejection.
  const mixedPort = scriptedPort({
    values: {
      ...ALL_TRUE,
      m2_objectively_verifiable: false,
      m5_within_hard_boundary: null,
    },
  });
  const mixed = await makeAdjudicator(mixedPort).evaluateProposal({ issueNumber: 45, body: BODY });
  assert.equal(mixed.status, "error");
  assert.equal(mixed.gateRecord, null);
  assert.deepEqual(mixed.matchedMetaRules, []);
  assert.equal(mixed.judgment.verdicts[0].status, "unknown");
});

test("model version drift invalidates readings and produces retryable error, not a rejection", async () => {
  const port = scriptedPort({ actualModelVersion: "fixture-provider/governance-model@later" });
  const result = await makeAdjudicator(port).evaluateProposal({ issueNumber: 46, body: BODY });
  assert.equal(result.status, "error");
  assert.equal(result.verdict, "error");
  assert.equal(result.gateRecord, null);
  assert.equal(result.judgment.status, "unknown");
  assert.equal(result.judgment.verdicts[0].status, "unknown");
  for (const resolution of result.judgment.verdicts[0].resolutions) {
    assert.equal(resolution.status, "unresolved");
    assert.equal(resolution.concreteReadings, 0);
    assert.equal(resolution.invalidAttempts, 1);
  }
  assert.deepEqual(verifyGovernanceDecision({ issueNumber: 46, ...result }), {
    kind: "compact",
    issues: [],
  });
});

test("ungrounded citation is an invalid reading and cannot establish or reject a proposal", async () => {
  const port = scriptedPort({
    refs: {
      m6_neutral_no_targeting: [{ partId: "proposal_body", quote: "text not present in the proposal" }],
    },
  });
  const result = await makeAdjudicator(port).evaluateProposal({ issueNumber: 47, body: BODY });
  assert.equal(result.status, "error");
  assert.equal(result.gateRecord, null);
  assert.equal(result.judgment.status, "unknown");
  const m6 = result.judgment.verdicts[0].resolutions.find(
    (resolution) => resolution.tokenId === "m6_neutral_no_targeting",
  );
  assert.equal(m6.status, "unresolved");
  assert.equal(m6.invalidAttempts, 1);
  assert.equal(m6.concreteReadings, 0);
});

test("samples for governance use distinct derived seeds and unanimous resolution", async () => {
  const port = scriptedPort();
  const adjudicator = makeAdjudicator(port, { samplesPerJudge: 3 });
  const result = await adjudicator.evaluateProposal({ issueNumber: 48, body: BODY });
  assert.equal(result.status, "pass");
  assert.equal(port.calls.length, 7 * 3);
  for (const call of port.calls) {
    assert.equal(call.profile.params.seed, deriveSampleSeed(adjudicator.profile, call.sampleIndex));
    assert.equal(call.profile.params.seed === GOVERNANCE_BASE_SEED, false);
  }
  assert.deepEqual(verifyGateRecord(result.gateRecord), []);
  for (const resolution of result.gateRecord.result.resolutions) {
    assert.equal(resolution.status, "resolved");
    assert.equal(resolution.value, true);
    assert.equal(resolution.attempts.length, 3);
    assert.equal(new Set(resolution.attempts.map((attempt) => attempt.seed)).size, 3);
    for (const attempt of resolution.attempts) {
      assert.equal(attempt.valid, true);
      assert.equal(attempt.rawDigest, canonicalDigest(attempt.rawOutput));
      assert.match(attempt.requestDigest, /^sha256:[0-9a-f]{64}$/);
    }
  }
});

test("the governance adapter uses the real pinned transport and remains offline with injected fetch", async () => {
  const bodies = [];
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push({ url, body });
    return new Response(
      JSON.stringify({
        model: MODEL_VERSION,
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                value: true,
                evidence: [{ partId: "proposal_body", quote: "## Proposal Type" }],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const adjudicator = createGovernanceAdjudicator({
    env: {
      LLM_MODEL: MODEL,
      LLM_MODEL_VERSION: MODEL_VERSION,
      LLM_BASE_URL: "https://governance-judge.example",
      LLM_API_KEY: "governance-test-key",
    },
    metaRules: META_RULES,
    fetch: fakeFetch,
    samplesPerJudge: 1,
  });
  const result = await adjudicator.evaluateProposal({ issueNumber: 49, body: BODY });
  assert.equal(bodies.length, 7);
  for (const { url, body } of bodies) {
    assert.equal(url, "https://governance-judge.example/v1/chat/completions");
    assert.equal(body.model, MODEL);
    assert.equal(body.temperature, 0);
    assert.equal(typeof body.seed, "number");
    assert.equal(body.messages.length, 2);
    assert.match(body.messages[0].content, /Token id:/);
    assert.equal(body.messages[1].content.includes("meta_rules"), true);
    assert.equal(body.messages[1].content.includes("proposal_body"), true);
  }
  assert.equal(result.status, "pass");
  assert.equal(result.judgment.metaRulesDigest, canonicalDigest(META_RULES));
  assert.deepEqual(verifyGateRecord(result.gateRecord), []);
  const reading = result.gateRecord.result.resolutions[0].attempts[0];
  assert.equal(typeof reading.rawOutput, "string");
  assert.equal(reading.valid, true);
  // Evidence is frozen once and shared by every token call.
  assert.deepEqual(
    buildGovernanceEvidence(META_RULES, BODY),
    buildGovernanceEvidence(META_RULES, BODY),
  );
  assert.equal(buildGovernanceEvidence(META_RULES, BODY).digest, result.judgment.evidenceDigest);
});

test("new and amended executable rules are accepted by deterministic pre-review and compile from disk", () => {
  const prose = "Include an item only when a named model is newly released by its owner on an official page.";
  const gate = formatExecutableGate({
    all: ["specific_ai_model_named", "new_model_release", "official_owner_release_source"],
  });
  const newBody = [
    "## Proposal Type", "new", "## Category", "model-releases", "## Target Group", "1",
    "## Rule Text", prose, gate,
  ].join("\n");
  const checked = evaluateProposalBody(newBody, { rulesDir: path.join(ROOT, "rules") });
  assert.equal(checked.ok, true, checked.reason);
  assert.equal(checked.fields.proposalType, "new");
  assert.deepEqual(checked.fields.executableGate.all, [
    "specific_ai_model_named", "new_model_release", "official_owner_release_source",
  ]);
  // Comments are stripped; a filled template containing only the placeholder fails.
  const template = fs.readFileSync(path.join(ROOT, ".github", "ISSUE_TEMPLATE", "rule-proposal-new.md"), "utf8");
  const unfilled = evaluateProposalBody(template, { rulesDir: path.join(ROOT, "rules") });
  assert.equal(unfilled.ok, false);

  const amendBody = [
    "## Proposal Type", "amend", "## Category", "tools-oss", "## Target Rule", "5-1",
    "## Rule Text", prose, gate,
  ].join("\n");
  const amend = evaluateProposalBody(amendBody, { rulesDir: path.join(ROOT, "rules") });
  assert.equal(amend.ok, true, amend.reason);
  assert.equal(amend.fields.targetRuleId, "5-1");

  const missingGate = evaluateProposalBody(
    "## Proposal Type\namend\n## Category\nmodel-releases\n## Target Rule\n1-1\n## Rule Text\n" + prose,
    { rulesDir: path.join(ROOT, "rules") },
  );
  assert.equal(missingGate.code, "missing_executable_gate");
  const unknownReading = evaluateProposalBody(
    `## Proposal Type\namend\n## Category\nmodel-releases\n## Target Rule\n1-1\n## Rule Text\n${prose}\n\n${formatExecutableGate({ all: ["made_up_reading"] })}`,
    { rulesDir: path.join(ROOT, "rules") },
  );
  assert.equal(unknownReading.code, "unknown_token");
  assert.deepEqual(unknownReading.matchedMetaRules, ["M1"]);

  const provisional = buildRuleFile({
    id: "1-2", group: "1", category: "model-releases", status: "active",
    source: "community", text: `${prose}\n\n${gate}`,
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aicanonfeed-rules-"));
  try {
    const sourceDir = path.join(ROOT, "rules");
    for (const file of fs.readdirSync(sourceDir)) fs.copyFileSync(path.join(sourceDir, file), path.join(dir, file));
    fs.writeFileSync(path.join(dir, "1-2.md"), provisional);
    const loaded = loadActiveRules(dir);
    assert.equal(loaded.items.length, 6);
    assert.equal(frontmatterId(provisional), "1-2");
    assert.ok(loaded.items.find((item) => item.id === "1-2").body.includes("### Executable gate"));
    const { items } = loadActiveRules(path.join(ROOT, "rules"));
    // A compiled rulebook with the extra item proves authoring is not id-gated.
    const compiled = compileContentRulebook({
      items: [...items, loaded.items.find((item) => item.id === "1-2")],
      samplesPerJudge: 1,
    });
    assert.equal(compiled.rulebook.gates.length, 6);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function frontmatterId(text) {
  return parseFrontmatter(text).data.id;
}

test("the offline CLI verifies a governance archive and exits non-zero on tampering", async () => {
  const result = await makeAdjudicator(scriptedPort()).evaluateProposal({
    issueNumber: 50,
    body: BODY,
  });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aicanonfeed-verify-"));
  try {
    const file = path.join(directory, "pre-review-50.json");
    fs.writeFileSync(file, JSON.stringify({ issueNumber: 50, ...result }));
    const good = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts", "verify-decisions.mjs"), "--json", file],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(good.status, 0, good.stderr);
    const goodReport = JSON.parse(good.stdout);
    assert.equal(goodReport.ok, true);
    assert.equal(goodReport.archived, 1);
    assert.equal(goodReport.failed, 0);

    const tampered = { issueNumber: 50, ...result, matchedMetaRules: ["M1"] };
    fs.writeFileSync(file, JSON.stringify(tampered));
    const bad = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts", "verify-decisions.mjs"), "--json", file],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(bad.status, 1);
    const badReport = JSON.parse(bad.stdout);
    assert.equal(badReport.ok, false);
    assert.equal(badReport.failed, 1);
    assert.ok(badReport.failures[0].issues.some((issue) => /must not list failed meta-rules/.test(issue)));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
