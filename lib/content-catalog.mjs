/**
 * The declared reading vocabulary for content rules (catalog v1).
 *
 * These are instruments, not law. A community rule combines them in an
 * executable gate (lib/executable-gate.mjs). Instruments ask narrow, grounded
 * Boolean questions over observed RSS fields; they contain no thresholds,
 * category routing, voting weights, or final include/reject verdicts.
 *
 * Adding a new semantic reading requires changing this catalog in code. Rules
 * may freely be added/amended/revoked using the existing vocabulary.
 */

export const CONTENT_CATALOG_VERSION = 1;

export const CONTENT_LLM_TOKENS = Object.freeze({
  specific_ai_model_named: Object.freeze({
    question:
      "Does the title or summary explicitly name a specific AI model, branded model family, or numbered model version that belongs to a named organization? Generic phrases such as 'a new model', 'our model', 'frontier AI', or an unnamed system are false. Judge only the text; abstain only if the title and summary are missing or unreadable.",
    evidence: Object.freeze(["title", "summary"]),
  }),
  new_model_release: Object.freeze({
    question:
      "Does the title or summary announce that a new AI model or new model version is now released or available, or that an already named model newly gains an input/output modality, tool-use capability, or a documented larger context window? Pricing cuts, UI changes, routine maintenance, benchmark scores, papers without a released model, product features that are not model changes, financing, and rumors or anticipation are false. Abstain only if the evidence is missing or unreadable.",
    evidence: Object.freeze(["title", "summary"]),
  }),
  official_owner_release_source: Object.freeze({
    question:
      "Using the title, summary, URL, and linkHost, is the linked page an owner-controlled official publication of the named model's release — the owner's own blog/release post, model card, release notes, or API documentation? Third-party news, newsletters, aggregators, social posts, mirrors, resellers, and generic homepages are false. If the release is not tied to a named owner organization whose own site/documentation is the linked host, answer false. Abstain only if the host/link is unreadable.",
    evidence: Object.freeze(["title", "summary", "link", "linkHost"]),
  }),
  new_ai_research_result: Object.freeze({
    question:
      "Does the title or summary report a new AI research contribution — a paper, preprint, technical report, or an original benchmark or dataset release presenting research results? Surveys, position papers, opinion pieces, news summaries of papers, model or commercial product releases, tutorials, and engineering blog posts without a research result are false. Abstain only if the title and summary are missing or unreadable.",
    evidence: Object.freeze(["title", "summary"]),
  }),
  original_research_artifact_link: Object.freeze({
    question:
      "Using the title, summary, URL, and linkHost, does the linked URL lead directly to the research artifact itself: a paper/preprint (for example an arXiv abstract/PDF, OpenReview forum, proceedings or publisher page), technical report, or original benchmark/dataset artifact? News articles, newsletters, blog summaries, social posts, code-only repositories without the reported artifact, and unrelated pages are false. Abstain only if the URL or its relation to the stated result is unreadable.",
    evidence: Object.freeze(["title", "summary", "link", "linkHost"]),
  }),
  ai_industry_business_event: Object.freeze({
    question:
      "Does the title or summary report a corporate, financial, or strategic business event in AI: equity or debt financing, IPO/M&A, a named commercial partnership or contract, revenue/market results, a material layoff or management change, significant company legal action, or launch of a commercial proprietary AI product/feature? Exclude first-party releases of new AI models or model capabilities, original research results, government policy actions, open-source AI developer tool releases, opinion, tutorials, and generic commentary. Abstain only if title and summary are missing or unreadable.",
    evidence: Object.freeze(["title", "summary"]),
  }),
  industry_event_evidence_link: Object.freeze({
    question:
      "Using the title, summary, URL, and linkHost, is the linked page a first-party company/investor announcement of the reported business event, or a substantive report of that event by an established news organization? Opinion columns, newsletters, aggregators, social posts, generic homepages, and promotional pages unrelated to the event are false. Abstain only if the URL or its relation to the event is unreadable.",
    evidence: Object.freeze(["title", "summary", "link", "linkHost"]),
  }),
  ai_government_policy_action: Object.freeze({
    question:
      "Does the title or summary report a concrete AI policy or government action: enacted legislation, adopted regulation, executive order, binding rule, enforcement or sanction, court ruling, adopted government strategy, or concluded intergovernmental agreement concerning AI? Proposals not adopted, consultations, advocacy campaigns, company self-regulation, opinions, and general commentary are false. Abstain only if title and summary are missing or unreadable.",
    evidence: Object.freeze(["title", "summary"]),
  }),
  policy_action_source_link: Object.freeze({
    question:
      "Using the title, summary, URL, and linkHost, is the linked page an official government, court, regulator, or intergovernmental publication of the reported action, or a substantive report of that action by an established news organization? Company blogs, think-tank commentary, advocacy pages, social posts, and generic homepages are false. Abstain only if the URL or its relation to the action is unreadable.",
    evidence: Object.freeze(["title", "summary", "link", "linkHost"]),
  }),
  open_source_ai_tool_release: Object.freeze({
    question:
      "Does the title or summary announce a new release or launch of an open-source AI developer tool — a library, framework, runtime, CLI, SDK, agent framework, or developer resource available under an open-source license? Exclude proprietary/hosted API features, AI models or model weights, research papers or benchmarks, tutorials/courses, company business news, and general commentary. Abstain only if title and summary are missing or unreadable.",
    evidence: Object.freeze(["title", "summary"]),
  }),
  official_tool_source_link: Object.freeze({
    question:
      "Using the title, summary, URL, and linkHost, is the linked page the named open-source tool's own source repository/release page, or its official project or lab announcement/documentation for that tool? Third-party articles, tutorials, mirrors, unrelated repositories, and generic homepages are false. Abstain only if the URL or its relation to the tool is unreadable.",
    evidence: Object.freeze(["title", "summary", "link", "linkHost"]),
  }),
});

export const CONTENT_EXTERNAL_TOKENS = Object.freeze([
  Object.freeze({ id: "repo_link", type: "boolean", source: "external" }),
]);

/** Every id a community rule may mention in its executable gate. */
export const CONTENT_TOKEN_IDS = Object.freeze(
  new Set([
    ...Object.keys(CONTENT_LLM_TOKENS),
    ...CONTENT_EXTERNAL_TOKENS.map((token) => token.id),
  ]),
);

/** Readable catalog table for docs, templates and diagnostics. */
export function describeContentCatalog() {
  return [...Object.keys(CONTENT_LLM_TOKENS), ...CONTENT_EXTERNAL_TOKENS.map((token) => token.id)];
}
