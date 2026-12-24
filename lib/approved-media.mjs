/**
 * Public, versioned news-organization allowlist used for the Business and
 * Policy "substantive report from an approved outlet" branch. Host matching is
 * deterministic: an exact domain or a subdomain beneath it. The model never
 * guesses whether a domain looks journalistic.
 */
import fs from "node:fs";
import path from "node:path";

export function normalizeHost(host) {
  return String(host || "").trim().toLowerCase().replace(/\.$/, "");
}

function validDomain(domain) {
  const d = normalizeHost(domain);
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d);
}

export function validateApprovedMedia(config) {
  if (!config || typeof config !== "object" || !Array.isArray(config.media)) {
    throw new Error("approved-media config must contain a media array");
  }
  const seen = new Set();
  const entries = [];
  for (const [index, raw] of config.media.entries()) {
    const domain = normalizeHost(raw?.domain);
    if (!validDomain(domain)) throw new Error(`approved-media[${index}]: invalid domain`);
    if (seen.has(domain)) throw new Error(`approved-media[${index}]: duplicate domain ${domain}`);
    seen.add(domain);
    if (!String(raw?.name || "").trim() || !String(raw?.basis || "").trim() || !raw?.joinedAt) {
      throw new Error(`approved-media[${index}]: name, basis, and joinedAt are required`);
    }
    if (raw.active === false) continue;
    entries.push({
      domain,
      name: String(raw.name).trim(),
      basis: String(raw.basis).trim(),
      joinedAt: String(raw.joinedAt),
    });
  }
  return entries;
}

export function loadApprovedMedia(root = process.cwd()) {
  const file = path.join(root, "config", "approved-media.json");
  if (!fs.existsSync(file)) return [];
  return validateApprovedMedia(JSON.parse(fs.readFileSync(file, "utf8")));
}

/** True only for an allowlisted domain or one of its subdomains. */
export function isApprovedNewsHost(host, approved = []) {
  const h = normalizeHost(host);
  if (!h) return false;
  const domains = (approved || [])
    .map((entry) => normalizeHost(typeof entry === "string" ? entry : entry?.domain))
    .filter(Boolean);
  return domains.some((domain) => h === domain || h.endsWith(`.${domain}`));
}

export function approvedNewsHostSet(approved = []) {
  return Object.freeze(
    (approved || [])
      .map((entry) => normalizeHost(typeof entry === "string" ? entry : entry?.domain))
      .filter(Boolean),
  );
}
