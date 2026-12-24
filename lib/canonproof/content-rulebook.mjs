/**
 * Compile active rule packages into CanonProof v0.4 schemas and rulebooks.
 *
 * Record and dispatch rules share the same compiler and Gate execution frame
 * but compile into separate schemas with disjoint readings, observation fields
 * and verdicts. A dispatch rule can never cite a record reading or vice versa.
 */
import { canonicalDigest, defineSchema, defineRulebook } from "@canon/proof";
import {
  CONTENT_CATALOG_VERSION,
  catalogForClass,
} from "../content-catalog.mjs";
import {
  ExecutableGateError,
  parseExecutableGate,
  stripExecutableGateText,
} from "../executable-gate.mjs";

export const CONTENT_RULEBOOK_VERSION = 3;
export { CONTENT_CATALOG_VERSION, catalogForClass };

function policyFor(samplesPerJudge) {
  return Object.freeze({
    id: "content-unanimous",
    version: "1",
    samplesPerJudge,
    minValid: samplesPerJudge,
    agreement: Object.freeze(["unanimous"]),
  });
}

/** Schema is a function of one evidence class's catalog and sampling policy. */
export function defineContentSchema(samplesPerJudge = 1, evidenceClass = "record") {
  if (!Number.isInteger(samplesPerJudge) || samplesPerJudge < 1 || samplesPerJudge > 9) {
    throw new RangeError("samplesPerJudge must be an integer from 1 through 9");
  }
  const catalog = catalogForClass(evidenceClass);
  const resolution = policyFor(samplesPerJudge);
  const llmTokens = Object.entries(catalog.llmTokens).map(([id, token]) => ({
    id,
    type: "boolean",
    source: "llm",
    question: token.question,
    evidence: [...token.evidence],
    resolution: { ...resolution, agreement: [...resolution.agreement] },
  }));
  return defineSchema([
    ...catalog.externalTokens.map((token) => ({ ...token })),
    ...llmTokens,
  ]);
}

/** A rule file's prose (without the machine block) is its CanonProof intent. */
export function ruleProse(text) {
  return stripExecutableGateText(text).replace(/\s+/g, " ").trim();
}

/**
 * Read and validate every active rule package for one evidence class. Errors
 * name the offending rule and are fatal to the content run (fail-closed).
 */
export function compileContentRules(items, { evidenceClass = "record" } = {}) {
  const catalog = catalogForClass(evidenceClass);
  const compiled = [];
  for (const item of items) {
    const id = String(item?.id ?? "");
    const itemClass = item?.evidenceClass ?? "record";
    if (itemClass !== evidenceClass) {
      throw new Error(
        `Rule ${id} is evidence_class=${itemClass} and cannot compile into the ${evidenceClass} rulebook`,
      );
    }
    let gate;
    try {
      gate = parseExecutableGate(item?.body, { knownTokens: catalog.tokenIds });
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
      throw new ExecutableGateError("invalid_gate", `Rule ${id} has no true requirement`);
    }
    const intent = ruleProse(item.body) || `Rule ${id}`;
    compiled.push({
      id,
      version: String(item.version ?? "1"),
      category: evidenceClass === "record" ? String(item.category ?? "") : null,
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

/** Compile one evidence class into a frozen CanonProof rulebook. */
export function compileContentRulebook({ items, samplesPerJudge = 1, evidenceClass = "record" }) {
  if (!Array.isArray(items)) throw new TypeError("items must be an array of active rules");
  const schema = defineContentSchema(samplesPerJudge, evidenceClass);
  const compiled = compileContentRules(items, { evidenceClass });
  const gates = compiled.map(({ category: _category, ...rule }) => rule);
  const rulebook = defineRulebook(schema, gates);
  const categoryByRuleId = new Map(compiled.map((rule) => [rule.id, rule.category]));
  const packageDigestByRuleId = new Map(
    compiled.map((rule, index) => [rule.id, canonicalDigest({ rule: gates[index], schema: schema.digest })]),
  );
  return { schema, rulebook, categoryByRuleId, packageDigestByRuleId };
}

/** Digest of one active rule package + its class catalog/profile identity. */
export function rulePackageDigest(item, schema, samplesPerJudge) {
  return canonicalDigest({
    catalogVersion: CONTENT_CATALOG_VERSION,
    evidenceClass: item.evidenceClass ?? "record",
    samplesPerJudge,
    id: item.id,
    version: String(item.version),
    group: String(item.group),
    category: item.category ?? null,
    body: String(item.body ?? ""),
    schemaDigest: schema.digest,
  });
}
