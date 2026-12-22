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

<!-- One of: model-releases / research / industry / policy / tools-oss. Must match the target rule's group. -->

model-releases

## Target Rule

<!-- Active rule id, format group-item, e.g. 3-1. -->

## Rule Text

<!-- Full replacement, not a diff. Include both substantive natural-language
criteria and the executable gate as the final subsection. The gate is the
complete machine-enforced composition; prose cannot hide extra conditions. -->
<!--
Declared reading ids for content catalog v1:
  specific_ai_model_named, new_model_release, official_owner_release_source,
  new_ai_research_result, original_research_artifact_link,
  ai_industry_business_event, industry_event_evidence_link,
  ai_government_policy_action, policy_action_source_link,
  open_source_ai_tool_release, official_tool_source_link, repo_link.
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
