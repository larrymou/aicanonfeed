/**
 * Public RSS observations used by the CanonProof content pipeline.
 * No article fetching, page scraping, cookies, or private reader data.
 */

/** Facts intentionally not inferred from feed metadata. */
export const NOT_OBSERVED = Object.freeze([
  "page_content",
  "page_author",
  "page_version_label",
  "official_domain",
]);

export const FUTURE_SKEW_MS = 5 * 60 * 1000;

/** Known code hosts on which an owner/repository path is recognizable. */
export const CODE_HOSTS = new Set([
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "codeberg.org",
  "gitee.com",
  "sourceforge.net",
  "sr.ht",
  "git.sr.ht",
  "huggingface.co",
]);

/** Non-repository first path segments on code hosts. */
export const CODE_HOST_NON_REPO_SEGMENTS = new Set([
  "topics", "trending", "collections", "events", "explore", "features", "pricing", "about",
  "blog", "docs", "help", "support", "search", "settings", "login", "logout", "signup",
  "join", "orgs", "users", "marketplace", "sponsors", "codespaces", "notifications",
  "pulls", "issues", "new", "dashboard", "account", "session", "profile", "sessions",
  "apps", "customer-stories", "readme", "security", "premium-support", "enterprise",
  "team", "contact", "site", "hero", "open-source",
]);

/**
 * True when URL is shaped like a source repository (known code host with
 * owner/repo, or a `.git` path). This is a structural URL fact, not proof the
 * repository is official, exists, or relates to the item.
 */
export function isRepoUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (!/^https?:$/i.test(parsed.protocol)) return false;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (/\.git$/i.test(parsed.pathname)) return parts.length >= 1;
    if (CODE_HOSTS.has(host) || host === "git.sr.ht") {
      if (parts.length < 2) return false;
      if (CODE_HOST_NON_REPO_SEGMENTS.has(parts[0].toLowerCase())) return false;
      return /^[\w.~-]+$/.test(parts[0]) && /^[\w.~-]+$/.test(parts[1]);
    }
    return false;
  } catch {
    return false;
  }
}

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
