/**
 * AICanonFeed's executable content rulebook for CanonProof v0.4.
 *
 * This module is instance policy, not part of CanonProof:
 * - it assigns stable token ids to the questions put to the judge instrument;
 * - it compiles the active seed rules' prose into finite Gate conditions;
 * - it pins each compiled rule to the exact active rule file it came from.
 *
 * CanonProof validates and freezes the resulting schema, plan and rules. It does
 * not read RSS, choose instruments, persist decisions, or decide what an unknown
 * verdict means for publishing. Those remain host responsibilities.
 */
import { canonicalDigest, defineSchema, defineRulebook } from "@canon/proof";

export const CONTENT_RULEBOOK_VERSION = 1;

/**
 * Community rules can only use these predeclared readings in this reference
 * slice. Adding a reading changes the host's instrument vocabulary and requires
 * a reviewed change here; voting on prose alone cannot invent a new token.
 */
export const CONTENT_LLM_TOKENS = Object.freeze({
  specific_model_named: {
    question:
      "Does the title or summary explicitly name a specific AI model or model line belonging to a named lab, company, or product owner? Answer false for generic phrases such as 'our new model' or unnamed capabilities, and abstain when the evidence does not state a specific name.",
    evidence: ["title", "summary"],
  },
  model_release_action: {
    question:
      "Does the title or summary announce availability of a new AI model, a major model version, or a new model capability? Count a major version only when the title or summary presents it as a major release or gives an N.0 version number with N at least 1; count a capability change only for a new modality, tool use, or context-length class. Answer false for generic product features, infrastructure, financing, hiring, pricing, partnerships, or UI-only changes, and abstain when availability is not established by the evidence.",
    evidence: ["title", "summary"],
  },
  official_owner_announcement: {
    question:
      "Does the linked host serve an official announcement from the named model owner, such as a blog post, model card, or release page on the owner's own site? Use linkHost together with the owner named in the title or summary. Answer false when the host is clearly a different publisher, and abstain when ownership cannot be established from the evidence.",
    evidence: ["title", "summary", "linkHost"],
  },
  news_article_with_author: {
    question:
      "Is the linked URL a full news article on a domain other than the model owner's own domain, with a named author and a publication date? Use the title, summary, publication date, linked host, and fetched page metadata. A null linked_page_author means the fetched HTML exposed no author; a null linked_page_owner_domain means no page facts were observed. Do not assume an unobserved article body. Answer false when observed page facts show no named author or a model-owner domain, and abstain when the evidence cannot establish a full authored news article.",
    evidence: [
      "title",
      "summary",
      "linkHost",
      "pubDate",
      "linked_page_owner_domain",
      "linked_page_author",
    ],
  },
  new_ai_research_result: {
    question:
      "Does the item report new AI research results, namely peer-reviewed papers, arXiv or other preprints, or major benchmark releases? Answer false for industry news, product launches, and commentary without a research result, and abstain when the evidence does not indicate a research result.",
    evidence: ["title", "summary"],
  },
  original_research_artifact_link: {
    question:
      "Does the linked URL point to the original paper, preprint, benchmark artifact, or official source of the reported AI research result, rather than merely a news write-up or commentary? Use the title, summary, URL, and host. Answer false when the link is only commentary or unrelated, and abstain when the evidence does not establish an original research source.",
    evidence: ["title", "summary", "link", "linkHost"],
  },
  ai_industry_business_event: {
    question:
      "Does the item report an AI industry business event: financing, M&A, a partnership, market or revenue data, a non-model product launch, or media-only coverage of a model launch that has no official owner announcement? Exclude announcements of a model or model capability that have an official owner announcement, and exclude open-source AI tooling. Abstain when the evidence is ambiguous.",
    evidence: ["title", "summary"],
  },
  industry_event_source_link: {
    question:
      "Does the item link to a company announcement, a deal announcement, or a reputable media report about the reported AI industry business event? Use the title, summary, URL, and host. Answer false for unrelated sources, and abstain when the link cannot be classified from the evidence.",
    evidence: ["title", "summary", "link", "linkHost"],
  },
  ai_policy_or_government_action: {
    question:
      "Does the item report AI policy, regulation, or government action, such as a new law, an executive order, regulatory enforcement, or an official policy announcement? Answer false for industry self-regulation and commentary without a policy action, and abstain when the evidence is unclear.",
    evidence: ["title", "summary"],
  },
  policy_official_or_reputable_source_link: {
    question:
      "Does the linked URL point to the official policy document, government source, or a reputable news source reporting the AI policy or government action? Use the title, summary, URL, and host. Answer false for unrelated or unofficial commentary sources, and abstain when the source cannot be determined from the evidence.",
    evidence: ["title", "summary", "link", "linkHost"],
  },
  announces_new_oss_ai_tool_resource: {
    question:
      "Does the title or summary announce a new open-source AI tool, framework, library release, framework update, or developer resource launch? Answer false for proprietary product features and AI industry business events, and abstain when the evidence does not establish a new open-source tool or resource.",
    evidence: ["title", "summary"],
  },
  official_tool_announcement_link: {
    question:
      "Does the linked URL point to an official announcement of the open-source AI tool or developer resource, rather than merely a generic news story or unrelated page? Use the title, summary, URL, and host. Answer false when it is clearly not an official tool announcement, and abstain when the evidence does not establish one.",
    evidence: ["title", "summary", "link", "linkHost"],
  },
});

export const CONTENT_EXTERNAL_TOKENS = Object.freeze([
  Object.freeze({ id: "has_publication_date", type: "boolean", source: "external" }),
  Object.freeze({ id: "repo_link", type: "boolean", source: "external" }),
]);

/**
 * Ratified structure of each active seed rule. sourceRuleDigest binds the prose
 * (id, version, group, category, body) to the active markdown file. A prose
 * amendment that has not been compiled and reviewed here therefore fails closed
 * at startup instead of silently running an older executable rule.
 */
export const CONTENT_RULE_SPECS = Object.freeze([
  Object.freeze({
    id: "1-1",
    version: "2",
    category: "model-releases",
    sourceRuleDigest:
      "sha256:0b6568099c3fd362842bf39d9e4c2030266f8f97dca091e6a48c341cf60ee538",
    requires: ["specific_model_named", "model_release_action"],
    optional: ["official_owner_announcement", "news_article_with_author", "has_publication_date"],
    all: [
      { fact: "specific_model_named", op: "eq", value: true },
      { fact: "model_release_action", op: "eq", value: true },
    ],
    any: [
      [{ fact: "official_owner_announcement", op: "eq", value: true }],
      [
        { fact: "news_article_with_author", op: "eq", value: true },
        { fact: "has_publication_date", op: "eq", value: true },
      ],
    ],
    none: [],
  }),
  Object.freeze({
    id: "2-1",
    version: "1",
    category: "research",
    sourceRuleDigest:
      "sha256:f18460f9060bd580c910cfec6254d92f850522c8d31ebe0a4adde220a410aaef",
    requires: ["new_ai_research_result", "original_research_artifact_link"],
    optional: [],
    all: [
      { fact: "new_ai_research_result", op: "eq", value: true },
      { fact: "original_research_artifact_link", op: "eq", value: true },
    ],
    any: [],
    none: [],
  }),
  Object.freeze({
    id: "3-1",
    version: "1",
    category: "industry",
    sourceRuleDigest:
      "sha256:c40a589729b7f34c068bce0e27e633d51f843568bcfa9a6a05f1d017738d41b1",
    requires: ["ai_industry_business_event", "industry_event_source_link"],
    optional: [],
    all: [
      { fact: "ai_industry_business_event", op: "eq", value: true },
      { fact: "industry_event_source_link", op: "eq", value: true },
    ],
    any: [],
    none: [],
  }),
  Object.freeze({
    id: "4-1",
    version: "1",
    category: "policy",
    sourceRuleDigest:
      "sha256:9cd5b05fd3cbfcf09d5b23539e2e4cb05aa0977fa3392769d5f9dac419df0940",
    requires: ["ai_policy_or_government_action", "policy_official_or_reputable_source_link"],
    optional: [],
    all: [
      { fact: "ai_policy_or_government_action", op: "eq", value: true },
      { fact: "policy_official_or_reputable_source_link", op: "eq", value: true },
    ],
    any: [],
    none: [],
  }),
  Object.freeze({
    id: "5-1",
    version: "1",
    category: "tools-oss",
    sourceRuleDigest:
      "sha256:1cbe099650519ac0885ee02184e2fa08416baf03a2b8047a259564fadcb4e326",
    requires: ["announces_new_oss_ai_tool_resource", "repo_link"],
    optional: ["official_tool_announcement_link"],
    all: [{ fact: "announces_new_oss_ai_tool_resource", op: "eq", value: true }],
    any: [
      [{ fact: "repo_link", op: "eq", value: true }],
      [{ fact: "official_tool_announcement_link", op: "eq", value: true }],
    ],
    none: [],
  }),
]);

function policyFor(samplesPerJudge) {
  return Object.freeze({
    id: "content-unanimous",
    version: "1",
    samplesPerJudge,
    minValid: samplesPerJudge,
    agreement: Object.freeze(["unanimous"]),
  });
}

/** Schema is a function of the sampling policy, so its digest pins the policy too. */
export function defineContentSchema(samplesPerJudge = 1) {
  if (!Number.isInteger(samplesPerJudge) || samplesPerJudge < 1 || samplesPerJudge > 9) {
    throw new RangeError("samplesPerJudge must be an integer from 1 through 9");
  }
  const resolution = policyFor(samplesPerJudge);
  const llmTokens = Object.entries(CONTENT_LLM_TOKENS).map(([id, token]) => ({
    id,
    type: "boolean",
    source: "llm",
    question: token.question,
    evidence: [...token.evidence],
    resolution: { ...resolution, agreement: [...resolution.agreement] },
  }));
  return defineSchema([...CONTENT_EXTERNAL_TOKENS, ...llmTokens]);
}

/**
 * Compile active rules + pinned source digests into a frozen CanonProof rulebook.
 * This is pure apart from reading the supplied active-rule objects.
 */
export function compileContentRulebook({ items, samplesPerJudge = 1 }) {
  if (!Array.isArray(items)) throw new TypeError("items must be an array of active rules");
  const schema = defineContentSchema(samplesPerJudge);
  const activeById = new Map(items.map((item) => [item.id, item]));
  const specById = new Map(CONTENT_RULE_SPECS.map((spec) => [spec.id, spec]));

  for (const item of items) {
    if (!specById.has(item.id)) {
      throw new Error(
        `Active rule ${item.id} has no compiled CanonProof Gate rule in content-rulebook v${CONTENT_RULEBOOK_VERSION}; refusing to make decisions`,
      );
    }
  }

  const compiled = [];
  for (const spec of CONTENT_RULE_SPECS) {
    const item = activeById.get(spec.id);
    if (!item) continue;
    const sourceDigest = canonicalDigest({
      id: item.id,
      version: String(item.version),
      group: String(item.group),
      category: item.category,
      body: item.body,
    });
    if (String(item.version) !== spec.version || sourceDigest !== spec.sourceRuleDigest) {
      throw new Error(
        `CanonProof rule ${spec.id} is not compiled from the active rule text (expected version ${spec.version} / ${spec.sourceRuleDigest}, got ${item.version} / ${sourceDigest}); refusing to make decisions`,
      );
    }
    compiled.push({
      id: spec.id,
      version: String(item.version),
      intent: String(item.body || "").replace(/\s+/g, " ").trim(),
      requires: [...spec.requires],
      optional: [...spec.optional],
      all: spec.all.map((condition) => ({ ...condition })),
      any: spec.any.map((branch) => branch.map((condition) => ({ ...condition }))),
      none: spec.none.map((condition) => ({ ...condition })),
    });
  }
  const rulebook = defineRulebook(schema, compiled);
  return { schema, rulebook, categoryByRuleId: new Map(compiled.map((rule, i) => [rule.id, CONTENT_RULE_SPECS.find((s) => s.id === rule.id).category])) };
}
