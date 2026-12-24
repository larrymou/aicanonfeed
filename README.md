# AICanonFeed

> **Experimental, pre-community project.** This repository is a first reference
> instance of the [CANON paradigm](https://github.com/larrymou/canon), not a
> community-ratified newsroom. No outside constituents have yet legislated or
> voted on this deployment. Treat `decisions/` as an audit log under
> construction, not as independent evidence of public approval.

AICanonFeed is an AI-edited shared edition with **two evidence classes**:

- **Records** are selected by public executable rules over public RSS metadata
  and primary-artifact source checks. They appear under four desks: **Releases,
  Research, Business, Policy**.
- **Dispatches** are recent signed public AI posts, displayed in a separate
  block at the top of the page. A dispatch claims only that this named account
  published this text at this time. It is not a verified fact, not a primary
  record, and not part of the record tabs or category counts.

Both classes use the same rolling window and the same page for every reader:
no personalization, engagement ranking, or “for you” feed.

## How an item is decided

### Records (RSS)

1. Fetch public RSS/XML, apply source, desk and date limits, merge and dedupe,
   and bound the batch. These are host policy checks, not model judgments.
2. Build an observation bundle from RSS metadata only: title, summary, link,
   link host, publication date and source name. There is **no linked-page
   fetch**, HTML scraping, author detection or page-fact cache. Former
   page-derived fields such as `page_author` are unobserved, not false.
3. Compile every active `evidence_class: record` rule from `rules/*.md`.
   Frontmatter is metadata; the prose is retained for people; the final
   `### Executable gate` supplies machine conditions.
4. CanonProof v0.4.0 evaluates typed grounded readings against separate
   compiled record schemas, rulebooks and Gate plans. An active rule without a
   valid executable gate fails compilation before any model call.
5. Apply the declared outcome policy, write a `decisions/content-reviews/`
   decision record plus a run audit, and render the same edition for everyone.

The nine **record LLM readings** are fallible proxies for the meanings written
in a rule. The semantic readings are `substantive_ai_release`,
`maker_release_source`, `new_ai_research_contribution`,
`original_research_artifact`, `ai_business_event`,
`first_party_business_source`, `substantive_approved_news_report`,
`ai_public_power_action` and `official_policy_action_source`. Their full
operative questions live only in [`lib/content-catalog.mjs`](./lib/content-catalog.mjs).

One additional **host-observed** boolean is checked separately:
`approved_news_source`. It is true only when the item URL's hostname equals or
is a subdomain of an exact entry in
[`config/approved-media.json`](./config/approved-media.json). That initial
maintainer list contains ten established outlets (Reuters, AP, Bloomberg, FT,
WSJ, TechCrunch, The Verge, Ars Technica, WIRED and IEEE Spectrum), with the
editorial reason recorded for each. A self-described news blog, vendor page,
social post or look-alike domain is not approved. Being on the list does not
prove an article is substantive: the semantic reading must pass too.

### Dispatches (X posts, off by default)

The optional dispatch path is minimal and RSS-only in its relationship to
records: a dispatch never enters a record gate or changes record ingestion.
It uses its own catalog, schema, rulebook, ledger, budget and source snapshot.

- It can collect only top-level original posts from accounts on the explicit
  public registry in [`config/x-accounts.json`](./config/x-accounts.json).
  Retweets, replies and quotes are excluded; quotes are filtered locally even
  though the API query also excludes retweets and replies. Account roles are
  `individual` or `institution`; an individual's post is shown as a personal
  view, never an institutional statement.
- The one **dispatch LLM reading** is
  `concrete_firsthand_ai_information`, judging only the post's own text.
  Opinions, predictions, jokes, giveaways, pure promotion, unsupported rumors,
  vague hype and mere relay of someone else's claim do not qualify.
- Host-observed facts are `dispatch_eligible_account` (an active registry
  entry, with its declared role) and `dispatch_top_level_original` (no
  referenced post of any kind, including a quote). They are not semantic
  judgments.
- Only the post id, author id, handle, registry role, publication time,
  permanent URL, the stored text snapshot and expanded link URLs are retained.
  Engagement metrics, replies and quoted content are not collected. In
  `excerpt` display mode text is truncated by Unicode code points; full text is
  stored only when the reviewed configuration explicitly chooses `full`.

**Live X ingestion is disabled by default** in [`config/x.json`](./config/x.json):
`enabled: false`, compliance `pending_review`, display mode `disabled`, and an
empty account registry. A maintainer must review the current X Developer
Agreement, Developer Guidelines and Display Requirements (and any applicable
API tier), record that review in configuration, choose a permitted display
mode, and register named accounts before enabling it. No live X credentials
were used for this change and no live API behavior is claimed. The adapter is
covered only by offline tests with injected HTTP responses. Its conservative
configurable defaults are at most 30 registered accounts, 3,000 returned posts
per UTC month, 120 returned posts per UTC day, 10 candidates per run, an
assumed $0.005 per returned post and a $25 console hard limit. Every returned
post counts against the budget, including filtered or skipped ones. Before a
request the adapter clamps `max_results` to remaining daily/monthly headroom;
it never sends when fewer than five posts of headroom remain and rejects an
oversized response. It does not retry automatically. There is no retry queue.

Each fetched page is written atomically under `decisions/x/fetches/` **before**
the budget and per-account cursor are persisted to `decisions/x/state.json`.
A failed page write cannot advance either. Per-account `since_id` and
`next_token` pagination are retained so a partial cycle resumes without
skipping the older page. An API failure leaves that account's cursor and
budget untouched and reports a bounded error. Each admitted candidate gets a
separate `decisions/dispatch-reviews/<tweetId>-*.json` decision and an entry in
`decisions/dispatch-index.jsonl`. RSS run results are written independently;
an X configuration, credential, API, budget or adjudication problem is reported
under `dispatches` in the run summary and does not block RSS processing.
Scheduled runs with less than one minute left defer dispatch work.

## Current rules: maintainer Charter v2

The four record rules and one dispatch rule are a provisional
**maintainer-authored Charter v2**, version 2 of each rule file, effective
`2026-12-24`. They were not produced by community votes and may be amended or
revoked through public record-rule governance.

| Rule | Class / desk | Executable intent |
| --- | --- | --- |
| `1-1` | record / `releases` | Substantive new AI object or capability **and** the maker's own release artifact. Routine patches, pricing/UI/marketing changes and third-party descriptions are excluded. |
| `2-1` | record / `research` | New AI research contribution **and** a direct original paper, benchmark or dataset artifact. Surveys, reviews, news summaries and code-only repositories are excluded. |
| `3-1` | record / `business` | AI company/capital/strategic business event **and either** a first-party announcement from a company, investor or counterparty **or** a substantive approved-news report whose host is on `approvedMedia`. |
| `4-1` | record / `policy` | A concrete AI public-power action already taken **and either** an official publication by the acting authority **or** a substantive approved-news report whose host is on `approvedMedia`. Proposals, consultations, vendor recommendations and commentary are excluded. |
| `5-1` | dispatch / no desk | Top-level original from an eligible registered account **and** its own text conveys specific, firsthand AI information or observation. |

The exact prose and JSON gates are in [`rules/`](./rules). Revoking a rule is
a valid governance action; it does not rewrite history or require a
replacement. With zero active rules in a class the outcome is a final
`no_matching_rule` with `activeRuleCount: 0`, no plan, no model calls and no
model configuration required.

### Gates and priority

New and amended record rules must end with `### Executable gate` containing
one JSON block, for example:

````markdown
### Executable gate

```json
{"all": ["substantive_ai_release", "maker_release_source"]}
```
````

(Inside an actual rule the outer Markdown fence is omitted.)

The JSON object accepts exactly two optional keys: `all`, a non-empty array of
distinct declared reading ids all required true; and `any`, a non-empty array
of non-empty branches, each a distinct-id conjunction, with branches as OR
alternatives. A branch may not repeat an id already in `all`. At least one key
is required. Unknown keys, undeclared ids, duplicates, malformed JSON, empty
conditions and multiple or missing gate sections are rejected. Record rules
may use only the record vocabulary; dispatch rules are maintainer-only and use
only the dispatch vocabulary. Cross-class readings fail compilation. The
parser is [`lib/executable-gate.mjs`](./lib/executable-gate.mjs); the class
compilers are in [`lib/canonproof/content-rulebook.mjs`](./lib/canonproof/content-rulebook.mjs).

Record rules have a declared public precedence when a candidate concretely
passes several desks and every verdict resolved:

**Research → Releases → Business → Policy**

The winning rule and desk populate `matchedRuleId` / `categoryId`. The record
also retains all `passingRuleIds` and a `precedence` object naming the policy
(`record-precedence-v1`) and order, and every rule verdict remains in the
journal. Priority is not a ranking signal beyond selecting that desk. An
`unknown` verdict is never priority-resolved: even if another rule tentatively
passes, the candidate stays retryable until all active rules resolve.

## Outcomes and retry bound

| Record Gate result | Host action |
| --- | --- |
| Exactly one rule passes and all others concretely fail | Final include (`matched`); desk comes from that rule; full self-contained `gateRecord` archived |
| Several rules concretely pass and none is `unknown` | Final include resolved by declared desk precedence; all passing ids, precedence object and verdicts archived |
| All active rules concretely fail (including zero active rules) | Final non-include (`no_matching_rule`), compact judgment only, indexed as seen |
| No rule passes and at least one is `unknown` or unresolved | Retryable (`unknown`, `error: true`), no include, no archive, not indexed; compact audit in `decisions/errors/` |
| One or more rules pass but another is `unknown` | **Still retryable**; tentative passes are recorded but never become an include or archive |
| Transport/config/invalid-reading exception | Retryable error attempt, no include |

Dispatch decisions use the same typed grounded machinery on the dispatch
schema only. An admitted dispatch archives its own dispatch record; a dispatch
never runs a record rule and never produces a record `categoryId`. Dispatch
outcomes have no record desk and do not participate in record priority. Each
fetched dispatch candidate is adjudicated once per collected page. There is no
automatic dispatch retry queue: an `unknown` or errored dispatch stays in its
ledger as an error count in the run summary rather than being re-polled.

Automatic semantic retries are bounded to **three attempts per item**:
`errors/<urlHash>.json` records `retryAttempts`. On the third consecutive
retryable outcome (including persistent exception), the item becomes a final
compact non-include with `gateStatus: "retry_exhausted"` and
`retryExhausted: {attempts, maxAttempts, lastGateStatus}`, is indexed, and is
not billed again on later runs. Reopening it requires a human or rule change;
deleting the ledger/error files resets the local budget. Each attempt evaluates
all readings its compiled plan requires; multi-sample voting multiplies calls.

## Governance and proposal authoring

`scripts/governance.mjs` runs deterministic shape, desk/target, length and
quota checks, then CanonProof meta-rule review M1–M7 (pinned prose in
[`lib/meta-rules.md`](./lib/meta-rules.md)), voting and settlement. Proposals
may target only the four record desks; creating or amending dispatch rules is
maintainer-only, while revoking a dispatch rule remains possible through
governance. M1 requires new/amend proposals to contain a valid executable gate
over the record vocabulary; M2 requires meaningful rule prose in addition to
the gate; M3 covers spam and history. Final governance pass/reject outcomes
archive their gate record. Retryable governance `unknown` outcomes stay pending
for a later cycle; unlike content outcomes they currently have no automatic
retry cap and remain an operational cost risk.

`new`, `amend` and `revoke` record proposals proceed through the same public
gate/vote settlement. New and amended rules are compiled from the merged text,
not locked out by proposal type. Templates are in
[`.github/ISSUE_TEMPLATE/`](./.github/ISSUE_TEMPLATE), with authoring guidance
in [`CONTRIBUTING.md`](./CONTRIBUTING.md). Voting parameters (quorum formula,
caps, stars bootstrap, founder casting vote while stars < 200) remain code
constants modified by maintainers, not a mature community-controlled
constitution. Sybil resistance and small-project bootstrap are unresolved.
The approved-media list, account registry, X budgets/display policy and reading
catalog are likewise reviewed host configuration, not ordinary rule proposals.

## Page assembly and URL-key handoff

`scripts/build-pages.mjs` renders a record-only tab rail (`all`, `releases`,
`research`, `business`, `policy`) and places the separate **Dispatches** block
above **Records** in the same shared window. Dispatch text and labels are
escaped; only safe `http(s)` links and permanent post URLs become anchors.
Dispatch cards carry `data-evidence-class="dispatch"` and no desk category;
tabs and their counts operate only on record tiles in the record feed.

A visible admitted dispatch is handed off to (hidden from the edition because
it duplicates) a displayed record only when one of its expanded external link
URLs has exactly the same **`url-key-v1`** key as a displayed record's URL.
[`lib/url-key.mjs`](./lib/url-key.mjs) folds only declared high-precision
differences: scheme and host case, default ports, trailing host slash,
fragments, declared tracking parameters, and arXiv `abs`/`pdf`/version forms
for the same paper. Path case, meaningful query values and different papers
remain distinct. Non-HTTP(S), unparseable, unmatched or unlisted-site links
never hide a dispatch: the handoff **fails open** and the dispatch remains
visible. A hidden dispatch's decision and fetch records remain untouched in
the ledger; only display is suppressed. This is a narrow duplicate handoff,
not a general canonical-URL resolver and it does not infer AMP pages or site
redirects. Record reviews with a missing/unknown/non-record category fail the
build loudly rather than silently dropping a tile.

## Ledger reset and verification

The prelaunch development ledger (legacy prompt-era reviews, run/error files,
rule snapshots) was removed from the tree at the earlier reset; it remains in
public Git history through commit `541a2cee`. The active [`decisions/`](./decisions)
then accumulated real CanonProof records under the original Charter v1 rules.
Those historical decisions are **not rewritten or rebound** to Charter v2:
the verifier reports them as `legacy` and never counts them as verified.
The public edition continues to show their includes under the successor desks
(`model-releases`/`tools-oss` → `releases`, `industry` → `business`), labelled
`v1 · rule`, while all new decisions use Charter v2 categories and digests.

`node scripts/verify-decisions.mjs --json` is offline and scans both record
reviews and dispatch reviews (plus related ledgers as implemented):

- For records it recompiles the current active record rules separately from
  meta-rules, and binds archived rule id, desk, rulebook/schema/plan digests,
  profile/engine/model identity, reader-facing fields (title, summary, URL,
  host, date, source) and archived evidence to the trusted local compilation.
- For dispatches it checks dispatch-only metadata, binds the dispatch snapshot
  to the archived evidence, and verifies stored text, role, timestamp, URL and
  expanded links against observed fields. A dispatch never verifies through
  the record schema.
- `archived` means a full gate record exists and passes these checks.
  `compact` means no full evidence archive exists; shape and consistency are
  checked, which is weaker. Retry-exhausted outcomes are intentionally compact.
  Legacy records — including every record archived under the superseded
  Charter v1 rulebook — are reported but never counted as verified.

**Integrity is not provenance.** Hashes and canonical digests are not digital
signatures. A sufficiently capable forger could construct a self-consistent
record and recompute its digests, including an archived successful reading, if
they can make it agree with the checked rules. This tool does not prove that a
remote provider actually generated an output, that a timestamp is independent,
or that inclusion is factually correct. Trusted execution/attestation, provider
independence, semantic evaluation and a real independent gold set are still
open work.

## Running

Requires Node.js ≥ 20. `npm test` runs offline unit, golden and integration
tests with scripted HTTP/LLM fixtures; no live provider, X API or GitHub call
is proven by it.

```sh
npm test
node scripts/governance.mjs
node scripts/pipeline.mjs
node scripts/build-pages.mjs
node scripts/verify-decisions.mjs --json
```

Content pipeline environment: `LLM_MODEL`, optional `LLM_MODEL_VERSION`
(recommended immutable provider version), `LLM_BASE_URL`, `LLM_API_KEY`,
optional `CANONPROOF_SAMPLES=1..9` (content default 1), optional
`CANONPROOF_TIMEOUT_MS=1000..300000`. The OpenAI-compatible adapter requires
the provider's reported model field to match the configured version; drift
invalidates readings and stays retryable. Governance defaults to three samples
when `CANONPROOF_SAMPLES` is unset. Scheduled workflows use repository secrets
of these names and do not run in `npm test`.

X dispatch ingestion uses only an optional `X_BEARER_TOKEN` environment
credential, read after configuration/compliance/registry/rule gates pass and
sent only to the configured HTTPS API base. It is never logged or stored. No
workflow change in this repository enables live X by default. Scheduling and
credential provisioning remain maintainer review items under the pending
terms review; absence of `X_BEARER_TOKEN` with an otherwise enabled config
simply reports `x_missing_credentials` and does not affect RSS records.

Workflows write directly to `decisions/` and the Pages branch with repository
credentials. The Pages build requests `issues: read` to link public decision
issues; its freshness label is derived from the latest run, including stale or
aborted states. Scheduled Actions are not covered by the offline test suite.
Routine content persistence is aggregated to a run-end commit rather than a
commit/push for every item.

## Known boundaries

- The Charter v2 rules and the catalogue are maintainer-authored, not ratified
  by outside voters. The ten semantic readings are fallible instruments;
  golden tests pin gate combinations, host checks and priority with scripted
  readings, not live model accuracy. There is no independent gold-labelled
  news set yet.
- RSS summaries may omit context; aggregator URLs describe the aggregator host,
  not necessarily an original announcement. No linked-page verification exists.
  The approved-media allowlist is a conservative editorial control, not a
  claim of neutrality or exhaustive coverage.
- X integration is implemented and default-disabled. No maintainer terms
  review, live X API call, credential, account registry population or paid
  canary has been exercised in this change. API field names, query behavior,
  pricing assumptions and display obligations must be rechecked against
  current official X terms before enabling. In the meantime dispatches render
  as an empty separately labeled block on a fresh ledger.
- URL handoff is versioned, exact and deliberately fail-open; it does not
  canonicalize arbitrary syndicated copies and may show a dispatch that links a
  non-exact variant of a record URL. A hidden duplicate remains auditable.
- Governance unknown retries are not yet budgeted; model cost and code-host
  availability still affect operation. There is no live-provider regression
  suite or verified production canary in this change.
- CanonProof is vendored at v0.4.0 (`vendor/canon-proof-0.4.0.tgz`). Its
  evidence references are citations into recorded parts, not proof of external
  truth; prompt-only instructions cannot by themselves force a provider to
  return a non-empty quote or a particular seed.
- The project is an experiment about a process, not evidence that this process
  has achieved neutral, trustworthy news selection.

## License

AICanonFeed source is MIT. Vendored CanonProof is `MITNC-1.0`
(source-available with use restrictions, not OSI-approved); see
[`vendor/CANONPROOF-VENDORED.md`](./vendor/CANONPROOF-VENDORED.md).
