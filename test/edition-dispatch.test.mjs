/** Static-edition integration: top Dispatches block, record-only tabs, fail-open URL handoff. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.now();
const ISO = new Date(NOW - 60 * 60 * 1000).toISOString();

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aicanonfeed-edition-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(ROOT, "rules"), path.join(root, "rules"), { recursive: true });
  const record = {
    evidenceClass: "record",
    include: true,
    gateStatus: "matched",
    matchedRuleId: "1-1",
    categoryId: "releases",
    title: "RECORD_SENTINEL Acme Model 2",
    summary: "Primary release artifact.",
    url: "https://www.reuters.com/story/?utm_source=feed",
    pubDate: ISO,
    decidedAt: ISO,
    sourceName: "Reuters",
    reason: "The release is substantive and maker-published.",
    ruleFingerprint: "ruleset-sentinel",
    judgment: { engine: "golden-engine", version: "1" },
  };
  writeJson(path.join(root, "decisions", "content-reviews", "record-1.json"), record);
  const base = {
    evidenceClass: "dispatch",
    include: true,
    gateStatus: "matched",
    matchedRuleId: "5-1",
    categoryId: null,
    tweetId: "9001",
    authorId: "101",
    role: "individual",
    publishedAt: ISO,
    adjudicatedAt: ISO,
    ruleFingerprint: "dispatch-ruleset",
    reason: "Concrete firsthand statement.",
  };
  const hidden = {
    ...base,
    tweetId: "9001",
    handle: "duplicate_handle",
    text: "HIDDEN_DISPATCH_SENTINEL canonical duplicate",
    url: "https://x.com/i/web/status/9001",
    links: ["https://www.reuters.com/story?utm_medium=social#comments"],
    textMode: "full",
  };
  writeJson(path.join(root, "decisions", "dispatch-reviews", "9001-hidden.json"), hidden);
  writeJson(path.join(root, "decisions", "dispatch-reviews", "9002-visible.json"), {
    ...base,
    tweetId: "9002",
    handle: "lab_lead",
    role: "individual",
    text: "VISIBLE_DISPATCH_SENTINEL <img src=x onerror=alert(1)>",
    url: "https://x.com/lab_lead/status/9002",
    links: ["https://arxiv.org/pdf/2612.00042v2.pdf", "javascript:alert(1)"],
    textMode: "excerpt",
  });
  writeJson(path.join(root, "decisions", "dispatch-reviews", "9003-institution.json"), {
    ...base,
    tweetId: "9003",
    handle: "acme_ai",
    role: "institution",
    text: "VISIBLE_INSTITUTION_SENTINEL official incident update",
    url: "https://x.com/acme_ai/status/9003",
    links: ["not a parseable URL"],
    textMode: "full",
  });
  writeJson(path.join(root, "decisions", "dispatch-reviews", "9004-other-path.json"), {
    ...base,
    tweetId: "9004",
    handle: "other_path",
    role: "individual",
    text: "VISIBLE_OTHER_PATH_SENTINEL",
    url: "https://x.com/other_path/status/9004",
    links: ["https://www.reuters.com/story/commentary/?utm_source=x"],
    textMode: "full",
  });
  writeJson(path.join(root, "decisions", "dispatch-reviews", "9005-rejected.json"), {
    ...base,
    tweetId: "9005",
    include: false,
    handle: "rejected",
    text: "REJECTED_DISPATCH_SENTINEL",
    url: "https://x.com/rejected/status/9005",
    links: [],
  });
  writeJson(path.join(root, "decisions", "dispatch-reviews", "9006-stale.json"), {
    ...base,
    tweetId: "9006",
    handle: "stale",
    publishedAt: new Date(NOW - 40 * 24 * 60 * 60 * 1000).toISOString(),
    adjudicatedAt: new Date(NOW - 40 * 24 * 60 * 60 * 1000).toISOString(),
    text: "STALE_DISPATCH_SENTINEL",
    url: "https://x.com/stale/status/9006",
    links: [],
  });
  return { root, hiddenFile: path.join(root, "decisions", "dispatch-reviews", "9001-hidden.json"), recordFile: path.join(root, "decisions", "content-reviews", "record-1.json"), record };
}

function build(root) {
  return spawnSync(process.execPath, [path.join(ROOT, "scripts", "build-pages.mjs")], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GITHUB_TOKEN: "", GITHUB_REPOSITORY: "", GH_REPO: "", REPO_SLUG: "" },
    timeout: 60_000,
  });
}

test("edition renders signed Dispatches above Records, record-only desk tabs, and hides only exact canonical duplicates", (t) => {
  const { root, hiddenFile, recordFile, record } = fixture(t);
  const before = fs.readFileSync(hiddenFile, "utf8");
  const run = build(root);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /wrote .*docs\/index\.html/);
  const html = fs.readFileSync(path.join(root, "docs", "index.html"), "utf8");
  const dispatchStart = html.indexOf('<section class="block dispatches" id="dispatches"');
  const recordsStart = html.indexOf('<section class="block" id="latest"');
  assert.ok(dispatchStart > 0 && recordsStart > dispatchStart, "Dispatches block is above Records");

  const tabs = [...html.matchAll(/<button[^>]*data-tab="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(tabs, ["all", "releases", "research", "business", "policy"]);
  assert.equal(tabs.includes("dispatch"), false);
  assert.equal((html.match(/data-evidence-class="record"/g) || []).length, 1);
  assert.equal((html.match(/data-evidence-class="dispatch"/g) || []).length, 3);
  // Dispatch cards are outside the record feed controlled by the desk tabs.
  const feedStart = html.indexOf('<div id="feed">');
  const feedEnd = html.indexOf('<p class="empty" id="empty-filter"', feedStart);
  const feedHtml = html.slice(feedStart, feedEnd);
  assert.match(feedHtml, /RECORD_SENTINEL/);
  assert.doesNotMatch(feedHtml, /VISIBLE_DISPATCH_SENTINEL|VISIBLE_INSTITUTION_SENTINEL|VISIBLE_OTHER_PATH_SENTINEL/);

  assert.ok(html.includes("VISIBLE_DISPATCH_SENTINEL"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.equal(html.includes("<img src=x onerror=alert(1)>"), false, "dispatch text is escaped");
  assert.ok(html.includes("Individual account · personal view, not an institutional statement"));
  assert.ok(html.includes("Institution account · official voice"));
  assert.ok(html.includes("arxiv.org"), "expanded link host is displayed");
  assert.equal(html.includes("javascript:alert(1)"), false, "unsafe expanded links are dropped");
  assert.equal((html.match(/<span class="cat cat-dispatch">Dispatch<\/span>/g) || []).length, 3, "dispatch cards use only the Dispatch label");

  assert.equal(html.includes("HIDDEN_DISPATCH_SENTINEL"), false, "canonical duplicate dispatch is hidden from display");
  assert.equal(html.includes("REJECTED_DISPATCH_SENTINEL"), false);
  assert.equal(html.includes("STALE_DISPATCH_SENTINEL"), false);
  assert.ok(html.includes("VISIBLE_OTHER_PATH_SENTINEL"), "a different path fails open and stays visible");
  assert.match(html, /1 admitted dispatch is hidden because an expanded link exactly matches a displayed record \(url-key-v1\)/);
  assert.equal(fs.readFileSync(hiddenFile, "utf8"), before, "handoff never deletes or rewrites the dispatch ledger decision");
  assert.equal(fs.existsSync(hiddenFile), true);
  assert.ok(html.includes("url-key-v1"));

  // An invalid record category is a hard build failure, never a silently dropped tile.
  writeJson(recordFile, { ...record, categoryId: "tools-oss" });
  const previousHtml = fs.readFileSync(path.join(root, "docs", "index.html"), "utf8");
  const bad = build(root);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr + bad.stdout, /unknown category tools-oss/);
  assert.equal(fs.readFileSync(path.join(root, "docs", "index.html"), "utf8"), previousHtml, "failed build does not replace the published edition");
});

test("edition hides the Dispatches section, nav entry and count when no dispatch is visible", (t) => {
  const { root } = fixture(t);
  const dir = path.join(root, "decisions", "dispatch-reviews");
  const hiddenOnly = path.join(dir, "9001-hidden.json");
  const hiddenBody = fs.readFileSync(hiddenOnly, "utf8");

  // All admitted dispatches are superseded by a displayed record: still no empty block.
  for (const name of fs.readdirSync(dir)) {
    if (path.join(dir, name) !== hiddenOnly) fs.unlinkSync(path.join(dir, name));
  }
  let run = build(root);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  let html = fs.readFileSync(path.join(root, "docs", "index.html"), "utf8");
  assert.equal(html.includes('id="dispatches"'), false);
  assert.equal(html.includes('href="#dispatches"'), false);
  assert.equal(html.includes("No visible dispatches"), false);
  assert.equal(html.includes("0 dispatches"), false);
  assert.ok(html.includes("RECORD_SENTINEL"), "Records remain visible");
  assert.equal(fs.readFileSync(hiddenOnly, "utf8"), hiddenBody, "display suppression never rewrites the ledger");

  // No dispatch ledger at all: no placeholder block or dispatch counter.
  fs.rmSync(dir, { recursive: true, force: true });
  run = build(root);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  html = fs.readFileSync(path.join(root, "docs", "index.html"), "utf8");
  assert.equal(html.includes('id="dispatches"'), false);
  assert.equal(html.includes('href="#dispatches"'), false);
  assert.equal(html.includes('data-evidence-class="dispatch"'), false);
  assert.equal(html.includes("No visible dispatches"), false);
  assert.equal(html.includes("0 dispatches"), false);
  assert.ok(html.includes("RECORD_SENTINEL"));
});
