import test from "node:test";
import assert from "node:assert/strict";
import {
  isCharterV1Record,
  charterV1Desk,
  CHARTER_V1_DESK_BY_CATEGORY,
} from "../lib/legacy-records.mjs";
import { verifyContentDecision } from "../lib/canonproof/verify-decision.mjs";

function v1Record(overrides = {}) {
  return {
    include: false,
    judgmentEngine: "@canon/proof",
    judgmentRulebookVersion: 2,
    judgment: { engine: "@canon/proof", version: "0.4.0", status: "no_matching_rule" },
    ...overrides,
  };
}

test("Charter v1 records stay legacy and are never rebound as verified v2 records", () => {
  const old = v1Record();
  assert.equal(isCharterV1Record(old), true);
  assert.deepEqual(verifyContentDecision(old), { kind: "legacy", issues: [] });

  // Removing the v2 class marker from a v2 record must not make it legacy.
  const tamperedV2 = {
    evidenceClass: undefined,
    judgmentEngine: "@canon/proof",
    judgmentRulebookVersion: 3,
    judgment: { engine: "@canon/proof", version: "0.4.0", status: "no_matching_rule" },
  };
  assert.equal(isCharterV1Record(tamperedV2), false);
  assert.ok(verifyContentDecision(tamperedV2).issues.length > 0);
});

test("Charter v1 categories map to successor desks for historical display", () => {
  assert.equal(charterV1Desk("model-releases"), "releases");
  assert.equal(charterV1Desk("tools-oss"), "releases");
  assert.equal(charterV1Desk("industry"), "business");
  assert.equal(charterV1Desk("research"), "research");
  assert.equal(charterV1Desk("policy"), "policy");
  assert.equal(charterV1Desk("unknown"), null);
  assert.deepEqual(Object.keys(CHARTER_V1_DESK_BY_CATEGORY).sort(), [
    "industry",
    "model-releases",
    "policy",
    "research",
    "tools-oss",
  ]);
});
