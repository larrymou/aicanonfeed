/**
 * Public observations used by the CanonProof content pipeline.
 * Records use RSS metadata only; dispatches use the signed post snapshot only.
 * No article fetching, page scraping, cookies, or private reader data.
 */

/** Facts intentionally not inferred from feed metadata. */
export const NOT_OBSERVED = Object.freeze([
  "page_content",
  "page_author",
  "page_version_label",
  "official_domain",
]);

/** Facts intentionally not collected for signed dispatches. */
export const DISPATCH_NOT_OBSERVED = Object.freeze([
  "engagement_metrics",
  "reply_thread",
  "referenced_post_content",
  "media_identification",
  "unlisted_web_pages",
]);

export const FUTURE_SKEW_MS = 5 * 60 * 1000;

/** Observable fields recorded in the public content ledger. */
export function buildObservedEvidence(item) {
  const link = String(item.link || "");
  let linkHost = null;
  try {
    linkHost = new URL(link).hostname || null;
  } catch {
    linkHost = null;
  }
  const summary = item.summary == null ? null : String(item.summary);
  return {
    titlePresent: Boolean(String(item.title || "").trim()),
    summary,
    summaryChars: summary ? summary.length : 0,
    summarySource: item.summarySource || (summary ? "summary" : null),
    link,
    linkHost,
    pubDate: item.pubDate || null,
    sourceName: item.sourceName || null,
    notObserved: [...NOT_OBSERVED],
  };
}

/** Separate observation schema for one top-level dispatch. */
export function buildDispatchObservedEvidence(post) {
  const text = String(post.text ?? "");
  const links = Array.isArray(post.links) ? post.links.map((link) => String(link)) : [];
  return {
    tweetId: String(post.tweetId ?? post.id ?? ""),
    authorId: String(post.authorId ?? ""),
    handle: String(post.handle ?? ""),
    role: String(post.role ?? ""),
    publishedAt: post.publishedAt ?? post.createdAt ?? null,
    url: String(post.url ?? ""),
    text,
    textMode: post.textMode || "full",
    links,
    notObserved: [...DISPATCH_NOT_OBSERVED],
  };
}
