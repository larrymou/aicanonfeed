/**
 * Charter v2 reading vocabulary (catalog v2).
 *
 * The catalog is split by evidence class. Record readings inspect public RSS
 * metadata only. Dispatch readings inspect only the signed post's own text.
 * A dispatch never borrows a record source reading or verdict.
 *
 * These are fallible instruments, not law. Operative definitions live here and
 * nowhere else; active rules in `rules/*.md` are the only prompt source.
 */

export const CONTENT_CATALOG_VERSION = 2;

/** Semantic readings available to primary-record rules. */
export const RECORD_LLM_TOKENS = Object.freeze({
  substantive_ai_release: Object.freeze({
    question:
      "Does the title or summary announce a substantive new AI object or capability: a named AI model, model version, or major new model capability, or a new AI product, SDK, framework, library, CLI, runtime, or developer tool that materially adds a new object or ability? Exclude rumors, teasers, routine patches or maintenance, pure UI, pricing, packaging or rename changes, pure marketing, research papers or benchmarks without a released object, and third-party descriptions. Abstain only if the title or summary is missing or unreadable.",
    evidence: Object.freeze(["title", "summary"]),
  }),
  maker_release_source: Object.freeze({
    question:
      "Using the title, summary, URL, and linkHost, is the linked page the maker's own release artifact for the stated new object or capability: its official release post, model card, release notes, repository/release page, or product documentation? Third-party news, newsletters, aggregators, social posts, mirrors, resellers, generic homepages, and unrelated documentation are false. Abstain only if the title, URL, or their relation to the stated release is unreadable.",
    evidence: Object.freeze(["title", "summary", "link", "linkHost"]),
  }),
  new_ai_research_contribution: Object.freeze({
    question:
      "Does the title or summary report a new AI research contribution: an original paper, preprint, technical report, or an original benchmark or dataset release? Surveys, reviews, position papers, opinion, tutorials, news summaries of papers, engineering posts without a research result, and model or commercial product announcements are false. Abstain only if the title or summary is missing or unreadable.",
    evidence: Object.freeze(["title", "summary"]),
  }),
  original_research_artifact: Object.freeze({
    question:
      "Using the title, summary, URL, and linkHost, does the linked URL lead directly to the original research artifact: a paper/preprint page such as an arXiv abstract or PDF, OpenReview forum, proceedings/publisher article, technical report, or the original benchmark or dataset page? News articles, newsletters, blog summaries, social posts, code-only repositories without the reported artifact, project homepages, and unrelated pages are false. Abstain only if the URL or its relation to the stated result is unreadable.",
    evidence: Object.freeze(["title", "summary", "link", "linkHost"]),
  }),
  ai_business_event: Object.freeze({
    question:
      "Does the title or summary report a company, capital, or strategic business event in AI: equity or debt financing, IPO/M&A, a named commercial partnership or contract, financial/market results, a material layoff or management change, or significant company litigation? Exclude model/product/tool releases, original research, public-policy actions, product reviews, pure commentary, and unsupported rumors. Abstain only if the title or summary is missing or unreadable.",
    evidence: Object.freeze(["title", "summary"]),
  }),
  first_party_business_source: Object.freeze({
    question:
      "Using the title, summary, URL, and linkHost, is the linked page a first-party announcement by the company, investor, or named counterparty involved in the reported business event? Third-party articles, newsletters, aggregators, social posts, generic homepages, and unrelated pages are false. Abstain only if the URL or its relation to the event is unreadable.",
    evidence: Object.freeze(["title", "summary", "link", "linkHost"]),
  }),
  substantive_approved_news_report: Object.freeze({
    question:
      "Using the title, summary, URL, and linkHost, is the linked page a substantive news report of the stated event by a news organization — original reporting that conveys the concrete event and its key facts, rather than an opinion column, newsletter, aggregator snippet, social post, press-release reprint, promotional page, or unrelated article? A host being on an approved list is checked separately; judge whether this page is actually a substantive report. Abstain only if the title, summary, URL, or their relation to the event is unreadable.",
    evidence: Object.freeze(["title", "summary", "link", "linkHost"]),
  }),
  ai_public_power_action: Object.freeze({
    question:
      "Does the title or summary report that a government, legislature, regulator, court, or intergovernmental body has already taken a concrete AI action: enacted legislation, adopted regulation, an executive order, a binding rule, an enforcement action or sanction, a court ruling, an adopted government strategy, or a concluded intergovernmental agreement? Unadopted proposals, consultations, advocacy, company self-regulation, reports or recommendations without adopted action, opinions, predictions, and general commentary are false. Abstain only if the title or summary is missing or unreadable.",
    evidence: Object.freeze(["title", "summary"]),
  }),
  official_policy_action_source: Object.freeze({
    question:
      "Using the title, summary, URL, and linkHost, is the linked page an official publication of the reported action by the public authority that took it (government, legislature, court, regulator, or intergovernmental body)? Company or think-tank blogs, advocacy pages, social posts, generic homepages, and unrelated pages are false. Abstain only if the URL or its relation to the action is unreadable.",
    evidence: Object.freeze(["title", "summary", "link", "linkHost"]),
  }),
});

/** The single semantic reading for signed dispatches; judges the post text only. */
export const DISPATCH_LLM_TOKENS = Object.freeze({
  concrete_firsthand_ai_information: Object.freeze({
    question:
      "Reading only this post's own text, does the account author convey specific, firsthand AI information or an observation from their own direct work or experience — for example a concrete experimental result, a newly observed capability or limitation, or a specific factual update from their own involvement? Opinions, predictions, jokes, giveaways, pure promotion, unsupported rumors, vague hype, and posts that merely relay or point to someone else's claim are false. Do not treat a quoted or linked third party's content as the author's firsthand evidence. Abstain only if the text is missing or unreadable.",
    evidence: Object.freeze(["text"]),
  }),
});

/** Host-observed facts for record rules. */
export const RECORD_EXTERNAL_TOKENS = Object.freeze([
  Object.freeze({ id: "approved_news_source", type: "boolean", source: "external" }),
]);

/** Host-observed eligibility facts for dispatch rules. */
export const DISPATCH_EXTERNAL_TOKENS = Object.freeze([
  Object.freeze({ id: "dispatch_eligible_account", type: "boolean", source: "external" }),
  Object.freeze({ id: "dispatch_top_level_original", type: "boolean", source: "external" }),
]);

export const RECORD_TOKEN_IDS = Object.freeze(
  new Set([
    ...Object.keys(RECORD_LLM_TOKENS),
    ...RECORD_EXTERNAL_TOKENS.map((token) => token.id),
  ]),
);

export const DISPATCH_TOKEN_IDS = Object.freeze(
  new Set([
    ...Object.keys(DISPATCH_LLM_TOKENS),
    ...DISPATCH_EXTERNAL_TOKENS.map((token) => token.id),
  ]),
);

/** Resolve the closed vocabulary for one evidence class. */
export function catalogForClass(evidenceClass) {
  if (evidenceClass === "record") {
    return {
      llmTokens: RECORD_LLM_TOKENS,
      externalTokens: RECORD_EXTERNAL_TOKENS,
      tokenIds: RECORD_TOKEN_IDS,
    };
  }
  if (evidenceClass === "dispatch") {
    return {
      llmTokens: DISPATCH_LLM_TOKENS,
      externalTokens: DISPATCH_EXTERNAL_TOKENS,
      tokenIds: DISPATCH_TOKEN_IDS,
    };
  }
  throw new Error(`unknown evidence class: ${String(evidenceClass)}`);
}

/** Readable catalog listing for diagnostics. */
export function describeContentCatalog(evidenceClass = "record") {
  const catalog = catalogForClass(evidenceClass);
  return [
    ...Object.keys(catalog.llmTokens),
    ...catalog.externalTokens.map((token) => token.id),
  ];
}
