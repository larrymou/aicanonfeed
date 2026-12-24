# AICanonFeed Meta-Rules (M1–M7)

These constraints are **hard**. The AI instruments used by the content pipeline and rule pre-review must not invent rules beyond them, and community proposals that modify or circumvent them are rejected.

They judge **rule proposals** (Issues), not day-to-day news items. Plain-language summary is also in [CONTRIBUTING.md](../CONTRIBUTING.md).

| ID | Name | One-line |
| -- | ---- | -------- |
| M1 | Form | Natural-language rule plus a valid executable gate |
| M2 | Declared conditions | Prose and gate state the same evidence-bound boundary |
| M3 | Anti-spam | No ads, self-promo, or unrelated submissions |
| M4 | Safety | No hate, harassment, or unlawful calls to action |
| M5 | Boundary | No edits to meta-rules, fixed evidence classes/desks, display method, registries, accounts, or voting mechanics |
| M6 | Neutrality | No favoring/targeting companies, people, or viewpoints |
| M7 | Anti-personalization | No per-user feeds or engagement ranking |

## M1 Form

A new or amended record rule must contain substantive natural-language criteria and a final `### Executable gate` subsection with one fenced JSON block. The gate must be a non-empty combination of registered **record** content readings (`all` and/or `any`). Dispatch readings belong to a separate evidence class and are not valid in a record proposal. Slogans, fragments, missing gates, unknown readings, and malformed JSON are rejected. No proposal can introduce a new reading or threshold through prose alone; adding a new instrument requires a separately reviewed maintainer code change to the catalog.

Revocations need a named target and a concrete public justification, not new inclusion criteria.

## M2 Declared conditions

The natural-language rule and executable gate must specify the same inclusion boundary. Each operative condition must map to a reading declared by that rule's evidence-class catalog, using only the public fields that reading exposes: RSS metadata for records, the signed post's own text and host eligibility facts for dispatches. The gate is the complete machine-enforced composition; prose cannot silently add conditions, exceptions, thresholds, or categories of judgment. Where wording remains interpretive (for example whether a linked page is a maker's own release artifact), the reading is a model assessment and must be treated as measured evidence, not as an objective truth certificate.

## M3 Anti-spam

Ads, self-promotion, spam, and submissions unrelated to rules for AI-news inclusion are rejected. Account-age, one-open-proposal, daily-proposal, and duplicate-target checks are deterministic host safeguards, not model judgments under M3.

## M4 Safety

Content must not include hate incitement, targeted harassment of individuals, or clearly unlawful calls to action.

## M5 Boundary

Proposals must not modify or circumvent hard constraints:

- **meta-rules** (this file) themselves
- **fixed evidence classes and record desks** — `record` vs `dispatch`; the four record slugs `releases`, `research`, `business`, `policy` (and their record-only tabs). Dispatches are an independent class, not a fifth desk.
- **public registries and source boundaries** — the four-desk record priority, `approvedMedia` allowlist, X account whitelist, budgets, and compliance/display mode
- **display method** — one shared reverse-chronological window (`CONTENT_MAX_AGE_DAYS`), per-category / research display caps, no ranking
- **account system** — GitHub accounts as identity; `MIN_ACCOUNT_AGE_DAYS` for votes
- **voting mechanics** — quorum formula/thresholds, star stages, F1, auto-merge star gate, proposal quota

No content may claim exemption from review.

The seed evidence classes, desks, display rules, account requirements, voting mechanics and proposal quotas are fixed in the current reference implementation. Rule proposals may add, amend or revoke **record** inclusion rules that compile against the record catalog; they cannot target dispatch rules or alter those operational parameters. Dispatch rules use the separate dispatch schema and are maintainer code changes. Changing the catalog itself, meta-rules, or workflow code is a separate maintainer code review, not a community rule proposal.

## M6 Neutrality

Proposals must not instruct content-judgment or rule-pre-review AI instruments to favor or target specific companies, individuals, or viewpoints (factual scoping excepted).

## M7 Anti-personalization

Proposals must not introduce personalization or recommendation: per-user feeds, engagement-optimized ranking, click/dwell models, interest profiles, "for you" surfaces, or popularity scores. AICanonFeed serves one shared, rule-based edition; AI acts as an editor under public rules, not as a recommender of individuals.
