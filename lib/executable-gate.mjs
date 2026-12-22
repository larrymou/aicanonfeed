/**
 * The small, closed language that turns a ratified rule package into a
 * CanonProof Gate rule. A rule's natural-language text and its executable gate
 * travel together inside the rule file / proposal `Rule Text`, so approving a
 * proposal also approves its Boolean composition.
 *
 * Grammar v1:
 *   { "all": ["token", ...], "any": [["token", ...], ...] }
 * - every listed token must be true (`all`), and at least one `any` branch must
 *   have all its tokens true; an empty `any` adds no alternative requirement;
 * - all statements are monotone positive conjunctions/disjunctions over the
 *   declared catalog. Unknown keys, duplicate tokens, empty branches and
 *   unknown token ids are rejected deterministically.
 *
 * This module has no model or network dependency and is shared by proposal
 * shape validation and the CanonProof rule compiler.
 */

export const EXECUTABLE_GATE_HEADING = "Executable gate";
export const EXECUTABLE_GATE_MAX_ALL = 12;
export const EXECUTABLE_GATE_MAX_BRANCHES = 6;
export const EXECUTABLE_GATE_MAX_BRANCH_TOKENS = 6;

const GATE_HEADING_RE = /^#{2,3}\s+Executable gate\s*$/i;
const TOP_SECTION_RE = /^##(?!#)\s/;

export class ExecutableGateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ExecutableGateError";
    this.code = code;
  }
}

function normalizeTokenList(value, label, { maxTokens, knownTokens }) {
  if (!Array.isArray(value)) {
    throw new ExecutableGateError("invalid_gate", `${label} must be an array of token ids`);
  }
  if (value.length > maxTokens) {
    throw new ExecutableGateError(
      "invalid_gate",
      `${label} has ${value.length} tokens; maximum is ${maxTokens}`,
    );
  }
  const seen = new Set();
  return value.map((raw, index) => {
    if (typeof raw !== "string" || raw.trim() === "") {
      throw new ExecutableGateError("invalid_gate", `${label}[${index}] must be a non-empty token id`);
    }
    const token = raw.trim();
    if (knownTokens && !knownTokens.has(token)) {
      throw new ExecutableGateError(
        "unknown_token",
        `${label}[${index}] uses unknown reading "${token}"; choose ids from the content reading catalog`,
      );
    }
    if (seen.has(token)) {
      throw new ExecutableGateError("invalid_gate", `${label} repeats reading "${token}"`);
    }
    seen.add(token);
    return token;
  });
}

/** Validate and canonicalize an executable gate object. */
export function normalizeExecutableGate(raw, { knownTokens = null } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ExecutableGateError("invalid_gate", "executable gate must be a JSON object");
  }
  const extraKeys = Object.keys(raw).filter((key) => key !== "all" && key !== "any");
  if (extraKeys.length > 0) {
    throw new ExecutableGateError(
      "invalid_gate",
      `unknown executable gate key(s): ${extraKeys.join(", ")}; only "all" and "any" are supported`,
    );
  }
  const all = raw.all === undefined
    ? []
    : normalizeTokenList(raw.all, "all", { maxTokens: EXECUTABLE_GATE_MAX_ALL, knownTokens });
  if (raw.any !== undefined && !Array.isArray(raw.any)) {
    throw new ExecutableGateError("invalid_gate", "any must be an array of non-empty token arrays");
  }
  const rawAny = raw.any === undefined ? [] : raw.any;
  if (rawAny.length > EXECUTABLE_GATE_MAX_BRANCHES) {
    throw new ExecutableGateError(
      "invalid_gate",
      `any has ${rawAny.length} branches; maximum is ${EXECUTABLE_GATE_MAX_BRANCHES}`,
    );
  }
  const any = rawAny.map((branch, index) => {
    if (!Array.isArray(branch) || branch.length === 0) {
      throw new ExecutableGateError("invalid_gate", `any[${index}] must be a non-empty token array`);
    }
    return normalizeTokenList(branch, `any[${index}]`, {
      maxTokens: EXECUTABLE_GATE_MAX_BRANCH_TOKENS,
      knownTokens,
    });
  });
  const allSet = new Set(all);
  for (let i = 0; i < any.length; i++) {
    for (const token of any[i]) {
      if (allSet.has(token)) {
        throw new ExecutableGateError(
          "invalid_gate",
          `reading "${token}" appears in both all and any; state each requirement once`,
        );
      }
    }
    for (let j = i + 1; j < any.length; j++) {
      if (any[i].length === any[j].length && any[i].every((token, k) => token === any[j][k])) {
        throw new ExecutableGateError("invalid_gate", `any[${i}] and any[${j}] are duplicate branches`);
      }
    }
  }
  if (all.length === 0 && any.length === 0) {
    throw new ExecutableGateError(
      "invalid_gate",
      "executable gate is empty; a rule must require at least one reading",
    );
  }
  return { all, any };
}

/** Locate the final `### Executable gate` subsection in a rule package. */
function gateSectionBounds(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (GATE_HEADING_RE.test(lines[i].trim())) {
      if (start >= 0) {
        throw new ExecutableGateError("invalid_gate", "rule text contains more than one Executable gate heading");
      }
      start = i;
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (TOP_SECTION_RE.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { lines, start, end };
}

/** Return natural-language rule text without the executable gate subsection. */
export function stripExecutableGateText(text) {
  let bounds;
  try {
    bounds = gateSectionBounds(text);
  } catch {
    return String(text ?? "");
  }
  if (!bounds) return String(text ?? "").trim();
  const { lines, start, end } = bounds;
  return [...lines.slice(0, start), ...lines.slice(end)].join("\n").replace(/\s+/g, " ").trim();
}

/** Extract the JSON gate object embedded in a rule package. */
export function parseExecutableGate(text, { knownTokens = null } = {}) {
  try {
    const bounds = gateSectionBounds(text);
    if (!bounds) {
      throw new ExecutableGateError(
        "missing_executable_gate",
        'rule text must end with an "### Executable gate" subsection containing a fenced JSON block',
      );
    }
    const section = bounds.lines.slice(bounds.start + 1, bounds.end).join("\n").trim();
    const fence = section.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
    if (!fence) {
      throw new ExecutableGateError(
        "invalid_gate",
        'Executable gate must contain exactly one fenced JSON block (` ```json ... ``` `)',
      );
    }
    let raw;
    try {
      raw = JSON.parse(fence[1]);
    } catch (error) {
      throw new ExecutableGateError("invalid_gate", `Executable gate JSON is invalid: ${error.message}`);
    }
    return normalizeExecutableGate(raw, { knownTokens });
  } catch (error) {
    if (error instanceof ExecutableGateError) {
      return { ok: false, code: error.code, reason: error.message };
    }
    throw error;
  }
}

/** Parse result for callers that prefer a discriminated union. */
export function validateExecutableGate(text, options = {}) {
  const result = parseExecutableGate(text, options);
  return result && result.ok === false ? result : { ok: true, gate: result };
}

/** Human/template helper used in docs and tests; parser accepts the output. */
export function formatExecutableGate(gate) {
  return [
    "### Executable gate",
    "",
    "```json",
    JSON.stringify(normalizeExecutableGate(gate), null, 2),
    "```",
  ].join("\n");
}
