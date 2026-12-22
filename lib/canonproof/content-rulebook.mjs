/**
 * Compile active rule packages into the CanonProof v0.4 schema and rulebook.
 *
 * This is instance-side law compilation, not CanonProof policy. Each active
 * rule file contains both natural-language law and an `### Executable gate`
 * JSON block over the declared reading catalog. There is no separate hand-
 * maintained table of rule IDs: adding, amending, or revoking a valid rule file
 * changes the compiled rulebook on the next run, and malformed packages fail
 * closed before any model call.
 */
import { canonicalDigest, defineSchema, defineRulebook } from "@canon/proof";
import {
  CONTENT_CATALOG_VERSION,
  CONTENT_EXTERNAL_TOKENS,
  CONTENT_LLM_TOKENS,
  CONTENT_TOKEN_IDS,
  describeContentCatalog,
} from "../content-catalog.mjs";
import {
  ExecutableGateError,
  parseExecutableGate,
  stripExecutableGateText,
} from "../executable-gate.mjs";

export const CONTENT_RULEBOOK_VERSION = 2;
export { CONTENT_LLM_TOKENS, CONTENT_EXTERNAL_TOKENS, CONTENT_TOKEN_IDS, CONTENT_CATALOG_VERSION, describeContentCatalog };

function policyFor(samplesPerJudge) {
  return Object.freeze({
    id: "content-unanimous",
    version: "1",
    samplesPerJudge,
    minValid: samplesPerJudge,
    agreement: Object.freeze(["unanimous"]),
  });
}

/** Schema is a function of the catalog and sampling policy. */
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
  return defineSchema([
    ...CONTENT_EXTERNAL_TOKENS.map((token) => ({ ...token })),
    ...llmTokens,
  ]);
}

/** A rule file's prose (without the machine block) is its CanonProof intent. */
export function ruleProse(text) {
  return stripExecutableGateText(text).replace(/\s+/g, " ").trim();
}

/**
 * Read and validate every active rule package. Errors name the offending rule
 * and are fatal to the content run (fail-closed rather than skipping law).
 */
export function compileContentRules(items) {
  const compiled = [];
  const categories = new Map();
  for (const item of items) {
    const id = String(item?.id ?? "");
    let gate;
    try {
      gate = parseExecutableGate(item?.body, { knownTokens: CONTENT_TOKEN_IDS });
    } catch (error) {
      throw new Error(`Rule ${id} executable gate could not be parsed: ${error.message}`);
    }
    if (gate.ok === false) {
      throw new Error(
        `Rule ${id} has an invalid executable gate (${gate.code}: ${gate.reason}); refusing to make decisions`,
      );
    }
    const all = [...gate.all];
    const any = gate.any.map((branch) => [...branch]);
    const optional = [...new Set(any.flat())].filter((token) => !all.includes(token));
    const allConditions = all.map((fact) => ({ fact, op: "eq", value: true }));
    const anyConditions = any.map((branch) =>
      branch.map((fact) => ({ fact, op: "eq", value: true })),
    );
    if (allConditions.length === 0 && anyConditions.length === 0) {
      // normalizeExecutableGate already rejects this; retain a defensive check
      // so a future DSL extension cannot silently compile an always-true rule.
      throw new ExecutableGateError("invalid_gate", `Rule ${id} has no true requirement`);
    }
    const intent = ruleProse(item.body) || `Community rule ${id}`;
    compiled.push({
      id,
      version: String(item.version ?? "1"),
      category: String(item.category ?? ""),
      intent,
      requires: all,
      optional,
      all: allConditions,
      any: anyConditions,
      none: [],
    });
  }
  return compiled;
}

/**
 * Compile active rule packages into a frozen CanonProof rulebook. Pure apart
 * from the supplied active-rule objects.
 */
export function compileContentRulebook({ items, samplesPerJudge = 1 }) {
  if (!Array.isArray(items)) throw new TypeError("items must be an array of active rules");
  const schema = defineContentSchema(samplesPerJudge);
  const compiled = compileContentRules(items);
  const gates = compiled.map(({ category: _category, ...rule }) => rule);
  const rulebook = defineRulebook(schema, gates);
  const categoryByRuleId = new Map(compiled.map((rule) => [rule.id, rule.category]));
  const packageDigestByRuleId = new Map(
    compiled.map((rule, index) => [rule.id, canonicalDigest({ rule: gates[index], schema: schema.digest })]),
  );
  return { schema, rulebook, categoryByRuleId, packageDigestByRuleId };
}

/** Digest of one active rule package + the catalog/profile identity used to run it. */
export function rulePackageDigest(item, schema, samplesPerJudge) {
  return canonicalDigest({
    catalogVersion: CONTENT_CATALOG_VERSION,
    samplesPerJudge,
    id: item.id,
    version: String(item.version),
    group: String(item.group),
    category: item.category,
    body: String(item.body ?? ""),
    schemaDigest: schema.digest,
  });
}
