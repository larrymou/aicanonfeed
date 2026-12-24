---
name: Rule Proposal · New
about: Add a new executable rule item to an existing group
title: "[RULE] new "
labels: proposal
assignees: ''
---

## Proposal Type

new

## Category

<!-- One of: releases / research / business / policy -->

releases

## Target Group

<!-- Existing record group number, e.g. 1. The category must match that group. Dispatch rules are not proposed through Issues. -->

## Rule Text

<!-- Full English rule. State when to include, what is excluded, and do not claim
conditions that the declared readings cannot observe. At least 20 characters. -->
<!--
Declared record reading ids for content catalog v2 (dispatch readings are not accepted in record proposals):
  substantive_ai_release
  maker_release_source
  new_ai_research_contribution
  original_research_artifact
  ai_business_event
  first_party_business_source
  substantive_approved_news_report
  approved_news_source (host-computed from the public approvedMedia allowlist)
  ai_public_power_action
  official_policy_action_source
Questions and supported RSS fields: lib/content-catalog.mjs.
Replace the placeholder below. Keep the gate as the final subsection.
All listed `all` readings must be true; at least one `any` branch must have
all its readings true. An empty `any` means no OR requirement.
-->

### Executable gate

```json
{
  "all": [
    "REPLACE_WITH_DECLARED_READING_ID"
  ]
}
```
