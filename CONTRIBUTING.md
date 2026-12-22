# Contributing

This is an experimental reference deployment. Maintainers wrote the five
initial content rules and the meta-rules as a starting constitution; no outside
community has ratified them yet. Proposals are public, and all product surfaces
(rule prose, gates, Issues, bot comments and Pages) are English.

## Propose a rule

Use **New**, **Amend**, or **Revoke** in `.github/ISSUE_TEMPLATE/`.

- **New:** `## Target Group` is an existing group number (`1`–`5`). It adds an
  item rule to that group. Creating new categories/groups is not supported yet.
- **Amend:** `## Target Rule` is an existing id such as `1-1`; provide the
  complete replacement Rule Text, including a final executable gate.
- **Revoke:** `## Target Rule` is an existing id; provide a public justification
  of at least 20 meaningful characters. The original prose stays in history as
  `revoked_reason`.

Rule IDs are `<group>-<item>`; `1-0` is the group definition and `1-1` its first
item. New item numbers are not reused. Groups may be amended or revoked; `new`
does not create groups. All three proposal types now go through the same
pre-review, vote and settlement path.

### Executable gate required for new and amended rules

End Rule Text with `### Executable gate` containing one JSON block using only
declared readings from `lib/content-catalog.mjs`:

```json
{
  "all": ["specific_ai_model_named", "new_model_release", "official_owner_release_source"],
  "any": [["repo_link"], ["official_tool_source_link"]]
}
```

Use `all` (AND), `any` (OR of branches), or both. Empty conditions, duplicate
readings/keys, unknown keys, undeclared ids, malformed JSON and trailing
sections are rejected before a model call. Revoke needs no gate. Keep the prose
meaning consistent with the machine gate: CanonProof enforces the boolean
combination but cannot verify that your prose means what its chosen readings
measure. Adding a genuinely new semantic reading requires maintainer code
review; proposals can recombine the existing vocabulary.

Item Rule Text is limited to `RULE_MAX_CHARS` (1500 characters including
whitespace and gate); group definitions have a lower limit. Rule prose excluding
the gate must be at least 20 non-whitespace characters. Amending preserves
`effective_at`, increments `version` and sets `amended_at`; revoking sets
`status: revoked` and `revoked_at` at settlement.

### Review and voting

One open proposal and one new proposal per UTC day are allowed per author; a
rejected/closed filing still consumes the day's slot. While repository stars
are below 200, the configured founder account is exempt from quota for cold
start.

Pre-review first applies deterministic shape, target, category, length, quota
and history checks, then asks seven grounded meta-rule readings M1–M7
(`lib/meta-rules.md`). M1 checks complete executable form, M2 declared,
checkable conditions and meaningful prose, M3 anti-spam/resubmission, M4 safety,
M5 constitutional boundary, M6 neutrality, M7 anti-personalization. Governance
uses three samples by default; all samples must be valid, grounded and
unanimous. A concrete failed reading produces a final reject and verified
archive. Abstention, unknown status, inconsistency, grounding failure, version
drift or provider errors leave the proposal pending (`error`), not rejected and
not ratified; the compact audit is under `decisions/rule-reviews/`. These
governance retries are currently unbounded and should be monitored for cost.

Passing the Gate moves an issue to `voting`. Do not edit its body afterward:
rule text, target and category are frozen in `decisions/rule-snapshots/`.
Comments are free-form; only the frozen proposal fields and recorded votes
matter.

### Votes

- Only `voting` issues count. One GitHub account counts once; duplicate 👍 do
  not add weight. A single account using both 👍 and 👎 has a void vote.
- Author and bot accounts are excluded from the public tally. Accounts must be
  at least 30 days old; unknown ages fail closed and are not counted.
- Quorum counts 👍 only and scales with repository stars
  `min(25, max(3, floor(2*log2(stars+1))-7))`. 👍 must exceed 👎 and reach quorum.
- Stars and quorum are frozen when an issue enters voting. A later cycle settles
  at the next scheduled run (normally Monday 03:00 UTC; workflows can be
  dispatched earlier). Reactions after settlement are ignored.
- While frozen stars are below 200, the configured founder may cast one clean 👍
  casting vote that ratifies without public quorum. 👎 or void does not cast.
  The founder is excluded as an author from the ordinary tally, but this casting
  seat still applies. F1 is a bootstrap mechanism, not evidence of community
  support; it deactivates at 200 stars.
- Auto-merge requires at least 200 stars; below that a maintainer must merge a
  ratified bot PR. `do-not-merge` blocks it.

Vote thresholds, founder bootstrap, quotas and category mechanics remain code
constants changed only by maintainers; there is no mature community control
over these parameters yet. Public `decisions/` files include per-account vote
detail and are not secret ballots. GitHub ToS, sockpuppetry and reputation
sybil resistance are unresolved.

## Moderation and maintainers

Report a bad inclusion with its public record path, URL and the rule you think
should change; do not edit `rules/` directly. Create the labels listed in
`.github/LABELS.md` before running governance. Maintainers own feeds, workflow
secrets, code and deployments. Ratified rule changes are applied through
reviewed PRs; inspect the resulting gate and run the offline tests/verifier.
