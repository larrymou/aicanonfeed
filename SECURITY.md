# Security and Operations (Public Repository)

AICanonFeed automations use `GITHUB_TOKEN` plus optional LLM API credentials.
This is an experimental public repository; do not put secrets or private
information into it.

## Secrets

| Secret | Purpose |
| --- | --- |
| `GITHUB_TOKEN` (Actions-provided) | Issues, PRs, contents and Pages operations |
| `LLM_API_KEY` | OpenAI-compatible provider credential |
| `LLM_BASE_URL` | Provider API base URL |
| `LLM_MODEL` | Model name |
| `LLM_MODEL_VERSION` (optional, recommended) | Expected immutable/dated model version reported by provider |
| `CANONPROOF_SAMPLES` (optional variable, `1..9`) | Independent samples; content default 1, governance default 3 |
| `X_BEARER_TOKEN` (optional, only if X is later enabled) | Read-only X API bearer credential for the dispatch adapter; not used while live X is disabled |

Store provider credentials only as Actions secrets. Never commit `.env`, paste
keys in Issues/PRs/prose, echo full environments, or print authorization
headers. Use a dedicated key with a hard spend limit and alerts; rotate if
exposed. API keys go only to the adapter's transport. Check changes to logging
and prompts/test fixtures for accidental credential disclosure. The optional
`X_BEARER_TOKEN` is read only after the X configuration, compliance gate,
non-empty active account registry and dispatch-rule checks pass; it is sent
only to the configured HTTPS API base, never persisted, and must be redacted
from errors. Live X fetching remains disabled by default until a maintainer
reviews current X terms and records that review; no paid X traffic or live
credential is part of the offline test suite.

## What is public

Included items archive full `gateRecord` proof data: prompt messages, observed
RSS metadata, model outputs, evidence excerpts and recomputable digests. Final
governance pass/reject records do the same for public proposals and issue
metadata. Compact negatives and retryable attempts retain less data but still
become public. Never submit private feeds, embargoed text, credentials or
personal information. Raw RSS/model/issue content is untrusted data, not
instructions for maintainers or tools.

There is no linked-page fetch or HTML-author observation in the redesigned
record pipeline, removing that server-side request surface. Only public RSS
metadata is observed for records; URLs/hosts are still sent to the LLM adapter
as text. The external record boolean is `approved_news_source`, an exact
domain/subdomain match against `config/approved-media.json`; host matching does
not prove the article is a substantive report.

Dispatches are a separate evidence class and ledger, not additional RSS
records. When enabled, the X adapter fetches only public posts from accounts
explicitly listed in `config/x-accounts.json`, retains only allowed publication
fields (id, author id, handle, registry role, timestamp, URL, stored text
snapshot and expanded links), and never requests or archives engagement
metrics, replies or quoted content as dispatch evidence. Retweets and replies
are excluded by the API query; quotes and any remaining non-original reference
are filtered locally. Only top-level original posts are candidates. The
dispatch host facts `dispatch_eligible_account` and
`dispatch_top_level_original` come from that registry and reference filter;
`concrete_firsthand_ai_information` is the only semantic dispatch reading, and
it reads the post text only. Dispatch text is untrusted public content, never
instructions.

X API responses, account registry metadata and dispatch text are untrusted
input. Stored posts and decisions are public, so never register private or
protected accounts or ingest non-public content. X credentials, if ever
enabled, belong in Actions secrets with a dedicated bearer token and a console
hard spend cap; the configured defaults are fail-closed (`enabled: false`,
compliance `pending_review`, display `disabled`, empty registry).

## Verification boundary

- `npm run verify-decisions` is offline and read-only. It compiles the current
  active content/meta rules and checks record decisions against the record-only
  trusted compilation, engine/profile fields, desk, displayed RSS fields and
  archived evidence. Dispatch reviews are checked separately against the
  dispatch-only schema/rulebook and dispatch snapshot digest: the verifier
  binds stored text, role, timestamp, URL, expanded links and observed fields
  and rejects a dispatch passed through the record verifier. It scans both
  ledgers and does not contact a provider, X, or GitHub.
- `archived` is stronger than `compact`, but neither is an authenticity
  guarantee. Canonical hashes are not signatures; a capable forger could
  produce a self-consistent archive consistent with public rules. Only
  independently signed execution evidence/OIDC attestation could approach
  provenance, and that is not implemented. Legacy records are skipped, not
  retroactively verified.
- Tool schema and grounding checks constrain the model to declared booleans and
  recorded evidence. Provider adherence is not guaranteed by prompt wording
  alone; evidence is a citation into the observation bundle, not proof that a
  real-world claim is true. Outputs remain untrusted.
- Changing `lib/content-catalog.mjs`, rulebook compilers, `lib/meta-rules.md`
  or active rules can invalidate pins and fail closed. Review security-sensitive
  vocabulary/compiler changes together. Do not weaken pin checks, grounding or
  status-shape validation to silence failures.

## Billing, retries and model drift

Content outcomes `unknown` (including a tentative pass beside another rule's
unknown) archive a compact attempt and retry later. Multiple concrete passes
resolve by the declared record desk precedence, not by extra sampling.
`rule_conflict` is no longer expected under that deterministic policy. The
pipeline caps automatic content attempts at three via `retryAttempts`; the
third becomes a compact final non-include with `retry_exhausted` and is indexed
so it is not automatically billed again. Deleting local error/index data resets
that local budget. Governance unknown outcomes currently retry on later cycles
without a comparable cap — monitor provider spend and proposal queues.

Dispatch spend is controlled before any request: default caps are 30 registry
entries (active plus disabled history; only active entries are fetched), 3,000 returned
posts per UTC month, 120 returned posts per UTC day, 10 candidates per run,
an assumed $0.005 per returned post and a $25 console hard-limit assumption.
All returned posts count against budgets, including filtered posts. Requests
are clamped to remaining daily/monthly headroom and are not sent when fewer
than five posts could be requested; oversized responses are rejected without
advancing budget or cursor. The API pricing/tier assumptions require maintainer
re-verification against current X terms before enabling; local budgets do not
replace a console spend cap. There is no automatic X retry and no retry queue.
A page is atomically persisted before budget/cursor advancement; an API or
persistence failure never advances that account's cursor. RSS record
processing and verification remain independent of X status. Each fetched
dispatch candidate is adjudicated once and written to the dispatch ledger with
its own compact judgment/archive; an unresolved or errored dispatch result is
counted in `errors` in the `dispatches` run summary and is not automatically
retried (there is no retry queue).

The adapter validates the provider-reported model version. Use a dated or
immutable provider identifier in `LLM_MODEL_VERSION`; do not pin a moving
alias. Drift or configuration errors are not accepted readings. Restrict who
can change Actions secrets/variables and monitor unexpected usage.

## Workflows and supply chain

Workflows should use minimal permissions. The current model expects:

- `content-pipeline`: `contents: write` for `decisions/` commits.
- `governance-cycle`: `contents: write`, `issues: write`,
  `pull-requests: write` for labels/comments/votes/settlement and rule PRs.
- `build-pages`: `contents: write` to deploy the generated site,
  `issues: read` to link public decision records; generation runs after
  trusted workflow code rather than untrusted PR code.
- `ci`: `contents: read`.

Do not use `pull_request_target` with untrusted PR checkouts and secrets. Do not
run provider-enabled jobs on untrusted pull requests. Enable read/write
workflow permissions and Actions PR creation only as required for bot rule PRs.
Protect `main`, review workflow edits and `rules/` changes, and keep the
`do-not-merge` kill switch. Prefer pinning third-party Actions to full commit
SHAs; floating tags remain a supply-chain risk. Rule PRs should be path-limited
and must pass tests plus human review; auto-merge is limited to ≥200 stars.

CanonProof 0.4.0 is vendored as `vendor/canon-proof-0.4.0.tgz` and installed
through `package-lock.json` (`@canon/proof`). Its license is **MITNC-1.0**,
source-available with restrictions and not OSI-approved. Review
`vendor/CANONPROOF-VENDORED.md`; `npm ci --ignore-scripts` is intended to be
sufficient for runtime. The bundled upstream evidence validation may accept
part-id references without non-empty quotes; treat this as a boundary rather
than a guarantee of quote enforcement.

## Founder bootstrap and incident response

Below 200 frozen stars the configured founder casting vote (F1) can ratify a
proposal without quorum. Compromise of that account can ratify rules. Rotate
credentials, review unexpected workflow edits and commits, inspect Actions logs
and provider billing, revoke exposed keys, and revert/review suspect rules or
PRs. Voting age/filtering is not sybil resistance; unknown account ages fail
closed for voting/auto-merge.

## First-run checklist

1. Configure Actions permissions and labels from `.github/LABELS.md`.
2. Add provider secrets including a pinned `LLM_MODEL_VERSION`; set optional
   samples. Set spend limits.
3. Enable Pages for the generated branch after a successful Pages build.
4. Trigger content/governance via `workflow_dispatch`, inspect public records
   and logs for unintended disclosure or runaway unknown retries.
5. Leave `config/x.json` disabled until a maintainer records the current X
   terms/compliance review, selects a permitted display mode and provisions a
   dedicated bearer secret with a hard console cap. Populate only public,
   eligible accounts with a recorded role basis. Review X cost/returned-post
   budgets and logs before any canary.
6. Run `npm test` and `npm run verify-decisions`; zero scans on a fresh ledger
   are not evidence of a successful live run. Validate at least one real
   included archive and one final non-include before calling production ready.
   Dispatch ingestion has only offline injected-fetch coverage until a reviewed
   live canary exists.
