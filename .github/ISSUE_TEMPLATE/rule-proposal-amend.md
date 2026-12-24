---
name: Rule Proposal · Amend
about: Replace the full text and executable gate of an existing rule
title: "[RULE] amend "
labels: proposal
assignees: ''
---

## Proposal Type

amend

## Category

<!-- One of: releases / research / business / policy. Must match the target record rule's group. Dispatch rules are maintainer code changes. -->

releases

## Target Rule

<!-- Active record rule id, format group-item, e.g. 1-1. Dispatch rules use a separate catalog and cannot be amended here. -->

## Rule Text

<!-- Full replacement, not a diff. Include both substantive natural-language
criteria and the executable gate as the final subsection. The gate is the
complete machine-enforced composition; prose cannot hide extra conditions. -->
<!--
Declared record reading ids for content catalog v2 (dispatch readings are not accepted in record proposals):
  substantive_ai_release, maker_release_source,
  new_ai_research_contribution, original_research_artifact,
  ai_business_event, first_party_business_source,
  substantive_approved_news_report, approved_news_source,
  ai_public_power_action, official_policy_action_source.
Questions and supported RSS fields: lib/content-catalog.mjs.
Supported gate keys: "all" (token array), "any" (array of non-empty token arrays).
-->

### Executable gate

```json
{
  "all": [
    "REPLACE_WITH_DECLARED_READING_ID"
  ]
}
```
