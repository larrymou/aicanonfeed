/**
 * Legacy prompt-slot sanitizer retained for compatibility with older callers
 * and tests. Content and governance judgments no longer use a bespoke chat
 * client or model-authored verdict schema: they use CanonProof's pinned
 * instrument adapter (`@canon/proof`).
 */

/**
 * Neutralize delimiters that would let untrusted RSS/issue text escape a
 * legacy prompt slot (`</untrusted_content>`, nested `{{PLACEHOLDER}}`).
 * CanonProof transports evidence as canonical JSON parts instead.
 */
export function sanitizeUntrusted(s) {
  return String(s ?? "")
    .replace(/<\/?untrusted_content>/gi, "")
    .replace(/\{\{/g, "{ {")
    .replace(/\}\}/g, "} }");
}
