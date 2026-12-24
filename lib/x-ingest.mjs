/**
 * X dispatch ingestion orchestrator. RSS and records never depend on this path:
 * any X configuration, credential, API, budget, or adjudication problem is
 * reported in the run summary while RSS keeps its normal behavior.
 */
import fs from "node:fs";
import path from "node:path";
import {
  collectXDispatchDrafts,
  loadXSettings,
  loadXState,
  xComplianceGate,
  xRemainingBudget,
} from "./x-adapter.mjs";
import { buildDispatchObservedEvidence } from "./observations.mjs";
import { buildDispatchReviewRecord } from "./content-record.mjs";

function writeJsonAtomic(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

function uniqueJsonPath(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  let file = path.join(dir, name);
  if (!fs.existsSync(file)) return file;
  const ext = path.extname(name);
  const base = name.slice(0, -ext.length);
  for (let n = 1; n < 1000; n++) {
    const candidate = path.join(dir, `${base}-${n}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${base}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
}

function errorResult(error) {
  return {
    evidenceClass: "dispatch",
    include: false,
    categoryId: null,
    matchedRuleId: null,
    passingRuleIds: [],
    reason: `dispatch adjudication error: ${String(error?.message || error).slice(0, 200)}`,
    evidenceStatus: "insufficient",
    evidenceCitations: [],
    error: true,
    gateStatus: "error",
    judgment: null,
    gateRecord: null,
  };
}

/**
 * Run one X cycle. Live fetching is gated before credentials are read or any
 * network call is made. Fetched pages are durably written before cursor/budget
 * advancement, and every candidate decision is a separate dispatch ledger file.
 */
export async function ingestXDispatches({
  root = process.cwd(),
  adjudicator,
  env = process.env,
  now = new Date(),
  fetchImpl = globalThis.fetch,
  runId = `x-${Date.now()}`,
} = {}) {
  let loaded;
  try {
    loaded = loadXSettings(root);
  } catch (error) {
    return { status: "x_config_error", error: String(error?.message || error).slice(0, 300) };
  }
  const { settings, accounts } = loaded;
  const compliance = xComplianceGate(settings);
  if (!compliance.ok) {
    return {
      status: compliance.status,
      mode: settings.compliance.displayMode,
      complianceStatus: settings.compliance.status,
    };
  }
  const activeAccounts = accounts.active;
  if (activeAccounts.length === 0) {
    return { status: "x_no_accounts", mode: compliance.displayMode };
  }
  if (!adjudicator || !Array.isArray(adjudicator.dispatchRules) || adjudicator.dispatchRules.length === 0) {
    return { status: "x_no_dispatch_rules", mode: compliance.displayMode };
  }
  const token = env?.X_BEARER_TOKEN;
  if (typeof token !== "string" || token.trim() === "") {
    return { status: "x_missing_credentials", mode: compliance.displayMode };
  }

  const xDir = path.join(root, "decisions", "x");
  const stateFile = path.join(xDir, "state.json");
  const fetchDir = path.join(xDir, "fetches");
  const reviewDir = path.join(root, "decisions", "dispatch-reviews");
  const indexFile = path.join(root, "decisions", "dispatch-index.jsonl");
  let state = loadXState(stateFile, now);
  const startRemaining = xRemainingBudget(settings, state);
  let fetchSeq = 0;
  let savedState = state;
  const fetchFiles = [];

  const collected = await collectXDispatchDrafts({
    settings,
    accounts: activeAccounts,
    initialState: state,
    now,
    token,
    fetchImpl,
    runId,
    persistFetch: (record) => {
      fetchSeq++;
      const name = `${new Date(now).toISOString().replace(/[:.]/g, "-")}-${String(fetchSeq).padStart(3, "0")}.json`;
      const file = uniqueJsonPath(fetchDir, name);
      writeJsonAtomic(file, record);
      fetchFiles.push(path.relative(root, file));
    },
    persistState: (next) => {
      savedState = next;
      writeJsonAtomic(stateFile, next);
    },
  });
  state = collected.state;
  // Persist normalized rollover state even when no request was possible.
  writeJsonAtomic(stateFile, savedState);

  let included = 0;
  let rejected = 0;
  let errors = 0;
  const decidedAt = new Date(now).toISOString();
  for (const draft of collected.candidates) {
    const post = { ...draft, evidenceClass: "dispatch" };
    const observed = buildDispatchObservedEvidence(post);
    let result;
    try {
      result = await adjudicator.adjudicateDispatch(post, observed);
    } catch (error) {
      result = errorResult(error);
    }
    const record = buildDispatchReviewRecord({
      adjudicator,
      item: post,
      result,
      observed,
      runId,
      decidedAt,
    });
    const file = uniqueJsonPath(reviewDir, `${post.tweetId}-${Date.now()}.json`);
    writeJsonAtomic(file, record);
    fs.mkdirSync(path.dirname(indexFile), { recursive: true });
    fs.appendFileSync(
      indexFile,
      JSON.stringify({
        evidenceClass: "dispatch",
        tweetId: post.tweetId,
        url: post.url,
        decidedAt,
        reviewFile: path.relative(root, file),
      }) + "\n",
      "utf8",
    );
    if (result.error === true) errors++;
    else if (result.include === true) included++;
    else rejected++;
  }

  const base = {
    mode: compliance.displayMode,
    activeAccounts: activeAccounts.length,
    requests: collected.requests,
    returnedPosts: collected.returnedCount,
    candidates: collected.candidates.length,
    included,
    rejected,
    errors,
    skippedByDisposition: collected.skippedByDisposition,
    pages: collected.pages,
    fetchFiles,
    stopReason: collected.stopReason,
    budget: {
      state: state.budget,
      remainingAtStart: startRemaining,
      remaining: xRemainingBudget(settings, state),
      limits: {
        maxReturnedPostsPerDay: settings.budget.maxReturnedPostsPerDay,
        maxReturnedPostsPerMonth: settings.budget.maxReturnedPostsPerMonth,
        maxCandidatesPerRun: settings.api.maxCandidatesPerRun,
      },
    },
  };
  if (collected.apiError) {
    return {
      status: collected.candidates.length > 0 ? "x_partial_api_error" : "x_api_error",
      error: collected.apiError,
      ...base,
    };
  }
  if (collected.budgetExhausted) {
    return { status: "x_budget_exhausted", ...base };
  }
  return { status: "x_ok", ...base };
}
