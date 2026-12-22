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

<!-- One of: model-releases / research / industry / policy / tools-oss -->

model-releases

## Target Group

<!-- Existing group number, e.g. 3. The category must match that group. -->

## Rule Text

<!-- Full English rule. State when to include, what is excluded, and do not claim
conditions that the declared readings cannot observe. At least 20 characters. -->
<!--
Declared reading ids for content catalog v1:
  specific_ai_model_named
  new_model_release
  official_owner_release_source
  new_ai_research_result
  original_research_artifact_link
  ai_industry_business_event
  industry_event_evidence_link
  ai_government_policy_action
  policy_action_source_link
  open_source_ai_tool_release
  official_tool_source_link
  repo_link (host-computed true when URL has a code-repository shape)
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
