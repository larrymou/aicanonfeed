import test from "node:test";
import assert from "node:assert/strict";
import {
  approvedNewsHostSet,
  isApprovedNewsHost,
  normalizeHost,
  validateApprovedMedia,
} from "../lib/approved-media.mjs";

const approved = [{ domain: "reuters.com" }, { domain: "spectrum.ieee.org" }, "apnews.com"];

test("approved hosts match exactly or as a true subdomain after case and trailing-dot folding", () => {
  for (const host of ["reuters.com", "REUTERS.COM", "reuters.com.", "www.reuters.com", "biz.reuters.com", "www.spectrum.ieee.org"]) {
    assert.equal(isApprovedNewsHost(host, approved), true, host);
  }
  assert.equal(normalizeHost(" WWW.Reuters.COM. "), "www.reuters.com");
});

test("look-alikes, sibling suffixes, bare TLDs and empty hosts are never approved", () => {
  for (const host of [
    "notreuters.com",
    "reuters.com.evil.example",
    "reuters-com.example",
    "reuters.co",
    "www.reuters.com.attacker.example",
    "spectrum.ieee.org.evil.example",
    "ieee.org",
    "com",
    "localhost",
    "",
    null,
  ]) {
    assert.equal(isApprovedNewsHost(host, approved), false, String(host));
  }
  assert.equal(isApprovedNewsHost("reuters.com", []), false);
});

test("allowlist validation rejects duplicates, invalid domains and missing editorial basis; disabled entries do not match", () => {
  assert.throws(() => validateApprovedMedia({}), /media array/);
  assert.throws(() => validateApprovedMedia({ media: [{ domain: "reuters.com", name: "Reuters", basis: "x", joinedAt: "2026-12-24" }, { domain: "Reuters.com", name: "dup", basis: "x", joinedAt: "2026-12-24" }] }), /duplicate domain/);
  assert.throws(() => validateApprovedMedia({ media: [{ domain: "https://reuters.com/path", name: "Reuters", basis: "x", joinedAt: "2026-12-24" }] }), /invalid domain/);
  assert.throws(() => validateApprovedMedia({ media: [{ domain: "reuters.com", name: "Reuters", basis: "", joinedAt: "2026-12-24" }] }), /required/);
  const entries = validateApprovedMedia({ media: [
    { domain: "reuters.com", name: "Reuters", basis: "editorial standards", joinedAt: "2026-12-24" },
    { domain: "old.example", name: "Retired", basis: "former", joinedAt: "2026-12-24", active: false },
  ] });
  assert.deepEqual(entries.map((entry) => entry.domain), ["reuters.com"]);
  assert.deepEqual([...approvedNewsHostSet(entries)], ["reuters.com"]);
});
