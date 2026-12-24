/**
 * Versioned, deliberately high-precision URL equivalence used only for the
 * best-effort dispatch -> record display handoff. No page fetching, AMP or
 * canonical inference, short-link resolution, title matching, or AI clustering.
 */

export const URL_KEY_RULES_VERSION = "url-key-v1";

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "ref_src",
  "ref_url",
]);

function isTrackingParam(name) {
  const key = String(name).toLowerCase();
  return key.startsWith("utm_") || TRACKING_PARAMS.has(key);
}

function arxivKey(host, pathname) {
  const h = host.toLowerCase().replace(/^www\./, "");
  if (h !== "arxiv.org") return null;
  const match = String(pathname).match(/^\/(abs|pdf)\/(.+)$/i);
  if (!match) return null;
  let id = match[2];
  // Strip a single PDF suffix and/or version suffix; both identify the paper.
  id = id.replace(/\.pdf$/i, "").replace(/v\d+$/i, "");
  if (!id || id.includes("//")) return null;
  return `arxiv:${id}`;
}

/**
 * Return the canonical key for http(s) URLs, or null when it cannot be parsed
 * under the versioned rules. Exact equality of returned keys is the only match.
 */
export function canonicalUrlKey(url) {
  const raw = String(url ?? "").trim();
  if (!raw) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return null;
  const arxiv = arxivKey(host, u.pathname);
  if (arxiv) return arxiv;
  const kept = [];
  for (const [key, value] of u.searchParams) {
    if (!isTrackingParam(key)) kept.push([key, value]);
  }
  kept.sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1));
  const query = new URLSearchParams(kept).toString();
  // URL already lowercases scheme/host and removes default ports. Preserve
  // meaningful path case and query values; only trailing slashes are removed.
  const pathname = u.pathname.replace(/\/+$/, "");
  return `url:${u.protocol}//${host}${pathname}${query ? `?${query}` : ""}`;
}

/**
 * Best-effort handoff lookup. `links` are expanded external URLs from the post;
 * `records` are the current edition's displayed primary records. A non-match or
 * unparseable link returns null so the dispatch stays visible (fail-open).
 */
export function findCanonicalSource(links, records) {
  const byKey = new Map();
  for (const record of records || []) {
    const key = canonicalUrlKey(record?.url);
    if (key && !byKey.has(key)) byKey.set(key, record);
  }
  for (const link of links || []) {
    const key = canonicalUrlKey(link);
    if (key && byKey.has(key)) {
      const record = byKey.get(key);
      return {
        canonicalSource: true,
        matchedUrlKey: key,
        matchedRecordUrl: record.url,
        matchedRecordUrlHash: record.urlHash ?? null,
      };
    }
  }
  return { canonicalSource: false, matchedUrlKey: null, matchedRecordUrl: null, matchedRecordUrlHash: null };
}

/** Re-export the version for public display/audits. */
export function urlKeyRules() {
  return URL_KEY_RULES_VERSION;
}
