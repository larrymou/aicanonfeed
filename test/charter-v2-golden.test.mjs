/**
 * Charter v2 golden cases at the deterministic gate/host boundary.
 *
 * The semantic booleans below are scripted golden readings, not live model
 * accuracy measurements. They pin how each positive/negative example combines
 * with source, host, whitelist, eligibility and priority facts; live reading
 * calibration remains a separate evaluation obligation.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContentAdjudicator } from "../lib/canonproof/content-adjudicator.mjs";
import { loadActiveRules } from "../lib/rules.mjs";
import { RECORD_DESKS, EVIDENCE_CLASSES } from "../lib/constants.mjs";
import { loadApprovedMedia, validateApprovedMedia } from "../lib/approved-media.mjs";
import { loadXSettings } from "../lib/x-adapter.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV = { LLM_MODEL: "golden-model", LLM_MODEL_VERSION: "golden-v1" };

function port(answers) {
  return {
    async read(request) {
      const answer = Object.prototype.hasOwnProperty.call(answers, request.token.id)
        ? answers[request.token.id]
        : false;
      if (answer === null) return { actualModelVersion: "golden-v1", output: { value: null, evidence: [] } };
      const kinds = request.token.evidence || [];
      const part = request.evidence.parts.find(
        (candidate) => kinds.includes(candidate.kind) && typeof candidate.content === "string" && candidate.content,
      );
      if (!part) throw new Error(`golden fixture has no citable part for ${request.token.id}`);
      return {
        actualModelVersion: "golden-v1",
        output: {
          value: Boolean(answer),
          evidence: [{ partId: part.id, quote: part.content.slice(0, 24) }],
        },
      };
    },
  };
}

function item(title, link, summary = title) {
  return {
    urlHash: `golden-${Buffer.from(link).toString("hex").slice(0, 10)}`,
    title,
    summary,
    summarySource: "summary",
    link,
    pubDate: "2026-12-24T00:00:00.000Z",
    sourceName: "Golden fixture",
  };
}

function dispatch(text, overrides = {}) {
  return {
    evidenceClass: "dispatch",
    tweetId: "1888000011122233344",
    authorId: "101",
    handle: "lab_lead",
    role: "individual",
    publishedAt: "2026-12-24T00:00:00.000Z",
    url: "https://x.com/i/web/status/1888000011122233344",
    text,
    textMode: "full",
    links: [],
    accountEligible: true,
    referencedTweets: [],
    ...overrides,
  };
}

async function adjudicateRecord(entry) {
  const adjudicator = createContentAdjudicator({
    env: ENV,
    port: port(entry.answers || {}),
    approvedNewsHosts: entry.approvedNewsHosts || [],
  });
  const result = await adjudicator.adjudicate(entry.item);
  return { adjudicator, result };
}

async function adjudicateDispatch(entry) {
  const adjudicator = createContentAdjudicator({
    env: ENV,
    port: port(entry.answers || {}),
    approvedNewsHosts: [],
  });
  const result = await adjudicator.adjudicateDispatch(entry.dispatch);
  return { adjudicator, result };
}

const RELEASE_SOURCE = { maker_release_source: true };
const RESEARCH_ARTIFACT = { original_research_artifact: true };

test("golden record cases pin substantive releases, research artifacts, media whitelist, policy action and priority", async () => {
  const records = [
    {
      name: "RELEASES positive: new AI SDK from its maker",
      item: item("Acme Agent SDK 1.0 released", "https://acme.example/releases/agent-sdk-1"),
      answers: { substantive_ai_release: true, ...RELEASE_SOURCE },
      expect: { include: true, ruleId: "1-1", categoryId: "releases" },
    },
    {
      name: "RELEASES negative: routine patch and price adjustment",
      item: item("Acme Code 2.4.1: routine bug fixes and new pricing", "https://acme.example/changelog/2-4-1"),
      answers: { substantive_ai_release: false, ...RELEASE_SOURCE },
      expect: { include: false, gateStatus: "no_matching_rule" },
    },
    {
      name: "RELEASES negative: pure UI refresh",
      item: item("Acme Chat gets a refreshed sidebar and dark theme", "https://acme.example/blog/ui-refresh"),
      answers: { substantive_ai_release: false, ...RELEASE_SOURCE },
      expect: { include: false },
    },
    {
      name: "RELEASES negative: third-party report of a launch",
      item: item("Acme Model 2 launches", "https://news.example/acme-model-2"),
      answers: { substantive_ai_release: true, maker_release_source: false },
      expect: { include: false },
    },
    {
      name: "RESEARCH positive: original paper at arXiv",
      item: item("A new method for grounded reasoning", "https://arxiv.org/abs/2612.00042"),
      answers: { new_ai_research_contribution: true, ...RESEARCH_ARTIFACT },
      expect: { include: true, ruleId: "2-1", categoryId: "research" },
    },
    {
      name: "RESEARCH positive: original dataset and benchmark page",
      item: item("Release of the OpenProof benchmark dataset", "https://benchmark.example/openproof"),
      answers: { new_ai_research_contribution: true, ...RESEARCH_ARTIFACT },
      expect: { include: true, ruleId: "2-1", categoryId: "research" },
    },
    {
      name: "RESEARCH negative: survey/review",
      item: item("A survey of AI agent safety", "https://arxiv.org/abs/2612.00043"),
      answers: { new_ai_research_contribution: false, ...RESEARCH_ARTIFACT },
      expect: { include: false },
    },
    {
      name: "RESEARCH negative: code-only repository",
      item: item("New research benchmark code repository", "https://github.com/acme/benchmark-code"),
      answers: { new_ai_research_contribution: true, original_research_artifact: false },
      expect: { include: false },
    },
    {
      name: "BUSINESS positive: first-party financing announcement",
      item: item("Acme raises a Series B to scale inference", "https://acme.example/newsroom/series-b"),
      answers: { ai_business_event: true, first_party_business_source: true },
      expect: { include: true, ruleId: "3-1", categoryId: "business" },
    },
    {
      name: "BUSINESS positive: Reuters substantive report on approved host",
      item: item("Acme raises $300 million in new financing", "https://www.reuters.com/technology/acme-financing-2026-12-24/"),
      answers: { ai_business_event: true, substantive_approved_news_report: true },
      approvedNewsHosts: ["reuters.com"],
      expect: { include: true, ruleId: "3-1", categoryId: "business" },
    },
    {
      name: "BUSINESS negative: self-described news blog is not on approvedMedia",
      item: item("Acme raises $300 million, insiders say", "https://daily-ai-buzz.example/acme-raises"),
      answers: { ai_business_event: true, substantive_approved_news_report: true },
      approvedNewsHosts: ["reuters.com"],
      expect: { include: false },
    },
    {
      name: "BUSINESS negative: pure commentary",
      item: item("Why Acme's financing is overhyped: an opinion", "https://acme-insider.example/opinion"),
      answers: { ai_business_event: false, first_party_business_source: false },
      expect: { include: false },
    },
    {
      name: "POLICY positive: official adopted regulator action",
      item: item("Regulator adopts binding AI model reporting rule", "https://regulator.example/actions/2026-9"),
      answers: { ai_public_power_action: true, official_policy_action_source: true },
      expect: { include: true, ruleId: "4-1", categoryId: "policy" },
    },
    {
      name: "POLICY positive: AP report on enacted law",
      item: item("Parliament enacts AI safety law", "https://apnews.com/article/ai-law"),
      answers: { ai_public_power_action: true, substantive_approved_news_report: true },
      approvedNewsHosts: ["apnews.com"],
      expect: { include: true, ruleId: "4-1", categoryId: "policy" },
    },
    {
      name: "POLICY negative: draft proposal or consultation",
      item: item("Regulator opens consultation on a proposed AI rule", "https://regulator.example/consultations/ai-rule"),
      answers: { ai_public_power_action: false, official_policy_action_source: true },
      expect: { include: false },
    },
    {
      name: "POLICY negative: vendor-hosted policy report/recommendation",
      item: item("Acme policy report recommends new AI licensing rules", "https://acme.example/policy/recommendations"),
      answers: { ai_public_power_action: false, official_policy_action_source: false },
      approvedNewsHosts: ["reuters.com"],
      expect: { include: false },
    },
    {
      name: "PRIORITY: financing plus substantive new product goes to Releases",
      item: item("Acme launches Agent SDK 2.0 and announces Series C", "https://acme.example/news/agent-sdk-2-series-c"),
      answers: {
        substantive_ai_release: true,
        ...RELEASE_SOURCE,
        ai_business_event: true,
        first_party_business_source: true,
      },
      expect: { include: true, ruleId: "1-1", categoryId: "releases" },
    },
    {
      name: "PRIORITY: new dataset release goes to Research, not Releases",
      item: item("Acme releases OpenProof benchmark and dataset", "https://benchmark.example/openproof-dataset"),
      answers: {
        new_ai_research_contribution: true,
        ...RESEARCH_ARTIFACT,
        substantive_ai_release: true,
        ...RELEASE_SOURCE,
      },
      expect: { include: true, ruleId: "2-1", categoryId: "research" },
    },
    {
      name: "PRIORITY: approved report of a public action that is also a business event goes to Business",
      item: item("Regulator adopts AI rule, Acme shares fall", "https://www.reuters.com/technology/ai-rule-acme-shares"),
      answers: {
        ai_business_event: true,
        ai_public_power_action: true,
        substantive_approved_news_report: true,
      },
      approvedNewsHosts: ["reuters.com"],
      expect: { include: true, ruleId: "3-1", categoryId: "business" },
    },
    {
      name: "UNKNOWN: a release passes while Research is unresolved, so no priority decision",
      item: item("Acme Model 3 released with new benchmark", "https://acme.example/model-3"),
      answers: {
        substantive_ai_release: true,
        ...RELEASE_SOURCE,
        new_ai_research_contribution: null,
      },
      expect: { include: false, gateStatus: "unknown" },
    },
  ];

  for (const entry of records) {
    const { adjudicator, result } = await adjudicateRecord(entry);
    assert.equal(result.include, entry.expect.include, entry.name);
    if (entry.expect.ruleId) assert.equal(result.matchedRuleId, entry.expect.ruleId, entry.name);
    if (entry.expect.categoryId) assert.equal(result.categoryId, entry.expect.categoryId, entry.name);
    if (entry.expect.gateStatus) assert.equal(result.gateStatus, entry.expect.gateStatus, entry.name);
  }
});

test("golden dispatch cases separate concrete firsthand posts from opinion, rumor, relay, and ineligible posts", async () => {
  const cases = [
    {
      name: "DISPATCH positive: concrete firsthand lab observation",
      dispatch: dispatch("Our eval of the 70B checkpoint found tool calls silently dropped after turn 8."),
      answers: { concrete_firsthand_ai_information: true },
      include: true,
    },
    {
      name: "DISPATCH positive: institution account signs a concrete incident update",
      dispatch: dispatch("We restored API traffic at 14:20 UTC after isolating the bad routing rule.", {
        handle: "acme_ai",
        role: "institution",
        authorId: "202",
      }),
      answers: { concrete_firsthand_ai_information: true },
      include: true,
    },
    {
      name: "DISPATCH negative: opinion or prediction",
      dispatch: dispatch("Agents will replace all coding jobs within two years."),
      answers: { concrete_firsthand_ai_information: false },
      include: false,
    },
    {
      name: "DISPATCH negative: unsupported rumor",
      dispatch: dispatch("Hearing a rumor that a major lab is shutting down its frontier team."),
      answers: { concrete_firsthand_ai_information: false },
      include: false,
    },
    {
      name: "DISPATCH negative: merely relaying someone else's claim (quote is not eligible)",
      dispatch: dispatch("This is huge: a new model just beat every benchmark.", {
        referencedTweets: [{ type: "quoted", id: "999" }],
      }),
      answers: { concrete_firsthand_ai_information: true },
      include: false,
    },
    {
      name: "DISPATCH negative: reply is excluded regardless of text",
      dispatch: dispatch("We reproduced the failure on our own cluster today.", {
        referencedTweets: [{ type: "replied_to", id: "999" }],
      }),
      answers: { concrete_firsthand_ai_information: true },
      include: false,
    },
    {
      name: "DISPATCH negative: retweet is excluded regardless of text",
      dispatch: dispatch("We reproduced the failure on our own cluster today.", {
        referencedTweets: [{ type: "retweeted", id: "999" }],
      }),
      answers: { concrete_firsthand_ai_information: true },
      include: false,
    },
    {
      name: "DISPATCH negative: account not eligible on the public registry",
      dispatch: dispatch("We reproduced the failure on our own cluster today.", { accountEligible: false }),
      answers: { concrete_firsthand_ai_information: true },
      include: false,
    },
  ];
  for (const entry of cases) {
    const { result } = await adjudicateDispatch(entry);
    assert.equal(result.include, entry.include, entry.name);
    assert.equal(result.evidenceClass, "dispatch", entry.name);
    assert.equal(result.categoryId, null, entry.name);
    if (result.include) assert.equal(result.matchedRuleId, "5-1", entry.name);
  }
});

test("golden charter configuration uses only the four record desks and two evidence classes", () => {
  assert.deepEqual(Object.keys(RECORD_DESKS), ["releases", "research", "business", "policy"]);
  assert.deepEqual([...EVIDENCE_CLASSES], ["record", "dispatch"]);
  const { groups, items } = loadActiveRules(path.join(ROOT, "rules"));
  for (const group of groups) {
    if (group.evidenceClass === "record") assert.ok(Object.hasOwn(RECORD_DESKS, group.category));
    else assert.equal(group.evidenceClass, "dispatch");
  }
  for (const rule of items) assert.ok(EVIDENCE_CLASSES.includes(rule.evidenceClass));
  const feeds = JSON.parse(fs.readFileSync(path.join(ROOT, "feeds.json"), "utf8"));
  for (const feed of feeds.rss) assert.ok(Object.hasOwn(RECORD_DESKS, feed.category), feed.name);
  assert.deepEqual([...new Set(feeds.rss.map((feed) => feed.category))].sort(), Object.keys(RECORD_DESKS).sort());

  const approved = loadApprovedMedia(ROOT);
  assert.ok(approved.length >= 1);
  assert.doesNotThrow(() => validateApprovedMedia(JSON.parse(fs.readFileSync(path.join(ROOT, "config", "approved-media.json"), "utf8"))));
  const { settings, accounts } = loadXSettings(ROOT);
  assert.equal(settings.enabled, false, "live X starts disabled pending maintainer compliance review");
  assert.equal(settings.compliance.status, "pending_review");
  assert.equal(settings.compliance.displayMode, "disabled");
  assert.equal(settings.budget.maxAccounts, 30);
  assert.equal(settings.budget.maxReturnedPostsPerMonth, 3000);
  assert.equal(settings.budget.maxReturnedPostsPerDay, 120);
  assert.equal(settings.api.maxCandidatesPerRun, 10);
  assert.equal(settings.budget.pricePerPostUsd, 0.005);
  assert.equal(settings.budget.consoleHardLimitUsd, 25);
  assert.equal(accounts.active.length, 0);
});
