# AICanonFeed

> **Experimental, pre-community project.** This repository is a first reference
> instance of the [CANON paradigm](https://github.com/larrymou/canon), not a
> community-ratified newsroom. No outside constituents have yet legislated or
> voted on this deployment. Treat `decisions/` as an audit log under
> construction, not as independent evidence of public approval.

AICanonFeed is an AI-edited shared feed. It reads public RSS items, asks
structured questions about the RSS title, summary, link, host, date and source
name, and lets active rules decide whether an item is included. The same
included page is published to everyone; there is no per-reader ranking or
engagement optimization.

## How an item is decided

1. Fetch public RSS/XML, filter source/category/date rules, merge and dedupe,
   and bound the batch. These are host policy checks, not model judgments.
2. Build an observation bundle from RSS metadata only. There is **no linked-page
   fetch**, HTML scraping, author detection or page-fact cache. In particular,
   `page_author`, `linked_page_owner_domain` and other former page-derived
   fields are unobserved, not false.
3. Compile every active rule from `rules/*.md`: its frontmatter supplies
   metadata, its prose is retained for people, and its final
   `### Executable gate` supplies the machine conditions.
4. CanonProof v0.4.0 evaluates typed grounded readings. Each active rule's
   gate is compiled into a closed plan and plan digest; no manually maintained
   `rule id → token` table or arbitrary Python/JavaScript runs.
5. The host applies the outcome below and writes the public decision record and
   run audit.

The eleven LLM readings are **fallible proxies** for the meanings written in a
rule (for example “announces a new model”, “official owner source”). Their
booleans are not verified facts about the world. The only host-observed
external boolean is `repo_link` (whether the item URL is on a known code host).
The machine gate checks the readings' combinations, grounding, unanimity and
integrity; it does not prove that a model's semantic answer is correct. There is
no independent gold-labelled news set yet.

### Executable gates

New and amended rule proposals must end with this section, and active rules
without a valid one fail compilation before any model call:

````markdown
### Executable gate

```json
{"all": ["specific_ai_model_named", "new_model_release", "official_owner_release_source"]}
```
````

(Inside an actual rule the outer Markdown fence is omitted.)

The JSON object supports exactly two optional keys:

- `all`: a non-empty array of distinct declared reading ids, all required true.
- `any`: a non-empty array of non-empty branches; each branch is an array of
  distinct declared ids and branches are OR alternatives. A branch's ids must
  not repeat ids already in `all`.

At least one of `all` or `any` must be present. Unknown keys, undeclared ids,
duplicates, malformed JSON, multiple/missing gate sections and empty conditions
are rejected. Valid alternative rule examples are in [`rules/`](./rules);
the parsers and normalization are in
[`lib/executable-gate.mjs`](./lib/executable-gate.mjs) and
[`lib/canonproof/content-rulebook.mjs`](./lib/canonproof/content-rulebook.mjs).

The declared vocabulary lives in
[`lib/content-catalog.mjs`](./lib/content-catalog.mjs). Adding a new semantic
reading is still a code-review decision: a maintainer must define and review
its question, evidence kinds and implementation before it enters the catalog.
Legislatures can recombine existing readings and write prose without editing
the compiler, but cannot invent executable semantics in an Issue.

### The five initial rules

These are the **maintainer-enacted initial charter**, version 1, effective
`2026-12-22`. They were not produced by community votes; they are the starting
constitution of an empty project and can be changed by public proposals under
the governance process once participants exist.

| Rule | Category | Executable intent |
| --- | --- | --- |
| `1-1` | `model-releases` | A specific AI model is named, newly released, and has an official owner release source |
| `2-1` | `research` | A new AI research result and an original research artifact link |
| `3-1` | `industry` | An AI industry business event and an industry-event evidence link (not model launches, research results, policy actions or tool releases) |
| `4-1` | `policy` | A concrete AI government policy action and a policy-action source link |
| `5-1` | `tools-oss` | A new open-source AI tool release with **either** a repository link **or** an official tool source link |

The full prose and machine gates are in [`rules/`](./rules). Revoking a rule is a
valid governance action; it does not rewrite history or require a replacement.
With zero active rules every item is a final `no_matching_rule` rejection with
`activeRuleCount: 0`, no plan, no model calls and no model configuration
required.

## Content outcomes and retry bound

| Gate result | Host action |
| --- | --- |
| Exactly one rule passes and all others concretely fail | Final include (`matched`), category from that rule; full self-contained `gateRecord` archived |
| All active rules concretely fail (including zero active rules) | Final non-include (`no_matching_rule`), compact judgment only, indexed as seen |
| No rule passes, at least one is `unknown` | Retryable (`unknown`, `error: true`), no include, no archive, not indexed; compact audit in `decisions/errors/` |
| One rule passes while another is `unknown` | **Still retryable**, not final include and not archived; a tentative pass is retained only as unresolved evidence |
| Two or more rules pass | Retryable `rule_conflict`, no include, no archive; a conflict is a legislative defect, never silently precedence-resolved |
| Transport/config/invalid-input exception | Retryable error attempt, no include |

Automatic semantic retries are bounded to **three attempts per item**:
`errors/<urlHash>.json` records `retryAttempts`. On the third consecutive
retryable outcome (including persistent exception), the item becomes a final
compact non-include with `gateStatus: "retry_exhausted"` and
`retryExhausted: {attempts, maxAttempts, lastGateStatus}`, is indexed, and is
not billed again on later runs. Reopening it requires a human or rule change;
deleting the ledger/error files resets the local budget. An individual attempt
still runs all readings required by that compiled plan; multi-sample voting
multiplies calls.

## Governance and proposal authoring

`scripts/governance.mjs` runs deterministic shape, category/target, length and
quota checks, then CanonProof meta-rule review M1–M7 (pinned prose in
[`lib/meta-rules.md`](./lib/meta-rules.md)), voting and settlement. M1 requires
new/amend proposals to contain a valid executable gate; M2 requires meaningful
rule prose in addition to the gate; M3 covers spam and history. Final
governance pass/reject outcomes archive their gate record. Retryable governance
`unknown` outcomes stay pending for a later cycle; unlike content outcomes they
currently have no automatic retry cap and remain an operational cost risk.

`new`, `amend` and `revoke` all proceed through the same public gate/vote
settlement. New and amended rules are compiled from the merged text, not locked
out by proposal type. Templates are in [`.github/ISSUE_TEMPLATE/`](./.github/ISSUE_TEMPLATE).
Voting parameters (quorum formula, caps, stars bootstrap, founder casting vote
while stars < 200) remain code constants modified by maintainers, not a mature
community-controlled constitution. Sybil resistance and small-project bootstrap
are unresolved.

## Ledger reset and verification

The prelaunch development ledger (legacy prompt-era reviews, run/error files,
rule snapshots) was removed from the current tree at this reset. It was not a
community mandate or CanonProof-era record. It remains in public Git history
through commit `541a2cee`; history is not rewritten. The active
[`decisions/`](./decisions) starts clean with a [README](./decisions/README.md).
Until a real canary run commits new records, zero records is the expected
healthy result and proves nothing about live operation.

`node scripts/verify-decisions.mjs --json` is offline:

- It recompiles current active content rules and meta-rules and binds archived
  rule ids, category, rulebook/schema/plan digests, profile/engine/model
  identity, reader-facing fields (title, summary, URL, host, date, source) and
  archived evidence to that trusted local compilation and record.
- `archived` means a full gate record exists and passes these checks.
- `compact` means no full evidence archive exists; shape and consistency are
  checked, which is weaker. Retry-exhausted outcomes are intentionally compact.
- `legacy` records are reported but never counted as verified.

**Integrity is not provenance.** Hashes and canonical digests are not digital
signatures. A sufficiently capable forger could construct a self-consistent
record and recompute its digests, including an archived successful reading, if
they can make it agree with the checked rules. This tool does not prove that a
remote provider actually generated an output, that a timestamp is independent,
or that inclusion is factually correct. Trusted execution/attestation, provider
independence, semantic evaluation and a real independent gold set are still
open work.

## Running

Requires Node.js ≥ 20. `npm test` runs offline unit and integration tests with
scripted HTTP/LLM fixtures; it does not prove a live provider or GitHub run.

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

Workflows write directly to `decisions/` and the Pages branch with repository
credentials. The Pages build requests `issues: read` to link public decision
issues; its freshness label is derived from the latest run, including stale or
aborted states. Scheduled Actions are not covered by the offline test suite.
Routine content persistence is aggregated to a run-end commit rather than a
commit/push for every item.

## Known boundaries

- Five seed rules and the catalogue are maintainer-authored, not ratified by
  outside voters. Semantic coverage may be incomplete or debatable.
- RSS summaries may omit context; aggregator URLs describe the aggregator host,
  not necessarily an original announcement. No linked-page verification exists.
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
