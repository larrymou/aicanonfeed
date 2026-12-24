#!/usr/bin/env node
/**
 * Build static GitHub Pages site: Latest Included first, then Open for Vote, Rules, About.
 * Visual direction: editorial dark — minimal chrome, hairline list, calm type scale.
 */
import fs from "node:fs";
import path from "node:path";
import {
  SUMMARY_MAX_CHARS,
  stageForStars,
  LABELS,
  CONTENT_MAX_AGE_DAYS,
  RECORD_DESKS,
  RECORD_TAB_ORDER,
  isCategory,
  PAGE_MAX_PER_CATEGORY,
  PAGE_MAX_RESEARCH,
  MIN_ACCOUNT_AGE_DAYS,
} from "../lib/constants.mjs";
import { loadActiveRules } from "../lib/rules.mjs";
import {
  tallyVotes,
  filterReactionsByWindow,
  pickVoteWindow,
  extractReactionList,
  latestSettleDeferredInWindow,
  sortDecisionRecordsByEventTime,
  accountAgeVoteLogins,
} from "../lib/voting.mjs";
import {
  listOpenIssuesWithLabel,
  listIssueReactions,
  getRepo,
  resolveUserCreatedAts,
} from "../lib/github.mjs";
import {
  latestRunAudit as selectLatestRunAudit,
  researchJournalIsNewer,
  summarizeRunAudit,
  summarizeResearchEvents,
} from "../lib/pipeline-policy.mjs";
import { findCanonicalSource, URL_KEY_RULES_VERSION } from "../lib/url-key.mjs";
import { isCharterV1Record, charterV1Desk } from "../lib/legacy-records.mjs";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "docs");

function log(...args) {
  console.log("[build-pages]", ...args);
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Strip arXiv announce boilerplate and LaTeX commands for tile display. */
function cleanSummary(s) {
  let t = String(s ?? "");
  t = t.replace(/^arXiv:\S+(?:\s+v\d+)?\s+Announce Type:\s*\S+\s+Abstract:\s*/i, "");
  t = t.replace(/\\textit\{([^}]*)\}/g, "$1");
  t = t.replace(/\\textbf\{([^}]*)\}/g, "$1");
  t = t.replace(/\\[a-zA-Z]+\{([^}]*)\}/g, "$1");
  t = t.replace(/\\[a-zA-Z]+/g, "");
  return t.replace(/\s+/g, " ").trim();
}

/** Escape then apply a tiny safe subset of Markdown (headings + bold). */
function formatRuleText(text) {
  let s = esc(text);
  s = s.replace(/^# +(.+)$/gm, "<strong>$1</strong>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return s;
}

/** Link rule tags only when an Active Rules anchor can exist (e.g. 3-1). */
function ruleTagHtml(rule) {
  const id = String(rule || "");
  if (!id) return '<span class="rule-tag"></span>';
  if (!/^\d+-\d+$/.test(id)) {
    return `<span class="rule-tag"><span class="rule-tag-plain" title="Legacy rule id from an earlier ruleset">${esc(id)}</span></span>`;
  }
  return `<span class="rule-tag"><a href="#rule-${esc(id)}">${esc(id)}</a></span>`;
}

function safeHref(url) {
  const u = String(url || "").trim();
  if (/^https?:\/\//i.test(u)) return u;
  return null;
}

function loadIncluded() {
  const dir = path.join(ROOT, "decisions", "content-reviews");
  if (!fs.existsSync(dir)) return [];
  const maxAgeMs = CONTENT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  const now = Date.now();
  const rows = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try {
      const obj = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      const legacyV1 = isCharterV1Record(obj);
      if (!legacyV1 && obj.evidenceClass !== "record") {
        throw new Error(`record review ${f} has evidenceClass=${String(obj.evidenceClass)}`);
      }
      if (obj.include !== true) continue;
      const categoryId = legacyV1 ? charterV1Desk(obj.categoryId) : obj.categoryId;
      if (!isCategory(categoryId)) {
        throw new Error(`record review ${f} has unknown category ${String(obj.categoryId)}`);
      }
      // Missing/invalid pubDate must not hide a valid include — fall back to decidedAt.
      // (`|| 0` would produce epoch and skip the fallback.)
      let t = obj.pubDate ? new Date(obj.pubDate).getTime() : NaN;
      if (!Number.isFinite(t)) t = obj.decidedAt ? new Date(obj.decidedAt).getTime() : NaN;
      if (!Number.isFinite(t) || now - t > maxAgeMs) continue;
      // Keep the source filename for a direct audit link only.
      rows.push({
        ...obj,
        // Display the historical include under its successor desk. The ledger
        // itself is not rewritten and the original v1 rule id stays visible.
        categoryId,
        _decisionFile: f,
        _legacyV1: legacyV1,
        _legacyRuleId: legacyV1 ? obj.matchedRuleId : null,
      });
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("record review ")) throw err;
      /* skip unreadable or incomplete JSON */
    }
  }
  // One tile per urlHash — duplicate include records must not double-render.
  const byHash = new Map();
  for (const r of rows) {
    const key = r.urlHash || `${r.url}|${r.decidedAt}`;
    if (!byHash.has(key)) byHash.set(key, r);
  }
  rows.length = 0;
  rows.push(...byHash.values());
  rows.sort((a, b) => {
    const ta = new Date(a.pubDate || a.decidedAt || 0).getTime();
    const tb = new Date(b.pubDate || b.decidedAt || 0).getTime();
    return tb - ta;
  });
  // Per-category display caps: research tighter so one track cannot own the window.
  const byCat = new Map();
  const picked = [];
  for (const r of rows) {
    const cat = r.categoryId;
    const cap = cat === "research" ? PAGE_MAX_RESEARCH : PAGE_MAX_PER_CATEGORY;
    const n = byCat.get(cat) || 0;
    if (n >= cap) continue;
    byCat.set(cat, n + 1);
    picked.push(r);
  }
  return picked;
}

/**
 * Load included signed dispatches in the shared window. A dispatch is hidden
 * only when one of its expanded external URLs has exactly the v1 URL key of a
 * displayed primary record; its ledger decision is never deleted or rewritten.
 */
function loadDispatches(displayedRecords) {
  const dir = path.join(ROOT, "decisions", "dispatch-reviews");
  if (!fs.existsSync(dir)) return { visible: [], hiddenCount: 0, total: 0 };
  const maxAgeMs = CONTENT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  const now = Date.now();
  const byId = new Map();
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    let obj;
    try {
      obj = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    } catch {
      continue;
    }
    if (obj.evidenceClass !== "dispatch") {
      throw new Error(`dispatch review ${f} must have evidenceClass=dispatch`);
    }
    if (obj.include !== true) continue;
    const t = Date.parse(obj.publishedAt || obj.adjudicatedAt || "");
    if (!Number.isFinite(t) || now - t > maxAgeMs) continue;
    const key = obj.tweetId || `${obj.url}|${obj.adjudicatedAt}`;
    const prior = byId.get(key);
    if (!prior || String(obj.adjudicatedAt || "") > String(prior.adjudicatedAt || "")) {
      byId.set(key, { ...obj, _decisionFile: f });
    }
  }
  const rows = [...byId.values()].sort(
    (a, b) => Date.parse(b.publishedAt || b.adjudicatedAt || 0) - Date.parse(a.publishedAt || a.adjudicatedAt || 0),
  );
  const decorated = rows.map((row) => ({
    ...row,
    _handoff: findCanonicalSource(row.links, displayedRecords),
  }));
  return {
    visible: decorated.filter((row) => !row._handoff.canonicalSource),
    hiddenCount: decorated.filter((row) => row._handoff.canonicalSource).length,
    total: decorated.length,
  };
}

/** Latest content-pipeline run summary: distinguishes not-reviewed vs rejected. */
function loadLatestRunAudit() {
  const dir = path.join(ROOT, "decisions", "content-runs");
  if (!fs.existsSync(dir)) return null;
  const records = [];
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".json"))) {
    try {
      records.push(JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")));
    } catch {
      // Ignore incomplete audit files; select the newest valid run record.
    }
  }
  return selectLatestRunAudit(records);
}

function loadLatestResearchAudit(runId = null) {
  const dir = path.join(ROOT, "decisions", "content-runs");
  if (!fs.existsSync(dir)) return null;
  const files = fs
    .readdirSync(dir)
    .filter((name) => /^run-\d+-[a-z0-9]+-research-events\.jsonl$/.test(name))
    .sort((a, b) => Number(b.match(/^run-(\d+)-/)[1]) - Number(a.match(/^run-(\d+)-/)[1]));
  const file = runId
    ? files.find((name) => name === `${runId}-research-events.jsonl`)
    : files[0];
  if (!file) return null;
  const events = [];
  for (const line of fs.readFileSync(path.join(dir, file), "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // A hard stop can leave a partial final JSONL line; ignore only that line.
    }
  }
  return {
    runId: file.replace(/-research-events\.jsonl$/, ""),
    ...summarizeResearchEvents(events),
  };
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toISOString().slice(0, 10);
}

function fmtDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function tallyDisplayVotes(reactions, authorLogin, getCreatedAt, { now } = {}) {
  // Same rules as settle: author/bot out, account age gate, void on +1&-1.
  // `now` must be the frozen vote deadline so deferred settles do not age
  // voters in after the window closed.
  return tallyVotes(reactions, authorLogin, {
    minAccountAgeDays: MIN_ACCOUNT_AGE_DAYS,
    getCreatedAt,
    ...(now ? { now } : {}),
  });
}

function loadVotingSnapshot(issueNumber) {
  const file = path.join(
    ROOT,
    "decisions",
    "rule-snapshots",
    `${issueNumber}.json`,
  );
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Decision records that freeze or reset a vote deadline for an issue. */
function loadVoteDeadlineRecords(issueNumber) {
  const dir = path.join(ROOT, "decisions", "rule-reviews");
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter(
      (f) =>
        (f.startsWith(`settle-vote-deadline-${issueNumber}-`) ||
          f.startsWith(`settle-deferred-${issueNumber}-`) ||
          f.startsWith(`settlement-${issueNumber}-`)) &&
        !f.startsWith(`settlement-snapshot-${issueNumber}-`) &&
        f.endsWith(".json"),
    )
    .sort();
  const recs = [];
  for (const f of files) {
    try {
      recs.push(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
    } catch {
      /* ignore */
    }
  }
  return sortDecisionRecordsByEventTime(recs);
}

function isSettlementDeferred(issueNumber) {
  // Scoped to the current voting window — a prior window's settle-deferred
  // must not keep the UI deferred after openVoteWindow reset.
  return latestSettleDeferredInWindow(loadVoteDeadlineRecords(issueNumber));
}

/**
 * Frozen reactions for the current vote window, if settle already captured them.
 * Matches governance's settle-reactions-<issue>-<windowKey>.json naming.
 */
function loadFrozenReactions(issueNumber, windowStartAt) {
  const dir = path.join(ROOT, "decisions", "rule-reviews");
  if (!fs.existsSync(dir)) return null;
  const windowKey = (windowStartAt || "open").replace(/[^0-9A-Za-z_-]/g, "");
  const file = path.join(dir, `settle-reactions-${issueNumber}-${windowKey}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    const rec = JSON.parse(fs.readFileSync(file, "utf8"));
    return extractReactionList(rec);
  } catch {
    return null;
  }
}

function categoryName(slug) {
  return RECORD_DESKS[slug] || "";
}

function tabLabel(id) {
  if (id === "all") return "All";
  return RECORD_DESKS[id] || id;
}

function shortLabel(slug) {
  return categoryName(slug);
}

async function main() {
  const { groups, items } = loadActiveRules(path.join(ROOT, "rules"));
  const included = loadIncluded();
  const dispatchEdition = loadDispatches(included);
  const visibleDispatches = dispatchEdition.visible;
  const runAudit = loadLatestRunAudit();
  const runCounts = summarizeRunAudit(runAudit);
  const latestResearchAudit = loadLatestResearchAudit();
  const researchRunIncomplete = researchJournalIsNewer(latestResearchAudit, runAudit);
  const researchAudit = researchRunIncomplete
    ? latestResearchAudit
    : runAudit?.runId
      ? loadLatestResearchAudit(runAudit.runId)
      : null;
  // No hardcoded fallback — wrong owner/name is worse than missing links.
  const repoSlugEnv =
    process.env.GITHUB_REPOSITORY ||
    process.env.GH_REPO ||
    process.env.REPO_SLUG ||
    null;
  const gh = (suffix = "") =>
    repoSlugEnv ? `https://github.com/${repoSlugEnv}${suffix}` : null;
  const proposeHref = () => gh("/issues/new/choose");
  const proposeHtml = (label = "Propose a rule") => {
    const href = proposeHref();
    return href ? `<a href="${esc(href)}">${esc(label)}</a>` : esc(label);
  };
  /** Inline GitHub link; falls back to plain text when repo slug is unknown. */
  const ghLink = (suffix, label) => {
    const href = gh(suffix);
    return href ? `<a href="${esc(href)}">${esc(label)}</a>` : esc(label);
  };
  /** Parent CANON paradigm repo (separate from this instance). */
  const CANON_PARADIGM = "https://github.com/larrymou/canon";
  const ghCanon = (label = "github.com/larrymou/canon") =>
    `<a href="${CANON_PARADIGM}">${esc(label)}</a>`;

  const counts = { all: included.length };
  for (const id of Object.keys(RECORD_DESKS)) counts[id] = 0;
  for (const r of included) {
    const id = r.categoryId;
    if (isCategory(id)) counts[id]++;
  }

  let stars = 0;
  let stageInfo = stageForStars(0);
  let votingHtml = '<p class="empty">Voting data unavailable (local build without token).</p>';

  try {
    const repo = await getRepo();
    stars = repo.stargazers_count || 0;
    stageInfo = stageForStars(stars);
    const voting = await listOpenIssuesWithLabel(LABELS.voting);
    const items = [];
    for (const issue of voting) {
      let up = 0;
      let down = 0;
      let droppedYoung = 0;
      let droppedUnknown = 0;
      let lookupFailed = 0;
      let reactionsUnavailable = false;
      // Prefer quorum frozen at voting entry (same as settle).
      const snap = loadVotingSnapshot(issue.number);
      const quorum = snap?.quorumAtVotingStart ?? stageInfo.quorum;
      const quorumSource = snap?.quorumAtVotingStart != null ? "frozen" : "live";
      // Match settle: freeze/filter by the vote window (start + deadline) and
      // prefer the frozen reaction snapshot when one exists.
      const deadlineRecs = loadVoteDeadlineRecords(issue.number);
      const window = pickVoteWindow(deadlineRecs);
      const voteDeadlineAt = window.endAt;
      const deferred = isSettlementDeferred(issue.number);
      try {
        const raw =
          loadFrozenReactions(issue.number, window.startAt) ??
          (await listIssueReactions(issue.number));
        const reactions = filterReactionsByWindow(raw, {
          startAt: window.startAt,
          endAt: voteDeadlineAt,
        });
        const logins = accountAgeVoteLogins(reactions, issue.user?.login);
        const createdAtByLogin = await resolveUserCreatedAts(logins);
        const tallyNow = voteDeadlineAt ? Date.parse(voteDeadlineAt) : undefined;
        const t = tallyDisplayVotes(
          reactions,
          issue.user?.login,
          (login) => {
            return createdAtByLogin.get(login) ?? { ok: false, createdAt: null };
          },
          { now: tallyNow },
        );
        up = t.up;
        down = t.down;
        droppedYoung = t.droppedYoung ?? 0;
        droppedUnknown = t.droppedUnknown ?? 0;
        lookupFailed = t.lookupFailed ?? 0;
      } catch {
        reactionsUnavailable = true;
      }
      const need = Math.max(0, quorum - up);
      const dropNote =
        droppedYoung || droppedUnknown
          ? ` · −${droppedYoung} young −${droppedUnknown} unknown`
          : "";
      const lookupNote = lookupFailed
        ? ` · ${lookupFailed} account-age lookup${lookupFailed === 1 ? "" : "s"} unavailable; tally incomplete`
        : "";
      const deferredNote = deferred ? " · <strong>settlement deferred</strong>" : "";
      const needText =
        reactionsUnavailable
          ? "Reaction data unavailable"
          : up < quorum
          ? `${need} more approval${need === 1 ? "" : "s"} needed · quorum ${quorum}${quorumSource === "frozen" ? "" : " (live)"}`
          : up > down
            ? "Leading"
            : "Tied or behind";
      const voteCountText = reactionsUnavailable
        ? "Vote counts unavailable"
        : `👍 ${up} · 👎 ${down}${esc(dropNote)}${esc(lookupNote)}`;
      items.push(`<li class="vote-item">
        <a class="vote-title" href="${esc(issue.html_url)}">${esc(issue.title)}</a>
        <div class="vote-meta"><span>${voteCountText}${deferredNote}</span><span>${esc(needText)}</span></div>
      </li>`);
    }
    votingHtml = items.length
      ? `<ul class="list vote-list">${items.join("\n")}</ul>
        <p class="vote-note">Votes are tallied at the <strong>next settlement run</strong> — normally Monday 03:00 UTC, or earlier when a maintainer dispatches the workflow. Reactions after the frozen deadline are not counted. Quorum and counts match settle: frozen at voting entry where available, accounts ≥ ${MIN_ACCOUNT_AGE_DAYS} days (young / unknown age not counted). Proposals marked <strong>settlement deferred</strong> use the frozen vote deadline and eligibility snapshot from the deferred settle.</p>`
      : `<p class="empty"><strong>No open proposals.</strong> Ratified rules only change through Issues. ${proposeHtml()}</p>`;
  } catch (err) {
    log("GitHub unavailable:", String(err.message || err));
    votingHtml =
      '<p class="empty"><strong>Voting data unavailable.</strong> Local build without a GitHub token. On the live site this lists issues labeled <code>voting</code>.</p>';
    stageInfo = stageForStars(stars);
  }

  const builtAt = new Date();
  const lastRunMs = Date.parse(
    runAudit?.finishedAt || runAudit?.abortedAt || runAudit?.ranAt || "",
  );
  const dataFresh =
    Boolean(runAudit) &&
    !runAudit.aborted &&
    Number.isFinite(lastRunMs) &&
    builtAt.getTime() - lastRunMs <= 8 * 60 * 60 * 1000;
  const dataStatusLabel = !runAudit
    ? "No run record"
    : runAudit.aborted
      ? "Last run aborted"
      : dataFresh
        ? "Recent run"
        : "Last recorded run is stale";

  const tabsHtml = RECORD_TAB_ORDER.map((id, i) => {
    const n = counts[id] ?? 0;
    const active = i === 0 ? " is-active" : "";
    return `<button type="button" class="tab${active}" data-tab="${esc(id)}" aria-pressed="${i === 0 ? "true" : "false"}">${esc(tabLabel(id).toLowerCase())}<span class="count">${n}</span></button>`;
  }).join("");

  const feedHtml = included.length
    ? included
        .map((r) => {
          const href = safeHref(r.url);
          const title = esc(r.title);
          const titleHtml = href
            ? `<a href="${esc(href)}" rel="noopener noreferrer" target="_blank">${title}</a>`
            : `<span class="plain">${title}</span>`;
          const cat = r.categoryId;
          const isResearch = cat === "research";
          const rule = r.matchedRuleId || "";
          const ruleTag = r._legacyV1
            ? `<span class="rule-tag"><span class="rule-tag-plain" title="Charter v1 legacy rule; its id may differ from the current Charter v2 rule">v1 · ${esc(rule || "?")}</span></span>`
            : ruleTagHtml(rule);
          const reasonPrefix = r._legacyV1 ? "Charter v1 legacy record — " : "";
          const summary = cleanSummary(r.summary || "").slice(0, isResearch ? 140 : SUMMARY_MAX_CHARS);
          const date = fmtDate(r.pubDate || r.decidedAt || "");
          const ruleHref = r._decisionFile && gh()
            ? `${gh("/blob/main/decisions/content-reviews/")}${encodeURIComponent(r._decisionFile)}`
            : null;
          const recordLink = ruleHref
            ? ` · <a href="${esc(ruleHref)}">public decision record</a>`
            : "";
          const engine = r.judgment?.engine ? ` · <code>${esc(r.judgment.engine)}@${esc(r.judgment.version || "")}</code>` : "";
          return `<article class="tile${isResearch ? " is-research" : ""}" data-evidence-class="record" data-category="${esc(cat)}">
  <div class="tile-meta">
    <span class="cat cat-${esc(cat)}">${esc(cat ? shortLabel(cat) : "Uncategorized")}</span>
    <span class="src">${esc(r.sourceName || "")}</span>
    ${ruleTag}
  </div>
  <h3 class="tile-title">${titleHtml}</h3>
  <p class="tile-summary">${esc(summary)}</p>
  <div class="tile-foot">
    <time datetime="${esc(r.pubDate || r.decidedAt || "")}">${esc(date)}</time>
    ${r.reason ? `<details class="tile-why"><summary>Why</summary><p class="why-reason">${reasonPrefix}Matched <code>${esc(rule || "?")}</code>${r.ruleFingerprint ? ` · ruleset <code>${esc(r.ruleFingerprint)}</code>` : ""}${engine} — ${esc(String(r.reason).slice(0, 300))}${recordLink}</p></details>` : ""}
  </div>
</article>`;
        })
        .join("\n")
    : `<p class="empty" data-category="all"><strong>Empty window.</strong> Nothing included in the last ${CONTENT_MAX_AGE_DAYS} days. The pipeline runs every 4 hours — check Active rules for what the editor is allowed to pick.</p>`;

  const dispatchesHtml = visibleDispatches.length
    ? visibleDispatches
        .map((d) => {
          const href = safeHref(d.url);
          const handle = esc(d.handle);
          const role =
            d.role === "institution"
              ? "Institution account · official voice"
              : "Individual account · personal view, not an institutional statement";
          const links = (d.links || [])
            .map((link) => {
              const safe = safeHref(link);
              if (!safe) return "";
              let host = "";
              try {
                host = new URL(safe).hostname;
              } catch {
                host = "external link";
              }
              return `<a href="${esc(safe)}" rel="noopener noreferrer" target="_blank">${esc(host)}</a>`;
            })
            .filter(Boolean)
            .join(" · ");
          return `<article class="dispatch" data-evidence-class="dispatch">
  <div class="dispatch-meta">
    <span class="cat cat-dispatch">Dispatch</span>
    <span class="dispatch-author">@${handle}</span>
    <span class="dispatch-role">${esc(role)}</span>
  </div>
  <p class="dispatch-text">${esc(d.text)}</p>
  ${links ? `<p class="dispatch-links"><span>Expanded links</span> ${links}</p>` : ""}
  <div class="tile-foot">
    <time datetime="${esc(d.publishedAt || d.adjudicatedAt || "")}">${esc(fmtDateTime(d.publishedAt || d.adjudicatedAt || ""))}</time>
    ${href ? `<a class="dispatch-permalink" href="${esc(href)}" rel="noopener noreferrer" target="_blank">Permanent post ↗</a>` : ""}
  </div>
</article>`;
        })
        .join("\n")
    : `<p class="empty" id="dispatch-empty"><strong>No visible dispatches.</strong> ${
        dispatchEdition.hiddenCount > 0
          ? `${dispatchEdition.hiddenCount} admitted dispatch${dispatchEdition.hiddenCount === 1 ? " already has a canonical record" : "es already have a canonical record"} in this edition.`
          : "No signed post passed the dispatch rule in the current window."
      }</p>`;

  const rulesHtml = groups
    .sort((a, b) => Number(String(a.id).split("-")[0]) - Number(String(b.id).split("-")[0]))
    .map((g) => {
      const gid = String(g.id).split("-")[0];
      const groupItems = items.filter((r) => String(r.group) === gid);
      return `<li class="rule-group" id="rule-${esc(g.id)}">
  <div class="rule-group-head">
    <span class="rule-id">${esc(g.id)}</span>
    <span class="cat cat-${esc(g.category)}">${esc(g.name)}</span>
    <span class="rule-version">v${esc(g.version)}</span>
  </div>
  <p class="rule-body">${formatRuleText(g.description)}</p>
  ${groupItems.map((r) => `<div class="rule-item" id="rule-${esc(r.id)}">
    <div class="rule-item-head">
      <span class="rule-id">${esc(r.id)}</span>
      <span class="rule-version">v${esc(r.version)}</span>
    </div>
    <p class="rule-body">${formatRuleText(r.body)}</p>
  </div>`).join("\n")}
  <p class="rule-cta">${proposeHtml("Propose a change")}</p>
</li>`;
    })
    .join("\n");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="AICanonFeed — a shared AI-news window governed by public executable rules, with auditable decisions and no personalization or engagement ranking.">
<meta name="color-scheme" content="dark">
<title>AICanonFeed · AI editor, not a recommender</title>
<style>
  /* Metro shared-window — flat tiles, square, high contrast */
  :root {
    --bg: #0a0a0a;
    --bg-deep: #000000;
    --ink: #ffffff;
    --muted: #9a9a9a;
    --dim: #8a8a8a;
    --line: #2a2a2a;
    --line-soft: #1f1f1f;
    --accent: #0078d4;
    --accent-soft: #6a9fff;
    --live: #00d4aa;
    --tile: #1a1a1a;
    --max: 72rem;
    --tag-releases: #7aa2ff;
    --tag-business: #5ecf9a;
    --tag-policy: #e0b35e;
    --tag-research: #4fc3f7;
    --tag-dispatch: #c9a7ff;
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; scroll-padding-top: 3.5rem; overflow-x: clip; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font: 300 16px/1.55 "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
    min-height: 100%;
    max-width: 100%;
    overflow-x: clip;
    overflow-wrap: break-word;
  }
  a { color: var(--ink); text-decoration: none; }
  a:hover { color: var(--accent-soft); }
  a:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
  .plain { color: inherit; }
  .skip {
    position: absolute;
    left: -9999px;
    top: 0;
    z-index: 100;
    padding: 0.65rem 1rem;
    background: var(--accent);
    color: #fff;
    font-weight: 600;
  }
  .skip:focus { left: 0; color: #fff; }

  .wrap {
    width: min(100% - 3rem, var(--max));
    max-width: 100%;
    margin-inline: auto;
  }

  /* —— Header / live status —— */
  .hero {
    padding: 3.25rem 0 1rem;
  }
  .wordmark {
    margin: 0;
    font-size: clamp(1.85rem, 3.6vw, 2.35rem);
    font-weight: 200;
    letter-spacing: -0.02em;
    line-height: 1.1;
  }
  .wordmark span {
    color: var(--ink);
    font-weight: 600;
  }
  .lede {
    margin: 0.85rem 0 0;
    max-width: 38rem;
    color: var(--muted);
    font-size: 1rem;
    line-height: 1.65;
    overflow-wrap: anywhere;
  }
  .lede strong { color: var(--ink); font-weight: 600; }

  .status {
    margin: 1.35rem 0 0;
    color: var(--muted);
    font-size: 0.78rem;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-variant-numeric: tabular-nums;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1.1rem;
    align-items: center;
    max-width: 100%;
  }
  .status > * { min-width: 0; }
  .status .live-dot {
    width: 8px;
    height: 8px;
    background: var(--live);
    display: inline-block;
  }
  .status .live-label {
    color: var(--live);
    font-weight: 700;
  }
  .status strong { color: #fff; font-weight: 600; text-transform: none; letter-spacing: 0; font-size: 1rem; margin-right: -0.35rem; }
  .status .sep { display: none; }
  .status .gov { color: var(--accent-soft); }

  .contract {
    margin: 1.25rem 0 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.55rem;
    max-width: 100%;
    border: 0;
  }
  .contract-item {
    padding: 0.45rem 0.7rem;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--dim);
    font-size: 0.7rem;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    max-width: min(100%, 18rem);
  }
  .contract-item .t { display: inline; font-weight: 400; color: var(--muted); font-size: inherit; letter-spacing: inherit; }
  .contract-item .d {
    display: block;
    margin: 0.35rem 0 0;
    text-transform: none;
    letter-spacing: 0;
    font-size: 0.78rem;
    line-height: 1.4;
    color: var(--muted);
    font-weight: 400;
  }
  .contract-item .n { display: inline; margin: 0 0.35rem 0 0; color: var(--accent); font-size: inherit; }
  .contract-item code { display: none; }

  .hero-nav {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0;
    margin: 1.5rem 0 0;
    padding: 0 0 0.35rem;
    border-bottom: 1px solid var(--line-soft);
    font-size: 0.95rem;
  }
  .hero-nav a {
    color: var(--muted);
    padding: 0.75rem 1.1rem;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    font-weight: 300;
  }
  .hero-nav a:hover { color: #fff; background: #141414; }

  /* —— Sections —— */
  main { padding: 2.75rem 0 5.5rem; }
  .block { margin-top: 4.5rem; }
  .block:first-child { margin-top: 1.5rem; }
  .block-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 1.35rem;
  }
  .block-title {
    margin: 0;
    font-size: 0.78rem;
    font-weight: 600;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .block-meta {
    margin: 0.35rem 0 0;
    color: var(--dim);
    font-size: 0.75rem;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  /* —— Pivot tabs —— */
  .rail-wrap {
    position: sticky;
    top: 0;
    z-index: 20;
    margin: 0 0 1.75rem;
    padding-top: 0.5rem;
    background: rgba(10, 10, 10, 0.94);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    max-width: 100%;
    min-width: 0;
    overflow: hidden;
  }
  .rail {
    display: flex;
    flex-wrap: nowrap;
    gap: 0;
    margin: 0;
    border-bottom: 1px solid var(--line);
    overflow-x: auto;
    max-width: 100%;
    min-width: 0;
    scrollbar-width: none;
  }
  .rail::-webkit-scrollbar { display: none; }
  .tab {
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--dim);
    font: inherit;
    font-size: 0.95rem;
    font-weight: 300;
    text-transform: lowercase;
    padding: 0.9rem 1.15rem 0.7rem;
    cursor: pointer;
    border-bottom: 3px solid transparent;
    margin-bottom: -1px;
    min-height: 44px;
    white-space: nowrap;
  }
  .tab:hover { color: #fff; }
  .tab:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
  .tab.is-active {
    color: #fff;
    font-weight: 600;
    border-bottom-color: var(--accent);
  }
  .tab .count {
    margin-left: 0.35rem;
    color: inherit;
    opacity: 0.7;
    font-size: 0.8em;
    font-variant-numeric: tabular-nums;
  }

  /* —— Tile grid —— */
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  #feed {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-auto-rows: minmax(14.5rem, auto);
    gap: 1.5rem;
  }
  .tile {
    background: var(--tile);
    border: 1px solid var(--line-soft);
    padding: 1.6rem 1.6rem 1.35rem;
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    min-height: 14.5rem;
    min-width: 0;
    max-width: 100%;
    transition: background 0.12s ease;
  }
  .tile:hover { background: #202020; }
  .tile.is-hidden { display: none !important; }
  .live-dot.stale { background: #e0b35e; }

  .tile-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem 0.65rem;
    font-size: 0.7rem;
    color: var(--dim);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    font-weight: 600;
  }
  .cat {
    display: inline-flex;
    align-items: center;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-size: 0.68rem;
    font-weight: 700;
  }
  .cat::before { content: none; }
  .cat-releases { color: var(--tag-releases); }
  .cat-research { color: var(--tag-research); }
  .cat-business { color: var(--tag-business); }
  .cat-policy { color: var(--tag-policy); }
  .cat-dispatch { color: var(--tag-dispatch); }
  .src { color: inherit; font-weight: 400; text-transform: none; letter-spacing: 0; }
  .rule-tag { margin-left: auto; }
  .rule-tag a,
  .rule-tag-plain {
    color: var(--muted);
    font-size: 0.72rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    padding: 0 0.3rem;
    border: 1px solid var(--line);
    font-weight: 400;
    text-transform: none;
    letter-spacing: 0;
  }
  .rule-tag a:hover { color: #fff; border-color: #fff; }
  .rule-tag-plain {
    color: var(--dim);
    border-style: dashed;
    cursor: default;
  }

  .tile-title {
    margin: 0.2rem 0 0;
    font-size: 1.15rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1.35;
    flex: 1;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .tile-wide .tile-title { font-size: 1.3rem; line-height: 1.3; }
  .tile.is-research .tile-title { font-size: 1.05rem; font-weight: 600; }
  .tile-title a { color: #fff; }
  .tile-title a:hover { color: var(--accent-soft); }
  .tile-title a[target="_blank"]::after {
    content: " ↗";
    font-size: 0.7em;
    color: var(--dim);
  }
  .tile-title a[target="_blank"]:hover::after { color: var(--accent-soft); }

  .tile-summary {
    margin: 0;
    color: var(--muted);
    font-size: 0.92rem;
    line-height: 1.6;
    display: -webkit-box;
    -webkit-line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .tile-wide .tile-summary { -webkit-line-clamp: 5; font-size: 0.98rem; }

  .tile-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    margin-top: auto;
    padding-top: 0.9rem;
    border-top: 1px solid var(--line-soft);
    font-size: 0.78rem;
    color: var(--dim);
  }
  .tile-why { font-size: 0.8rem; }
  .tile-why summary {
    color: var(--accent-soft);
    cursor: pointer;
    list-style: none;
    min-height: 1.75rem;
    display: inline-flex;
    align-items: center;
    font-weight: 600;
  }
  .tile-why summary::-webkit-details-marker { display: none; }
  .tile-why summary::before { content: "+ "; font-weight: 700; }
  .tile-why[open] summary::before { content: "− "; }
  .tile-why summary:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
  .why-reason {
    margin: 0.45rem 0 0.25rem;
    color: var(--muted);
    padding: 0.55rem 0.7rem;
    border-left: 2px solid var(--accent);
    background: #111;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .why-reason code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.9em;
    color: var(--accent-soft);
  }
  .empty {
    color: var(--muted);
    padding: 1.5rem 0.15rem;
    max-width: 36rem;
    line-height: 1.55;
  }
  .empty strong { color: #fff; font-weight: 600; }

  /* —— Dispatches: separate evidence class, never a record tab —— */
  .dispatches {
    padding-top: 0.25rem;
  }
  .dispatches .block-title { color: var(--tag-dispatch); }
  .evidence-note {
    margin: 0 0 1.35rem;
    max-width: 48rem;
    color: var(--muted);
    font-size: 0.86rem;
    line-height: 1.55;
  }
  .evidence-note strong { color: #fff; font-weight: 600; }
  #dispatches-list {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1.25rem;
  }
  .dispatch {
    background: #141414;
    border: 1px solid var(--line);
    border-left: 3px solid var(--tag-dispatch);
    padding: 1.25rem 1.35rem 1rem;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-width: 0;
  }
  .dispatch-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.35rem 0.65rem;
    font-size: 0.72rem;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    font-weight: 600;
    color: var(--dim);
  }
  .dispatch-author {
    color: #fff;
    font-size: 0.82rem;
    text-transform: none;
    letter-spacing: 0;
  }
  .dispatch-role {
    flex-basis: 100%;
    color: var(--muted);
    font-weight: 400;
    text-transform: none;
    letter-spacing: 0;
    font-size: 0.75rem;
  }
  .dispatch-text {
    margin: 0;
    color: #fff;
    font-size: 1.02rem;
    line-height: 1.6;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .dispatch-links {
    margin: 0;
    color: var(--dim);
    font-size: 0.78rem;
    overflow-wrap: anywhere;
  }
  .dispatch-links span {
    text-transform: uppercase;
    letter-spacing: 0.06em;
    font-size: 0.68rem;
    margin-right: 0.35rem;
  }
  .dispatch-links a { color: var(--accent-soft); }
  .dispatch-permalink { color: var(--accent-soft); }

  /* —— Vote —— */
  .vote-list li {
    padding: 1.25rem 0;
    border-bottom: 1px solid var(--line-soft);
  }
  .vote-title {
    display: block;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .vote-note {
    margin: 0.75rem 0 0;
    padding: 0.65rem 0.75rem;
    border-left: 2px solid #3d4a5c;
    color: #9aa7b8;
    font-size: 0.85rem;
    line-height: 1.45;
  }

  .vote-meta {
    margin-top: 0.3rem;
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem 1rem;
    color: var(--muted);
    font-size: 0.875rem;
  }

  /* —— Rules —— */
  .rule-group {
    padding: 1.4rem 0;
    margin: 0;
    border-bottom: 1px solid var(--line-soft);
    list-style: none;
  }
  .rule-group-head {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .rule-item {
    padding: 0.75rem 0 0.75rem 1.5rem;
    border-left: 2px solid var(--line);
    margin-top: 0.5rem;
  }
  .rule-item-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .rule-version {
    color: var(--dim);
    font-size: 0.75rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  ul.rules { margin: 0; padding: 0; }
  .rule-head {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .rule-group {
    padding: 1.4rem 0;
    margin: 0;
    border-bottom: 1px solid var(--line-soft);
    list-style: none;
  }
  .rule-group-head {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .rule-item {
    padding: 0.75rem 0 0.75rem 1.5rem;
    border-left: 2px solid var(--line);
    margin-top: 0.5rem;
  }
  .rule-item-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .rule-version {
    color: var(--dim);
    font-size: 0.75rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  .rule-id {
    font-weight: 700;
    letter-spacing: 0.04em;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.9em;
    color: var(--accent-soft);
  }
  .rule-body {
    margin: 0.4rem 0 0;
    color: #fff;
    max-width: 42rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .rule-cta {
    margin: 0.45rem 0 0;
    font-size: 0.875rem;
  }
  .rule-cta a { color: var(--muted); }
  .rule-cta a:hover { color: #fff; }

  /* —— About / footer —— */
  .about p,
  .about li {
    color: var(--muted);
    max-width: 40rem;
  }
  .about ul {
    margin: 0.5rem 0 1rem;
    padding-left: 1.1rem;
  }
  .about li { margin: 0.35rem 0; }
  .canon {
    margin: 0.5rem 0 1.75rem;
    padding: 0;
    border: 0;
    display: grid;
    gap: 1rem;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    max-width: none;
  }
  .canon-step {
    background: var(--tile);
    border: 1px solid var(--line-soft);
    padding: 1.25rem 1.2rem;
  }
  .canon-step .n {
    display: block;
    color: var(--accent);
    font-size: 0.7rem;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    font-weight: 700;
    margin-bottom: 0.25rem;
  }
  .canon-step .t {
    color: #fff;
    font-weight: 600;
    font-size: 0.98rem;
  }
  .canon-step .d {
    color: var(--muted);
    font-size: 0.85rem;
    margin-top: 0.2rem;
  }
  .how {
    margin: 0 0 0.9rem;
    max-width: 40rem;
    color: var(--muted);
  }
  .how strong { color: #fff; font-weight: 600; }
  .how a {
    color: var(--accent-soft);
  }
  .how a:hover { color: #fff; }
  .canon-step .d a {
    color: var(--accent-soft);
  }
  .canon-step .d a:hover { color: #fff; }
  .links {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem 1.1rem;
    font-size: 0.92rem;
  }
  .links a { color: var(--muted); }
  .links a:hover { color: #fff; }
  footer {
    padding: 0 0 3rem;
    color: var(--dim);
    font-size: 0.78rem;
    letter-spacing: 0.02em;
  }
  footer code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.85em;
  }
  footer .tag { color: var(--accent-soft); font-weight: 700; letter-spacing: 0.08em; }
  :target { scroll-margin-top: 3.5rem; }

  @media (max-width: 960px) {
    #feed { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.25rem; }
    #dispatches-list { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 640px) {
    .wrap { width: min(100% - 1.5rem, var(--max)); }
    #feed { grid-template-columns: 1fr; gap: 1rem; }
    #dispatches-list { grid-template-columns: 1fr; }
    .tile { min-height: 0; padding: 1.25rem 1.15rem 1.1rem; }
    .tile-wide { grid-column: span 1; min-height: 0; }
    .canon { grid-template-columns: 1fr; gap: 0.85rem; }
    .tab { padding-inline: 0.85rem; font-size: 0.9rem; }
    .hero { padding-top: 1.75rem; }
    main { padding-top: 1.5rem; }
    .block { margin-top: 2.75rem; }
  }
  @media (prefers-reduced-motion: reduce) {
    html { scroll-behavior: auto; }
    .tile { transition: none; }
  }
</style>
</head>
<body>
  <a class="skip" href="#latest">Skip to latest</a>
  <header class="hero">
    <div class="wrap">
      <h1 class="wordmark">AICanon<span>Feed</span></h1>
      <p class="lede">One shared edition with <strong>two evidence classes</strong>: primary Records selected by public executable rules, and signed Dispatches that show only what a named account published. No personalization and no engagement ranking. The starter rules are a provisional maintainer charter, open to public amendment.</p>
      <p class="status" aria-label="Shared window status">
        <span class="live-dot${dataFresh ? "" : " stale"}" aria-hidden="true"></span>
        <span class="live-label">${esc(dataStatusLabel)}</span>
        <span>Built ${esc(fmtDate(builtAt.toISOString()))} UTC from public files · last ${CONTENT_MAX_AGE_DAYS} days</span>
        <strong>${esc(included.length)}</strong>
        <span>records · ${esc(visibleDispatches.length)} dispatches</span>
        <span class="gov" title="Governance stage · approve votes needed to pass (quorum) · GitHub stars">${esc(stageInfo.stage)} · quorum ${esc(stageInfo.quorum)} · ${esc(stars)}★</span>
      </p>
      <div class="contract" role="list" aria-label="Editorial contract">
        <div class="contract-item" role="listitem"><span class="n">01</span><span class="t">Same window</span><p class="d">One shared rolling window — not a personal feed.</p></div>
        <div class="contract-item" role="listitem"><span class="n">02</span><span class="t">Two evidence classes</span><p class="d">Records require a primary artifact; Dispatches are signed statements, not verified facts.</p></div>
        <div class="contract-item" role="listitem"><span class="n">03</span><span class="t">Zero engagement</span><p class="d">No popularity rank or “for you”.</p></div>
        <div class="contract-item" role="listitem"><span class="n">04</span><span class="t">Auditable</span><p class="d">Included items link to the rule, model and public record.</p></div>
      </div>
      <nav class="hero-nav" aria-label="Sections">
        <a href="#dispatches">dispatches</a>
        <a href="#latest">records</a>
        <a href="#vote">vote</a>
        <a href="#rules">rules</a>
        <a href="#about">canon &amp; join</a>
      </nav>
    </div>
  </header>

  <main class="wrap" id="main">
    <section class="block dispatches" id="dispatches" aria-label="Latest signed dispatches">
      <div class="block-head">
        <h2 class="block-title">Dispatches · latest signed</h2>
        <p class="block-meta">Separate evidence class · not in the record tabs</p>
      </div>
      <p class="evidence-note"><strong>What a dispatch claims:</strong> only that this registered account published this text at this time. It is not a verified fact and not an institutional position unless the account is an official institution account. Posts are top-level originals from the public account registry; engagement metrics, replies, and quoted content are not collected.</p>
      ${
        dispatchEdition.hiddenCount > 0
          ? `<p class="block-meta">${dispatchEdition.hiddenCount} admitted dispatch${dispatchEdition.hiddenCount === 1 ? " is" : "es are"} hidden because an expanded link exactly matches a displayed record (${esc(URL_KEY_RULES_VERSION)}); the ledger decisions remain in <code>decisions/dispatch-reviews/</code>.</p>`
          : ""
      }
      <div id="dispatches-list">
${dispatchesHtml}
      </div>
    </section>

    <section class="block" id="latest" aria-label="Latest included primary records">
      <div class="block-head">
        <h2 class="block-title">Records · shared window</h2>
      </div>
      <p class="block-meta">Primary artifacts · display caps ${PAGE_MAX_PER_CATEGORY} per desk · research ${PAGE_MAX_RESEARCH} · strict reverse-chronological order within the window</p>
      <p class="block-meta" title="Items that never entered the model are logged under decisions/content-runs/. Rejected-after-review records live under decisions/content-reviews/ with include=false.">${
        researchRunIncomplete
          ? `Latest content run ended before its summary was written — research decisions ${researchAudit.reviewed} (${researchAudit.admitted} admitted, ${researchAudit.deferred} quota-deferred, ${researchAudit.pending} pending) · audit in <code>decisions/content-runs/</code>`
          : runAudit?.aborted
            ? `Last run <strong>aborted</strong> — ${runCounts.modelReviewed} model attempts, ${runCounts.errors} retryable errors, ${runCounts.pending} research decisions pending quota settlement · ${esc(String(runAudit.error || "error").slice(0, 120))} · see <code>decisions/content-runs/</code>`
          : runAudit
            ? `Last run · <strong>${runCounts.modelReviewed}</strong> model attempts (<strong>${runCounts.decided}</strong> finalized: ${runCounts.included} included / ${Math.max(0, runCounts.decided - runCounts.included)} rejected; ${runCounts.quotaDeferred} deferred by research quota; ${runCounts.errors} retryable errors) · research journal: ${researchAudit?.reviewed ?? 0} (${researchAudit?.admitted ?? 0} admitted / ${researchAudit?.deferred ?? 0} deferred / ${researchAudit?.pending ?? 0} pending) · <strong>${runCounts.notReviewed}</strong> not entered review (age, caps, duplicates) · audit in <code>decisions/content-runs/</code>`
            : "Run audit appears after the first pipeline write to decisions/content-runs/."
      }</p>
      <div class="rail-wrap">
        <div class="rail" role="group" aria-label="Filter by category">
          ${tabsHtml}
        </div>
      </div>
      <div id="feed">
${feedHtml}
      </div>
      <p class="empty" id="empty-filter" hidden><strong>Nothing here.</strong> No items in this category for the last ${CONTENT_MAX_AGE_DAYS} days. Try all, or check back after the next pipeline run.</p>
    </section>

    <section class="block" id="vote">
      <div class="block-head">
        <h2 class="block-title">Open for vote</h2>
      </div>
      ${votingHtml}
    </section>

    <section class="block" id="rules">
      <div class="block-head">
        <h2 class="block-title">Active rules</h2>
      </div>
      <ul class="rules">
${rulesHtml}
      </ul>
    </section>

    <section class="block about" id="about">
      <div class="block-head">
        <h2 class="block-title">About · CANON</h2>
      </div>
      <p class="how"><strong>What this is</strong> — An experimental <strong>CANON</strong> implementation (${ghCanon()}): inclusion rules and their executable gates live in ${ghLink("/tree/main/rules", "this repo")}, a pinned-model gate evaluates the readings they cite, and GitHub publishes <strong>one shared ${CONTENT_MAX_AGE_DAYS}-day window</strong> for everyone. Not a recommender.</p>
      <p class="how"><strong>Why this exists</strong> — Three failures we design against:</p>
      <ul>
        <li><strong>AI recommendation builds filter bubbles.</strong> Engagement-optimized feeds learn your clicks and quietly narrow what you see. Personalization is the product; the bubble is the side effect.</li>
        <li><strong>Human curation is opaque and subjective.</strong> Editorial picks often rest on unwritten taste. Readers cannot inspect the rule that included a story — only the outcome.</li>
        <li><strong>This is the experiment.</strong> Rules and proposals are public, decisions land in ${ghLink("/tree/main/decisions", "decisions/")}, and each archived reading can be checked for record integrity. Model readings are measured judgments over public feed text, not truth certificates.</li>
      </ul>
      <p class="how"><strong>Starting point</strong> — Before outside contributors participate, the four record rules and one dispatch rule are a provisional maintainer Charter v2 seeded in code, not a claim of community ratification. Record proposals can amend, add or revoke executable rules through public review and voting. Dispatches use a separate schema and ledger and are not a record tab.</p>
      <p class="how"><strong>CANON</strong> (paradigm: ${ghCanon()}) in three steps here — rules are proposed on Issues, AI pre-reviews proposals and measures readings, and GitHub records the result.</p>
      <div class="canon" role="list">
        <div class="canon-step" role="listitem">
          <span class="n">01</span>
          <div class="t">Legislate</div>
          <div class="d">Open a rule proposal via ${proposeHtml("GitHub Issues")}. New and amended rules must include an executable gate over the declared readings, and remain bound by ${ghLink("/blob/main/lib/meta-rules.md", "meta-rules M1–M7")}. Plain-language guide in CONTRIBUTING.</div>
        </div>
        <div class="canon-step" role="listitem">
          <span class="n">02</span>
          <div class="t">Adjudicate</div>
          <div class="d">AI pre-reviews proposals against the meta-rules and measures only the declared readings. CanonProof compiles the gates in ${ghLink("/tree/main/rules", "rules/")}; it never chooses how passing readings become a decision.</div>
        </div>
        <div class="canon-step" role="listitem">
          <span class="n">03</span>
          <div class="t">Execute</div>
          <div class="d">Votes, PRs, and ${ghLink("/tree/main/decisions", "decisions/")} are public. Each inclusion cites its rule fingerprint and decision record. Adding a brand-new reading still requires reviewed code.</div>
        </div>
      </div>
      <p class="how"><strong>How to join</strong> — ${proposeHtml("Propose a rule")}, vote 👍 / 👎 on ${ghLink("/labels/voting", "issues labeled voting")}, or audit calls under ${ghLink("/tree/main/decisions", "decisions/")}. Full guide: ${ghLink("/blob/main/CONTRIBUTING.md", "CONTRIBUTING.md")}. Timing depends on pre-review and the voting calendar.</p>
      <ul>
        <li>Strict reverse-chronological order. Tabs are filters, not rankings.</li>
        <li>Each record names its desk: Releases, Research, Business, or Policy. When a candidate concretely passes several record gates, the declared public precedence is Research → Releases → Business → Policy; an unresolved gate still waits instead of being priority-resolved.</li>
        <li>A dispatch is visible only when its own post text passes the dispatch rule. It is hidden only if an expanded external URL has the exact versioned URL key of a displayed record; unparseable, unmatched, or unlisted-site links fail open and stay visible. The dispatch decision remains in the ledger.</li>
        <li>Per-category display caps limit volume; they do not claim to balance the mix of categories.</li>
        <li>Items that satisfy no active rule are not included; an unresolved reading makes the outcome retryable, never an include.</li>
        <li>Meta-rule M7 forbids personalization: no per-user feeds, no engagement ranking.</li>
        <li>Rule files are versioned; archived decisions bind the rulebook, plan and evidence digests used at decision time. Older entries in git history are legacy and not verified under CanonProof v0.4.</li>
        <li>Reference-implementation boundary: voting parameters, display rules, meta-rules and the reading catalog are code-reviewed, not changed by ordinary rule proposals.</li>
      </ul>
      <p class="links">
        <a href="${CANON_PARADIGM}">CANON paradigm</a>
        ${gh() ? `<a href="${esc(gh())}">This instance</a>` : ""}
        ${gh("/blob/main/CONTRIBUTING.md") ? `<a href="${esc(gh("/blob/main/CONTRIBUTING.md"))}">Contributing</a>` : ""}
        ${gh("/blob/main/lib/meta-rules.md") ? `<a href="${esc(gh("/blob/main/lib/meta-rules.md"))}">Meta-rules</a>` : ""}
        ${gh("/tree/main/rules") ? `<a href="${esc(gh("/tree/main/rules"))}">Active rules source</a>` : ""}
        ${gh("/tree/main/decisions") ? `<a href="${esc(gh("/tree/main/decisions"))}">Decisions</a>` : ""}
        ${proposeHref() ? `<a href="${esc(proposeHref())}">Propose a rule</a>` : ""}
      </p>
    </section>
  </main>

  <footer class="wrap">
    <span class="tag">CANON</span>
    · experimental implementation of <a href="${CANON_PARADIGM}">github.com/larrymou/canon</a>
    · AI gate, not a recommender · public records in <code>decisions/</code>.
  </footer>

<script>
(function () {
  var tabs = document.querySelectorAll('.tab');
  var items = document.querySelectorAll('#feed .tile, #feed .item');
  var empty = document.getElementById('empty-filter');
  var emptyAll = document.querySelector('#feed p.empty');

  function apply(id) {
    var visible = 0;
    items.forEach(function (el) {
      var cat = el.getAttribute('data-category') || '';
      var show = id === 'all' || cat === id;
      el.classList.toggle('is-hidden', !show);
      el.hidden = !show;
      if (show) visible++;
    });
    if (emptyAll) emptyAll.hidden = !(id === 'all' && visible === 0);
    if (empty) empty.hidden = !(id !== 'all' && visible === 0);
  }

  tabs.forEach(function (btn) {
    btn.addEventListener('click', function () {
      tabs.forEach(function (b) {
        b.classList.toggle('is-active', b === btn);
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      var id = btn.getAttribute('data-tab');
      apply(id);
      if (history.replaceState) history.replaceState(null, '', '#' + id);
    });
  });

  var hash = (location.hash || '').replace('#', '');
  // Whitelist tab ids — never interpolate raw location.hash into a selector.
  if (hash && /^[a-z0-9-]+$/.test(hash) && document.querySelector('.tab[data-tab="' + hash + '"]')) {
    document.querySelector('.tab[data-tab="' + hash + '"]').click();
  }
})();
</script>
</body>
</html>
`;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, "index.html");
  const tmpFile = `${outFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmpFile, html, "utf8");
  fs.renameSync(tmpFile, outFile);
  log(`wrote ${outFile} (${included.length} items; research=${counts.research || 0})`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
