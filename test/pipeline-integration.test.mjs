/** Real content entrypoint over local HTTP: RSS in, scripted model responses, ledger out. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { verifyContentDecision } from "../lib/canonproof/verify-decision.mjs";
import { compileContentJudgment } from "../lib/canonproof/content-adjudicator.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "pipeline.mjs");

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function runNode(args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`child timed out\n${stdout}\n${stderr}`));
    }, 15_000);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

async function fixture(t, { withRules = true, answer = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aicanonfeed-pipeline-"));
  fs.mkdirSync(path.join(dir, "rules"));
  if (withRules) {
    for (const file of fs.readdirSync(path.join(ROOT, "rules"))) {
      if (file.endsWith(".md")) fs.copyFileSync(path.join(ROOT, "rules", file), path.join(dir, "rules", file));
    }
  }
  let llmCalls = 0;
  const { server, port } = await listen((req, res) => {
    if (req.method === "GET" && req.url === "/feed.xml") {
      const now = new Date(Date.now() - 60 * 60 * 1000).toUTCString();
      res.writeHead(200, { "content-type": "application/rss+xml" });
      res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture Feed</title><link>http://127.0.0.1:${port}/</link><description>Fixture</description><item><title>Acme Model 2 released</title><link>https://acme.example/blog/model-2</link><description>Acme released Acme Model 2 with image input.</description><pubDate>${now}</pubDate><guid>https://acme.example/blog/model-2</guid></item></channel></rss>`);
      return;
    }
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        llmCalls++;
        const payload = JSON.parse(body);
        const system = payload.messages.map((m) => m.content).join("\n");
        const parsedBody = JSON.parse(system.slice(system.indexOf("{", system.lastIndexOf("FROZEN EVIDENCE BUNDLE"))));
        const title = parsedBody.parts.find((p) => p.id === "title").content;
        const tokenId = system.match(/Token id: (\w+)/)?.[1];
        let output;
        if (answer) output = answer(tokenId, payload, title);
        else {
          const yes = new Set(["substantive_ai_release", "maker_release_source"]);
          output = { value: yes.has(tokenId), evidence: [{ partId: "title", quote: title }] };
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          model: "fake-v1",
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }],
        }));
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(dir, "feeds.json"), JSON.stringify({
    rss: [{ name: "Fixture", url: `http://127.0.0.1:${port}/feed.xml`, category: "releases", maxPerRun: 4 }],
  }));
  let runNumber = 0;
  const run = async () => {
    runNumber++;
    const result = await runNode([SCRIPT], {
      cwd: dir,
      env: {
        GITHUB_ACTIONS: "",
        LLM_MODEL: "fake-model",
        LLM_MODEL_VERSION: "fake-v1",
        LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
        LLM_API_KEY: "fixture-key",
        CANONPROOF_TIMEOUT_MS: "5000",
        CANONPROOF_SAMPLES: "1",
      },
    });
    return { ...result, dir, runNumber };
  };
  return { dir, run, calls: () => llmCalls };
}

function jsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
}

test("content pipeline runs end-to-end, writes an included archive and verifies it with current compiled rules", async (t) => {
  const f = await fixture(t);
  const run = await f.run();
  assert.equal(run.code, 0, run.stderr + run.stdout);
  assert.equal(f.calls(), 9);
  const decisions = jsonFiles(path.join(f.dir, "decisions", "content-reviews"));
  assert.equal(decisions.length, 1);
  const decision = decisions[0];
  assert.equal(decision.include, true);
  assert.equal(decision.matchedRuleId, "1-1");
  assert.equal(decision.categoryId, "releases");
  assert.equal(decision.judgmentRulebookVersion, 3);
  assert.ok(decision.observedEvidence.notObserved.includes("page_author"));
  const trusted = {
    ...compileContentJudgment({
      config: { model: "fake-model", modelVersion: "fake-v1" },
      samplesPerJudge: 1,
    }),
    model: decision.model,
    modelVersion: decision.modelVersion,
    engine: decision.judgmentEngine,
    version: decision.judgmentEngineVersion,
    rulebookVersion: decision.judgmentRulebookVersion,
    ruleFingerprint: decision.ruleFingerprint,
  };
  assert.deepEqual(verifyContentDecision(decision, { trusted }), { kind: "archived", issues: [] });
  const cliCheck = await runNode(
    [path.join(ROOT, "scripts", "verify-decisions.mjs"), "--json", path.join(f.dir, "decisions", "content-reviews")],
    { cwd: ROOT, env: {} },
  );
  assert.equal(cliCheck.code, 0, cliCheck.stderr + cliCheck.stdout);
  const report = JSON.parse(cliCheck.stdout);
  assert.equal(report.archived, 1);
  assert.equal(report.failed, 0);
  const second = await f.run();
  assert.equal(second.code, 0, second.stderr);
  assert.equal(f.calls(), 9, "indexed decision is skipped on the next run");
  const runs = jsonFiles(path.join(f.dir, "decisions", "content-runs"));
  assert.equal(runs.length, 2);
  assert.equal(runs[0].modelReviewed, 1);
  // This fixture intentionally has no X config. Dispatch isolation reports it
  // in the run summary without affecting the RSS record produced above.
  assert.equal(runs[0].dispatches.status, "x_config_error");
});

test("revoking every active rule reaches the real pipeline as zero model calls and uses no transport credentials", async (t) => {
  const f = await fixture(t, { withRules: false });
  const run = await f.run();
  assert.equal(run.code, 0, run.stderr + run.stdout);
  assert.equal(f.calls(), 0);
  const decisions = jsonFiles(path.join(f.dir, "decisions", "content-reviews"));
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].include, false);
  assert.equal(decisions[0].error, false);
  assert.equal(decisions[0].gateStatus, "no_matching_rule");
  assert.equal(decisions[0].judgment.activeRuleCount, 0);
  assert.equal(decisions[0].judgment.planDigest, null);
  assert.equal(decisions[0].gateRecord, undefined);
  assert.deepEqual(verifyContentDecision(decisions[0]), { kind: "compact", issues: [] });
  const index = fs.readFileSync(path.join(f.dir, "decisions", "index.jsonl"), "utf8").trim();
  assert.equal(index.split("\n").length, 1);
});

test("repeated semantic unknown is retried at most three times, finalized compactly and then stops billing", async (t) => {
  const f = await fixture(t, {
    answer: (tokenId, _payload, title) => tokenId === "substantive_ai_release"
      ? { value: null, evidence: [] }
      : { value: false, evidence: [{ partId: "title", quote: title }] },
  });
  for (let n = 1; n <= 3; n++) {
    const run = await f.run();
    assert.equal(run.code, 0, run.stderr + run.stdout);
    const errors = jsonFiles(path.join(f.dir, "decisions", "errors"));
    const reviews = jsonFiles(path.join(f.dir, "decisions", "content-reviews"));
    if (n < 3) {
      assert.equal(reviews.length, 0);
      assert.equal(errors.length, 1);
      assert.equal(errors[0].retryAttempts.attempt, n);
      assert.equal(errors[0].error, true);
      assert.equal(errors[0].gateStatus, "unknown");
    } else {
      assert.equal(errors.length, 0);
      assert.equal(reviews.length, 1);
      const final = reviews[0];
      assert.equal(final.include, false);
      assert.equal(final.error, false);
      assert.equal(final.gateStatus, "retry_exhausted");
      assert.deepEqual(final.retryExhausted, { attempts: 3, maxAttempts: 3, lastGateStatus: "unknown" });
      assert.equal(final.retryAttempts.attempt, 3);
      assert.match(final.reason, /Automatic retries exhausted/);
      assert.deepEqual(verifyContentDecision(final), { kind: "compact", issues: [] });
    }
  }
  assert.equal(f.calls(), 27);
  const fourth = await f.run();
  assert.equal(fourth.code, 0, fourth.stderr);
  assert.equal(f.calls(), 27, "exhausted item is indexed and never calls the model again automatically");
});
