import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalUrlKey,
  findCanonicalSource,
  URL_KEY_RULES_VERSION,
} from "../lib/url-key.mjs";

test("URL key rules are versioned and only accept parseable http(s) URLs", () => {
  assert.equal(URL_KEY_RULES_VERSION, "url-key-v1");
  assert.equal(canonicalUrlKey("not a url"), null);
  assert.equal(canonicalUrlKey("ftp://example.com/a"), null);
  assert.equal(canonicalUrlKey("javascript:alert(1)"), null);
  assert.equal(canonicalUrlKey(""), null);
  assert.ok(canonicalUrlKey("http://example.com/a"));
});

test("URL key folds only declared high-precision differences", () => {
  assert.equal(
    canonicalUrlKey("HTTPS://Example.COM:443/Release/?utm_source=x&utm_medium=y#top"),
    canonicalUrlKey("https://example.com/Release"),
  );
  assert.equal(
    canonicalUrlKey("http://example.com:80/a?b=2&fbclid=z&a=1&gclid=q"),
    canonicalUrlKey("http://example.com/a?a=1&b=2"),
  );
  assert.notEqual(canonicalUrlKey("https://example.com/Release"), canonicalUrlKey("https://example.com/release"));
  assert.notEqual(canonicalUrlKey("https://example.com/a?id=1"), canonicalUrlKey("https://example.com/a?id=2"));
  assert.notEqual(canonicalUrlKey("https://example.com/a?ref=meaningful"), canonicalUrlKey("https://example.com/a"));
  assert.notEqual(canonicalUrlKey("https://example.com/a"), canonicalUrlKey("http://example.com/a"));
});

test("arXiv abs/pdf and version variants collapse to one paper ID only on arxiv.org", () => {
  const forms = [
    "https://arxiv.org/abs/2612.00001",
    "https://arxiv.org/abs/2612.00001v3",
    "https://www.arxiv.org/pdf/2612.00001.pdf",
    "https://arxiv.org/pdf/2612.00001v2.pdf",
    "https://arxiv.org/pdf/2612.00001v2",
  ];
  for (const form of forms) assert.equal(canonicalUrlKey(form), "arxiv:2612.00001");
  assert.notEqual(canonicalUrlKey("https://arxiv.org/abs/2612.00001"), canonicalUrlKey("https://arxiv.org/abs/2612.00002"));
  assert.notEqual(canonicalUrlKey("https://export.arxiv.org/abs/2612.00001"), "arxiv:2612.00001");
});

test("handoff matches only the exact versioned key and fails open on every miss", () => {
  const records = [
    { url: "https://arxiv.org/abs/2612.00001", urlHash: "r1" },
    { url: "https://news.example/story?id=1", urlHash: "r2" },
  ];
  assert.deepEqual(
    findCanonicalSource(["https://example.org/unrelated", "https://arxiv.org/pdf/2612.00001v2.pdf"], records),
    {
      canonicalSource: true,
      matchedUrlKey: "arxiv:2612.00001",
      matchedRecordUrl: "https://arxiv.org/abs/2612.00001",
      matchedRecordUrlHash: "r1",
    },
  );
  assert.equal(
    findCanonicalSource(["https://news.example/story?id=2&utm_source=x"], records).canonicalSource,
    false,
  );
  assert.equal(findCanonicalSource(["https://news.example/news.example/story"], records).canonicalSource, false);
  assert.equal(findCanonicalSource(["not a url", "https://t.co/short"], records).canonicalSource, false);
  assert.equal(findCanonicalSource([], records).canonicalSource, false);
  assert.equal(findCanonicalSource(["https://anything.example/"], []).canonicalSource, false);
  // No AMP/canonical inference without an explicit site equivalence rule.
  const amp = findCanonicalSource(["https://news.example/story.amp"], records);
  assert.equal(amp.canonicalSource, false);
});
