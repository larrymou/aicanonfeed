/**
 * Hard constants — cannot be changed by community proposals yet (M5 experimental lock).
 * Temporary product choice while the loop is validated; more parameters are meant to
 * become voteable later (e.g. proposal quota, quorum size).
 */

/**
 * Two evidence classes, one shared edition.
 *
 * `record` is a first-party/primary artifact that exists and satisfies a record
 * charter rule. `dispatch` is a signed public post whose only claim is that the
 * named account said this at this time. They use separate observation schemas
 * and separate ledgers; neither is a sub-category of the other.
 */
export const EVIDENCE_CLASSES = Object.freeze(["record", "dispatch"]);

/** The only four content desks for primary records. Order here is display order. */
export const RECORD_DESKS = Object.freeze({
  releases: "Releases",
  research: "Research",
  business: "Business",
  policy: "Policy",
});

/**
 * Public conflict precedence for record rules. When a candidate concretely
 * passes more than one desk gate (and no gate abstains), the first desk wins.
 * Research/release objects outrank event desks; events outrank public policy.
 */
export const RECORD_PRIORITY = Object.freeze(["research", "releases", "business", "policy"]);
export const RECORD_PRECEDENCE_POLICY = "record-precedence-v1";

export const LABELS = {
  proposal: "proposal",
  voting: "voting",
  rejected: "rejected",
  ratified: "ratified",
  pendingMerge: "ratified_pending_merge",
  defeated: "defeated",
  expired: "expired_no_quorum",
  doNotMerge: "do-not-merge",
};

/** Stage labels are display-only. Quorum uses the unified formula; auto-merge uses AUTO_MERGE_MIN_STARS. */
export const MIN_QUORUM = 3;
export const QUORUM_MAX = 25;
/** Rule PRs are auto-merged only at or above this star count (human merge below). */
export const AUTO_MERGE_MIN_STARS = 200;
/** Votes only count if the account is at least this old (sockpuppet gate; required before auto-merge). */
export const MIN_ACCOUNT_AGE_DAYS = 30;
/** F1 cold-start founder casting vote (while stars < ceiling). Aligned with AUTO_MERGE_MIN_STARS. */
export const FOUNDER_LOGIN = "larrymou";
export const FOUNDER_STAR_CEILING = 200;
/**
 * Proposal filing quota (seriousness gate). Founder is unlimited while stars < FOUNDER_STAR_CEILING
 * (same star gate as F1). Everyone else: one open proposal at a time + one new proposal per UTC day.
 */
export const PROPOSAL_OPEN_LIMIT = 1;
export const PROPOSAL_DAILY_LIMIT = 1;

/**
 * Unified quorum formula (stars as electorate proxy — simple, public, gameable;
 * accepted for this experiment). Floor 3, steep log2 growth, cap 25.
 * Formula: min(25, max(3, floor(2 * log2(stars + 1)) - 7))
 * - 0★ → 3, 100★ → 6, 1k★ → 12, 10k★ → 19, ~65k★ → 25 (cap)
 * Community proposals cannot change this yet (M5 experimental lock); maintainers change code only.
 * Intended to become community-legislated later alongside related voting parameters.
 */
export function quorumForStars(stars) {
  const n = Math.max(0, Number(stars) || 0);
  const raw = Math.floor(Math.log2(n + 1) * 2) - 7;
  return Math.min(QUORUM_MAX, Math.max(MIN_QUORUM, raw));
}

export function stageForStars(stars) {
  const n = Math.max(0, Number(stars) || 0);
  const stage = n < 200 ? "S0" : n < 1000 ? "S1" : "S2";
  return { stage, stars: n, quorum: quorumForStars(n) };
}

/** Auto-merge is a pure star gate — independent of display stage labels. */
export function canAutoMerge(stars) {
  return Math.max(0, Number(stars) || 0) >= AUTO_MERGE_MIN_STARS;
}

export const RULE_ID_RE = /^\d+-\d+$/;
export const RULE_MAX_CHARS = 1500;
export const RULE_MAX_CHARS_GROUP = 500;
export const FEED_MAX_NEW_PER_RUN = 30;
/** Automatic paid attempts for a retryable content outcome before final non-include. */
export const CONTENT_RETRY_MAX_ATTEMPTS = 3;
export const SUMMARY_MAX_CHARS = 280;
/** Only ingest news published within this window (days). Avoids ancient RSS backlog. */
export const CONTENT_MAX_AGE_DAYS = 5;

/**
 * Per-feed ingest window in days. Optional `maxAgeDays` on a feeds.json entry
 * may only tighten the shared window (never exceed CONTENT_MAX_AGE_DAYS) so
 * ingest cannot accept items the shared edition will drop at display time.
 */
export function effectiveMaxAgeDays(feed) {
  const raw = Number(feed && feed.maxAgeDays);
  if (!Number.isFinite(raw) || raw <= 0) return CONTENT_MAX_AGE_DAYS;
  return Math.min(raw, CONTENT_MAX_AGE_DAYS);
}

/**
 * Ingest balance (not ranking): keep Research from flooding the mixed feed.
 * - Default per-source cap when feeds.json has no maxPerRun
 * - Hard share of a single run reserved for research (rest filled by non-research)
 */
export const DEFAULT_SOURCE_MAX_PER_RUN = 12;
export const RESEARCH_RUN_SHARE_MAX = 0.5;
/**
 * Display caps — editorial balance for the shared 5-day window.
 * Research is capped harder so arXiv volume cannot own the front page.
 */
export const PAGE_MAX_PER_CATEGORY = 25;
export const PAGE_MAX_RESEARCH = 10;

/** Display order for the record-only tab rail. Dispatches never appears here. */
export const RECORD_TAB_ORDER = Object.freeze(["all", ...Object.keys(RECORD_DESKS)]);

export function isResearchCategory(cat) {
  return cat === "research";
}

/** Only record desk slugs may appear as a record categoryId / tab filter. */
export function isCategory(id) {
  return typeof id === "string" && Object.prototype.hasOwnProperty.call(RECORD_DESKS, id);
}

export function isEvidenceClass(value) {
  return typeof value === "string" && EVIDENCE_CLASSES.includes(value);
}

/** Parse `<group>-<item>` ID. Returns { group, item } or null. */
export function parseRuleId(id) {
  const m = String(id || "").match(/^(\d+)-(\d+)$/);
  return m ? { group: Number(m[1]), item: Number(m[2]) } : null;
}

/** True if ID refers to a group definition (item === 0). */
export function isGroupRule(id) {
  const p = parseRuleId(id);
  return p !== null && p.item === 0;
}
