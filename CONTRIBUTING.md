# Contributing

This is an experimental reference deployment. Maintainers wrote the Charter v2
rules (four record rules and one separate dispatch rule) and the meta-rules as
a starting constitution; no outside community has ratified them yet. Proposals
are public, and all product surfaces (rule prose, gates, Issues, bot comments
and Pages) are English.

## Propose a rule

Use **New**, **Amend**, or **Revoke** in `.github/ISSUE_TEMPLATE/`.

- **New:** `## Target Group` is an existing record group number (`1`–`4`) and
  `## Category` is that group's desk (`releases`, `research`, `business` or
  `policy`). It adds an item rule to that record desk. Creating new groups or
  categories is not supported yet. Group `5` is the separate dispatch class,
  not a fifth desk; new dispatch rules are maintainer-only and proposals
  targeting group `5` are rejected.
- **Amend:** `## Target Rule` is an existing record rule id such as `1-1`;
  provide the matching desk and the complete replacement Rule Text, including
  a final executable gate. Amendments targeting a dispatch rule are rejected
  as maintainer-only.
- **Revoke:** `## Target Rule` is an existing id; provide a public justification
  of at least 20 meaningful characters. The original prose stays in history as
  `revoked_reason`. Revocation is allowed for record rules and for dispatch
  rule `5-1`. Leave Category blank when revoking a dispatch rule; it has no
  desk.

Rule IDs are `<group>-<item>`; `1-0` is the group definition and `1-1` its first
item. New item numbers are not reused. Groups may be amended or revoked; `new`
does not create groups. All three proposal types now go through the same
pre-review, vote and settlement path.

### Executable gate required for new and amended rules

End Rule Text with `### Executable gate` containing one JSON block using only
declared record readings from `lib/content-catalog.mjs`:

```json
{
  "all": ["ai_business_event"],
  "any": [
    ["first_party_business_source"],
    ["substantive_approved_news_report", "approved_news_source"]
  ]
}
```

This example is the shape of the Business gate `3-1`: the event reading is
required, then either the first-party source reading or the approved-news
report reading with the host allowlist fact. Other examples are in `rules/`.
The dispatch vocabulary (`concrete_firsthand_ai_information`,
`dispatch_eligible_account`, `dispatch_top_level_original`) is not available to
community record proposals. A reading from the wrong evidence class, an
undeclared id or a cross-class combination fails compilation.

Use `all` (AND), `any` (OR of branches), or both. Empty conditions, duplicate
readings/keys, unknown keys, undeclared ids, malformed JSON and trailing
sections are rejected before a model call. Revoke needs no gate. Keep the prose
meaning consistent with the machine gate: CanonProof enforces the boolean
combination but cannot verify that your prose means what its chosen readings
measure. Adding a genuinely new semantic reading requires maintainer code
review; proposals can recombine the existing record vocabulary only.

The nine record semantic readings are `substantive_ai_release`,
`maker_release_source`, `new_ai_research_contribution`,
`original_research_artifact`, `ai_business_event`,
`first_party_business_source`, `substantive_approved_news_report`,
`ai_public_power_action` and `official_policy_action_source`; the host-checked
record fact is `approved_news_source`. Definitions and exclusions are operative
only in `lib/content-catalog.mjs`, not in proposals. The approved-media list
itself is maintainer-reviewed configuration, not something a rule proposal can
edit.

When several record gates concretely pass and no gate is unresolved, the
public precedence is **Research → Releases → Business → Policy**. Contributors
should still write a gate for the intended desk; precedence resolves overlap
rather than ranking items. An `unknown` reading keeps the item retryable even
when another gate tentatively passes.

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

Vote thresholds, founder bootstrap, quotas, reserved dispatch governance and
desk mechanics remain code constants changed only by maintainers; there is no
mature community control over these parameters yet. The approved-media list,
X account registry, X compliance/display/budget settings and semantic reading
catalog are likewise maintained in reviewed code/configuration. Public `decisions/` files include per-account vote
detail and are not secret ballots. GitHub ToS, sockpuppetry and reputation
sybil resistance are unresolved.

## Moderation and maintainers

Report a bad inclusion with its public record path, URL and the rule you think
should change; do not edit `rules/` directly. Create the labels listed in
`.github/LABELS.md` before running governance. Maintainers own feeds, workflow
secrets, code and deployments. Ratified rule changes are applied through
reviewed PRs; inspect the resulting gate and run the offline tests/verifier.
