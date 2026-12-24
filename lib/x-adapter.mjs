/**
 * Minimal, official-API-only X adapter.
 *
 * No SDK, browser, cookies, or third-party scraping service. Credentials come
 * only from X_BEARER_TOKEN in the environment. This module is deliberately
 * offline-testable: all network behavior is an injected fetch-shaped function.
 */
import fs from "node:fs";
import path from "node:path";

export const X_API_MIN_RESULTS = 5;
export const X_API_MAX_RESULTS = 100;
export const X_TWEET_FIELDS = "author_id,created_at,referenced_tweets,entities,note_tweet";
export const X_COMPLIANCE_DISPLAY_MODES = Object.freeze(["full", "excerpt"]);
export const X_ROLES = Object.freeze(["institution", "individual"]);

export class XApiError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = "XApiError";
    this.status = status;
    this.code = code;
  }
}

function positiveInteger(value, label) {
  if (!Number.isInteger(value) || value < 1) throw new Error(`${label} must be a positive integer`);
  return value;
}

export function validateXSettings(settings) {
  if (!settings || typeof settings !== "object") throw new Error("x config must be an object");
  if (settings.version !== 1) throw new Error("x config version must be 1");
  if (typeof settings.enabled !== "boolean") throw new Error("x config enabled must be boolean");
  const compliance = settings.compliance || {};
  if (!["pending_review", "reviewed"].includes(compliance.status)) {
    throw new Error("x compliance.status must be pending_review or reviewed");
  }
  if (!["disabled", ...X_COMPLIANCE_DISPLAY_MODES].includes(compliance.displayMode)) {
    throw new Error("x compliance.displayMode must be disabled, excerpt, or full");
  }
  if (compliance.status === "reviewed" && compliance.displayMode !== "disabled" && !compliance.reviewedAt) {
    throw new Error("reviewed X display mode requires reviewedAt");
  }
  const api = settings.api || {};
  const baseUrl = String(api.baseUrl || "");
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("x api.baseUrl must be a valid URL");
  }
  if (parsed.protocol !== "https:" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error("x api.baseUrl must use https");
  }
  const maxCandidatesPerRun = positiveInteger(api.maxCandidatesPerRun, "x api.maxCandidatesPerRun");
  if (maxCandidatesPerRun < X_API_MIN_RESULTS || maxCandidatesPerRun > X_API_MAX_RESULTS) {
    throw new Error(`x api.maxCandidatesPerRun must be ${X_API_MIN_RESULTS}..${X_API_MAX_RESULTS}`);
  }
  const timeoutMs = positiveInteger(api.timeoutMs, "x api.timeoutMs");
  const budget = settings.budget || {};
  const normalizedBudget = {
    maxAccounts: positiveInteger(budget.maxAccounts, "x budget.maxAccounts"),
    maxReturnedPostsPerMonth: positiveInteger(budget.maxReturnedPostsPerMonth, "x budget.maxReturnedPostsPerMonth"),
    maxReturnedPostsPerDay: positiveInteger(budget.maxReturnedPostsPerDay, "x budget.maxReturnedPostsPerDay"),
    pricePerPostUsd: Number(budget.pricePerPostUsd),
    consoleHardLimitUsd: Number(budget.consoleHardLimitUsd),
  };
  if (!(normalizedBudget.pricePerPostUsd > 0) || !(normalizedBudget.consoleHardLimitUsd > 0)) {
    throw new Error("x budget prices must be positive numbers");
  }
  const display = settings.display || {};
  const excerptMaxChars = positiveInteger(display.excerptMaxChars, "x display.excerptMaxChars");
  if (excerptMaxChars > 1000) throw new Error("x display.excerptMaxChars must be <= 1000");
  if (normalizedBudget.maxReturnedPostsPerDay > normalizedBudget.maxReturnedPostsPerMonth) {
    throw new Error("x daily returned-post budget cannot exceed monthly budget");
  }
  return {
    ...settings,
    api: { ...api, baseUrl: baseUrl.replace(/\/+$/, ""), maxCandidatesPerRun, timeoutMs },
    budget: normalizedBudget,
    display: { excerptMaxChars },
  };
}

export function validateXAccounts(config, settings) {
  const maxAccounts = settings?.budget?.maxAccounts ?? 30;
  if (!config || typeof config !== "object" || !Array.isArray(config.accounts)) {
    throw new Error("x accounts config must contain an accounts array");
  }
  if (config.accounts.length > maxAccounts) {
    throw new Error(`x whitelist has ${config.accounts.length} accounts; max is ${maxAccounts}`);
  }
  const ids = new Set();
  const handles = new Set();
  const accounts = [];
  for (const [index, raw] of config.accounts.entries()) {
    const userId = String(raw?.userId ?? "");
    const handle = String(raw?.handle ?? "").replace(/^@/, "");
    if (!/^\d{1,20}$/.test(userId)) throw new Error(`x account[${index}]: userId must be a numeric user ID`);
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) throw new Error(`x account[${index}]: invalid handle`);
    if (!X_ROLES.includes(raw?.role)) throw new Error(`x account[${index}]: role must be institution or individual`);
    if (!String(raw?.basis || "").trim()) throw new Error(`x account[${index}]: basis is required`);
    if (!String(raw?.affiliation || "").trim()) throw new Error(`x account[${index}]: affiliation is required`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw?.joinedAt || ""))) {
      throw new Error(`x account[${index}]: joinedAt must be YYYY-MM-DD`);
    }
    if (raw.disabledAt != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(raw.disabledAt))) {
      throw new Error(`x account[${index}]: disabledAt must be null or YYYY-MM-DD`);
    }
    const idKey = userId;
    const handleKey = handle.toLowerCase();
    if (ids.has(idKey)) throw new Error(`x account[${index}]: duplicate userId ${userId}`);
    if (handles.has(handleKey)) throw new Error(`x account[${index}]: duplicate handle ${handle}`);
    ids.add(idKey);
    handles.add(handleKey);
    accounts.push({
      userId,
      handle,
      role: raw.role,
      affiliation: String(raw.affiliation).trim(),
      basis: String(raw.basis).trim(),
      joinedAt: String(raw.joinedAt),
      disabledAt: raw.disabledAt ?? null,
    });
  }
  const active = accounts.filter((account) => account.disabledAt == null);
  return { all: accounts, active };
}

export function loadXSettings(root = process.cwd()) {
  const file = path.join(root, "config", "x.json");
  const accountsFile = path.join(root, "config", "x-accounts.json");
  if (!fs.existsSync(file)) throw new Error("missing config/x.json");
  const settings = validateXSettings(JSON.parse(fs.readFileSync(file, "utf8")));
  const accountConfig = fs.existsSync(accountsFile)
    ? JSON.parse(fs.readFileSync(accountsFile, "utf8"))
    : { version: 1, accounts: [] };
  return { settings, accounts: validateXAccounts(accountConfig, settings) };
}

/** Compliance must be reviewed and a permitted display mode selected before any live fetch. */
export function xComplianceGate(settings) {
  if (settings.enabled !== true) return { ok: false, status: "x_disabled" };
  if (settings.compliance?.status !== "reviewed") {
    return { ok: false, status: "x_compliance_pending" };
  }
  if (settings.compliance?.displayMode === "disabled") {
    return { ok: false, status: "x_disabled_compliance" };
  }
  if (!X_COMPLIANCE_DISPLAY_MODES.includes(settings.compliance?.displayMode)) {
    return { ok: false, status: "x_disabled_compliance" };
  }
  return { ok: true, status: "x_compliant", displayMode: settings.compliance.displayMode };
}

export function xPeriodKeys(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const iso = d.toISOString();
  return { month: iso.slice(0, 7), day: iso.slice(0, 10) };
}

export function defaultXState(now = new Date()) {
  const { month, day } = xPeriodKeys(now);
  return {
    version: 1,
    budget: { month, monthReturned: 0, day, dayReturned: 0 },
    cursor: { nextAccountId: null, accounts: {} },
  };
}

/** Roll over UTC day/month counters. Counts never decrease within a period. */
export function normalizeXState(raw, now = new Date()) {
  const base = raw && typeof raw === "object" ? JSON.parse(JSON.stringify(raw)) : defaultXState(now);
  const period = xPeriodKeys(now);
  const budget = base.budget && typeof base.budget === "object" ? base.budget : {};
  const normalized = {
    version: 1,
    budget: {
      month: period.month,
      monthReturned: budget.month === period.month ? Math.max(0, Number(budget.monthReturned) || 0) : 0,
      day: period.day,
      dayReturned: budget.day === period.day ? Math.max(0, Number(budget.dayReturned) || 0) : 0,
    },
    cursor: {
      nextAccountId: base.cursor?.nextAccountId ?? null,
      accounts: base.cursor?.accounts && typeof base.cursor.accounts === "object" ? base.cursor.accounts : {},
    },
  };
  return normalized;
}

export function loadXState(file, now = new Date()) {
  if (!fs.existsSync(file)) return defaultXState(now);
  return normalizeXState(JSON.parse(fs.readFileSync(file, "utf8")), now);
}

export function xRemainingBudget(settings, state) {
  const b = state.budget;
  return {
    day: Math.max(0, settings.budget.maxReturnedPostsPerDay - b.dayReturned),
    month: Math.max(0, settings.budget.maxReturnedPostsPerMonth - b.monthReturned),
  };
}

export function tweetText(tweet) {
  if (typeof tweet?.note_tweet?.text === "string" && tweet.note_tweet.text.trim()) {
    return tweet.note_tweet.text;
  }
  return typeof tweet?.text === "string" ? tweet.text : "";
}

/** Allow only code-point-safe prefixing for the conservative excerpt mode. */
export function applyXTextPolicy(rawText, { mode, maxChars }) {
  const text = String(rawText ?? "");
  if (mode === "full") return { text, textMode: "full" };
  if (mode !== "excerpt") throw new Error(`unknown X display mode: ${String(mode)}`);
  const points = Array.from(text);
  return { text: points.slice(0, maxChars).join(""), textMode: "excerpt" };
}

export function extractExpandedLinks(tweet) {
  const out = [];
  const seen = new Set();
  // Long-form notes keep their own entities; collect both sets and dedupe.
  const entries = [
    ...(Array.isArray(tweet?.entities?.urls) ? tweet.entities.urls : []),
    ...(Array.isArray(tweet?.note_tweet?.entities?.urls) ? tweet.note_tweet.entities.urls : []),
  ];
  for (const item of entries) {
    const raw = item?.expanded_url || item?.unwound_url || null;
    if (!raw) continue;
    try {
      const u = new URL(raw);
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
    } catch {
      continue;
    }
    const url = String(raw);
    if (!seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

/**
 * Normalize one API tweet. Ineligible/invalid items keep only identifiers and
 * a disposition; only a top-level post from a whitelisted account keeps text.
 */
export function normalizeFetchedTweet(tweet, { accountsById, mode, maxChars }) {
  const tweetId = String(tweet?.id ?? "");
  const authorId = String(tweet?.author_id ?? "");
  const base = {
    tweetId,
    authorId,
    publishedAt: tweet?.created_at ?? null,
    url: tweetId ? `https://x.com/i/web/status/${tweetId}` : null,
  };
  const account = accountsById.get(authorId);
  if (!account) return { ...base, disposition: "not_whitelisted" };
  if (account.disabledAt != null) return { ...base, disposition: "account_disabled" };
  if (!tweetId || !tweet?.created_at) return { ...base, disposition: "missing_required_fields" };
  const references = Array.isArray(tweet?.referenced_tweets) ? tweet.referenced_tweets : [];
  if (references.length > 0) {
    return {
      ...base,
      disposition: "not_top_level_original",
      referencedTypes: [...new Set(references.map((ref) => String(ref?.type || "unknown")))].sort(),
    };
  }
  const rawText = tweetText(tweet);
  if (!rawText.trim()) return { ...base, disposition: "missing_text" };
  const { text, textMode } = applyXTextPolicy(rawText, { mode, maxChars });
  if (!text.trim()) return { ...base, disposition: "empty_after_policy" };
  return {
    ...base,
    disposition: "candidate",
    accountEligible: true,
    referencedTweets: [],
    handle: account.handle,
    role: account.role,
    text,
    textMode,
    links: extractExpandedLinks(tweet),
  };
}

function compareIds(a, b) {
  if (a == null) return b;
  if (b == null) return a;
  try {
    const ai = BigInt(a);
    const bi = BigInt(b);
    return ai >= bi ? a : b;
  } catch {
    return String(a) >= String(b) ? a : b;
  }
}

function maxTweetId(data, meta) {
  let max = null;
  for (const tweet of data || []) {
    if (tweet?.id != null) max = compareIds(max, String(tweet.id));
  }
  if (max == null && meta?.newest_id != null) max = String(meta.newest_id);
  return max;
}

/**
 * Advance only after the returned page has been durably recorded. `since_id`
 * remains the baseline until older pages (next_token) are drained, so no
 * returned-but-not-yet-fetched gap is skipped.
 */
export function advanceAccountCursor(previous, { data, meta }) {
  const prev = {
    sinceId: previous?.sinceId ?? null,
    pendingToken: previous?.pendingToken ?? null,
    cycleNewestId: previous?.cycleNewestId ?? null,
  };
  const nextToken = meta?.next_token ? String(meta.next_token) : null;
  const pageNewest = maxTweetId(data, meta);
  if (prev.pendingToken) {
    const cycleNewest = compareIds(prev.cycleNewestId, pageNewest);
    if (nextToken) {
      return { sinceId: prev.sinceId, pendingToken: nextToken, cycleNewestId: cycleNewest };
    }
    return { sinceId: cycleNewest || prev.sinceId || null, pendingToken: null, cycleNewestId: null };
  }
  const cycleNewest = compareIds(prev.sinceId, pageNewest);
  if (nextToken) {
    return { sinceId: prev.sinceId, pendingToken: nextToken, cycleNewestId: cycleNewest };
  }
  return { sinceId: cycleNewest || null, pendingToken: null, cycleNewestId: null };
}

export function buildXRequest({ settings, account, cursor, maxResults }) {
  const params = new URLSearchParams({
    max_results: String(maxResults),
    "tweet.fields": X_TWEET_FIELDS,
    exclude: "retweets,replies",
  });
  if (cursor?.pendingToken) params.set("next_token", cursor.pendingToken);
  else if (cursor?.sinceId) params.set("since_id", cursor.sinceId);
  return `${settings.api.baseUrl}/users/${encodeURIComponent(account.userId)}/tweets?${params.toString()}`;
}

/** One request, no automatic retry. Failure never advances a cursor or budget. */
export async function fetchXPostPage({
  settings,
  account,
  cursor,
  maxResults,
  token,
  fetchImpl = globalThis.fetch,
}) {
  if (typeof token !== "string" || token.trim() === "") {
    throw new XApiError("X_BEARER_TOKEN is not configured", { code: "missing_credentials" });
  }
  if (typeof fetchImpl !== "function") throw new XApiError("fetch is unavailable", { code: "missing_fetch" });
  if (!Number.isInteger(maxResults) || maxResults < X_API_MIN_RESULTS || maxResults > X_API_MAX_RESULTS) {
    throw new XApiError(`invalid maxResults ${String(maxResults)}`, { code: "invalid_request" });
  }
  const url = buildXRequest({ settings, account, cursor, maxResults });
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(settings.api.timeoutMs),
    });
  } catch (error) {
    throw new XApiError(`X request failed: ${String(error?.message || error).slice(0, 200)}`, {
      code: error?.name === "TimeoutError" ? "timeout" : "network_error",
    });
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const detail = payload?.detail || payload?.title || payload?.errors?.[0]?.message || response.statusText;
    throw new XApiError(`X API HTTP ${response.status}: ${String(detail || "").slice(0, 240)}`, {
      status: response.status,
      code: payload?.type || payload?.code || "http_error",
    });
  }
  if (!payload || typeof payload !== "object") {
    throw new XApiError("X API returned a non-JSON response body", { code: "invalid_response" });
  }
  const data = Array.isArray(payload.data) ? payload.data : [];
  if (payload.data !== undefined && !Array.isArray(payload.data)) {
    throw new XApiError("X API returned a malformed data field", { code: "invalid_response" });
  }
  const resultCount = Number.isInteger(payload.meta?.result_count)
    ? Math.max(0, payload.meta.result_count)
    : data.length;
  // Conservative billing/accounting: returned posts, not accepted candidates.
  const returnedCount = Math.max(data.length, resultCount);
  return {
    data,
    meta: payload.meta && typeof payload.meta === "object" ? payload.meta : {},
    returnedCount,
    url,
  };
}

/**
 * Read at most one page per selected account, round-robin, until candidates or
 * the executable daily/monthly/request-window budget stops the run. Every page
 * is handed to persistFetch before budget and cursors are advanced.
 */
export async function collectXDispatchDrafts({
  settings,
  accounts,
  initialState,
  now = new Date(),
  token,
  fetchImpl = globalThis.fetch,
  persistFetch = () => {},
  persistState = () => {},
  runId = "run",
}) {
  let state = normalizeXState(initialState, now);
  const result = {
    state,
    candidates: [],
    pages: [],
    skippedByDisposition: {},
    returnedCount: 0,
    stopReason: null,
    budgetExhausted: false,
    apiError: null,
    requests: 0,
  };
  const active = accounts || [];
  if (active.length === 0) {
    result.stopReason = "no_accounts";
    return result;
  }
  const byId = new Map(active.map((account) => [account.userId, account]));
  const startAt = Math.max(0, active.findIndex((a) => a.userId === state.cursor.nextAccountId));
  const visited = new Set();
  let firstIndex = startAt;
  while (visited.size < active.length) {
    const slots = settings.api.maxCandidatesPerRun - result.candidates.length;
    if (slots <= 0) {
      result.stopReason = "candidate_limit";
      break;
    }
    const remaining = xRemainingBudget(settings, state);
    if (remaining.day < X_API_MIN_RESULTS || remaining.month < X_API_MIN_RESULTS) {
      result.stopReason = remaining.month < X_API_MIN_RESULTS ? "monthly_returned_budget" : "daily_returned_budget";
      result.budgetExhausted = true;
      break;
    }
    if (slots < X_API_MIN_RESULTS) {
      result.stopReason = "candidate_request_window";
      break;
    }
    // Find next unvisited active account, cycling once through the whitelist.
    let account = null;
    for (let step = 0; step < active.length; step++) {
      const idx = (firstIndex + step) % active.length;
      if (!visited.has(active[idx].userId)) {
        account = active[idx];
        firstIndex = (idx + 1) % active.length;
        break;
      }
    }
    if (!account) break;
    visited.add(account.userId);
    const maxResults = Math.min(slots, remaining.day, remaining.month, X_API_MAX_RESULTS);
    if (maxResults < X_API_MIN_RESULTS) {
      result.stopReason = "candidate_request_window";
      break;
    }
    const previousCursor = state.cursor.accounts[account.userId] || {
      sinceId: null,
      pendingToken: null,
      cycleNewestId: null,
    };
    let page;
    try {
      result.requests++;
      page = await fetchXPostPage({
        settings,
        account,
        cursor: previousCursor,
        maxResults,
        token,
        fetchImpl,
      });
    } catch (error) {
      result.apiError = {
        code: error.code || "api_error",
        status: error.status ?? null,
        message: String(error.message || error).slice(0, 300),
        accountId: account.userId,
      };
      // Leave this account's cursor untouched, but do not let one failing
      // account wedge the round-robin. The next run starts with the next one.
      state = {
        ...state,
        cursor: { ...state.cursor, nextAccountId: active[firstIndex].userId },
      };
      persistState(state);
      result.state = state;
      result.stopReason = "api_error";
      break;
    }
    if (page.returnedCount > maxResults) {
      result.apiError = {
        code: "oversized_response",
        status: null,
        message: `X returned ${page.returnedCount} posts for a max_results=${maxResults} request`,
        accountId: account.userId,
      };
      result.stopReason = "api_error";
      break;
    }
    const returnedCount = page.returnedCount;
    const normalized = page.data.map((tweet) =>
      normalizeFetchedTweet(tweet, {
        accountsById: byId,
        mode: settings.compliance.displayMode,
        maxChars: settings.display.excerptMaxChars,
      }),
    );
    const candidates = normalized.filter((item) => item.disposition === "candidate");
    const skipped = normalized.filter((item) => item.disposition !== "candidate");
    for (const item of skipped) {
      result.skippedByDisposition[item.disposition] = (result.skippedByDisposition[item.disposition] || 0) + 1;
    }
    const fetchedAt = new Date(now).toISOString();
    const fetchRecord = {
      runId,
      fetchedAt,
      account: { userId: account.userId, handle: account.handle },
      request: { maxResults, usedPendingToken: Boolean(previousCursor.pendingToken), sinceId: previousCursor.sinceId || null },
      returnedCount,
      candidates,
      skipped,
      nextToken: page.meta?.next_token ? String(page.meta.next_token) : null,
    };
    // Persist the fetched page BEFORE advancing budget or cursors.
    persistFetch(fetchRecord);
    const nextBudget = {
      ...state.budget,
      dayReturned: state.budget.dayReturned + returnedCount,
      monthReturned: state.budget.monthReturned + returnedCount,
    };
    const nextCursor = advanceAccountCursor(previousCursor, { data: page.data, meta: page.meta });
    state = {
      ...state,
      budget: nextBudget,
      cursor: {
        nextAccountId: active[firstIndex].userId,
        accounts: { ...state.cursor.accounts, [account.userId]: nextCursor },
      },
    };
    persistState(state);
    result.state = state;
    result.returnedCount += returnedCount;
    result.candidates.push(...candidates);
    result.pages.push({
      accountId: account.userId,
      handle: account.handle,
      returnedCount,
      candidateCount: candidates.length,
      skippedCount: skipped.length,
    });
    if (result.candidates.length >= settings.api.maxCandidatesPerRun) {
      result.stopReason = "candidate_limit";
      break;
    }
  }
  if (!result.stopReason) {
    result.stopReason = result.budgetExhausted ? "returned_budget" : "accounts_checked";
  }
  return result;
}
