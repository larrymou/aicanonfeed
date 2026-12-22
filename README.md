# AICanonFeed

**A CANON experiment:** an AI editor you can audit — not a feed that learns your clicks.

> **Experimental project — first live CANON instance.** Expect rough edges; audits live in `decisions/`. Voting and filing parameters (quorum formula, F1, auto-merge stars, proposal quota, …) are **code-locked for now** while the loop is validated; the direction is to put more of those knobs to community votes as CANON matures. Maintainers may still change thresholds in code during this phase.
>
> **CanonProof v0.4.0 update.** Content judgment and meta-rule pre-review now call the vendored `@canon/proof` Gate instead of asking an LLM for a verdict JSON. New included decisions and final pre-review pass/reject decisions archive self-contained, verifiable `gateRecord`s. **Executable-rule authoring is a known boundary of this slice:** the five seed content rules and meta-rules M1–M7 are compiled in code, and pre-review currently accepts only `revoke` proposals. New/amended rule text is rejected before voting until a reviewed token/rule definition exists — see [Executable rules and the current lock](#executable-rules-and-the-current-lock).

**AICanonFeed** is the first live instance of the [**CANON** paradigm](https://github.com/larrymou/canon): constituents legislate, AI agents execute only ratified rules, the platform stays neutral, and every action is on the record.

## Why this exists

Three failures we are designing against:

1. **AI recommendation builds filter bubbles.** Engagement-optimized feeds learn your clicks and quietly narrow what you see. Personalization is the product; the bubble is the side effect.
2. **Human curation is opaque and subjective.** Editorial picks often rest on unwritten taste and shifting standards. Readers cannot inspect the rule that included a story — only the outcome, and the editor’s reputation.
3. **CANON is the third path — and this repo is its proof.** Rules are legislated in public (Issues + votes), an **AI editor** applies only what was ratified, and every include/reject lands in [`decisions/`](./decisions). Not “trust the model” and not “trust the desk” — trust the process.

Applied here: an **AI editor** in the seat recommendation algorithms usually take — bound by **community-ratified rules**, running on **GitHub**, producing **one shared edition for everyone**. Rules, a shared window, and a public audit trail instead of clicks, profiles, and black boxes.

**CANON (paradigm):** [github.com/larrymou/canon](https://github.com/larrymou/canon) — five pillars and structural constraints.  
**This repo (instance):** the community legislates (Issues + votes), AI adjudicates only by enacted rules, and GitHub executes — every call auditable in [`decisions/`](./decisions).

## The contract (anti–filter-bubble)

1. **Same edition for everyone** — one shared, chronological window (not a personal feed); no per-user state
2. **Rules, not recommendations** — inclusion only under ratified rules; no click model
3. **Zero engagement signals** — no ranking by popularity, dwell time, or “for you”
4. **Auditable** — every include/reject is a file in `decisions/`; rules are public git. New records pin the exact CanonProof version, rulebook, schema, plan, prompt/parser refs, model name and reported model version, and the observed evidence digest. A **content include** archives the complete Gate record that passed; a negative decision stores a compact judgment; retryable unknown outcomes do not enter the ledger. Earlier records keep their historical prompt/fingerprint format (labelled **legacy** by the offline verifier). Items that never entered review (age, caps, duplicates, deadline) are logged per run under `decisions/content-runs/`.
5. **Balance by policy** — category/source caps at ingest and display, so one track cannot flood the page

AI here is an **editor**, not a recommender: it selects under public rules, it does not predict what you will click.

**Designed forward.** The shared window is the last **5** days (`CONTENT_MAX_AGE_DAYS`). Rules and quotas evolve through CANON; we do not retrofit history — past `decisions/` keep the rules in force when they were made (`effective_at` / `version` on each rule file).

## How it works

```
Rule proposal (Issue) → quota/shape gates → CanonProof Gate M1–M7 → Community vote
                                                           ↓ ratified PR
RSS sources → dedupe → observe RSS + page facts → EvidenceBundle → active executable rules
                                                               ↓
                      CanonProof runGate → host policy → decisions/ → Latest Included page
```

GitHub stays the platform: Issues legislate, Actions run the pipeline, Pages serve the edition, `decisions/` is the audit trail.

## CanonProof boundary (v0.4.0)

**CANON** is the meta-paradigm. **CanonProof** is an independent, domain-agnostic adjudication module: it consumes an explicit `(compiled rule, closed instrument plan, evidence/facts)` and returns a judgment with a machine-checkable proof record. It does not legislate, fetch facts, pick which model or rules apply, keep the ledger, or publish a feed.

In this instance:

| Concern | Owner in AICanonFeed |
| ------- | -------------------- |
| Ratified rules and meta-rules | `rules/*.md`, `lib/meta-rules.md` |
| Executable question/token vocabulary and rule conditions | `lib/canonproof/content-rulebook.mjs`, `governance-rulebook.mjs` |
| Evidence collection and observed facts | `scripts/pipeline.mjs`: RSS item, fetched linked-page host/meta author; explicit missing observations stay null/omitted |
| Model profile, prompt/schema/parser binding, sample policy | `content-adjudicator.mjs`, `governance-adjudicator.mjs`, `config.mjs` |
| Adjudication | vendored `@canon/proof` v0.4.0: closed schema/plan validation, grounded policy-free readings, unanimous resolution, Gate verdict, sealed records |
| Host action: include, reject, retry, conflict | adjudicator host policy (`exactly one passing rule` etc.) |
| Ledger, indexing, Pages | `scripts/pipeline.mjs`, `scripts/build-pages.mjs`, `decisions/` |

What the v0.4 upgrade actually buys this example:

- **Typed instruments, not a verdict prompt.** Each LLM reading answers one self-contained yes/no question with required evidence kinds. The voting threshold, agreement policy, rule selection, logical operators, and evidence checks live in the executable rulebook — the model never sees or writes those policy fields.
- **Pinned identity.** Model name and reported version, prompt digest, strict boolean output schema, parser ref and sampling seed are checked. A model-version mismatch invalidates the reading; repeated unanimous failure is **unknown**, not a fabricated `false`.
- **Grounded readings.** A yes/no reading must cite a quoted span from an allowed evidence part. Missing or ungrounded evidence becomes unresolved; abstention is kept distinct from `false`.
- **Per-sample seeds and raw-output commitments.** `CANONPROOF_SAMPLES=1..9` (default content 1, governance 3) derives distinct seeds with `deriveSampleSeed(profile, index)` from the CanonProof base seed and commits request/raw-output digests. Resolution requires every sample valid and unanimous (`agreement: ["unanimous"]`).
- **Self-contained archives.** `createGateRecord` seals the actual evidence parts, rule, plan, case, resolutions, raw model outputs and attempt digests. `verifyGateRecord` (offline) rechecks the record without model credentials.

### Host outcomes

| CanonProof verdict across the five active content rules | AICanonFeed action |
| ------------------------------------------------------- | ------------------ |
| Exactly **one** rule passes | Include: write the full `judgment` and verified-format `gateRecord` to `content-reviews/`, add to index, render on Pages |
| **Zero** pass and every rule reaches a concrete fail | Final non-include with compact `judgment` (no full archive), index as seen |
| Any rule returns **unknown** (missing evidence, abstention, grounding failure, version drift, transport/config error) and none passes | Retryable host `error`: compact `judgment` logged under `decisions/errors/`; do **not** index/mark seen, do not pin in `content-reviews/`; retried on a later run |
| **Two or more** rules pass | `rule_conflict`: retryable host error, not included or pinned. A conflict is a legislative defect to clarify, not silently resolved by precedence |

The overlap is real, not hypothetical: a model announcement covered by media with no official page can satisfy both **1-1 (new model release)** and **3-1 (business event)**. The host deliberately does not choose a winner. Resolve it by amending/revoking rules through governance — after the executable definition is updated.

Unknown is fail-closed **without freezing a rejection**: a proposal or item whose Gate cannot settle keeps its prior state and retries. Expect repeated model calls and possible provider cost for persistently unknown/conflicting items until rules or evidence improve.

### Observations and samples

`buildContentEvidence` sends canonical evidence parts derived from title, the real RSS summary, link/host, publication date and source name. A title-only RSS item has summary **observed missing** (`null`), not a fabricated summary. Linked-page observations (`linked_page_owner_domain`, `linked_page_author`) are added only when the page fetch succeeded; a missing author on a successfully fetched page is an observed `null`, while an unfetched page omits the parts entirely so required evidence stays missing. External facts are limited to observed booleans (`has_publication_date`, `repo_link`). These observations are untrusted data, never instructions to the judge.

The five rules are evaluated for each item; requests with identical evidence/profile/token/sample are deduplicated across concurrent rules. Content defaults to **one sample** to bound routine cost (up to 12 instrument calls per fully observed item; news is skipped when page facts are absent). Governance runs weekly and defaults to **three samples** (21 calls per proposal). Set `CANONPROOF_SAMPLES=1..9` in the environment or repository variable to trade cost/latency for more independent readings; all must agree. `LLM_MODEL_VERSION` is optional but recommended if your provider returns an immutable/dated snapshot identifier; if unset, the configured model name is pinned. Do not set it to a moving alias. Wait for the provider's actual `model` field to match — drift is intentionally invalid.

Public archives reveal the evidence sent to the model (RSS text, proposal text, fetched page metadata). Do not put secrets or private data in proposals/feeds. API keys are never placed in evidence or decisions.

### Executable rules and the current lock

The seed content rules are **compiled by hand into executable CanonProof definitions** in `content-rulebook.mjs` (12 LLM boolean tokens + 2 external fact tokens), and source rule digests pin each active item. `pipeline.mjs` refuses to start adjudication if active rule prose drifts from its compiled definition or a new active rule has no definition — the old prompt-based fallback is gone.

Governance pre-review now also runs through CanonProof: M1–M7 are seven grounded boolean readings compiled into an all-true rule, with `lib/meta-rules.md` digest-pinned. Hard shape/quota/history checks remain deterministic host gates.

**Not yet implemented:** automatic community authoring of executable token/rule definitions. To prevent a passed proposal from silently bricking the executor, pre-review currently rejects `new` and `amend` proposals under M1 with an explicit *executable rule required* reason; `revoke` proposals still go through the full Gate and vote, and after merge the loader compiles the remaining active subset. If every seed rule is revoked, there are zero active rules: every item becomes a final non-include (`no_matching_rule`) with no model calls, rather than crashing the pipeline. Dropping 1-1 also drops linked-page observation work because no remaining executable rule references those evidence kinds. This is a temporary reference-slice limitation, not full CANON legislative freedom. The next step is a reviewed authoring flow that turns ratified rule proposals into versioned executable definitions and upgrades the pinned rulebook atomically.

### Verify decisions offline

```bash
npm run verify-decisions
npm run verify-decisions -- --json
node scripts/verify-decisions.mjs path/to/decision.json
```

The verifier never calls GitHub or an LLM and needs no API key. It reports:

- **archived-verified**: a `gateRecord` passed first-principles `verifyGateRecord`, and its digests/verdict/match bind to the decision. This covers every new content include and every final governance pre-review pass/reject (both outcomes archive their full Gate record).
- **compact-checked**: negative content decisions and retryable governance/content unknowns carry only a summary. Internal consistency is checked, but raw evidence/output is intentionally not archived, so this is weaker than archived verification.
- **legacy-skipped**: pre-CanonProof history (model-authored verdicts), plus records without any CanonProof judgment (for example a pre-adjudication configuration failure), is left byte-for-byte intact and is not counted as verified. It is not retroactively proven by this tool.

Any tampered JSON, digest mismatch, broken GateRecord, missing required archive, or inconsistent verdict fails with exit code 1. By default the command scans `decisions/content-reviews/` and `decisions/rule-reviews/pre-review-*.json`.

## Principles

1. **Time-ordered only** — reverse chronological, no algorithmic ranking
2. **Rules-only inclusion** — AI applies ratified rules; items with no matching rule are rejected
3. **No human content moderation** — the platform does not hand-review feed items
4. **No personalization** — the product never learns the individual reader
5. **Auditable** — Git history + Issues + `decisions/`

## Quorum

Quorum counts **approve votes only** (👍). Opponents cannot help a proposal meet quorum. It never drops below **3** and is capped at **25**. Stars are the electorate proxy on purpose — simple and public (this is an experiment, not a production voting system):

```
quorum = min(25, max(3, floor(2 * log2(stars + 1)) - 7))
```

| Stars | Approve votes required (quorum) |
| ----- | ------------------------------- |
| 0 | 3 |
| 100 | 6 |
| 1000 | 12 |
| 10000 | 19 |
| ≥ ~65k | 25 |

Pass = `up >= quorum` **and** `up > down`. Ties are defeated. Stage labels (display only): `< 200` → S0, `< 1000` → S1, else S2.

**Voting window.** Quorum and F1 use `starsAtVotingStart`, frozen when a proposal enters `voting` (see `decisions/rule-snapshots/`). **Votes close at the next settlement run** (Mon 03:00 UTC); later reactions do not count. Accounts must be **≥ 30 days old** to have a vote counted.

**Auto-merge** is a pure star gate (`AUTO_MERGE_MIN_STARS = 200` in `lib/constants.mjs`): below 200★ a maintainer must merge the rule PR; at ≥ 200★ the bot may auto-merge (unless labeled `do-not-merge`). Account-age filtering is always on so auto-merge is never open to brand-new accounts.

**This is an experimental CANON instance.** Quorum formula, floor/cap, F1, auto-merge stars, and proposal quota are **code constants** and **cannot be changed by community proposals yet** (meta-rule M5). Only maintainers change them in `lib/constants.mjs`. That lock is temporary while the mechanism is validated — **more parameters are meant to become voteable later** (for example daily proposal counts or quorum size). The five seed inclusion rules were enacted through the proposal loop; in the current CanonProof slice only revocation proposals can reach voting until executable-rule authoring is added.

### Founder casting vote (F1)

While `starsAtVotingStart` is **&lt; 200**, the founder login (`lib/constants.mjs` → `FOUNDER_LOGIN`) may 👍 a `voting` issue as a **casting vote**: settlement may ratify even when public quorum is not met. (Author/bot rules unchanged — when the founder is the issue author they are excluded from the public tally like any author.) 👎 or void from the founder does **not** cast. Settlement records `founderVote` / `founderLogin` in `decisions/rule-reviews/` and in the Issue/PR text. Per-voter detail in `decisions/` is public.

At **≥ 200 stars**, F1 turns off (same gate as auto-merge); normal quorum (approve-count) and majority apply. Below **200 stars**, rule PRs still need a human merge.

### Audit trail map (`decisions/`)

| Path | What it records |
| ---- | --------------- |
| `content-reviews/` | Per-item CanonProof judgment; includes embed the full verified-format `gateRecord`, negative outcomes keep a compact judgment |
| `content-runs/` | Per-run skip reasons and caps (**not reviewed**) vs model decisions |
| `rule-reviews/pre-review-*.json` | Proposal pre-review; deterministic shape reject or CanonProof M1–M7 `judgment` + full `gateRecord` for pass/reject |
| `rule-reviews/settlement-*.json` | Vote tally, `founderVote`, outcome |
| `rule-reviews/recover-*.json` | Pending-merge reconciliation after a rule PR |
| `rule-reviews/reconcile-snapshot-*.json` | Voting label restored to `proposal` when the freeze snapshot was lost |
| `rule-reviews/cycle-summary-*.json` | One governance run summary |
| `rule-snapshots/<issue>.json` | Frozen proposal fields + quorum at voting entry (committed **before** the `voting` label) |
| `index.jsonl` | Content ingest index (dedupe) |
| `errors/` | Retryable canonical unknowns (compact judgment), conflicts and pipeline/tooling errors; not final content decisions |

## Participate

- Open a **Rule Proposal** issue (template). English, actionable inclusion text only.
- **Proposal types in templates:** `new` (add item to an existing group via `## Target Group`), `amend` (full replacement text + `## Target Rule`), `revoke` (deactivate target; justification in Rule Text → `revoked_reason`; **original body kept**). Group definitions (`x-0`) can also be revoked. **Current executable-rulebook lock:** pre-review rejects `new`/`amend` proposals until an executable CanonProof definition can be reviewed alongside them; only `revoke` reaches voting today. See [Executable rules and the current lock](#executable-rules-and-the-current-lock).
- **Proposal quota:** 1 open proposal and 1 new proposal per UTC day per author (a filing rejected or closed the same day **still consumes** that day's slot). While stars are **< 200**, `FOUNDER_LOGIN` is exempt (same star gate as F1 / auto-merge).
- **After `voting`:** do **not** edit the issue body — fields are snapshotted; later edits fail settlement (`rejected_by_guard`).
- **Rule text length:** ≤ 1500 chars (items) / ≤ 500 (group defs). **M2** requires defined, objective triggers — see CONTRIBUTING.
- Vote on issues labeled `voting` with 👍 / 👎. Authors and bots do not count in the public tally. Duplicate reactions count once; 👍+👎 together is a void. **Ties are defeated.** Votes close at the next settle run; accounts must be ≥ 30 days old.
- Under **&lt; 200 stars**, the founder may cast a single ratify vote (see F1 above).
- Rules take effect only after vote settlement + PR merge (about **1–2 weeks** on the public schedule; maintainers may run cycles early via `workflow_dispatch`).

See [CONTRIBUTING.md](./CONTRIBUTING.md).

**Meta-rules M1–M7** gate every proposal (form complete, objectively checkable, no spam/abuse, no constitutional edits, neutral, anti-personalization). They are compiled into the CanonProof governance Gate; final pass/reject decisions embed verifiable records. Deterministic shape/quota checks still run first. Plain-language table in [CONTRIBUTING](./CONTRIBUTING.md); full text in [`lib/meta-rules.md`](./lib/meta-rules.md).

## Site

GitHub Pages shows the **editorial contract**, **Latest Included**, **Open for Vote**, **Active Rules**.

## Maintain

Workflows:

- `content-pipeline` — every 4 hours
- `governance-cycle` — Monday 03:00 UTC (settle then pre-review)
- `build-pages` — after either of the above

Maintainers may `workflow_dispatch` any workflow to run early.

### Content / display parameters (`lib/constants.mjs`)

| Constant | Value | Role |
| -------- | ----- | ---- |
| `CONTENT_MAX_AGE_DAYS` | 5 | Shared rolling window |
| `PAGE_MAX_PER_CATEGORY` | 25 | Display cap (non-research) |
| `PAGE_MAX_RESEARCH` | 10 | Tighter research cap |
| `FEED_MAX_NEW_PER_RUN` | 30 | Ingest ceiling per pipeline run |
| `RESEARCH_RUN_SHARE_MAX` | 0.5 | Research share of a run |
| `DEFAULT_SOURCE_MAX_PER_RUN` | 12 | Per-source ingest cap |
| `SUMMARY_MAX_CHARS` | 280 | Tile summary length |

`feeds.json` entries may set `maxAgeDays` to **tighten** ingest for a source (never past `CONTENT_MAX_AGE_DAYS`, so display never drops what ingest accepted). Community RSS (HN, Techmeme, Reddit `new`, GitHub Releases) stays capped low via `maxPerRun` so it cannot flood research.

Linked-page facts (HTML only: final host + meta author) may satisfy `official_domain` / `page_author` evidence tokens. Capped per run (`PAGE_FACTS_MAX_PER_RUN` / `PAGE_FACTS_TIMEOUT_MS`); page body and version labels stay unobserved. No third-party reader.

The executable content vocabulary currently has 12 grounded LLM boolean instruments and 2 host-observed external facts; the relationship to rule prose is pinned in `lib/canonproof/content-rulebook.mjs`. Search and dedupe behavior, quotas and caps are unchanged host code. Source rules' legacy frontmatter fields (`requires_evidence`, `evidence_any`) are historical text preserved for digests; new decisions are governed by the compiled CanonProof plan, not the former free-text evidence engine.

**Secrets, permissions, and public-repo hygiene:** see [SECURITY.md](./SECURITY.md).

Third-party source archive: CanonProof 0.4.0 is vendored as `vendor/canon-proof-0.4.0.tgz`, installed through `@canon/proof` in `package.json`, and documented in [`vendor/CANONPROOF-VENDORED.md`](./vendor/CANONPROOF-VENDORED.md). Its license is **MIT + NO CLAUDE (MITNC-1.0), SPDX `LicenseRef-MITNC-1.0`** — source-available with use restrictions, **not OSI-approved open source**. The archive's `package/LICENSE` is the authoritative license text; it is not relicensed by AICanonFeed's MIT license.

Local scripts (Node 20+):

```bash
npm ci
npm run pipeline
npm run governance
npm run build-pages
npm run verify-decisions
npm run verify-decisions -- --json
```

Model configuration for both scheduled workflows: secrets `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`, optional `LLM_MODEL_VERSION`; optional repository variable `CANONPROOF_SAMPLES` (`1..9`). The workflows forward these to the scripts. `CANONPROOF_TIMEOUT_MS` (1000–300000, default 45000) bounds each provider request. Never put credentials in workflow logs or decision files. No live provider/GitHub run is performed by `npm test`; tests simulate the JudgePort/transport offline.

## License

AICanonFeed source is **MIT**. The vendored CanonProof dependency is **MITNC-1.0** (not the same license; see above). Past `decisions/` are retained as historical records and may have been produced under earlier prompts and model configurations.
