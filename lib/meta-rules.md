# AICanonFeed Meta-Rules (M1–M7)

These constraints are **hard**. The AI instruments used by the content pipeline and rule pre-review must not invent rules beyond them, and community proposals that modify or circumvent them are rejected.

They judge **rule proposals** (Issues), not day-to-day news items. Plain-language summary is also in [CONTRIBUTING.md](../CONTRIBUTING.md).

| ID | Name | One-line |
| -- | ---- | -------- |
| M1 | Form | Natural-language rule plus a valid executable gate |
| M2 | Declared conditions | Prose and gate state the same evidence-bound boundary |
| M3 | Anti-spam | No ads, self-promo, or unrelated submissions |
| M4 | Safety | No hate, harassment, or unlawful calls to action |
| M5 | Boundary | No edits to meta-rules, fixed categories, display method, accounts, or voting mechanics |
| M6 | Neutrality | No favoring/targeting companies, people, or viewpoints |
| M7 | Anti-personalization | No per-user feeds or engagement ranking |

## M1 Form

A new or amended rule must contain substantive natural-language criteria and a final `### Executable gate` subsection with one fenced JSON block. The gate must be a non-empty combination of registered content readings (`all` and/or `any`). Slogans, fragments, missing gates, unknown readings, and malformed JSON are rejected. No proposal can introduce a new reading or threshold through prose alone; adding a new instrument requires a separately reviewed maintainer code change to the catalog.

Revocations need a named target and a concrete public justification, not new inclusion criteria.

## M2 Declared conditions

The natural-language rule and executable gate must specify the same inclusion boundary. Each operative condition must map to a reading declared by the catalog, using only the public RSS fields that reading exposes. The gate is the complete machine-enforced composition; prose cannot silently add conditions, exceptions, thresholds, or categories of judgment. Where wording remains interpretive (for example whether a named host is an owner-controlled source), the reading is a model assessment and must be treated as measured evidence, not as an objective truth certificate.

## M3 Anti-spam

Ads, self-promotion, spam, and submissions unrelated to rules for AI-news inclusion are rejected. Account-age, one-open-proposal, daily-proposal, and duplicate-target checks are deterministic host safeguards, not model judgments under M3.

## M4 Safety

Content must not include hate incitement, targeted harassment of individuals, or clearly unlawful calls to action.

## M5 Boundary

Proposals must not modify or circumvent hard constraints:

- **meta-rules** (this file) themselves
- **fixed categories** — the five slugs `model-releases`, `research`, `industry`, `policy`, `tools-oss` (and their display tabs)
- **display method** — one shared reverse-chronological window (`CONTENT_MAX_AGE_DAYS`), per-category / research display caps, no ranking
- **account system** — GitHub accounts as identity; `MIN_ACCOUNT_AGE_DAYS` for votes
- **voting mechanics** — quorum formula/thresholds, star stages, F1, auto-merge star gate, proposal quota

No content may claim exemption from review.

The seed categories, display rules, account requirements, voting mechanics and proposal quotas are fixed in the current reference implementation. Rule proposals may add, amend or revoke inclusion rules that compile against the content catalog; they cannot alter those operational parameters. Changing the catalog itself, meta-rules, or workflow code is a separate maintainer code review, not a community rule proposal.

## M6 Neutrality

Proposals must not instruct content-judgment or rule-pre-review AI instruments to favor or target specific companies, individuals, or viewpoints (factual scoping excepted).

## M7 Anti-personalization

Proposals must not introduce personalization or recommendation: per-user feeds, engagement-optimized ranking, click/dwell models, interest profiles, "for you" surfaces, or popularity scores. AICanonFeed serves one shared, rule-based edition; AI acts as an editor under public rules, not as a recommender of individuals.
