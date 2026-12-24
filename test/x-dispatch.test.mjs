import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import {
  applyXTextPolicy,
  collectXDispatchDrafts,
  defaultXState,
  normalizeXState,
  normalizeFetchedTweet,
  validateXAccounts,
  validateXSettings,
  xComplianceGate,
} from "../lib/x-adapter.mjs";
import { ingestXDispatches } from "../lib/x-ingest.mjs";
import { createContentAdjudicator, compileContentJudgment } from "../lib/canonproof/content-adjudicator.mjs";
import { verifyDispatchDecision } from "../lib/canonproof/verify-decision.mjs";

const ENV = { LLM_MODEL: "x-fake-model", LLM_MODEL_VERSION: "x-fake-v1" };
const NOW = new Date("2026-12-24T10:00:00.000Z");

function settings(overrides = {}) {
  const base = {
    version: 1,
    enabled: true,
    compliance: {
      status: "reviewed",
      displayMode: "excerpt",
      reviewedAt: "2026-12-24T00:00:00.000Z",
      reviewedBy: "maintainer",
      terms: ["X Developer Agreement", "X Developer Guidelines and Display Requirements"],
    },
    api: { baseUrl: "https://api.x.com/2", timeoutMs: 1000, maxCandidatesPerRun: 5 },
    budget: {
      maxAccounts: 30,
      maxReturnedPostsPerMonth: 3000,
      maxReturnedPostsPerDay: 120,
      pricePerPostUsd: 0.005,
      consoleHardLimitUsd: 25,
    },
    display: { excerptMaxChars: 30 },
  };
  return validateXSettings({
    ...base,
    ...overrides,
    compliance: { ...base.compliance, ...(overrides.compliance || {}) },
    api: { ...base.api, ...(overrides.api || {}) },
    budget: { ...base.budget, ...(overrides.budget || {}) },
    display: { ...base.display, ...(overrides.display || {}) },
  });
}

function account(userId = "1", handle = "lab_lead", extra = {}) {
  return {
    userId,
    handle,
    role: "individual",
    affiliation: "Acme Research",
    basis: "Public researcher with directly attributable lab work.",
    joinedAt: "2026-12-24",
    disabledAt: null,
    ...extra,
  };
}

function tweet(id, overrides = {}) {
  return {
    id: String(id),
    author_id: "1",
    created_at: "2026-12-24T09:00:00.000Z",
    text: `Concrete observation ${id}`,
    referenced_tweets: [],
    entities: { urls: [] },
    ...overrides,
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fakeTransport(handler) {
  const calls = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url: new URL(url), init });
      return handler(calls.length - 1, new URL(url), init);
    },
  };
}

function scriptedPort(answers = { concrete_firsthand_ai_information: true }) {
  return {
    async read(request) {
      const answer = Object.hasOwn(answers, request.token.id) ? answers[request.token.id] : false;
      if (answer === null) return { actualModelVersion: "x-fake-v1", output: { value: null, evidence: [] } };
      const part = request.evidence.parts.find((p) => p.kind === "text");
      return {
        actualModelVersion: "x-fake-v1",
        output: { value: Boolean(answer), evidence: [{ partId: part.id, quote: part.content.slice(0, 20) }] },
      };
    },
  };
}

function tempRoot(t, { xOverrides = {}, accounts = [account()] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aicanonfeed-x-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.cpSync(path.join(process.cwd(), "rules"), path.join(root, "rules"), { recursive: true });
  const base = {
    version: 1,
    enabled: true,
    compliance: {
      status: "reviewed",
      displayMode: "excerpt",
      reviewedAt: "2026-12-24T00:00:00.000Z",
      reviewedBy: "maintainer",
      terms: ["X Developer Agreement", "X Developer Guidelines and Display Requirements"],
    },
    api: { baseUrl: "https://api.x.com/2", timeoutMs: 1000, maxCandidatesPerRun: 10 },
    budget: {
      maxAccounts: 30,
      maxReturnedPostsPerMonth: 3000,
      maxReturnedPostsPerDay: 120,
      pricePerPostUsd: 0.005,
      consoleHardLimitUsd: 25,
    },
    display: { excerptMaxChars: 30 },
  };
  fs.writeFileSync(
    path.join(root, "config", "x.json"),
    JSON.stringify({ ...base, ...xOverrides, compliance: { ...base.compliance, ...(xOverrides.compliance || {}) }, api: { ...base.api, ...(xOverrides.api || {}) }, budget: { ...base.budget, ...(xOverrides.budget || {}) }, display: { ...base.display, ...(xOverrides.display || {}) } }, null, 2),
  );
  fs.writeFileSync(path.join(root, "config", "x-accounts.json"), JSON.stringify({ version: 1, accounts }, null, 2));
  return root;
}

test("X settings start fail-closed and enforce explicit executable limits", () => {
  const defaults = JSON.parse(fs.readFileSync(path.join(process.cwd(), "config", "x.json"), "utf8"));
  const validated = validateXSettings(defaults);
  assert.equal(validated.enabled, false);
  assert.equal(xComplianceGate(validated).status, "x_disabled");
  assert.equal(xComplianceGate(settings()).ok, true);
  assert.throws(() => settings({ compliance: { status: "reviewed", displayMode: "excerpt", reviewedAt: null } }), /reviewedAt/);
  assert.throws(() => settings({ budget: { maxReturnedPostsPerDay: 4000 } }), /daily returned-post budget/);
  assert.throws(() => settings({ api: { maxCandidatesPerRun: 4 } }), /5\.\.100/);
  assert.throws(() => settings({ api: { baseUrl: "http://api.x.com/2" } }), /https/);
  assert.equal(xComplianceGate(settings({ enabled: false })).status, "x_disabled");
  assert.equal(xComplianceGate(settings({ compliance: { status: "pending_review", displayMode: "disabled" } })).status, "x_compliance_pending");
  assert.equal(xComplianceGate(settings({ compliance: { status: "reviewed", displayMode: "disabled", reviewedAt: "2026-12-24" } })).status, "x_disabled_compliance");
});

test("X whitelist validates numeric IDs, roles, lifecycle history and the 30-account cap", () => {
  const s = settings();
  assert.equal(validateXAccounts({ accounts: [account(), account("2", "second", { disabledAt: "2026-12-25" })] }, s).active.length, 1);
  assert.throws(() => validateXAccounts({ accounts: [account("not-numeric")] }, s), /numeric user ID/);
  assert.throws(() => validateXAccounts({ accounts: [account("1", "same"), account("2", "same")] }, s), /duplicate handle/);
  assert.throws(() => validateXAccounts({ accounts: [account(), account("1", "other")] }, s), /duplicate userId/);
  assert.throws(() => validateXAccounts({ accounts: [account("1", "a", { role: "staff" })] }, s), /role must be/);
  const tooMany = Array.from({ length: 31 }, (_, i) => account(String(100 + i), `handle_${i}`));
  assert.throws(() => validateXAccounts({ accounts: tooMany }, s), /has 31 accounts; max is 30/);
});

test("code-point excerpt policy keeps full text only in full mode", () => {
  const original = "A😀B".repeat(20);
  const excerpt = applyXTextPolicy(original, { mode: "excerpt", maxChars: 30 });
  assert.equal(excerpt.textMode, "excerpt");
  assert.equal(Array.from(excerpt.text).length, 30);
  assert.ok(original.startsWith(excerpt.text));
  assert.equal(applyXTextPolicy(original, { mode: "full", maxChars: 30 }).text, original);
  assert.throws(() => applyXTextPolicy(original, { mode: "disabled", maxChars: 30 }), /unknown X display mode/);
});

test("one returned page counts every returned post, filters referenced posts, and stores only allowed fields", async () => {
  const s = settings();
  const accounts = [account()];
  const transport = fakeTransport(() =>
    jsonResponse({
      data: [
        tweet(105, {
          text: "t.co wrapper",
          note_tweet: { text: "We observed ten specific tool-call failures in our own 70B checkpoint eval today." },
          entities: {
            urls: [
              { url: "https://t.co/abc", expanded_url: "https://example.org/paper?utm_source=x" },
              { url: "https://t.co/unexpanded" },
            ],
          },
          note_tweet: {
            text: "We observed ten specific tool-call failures in our own 70B checkpoint eval today.",
            entities: {
              urls: [
                { url: "https://t.co/def", expanded_url: "https://example.org/note-long-form" },
                { url: "https://t.co/dup", expanded_url: "https://example.org/paper?utm_source=x" },
              ],
            },
          },
        }),
        tweet(104, { referenced_tweets: [{ type: "quoted", id: "1" }] }),
        tweet(103, { referenced_tweets: [{ type: "replied_to", id: "1" }] }),
        tweet(102, { referenced_tweets: [{ type: "retweeted", id: "1" }] }),
        tweet(101, { author_id: "999" }),
      ],
      meta: { result_count: 5, newest_id: "105" },
    }),
  );
  const persisted = [];
  const persistedStates = [];
  const result = await collectXDispatchDrafts({
    settings: s,
    accounts,
    initialState: defaultXState(NOW),
    now: NOW,
    token: "test-token",
    fetchImpl: transport.fetch,
    persistFetch: (record) => persisted.push(record),
    persistState: (state) => persistedStates.push(state),
    runId: "run-x-1",
  });
  assert.equal(transport.calls.length, 1);
  const request = transport.calls[0];
  assert.equal(request.url.origin + request.url.pathname, "https://api.x.com/2/users/1/tweets");
  assert.equal(request.url.searchParams.get("max_results"), "5");
  assert.equal(request.url.searchParams.get("exclude"), "retweets,replies");
  assert.equal(request.url.searchParams.has("since_id"), false);
  assert.match(request.url.searchParams.get("tweet.fields"), /author_id/);
  assert.match(request.url.searchParams.get("tweet.fields"), /referenced_tweets/);
  assert.match(request.url.searchParams.get("tweet.fields"), /entities/);
  assert.match(request.url.searchParams.get("tweet.fields"), /note_tweet/);
  assert.equal(request.init.headers.Authorization, "Bearer test-token");
  assert.equal(persisted.length, 1);
  assert.equal(persistedStates.length, 1);
  assert.equal(persisted[0].returnedCount, 5);
  assert.equal(persisted[0].candidates.length, 1);
  assert.equal(persisted[0].skipped.length, 4);
  assert.deepEqual(Object.fromEntries(Object.entries(result.skippedByDisposition).sort()), {
    not_top_level_original: 3,
    not_whitelisted: 1,
  });
  assert.equal(result.returnedCount, 5);
  assert.equal(result.state.budget.dayReturned, 5);
  assert.equal(result.state.budget.monthReturned, 5);
  assert.equal(result.state.cursor.accounts["1"].sinceId, "105");
  const candidate = persisted[0].candidates[0];
  assert.equal(candidate.textMode, "excerpt");
  assert.equal(Array.from(candidate.text).length, 30);
  assert.equal(candidate.text, Array.from("We observed ten specific tool-call failures in our own 70B checkpoint eval today.").slice(0, 30).join(""));
  assert.deepEqual(candidate.links, [
    "https://example.org/paper?utm_source=x",
    "https://example.org/note-long-form",
  ]);
  assert.equal(candidate.accountEligible, true);
  assert.deepEqual(candidate.referencedTweets, []);
  assert.equal("public_metrics" in candidate, false);
  assert.equal("referenced_tweets" in persisted[0].skipped[0], false);
  assert.equal("text" in persisted[0].skipped[0], false);
  assert.equal(candidate.role, "individual");
  assert.equal(candidate.url, "https://x.com/i/web/status/105");
  assert.equal(result.stopReason, "accounts_checked");
});

test("daily returned-post budget stops before a request that could exceed it; RSS remains independent in pipeline tests", async () => {
  const s = settings({
    api: { baseUrl: "https://api.x.com/2", timeoutMs: 1000, maxCandidatesPerRun: 10 },
    budget: { maxReturnedPostsPerDay: 12, maxReturnedPostsPerMonth: 3000 },
  });
  const accounts = [account("1", "one"), account("2", "two"), account("3", "three")];
  const transport = fakeTransport((index) => {
    if (index === 0) {
      return jsonResponse({ data: [101, 102, 103, 104, 105].map((id) => tweet(id, { author_id: "1", referenced_tweets: [{ type: "retweeted", id: "9" }] })), meta: { result_count: 5 } });
    }
    return jsonResponse({ data: [201, 202, 203, 204, 205, 206, 207].map((id) => tweet(id, { author_id: "2", referenced_tweets: [{ type: "replied_to", id: "9" }] })), meta: { result_count: 7 } });
  });
  const result = await collectXDispatchDrafts({
    settings: s,
    accounts,
    initialState: defaultXState(NOW),
    now: NOW,
    token: "test-token",
    fetchImpl: transport.fetch,
    runId: "run-budget",
  });
  assert.equal(transport.calls.length, 2, "third request must not be sent once remaining is below API minimum");
  assert.equal(transport.calls[0].url.searchParams.get("max_results"), "10");
  assert.equal(transport.calls[1].url.searchParams.get("max_results"), "7");
  assert.equal(result.returnedCount, 12);
  assert.equal(result.state.budget.dayReturned, 12);
  assert.equal(result.budgetExhausted, true);
  assert.equal(result.stopReason, "daily_returned_budget");
  assert.equal(result.candidates.length, 0);

  const atLimit = await collectXDispatchDrafts({
    settings: s,
    accounts,
    initialState: { ...defaultXState(NOW), budget: { month: "2026-12", monthReturned: 0, day: "2026-12-24", dayReturned: 118 } },
    now: NOW,
    token: "test-token",
    fetchImpl: async () => { throw new Error("must not fetch with only 2 posts of budget"); },
  });
  assert.equal(atLimit.requests, 0);
  assert.equal(atLimit.budgetExhausted, true);
  assert.equal(atLimit.stopReason, "daily_returned_budget");

  const monthAtLimit = await collectXDispatchDrafts({
    settings: s,
    accounts,
    initialState: { ...defaultXState(NOW), budget: { month: "2026-12", monthReturned: 2997, day: "2026-12-24", dayReturned: 0 } },
    now: NOW,
    token: "test-token",
    fetchImpl: async () => { throw new Error("must not fetch with only 3 monthly posts of budget"); },
  });
  assert.equal(monthAtLimit.requests, 0);
  assert.equal(monthAtLimit.stopReason, "monthly_returned_budget");
});

test("UTC rollover resets periods and pagination drains next_token before advancing since_id", async () => {
  const s = settings();
  const rolled = normalizeXState(
    { ...defaultXState(new Date("2026-11-30T23:00:00Z")) },
    new Date("2026-12-01T00:00:00Z"),
  );
  assert.equal(rolled.budget.day, "2026-12-01");
  assert.equal(rolled.budget.month, "2026-12");
  assert.equal(rolled.budget.dayReturned, 0);
  const first = fakeTransport(() =>
    jsonResponse({
      data: [101, 102, 103, 104, 105].map((id) => tweet(id)),
      meta: { result_count: 5, newest_id: "105", next_token: "page-2" },
    }),
  );
  const run1 = await collectXDispatchDrafts({
    settings: settings({ api: { baseUrl: "https://api.x.com/2", timeoutMs: 1000, maxCandidatesPerRun: 10 } }),
    accounts: [account()],
    initialState: defaultXState(NOW),
    now: NOW,
    token: "test-token",
    fetchImpl: first.fetch,
    runId: "page-run-1",
  });
  assert.equal(run1.stopReason, "accounts_checked");
  assert.deepEqual(run1.state.cursor.accounts["1"], {
    sinceId: null,
    pendingToken: "page-2",
    cycleNewestId: "105",
  });
  assert.equal(run1.candidates.length, 5);

  const second = fakeTransport(() =>
    jsonResponse({
      data: [99, 100].map((id) => tweet(id)),
      meta: { result_count: 2, newest_id: "100" },
    }),
  );
  const run2 = await collectXDispatchDrafts({
    settings: settings({ api: { baseUrl: "https://api.x.com/2", timeoutMs: 1000, maxCandidatesPerRun: 10 } }),
    accounts: [account()],
    initialState: run1.state,
    now: NOW,
    token: "test-token",
    fetchImpl: second.fetch,
    runId: "page-run-2",
  });
  assert.equal(second.calls[0].url.searchParams.get("next_token"), "page-2");
  assert.equal(second.calls[0].url.searchParams.has("since_id"), false);
  assert.deepEqual(run2.state.cursor.accounts["1"], {
    sinceId: "105",
    pendingToken: null,
    cycleNewestId: null,
  });
  assert.equal(run2.state.budget.dayReturned, 7, "both pages count all returned posts");

  const third = fakeTransport(() => jsonResponse({ data: [106], meta: { result_count: 1 } }));
  await collectXDispatchDrafts({
    settings: s,
    accounts: [account()],
    initialState: run2.state,
    now: NOW,
    token: "test-token",
    fetchImpl: third.fetch,
    runId: "page-run-3",
  });
  assert.equal(third.calls[0].url.searchParams.get("since_id"), "105");
  assert.equal(third.calls[0].url.searchParams.has("next_token"), false);
});

test("X API failure stops without advancing budget or cursor and records a bounded error", async () => {
  const s = settings();
  const initial = defaultXState(NOW);
  const transport = fakeTransport(() => jsonResponse({ title: "Too Many Requests", detail: "Rate limit exceeded", type: "rate-limit" }, 429));
  let persistedFetch = 0;
  const result = await collectXDispatchDrafts({
    settings: s,
    accounts: [account("1", "one"), account("2", "two")],
    initialState: initial,
    now: NOW,
    token: "super-secret-token",
    fetchImpl: transport.fetch,
    persistFetch: () => { persistedFetch++; },
    runId: "error-run",
  });
  assert.equal(persistedFetch, 0);
  assert.equal(result.stopReason, "api_error");
  assert.equal(result.apiError.status, 429);
  assert.equal(result.apiError.code, "rate-limit");
  assert.equal(result.apiError.message.includes("super-secret-token"), false);
  assert.equal(result.state.budget.dayReturned, 0);
  assert.equal(result.state.budget.monthReturned, 0);
  assert.deepEqual(result.state.cursor.accounts, {});
  assert.equal(transport.calls.length, 1, "no automatic retry on 429");
});

test("a failed durable page write cannot advance the in-memory budget or since_id", async () => {
  const s = settings();
  const initial = defaultXState(NOW);
  const transport = fakeTransport(() => jsonResponse({ data: [tweet(700)], meta: { result_count: 1 } }));
  let stateWrites = 0;
  await assert.rejects(
    collectXDispatchDrafts({
      settings: s,
      accounts: [account()],
      initialState: initial,
      now: NOW,
      token: "test-token",
      fetchImpl: transport.fetch,
      persistFetch: () => { throw new Error("simulated disk full while persisting fetched page"); },
      persistState: () => { stateWrites++; },
      runId: "disk-failure",
    }),
    /simulated disk full/,
  );
  assert.equal(stateWrites, 0, "state is not persisted when its page was not persisted first");
  assert.equal(initial.budget.dayReturned, 0);
  assert.deepEqual(initial.cursor.accounts, {});
  assert.equal(transport.calls.length, 1, "the failed write is not retried automatically");
});

test("dispatch ingestion gates live credentials on compliance and persists fetch before budget/cursor", async (t) => {
  const adjudicator = createContentAdjudicator({ env: ENV, port: scriptedPort() });
  const noFetch = async () => { throw new Error("network must not be called before compliance/credentials"); };

  const root = tempRoot(t, { xOverrides: { enabled: false } });
  let result = await ingestXDispatches({ root, adjudicator, env: { X_BEARER_TOKEN: "token" }, now: NOW, fetchImpl: noFetch });
  assert.equal(result.status, "x_disabled");

  fs.writeFileSync(path.join(root, "config", "x.json"), JSON.stringify({
    ...JSON.parse(fs.readFileSync(path.join(root, "config", "x.json"), "utf8")),
    enabled: true,
    compliance: { status: "pending_review", displayMode: "disabled", reviewedAt: null },
  }));
  result = await ingestXDispatches({ root, adjudicator, env: { X_BEARER_TOKEN: "token" }, now: NOW, fetchImpl: noFetch });
  assert.equal(result.status, "x_compliance_pending");

  fs.writeFileSync(path.join(root, "config", "x.json"), JSON.stringify({
    ...JSON.parse(fs.readFileSync(path.join(root, "config", "x.json"), "utf8")),
    enabled: true,
    compliance: { status: "reviewed", displayMode: "excerpt", reviewedAt: "2026-12-24" },
  }));
  result = await ingestXDispatches({ root, adjudicator, env: {}, now: NOW, fetchImpl: noFetch });
  assert.equal(result.status, "x_missing_credentials");

  const transport = fakeTransport(() =>
    jsonResponse({
      data: [
        tweet(501, {
          text: "We reproduced the failure on our own cluster and isolated the exact prompt boundary today.",
          entities: { urls: [{ expanded_url: "https://example.org/note", url: "https://t.co/x" }] },
        }),
        tweet(500, { referenced_tweets: [{ type: "quoted", id: "1" }] }),
      ],
      meta: { result_count: 2, newest_id: "501" },
    }),
  );
  result = await ingestXDispatches({ root, adjudicator, env: { X_BEARER_TOKEN: "secret-token" }, now: NOW, fetchImpl: transport.fetch, runId: "x-e2e" });
  assert.equal(result.status, "x_ok", JSON.stringify(result));
  assert.equal(result.mode, "excerpt");
  assert.equal(result.returnedPosts, 2);
  assert.equal(result.candidates, 1);
  assert.equal(result.included, 1);
  assert.equal(result.errors, 0);
  assert.equal(result.budget.state.dayReturned, 2);
  assert.equal(result.fetchFiles.length, 1);
  const state = JSON.parse(fs.readFileSync(path.join(root, "decisions", "x", "state.json"), "utf8"));
  assert.equal(state.budget.dayReturned, 2);
  assert.equal(state.cursor.accounts["1"].sinceId, "501");
  const fetchFile = path.join(root, result.fetchFiles[0]);
  assert.equal(fs.existsSync(fetchFile), true);
  const fetched = JSON.parse(fs.readFileSync(fetchFile, "utf8"));
  assert.equal(fetched.returnedCount, 2);
  assert.equal(fetched.candidates[0].tweetId, "501");
  assert.equal(Array.from(fetched.candidates[0].text).length, 30);
  const reviews = fs.readdirSync(path.join(root, "decisions", "dispatch-reviews"));
  assert.equal(reviews.length, 1);
  const decision = JSON.parse(fs.readFileSync(path.join(root, "decisions", "dispatch-reviews", reviews[0]), "utf8"));
  assert.equal(decision.include, true);
  assert.equal(decision.evidenceClass, "dispatch");
  assert.equal(decision.text, fetched.candidates[0].text);
  assert.equal("categoryId" in decision, false);
  assert.deepEqual(decision.links, ["https://example.org/note"]);
  const trusted = {
    ...compileContentJudgment({ config: { model: "x-fake-model", modelVersion: "x-fake-v1" }, samplesPerJudge: 1 }),
    model: decision.model,
    modelVersion: decision.modelVersion,
    engine: decision.judgmentEngine,
    version: decision.judgmentEngineVersion,
    rulebookVersion: decision.judgmentRulebookVersion,
    dispatchRuleFingerprint: adjudicator.dispatchRuleFingerprint,
  };
  assert.deepEqual(verifyDispatchDecision(decision, { trusted }), { kind: "archived", issues: [] });
  const indexLines = fs.readFileSync(path.join(root, "decisions", "dispatch-index.jsonl"), "utf8").trim().split("\n");
  assert.equal(indexLines.length, 1);
  assert.equal(JSON.parse(indexLines[0]).tweetId, "501");
  assert.equal(transport.calls[0].init.headers.Authorization, "Bearer secret-token");
  // The real offline verifier scans the separate dispatch ledger and recompiles
  // both classes from the checked-out rules without calling a model.
  const verified = spawnSync(process.execPath, [path.join(process.cwd(), "scripts", "verify-decisions.mjs"), "--json"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, LLM_API_KEY: "", X_BEARER_TOKEN: "" },
  });
  assert.equal(verified.status, 0, verified.stderr + verified.stdout);
  assert.deepEqual(
    { ok: JSON.parse(verified.stdout).ok, scanned: JSON.parse(verified.stdout).scanned, archived: JSON.parse(verified.stdout).archived, failed: JSON.parse(verified.stdout).failed },
    { ok: true, scanned: 1, archived: 1, failed: 0 },
  );
});

test("dispatch ingestion reports no-account, no-rule, compliance, and API errors without creating decisions", async (t) => {
  const noFetch = async () => { throw new Error("no network call is allowed for a gated run"); };
  const adjudicator = createContentAdjudicator({ env: ENV, port: scriptedPort() });

  const emptyRegistry = tempRoot(t, { accounts: [] });
  let result = await ingestXDispatches({ root: emptyRegistry, adjudicator, env: { X_BEARER_TOKEN: "token" }, now: NOW, fetchImpl: noFetch });
  assert.equal(result.status, "x_no_accounts");

  const noRulesRoot = tempRoot(t);
  result = await ingestXDispatches({ root: noRulesRoot, adjudicator: { dispatchRules: [] }, env: { X_BEARER_TOKEN: "token" }, now: NOW, fetchImpl: noFetch });
  assert.equal(result.status, "x_no_dispatch_rules");

  const pendingRoot = tempRoot(t, { xOverrides: { compliance: { status: "pending_review", displayMode: "disabled", reviewedAt: null } } });
  result = await ingestXDispatches({ root: pendingRoot, adjudicator, env: { X_BEARER_TOKEN: "token" }, now: NOW, fetchImpl: noFetch });
  assert.equal(result.status, "x_compliance_pending");

  const apiRoot = tempRoot(t);
  const transport = fakeTransport(() => jsonResponse({ title: "Service unavailable", detail: "Temporary outage", type: "service-unavailable" }, 503));
  result = await ingestXDispatches({ root: apiRoot, adjudicator, env: { X_BEARER_TOKEN: "token" }, now: NOW, fetchImpl: transport.fetch, runId: "api-failure" });
  assert.equal(result.status, "x_api_error");
  assert.equal(result.error.status, 503);
  assert.equal(result.error.code, "service-unavailable");
  assert.equal(result.returnedPosts, 0);
  assert.equal(result.candidates, 0);
  assert.equal(result.fetchFiles.length, 0);
  assert.equal(result.budget.state.dayReturned, 0);
  const persisted = JSON.parse(fs.readFileSync(path.join(apiRoot, "decisions", "x", "state.json"), "utf8"));
  assert.equal(persisted.budget.dayReturned, 0);
  assert.deepEqual(persisted.cursor.accounts, {});
  assert.equal(fs.existsSync(path.join(apiRoot, "decisions", "dispatch-reviews")), false);
  // A later successful RSS run is unaffected because no dispatch record or
  // error was thrown into its path; X only appears in the run summary.
});

test("normalization rejects malformed API tweet shapes without storing partial content", () => {
  assert.equal(normalizeFetchedTweet({ id: "1", author_id: "1", created_at: "2026-12-24T00:00:00Z", text: "x" }, { accountsById: new Map([["1", account()]]), mode: "excerpt", maxChars: 1 }).text, "x");
  assert.equal(normalizeFetchedTweet({}, { accountsById: new Map(), mode: "excerpt", maxChars: 10 }).disposition, "not_whitelisted");
});
