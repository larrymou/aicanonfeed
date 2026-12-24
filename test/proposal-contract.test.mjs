/** Proposal templates, section parsers and deterministic pre-review gates. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseProposalType,
  parseCategory,
  parseTargetRule,
  parseTargetGroup,
  parseRuleText,
  evaluateProposalBody,
  sectionBody,
  buildRuleFile,
  parseFrontmatter,
} from "../lib/rules.mjs";
import { formatExecutableGate } from "../lib/executable-gate.mjs";
import { RULE_MAX_CHARS, RULE_MAX_CHARS_GROUP, RECORD_DESKS } from "../lib/constants.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE_DIR = path.join(ROOT, ".github", "ISSUE_TEMPLATE");
const RULES_DIR = path.join(ROOT, "rules");
const PROSE = "Include items only when a substantive AI release is published on the maker's own release artifact.";
const GATE_TEXT = formatExecutableGate({
  all: ["substantive_ai_release", "maker_release_source"],
});

function bodyOf(sections) {
  return Object.entries(sections)
    .map(([heading, value]) => `## ${heading}\n\n${value}`)
    .join("\n\n");
}

function proposal({ type = "new", category = "releases", group = null, target = null, text = `${PROSE}\n\n${GATE_TEXT}` }) {
  return bodyOf({
    "Proposal Type": type,
    Category: category,
    ...(group ? { "Target Group": group } : {}),
    ...(target ? { "Target Rule": target } : {}),
    "Rule Text": text,
  });
}

function readTemplate(name) {
  return fs.readFileSync(path.join(TEMPLATE_DIR, name), "utf8");
}

test("templates are the three proposal types and new/amend carry executable gate placeholders, not legacy contracts", () => {
  const files = fs.readdirSync(TEMPLATE_DIR).filter((f) => f.endsWith(".md")).sort();
  assert.deepEqual(files, ["rule-proposal-amend.md", "rule-proposal-new.md", "rule-proposal-revoke.md"]);
  for (const [name, type] of [["rule-proposal-new.md", "new"], ["rule-proposal-amend.md", "amend"], ["rule-proposal-revoke.md", "revoke"]]) {
    const raw = readTemplate(name);
    assert.match(raw, /^---\r?\nname: Rule Proposal/);
    assert.match(raw, new RegExp(`^title: "\\[RULE\\] ${type} "`, "m"));
    assert.match(raw, /^labels: proposal$/m);
    assert.doesNotMatch(raw, /Evidence Contract|requires_evidence|evidence_any|page_author|official_domain/);
    if (type === "new") {
      assert.match(raw, /^## Target Group$/m);
      assert.doesNotMatch(raw, /^## Target Rule$/m);
    } else {
      assert.match(raw, /^## Target Rule$/m);
    }
    if (type === "revoke") {
      assert.doesNotMatch(raw, /Executable gate/);
    } else {
      assert.match(raw, /^### Executable gate$/m);
      assert.match(raw, /```json/);
      assert.match(raw, /REPLACE_WITH_DECLARED_READING_ID/);
    }
    // Raw unfilled template never passes as an executable community rule.
    assert.equal(evaluateProposalBody(raw, { rulesDir: RULES_DIR }).ok, false);
  }
});

test("parser reads fields from valid new, amend and revoke bodies; comments never become values", () => {
  const newBody = proposal({ group: "1" });
  const parsedNew = evaluateProposalBody(newBody, { rulesDir: RULES_DIR });
  assert.equal(parsedNew.ok, true, parsedNew.reason);
  assert.equal(parsedNew.fields.proposalType, "new");
  assert.equal(parsedNew.fields.targetGroup, "1");
  assert.equal(parsedNew.fields.category, "releases");
  assert.match(parsedNew.fields.ruleText, /### Executable gate/);
  assert.deepEqual(parsedNew.fields.executableGate.all, [
    "substantive_ai_release", "maker_release_source",
  ]);

  const amendBody = proposal({ type: "amend", category: "research", target: "2-1" });
  const parsedAmend = evaluateProposalBody(amendBody, { rulesDir: RULES_DIR });
  assert.equal(parsedAmend.ok, true, parsedAmend.reason);
  assert.equal(parsedAmend.fields.targetRuleId, "2-1");

  const revokeBody = proposal({ type: "revoke", category: "", target: "3-1", text: "Remove this rule because it overlaps another beat and causes conflict." });
  const parsedRevoke = evaluateProposalBody(revokeBody, { rulesDir: RULES_DIR });
  assert.equal(parsedRevoke.ok, true, parsedRevoke.reason);
  assert.equal(parsedRevoke.fields.category, "business");
  assert.equal(parsedRevoke.fields.executableGate, null);

  const commented = bodyOf({
    "Proposal Type": "<!-- template help -->\n\namend",
    Category: "<!-- category help -->\nreleases",
    "Target Rule": "<!-- example 3-1 -->\n1-1",
    "Rule Text": `<!-- old help mentioning revoke and <!-- nested example --> \n-->\n${PROSE}\n\n${GATE_TEXT}`,
  });
  assert.equal(parseProposalType(commented), "amend");
  assert.equal(parseCategory(commented), "releases");
  assert.equal(parseTargetRule(commented), "1-1");
  assert.equal(parseTargetGroup(bodyOf({ "Target Group": "<!-- 3 -->\n2" })), "2");
  assert.match(parseRuleText(commented), /substantive_ai_release/);
  assert.doesNotMatch(sectionBody(commented, "Rule Text"), /old help/);
});

test("CRLF bodies parse identically and multi-line Rule Text is preserved", () => {
  const body = proposal({ type: "amend", category: "business", target: "3-1" });
  assert.equal(evaluateProposalBody(body.replace(/\n/g, "\r\n"), { rulesDir: RULES_DIR }).ok, true);
  const multi = `Line one criterion.\n\nLine two exclusion.\n\n${GATE_TEXT}`;
  assert.equal(evaluateProposalBody(proposal({ type: "amend", category: "business", target: "3-1", text: multi }), { rulesDir: RULES_DIR }).fields.ruleText, multi);
});

test("shape targets are checked deterministically with stable codes", () => {
  assert.equal(evaluateProposalBody(proposal({ type: "amend", category: "releases" })).code, "missing_target_rule");
  assert.equal(evaluateProposalBody(proposal({ category: "releases" })).code, "missing_target_group");
  assert.equal(evaluateProposalBody(proposal({ type: "amend", category: "releases", target: "9-9" }), { rulesDir: RULES_DIR }).code, "target_not_found");
  assert.equal(evaluateProposalBody(proposal({ group: "9", category: "releases" }), { rulesDir: RULES_DIR }).code, "target_group_not_found");
  assert.equal(evaluateProposalBody(proposal({ group: "2", category: "releases" }), { rulesDir: RULES_DIR }).code, "category_group_mismatch");
  assert.equal(evaluateProposalBody(proposal({ type: "amend", category: "business", target: "1-1" }), { rulesDir: RULES_DIR }).code, "category_group_mismatch");
  assert.equal(evaluateProposalBody(proposal({ category: "not-a-slug", group: "1" })).code, "invalid_category");
  // Shape-only mode validates fields but does not require target files.
  const shapeOnly = evaluateProposalBody(proposal({ type: "amend", category: "business", target: "3-1" }));
  assert.equal(shapeOnly.ok, true);
});

test("new and amend require a valid final executable gate; revoke justification needs no gate", () => {
  for (const kind of ["new", "amend"]) {
    const base = kind === "new"
      ? { type: "new", category: "releases", group: "1" }
      : { type: "amend", category: "business", target: "3-1" };
    const missing = evaluateProposalBody(proposal({ ...base, text: PROSE }));
    assert.equal(missing.code, "missing_executable_gate");
    assert.deepEqual(missing.matchedMetaRules, ["M1"]);
    assert.match(missing.message, /Executable gate/);

    const unknown = evaluateProposalBody(proposal({ ...base, text: `${PROSE}\n\n${formatExecutableGate({ all: ["made_up"] })}` }));
    assert.equal(unknown.code, "unknown_token");
    const malformed = evaluateProposalBody(proposal({ ...base, text: `${PROSE}\n\n### Executable gate\n\n\`\`\`json\n{"all": [}\n\`\`\`` }));
    assert.equal(malformed.code, "invalid_gate");
    const empty = evaluateProposalBody(proposal({ ...base, text: `${PROSE}\n\n### Executable gate\n\n\`\`\`json\n{"all":[]}\n\`\`\`` }));
    assert.equal(empty.code, "invalid_gate");
    const tooShort = evaluateProposalBody(proposal({ ...base, text: `Too short.\n\n${formatExecutableGate({ all: ["substantive_ai_release", "maker_release_source"] })}` }));
    assert.equal(tooShort.code, "rule_text_too_short");
    assert.deepEqual(tooShort.matchedMetaRules, ["M2"]);
  }
  const revokeShort = evaluateProposalBody(proposal({ type: "revoke", category: "", target: "1-1", text: "Drop it." }));
  assert.equal(revokeShort.code, "rule_text_too_short");
  const revokePlain = evaluateProposalBody(proposal({ type: "revoke", category: "", target: "1-1", text: "Drop this rule because of overlapping scope; preserved in history." }));
  assert.equal(revokePlain.ok, true);
});

test("length limits include prose and gate; special frontmatter values round-trip through rule files", () => {
  const max = RULE_MAX_CHARS;
  assert.equal(maxRuleCharsFor("3-1"), RULE_MAX_CHARS);
  assert.equal(maxRuleCharsFor("3-0"), RULE_MAX_CHARS_GROUP);
  const base = proposal({ type: "amend", category: "business", target: "3-1", text: `${PROSE}\n\n${formatExecutableGate({ all: ["substantive_ai_release", "maker_release_source"] })}` });
  assert.equal(evaluateProposalBody(base).ok, true, "fixture under limit");
  const tooLong = proposal({ type: "amend", category: "business", target: "3-1", text: `${"a".repeat(max)}\n\n${formatExecutableGate({ all: ["substantive_ai_release", "maker_release_source"] })}` });
  assert.equal(evaluateProposalBody(tooLong).code, "rule_text_too_long");

  const file = buildRuleFile({
    id: "9-9", type: "item", group: "9", category: "business", text: `${PROSE}\n\n${GATE_TEXT}`,
    status: "revoked", source: "community", version: 3, amendedAt: "2026-12-22",
    effectiveAt: "2026-12-01", revokedAt: "2026-12-22",
    revokedReason: 'A reason: with colons, "quotes", and\nnewlines.',
  });
  const parsed = parseFrontmatter(file);
  assert.equal(parsed.data.id, "9-9");
  assert.equal(parsed.data.version, "3");
  assert.equal(parsed.data.status, "revoked");
  assert.equal(parsed.data.revoked_reason, 'A reason: with colons, "quotes", and newlines.');
  assert.equal(parsed.data.requires_evidence, undefined);
  assert.equal(parsed.data.evidence_any, undefined);
  assert.match(parsed.body, /### Executable gate/);
});

function maxRuleCharsFor(id) {
  return String(id).endsWith("-0") ? RULE_MAX_CHARS_GROUP : RULE_MAX_CHARS;
}

test("category slugs in templates and rules are exactly the four declared record desks", () => {
  for (const slug of Object.keys(RECORD_DESKS)) {
    assert.equal(evaluateProposalBody(proposal({ group: groupFor(slug), category: slug })).ok, true, slug);
  }
  assert.deepEqual(Object.keys(RECORD_DESKS).sort(), ["business", "policy", "releases", "research"]);
  assert.equal(evaluateProposalBody(proposal({ group: "5", category: "releases" }), { rulesDir: RULES_DIR }).code, "dispatch_maintainer_only");
  assert.equal(evaluateProposalBody(proposal({ type: "amend", category: "releases", target: "5-1" }), { rulesDir: RULES_DIR }).code, "dispatch_maintainer_only");
  assert.equal(evaluateProposalBody(proposal({ category: "dispatch", group: "1" })).code, "invalid_category");
  const revokeDispatch = evaluateProposalBody(
    proposal({
      type: "revoke",
      category: "",
      target: "5-1",
      text: "Remove the dispatch rule while the account registry and terms review are paused indefinitely.",
    }),
    { rulesDir: RULES_DIR },
  );
  assert.equal(revokeDispatch.ok, true, revokeDispatch.reason);
  assert.equal(revokeDispatch.fields.category, null);
});

function groupFor(slug) {
  return { releases: "1", research: "2", business: "3", policy: "4" }[slug];
}
