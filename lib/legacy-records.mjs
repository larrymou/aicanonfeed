/**
 * Read-only compatibility for record decisions written under Charter v1.
 *
 * The v1 ledger was produced under a different rulebook. It is never rewritten
 * or presented as verified under Charter v2; these helpers only let the public
 * edition keep showing those historical includes under their successor desks.
 */

export const CHARTER_V1_RECORD_RULEBOOK_VERSION = 2;

/** Charter v1 record category -> Charter v2 record desk. */
export const CHARTER_V1_DESK_BY_CATEGORY = Object.freeze({
  "model-releases": "releases",
  "tools-oss": "releases",
  industry: "business",
  research: "research",
  policy: "policy",
});

/** True only for a CanonProof record archived under the pre-v2 record rulebook. */
export function isCharterV1Record(decision) {
  return Boolean(
    decision &&
      typeof decision === "object" &&
      decision.evidenceClass === undefined &&
      decision.judgmentEngine === "@canon/proof" &&
      decision.judgmentRulebookVersion === CHARTER_V1_RECORD_RULEBOOK_VERSION &&
      decision.judgment &&
      typeof decision.judgment === "object",
  );
}

/** Successor desk for a historical v1 category, or null when unrecognised. */
export function charterV1Desk(categoryId) {
  return Object.prototype.hasOwnProperty.call(CHARTER_V1_DESK_BY_CATEGORY, categoryId)
    ? CHARTER_V1_DESK_BY_CATEGORY[categoryId]
    : null;
}
